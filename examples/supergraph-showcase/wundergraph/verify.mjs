#!/usr/bin/env node
/**
 * WunderGraph-style supergraph example — hermetic round-trip verification.
 *
 * Run from the worktree root:
 *
 *   node examples/supergraph-showcase/wundergraph/verify.mjs          # verify only (exit 0/1)
 *   node examples/supergraph-showcase/wundergraph/verify.mjs --write  # verify, then refresh generated/
 *
 * Pipeline (no network, no repo-wide scans, finishes in seconds):
 *
 *   schemas/<service>.json
 *     1. @json-schema-x-graphql/core Converter      -> regenerated subgraph SDL
 *     2. graphql `parse`                            -> must not throw
 *     3. @apollo/subgraph buildSubgraphSchema       -> valid Federation subgraph
 *        (same package converters/cli/src/scripts/validate-graphql.ts uses)
 *     4. @theguild/federation-composition composeServices -> supergraph
 *        (same composition tooling scripts/validate-composition-drift.js uses and
 *        that produced output/federation/supergraph/*)
 *     5. semantic fidelity assertions vs original/<service>.graphql
 *        (genuine WunderGraph demo SDL — provenance in original/*.graphql headers),
 *        plus #495 survival assertions (the operation types the converter's
 *        default options silently drop) and printed fidelity metrics
 *        (type/field coverage, argument defaults, @key/directive preservation)
 *     6. supergraph-level assertions (entity keys, root fields, @requires/@provides)
 *        and, unless --write, a freshness check that generated/ matches the
 *        in-memory regeneration.
 *
 * Fidelity is SEMANTIC, not byte-equal. Formatting, description blocks and
 * directive ORDER may differ (the converter emits `@key(...) @extends`, the
 * original emits `@extends @key(...)`; directive order is insignificant in
 * GraphQL). What must hold, per subgraph (original ⊆ regenerated):
 *   - every original type present, same kind, same extension-ness (normalized:
 *     `extend type X` keyword OR an @extends directive);
 *   - every original field present with the same GraphQL type, arguments
 *     (name/type/default) and directive semantics (@external/@provides/@requires/
 *     @shareable/... signatures);
 *   - every original @key entity present with the same key field sets.
 * Regenerated-only types/fields/directives are reported as warnings, not failures.
 *
 * Exit codes: 0 = all checks pass, 1 = at least one failure (diffs printed).
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, print, Kind } from "graphql";
import { composeServices } from "@theguild/federation-composition";
import { buildSubgraphSchema } from "@apollo/subgraph";
// The workspace package is NOT linked into the repo-root node_modules (pnpm links
// it only into workspace members' own node_modules, e.g. examples/mesh-gateway),
// so we import the built package entry directly. See README.md ("How to run").
import { Converter } from "../../../converters/node/dist/converter.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WRITE = process.argv.includes("--write");

/** Subgraph services, in the order used by the original WunderGraph demo. */
const SUBGRAPHS = ["accounts", "inventory", "products", "reviews"];

/**
 * Converter options mirroring examples/mesh-gateway/lib/artifacts.js
 * DEFAULT_CONVERTER_OPTIONS, minus the REST-binding specific keys.
 *
 * The three exclusion-related keys are explicit #495 workarounds. The
 * converter's defaults SILENTLY drop types — verified empirically 2026-12-31:
 * converting these schemas with bare `{}` options loses accounts.Query and
 * products.{Query,Mutation,Subscription} (overall 6/10 types, 21/25 fields;
 * products SDL shrinks 329 → 93 bytes) with an empty diagnostics array.
 * This example sets all three guards so nothing can be dropped by default:
 *
 *   - excludeTypes: []              default: ["Query","Mutation","Subscription","PageInfo"]
 *   - includeOperationalTypes: true also protects root types should an exclusion
 *                                   list ever be re-introduced (belt and braces)
 *   - excludeTypeSuffixes: []       default: ["Filter","Sort","SortInput","FilterInput",
 *                                   "Connection","Edge","Payload","Args"] — would
 *                                   silently drop *Connection/*Edge pagination types
 *
 * checkSurvival() below asserts the rescued types actually round-trip.
 */
const CONVERTER_OPTIONS = {
  includeDescriptions: true,
  preserveFieldOrder: true,
  inferIds: false,
  federationVersion: "V2",
  includeFederationDirectives: true,
  namingConvention: "GRAPHQL_IDIOMATIC",
  outputFormat: "SDL",
  excludeTypes: [],
  includeOperationalTypes: true,
  excludeTypeSuffixes: [],
};

/**
 * #495: the operation types the converter's DEFAULT options silently drop
 * (excludeTypes default + includeOperationalTypes: false). These are exactly
 * the operation types the WunderGraph originals define; inventory/reviews
 * define none. verify.mjs asserts each of them survives the round trip.
 */
const DEFAULT_DROPPED_TYPES = {
  accounts: ["Query"],
  inventory: [],
  products: ["Query", "Mutation", "Subscription"],
  reviews: [],
};

const ROOT_TYPES = new Set(["Query", "Mutation", "Subscription"]);
const OBJECT_DEF_KINDS = new Set([
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INTERFACE_TYPE_DEFINITION,
  Kind.INTERFACE_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
]);

const failures = [];
const warnings = [];

// ─── model extraction ──────────────────────────────────────────────────────────

/** Normalize a @key/@requires/@provides field set: whitespace-split, sorted. */
function normalizeFieldSet(raw) {
  return String(raw)
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}

/** Stable signature for a directive node, e.g. `requires(fields: "price weight")`. */
function directiveSig(node) {
  const args = (node.arguments ?? [])
    .map((a) => `${a.name.value}: ${print(a.value)}`)
    .sort();
  return `${node.name.value}(${args.join(", ")})`;
}

function isExtensionLike(kind) {
  return kind.endsWith("Extension");
}

function kindOf(kind) {
  if (kind.startsWith("Object")) return "OBJECT";
  if (kind.startsWith("Interface")) return "INTERFACE";
  if (kind.startsWith("InputObject")) return "INPUT_OBJECT";
  if (kind.startsWith("Enum")) return "ENUM";
  if (kind.startsWith("Union")) return "UNION";
  if (kind.startsWith("Scalar")) return "SCALAR";
  return kind;
}

/**
 * Extract a normalized semantic model from a parsed GraphQL document:
 * types (kind + extension-ness + fields with type/args/directives) and
 * entity @key field sets per type.
 */
function extractModel(document) {
  const types = new Map();
  const entityKeys = new Map();

  const touchType = (name) => {
    if (!types.has(name)) {
      types.set(name, {
        kind: null,
        isExtension: false,
        description: null,
        fields: new Map(),
        typeDirectives: new Set(),
      });
    }
    return types.get(name);
  };

  for (const def of document.definitions) {
    const kind = def.kind;

    if (OBJECT_DEF_KINDS.has(kind)) {
      const name = def.name.value;
      const entry = touchType(name);
      entry.kind = kindOf(kind);
      if (def.description) entry.description = def.description.value;
      const hasExtendsDirective = (def.directives ?? []).some(
        (d) => d.name.value === "extends",
      );
      entry.isExtension = entry.isExtension || isExtensionLike(kind) || hasExtendsDirective;

      for (const d of def.directives ?? []) {
        if (d.name.value === "key") {
          const fieldsArg = (d.arguments ?? []).find((a) => a.name.value === "fields");
          if (fieldsArg && typeof fieldsArg.value.value === "string") {
            if (!entityKeys.has(name)) entityKeys.set(name, new Set());
            entityKeys.get(name).add(normalizeFieldSet(fieldsArg.value.value));
          }
        } else if (d.name.value !== "extends") {
          entry.typeDirectives.add(directiveSig(d));
        }
      }

      for (const field of def.fields ?? []) {
        entry.fields.set(field.name.value, {
          type: print(field.type),
          description: field.description ? field.description.value : null,
          args: (field.arguments ?? []).map((a) => ({
            name: a.name.value,
            type: print(a.type),
            defaultValue: a.defaultValue ? print(a.defaultValue) : null,
          })),
          directiveSigs: new Set((field.directives ?? []).map(directiveSig)),
        });
      }
      continue;
    }

    if (kind === Kind.ENUM_TYPE_DEFINITION || kind === Kind.ENUM_TYPE_EXTENSION) {
      const entry = touchType(def.name.value);
      entry.kind = "ENUM";
      entry.isExtension = entry.isExtension || isExtensionLike(kind);
      if (def.description) entry.description = def.description.value;
      entry.enumValues = new Set((def.values ?? []).map((v) => v.name.value));
      continue;
    }

    if (kind === Kind.UNION_TYPE_DEFINITION || kind === Kind.UNION_TYPE_EXTENSION) {
      const entry = touchType(def.name.value);
      entry.kind = "UNION";
      entry.isExtension = entry.isExtension || isExtensionLike(kind);
      entry.unionMembers = new Set((def.types ?? []).map((t) => t.name.value));
      continue;
    }

    if (kind === Kind.SCALAR_TYPE_DEFINITION || kind === Kind.SCALAR_TYPE_EXTENSION) {
      const entry = touchType(def.name.value);
      entry.kind = "SCALAR";
      entry.isExtension = entry.isExtension || isExtensionLike(kind);
    }
  }

  return { types, entityKeys };
}

// ─── semantic comparison ───────────────────────────────────────────────────────

/**
 * Diff two models. Everything present in `from` but missing/different in `to`
 * is a failure; extras in `to` are warnings (or failures when strict, used for
 * the generated/-artifact freshness check).
 */
function diffModels(label, from, to, { strict }) {
  const fails = [];
  const warns = [];
  const counts = { types: 0, fields: 0, keys: 0 };
  // Extras are warnings in fidelity mode (original ⊆ regenerated), failures in
  // strict mode (generated/ artifact freshness requires exact semantic equality).
  const extra = (msg) => (strict ? fails : warns).push(msg);

  for (const [name, orig] of from.types) {
    counts.types += 1;
    const target = to.types.get(name);
    if (!target) {
      fails.push(`${label}: type '${name}' (${orig.kind}) missing in target`);
      continue;
    }
    if (target.kind !== orig.kind) {
      fails.push(`${label}: type '${name}' kind mismatch: original ${orig.kind}, target ${target.kind}`);
    }
    if (target.isExtension !== orig.isExtension) {
      fails.push(
        `${label}: type '${name}' extension-ness mismatch: original ${orig.isExtension ? "extended" : "base"}, target ${target.isExtension ? "extended" : "base"}`,
      );
    }
    for (const sig of orig.typeDirectives) {
      if (!target.typeDirectives.has(sig)) {
        fails.push(`${label}: type '${name}' missing type directive @${sig}`);
      }
    }
    if (orig.enumValues) {
      for (const v of orig.enumValues) {
        if (!target.enumValues?.has(v)) fails.push(`${label}: enum '${name}' missing value '${v}'`);
      }
    }
    if (orig.unionMembers) {
      for (const m of orig.unionMembers) {
        if (!target.unionMembers?.has(m)) fails.push(`${label}: union '${name}' missing member '${m}'`);
      }
    }

    for (const [fieldName, ofield] of orig.fields) {
      counts.fields += 1;
      const tfield = target.fields.get(fieldName);
      if (!tfield) {
        fails.push(`${label}: field '${name}.${fieldName}' (${ofield.type}) missing in target`);
        continue;
      }
      if (tfield.type !== ofield.type) {
        fails.push(`${label}: field '${name}.${fieldName}' type mismatch: original ${ofield.type}, target ${tfield.type}`);
      }
      for (const oarg of ofield.args) {
        const targ = tfield.args.find((a) => a.name === oarg.name);
        if (!targ) {
          fails.push(`${label}: field '${name}.${fieldName}' missing argument '${oarg.name}: ${oarg.type}'`);
          continue;
        }
        if (targ.type !== oarg.type) {
          fails.push(
            `${label}: argument '${name}.${fieldName}(${oarg.name})' type mismatch: original ${oarg.type}, target ${targ.type}`,
          );
        }
        if ((targ.defaultValue ?? null) !== (oarg.defaultValue ?? null)) {
          fails.push(
            `${label}: argument '${name}.${fieldName}(${oarg.name})' default mismatch: original ${oarg.defaultValue ?? "∅"}, target ${targ.defaultValue ?? "∅"}`,
          );
        }
      }
      for (const sig of ofield.directiveSigs) {
        if (!tfield.directiveSigs.has(sig)) {
          fails.push(`${label}: field '${name}.${fieldName}' missing directive @${sig}`);
        }
      }
      for (const sig of tfield.directiveSigs) {
        if (!ofield.directiveSigs.has(sig)) {
          extra(`${label}: field '${name}.${fieldName}' has extra directive @${sig} (not in original)`);
        }
      }
    }
    for (const fieldName of target.fields.keys()) {
      if (!orig.fields.has(fieldName)) {
        extra(`${label}: target adds field '${name}.${fieldName}' (not in original)`);
      }
    }
  }

  for (const name of to.types.keys()) {
    if (!from.types.has(name)) {
      extra(`${label}: target adds type '${name}' (not in original)`);
    }
  }

  for (const [name, keys] of from.entityKeys) {
    const targetKeys = to.entityKeys.get(name) ?? new Set();
    for (const k of keys) {
      counts.keys += 1;
      if (!targetKeys.has(k)) {
        fails.push(`${label}: entity '${name}' missing @key(fields: "${k.replaceAll(" ", " ")}")`);
      }
    }
    for (const k of targetKeys) {
      if (!keys.has(k)) {
        extra(`${label}: entity '${name}' has extra @key in target: "${k}"`);
      }
    }
  }

  return { fails, warns, counts };
}

// ─── fidelity metrics & #495 survival ─────────────────────────────────────────

function emptyMetrics() {
  return {
    types: { orig: 0, preserved: 0 },
    extensions: { orig: 0, preserved: 0 },
    fields: { orig: 0, preserved: 0 },
    args: { orig: 0, preserved: 0 },
    defaults: { orig: 0, preserved: 0 },
    keys: { orig: 0, preserved: 0 },
    enumValues: { orig: 0, preserved: 0 },
    descriptions: { orig: 0, preserved: 0 },
    directives: new Map(), // directive name -> { orig, preserved } instance counts
  };
}

/** Count one directive instance by signature; `preserved` = found in target. */
function bumpDirective(metrics, sig, preserved) {
  const name = sig.slice(0, sig.indexOf("("));
  const rec = metrics.directives.get(name) ?? { orig: 0, preserved: 0 };
  rec.orig += 1;
  if (preserved) rec.preserved += 1;
  metrics.directives.set(name, rec);
}

/**
 * Coverage metrics of `orig` surviving into `regen` (both from extractModel):
 * types (kind + extension-ness), fields (type), args (name/type/default),
 * @key sets, per-directive-instance signatures, enum values, descriptions.
 */
function computeMetrics(orig, regen) {
  const m = emptyMetrics();
  // Denominators stay stable even when a type or field is missing entirely,
  // so the coverage % stays honest in failure runs (a dropped type drops the
  // preserved counts of its fields/directives, not the counts themselves).
  for (const [name, o] of orig.types) {
    m.types.orig += 1;
    if (o.isExtension) m.extensions.orig += 1;
    const t = regen.types.get(name);
    if (t && t.kind === o.kind && t.isExtension === o.isExtension) {
      m.types.preserved += 1;
      if (o.isExtension) m.extensions.preserved += 1;
    }
    if (o.description != null) {
      m.descriptions.orig += 1;
      if (t?.description === o.description) m.descriptions.preserved += 1;
    }
    for (const sig of o.typeDirectives) bumpDirective(m, sig, t ? t.typeDirectives.has(sig) : false);
    if (o.enumValues) {
      for (const v of o.enumValues) {
        m.enumValues.orig += 1;
        if (t?.enumValues?.has(v)) m.enumValues.preserved += 1;
      }
    }
    for (const [fieldName, of] of o.fields) {
      m.fields.orig += 1;
      const tf = t?.fields.get(fieldName);
      if (tf && tf.type === of.type) m.fields.preserved += 1;
      if (of.description != null) {
        m.descriptions.orig += 1;
        if (tf?.description === of.description) m.descriptions.preserved += 1;
      }
      for (const oa of of.args) {
        m.args.orig += 1;
        const ta = tf?.args.find((a) => a.name === oa.name);
        if (ta && ta.type === oa.type && (ta.defaultValue ?? null) === (oa.defaultValue ?? null)) {
          m.args.preserved += 1;
        }
        if (oa.defaultValue != null) {
          m.defaults.orig += 1;
          if (ta && (ta.defaultValue ?? null) === oa.defaultValue) m.defaults.preserved += 1;
        }
      }
      for (const sig of of.directiveSigs) bumpDirective(m, sig, tf ? tf.directiveSigs.has(sig) : false);
    }
  }
  for (const [name, keys] of orig.entityKeys) {
    const targetKeys = regen.entityKeys.get(name) ?? new Set();
    for (const k of keys) {
      m.keys.orig += 1;
      if (targetKeys.has(k)) m.keys.preserved += 1;
    }
  }
  return m;
}

function mergeMetrics(a, b) {
  if (!a) return b;
  const out = emptyMetrics();
  for (const key of ["types", "extensions", "fields", "args", "defaults", "keys", "enumValues", "descriptions"]) {
    out[key].orig = a[key].orig + b[key].orig;
    out[key].preserved = a[key].preserved + b[key].preserved;
  }
  for (const name of new Set([...a.directives.keys(), ...b.directives.keys()])) {
    const x = a.directives.get(name) ?? { orig: 0, preserved: 0 };
    const y = b.directives.get(name) ?? { orig: 0, preserved: 0 };
    out.directives.set(name, { orig: x.orig + y.orig, preserved: x.preserved + y.preserved });
  }
  return out;
}

/**
 * #495 survival assertions — deliberately independent of diffModels (a second
 * code path proving the excludeTypes / includeOperationalTypes /
 * excludeTypeSuffixes workarounds hold):
 *   1. every original type survives the round trip at all;
 *   2. every operation type the converter's DEFAULT options silently drop
 *      (DEFAULT_DROPPED_TYPES) is present with unchanged kind + extension-ness.
 */
function checkSurvival(service, orig, regen) {
  const fails = [];
  const notes = [];
  for (const name of orig.types.keys()) {
    if (!regen.types.has(name)) {
      fails.push(`${service}: type '${name}' dropped in round trip (#495 workaround failed)`);
    }
  }
  for (const name of DEFAULT_DROPPED_TYPES[service] ?? []) {
    const o = orig.types.get(name);
    if (!o) {
      fails.push(`${service}: verifier bookkeeping — '${name}' listed as default-dropped but absent from original`);
      continue;
    }
    const t = regen.types.get(name);
    if (!t) {
      fails.push(`${service}: operation type '${name}' silently dropped by converter defaults (#495)`);
    } else if (t.kind !== o.kind || t.isExtension !== o.isExtension) {
      fails.push(
        `${service}: operation type '${name}' survived but semantics drifted (kind ${o.kind}→${t.kind}, extension ${o.isExtension}→${t.isExtension})`,
      );
    } else {
      notes.push(`${service}.${name}${t.isExtension ? " (extend)" : ""}`);
    }
  }
  return { fails, notes };
}

// ─── supergraph checks ─────────────────────────────────────────────────────────

function checkSupergraph(supergraphSdl) {
  const fails = [];
  const doc = parse(supergraphSdl);

  // join__Graph enum value -> service name (e.g. ACCOUNTS -> accounts)
  const graphNames = new Map();
  for (const def of doc.definitions) {
    if (def.kind === Kind.ENUM_TYPE_DEFINITION && def.name.value === "join__Graph") {
      for (const value of def.values ?? []) {
        const dir = (value.directives ?? []).find((d) => d.name.value === "join__graph");
        const nameArg = (dir?.arguments ?? []).find((a) => a.name.value === "name");
        if (nameArg?.value?.kind === Kind.STRING) {
          graphNames.set(value.name.value, nameArg.value.value);
        }
      }
    }
  }

  const entityKeys = new Map(); // typeName -> Set<"service|key">
  const fieldSemantics = new Map(); // "Type.field" -> Set<sig>
  const rootFields = new Set();

  for (const def of doc.definitions) {
    if (def.kind !== Kind.OBJECT_TYPE_DEFINITION && def.kind !== Kind.OBJECT_TYPE_EXTENSION) continue;
    const typeName = def.name.value;

    for (const d of def.directives ?? []) {
      if (d.name.value !== "join__type") continue;
      const graphArg = (d.arguments ?? []).find((a) => a.name.value === "graph");
      const keyArg = (d.arguments ?? []).find((a) => a.name.value === "key");
      const graphEnum = graphArg?.value?.value;
      const service = graphNames.get(graphEnum) ?? graphEnum;
      if (keyArg && service && typeof keyArg.value.value === "string") {
        if (!entityKeys.has(typeName)) entityKeys.set(typeName, new Set());
        entityKeys.get(typeName).add(`${service}|${keyArg.value.value}`);
      }
    }

    for (const field of def.fields ?? []) {
      for (const d of field.directives ?? []) {
        if (d.name.value !== "join__field") continue;
        const requiresArg = (d.arguments ?? []).find((a) => a.name.value === "requires");
        const providesArg = (d.arguments ?? []).find((a) => a.name.value === "provides");
        if (requiresArg || providesArg) {
          const id = `${typeName}.${field.name.value}`;
          if (!fieldSemantics.has(id)) fieldSemantics.set(id, new Set());
          if (requiresArg) fieldSemantics.get(id).add(`requires:${requiresArg.value.value}`);
          if (providesArg) fieldSemantics.get(id).add(`provides:${providesArg.value.value}`);
        }
      }
      if (ROOT_TYPES.has(typeName)) rootFields.add(`${typeName}.${field.name.value}`);
    }
  }

  const expectedKeys = {
    User: ["accounts|id", "reviews|id"],
    Product: ["inventory|upc", "products|upc", "reviews|upc"],
    Review: ["reviews|id"],
  };
  for (const [typeName, expected] of Object.entries(expectedKeys)) {
    const actual = entityKeys.get(typeName) ?? new Set();
    for (const e of expected) {
      if (!actual.has(e)) {
        fails.push(`supergraph: entity '${typeName}' missing @join__type key "${e}" (has: ${[...actual].join(", ") || "none"})`);
      }
    }
  }

  for (const rf of ["Query.me", "Query.topProducts", "Mutation.setPrice", "Subscription.updatedPrice"]) {
    if (!rootFields.has(rf)) fails.push(`supergraph: missing root field ${rf}`);
  }

  const expectedFieldSemantics = {
    "Product.shippingEstimate": "requires:price weight",
    "Review.author": "provides:username",
  };
  for (const [id, sig] of Object.entries(expectedFieldSemantics)) {
    const set = fieldSemantics.get(id) ?? new Set();
    if (!set.has(sig)) {
      fails.push(`supergraph: ${id} lost federation semantics ${sig} (has: ${[...set].join(", ") || "none"})`);
    }
  }

  return { fails, stats: { entityKeys, rootFields, fieldSemantics } };
}

// ─── pipeline ──────────────────────────────────────────────────────────────────

async function main() {
  console.log("WunderGraph-style supergraph example — round-trip verification");
  console.log("=".repeat(72));
  if (WRITE) console.log("mode: --write (generated/ will be refreshed on success)");

  const converter = new Converter();

  // [1] convert schemas -> SDL, [2] parse
  const regenerated = new Map(); // service -> { sdl, model }
  const originals = new Map(); // service -> { sdl, model }

  console.log(`\n[1/6] converting schemas/ → SDL via @json-schema-x-graphql/core (${SUBGRAPHS.length} subgraphs)`);
  for (const service of SUBGRAPHS) {
    const schemaPath = join(HERE, "schemas", `${service}.json`);
    const jsonSchema = JSON.parse(readFileSync(schemaPath, "utf8"));
    const result = await converter.convert({ jsonSchema, options: CONVERTER_OPTIONS });
    if (!result.success || !result.output) {
      failures.push(`${service}: conversion failed: ${JSON.stringify(result.diagnostics ?? result)}`);
      continue;
    }
    regenerated.set(service, { sdl: result.output, model: null });
    console.log(`  ✓ ${service}: converted (${result.output.length} bytes SDL)`);
  }

  console.log("\n[2/6] parsing regenerated + original SDL (graphql parse)");
  for (const [service, rec] of regenerated) {
    try {
      rec.model = extractModel(parse(rec.sdl));
      console.log(`  ✓ ${service}: regenerated SDL parses (${rec.model.types.size} types)`);
    } catch (err) {
      failures.push(`${service}: regenerated SDL failed to parse: ${err.message}`);
    }
    const originalPath = join(HERE, "original", `${service}.graphql`);
    try {
      const sdl = readFileSync(originalPath, "utf8");
      originals.set(service, { sdl, model: extractModel(parse(sdl)) });
      console.log(`  ✓ ${service}: original SDL parses (${originals.get(service).model.types.size} types)`);
    } catch (err) {
      failures.push(`${service}: original SDL failed to load/parse: ${err.message}`);
    }
  }

  // [3] Apollo subgraph validation (same package as validate-graphql.ts)
  console.log("\n[3/6] validating regenerated subgraphs with @apollo/subgraph buildSubgraphSchema");
  for (const [service, rec] of regenerated) {
    if (!rec.model) continue;
    try {
      buildSubgraphSchema(parse(rec.sdl));
      console.log(`  ✓ ${service}: valid Federation subgraph`);
    } catch (err) {
      failures.push(`${service}: @apollo/subgraph buildSubgraphSchema failed: ${err.message}`);
    }
  }

  // [4] compose supergraph (same tooling as scripts/validate-composition-drift.js)
  console.log("\n[4/6] composing supergraph via @theguild/federation-composition");
  let supergraphSdl = null;
  if (failures.length === 0) {
    const services = SUBGRAPHS.map((name) => ({ name, typeDefs: parse(regenerated.get(name).sdl) }));
    const composed = composeServices(services);
    if (composed.errors?.length) {
      for (const err of composed.errors) failures.push(`composition: ${err.message}`);
    } else {
      supergraphSdl = composed.supergraphSdl;
      try {
        parse(supergraphSdl);
        console.log(`  ✓ composed supergraph parses (${supergraphSdl.length} bytes)`);
      } catch (err) {
        failures.push(`supergraph SDL failed to parse: ${err.message}`);
      }
    }
  } else {
    console.log("  (skipped — earlier failures)");
  }

  // [5] semantic fidelity: original ⊆ regenerated (+ #495 survival + metrics)
  console.log("\n[5/6] semantic fidelity + #495 survival: original/*.graphql vs regenerated SDL");
  let totals = { types: 0, fields: 0, keys: 0 };
  let metricsTotals = null;
  for (const service of SUBGRAPHS) {
    const orig = originals.get(service);
    const regen = regenerated.get(service);
    if (!orig?.model || !regen?.model) continue;
    const { fails, warns, counts } = diffModels(service, orig.model, regen.model, { strict: false });
    failures.push(...fails);
    warnings.push(...warns);
    totals.types += counts.types;
    totals.fields += counts.fields;
    totals.keys += counts.keys;

    // #495 survival: every original type present; the operation types the
    // converter defaults would drop present with unchanged semantics.
    const surv = checkSurvival(service, orig.model, regen.model);
    failures.push(...surv.fails);
    for (const f of surv.fails) console.log(`      FAIL ${f}`);
    for (const n of surv.notes) console.log(`      ✓ survived #495 default-drop: ${n}`);

    // per-subgraph coverage metrics
    const m = computeMetrics(orig.model, regen.model);
    metricsTotals = mergeMetrics(metricsTotals, m);
    const status = fails.length === 0 && surv.fails.length === 0 ? "✓" : "✗";
    console.log(
      `  ${status} ${service}: ${m.types.preserved}/${m.types.orig} types, ` +
        `${m.fields.preserved}/${m.fields.orig} fields, ${m.keys.preserved}/${m.keys.orig} entity keys` +
        (fails.length ? ` — ${fails.length} FAILURES` : ""),
    );
    for (const f of fails) console.log(`      FAIL ${f}`);
    for (const w of warns) console.log(`      WARN ${w}`);
  }

  // [6] supergraph-level semantics
  console.log("\n[6/6] supergraph semantic checks");
  if (supergraphSdl) {
    const { fails, stats } = checkSupergraph(supergraphSdl);
    failures.push(...fails);
    for (const f of fails) console.log(`      FAIL ${f}`);
    if (fails.length === 0) {
      const keySummary = [...stats.entityKeys.entries()]
        .map(([t, keys]) => `${t}:{${[...keys].join(",")}}`)
        .join(" ");
      console.log(`  ✓ entity keys after composition: ${keySummary}`);
      console.log(`  ✓ root fields after composition: ${[...stats.rootFields].sort().join(", ")}`);
      console.log(`  ✓ @requires/@provides survived composition`);
    }
  } else {
    console.log("  (skipped — composition failed)");
  }

  // artifact freshness (default mode only)
  if (!WRITE && supergraphSdl) {
    console.log("\n[extra] generated/ artifact freshness (vs in-memory regeneration)");
    for (const service of SUBGRAPHS) {
      const artifactPath = join(HERE, "generated", `${service}.graphql`);
      if (!existsSync(artifactPath)) {
        warnings.push(`generated/${service}.graphql missing — run with --write to create it`);
        console.log(`  ! generated/${service}.graphql missing`);
        continue;
      }
      try {
        const artifactModel = extractModel(parse(readFileSync(artifactPath, "utf8")));
        const mem = regenerated.get(service).model;
        const a = diffModels(`${service}/artifact`, mem, artifactModel, { strict: true });
        const b = diffModels(`${service}/artifact`, artifactModel, mem, { strict: true });
        const fails = [...a.fails, ...b.fails];
        if (fails.length) {
          failures.push(...fails.map((f) => `stale artifact: ${f}`));
          console.log(`  ✗ generated/${service}.graphql is stale`);
          for (const f of fails) console.log(`      FAIL ${f}`);
        } else {
          console.log(`  ✓ generated/${service}.graphql matches`);
        }
      } catch (err) {
        failures.push(`generated/${service}.graphql unreadable: ${err.message}`);
      }
    }
    const supergraphPath = join(HERE, "generated", "supergraph.graphql");
    if (!existsSync(supergraphPath)) {
      warnings.push("generated/supergraph.graphql missing — run with --write to create it");
      console.log("  ! generated/supergraph.graphql missing");
    } else {
      try {
        const artifactSg = parse(readFileSync(supergraphPath, "utf8"));
        const liveSg = parse(supergraphSdl);
        const a = diffModels("supergraph", extractModel(liveSg), extractModel(artifactSg), { strict: true });
        const b = diffModels("supergraph", extractModel(artifactSg), extractModel(liveSg), { strict: true });
        const fails = [...a.fails, ...b.fails];
        if (fails.length) {
          failures.push(...fails.map((f) => `stale artifact: ${f}`));
          console.log("  ✗ generated/supergraph.graphql is stale");
          for (const f of fails) console.log(`      FAIL ${f}`);
        } else {
          console.log("  ✓ generated/supergraph.graphql matches");
        }
      } catch (err) {
        failures.push(`generated/supergraph.graphql unreadable: ${err.message}`);
      }
    }
  }

  // --write: refresh artifacts (only when everything passed)
  if (WRITE) {
    if (failures.length > 0) {
      console.log("\n--write aborted: refusing to refresh generated/ while checks fail");
    } else {
      console.log("\nwriting generated/ artifacts");
      for (const service of SUBGRAPHS) {
        const header = `# Regenerated from schemas/${service}.json by verify.mjs --write\n# (source of truth: schemas/${service}.json — do not edit by hand)\n\n`;
        const sdl = regenerated.get(service).sdl;
        writeFileSync(join(HERE, "generated", `${service}.graphql`), header + (sdl.endsWith("\n") ? sdl : sdl + "\n"), "utf8");
        console.log(`  ✓ generated/${service}.graphql`);
      }
      writeFileSync(join(HERE, "generated", "supergraph.graphql"), supergraphSdl.endsWith("\n") ? supergraphSdl : supergraphSdl + "\n", "utf8");
      console.log("  ✓ generated/supergraph.graphql");
    }
  }

  // fidelity metrics summary
  if (metricsTotals) {
    console.log("\n── round-trip fidelity metrics (original/*.graphql → regenerated SDL) ──\n");
    const pct = (p, o) => (o === 0 ? "n/a" : `${((100 * p) / o).toFixed(1)}%`);
    const row = (label, preserved, origCount) =>
      console.log(
        `  ${label.padEnd(36)}${String(origCount).padStart(9)}${String(preserved).padStart(11)}  ${pct(preserved, origCount).padStart(7)}`,
      );
    console.log(
      `  ${"metric".padEnd(36)}${"original".padStart(9)}${"preserved".padStart(11)}  ${"coverage".padStart(7)}`,
    );
    row("types", metricsTotals.types.preserved, metricsTotals.types.orig);
    row("  extension declarations", metricsTotals.extensions.preserved, metricsTotals.extensions.orig);
    row("fields", metricsTotals.fields.preserved, metricsTotals.fields.orig);
    row("field arguments", metricsTotals.args.preserved, metricsTotals.args.orig);
    row("argument defaults", metricsTotals.defaults.preserved, metricsTotals.defaults.orig);
    row("@key entities", metricsTotals.keys.preserved, metricsTotals.keys.orig);
    for (const name of [...metricsTotals.directives.keys()].sort()) {
      const d = metricsTotals.directives.get(name);
      row(`@${name} (instances)`, d.preserved, d.orig);
    }
    row("enum values", metricsTotals.enumValues.preserved, metricsTotals.enumValues.orig);
    row("descriptions", metricsTotals.descriptions.preserved, metricsTotals.descriptions.orig);
  }

  // summary
  console.log("\n" + "=".repeat(72));
  for (const w of warnings) console.log(`WARN  ${w}`);
  if (failures.length > 0) {
    console.log(`\nFAIL — ${failures.length} check(s) failed:`);
    for (const f of failures) console.log(`  ${f}`);
    process.exit(1);
  }
  if (metricsTotals) {
    const pc = (p, o) => (o === 0 ? "n/a" : `${((100 * p) / o).toFixed(1)}%`);
    console.log(
      `PASS — ${SUBGRAPHS.length} subgraphs round-tripped: ` +
        `${metricsTotals.types.preserved}/${metricsTotals.types.orig} types (${pc(metricsTotals.types.preserved, metricsTotals.types.orig)}), ` +
        `${metricsTotals.fields.preserved}/${metricsTotals.fields.orig} fields (${pc(metricsTotals.fields.preserved, metricsTotals.fields.orig)}), ` +
        `${metricsTotals.keys.preserved}/${metricsTotals.keys.orig} @keys (${pc(metricsTotals.keys.preserved, metricsTotals.keys.orig)}); ` +
        `supergraph composed and checked.`,
    );
  } else {
    console.log(
      `PASS — ${SUBGRAPHS.length} subgraphs round-tripped: ${totals.types} types, ${totals.fields} fields, ${totals.keys} entity keys verified; supergraph composed and checked.`,
    );
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("verify.mjs crashed:", err);
  process.exit(1);
});

#!/usr/bin/env node
/**
 * verify.mjs — hermetic round-trip verification for the Apollo federation
 * supergraph showcase (examples/supergraph-showcase/apollo).
 *
 * Run from the worktree root:
 *
 *   node examples/supergraph-showcase/apollo/verify.mjs         # verify only (read-only)
 *   node examples/supergraph-showcase/apollo/verify.mjs --write # verify + refresh generated/
 *
 * Pipeline (all in-memory except the artifact freshness comparisons):
 *
 *  1. Convert each `schemas/*.json` with the Node converter (`Converter` from
 *     the workspace package `@json-schema-x-graphql/core`, i.e.
 *     `converters/node/dist/converter.js`, imported by relative path because
 *     the workspace root's node_modules does not link workspace packages).
 *     Converter options are passed EXPLICITLY (see CONVERTER_OPTIONS) so the
 *     converter's silent default type drops (tracked in #495) cannot lose
 *     data: `includeOperationalTypes: true` rescues the root `Query`, and
 *     `excludeTypes: []` / `excludeTypeSuffixes: []` clear the default
 *     exclusion lists entirely.
 *  2. `graphql`-parse every regenerated SDL — it must not throw.
 *  3. Semantic fidelity, original (`original/*.graphql`) vs regenerated:
 *     every original type present with the same kind, every original field
 *     present with the same type, arguments, and directive semantics, and
 *     every `@key` entity keeping its key fields (including `resolvable`).
 *     Byte equality is NOT expected — field ordering and docstrings may
 *     differ; type/field/directive sets are compared semantically.
 *  4. Artifact freshness: the regenerated SDL must byte-match
 *     `generated/*.graphql`, and the freshly composed supergraph must
 *     byte-match `generated/supergraph.graphql`. With `--write` the artifacts
 *     are refreshed from the fresh output instead — writes go to `generated/`
 *     only, and only when every check so far has passed.
 *  5. Composition: compose the regenerated subgraphs with
 *     `@theguild/federation-composition` — the same tooling this repo's
 *     `scripts/validate-federation-composition.js` and
 *     `scripts/validate-composition-drift.js` use — and spot-check that the
 *     supergraph carries the federation semantics (non-resolvable Product
 *     stub in `reviews`, `@requires` on `shippingEstimate`).
 *  6. Fidelity metrics (summary): type coverage %, field coverage %, and
 *     enum / description / @key preservation counts, original vs regenerated,
 *     per subgraph and total. Plus explicit "rescue" assertions: types the
 *     converter defaults would silently drop (#495) must survive the round
 *     trip (e.g. `Query` in products).
 *
 * Composition note: the converter deliberately does NOT inject Federation
 * directive definitions into its output (Node/Rust parity). `@theguild`
 * therefore needs the standard Federation 2 `@link` preamble added before
 * parsing — exactly what a subgraph server library (e.g. `@apollo/subgraph`)
 * does at schema-build time. v2.3 is used because the pinned composer
 * (0.28.0) rejects newer versions (v2.15 → "Invalid version") and v2.3
 * matches the repo's existing join/v0.3 supergraph baselines. See README.md.
 *
 * Exit code: 0 on pass, 1 on failure (with a diff-style report).
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, Kind } from "graphql";
import { composeServices } from "@theguild/federation-composition";
import { Converter } from "../../../converters/node/dist/converter.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIGINAL_DIR = path.join(HERE, "original");
const SCHEMAS_DIR = path.join(HERE, "schemas");
const GENERATED_DIR = path.join(HERE, "generated");

const SUBGRAPHS = ["products", "inventory", "shipping", "reviews"];

// `--write` refreshes generated/*.graphql + generated/supergraph.graphql from
// the fresh converter output / composition. Without it the run is read-only
// (hermetic): artifacts are only compared, never written.
const WRITE = process.argv.includes("--write");

// Converter options are passed EXPLICITLY (never rely on converter defaults)
// so the silent default drops tracked in #495 cannot lose data:
//   - includeOperationalTypes: true — the converter excludes root operation
//     types (Query/Mutation/Subscription) by default; products has a Query.
//   - excludeTypes: [] — clears the default [Query, Mutation, Subscription,
//     PageInfo] exclusion list (a PageInfo type would otherwise drop silently
//     even with includeOperationalTypes, which only rescues the three
//     operation types).
//   - excludeTypeSuffixes: [] — clears the default suffix exclusion list
//     (Filter, Sort, SortInput, FilterInput, Connection, Edge, Payload, Args),
//     which applies regardless of includeOperationalTypes.
// No *Connection/*Edge types exist in this example's originals today; the
// empty lists make full preservation a property of the explicit options, not
// of luck. See README.md §5 ("worked around") for the per-option rationale.
const CONVERTER_OPTIONS = {
  federationVersion: "V2",
  includeFederationDirectives: true,
  includeOperationalTypes: true,
  excludeTypes: [],
  excludeTypeSuffixes: [],
};

// Types the converter's DEFAULTS would silently drop (#495) that this
// example's explicit CONVERTER_OPTIONS rescue. Each must survive the round
// trip — asserted explicitly below, independent of the general semantic
// comparison.
const DEFAULT_DROP_RESCUES = [
  {
    subgraph: "products",
    typeName: "Query",
    droppedBy:
      "default excludeTypes [Query, Mutation, Subscription, PageInfo] + includeOperationalTypes=false",
  },
];

const FEDERATION_LINK =
  'extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", ' +
  'import: ["@key", "@shareable", "@external", "@provides", "@requires"])';

// ---------------------------------------------------------------------------
// Failure collection
// ---------------------------------------------------------------------------

const failures = [];
const infos = [];

function fail(scope, message) {
  failures.push(`FAIL [${scope}] ${message}`);
}

function info(message) {
  infos.push(`INFO  ${message}`);
}

// ---------------------------------------------------------------------------
// SDL semantic extraction (pure AST walk — no schema validation, so unknown
// federation directives like @key/@external do not need definitions)
// ---------------------------------------------------------------------------

const TYPE_DEF_KINDS = new Set([
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INTERFACE_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.ENUM_TYPE_DEFINITION,
  Kind.UNION_TYPE_DEFINITION,
  Kind.SCALAR_TYPE_DEFINITION,
]);

/**
 * Normalize a directive AST node into a canonical comparable string:
 *   @key(fields: "id", resolvable: false)
 * Argument values are kept verbatim (trimmed); argument order is sorted so
 * `@key(resolvable: false, fields: "id")` and `@key(fields: "id", resolvable: false)`
 * compare equal.
 */
function normalizeDirective(node) {
  if (!node) return "";
  const args = (node.arguments ?? [])
    .map((arg) => {
      const value = printValue(arg.value);
      return `${arg.name.value}: ${value}`;
    })
    .sort();
  return args.length > 0
    ? `@${node.name.value}(${args.join(", ")})`
    : `@${node.name.value}`;
}

/** Print a graphql-value AST node back to a normalized string. */
function printValue(node) {
  switch (node.kind) {
    case Kind.STRING:
    case Kind.BOOLEAN:
    case Kind.INT:
    case Kind.FLOAT:
      return node.value;
    case Kind.NULL:
      return "null";
    case Kind.ENUM:
      return node.name;
    case Kind.LIST:
      return `[${node.values.map(printValue).join(", ")}]`;
    case Kind.OBJECT:
      return `{${node.fields
        .map((f) => `${f.name.value}: ${printValue(f.value)}`)
        .sort()
        .join(", ")}}`;
    default:
      return "<unsupported>";
  }
}

function typeNodeToString(node) {
  switch (node.kind) {
    case Kind.NON_NULL_TYPE:
      return `${typeNodeToString(node.type)}!`;
    case Kind.LIST_TYPE:
      return `[${typeNodeToString(node.type)}]`;
    case Kind.NAMED_TYPE:
      return node.name.value;
    default:
      return "<unsupported>";
  }
}

/**
 * Extract a semantic snapshot of an SDL document:
 *   Map<typeName, {
 *     kind: string,
 *     description: string | null,                // type-level docstring
 *     directives: string[],                      // normalized, sorted
 *     fields: Map<fieldName, {
 *       type: string,
 *       description: string | null,              // field-level docstring
 *       args: Map<argName, string>,              // normalized arg type strings
 *       directives: string[],                    // normalized, sorted
 *     }>,
 *   }>
 * `extend type X` blocks are merged into X (none exist in this example, but
 * the converter can emit Fed1-style extends, so handle them defensively).
 */
function extractTypes(sdl, scope) {
  let document;
  try {
    document = parse(sdl);
  } catch (error) {
    fail(scope, `SDL failed to parse: ${error.message}`);
    return null;
  }

  const types = new Map();

  const ensureType = (name) => {
    if (!types.has(name)) {
      types.set(name, {
        kind: null,
        description: null,
        directives: [],
        fields: new Map(),
      });
    }
    return types.get(name);
  };

  const applyDirectives = (target, directiveNodes) => {
    for (const node of directiveNodes ?? []) {
      target.directives.push(normalizeDirective(node));
    }
    target.directives.sort();
  };

  for (const definition of document.definitions) {
    if (definition.kind === Kind.SCHEMA_DEFINITION) {
      // schema { ... } — not part of per-type fidelity
      continue;
    }
    if (
      definition.kind === Kind.OBJECT_TYPE_EXTENSION ||
      definition.kind === Kind.INTERFACE_TYPE_EXTENSION
    ) {
      const entry = ensureType(definition.name.value);
      applyDirectives(entry, definition.directives);
      for (const field of definition.fields ?? []) {
        addField(entry, field);
      }
      continue;
    }
    if (!TYPE_DEF_KINDS.has(definition.kind)) {
      continue; // schema extensions, type system definitions, etc.
    }

    const name = definition.name.value;
    const entry = ensureType(name);
    if (entry.kind === null) {
      entry.kind = definition.kind.replace(/_TYPE_DEFINITION$/, "");
    }
    const description = definition.description?.value ?? null;
    if (description !== null) {
      entry.description = description;
    }
    applyDirectives(entry, definition.directives);

    if (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
        definition.kind === Kind.INTERFACE_TYPE_DEFINITION ||
        definition.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION) {
      for (const field of definition.fields ?? []) {
        addField(entry, field);
      }
    } else if (definition.kind === Kind.ENUM_TYPE_DEFINITION) {
      for (const value of definition.values ?? []) {
        const fieldEntry = {
          type: "ENUM_VALUE",
          description: value.description?.value ?? null,
          args: new Map(),
          directives: [],
        };
        applyDirectives(fieldEntry, value.directives);
        entry.fields.set(value.name.value, fieldEntry);
      }
    } else if (definition.kind === Kind.UNION_TYPE_DEFINITION) {
      entry.fields.set(
        "__unionMembers",
        {
          type: definition.types.map(typeNodeToString).sort().join(" | "),
          description: null,
          args: new Map(),
          directives: [],
        },
      );
    }
  }

  function addField(typeEntry, field) {
    const fieldEntry = {
      type: typeNodeToString(field.type),
      description: field.description?.value ?? null,
      args: new Map(),
      directives: [],
    };
    for (const arg of field.arguments ?? []) {
      fieldEntry.args.set(
        arg.name.value,
        typeNodeToString(arg.type),
      );
    }
    applyDirectives(fieldEntry, field.directives);
    typeEntry.fields.set(field.name.value, fieldEntry);
  }

  return types;
}

/** Extract @key specs (normalized arg strings) for a type entry. */
function keySpecs(typeEntry) {
  return typeEntry.directives
    .filter((d) => d.startsWith("@key("))
    .sort();
}

// ---------------------------------------------------------------------------
// Semantic comparison
// ---------------------------------------------------------------------------

function compareTypeSets(scope, originalTypes, regenTypes) {
  for (const [typeName, orig] of originalTypes) {
    const regen = regenTypes.get(typeName);
    if (!regen) {
      fail(scope, `type '${typeName}' present in original but MISSING from regenerated output`);
      continue;
    }
    if (orig.kind !== regen.kind) {
      fail(scope, `type '${typeName}' kind mismatch: original ${orig.kind} vs regenerated ${regen.kind}`);
    }

    // Type-level directives (semantics: normalized sets must be equal).
    const origDir = orig.directives.join(" ");
    const regenDir = regen.directives.join(" ");
    if (origDir !== regenDir) {
      fail(
        scope,
        `type '${typeName}' directives differ:\n` +
          `        original:     ${origDir || "(none)"}\n` +
          `        regenerated:  ${regenDir || "(none)"}`,
      );
    }

    // @key entity fidelity (explicit check, per task requirement).
    const origKeys = keySpecs(orig);
    const regenKeys = keySpecs(regen);
    if (
      origKeys.join(" ") !== regenKeys.join(" ")
    ) {
      fail(
        scope,
        `@key mismatch on entity '${typeName}':\n` +
          `        original:     ${origKeys.join(", ") || "(not an entity)"}\n` +
          `        regenerated:  ${regenKeys.join(", ") || "(not an entity)"}`,
      );
    }

    // Fields.
    for (const [fieldName, origField] of orig.fields) {
      const regenField = regen.fields.get(fieldName);
      if (!regenField) {
        fail(scope, `field '${typeName}.${fieldName}' present in original but MISSING from regenerated output`);
        continue;
      }
      if (origField.type !== regenField.type) {
        fail(
          scope,
          `field '${typeName}.${fieldName}' type mismatch: original '${origField.type}' vs regenerated '${regenField.type}'`,
        );
      }
      const origArgs = [...origField.args.entries()].sort();
      const regenArgs = [...regenField.args.entries()].sort();
      if (JSON.stringify(origArgs) !== JSON.stringify(regenArgs)) {
        fail(
          scope,
          `field '${typeName}.${fieldName}' arguments differ:\n` +
            `        original:     ${JSON.stringify(origArgs)}\n` +
            `        regenerated:  ${JSON.stringify(regenArgs)}`,
        );
      }
      if (
        origField.directives.join(" ") !== regenField.directives.join(" ")
      ) {
        fail(
          scope,
          `field '${typeName}.${fieldName}' directives differ:\n` +
            `        original:     ${origField.directives.join(" ") || "(none)"}\n` +
            `        regenerated:  ${regenField.directives.join(" ") || "(none)"}`,
        );
      }
    }

    // Extra fields in the regenerated output are reported, not failed
    // (the task requires original coverage, not exact equality).
    for (const fieldName of regen.fields.keys()) {
      if (!orig.fields.has(fieldName)) {
        info(`[${scope}] regenerated output adds field '${typeName}.${fieldName}' (not in original)`);
      }
    }
  }

  for (const typeName of regenTypes.keys()) {
    if (!originalTypes.has(typeName)) {
      info(`[${scope}] regenerated output adds type '${typeName}' (not in original)`);
    }
  }
}

// ---------------------------------------------------------------------------
// Fidelity metrics (original vs regenerated; preserved/total counts)
// ---------------------------------------------------------------------------

/**
 * Fidelity metrics for one subgraph. Every count is "preserved / present in
 * original":
 *   types        original types with a regenerated counterpart
 *   fields       original fields (non-enum) present in their regenerated type
 *   enums        original enum values preserved in the regenerated enum
 *   descriptions original type-/field-level docstrings preserved verbatim
 *   keys         original @key specs preserved on the same type
 * Presence is what is counted here; the hard semantic equality (type/args/
 * directives/kind) is enforced separately by compareTypeSets.
 */
function fidelityMetrics(originalTypes, regenTypes) {
  const m = {
    types: { total: 0, preserved: 0 },
    fields: { total: 0, preserved: 0 },
    enums: { total: 0, preserved: 0 },
    descriptions: { total: 0, preserved: 0 },
    keys: { total: 0, preserved: 0 },
  };

  for (const [typeName, orig] of originalTypes) {
    const regen = regenTypes.get(typeName);

    m.types.total += 1;
    if (regen) m.types.preserved += 1;

    if (orig.description !== null) {
      m.descriptions.total += 1;
      if (regen && regen.description === orig.description) {
        m.descriptions.preserved += 1;
      }
    }

    const origKeys = keySpecs(orig);
    m.keys.total += origKeys.length;
    if (regen) {
      const regenKeys = keySpecs(regen);
      for (const k of origKeys) {
        if (regenKeys.includes(k)) m.keys.preserved += 1;
      }
    }

    for (const [fieldName, origField] of orig.fields) {
      const isEnumValue = origField.type === "ENUM_VALUE";
      if (!isEnumValue) {
        m.fields.total += 1;
      } else {
        m.enums.total += 1;
      }

      const regenField = regen?.fields.get(fieldName);
      if (!isEnumValue && regenField) m.fields.preserved += 1;
      if (isEnumValue && regen && regen.kind === "ENUM" && regenField) {
        m.enums.preserved += 1;
      }

      if (origField.description !== null) {
        m.descriptions.total += 1;
        if (regenField && regenField.description === origField.description) {
          m.descriptions.preserved += 1;
        }
      }
    }
  }

  return m;
}

function aggregateMetrics(entries) {
  const agg = {
    types: { total: 0, preserved: 0 },
    fields: { total: 0, preserved: 0 },
    enums: { total: 0, preserved: 0 },
    descriptions: { total: 0, preserved: 0 },
    keys: { total: 0, preserved: 0 },
  };
  for (const { metrics } of entries) {
    for (const k of Object.keys(agg)) {
      agg[k].total += metrics[k].total;
      agg[k].preserved += metrics[k].preserved;
    }
  }
  return agg;
}

function pct(preserved, total) {
  return total === 0
    ? "100.0%"
    : `${((preserved / total) * 100).toFixed(1)}%`;
}

function formatMetricsRow(label, m) {
  const cells = [
    `types ${m.types.preserved}/${m.types.total} (${pct(m.types.preserved, m.types.total)})`.padEnd(24),
    `fields ${m.fields.preserved}/${m.fields.total} (${pct(m.fields.preserved, m.fields.total)})`.padEnd(26),
    `enums ${m.enums.preserved}/${m.enums.total}`.padEnd(12),
    `descriptions ${m.descriptions.preserved}/${m.descriptions.total}`.padEnd(20),
    `@key ${m.keys.preserved}/${m.keys.total}`,
  ];
  return `  ${label.padEnd(10)}${cells.join(" ")}`;
}

// ---------------------------------------------------------------------------
// Artifact freshness helpers
// ---------------------------------------------------------------------------

function firstDiffLine(a, b) {
  const aLines = a.split("\n");
  const bLines = b.split("\n");
  const max = Math.max(aLines.length, bLines.length);
  for (let i = 0; i < max; i += 1) {
    if (aLines[i] !== bLines[i]) {
      return `first difference at line ${i + 1}:\n        artifact:  ${JSON.stringify(aLines[i] ?? "<eof>")}\n        fresh:     ${JSON.stringify(bLines[i] ?? "<eof>")}`;
    }
  }
  return "content differs but no line-level difference found";
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const unknownArg = process.argv
    .slice(2)
    .find((a) => a !== "--write");
  if (unknownArg) {
    console.error(
      `unknown argument '${unknownArg}'\nusage: node examples/supergraph-showcase/apollo/verify.mjs [--write]`,
    );
    process.exit(1);
  }

  const converter = new Converter();
  const regenerated = new Map(); // subgraph -> SDL string
  const metricRows = []; // { name, metrics }

  for (const name of SUBGRAPHS) {
    const scope = name;
    const schemaPath = path.join(SCHEMAS_DIR, `${name}.json`);
    const originalPath = path.join(ORIGINAL_DIR, `${name}.graphql`);
    const artifactPath = path.join(GENERATED_DIR, `${name}.graphql`);

    // -- read inputs --------------------------------------------------------
    let jsonSchema;
    let originalSdl;
    try {
      jsonSchema = JSON.parse(readFileSync(schemaPath, "utf8"));
    } catch (error) {
      fail(scope, `cannot read/parse schema ${schemaPath}: ${error.message}`);
      continue;
    }
    try {
      originalSdl = readFileSync(originalPath, "utf8");
    } catch (error) {
      fail(scope, `cannot read original ${originalPath}: ${error.message}`);
      continue;
    }

    // -- 1. convert ---------------------------------------------------------
    const result = await converter.convert({
      jsonSchema,
      options: CONVERTER_OPTIONS,
    });
    if (!result.success || typeof result.output !== "string") {
      fail(
        scope,
        `converter failed: ${JSON.stringify(result.diagnostics ?? result.errors ?? "unknown error")}`,
      );
      continue;
    }
    const regenSdl = result.output;
    regenerated.set(name, regenSdl);

    // -- 2. parse (must not throw) ------------------------------------------
    const originalTypes = extractTypes(originalSdl, scope);
    const regenTypes = extractTypes(regenSdl, scope);
    if (!originalTypes || !regenTypes) {
      continue; // extractTypes already recorded the failure
    }

    // -- 3. semantic fidelity ------------------------------------------------
    compareTypeSets(scope, originalTypes, regenTypes);
    metricRows.push({
      name,
      metrics: fidelityMetrics(originalTypes, regenTypes),
    });

    // -- 3b. rescue assertions (#495): types the defaults would drop --------
    for (const rescue of DEFAULT_DROP_RESCUES) {
      if (rescue.subgraph !== name) continue;
      if (regenTypes.has(rescue.typeName)) {
        info(
          `RESCUE ${name}.${rescue.typeName} survives the round trip ` +
            `(default-drop workaround: includeOperationalTypes: true + ` +
            `excludeTypes: [] / excludeTypeSuffixes: [] — #495)`,
        );
      } else {
        fail(
          scope,
          `rescue assertion failed: '${rescue.typeName}' ` +
            `(would be dropped by ${rescue.droppedBy}) is MISSING from ` +
            `regenerated output`,
        );
      }
    }

    // -- 4. artifact freshness (or queue refresh under --write) --------------
    if (WRITE) {
      // Refresh deferred until every check has passed (see end of main).
      continue;
    }
    try {
      const artifact = readFileSync(artifactPath, "utf8");
      if (artifact !== regenSdl) {
        fail(
          scope,
          `generated/${name}.graphql is STALE — does not match fresh converter output. ${firstDiffLine(artifact, regenSdl)}`,
        );
      }
    } catch (error) {
      fail(scope, `cannot read generated artifact ${artifactPath}: ${error.message}`);
    }
  }

  // -- 5. composition ---------------------------------------------------------
  let composedSdl = null;
  if (regenerated.size === SUBGRAPHS.length) {
    const services = SUBGRAPHS.map((name) => ({
      name,
      // The converter does not inject federation directive definitions
      // (Node/Rust parity); add the standard Fed2 @link preamble so the
      // composer recognizes the subgraph as Federation 2 (see header note).
      typeDefs: parse(`${FEDERATION_LINK}\n${regenerated.get(name)}`),
    }));

    const composed = composeServices(services);
    if (composed.errors && composed.errors.length > 0) {
      fail(
        "composition",
        `supergraph composition failed with ${composed.errors.length} error(s):\n` +
          composed.errors
            .slice(0, 10)
            .map((e) => `        - ${e.message}`)
            .join("\n"),
      );
    } else {
      composedSdl = composed.supergraphSdl;

      // Supergraph artifact freshness (skipped under --write; refreshed below).
      if (!WRITE) {
        try {
          const artifact = readFileSync(
            path.join(GENERATED_DIR, "supergraph.graphql"),
            "utf8",
          );
          if (artifact !== composedSdl) {
            fail(
              "composition",
              `generated/supergraph.graphql is STALE — does not match fresh composition. ${firstDiffLine(artifact, composedSdl)}`,
            );
          }
        } catch (error) {
          fail("composition", `cannot read generated/supergraph.graphql: ${error.message}`);
        }
      }

      // Supergraph semantic spot-checks (federation semantics survived).
      const spotChecks = [
        {
          label: "Product stub in reviews is non-resolvable",
          test: () =>
            /@join__type\(graph: REVIEWS, key: "id", resolvable: false\)/.test(
              composedSdl,
            ),
        },
        {
          label: "shippingEstimate keeps @requires semantics",
          test: () =>
            /shippingEstimate: String @join__field\(graph: SHIPPING, requires: "size weight"\)/.test(
              composedSdl,
            ),
        },
        {
          label: "InStockCount type composed",
          test: () => /type InStockCount\b/.test(composedSdl),
        },
        {
          label: "Review type composed",
          test: () => /type Review\b/.test(composedSdl),
        },
      ];
      for (const check of spotChecks) {
        if (!check.test()) {
          fail("composition", `supergraph spot-check failed: ${check.label}`);
        }
      }
    }
  } else {
    fail("composition", "skipped — one or more subgraphs failed conversion");
  }

  // -- 4b. --write: refresh generated/ only if everything passed --------------
  if (WRITE) {
    if (failures.length > 0) {
      info(
        `--write skipped: ${failures.length} failure(s) above; generated/ left untouched`,
      );
    } else {
      const writeArtifact = (relPath, content) => {
        const abs = path.join(GENERATED_DIR, relPath);
        try {
          writeFileSync(abs, content);
          const back = readFileSync(abs, "utf8");
          if (back !== content) {
            fail("write", `wrote generated/${relPath} but re-read differs`);
          } else {
            info(`wrote generated/${relPath} (${content.length} bytes)`);
          }
        } catch (error) {
          fail("write", `cannot write generated/${relPath}: ${error.message}`);
        }
      };
      for (const [name, sdl] of regenerated) {
        writeArtifact(`${name}.graphql`, sdl);
      }
      if (composedSdl !== null) {
        writeArtifact("supergraph.graphql", composedSdl);
      }
    }
  }

  // -- report ------------------------------------------------------------------
  for (const line of infos) {
    console.log(line);
  }

  if (metricRows.length > 0) {
    console.log(
      "FIDELITY SUMMARY (original vs regenerated; preserved/total):",
    );
    for (const row of metricRows) {
      console.log(formatMetricsRow(row.name, row.metrics));
    }
    console.log(formatMetricsRow("TOTAL", aggregateMetrics(metricRows)));
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) FAILED:\n`);
    for (const line of failures) {
      console.error(line);
    }
    console.error(
      "\nHint: regenerate artifacts with `node examples/supergraph-showcase/apollo/verify.mjs --write` (or the pipeline in README.md §3).",
    );
    process.exit(1);
  }

  const agg = aggregateMetrics(metricRows);
  console.log(
    `PASS  ${SUBGRAPHS.length} subgraphs: ${agg.types.total} types, ${agg.fields.total} fields, ${agg.keys.total} @key spec(s) verified semantically (original vs regenerated).`,
  );
  const artifactClause = WRITE
    ? "artifacts refreshed via --write and byte-verified"
    : "artifacts byte-fresh";
  console.log(
    `PASS  regenerated SDL parses; ${artifactClause}; supergraph composed with @theguild/federation-composition (join/v0.3) + semantic spot-checks.`,
  );
  console.log("RESULT: OK");
  process.exit(0);
}

main().catch((error) => {
  console.error(`verify.mjs crashed: ${error?.stack ?? error}`);
  process.exit(1);
});

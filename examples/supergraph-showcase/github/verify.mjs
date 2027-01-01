#!/usr/bin/env node
/**
 * verify.mjs — hermetic round-trip verification for the GitHub supergraph
 * showcase (examples/supergraph-showcase/github/).
 *
 * Usage (from the worktree root, or anywhere — paths are script-relative):
 *   node examples/supergraph-showcase/github/verify.mjs          # verify only
 *   node examples/supergraph-showcase/github/verify.mjs --write  # verify + regenerate generated/
 *
 * Pipeline under test:
 *   schemas/<domain>.json  --Converter-->  SDL  --parse-->  AST
 *        --composeServices(@theguild/federation-composition)-->  supergraph
 *
 * Checks (all must pass; exit 0 on pass, 1 on fail with a diff report):
 *   A. schema -> SDL round trip: every definition in schemas/<domain>.json
 *      reappears in the regenerated SDL with the same kind, fields
 *      (name/type/arguments), @key fields, @external fields, implements
 *      lists, enum values and scalar declarations. Extension definitions
 *      (x-graphql-federation-extends) reappear as `extend type`.
 *   B. source fidelity: every type/field/argument/enum value in
 *      original/<domain>.graphql (the extracted GitHub SDL subset) is
 *      present in the regenerated SDL with an identical type string, and
 *      every type-level description is preserved verbatim (parsed string
 *      equality — block vs. inline rendering may differ). Byte equality is
 *      NOT expected (formatting may differ); parsed type/field/argument sets
 *      and directive semantics are compared.
 *   C. supergraph semantics: composition succeeds with zero errors; every
 *      entity carries @join__type(key: ...) in each subgraph that declares
 *      or extends it; the cross-domain entity graph matches the documented
 *      decomposition (Repository keyed in all four domains, etc.); interface
 *      implementations survive composition; every Relay pagination shape
 *      (Connection/Edge/PageInfo) and every root field signature survives
 *      into the supergraph Query.
 *   R. rescued types: the 13 (domain, type) pairs that the converter's
 *      default filter options would silently drop (issue #495) are asserted
 *      present in the regenerated SDL, thanks to the explicit options in
 *      CONVERTER_OPTIONS; an informational negative control re-runs the
 *      conversion with converter defaults to prove the drops are real.
 *   X. cross-domain reference closure: every type referenced by
 *      original/<domain>.graphql is either declared locally there, or
 *      present in schemas/<domain>.json — as an entity extension for
 *      cross-domain @key entities, or as a full declaration for
 *      cross-domain value types (enums/scalars/interfaces).
 *
 * A per-domain fidelity summary (type/field/argument/enum/description/@key/
 * @external/implements preservation counts) is printed on every run.
 *
 * Dependencies: workspace node_modules only (graphql,
 * @theguild/federation-composition, @json-schema-x-graphql/core via the
 * built converters/node dist as a fallback). No network, no writes unless
 * --write is passed.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", ".."); // worktree root

const { parse, print } = require("graphql");
const { composeServices } = require("@theguild/federation-composition");

// The workspace package is not linked into the root node_modules of this
// worktree; prefer the package import when available and fall back to the
// built dist entry (same module the package's main field points at).
let Converter;
try {
  ({ Converter } = await import("@json-schema-x-graphql/core"));
} catch {
  ({ Converter } = await import(
    path.join(ROOT, "converters", "node", "dist", "converter.js")
  ));
}

const WRITE = process.argv.includes("--write");

const DOMAINS = ["repository", "user-org", "issues", "pull-requests"];

// Mirrors examples/mesh-gateway/lib/artifacts.js DEFAULT_CONVERTER_OPTIONS,
// plus excludeTypeSuffixes: [] because GitHub's Relay shapes use the
// Connection/Edge suffixes that the default suffix filter would drop.
const CONVERTER_OPTIONS = {
  includeDescriptions: true,
  preserveFieldOrder: true,
  validate: false,
  inferIds: false,
  federationVersion: "V2",
  includeFederationDirectives: true,
  namingConvention: "GRAPHQL_IDIOMATIC",
  outputFormat: "SDL",
  excludeTypes: [],
  includeOperationalTypes: true,
  excludeTypeSuffixes: [],
};

// Check R: types that the converter's DEFAULT filter options would silently
// drop (issue #495 — no warning, no diagnostic):
//   excludeTypes default         ["Query", "Mutation", "Subscription", "PageInfo"]
//   includeOperationalTypes def. false (drops Query/Mutation/Subscription)
//   excludeTypeSuffixes default  ["Filter", "Sort", "SortInput", "FilterInput",
//                                 "Connection", "Edge", "Payload", "Args"]
// CONVERTER_OPTIONS overrides all three; this is the resulting per-domain list,
// asserted present in the regenerated SDL. (This subset has no Mutation or
// Subscription types — GitHub mutations are out of scope for the demo.)
const RESCUED_TYPES = {
  repository: ["Query", "IssueConnection", "IssueEdge", "PageInfo"],
  "user-org": ["Query", "RepositoryConnection", "RepositoryEdge", "PageInfo"],
  issues: ["Query", "IssueCommentConnection", "IssueCommentEdge", "PageInfo"],
  "pull-requests": ["Query"],
};

// GraphQL spec built-in scalars — never declared in original/ or schemas/.
const BUILTIN_SCALARS = new Set(["Int", "Float", "String", "Boolean", "ID"]);

const failures = [];
function fail(check, message) {
  failures.push({ check, message });
}

// ---------------------------------------------------------------------------
// SDL analysis helpers
// ---------------------------------------------------------------------------

/** Map GraphQL type name -> { def, isExtension } from a parsed document. */
function typesByName(ast) {
  const map = new Map();
  for (const def of ast.definitions) {
    const name = def.name?.value;
    if (!name) continue;
    const isExtension = def.kind.endsWith("Extension");
    const existing = map.get(name);
    if (existing) {
      // Merge extension definitions into one entry (federation allows both).
      existing.defs.push(def);
      existing.isExtension = existing.isExtension || isExtension;
    } else {
      map.set(name, { defs: [def], isExtension });
    }
  }
  return map;
}

function kindLabel(def) {
  switch (def.kind) {
    case "ObjectTypeDefinition":
    case "ObjectTypeExtension":
      return "OBJECT";
    case "InterfaceTypeDefinition":
    case "InterfaceTypeExtension":
      return "INTERFACE";
    case "EnumTypeDefinition":
    case "EnumTypeExtension":
      return "ENUM";
    case "ScalarTypeDefinition":
    case "ScalarTypeExtension":
      return "SCALAR";
    case "UnionTypeDefinition":
    case "UnionTypeExtension":
      return "UNION";
    case "InputObjectTypeDefinition":
    case "InputObjectTypeExtension":
      return "INPUT_OBJECT";
    default:
      return def.kind;
  }
}

/** @key(fields: "...") argument strings, in directive order. */
function keyFieldsOf(def) {
  const keys = [];
  for (const directive of def.directives ?? []) {
    if (directive.name.value !== "key") continue;
    const fieldsArg = (directive.arguments ?? []).find(
      (a) => a.name.value === "fields",
    );
    if (fieldsArg && fieldsArg.value.kind === "StringValue") {
      keys.push(fieldsArg.value.value);
    }
  }
  return keys;
}

function implementsOf(def) {
  return (def.interfaces ?? []).map((i) => i.name.value);
}

function fieldMap(def) {
  const map = new Map();
  for (const f of def.fields ?? []) {
    const args = new Map();
    for (const a of f.arguments ?? []) args.set(a.name.value, print(a.type));
    map.set(f.name.value, { type: print(f.type), args });
  }
  return map;
}

function enumValues(def) {
  return (def.values ?? []).map((v) => v.name.value);
}

function findDef(types, name) {
  return (
    types.get(name)?.defs.find((d) => !d.kind.endsWith("Extension")) ??
    types.get(name)?.defs[0]
  );
}

function fmtArgs(args) {
  if (!args || args.size === 0) return "";
  return `(${[...args].map(([n, t]) => `${n}: ${t}`).join(", ")})`;
}

// ---------------------------------------------------------------------------
// Check A: JSON Schema -> regenerated SDL
// ---------------------------------------------------------------------------

const BASE_TYPE_BY_JSON = {
  string: "String",
  integer: "Int",
  number: "Float",
  boolean: "Boolean",
};

/** Expected GraphQL type string for a JSON Schema property. */
function expectedFieldType(prop, propName, requiredSet) {
  const declared = prop["x-graphql-field-type"];
  // Mirrors the converter: x-graphql-field-non-null wins when present;
  // otherwise required (and not explicitly nullable) drives non-null.
  const flag = prop["x-graphql-field-non-null"];
  const nonNull =
    typeof flag === "boolean"
      ? flag
      : prop["x-graphql-nullable"] !== true && requiredSet.has(propName);
  if (typeof declared === "string") {
    return nonNull && !declared.endsWith("!") ? `${declared}!` : declared;
  }
  let base;
  if (prop.type === "array") {
    const itemProp = prop.items ?? {};
    const itemType =
      itemProp["x-graphql-field-type"] ??
      BASE_TYPE_BY_JSON[itemProp.type] ??
      "String";
    base = `[${itemType}]`;
  } else {
    base = BASE_TYPE_BY_JSON[prop.type] ?? "String";
  }
  return nonNull ? `${base}!` : base;
}

function checkSchemaRoundTrip(domain, jsonSchema, sdlAst) {
  const genTypes = typesByName(sdlAst);
  const definitions = jsonSchema.definitions ?? {};

  for (const [defKey, def] of Object.entries(definitions)) {
    const typeName = def["x-graphql-type-name"] ?? defKey;
    const entry = genTypes.get(typeName);
    if (!entry) {
      fail("A", `[${domain}] type ${typeName} (definitions.${defKey}) missing from regenerated SDL`);
      continue;
    }

    const isExtension = def["x-graphql-federation-extends"] === true;
    if (isExtension && !entry.isExtension) {
      fail("A", `[${domain}] ${typeName}: expected \`extend type\` (x-graphql-federation-extends) but regenerated SDL has a plain definition`);
    }
    if (!isExtension && entry.isExtension && entry.defs.length === 1 && entry.defs[0].kind.endsWith("Extension")) {
      fail("A", `[${domain}] ${typeName}: unexpected \`extend\` keyword in regenerated SDL`);
    }

    const def0 = findDef(genTypes, typeName);
    const kind = (def["x-graphql-type-kind"] ?? "").toUpperCase();
    const expectedKind =
      kind === "ENUM" ? "ENUM"
      : kind === "SCALAR" ? "SCALAR"
      : kind === "INTERFACE" ? "INTERFACE"
      : "OBJECT";
    if (kindLabel(def0) !== expectedKind) {
      fail("A", `[${domain}] ${typeName}: expected kind ${expectedKind}, regenerated has ${kindLabel(def0)}`);
    }

    if (kind === "ENUM") {
      const expected = def.enum ?? [];
      const actual = enumValues(def0);
      if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        fail("A", `[${domain}] enum ${typeName}: values ${JSON.stringify(actual)} != schema ${JSON.stringify(expected)}`);
      }
      continue;
    }
    if (kind === "SCALAR") {
      if (def0.kind !== "ScalarTypeDefinition") {
        fail("A", `[${domain}] scalar ${typeName}: not declared as scalar in regenerated SDL`);
      }
      continue;
    }

    // OBJECT / INTERFACE: fields, keys, implements, externals, arguments.
    const properties = def.properties ?? {};
    const requiredSet = new Set(def.required ?? []);
    const genFields = fieldMap(def0);

    for (const [propName, prop] of Object.entries(properties)) {
      const genField = genFields.get(propName);
      if (!genField) {
        fail("A", `[${domain}] ${typeName}.${propName}: missing from regenerated SDL`);
        continue;
      }
      const expectedType = expectedFieldType(prop, propName, requiredSet);
      if (genField.type !== expectedType) {
        fail("A", `[${domain}] ${typeName}.${propName}: type ${genField.type} != expected ${expectedType}`);
      }
      const expectedArgs = new Map();
      for (const [argName, argDef] of Object.entries(prop["x-graphql-arguments"] ?? {})) {
        expectedArgs.set(argName, argDef["x-graphql-type"] ?? "String");
      }
      if (expectedArgs.size !== genField.args.size) {
        fail("A", `[${domain}] ${typeName}.${propName}: argument count ${genField.args.size} != expected ${expectedArgs.size}${fmtArgs(genField.args)}`);
      }
      for (const [argName, argType] of expectedArgs) {
        const actual = genField.args.get(argName);
        if (actual === undefined) {
          fail("A", `[${domain}] ${typeName}.${propName}(${fmtArgs(new Map([[argName, argType]]))}): argument missing in regenerated SDL`);
        } else if (actual !== argType) {
          fail("A", `[${domain}] ${typeName}.${propName}: argument ${argName} type ${actual} != expected ${argType}`);
        }
      }
      if (prop["x-graphql-federation-external"] === true) {
        const directive = (def0.fields ?? [])
          .find((f) => f.name.value === propName)
          ?.directives?.some((d) => d.name.value === "external");
        if (!directive) {
          fail("A", `[${domain}] ${typeName}.${propName}: missing @external in regenerated SDL`);
        }
      }
    }

    const expectedKeys = (def["x-graphql-federation-keys"] ?? []).map(String);
    const actualKeys = keyFieldsOf(def0);
    if (JSON.stringify(expectedKeys) !== JSON.stringify(actualKeys)) {
      fail("A", `[${domain}] ${typeName}: @key fields ${JSON.stringify(actualKeys)} != schema ${JSON.stringify(expectedKeys)}`);
    }

    const expectedImplements = def["x-graphql-type-implements"] ?? [];
    const actualImplements = implementsOf(def0);
    if (JSON.stringify(expectedImplements) !== JSON.stringify(actualImplements)) {
      fail("A", `[${domain}] ${typeName}: implements ${JSON.stringify(actualImplements)} != schema ${JSON.stringify(expectedImplements)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Check B: original source subset -> regenerated SDL
// ---------------------------------------------------------------------------

function checkSourceFidelity(domain, origAst, sdlAst) {
  const origTypes = typesByName(origAst);
  const genTypes = typesByName(sdlAst);

  for (const [name, entry] of origTypes) {
    const origDef = entry.defs[0];
    const genEntry = genTypes.get(name);
    if (!genEntry) {
      fail("B", `[${domain}] source type ${name} missing from regenerated SDL`);
      continue;
    }
    const genDef = findDef(genTypes, name);
    if (kindLabel(origDef) !== kindLabel(genDef)) {
      fail("B", `[${domain}] ${name}: kind ${kindLabel(genDef)} != source ${kindLabel(origDef)}`);
      continue;
    }

    // Type-level descriptions are kept verbatim in original/ — they must
    // survive the round trip (parsed string equality; block vs. inline
    // rendering may differ). original/ omits field-/argument-/enum-value-level
    // descriptions, so only the type-level description is compared.
    const srcDesc = origDef.description?.value;
    if (srcDesc !== undefined) {
      const genDesc = genDef.description?.value;
      if (genDesc !== srcDesc) {
        fail("B", `[${domain}] ${name}: description ${JSON.stringify(genDesc)} != source ${JSON.stringify(srcDesc)}`);
      }
    }

    if (origDef.kind === "EnumTypeDefinition" || origDef.kind === "EnumTypeExtension") {
      const expected = enumValues(origDef);
      const actual = enumValues(genDef);
      const missing = expected.filter((v) => !actual.includes(v));
      if (missing.length) {
        fail("B", `[${domain}] enum ${name}: missing values ${missing.join(", ")}`);
      }
      continue;
    }
    if (origDef.kind === "ScalarTypeDefinition") {
      if (genDef.kind !== "ScalarTypeDefinition") {
        fail("B", `[${domain}] scalar ${name}: not declared in regenerated SDL`);
      }
      continue;
    }

    // Object / interface: every source field must survive with identical type.
    const genFields = fieldMap(genDef);
    for (const f of origDef.fields ?? []) {
      const genField = genFields.get(f.name.value);
      if (!genField) {
        fail("B", `[${domain}] ${name}.${f.name.value}${fmtArgs(fieldMap(origDef).get(f.name.value)?.args)}: missing from regenerated SDL`);
        continue;
      }
      const srcType = print(f.type);
      if (genField.type !== srcType) {
        fail("B", `[${domain}] ${name}.${f.name.value}: type ${genField.type} != source ${srcType}`);
      }
      const srcArgs = new Map(
        (f.arguments ?? []).map((a) => [a.name.value, print(a.type)]),
      );
      for (const [argName, argType] of srcArgs) {
        const actual = genField.args.get(argName);
        if (actual === undefined) {
          fail("B", `[${domain}] ${name}.${f.name.value}: argument ${argName}: ${argType} missing in regenerated SDL`);
        } else if (actual !== argType) {
          fail("B", `[${domain}] ${name}.${f.name.value}: argument ${argName} type ${actual} != source ${argType}`);
        }
      }
    }

    // implements lists present in the source subset must survive.
    const srcImplements = implementsOf(origDef);
    if (srcImplements.length) {
      const genImplements = implementsOf(genDef);
      const missing = srcImplements.filter((i) => !genImplements.includes(i));
      if (missing.length) {
        fail("B", `[${domain}] ${name}: implements ${missing.join(", ")} missing in regenerated SDL`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Check R: rescued types (converter-default silent drops, issue #495)
// ---------------------------------------------------------------------------

function checkRescuedTypes(domain, sdlAst) {
  const genTypes = typesByName(sdlAst);
  for (const typeName of RESCUED_TYPES[domain]) {
    if (!genTypes.has(typeName)) {
      fail(
        "R",
        `[${domain}] rescued type ${typeName} missing from regenerated SDL — the explicit filter options in CONVERTER_OPTIONS are no longer rescuing it (see #495)`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Check X: cross-domain reference closure
// ---------------------------------------------------------------------------

/** Named types referenced by field types (incl. list/non-null wrappers),
 *  argument types and implements lists; built-in scalars excluded. */
function collectReferencedTypeNames(ast) {
  const names = new Set();
  const visitType = (type) => {
    if (!type) return;
    if (type.kind === "NamedType") {
      if (!BUILTIN_SCALARS.has(type.name.value)) names.add(type.name.value);
      return;
    }
    if (type.kind === "ListType" || type.kind === "NonNullType") visitType(type.type);
  };
  for (const def of ast.definitions) {
    for (const f of def.fields ?? []) {
      visitType(f.type);
      for (const a of f.arguments ?? []) visitType(a.type);
    }
    for (const i of def.interfaces ?? []) names.add(i.name.value);
  }
  return names;
}

/** Every type referenced by original/<domain>.graphql must be resolvable in
 *  schemas/<domain>.json: locally declared in the source subset, entity
 *  extension for cross-domain @key entities, or full declaration for
 *  cross-domain value types (enums/scalars/interfaces — the composer rejects
 *  references to types a subgraph has not declared). */
function checkCrossDomainClosure(domain, origAst, jsonSchema, entities) {
  const local = new Set(typesByName(origAst).keys());
  const schemaFull = new Set();
  const schemaExt = new Set();
  for (const [key, def] of Object.entries(jsonSchema.definitions ?? {})) {
    const typeName = def["x-graphql-type-name"] ?? key;
    if (def["x-graphql-federation-extends"] === true) schemaExt.add(typeName);
    else schemaFull.add(typeName);
  }
  for (const ref of collectReferencedTypeNames(origAst)) {
    if (local.has(ref)) continue;
    if (entities.has(ref)) {
      if (!schemaExt.has(ref)) {
        fail(
          "X",
          `[${domain}] entity ${ref} is referenced by original/${domain}.graphql but schemas/${domain}.json has no entity extension for it (expected \`extend type ${ref} @key … @external\`)`,
        );
      }
    } else if (!schemaFull.has(ref)) {
      fail(
        "X",
        `[${domain}] type ${ref} is referenced by original/${domain}.graphql but is neither declared locally nor fully declared in schemas/${domain}.json`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Fidelity metrics (printed on every run; measured independently of the
// pass/fail checks, using the same comparison criteria)
// ---------------------------------------------------------------------------

function collectMetrics(domain, jsonSchema, origAst, sdlAst) {
  const genTypes = typesByName(sdlAst);
  const m = {
    domain,
    types: [0, 0],
    fields: [0, 0],
    args: [0, 0],
    enums: [0, 0],
    enumValues: [0, 0],
    descriptions: [0, 0],
    keys: [0, 0],
    externals: [0, 0],
    implements: [0, 0],
    extensions: 0,
    rescued: [0, RESCUED_TYPES[domain].length],
  };

  // original -> regenerated SDL: coverage of the source subset.
  for (const [name, entry] of typesByName(origAst)) {
    m.types[1]++;
    const origDef = entry.defs[0];
    const genDef = genTypes.has(name) ? findDef(genTypes, name) : null;
    if (genDef && kindLabel(origDef) === kindLabel(genDef)) m.types[0]++;
    if (!genDef) continue;

    const srcDesc = origDef.description?.value;
    if (srcDesc !== undefined) {
      m.descriptions[1]++;
      if (genDef.description?.value === srcDesc) m.descriptions[0]++;
    }

    if (origDef.kind === "EnumTypeDefinition" || origDef.kind === "EnumTypeExtension") {
      m.enums[1]++;
      const expected = enumValues(origDef);
      const actual = enumValues(genDef);
      m.enumValues[1] += expected.length;
      m.enumValues[0] += expected.filter((v) => actual.includes(v)).length;
      if (JSON.stringify(expected) === JSON.stringify(actual)) m.enums[0]++;
      continue;
    }
    if (origDef.kind === "ScalarTypeDefinition") continue;

    const genFields = fieldMap(genDef);
    for (const f of origDef.fields ?? []) {
      m.fields[1]++;
      const genField = genFields.get(f.name.value);
      if (genField && genField.type === print(f.type)) m.fields[0]++;
      for (const a of f.arguments ?? []) {
        m.args[1]++;
        if (genField?.args.get(a.name.value) === print(a.type)) m.args[0]++;
      }
    }
    const srcImplements = implementsOf(origDef);
    if (srcImplements.length) {
      const genImplements = implementsOf(genDef);
      m.implements[1] += srcImplements.length;
      m.implements[0] += srcImplements.filter((i) => genImplements.includes(i)).length;
    }
  }

  // schema -> regenerated SDL: preservation of the federation design.
  for (const [defKey, def] of Object.entries(jsonSchema.definitions ?? {})) {
    const typeName = def["x-graphql-type-name"] ?? defKey;
    if (def["x-graphql-federation-extends"] === true) m.extensions++;
    const genDef = genTypes.has(typeName) ? findDef(genTypes, typeName) : null;
    if (!genDef) continue;

    const expectedKeys = (def["x-graphql-federation-keys"] ?? []).map(String);
    if (expectedKeys.length > 0) {
      m.keys[1]++;
      if (JSON.stringify(keyFieldsOf(genDef)) === JSON.stringify(expectedKeys)) m.keys[0]++;
    }
    for (const [propName, prop] of Object.entries(def.properties ?? {})) {
      if (prop["x-graphql-federation-external"] !== true) continue;
      m.externals[1]++;
      const hasExternal = (genDef.fields ?? [])
        .find((f) => f.name.value === propName)
        ?.directives?.some((d) => d.name.value === "external");
      if (hasExternal) m.externals[0]++;
    }
  }

  for (const t of RESCUED_TYPES[domain]) {
    if (genTypes.has(t)) m.rescued[0]++;
  }

  return m;
}

function pct(pair) {
  const [ok, total] = pair;
  if (total === 0) return "—";
  return `${ok}/${total} (${((ok / total) * 100).toFixed(1)}%)`;
}

function renderFidelityTable(metrics) {
  const header = ["domain", "types", "fields", "args", "enums", "descriptions", "@key", "@external", "implements", "exts", "rescued"];
  const rowOf = (m) => [
    m.domain,
    pct(m.types),
    pct(m.fields),
    pct(m.args),
    `${m.enums[0]}/${m.enums[1]} (${m.enumValues[0]}/${m.enumValues[1]} values)`,
    pct(m.descriptions),
    pct(m.keys),
    pct(m.externals),
    pct(m.implements),
    String(m.extensions),
    pct(m.rescued),
  ];
  const rows = metrics.map(rowOf);
  const sum = (key) => metrics.reduce((acc, m) => [acc[0] + m[key][0], acc[1] + m[key][1]], [0, 0]);
  rows.push([
    "TOTAL",
    pct(sum("types")),
    pct(sum("fields")),
    pct(sum("args")),
    (() => {
      const e = sum("enums");
      const v = sum("enumValues");
      return `${e[0]}/${e[1]} (${v[0]}/${v[1]} values)`;
    })(),
    pct(sum("descriptions")),
    pct(sum("keys")),
    pct(sum("externals")),
    pct(sum("implements")),
    String(metrics.reduce((a, m) => a + m.extensions, 0)),
    pct(sum("rescued")),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join("  ");
  return [line(header), ...rows.map(line)].join("\n");
}

// Informational negative control (#495): re-run one conversion with the
// converter's DEFAULT filter options and report which types they would
// silently drop. Never fails the run — it documents that the gap is real.
async function defaultOptionsDrops(converter, jsonSchema, explicitAst) {
  try {
    const result = await converter.convert({
      jsonSchema,
      options: {
        ...CONVERTER_OPTIONS,
        excludeTypes: undefined,
        includeOperationalTypes: undefined,
        excludeTypeSuffixes: undefined,
      },
    });
    if (!result.success || !result.output) return null;
    const kept = new Set(typesByName(parse(result.output)).keys());
    return [...typesByName(explicitAst).keys()].filter((t) => !kept.has(t));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Check C: supergraph semantics
// ---------------------------------------------------------------------------

/** join__Graph enum value for a subgraph service name. */
function graphEnumName(service) {
  return service.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
}

function joinTypeDirectives(def) {
  const out = [];
  for (const directive of def.directives ?? []) {
    if (directive.name.value !== "join__type") continue;
    const graph = (directive.arguments ?? []).find((a) => a.name.value === "graph")?.value.value;
    const key = (directive.arguments ?? []).find((a) => a.name.value === "key")?.value.value;
    out.push({ graph, key });
  }
  return out;
}

function joinImplementsOf(def) {
  const out = [];
  for (const directive of def.directives ?? []) {
    if (directive.name.value !== "join__implements") continue;
    const iface = (directive.arguments ?? []).find((a) => a.name.value === "interface")?.value.value;
    if (iface) out.push(iface);
  }
  return out;
}

function checkSupergraph(supergraphSdl, generatedAsts) {
  const sgAst = parse(supergraphSdl);
  const sgTypes = typesByName(sgAst);

  for (const [domain, sdlAst] of generatedAsts) {
    const graph = graphEnumName(domain);
    const types = typesByName(sdlAst);
    for (const [name] of types) {
      const def = findDef(types, name);
      const sgEntry = sgTypes.get(name);
      if (!sgEntry) {
        fail("C", `[supergraph] type ${name} (from ${domain}) missing from supergraph`);
        continue;
      }
      const sgDef = findDef(sgTypes, name);
      const joins = joinTypeDirectives(sgDef);
      const fromThisGraph = joins.filter((j) => j.graph === graph);
      if (fromThisGraph.length === 0) {
        fail("C", `[supergraph] ${name}: no @join__type(graph: ${graph}) despite being declared in ${domain}`);
        continue;
      }
      const keys = keyFieldsOf(def);
      if (keys.length > 0) {
        const expectedKey = keys.join(" ");
        const ok = fromThisGraph.some((j) => j.key === expectedKey);
        if (!ok) {
          fail("C", `[supergraph] ${name}: expected @join__type(graph: ${graph}, key: "${expectedKey}"), got ${JSON.stringify(fromThisGraph)}`);
        }
      }
    }
  }

  // C2: documented cross-domain entity graph (the federation story).
  const SHOWCASE = [
    // [type, expected graphs (each must carry the key), key]
    ["Repository", ["REPOSITORY", "ISSUES", "PULL_REQUESTS", "USER_ORG"], "id"],
    ["Ref", ["REPOSITORY", "PULL_REQUESTS"], "id"],
    ["Issue", ["ISSUES", "REPOSITORY"], "id"],
    ["IssueComment", ["ISSUES"], "id"],
    ["Label", ["ISSUES", "REPOSITORY"], "id"],
    ["Milestone", ["ISSUES"], "id"],
    ["User", ["USER_ORG", "ISSUES"], "login"],
    ["Organization", ["USER_ORG"], "login"],
    ["PullRequest", ["PULL_REQUESTS"], "id"],
    ["PullRequestReview", ["PULL_REQUESTS"], "id"],
    ["PullRequestReviewThread", ["PULL_REQUESTS"], "id"],
    ["Commit", ["PULL_REQUESTS"], "id"],
  ];
  for (const [typeName, graphs, key] of SHOWCASE) {
    const sgDef = findDef(sgTypes, typeName);
    if (!sgDef) {
      fail("C", `[supergraph] showcase entity ${typeName} missing`);
      continue;
    }
    const joins = joinTypeDirectives(sgDef);
    for (const graph of graphs) {
      const hit = joins.find((j) => j.graph === graph);
      if (!hit) {
        fail("C", `[supergraph] showcase ${typeName}: missing @join__type(graph: ${graph})`);
      } else if (hit.key !== key) {
        fail("C", `[supergraph] showcase ${typeName}: graph ${graph} key "${hit.key}" != expected "${key}"`);
      }
    }
  }

  // C3: interfaces survive with their declaring graphs and implementations.
  const INTERFACE_GRAPHS = [
    ["Actor", ["ISSUES", "PULL_REQUESTS", "USER_ORG"]],
    ["GitObject", ["REPOSITORY", "PULL_REQUESTS"]],
    ["RepositoryOwner", ["REPOSITORY", "USER_ORG"]],
  ];
  for (const [iface, graphs] of INTERFACE_GRAPHS) {
    const sgDef = findDef(sgTypes, iface);
    if (!sgDef) {
      fail("C", `[supergraph] interface ${iface} missing`);
      continue;
    }
    const joins = joinTypeDirectives(sgDef);
    for (const graph of graphs) {
      if (!joins.some((j) => j.graph === graph)) {
        fail("C", `[supergraph] interface ${iface}: missing @join__type(graph: ${graph})`);
      }
    }
  }
  const userDef = findDef(sgTypes, "User");
  if (userDef) {
    const impls = joinImplementsOf(userDef);
    for (const iface of ["Actor", "RepositoryOwner"]) {
      if (!impls.includes(iface)) {
        fail("C", `[supergraph] User: join__implements missing ${iface} (got ${JSON.stringify(impls)})`);
      }
    }
  }
  const commitDef = findDef(sgTypes, "Commit");
  if (commitDef) {
    const impls = joinImplementsOf(commitDef);
    if (!impls.includes("GitObject")) {
      fail("C", `[supergraph] Commit: join__implements missing GitObject (got ${JSON.stringify(impls)})`);
    }
  }

  // C4: join__Graph carries exactly the four subgraphs.
  const graphEnum = sgAst.definitions.find(
    (d) => d.kind === "EnumTypeDefinition" && d.name.value === "join__Graph",
  );
  if (graphEnum) {
    const values = enumValues(graphEnum).sort();
    const expected = DOMAINS.map(graphEnumName).sort();
    if (JSON.stringify(values) !== JSON.stringify(expected)) {
      fail("C", `[supergraph] join__Graph values ${JSON.stringify(values)} != expected ${JSON.stringify(expected)}`);
    }
  }

  // C5: every subgraph root field survives in the supergraph Query with its
  // full signature (return type + argument name->type map).
  const ROOT_SIGNATURES = [
    ["repository", "Repository", { name: "String!", owner: "String!" }],
    ["user", "User", { login: "String!" }],
    ["organization", "Organization", { login: "String!" }],
    ["repositoryOwner", "RepositoryOwner", { login: "String!" }],
    ["issue", "Issue", { id: "ID!" }],
    ["pullRequest", "PullRequest", { id: "ID!" }],
  ];
  const sgQuery = findDef(sgTypes, "Query");
  if (!sgQuery) {
    fail("C", "[supergraph] Query root missing");
  } else {
    const queryFields = fieldMap(sgQuery);
    for (const [root, returnType, args] of ROOT_SIGNATURES) {
      const field = queryFields.get(root);
      if (!field) {
        fail("C", `[supergraph] Query.${root} missing from supergraph Query`);
        continue;
      }
      if (field.type !== returnType) {
        fail("C", `[supergraph] Query.${root}: type ${field.type} != expected ${returnType}`);
      }
      for (const [argName, argType] of Object.entries(args)) {
        const actual = field.args.get(argName);
        if (actual === undefined) {
          fail("C", `[supergraph] Query.${root}: argument ${argName}: ${argType} missing`);
        } else if (actual !== argType) {
          fail("C", `[supergraph] Query.${root}: argument ${argName} type ${actual} != expected ${argType}`);
        }
      }
    }
  }

  // C6: every Relay pagination shape (*Connection/*Edge/PageInfo) declared in
  // a subgraph survives composition field-for-field; PageInfo — declared
  // identically in three subgraphs — must merge into a single type carrying
  // all three graphs.
  const PAGINATION_RE = /Connection$|Edge$/;
  for (const [domain, sdlAst] of generatedAsts) {
    const genTypes = typesByName(sdlAst);
    for (const [name] of genTypes) {
      if (!PAGINATION_RE.test(name) && name !== "PageInfo") continue;
      const sgDef = findDef(sgTypes, name);
      if (!sgDef) continue; // absence already reported by C1
      const genFields = fieldMap(findDef(genTypes, name));
      const sgFields = fieldMap(sgDef);
      for (const [fname, gfield] of genFields) {
        const sfield = sgFields.get(fname);
        if (!sfield) {
          fail("C", `[supergraph] ${name}.${fname} (pagination shape from ${domain}) missing from supergraph`);
        } else if (sfield.type !== gfield.type) {
          fail("C", `[supergraph] ${name}.${fname}: type ${sfield.type} != subgraph ${gfield.type}`);
        }
      }
    }
  }
  const pageInfoDef = findDef(sgTypes, "PageInfo");
  if (pageInfoDef) {
    const graphs = joinTypeDirectives(pageInfoDef).map((j) => j.graph);
    for (const g of ["REPOSITORY", "USER_ORG", "ISSUES"]) {
      if (!graphs.includes(g)) {
        fail("C", `[supergraph] PageInfo: merged type missing @join__type(graph: ${g})`);
      }
    }
  }
}

/** Supergraph-level counters for the summary (user-defined types only). */
function collectSupergraphMetrics(sgAst) {
  const sgTypes = typesByName(sgAst);
  const out = {
    entities: 0,
    multiGraphEntities: 0,
    interfaces: 0,
    implementsPairs: 0,
    enums: 0,
    scalars: 0,
    paginationTypes: 0,
    rootFields: 0,
  };
  for (const [name] of sgTypes) {
    if (name.startsWith("join__") || name.startsWith("link__")) continue;
    const def = findDef(sgTypes, name);
    const joins = joinTypeDirectives(def);
    if (joins.some((j) => j.key)) {
      out.entities++;
      if (new Set(joins.map((j) => j.graph)).size >= 2) out.multiGraphEntities++;
    }
    if (def.kind === "InterfaceTypeDefinition") out.interfaces++;
    out.implementsPairs += joinImplementsOf(def).length;
    if (def.kind === "EnumTypeDefinition") out.enums++;
    if (def.kind === "ScalarTypeDefinition") out.scalars++;
    if (/Connection$|Edge$/.test(name) || name === "PageInfo") out.paginationTypes++;
  }
  const sgQuery = findDef(sgTypes, "Query");
  out.rootFields = (sgQuery?.fields ?? []).length;
  return out;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const converter = new Converter();
const generatedSdls = new Map();
const generatedAsts = new Map();
const metrics = [];
const defaultDropsByDomain = new Map();

// Pre-load every schema once. The entity set — types carrying
// x-graphql-federation-keys in ANY domain — drives check X (cross-domain
// entity references must be entity extensions).
const schemasByDomain = new Map();
const ENTITIES = new Set();
for (const domain of DOMAINS) {
  const schemaPath = path.join(HERE, "schemas", `${domain}.json`);
  try {
    const jsonSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    schemasByDomain.set(domain, jsonSchema);
    for (const [key, def] of Object.entries(jsonSchema.definitions ?? {})) {
      if ((def["x-graphql-federation-keys"] ?? []).length > 0) {
        ENTITIES.add(def["x-graphql-type-name"] ?? key);
      }
    }
  } catch (err) {
    fail("load", `[${domain}] cannot read/parse ${schemaPath}: ${err.message}`);
  }
}

for (const domain of DOMAINS) {
  const originalPath = path.join(HERE, "original", `${domain}.graphql`);
  const jsonSchema = schemasByDomain.get(domain);
  if (!jsonSchema) continue;

  let result;
  try {
    result = await converter.convert({ jsonSchema, options: CONVERTER_OPTIONS });
  } catch (err) {
    fail("convert", `[${domain}] converter threw: ${err.message}`);
    continue;
  }
  if (!result.success || !result.output) {
    fail("convert", `[${domain}] conversion failed: ${JSON.stringify(result.diagnostics ?? [])}`);
    continue;
  }

  let sdlAst;
  try {
    sdlAst = parse(result.output); // must not throw
  } catch (err) {
    fail("parse", `[${domain}] regenerated SDL does not parse: ${err.message}`);
    continue;
  }

  generatedSdls.set(domain, result.output);
  generatedAsts.set(domain, sdlAst);

  let origAst;
  try {
    origAst = parse(fs.readFileSync(originalPath, "utf8"));
  } catch (err) {
    fail("load", `[${domain}] cannot parse original subset ${originalPath}: ${err.message}`);
    continue;
  }

  checkSchemaRoundTrip(domain, jsonSchema, sdlAst);
  checkSourceFidelity(domain, origAst, sdlAst);
  checkRescuedTypes(domain, sdlAst);
  checkCrossDomainClosure(domain, origAst, jsonSchema, ENTITIES);
  metrics.push(collectMetrics(domain, jsonSchema, origAst, sdlAst));

  // Informational negative control (#495): which types would the converter's
  // default filter options silently drop from this domain?
  const dropped = await defaultOptionsDrops(converter, jsonSchema, sdlAst);
  if (dropped) defaultDropsByDomain.set(domain, dropped);
}

let supergraphSdl = null;
let sgMetrics = null;
if (generatedAsts.size === DOMAINS.length) {
  const services = DOMAINS.map((domain) => ({
    name: domain,
    typeDefs: generatedAsts.get(domain),
  }));
  let composition;
  try {
    composition = composeServices(services);
  } catch (err) {
    fail("compose", `composition threw: ${err.message}`);
  }
  if (composition) {
    const errors = composition.errors ?? [];
    if (errors.length > 0) {
      for (const err of errors) fail("compose", `composition error: ${err.message}`);
    } else {
      supergraphSdl = composition.supergraphSdl;
      checkSupergraph(supergraphSdl, [...generatedAsts.entries()]);
      sgMetrics = collectSupergraphMetrics(parse(supergraphSdl));
    }
  }
} else {
  fail("compose", `skipped: only ${generatedAsts.size}/${DOMAINS.length} domains converted`);
}

// --write: persist verified artifacts (only on a fully green run).
if (WRITE && failures.length === 0) {
  const generatedDir = path.join(HERE, "generated");
  fs.mkdirSync(generatedDir, { recursive: true });
  for (const [domain, sdl] of generatedSdls) {
    fs.writeFileSync(path.join(generatedDir, `${domain}.graphql`), sdl);
  }
  fs.writeFileSync(path.join(generatedDir, "supergraph.graphql"), supergraphSdl);
  console.log(`wrote generated/${DOMAINS.map((d) => `${d}.graphql`).join(", ")} + supergraph.graphql`);
} else if (WRITE) {
  console.log("--write skipped: verification failed, generated/ left untouched");
}

// Report: fidelity summary first (printed on every run, pass or fail), then
// the diff-style failure report or the pass line.
if (metrics.length > 0) {
  console.log("Fidelity metrics (original/*.graphql -> regenerated SDL, per domain):");
  console.log(
    renderFidelityTable(metrics)
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n"),
  );
  const sumPair = (key) => metrics.reduce((acc, m) => [acc[0] + m[key][0], acc[1] + m[key][1]], [0, 0]);
  const cov = (key) => pct(sumPair(key)).match(/\(([\d.]+%)\)/)?.[1] ?? "—";
  console.log(
    `  coverage:       types ${cov("types")} | fields ${cov("fields")} | args ${cov("args")} | enum values ${cov("enumValues")} | descriptions ${cov("descriptions")} | @key ${cov("keys")} | @external ${cov("externals")} | implements ${cov("implements")}`,
  );
  console.log("");
  console.log("Rescued types (converter default filter options would silently drop — #495):");
  for (const domain of DOMAINS) {
    console.log(`  ${domain.padEnd(15)} ${RESCUED_TYPES[domain].join(", ")}`);
  }
  let negativeControlOk = true;
  for (const domain of DOMAINS) {
    const dropped = defaultDropsByDomain.get(domain);
    const expected = [...RESCUED_TYPES[domain]].sort();
    const actual = dropped ? [...dropped].sort() : null;
    if (!actual || JSON.stringify(expected) !== JSON.stringify(actual)) negativeControlOk = false;
  }
  console.log(
    `  negative control (defaults re-run): ${negativeControlOk ? "drops exactly the rescued types — workaround confirmed" : "DIVERGES from RESCUED_TYPES — converter defaults changed; update the workaround docs"}`,
  );
  console.log("");
}

if (failures.length > 0) {
  console.error(`\n✗ ${failures.length} verification failure(s):\n`);
  const byCheck = new Map();
  for (const f of failures) {
    if (!byCheck.has(f.check)) byCheck.set(f.check, []);
    byCheck.get(f.check).push(f.message);
  }
  const labels = {
    load: "loading",
    convert: "conversion (schemas -> SDL)",
    parse: "SDL parsing",
    A: "check A: schema -> SDL round trip",
    B: "check B: source subset fidelity (original -> SDL, incl. type-level descriptions)",
    R: "check R: rescued types (converter-default drops, #495)",
    X: "check X: cross-domain reference closure",
    C: "check C: supergraph semantics",
    compose: "composition",
  };
  for (const [check, messages] of byCheck) {
    console.error(`  ${labels[check] ?? check}:`);
    for (const m of messages) console.error(`    - ${m}`);
  }
  console.error("");
  process.exit(1);
}

console.log("✓ GitHub supergraph showcase verification passed");
console.log(`  domains:        ${DOMAINS.join(", ")}`);
console.log(`  converter:      @json-schema-x-graphql/core (federation V2)`);
console.log(`  composer:       @theguild/federation-composition (same tooling as scripts/validate-composition-drift.js)`);
console.log(`  checks:         A schema->SDL round trip | B source fidelity (incl. descriptions) | C supergraph semantics | R rescued types | X cross-domain closure`);
console.log(`  supergraph:     ${supergraphSdl ? `${supergraphSdl.length} bytes, 0 composition errors` : "n/a"}`);
if (sgMetrics) {
  console.log(
    `  entities:       ${sgMetrics.entities} keyed (${sgMetrics.multiGraphEntities} across >=2 graphs), ${sgMetrics.interfaces} interfaces / ${sgMetrics.implementsPairs} join__implements, ${sgMetrics.enums} enums, ${sgMetrics.scalars} scalars, ${sgMetrics.paginationTypes} pagination types, ${sgMetrics.rootFields} root fields`,
  );
}
process.exit(0);
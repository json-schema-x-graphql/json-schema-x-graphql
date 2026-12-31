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
 *      present in the regenerated SDL with an identical type string.
 *      Byte equality is NOT expected (descriptions/formatting may differ);
 *      parsed type/field/argument sets and directive semantics are compared.
 *   C. supergraph semantics: composition succeeds with zero errors; every
 *      entity carries @join__type(key: ...) in each subgraph that declares
 *      or extends it; the cross-domain entity graph matches the documented
 *      decomposition (Repository keyed in all four domains, etc.); interface
 *      implementations survive composition.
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
    for (const [name, entry] of types) {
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

  // C5: every subgraph root field survives in the supergraph Query.
  const sgQuery = findDef(sgTypes, "Query");
  if (!sgQuery) {
    fail("C", "[supergraph] Query root missing");
  } else {
    const queryFields = new Set((sgQuery.fields ?? []).map((f) => f.name.value));
    const expectedRoots = ["repository", "user", "organization", "repositoryOwner", "issue", "pullRequest"];
    for (const root of expectedRoots) {
      if (!queryFields.has(root)) {
        fail("C", `[supergraph] Query.${root} missing from supergraph Query`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const converter = new Converter();
const generatedSdls = new Map();
const generatedAsts = new Map();

for (const domain of DOMAINS) {
  const schemaPath = path.join(HERE, "schemas", `${domain}.json`);
  const originalPath = path.join(HERE, "original", `${domain}.graphql`);

  let jsonSchema;
  try {
    jsonSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  } catch (err) {
    fail("load", `[${domain}] cannot read/parse ${schemaPath}: ${err.message}`);
    continue;
  }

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
}

let supergraphSdl = null;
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

// Report.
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
    B: "check B: source subset fidelity (original -> SDL)",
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
console.log(`  checks:         A schema->SDL round trip | B source subset fidelity | C supergraph semantics`);
console.log(`  supergraph:     ${supergraphSdl ? `${supergraphSdl.length} bytes, 0 composition errors` : "n/a"}`);
process.exit(0);
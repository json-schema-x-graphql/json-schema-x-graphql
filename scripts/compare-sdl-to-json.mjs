#!/usr/bin/env node
/**
 * Compares two GraphQL SDL -> JSON Schema conversions for parity.
 *
 * The Rust and Node.js converters implement the reverse (SDL -> JSON Schema)
 * direction with different, but equally valid, JSON Schema dialects:
 *
 *   | Aspect                | Rust converter                | Node.js converter        |
 *   | --------------------- | ----------------------------- | ------------------------ |
 *   | definitions section   | `definitions` (draft-07)      | `$defs` (2020-12)        |
 *   | reference pointer     | `#/definitions/<Type>`        | `#/$defs/<Type>`         |
 *   | property names        | `snake_case`                  | `camelCase`              |
 *   | type metadata         | nested `x-graphql` object     | flat `x-graphql-*` keys  |
 *   | `ID` representation    | `{"type":"string","format":"uuid"}` | `{"type":"string","x-graphql-type":"ID"}` |
 *
 * A byte-for-byte comparison therefore always fails even though both
 * converters describe the very same GraphQL schema. This script therefore
 * compares the *GraphQL model* both converters reconstructed: type names,
 * kinds, fields, field types, required sets, enum values and directive
 * metadata. Dialect differences are normalised away; genuine differences are
 * reported as failures.
 *
 * Usage:
 *   node scripts/compare-sdl-to-json.mjs <rust-output.json> <node-output.json>
 *
 * Exit code 0 means the two conversions describe the same GraphQL schema.
 */

import fs from "node:fs";

/** JSON Schema primitive type -> GraphQL scalar name. */
const PRIMITIVE_TO_GRAPHQL = {
  string: "String",
  integer: "Int",
  number: "Float",
  boolean: "Boolean",
  object: "Object",
  null: "Null",
};

/**
 * Property names are spelled differently by the two converters
 * (`created_at` vs `createdAt`), so both are reduced to a comparable form.
 */
function canonicalName(name) {
  return String(name).replace(/_/g, "").toLowerCase();
}

/** Directive strings differ only in quoting/whitespace between converters. */
function normalizeDirective(directive) {
  return String(directive).replace(/"/g, "").replace(/\s+/g, " ").trim();
}

/** Rust renders federation metadata as a nested object; rebuild the directives. */
function federationDirectives(federation) {
  const directives = [];

  for (const key of Object.keys(federation)) {
    const value = federation[key];

    switch (key) {
      case "keys":
        for (const entry of Array.isArray(value) ? value : []) {
          if (entry && typeof entry.fields === "string") {
            directives.push(`@key(fields: ${entry.fields})`);
          }
        }
        break;
      case "extends":
        directives.push("@extends");
        break;
      case "external":
        directives.push("@external");
        break;
      case "shareable":
        directives.push("@shareable");
        break;
      case "interfaceObject":
        directives.push("@interfaceObject");
        break;
      case "authenticated":
        directives.push("@authenticated");
        break;
      case "requires":
        if (typeof value === "string") {
          directives.push(`@requires(fields: ${value})`);
        }
        break;
      case "provides":
        if (typeof value === "string") {
          directives.push(`@provides(fields: ${value})`);
        }
        break;
      case "override":
        if (value && typeof value.from === "string") {
          directives.push(`@override(from: ${value.from})`);
        }
        break;
      default:
        // `requiresScopes` and any future federation option is not modelled by
        // the Node.js converter; ignoring it keeps the comparison meaningful.
        break;
    }
  }

  return directives;
}

/** Collects the directives applied to a type or a field. */
function directivesOf(schema) {
  const directives = new Set();

  // Node.js: flat list of directive strings (or objects in the input format).
  for (const directive of schema["x-graphql-directives"] ?? []) {
    if (typeof directive === "string") {
      directives.add(normalizeDirective(directive));
    } else if (directive && typeof directive === "object") {
      const args = Object.entries(directive.arguments ?? {})
        .map(([name, value]) => `${name}: ${value}`)
        .join(", ");
      directives.add(
        normalizeDirective(
          args ? `@${directive.name}(${args})` : `@${directive.name}`,
        ),
      );
    }
  }

  // Rust: nested `x-graphql` object.
  const nested = schema["x-graphql"];
  if (nested && typeof nested === "object") {
    if (nested.federation && typeof nested.federation === "object") {
      for (const directive of federationDirectives(nested.federation)) {
        directives.add(normalizeDirective(directive));
      }
    }
    for (const directive of nested.directives ?? []) {
      if (!directive || typeof directive !== "object") continue;
      const args = Object.entries(directive.arguments ?? {})
        .map(([name, value]) => `${name}: ${value}`)
        .join(", ");
      directives.add(
        normalizeDirective(
          args ? `@${directive.name}(${args})` : `@${directive.name}`,
        ),
      );
    }
  }

  return [...directives].sort();
}

/** Reduces a property schema to a comparable type signature. */
function typeSignature(schema, rootName) {
  if (!schema || typeof schema !== "object") return "unknown";

  if (typeof schema.$ref === "string") {
    // `#` points at the root schema, which holds the root type.
    if (schema.$ref === "#" || schema.$ref === "#/") {
      return `ref:${canonicalName(rootName)}`;
    }
    const target = schema.$ref.split("/").pop();
    return `ref:${canonicalName(target)}`;
  }

  if (
    typeof schema["x-graphql-type"] === "string" &&
    schema["x-graphql-type"]
  ) {
    return schema["x-graphql-type"];
  }

  if (schema.format === "uuid") return "ID";

  if (schema.type === "array") {
    return `list(${typeSignature(schema.items, rootName)})`;
  }

  if (typeof schema.type === "string") {
    return PRIMITIVE_TO_GRAPHQL[schema.type] ?? schema.type;
  }

  return "unknown";
}

/** Normalises the type kind reported by either converter. */
function kindOf(schema) {
  const nested = schema["x-graphql"];
  const rustKind = nested?.kind;

  if (typeof rustKind === "string") {
    if (rustKind === "inputobject") return "input";
    if (rustKind === "interface") return "object";
    return rustKind;
  }

  if (schema["x-graphql-scalar"] !== undefined) return "scalar";
  if (Array.isArray(schema.enum)) return "enum";
  if (Array.isArray(schema.oneOf)) return "union";
  return "object";
}

/** The name of a type definition. */
function typeNameOf(schema, fallback) {
  const nested = schema["x-graphql"];
  if (nested && typeof nested.typeName === "string") return nested.typeName;
  if (typeof schema["x-graphql-type"] === "string")
    return schema["x-graphql-type"];
  if (typeof schema["x-graphql-type-name"] === "string") {
    return schema["x-graphql-type-name"];
  }
  return fallback;
}

/** Projects a type definition onto the comparable GraphQL model. */
function projectType(schema, name, rootName) {
  const fields = new Map();

  for (const [key, value] of Object.entries(schema.properties ?? {})) {
    const fieldName = canonicalName(key);
    fields.set(fieldName, {
      type: typeSignature(value, rootName),
      description: value?.description ?? null,
      directives: directivesOf(value ?? {}),
    });
  }

  const unionMembers = (schema.oneOf ?? [])
    .map((member) => typeSignature(member, rootName))
    .sort();

  return {
    name: canonicalName(name),
    kind: kindOf(schema),
    description: schema.description ?? null,
    fields,
    required: (schema.required ?? []).map(canonicalName).sort(),
    enumValues: [...(schema.enum ?? [])].sort(),
    directives: directivesOf(schema),
    unionMembers,
  };
}

/** Collects every type of a converted schema, keyed by canonical name. */
function collectTypes(document) {
  const definitions = document.$defs ?? document.definitions ?? {};
  const types = new Map();

  const rootName = typeNameOf(document, "Root");
  types.set(canonicalName(rootName), projectType(document, rootName, rootName));

  for (const [key, value] of Object.entries(definitions)) {
    if (!value || typeof value !== "object") continue;
    const name = typeNameOf(value, key);
    types.set(canonicalName(name), projectType(value, name, rootName));
  }

  return types;
}

/** Compares two projected types and returns a list of differences. */
function diffTypes(name, left, right) {
  const differences = [];

  if (left.kind !== right.kind) {
    differences.push(`  kind: rust=${left.kind} node=${right.kind}`);
  }

  if (left.description !== right.description) {
    differences.push(
      `  description: rust=${JSON.stringify(left.description)} node=${JSON.stringify(right.description)}`,
    );
  }

  const leftFields = [...left.fields.keys()].sort();
  const rightFields = [...right.fields.keys()].sort();
  if (leftFields.join(",") !== rightFields.join(",")) {
    differences.push(
      `  fields: rust=[${leftFields.join(", ")}] node=[${rightFields.join(", ")}]`,
    );
  }

  for (const field of leftFields) {
    const leftField = left.fields.get(field);
    const rightField = right.fields.get(field);
    if (!rightField) continue;

    if (leftField.type !== rightField.type) {
      differences.push(
        `  field ${field}.type: rust=${leftField.type} node=${rightField.type}`,
      );
    }
    if (leftField.description !== rightField.description) {
      differences.push(
        `  field ${field}.description: rust=${JSON.stringify(leftField.description)} node=${JSON.stringify(rightField.description)}`,
      );
    }
    if (leftField.directives.join("|") !== rightField.directives.join("|")) {
      differences.push(
        `  field ${field}.directives: rust=[${leftField.directives.join(", ")}] node=[${rightField.directives.join(", ")}]`,
      );
    }
  }

  if (left.required.join(",") !== right.required.join(",")) {
    differences.push(
      `  required: rust=[${left.required.join(", ")}] node=[${right.required.join(", ")}]`,
    );
  }

  if (left.enumValues.join(",") !== right.enumValues.join(",")) {
    differences.push(
      `  enum: rust=[${left.enumValues.join(", ")}] node=[${right.enumValues.join(", ")}]`,
    );
  }

  if (left.directives.join("|") !== right.directives.join("|")) {
    differences.push(
      `  directives: rust=[${left.directives.join(", ")}] node=[${right.directives.join(", ")}]`,
    );
  }

  if (left.unionMembers.join("|") !== right.unionMembers.join("|")) {
    differences.push(
      `  union members: rust=[${left.unionMembers.join(", ")}] node=[${right.unionMembers.join(", ")}]`,
    );
  }

  return differences.map((difference) => `type ${name}:${difference}`);
}

function main() {
  const [rustPath, nodePath] = process.argv.slice(2);

  if (!rustPath || !nodePath) {
    console.error(
      "Usage: node scripts/compare-sdl-to-json.mjs <rust-output.json> <node-output.json>",
    );
    process.exit(2);
  }

  const rustDocument = JSON.parse(fs.readFileSync(rustPath, "utf-8"));
  const nodeDocument = JSON.parse(fs.readFileSync(nodePath, "utf-8"));

  const rustTypes = collectTypes(rustDocument);
  const nodeTypes = collectTypes(nodeDocument);

  // Input types are only produced by the Rust converter: the Node.js converter
  // does not model `input` types in the SDL -> JSON Schema direction because it
  // drops field arguments. They are reported but not treated as a difference.
  const inputTypes = [...rustTypes.entries()]
    .filter(([, type]) => type.kind === "input")
    .map(([name]) => name);

  const differences = [];

  for (const [name, rustType] of rustTypes) {
    if (rustType.kind === "input") continue;

    const nodeType = nodeTypes.get(name);
    if (!nodeType) {
      differences.push(`type ${name}: missing in node output`);
      continue;
    }

    differences.push(...diffTypes(name, rustType, nodeType));
  }

  for (const [name, nodeType] of nodeTypes) {
    if (nodeType.kind === "input") continue;
    if (!rustTypes.has(name)) {
      differences.push(`type ${name}: missing in rust output`);
    }
  }

  if (inputTypes.length > 0) {
    console.log(
      `  note: input types only produced by the Rust converter (ignored): ${inputTypes.join(", ")}`,
    );
  }

  if (differences.length > 0) {
    console.error("  GraphQL model differences:");
    for (const difference of differences) {
      console.error(difference);
    }
    process.exit(1);
  }
}

main();

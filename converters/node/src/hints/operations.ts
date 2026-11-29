/**
 * GraphQL operation type generation from x-graphql-operations extension.
 *
 * Parses the `x-graphql-operations` top-level schema extension and
 * generates `type Query`, `type Mutation`, and `type Subscription`
 * blocks in the output SDL.
 *
 * Mirrors the Rust implementation in `converters/rust/src/hints/operations.rs`.
 */

import { formatGraphQLValue } from "../graphql-literal.js";

export interface OperationArgument {
  name: string;
  graphqlType: string;
  description?: string;
  defaultValue?: string;
}

export interface OperationField {
  name: string;
  graphqlType: string;
  description?: string;
  arguments: OperationArgument[];
  deprecated?: string;
}

export interface OperationsConfig {
  queries: OperationField[];
  mutations: OperationField[];
  subscriptions: OperationField[];
}

interface ArgumentConfig {
  type?: string;
  "x-graphql-type"?: string;
  description?: string;
  default?: unknown;
}

interface FieldConfig {
  type?: string;
  description?: string;
  args?: Record<string, ArgumentConfig>;
  arguments?: Record<string, ArgumentConfig>;
  deprecated?: boolean | string;
}

/** Parse `x-graphql-operations` from the schema root. */
export function parseOperations(schema: any): OperationsConfig {
  const obj = schema as Record<string, unknown> | undefined;
  if (!obj || typeof obj !== "object") {
    return { queries: [], mutations: [], subscriptions: [] };
  }

  const ops = (obj as Record<string, unknown>)["x-graphql-operations"] as
    Record<string, unknown> | undefined;
  if (!ops) {
    return { queries: [], mutations: [], subscriptions: [] };
  }

  return {
    queries: parseOperationGroup(ops["queries"]),
    mutations: parseOperationGroup(ops["mutations"]),
    subscriptions: parseOperationGroup(ops["subscriptions"]),
  };
}

function parseOperationGroup(group: unknown): OperationField[] {
  const fieldsObj = (group as Record<string, unknown> | undefined) ?? undefined;
  if (!fieldsObj || typeof fieldsObj !== "object") {
    return [];
  }

  return Object.entries(fieldsObj as Record<string, unknown>)
    .map(([name, fieldConfig]) => {
      const fieldObj = fieldConfig as FieldConfig;
      if (!fieldObj || typeof fieldObj !== "object") {
        return null;
      }
      const graphqlType = fieldObj.type ?? "String";
      const description = fieldObj.description;
      const deprecated =
        typeof fieldObj.deprecated === "string"
          ? fieldObj.deprecated
          : fieldObj.deprecated === true
            ? ""
            : undefined;
      const arguments_ = parseArguments(fieldObj.args ?? fieldObj.arguments);
      const result: OperationField = {
        name,
        graphqlType,
        description,
        arguments: arguments_,
        deprecated,
      };
      return result;
    })
    .filter((f): f is OperationField => f !== null);
}

function parseArguments(argsValue: unknown): OperationArgument[] {
  if (!argsValue || typeof argsValue !== "object") {
    return [];
  }
  const result: OperationArgument[] = [];
  for (const [name, argConfig] of Object.entries(
    argsValue as Record<string, unknown>,
  )) {
    const argObj = argConfig as ArgumentConfig;
    if (!argObj || typeof argObj !== "object") continue;
    const graphqlType = argObj.type ?? argObj["x-graphql-type"] ?? "String";
    const description = argObj.description;
    // Defaults are embedded into SDL, so they must be serialized with the
    // GraphQL literal rules (unquoted input-object keys, no exponential
    // notation, escaped strings) rather than with `JSON.stringify`.
    const defaultValue =
      argObj.default !== undefined
        ? formatGraphQLValue(argObj.default)
        : undefined;
    result.push({ name, graphqlType, description, defaultValue });
  }
  return result;
}

/**
 * Format a description as a GraphQL block string.
 *
 * Block strings are used for every description so that the text is emitted
 * verbatim. In a GraphQL block string the *only* escape sequence is `\"""`
 * (a backslash otherwise has no special meaning), so escaping backslashes is
 * both unnecessary and wrong — it would emit `foo\bar` as `foo\\bar` and read
 * back a different value.
 *
 * What does have to be handled is a value that would collide with the closing
 * delimiter. `"""x\"""` and `"""x""""` are both unterminated, because the
 * trailing `\` or `"` combines with the closing `"""`. Those descriptions are
 * emitted in the multi-line form instead, where the value is followed by a
 * newline and the delimiters sit on their own lines:
 *
 * - a block string may not contain a triple quote, so `"""` becomes `\"""`;
 * - a block string may not *end* with a double quote or a backslash.
 */
function formatDescription(desc: string): string {
  const trimmed = typeof desc === "string" ? desc.trim() : "";
  if (!trimmed) return "";
  // Block strings have exactly one escape sequence (`\"""`); every other
  // backslash is literal, so this deliberately does not double them. The
  // trailing-delimiter hazard is handled by the multi-line branch below.
  // codeql[js/incomplete-sanitization] Escaping backslashes in a GraphQL block string would corrupt the value (only \""" is an escape), matching graphql-js's own escapeBlockString; a trailing backslash or quote is routed to the multi-line form instead.
  const escaped = trimmed.replace(/"""/g, '\\"""');
  if (
    escaped.includes("\n") ||
    escaped.endsWith('"') ||
    escaped.endsWith("\\")
  ) {
    return `"""\n${escaped}\n"""`;
  }
  return `"""${escaped}"""`;
}

/**
 * Detect whether `sdl` already contains an object type *definition* with the
 * given name.
 *
 * The pattern is line-anchored, so a type whose name merely starts with the
 * same prefix (`type QueryFilter`) is not mistaken for `type Query`, and
 * block strings are stripped first, so that a type name mentioned inside a
 * description is not matched either.
 *
 * Type *extensions* (`extend type Query`) deliberately do not count as a
 * definition: an extension does not define the type, so the base type is
 * still required.  A document may hold both `type Query` and
 * `extend type Query` — GraphQL merges the fields of the extension into the
 * base type — so emitting a fresh `type Query` next to an existing extension
 * is valid, as long as the two do not define the same field name with
 * conflicting types.
 */
function hasTypeDefinition(sdl: string, typeName: string): boolean {
  const withoutDescriptions = sdl.replace(/"""[\s\S]*?"""/g, '""');
  // `typeName` is always one of the fixed operation type names.
  return new RegExp(`^\\s*type\\s+${typeName}\\b`, "m").test(
    withoutDescriptions,
  );
}

/** Generate SDL for an operation type (Query, Mutation, or Subscription). */
export function generateOperationType(
  typeName: string,
  fields: OperationField[],
): string | null {
  if (fields.length === 0) return null;

  const lines: string[] = [`type ${typeName} {`];

  for (const field of fields) {
    if (field.description) {
      lines.push(`  ${formatDescription(field.description)}`);
    }

    let argsStr = "";
    if (field.arguments.length > 0) {
      const hasDescriptions = field.arguments.some((a) => a.description);
      if (hasDescriptions) {
        const argLines: string[] = [];
        for (const arg of field.arguments) {
          if (arg.description) {
            argLines.push(`    ${formatDescription(arg.description)}`);
          }
          let argStr = `    ${arg.name}: ${arg.graphqlType}`;
          if (arg.defaultValue) {
            argStr += ` = ${arg.defaultValue}`;
          }
          argLines.push(argStr);
        }
        argsStr = `(\n${argLines.join("\n")}\n  )`;
      } else {
        const argParts: string[] = [];
        for (const arg of field.arguments) {
          let argStr = `${arg.name}: ${arg.graphqlType}`;
          if (arg.defaultValue) {
            argStr += ` = ${arg.defaultValue}`;
          }
          argParts.push(argStr);
        }
        argsStr = `(${argParts.join(", ")})`;
      }
    }

    let fieldLine = `  ${field.name}${argsStr}: ${field.graphqlType}`;

    if (field.deprecated !== undefined) {
      if (field.deprecated === "") {
        fieldLine += " @deprecated";
      } else {
        // The reason is embedded in SDL, so it is serialized with the
        // GraphQL string rules instead of raw interpolation.
        fieldLine += ` @deprecated(reason: ${formatGraphQLValue(field.deprecated)})`;
      }
    }

    lines.push(fieldLine);
  }

  lines.push("}");
  return lines.join("\n");
}

/**
 * Generate all operation type SDL blocks.
 *
 * Only the *newly generated* blocks are returned — the existing SDL is never
 * echoed back, so the caller can append the result without duplicating the
 * document.
 *
 * Every operation type is guarded independently: a `type Query` in the
 * existing SDL suppresses the `Query` block only, `Mutation` and
 * `Subscription` are still emitted when they are missing.
 */
export function generateOperationsSdl(
  config: OperationsConfig,
  existingSdl: string = "",
): string {
  const blocks: string[] = [];

  const querySdl = generateOperationType("Query", config.queries);
  if (querySdl && !hasTypeDefinition(existingSdl, "Query")) {
    blocks.push(querySdl);
  }

  const mutationSdl = generateOperationType("Mutation", config.mutations);
  if (mutationSdl && !hasTypeDefinition(existingSdl, "Mutation")) {
    blocks.push(mutationSdl);
  }

  const subscriptionSdl = generateOperationType(
    "Subscription",
    config.subscriptions,
  );
  if (subscriptionSdl && !hasTypeDefinition(existingSdl, "Subscription")) {
    blocks.push(subscriptionSdl);
  }

  if (blocks.length === 0) return "";
  blocks.push("");

  return blocks.join("\n\n");
}

/** Append operation types to existing SDL. */
export function injectOperations(
  sdl: string,
  config: OperationsConfig,
): string {
  const opsSdl = generateOperationsSdl(config, sdl);
  if (!opsSdl) return sdl;
  return sdl.trim().length > 0
    ? `${sdl.trimEnd()}\n\n${opsSdl.trim()}`
    : opsSdl.trim();
}

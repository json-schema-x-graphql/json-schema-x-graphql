/**
 * X-GraphQL attribute linting.
 *
 * Detects deprecated attributes, missing type names,
 * and naming convention violations.
 */

export interface ValidationIssue {
  path: string;
  message: string;
  severity: "error" | "warning";
  validator: string;
}

const DEPRECATED_ATTRIBUTES: Record<string, string> = {
  "x-fpds-source": "x-graphql-source-reference",
  "x-fpds-mapping-type": "x-graphql-source-mapping-type",
  "x-mapping-notes": "x-graphql-mapping-notes",
  "x-source-table": "x-graphql-source-table",
  "x-source-field-name": "x-graphql-source-field-name",
  "x-update-note": "x-graphql-update-note",
  "x-sensitive": "x-graphql-sensitive-data",
  "x-cost": "x-graphql-query-cost",
  "x-complexity": "x-graphql-query-complexity",
};

const ALLOWED_NON_GRAPHQL: Set<string> = new Set([
  "x-request-id",
  "x-correlation-id",
  "x-trace-id",
  "x-original-type",
  "x-schema-version",
  "x-last-updated",
  "x-source-path",
]);

/**
 * Keywords whose object members are keyed by user-chosen names — data
 * property names or type names — instead of being annotation positions.
 *
 * The keys of these maps are *not* annotations, so a property literally named
 * `x-cost` must not be reported as a deprecated attribute.
 */
const NAME_KEYED_MAPS: Set<string> = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
]);

/** Lint a JSON Schema value for x-graphql attribute issues. */
export function lintSchema(schema: any): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  lintValue(schema, "$", issues);
  return issues;
}

function lintValue(value: any, path: string, issues: ValidationIssue[]): void {
  if (!value || typeof value !== "object") return;

  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      lintValue(v, `${path}[${i}]`, issues);
    });
    return;
  }

  const obj = value as Record<string, unknown>;

  // Deprecated x-* attributes
  for (const [deprecated, replacement] of Object.entries(
    DEPRECATED_ATTRIBUTES,
  )) {
    if (deprecated in obj) {
      issues.push({
        path: `${path}.${deprecated}`,
        message: `Deprecated attribute '${deprecated}' found. Use '${replacement}' instead.`,
        severity: "error",
        validator: "x-graphql-lint",
      });
    }
  }

  // Invalid x-* prefix detection
  for (const key of Object.keys(obj)) {
    if (
      key.startsWith("x-") &&
      !key.startsWith("x-graphql-") &&
      !key.startsWith("x-viaduct-") &&
      !ALLOWED_NON_GRAPHQL.has(key)
    ) {
      issues.push({
        path: `${path}.${key}`,
        message: `Non-standard x-* attribute '${key}'. Consider using x-graphql-* namespace.`,
        severity: "warning",
        validator: "x-graphql-lint",
      });
    }
  }

  // Recurse
  for (const [k, v] of Object.entries(obj)) {
    const newPath = path === "$" ? `$.${k}` : `${path}.${k}`;

    if (
      NAME_KEYED_MAPS.has(k) &&
      v &&
      typeof v === "object" &&
      !Array.isArray(v)
    ) {
      // The members of these maps are named by the user, not annotated — lint
      // the child schemas directly instead of checking the map's keys.
      for (const [name, child] of Object.entries(
        v as Record<string, unknown>,
      )) {
        lintValue(child, `${newPath}.${name}`, issues);
      }
      continue;
    }

    lintValue(v, newPath, issues);
  }
}

/** Validate completeness of x-graphql annotations on definitions. */
export function lintDefinitionsCompleteness(schema: any): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const obj = schema as Record<string, unknown> | undefined;
  if (!obj || typeof obj !== "object") return issues;

  const defs = ((obj as Record<string, unknown>)["$defs"] ??
    (obj as Record<string, unknown>)["definitions"]) as
    Record<string, unknown> | undefined;
  if (!defs) return issues;

  for (const [defName, defSchema] of Object.entries(defs)) {
    if (!defSchema || typeof defSchema !== "object") continue;
    const defObj = defSchema as Record<string, unknown>;

    // Skip scalar/enum-only definitions
    if (defObj["x-graphql-type-kind"] === "SCALAR") continue;
    if (defObj["x-graphql-enum"]) continue;

    // Check for type-name
    const hasTypeName = "x-graphql-type-name" in defObj;
    const hasTitle = "title" in defObj;
    const isObject = defObj.type === "object";

    if (isObject && !hasTypeName && !hasTitle) {
      issues.push({
        path: `$.$defs.${defName}`,
        message: `Object definition '${defName}' missing x-graphql-type-name. Consider adding one for explicit type naming.`,
        severity: "warning",
        validator: "x-graphql-lint",
      });
    }

    // Check type-name PascalCase
    const typeName = defObj["x-graphql-type-name"] as string | undefined;
    if (typeName) {
      const firstChar = typeName[0];
      if (firstChar && firstChar !== firstChar.toUpperCase()) {
        issues.push({
          path: `$.$defs.${defName}.x-graphql-type-name`,
          message: `Type name '${typeName}' should use PascalCase (start with uppercase).`,
          severity: "warning",
          validator: "x-graphql-lint",
        });
      }
    }

    // Check field names in properties
    const properties = defObj["properties"] as
      Record<string, unknown> | undefined;
    if (properties) {
      for (const [propName, propSchema] of Object.entries(properties)) {
        if (!propSchema || typeof propSchema !== "object") continue;
        const propObj = propSchema as Record<string, unknown>;
        const fieldName = propObj["x-graphql-field-name"] as string | undefined;
        if (fieldName && fieldName.includes("_")) {
          issues.push({
            path: `$.$defs.${defName}.properties.${propName}.x-graphql-field-name`,
            message: `Field name '${fieldName}' uses snake_case. GraphQL fields should use camelCase.`,
            severity: "warning",
            validator: "x-graphql-lint",
          });
        }
      }
    }
  }

  return issues;
}

/** Run all linting rules and return combined issues. */
export function lintAll(schema: any): ValidationIssue[] {
  return [...lintSchema(schema), ...lintDefinitionsCompleteness(schema)];
}

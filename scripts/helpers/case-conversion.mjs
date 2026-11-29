/**
 * Case conversion helpers shared by the validation scripts.
 *
 * The behaviour mirrors `converters/node/src/case-conversion.ts` so that the
 * scripts and the converters agree on how field names are normalised.
 */

/**
 * Convert camelCase or PascalCase to snake_case.
 *
 * @param {string} str
 * @returns {string}
 */
export function camelToSnake(str) {
  return String(str)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

/**
 * Convert snake_case to camelCase.
 *
 * @param {string} str
 * @returns {string}
 */
export function snakeToCamel(str) {
  return String(str).replace(/_([a-zA-Z0-9])/g, (_, char) =>
    char.toUpperCase(),
  );
}

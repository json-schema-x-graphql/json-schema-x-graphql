/**
 * GraphQL literal serialization.
 *
 * JSON's `JSON.stringify` is *not* a valid GraphQL value serializer:
 *
 * - object keys are quoted (`{"ttl":60}`), but GraphQL input-object fields
 *   must be unquoted Names (`{ttl: 60}`);
 * - strings are not escaped for the GraphQL grammar in every code path;
 * - numbers can be emitted in exponential form (`1e+21`), which the GraphQL
 *   lexer rejects.
 *
 * This module provides the single serializer used by every site that has to
 * embed a runtime value into SDL — directive arguments, field argument
 * defaults and operation argument defaults — so that the emitted SDL always
 * parses.
 *
 * Mirrors the behaviour of the Rust converter's `format_graphql_value`
 * helper in `converters/rust/src/json_to_graphql.rs`.
 */
import { ConversionError } from "./errors.js";
/** A GraphQL `Name`: an underscore or ASCII letter followed by word characters. */
const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;
/** GraphQL `Int` is a signed 32-bit integer. */
const GRAPHQL_INT_MAX = 2147483647;
/**
 * Expand exponential notation into plain decimal digits.
 *
 * `String(1e21)` yields `"1e+21"`, which the GraphQL lexer rejects because a
 * Float literal may not contain an exponent. Expanding it keeps the value
 * exact, since the mantissa digits are preserved verbatim.
 */
function expandExponential(value) {
    const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(value);
    if (!match)
        return value;
    const [, sign, intPart, fracPart = "", expPart] = match;
    const exponent = Number(expPart);
    const digits = intPart + fracPart;
    const pointIndex = intPart.length + exponent;
    if (pointIndex <= 0) {
        return `${sign}0.${"0".repeat(-pointIndex)}${digits}`;
    }
    if (pointIndex >= digits.length) {
        return `${sign}${digits}${"0".repeat(pointIndex - digits.length)}`;
    }
    return `${sign}${digits.slice(0, pointIndex)}.${digits.slice(pointIndex)}`;
}
/** Serialize a number as a GraphQL `Int` or `Float` literal. */
function formatNumber(value) {
    if (!Number.isFinite(value)) {
        throw new ConversionError(`Cannot serialize non-finite number ${String(value)} as a GraphQL value`, "INVALID_LITERAL");
    }
    // Always run through `expandExponential`: `String(1e21)` is `"1e+21"` even
    // though the value is an integer, and GraphQL's lexer rejects exponents in
    // both Int and Float literals. The Rust engine's `Display` for f64 never
    // emits an exponent, so expanding here is what keeps the two in parity.
    return expandExponential(String(value));
}
/**
 * Coerce an arbitrary object key into a valid GraphQL `Name`.
 *
 * GraphQL input-object fields are `Name : Value` — there is no quoted-key
 * form — so a key that is not a legal Name has to be rewritten rather than
 * quoted. Collisions introduced by the rewrite are disambiguated with a
 * numeric suffix so the emitted object stays unambiguous.
 */
function toGraphQLName(key, used) {
    let name = key.replace(/[^_0-9A-Za-z]/g, "_");
    if (!/^[_A-Za-z]/.test(name)) {
        name = `_${name}`;
    }
    if (!used.has(name)) {
        used.add(name);
        return name;
    }
    let index = 1;
    while (used.has(`${name}_${index}`)) {
        index += 1;
    }
    const unique = `${name}_${index}`;
    used.add(unique);
    return unique;
}
/**
 * Serialize a runtime value as a GraphQL literal.
 *
 * - strings are escaped for the GraphQL string grammar;
 * - numbers become `Int`/`Float` literals without exponential notation;
 * - booleans and `null` use their GraphQL spellings;
 * - arrays become `[a, b]`;
 * - objects become `{key: value}` with unquoted Name keys.
 */
export function formatGraphQLValue(value) {
    if (value === null || value === undefined)
        return "null";
    switch (typeof value) {
        case "string":
            return JSON.stringify(value);
        case "number":
            return formatNumber(value);
        case "boolean":
            return value ? "true" : "false";
        case "bigint":
            return value.toString();
        case "object":
            break;
        default:
            return JSON.stringify(String(value));
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => formatGraphQLValue(item)).join(", ")}]`;
    }
    const entries = Object.entries(value);
    if (entries.length === 0)
        return "{}";
    const usedNames = new Set();
    const parts = entries.map(([key, entryValue]) => {
        const name = toGraphQLName(key, usedNames);
        return `${name}: ${formatGraphQLValue(entryValue)}`;
    });
    return `{${parts.join(", ")}}`;
}
/**
 * Serialize a runtime value for use as a GraphQL argument default.
 *
 * `undefined` yields `undefined` so callers can distinguish "no default"
 * from "default of null".
 */
export function formatGraphQLDefault(value) {
    if (value === undefined)
        return undefined;
    return formatGraphQLValue(value);
}
export { GRAPHQL_NAME, GRAPHQL_INT_MAX };
export { expandExponential };
//# sourceMappingURL=graphql-literal.js.map
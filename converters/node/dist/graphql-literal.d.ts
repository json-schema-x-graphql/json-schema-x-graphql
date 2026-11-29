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
/** A GraphQL `Name`: an underscore or ASCII letter followed by word characters. */
declare const GRAPHQL_NAME: RegExp;
/** GraphQL `Int` is a signed 32-bit integer. */
declare const GRAPHQL_INT_MAX = 2147483647;
/**
 * Expand exponential notation into plain decimal digits.
 *
 * `String(1e21)` yields `"1e+21"`, which the GraphQL lexer rejects because a
 * Float literal may not contain an exponent. Expanding it keeps the value
 * exact, since the mantissa digits are preserved verbatim.
 */
declare function expandExponential(value: string): string;
/**
 * Serialize a runtime value as a GraphQL literal.
 *
 * - strings are escaped for the GraphQL string grammar;
 * - numbers become `Int`/`Float` literals without exponential notation;
 * - booleans and `null` use their GraphQL spellings;
 * - arrays become `[a, b]`;
 * - objects become `{key: value}` with unquoted Name keys.
 */
export declare function formatGraphQLValue(value: unknown): string;
/**
 * Serialize a runtime value for use as a GraphQL argument default.
 *
 * `undefined` yields `undefined` so callers can distinguish "no default"
 * from "default of null".
 */
export declare function formatGraphQLDefault(value: unknown): string | undefined;
export { GRAPHQL_NAME, GRAPHQL_INT_MAX };
export { expandExponential };

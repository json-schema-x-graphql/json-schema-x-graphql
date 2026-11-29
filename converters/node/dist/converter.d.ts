/**
 * JSON Schema <-> GraphQL Converter with deep $ref resolution.
 *
 * This module normalizes converter options, resolves nested JSON Pointer references,
 * and produces deterministic GraphQL SDL output that mirrors the behavior of the
 * Rust implementation as closely as possible.
 */
import type { ConverterOptions, ConvertInput, ConversionResult } from "./generated/types.js";
export * from "./generated/types.js";
import { IJsonSchemaConverter, ExtendedConverterOptions, JsonSchemaInput } from "./interfaces.js";
import { normalizeFederationExtensions } from "./normalization/directives.js";
export { normalizeFederationExtensions };
export * from "./standard-schema.js";
export { generateTypeScript } from "./codegen.js";
export { filterSdlDirectives, ensureFederationDirectives, type DirectiveFilterMode as LibDirectiveFilterMode, type DirectiveTier, } from "./directive-filter.js";
export * from "./hints/index.js";
export { lintSchema, lintAll } from "./validation-lint.js";
import { ConversionError } from "./errors.js";
export { ConversionError };
export declare function jsonSchemaToGraphQL(jsonSchemaInput: JsonSchemaInput, options?: ExtendedConverterOptions): string;
export declare function graphqlToJsonSchema(graphqlSdl: string, options?: ConverterOptions): string;
export declare class Converter implements IJsonSchemaConverter {
    convert(input: ConvertInput): Promise<ConversionResult>;
}

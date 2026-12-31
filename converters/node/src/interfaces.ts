import {
  ConvertInput,
  ConversionResult,
  ConverterOptions,
  DirectiveFilterMode,
  FederationVersion,
  NamingConvention,
  IdInferenceStrategy,
  OutputFormat,
  RefNaming,
} from "./generated/types.js";

export interface IJsonSchemaConverter {
  convert(input: ConvertInput): Promise<ConversionResult>;
}

// The GraphQL API enum uses SCREAMING_SNAKE_CASE (BASENAME, FILE_AND_PATH,
// HASH) while the internal pipeline uses the original lowercase values
// (basename, file_and_path, hash). Both are accepted here and normalized
// in `normalizeOptions`.
export type ExtendedConverterOptions = Omit<ConverterOptions, "refNaming"> & {
  refNaming?: RefNaming | "basename" | "file_and_path" | "hash" | null;
  maxDepth?: number;
  excludeTypeSuffixes?: string[];
  includeOperationalTypes?: boolean;
};

export interface NormalizedConverterOptions {
  validate: boolean;
  includeDescriptions: boolean;
  preserveFieldOrder: boolean;
  federationVersion: FederationVersion;
  includeFederationDirectives: boolean;
  namingConvention: NamingConvention;
  inferIds: boolean;
  idStrategy: IdInferenceStrategy;
  outputFormat: OutputFormat;
  failOnWarning: boolean;
  maxDepth: number;
  excludeTypes: string[];
  excludePatterns: string[];
  excludeRegexes: RegExp[];
  descriptionBlockThreshold: number;
  emitEmptyTypes: boolean;
  inlineObjectThreshold: number;
  refNaming: "basename" | "file_and_path" | "hash";
  excludeTypeSuffixes: string[];
  includeOperationalTypes: boolean;
  directiveFilterMode: DirectiveFilterMode;
}

export interface JsonSchema {
  $schema?: string;
  title?: string;
  description?: string;
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  $ref?: string;
  enum?: (string | number)[];
  format?: string;
  $defs?: Record<string, JsonSchema>;
  definitions?: Record<string, JsonSchema>;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
  "x-graphql-arguments"?: Record<string, GraphQLArgumentConfig>;
  "x-graphql-directives"?: (GraphQLDirective | string)[];
  "x-graphql-enum"?: GraphQLEnumConfig;
  "x-graphql-field-name"?: string;
  "x-graphql-implements"?: string[];
  "x-graphql-operations"?: GraphQLOperations;
  "x-graphql-scalar"?: string;
  "x-graphql-scalars"?: Record<string, GraphQLScalarConfig>;
  "x-graphql-type"?: string | { name?: string };
  "x-graphql-type-implements"?: string[];
  "x-graphql-type-name"?: string;
  "x-graphql-union-types"?: string[];
  [key: string]: any;
}

export interface GraphQLArgumentConfig {
  type?: string;
  "x-graphql-type"?: string;
  default?: unknown;
  [key: string]: unknown;
}

export interface GraphQLOperationArg extends GraphQLArgumentConfig {}

export interface GraphQLDirective {
  name?: string;
  arguments?: Record<string, unknown>;
}

export interface GraphQLEnumValue {
  name?: string;
  value?: string | number;
  description?: string;
}

export interface GraphQLEnumConfig {
  values?:
    | Array<string | number | GraphQLEnumValue>
    | Record<string, string | GraphQLEnumValue>;
}

export interface RestBinding {
  method: "GET";
  baseUrl?: string;
  path: string;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  responseMapping?: Record<string, string>;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface GraphQLOperationField {
  description?: string;
  type?: string;
  args?: Record<string, GraphQLOperationArg>;
  arguments?: Record<string, GraphQLOperationArg>;
  deprecated?: boolean | string;
  "x-rest-binding"?: RestBinding;
}

export interface GraphQLOperations {
  queries?: Record<string, GraphQLOperationField>;
  mutations?: Record<string, GraphQLOperationField>;
  subscriptions?: Record<string, GraphQLOperationField>;
}

export interface GraphQLScalarConfig {
  description?: string;
  [key: string]: unknown;
}

export interface ConversionContext {
  rootSchema: JsonSchema;
  options: NormalizedConverterOptions;
  generatedTypes: Set<string>;
  generating: Set<string>;
  building: Set<string>;
  usedScalars: Set<string>;
  output: string[];
  typeNames: Map<string, string>;
}

export type JsonSchemaInput = string | JsonSchema;

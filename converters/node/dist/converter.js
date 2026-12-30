/**
 * JSON Schema <-> GraphQL Converter with deep $ref resolution.
 *
 * This module normalizes converter options, resolves nested JSON Pointer references,
 * and produces deterministic GraphQL SDL output that mirrors the behavior of the
 * Rust implementation as closely as possible.
 */
export * from "./generated/types.js";
import { parse, print } from "graphql";
import { camelToSnake, snakeToCamel } from "./case-conversion.js";
import { expandExponential, formatGraphQLValue } from "./graphql-literal.js";
import { extractDirectives, normalizeFederationExtensions, printDirectives, } from "./normalization/directives.js";
export { normalizeFederationExtensions };
import { ensureConnectionType } from "./features/relay.js";
import { otelTracer } from "./otel.js";
export * from "./standard-schema.js";
export { generateTypeScript } from "./codegen.js";
import { filterSdlDirectives, } from "./directive-filter.js";
import { applyHints } from "./hints/index.js";
export { filterSdlDirectives, ensureFederationDirectives, } from "./directive-filter.js";
export * from "./hints/index.js";
import { lintAll } from "./validation-lint.js";
export { lintSchema, lintAll } from "./validation-lint.js";
import { ConversionError } from "./errors.js";
export { ConversionError };
// ExtendedConverterOptions and others moved to interfaces.ts
// NormalizedConverterOptions moved to interfaces.ts
// JsonSchema moved to interfaces.ts
// Helper interfaces moved to interfaces.ts
/**
 * Deterministic code-unit ordering.
 *
 * `String.prototype.localeCompare` depends on the runtime's locale and ICU
 * build, so it is not reproducible across environments — and it disagrees
 * with the Rust engine, which sorts property names with `Vec::sort()` on
 * `String` (byte order). `localeCompare` puts `"Beta"` *after* `"alpha"`
 * because locale collation ignores case at the primary level, whereas
 * code-unit ordering puts it before. This module promises deterministic
 * output that mirrors Rust, so the comparison is done on code units.
 *
 * (UTF-8 byte order and UTF-16 code-unit order agree on the whole BMP and on
 * the astral planes; they can only disagree between a U+E000-U+FFFF character
 * and a supplementary character, which cannot occur in a GraphQL name.)
 */
function compareCodeUnits(a, b) {
    if (a < b)
        return -1;
    if (a > b)
        return 1;
    return 0;
}
function shouldExcludeType(typeName, options) {
    if (!typeName)
        return true;
    // Always exclude introspection types
    if (typeName.startsWith("__")) {
        return true;
    }
    // Check if type is in explicit exclude list
    // When includeOperationalTypes is false, operational types in the list are excluded
    // When includeOperationalTypes is true, operational types are NOT excluded, but other custom types still are
    if (options.excludeTypes?.includes(typeName)) {
        // If includeOperationalTypes is true, don't exclude operational types even if they're in the list
        if (options.includeOperationalTypes) {
            const operationalTypes = ["Query", "Mutation", "Subscription"];
            if (operationalTypes.includes(typeName)) {
                // Skip exclusion for operational types when includeOperationalTypes is true
            }
            else {
                return true;
            }
        }
        else {
            return true;
        }
    }
    // Check suffixes
    if (options.excludeTypeSuffixes) {
        for (const suffix of options.excludeTypeSuffixes) {
            if (typeName.endsWith(suffix)) {
                return true;
            }
        }
    }
    // Check regexes
    if (options.excludeRegexes &&
        options.excludeRegexes.some((regex) => regex.test(typeName))) {
        return true;
    }
    return false;
}
/**
 * Whether a field name is excluded by `excludePatterns`.
 *
 * `excludePatterns` is documented as applying to type names *and* field names
 * individually (`generated/types.ts`), and the Rust engine checks it against
 * the sanitized field name in `convert_field` (`json_to_graphql.rs:1316`).
 * Only the regex patterns apply here: `excludeTypes` and
 * `excludeTypeSuffixes` are type-level concerns in both engines.
 */
function shouldExcludeField(fieldName, options) {
    if (!fieldName)
        return true;
    return (!!options.excludeRegexes &&
        options.excludeRegexes.some((regex) => regex.test(fieldName)));
}
// --- Public API ----------------------------------------------------------------
export function jsonSchemaToGraphQL(jsonSchemaInput, options = {}) {
    return otelTracer.startActiveSpan("jsonSchemaToGraphQL", (span) => {
        try {
            const result = jsonSchemaToGraphQLInternal(jsonSchemaInput, options);
            span.setAttribute("options.federationVersion", options.federationVersion || "AUTO");
            span.setStatus({ code: 1 }); // Ok
            return result;
        }
        catch (error) {
            span.recordException(error);
            span.setStatus({ code: 2, message: error.message }); // Error
            throw error;
        }
        finally {
            span.end();
        }
    });
}
function jsonSchemaToGraphQLInternal(jsonSchemaInput, options = {}) {
    const schemaRaw = typeof jsonSchemaInput === "string"
        ? JSON.parse(jsonSchemaInput)
        : jsonSchemaInput;
    const schema = normalizeFederationExtensions(schemaRaw);
    const normalized = normalizeOptions(options);
    const resolvedFederation = normalized.federationVersion === "AUTO"
        ? detectFederationVersion(schema)
        : normalized.federationVersion;
    const resolvedOptions = {
        ...normalized,
        federationVersion: resolvedFederation,
    };
    const context = {
        rootSchema: schema,
        options: resolvedOptions,
        generatedTypes: new Set(),
        generating: new Set(),
        building: new Set(),
        usedScalars: new Set(),
        output: [],
        typeNames: new Map(),
    };
    // Note: root-level x-graphql-scalars definitions are intentionally NOT
    // emitted by the core. Both engines define them via the hints pipeline
    // (hints/scalars.ts, mirrored in Rust's hints::scalars) using the registry
    // keys verbatim. Emitting them here with transformed names previously
    // produced duplicate scalars ("scalar Datetime" next to "scalar DateTime")
    // and dangling references.
    emitCustomEnums(schema, context);
    const definitions = schema.$defs || schema.definitions;
    if (definitions) {
        const entries = normalized.preserveFieldOrder
            ? Object.entries(definitions)
            : Object.entries(definitions).sort(([a], [b]) => compareCodeUnits(a, b));
        // First pass: assign names to all definitions to handle collisions
        const assignedNames = new Set(context.generatedTypes);
        for (const [defKey, defSchema] of entries) {
            const rawTypeName = getTypeName(defSchema, context, defKey) || defKey;
            let uniqueName = rawTypeName;
            let idx = 1;
            while (assignedNames.has(uniqueName)) {
                uniqueName = `${rawTypeName}${idx}`;
                idx++;
            }
            assignedNames.add(uniqueName);
            context.typeNames.set(`/$defs/${defKey}`, uniqueName);
            context.typeNames.set(`/definitions/${defKey}`, uniqueName);
        }
        // Second pass: generate types
        for (const [defKey, defSchema] of entries) {
            const typeName = context.typeNames.get(`/$defs/${defKey}`) ||
                context.typeNames.get(`/definitions/${defKey}`);
            if (typeName && !shouldExcludeType(typeName, context.options)) {
                convertTypeDefinition(defSchema, typeName, context);
            }
        }
    }
    // A root object type must be named. Both engines derive the name from
    // `x-graphql-type-name` / `x-graphql.typeName` / `title`; when none of those
    // is present Node used to invent `Root`, which can collide with a real user
    // type and does not follow the naming convention the rest of the conversion
    // applies. Rust refuses to guess (json_to_graphql.rs, `missing_field`), and
    // that is the safer of the two behaviours, so Node now matches it exactly —
    // including the condition (only an object with `properties` and no `$defs`
    // /`definitions` is an error; otherwise no root type is emitted at all).
    const rootTypeName = getTypeName(schema, context);
    if (rootTypeName) {
        context.typeNames.set("#", rootTypeName);
        context.typeNames.set("#/", rootTypeName);
    }
    else if (schema.properties && !schema.$defs && !schema.definitions) {
        throw new ConversionError("Missing required field: title or x-graphql-type-name (required for root object type)", "MISSING_FIELD");
    }
    if (rootTypeName && !shouldExcludeType(rootTypeName, context.options)) {
        convertTypeDefinition(schema, rootTypeName, context);
    }
    emitImpliedScalars(context);
    // Operation types from `x-graphql-operations` are rendered by the hints
    // pipeline (`applyHints` -> `injectOperations`), which is the single
    // renderer and mirrors Rust, where only `hints::operations` exists. This
    // used to also be emitted here with a second, less capable renderer that
    // dropped argument docstrings; with `includeOperationalTypes` enabled it ran
    // first and then suppressed the hints block, so #235's formatting was lost.
    // See #318 and #235.
    const finalSDL = context.output
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    // Apply x-graphql-* hint post-processing (scalars, operations, pagination)
    let processedSDL = applyHints(finalSDL, schema);
    // If no types are generated, return empty string instead of throwing,
    // to allow for deterministic comparison of empty outputs (e.g. adr_empty_object).
    if (!processedSDL) {
        return resolvedOptions.outputFormat === "AST_JSON" ? "null" : "";
    }
    // Note: federation directive definitions are NOT auto-injected to preserve
    // parity with the Rust converter. Call `ensureFederationDirectives(sdl)` from
    // the federation directive library when building executable schemas.
    // Apply directive filtering if mode is not ALL
    if (resolvedOptions.directiveFilterMode !== "ALL") {
        processedSDL = filterSdlDirectives(processedSDL, resolvedOptions.directiveFilterMode);
    }
    if (resolvedOptions.outputFormat === "AST_JSON") {
        const ast = parse(processedSDL, { noLocation: true });
        return JSON.stringify(ast);
    }
    return processedSDL;
}
export function graphqlToJsonSchema(graphqlSdl, options = {}) {
    return otelTracer.startActiveSpan("graphqlToJsonSchema", (span) => {
        try {
            const result = graphqlToJsonSchemaInternal(graphqlSdl, options);
            span.setStatus({ code: 1 }); // Ok
            return result;
        }
        catch (error) {
            span.recordException(error);
            span.setStatus({ code: 2, message: error.message }); // Error
            throw error;
        }
        finally {
            span.end();
        }
    });
}
function graphqlToJsonSchemaInternal(graphqlSdl, options = {}) {
    const normalized = normalizeOptions(options);
    // Only `parse()` is allowed to fall back. The previous `try/catch` wrapped
    // the whole conversion, so an internal failure *after* a successful parse
    // silently switched to the much weaker `fallbackGraphqlToJsonSchema`, which
    // flattens types and changes scalar/description behaviour while hiding the
    // actual defect.
    let doc;
    try {
        doc = parse(graphqlSdl);
    }
    catch {
        return fallbackGraphqlToJsonSchema(graphqlSdl, normalized);
    }
    // Build type registry from definitions
    const typeRegistry = new Map();
    const rootTypes = {
        query: null,
        mutation: null,
    };
    // SDL extension definitions (`extend type Foo { ... }`) carry no kind of
    // their own; map each to the definition kind it extends so their members
    // can be merged into the base type.
    const extensionBaseKind = {
        ObjectTypeExtension: "ObjectTypeDefinition",
        InterfaceTypeExtension: "InterfaceTypeDefinition",
        InputObjectTypeExtension: "InputObjectTypeDefinition",
        EnumTypeExtension: "EnumTypeDefinition",
        UnionTypeExtension: "UnionTypeDefinition",
        ScalarTypeExtension: "ScalarTypeDefinition",
    };
    // Register a definition, merging into any entry an earlier `extend` already
    // created. SDL allows `extend type Foo` to appear before `type Foo`, and in
    // that order the extension's members must not be discarded when the base
    // finally arrives; the base also clears the `extended` marker, because a
    // type defined in this document is not an extension-only declaration.
    const registerType = (typeName, entry) => {
        const existing = typeRegistry.get(typeName);
        if (!existing) {
            typeRegistry.set(typeName, entry);
            return;
        }
        typeRegistry.set(typeName, {
            ...entry,
            fields: [...(entry.fields || []), ...(existing.fields || [])],
            enumValues: [...(entry.enumValues || []), ...(existing.enumValues || [])],
            types: [...(entry.types || []), ...(existing.types || [])],
            interfaces: [...(entry.interfaces || []), ...(existing.interfaces || [])],
            directives: [...(entry.directives || []), ...(existing.directives || [])],
            extended: false,
        });
    };
    for (const definition of doc.definitions) {
        const def = definition;
        const typeName = def.name?.value;
        if (extensionBaseKind[def.kind]) {
            if (!typeName)
                continue;
            const base = typeRegistry.get(typeName);
            if (base) {
                // The base type is declared in this document: merge the extension's
                // members into it so nothing is lost.
                base.fields = [...(base.fields || []), ...(def.fields || [])];
                base.enumValues = [...(base.enumValues || []), ...(def.values || [])];
                base.types = [...(base.types || []), ...(def.types || [])];
                base.interfaces = [
                    ...(base.interfaces || []),
                    ...(def.interfaces || []),
                ];
                base.directives = [
                    ...(base.directives || []),
                    ...(def.directives || []),
                ];
            }
            else {
                // Federation style: the base lives in another subgraph, so this
                // extension *is* the definition we have. Register it as the extended
                // kind so `renderObject` emits it back as `extend type`.
                typeRegistry.set(typeName, {
                    kind: extensionBaseKind[def.kind],
                    name: typeName,
                    description: def.description?.value,
                    fields: def.fields || [],
                    enumValues: def.values || [],
                    types: def.types || [],
                    interfaces: def.interfaces || [],
                    directives: def.directives || [],
                    extended: true,
                });
            }
            continue;
        }
        if (def.kind === "ObjectTypeDefinition" ||
            def.kind === "InterfaceTypeDefinition") {
            if (typeName && typeName !== "Query" && typeName !== "Mutation") {
                registerType(typeName, {
                    kind: def.kind,
                    name: typeName,
                    description: def.description?.value,
                    fields: def.fields || [],
                    interfaces: def.interfaces || [],
                    directives: def.directives || [],
                });
            }
            if (typeName === "Query")
                rootTypes.query = typeName;
            if (typeName === "Mutation")
                rootTypes.mutation = typeName;
        }
        else if (def.kind === "InputObjectTypeDefinition") {
            // Input object types were previously dropped entirely, so a document
            // with `input UserFilter { name: String }` produced an empty `$defs`.
            if (typeName) {
                registerType(typeName, {
                    kind: "InputObjectTypeDefinition",
                    name: typeName,
                    description: def.description?.value,
                    fields: def.fields || [],
                    directives: def.directives || [],
                });
            }
        }
        else if (def.kind === "EnumTypeDefinition") {
            if (typeName) {
                registerType(typeName, {
                    kind: "EnumTypeDefinition",
                    name: typeName,
                    description: def.description?.value,
                    enumValues: def.values || [],
                    directives: def.directives || [],
                });
            }
        }
        else if (def.kind === "UnionTypeDefinition") {
            if (typeName) {
                registerType(typeName, {
                    kind: "UnionTypeDefinition",
                    name: typeName,
                    description: def.description?.value,
                    types: def.types || [],
                    directives: def.directives || [],
                });
            }
        }
        else if (def.kind === "ScalarTypeDefinition") {
            if (typeName &&
                !["String", "Int", "Float", "Boolean", "ID"].includes(typeName)) {
                registerType(typeName, {
                    kind: "ScalarTypeDefinition",
                    name: typeName,
                    description: def.description?.value,
                    directives: def.directives || [],
                });
            }
        }
    }
    // Determine root type: prefer the type with most fields that's not
    // Query/Mutation. Input objects are argument shapes rather than data types,
    // so they are not eligible to become the root.
    let rootTypeName = "Root";
    let maxFields = 0;
    for (const [typeName, typeDef] of typeRegistry.entries()) {
        const fieldCount = (typeDef.fields || []).length;
        if (fieldCount > maxFields &&
            (typeDef.kind === "ObjectTypeDefinition" ||
                typeDef.kind === "InterfaceTypeDefinition")) {
            maxFields = fieldCount;
            rootTypeName = typeName;
        }
    }
    // Build schema with root type at top level and other types in $defs
    const rootTypeDef = typeRegistry.get(rootTypeName);
    const rootSchema = rootTypeDef
        ? convertGraphQLTypeToSchema(rootTypeDef, typeRegistry, normalized)
        : {};
    // Build definitions for referenced types
    const definitions = {};
    for (const [typeName, typeDef] of typeRegistry.entries()) {
        if (typeName !== rootTypeName) {
            definitions[typeName] = convertGraphQLTypeToSchema(typeDef, typeRegistry, normalized);
        }
    }
    // Create root schema with root type properties at top level
    const schema = {
        ...rootSchema,
        $schema: "https://json-schema.org/draft/2020-12/schema",
    };
    // Only include $defs if there are referenced types
    if (Object.keys(definitions).length > 0) {
        schema.$defs = definitions;
    }
    return JSON.stringify(schema, null, 2);
}
function convertGraphQLTypeToSchema(typeDef, typeRegistry, options) {
    const schema = {
        type: "object",
    };
    if (typeDef.description && options.includeDescriptions) {
        schema.description = typeDef.description;
    }
    schema["x-graphql-type"] = typeDef.name;
    // `renderObject` reads these two markers, so writing them here is what lets
    // an `input` definition and an un-based `extend type` survive the round trip
    // instead of coming back as a plain object type.
    if (typeDef.kind === "InputObjectTypeDefinition") {
        schema["x-graphql-type-kind"] = "INPUT_OBJECT";
    }
    if (typeDef.extended) {
        schema["x-graphql-federation-extends"] = true;
    }
    if (typeDef.directives && typeDef.directives.length > 0) {
        schema["x-graphql-directives"] = typeDef.directives.map((d) => print(d));
    }
    if (typeDef.kind === "EnumTypeDefinition") {
        schema.type = "string";
        schema.enum = typeDef.enumValues?.map((v) => v.name?.value) || [];
        if (typeDef.description) {
            schema.description = typeDef.description;
        }
        return schema;
    }
    if (typeDef.kind === "UnionTypeDefinition") {
        schema.oneOf = (typeDef.types || []).map((t) => ({
            $ref: `#/$defs/${t.name?.value}`,
        }));
        return schema;
    }
    if (typeDef.kind === "ScalarTypeDefinition") {
        schema.type = "string";
        schema["x-graphql-scalar"] = typeDef.name;
        return schema;
    }
    // Object, interface and input-object types all expose a field list, so they
    // share the properties/required rendering below. Input objects keep their
    // kind through the `x-graphql-type-kind` marker set above.
    schema.properties = {};
    const required = [];
    for (const field of typeDef.fields || []) {
        const fieldName = field.name?.value;
        if (!fieldName)
            continue;
        const fieldSchema = convertGraphQLFieldToSchema(field, typeRegistry, options);
        schema.properties[fieldName] = fieldSchema;
        // Check if field is non-null (required)
        if (field.type?.kind === "NonNullType") {
            required.push(fieldName);
        }
    }
    if (required.length > 0) {
        schema.required = required;
    }
    return schema;
}
function convertGraphQLFieldToSchema(field, typeRegistry, options) {
    const typeSchema = convertGraphQLTypeToJsonSchema(field.type, typeRegistry);
    // Merge description if present
    if (field.description?.value && options.includeDescriptions) {
        typeSchema.description = field.description.value;
    }
    if (field.directives && field.directives.length > 0) {
        typeSchema["x-graphql-directives"] = field.directives.map((d) => print(d));
    }
    return typeSchema;
}
function convertGraphQLTypeToJsonSchema(gqlType, typeRegistry) {
    // Unwrap NonNull
    let currentType = gqlType;
    if (currentType?.kind === "NonNullType") {
        currentType = currentType.type;
    }
    // Unwrap List
    if (currentType?.kind === "ListType") {
        return {
            type: "array",
            items: convertGraphQLTypeToJsonSchema(currentType.type, typeRegistry),
        };
    }
    // Named type
    if (currentType?.kind === "NamedType") {
        const typeName = currentType.name?.value;
        // Built-in scalar types
        if (typeName === "String") {
            return { type: "string" };
        }
        else if (typeName === "Int") {
            return { type: "integer" };
        }
        else if (typeName === "Float") {
            return { type: "number" };
        }
        else if (typeName === "Boolean") {
            return { type: "boolean" };
        }
        else if (typeName === "ID") {
            return { type: "string", ["x-graphql-type"]: "ID" };
        }
        // Custom types
        if (typeRegistry.has(typeName)) {
            return { $ref: `#/$defs/${typeName}` };
        }
        // Unknown custom type
        return { type: "object", ["x-graphql-type"]: typeName };
    }
    return { type: "string" };
}
function fallbackGraphqlToJsonSchema(graphqlSdl, options) {
    const schema = {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {},
        required: [],
    };
    const lines = graphqlSdl.split("\n");
    let currentType = null;
    let description = null;
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#"))
            continue;
        if (line.startsWith('"""')) {
            description = line.replace(/"""?/g, "").trim();
            continue;
        }
        if (line.startsWith('"') && line.endsWith('"')) {
            description = line.slice(1, -1);
            continue;
        }
        if (line.startsWith("type ") &&
            !line.includes("Query") &&
            !line.includes("Mutation")) {
            currentType = line.split(/\s+/)[1];
            schema["x-graphql-type-name"] = currentType;
            if (description) {
                schema.description = description;
                description = null;
            }
            continue;
        }
        if (line === "}") {
            currentType = null;
            continue;
        }
        if (currentType && line.includes(":")) {
            const [field, typePart] = line
                .split(":")
                .map((segment) => segment.trim());
            const fieldSchema = convertGqlTypeToJson(typePart, options.maxDepth);
            if (description) {
                fieldSchema.description = description;
                description = null;
            }
            schema.properties[field] = fieldSchema;
            if (typePart.endsWith("!")) {
                schema.required.push(field);
            }
        }
    }
    return JSON.stringify(schema, null, 2);
}
// --- Core Conversion ------------------------------------------------------------
function convertTypeDefinition(schema, typeName, context) {
    if (!typeName)
        return;
    if (shouldExcludeType(typeName, context.options))
        return;
    if (context.generatedTypes.has(typeName))
        return;
    // Skip types marked with x-graphql-skip
    if (schema["x-graphql-skip"] === true)
        return;
    if (context.building.has(typeName)) {
        throw new ConversionError(`Circular reference detected: ${typeName}`, "CIRCULAR_REF");
    }
    if (context.generating.has(typeName)) {
        throw new ConversionError(`Circular type resolution detected for ${typeName}`, "CIRCULAR_TYPE");
    }
    context.generating.add(typeName);
    context.building.add(typeName);
    const { options } = context;
    // Handle Relay Connection generation
    if (schema["x-graphql-connection"]) {
        const connectionBase = typeof schema["x-graphql-connection"] === "string"
            ? schema["x-graphql-connection"]
            : typeName;
        ensureConnectionType(connectionBase, context);
    }
    if (schema["x-graphql-enum"] || schema.enum) {
        const r = renderEnum(typeName, schema, options);
        if (r)
            context.output.push(r);
    }
    else if (schema.oneOf || schema["x-graphql-union-types"]) {
        const r = renderUnion(typeName, schema, context);
        if (r)
            context.output.push(r);
    }
    else if (schema.type === "object" || schema.properties || schema.allOf) {
        const r = renderObject(typeName, schema, context);
        if (r)
            context.output.push(r);
    }
    else if (schema["x-graphql-type"] === "scalar" ||
        typeof schema["x-graphql-scalar"] === "string") {
        if (options.includeDescriptions && schema.description) {
            context.output.push(formatDescription(schema.description, options));
        }
        context.output.push(`scalar ${typeName}\n`);
    }
    context.generating.delete(typeName);
    context.building.delete(typeName);
    context.generatedTypes.add(typeName);
}
/** Replace every character that is not legal in a GraphQL Name with `_`. */
function sanitizeGraphqlNameChars(value) {
    return value.replace(/[^_0-9A-Za-z]/g, "_");
}
/** Sanitize an enum value into a valid GraphQL enum value name. */
function sanitizeEnumValue(value) {
    return sanitizeGraphqlNameChars(value).toUpperCase();
}
/** Prefix a name that would start with a digit, which GraphQL forbids. */
function prefixDigitLeadingName(name) {
    return /^[0-9]/.test(name) ? `V_${name}` : name;
}
/** Derive the member name from an explicitly provided `name` (never uppercased). */
function enumMemberNameFromExplicitName(name) {
    const sanitized = sanitizeGraphqlNameChars(name);
    if (!sanitized)
        return null;
    return prefixDigitLeadingName(sanitized);
}
/** Render a JSON number without exponential notation. */
function renderJsonNumberCompact(value) {
    return expandExponential(String(value));
}
/**
 * Derive the member name from the member's *value*.
 *
 * Strings are sanitized and uppercased, numbers get a `V_` prefix
 * (`0` → `V_0`, `-1` → `V_MINUS_1`, `1.5` → `V_1_5`), booleans become
 * `TRUE`/`FALSE`, and `null`/objects/arrays have no GraphQL spelling.
 * A value that is *present but falsy* (`0`, `false`, `""`) is never dropped.
 */
function enumMemberNameFromValue(value) {
    if (typeof value === "string") {
        const sanitized = sanitizeEnumValue(value);
        if (!sanitized)
            return null;
        return prefixDigitLeadingName(sanitized);
    }
    if (typeof value === "number") {
        if (!Number.isFinite(value))
            return null;
        const rendered = renderJsonNumberCompact(value)
            .replace(/-/g, "MINUS_")
            .replace(/\./g, "_");
        return sanitizeGraphqlNameChars(`V_${rendered}`) || null;
    }
    if (typeof value === "boolean")
        return value ? "TRUE" : "FALSE";
    // `null`, objects and arrays have no GraphQL enum value spelling.
    return null;
}
/** Derive the member from an entry of an enum *array*. */
function enumMemberFromEntry(entry) {
    if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
        const obj = entry;
        const description = typeof obj.description === "string" ? obj.description : undefined;
        if (typeof obj.name === "string") {
            const name = enumMemberNameFromExplicitName(obj.name);
            return name === null ? null : { name, description };
        }
        if (!("value" in obj))
            return null;
        const name = enumMemberNameFromValue(obj.value);
        return name === null ? null : { name, description };
    }
    const name = enumMemberNameFromValue(entry);
    return name === null ? null : { name };
}
/** Derive the member from an entry of an enum *object* (a member → config map). */
function enumMemberFromMapEntry(key, config) {
    if (config !== null && typeof config === "object" && !Array.isArray(config)) {
        const obj = config;
        const description = typeof obj.description === "string" ? obj.description : undefined;
        let name;
        if (typeof obj.name === "string") {
            name = enumMemberNameFromExplicitName(obj.name);
        }
        else if ("value" in obj) {
            name = enumMemberNameFromValue(obj.value);
        }
        else {
            name = enumMemberNameFromExplicitName(key);
        }
        return name === null ? null : { name, description };
    }
    if (typeof config === "string") {
        const name = enumMemberNameFromExplicitName(config);
        return name === null ? null : { name };
    }
    const name = enumMemberNameFromExplicitName(key);
    return name === null ? null : { name };
}
/**
 * Resolve the enum members declared by a schema object.
 *
 * Lookup order (shared with Rust): `x-graphql-enum.values` → `values` → `enum`.
 * Returns `null` when the schema declares no enum values at all, which the
 * type-definition path reports as an error and the registry path skips.
 */
function resolveEnumMembers(schema) {
    const candidates = [
        schema["x-graphql-enum"]?.values,
        schema.values,
        schema.enum,
    ];
    const source = candidates.find((value) => Array.isArray(value) || (value !== null && typeof value === "object"));
    if (source === undefined)
        return null;
    const members = [];
    if (Array.isArray(source)) {
        for (const item of source) {
            const member = enumMemberFromEntry(item);
            if (member)
                members.push(member);
        }
        return members;
    }
    for (const [key, config] of Object.entries(source)) {
        const member = enumMemberFromMapEntry(key, config);
        if (member)
            members.push(member);
    }
    return members;
}
function renderEnum(typeName, schema, options) {
    const lines = [];
    if (options.includeDescriptions && schema.description) {
        lines.push(formatDescription(schema.description, options));
    }
    lines.push(`enum ${typeName}${formatDirectives(schema, options)} {`);
    const members = resolveEnumMembers(schema);
    if (members === null) {
        throw new ConversionError("enum type must have 'enum' field", "INVALID_TYPE");
    }
    for (const member of members) {
        if (member.description && options.includeDescriptions) {
            lines.push(`  ${formatDescription(member.description, options).trim()}`);
        }
        lines.push(`  ${member.name}`);
    }
    lines.push("}\n");
    return lines.join("\n");
}
function renderUnion(typeName, schema, context) {
    const members = new Set();
    const explicit = schema["x-graphql-union-types"];
    if (Array.isArray(explicit)) {
        explicit.forEach((t) => members.add(t));
    }
    if (schema.oneOf) {
        for (const memberSchema of schema.oneOf) {
            if (memberSchema.$ref) {
                const memberName = ensureReferencedType(memberSchema.$ref, context);
                if (memberName)
                    members.add(memberName);
            }
            else {
                const inferred = getTypeName(memberSchema, undefined);
                if (inferred) {
                    convertTypeDefinition(memberSchema, inferred, context);
                    members.add(inferred);
                }
            }
        }
    }
    if (!members.size) {
        throw new ConversionError(`Union ${typeName} must have at least one member`, "EMPTY_UNION");
    }
    const description = context.options.includeDescriptions && schema.description
        ? `${formatDescription(schema.description, context.options)}\n`
        : "";
    return `${description}union ${typeName}${formatDirectives(schema, context.options)} = ${[
        ...members,
    ].join(" | ")}\n`;
}
function renderObject(typeName, schema, context) {
    const { options } = context;
    const fields = [];
    const properties = schema.properties ?? {};
    const propEntries = options.preserveFieldOrder
        ? Object.entries(properties)
        : Object.entries(properties).sort(([a], [b]) => compareCodeUnits(a, b));
    const required = new Set(schema.required ?? []);
    for (const [propName, propSchema] of propEntries) {
        const field = convertField(propName, propSchema, required.has(propName), context);
        if (field) {
            fields.push(`  ${field}`);
        }
    }
    // If there are no rendered fields, respect the emitEmptyTypes option to
    // avoid emitting empty GraphQL type declarations which are invalid and
    // cause parse errors.
    if (fields.length === 0 && !options.emitEmptyTypes)
        return "";
    const lines = [];
    if (options.includeDescriptions && schema.description) {
        lines.push(formatDescription(schema.description, options));
    }
    const implementsList = collectInterfaces(schema, context);
    const typeKind = (schema["x-graphql-type-kind"] || "").toUpperCase();
    const isExtend = schema["x-graphql-federation-extends"] === true;
    const typeKeyword = typeKind === "INTERFACE" || schema["x-graphql-type"] === "interface"
        ? "interface"
        : typeKind === "INPUT_OBJECT"
            ? "input"
            : "type";
    const keyword = isExtend ? `extend ${typeKeyword}` : typeKeyword;
    const header = [
        keyword,
        typeName,
        implementsList.length ? `implements ${implementsList.join(" & ")}` : "",
        formatDirectives(schema, context.options),
    ]
        .filter(Boolean)
        .join(" ");
    lines.push(`${header.replace(/\s+/g, " ").trim()} {`);
    lines.push(...fields);
    lines.push("}\n");
    return lines.join("\n");
}
function toCamelCase(str) {
    return str
        .replace(/[-_\s]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ""))
        .replace(/^[A-Z]/, (c) => c.toLowerCase());
}
function convertField(propName, schema, isRequired, context) {
    const { options } = context;
    const description = options.includeDescriptions && schema.description
        ? `${formatDescription(schema.description, options)}\n  `
        : "";
    const fieldName = schema["x-graphql-field-name"] ||
        (options.namingConvention === "PRESERVE"
            ? propName
            : toCamelCase(propName));
    const safeFieldName = sanitizeFieldName(fieldName, options.namingConvention);
    const args = formatArgs(schema, context);
    // Skip field if x-graphql-skip is true
    if (schema["x-graphql-skip"] === true) {
        return null;
    }
    // `excludePatterns` applies to field names as well as type names. Checked
    // against the sanitized name so a pattern sees what the SDL will contain,
    // mirroring the Rust engine's `convert_field`.
    if (shouldExcludeField(safeFieldName, options)) {
        return null;
    }
    // Check for explicit field nullability override
    const fieldNonNull = schema["x-graphql-field-non-null"];
    const fieldNullable = schema["x-graphql-nullable"];
    let effectiveRequired = isRequired;
    if (typeof fieldNonNull === "boolean") {
        effectiveRequired = fieldNonNull;
    }
    else if (typeof fieldNullable === "boolean") {
        effectiveRequired = !fieldNullable;
    }
    let typeRef = inferGraphQLType(schema, effectiveRequired, context, 0, propName);
    const baseType = stripNonNull(typeRef);
    if (shouldPromoteToId(propName, baseType, schema, options)) {
        typeRef = effectiveRequired ? "ID!" : "ID";
    }
    if (!typeRef)
        return null;
    const directives = formatDirectives(schema, context.options);
    return `${description}${safeFieldName}${args}: ${typeRef}${directives}`;
}
// --- Type inference & $ref resolution ------------------------------------------
/**
 * Register and return the `JSON` fallback scalar.
 *
 * Used wherever a JSON Schema has no faithful GraphQL equivalent (combinators,
 * depth overflow, untyped arrays and objects). The name is recorded in
 * `usedScalars` so a matching `scalar JSON` declaration is emitted alongside it:
 * referencing the type without declaring it produces invalid GraphQL
 * (`Unknown type "JSON"`) and round-trips back through GraphQL → JSON Schema as
 * a dangling `#/definitions/JSON` reference.
 *
 * Mirrors `json_scalar` in `converters/rust/src/json_to_graphql.rs`.
 */
function jsonScalar(context) {
    context.usedScalars.add("JSON");
    return "JSON";
}
function inferGraphQLType(schema, isRequired, context, depth = 0, nameHint) {
    const { options } = context;
    if (depth > options.maxDepth) {
        const json = jsonScalar(context);
        return isRequired ? `${json}!` : json;
    }
    // Check for field-level type override first, then type-level
    const explicitType = schema["x-graphql-field-type"] ||
        (typeof schema["x-graphql-type"] === "string"
            ? schema["x-graphql-type"]
            : schema["x-graphql-type"]?.name);
    if (schema["x-graphql-field-vocabulary"] && !explicitType) {
        return finalizeType("String", isRequired);
    }
    if (explicitType) {
        const isArrayType = schema.type === "array" ||
            (Array.isArray(schema.type) && schema.type.includes("array"));
        if (isArrayType && !explicitType.startsWith("[")) {
            const listItemNonNull = schema["x-graphql-field-list-item-non-null"];
            const itemRequired = typeof listItemNonNull === "boolean" ? listItemNonNull : false;
            const inner = itemRequired && !explicitType.endsWith("!")
                ? `${explicitType}!`
                : explicitType;
            return finalizeType(`[${inner}]`, isRequired);
        }
        return finalizeType(explicitType, isRequired);
    }
    if (schema["x-graphql-scalar"]) {
        // Explicitly declared scalar names are used verbatim (no case
        // transformation), matching getTypeName's handling of the same
        // extension and the Rust converter.
        const scalarName = String(schema["x-graphql-scalar"]).trim();
        context.usedScalars.add(scalarName);
        return finalizeType(scalarName, isRequired);
    }
    const multiType = Array.isArray(schema.type) ? schema.type : null;
    if (multiType && multiType.length > 1) {
        const nonNullTypes = multiType.filter((t) => t !== "null");
        if (nonNullTypes.length === 1 && multiType.includes("null")) {
            const collapsedSchema = { ...schema, type: nonNullTypes[0] };
            return inferGraphQLType(collapsedSchema, false, context, depth, nameHint);
        }
        return finalizeType(jsonScalar(context), isRequired);
    }
    if (schema.oneOf &&
        Array.isArray(schema.oneOf) &&
        schema.oneOf.length === 2) {
        const isNullType = (s) => s &&
            (s.type === "null" ||
                (Array.isArray(s.type) && s.type.length === 1 && s.type[0] === "null"));
        const nullIdx = schema.oneOf.findIndex(isNullType);
        if (nullIdx !== -1) {
            const nonNullSchema = schema.oneOf[nullIdx === 0 ? 1 : 0];
            // Drop the parent's oneOf before merging so a nested oneOf on the
            // non-null branch is preserved (matches the Rust converter).
            const base = { ...schema };
            delete base.oneOf;
            const merged = { ...base, ...nonNullSchema };
            return inferGraphQLType(merged, false, context, depth, nameHint);
        }
    }
    if (schema.oneOf || schema.anyOf || schema.allOf) {
        return finalizeType(jsonScalar(context), isRequired);
    }
    if (schema.$ref) {
        const typeName = ensureReferencedType(schema.$ref, context);
        const fallback = pointerLastSegment(schema.$ref);
        const resolvedName = typeName ?? sanitizeTypeName(fallback, options.namingConvention);
        return finalizeType(resolvedName, isRequired);
    }
    const typeValue = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    switch (typeValue) {
        case "string":
            return finalizeType(mapStringFormat(schema.format, context), isRequired);
        case "integer":
            return finalizeType("Int", isRequired);
        case "number":
            return finalizeType(schema.format === "float" ? "Float" : "Float", isRequired);
        case "boolean":
            return finalizeType("Boolean", isRequired);
        case "null":
            return finalizeType(jsonScalar(context), isRequired);
        case "array": {
            const items = schema.items ?? {};
            // Check for explicit list item nullability
            const listItemNonNull = schema["x-graphql-field-list-item-non-null"];
            const itemRequired = typeof listItemNonNull === "boolean" ? listItemNonNull : false;
            const itemType = inferGraphQLType(items, itemRequired, context, depth + 1, nameHint);
            return finalizeType(`[${itemType}]`, isRequired);
        }
        case "object": {
            const fallback = nameHint ?? propFallbackName(schema);
            const isAnonymous = !schema.title &&
                !schema["x-graphql-type-name"] &&
                !schema["x-graphql-type"];
            const propCount = Object.keys(schema.properties ?? {}).length;
            const inlineThreshold = typeof schema["x-graphql-inline-object-threshold"] === "number"
                ? schema["x-graphql-inline-object-threshold"]
                : options.inlineObjectThreshold;
            // Only inline anonymous objects without name hints when explicitly allowed by threshold.
            const shouldInline = !nameHint &&
                isAnonymous &&
                inlineThreshold > 0 &&
                propCount <= inlineThreshold &&
                !(schema.required && schema.required.length > 0) &&
                !schema.oneOf &&
                !schema.anyOf &&
                !schema.allOf;
            if (shouldInline) {
                return finalizeType(jsonScalar(context), isRequired);
            }
            let typeName = getTypeName(schema, context, fallback);
            // If this is an anonymous nested object (uses the generic fallback),
            // generate a unique inline type name to avoid collisions and circular
            // resolution when the same fallback name would otherwise be reused.
            if (typeName && fallback === "NestedObject") {
                typeName = uniqueInlineTypeName(fallback, context, options.namingConvention);
            }
            if (typeName) {
                convertTypeDefinition(schema, typeName, context);
                return finalizeType(typeName, isRequired);
            }
            return finalizeType(jsonScalar(context), isRequired);
        }
        default:
            return finalizeType("String", isRequired);
    }
}
function ensureReferencedType(refPath, context) {
    // Root self-references. Rust resolves "#/", "#", and the lenient
    // pointer forms "" and "/" to the root type via its type_names map;
    // align here so a bare "/" is not mistaken for an external reference.
    if (refPath === "#" || refPath === "#/" || refPath === "/") {
        return context.typeNames.get("#") ?? null;
    }
    const { schema: target, pointer } = resolveRef(refPath, context);
    if (!target || typeof target !== "object") {
        return null;
    }
    const primitive = derivePrimitiveGraphQLType(target, context);
    if (primitive) {
        return primitive;
    }
    if (pointer && context.typeNames.has(pointer)) {
        return context.typeNames.get(pointer);
    }
    const fallback = pointerLastSegment(refPath);
    const inferredName = getTypeName(target, context, fallback);
    if (!inferredName) {
        return null;
    }
    convertTypeDefinition(target, inferredName, context);
    return inferredName;
}
function resolveRef(refPath, context, visited = new Set()) {
    if (!refPath.startsWith("#")) {
        // Treat external refs as opaque objects; derive a stable name according
        // to the configured `refNaming` strategy to avoid collisions.
        const strategy = context.options.refNaming || "basename";
        const rawSegments = refPath.split("/").filter(Boolean);
        let rawName = rawSegments[rawSegments.length - 1] ?? "ExternalType";
        if (strategy === "file_and_path") {
            rawName = rawSegments
                .slice(Math.max(0, rawSegments.length - 2))
                .join("_");
        }
        else if (strategy === "hash") {
            // FNV-1a 32-bit hash, base36 encoded for compactness
            let h = 2166136261 >>> 0;
            for (let i = 0; i < refPath.length; i++) {
                h ^= refPath.charCodeAt(i);
                h = Math.imul(h, 16777619) >>> 0;
            }
            rawName = `H${h.toString(36)}`;
        }
        rawName = rawName.replace(/\.schema\.json$/i, "");
        const pascalName = sanitizeTypeName(rawName, context.options.namingConvention);
        return {
            schema: {
                type: "object",
                description: `External reference to ${refPath}`,
                "x-graphql-type-name": pascalName,
                properties: {
                    _external_ref: {
                        type: "string",
                        description: "Placeholder for external reference",
                    },
                },
            },
            pointer: "",
        };
    }
    if (visited.has(refPath)) {
        throw new ConversionError(`Circular $ref detected: ${refPath}`, "CIRCULAR_REF");
    }
    visited.add(refPath);
    const pointer = refPath.slice(1);
    if (!pointer) {
        return { schema: context.rootSchema, pointer: "" };
    }
    const parts = pointer.split("/").filter(Boolean).map(decodePointerSegment);
    let current = context.rootSchema;
    for (const part of parts) {
        if (!part)
            continue;
        // If current node has $ref, resolve it first (recursive)
        if (current && typeof current === "object" && current.$ref) {
            const resolved = resolveRef(current.$ref, context, visited);
            current = resolved.schema;
        }
        // Try to get property with case-insensitive fallback
        const next = tryGetProperty(current, part);
        current = next;
        if (current === undefined) {
            throw new ConversionError(`Failed to resolve $ref segment '${part}' in ${refPath}`, "INVALID_REF");
        }
    }
    // Follow $ref on the final node if present (recursive resolution)
    if (current && typeof current === "object" && current.$ref) {
        const resolved = resolveRef(current.$ref, context, visited);
        return { schema: resolved.schema, pointer };
    }
    return { schema: current, pointer };
}
// --- Operations & Scalars ------------------------------------------------------
function emitImpliedScalars(context) {
    if (context.usedScalars.size === 0)
        return;
    const scalars = context.rootSchema["x-graphql-scalars"];
    const existing = new Set(Object.keys(scalars || {}));
    // Standard GraphQL scalars to exclude
    const standardScalars = new Set(["String", "Int", "Float", "Boolean", "ID"]);
    const lines = [];
    let addedHeader = false;
    const sortedScalars = Array.from(context.usedScalars).sort();
    for (const scalar of sortedScalars) {
        if (existing.has(scalar))
            continue;
        if (context.generatedTypes.has(scalar))
            continue;
        if (standardScalars.has(scalar))
            continue;
        if (!addedHeader) {
            lines.push("# Implied Scalars");
            addedHeader = true;
        }
        lines.push(`scalar ${scalar}`);
    }
    if (lines.length > 0) {
        // Implied scalars are appended after type definitions. Registry
        // scalars from x-graphql-scalars are NOT emitted here (or anywhere in
        // the core); both engines define them exclusively via the hints
        // pipeline, which uses the registry keys verbatim so field references
        // stay valid.
        context.output.push(lines.join("\n") + "\n");
    }
}
/**
 * Emit enum definitions declared in the root-level `x-graphql-enums`
 * registry. Without this, fields typed via `x-graphql-field-type` reference
 * an enum that is never defined, producing invalid SDL.
 */
function emitCustomEnums(schema, context) {
    const enums = schema["x-graphql-enums"];
    if (!enums || typeof enums !== "object")
        return;
    for (const [enumName, enumDef] of Object.entries(enums)) {
        if (!enumDef || typeof enumDef !== "object")
            continue;
        const def = enumDef;
        // Registry keys are referenced verbatim by `x-graphql-field-type`, so
        // emit them verbatim (no case transformation) to keep references valid.
        if (context.generatedTypes.has(enumName))
            continue;
        // Registry entries declare members through their own `values`/`enum` keys
        // or a nested `x-graphql-enum`. `resolveEnumMembers` already reads all
        // three sources in the shared order, so the entry no longer has to be
        // wrapped into an artificial `x-graphql-enum` shape.
        const members = resolveEnumMembers(def);
        // Unlike the type-definition path, a registry entry that resolves to no
        // members is skipped rather than reported, mirroring Rust's
        // `emit_custom_enums` (`if members.is_empty() { continue; }`).
        if (!members || members.length === 0)
            continue;
        const lines = [];
        if (context.options.includeDescriptions && def.description) {
            lines.push(formatDescription(def.description, context.options));
        }
        // NOTE: the Rust registry path emits `enum <Name> {` without directives;
        // collecting them there would mean extracting the large inline federation
        // directive block out of `convert_type_definition`. Both engines agree
        // whenever a registry entry carries no `x-graphql-directives`.
        lines.push(`enum ${enumName}${formatDirectives(def, context.options)} {`);
        for (const member of members) {
            if (member.description && context.options.includeDescriptions) {
                lines.push(`  ${formatDescription(member.description, context.options).trim()}`);
            }
            lines.push(`  ${member.name}`);
        }
        lines.push("}\n");
        context.output.push(lines.join("\n"));
        context.generatedTypes.add(enumName);
    }
}
/**
 * Compile the caller's `excludePatterns` entries into regular expressions.
 *
 * Patterns are used exactly as written: they are *documented* regexes (see
 * `generated/types.ts`: "List of regex patterns to exclude fields or types"),
 * so they must not be rewritten into literals. A pattern that is not a valid
 * regular expression is skipped rather than throwing, which mirrors the Rust
 * engine's `is_excluded` (`json_to_graphql.rs`), where `Regex::new(pattern)`
 * failures are swallowed with `if let Ok(re)`.
 *
 * The previous implementation escaped any pattern containing two or more
 * `*`/`+` characters, which silently changed the meaning of valid regexes
 * (`.*Filter.*Thing` stopped matching) while still passing malformed patterns
 * such as `[a-` straight to `new RegExp`, where they threw a raw
 * `SyntaxError` out of `jsonSchemaToGraphQL`.
 */
function compileExcludePatterns(patterns) {
    const compiled = [];
    for (const pattern of patterns) {
        if (typeof pattern !== "string")
            continue;
        try {
            compiled.push(new RegExp(pattern));
        }
        catch {
            // Invalid regex: ignored, matching the Rust engine's behaviour.
        }
    }
    return compiled;
}
// --- Helpers -------------------------------------------------------------------
function normalizeOptions(options) {
    const validate = options.validate ?? true;
    const includeDescriptions = options.includeDescriptions ?? true;
    const preserveFieldOrder = options.preserveFieldOrder ?? true;
    const namingConvention = options.namingConvention ?? "GRAPHQL_IDIOMATIC";
    const inferIds = options.inferIds ?? false;
    const requestedIdStrategy = options.idStrategy ?? "NONE";
    const idStrategy = requestedIdStrategy !== "NONE"
        ? requestedIdStrategy
        : inferIds
            ? "COMMON_PATTERNS"
            : "NONE";
    const outputFormat = options.outputFormat ?? "SDL";
    const failOnWarning = options.failOnWarning ?? false;
    const includeFederationDirectives = options.includeFederationDirectives ?? true;
    const federationVersion = options.federationVersion ?? "V2";
    const maxDepth = options.maxDepth ?? 25;
    const excludeTypes = Array.from(new Set(options.excludeTypes ?? ["Query", "Mutation", "Subscription", "PageInfo"]));
    const excludePatterns = Array.from(new Set(options.excludePatterns ?? []));
    const excludeRegexes = compileExcludePatterns(excludePatterns);
    const descriptionBlockThreshold = options.descriptionBlockThreshold ?? 80;
    const emitEmptyTypes = options.emitEmptyTypes ?? false;
    const inlineObjectThreshold = options.inlineObjectThreshold ?? 3;
    // Accept both the GraphQL API enum form (BASENAME) and the internal
    // lowercase form (basename) for backwards compatibility.
    const REF_NAMING_ALIASES = {
        basename: "basename",
        BASENAME: "basename",
        file_and_path: "file_and_path",
        FILE_AND_PATH: "file_and_path",
        hash: "hash",
        HASH: "hash",
    };
    const refNaming = REF_NAMING_ALIASES[options.refNaming] ?? "basename";
    const excludeTypeSuffixes = options.excludeTypeSuffixes ?? [
        "Filter",
        "Sort",
        "SortInput",
        "FilterInput",
        "Connection",
        "Edge",
        "Payload",
        "Args",
    ];
    const includeOperationalTypes = options.includeOperationalTypes ?? false;
    const directiveFilterMode = options.directiveFilterMode ?? "ALL";
    return {
        excludeTypeSuffixes,
        includeOperationalTypes,
        validate,
        includeDescriptions,
        preserveFieldOrder,
        namingConvention,
        inferIds,
        idStrategy,
        outputFormat,
        failOnWarning,
        includeFederationDirectives,
        maxDepth,
        federationVersion,
        excludeTypes,
        excludePatterns,
        excludeRegexes,
        descriptionBlockThreshold,
        emitEmptyTypes,
        inlineObjectThreshold,
        refNaming,
        directiveFilterMode,
    };
}
function detectFederationVersion(schema) {
    const stack = [schema];
    while (stack.length) {
        const current = stack.pop();
        if (!current || typeof current !== "object")
            continue;
        if (current["x-graphql-federation-keys"] ||
            current["x-graphql-federation-shareable"] ||
            current["x-graphql-federation-inaccessible"] ||
            current["x-graphql-federation-authenticated"] ||
            current["x-graphql-federation-interface-object"] ||
            current["x-graphql-federation-requires-scopes"] ||
            current["x-graphql-federation-policy"] ||
            current["x-graphql-federation-tag"] ||
            current["x-graphql-federation-tags"] ||
            current["x-graphql-federation-external"] ||
            current["x-graphql-federation-requires"] ||
            current["x-graphql-federation-provides"] ||
            current["x-graphql-federation-override-from"] ||
            current["x-graphql-federation-context"] ||
            current["x-graphql-federation-from-context"] ||
            current["x-graphql-federation-extends"]) {
            return "V2";
        }
        const directives = current["x-graphql-directives"];
        if (Array.isArray(directives)) {
            for (const dir of directives) {
                const name = dir?.name;
                if (name === "key" ||
                    name === "shareable" ||
                    name === "inaccessible" ||
                    name === "extends") {
                    return "V2";
                }
            }
        }
        if (current.properties) {
            stack.push(...Object.values(current.properties));
        }
        if (current.items && typeof current.items === "object") {
            stack.push(current.items);
        }
        if (Array.isArray(current.oneOf))
            stack.push(...current.oneOf);
        if (Array.isArray(current.anyOf))
            stack.push(...current.anyOf);
        if (Array.isArray(current.allOf))
            stack.push(...current.allOf);
        if (current.$defs)
            stack.push(...Object.values(current.$defs));
        if (current.definitions)
            stack.push(...Object.values(current.definitions));
    }
    return "NONE";
}
/**
 * Maps a lint issue path ("$.properties.foo", "$.items[0].x-cost") to the
 * Diagnostic path array (["properties","foo"], ["items","0","x-cost"]).
 * The root "$" maps to [] (the issue sits at the schema root); null is
 * reserved for diagnostics without a schema location (convert()'s catch path).
 */
function lintPathToDiagnosticPath(lintPath) {
    const withoutRoot = lintPath.startsWith("$") ? lintPath.slice(1) : lintPath;
    const rest = withoutRoot.startsWith(".") ? withoutRoot.slice(1) : withoutRoot;
    if (rest === "")
        return [];
    return rest
        .split(".")
        .flatMap((segment) => segment.split(/[[\]]/))
        .filter((segment) => segment.length > 0);
}
/** Maps a lint ValidationIssue onto the published Diagnostic contract. */
function lintIssueToDiagnostic(issue) {
    return {
        severity: issue.severity === "error" ? "ERROR" : "WARNING",
        kind: "JSON_SCHEMA_VALIDATION",
        message: issue.message,
        path: lintPathToDiagnosticPath(issue.path),
        code: issue.validator,
    };
}
export class Converter {
    async convert(input) {
        try {
            const jsonSchema = typeof input.jsonSchema === "string"
                ? JSON.parse(input.jsonSchema)
                : input.jsonSchema;
            const rawOptions = (input.options ?? {});
            const normalized = normalizeOptions(rawOptions);
            const resolvedFederation = normalized.federationVersion === "AUTO"
                ? detectFederationVersion(jsonSchema)
                : normalized.federationVersion;
            const resolvedOptions = {
                ...normalized,
                federationVersion: resolvedFederation,
            };
            // jsonSchemaToGraphQL already returns serialized AST JSON (or the
            // literal "null" for empty output) when outputFormat is "AST_JSON";
            // re-parsing that JSON text as SDL would always fail.
            const output = jsonSchemaToGraphQL(jsonSchema, resolvedOptions);
            // When validate is on (the default), lint the parsed schema and map the
            // issues to Diagnostics, so the counts below — and failOnWarning —
            // reflect real findings instead of an always-empty list.
            const diagnostics = resolvedOptions.validate
                ? lintAll(jsonSchema).map(lintIssueToDiagnostic)
                : [];
            const warningCount = diagnostics.filter((d) => d.severity === "WARNING").length;
            const errorCount = diagnostics.filter((d) => d.severity === "ERROR").length;
            const success = errorCount === 0 &&
                (!resolvedOptions.failOnWarning || warningCount === 0);
            return {
                output,
                diagnostics,
                success,
                errorCount,
                warningCount,
            };
        }
        catch (error) {
            const diagnostic = {
                severity: "ERROR",
                kind: "OTHER",
                message: error.message || String(error),
                path: null,
                code: "CONVERSION_ERROR",
            };
            return {
                output: null,
                diagnostics: [diagnostic],
                success: false,
                errorCount: 1,
                warningCount: 0,
            };
        }
    }
}
function getTypeName(schema, contextOrFallback, fallbackArg) {
    let context;
    let fallback;
    if (contextOrFallback &&
        typeof contextOrFallback.options === "object") {
        context = contextOrFallback;
        fallback = fallbackArg;
    }
    else {
        fallback = contextOrFallback;
    }
    const namingConvention = context?.options.namingConvention ?? "GRAPHQL_IDIOMATIC";
    const explicitName = schema["x-graphql-type-name"];
    if (typeof explicitName === "string" && explicitName.trim()) {
        return explicitName.trim();
    }
    const explicitScalar = schema["x-graphql-scalar"];
    if (typeof explicitScalar === "string" && explicitScalar.trim()) {
        return explicitScalar.trim();
    }
    const typeOverride = schema["x-graphql-type"];
    if (typeof typeOverride === "string" && typeOverride.trim()) {
        // If explicit type is "scalar", don't treat it as the name.
        // This allows x-graphql-type: "scalar" to indicate kind only.
        if (typeOverride.trim() !== "scalar") {
            return sanitizeTypeName(typeOverride, namingConvention);
        }
    }
    if (typeof typeOverride === "object" &&
        typeOverride !== null &&
        typeof typeOverride.name === "string" &&
        typeOverride.name.trim()) {
        return sanitizeTypeName(typeOverride.name, namingConvention);
    }
    if (schema.title) {
        return sanitizeTypeName(schema.title, namingConvention);
    }
    if (fallback)
        return sanitizeTypeName(fallback, namingConvention);
    return null;
}
// Generate a unique type name for anonymous inlined objects when the
// fallback is the generic `NestedObject` to avoid accidental name
// collisions which can lead to circular resolution during conversion.
function uniqueInlineTypeName(fallback, context, namingConvention = "GRAPHQL_IDIOMATIC") {
    const base = sanitizeTypeName(fallback, namingConvention);
    if (!context)
        return base;
    let candidate = base;
    let i = 1;
    while (context.generatedTypes.has(candidate) ||
        context.generating.has(candidate)) {
        candidate = `${base}${i}`;
        i += 1;
    }
    return candidate;
}
function sanitizeTypeName(value, namingConvention = "GRAPHQL_IDIOMATIC") {
    if (namingConvention === "PRESERVE") {
        let v = value.replace(/[^a-zA-Z0-9_]/g, "_");
        if (/^[0-9]/.test(v))
            v = `_${v}`;
        return v;
    }
    return value
        .replace(/[_]+/g, " ")
        .replace(/[^a-zA-Z0-9]+/g, " ")
        .split(" ")
        .filter(Boolean)
        .map(toPascalCase)
        .join("")
        .replace(/[^_0-9A-Za-z]/g, "_")
        .replace(/^([0-9]+)/, "_$1");
}
function sanitizeFieldName(name, namingConvention) {
    let base;
    if (namingConvention === "PRESERVE") {
        base = name.replace(/[^a-zA-Z0-9_]/g, "_");
    }
    else {
        // Replace non alphanumeric chunks with spaces so toCamelCase converts them
        base = toCamelCase(name.replace(/[^a-zA-Z0-9]+/g, " "));
    }
    // Ensure it starts with a letter or underscore and contains only valid chars
    const cleaned = base.replace(/[^_0-9A-Za-z]/g, "_");
    return /^[A-Za-z_]/.test(cleaned) ? cleaned : `_${cleaned}`;
}
function propFallbackName(schema) {
    if (schema["$id"])
        return schema["$id"];
    return "NestedObject";
}
function pointerLastSegment(refPath) {
    const parts = refPath.split("/").filter(Boolean);
    return decodePointerSegment(parts[parts.length - 1] ?? "Unknown");
}
function decodePointerSegment(segment) {
    return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}
function accessChild(node, key) {
    if (Array.isArray(node)) {
        const index = Number(key);
        if (Number.isNaN(index))
            return undefined;
        return node[index];
    }
    return node?.[key];
}
function tryGetProperty(obj, key) {
    if (obj === null || obj === undefined || typeof obj !== "object") {
        return undefined;
    }
    let result = accessChild(obj, key);
    if (result !== undefined)
        return result;
    const snake = camelToSnake(key);
    result = accessChild(obj, snake);
    if (result !== undefined)
        return result;
    const camel = snakeToCamel(key);
    result = accessChild(obj, camel);
    return result;
}
function derivePrimitiveGraphQLType(schema, context) {
    if (!schema || typeof schema !== "object") {
        return null;
    }
    const explicit = typeof schema["x-graphql-type"] === "string"
        ? schema["x-graphql-type"]
        : schema["x-graphql-type"]?.name;
    if (explicit) {
        if (context && context.generatedTypes.has(explicit)) {
            // It's a type we generated, not a primitive/scalar necessarily
            // But if it IS a scalar type we generated, we might want to track it?
            // For now, assume explicit types are handled.
        }
        return explicit;
    }
    if (schema["x-graphql-scalar"]) {
        // Explicitly declared scalar names are used verbatim (no case
        // transformation), matching getTypeName and the Rust converter.
        const sName = String(schema["x-graphql-scalar"]).trim();
        if (context)
            context.usedScalars.add(sName);
        return sName;
    }
    const schemaType = Array.isArray(schema.type)
        ? schema.type.length > 1
            ? null
            : schema.type[0]
        : schema.type;
    switch (schemaType) {
        case "string":
            return mapStringFormat(schema.format, context);
        case "integer":
            return "Int";
        case "number":
            return schema.format === "float" ? "Float" : "Float";
        case "boolean":
            return "Boolean";
        case "array": {
            const itemType = derivePrimitiveGraphQLType(schema.items ?? {}, context);
            return itemType ? `[${itemType}]` : null;
        }
        default:
            return null;
    }
}
function mapStringFormat(format, context) {
    switch (format) {
        case "date-time":
            if (context)
                context.usedScalars.add("DateTime");
            return "DateTime";
        case "date":
            if (context)
                context.usedScalars.add("Date");
            return "Date";
        case "time":
            if (context)
                context.usedScalars.add("Time");
            return "Time";
        case "email":
            if (context)
                context.usedScalars.add("Email");
            return "Email";
        case "uuid":
            return "ID";
        case "uri":
        case "url":
            if (context)
                context.usedScalars.add("URI");
            return "URI";
        default:
            return "String";
    }
}
function finalizeType(typeName, required) {
    if (!typeName)
        return required ? "String!" : "String";
    if (required && !typeName.endsWith("!")) {
        return `${typeName}!`;
    }
    return typeName;
}
function stripNonNull(typeName) {
    return typeName.endsWith("!") ? typeName.slice(0, -1) : typeName;
}
function shouldPromoteToId(propName, baseType, schema, options) {
    const strategy = options.idStrategy;
    if (strategy === "NONE")
        return false;
    if (baseType !== "String")
        return false;
    const nameLower = propName.toLowerCase();
    if (strategy === "COMMON_PATTERNS") {
        return (nameLower === "id" || nameLower === "_id" || nameLower.endsWith("id"));
    }
    // ALL_STRINGS: any string-like field qualifies unless explicitly typed otherwise
    return (schema.type === undefined ||
        schema.type === "string" ||
        (Array.isArray(schema.type) && schema.type.includes("string")));
}
function collectInterfaces(schema, context) {
    const implementsList = new Set();
    const explicit = schema["x-graphql-implements"] ?? schema["x-graphql-type-implements"];
    if (Array.isArray(explicit)) {
        explicit.forEach((iface) => implementsList.add(iface));
    }
    if (Array.isArray(schema.allOf)) {
        for (const entry of schema.allOf) {
            if (entry.$ref) {
                const iface = ensureReferencedType(entry.$ref, context);
                if (iface)
                    implementsList.add(iface);
            }
        }
    }
    return [...implementsList];
}
function formatDescription(description, options) {
    const BLOCK_THRESHOLD = options?.descriptionBlockThreshold ?? 80;
    const shouldBlock = description.includes("\n") || description.length >= BLOCK_THRESHOLD;
    if (shouldBlock) {
        // A GraphQL block string defines exactly one escape sequence — `\"""` — and
        // treats every other backslash as a literal character, so backslashes must
        // NOT be doubled here (the inline branch below must do exactly that).
        // Doubling would emit a document that parses back to a different value.
        //
        // The shape is deliberately hand-rolled rather than delegated to
        // graphql-js's `printBlockString`: that printer also breaks any value longer
        // than 70 characters onto multiple lines, which is a formatting preference
        // the Rust engine does not implement, and byte-identical output between the
        // two engines is the contract here.
        //
        // A value whose tail would merge with the closing delimiter (`"""x""""` and
        // `"""x\"""` are both unterminated) uses the multi-line form instead.
        const escaped = description.replace(/"""/g, '\\"""');
        if (escaped.endsWith('"') || escaped.endsWith("\\")) {
            return `"""\n${escaped}\n"""`;
        }
        return `"""${escaped}"""`;
    }
    // An inline string *does* treat `\` as an escape introducer, so backslashes
    // are escaped first and then the quotes.
    const escaped = description.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `"${escaped}"`;
}
function formatDirectives(schema, options) {
    const directives = extractDirectives(schema, options);
    return printDirectives(directives);
}
const JSON_SCHEMA_TYPE_KEYWORDS = new Set([
    "string",
    "integer",
    "number",
    "boolean",
    "object",
    "array",
    "null",
]);
/**
 * The GraphQL type an argument declares through the `type` shorthand, if any.
 *
 * Each entry of the object form of `x-graphql-arguments` is a JSON Schema, so
 * its `type` is usually the JSON Schema keyword ("integer", "string", ...) and
 * the GraphQL type is then inferred. A `type` that is not a JSON Schema
 * keyword can only be meant as the GraphQL type itself ("Int", "[String!]",
 * "Filter"); it is the only way to name a custom scalar or input type without
 * `x-graphql-type`.
 *
 * An explicit type extension always wins: `undefined` is returned when one is
 * present, leaving it to `inferGraphQLType`, which applies it.
 *
 * Mirrors `declared_argument_type` in `converters/rust/src/json_to_graphql.rs`.
 */
function declaredArgumentType(arg) {
    const declared = arg.type;
    if (typeof declared !== "string" || JSON_SCHEMA_TYPE_KEYWORDS.has(declared)) {
        return undefined;
    }
    const hasExplicitType = arg["x-graphql-field-type"] !== undefined ||
        arg["x-graphql-type"] !== undefined;
    return hasExplicitType ? undefined : declared;
}
function formatArgs(schema, context) {
    const args = schema["x-graphql-arguments"];
    if (!args)
        return "";
    const entries = Object.entries(args).map(([name, def]) => {
        const argType = declaredArgumentType(def) ??
            inferGraphQLType(def, false, context, 0, name);
        // Serialized as a GraphQL literal, not JSON: `JSON.stringify` quotes
        // object keys, which GraphQL input-object literals reject.
        const defaultValue = def.default !== undefined ? ` = ${formatGraphQLValue(def.default)}` : "";
        return `${name}: ${argType}${defaultValue}`;
    });
    return entries.length ? `(${entries.join(", ")})` : "";
}
// --- GraphQL -> JSON helpers ---------------------------------------------------
function convertGqlTypeToJson(type, maxDepth, depth = 0) {
    if (depth > maxDepth) {
        return { type: "object", "x-graphql-scalar": "JSON" };
    }
    let working = type.trim();
    const schema = {};
    if (working.endsWith("!")) {
        working = working.slice(0, -1);
    }
    if (working.startsWith("[") && working.endsWith("]")) {
        const inner = working.slice(1, -1);
        schema.type = "array";
        schema.items = convertGqlTypeToJson(inner, maxDepth, depth + 1);
        return schema;
    }
    switch (working) {
        case "String":
            schema.type = "string";
            break;
        case "Int":
        case "Float":
            schema.type = "number";
            break;
        case "Boolean":
            schema.type = "boolean";
            break;
        case "ID":
            schema.type = "string";
            schema["x-graphql-type"] = "ID";
            break;
        case "DateTime":
        case "Date":
        case "Time":
            schema.type = "string";
            schema.format = working.toLowerCase();
            schema["x-graphql-scalar"] = working;
            break;
        default:
            schema.$ref = `#/$defs/${toSnakeCase(working)}`;
            schema["x-graphql-type"] = working;
    }
    return schema;
}
function toPascalCase(value) {
    return value
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase())
        .join("");
}
function toSnakeCase(value) {
    return value
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/[-\s]+/g, "_")
        .toLowerCase();
}
//# sourceMappingURL=converter.js.map
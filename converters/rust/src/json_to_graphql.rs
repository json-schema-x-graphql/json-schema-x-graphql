//! JSON Schema to GraphQL SDL conversion
//!
//! # Enum member policy
//!
//! The Rust converter and the Node converter share one policy for turning a
//! JSON Schema enum declaration into GraphQL enum members. It is implemented
//! by [`resolve_enum_members`] and the helpers around it:
//!
//! **Lookup order** (both the type-definition branch and the root-level
//! `x-graphql-enums` registry):
//!
//! 1. `x-graphql-enum.values`
//! 2. `values`
//! 3. `enum`
//!
//! `x-graphql-enum.values` may be an array of members or an object that maps
//! a member to its configuration.
//!
//! **Member names**
//!
//! * an explicit `name` is honoured as written — only sanitized (characters
//!   outside `[_0-9A-Za-z]` become `_`, a leading digit is prefixed with
//!   `V_`), never uppercased;
//! * otherwise the name is derived from the member's *value*:
//!   strings are sanitized and uppercased (`low_value` → `LOW_VALUE`),
//!   numbers are prefixed with `V_` (`0` → `V_0`, `-1` → `V_MINUS_1`,
//!   `1.5` → `V_1_5`), booleans become `TRUE` / `FALSE`;
//! * `null`, objects and arrays have no GraphQL spelling and are skipped;
//! * a value that is *present but falsy* (`0`, `false`, `""`) is never
//!   dropped.
//!
//! For the object (map) form the member name is the map key, unless the
//! configuration object carries an explicit `name` or a `value`.

use crate::case_conversion::{
    camel_to_snake, sanitize_field_name, sanitize_type_name, snake_to_camel,
};
use crate::error::{ConversionError, Result};
use crate::types::{ConversionOptions, NamingConvention};
use serde_json::Value as JsonValue;
use std::collections::{HashMap, HashSet};

fn should_include_type(type_name: &str, options: &ConversionOptions) -> bool {
    // Always exclude introspection types
    if type_name.starts_with("__") {
        return false;
    }

    // Check operational types
    if !options.include_operational_types
        && options.exclude_types.iter().any(|name| name == type_name)
    {
        return false;
    }

    // Check suffixes
    for suffix in &options.exclude_type_suffixes {
        if type_name.ends_with(suffix) {
            return false;
        }
    }

    // Check regexes
    !is_excluded(type_name, &options.exclude_patterns)
}

/// Whether a JSON value is "truthy" in the JavaScript sense.
///
/// The Node converter decides whether a schema declares an enum with
/// `schema["x-graphql-enum"] || schema.enum`, so the Rust converter has to
/// agree on which values count as present.
fn is_json_truthy(value: &JsonValue) -> bool {
    match value {
        JsonValue::Null => false,
        JsonValue::Bool(b) => *b,
        JsonValue::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(true),
        JsonValue::String(s) => !s.is_empty(),
        // Arrays and objects are always truthy in JavaScript.
        JsonValue::Array(_) | JsonValue::Object(_) => true,
    }
}

/// A single enum member resolved from a JSON Schema enum declaration.
struct EnumMember {
    /// The GraphQL enum value name. Always a legal GraphQL Name
    /// (`[_A-Za-z][_0-9A-Za-z]*`).
    name: String,
    /// Optional description of the member.
    description: Option<String>,
}

/// Replace every character that is not legal in a GraphQL Name with `_`.
///
/// GraphQL Names match `[_A-Za-z][_0-9A-Za-z]*`. This helper only sanitizes
/// the *body* of a name; a leading digit is fixed separately by
/// [`prefix_digit_leading_name`].
fn sanitize_graphql_name_chars(value: &str) -> String {
    value
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
}

/// Sanitize an enum value into a valid GraphQL enum value name.
/// Mirrors the Node converter: replace non-`[_a-zA-Z0-9]` with `_`, then
/// uppercase.
fn sanitize_enum_value(value: &str) -> String {
    sanitize_graphql_name_chars(value).to_uppercase()
}

/// Prefix a name that would start with a digit, because a GraphQL Name may
/// not start with a digit.
fn prefix_digit_leading_name(name: &str) -> String {
    if name.starts_with(|c: char| c.is_ascii_digit()) {
        format!("V_{name}")
    } else {
        name.to_string()
    }
}

/// Derive the enum member name from an explicitly provided `name`.
///
/// Explicit names are honoured **as written** (no case change — this matches
/// the existing `x-graphql-enums` registry behaviour), but they are still
/// sanitized so that the emitted SDL is valid:
///
/// * every character outside `[_0-9A-Za-z]` becomes `_`;
/// * a name that would start with a digit is prefixed with `V_`;
/// * an empty result means the member is dropped.
fn enum_member_name_from_explicit_name(name: &str) -> Option<String> {
    let sanitized = sanitize_graphql_name_chars(name);
    if sanitized.is_empty() {
        return None;
    }
    Some(prefix_digit_leading_name(&sanitized))
}

/// Derive the enum member name from the member's *value*.
///
/// * strings are sanitized and uppercased (`low_value` → `LOW_VALUE`);
/// * numbers are prefixed with `V_` and rendered without a sign or decimal
///   point (`0` → `V_0`, `-1` → `V_MINUS_1`, `1.5` → `V_1_5`);
/// * booleans become `TRUE` / `FALSE`;
/// * `null`, objects and arrays have no GraphQL spelling and are dropped.
///
/// A value that is *present but falsy* (`0`, `false`, `""`) is never dropped
/// by a truthiness test — only `null`/objects/arrays and names that sanitize
/// to the empty string are.
fn enum_member_name_from_value(value: &JsonValue) -> Option<String> {
    match value {
        JsonValue::String(s) => {
            let sanitized = sanitize_enum_value(s);
            if sanitized.is_empty() {
                return None;
            }
            Some(prefix_digit_leading_name(&sanitized))
        }
        JsonValue::Number(n) => {
            let rendered = render_json_number_compact(n)
                .replace('-', "MINUS_")
                .replace('.', "_");
            let name = sanitize_graphql_name_chars(&format!("V_{rendered}"));
            if name.is_empty() {
                None
            } else {
                Some(name)
            }
        }
        JsonValue::Bool(b) => Some(if *b {
            "TRUE".to_string()
        } else {
            "FALSE".to_string()
        }),
        // `null`, objects and arrays have no GraphQL enum value spelling.
        _ => None,
    }
}

/// Derive the enum member from an entry of an enum *array*.
///
/// An entry may be
///
/// * a plain value (string / number / boolean) — the name is derived from
///   the value, see [`enum_member_name_from_value`];
/// * an object with an explicit `name` — the name is honoured as written;
/// * an object with a `value` — the name is derived from that value.
fn enum_member_from_entry(entry: &JsonValue) -> Option<EnumMember> {
    match entry {
        JsonValue::Object(obj) => {
            let description = obj
                .get("description")
                .and_then(|d| d.as_str())
                .map(str::to_string);
            match obj.get("name").and_then(|n| n.as_str()) {
                Some(explicit) => Some(EnumMember {
                    name: enum_member_name_from_explicit_name(explicit)?,
                    description,
                }),
                None => {
                    let value = obj.get("value")?;
                    Some(EnumMember {
                        name: enum_member_name_from_value(value)?,
                        description,
                    })
                }
            }
        }
        value => Some(EnumMember {
            name: enum_member_name_from_value(value)?,
            description: None,
        }),
    }
}

/// Derive the enum member from an entry of an enum *object* (a map of
/// member → config).
///
/// The name is resolved in this order:
///
/// 1. an explicit `name` inside the config object wins;
/// 2. otherwise a `value` inside the config object is used to *derive* the
///    name (see [`enum_member_name_from_value`]) — this is what keeps a
///    falsy-but-present value such as `0` from being dropped;
/// 3. a plain string config *is* the member name;
/// 4. otherwise the map key is the member name.
///
/// Every name that comes from an explicit source (1, 3 and 4) is honoured as
/// written — only sanitized, never uppercased — which mirrors the Node
/// converter, where object-form members are emitted verbatim.
fn enum_member_from_map_entry(key: &str, config: &JsonValue) -> Option<EnumMember> {
    match config {
        JsonValue::Object(obj) => {
            let description = obj
                .get("description")
                .and_then(|d| d.as_str())
                .map(str::to_string);
            let name = match obj.get("name").and_then(|n| n.as_str()) {
                Some(explicit) => enum_member_name_from_explicit_name(explicit)?,
                None => match obj.get("value") {
                    Some(value) => enum_member_name_from_value(value)?,
                    None => enum_member_name_from_explicit_name(key)?,
                },
            };
            Some(EnumMember { name, description })
        }
        JsonValue::String(s) => Some(EnumMember {
            name: enum_member_name_from_explicit_name(s)?,
            description: None,
        }),
        _ => Some(EnumMember {
            name: enum_member_name_from_explicit_name(key)?,
            description: None,
        }),
    }
}

/// Collect the enum members declared by an enum *source* value.
///
/// The source is either an array of members or an object mapping a member
/// name to a member configuration.
fn enum_members_from_source(source: &JsonValue) -> Vec<EnumMember> {
    let mut members = Vec::new();
    match source {
        JsonValue::Array(items) => {
            for item in items {
                if let Some(member) = enum_member_from_entry(item) {
                    members.push(member);
                }
            }
        }
        JsonValue::Object(map) => {
            for (key, config) in map {
                if let Some(member) = enum_member_from_map_entry(key, config) {
                    members.push(member);
                }
            }
        }
        _ => {}
    }
    members
}

/// Resolve the enum members declared by a schema object.
///
/// The lookup order is shared with the Node converter:
///
/// 1. `x-graphql-enum.values`
/// 2. `values`
/// 3. `enum`
///
/// `x-graphql-enum.values` may be an array (the members are the array
/// entries) or an object (a map of member → config, where the key is the
/// member name).
///
/// Returns `None` when the schema declares no enum values at all.
fn resolve_enum_members(schema: &serde_json::Map<String, JsonValue>) -> Option<Vec<EnumMember>> {
    let candidates = [
        schema
            .get("x-graphql-enum")
            .and_then(|config| config.get("values")),
        schema.get("values"),
        schema.get("enum"),
    ];
    let source = candidates
        .into_iter()
        .flatten()
        .find(|v| matches!(v, JsonValue::Array(_) | JsonValue::Object(_)))?;
    Some(enum_members_from_source(source))
}

/// Render the members of an enum as SDL lines.
fn format_enum_members(
    members: &[EnumMember],
    options: &crate::types::ConversionOptions,
) -> String {
    let mut output = String::new();
    for member in members {
        if let Some(description) = member.description.as_deref() {
            if options.include_descriptions {
                output.push_str(&format!(
                    "  {}\n",
                    format_description(description, options).trim()
                ));
            }
        }
        output.push_str(&format!("  {}\n", member.name));
    }
    output
}

/// Emit enum definitions from the root-level `x-graphql-enums` registry.
/// Registry keys are referenced verbatim by `x-graphql-field-type`, so they
/// are emitted without case transformation to keep references valid.
fn emit_custom_enums(root: &JsonValue, context: &mut ConversionContext) {
    let Some(enums) = root.get("x-graphql-enums").and_then(|v| v.as_object()) else {
        return;
    };

    for (enum_name, enum_def) in enums {
        let Some(def) = enum_def.as_object() else {
            continue;
        };
        if context.generated_types.contains(enum_name) {
            continue;
        }

        // Values: `x-graphql-enum.values`, then the entry's own
        // `values`/`enum` (mirrors Node's renderEnum lookup order).
        let Some(members) = resolve_enum_members(def) else {
            continue;
        };
        if members.is_empty() {
            continue;
        }

        if context.options.include_descriptions {
            if let Some(description) = def.get("description").and_then(|v| v.as_str()) {
                context
                    .output
                    .push(format_description(description, context.options));
            }
        }
        context.output.push(format!("enum {enum_name} {{\n"));
        context
            .output
            .push(format_enum_members(&members, context.options));
        context.output.push("}\n\n".to_string());
        context.generated_types.insert(enum_name.clone());
    }
}

/// Convert JSON Schema to GraphQL SDL
pub fn convert(schema: &JsonValue, options: &ConversionOptions) -> Result<String> {
    let mut context = ConversionContext::with_root(options, schema);

    // Emit registry enums before type processing so $defs definitions with
    // the same name are deduplicated against the explicit declarations.
    emit_custom_enums(schema, &mut context);

    // Process the schema
    if let Some(obj) = schema.as_object() {
        // Check for $defs/definitions section
        if let Some(defs) = obj.get("$defs").or_else(|| obj.get("definitions")) {
            if let Some(defs_obj) = defs.as_object() {
                // First pass: assign names and populate type_names
                for (def_key, def_schema) in defs_obj {
                    // Determine type name: x-graphql-type-name > x-graphql-type.name > title > def_key
                    let explicit_type_name = def_schema
                        .get("x-graphql-type-name")
                        .and_then(|v| v.as_str())
                        .or_else(|| {
                            // A $defs entry declaring a named scalar uses
                            // the declared name verbatim (mirrors the Node
                            // converter's getTypeName resolution order).
                            def_schema.get("x-graphql-scalar").and_then(|v| v.as_str())
                        })
                        .or_else(|| {
                            def_schema.get("x-graphql-type").and_then(|v| {
                                v.as_str()
                                    .or_else(|| v.get("name").and_then(|n| n.as_str()))
                            })
                        })
                        .or_else(|| {
                            def_schema
                                .get("x-graphql")
                                .and_then(|v| v.as_object())
                                .and_then(|x| x.get("typeName"))
                                .and_then(|v| v.as_str())
                        });

                    let raw_type_name = explicit_type_name
                        .or_else(|| def_schema.get("title").and_then(|v| v.as_str()))
                        .unwrap_or(def_key);

                    // Only apply naming convention if x-graphql-type-name is NOT explicitly set
                    let type_name = if explicit_type_name.is_some() {
                        sanitize_type_name(raw_type_name, NamingConvention::Preserve)
                    } else {
                        sanitize_type_name(raw_type_name, options.naming_convention)
                    };

                    // Ensure uniqueness of top-level definition type names
                    let mut unique_type_name = type_name.clone();
                    let mut idx = 1;
                    while context.type_names.values().any(|v| v == &unique_type_name) {
                        unique_type_name = format!("{type_name}{idx}");
                        idx += 1;
                    }

                    if !should_include_type(&unique_type_name, options) {
                        continue;
                    }

                    // Record mapping from definition path to resolved type name so
                    // that references can be resolved deterministically.
                    context
                        .type_names
                        .insert(format!("#/$defs/{def_key}"), unique_type_name.clone());
                    context
                        .type_names
                        .insert(format!("#/definitions/{def_key}"), unique_type_name.clone());
                }

                // Second pass: convert definitions
                for (def_key, def_schema) in defs_obj {
                    let unique_type_name = context
                        .type_names
                        .get(&format!("#/$defs/{def_key}"))
                        .or_else(|| context.type_names.get(&format!("#/definitions/{def_key}")))
                        .cloned();

                    if let Some(name) = unique_type_name {
                        convert_type_definition(def_schema, &name, &mut context)?;
                    }
                }
            }
        }

        // Check for root type definition
        let root_type_name = obj
            .get("x-graphql-type-name")
            .and_then(|v| v.as_str())
            .or_else(|| {
                obj.get("x-graphql")
                    .and_then(|v| v.as_object())
                    .and_then(|x| x.get("typeName"))
                    .and_then(|v| v.as_str())
            })
            .or_else(|| obj.get("title").and_then(|v| v.as_str()));

        if let Some(name) = root_type_name {
            let is_explicit = obj.get("x-graphql-type-name").is_some()
                || obj
                    .get("x-graphql")
                    .and_then(|v| v.as_object())
                    .and_then(|x| x.get("typeName"))
                    .is_some();
            let sanitized_name = if is_explicit {
                sanitize_type_name(name, NamingConvention::Preserve)
            } else {
                sanitize_type_name(name, options.naming_convention)
            };

            context
                .type_names
                .insert("".to_string(), sanitized_name.clone());
            context
                .type_names
                .insert("/".to_string(), sanitized_name.clone());
            context
                .type_names
                .insert("#".to_string(), sanitized_name.clone());
            context
                .type_names
                .insert("#/".to_string(), sanitized_name.clone());

            if should_include_type(&sanitized_name, options) {
                convert_type_definition(schema, &sanitized_name, &mut context)?;
            }
        } else if obj.contains_key("properties")
            && !obj.contains_key("$defs")
            && !obj.contains_key("definitions")
        {
            return Err(ConversionError::missing_field(
                "title or x-graphql-type-name (required for root object type)",
            ));
        }
    }

    // Emit implied scalars
    // Check defined scalars from x-graphql-scalars first to avoid duplicates
    let defined_scalars = if let Some(root) = context.root_schema {
        if let Some(scalars) = root.get("x-graphql-scalars").and_then(|v| v.as_object()) {
            scalars.keys().cloned().collect::<HashSet<_>>()
        } else {
            HashSet::new()
        }
    } else {
        HashSet::new()
    };

    let standard_scalars: HashSet<&str> = ["String", "Int", "Float", "Boolean", "ID"]
        .iter()
        .cloned()
        .collect();

    let mut scalars_to_emit: Vec<_> = context
        .used_scalars
        .iter()
        .filter(|s| !defined_scalars.contains(*s))
        .filter(|s| !standard_scalars.contains(s.as_str()))
        .cloned()
        .collect();

    scalars_to_emit.sort();

    if !scalars_to_emit.is_empty() {
        // Prepend to output or append?
        // Node implementation appends.
        context.output.push("# Implied Scalars\n".to_string());
        for scalar in scalars_to_emit {
            context.output.push(format!("scalar {scalar}\n"));
        }
        context.output.push("\n".to_string());
    }

    // If there are no types rendered, return an empty SDL string rather than an error
    // so the parity harness can compare empty outputs deterministically.
    if context.output.is_empty() {
        context.output.push("# No types rendered\n".to_string());
    }
    let final_output = context.output.join("");
    Ok(final_output)
}

struct ConversionContext<'a> {
    options: &'a ConversionOptions,
    type_names: HashMap<String, String>,
    root_schema: Option<&'a JsonValue>,
    external_schemas: HashMap<String, JsonValue>,
    generated_types: HashSet<String>,
    building: HashSet<String>,
    used_scalars: HashSet<String>,
    output: Vec<String>,
}

impl<'a> ConversionContext<'a> {
    fn with_root(options: &'a ConversionOptions, root_schema: &'a JsonValue) -> Self {
        Self {
            options,
            type_names: HashMap::new(),
            root_schema: Some(root_schema),
            external_schemas: HashMap::new(),
            generated_types: HashSet::new(),
            building: HashSet::new(),
            used_scalars: HashSet::new(),
            output: Vec::new(),
        }
    }

    fn resolve_ref_type_name(&mut self, ref_path: &str) -> Result<Option<String>> {
        if let Some(name) = self.type_names.get(ref_path) {
            return Ok(Some(name.clone()));
        }

        let Some(schema) = self.resolve_ref_schema(ref_path)? else {
            return Ok(None);
        };
        let Some(type_name) = schema
            .as_object()
            .and_then(|obj| {
                obj.get("x-graphql-type-name")
                    .and_then(|v| v.as_str())
                    .or_else(|| {
                        obj.get("x-graphql-type").and_then(|v| {
                            v.as_str()
                                .or_else(|| v.get("name").and_then(|n| n.as_str()))
                        })
                    })
                    .or_else(|| obj.get("title").and_then(|v| v.as_str()))
                    .or_else(|| {
                        obj.get("x-graphql")
                            .and_then(|x| x.as_object())
                            .and_then(|x| x.get("typeName"))
                            .and_then(|v| v.as_str())
                    })
            })
            .map(std::string::ToString::to_string)
            .or_else(|| {
                extract_type_name_from_ref(
                    ref_path,
                    self.options.naming_convention,
                    self.options.ref_naming,
                )
            })
        else {
            return Ok(None);
        };

        // Ensure uniqueness of the derived type name to avoid collisions.
        let mut candidate = type_name.clone();
        let mut i = 1;
        while self.type_names.values().any(|v| v == &candidate) {
            candidate = format!("{type_name}{i}");
            i += 1;
        }
        self.type_names
            .insert(ref_path.to_string(), candidate.clone());

        Ok(Some(candidate))
    }

    fn resolve_ref(
        root_schema: Option<&'a JsonValue>,
        ref_path: &str,
        visited: &mut HashSet<String>,
    ) -> Result<Option<&'a JsonValue>> {
        if !ref_path.starts_with('#') {
            // External references are handled by resolve_ref_schema wrapper or caller
            return Ok(None);
        }

        // Check for circular $ref
        if visited.contains(ref_path) {
            return Err(ConversionError::CircularReference(format!(
                "Circular $ref detected: {ref_path}"
            )));
        }
        visited.insert(ref_path.to_string());

        let root = match root_schema {
            Some(r) => r,
            None => return Ok(None),
        };

        // Parse the JSON pointer path (e.g., "#/$defs/system_metadata")
        let path = ref_path.trim_start_matches('#').trim_start_matches('/');
        if path.is_empty() {
            return Ok(Some(root));
        }

        let parts: Vec<&str> = path.split('/').collect();
        let mut current = root;

        for part in parts {
            if part.is_empty() {
                continue;
            }

            // If current node has a $ref, resolve it first (recursive)
            if let Some(nested_ref) = current.get("$ref").and_then(|v| v.as_str()) {
                if let Some(resolved) = Self::resolve_ref(root_schema, nested_ref, visited)? {
                    current = resolved;
                }
            }

            // Try to get the part with multiple strategies
            current = Self::try_get_property(current, part)?;
        }

        Ok(Some(current))
    }

    /// Try to get a property with case conversion fallbacks
    fn try_get_property(node: &'a JsonValue, key: &str) -> Result<&'a JsonValue> {
        // Direct match
        if let Some(val) = node.get(key) {
            return Ok(val);
        }

        // Try snake_case conversion
        let snake = camel_to_snake(key);
        if let Some(val) = node.get(&snake) {
            return Ok(val);
        }

        // Try camelCase conversion
        let camel = snake_to_camel(key);
        if let Some(val) = node.get(&camel) {
            return Ok(val);
        }

        Err(ConversionError::InvalidReference(format!(
            "Property '{key}' not found (tried: {key}, {snake}, {camel})"
        )))
    }

    fn resolve_ref_schema(&mut self, ref_path: &str) -> Result<Option<&JsonValue>> {
        // Try recursive resolution first
        let mut visited = HashSet::new();
        match Self::resolve_ref(self.root_schema, ref_path, &mut visited) {
            Ok(Some(resolved)) => return Ok(Some(resolved)),
            Ok(None) => {}
            Err(ConversionError::InvalidReference(message)) => {
                return Err(ConversionError::InvalidReference(format!(
                    "{ref_path}: {message}"
                )));
            }
            // Root-level recursive refs use the existing graceful degradation path.
            Err(ConversionError::CircularReference(_)) => {}
            Err(error) => return Err(error),
        }

        // Fallback to external schema handling (existing logic)
        if !ref_path.starts_with('#') {
            if !self.external_schemas.contains_key(ref_path) {
                let type_name = extract_type_name_from_ref(
                    ref_path,
                    self.options.naming_convention,
                    self.options.ref_naming,
                )
                .unwrap_or_else(|| "ExternalType".to_string());

                let placeholder = serde_json::json!({
                    "type": "object",
                    "description": format!("External reference to {}", ref_path),
                    "x-graphql-type-name": type_name,
                    "properties": {
                        "_external_ref": {
                            "type": "string",
                            "description": "Placeholder for external reference"
                        }
                    }
                });
                self.external_schemas
                    .insert(ref_path.to_string(), placeholder);
            }
            return Ok(self.external_schemas.get(ref_path));
        }

        Ok(None)
    }
}

fn convert_type_definition(
    schema: &JsonValue,
    type_name: &str,
    context: &mut ConversionContext,
) -> Result<()> {
    if context.generated_types.contains(type_name) {
        return Ok(());
    }

    // Check for circular type resolution
    if context.building.contains(type_name) {
        return Err(ConversionError::CircularReference(format!(
            "Circular type resolution detected for {type_name}"
        )));
    }

    context.building.insert(type_name.to_string());
    context.generated_types.insert(type_name.to_string());

    let obj = schema.as_object().ok_or_else(|| {
        ConversionError::InvalidJsonSchema("schema must be an object".to_string())
    })?;

    // Skip types marked with x-graphql-skip
    if obj
        .get("x-graphql-skip")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
    {
        context.building.remove(type_name);
        return Ok(());
    }

    let mut output = String::new();

    // Description is emitted per-kind where appropriate. For object types we
    // delay emitting the description until we know we will render the type
    // (i.e., it has fields) to avoid orphaned description strings when the
    // type is omitted due to having no properties.

    // Determine Type Kind
    let x_graphql = obj.get("x-graphql").and_then(|v| v.as_object());

    let explicit_kind = x_graphql
        .and_then(|x| x.get("type").and_then(|v| v.as_str()))
        .or_else(|| x_graphql.and_then(|x| x.get("kind").and_then(|v| v.as_str())))
        .or_else(|| {
            obj.get("x-graphql-type").and_then(|v| {
                v.as_str()
                    .or_else(|| v.get("kind").and_then(|n| n.as_str()))
            })
        })
        .or_else(|| obj.get("x-graphql-type-kind").and_then(|v| v.as_str()));

    // Check for "enum", "union", "interface" keywords
    let kind_hint = explicit_kind.map(str::to_lowercase).unwrap_or_default();

    // Fix 1: Check for INTERFACE (uppercase) as well as interface (lowercase)
    // An `x-graphql-enum` declaration also marks the type as an enum, even
    // when it carries no `enum` array (mirrors the Node converter, which
    // renders an enum whenever `schema["x-graphql-enum"]` is truthy).
    // The `enum` key itself is checked for *truthiness* rather than for mere
    // presence, because the Node converter evaluates `schema["x-graphql-enum"]
    // || schema.enum` — an empty array is truthy in JavaScript, `null` and
    // `""` are not.
    let kind = if kind_hint == "enum"
        || obj.get("enum").map(is_json_truthy).unwrap_or(false)
        || obj
            .get("x-graphql-enum")
            .map(is_json_truthy)
            .unwrap_or(false)
    {
        "enum"
    } else if obj
        .get("x-graphql-scalar")
        .and_then(|v| v.as_str())
        .is_some()
    {
        // $defs entries declaring a named scalar (mirrors the Node
        // converter's convertTypeDefinition scalar branch)
        "scalar"
    } else if kind_hint == "union" || obj.contains_key("oneOf") {
        "union"
    } else if kind_hint == "interface" {
        "interface"
    } else if kind_hint == "input" || kind_hint == "input_object" {
        "input"
    } else if kind_hint == "scalar" {
        "scalar"
    } else {
        "type"
    };

    // Collect Directives
    let mut directives_json: Vec<JsonValue> = x_graphql
        .and_then(|x| x.get("directives"))
        .or_else(|| obj.get("x-graphql-directives"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    // Federation support (Legacy & New)
    if let Some(keys) = obj
        .get("x-graphql-federation-keys")
        .and_then(|v| v.as_array())
    {
        for key in keys {
            // Handle both string values and object values
            if let Some(fields) = key.as_str() {
                // Direct string value: "id" or "email"
                directives_json
                    .push(serde_json::json!({ "name": "key", "arguments": { "fields": fields } }));
            } else if let Some(fields) = key.get("fields") {
                // Object with fields property: {"fields": "id"}
                directives_json
                    .push(serde_json::json!({ "name": "key", "arguments": { "fields": fields } }));
            }
        }
    }

    // Comprehensive Federation Support
    let fed = x_graphql.and_then(|x| x.get("federation").and_then(|v| v.as_object()));

    if let Some(fed) = fed {
        // @key
        if let Some(keys) = fed.get("keys").and_then(|v| v.as_array()) {
            for key_val in keys {
                if let Some(fields) = key_val.as_str() {
                    directives_json.push(
                        serde_json::json!({ "name": "key", "arguments": { "fields": fields } }),
                    );
                } else if let Some(key_obj) = key_val.as_object() {
                    if let Some(fields) = key_obj.get("fields") {
                        let mut args = serde_json::json!({ "fields": fields });
                        if let Some(resolvable) = key_obj.get("resolvable") {
                            if resolvable.as_bool() == Some(false) {
                                args.as_object_mut()
                                    .unwrap()
                                    .insert("resolvable".to_string(), resolvable.clone());
                            }
                        }
                        directives_json
                            .push(serde_json::json!({ "name": "key", "arguments": args }));
                    }
                }
            }
        }
    }

    // @shareable
    if obj
        .get("x-graphql-federation-shareable")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("shareable").and_then(serde_json::Value::as_bool)) == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "shareable" }));
    }

    // @inaccessible
    if obj
        .get("x-graphql-federation-inaccessible")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("inaccessible").and_then(serde_json::Value::as_bool))
            == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "inaccessible" }));
    }

    // @extends — check both flat key (canonical) and legacy nested path
    if obj
        .get("x-graphql-federation-extends")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("extends").and_then(serde_json::Value::as_bool)) == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "extends" }));
    }

    // @interfaceObject
    if obj
        .get("x-graphql-federation-interface-object")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| {
            f.get("interfaceObject")
                .and_then(serde_json::Value::as_bool)
        }) == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "interfaceObject" }));
    }

    // @authenticated
    if obj
        .get("x-graphql-federation-authenticated")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("authenticated").and_then(serde_json::Value::as_bool))
            == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "authenticated" }));
    }

    // @requiresScopes
    if let Some(scopes) = obj
        .get("x-graphql-federation-requires-scopes")
        .and_then(|v| v.as_array())
        .or_else(|| fed.and_then(|f| f.get("requiresScopes").and_then(|v| v.as_array())))
    {
        directives_json.push(
            serde_json::json!({ "name": "requiresScopes", "arguments": { "scopes": scopes } }),
        );
    }

    // @policy
    if let Some(policies) = obj
        .get("x-graphql-federation-policy")
        .and_then(|v| v.as_array())
        .or_else(|| fed.and_then(|f| f.get("policy").and_then(|v| v.as_array())))
    {
        directives_json
            .push(serde_json::json!({ "name": "policy", "arguments": { "policies": policies } }));
    }

    // @composeDirective
    if let Some(cd) = fed.and_then(|f| f.get("composeDirective").and_then(|v| v.as_str())) {
        directives_json
            .push(serde_json::json!({ "name": "composeDirective", "arguments": { "name": cd } }));
    }

    // @tag — repeatable. Accept the plural key (strings or `{ name }` objects)
    // and the singular key (string, array, or `{ name }` object), matching the
    // Node converter.
    let tag_names = |value: &serde_json::Value| -> Vec<String> {
        let items: Vec<&serde_json::Value> = match value {
            serde_json::Value::Array(items) => items.iter().collect(),
            other => vec![other],
        };
        items
            .into_iter()
            .filter_map(|item| match item {
                serde_json::Value::String(name) => Some(name.clone()),
                serde_json::Value::Object(obj) => {
                    obj.get("name").and_then(|v| v.as_str()).map(str::to_string)
                }
                _ => None,
            })
            .collect()
    };
    for key in ["x-graphql-federation-tag", "x-graphql-federation-tags"] {
        if let Some(value) = obj.get(key) {
            for name in tag_names(value) {
                directives_json
                    .push(serde_json::json!({ "name": "tag", "arguments": { "name": name } }));
            }
        }
    }

    if let Some(fed) = fed {
        if let Some(tags) = fed.get("tags").and_then(|v| v.as_array()) {
            for tag in tags {
                if let Some(tag_obj) = tag.as_object() {
                    if let Some(name) = tag_obj.get("name") {
                        directives_json.push(
                            serde_json::json!({ "name": "tag", "arguments": { "name": name } }),
                        );
                    }
                }
            }
        }
    }

    // Vocabulary concept extension
    if let Some(concept) = obj
        .get("x-graphql-field-vocabulary")
        .and_then(|v| v.as_str())
    {
        directives_json.push(serde_json::json!({
            "name": "vocabulary",
            "arguments": { "concept": concept }
        }));
    }

    // Viaduct extensions
    if let Some(val) = obj.get("x-graphql-viaduct-resolver") {
        if let Some(args) = val.as_object() {
            directives_json.push(serde_json::json!({ "name": "resolver", "arguments": args }));
        } else {
            directives_json.push(serde_json::json!({ "name": "resolver" }));
        }
    }
    if let Some(val) = obj.get("x-graphql-viaduct-backing-data") {
        if let Some(args) = val.as_object() {
            directives_json.push(serde_json::json!({ "name": "backingData", "arguments": args }));
        } else {
            directives_json.push(serde_json::json!({ "name": "backingData" }));
        }
    }
    if let Some(val) = obj.get("x-graphql-viaduct-id-of") {
        if let Some(args) = val.as_object() {
            directives_json.push(serde_json::json!({ "name": "idOf", "arguments": args }));
        } else {
            directives_json.push(serde_json::json!({ "name": "idOf" }));
        }
    }

    let directives_str = format_directives(&JsonValue::Array(directives_json))?;

    // Generate SDL based on kind
    match kind {
        "enum" => {
            // Description for enum
            if context.options.include_descriptions {
                if let Some(description) = obj
                    .get("x-graphql-description")
                    .and_then(|v| v.as_str())
                    .or_else(|| obj.get("description").and_then(|v| v.as_str()))
                {
                    output.push_str(&format_description(description, context.options));
                }
            }
            output.push_str(&format!("enum {type_name}{directives_str} {{\n"));
            // Members may be declared through `x-graphql-enum.values`,
            // `values` or `enum` (shared lookup order with the Node
            // converter). Only a schema that declares no enum values at all
            // is an error.
            let Some(members) = resolve_enum_members(obj) else {
                return Err(ConversionError::InvalidType(
                    "enum type must have 'enum' field".to_string(),
                ));
            };
            output.push_str(&format_enum_members(&members, context.options));
            output.push_str("}\n\n");
        }
        "union" => {
            // Description for union
            if context.options.include_descriptions {
                if let Some(description) = obj
                    .get("x-graphql-description")
                    .and_then(|v| v.as_str())
                    .or_else(|| obj.get("description").and_then(|v| v.as_str()))
                {
                    output.push_str(&format_description(description, context.options));
                }
            }
            output.push_str(&format!("union {type_name}{directives_str} = "));
            let mut members = Vec::new();

            // Try explicit list first
            if let Some(types) = obj.get("x-graphql-union-types").and_then(|v| v.as_array()) {
                for t in types {
                    if let Some(s) = t.as_str() {
                        members.push(s.to_string());
                    }
                }
            }
            // Try oneOf
            else if let Some(one_of) = obj.get("oneOf").and_then(|v| v.as_array()) {
                for item in one_of {
                    // Extract ref
                    if let Some(ref_path) = item.get("$ref").and_then(|v| v.as_str()) {
                        if let Some(name) = context.resolve_ref_type_name(ref_path)? {
                            members.push(name);
                        } else if let Some(name) = extract_type_name_from_ref(
                            ref_path,
                            context.options.naming_convention,
                            context.options.ref_naming,
                        ) {
                            members.push(name);
                        }
                    } else if let Some(title) = item.get("title").and_then(|v| v.as_str()) {
                        members.push(title.to_string());
                    }
                }
            }

            if members.is_empty() {
                return Err(ConversionError::InvalidType(
                    "union type must have members".to_string(),
                ));
            }
            output.push_str(&members.join(" | "));
            output.push_str("\n\n");
        }
        "scalar" => {
            // Description for scalar
            if context.options.include_descriptions {
                if let Some(description) = obj.get("description").and_then(|v| v.as_str()) {
                    output.push_str(&format_description(description, context.options));
                }
            }
            output.push_str(&format!("scalar {type_name}{directives_str}\n\n"));
        }
        _ => {
            // Object, Interface, Input
            // Build fields first, then emit the type only if there are fields
            let mut field_lines: Vec<String> = Vec::new();

            // Interfaces (implements)
            let mut implements = Vec::new();
            // Legacy
            if let Some(impl_array) = obj
                .get("x-graphql-implements")
                .or_else(|| obj.get("x-graphql-type-implements"))
                .or_else(|| obj.get("x-graphql-type").and_then(|v| v.get("implements")))
                .and_then(|v| v.as_array())
            {
                for v in impl_array {
                    if let Some(s) = v.as_str() {
                        implements.push(s.to_string());
                    }
                }
            }
            // allOf inference
            if let Some(all_of) = obj.get("allOf").and_then(|v| v.as_array()) {
                for item in all_of {
                    if let Some(ref_path) = item.get("$ref").and_then(|v| v.as_str()) {
                        if let Some(name) = context.resolve_ref_type_name(ref_path)? {
                            // Assuming all refs in allOf are interfaces if this is an object type
                            implements.push(name);
                        } else if let Some(name) = extract_type_name_from_ref(
                            ref_path,
                            context.options.naming_convention,
                            context.options.ref_naming,
                        ) {
                            implements.push(name);
                        }
                    }
                }
            }

            // Properties
            if let Some(properties) = obj.get("properties").and_then(|v| v.as_object()) {
                let required_fields = obj
                    .get("required")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>())
                    .unwrap_or_default();

                let mut prop_names: Vec<_> = properties.keys().collect();

                if context.options.preserve_field_order {
                    // Mirror JS property enumeration: integer-like keys first (ascending),
                    // then the remaining keys in insertion order.
                    let mut numeric_keys: Vec<(u64, &String)> = Vec::new();
                    let mut other_keys: Vec<&String> = Vec::new();

                    for key in properties.keys() {
                        if let Ok(n) = key.parse::<u64>() {
                            numeric_keys.push((n, key));
                        } else {
                            other_keys.push(key);
                        }
                    }

                    numeric_keys.sort_by_key(|(n, _)| *n);
                    prop_names = numeric_keys
                        .into_iter()
                        .map(|(_, k)| k)
                        .chain(other_keys)
                        .collect();
                } else {
                    prop_names.sort();
                }

                for prop_name in prop_names {
                    if let Some(prop_schema) = properties.get(prop_name) {
                        let field_def = convert_field(
                            prop_name,
                            prop_schema,
                            required_fields.contains(&prop_name.as_str()),
                            context,
                        )?;
                        if !field_def.is_empty() {
                            let indented = field_def
                                .lines()
                                .map(|line| format!("  {line}"))
                                .collect::<Vec<_>>()
                                .join("\n");
                            field_lines.push(format!("{indented}\n"));
                        }
                    }
                }
            }

            // Only emit the type declaration if there are fields to render.
            if !field_lines.is_empty() {
                // Emit the description for object-like kinds now that we know
                // the type will be rendered.
                if context.options.include_descriptions {
                    if let Some(description) = obj
                        .get("x-graphql-description")
                        .and_then(|v| v.as_str())
                        .or_else(|| obj.get("description").and_then(|v| v.as_str()))
                    {
                        output.push_str(&format_description(description, context.options));
                    }
                }
                // Emit 'extend type/interface' when x-graphql-federation-extends is true
                let is_extend = obj
                    .get("x-graphql-federation-extends")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false)
                    || fed
                        .and_then(|f| f.get("extends").and_then(serde_json::Value::as_bool))
                        .unwrap_or(false);
                let keyword = if is_extend {
                    format!("extend {kind}")
                } else {
                    kind.to_string()
                };
                output.push_str(&format!("{keyword} {type_name}"));
                if !implements.is_empty() {
                    output.push_str(&format!(" implements {}", implements.join(" & ")));
                }
                output.push_str(&directives_str);
                output.push_str(" {\n");
                for line in field_lines {
                    output.push_str(&line);
                }
                output.push_str("}\n\n");
            }
        }
    }

    context.output.push(output);
    context.building.remove(type_name);
    Ok(())
}

fn convert_field(
    field_name: &str,
    schema: &JsonValue,
    is_required: bool,
    context: &mut ConversionContext,
) -> Result<String> {
    let obj = schema.as_object().ok_or_else(|| {
        ConversionError::InvalidField(format!("field '{field_name}' schema must be an object"))
    })?;

    // Fix 3: Skip field if x-graphql-skip is true
    if obj
        .get("x-graphql-skip")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
    {
        return Ok(String::new());
    }

    let mut output = String::new();

    // Description
    if context.options.include_descriptions {
        // Prioritize `x-graphql-description` over `description` for GraphQL SDL descriptions
        if let Some(description) = obj
            .get("x-graphql-description")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("description").and_then(|v| v.as_str()))
        {
            // Format and append the description to the output
            output.push_str(&format_description(description, context.options));
        }
    }

    // Check x-graphql object
    let x_graphql = obj.get("x-graphql").and_then(|v| v.as_object());

    // Field Name
    let gql_field_name = x_graphql
        .and_then(|x| x.get("fieldName"))
        .or_else(|| obj.get("x-graphql-field-name"))
        .and_then(|v| v.as_str())
        .map(std::string::ToString::to_string)
        .unwrap_or_else(|| sanitize_field_name(field_name, context.options.naming_convention));

    if is_excluded(&gql_field_name, &context.options.exclude_patterns) {
        return Ok(String::new());
    }

    output.push_str(&gql_field_name);

    // Arguments
    if let Some(args) = x_graphql
        .and_then(|x| x.get("args").or_else(|| x.get("arguments")))
        .or_else(|| obj.get("x-graphql-args"))
        .or_else(|| obj.get("x-graphql-arguments"))
    {
        output.push_str(&format_field_arguments(args, context)?);
    }

    // Fix 5: Check for explicit field nullability override
    let field_non_null = obj
        .get("x-graphql-field-non-null")
        .and_then(serde_json::Value::as_bool);
    let field_nullable = obj
        .get("x-graphql-nullable")
        .and_then(serde_json::Value::as_bool);

    let mut effective_required = is_required;
    if let Some(non_null) = field_non_null {
        effective_required = non_null;
    } else if let Some(nullable) = field_nullable {
        effective_required = !nullable;
    }

    // Type
    let mut field_type = infer_graphql_type(schema, effective_required, context, Some(field_name))?;

    // ID inference aligns with Node converter behavior.
    // Legacy `infer_ids` maps to the COMMON_PATTERNS strategy when set.
    let effective_id_strategy = match context.options.id_strategy {
        crate::types::IdInferenceStrategy::CommonPatterns
        | crate::types::IdInferenceStrategy::AllStrings => context.options.id_strategy,
        crate::types::IdInferenceStrategy::None => {
            if context.options.infer_ids {
                crate::types::IdInferenceStrategy::CommonPatterns
            } else {
                crate::types::IdInferenceStrategy::None
            }
        }
    };

    if field_type == "String" || field_type == "String!" {
        let name_lower = field_name.to_ascii_lowercase();
        let promote = match effective_id_strategy {
            crate::types::IdInferenceStrategy::CommonPatterns => {
                name_lower == "id" || name_lower == "_id" || name_lower.ends_with("id")
            }
            crate::types::IdInferenceStrategy::AllStrings => true,
            crate::types::IdInferenceStrategy::None => false,
        };

        if promote {
            field_type = if effective_required {
                "ID!".to_string()
            } else {
                "ID".to_string()
            };
        }
    }

    output.push_str(&format!(": {field_type}"));

    // Directives
    let mut directives_json: Vec<JsonValue> = x_graphql
        .and_then(|x| x.get("directives"))
        .or_else(|| obj.get("x-graphql-directives"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    // Deprecation
    let is_deprecated = obj
        .get("deprecated")
        .and_then(serde_json::Value::as_bool)
        .or_else(|| {
            obj.get("x-graphql-field-deprecated")
                .and_then(serde_json::Value::as_bool)
        })
        .unwrap_or(false);

    if is_deprecated {
        let mut directive = serde_json::json!({ "name": "deprecated" });

        let reason = x_graphql
            .and_then(|x| x.get("deprecation"))
            .and_then(|d| {
                if let Some(s) = d.as_str() {
                    Some(s)
                } else {
                    d.get("reason").and_then(|v| v.as_str())
                }
            })
            .or_else(|| obj.get("x-graphql-deprecation").and_then(|v| v.as_str()))
            .or_else(|| {
                obj.get("x-graphql-field-deprecation-reason")
                    .and_then(|v| v.as_str())
            });

        if let Some(reason) = reason {
            let args = serde_json::json!({ "reason": reason });
            directive
                .as_object_mut()
                .unwrap()
                .insert("arguments".to_string(), args);
        }
        directives_json.push(directive);
    }

    // Federation directives
    let fed = x_graphql.and_then(|x| x.get("federation").and_then(|v| v.as_object()));

    if obj
        .get("x-graphql-federation-external")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("external").and_then(serde_json::Value::as_bool)) == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "external" }));
    }

    if obj
        .get("x-graphql-federation-authenticated")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("authenticated").and_then(serde_json::Value::as_bool))
            == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "authenticated" }));
    }

    if obj
        .get("x-graphql-federation-inaccessible")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("inaccessible").and_then(serde_json::Value::as_bool))
            == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "inaccessible" }));
    }

    if let Some(fields) = obj
        .get("x-graphql-federation-requires")
        .and_then(|v| v.as_str())
        .or_else(|| fed.and_then(|f| f.get("requires").and_then(|v| v.as_str())))
    {
        directives_json
            .push(serde_json::json!({ "name": "requires", "arguments": { "fields": fields } }));
    }

    if let Some(fields) = obj
        .get("x-graphql-federation-provides")
        .and_then(|v| v.as_str())
        .or_else(|| fed.and_then(|f| f.get("provides").and_then(|v| v.as_str())))
    {
        directives_json
            .push(serde_json::json!({ "name": "provides", "arguments": { "fields": fields } }));
    }

    if let Some(override_from) = obj
        .get("x-graphql-federation-override-from")
        .and_then(|v| v.as_str())
        .or_else(|| {
            fed.and_then(|f| {
                f.get("override")
                    .and_then(|o| o.get("from").and_then(|v| v.as_str()))
            })
        })
    {
        directives_json.push(
            serde_json::json!({ "name": "override", "arguments": { "from": override_from } }),
        );
    }

    if obj
        .get("x-graphql-federation-shareable")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
        || fed.and_then(|f| f.get("shareable").and_then(serde_json::Value::as_bool)) == Some(true)
    {
        directives_json.push(serde_json::json!({ "name": "shareable" }));
    }

    // @requiresScopes
    if let Some(scopes) = obj
        .get("x-graphql-federation-requires-scopes")
        .and_then(|v| v.as_array())
        .or_else(|| fed.and_then(|f| f.get("requiresScopes").and_then(|v| v.as_array())))
    {
        directives_json.push(
            serde_json::json!({ "name": "requiresScopes", "arguments": { "scopes": scopes } }),
        );
    }

    if let Some(policies) = obj
        .get("x-graphql-federation-policy")
        .and_then(|v| v.as_array())
        .or_else(|| fed.and_then(|f| f.get("policy").and_then(|v| v.as_array())))
    {
        directives_json
            .push(serde_json::json!({ "name": "policy", "arguments": { "policies": policies } }));
    }

    // Viaduct extensions
    if let Some(val) = obj.get("x-graphql-viaduct-resolver") {
        if let Some(args) = val.as_object() {
            directives_json.push(serde_json::json!({ "name": "resolver", "arguments": args }));
        } else {
            directives_json.push(serde_json::json!({ "name": "resolver" }));
        }
    }
    if let Some(val) = obj.get("x-graphql-viaduct-backing-data") {
        if let Some(args) = val.as_object() {
            directives_json.push(serde_json::json!({ "name": "backingData", "arguments": args }));
        } else {
            directives_json.push(serde_json::json!({ "name": "backingData" }));
        }
    }
    if let Some(val) = obj.get("x-graphql-viaduct-id-of") {
        if let Some(args) = val.as_object() {
            directives_json.push(serde_json::json!({ "name": "idOf", "arguments": args }));
        } else {
            directives_json.push(serde_json::json!({ "name": "idOf" }));
        }
    }

    if let Some(concept) = obj
        .get("x-graphql-field-vocabulary")
        .and_then(|v| v.as_str())
    {
        directives_json.push(serde_json::json!({
            "name": "vocabulary",
            "arguments": { "concept": concept }
        }));
    }

    output.push_str(&format_directives(&JsonValue::Array(directives_json))?);

    Ok(output)
}

/// Register and return the `JSON` fallback scalar.
///
/// Used wherever a JSON Schema has no faithful GraphQL equivalent (combinators,
/// tuple/boolean schemas, untyped arrays and objects, depth overflow). The name
/// is recorded in `used_scalars` so a matching `scalar JSON` declaration is
/// emitted alongside it: referencing the type without declaring it produces
/// invalid GraphQL (`Unknown type "JSON"`) and round-trips back through
/// GraphQL → JSON Schema as a dangling `#/definitions/JSON` reference.
fn json_scalar(context: &mut ConversionContext) -> String {
    context.used_scalars.insert("JSON".to_string());
    "JSON".to_string()
}

fn infer_graphql_type(
    schema: &JsonValue,
    is_required: bool,
    context: &mut ConversionContext,
    name_hint: Option<&str>,
) -> Result<String> {
    // Be lenient with tuple/boolean schemas: treat arrays/booleans as generic JSON
    if schema.is_boolean() {
        let json = json_scalar(context);
        return Ok(if is_required {
            format!("{json}!")
        } else {
            json
        });
    }

    // Tuple validation (`items` as array) – use the first entry to infer a representative type,
    // otherwise fall back to JSON so we don't hard-fail on empty tuples.
    if let Some(items) = schema.as_array() {
        if let Some(first) = items.first() {
            let t = infer_graphql_type(first, false, context, name_hint)?;
            return Ok(if is_required && !t.ends_with('!') {
                format!("{t}!")
            } else {
                t
            });
        }
        let json = json_scalar(context);
        return Ok(if is_required {
            format!("{json}!")
        } else {
            json
        });
    }

    let obj = schema
        .as_object()
        .ok_or_else(|| ConversionError::InvalidType("schema must be an object".to_string()))?;

    let x_graphql = obj.get("x-graphql").and_then(|v| v.as_object());

    // Check for nullable override
    let explicit_nullable =
        x_graphql.and_then(|x| x.get("nullable").and_then(serde_json::Value::as_bool));
    let should_be_required = if let Some(nullable) = explicit_nullable {
        !nullable
    } else {
        is_required
    };

    // Helper to ensure we don't double-bang (e.g. "ID!!" -> "ID!")
    let finalize = move |t: String| {
        if should_be_required && !t.ends_with('!') {
            format!("{t}!")
        } else {
            t
        }
    };

    // 1. Explicit override
    // Fix 2: Check for field-level type override first (x-graphql-field-type)
    let explicit_type = obj
        .get("x-graphql-field-type")
        .and_then(|v| v.as_str())
        .or_else(|| x_graphql.and_then(|x| x.get("type").and_then(|v| v.as_str())))
        .or_else(|| {
            obj.get("x-graphql-type").and_then(|v| {
                v.as_str()
                    .or_else(|| v.get("name").and_then(|n| n.as_str()))
            })
        });

    if let Some(gql_type) = explicit_type {
        let is_array = obj
            .get("type")
            .and_then(|v| v.as_str())
            .map(|t| t == "array")
            .unwrap_or(false)
            || obj
                .get("type")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().any(|v| v.as_str() == Some("array")))
                .unwrap_or(false);
        if is_array && !gql_type.starts_with('[') {
            let list_item_non_null = obj
                .get("x-graphql-field-list-item-non-null")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let inner = if list_item_non_null && !gql_type.ends_with("!") {
                format!("{gql_type}!")
            } else {
                gql_type.to_string()
            };
            return Ok(finalize(format!("[{inner}]")));
        }
        return Ok(finalize(gql_type.to_string()));
    }

    // Vocabulary concept override (preserve String type)
    if obj.get("x-graphql-field-vocabulary").is_some() {
        return Ok(finalize("String".to_string()));
    }

    // Explicitly declared scalar names are used verbatim (no case
    // transformation), matching the Node converter's in-core resolution.
    // Previously this was only handled by the hints scalar-field
    // replacement, which missed properties outside $defs.
    if let Some(scalar_name) = obj.get("x-graphql-scalar").and_then(|v| v.as_str()) {
        let trimmed = scalar_name.trim();
        if !trimmed.is_empty() {
            context.used_scalars.insert(trimmed.to_string());
            return Ok(finalize(trimmed.to_string()));
        }
    }

    // 2. Reference
    if let Some(ref_path) = obj.get("$ref").and_then(|v| v.as_str()) {
        // Check if the referenced schema is a primitive type
        if let Some(schema) = context.resolve_ref_schema(ref_path)? {
            // Clone schema to avoid borrow checker issues
            let schema_clone = schema.clone();

            // A $ref target that explicitly declares a scalar name resolves
            // to that scalar verbatim, matching the Node converter's
            // derivePrimitiveGraphQLType path.
            if let Some(scalar_name) = schema_clone
                .get("x-graphql-scalar")
                .and_then(|v| v.as_str())
            {
                let trimmed = scalar_name.trim();
                if !trimmed.is_empty() {
                    context.used_scalars.insert(trimmed.to_string());
                    return Ok(finalize(trimmed.to_string()));
                }
            }

            let x_graphql = schema_clone.get("x-graphql").and_then(|v| v.as_object());
            let is_custom_scalar = x_graphql
                .and_then(|x| x.get("kind").and_then(|v| v.as_str()))
                .map(|kind| kind.eq_ignore_ascii_case("scalar"))
                .unwrap_or(false)
                || schema_clone
                    .get("x-graphql-type-kind")
                    .and_then(|v| v.as_str())
                    .map(|kind| kind.eq_ignore_ascii_case("SCALAR"))
                    .unwrap_or(false)
                || schema_clone
                    .get("x-graphql-type")
                    .and_then(|v| v.as_str())
                    .map(|kind| kind.eq_ignore_ascii_case("scalar"))
                    .unwrap_or(false);

            // Check if it's a primitive
            let is_primitive = schema_clone
                .get("type")
                .and_then(|v| v.as_str())
                .map(|t| matches!(t, "string" | "integer" | "number" | "boolean"))
                .unwrap_or(false);

            if is_primitive && !is_custom_scalar {
                // If it's a primitive, infer its type directly
                if let Ok(primitive_type) =
                    infer_graphql_type(&schema_clone, false, context, name_hint)
                {
                    return Ok(finalize(primitive_type));
                }
            }
        }

        let is_top_level_def = |path: &str| {
            if let Some(rest) = path.strip_prefix("#/definitions/") {
                !rest.contains('/')
            } else if let Some(rest) = path.strip_prefix("#/$defs/") {
                !rest.contains('/')
            } else {
                false
            }
        };

        if let Some(type_name) = context.resolve_ref_type_name(ref_path)? {
            let is_root_ref = ref_path == "#" || ref_path == "#/" || ref_path.is_empty();
            if !context.generated_types.contains(&type_name)
                && !is_top_level_def(ref_path)
                && !is_root_ref
            {
                if let Some(s) = context.resolve_ref_schema(ref_path)? {
                    let schema_clone = s.clone();
                    convert_type_definition(&schema_clone, &type_name, context)?;
                }
            }
            return Ok(finalize(type_name));
        } else if let Some(type_name) = extract_type_name_from_ref(
            ref_path,
            context.options.naming_convention,
            context.options.ref_naming,
        ) {
            if !context.generated_types.contains(&type_name) && !is_top_level_def(ref_path) {
                if let Some(s) = context.resolve_ref_schema(ref_path)? {
                    let schema_clone = s.clone();
                    convert_type_definition(&schema_clone, &type_name, context)?;
                }
            }
            return Ok(finalize(type_name));
        }
    }

    // 3. Format Hints
    if let Some(format) = obj.get("format").and_then(|v| v.as_str()) {
        let mapped = match format {
            "uuid" => Some("ID"),
            "date-time" => {
                context.used_scalars.insert("DateTime".to_string());
                Some("DateTime")
            }
            "date" => {
                context.used_scalars.insert("Date".to_string());
                Some("Date")
            }
            "time" => {
                context.used_scalars.insert("Time".to_string());
                Some("Time")
            }
            "email" => {
                context.used_scalars.insert("Email".to_string());
                Some("Email")
            }
            "uri" | "url" => {
                context.used_scalars.insert("URI".to_string());
                Some("URI")
            }
            _ => None,
        };
        if let Some(t) = mapped {
            return Ok(finalize(t.to_string()));
        }
    }

    // 3a. Check for oneOf null union before collapsing combinators to JSON
    if let Some(one_of) = obj.get("oneOf").and_then(|v| v.as_array()) {
        if one_of.len() == 2 {
            let is_null_schema = |v: &serde_json::Value| -> bool {
                if let Some(t) = v.get("type").and_then(|t| t.as_str()) {
                    t == "null"
                } else if let Some(arr) = v.get("type").and_then(|t| t.as_array()) {
                    arr.len() == 1 && arr[0].as_str() == Some("null")
                } else {
                    false
                }
            };
            let null_idx = one_of.iter().position(is_null_schema);
            if let Some(idx) = null_idx {
                let non_null = if idx == 0 { &one_of[1] } else { &one_of[0] };
                if let Some(non_null_obj) = non_null.as_object() {
                    let mut merged_obj = obj.clone();
                    merged_obj.remove("oneOf");
                    for (k, v) in non_null_obj {
                        merged_obj.insert(k.clone(), v.clone());
                    }
                    let merged = serde_json::Value::Object(merged_obj);
                    return infer_graphql_type(&merged, false, context, name_hint);
                }
            }
        }
    }

    if obj.get("oneOf").is_some() || obj.get("anyOf").is_some() || obj.get("allOf").is_some() {
        return Ok(finalize(json_scalar(context)));
    }

    // 4. Type Mapping
    let mut schema_type: Option<String> = obj
        .get("type")
        .and_then(|v| v.as_str())
        .map(std::string::ToString::to_string);

    if let Some(type_array) = obj.get("type").and_then(|v| v.as_array()) {
        if type_array.len() > 1 {
            let non_null_types: Vec<&str> = type_array
                .iter()
                .filter_map(|v| v.as_str())
                .filter(|&t| t != "null")
                .collect();
            let has_null = type_array.iter().any(|v| v.as_str() == Some("null"));
            if has_null && non_null_types.len() == 1 {
                let mut collapsed_obj = obj.clone();
                collapsed_obj.insert(
                    "type".to_string(),
                    serde_json::Value::String(non_null_types[0].to_string()),
                );
                let collapsed_schema = serde_json::Value::Object(collapsed_obj);
                return infer_graphql_type(&collapsed_schema, false, context, name_hint);
            }
            return Ok(finalize(json_scalar(context)));
        }

        if let Some(first) = type_array.first().and_then(|v| v.as_str()) {
            schema_type = Some(first.to_string());
        }
    }

    let gql_type = match schema_type.as_deref() {
        Some("string") => "String".to_string(),
        Some("integer") => "Int".to_string(),
        Some("number") => "Float".to_string(),
        Some("boolean") => "Boolean".to_string(),
        Some("null") => json_scalar(context),
        Some("array") => {
            if let Some(items) = obj.get("items") {
                // Fix 6: Check for x-graphql-field-list-item-non-null
                let list_item_non_null = obj
                    .get("x-graphql-field-list-item-non-null")
                    .and_then(serde_json::Value::as_bool);

                // Check for nullableItems override (legacy support)
                let items_nullable = x_graphql
                    .and_then(|x| x.get("nullableItems").and_then(serde_json::Value::as_bool));

                let item_is_required = if let Some(non_null) = list_item_non_null {
                    non_null
                } else if let Some(nullable) = items_nullable {
                    !nullable
                } else {
                    false
                };

                let item_type = infer_graphql_type(items, item_is_required, context, name_hint)?;
                format!("[{item_type}]")
            } else {
                json_scalar(context)
            }
        }
        Some("object") => {
            if let Some(name) = x_graphql
                .and_then(|x| x.get("typeName"))
                .or_else(|| obj.get("x-graphql-type-name"))
                .and_then(|v| v.as_str())
            {
                let name_str = name.to_string();

                if !context.generated_types.contains(&name_str) {
                    convert_type_definition(schema, &name_str, context)?;
                }

                name_str
            } else if let Some(hint) = name_hint {
                // Generate inline type
                let raw_name = sanitize_type_name(hint, context.options.naming_convention);
                let mut unique_name = raw_name.clone();
                let mut idx = 1;

                while context.type_names.values().any(|v| v == &unique_name)
                    || context.generated_types.contains(&unique_name)
                {
                    unique_name = format!("{raw_name}{idx}");
                    idx += 1;
                }

                // Eagerly materialize inline object types so they appear before
                // the parent type, matching the Node converter's depth-first order.
                if !context.generated_types.contains(&unique_name) {
                    convert_type_definition(schema, &unique_name, context)?;
                }

                unique_name
            } else {
                json_scalar(context)
            }
        }
        _ => "String".to_string(),
    };

    Ok(finalize(gql_type))
}

/// The GraphQL type an argument declares through the `type` shorthand, if any.
///
/// Each entry of the object form of `x-graphql-arguments` is a JSON Schema, so
/// its `type` is usually the JSON Schema keyword (`"integer"`, `"string"`, ...)
/// and the GraphQL type is then inferred. A `type` that is not a JSON Schema
/// keyword can only be meant as the GraphQL type itself (`"Int"`,
/// `"[String!]"`, `"Filter"`); it is the only way to name a custom scalar or
/// input type without `x-graphql-type`.
///
/// An explicit type extension always wins: none is returned when one is present,
/// leaving it to [`infer_graphql_type`], which applies it.
fn declared_argument_type(arg_schema: &JsonValue) -> Option<&str> {
    let obj = arg_schema.as_object()?;
    let declared = obj.get("type")?.as_str()?;
    let is_json_schema_type = matches!(
        declared,
        "string" | "integer" | "number" | "boolean" | "object" | "array" | "null"
    );
    let has_explicit_type = obj.contains_key("x-graphql-field-type")
        || obj.contains_key("x-graphql-type")
        || obj.contains_key("x-graphql");
    (!is_json_schema_type && !has_explicit_type).then_some(declared)
}

fn format_field_arguments(args: &JsonValue, context: &mut ConversionContext) -> Result<String> {
    let mut output = String::new();
    output.push('(');

    let mut first = true;

    if let Some(args_obj) = args.as_object() {
        if args_obj.is_empty() {
            return Ok(String::new());
        }
        // Object format: {"limit": {"type": "integer", "default": 10 }}
        for (arg_name, arg_schema) in args_obj {
            if !first {
                output.push_str(", ");
            }
            first = false;

            output.push_str(arg_name);
            output.push_str(": ");

            let arg_type = match declared_argument_type(arg_schema) {
                Some(declared) => declared.to_string(),
                None => infer_graphql_type(arg_schema, false, context, Some(arg_name))?,
            };
            output.push_str(&arg_type);

            if let Some(default) = arg_schema.get("default") {
                output.push_str(" = ");
                output.push_str(&format_graphql_value(default));
            }
        }
    } else if let Some(args_array) = args.as_array() {
        // Legacy array format
        for arg in args_array {
            if let Some(arg_obj) = arg.as_object() {
                let name = arg_obj
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("arg");
                if !first {
                    output.push_str(", ");
                }
                first = false;
                output.push_str(name);
                output.push_str(": ");

                let type_str = arg_obj
                    .get("type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("String");
                output.push_str(type_str);

                if let Some(default) = arg_obj.get("default") {
                    output.push_str(" = ");
                    output.push_str(&format_graphql_value(default));
                }
            }
        }
    }

    if first {
        return Ok(String::new());
    }

    output.push(')');
    Ok(output)
}

/// Serialize a runtime value as a GraphQL literal.
///
/// JSON's own string/number rendering is *not* a valid GraphQL value
/// serializer:
///
/// * object keys are quoted (`{"ttl":60}`), but GraphQL input-object fields
///   must be unquoted Names (`{ttl: 60}`);
/// * strings are not escaped for the GraphQL grammar in every code path;
/// * numbers can be emitted in exponential form (`1e+21`), which the GraphQL
///   lexer rejects.
///
/// This helper is the single serializer used by every site that embeds a
/// runtime value into SDL — directive arguments, field argument defaults and
/// operation argument defaults — so that the emitted SDL always parses.
///
/// * strings are escaped for the GraphQL string grammar (`\\`, `\"`, `\n`,
///   `\r`, `\t`, `\b`, `\f` and remaining control characters as `\uXXXX`);
/// * JSON integers become `Int` literals, JSON floats are rendered like
///   JavaScript's `String(number)` (`1.0` → `1`, `1.5` → `1.5`) and no
///   number is ever written in exponential notation;
/// * booleans and `null` use their GraphQL spellings;
/// * arrays become `[a, b]`;
/// * objects become `{key: value}` with unquoted Name keys.
///
/// Mirrors the Node converter's `formatGraphQLValue` helper in
/// `converters/node/src/graphql-literal.ts`.
pub fn format_graphql_value(value: &JsonValue) -> String {
    match value {
        JsonValue::String(s) => format_graphql_string(s),
        JsonValue::Number(n) => format_graphql_number(n),
        JsonValue::Bool(b) => b.to_string(),
        JsonValue::Null => "null".to_string(),
        JsonValue::Array(arr) => {
            let formatted: Vec<String> = arr.iter().map(format_graphql_value).collect();
            format!("[{}]", formatted.join(", "))
        }
        JsonValue::Object(map) => {
            if map.is_empty() {
                return "{}".to_string();
            }
            let mut used_names: HashSet<String> = HashSet::new();
            let mut parts: Vec<String> = Vec::new();
            for (key, entry_value) in map {
                let name = to_graphql_name(key, &mut used_names);
                parts.push(format!("{}: {}", name, format_graphql_value(entry_value)));
            }
            format!("{{{}}}", parts.join(", "))
        }
    }
}

/// Serialize a runtime value for use as a GraphQL argument default.
///
/// `None` yields `None` so callers can distinguish "no default" from a
/// default of `null`.
pub fn format_graphql_default(value: Option<&JsonValue>) -> Option<String> {
    value.map(format_graphql_value)
}

/// Escape a string for the GraphQL string grammar and wrap it in quotes.
fn format_graphql_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for c in value.chars() {
        match c {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            '\u{8}' => output.push_str("\\b"),
            '\u{c}' => output.push_str("\\f"),
            // The GraphQL grammar only allows raw tab and code points >= U+0020
            // inside a string; everything else is escaped.
            c if (c as u32) < 0x20 => output.push_str(&format!("\\u{:04x}", c as u32)),
            c => output.push(c),
        }
    }
    output.push('"');
    output
}

/// Serialize a number as a GraphQL `Int` or `Float` literal.
///
/// JSON integers become `Int` literals. JSON floats are rendered like
/// JavaScript's `String(number)`: an integral float loses its fractional part
/// (`1.0` → `1`) and no value is ever written in exponential notation
/// (`1e21` → `1000000000000000000000`), because the GraphQL lexer rejects an
/// exponent that carries an explicit `+` sign.
///
/// Mirrors the Node converter's `formatNumber`
/// (`converters/node/src/graphql-literal.ts`).
fn format_graphql_number(value: &serde_json::Number) -> String {
    if let Some(i) = value.as_i64() {
        return i.to_string();
    }
    if let Some(u) = value.as_u64() {
        return u.to_string();
    }
    match value.as_f64() {
        Some(float) if float.is_finite() => {
            let rendered = float.to_string();
            // `String(-0)` is `"0"` in JavaScript, and `-0` is not a useful
            // GraphQL literal either.
            if rendered == "-0" {
                "0".to_string()
            } else {
                rendered
            }
        }
        _ => value.to_string(),
    }
}

/// Render a number in its shortest form, dropping a trailing `.0`.
///
/// Used to derive enum member names, where `1` and `1.0` must produce the
/// same identifier.
///
/// Rust's `Display` for `f64` never uses the exponential notation and never
/// keeps a trailing `.0`, so `1.0` renders as `1` and `1e21` renders as
/// `1000000000000000000000` — the same way JavaScript's `String(number)`
/// renders them (except for values `>= 1e21`, where JavaScript switches to
/// exponential notation).
fn render_json_number_compact(value: &serde_json::Number) -> String {
    if let Some(i) = value.as_i64() {
        return i.to_string();
    }
    if let Some(u) = value.as_u64() {
        return u.to_string();
    }
    match value.as_f64() {
        Some(float) if float.is_finite() => {
            let rendered = float.to_string();
            // `String(-0)` is `"0"` in JavaScript.
            if rendered == "-0" {
                "0".to_string()
            } else {
                rendered
            }
        }
        _ => value.to_string(),
    }
}

/// Coerce an arbitrary object key into a valid GraphQL `Name`.
///
/// GraphQL input-object fields are `Name : Value` — there is no quoted-key
/// form — so a key that is not a legal Name has to be rewritten rather than
/// quoted. Collisions introduced by the rewrite are disambiguated with a
/// numeric suffix so the emitted object stays unambiguous.
fn to_graphql_name(key: &str, used: &mut HashSet<String>) -> String {
    let mut name = sanitize_graphql_name_chars(key);
    if !name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
        name = format!("_{name}");
    }
    if !used.contains(&name) {
        used.insert(name.clone());
        return name;
    }
    let mut index = 1;
    while used.contains(&format!("{name}_{index}")) {
        index += 1;
    }
    let unique = format!("{name}_{index}");
    used.insert(unique.clone());
    unique
}

fn format_directives(directives: &JsonValue) -> Result<String> {
    let dir_array = match directives.as_array() {
        Some(arr) => arr,
        None => return Ok(String::new()),
    };

    let mut output = String::new();

    for directive in dir_array {
        let dir_obj = directive.as_object().ok_or_else(|| {
            ConversionError::InvalidDirective("directive must be an object".to_string())
        })?;

        let dir_name = dir_obj
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| {
                ConversionError::InvalidDirective("directive must have a name".to_string())
            })?;

        output.push_str(&format!(" @{dir_name}"));

        if let Some(args) = dir_obj.get("arguments").and_then(|v| v.as_object()) {
            if !args.is_empty() {
                output.push('(');
                let mut first = true;
                for (key, value) in args {
                    if !first {
                        output.push_str(", ");
                    }
                    first = false;
                    output.push_str(&format!("{}: {}", key, format_graphql_value(value)));
                }
                output.push(')');
            }
        }
    }

    Ok(output)
}

fn format_description(description: &str, options: &crate::types::ConversionOptions) -> String {
    // Use block-style (triple-quoted) format if description exceeds threshold or contains newlines
    let should_block =
        description.contains('\n') || description.len() >= options.description_block_threshold;

    if should_block {
        // Format as block string without extra newlines: """description"""
        // The calling context will add newlines as needed
        //
        // A GraphQL block string defines exactly one escape sequence (`\"""`)
        // and treats every other backslash as a literal, so backslashes must
        // NOT be doubled here — doing so changes the value read back from the
        // SDL. Only a value ending in `"` or `\` needs special handling, since
        // it would otherwise merge with the closing delimiter and leave the
        // string unterminated; those use the multi-line form.
        let mut escaped = description.replace("\"\"\"", "\\\"\"\"");
        if escaped.ends_with('"') || escaped.ends_with('\\') {
            escaped = format!("\n{escaped}\n");
        }
        format!("\"\"\"{escaped}\"\"\"\n")
    } else {
        // Format as inline string without extra newlines: "description"
        // An inline string *does* treat `\` as an escape introducer, so
        // backslashes are escaped before the quotes. Without the first
        // replacement a description ending in a backslash emitted an
        // unterminated string.
        let mut escaped = description.replace('\\', "\\\\");
        escaped = escaped.replace('"', "\\\"");
        format!("\"{escaped}\"\n")
    }
}

fn is_excluded(name: &str, patterns: &[String]) -> bool {
    for pattern in patterns {
        if let Ok(re) = regex::Regex::new(pattern) {
            if re.is_match(name) {
                return true;
            }
        }
    }
    false
}

fn extract_type_name_from_ref(
    ref_path: &str,
    convention: NamingConvention,
    strategy: crate::types::RefNaming,
) -> Option<String> {
    let parts: Vec<&str> = ref_path.split('/').filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return None;
    }

    let mut raw = parts.last().copied().unwrap_or("ExternalType").to_string();
    match strategy {
        crate::types::RefNaming::Basename => {
            // keep last segment
        }
        crate::types::RefNaming::FileAndPath => {
            let take = if parts.len() >= 2 { 2 } else { parts.len() };
            raw = parts[parts.len().saturating_sub(take)..].join("_");
        }
        crate::types::RefNaming::Hash => {
            // FNV-1a 32-bit
            let mut h: u32 = 2_166_136_261;
            for b in ref_path.as_bytes() {
                h ^= *b as u32;
                h = h.wrapping_mul(16_777_619);
            }
            raw = format!("H{h:x}");
        }
    }

    // strip common suffix
    raw = raw.replace(".schema.json", "");

    let looks_like_pascal_graphql_name = raw
        .chars()
        .next()
        .map(|c| c.is_ascii_uppercase())
        .unwrap_or(false)
        && raw.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !raw.contains('_');

    if looks_like_pascal_graphql_name {
        return Some(sanitize_type_name(&raw, NamingConvention::Preserve));
    }

    Some(sanitize_type_name(&raw, convention))
}

pub fn normalize_federation_extensions(value: &mut JsonValue, warned: &mut bool) {
    match value {
        JsonValue::Object(map) => {
            if let Some(JsonValue::Object(nested)) = map.remove("x-graphql-federation") {
                if !*warned {
                    eprintln!(
                        "The nested `x-graphql-federation` object format is deprecated and will be removed in v2.0. \
                         Please migrate to the flat `x-graphql-federation-*` format. \
                         See: https://github.com/json-schema-x-graphql/json-schema-x-graphql/blob/main/docs/adr/0013-federation-extension-format-recommendation.md"
                    );
                    *warned = true;
                }

                if let Some(keys) = nested.get("keys") {
                    if let Some(arr) = keys.as_array() {
                        let normalized_keys: Vec<JsonValue> = arr
                            .iter()
                            .map(|k| match k {
                                JsonValue::String(_) => k.clone(),
                                JsonValue::Object(key_obj) => {
                                    if let Some(fields) = key_obj.get("fields") {
                                        if let Some(resolvable) = key_obj.get("resolvable") {
                                            serde_json::json!({
                                                "fields": fields.clone(),
                                                "resolvable": resolvable.clone()
                                            })
                                        } else {
                                            fields.clone()
                                        }
                                    } else {
                                        k.clone()
                                    }
                                }
                                _ => k.clone(),
                            })
                            .collect();
                        map.insert(
                            "x-graphql-federation-keys".to_string(),
                            JsonValue::Array(normalized_keys),
                        );
                    } else if keys.is_string() {
                        map.insert("x-graphql-federation-keys".to_string(), keys.clone());
                    }
                }

                if let Some(external) = nested.get("external") {
                    map.insert(
                        "x-graphql-federation-external".to_string(),
                        external.clone(),
                    );
                }
                if let Some(provides) = nested.get("provides") {
                    map.insert(
                        "x-graphql-federation-provides".to_string(),
                        provides.clone(),
                    );
                }
                if let Some(requires) = nested.get("requires") {
                    map.insert(
                        "x-graphql-federation-requires".to_string(),
                        requires.clone(),
                    );
                }
                if let Some(shareable) = nested.get("shareable") {
                    map.insert(
                        "x-graphql-federation-shareable".to_string(),
                        shareable.clone(),
                    );
                }
                if let Some(inaccessible) = nested.get("inaccessible") {
                    map.insert(
                        "x-graphql-federation-inaccessible".to_string(),
                        inaccessible.clone(),
                    );
                }
                if let Some(authenticated) = nested.get("authenticated") {
                    map.insert(
                        "x-graphql-federation-authenticated".to_string(),
                        authenticated.clone(),
                    );
                }
                if let Some(interface_object) = nested
                    .get("interfaceObject")
                    .or_else(|| nested.get("interface-object"))
                {
                    map.insert(
                        "x-graphql-federation-interface-object".to_string(),
                        interface_object.clone(),
                    );
                }
                if let Some(requires_scopes) = nested
                    .get("requiresScopes")
                    .or_else(|| nested.get("requires-scopes"))
                {
                    map.insert(
                        "x-graphql-federation-requires-scopes".to_string(),
                        requires_scopes.clone(),
                    );
                }
                if let Some(policy) = nested.get("policy") {
                    map.insert("x-graphql-federation-policy".to_string(), policy.clone());
                }
                if let Some(tags) = nested.get("tags") {
                    map.insert("x-graphql-federation-tags".to_string(), tags.clone());
                }
                if let Some(JsonValue::Object(override_obj)) = nested.get("override") {
                    if let Some(from) = override_obj.get("from") {
                        map.insert(
                            "x-graphql-federation-override-from".to_string(),
                            from.clone(),
                        );
                    }
                }
                if let Some(extends) = nested.get("extends") {
                    map.insert("x-graphql-federation-extends".to_string(), extends.clone());
                }
            }

            // Recurse into children
            for (key, val) in map.iter_mut() {
                if key == "$defs"
                    || key == "definitions"
                    || key == "properties"
                    || key == "allOf"
                    || key == "anyOf"
                    || key == "oneOf"
                    || key == "items"
                    || ((val.is_object() || val.is_array())
                        && key != "enum"
                        && key != "required"
                        && !key.starts_with("x-graphql-federation"))
                {
                    normalize_federation_extensions(val, warned);
                }
            }
        }
        JsonValue::Array(arr) => {
            for val in arr {
                normalize_federation_extensions(val, warned);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_infer_graphql_type() {
        let options = ConversionOptions::default();
        let root_schema = json!({});
        let mut context = ConversionContext::with_root(&options, &root_schema);

        let schema = json!({"type": "string"});
        assert_eq!(
            infer_graphql_type(&schema, false, &mut context, None).unwrap(),
            "String"
        );
        assert_eq!(
            infer_graphql_type(&schema, true, &mut context, None).unwrap(),
            "String!"
        );

        let schema_uuid = json!({"type": "string", "format": "uuid"});
        assert_eq!(
            infer_graphql_type(&schema_uuid, false, &mut context, None).unwrap(),
            "ID"
        );

        let schema_override = json!({"type": "string", "x-graphql-type": "MyScalar"});
        assert_eq!(
            infer_graphql_type(&schema_override, false, &mut context, None).unwrap(),
            "MyScalar"
        );
        // Test double-bang prevention
        assert_eq!(
            infer_graphql_type(&schema_override, true, &mut context, None).unwrap(),
            "MyScalar!"
        );
        let schema_override_bang = json!({"type": "string", "x-graphql-type": "MyScalar!"});
        assert_eq!(
            infer_graphql_type(&schema_override_bang, true, &mut context, None).unwrap(),
            "MyScalar!"
        );
    }

    #[test]
    fn test_convert_simple_type() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "title": "User",
            "type": "object",
            "properties": {
                "id": { "type": "string", "format": "uuid" },
                "name": { "type": "string" }
            },
            "required": ["id"]
        });

        let result = convert(&schema, &options);
        assert!(result.is_ok());
        let graphql = result.unwrap();
        assert!(graphql.contains("type User"));
        assert!(graphql.contains("id: ID!"));
        assert!(graphql.contains("name: String"));
    }

    #[test]
    fn test_convert_union_from_oneof() {
        let options = ConversionOptions::default();
        let schema = json!({
            "title": "SearchResult",
            "oneOf": [
                { "$ref": "#/$defs/User" },
                { "$ref": "#/$defs/Post" }
            ],
            "$defs": {
                "User": { "title": "User", "type": "object" },
                "Post": { "title": "Post", "type": "object" }
            }
        });
        let result = convert(&schema, &options).unwrap();
        assert!(
            result
                .to_lowercase()
                .contains("union searchresult = user | post"),
            "SDL: {result}"
        );
    }

    #[test]
    fn test_nested_ref_uses_explicit_name() {
        let options = ConversionOptions::default();
        let schema = json!({
            "title": "Root",
            "type": "object",
            "x-graphql-type-name": "Root",
            "properties": {
                "deep": { "$ref": "#/$defs/Structure/properties/data" }
            },
            "$defs": {
                "Structure": {
                    "type": "object",
                    "properties": {
                        "data": {
                            "type": "object",
                            "properties": {
                                "value": { "type": "integer" }
                            },
                            "x-graphql-type-name": "DeepData"
                        }
                    }
                }
            }
        });

        let mut context = ConversionContext::with_root(&options, &schema);
        let deep_schema = schema
            .get("properties")
            .and_then(|props| props.get("deep"))
            .expect("deep property");
        let field_type = infer_graphql_type(deep_schema, false, &mut context, None).unwrap();
        assert_eq!(field_type, "DeepData");
    }

    #[test]
    #[allow(clippy::field_reassign_with_default)]
    fn test_infer_ids_option() {
        let mut options = ConversionOptions::default();
        options.infer_ids = true;

        let schema = json!({
            "title": "User",
            "type": "object",
            "properties": {
                "id": { "type": "string" },
                "_id": { "type": "string" },
                "other_id": { "type": "string" },
                "name": { "type": "string" }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("id: ID"));
        assert!(result.contains("Id: ID"));
        // With infer_ids enabled we use COMMON_PATTERNS: fields ending with "id" are promoted
        assert!(result.contains("otherId: ID"));
        assert!(result.contains("name: String"));
    }

    #[test]
    #[allow(clippy::field_reassign_with_default)]
    fn test_all_strings_id_strategy() {
        let mut options = ConversionOptions::default();
        options.id_strategy = crate::types::IdInferenceStrategy::AllStrings;

        let schema = json!({
            "title": "Document",
            "type": "object",
            "properties": {
                "email": { "type": "string" },
                "count": { "type": "integer" }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("email: ID"));
        assert!(result.contains("count: Int"));
    }

    #[test]
    fn test_circular_reference_self_referencing() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "Node": {
                    "type": "object",
                    "x-graphql-type-name": "Node",
                    "properties": {
                        "id": { "type": "string" },
                        "value": { "type": "string" },
                        "next": { "$ref": "#/$defs/Node" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type Node"));
        assert!(result.contains("next: Node"));
    }

    #[test]
    fn test_circular_reference_mutual() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "Person": {
                    "type": "object",
                    "x-graphql-type-name": "Person",
                    "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" },
                        "company": { "$ref": "#/$defs/Company" }
                    }
                },
                "Company": {
                    "type": "object",
                    "x-graphql-type-name": "Company",
                    "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" },
                        "employees": {
                            "type": "array",
                            "items": { "$ref": "#/$defs/Person" }
                        }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type Person"));
        assert!(result.contains("type Company"));
        assert!(result.contains("company: Company"));
        assert!(result.contains("employees: [Person]"));
    }

    #[test]
    fn test_circular_reference_tree_structure() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "Tree": {
                    "type": "object",
                    "x-graphql-type-name": "Tree",
                    "properties": {
                        "value": { "type": "string" },
                        "children": {
                            "type": "array",
                            "items": { "$ref": "#/$defs/Tree" }
                        }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type Tree"));
        assert!(result.contains("children: [Tree]"));
    }

    #[test]
    fn test_type_filtering_excludes_query_mutation() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "Query": {
                    "type": "object",
                    "x-graphql-type-name": "Query",
                    "properties": {
                        "hello": { "type": "string" }
                    }
                },
                "Mutation": {
                    "type": "object",
                    "x-graphql-type-name": "Mutation",
                    "properties": {
                        "updateUser": { "type": "string" }
                    }
                },
                "User": {
                    "type": "object",
                    "x-graphql-type-name": "User",
                    "properties": {
                        "id": { "type": "string" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(!result.contains("type Query"));
        assert!(!result.contains("type Mutation"));
        assert!(result.contains("type User"));
    }

    #[test]
    #[allow(clippy::field_reassign_with_default)]
    fn test_type_filtering_includes_operational_when_configured() {
        let mut options = ConversionOptions::default();
        options.include_operational_types = true;

        let schema = json!({
            "$defs": {
                "Query": {
                    "type": "object",
                    "x-graphql-type-name": "Query",
                    "properties": {
                        "hello": { "type": "string" }
                    }
                },
                "User": {
                    "type": "object",
                    "x-graphql-type-name": "User",
                    "properties": {
                        "id": { "type": "string" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type Query"));
        assert!(result.contains("type User"));
    }

    #[test]
    fn test_type_filtering_excludes_filter_suffix() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "x-graphql-type-name": "User",
                    "properties": {
                        "id": { "type": "string" }
                    }
                },
                "UserFilter": {
                    "type": "object",
                    "x-graphql-type-name": "UserFilter",
                    "properties": {
                        "name": { "type": "string" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type User"));
        assert!(!result.contains("type UserFilter"));
    }

    #[test]
    fn test_type_filtering_excludes_connection_suffix() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "x-graphql-type-name": "User",
                    "properties": {
                        "id": { "type": "string" }
                    }
                },
                "UserConnection": {
                    "type": "object",
                    "x-graphql-type-name": "UserConnection",
                    "properties": {
                        "edges": { "type": "array" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type User"));
        assert!(!result.contains("type UserConnection"));
    }

    #[test]
    fn test_type_filtering_excludes_payload_suffix() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "x-graphql-type-name": "User",
                    "properties": {
                        "id": { "type": "string" }
                    }
                },
                "CreateUserPayload": {
                    "type": "object",
                    "x-graphql-type-name": "CreateUserPayload",
                    "properties": {
                        "user": { "$ref": "#/$defs/User" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type User"));
        assert!(!result.contains("type CreateUserPayload"));
    }

    #[test]
    fn test_case_conversion_utilities() {
        assert_eq!(camel_to_snake("camelCase"), "camel_case");
        assert_eq!(camel_to_snake("PascalCase"), "pascal_case");
        assert_eq!(camel_to_snake("HTTPResponse"), "http_response");
        assert_eq!(snake_to_camel("snake_case"), "snakeCase");
        assert_eq!(snake_to_camel("http_response"), "httpResponse");
    }

    #[test]
    fn test_defs_extraction_all_types() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "x-graphql-type-name": "User",
                    "properties": {
                        "id": { "type": "string" }
                    }
                },
                "Post": {
                    "type": "object",
                    "x-graphql-type-name": "Post",
                    "properties": {
                        "title": { "type": "string" }
                    }
                },
                "Comment": {
                    "type": "object",
                    "x-graphql-type-name": "Comment",
                    "properties": {
                        "text": { "type": "string" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type User"));
        assert!(result.contains("type Post"));
        assert!(result.contains("type Comment"));
    }

    #[test]
    fn test_defs_with_references() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "Author": {
                    "type": "object",
                    "x-graphql-type-name": "Author",
                    "properties": {
                        "id": { "type": "string" },
                        "name": { "type": "string" }
                    }
                },
                "Book": {
                    "type": "object",
                    "x-graphql-type-name": "Book",
                    "properties": {
                        "id": { "type": "string" },
                        "title": { "type": "string" },
                        "author": { "$ref": "#/$defs/Author" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type Author"));
        assert!(result.contains("type Book"));
        assert!(result.contains("author: Author"));
    }

    #[test]
    fn test_defs_respects_filtering() {
        let options = ConversionOptions::default();
        let schema = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "x-graphql-type-name": "User",
                    "properties": {
                        "id": { "type": "string" }
                    }
                },
                "UserFilter": {
                    "type": "object",
                    "x-graphql-type-name": "UserFilter",
                    "properties": {
                        "name": { "type": "string" }
                    }
                },
                "Query": {
                    "type": "object",
                    "x-graphql-type-name": "Query",
                    "properties": {
                        "user": { "$ref": "#/$defs/User" }
                    }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("type User"));
        assert!(!result.contains("type UserFilter"));
        assert!(!result.contains("type Query"));
    }

    #[test]
    fn test_normalize_federation_extensions() {
        let mut schema = json!({
            "type": "object",
            "x-graphql-type-name": "User",
            "x-graphql-federation": {
                "keys": [{ "fields": "id" }],
                "shareable": true,
                "extends": true
            },
            "properties": {
                "id": { "type": "string" }
            }
        });

        let mut warned = false;
        normalize_federation_extensions(&mut schema, &mut warned);
        assert!(warned);

        assert_eq!(
            schema.get("x-graphql-federation-keys").unwrap(),
            &json!(["id"])
        );
        assert_eq!(
            schema.get("x-graphql-federation-shareable").unwrap(),
            &json!(true)
        );
        assert_eq!(
            schema.get("x-graphql-federation-extends").unwrap(),
            &json!(true)
        );
        assert!(schema.get("x-graphql-federation").is_none());

        // Test with conversion
        let options = ConversionOptions::default();
        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("@key(fields: \"id\")"));
        assert!(result.contains("@shareable"));
        assert!(result.contains("extend type User"));
    }

    #[test]
    fn test_viaduct_directives() {
        let options = ConversionOptions::default();
        let schema = json!({
            "type": "object",
            "x-graphql-type-name": "User",
            "x-graphql-viaduct-backing-data": { "type": "com.example.User" },
            "properties": {
                "id": {
                    "type": "string",
                    "x-graphql-viaduct-resolver": { "isBatching": true }
                },
                "email": {
                    "type": "string",
                    "x-graphql-viaduct-resolver": true,
                    "x-graphql-viaduct-id-of": { "type": "Email" }
                }
            }
        });

        let result = convert(&schema, &options).unwrap();
        assert!(result.contains("@backingData(type: \"com.example.User\")"));
        assert!(result.contains("id: String @resolver(isBatching: true)"));
        assert!(result.contains("@resolver"));
        assert!(result.contains("@idOf(type: \"Email\")"));
    }
}

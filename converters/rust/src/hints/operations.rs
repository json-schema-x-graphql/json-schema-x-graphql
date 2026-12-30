//! GraphQL operation type generation from x-graphql-operations extension.
//!
//! Parses the `x-graphql-operations` top-level schema extension and
//! generates `type Query`, `type Mutation`, and `type Subscription`
//! blocks in the output SDL.

use crate::json_to_graphql::format_graphql_value;
use regex::Regex;
use serde_json::Value as JsonValue;
use std::sync::OnceLock;

/// Configuration for a single operation argument.
#[derive(Debug, Clone)]
pub struct OperationArgument {
    pub name: String,
    pub graphql_type: String,
    pub description: Option<String>,
    pub default_value: Option<String>,
}

/// Configuration for a single operation field (query/mutation/subscription).
#[derive(Debug, Clone)]
pub struct OperationField {
    pub name: String,
    pub graphql_type: String,
    pub description: Option<String>,
    pub arguments: Vec<OperationArgument>,
    pub deprecated: Option<String>, // deprecation reason
    /// Declarative `x-rest-binding` metadata, retained verbatim for
    /// compile-time extraction. Never affects generated SDL.
    pub rest_binding: Option<JsonValue>,
}

/// Container for all operation types.
#[derive(Debug, Clone, Default)]
pub struct OperationsConfig {
    pub queries: Vec<OperationField>,
    pub mutations: Vec<OperationField>,
    pub subscriptions: Vec<OperationField>,
}

/// Parse `x-graphql-operations` from the schema root.
///
/// Supports both formats:
/// ```json
/// {
///   "x-graphql-operations": {
///     "queries": {
///       "users": { "type": "[User!]!", "description": "..." }
///     }
///   }
/// }
/// ```
#[must_use]
pub fn parse_operations(schema: &JsonValue) -> OperationsConfig {
    let Some(obj) = schema.as_object() else {
        return OperationsConfig::default();
    };

    let Some(ops) = obj.get("x-graphql-operations").and_then(|v| v.as_object()) else {
        return OperationsConfig::default();
    };

    OperationsConfig {
        queries: parse_operation_group(ops.get("queries")),
        mutations: parse_operation_group(ops.get("mutations")),
        subscriptions: parse_operation_group(ops.get("subscriptions")),
    }
}

fn parse_operation_group(group: Option<&JsonValue>) -> Vec<OperationField> {
    let Some(fields_map) = group.and_then(|v| v.as_object()) else {
        return vec![];
    };

    fields_map
        .iter()
        .filter_map(|(name, field_value)| {
            let field_config = field_value.as_object()?;
            let graphql_type = field_config
                .get("type")
                .and_then(|v| v.as_str())
                .map_or_else(|| "String".to_string(), str::to_string);
            let description = field_config
                .get("description")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            // `deprecated: true` means "deprecated without a reason", a
            // string is used as the reason.
            let deprecated = match field_config.get("deprecated") {
                Some(JsonValue::String(reason)) => Some(reason.clone()),
                Some(JsonValue::Bool(true)) => Some(String::new()),
                _ => None,
            };

            let arguments = parse_arguments(
                field_config
                    .get("args")
                    .or_else(|| field_config.get("arguments")),
            );

            // Retain `x-rest-binding` verbatim (object only, mirroring the
            // Node engine) so compile-time extraction can consume it; it
            // never affects generated SDL.
            let rest_binding = field_config
                .get("x-rest-binding")
                .filter(|v| v.is_object())
                .cloned();

            Some(OperationField {
                name: name.clone(),
                graphql_type,
                description,
                arguments,
                deprecated,
                rest_binding,
            })
        })
        .collect()
}

fn parse_arguments(args_value: Option<&JsonValue>) -> Vec<OperationArgument> {
    let Some(args_map) = args_value.and_then(|v| v.as_object()) else {
        return vec![];
    };

    args_map
        .iter()
        .filter_map(|(name, arg_value)| {
            let arg_config = arg_value.as_object()?;
            let graphql_type = arg_config
                .get("type")
                .or_else(|| arg_config.get("x-graphql-type"))
                .and_then(|v| v.as_str())
                .map_or_else(|| "String".to_string(), str::to_string);
            let description = arg_config
                .get("description")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            // Defaults are embedded into the SDL, so they have to be
            // serialized with the GraphQL literal rules (unquoted
            // input-object keys, no exponential notation, escaped strings)
            // instead of the JSON representation.
            let default_value = arg_config.get("default").map(format_graphql_value);

            Some(OperationArgument {
                name: name.clone(),
                graphql_type,
                description,
                default_value,
            })
        })
        .collect()
}

/// Format a description as a GraphQL block string or single-line string.
///
/// Block strings are used for every description so that the text is emitted
/// verbatim. Two GraphQL grammar rules have to be respected for the emitted
/// SDL to stay parseable:
///
/// - a block string may not contain a triple quote, and the only escape the
///   GraphQL grammar defines for block strings is `\"""`;
/// - a block string may not *end* with a double quote, because the closing
///   delimiter would merge with it (`"""x""""` is unterminated) — such
///   descriptions are emitted in the multi-line form instead.
///
/// The result carries no indentation: the caller prefixes the line, so the
/// block string always starts at the line it is written to.
///
/// Mirrors the Node engine's `formatDescription`
/// (`converters/node/src/hints/operations.ts`).
fn format_description(desc: &str) -> String {
    let trimmed = desc.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let escaped = trimmed.replace("\"\"\"", "\\\"\"\"");
    // Only `\"""` is an escape sequence in a block string, so backslashes are
    // deliberately not doubled. A value that contains a newline, or ends in
    // `"` or `\`, would otherwise collide with the closing delimiter and leave
    // the string unterminated, so those use the multi-line form.
    if escaped.contains('\n') || escaped.ends_with('"') || escaped.ends_with('\\') {
        format!("\"\"\"\n{escaped}\n\"\"\"")
    } else {
        format!("\"\"\"{escaped}\"\"\"")
    }
}

/// Detect whether `sdl` already contains an object type *definition* with the
/// given name.
///
/// The check is line-anchored, so a type whose name merely starts with the
/// same prefix (`type QueryFilter`) is not mistaken for `type Query`, and
/// block strings are stripped first, so that a type name mentioned inside a
/// description is not matched either.
///
/// Type *extensions* (`extend type Query`) deliberately do not count as a
/// definition: an extension does not define the type, so the base type is
/// still required. A document may hold both `type Query` and
/// `extend type Query` — GraphQL merges the fields of the extension into
/// the base type — so emitting a fresh `type Query` next to an existing
/// extension is valid.
///
/// Mirrors the Node engine's `hasTypeDefinition`
/// (`converters/node/src/hints/operations.ts`), which tests the same
/// `^\s*type\s+<Name>\b` pattern over the description-stripped SDL.
fn has_type_definition(sdl: &str, type_name: &str) -> bool {
    static TYPE_DEFINITION: OnceLock<Regex> = OnceLock::new();
    let regex = TYPE_DEFINITION.get_or_init(|| {
        Regex::new(r"(?m)^\s*type\s+([_A-Za-z][_0-9A-Za-z]*)")
            .expect("type definition pattern is valid")
    });

    regex
        .captures_iter(&strip_block_strings(sdl))
        .any(|caps| caps.get(1).is_some_and(|name| name.as_str() == type_name))
}

/// Replace every block string with an empty string so that its content
/// cannot be mistaken for SDL.
fn strip_block_strings(sdl: &str) -> String {
    let mut result = String::with_capacity(sdl.len());
    let mut rest = sdl;
    while let Some(start) = rest.find("\"\"\"") {
        result.push_str(&rest[..start]);
        let after = &rest[start + 3..];
        match after.find("\"\"\"") {
            Some(end) => {
                result.push_str("\"\"");
                rest = &after[end + 3..];
            }
            None => {
                // Unterminated block string: keep the remainder as it is.
                result.push_str(&rest[start..]);
                return result;
            }
        }
    }
    result.push_str(rest);
    result
}

/// Generate SDL for an operation type (Query, Mutation, or Subscription).
///
/// Returns `None` when there are no fields to generate or when the type is
/// already defined in `existing_sdl` — an operation type that is part of the
/// document must not be emitted a second time.
#[must_use]
pub fn generate_operation_type(
    type_name: &str,
    fields: &[OperationField],
    existing_sdl: &str,
) -> Option<String> {
    if fields.is_empty() {
        return None;
    }

    if has_type_definition(existing_sdl, type_name) {
        return None;
    }

    let mut lines: Vec<String> = vec![];
    lines.push(format!("type {type_name} {{"));

    for field in fields {
        // Description
        if let Some(ref desc) = field.description {
            let formatted = format_description(desc);
            if !formatted.is_empty() {
                lines.push(format!("  {formatted}"));
            }
        }

        // Build arguments
        let args_str = if field.arguments.is_empty() {
            String::new()
        } else if field.arguments.iter().any(|a| a.description.is_some()) {
            let mut arg_lines = Vec::new();
            for arg in &field.arguments {
                if let Some(ref desc) = arg.description {
                    let formatted = format_description(desc);
                    if !formatted.is_empty() {
                        arg_lines.push(format!("    {formatted}"));
                    }
                }
                let mut decl = format!("    {}: {}", arg.name, arg.graphql_type);
                if let Some(ref default) = arg.default_value {
                    decl.push_str(&format!(" = {default}"));
                }
                arg_lines.push(decl);
            }
            format!("(\n{}\n  )", arg_lines.join("\n"))
        } else {
            let arg_parts: Vec<String> = field
                .arguments
                .iter()
                .map(|arg| {
                    let mut arg_str = format!("{}: {}", arg.name, arg.graphql_type);
                    if let Some(ref default) = arg.default_value {
                        arg_str.push_str(&format!(" = {default}"));
                    }
                    arg_str
                })
                .collect();
            format!("({})", arg_parts.join(", "))
        };

        // Field declaration
        let mut field_line = format!("  {}{}: {}", field.name, args_str, field.graphql_type);

        // Deprecated directive
        if let Some(ref reason) = field.deprecated {
            if reason.is_empty() {
                field_line.push_str(" @deprecated");
            } else {
                // The reason is embedded in the SDL, so it is serialized with
                // the GraphQL string rules instead of raw interpolation.
                field_line.push_str(&format!(
                    " @deprecated(reason: {})",
                    format_graphql_value(&JsonValue::String(reason.clone()))
                ));
            }
        }

        lines.push(field_line);
    }

    lines.push("}".to_string());
    Some(lines.join("\n"))
}

/// Generate all operation type SDL blocks.
///
/// Only the *newly generated* blocks are returned — the existing SDL is never
/// echoed back, so the caller can append the result without duplicating the
/// document.
///
/// Every operation type is guarded independently: a `type Query` in the
/// existing SDL suppresses the `Query` block only, `Mutation` and
/// `Subscription` are still emitted when they are missing.
#[must_use]
pub fn generate_operations_sdl(config: &OperationsConfig, existing_sdl: &str) -> String {
    let mut blocks: Vec<String> = vec![];

    let query_sdl = generate_operation_type("Query", &config.queries, existing_sdl);
    let mutation_sdl = generate_operation_type("Mutation", &config.mutations, existing_sdl);
    let subscription_sdl =
        generate_operation_type("Subscription", &config.subscriptions, existing_sdl);

    if let Some(sdl) = query_sdl {
        blocks.push(sdl);
    }
    if let Some(sdl) = mutation_sdl {
        blocks.push(sdl);
    }
    if let Some(sdl) = subscription_sdl {
        blocks.push(sdl);
    }

    if blocks.is_empty() {
        return String::new();
    }

    blocks.push(String::new()); // trailing newline
    blocks.join("\n\n")
}

/// Append operation types to existing SDL.
///
/// Only the *newly generated* blocks are appended — the existing SDL is
/// never echoed back, so the document is not duplicated.
///
/// The blocks are joined with a blank line and the result is trimmed, which
/// mirrors the Node engine's `injectOperations`
/// (`converters/node/src/hints/operations.ts`).
#[must_use]
pub fn inject_operations(sdl: &str, config: &OperationsConfig) -> String {
    let ops_sdl = generate_operations_sdl(config, sdl);
    if ops_sdl.is_empty() {
        return sdl.to_string();
    }
    if sdl.trim().is_empty() {
        return ops_sdl.trim().to_string();
    }
    format!("{}\n\n{}", sdl.trim_end(), ops_sdl.trim())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_parse_operations() {
        let schema = json!({
            "x-graphql-operations": {
                "queries": {
                    "user": {
                        "type": "User",
                        "description": "Get a user by ID",
                        "args": {
                            "id": {
                                "type": "ID!",
                                "description": "User identifier"
                            }
                        }
                    }
                },
                "mutations": {
                    "createUser": {
                        "type": "User!",
                        "description": "Create a new user"
                    }
                }
            }
        });
        let config = parse_operations(&schema);
        assert_eq!(config.queries.len(), 1);
        assert_eq!(config.queries[0].name, "user");
        assert_eq!(config.queries[0].graphql_type, "User");
        assert_eq!(config.queries[0].arguments.len(), 1);
        assert_eq!(config.mutations.len(), 1);
        assert_eq!(config.subscriptions.len(), 0);
    }

    #[test]
    fn test_generate_operation_type() {
        let fields = vec![OperationField {
            name: "user".to_string(),
            graphql_type: "User".to_string(),
            description: Some("Get a user by ID".to_string()),
            arguments: vec![OperationArgument {
                name: "id".to_string(),
                graphql_type: "ID!".to_string(),
                description: Some("User identifier".to_string()),
                default_value: None,
            }],
            deprecated: None,
            rest_binding: None,
        }];
        let sdl = generate_operation_type("Query", &fields, "").unwrap();
        assert!(sdl.contains("type Query {"));
        assert!(sdl.contains("user("));
        assert!(sdl.contains("id: ID!"));
        assert!(sdl.contains("): User"));
        assert!(sdl.contains("Get a user by ID"));
    }

    #[test]
    fn test_rest_binding_is_retained_without_changing_sdl() {
        let binding = json!({
            "method": "GET",
            "path": "/search",
            "params": { "q": "{args.q}", "format": "json" },
            "responseMapping": { "latitude": "lat" },
            "timeoutMs": 5000,
            "maxResponseBytes": 1048576
        });
        let annotated = json!({
            "x-graphql-operations": {
                "queries": {
                    "search": {
                        "type": "[SearchResult!]!",
                        "args": { "q": { "type": "String!" } },
                        "x-rest-binding": binding
                    }
                }
            }
        });
        let unannotated = json!({
            "x-graphql-operations": {
                "queries": {
                    "search": {
                        "type": "[SearchResult!]!",
                        "args": { "q": { "type": "String!" } }
                    }
                }
            }
        });

        let parsed = parse_operations(&annotated);
        assert_eq!(parsed.queries.len(), 1);
        assert_eq!(parsed.queries[0].rest_binding.as_ref(), Some(&binding));
        assert_eq!(
            generate_operations_sdl(&parsed, ""),
            generate_operations_sdl(&parse_operations(&unannotated), ""),
            "x-rest-binding must not change generated SDL"
        );

        // A non-object binding is ignored, mirroring the Node engine.
        let mut malformed = annotated.clone();
        malformed["x-graphql-operations"]["queries"]["search"]["x-rest-binding"] =
            JsonValue::String("/search".to_string());
        assert_eq!(parse_operations(&malformed).queries[0].rest_binding, None);
    }

    #[test]
    fn test_generate_operations_sdl_empty_when_no_fields() {
        let config = OperationsConfig::default();
        let sdl = generate_operations_sdl(&config, "");
        assert!(sdl.is_empty());
    }

    #[test]
    fn test_generate_operations_sdl_skips_existing_operation_type() {
        let config = OperationsConfig {
            queries: vec![OperationField {
                name: "user".to_string(),
                graphql_type: "User".to_string(),
                description: None,
                arguments: vec![],
                deprecated: None,
                rest_binding: None,
            }],
            mutations: vec![],
            subscriptions: vec![],
        };

        let existing = "type Query {\n  user: User\n}";
        let sdl = generate_operations_sdl(&config, existing);
        assert!(sdl.is_empty());
    }

    #[test]
    fn test_has_type_definition_is_line_anchored() {
        assert!(has_type_definition("type Query {\n  id: ID!\n}", "Query"));
        assert!(has_type_definition("  type Query {", "Query"));
        assert!(!has_type_definition(
            "type QueryFilter {\n  id: ID!\n}",
            "Query"
        ));
        assert!(!has_type_definition("type Query_ {\n  id: ID!\n}", "Query"));
        assert!(!has_type_definition(
            "extend type Query {\n  id: ID!\n}",
            "Query"
        ));
        assert!(!has_type_definition("types Query {\n  id: ID!\n}", "Query"));
        assert!(!has_type_definition(
            "\"\"\"\ntype Query\n\"\"\"\n\ntype User {\n  id: ID!\n}",
            "Query"
        ));
    }

    #[test]
    fn test_format_graphql_value() {
        assert_eq!(format_graphql_value(&json!(null)), "null");
        assert_eq!(format_graphql_value(&json!(true)), "true");
        assert_eq!(format_graphql_value(&json!(10)), "10");
        assert_eq!(format_graphql_value(&json!(1.5)), "1.5");
        assert_eq!(format_graphql_value(&json!("a")), "\"a\"");
        assert_eq!(format_graphql_value(&json!(["a", "b"])), "[\"a\", \"b\"]");
        assert_eq!(
            format_graphql_value(&json!({"name": "a", "limit": 10})),
            "{name: \"a\", limit: 10}"
        );
        // Keys that are no valid GraphQL names are rewritten.
        assert_eq!(
            format_graphql_value(&json!({"not-a-name": 1})),
            "{not_a_name: 1}"
        );
        // Numbers are never emitted in exponential notation.
        assert!(!format_graphql_value(&json!(1e21)).contains('e'));
    }

    #[test]
    fn test_deprecated_reason_is_escaped() {
        let fields = vec![OperationField {
            name: "user".to_string(),
            graphql_type: "User".to_string(),
            description: None,
            arguments: vec![],
            deprecated: Some("use \"other\" instead".to_string()),
            rest_binding: None,
        }];
        let sdl = generate_operation_type("Query", &fields, "").unwrap();
        assert!(sdl.contains("@deprecated(reason: \"use \\\"other\\\" instead\")"));
    }
}

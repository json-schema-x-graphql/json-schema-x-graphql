//! Validation, coverage and directive-filter rules.
//!
//! Covers the behaviour that the Rust converter has to keep in parity with
//! the Node engine:
//!
//! - #306: coverage percentages must not lose precision;
//! - #308: the custom directive filter matches names case-insensitively,
//!   exactly like the Node engine;
//! - #309: URL validation rejects URLs without a host;
//! - #318: operation types that already exist in the SDL are not emitted a
//!   second time, and argument defaults are serialized as GraphQL literals.

use json_schema_x_graphql::analysis::coverage::{
    compute_coverage, compute_field_coverage_by_name, format_coverage_report, FieldMapping,
};
use json_schema_x_graphql::directive_filter::{filter_sdl_directives, should_include_directive};
use json_schema_x_graphql::hints::operations::{
    generate_operation_type, generate_operations_sdl, inject_operations, parse_operations,
    OperationField,
};
use json_schema_x_graphql::json_to_graphql::format_graphql_value;
use json_schema_x_graphql::validator::validate_url;
use json_schema_x_graphql::DirectiveFilterMode;
use serde_json::json;

// ---------------------------------------------------------------------------
// #309 — URL validation
// ---------------------------------------------------------------------------

#[test]
fn url_validation_requires_a_host() {
    // Valid URLs.
    assert!(validate_url("https://example.com").is_ok());
    assert!(validate_url("https://example.com/path?q=1").is_ok());
    assert!(validate_url("http://localhost:8080/path").is_ok());
    assert!(validate_url("https://example.com/path#fragment").is_ok());

    // A scheme without a host is not a URL.
    assert!(validate_url("http://").is_err());
    assert!(validate_url("https://").is_err());
    assert!(validate_url("http:///path").is_err());
    assert!(validate_url("https:///path?query=1").is_err());

    // Other invalid input.
    assert!(validate_url("not-a-url").is_err());
    assert!(validate_url("ftp://example.com").is_err());
    assert!(validate_url("").is_err());
}

// ---------------------------------------------------------------------------
// #308 — custom directive filter
// ---------------------------------------------------------------------------

#[test]
fn custom_directive_filter_matches_case_insensitively() {
    // The Node engine lower-cases both sides of the comparison
    // (`converters/node/src/directive-filter.ts`), so the Rust filter has to
    // behave the same way.
    let mode = DirectiveFilterMode::Custom(vec!["@key".to_string()]);
    assert!(!should_include_directive("@key", &mode));
    assert!(!should_include_directive("@Key", &mode));
    assert!(!should_include_directive("@KEY", &mode));
    assert!(!should_include_directive("key", &mode));
    assert!(should_include_directive("@shareable", &mode));

    let mode = DirectiveFilterMode::Custom(vec!["@Key".to_string()]);
    assert!(!should_include_directive("@key", &mode));
    assert!(should_include_directive("@shareable", &mode));
}

#[test]
fn custom_directive_filter_strips_directives_case_insensitively() {
    let sdl = "type User @key(fields: \"id\") @shareable {\n  id: ID!\n}";
    let filtered =
        filter_sdl_directives(sdl, &DirectiveFilterMode::Custom(vec!["@Key".to_string()]));
    assert!(!filtered.contains("@key"));
    assert!(filtered.contains("@shareable"));
}

// ---------------------------------------------------------------------------
// #306 — coverage percentages
// ---------------------------------------------------------------------------

#[test]
fn coverage_percentage_is_exact_for_regular_schemas() {
    let source = json!({
        "$defs": {
            "User": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "name": {"type": "string"},
                    "email": {"type": "string"},
                    "phone": {"type": "string"}
                }
            }
        }
    });
    let target = json!({
        "$defs": {
            "User": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "name": {"type": "string"}
                }
            }
        }
    });

    let report = compute_field_coverage_by_name(&source, &target);
    assert_eq!(report.overall_coverage_percent, 50.0);
    assert_eq!(report.type_coverages[0].coverage_percent, 50.0);
    assert_eq!(report.total_source_fields, 4);
    assert_eq!(report.total_mapped_fields, 2);
    assert!(!report.is_complete());

    // The formatted report uses the same value.
    let summary = format_coverage_report(&report);
    assert!(summary.contains("Coverage: 50.0% (2/4 fields mapped)"));
}

#[test]
fn coverage_percentage_handles_empty_and_complete_schemas() {
    let empty = compute_field_coverage_by_name(&json!({}), &json!({}));
    assert_eq!(empty.overall_coverage_percent, 100.0);

    let source = json!({
        "$defs": {
            "User": {
                "type": "object",
                "properties": {"id": {"type": "string"}}
            }
        }
    });
    let report = compute_field_coverage_by_name(&source, &source);
    assert_eq!(report.overall_coverage_percent, 100.0);
    assert!(report.is_complete());
}

#[test]
fn coverage_percentage_from_field_mappings() {
    let source = json!({
        "$defs": {
            "User": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "name": {"type": "string"}
                }
            }
        }
    });
    let target = json!({});
    let mappings = vec![FieldMapping {
        source_type: "User".to_string(),
        source_field: "id".to_string(),
        target_type: "User".to_string(),
        target_field: "id".to_string(),
    }];

    let report = compute_coverage(&source, &target, &mappings);
    assert_eq!(report.overall_coverage_percent, 50.0);
    assert_eq!(report.type_coverages[0].coverage_percent, 50.0);
}

// ---------------------------------------------------------------------------
// #318 — operation types are not duplicated
// ---------------------------------------------------------------------------

fn sample_operations() -> json_schema_x_graphql::hints::operations::OperationsConfig {
    json_schema_x_graphql::hints::operations::OperationsConfig {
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
    }
}

#[test]
fn operations_sdl_returns_only_the_generated_blocks() {
    let existing = "type User {\n  id: ID!\n}\n\ntype Query {\n  user: User\n}";
    let sdl = generate_operations_sdl(&sample_operations(), existing);

    // The existing SDL is never echoed back.
    assert!(!sdl.contains("type User"));
    assert!(!sdl.contains("user: User\n}"));
    // The operation type that already exists is skipped.
    assert!(!sdl.contains("type Query"));
    assert_eq!(sdl, "");
}

#[test]
fn operations_sdl_skips_only_the_existing_operation_type() {
    let schema = json!({
        "x-graphql-operations": {
            "queries": {"user": {"type": "User"}},
            "mutations": {"createUser": {"type": "User"}},
            "subscriptions": {"userChanged": {"type": "User"}}
        }
    });
    let config = parse_operations(&schema);

    let existing = "type Query {\n  user: User\n}";
    let sdl = generate_operations_sdl(&config, existing);

    assert!(!sdl.contains("type Query {"));
    assert!(sdl.contains("type Mutation {"));
    assert!(sdl.contains("type Subscription {"));
    assert!(!sdl.contains("type User {"));
}

#[test]
fn operations_sdl_does_not_confuse_query_filter_with_query() {
    let existing = "type QueryFilter {\n  id: ID!\n}";
    let sdl = generate_operations_sdl(&sample_operations(), existing);

    assert!(sdl.contains("type Query {"));
    assert!(!sdl.contains("type QueryFilter"));
}

#[test]
fn operations_sdl_ignores_type_names_inside_descriptions() {
    let existing = "\"\"\"\ntype Query\n\"\"\"\n\ntype User {\n  id: ID!\n}";
    let sdl = generate_operations_sdl(&sample_operations(), existing);

    assert!(sdl.contains("type Query {"));
}

#[test]
fn operations_sdl_still_emits_query_next_to_an_extension() {
    // An extension does not define the type, so the base type is required.
    let existing = "extend type Query {\n  extra: String\n}";
    let sdl = generate_operations_sdl(&sample_operations(), existing);

    assert!(sdl.contains("type Query {"));
}

#[test]
fn operations_sdl_is_empty_when_every_operation_type_exists() {
    let schema = json!({
        "x-graphql-operations": {
            "queries": {"user": {"type": "User"}},
            "mutations": {"createUser": {"type": "User"}},
            "subscriptions": {"userChanged": {"type": "User"}}
        }
    });
    let config = parse_operations(&schema);

    let existing = "type Query {\n  user: User\n}\n\ntype Mutation {\n  create: User\n}\n\ntype Subscription {\n  changed: User\n}";
    assert_eq!(generate_operations_sdl(&config, existing), "");
}

#[test]
fn inject_operations_does_not_duplicate_the_document() {
    let sdl = "type User {\n  id: ID!\n}\n\ntype Query {\n  user: User\n}";
    let result = inject_operations(sdl, &sample_operations());

    assert_eq!(result, sdl);
    assert_eq!(result.matches("type Query {").count(), 1);
    assert_eq!(result.matches("type User {").count(), 1);
}

#[test]
fn inject_operations_adds_the_missing_operation_type() {
    let sdl = "type User {\n  id: ID!\n}";
    let result = inject_operations(sdl, &sample_operations());

    assert_eq!(result.matches("type Query {").count(), 1);
    assert_eq!(result.matches("type User {").count(), 1);
    assert!(result.contains("user: User"));
}

#[test]
fn operation_sdl_is_unchanged_for_the_normal_case() {
    // No existing SDL and no defaults: the generated block is exactly the
    // same as before the guard was introduced.
    let sdl = generate_operations_sdl(&sample_operations(), "");
    assert_eq!(sdl, "type Query {\n  user: User\n}\n\n");

    let fields = vec![OperationField {
        name: "user".to_string(),
        graphql_type: "User".to_string(),
        description: None,
        arguments: vec![],
        deprecated: None,
        rest_binding: None,
    }];
    assert_eq!(
        generate_operation_type("Query", &fields, "").unwrap(),
        "type Query {\n  user: User\n}"
    );
}

// ---------------------------------------------------------------------------
// GraphQL literal serialization for operation arguments
// ---------------------------------------------------------------------------

#[test]
fn operation_argument_defaults_are_graphql_literals() {
    let schema = json!({
        "x-graphql-operations": {
            "queries": {
                "user": {
                    "type": "User",
                    "args": {
                        "filter": {"type": "UserFilter", "default": {"name": "a", "limit": 10}},
                        "tags": {"type": "[String!]", "default": ["a", "b"]},
                        "limit": {"type": "Int", "default": 10},
                        "active": {"type": "Boolean", "default": true},
                        "cursor": {"type": "String", "default": null}
                    }
                }
            }
        }
    });
    let config = parse_operations(&schema);
    let sdl = generate_operations_sdl(&config, "");

    // Input object keys are not quoted.
    assert!(sdl.contains("filter: UserFilter = {name: \"a\", limit: 10}"));
    assert!(sdl.contains("tags: [String!] = [\"a\", \"b\"]"));
    assert!(sdl.contains("limit: Int = 10"));
    assert!(sdl.contains("active: Boolean = true"));
    assert!(sdl.contains("cursor: String = null"));
    // JSON style quoting of the object keys must not appear.
    assert!(!sdl.contains("\"name\":"));
}

#[test]
fn operation_argument_defaults_have_no_exponential_notation() {
    let schema = json!({
        "x-graphql-operations": {
            "queries": {
                "user": {
                    "type": "User",
                    "args": {"size": {"type": "Float", "default": 1e21}}
                }
            }
        }
    });
    let config = parse_operations(&schema);
    let sdl = generate_operations_sdl(&config, "");

    assert!(!sdl.contains("e+"));
    assert!(!sdl.contains("e21"));
    assert!(sdl.contains("size: Float = 1000000000000000000000"));
}

#[test]
fn deprecated_reason_is_serialized_as_a_graphql_string() {
    let schema = json!({
        "x-graphql-operations": {
            "queries": {
                "user": {
                    "type": "User",
                    "deprecated": "use \"otherUser\" instead"
                }
            }
        }
    });
    let config = parse_operations(&schema);
    let sdl = generate_operations_sdl(&config, "");

    assert!(sdl.contains("@deprecated(reason: \"use \\\"otherUser\\\" instead\")"));
}

#[test]
fn deprecated_without_a_reason_emits_a_bare_directive() {
    let schema = json!({
        "x-graphql-operations": {
            "queries": {"user": {"type": "User", "deprecated": true}}
        }
    });
    let config = parse_operations(&schema);
    let sdl = generate_operations_sdl(&config, "");

    assert!(sdl.contains(" @deprecated"));
    assert!(!sdl.contains("@deprecated("));
}

#[test]
fn graphql_literal_helper_formats_every_json_type() {
    assert_eq!(format_graphql_value(&json!(null)), "null");
    assert_eq!(format_graphql_value(&json!(true)), "true");
    assert_eq!(format_graphql_value(&json!(false)), "false");
    assert_eq!(format_graphql_value(&json!(42)), "42");
    assert_eq!(format_graphql_value(&json!("text")), "\"text\"");
    assert_eq!(format_graphql_value(&json!([])), "[]");
    assert_eq!(format_graphql_value(&json!({})), "{}");
    assert_eq!(format_graphql_value(&json!([1, 2])), "[1, 2]");
    assert_eq!(
        format_graphql_value(&json!({"a-b": 1, "a b": 2})),
        "{a_b: 1, a_b_1: 2}"
    );
    assert_eq!(
        format_graphql_value(&json!("quote \" and backslash \\")),
        "\"quote \\\" and backslash \\\\\""
    );
}

// ---------------------------------------------------------------------------
// #235 — block descriptions must stay terminated and value-preserving
// ---------------------------------------------------------------------------

#[test]
fn block_description_with_a_trailing_backslash_uses_the_multiline_form() {
    // A block string's only escape sequence is `\"""`, so a value ending in a
    // backslash would merge with the closing delimiter and leave the emitted
    // SDL unterminated.
    let field = OperationField {
        name: "dcatDataset".to_string(),
        graphql_type: "String".to_string(),
        description: Some("path C:\\temp\\".to_string()),
        arguments: vec![],
        deprecated: None,
        rest_binding: None,
    };
    let sdl = generate_operation_type("Query", std::slice::from_ref(&field), "").expect("renders");
    assert!(
        sdl.contains("\"\"\"\npath C:\\temp\\\n\"\"\""),
        "unexpected rendering: {sdl}"
    );
}

#[test]
fn block_description_does_not_double_backslashes() {
    // Escaping backslashes in a block string would change the value that
    // parses back out, so an interior backslash is emitted verbatim.
    let field = OperationField {
        name: "q".to_string(),
        graphql_type: "String".to_string(),
        description: Some("path C:\\temp".to_string()),
        arguments: vec![],
        deprecated: None,
        rest_binding: None,
    };
    let sdl = generate_operation_type("Query", std::slice::from_ref(&field), "").expect("renders");
    assert!(
        sdl.contains("\"\"\"path C:\\temp\"\"\""),
        "unexpected rendering: {sdl}"
    );
}

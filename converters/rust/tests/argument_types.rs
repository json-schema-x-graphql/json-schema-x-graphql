//! Argument typing parity tests (issue #412).
//!
//! Both engines resolve the GraphQL type of an entry of the object form of
//! `x-graphql-arguments` with one rule:
//!
//! 1. an explicit type extension (`x-graphql-field-type`, `x-graphql-type`,
//!    nested `x-graphql.type`) wins and is applied by type inference;
//! 2. otherwise a `type` that is not a JSON Schema keyword is the GraphQL
//!    type, used as written;
//! 3. otherwise the type is inferred from the JSON Schema.
//!
//! Mirrors `declaredArgumentType` in `converters/node/src/converter.ts`, which
//! applies the first two extensions of rule 1 (the Node engine does not read
//! the nested `x-graphql.type` form on arguments).

use json_schema_x_graphql::{ConversionOptions, Converter};
use serde_json::json;

fn convert(schema: serde_json::Value) -> String {
    Converter::with_options(ConversionOptions {
        validate: false,
        ..Default::default()
    })
    .json_schema_to_graphql(&schema.to_string())
    .expect("conversion failed")
}

/// Renders the argument list of a field that carries `arguments`, for example
/// `(limit: Int = 10)`.
fn render_arguments(arguments: serde_json::Value) -> String {
    let sdl = convert(json!({
        "$defs": {
            "ArgFields": {
                "type": "object",
                "x-graphql-type-name": "ArgFields",
                "properties": {
                    "f": { "type": "string", "x-graphql-arguments": arguments }
                }
            }
        }
    }));
    let line = sdl
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("f("))
        .unwrap_or_else(|| panic!("no field with arguments in {sdl}"));
    let (_, rest) = line.split_once('(').expect("line starts with `f(`");
    let (arguments, _) = rest
        .split_once("): ")
        .unwrap_or_else(|| panic!("argument list is not closed in {line}"));
    format!("({arguments})")
}

#[test]
fn json_schema_types_are_inferred() {
    assert_eq!(
        render_arguments(json!({ "limit": { "type": "integer", "default": 10 } })),
        "(limit: Int = 10)"
    );
    assert_eq!(
        render_arguments(json!({ "ratio": { "type": "number" } })),
        "(ratio: Float)"
    );
    assert_eq!(
        render_arguments(json!({ "flag": { "type": "boolean" } })),
        "(flag: Boolean)"
    );
    // A nullable union renders as its nullable member type.
    assert_eq!(
        render_arguments(json!({ "term": { "type": ["string", "null"], "default": null } })),
        "(term: String = null)"
    );
    assert_eq!(render_arguments(json!({ "q": {} })), "(q: String)");
}

#[test]
fn graphql_types_in_the_type_shorthand_are_used_as_written() {
    assert_eq!(
        render_arguments(json!({ "declared": { "type": "Int", "default": 5 } })),
        "(declared: Int = 5)"
    );
    assert_eq!(
        render_arguments(json!({ "tags": { "type": "[String]", "default": ["a"] } })),
        r#"(tags: [String] = ["a"])"#
    );
}

#[test]
fn explicit_type_extensions_win_over_the_type_shorthand() {
    assert_eq!(
        render_arguments(json!({ "id": { "type": "string", "x-graphql-type": "ID!" } })),
        "(id: ID!)"
    );
    // Conflicting declarations resolve in favour of the explicit extension.
    assert_eq!(
        render_arguments(json!({ "id": { "type": "Int", "x-graphql-type": "ID" } })),
        "(id: ID)"
    );
    assert_eq!(
        render_arguments(json!({ "cursor": { "x-graphql-type": "String" } })),
        "(cursor: String)"
    );
    assert_eq!(
        render_arguments(json!({ "x": { "type": "Int", "x-graphql": { "type": "Float" } } })),
        "(x: Float)"
    );
    assert_eq!(
        render_arguments(json!({ "x": { "type": "Int", "x-graphql-field-type": "Float" } })),
        "(x: Float)"
    );
}

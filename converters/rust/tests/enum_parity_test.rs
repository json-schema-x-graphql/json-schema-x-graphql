//! Enum rendering parity tests (issue #319) and GraphQL literal parity tests.
//!
//! These tests pin the *shared* policy that the Rust and the Node converter
//! implement:
//!
//! * enum members are looked up in the order
//!   `x-graphql-enum.values` → `values` → `enum`;
//! * `x-graphql-enum.values` may be an array of members or an object that
//!   maps a member to its configuration;
//! * an explicit `name` is honoured as written (only sanitized), otherwise the
//!   name is derived from the member's *value*;
//! * a value that is present but falsy (`0`, `false`, `""`) is never dropped
//!   by a truthiness test;
//! * every emitted member name is a legal GraphQL Name
//!   (`[_A-Za-z][_0-9A-Za-z]*`).
//!
//! The second half of the file pins the GraphQL literal serializer that
//! mirrors the Node engine's `formatGraphQLValue`
//! (`converters/node/src/graphql-literal.ts`).

use async_graphql_parser::parse_schema;
use json_schema_x_graphql::json_to_graphql::format_graphql_value;
use json_schema_x_graphql::{ConversionOptions, Converter};
use serde_json::json;

fn options() -> ConversionOptions {
    ConversionOptions {
        validate: false,
        ..Default::default()
    }
}

fn convert(schema: serde_json::Value) -> String {
    Converter::with_options(options())
        .json_schema_to_graphql(&schema.to_string())
        .expect("conversion failed")
}

/// The members of the (single) enum in the emitted SDL.
fn enum_members(sdl: &str) -> Vec<String> {
    let mut members = Vec::new();
    let mut inside = false;
    for line in sdl.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("enum ") && trimmed.ends_with('{') {
            inside = true;
            continue;
        }
        if inside {
            if trimmed == "}" {
                inside = false;
                continue;
            }
            if !trimmed.is_empty() {
                members.push(trimmed.to_string());
            }
        }
    }
    members
}

fn assert_parses(sdl: &str) {
    if let Err(error) = parse_schema(sdl) {
        panic!("emitted SDL does not parse: {error}\n---\n{sdl}\n---");
    }
}

/// The exact text of the (single) enum block in the emitted SDL.
///
/// The Node converter has to produce the very same bytes, so the blocks are
/// pinned verbatim instead of only comparing the member names.
fn enum_block(sdl: &str) -> String {
    let start = sdl.find("enum ").expect("no enum in the emitted SDL");
    let rest = &sdl[start..];
    let end = rest.find("\n}\n").expect("unterminated enum block") + 2;
    rest[..end].to_string()
}

// --- numeric enum values -------------------------------------------------

#[test]
fn numeric_enum_values_are_emitted() {
    let sdl = convert(json!({
        "$defs": {
            "Status": { "type": "integer", "enum": [0, 1, 2] }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["V_0", "V_1", "V_2"]);
    assert_parses(&sdl);
}

#[test]
fn negative_and_fractional_numbers_are_emitted() {
    let sdl = convert(json!({
        "$defs": {
            "Offset": { "type": "number", "enum": [-1, 1.5] }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["V_MINUS_1", "V_1_5"]);
    assert_parses(&sdl);
}

// --- `x-graphql-enum.values` ---------------------------------------------

#[test]
fn value_zero_is_not_dropped() {
    let sdl = convert(json!({
        "$defs": {
            "Level": {
                "type": "string",
                "x-graphql-enum": { "values": [{ "value": 0 }, { "value": 1 }] }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["V_0", "V_1"]);
    assert_parses(&sdl);
}

/// The divergence that issue #319 is about: the Node converter renders an
/// enum for a `$defs` entry that only declares `x-graphql-enum.values`, while
/// the Rust converter used to emit nothing at all.
#[test]
fn x_graphql_enum_values_produces_an_enum_type() {
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "title": "Color",
                "type": "string",
                "x-graphql-enum": { "values": { "red": {}, "green": {} } }
            }
        }
    }));

    assert!(sdl.contains("enum Color {"), "{sdl}");
    assert_eq!(enum_members(&sdl), vec!["red", "green"]);
    assert_parses(&sdl);
}

#[test]
fn explicit_name_wins_over_the_value() {
    let sdl = convert(json!({
        "$defs": {
            "Level": {
                "type": "string",
                "x-graphql-enum": {
                    "values": [{ "value": 0, "name": "Zero" }]
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["Zero"]);
    assert_parses(&sdl);
}

#[test]
fn boolean_values_are_emitted() {
    let sdl = convert(json!({
        "$defs": {
            "Flag": { "type": "boolean", "enum": [true, false] }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["TRUE", "FALSE"]);
    assert_parses(&sdl);
}

#[test]
fn false_value_is_not_dropped() {
    let sdl = convert(json!({
        "$defs": {
            "Flag": {
                "type": "boolean",
                "x-graphql-enum": { "values": [{ "value": false }] }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["FALSE"]);
}

#[test]
fn explicit_name_with_illegal_characters_is_sanitized() {
    let sdl = convert(json!({
        "$defs": {
            "Level": {
                "type": "string",
                "x-graphql-enum": {
                    "values": [{ "value": "x", "name": "my name!" }]
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["my_name_"]);
    assert_parses(&sdl);
}

#[test]
fn digit_leading_explicit_name_is_prefixed() {
    let sdl = convert(json!({
        "$defs": {
            "Level": {
                "type": "string",
                "x-graphql-enum": {
                    "values": [{ "value": "x", "name": "2fast" }]
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["V_2fast"]);
    assert_parses(&sdl);
}

#[test]
fn explicit_name_keeps_its_case() {
    let sdl = convert(json!({
        "$defs": {
            "Level": {
                "type": "string",
                "x-graphql-enum": {
                    "values": [{ "value": "x", "name": "PascalCase" }]
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["PascalCase"]);
}

#[test]
fn string_values_are_uppercased() {
    let sdl = convert(json!({
        "$defs": {
            "Level": { "type": "string", "enum": ["low_value", "x-y"] }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["LOW_VALUE", "X_Y"]);
    assert_parses(&sdl);
}

#[test]
fn values_array_is_accepted() {
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "type": "string",
                "x-graphql-enum": { "values": ["red", "green"] }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["RED", "GREEN"]);
    assert_parses(&sdl);
}

#[test]
fn values_object_uses_the_key_as_member_name() {
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "type": "string",
                "x-graphql-enum": {
                    "values": { "red": {}, "green": {} }
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["red", "green"]);
    assert_parses(&sdl);
}

#[test]
fn values_object_explicit_name_wins_over_the_key() {
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "type": "string",
                "x-graphql-enum": {
                    "values": { "red": { "name": "Red" }, "green": {} }
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["Red", "green"]);
    assert_parses(&sdl);
}

/// A configuration object that carries a `value` derives the member name from
/// that value — a `0` is kept instead of being dropped.
#[test]
fn values_object_value_derives_the_member_name() {
    let sdl = convert(json!({
        "$defs": {
            "Code": {
                "type": "integer",
                "x-graphql-enum": {
                    "values": { "zero": { "value": 0 } }
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["V_0"]);
    assert_parses(&sdl);
}

/// A plain string configuration *is* the member name (it is an explicit name,
/// so it is sanitized but not uppercased).
#[test]
fn values_object_string_config_is_the_member_name() {
    let sdl = convert(json!({
        "$defs": {
            "Code": {
                "type": "string",
                "x-graphql-enum": {
                    "values": { "red": "Crimson" }
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["Crimson"]);
    assert_parses(&sdl);
}

#[test]
fn top_level_values_key_is_accepted() {
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "type": "string",
                "x-graphql-type-kind": "ENUM",
                "values": ["red", "green"]
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["RED", "GREEN"]);
    assert_parses(&sdl);
}

/// The lookup order is `x-graphql-enum.values` → `values` → `enum`.
#[test]
fn lookup_order_prefers_x_graphql_enum_values() {
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "type": "string",
                "x-graphql-enum": { "values": ["from-x-graphql-enum"] },
                "values": ["from-values"],
                "enum": ["from-enum"]
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["FROM_X_GRAPHQL_ENUM"]);
}

#[test]
fn lookup_order_falls_back_to_values() {
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "type": "string",
                "values": ["from-values"],
                "enum": ["from-enum"]
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["FROM_VALUES"]);
}

#[test]
fn null_and_container_values_are_dropped() {
    let sdl = convert(json!({
        "$defs": {
            "Mixed": {
                "type": "string",
                "x-graphql-enum": {
                    "values": [
                        { "value": null },
                        { "value": { "nested": true } },
                        { "value": [1, 2] },
                        { "value": "kept" }
                    ]
                }
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["KEPT"]);
}

// --- the root level `x-graphql-enums` registry ----------------------------

#[test]
fn registry_path_emits_numeric_members() {
    let sdl = convert(json!({
        "x-graphql-enums": {
            "Code": { "values": [0, 1] }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["V_0", "V_1"]);
    assert_parses(&sdl);
}

#[test]
fn registry_path_keeps_explicit_names() {
    let sdl = convert(json!({
        "x-graphql-enums": {
            "Code": {
                "values": [{ "value": 0, "name": "Zero" }]
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["Zero"]);
    assert_parses(&sdl);
}

#[test]
fn registry_path_accepts_an_object_map() {
    let sdl = convert(json!({
        "x-graphql-enums": {
            "Code": { "values": { "red": {}, "green": {} } }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["red", "green"]);
    assert_parses(&sdl);
}

#[test]
fn registry_path_uppercases_string_values() {
    let sdl = convert(json!({
        "x-graphql-enums": {
            "SystemName": {
                "description": "Enumeration of system identifiers",
                "values": ["Legacy Procurement", "PRISM"]
            }
        }
    }));

    assert_eq!(enum_members(&sdl), vec!["LEGACY_PROCUREMENT", "PRISM"]);
    assert_parses(&sdl);
}

// --- the exact SDL blocks (byte-for-byte contract with the Node engine) ---

#[test]
fn enum_blocks_are_exact() {
    // Numeric members.
    let sdl = convert(json!({
        "$defs": { "Status": { "type": "integer", "enum": [0, 1, 2] } }
    }));
    assert_eq!(enum_block(&sdl), "enum Status {\n  V_0\n  V_1\n  V_2\n}");

    // `x-graphql-enum.values` with object members.
    let sdl = convert(json!({
        "$defs": {
            "Level": {
                "type": "string",
                "x-graphql-enum": { "values": [{ "value": 0 }, { "value": 1 }] }
            }
        }
    }));
    assert_eq!(enum_block(&sdl), "enum Level {\n  V_0\n  V_1\n}");

    // The `$defs` entry that only declares `x-graphql-enum.values`.
    let sdl = convert(json!({
        "$defs": {
            "Color": {
                "title": "Color",
                "type": "string",
                "x-graphql-enum": { "values": { "red": {}, "green": {} } }
            }
        }
    }));
    assert_eq!(enum_block(&sdl), "enum Color {\n  red\n  green\n}");

    // String members keep the uppercase + sanitize behaviour.
    let sdl = convert(json!({
        "$defs": { "Level": { "type": "string", "enum": ["low_value", "x-y"] } }
    }));
    assert_eq!(enum_block(&sdl), "enum Level {\n  LOW_VALUE\n  X_Y\n}");

    // An explicit name is honoured as written, but sanitized.
    let sdl = convert(json!({
        "$defs": {
            "Level": {
                "type": "string",
                "x-graphql-enum": {
                    "values": [{ "value": "x", "name": "my name!" }]
                }
            }
        }
    }));
    assert_eq!(enum_block(&sdl), "enum Level {\n  my_name_\n}");

    // The root level registry.
    let sdl = convert(json!({
        "x-graphql-enums": { "Code": { "values": [0, 1] } }
    }));
    assert_eq!(enum_block(&sdl), "enum Code {\n  V_0\n  V_1\n}");
}

// --- GraphQL literal serialization ----------------------------------------
//
// The Node converter serializes runtime values with a dedicated GraphQL
// literal serializer (`converters/node/src/graphql-literal.ts`); the Rust
// counterpart lives in `json_to_graphql::format_graphql_value`.

#[test]
fn literal_strings_are_escaped() {
    assert_eq!(
        format_graphql_value(&json!("say \"hi\"")),
        "\"say \\\"hi\\\"\""
    );
    assert_eq!(
        format_graphql_value(&json!("line\nbreak\ttab")),
        "\"line\\nbreak\\ttab\""
    );
    assert_eq!(
        format_graphql_value(&json!("back\\slash")),
        "\"back\\\\slash\""
    );
    // Control characters that have no short escape are written as `\uXXXX`.
    assert_eq!(
        format_graphql_value(&json!("bell\u{7}end")),
        "\"bell\\u0007end\""
    );
}

#[test]
fn literal_numbers_keep_their_kind() {
    assert_eq!(format_graphql_value(&json!(10)), "10");
    assert_eq!(format_graphql_value(&json!(-10)), "-10");
    // An integral float loses its fractional part, like JavaScript's
    // `String(number)`.
    assert_eq!(format_graphql_value(&json!(1.0)), "1");
    assert_eq!(format_graphql_value(&json!(1.5)), "1.5");
    // Exponential notation is expanded into plain digits.
    assert_eq!(format_graphql_value(&json!(1e21)), "1000000000000000000000");
    assert_eq!(format_graphql_value(&json!(1e-7)), "0.0000001");
}

#[test]
fn literal_containers_use_the_graphql_grammar() {
    assert_eq!(format_graphql_value(&json!(true)), "true");
    assert_eq!(format_graphql_value(&json!(false)), "false");
    assert_eq!(format_graphql_value(&json!(null)), "null");
    assert_eq!(format_graphql_value(&json!([1, 2])), "[1, 2]");
    assert_eq!(format_graphql_value(&json!([])), "[]");
    assert_eq!(format_graphql_value(&json!({})), "{}");
    // Input object fields are unquoted Names.
    assert_eq!(
        format_graphql_value(&json!({ "ttl": 60, "nested": { "a": 1 } })),
        "{ttl: 60, nested: {a: 1}}"
    );
    // Keys that are not legal Names are rewritten.
    assert_eq!(
        format_graphql_value(&json!({ "not a name": 1 })),
        "{not_a_name: 1}"
    );
    // A rewritten key that collides with another one gets a numeric suffix.
    assert_eq!(
        format_graphql_value(&json!({ "a b": 1, "a-b": 2 })),
        "{a_b: 1, a_b_1: 2}"
    );
}

#[test]
fn literal_defaults_are_rendered_in_directives_and_arguments() {
    let sdl = convert(json!({
        "$defs": {
            "Search": {
                "type": "object",
                "x-graphql-type-name": "Search",
                "properties": {
                    "items": {
                        "type": "string",
                        "x-graphql-arguments": {
                            "filter": {
                                "type": "String",
                                "default": { "term": "a\"b" }
                            }
                        }
                    }
                }
            }
        }
    }));

    assert!(sdl.contains("filter: String = {term: \"a\\\"b\"}"), "{sdl}");
    assert_parses(&sdl);
}

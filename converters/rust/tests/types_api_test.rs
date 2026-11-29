//! Tests for the public API surface of `json_schema_x_graphql::types`.
//!
//! Covers the `ConversionOptions` exclusion presets, the `Display`
//! implementations of `GqlScalar` / `GqlType` / `GqlValue`, and the fact that
//! the `#[non_exhaustive]` public enums can still be constructed from outside
//! the crate.

use std::collections::HashMap;

use json_schema_x_graphql::types::{
    DirectiveFilterMode, GqlScalar, GqlType, GqlValue, GraphQLType, GraphQLTypeKind,
    IdInferenceStrategy, NamingConvention, OutputFormat, RefNaming,
};
use json_schema_x_graphql::{ConversionDirection, ConversionOptions, Converter};

/// The type names excluded by the default options.
const DEFAULT_EXCLUDED_TYPES: [&str; 4] = ["Query", "Mutation", "Subscription", "PageInfo"];

/// The type-name suffixes excluded by the default options.
const DEFAULT_EXCLUDED_SUFFIXES: [&str; 8] = [
    "Filter",
    "Sort",
    "SortInput",
    "FilterInput",
    "Connection",
    "Edge",
    "Payload",
    "Args",
];

// --- Issue #312: ConversionOptions presets ---

#[test]
fn default_options_exclude_the_documented_type_names() {
    let options = ConversionOptions::default();
    assert_eq!(
        options.exclude_types,
        DEFAULT_EXCLUDED_TYPES
            .iter()
            .map(|name| (*name).to_string())
            .collect::<Vec<_>>()
    );
}

#[test]
fn default_options_exclude_the_documented_type_suffixes() {
    let options = ConversionOptions::default();
    assert_eq!(
        options.exclude_type_suffixes,
        DEFAULT_EXCLUDED_SUFFIXES
            .iter()
            .map(|suffix| (*suffix).to_string())
            .collect::<Vec<_>>()
    );
}

#[test]
fn default_options_exclude_no_patterns() {
    let options = ConversionOptions::default();
    assert!(
        options.exclude_patterns.is_empty(),
        "default options must not exclude by regex pattern"
    );
}

#[test]
fn minimal_options_exclude_nothing() {
    let options = ConversionOptions::minimal();
    assert!(
        options.exclude_types.is_empty(),
        "minimal() must not exclude any type name"
    );
    assert!(
        options.exclude_patterns.is_empty(),
        "minimal() must not exclude any pattern"
    );
    assert!(
        options.exclude_type_suffixes.is_empty(),
        "minimal() must not exclude any type suffix"
    );
}

#[test]
fn minimal_options_keep_every_other_default_value() {
    let default = ConversionOptions::default();
    let minimal = ConversionOptions::minimal();

    assert_eq!(minimal.validate, default.validate);
    assert_eq!(minimal.include_descriptions, default.include_descriptions);
    assert_eq!(minimal.preserve_field_order, default.preserve_field_order);
    assert_eq!(minimal.federation_version, default.federation_version);
    assert_eq!(
        minimal.include_federation_directives,
        default.include_federation_directives
    );
    assert_eq!(minimal.infer_ids, default.infer_ids);
    assert_eq!(minimal.id_strategy, default.id_strategy);
    assert_eq!(minimal.naming_convention, default.naming_convention);
    assert_eq!(minimal.output_format, default.output_format);
    assert_eq!(minimal.fail_on_warning, default.fail_on_warning);
    assert_eq!(
        minimal.include_operational_types,
        default.include_operational_types
    );
    assert_eq!(
        minimal.description_block_threshold,
        default.description_block_threshold
    );
    assert_eq!(minimal.emit_empty_types, default.emit_empty_types);
    assert_eq!(
        minimal.inline_object_threshold,
        default.inline_object_threshold
    );
    assert_eq!(minimal.ref_naming, default.ref_naming);
    assert_eq!(minimal.directive_filter_mode, default.directive_filter_mode);
}

#[test]
fn permissive_options_match_the_default_options() {
    let default = ConversionOptions::default();
    let permissive = ConversionOptions::permissive();

    assert_eq!(permissive.exclude_types, default.exclude_types);
    assert_eq!(permissive.exclude_patterns, default.exclude_patterns);
    assert_eq!(
        permissive.exclude_type_suffixes,
        default.exclude_type_suffixes
    );
    assert_eq!(permissive.naming_convention, default.naming_convention);
    assert_eq!(permissive.output_format, default.output_format);
    assert_eq!(permissive.id_strategy, default.id_strategy);
    assert_eq!(permissive.ref_naming, default.ref_naming);
    assert_eq!(
        permissive.directive_filter_mode,
        default.directive_filter_mode
    );
}

#[test]
fn permissive_options_carry_the_documented_exclusions() {
    let options = ConversionOptions::permissive();
    assert_eq!(
        options.exclude_types,
        DEFAULT_EXCLUDED_TYPES
            .iter()
            .map(|name| (*name).to_string())
            .collect::<Vec<_>>()
    );
    assert_eq!(
        options.exclude_type_suffixes,
        DEFAULT_EXCLUDED_SUFFIXES
            .iter()
            .map(|suffix| (*suffix).to_string())
            .collect::<Vec<_>>()
    );
}

#[test]
fn minimal_and_permissive_differ_only_in_the_exclusion_lists() {
    let minimal = ConversionOptions::minimal();
    let permissive = ConversionOptions::permissive();

    assert!(minimal.exclude_types.is_empty());
    assert!(!permissive.exclude_types.is_empty());
    assert!(minimal.exclude_type_suffixes.is_empty());
    assert!(!permissive.exclude_type_suffixes.is_empty());
}

#[test]
fn minimal_options_keep_operational_types_end_to_end() {
    let json_schema = r#"{
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "x-graphql-type-name": "Root",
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
                    "name": { "type": "string" }
                }
            }
        }
    }"#;

    let default_sdl = Converter::with_options(ConversionOptions::default())
        .json_schema_to_graphql(json_schema)
        .expect("default conversion should succeed");
    assert!(
        !default_sdl.contains("type Query"),
        "default options must exclude Query, got: {default_sdl}"
    );
    assert!(default_sdl.contains("type User"));

    let minimal_sdl = Converter::with_options(ConversionOptions::minimal())
        .json_schema_to_graphql(json_schema)
        .expect("minimal conversion should succeed");
    assert!(
        minimal_sdl.contains("type Query"),
        "minimal() must not exclude Query, got: {minimal_sdl}"
    );
    assert!(minimal_sdl.contains("type User"));
}

#[test]
fn permissive_options_behave_like_the_default_end_to_end() {
    let json_schema = r#"{
        "type": "object",
        "x-graphql-type-name": "User",
        "properties": {
            "name": { "type": "string" }
        }
    }"#;

    let default_sdl = Converter::with_options(ConversionOptions::default())
        .json_schema_to_graphql(json_schema)
        .expect("default conversion should succeed");
    let permissive_sdl = Converter::with_options(ConversionOptions::permissive())
        .json_schema_to_graphql(json_schema)
        .expect("permissive conversion should succeed");

    assert_eq!(default_sdl, permissive_sdl);
}

// --- Issue #313: Display implementations ---

#[test]
fn gql_scalar_displays_the_graphql_spelling() {
    assert_eq!(GqlScalar::String.to_string(), "String");
    assert_eq!(GqlScalar::Int.to_string(), "Int");
    assert_eq!(GqlScalar::Float.to_string(), "Float");
    assert_eq!(GqlScalar::Boolean.to_string(), "Boolean");
    assert_eq!(GqlScalar::Id.to_string(), "ID");
    assert_eq!(
        GqlScalar::Custom("DateTime".to_string()).to_string(),
        "DateTime"
    );
}

#[test]
fn gql_type_displays_graphql_type_reference_syntax() {
    assert_eq!(GqlType::Scalar(GqlScalar::String).to_string(), "String");
    assert_eq!(GqlType::Scalar(GqlScalar::Id).to_string(), "ID");
    assert_eq!(
        GqlType::Scalar(GqlScalar::Custom("User".to_string())).to_string(),
        "User"
    );
    assert_eq!(
        GqlType::List(Box::new(GqlType::Scalar(GqlScalar::String))).to_string(),
        "[String]"
    );
    assert_eq!(
        GqlType::NonNull(Box::new(GqlType::Scalar(GqlScalar::String))).to_string(),
        "String!"
    );
    assert_eq!(
        GqlType::NonNull(Box::new(GqlType::List(Box::new(GqlType::NonNull(
            Box::new(GqlType::Scalar(GqlScalar::String))
        )))))
        .to_string(),
        "[String!]!"
    );
}

#[test]
fn gql_type_display_matches_graphql_type_to_sdl() {
    // `GqlType` and `GraphQLType` describe the same concept with two
    // different representations; their rendered forms must agree.
    let sdl = "[String!]!";
    let parsed = GraphQLType::from_sdl(sdl).expect("valid SDL");
    assert_eq!(parsed.to_sdl(), sdl);

    let gql_type = GqlType::NonNull(Box::new(GqlType::List(Box::new(GqlType::NonNull(
        Box::new(GqlType::Scalar(GqlScalar::String)),
    )))));
    assert_eq!(gql_type.to_string(), sdl);
}

#[test]
fn gql_value_displays_graphql_literals() {
    assert_eq!(
        GqlValue::Variable("limit".to_string()).to_string(),
        "$limit"
    );
    assert_eq!(GqlValue::Int(42).to_string(), "42");
    assert_eq!(GqlValue::Int(-7).to_string(), "-7");
    assert_eq!(GqlValue::Float(1.5).to_string(), "1.5");
    assert_eq!(GqlValue::Float(1.0).to_string(), "1.0");
    assert_eq!(GqlValue::Float(-0.25).to_string(), "-0.25");
    // Non-finite floats have no GraphQL spelling; they keep Rust's own.
    assert_eq!(GqlValue::Float(f64::NAN).to_string(), "NaN");
    assert_eq!(GqlValue::Float(f64::INFINITY).to_string(), "inf");
    assert_eq!(
        GqlValue::String("hello".to_string()).to_string(),
        "\"hello\""
    );
    assert_eq!(GqlValue::Boolean(true).to_string(), "true");
    assert_eq!(GqlValue::Boolean(false).to_string(), "false");
    assert_eq!(GqlValue::Null.to_string(), "null");
    assert_eq!(GqlValue::Enum("ADMIN".to_string()).to_string(), "ADMIN");
}

#[test]
fn gql_value_escapes_string_literals() {
    assert_eq!(
        GqlValue::String("say \"hi\"".to_string()).to_string(),
        "\"say \\\"hi\\\"\""
    );
    assert_eq!(
        GqlValue::String("back\\slash".to_string()).to_string(),
        "\"back\\\\slash\""
    );
    assert_eq!(
        GqlValue::String("a\nb".to_string()).to_string(),
        "\"a\\nb\""
    );
    assert_eq!(
        GqlValue::String("a\tb".to_string()).to_string(),
        "\"a\\tb\""
    );
}

#[test]
fn gql_value_displays_lists_and_objects() {
    let list = GqlValue::List(vec![
        GqlValue::Int(1),
        GqlValue::String("two".to_string()),
        GqlValue::Null,
    ]);
    assert_eq!(list.to_string(), "[1, \"two\", null]");

    let mut fields = HashMap::new();
    fields.insert("b".to_string(), GqlValue::Int(2));
    fields.insert("a".to_string(), GqlValue::String("x".to_string()));
    let object = GqlValue::Object(fields);
    // Keys are sorted so the rendering is deterministic.
    assert_eq!(object.to_string(), "{a: \"x\", b: 2}");

    assert_eq!(GqlValue::Object(HashMap::new()).to_string(), "{}");
    assert_eq!(GqlValue::List(Vec::new()).to_string(), "[]");
}

#[test]
fn gql_value_display_is_usable_in_format_strings() {
    let value = GqlValue::List(vec![GqlValue::Int(1), GqlValue::Null]);
    assert_eq!(format!("default = {value}"), "default = [1, null]");
}

// --- Issue #335: #[non_exhaustive] enums remain constructible ---

#[test]
fn non_exhaustive_enums_can_still_be_constructed() {
    // `#[non_exhaustive]` only forbids *exhaustive matching* from other
    // crates; existing variants must remain constructible.
    let _ = ConversionDirection::JsonSchemaToGraphQL;
    let _ = ConversionDirection::GraphQLToJsonSchema;
    let _ = IdInferenceStrategy::None;
    let _ = IdInferenceStrategy::CommonPatterns;
    let _ = IdInferenceStrategy::AllStrings;
    let _ = OutputFormat::Sdl;
    let _ = OutputFormat::SdlWithFederationMetadata;
    let _ = OutputFormat::AstJson;
    let _ = DirectiveFilterMode::All;
    let _ = DirectiveFilterMode::ViewerFriendly;
    let _ = DirectiveFilterMode::ExcludeDraft;
    let _ = DirectiveFilterMode::Custom(vec!["@custom".to_string()]);
    let _ = NamingConvention::Preserve;
    let _ = NamingConvention::GraphqlIdiomatic;
    let _ = GraphQLTypeKind::Object;
    let _ = GraphQLTypeKind::Interface;
    let _ = GraphQLTypeKind::Enum;
    let _ = GraphQLTypeKind::Union;
    let _ = GraphQLTypeKind::InputObject;
    let _ = GraphQLTypeKind::Scalar;
    let _ = RefNaming::Basename;
    let _ = RefNaming::FileAndPath;
    let _ = RefNaming::Hash;
}

#[test]
fn non_exhaustive_enums_can_still_be_matched_with_a_wildcard() {
    let direction = ConversionDirection::GraphQLToJsonSchema;
    let rendered = match direction {
        ConversionDirection::JsonSchemaToGraphQL => "to-sdl",
        ConversionDirection::GraphQLToJsonSchema => "to-json",
        _ => "unknown",
    };
    assert_eq!(rendered, "to-json");
}

#[test]
fn non_exhaustive_enums_still_round_trip_through_serde() {
    // `#[non_exhaustive]` must not affect the derived `Serialize` /
    // `Deserialize` implementations.
    let options = ConversionOptions {
        id_strategy: IdInferenceStrategy::AllStrings,
        naming_convention: NamingConvention::Preserve,
        output_format: OutputFormat::AstJson,
        directive_filter_mode: DirectiveFilterMode::Custom(vec!["@custom".to_string()]),
        ..ConversionOptions::default()
    };

    let json = serde_json::to_string(&options).expect("options should serialize");
    let restored: ConversionOptions =
        serde_json::from_str(&json).expect("options should deserialize");

    assert_eq!(restored.id_strategy, IdInferenceStrategy::AllStrings);
    assert_eq!(restored.naming_convention, NamingConvention::Preserve);
    assert_eq!(restored.output_format, OutputFormat::AstJson);
    assert_eq!(
        restored.directive_filter_mode,
        DirectiveFilterMode::Custom(vec!["@custom".to_string()])
    );
    assert_eq!(restored.exclude_types, options.exclude_types);
    assert_eq!(
        restored.exclude_type_suffixes,
        options.exclude_type_suffixes
    );
}

#[test]
fn conversion_direction_round_trips_through_serde() {
    let json = serde_json::to_string(&ConversionDirection::JsonSchemaToGraphQL)
        .expect("direction should serialize");
    let restored: ConversionDirection =
        serde_json::from_str(&json).expect("direction should deserialize");
    assert_eq!(restored, ConversionDirection::JsonSchemaToGraphQL);
}

// ---------------------------------------------------------------------------
// #304 (R4) — GraphQLType::from_sdl must reject malformed input
// ---------------------------------------------------------------------------

#[test]
fn from_sdl_rejects_an_unclosed_list() {
    // "[String" used to return Ok with `is_list: true`.
    let err = GraphQLType::from_sdl("[String").expect_err("unclosed list is invalid");
    assert!(
        err.contains("Unclosed list type"),
        "unexpected message: {err}"
    );
}

#[test]
fn from_sdl_rejects_trailing_characters() {
    assert!(GraphQLType::from_sdl("String!!").is_err());
    assert!(GraphQLType::from_sdl("Int extra").is_err());
    assert!(GraphQLType::from_sdl("[String] !!").is_err());
}

#[test]
fn from_sdl_rejects_a_name_that_is_not_a_graphql_name() {
    // Nested lists are not representable by this type.
    assert!(GraphQLType::from_sdl("[[String]]").is_err());
    assert!(GraphQLType::from_sdl("1nt").is_err());
    assert!(GraphQLType::from_sdl("Str-ing").is_err());
    assert!(GraphQLType::from_sdl("").is_err());
}

#[test]
fn from_sdl_still_accepts_valid_type_notation() {
    let cases = [
        ("String", GraphQLType::new("String")),
        ("String!", GraphQLType::new("String").required()),
        ("[String]", GraphQLType::new("String").list()),
        (
            "[String!]!",
            GraphQLType::new("String")
                .list()
                .list_item_required()
                .required(),
        ),
        ("[String]!", GraphQLType::new("String").list().required()),
    ];
    for (sdl, expected) in cases {
        let parsed = GraphQLType::from_sdl(sdl)
            .unwrap_or_else(|e| panic!("from_sdl({sdl:?}) should succeed, got: {e}"));
        assert_eq!(parsed.name, expected.name, "name for {sdl:?}");
        assert_eq!(parsed.is_list, expected.is_list, "is_list for {sdl:?}");
        assert_eq!(
            parsed.list_item_required, expected.list_item_required,
            "list_item_required for {sdl:?}"
        );
        assert_eq!(parsed.required, expected.required, "required for {sdl:?}");
    }

    // Whitespace around the notation is tolerated.
    assert!(GraphQLType::from_sdl("  [String!]!  ").is_ok());
}

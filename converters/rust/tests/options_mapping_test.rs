//! Tests for the shared `ConverterOptions` -> `ConversionOptions` mapping.
//!
//! The WASM `convert` binding (`src/wasm.rs`) and the GraphQL
//! `convertJsonSchemaToGraphQL` mutation (`src/schema.rs`) used to carry
//! their own copy of the API-option mapping. Both copies were identical, so
//! the mapping now lives once, in `src/api_types.rs`, as a
//! `From<ConverterOptions> for ConversionOptions` implementation.
//!
//! These tests pin the behaviour both call sites relied on: the mapping is
//! total (every enum variant is covered), it matches the former inline
//! mapping field-by-field, and the resulting options are the ones the two
//! call sites used to build.

#![cfg(any(feature = "graphql-server", feature = "wasm"))]

use json_schema_x_graphql::api_types::{
    ConverterOptions, FederationVersion, IdInferenceStrategy, NamingConvention, OutputFormat,
};
use json_schema_x_graphql::types::{
    ConversionOptions, IdInferenceStrategy as InternalIdInferenceStrategy,
    NamingConvention as InternalNamingConvention, OutputFormat as InternalOutputFormat,
};

/// The mapping exactly as the two former call sites implemented it.
///
/// This is a verbatim copy of the inline mapping that `wasm.rs::convert_api`
/// and `schema.rs::convert_json_to_graphql` used to carry, kept as the
/// reference the shared implementation is compared against. The identical
/// match arms are part of that original code.
#[allow(clippy::field_reassign_with_default)]
#[allow(clippy::match_same_arms)]
fn former_call_site_mapping(options: ConverterOptions) -> ConversionOptions {
    let mut internal_options = ConversionOptions::default();

    internal_options.validate = options.validate;
    internal_options.include_descriptions = options.include_descriptions;
    internal_options.preserve_field_order = options.preserve_field_order;
    internal_options.federation_version = match options.federation_version {
        FederationVersion::None => 0,
        FederationVersion::V1 => 1,
        FederationVersion::V2 => 2,
        FederationVersion::Auto => 2,
    };
    internal_options.include_federation_directives = options.include_federation_directives;
    internal_options.infer_ids = options.infer_ids;
    internal_options.id_strategy = match options.id_strategy {
        IdInferenceStrategy::None => InternalIdInferenceStrategy::None,
        IdInferenceStrategy::CommonPatterns => InternalIdInferenceStrategy::CommonPatterns,
        IdInferenceStrategy::AllStrings => InternalIdInferenceStrategy::AllStrings,
    };
    internal_options.naming_convention = match options.naming_convention {
        NamingConvention::Preserve => InternalNamingConvention::Preserve,
        NamingConvention::GraphqlIdiomatic => InternalNamingConvention::GraphqlIdiomatic,
    };
    internal_options.output_format = match options.output_format {
        OutputFormat::Sdl => InternalOutputFormat::Sdl,
        OutputFormat::SdlWithFederationMetadata => InternalOutputFormat::SdlWithFederationMetadata,
        OutputFormat::AstJson => InternalOutputFormat::AstJson,
    };
    internal_options.fail_on_warning = options.fail_on_warning;
    internal_options.exclude_types = options.exclude_types;
    internal_options.exclude_patterns = options.exclude_patterns;

    internal_options
}

/// A representative set of API option values.
///
/// Every field the API exposes is flipped at least once so the mapping is
/// exercised end to end.
fn representative_options() -> Vec<ConverterOptions> {
    vec![
        ConverterOptions::default(),
        ConverterOptions {
            validate: false,
            include_descriptions: false,
            preserve_field_order: false,
            include_federation_directives: false,
            infer_ids: true,
            fail_on_warning: true,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            federation_version: FederationVersion::None,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            federation_version: FederationVersion::V1,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            federation_version: FederationVersion::V2,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            federation_version: FederationVersion::Auto,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            naming_convention: NamingConvention::Preserve,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            naming_convention: NamingConvention::GraphqlIdiomatic,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            id_strategy: IdInferenceStrategy::None,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            id_strategy: IdInferenceStrategy::CommonPatterns,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            id_strategy: IdInferenceStrategy::AllStrings,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            output_format: OutputFormat::Sdl,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            output_format: OutputFormat::SdlWithFederationMetadata,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            output_format: OutputFormat::AstJson,
            ..ConverterOptions::default()
        },
        ConverterOptions {
            exclude_types: vec!["Query".to_string(), "Mutation".to_string()],
            exclude_patterns: vec!["^Internal".to_string()],
            ..ConverterOptions::default()
        },
    ]
}

/// Asserts that two option sets describe the same conversion.
fn assert_same_options(actual: &ConversionOptions, expected: &ConversionOptions) {
    assert_eq!(actual.validate, expected.validate, "validate");
    assert_eq!(
        actual.include_descriptions, expected.include_descriptions,
        "include_descriptions"
    );
    assert_eq!(
        actual.preserve_field_order, expected.preserve_field_order,
        "preserve_field_order"
    );
    assert_eq!(
        actual.federation_version, expected.federation_version,
        "federation_version"
    );
    assert_eq!(
        actual.include_federation_directives, expected.include_federation_directives,
        "include_federation_directives"
    );
    assert_eq!(actual.infer_ids, expected.infer_ids, "infer_ids");
    assert_eq!(actual.id_strategy, expected.id_strategy, "id_strategy");
    assert_eq!(
        actual.naming_convention, expected.naming_convention,
        "naming_convention"
    );
    assert_eq!(
        actual.output_format, expected.output_format,
        "output_format"
    );
    assert_eq!(
        actual.fail_on_warning, expected.fail_on_warning,
        "fail_on_warning"
    );
    assert_eq!(
        actual.exclude_types, expected.exclude_types,
        "exclude_types"
    );
    assert_eq!(
        actual.exclude_patterns, expected.exclude_patterns,
        "exclude_patterns"
    );

    // Fields the API does not expose keep the crate defaults.
    assert_eq!(
        actual.exclude_type_suffixes, expected.exclude_type_suffixes,
        "exclude_type_suffixes"
    );
    assert_eq!(
        actual.include_operational_types, expected.include_operational_types,
        "include_operational_types"
    );
    assert_eq!(
        actual.description_block_threshold, expected.description_block_threshold,
        "description_block_threshold"
    );
    assert_eq!(
        actual.emit_empty_types, expected.emit_empty_types,
        "emit_empty_types"
    );
    assert_eq!(
        actual.inline_object_threshold, expected.inline_object_threshold,
        "inline_object_threshold"
    );
    assert_eq!(actual.ref_naming, expected.ref_naming, "ref_naming");
    assert_eq!(
        actual.directive_filter_mode, expected.directive_filter_mode,
        "directive_filter_mode"
    );

    // Catch any field that is not listed above.
    assert_eq!(
        format!("{actual:?}"),
        format!("{expected:?}"),
        "the mapped options must be identical"
    );
}

#[test]
fn test_shared_mapping_matches_the_former_call_sites() {
    for options in representative_options() {
        let expected = former_call_site_mapping(options.clone());
        let actual = ConversionOptions::from(options);

        assert_same_options(&actual, &expected);
    }
}

#[test]
fn test_federation_version_mapping_is_total() {
    let cases = [
        (FederationVersion::None, 0),
        (FederationVersion::V1, 1),
        (FederationVersion::V2, 2),
        // `Auto` resolves to the latest supported federation version.
        (FederationVersion::Auto, 2),
    ];

    for (api_value, expected) in cases {
        let options = ConverterOptions {
            federation_version: api_value,
            ..ConverterOptions::default()
        };

        assert_eq!(
            ConversionOptions::from(options).federation_version,
            expected,
            "federation_version for {api_value:?}"
        );
    }
}

#[test]
fn test_id_strategy_mapping_is_total() {
    let cases = [
        (IdInferenceStrategy::None, InternalIdInferenceStrategy::None),
        (
            IdInferenceStrategy::CommonPatterns,
            InternalIdInferenceStrategy::CommonPatterns,
        ),
        (
            IdInferenceStrategy::AllStrings,
            InternalIdInferenceStrategy::AllStrings,
        ),
    ];

    for (api_value, expected) in cases {
        let options = ConverterOptions {
            id_strategy: api_value,
            ..ConverterOptions::default()
        };

        assert_eq!(
            ConversionOptions::from(options).id_strategy,
            expected,
            "id_strategy for {api_value:?}"
        );
    }
}

#[test]
fn test_naming_convention_mapping_is_total() {
    let cases = [
        (
            NamingConvention::Preserve,
            InternalNamingConvention::Preserve,
        ),
        (
            NamingConvention::GraphqlIdiomatic,
            InternalNamingConvention::GraphqlIdiomatic,
        ),
    ];

    for (api_value, expected) in cases {
        let options = ConverterOptions {
            naming_convention: api_value,
            ..ConverterOptions::default()
        };

        assert_eq!(
            ConversionOptions::from(options).naming_convention,
            expected,
            "naming_convention for {api_value:?}"
        );
    }
}

#[test]
fn test_output_format_mapping_is_total() {
    let cases = [
        (OutputFormat::Sdl, InternalOutputFormat::Sdl),
        (
            OutputFormat::SdlWithFederationMetadata,
            InternalOutputFormat::SdlWithFederationMetadata,
        ),
        (OutputFormat::AstJson, InternalOutputFormat::AstJson),
    ];

    for (api_value, expected) in cases {
        let options = ConverterOptions {
            output_format: api_value,
            ..ConverterOptions::default()
        };

        assert_eq!(
            ConversionOptions::from(options).output_format,
            expected,
            "output_format for {api_value:?}"
        );
    }
}

#[test]
fn test_mapped_options_snapshot() {
    // A snapshot of the values the two former call sites produced.
    let options = ConverterOptions {
        validate: false,
        include_descriptions: false,
        preserve_field_order: true,
        federation_version: FederationVersion::Auto,
        include_federation_directives: false,
        naming_convention: NamingConvention::Preserve,
        infer_ids: true,
        id_strategy: IdInferenceStrategy::AllStrings,
        output_format: OutputFormat::AstJson,
        fail_on_warning: true,
        exclude_types: vec!["Query".to_string()],
        exclude_patterns: vec!["^Internal".to_string()],
    };

    let mapped = ConversionOptions::from(options);

    assert!(!mapped.validate);
    assert!(!mapped.include_descriptions);
    assert!(mapped.preserve_field_order);
    assert_eq!(mapped.federation_version, 2);
    assert!(!mapped.include_federation_directives);
    assert_eq!(mapped.naming_convention, InternalNamingConvention::Preserve);
    assert!(mapped.infer_ids);
    assert_eq!(mapped.id_strategy, InternalIdInferenceStrategy::AllStrings);
    assert_eq!(mapped.output_format, InternalOutputFormat::AstJson);
    assert!(mapped.fail_on_warning);
    assert_eq!(mapped.exclude_types, vec!["Query".to_string()]);
    assert_eq!(mapped.exclude_patterns, vec!["^Internal".to_string()]);
}

#[test]
fn test_mapped_options_are_usable_for_a_conversion() {
    // The mapped options are the ones the converter actually runs with.
    let options = ConverterOptions {
        include_descriptions: false,
        ..ConverterOptions::default()
    };
    let mapped = ConversionOptions::from(options);

    let converter = json_schema_x_graphql::Converter::with_options(mapped);
    let sdl = converter
        .json_schema_to_graphql(
            r#"{
                "type": "object",
                "x-graphql-type-name": "User",
                "description": "A user of the system",
                "properties": { "id": { "type": "string" } }
            }"#,
        )
        .expect("conversion should succeed");

    assert!(sdl.contains("type User"));
    assert!(!sdl.contains("A user of the system"));
}

use crate::types::{
    ConversionOptions, IdInferenceStrategy as InternalIdInferenceStrategy,
    NamingConvention as InternalNamingConvention, OutputFormat as InternalOutputFormat,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::InputObject))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "graphql-server", graphql(rename_fields = "camelCase"))]
pub struct ConverterOptions {
    #[serde(default = "default_true")]
    #[cfg_attr(feature = "graphql-server", graphql(default = true))]
    pub validate: bool,

    #[serde(default = "default_true")]
    #[cfg_attr(feature = "graphql-server", graphql(default = true))]
    pub include_descriptions: bool,

    #[serde(default = "default_true")]
    #[cfg_attr(feature = "graphql-server", graphql(default = true))]
    pub preserve_field_order: bool,

    #[serde(default)]
    #[cfg_attr(feature = "graphql-server", graphql(default))]
    pub federation_version: FederationVersion,

    #[serde(default = "default_true")]
    #[cfg_attr(feature = "graphql-server", graphql(default = true))]
    pub include_federation_directives: bool,

    #[serde(default)]
    #[cfg_attr(feature = "graphql-server", graphql(default))]
    pub naming_convention: NamingConvention,

    #[serde(default)]
    #[cfg_attr(feature = "graphql-server", graphql(default = false))]
    pub infer_ids: bool,

    #[serde(default)]
    #[cfg_attr(feature = "graphql-server", graphql(default))]
    pub id_strategy: IdInferenceStrategy,

    #[serde(default)]
    #[cfg_attr(feature = "graphql-server", graphql(default))]
    pub output_format: OutputFormat,

    #[serde(default = "default_false")]
    #[cfg_attr(feature = "graphql-server", graphql(default = false))]
    pub fail_on_warning: bool,

    #[serde(default)]
    #[cfg_attr(feature = "graphql-server", graphql(default))]
    pub exclude_types: Vec<String>,

    #[serde(default)]
    #[cfg_attr(feature = "graphql-server", graphql(default))]
    pub exclude_patterns: Vec<String>,
}

fn default_true() -> bool {
    true
}

fn default_false() -> bool {
    false
}

impl Default for ConverterOptions {
    fn default() -> Self {
        Self {
            validate: true,
            include_descriptions: true,
            preserve_field_order: true,
            federation_version: FederationVersion::default(),
            include_federation_directives: true,
            naming_convention: NamingConvention::default(),
            infer_ids: false,
            id_strategy: IdInferenceStrategy::default(),
            output_format: OutputFormat::default(),
            fail_on_warning: false,
            exclude_types: vec![],
            exclude_patterns: vec![],
        }
    }
}

/// Maps the serialisable API options onto the internal conversion options.
///
/// Both public entry points that accept [`ConverterOptions`] — the WASM
/// `convert` binding and the GraphQL `convertJsonSchemaToGraphQL` mutation —
/// used to carry their own copy of this mapping. They were byte-for-byte
/// identical, so the mapping lives here once and is shared by both.
///
/// The internal options start from [`ConversionOptions::default()`]; every
/// field the API exposes is overwritten, and the fields the API does not
/// expose keep their crate defaults.
///
/// # Example
///
/// ```rust
/// use json_schema_x_graphql::api_types::{ConverterOptions, FederationVersion};
/// use json_schema_x_graphql::ConversionOptions;
///
/// let options = ConverterOptions {
///     federation_version: FederationVersion::Auto,
///     ..ConverterOptions::default()
/// };
///
/// let internal = ConversionOptions::from(options);
/// assert_eq!(internal.federation_version, 2);
/// ```
impl From<ConverterOptions> for ConversionOptions {
    fn from(options: ConverterOptions) -> Self {
        Self {
            validate: options.validate,
            include_descriptions: options.include_descriptions,
            preserve_field_order: options.preserve_field_order,
            federation_version: match options.federation_version {
                FederationVersion::None => 0,
                FederationVersion::V1 => 1,
                FederationVersion::V2 => 2,
                // `Auto` resolves to the latest supported federation version.
                FederationVersion::Auto => 2,
            },
            include_federation_directives: options.include_federation_directives,
            infer_ids: options.infer_ids,
            id_strategy: match options.id_strategy {
                IdInferenceStrategy::None => InternalIdInferenceStrategy::None,
                IdInferenceStrategy::CommonPatterns => InternalIdInferenceStrategy::CommonPatterns,
                IdInferenceStrategy::AllStrings => InternalIdInferenceStrategy::AllStrings,
            },
            naming_convention: match options.naming_convention {
                NamingConvention::Preserve => InternalNamingConvention::Preserve,
                NamingConvention::GraphqlIdiomatic => InternalNamingConvention::GraphqlIdiomatic,
            },
            output_format: match options.output_format {
                OutputFormat::Sdl => InternalOutputFormat::Sdl,
                OutputFormat::SdlWithFederationMetadata => {
                    InternalOutputFormat::SdlWithFederationMetadata
                }
                OutputFormat::AstJson => InternalOutputFormat::AstJson,
            },
            fail_on_warning: options.fail_on_warning,
            exclude_types: options.exclude_types,
            exclude_patterns: options.exclude_patterns,
            ..ConversionOptions::default()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::Enum))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[cfg_attr(
    feature = "graphql-server",
    graphql(rename_items = "SCREAMING_SNAKE_CASE")
)]
pub enum FederationVersion {
    None,
    V1,
    #[default]
    V2,
    Auto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::Enum))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[cfg_attr(
    feature = "graphql-server",
    graphql(rename_items = "SCREAMING_SNAKE_CASE")
)]
pub enum NamingConvention {
    Preserve,
    #[default]
    GraphqlIdiomatic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::Enum))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[cfg_attr(
    feature = "graphql-server",
    graphql(rename_items = "SCREAMING_SNAKE_CASE")
)]
pub enum IdInferenceStrategy {
    #[default]
    None,
    CommonPatterns,
    AllStrings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::Enum))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[cfg_attr(
    feature = "graphql-server",
    graphql(rename_items = "SCREAMING_SNAKE_CASE")
)]
pub enum OutputFormat {
    #[default]
    Sdl,
    SdlWithFederationMetadata,
    AstJson,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::SimpleObject))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "graphql-server", graphql(rename_fields = "camelCase"))]
pub struct ConversionResult {
    /// The generated output string.
    /// This contains the SDL string if outputFormat is SDL or SDL_WITH_FEDERATION_METADATA.
    /// This contains a JSON string if outputFormat is AST_JSON.
    pub output: Option<String>,

    pub diagnostics: Vec<Diagnostic>,

    pub success: bool,

    pub error_count: i32,

    pub warning_count: i32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::SimpleObject))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "graphql-server", graphql(rename_fields = "camelCase"))]
pub struct Diagnostic {
    pub severity: DiagnosticSeverity,

    pub kind: Option<DiagnosticKind>,

    pub message: String,

    pub path: Option<Vec<String>>,

    /// The error code or category.
    /// Intended to be stable for programmatic handling (e.g. JSON_SCHEMA_INVALID_REF).
    pub code: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::Enum))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[cfg_attr(
    feature = "graphql-server",
    graphql(rename_items = "SCREAMING_SNAKE_CASE")
)]
pub enum DiagnosticSeverity {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::Enum))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[cfg_attr(
    feature = "graphql-server",
    graphql(rename_items = "SCREAMING_SNAKE_CASE")
)]
pub enum DiagnosticKind {
    JsonSchemaValidation,
    GraphqlValidation,
    Federation,
    Naming,
    Transformation,
    Internal,
    Other,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[cfg_attr(feature = "graphql-server", derive(async_graphql::InputObject))]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "graphql-server", graphql(rename_fields = "camelCase"))]
pub struct ConvertInput {
    pub json_schema: String,

    pub source_name: Option<String>,

    pub options: Option<ConverterOptions>,
}

use crate::api_types::{
    ConversionResult, ConvertInput, ConverterOptions, Diagnostic, DiagnosticSeverity,
};
use crate::types::{ConversionDirection, ConversionOptions};
use crate::Converter;
use async_graphql::{EmptySubscription, Object, Result as GqlResult, Schema};

pub struct QueryRoot;

#[Object]
impl QueryRoot {
    /// Returns the version of the converter service/library.
    async fn version(&self) -> String {
        env!("CARGO_PKG_VERSION").to_string()
    }
}

pub struct MutationRoot;

#[Object]
impl MutationRoot {
    /// Converts a JSON Schema string into GraphQL SDL.
    async fn convert_json_to_graphql(&self, input: ConvertInput) -> GqlResult<ConversionResult> {
        Ok(convert_json_schema(
            &input.json_schema,
            input.options.unwrap_or_default(),
        ))
    }
}

/// Converts a JSON Schema with the given API options and reports the result.
///
/// The API options are mapped onto the internal options by the shared
/// `From<ConverterOptions> for ConversionOptions` implementation, which is
/// the same mapping the WASM binding uses.
fn convert_json_schema(json_schema: &str, options: ConverterOptions) -> ConversionResult {
    let converter = Converter::with_options(ConversionOptions::from(options));

    match converter.convert(json_schema, ConversionDirection::JsonSchemaToGraphQL) {
        Ok(sdl) => ConversionResult {
            output: Some(sdl),
            diagnostics: vec![], // TODO: Capture actual diagnostics if converter supports them
            success: true,
            error_count: 0,
            warning_count: 0,
        },
        Err(e) => ConversionResult {
            output: None,
            diagnostics: vec![Diagnostic {
                severity: DiagnosticSeverity::Error,
                kind: None,
                message: e.to_string(),
                path: None,
                code: None,
            }],
            success: false,
            error_count: 1,
            warning_count: 0,
        },
    }
}

pub type ConverterSchema = Schema<QueryRoot, MutationRoot, EmptySubscription>;

#[must_use]
pub fn create_schema() -> ConverterSchema {
    Schema::build(QueryRoot, MutationRoot, EmptySubscription).finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_convert_json_schema_applies_shared_option_mapping() {
        let json_schema = r#"{
            "type": "object",
            "x-graphql-type-name": "User",
            "description": "A user of the system",
            "properties": {
                "id": { "type": "string" }
            }
        }"#;

        // The default options keep the description.
        let with_defaults = convert_json_schema(json_schema, ConverterOptions::default());
        assert!(with_defaults.success);
        let sdl = with_defaults
            .output
            .expect("conversion should produce output");
        assert!(sdl.contains("A user of the system"));

        // `include_descriptions: false` has to reach the converter, which
        // proves the mutation goes through the shared option mapping.
        let without_descriptions = convert_json_schema(
            json_schema,
            ConverterOptions {
                include_descriptions: false,
                ..ConverterOptions::default()
            },
        );
        assert!(without_descriptions.success);
        let sdl = without_descriptions
            .output
            .expect("conversion should produce output");
        assert!(!sdl.contains("A user of the system"));
    }

    #[test]
    fn test_convert_json_schema_reports_failures() {
        let result = convert_json_schema("not valid json{", ConverterOptions::default());

        assert!(!result.success);
        assert_eq!(result.error_count, 1);
        assert!(result.output.is_none());
        assert_eq!(result.diagnostics.len(), 1);
    }
}

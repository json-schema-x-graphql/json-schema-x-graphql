//! JSON Schema x GraphQL Converter
//!
//! Bidirectional, lossless converter between JSON Schema and GraphQL SDL
//! using standardized `x-graphql-*` extensions.
//!
//! # Features
//!
//! - Convert JSON Schema to GraphQL SDL
//! - Convert GraphQL SDL to JSON Schema
//! - Preserve all metadata via `x-graphql-*` extensions
//! - Support for Apollo Federation directives
//! - WASM-compatible for browser usage
//! - Optional LRU caching for performance
//!
//! # Example
//!
//! ```rust
//! use json_schema_x_graphql::{Converter, ConversionDirection};
//!
//! let converter = Converter::new();
//! let json_schema = r#"{"type": "object", "x-graphql-type-name": "User"}"#;
//!
//! let result = converter.convert(json_schema, ConversionDirection::JsonSchemaToGraphQL);
//! ```

pub mod analysis;
#[cfg(any(feature = "graphql-server", feature = "wasm"))]
pub mod api_types;
pub mod case_conversion;
pub mod ddl;
pub mod diagram;
pub mod directive_filter;
pub mod error;
pub mod federation;
pub mod graphql_ast_json;
pub mod graphql_to_json;
pub mod hints;
pub mod json_to_graphql;
pub mod mapping;
#[cfg(feature = "graphql-server")]
pub mod schema;
pub mod types;
pub mod validation;
pub mod validator;

#[cfg(feature = "wasm")]
pub mod wasm;

pub use error::{ConversionError, Result};
pub use types::{
    ConversionDirection, ConversionOptions, DirectiveFilterMode, IdInferenceStrategy,
    NamingConvention, OutputFormat,
};

#[cfg(feature = "caching")]
use indexmap::IndexMap;
use serde_json::Value as JsonValue;

/// Cache key: the conversion direction plus a hash of the input.
///
/// The hash is only used to *locate* a candidate entry — every candidate is
/// verified byte-for-byte against the requested input before its cached
/// output is handed back (see [`CacheEntry::input`]). A 64-bit hash
/// therefore cannot make two different inputs share a cached result; a
/// collision merely costs one extra conversion.
#[cfg(feature = "caching")]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    direction: ConversionDirection,
    input_hash: u64,
}

#[cfg(feature = "caching")]
impl CacheKey {
    /// Builds the key for `input` converted in `direction`.
    ///
    /// Uses `std::collections::hash_map::DefaultHasher` (SipHash) so no
    /// external dependency is required. Hashing the input bytes avoids the
    /// per-call `String` allocation (and the `{:?}` escaping) that a
    /// `format!`-based key would need.
    fn new(direction: ConversionDirection, input: &str) -> Self {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};

        let mut hasher = DefaultHasher::new();
        input.as_bytes().hash(&mut hasher);

        Self {
            direction,
            input_hash: hasher.finish(),
        }
    }
}

/// A single cached conversion.
#[cfg(feature = "caching")]
struct CacheEntry {
    /// The exact input the cached output was produced from.
    ///
    /// Stored so that a hash collision can never serve the wrong output: a
    /// cached result is only returned when this matches the requested input
    /// byte-for-byte.
    input: String,
    /// The cached conversion output.
    output: String,
}

/// Minimal in-crate LRU cache (avoids an external LRU dependency).
#[cfg(feature = "caching")]
struct SimpleLruCache {
    capacity: usize,
    entries: IndexMap<CacheKey, CacheEntry>,
}

#[cfg(feature = "caching")]
impl SimpleLruCache {
    fn new(capacity: usize) -> Self {
        assert!(capacity > 0, "cache capacity must be greater than zero");
        Self {
            capacity,
            entries: IndexMap::new(),
        }
    }

    /// Returns the cached output for `key` when it was produced from exactly
    /// `input`.
    ///
    /// Returns `None` when the key is unknown or when the stored input
    /// differs from `input` (a hash collision between two distinct inputs).
    fn get(&mut self, key: &CacheKey, input: &str) -> Option<String> {
        let entry = self.entries.get(key)?;
        if entry.input != input {
            // Hash collision with a different input: never serve the cached
            // output, it belongs to another input.
            return None;
        }

        let output = entry.output.clone();
        // Refresh the LRU ordering by moving the entry to the most recent end.
        let entry = self.entries.shift_remove(key)?;
        self.entries.insert(*key, entry);
        Some(output)
    }

    fn put(&mut self, key: CacheKey, input: &str, output: String) {
        self.entries.shift_remove(&key);
        self.entries.insert(
            key,
            CacheEntry {
                input: input.to_owned(),
                output,
            },
        );

        while self.entries.len() > self.capacity {
            if let Some(oldest_key) = self.entries.keys().next().copied() {
                self.entries.shift_remove(&oldest_key);
            } else {
                break;
            }
        }
    }

    fn clear(&mut self) {
        self.entries.clear();
    }
}

/// Main converter struct
pub struct Converter {
    options: ConversionOptions,
    #[cfg(feature = "caching")]
    cache: std::sync::Mutex<SimpleLruCache>,
}

impl Converter {
    /// Create a new converter with default options
    #[must_use]
    pub fn new() -> Self {
        Self::with_options(ConversionOptions::default())
    }

    /// Create a new converter with custom options
    #[must_use]
    pub fn with_options(options: ConversionOptions) -> Self {
        Self {
            options,
            #[cfg(feature = "caching")]
            cache: std::sync::Mutex::new(SimpleLruCache::new(100)),
        }
    }

    /// Convert between JSON Schema and GraphQL SDL
    ///
    /// When the opt-in `caching` feature is enabled, repeated conversions of
    /// the same input are served from an in-crate LRU cache. The cache key is
    /// the conversion direction plus a hash of the input, and every cache hit
    /// is verified against the exact input, so a cached result is always
    /// identical to the uncached one.
    pub fn convert(&self, input: &str, direction: ConversionDirection) -> Result<String> {
        self.options.validate()?;

        #[cfg(feature = "caching")]
        let cache_key = CacheKey::new(direction, input);

        #[cfg(feature = "caching")]
        {
            if let Ok(mut cache) = self.cache.lock() {
                if let Some(cached) = cache.get(&cache_key, input) {
                    return Ok(cached);
                }
            }
        }

        let result = match direction {
            ConversionDirection::JsonSchemaToGraphQL => self.json_schema_to_graphql(input)?,
            ConversionDirection::GraphQLToJsonSchema => self.graphql_to_json_schema(input)?,
        };

        #[cfg(feature = "caching")]
        {
            if let Ok(mut cache) = self.cache.lock() {
                cache.put(cache_key, input, result.clone());
            }
        }

        Ok(result)
    }

    /// Convert JSON Schema to GraphQL SDL
    pub fn json_schema_to_graphql(&self, json_schema: &str) -> Result<String> {
        self.options.validate()?;

        #[cfg(feature = "telemetry")]
        let _span = {
            use opentelemetry::trace::Tracer;
            let tracer = opentelemetry::global::tracer("json-schema-x-graphql");
            tracer.start("json_schema_to_graphql")
        };

        #[cfg(not(target_arch = "wasm32"))]
        let mut schema: JsonValue = {
            let mut bytes = json_schema.as_bytes().to_vec();
            simd_json::from_slice(&mut bytes)
                .map_err(|e| ConversionError::InvalidJsonSchema(e.to_string()))?
        };

        #[cfg(target_arch = "wasm32")]
        let mut schema: JsonValue = serde_json::from_str(json_schema)
            .map_err(|e| ConversionError::InvalidJsonSchema(e.to_string()))?;

        let mut warned = false;
        json_to_graphql::normalize_federation_extensions(&mut schema, &mut warned);

        if self.options.validate {
            validator::validate_json_schema(&schema)?;
        }

        let graphql_sdl = json_to_graphql::convert(&schema, &self.options)?;

        // Apply directive filtering if mode is not All
        let graphql_sdl = if self.options.directive_filter_mode != types::DirectiveFilterMode::All {
            directive_filter::filter_sdl_directives(
                &graphql_sdl,
                &self.options.directive_filter_mode,
            )
        } else {
            graphql_sdl
        };

        // Apply x-graphql-* hint post-processing (scalars, operations, pagination)
        let graphql_sdl = hints::apply_hints(&graphql_sdl, &schema);

        match self.options.output_format {
            types::OutputFormat::AstJson => graphql_ast_json::sdl_to_ast_json(&graphql_sdl),
            _ => Ok(graphql_sdl),
        }
    }

    /// Convert GraphQL SDL to JSON Schema
    pub fn graphql_to_json_schema(&self, graphql_sdl: &str) -> Result<String> {
        self.options.validate()?;

        #[cfg(feature = "telemetry")]
        let _span = {
            use opentelemetry::trace::Tracer;
            let tracer = opentelemetry::global::tracer("json-schema-x-graphql");
            tracer.start("graphql_to_json_schema")
        };

        if self.options.validate {
            validator::validate_graphql_sdl(graphql_sdl)?;
        }

        // graphql_to_json::convert already returns a pretty-printed JSON string
        graphql_to_json::convert(graphql_sdl, &self.options)
    }

    /// Get current options
    pub fn options(&self) -> &ConversionOptions {
        &self.options
    }

    /// Clear cache (only available with caching feature)
    #[cfg(feature = "caching")]
    pub fn clear_cache(&self) {
        if let Ok(mut cache) = self.cache.lock() {
            cache.clear();
        }
    }
}

impl Default for Converter {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_converter_creation() {
        let converter = Converter::new();
        assert!(converter.options().validate);
    }

    #[test]
    fn test_converter_with_options() {
        let options = ConversionOptions {
            validate: false,
            include_descriptions: true,
            preserve_field_order: true,
            federation_version: 2,
            infer_ids: false,
            naming_convention: types::NamingConvention::GraphqlIdiomatic,
            exclude_types: vec![],
            exclude_patterns: vec![],
            ..Default::default()
        };
        let converter = Converter::with_options(options);
        assert!(!converter.options().validate);
    }

    #[test]
    fn test_simple_json_to_graphql() {
        let converter = Converter::new();
        let json_schema = r#"{
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "x-graphql-type-name": "User",
            "properties": {
                "id": {
                    "type": "string",
                    "x-graphql-type": "ID!"
                },
                "name": {
                    "type": "string"
                }
            }
        }"#;

        let result = converter.json_schema_to_graphql(json_schema);
        assert!(result.is_ok());
        let graphql = result.unwrap();
        assert!(graphql.contains("type User"));
        assert!(graphql.contains("id: ID!"));
    }

    #[test]
    fn test_invalid_json_schema() {
        let converter = Converter::new();
        let invalid_json = "not valid json{";

        let result = converter.json_schema_to_graphql(invalid_json);
        assert!(result.is_err());
    }

    #[cfg(all(not(target_arch = "wasm32"), feature = "telemetry"))]
    #[test]
    fn test_opentelemetry_instrumentation() {
        use opentelemetry_sdk::trace::SdkTracerProvider;

        // Initialize a local trace provider
        let provider = SdkTracerProvider::builder().build();
        opentelemetry::global::set_tracer_provider(provider);

        let converter = Converter::new();
        let json_schema = r#"{
            "type": "object",
            "x-graphql-type-name": "User"
        }"#;

        let result = converter.json_schema_to_graphql(json_schema);
        assert!(result.is_ok());
    }

    #[cfg(feature = "caching")]
    #[test]
    fn test_caching() {
        let converter = Converter::new();
        let json_schema = r#"{
            "type": "object",
            "x-graphql-type-name": "User"
        }"#;

        // First call
        let result1 = converter.convert(json_schema, ConversionDirection::JsonSchemaToGraphQL);
        assert!(result1.is_ok());

        // Second call should hit cache
        let result2 = converter.convert(json_schema, ConversionDirection::JsonSchemaToGraphQL);
        assert!(result2.is_ok());
        assert_eq!(result1.unwrap(), result2.unwrap());

        // Clear cache
        converter.clear_cache();
    }

    #[cfg(feature = "caching")]
    #[test]
    fn test_cached_result_matches_uncached_result() {
        let converter = Converter::new();
        let json_schema = r#"{
            "type": "object",
            "x-graphql-type-name": "User",
            "properties": {
                "id": { "type": "string", "x-graphql-type": "ID!" },
                "name": { "type": "string" }
            }
        }"#;

        // The direct methods bypass the cache, so they act as the reference
        // for what the cached path has to reproduce.
        let uncached = converter
            .json_schema_to_graphql(json_schema)
            .expect("conversion should succeed");
        let cached = converter
            .convert(json_schema, ConversionDirection::JsonSchemaToGraphQL)
            .expect("conversion should succeed");

        assert_eq!(uncached, cached);

        // A second call comes from the cache and must still match.
        let cached_again = converter
            .convert(json_schema, ConversionDirection::JsonSchemaToGraphQL)
            .expect("conversion should succeed");
        assert_eq!(uncached, cached_again);
    }

    #[cfg(feature = "caching")]
    #[test]
    fn test_cache_does_not_confuse_distinct_inputs() {
        let converter = Converter::new();
        // Both inputs share a long prefix; only the trailing part differs.
        let input_a = r#"{"type":"object","x-graphql-type-name":"Widget","properties":{"id":{"type":"string"},"alpha":{"type":"string"}}}"#;
        let input_b = r#"{"type":"object","x-graphql-type-name":"Widget","properties":{"id":{"type":"string"},"beta":{"type":"integer"}}}"#;

        let result_a = converter
            .convert(input_a, ConversionDirection::JsonSchemaToGraphQL)
            .expect("conversion should succeed");
        let result_b = converter
            .convert(input_b, ConversionDirection::JsonSchemaToGraphQL)
            .expect("conversion should succeed");

        assert_ne!(
            result_a, result_b,
            "distinct inputs must not share a result"
        );
        assert!(result_a.contains("alpha: String"));
        assert!(result_b.contains("beta: Int"));

        // Re-reading both inputs from the cache keeps them apart.
        let result_a_cached = converter
            .convert(input_a, ConversionDirection::JsonSchemaToGraphQL)
            .expect("conversion should succeed");
        let result_b_cached = converter
            .convert(input_b, ConversionDirection::JsonSchemaToGraphQL)
            .expect("conversion should succeed");
        assert_eq!(result_a, result_a_cached);
        assert_eq!(result_b, result_b_cached);
        assert_ne!(result_a_cached, result_b_cached);
    }

    #[cfg(feature = "caching")]
    #[test]
    fn test_cache_rejects_entry_of_a_different_input() {
        // A hash collision must never serve the output of another input:
        // the stored input is compared before the cached output is used.
        let mut cache = SimpleLruCache::new(4);
        let key = CacheKey::new(ConversionDirection::JsonSchemaToGraphQL, "input");
        cache.put(key, "input", "cached output".to_owned());

        assert_eq!(
            cache.get(&key, "input").as_deref(),
            Some("cached output"),
            "the matching input hits the cache"
        );
        assert!(
            cache.get(&key, "different input").is_none(),
            "a different input must not be served from the cache"
        );
    }

    #[cfg(feature = "caching")]
    #[test]
    fn test_cache_key_distinguishes_direction_and_input() {
        let a = CacheKey::new(ConversionDirection::JsonSchemaToGraphQL, "same");
        let b = CacheKey::new(ConversionDirection::GraphQLToJsonSchema, "same");
        let c = CacheKey::new(ConversionDirection::JsonSchemaToGraphQL, "other");

        assert_ne!(a, b, "the direction is part of the key");
        assert_ne!(a, c, "the input is part of the key");
    }
}

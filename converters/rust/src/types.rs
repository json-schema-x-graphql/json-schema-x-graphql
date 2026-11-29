//! Core types for JSON Schema x GraphQL conversion

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt;

/// Direction of conversion
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[non_exhaustive]
pub enum ConversionDirection {
    /// Convert from JSON Schema to GraphQL SDL
    JsonSchemaToGraphQL,
    /// Convert from GraphQL SDL to JSON Schema
    GraphQLToJsonSchema,
}

/// Options for conversion.
///
/// # Exclusion presets
///
/// The three exclusion lists below ship with opinionated, easy-to-overlook
/// defaults. Three presets are provided so the intended behaviour is explicit
/// at the call site:
///
/// | Preset | `exclude_types` | `exclude_patterns` | `exclude_type_suffixes` |
/// |--------|-----------------|-------------------|-------------------------|
/// | [`ConversionOptions::default()`] | `Query`, `Mutation`, `Subscription`, `PageInfo` | *(empty)* | `Filter`, `Sort`, `SortInput`, `FilterInput`, `Connection`, `Edge`, `Payload`, `Args` |
/// | [`ConversionOptions::minimal()`] | *(empty)* | *(empty)* | *(empty)* |
/// | [`ConversionOptions::permissive()`] | `Query`, `Mutation`, `Subscription`, `PageInfo` | *(empty)* | `Filter`, `Sort`, `SortInput`, `FilterInput`, `Connection`, `Edge`, `Payload`, `Args` |
///
/// - [`ConversionOptions::default()`] and [`ConversionOptions::permissive()`]
///   currently produce the same configuration. `permissive()` exists so a
///   call site can spell out "apply the crate's standard exclusions" instead
///   of relying on an implicit default.
/// - [`ConversionOptions::minimal()`] excludes **nothing**: every type name,
///   regex pattern and type suffix found in the input schema is converted.
///   Introspection types (names starting with `__`) are always excluded and
///   are not affected by any of these options.
///
/// # Example
///
/// ```rust
/// use json_schema_x_graphql::ConversionOptions;
///
/// // Convert every type in the schema, including `Query` and `*Connection`.
/// let options = ConversionOptions::minimal();
/// assert!(options.exclude_types.is_empty());
/// assert!(options.exclude_type_suffixes.is_empty());
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionOptions {
    /// Whether to validate input before conversion
    pub validate: bool,
    /// Whether to include description fields
    pub include_descriptions: bool,
    /// Whether to preserve field order from source
    pub preserve_field_order: bool,
    /// Apollo Federation version (0 = none, 1, or 2)
    pub federation_version: u8,
    /// Whether to include federation directives in output
    pub include_federation_directives: bool,
    /// Whether to automatically infer ID scalar for fields named "id", "_id", etc.
    pub infer_ids: bool,
    /// Strategy for ID inference (supersedes infer_ids when not None)
    pub id_strategy: IdInferenceStrategy,
    /// Strategy for naming GraphQL types and fields
    pub naming_convention: NamingConvention,
    /// Desired output format
    pub output_format: OutputFormat,
    /// Treat warnings as errors
    pub fail_on_warning: bool,
    /// Type names excluded from generation.
    ///
    /// Defaults to `["Query", "Mutation", "Subscription", "PageInfo"]`.
    /// `Query`, `Mutation` and `Subscription` are only skipped while
    /// [`include_operational_types`][Self::include_operational_types] is
    /// `false`; `PageInfo` is skipped whenever it is listed here.
    /// Use [`ConversionOptions::minimal()`] to disable name exclusions.
    pub exclude_types: Vec<String>,
    /// Regular expressions matched against type names to exclude them.
    ///
    /// Defaults to an empty list, i.e. no pattern-based exclusions.
    /// Use [`ConversionOptions::minimal()`] to disable pattern exclusions.
    pub exclude_patterns: Vec<String>,
    /// Type-name suffixes excluded from generation.
    ///
    /// Defaults to `["Filter", "Sort", "SortInput", "FilterInput",
    /// "Connection", "Edge", "Payload", "Args"]`. A type is excluded when its
    /// name ends with any one of these suffixes.
    /// Use [`ConversionOptions::minimal()`] to disable suffix exclusions.
    pub exclude_type_suffixes: Vec<String>,
    /// Whether to include operational types (Query, Mutation, Subscription) even if excluded by default
    pub include_operational_types: bool,
    /// Threshold in characters for descriptions to become block strings
    pub description_block_threshold: usize,
    /// Whether to emit empty object types (no fields)
    pub emit_empty_types: bool,
    /// Maximum number of properties for anonymous objects to be inlined as JSON
    pub inline_object_threshold: usize,
    /// Strategy for naming types derived from $ref values
    pub ref_naming: RefNaming,
    /// Directive filtering mode for SDL output.
    /// Controls which directives are included in generated SDL.
    pub directive_filter_mode: DirectiveFilterMode,
}

impl Default for ConversionOptions {
    /// Builds the crate's standard options.
    ///
    /// See the [`ConversionOptions`] documentation for the exact contents of
    /// the exclusion lists. The result is identical to
    /// [`ConversionOptions::permissive()`].
    fn default() -> Self {
        Self {
            validate: true,
            include_descriptions: true,
            preserve_field_order: true,
            federation_version: 2,
            include_federation_directives: true,
            infer_ids: false,
            id_strategy: IdInferenceStrategy::None,
            naming_convention: NamingConvention::GraphqlIdiomatic,
            output_format: OutputFormat::Sdl,
            fail_on_warning: false,
            exclude_types: vec![
                "Query".to_string(),
                "Mutation".to_string(),
                "Subscription".to_string(),
                "PageInfo".to_string(),
            ],
            exclude_patterns: vec![],
            exclude_type_suffixes: vec![
                "Filter".to_string(),
                "Sort".to_string(),
                "SortInput".to_string(),
                "FilterInput".to_string(),
                "Connection".to_string(),
                "Edge".to_string(),
                "Payload".to_string(),
                "Args".to_string(),
            ],
            include_operational_types: false,
            description_block_threshold: 80,
            emit_empty_types: false,
            inline_object_threshold: 3,
            ref_naming: RefNaming::Basename,
            directive_filter_mode: DirectiveFilterMode::All,
        }
    }
}

impl ConversionOptions {
    /// Options that exclude **nothing**.
    ///
    /// All three exclusion lists (`exclude_types`, `exclude_patterns` and
    /// `exclude_type_suffixes`) are empty, so every type in the input schema
    /// is converted — including the operational types `Query`, `Mutation` and
    /// `Subscription`, the `PageInfo` type and any type whose name ends with
    /// `Filter`, `Sort`, `SortInput`, `FilterInput`, `Connection`, `Edge`,
    /// `Payload` or `Args`.
    ///
    /// Every other option keeps its [`Default`] value. Introspection types
    /// (names starting with `__`) are always excluded, regardless of this
    /// option.
    ///
    /// # Example
    ///
    /// ```rust
    /// use json_schema_x_graphql::ConversionOptions;
    ///
    /// let options = ConversionOptions::minimal();
    /// assert!(options.exclude_types.is_empty());
    /// assert!(options.exclude_patterns.is_empty());
    /// assert!(options.exclude_type_suffixes.is_empty());
    /// ```
    #[must_use]
    pub fn minimal() -> Self {
        Self {
            exclude_types: Vec::new(),
            exclude_patterns: Vec::new(),
            exclude_type_suffixes: Vec::new(),
            ..Self::default()
        }
    }

    /// Options that apply the crate's standard exclusion lists.
    ///
    /// This is currently identical to [`ConversionOptions::default()`]:
    ///
    /// - `exclude_types`: `Query`, `Mutation`, `Subscription`, `PageInfo`
    /// - `exclude_patterns`: *(empty)*
    /// - `exclude_type_suffixes`: `Filter`, `Sort`, `SortInput`,
    ///   `FilterInput`, `Connection`, `Edge`, `Payload`, `Args`
    ///
    /// Use it when the intent is "the standard exclusions" rather than
    /// "whatever the default happens to be"; the two presets are free to
    /// diverge in a future release without breaking call sites.
    ///
    /// # Example
    ///
    /// ```rust
    /// use json_schema_x_graphql::ConversionOptions;
    ///
    /// let options = ConversionOptions::permissive();
    /// assert!(options.exclude_types.contains(&"Query".to_string()));
    /// ```
    #[must_use]
    pub fn permissive() -> Self {
        Self::default()
    }

    /// Validate that all option values are within their documented contracts.
    ///
    /// # Errors
    ///
    /// Returns `UnsupportedFeature` if `federation_version` is not 0, 1, or 2.
    pub fn validate(&self) -> crate::Result<()> {
        if self.federation_version > 2 {
            return Err(crate::ConversionError::UnsupportedFeature(format!(
                "federation_version must be 0, 1, or 2, got {}",
                self.federation_version
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[non_exhaustive]
pub enum IdInferenceStrategy {
    None,
    CommonPatterns,
    AllStrings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[non_exhaustive]
pub enum OutputFormat {
    Sdl,
    SdlWithFederationMetadata,
    AstJson,
}

/// Strategies for deriving names from $ref values
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RefNaming {
    Basename,
    FileAndPath,
    Hash,
}

/// Filter mode for GraphQL directives in SDL output.
///
/// Controls which directives are included in generated SDL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[non_exhaustive]
pub enum DirectiveFilterMode {
    /// Include all directives.
    All,
    /// Only include GraphQL spec-level directives (@deprecated, @skip, @include).
    /// Strips federation, custom, and infrastructure directives.
    ViewerFriendly,
    /// Include everything except draft/unstable directives.
    ExcludeDraft,
    /// User-provided exclusion list of directive names to omit.
    Custom(Vec<String>),
}

/// Naming conventions for generated GraphQL artifacts
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub enum NamingConvention {
    /// Preserve the exact casing from the JSON Schema
    Preserve,
    /// Enforce GraphQL idioms: PascalCase for Types, camelCase for fields
    GraphqlIdiomatic,
}

/// A GraphQL scalar type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GqlScalar {
    /// The built-in `String` scalar.
    String,
    /// The built-in `Int` scalar.
    Int,
    /// The built-in `Float` scalar.
    Float,
    /// The built-in `Boolean` scalar.
    Boolean,
    /// The built-in `ID` scalar.
    Id,
    /// A user-defined scalar, identified by its type name.
    Custom(String),
}

/// A GraphQL type reference.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GqlType {
    /// A named type, either a built-in scalar or a custom scalar.
    Scalar(GqlScalar),
    /// A list of the wrapped type.
    List(Box<GqlType>),
    /// A non-null wrapper around the wrapped type.
    NonNull(Box<GqlType>),
}

/// A GraphQL input value (literal or variable reference).
#[derive(Debug, Clone, PartialEq)]
pub enum GqlValue {
    /// A reference to a variable, rendered as `$name`.
    Variable(String),
    /// An `Int` literal.
    Int(i64),
    /// A `Float` literal.
    Float(f64),
    /// A `String` literal, rendered with GraphQL string escaping.
    String(String),
    /// A `Boolean` literal.
    Boolean(bool),
    /// The `null` literal.
    Null,
    /// An enum value, rendered as a bare name.
    Enum(String),
    /// A list literal.
    List(Vec<GqlValue>),
    /// An input-object literal. Fields are rendered in sorted key order so the
    /// output is deterministic.
    Object(HashMap<String, GqlValue>),
}

impl fmt::Display for GqlScalar {
    /// Renders the scalar using its GraphQL spelling.
    ///
    /// The built-in scalars render as `String`, `Int`, `Float`, `Boolean` and
    /// `ID`; a custom scalar renders as its type name.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self {
            Self::String => "String",
            Self::Int => "Int",
            Self::Float => "Float",
            Self::Boolean => "Boolean",
            Self::Id => "ID",
            Self::Custom(name) => name.as_str(),
        };
        f.write_str(name)
    }
}

impl fmt::Display for GqlType {
    /// Renders the type in GraphQL type-reference syntax.
    ///
    /// For example `String`, `[String]` or `[String!]!`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Scalar(scalar) => write!(f, "{scalar}"),
            Self::List(inner) => write!(f, "[{inner}]"),
            Self::NonNull(inner) => write!(f, "{inner}!"),
        }
    }
}

impl fmt::Display for GqlValue {
    /// Renders the value as a GraphQL literal.
    ///
    /// Variables render as `$name`, strings are quoted and escaped using the
    /// GraphQL string grammar, numbers render as `Int`/`Float` literals,
    /// booleans and `null` use their GraphQL spellings, lists render as
    /// `[a, b]` and input objects as `{key: value}` with sorted keys.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Variable(name) => write!(f, "${name}"),
            Self::Int(value) => write!(f, "{value}"),
            Self::Float(value) => f.write_str(&format_graphql_float(*value)),
            Self::String(value) => write!(f, "\"{}\"", escape_graphql_string(value)),
            Self::Boolean(value) => write!(f, "{value}"),
            Self::Null => f.write_str("null"),
            Self::Enum(name) => f.write_str(name),
            Self::List(items) => {
                f.write_str("[")?;
                for (index, item) in items.iter().enumerate() {
                    if index > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{item}")?;
                }
                f.write_str("]")
            }
            Self::Object(fields) => {
                f.write_str("{")?;
                let mut names: Vec<&String> = fields.keys().collect();
                names.sort();
                for (index, name) in names.iter().enumerate() {
                    if index > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{name}: {}", fields[*name])?;
                }
                f.write_str("}")
            }
        }
    }
}

/// Renders a float as a GraphQL `Float` literal.
///
/// GraphQL distinguishes `Int` from `Float` literals by the presence of a
/// fractional part, so an integral value such as `1.0` is rendered as `1.0`
/// rather than `1`. Non-finite values have no GraphQL spelling and are
/// rendered using Rust's own representation.
fn format_graphql_float(value: f64) -> String {
    if !value.is_finite() {
        return value.to_string();
    }
    let rendered = value.to_string();
    if rendered.contains('.') || rendered.contains('e') || rendered.contains('E') {
        rendered
    } else {
        format!("{rendered}.0")
    }
}

/// Escapes a string for inclusion in a GraphQL `StringValue` literal.
fn escape_graphql_string(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '"' => escaped.push_str("\\\""),
            '\\' => escaped.push_str("\\\\"),
            '\n' => escaped.push_str("\\n"),
            '\r' => escaped.push_str("\\r"),
            '\t' => escaped.push_str("\\t"),
            '\u{08}' => escaped.push_str("\\b"),
            '\u{0c}' => escaped.push_str("\\f"),
            c if (c as u32) < 0x20 => {
                escaped.push_str(&format!("\\u{:04X}", c as u32));
            }
            c => escaped.push(c),
        }
    }
    escaped
}

/// GraphQL type information
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphQLType {
    /// Type name (e.g., "String", "User")
    pub name: String,
    /// Whether the type is required (non-null)
    pub required: bool,
    /// Whether the type is a list
    pub is_list: bool,
    /// Whether the list items are required (for lists only)
    pub list_item_required: bool,
}

impl GraphQLType {
    /// Create a new GraphQL type
    #[must_use]
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            required: false,
            is_list: false,
            list_item_required: false,
        }
    }

    /// Make this type required (non-null)
    #[must_use]
    pub fn required(mut self) -> Self {
        self.required = true;
        self
    }

    /// Make this type a list
    #[must_use]
    pub fn list(mut self) -> Self {
        self.is_list = true;
        self
    }

    /// Make list items required
    #[must_use]
    pub fn list_item_required(mut self) -> Self {
        self.list_item_required = true;
        self
    }

    /// Convert to GraphQL SDL notation
    #[must_use]
    pub fn to_sdl(&self) -> String {
        let mut result = String::new();

        if self.is_list {
            result.push('[');
            result.push_str(&self.name);
            if self.list_item_required {
                result.push('!');
            }
            result.push(']');
        } else {
            result.push_str(&self.name);
        }

        if self.required {
            result.push('!');
        }

        result
    }

    /// Parse from GraphQL SDL notation
    pub fn from_sdl(sdl: &str) -> Result<Self, String> {
        let mut chars = sdl.trim().chars().peekable();
        let mut is_list = false;
        let mut list_item_required = false;
        let mut name = String::new();
        let mut required = false;

        // Check for list
        if chars.peek() == Some(&'[') {
            is_list = true;
            chars.next(); // consume '['

            // Read type name
            let mut closed = false;
            while let Some(&ch) = chars.peek() {
                if ch == '!' {
                    list_item_required = true;
                    chars.next();
                } else if ch == ']' {
                    chars.next();
                    closed = true;
                    break;
                } else {
                    name.push(ch);
                    chars.next();
                }
            }
            // Without this the loop simply ran out of input, so `"[String"`
            // was reported as a list type rather than rejected.
            if !closed {
                return Err(format!("Unclosed list type: missing ']' in '{sdl}'"));
            }
        } else {
            // Not a list, read type name
            while let Some(&ch) = chars.peek() {
                if ch == '!' {
                    break;
                } else {
                    name.push(ch);
                    chars.next();
                }
            }
        }

        // Consume the single trailing `!` that marks a non-null type.
        if chars.next() == Some('!') {
            required = true;
        }

        // Whatever is left over is not part of type notation. Previously it was
        // dropped on the floor, so `"String!!"` and `"Int extra"` parsed fine.
        if chars.peek().is_some() {
            let rest: String = chars.collect();
            return Err(format!("Trailing characters after type: '{}'", rest.trim()));
        }

        let name = name.trim().to_string();
        if name.is_empty() {
            return Err("Empty type name".to_string());
        }
        // Nested lists (`[[String]]`) used to land in `name` verbatim.
        if !crate::validator::is_valid_graphql_name(&name) {
            return Err(format!("Invalid GraphQL type name: '{name}'"));
        }

        Ok(Self {
            name,
            required,
            is_list,
            list_item_required,
        })
    }
}

/// GraphQL field argument
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphQLArgument {
    /// Argument name
    pub name: String,
    /// Argument type
    pub type_info: GraphQLType,
    /// Optional description
    pub description: Option<String>,
    /// Optional default value
    pub default_value: Option<String>,
}

/// GraphQL field definition
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphQLField {
    /// Field name
    pub name: String,
    /// Field type
    pub type_info: GraphQLType,
    /// Optional description
    pub description: Option<String>,
    /// Field arguments
    pub arguments: Vec<GraphQLArgument>,
    /// Directives applied to this field
    pub directives: Vec<GraphQLDirective>,
}

/// GraphQL directive
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphQLDirective {
    /// Directive name (without @)
    pub name: String,
    /// Directive arguments
    pub arguments: HashMap<String, String>,
}

impl GraphQLDirective {
    /// Create a new directive
    #[must_use]
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            arguments: HashMap::new(),
        }
    }

    /// Add an argument to the directive
    #[must_use]
    pub fn with_arg(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.arguments.insert(key.into(), value.into());
        self
    }

    /// Convert to SDL notation
    #[must_use]
    pub fn to_sdl(&self) -> String {
        let mut result = format!("@{}", self.name);

        if !self.arguments.is_empty() {
            result.push('(');
            let args: Vec<String> = self
                .arguments
                .iter()
                .map(|(k, v)| format!("{k}: {v}"))
                .collect();
            result.push_str(&args.join(", "));
            result.push(')');
        }

        result
    }
}

/// GraphQL type definition (Object, Interface, etc.)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphQLTypeDefinition {
    /// Type kind
    pub kind: GraphQLTypeKind,
    /// Type name
    pub name: String,
    /// Optional description
    pub description: Option<String>,
    /// Fields (for objects and interfaces)
    pub fields: Vec<GraphQLField>,
    /// Interfaces this type implements
    pub implements: Vec<String>,
    /// Directives applied to this type
    pub directives: Vec<GraphQLDirective>,
    /// Enum values (for enums only)
    pub enum_values: Vec<GraphQLEnumValue>,
    /// Union member types (for unions only)
    pub union_types: Vec<String>,
}

/// GraphQL type kind
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub enum GraphQLTypeKind {
    Object,
    Interface,
    Enum,
    Union,
    InputObject,
    Scalar,
}

/// GraphQL enum value
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphQLEnumValue {
    /// Value name
    pub name: String,
    /// Optional description
    pub description: Option<String>,
    /// Directives applied to this enum value
    pub directives: Vec<GraphQLDirective>,
}

/// JSON Schema property definition
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonSchemaProperty {
    /// Property name (snake_case)
    pub name: String,
    /// JSON Schema type
    pub schema_type: JsonSchemaType,
    /// Optional description
    pub description: Option<String>,
    /// GraphQL field name (camelCase)
    pub graphql_name: Option<String>,
    /// GraphQL type override
    pub graphql_type: Option<String>,
    /// Whether this property is required
    pub required: bool,
}

/// JSON Schema type
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum JsonSchemaType {
    String,
    Number,
    Integer,
    Boolean,
    Object,
    Array,
    Null,
}

impl JsonSchemaType {
    /// Convert from JSON Schema type string
    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "string" => Some(Self::String),
            "number" => Some(Self::Number),
            "integer" => Some(Self::Integer),
            "boolean" => Some(Self::Boolean),
            "object" => Some(Self::Object),
            "array" => Some(Self::Array),
            "null" => Some(Self::Null),
            _ => None,
        }
    }

    /// Convert to JSON Schema type string
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::String => "string",
            Self::Number => "number",
            Self::Integer => "integer",
            Self::Boolean => "boolean",
            Self::Object => "object",
            Self::Array => "array",
            Self::Null => "null",
        }
    }

    /// Get corresponding GraphQL scalar type
    #[must_use]
    pub fn to_graphql_scalar(&self) -> Option<&'static str> {
        match self {
            Self::String => Some("String"),
            Self::Number => Some("Float"),
            Self::Integer => Some("Int"),
            Self::Boolean => Some("Boolean"),
            Self::Object => None, // Objects are custom types
            Self::Array => None,  // Arrays are lists
            Self::Null => None,   // Null is not directly representable
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_graphql_type_to_sdl() {
        let type_info = GraphQLType::new("String").required();
        assert_eq!(type_info.to_sdl(), "String!");

        let list_type = GraphQLType::new("String").list().required();
        assert_eq!(list_type.to_sdl(), "[String]!");

        let required_list = GraphQLType::new("String")
            .list()
            .list_item_required()
            .required();
        assert_eq!(required_list.to_sdl(), "[String!]!");
    }

    #[test]
    fn test_graphql_type_from_sdl() {
        let result = GraphQLType::from_sdl("String!").unwrap();
        assert_eq!(result.name, "String");
        assert!(result.required);
        assert!(!result.is_list);

        let list_result = GraphQLType::from_sdl("[String]!").unwrap();
        assert_eq!(list_result.name, "String");
        assert!(list_result.required);
        assert!(list_result.is_list);
        assert!(!list_result.list_item_required);

        let required_list = GraphQLType::from_sdl("[String!]!").unwrap();
        assert_eq!(required_list.name, "String");
        assert!(required_list.required);
        assert!(required_list.is_list);
        assert!(required_list.list_item_required);
    }

    #[test]
    fn test_directive_to_sdl() {
        let directive = GraphQLDirective::new("key").with_arg("fields", "\"id\"");
        assert_eq!(directive.to_sdl(), "@key(fields: \"id\")");

        let simple = GraphQLDirective::new("deprecated");
        assert_eq!(simple.to_sdl(), "@deprecated");
    }

    #[test]
    fn test_json_schema_type_conversion() {
        assert_eq!(
            JsonSchemaType::parse("string"),
            Some(JsonSchemaType::String)
        );
        assert_eq!(JsonSchemaType::String.as_str(), "string");
        assert_eq!(JsonSchemaType::String.to_graphql_scalar(), Some("String"));
        assert_eq!(JsonSchemaType::Number.to_graphql_scalar(), Some("Float"));
        assert_eq!(JsonSchemaType::Integer.to_graphql_scalar(), Some("Int"));
    }
}

//! Validation utilities for JSON Schema and GraphQL SDL

use crate::error::{ConversionError, Result};
use regex::Regex;
use serde_json::Value as JsonValue;
use std::sync::OnceLock;

/// Whether `name` is a legal GraphQL Name (`[_A-Za-z][_0-9A-Za-z]*`).
pub(crate) fn is_valid_graphql_name(name: &str) -> bool {
    let mut chars = name.chars();
    if let Some(first) = chars.next() {
        if first == '_' || first.is_ascii_alphabetic() {
            return chars.all(|c| c == '_' || c.is_ascii_alphanumeric());
        }
    }
    false
}

fn is_valid_graphql_type(type_str: &str) -> bool {
    if type_str.is_empty() {
        return false;
    }
    let mut s = type_str;
    if s.ends_with('!') {
        s = &s[..s.len() - 1];
    }
    if s.starts_with('[') && s.ends_with(']') {
        s = &s[1..s.len() - 1];
        if s.ends_with('!') {
            s = &s[..s.len() - 1];
        }
    }
    is_valid_graphql_name(s)
}

/// Regex for valid URLs.
///
/// The pattern requires a host: `http://` and `http:///path` are rejected.
/// A hand-written pattern is used instead of `url::Url::parse` because the
/// `url` crate is an optional dependency that is only available with the
/// `cli` feature, and validation must behave identically in every build.
fn url_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"^https?://[a-zA-Z0-9.-]+(?::[0-9]+)?(?:[/?#][^\s]*)?$").unwrap()
    })
}

/// Validate a GraphQL name
pub fn validate_graphql_name(name: &str) -> Result<()> {
    if name.is_empty() {
        return Err(ConversionError::invalid_name(name, "name cannot be empty"));
    }

    if !is_valid_graphql_name(name) {
        return Err(ConversionError::invalid_name(
            name,
            "name must match /^[_A-Za-z][_0-9A-Za-z]*$/",
        ));
    }

    // Check for GraphQL reserved names
    if is_reserved_name(name) {
        return Err(ConversionError::invalid_name(
            name,
            "name is reserved by GraphQL specification",
        ));
    }

    Ok(())
}

/// Check if a name is reserved by GraphQL
fn is_reserved_name(name: &str) -> bool {
    // Names starting with __ are reserved
    name.starts_with("__")
}

/// Validate a GraphQL type reference
pub fn validate_graphql_type(type_str: &str) -> Result<()> {
    if type_str.is_empty() {
        return Err(ConversionError::InvalidType(
            "type cannot be empty".to_string(),
        ));
    }

    if !is_valid_graphql_type(type_str) {
        return Err(ConversionError::InvalidType(format!(
            "invalid GraphQL type format: {type_str}"
        )));
    }

    Ok(())
}

/// Validate federation field selection syntax
pub fn validate_federation_fields(fields: &str) -> Result<()> {
    if fields.is_empty() {
        return Err(ConversionError::FederationError(
            "fields selection cannot be empty".to_string(),
        ));
    }

    // Basic validation - more complex parsing would be needed for full support
    if !fields.chars().all(|c| {
        c.is_alphanumeric() || c == '_' || c == ' ' || c == '"' || c == ',' || c == '{' || c == '}'
    }) {
        return Err(ConversionError::FederationError(format!(
            "invalid characters in fields selection: {fields}"
        )));
    }

    Ok(())
}

/// Validate a URL
pub fn validate_url(url: &str) -> Result<()> {
    if !url_regex().is_match(url) {
        return Err(ConversionError::ValidationError(format!(
            "invalid URL format: {url}"
        )));
    }
    Ok(())
}

/// Validate JSON Schema structure
pub fn validate_json_schema(schema: &JsonValue) -> Result<()> {
    let mut errors = Vec::new();

    // Check if it's an object or boolean
    if schema.is_boolean() {
        return Ok(());
    }

    if !schema.is_object() {
        return Err(ConversionError::InvalidJsonSchema(
            "schema must be an object".to_string(),
        ));
    }

    let obj = schema.as_object().unwrap();

    // Validate $schema if present
    if let Some(schema_version) = obj.get("$schema") {
        if let Some(version_str) = schema_version.as_str() {
            if !version_str.contains("json-schema.org") {
                errors.push(ConversionError::validation(format!(
                    "invalid $schema URL: {version_str}"
                )));
            }
        }
    }

    // Validate x-graphql-type-name if present
    if let Some(type_name) = obj.get("x-graphql-type-name") {
        if let Some(name) = type_name.as_str() {
            if let Err(e) = validate_graphql_name(name) {
                errors.push(e);
            }
        } else {
            errors.push(ConversionError::invalid_extension(
                "x-graphql-type-name must be a string",
            ));
        }
    }

    // Validate x-graphql-type if present
    if let Some(gql_type) = obj.get("x-graphql-type") {
        if let Some(type_str) = gql_type.as_str() {
            if let Err(e) = validate_graphql_type(type_str) {
                errors.push(e);
            }
        } else if let Some(type_obj) = gql_type.as_object() {
            if let Some(name) = type_obj.get("name").and_then(|v| v.as_str()) {
                if let Err(e) = validate_graphql_name(name) {
                    errors.push(e);
                }
            }
        } else {
            errors.push(ConversionError::invalid_extension(
                "x-graphql-type must be a string or object",
            ));
        }
    }

    // Validate properties recursively
    if let Some(properties) = obj.get("properties") {
        if let Some(props_obj) = properties.as_object() {
            for (_prop_name, prop_schema) in props_obj {
                // Recursively validate nested schemas
                if let Err(e) = validate_json_schema(prop_schema) {
                    errors.push(e);
                }
            }
        }
    }

    // Validate items for arrays
    if let Some(items) = obj.get("items") {
        if let Some(items_array) = items.as_array() {
            for item in items_array {
                if let Err(e) = validate_json_schema(item) {
                    errors.push(e);
                }
            }
        } else if let Err(e) = validate_json_schema(items) {
            errors.push(e);
        }
    }

    // Validate x-graphql-directives if present
    if let Some(directives) = obj.get("x-graphql-directives") {
        if let Some(dir_array) = directives.as_array() {
            for directive in dir_array {
                if let Err(e) = validate_directive(directive) {
                    errors.push(e);
                }
            }
        } else {
            errors.push(ConversionError::invalid_extension(
                "x-graphql-directives must be an array",
            ));
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(ConversionError::combine(errors))
    }
}

/// Validate a directive definition
fn validate_directive(directive: &JsonValue) -> Result<()> {
    let obj = directive.as_object().ok_or_else(|| {
        ConversionError::InvalidDirective("directive must be an object".to_string())
    })?;

    // Validate directive name
    if let Some(name) = obj.get("name") {
        if let Some(name_str) = name.as_str() {
            validate_graphql_name(name_str)?;
        } else {
            return Err(ConversionError::InvalidDirective(
                "directive name must be a string".to_string(),
            ));
        }
    } else {
        return Err(ConversionError::InvalidDirective(
            "directive must have a name".to_string(),
        ));
    }

    // Validate arguments if present
    if let Some(args) = obj.get("arguments") {
        if !args.is_object() {
            return Err(ConversionError::InvalidDirective(
                "directive arguments must be an object".to_string(),
            ));
        }
    }

    Ok(())
}

fn find_field_type_separator(line: &str) -> Option<usize> {
    let mut paren_depth = 0;
    let mut bracket_depth = 0;
    let mut brace_depth = 0;
    let mut in_string = false;
    let mut last_was_escape = false;

    for (idx, ch) in line.char_indices() {
        if in_string {
            if ch == '\\' && !last_was_escape {
                last_was_escape = true;
                continue;
            }

            if ch == '"' && !last_was_escape {
                in_string = false;
                last_was_escape = false;
            } else {
                last_was_escape = false;
            }

            continue;
        }

        last_was_escape = false;

        match ch {
            '"' => in_string = true,
            '(' => paren_depth += 1,
            ')' if paren_depth > 0 => paren_depth -= 1,
            '[' => bracket_depth += 1,
            ']' if bracket_depth > 0 => bracket_depth -= 1,
            '{' => brace_depth += 1,
            '}' if brace_depth > 0 => brace_depth -= 1,
            ':' if paren_depth == 0 && bracket_depth == 0 && brace_depth == 0 => {
                return Some(idx);
            }
            _ => {}
        }
    }

    None
}

/// Validate GraphQL SDL syntax (basic validation)
pub fn validate_graphql_sdl(sdl: &str) -> Result<()> {
    if sdl.trim().is_empty() {
        return Err(ConversionError::InvalidGraphQLSdl(
            "SDL cannot be empty".to_string(),
        ));
    }

    // Basic syntax checks
    let lines: Vec<&str> = sdl.lines().collect();
    let mut errors = Vec::new();
    let mut brace_count = 0;
    let mut in_type_definition = false;
    let mut is_enum_definition = false;
    let mut in_block_string = false;

    for (line_num, line) in lines.iter().enumerate() {
        let trimmed = line.trim();

        // Handle block strings
        if trimmed.contains("\"\"\"") {
            let count = trimmed.matches("\"\"\"").count();
            if count % 2 != 0 {
                in_block_string = !in_block_string;
            }
            continue;
        }

        if in_block_string {
            continue;
        }

        // Skip empty lines and comments
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        // Count braces for matching
        brace_count += trimmed.matches('{').count() as i32;
        brace_count -= trimmed.matches('}').count() as i32;

        // Check for type definition keywords
        if trimmed.starts_with("type ")
            || trimmed.starts_with("interface ")
            || trimmed.starts_with("enum ")
            || trimmed.starts_with("union ")
            || trimmed.starts_with("input ")
            || trimmed.starts_with("scalar ")
        {
            in_type_definition = true;
            is_enum_definition = trimmed.starts_with("enum ");

            // Extract type name after keyword
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            if parts.len() >= 2 {
                let type_name = parts[1].trim_end_matches('{').trim();
                if let Err(e) = validate_graphql_name(type_name) {
                    errors.push(ConversionError::InvalidGraphQLSdl(format!(
                        "Line {}: {}",
                        line_num + 1,
                        e
                    )));
                }
            }
        }

        // Check for field syntax inside type definitions
        if in_type_definition
            && !is_enum_definition
            && brace_count > 0
            && trimmed.contains(':')
            && !trimmed.starts_with('@')
        {
            // Basic field validation: should have "name: Type" format
            if !trimmed.starts_with("type ")
                && !trimmed.starts_with("interface ")
                && !trimmed.starts_with("enum ")
                && !trimmed.starts_with("union ")
                && !trimmed.starts_with("input ")
                && !trimmed.starts_with("scalar ")
            {
                let line_without_comment = trimmed.split('#').next().unwrap_or(trimmed).trim_end();
                if let Some(idx) = find_field_type_separator(line_without_comment) {
                    let field_segment = line_without_comment[..idx].trim();
                    let type_segment = line_without_comment[idx + 1..].trim();

                    if field_segment.is_empty() {
                        errors.push(ConversionError::InvalidGraphQLSdl(format!(
                            "Line {}: Field name cannot be empty",
                            line_num + 1
                        )));
                        continue;
                    }

                    if type_segment.is_empty()
                        || type_segment.starts_with('@')
                        || type_segment.starts_with('}')
                    {
                        errors.push(ConversionError::InvalidGraphQLSdl(format!(
                            "Line {}: Field '{}' must specify a type after ':'",
                            line_num + 1,
                            field_segment
                        )));
                        continue;
                    }

                    let field_token = field_segment
                        .split(|c: char| c == '(' || c.is_whitespace())
                        .next()
                        .unwrap_or("");
                    if let Err(e) = validate_graphql_name(field_token) {
                        errors.push(ConversionError::InvalidGraphQLSdl(format!(
                            "Line {}: {}",
                            line_num + 1,
                            e
                        )));
                    }

                    let field_type_token = type_segment.split_whitespace().next().unwrap_or("");
                    if let Err(e) = validate_graphql_type(field_type_token) {
                        errors.push(ConversionError::InvalidGraphQLSdl(format!(
                            "Line {}: {}",
                            line_num + 1,
                            e
                        )));
                    }
                } else {
                    let display_name = line_without_comment
                        .split_whitespace()
                        .next()
                        .unwrap_or("<unknown field>");
                    errors.push(ConversionError::InvalidGraphQLSdl(format!(
                        "Line {}: Field '{}' must specify a type after ':'",
                        line_num + 1,
                        display_name
                    )));
                }
            }
        }

        // Check for text without colons inside type bodies (likely invalid)
        if in_type_definition
            && !is_enum_definition
            && brace_count > 0
            && !trimmed.is_empty()
            && !trimmed.contains(':')
            && !trimmed.starts_with('@')
            && !trimmed.contains('{')
            && !trimmed.contains('}')
            && !trimmed.starts_with("\"")
            && !trimmed.starts_with("type ")
            && !trimmed.starts_with("interface ")
            && !trimmed.starts_with("enum ")
            && !trimmed.starts_with("union ")
            && !trimmed.starts_with("input ")
            && !trimmed.starts_with("scalar ")
        {
            // Check if it looks like it should be a field (has alphanumeric chars)
            if trimmed.chars().any(char::is_alphanumeric) {
                let msg = if trimmed.contains('(') && trimmed.contains(')') {
                    "Invalid field/argument definition - check syntax"
                } else {
                    "Invalid field definition - missing colon between name and type"
                };

                errors.push(ConversionError::InvalidGraphQLSdl(format!(
                    "Line {}: {}",
                    line_num + 1,
                    msg
                )));
            }
        }

        if brace_count == 0 && in_type_definition {
            in_type_definition = false;
            is_enum_definition = false;
        }
    }

    // Check for unmatched braces
    if brace_count != 0 {
        errors.push(ConversionError::InvalidGraphQLSdl(
            "Unmatched braces in SDL".to_string(),
        ));
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(ConversionError::combine(errors))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_validate_graphql_name() {
        assert!(validate_graphql_name("User").is_ok());
        assert!(validate_graphql_name("_privateField").is_ok());
        assert!(validate_graphql_name("field123").is_ok());

        assert!(validate_graphql_name("").is_err());
        assert!(validate_graphql_name("123invalid").is_err());
        assert!(validate_graphql_name("invalid-name").is_err());
        assert!(validate_graphql_name("__reserved").is_err());
    }

    #[test]
    fn test_validate_graphql_type() {
        assert!(validate_graphql_type("String").is_ok());
        assert!(validate_graphql_type("String!").is_ok());
        assert!(validate_graphql_type("[String]").is_ok());
        assert!(validate_graphql_type("[String!]!").is_ok());

        assert!(validate_graphql_type("").is_err());
        assert!(validate_graphql_type("123Invalid").is_err());
    }

    #[test]
    fn test_validate_url() {
        assert!(validate_url("https://example.com").is_ok());
        assert!(validate_url("http://localhost:8080/path").is_ok());
        assert!(validate_url("https://example.com/path?q=1").is_ok());

        assert!(validate_url("not-a-url").is_err());
        assert!(validate_url("ftp://example.com").is_err());
    }

    #[test]
    fn test_validate_url_requires_a_host() {
        // A scheme without a host is not a URL.
        assert!(validate_url("http://").is_err());
        assert!(validate_url("https://").is_err());
        assert!(validate_url("http:///path").is_err());
        assert!(validate_url("https:///path?query=1").is_err());

        // Whitespace and empty parts are rejected as well.
        assert!(validate_url("http:// example.com").is_err());
        assert!(validate_url("http://example.com/ path").is_err());
    }

    #[test]
    fn test_validate_json_schema() {
        let valid_schema = json!({
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "x-graphql-type-name": "User",
            "properties": {
                "id": {
                    "type": "string",
                    "x-graphql-type": "ID!"
                }
            }
        });

        assert!(validate_json_schema(&valid_schema).is_ok());

        let invalid_schema = json!({
            "type": "object",
            "x-graphql-type-name": "123Invalid"
        });

        assert!(validate_json_schema(&invalid_schema).is_err());
    }

    #[test]
    fn test_validate_directive() {
        let valid_directive = json!({
            "name": "key",
            "arguments": {
                "fields": "id"
            }
        });

        assert!(validate_directive(&valid_directive).is_ok());

        let invalid_directive = json!({
            "arguments": {}
        });

        assert!(validate_directive(&invalid_directive).is_err());
    }

    #[test]
    fn test_validate_graphql_sdl() {
        let valid_sdl = r"
            type User {
                id: ID!
                name: String
            }
        ";

        assert!(validate_graphql_sdl(valid_sdl).is_ok());

        let invalid_sdl = "";
        assert!(validate_graphql_sdl(invalid_sdl).is_err());
    }

    #[test]
    fn test_reserved_names() {
        assert!(is_reserved_name("__typename"));
        assert!(is_reserved_name("__schema"));
        assert!(!is_reserved_name("_privateField"));
        assert!(!is_reserved_name("User"));
    }
}

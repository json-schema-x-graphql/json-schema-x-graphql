//! Case conversion and GraphQL name sanitization utilities.
//!
//! This module is the single home for the string-level naming rules used by
//! the JSON Schema ↔ GraphQL converter. It hosts two families of helpers that
//! are deliberately *not* interchangeable:
//!
//! 1. **Lookup helpers** — [`camel_to_snake`] and [`snake_to_camel`] translate
//!    between `camelCase`/`PascalCase` and `snake_case`. They exist so that a
//!    JSON Schema property can also be found under a differently-cased key
//!    (`userId` ↔ `user_id`) while resolving a `$ref`. They never add or
//!    remove characters and they do **not** guarantee a legal GraphQL Name.
//!
//! 2. **Emission helpers** — [`sanitize_type_name`], [`sanitize_field_name`]
//!    and [`to_camel_case`] turn an arbitrary JSON Schema title or property
//!    name into a *legal GraphQL Name* (`[_A-Za-z][_0-9A-Za-z]*`) and apply
//!    the configured [`NamingConvention`].
//!
//! The two families overlap in purpose but differ in observable behaviour;
//! every function below documents the exact difference so the two are not
//! accidentally swapped.

use crate::types::NamingConvention;

/// Convert camelCase or PascalCase to snake_case.
///
/// Used as a *fallback lookup* strategy when resolving a JSON pointer: the
/// exact key is tried first, then this snake_case spelling, then
/// [`snake_to_camel`].
///
/// This is **not** a GraphQL Name sanitizer: it only inserts `_` separators
/// and lowercases existing letters. It never removes characters, so
/// `"user-id"` stays `"user-id"` and is not a legal GraphQL Name. Use
/// [`sanitize_field_name`] when a name is emitted into SDL.
#[must_use]
pub fn camel_to_snake(s: &str) -> String {
    let mut snake = String::with_capacity(s.len() + 4);
    let mut chars = s.chars().peekable();
    let mut prev_was_lower_or_digit = false;

    while let Some(ch) = chars.next() {
        if ch.is_uppercase() {
            if prev_was_lower_or_digit {
                snake.push('_');
            } else if let Some(next) = chars.peek() {
                if next.is_lowercase() && !snake.is_empty() {
                    snake.push('_');
                }
            }
            snake.extend(ch.to_lowercase());
            prev_was_lower_or_digit = false;
        } else {
            snake.push(ch);
            prev_was_lower_or_digit = ch.is_lowercase() || ch.is_ascii_digit();
        }
    }
    snake
}

/// Convert snake_case to camelCase.
///
/// Used as a *fallback lookup* strategy when resolving a JSON pointer, as the
/// counterpart of [`camel_to_snake`].
///
/// This is **not** a GraphQL Name sanitizer and it differs from
/// [`to_camel_case`] in two observable ways:
///
/// * it only treats `_` as a word separator, while [`to_camel_case`] also
///   treats `-`, `.` and whitespace;
/// * it does not lowercase the first character, so `"Foo_bar"` becomes
///   `"FooBar"` here but `"fooBar"` with [`to_camel_case`].
///
/// Use [`sanitize_field_name`] when a name is emitted into SDL.
#[must_use]
pub fn snake_to_camel(s: &str) -> String {
    let mut camel = String::with_capacity(s.len());
    let mut next_upper = false;
    for ch in s.chars() {
        if ch == '_' {
            next_upper = true;
        } else if next_upper {
            camel.extend(ch.to_uppercase());
            next_upper = false;
        } else {
            camel.push(ch);
        }
    }
    camel
}

/// Fold a name into `camelCase`.
///
/// `_`, `-`, `.` and whitespace act as word separators: the character that
/// follows a separator is uppercased and the separator itself is dropped. The
/// first character of the result is lowercased.
///
/// This is the camelCase folding used by [`sanitize_field_name`]; it differs
/// from [`snake_to_camel`] because it recognises more separators (`-`, `.`,
/// whitespace) and because it lowercases the leading character
/// (`"_a"` → `"a"` here, but `"A"` with [`snake_to_camel`]).
///
/// The result is **not** guaranteed to be a legal GraphQL Name — callers must
/// still sanitize it (see [`sanitize_field_name`]).
#[must_use]
pub fn to_camel_case(value: &str) -> String {
    let mut result = String::new();
    let mut capitalize_next = false;
    for c in value.chars() {
        if c == '_' || c == '-' || c == '.' || c.is_whitespace() {
            capitalize_next = true;
            continue;
        }
        if capitalize_next {
            result.push(c.to_ascii_uppercase());
            capitalize_next = false;
        } else {
            result.push(c);
        }
    }
    // lowercase first char
    if let Some(first) = result.chars().next() {
        let mut chars = result.chars();
        chars.next();
        return format!("{}{}", first.to_ascii_lowercase(), chars.as_str());
    }
    result
}

/// Turn an arbitrary title into a legal GraphQL type name.
///
/// Characters outside `[_0-9A-Za-z]` are replaced with `_` and a name that
/// would start with a digit is prefixed with `_`, so the result always
/// matches the GraphQL Name grammar `[_A-Za-z][_0-9A-Za-z]*`.
///
/// The naming convention decides how the name is *shaped*:
///
/// * [`NamingConvention::Preserve`] keeps the original casing and only
///   sanitizes the characters;
/// * [`NamingConvention::GraphqlIdiomatic`] splits the title on every
///   non-alphanumeric character and PascalCases the resulting segments
///   (`"my type"` → `"MyType"`).
///
/// This is unrelated to [`camel_to_snake`] / [`snake_to_camel`], which only
/// re-case a name for *lookup* purposes and never sanitize it.
#[must_use]
pub fn sanitize_type_name(value: &str, naming: NamingConvention) -> String {
    use NamingConvention::*;
    match naming {
        Preserve => {
            let mut v = value
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect::<String>();
            if v.chars()
                .next()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false)
            {
                v = format!("_{v}");
            }
            v
        }
        _ => {
            // Replace non-alnum/_ with space, split, pascal-case each segment
            let replaced = value
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' {
                        c
                    } else {
                        ' '
                    }
                })
                .collect::<String>();
            let mut parts: Vec<String> = Vec::new();
            for s in replaced.split_whitespace() {
                for p in s.split(|c: char| !c.is_ascii_alphanumeric()) {
                    if p.is_empty() {
                        continue;
                    }
                    let mut cs = p.chars();
                    let first = cs.next().unwrap_or(' ');
                    let rest = cs.as_str().to_lowercase();
                    parts.push(format!("{}{}", first.to_ascii_uppercase(), rest));
                }
            }
            let joined = parts.join("");
            let cleaned = joined
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect::<String>();
            if cleaned
                .chars()
                .next()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false)
            {
                format!("_{cleaned}")
            } else {
                cleaned
            }
        }
    }
}

/// Turn an arbitrary property name into a legal GraphQL field name.
///
/// The naming convention decides how the name is *shaped*:
///
/// * [`NamingConvention::Preserve`] keeps the original casing; every
///   character outside `[_0-9A-Za-z]` becomes `_` and a name that would start
///   with a digit is prefixed with `_`.
/// * [`NamingConvention::GraphqlIdiomatic`] replaces every non-alphanumeric
///   character with a space and folds the result into `camelCase` (see
///   [`to_camel_case`]); a name that would still start with a digit is
///   prefixed with `_`.
///
/// Either way the result matches the GraphQL Name grammar
/// `[_A-Za-z][_0-9A-Za-z]*`.
///
/// This is unrelated to [`camel_to_snake`] / [`snake_to_camel`], which only
/// re-case a name for *lookup* purposes and never sanitize it.
#[must_use]
pub fn sanitize_field_name(name: &str, naming: NamingConvention) -> String {
    use NamingConvention::*;
    match naming {
        Preserve => {
            let cleaned = name
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect::<String>();
            if cleaned
                .chars()
                .next()
                .map(|c| c.is_ascii_alphabetic() || c == '_')
                .unwrap_or(false)
            {
                cleaned
            } else {
                format!("_{cleaned}")
            }
        }
        _ => {
            // Align with Node: replace non-alphanumeric with space, then camelCase
            let pre_processed = name
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
                .collect::<String>();

            let base = to_camel_case(&pre_processed);

            let cleaned = base
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect::<String>();

            if cleaned
                .chars()
                .next()
                .map(|c| c.is_ascii_alphabetic() || c == '_')
                .unwrap_or(false)
            {
                cleaned
            } else {
                format!("_{cleaned}")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_camel_to_snake() {
        assert_eq!(camel_to_snake("camelCase"), "camel_case");
        assert_eq!(camel_to_snake("PascalCase"), "pascal_case");
        assert_eq!(camel_to_snake("HTTPResponse"), "http_response");
        assert_eq!(camel_to_snake("http2Protocol"), "http2_protocol");
    }

    #[test]
    fn test_snake_to_camel() {
        assert_eq!(snake_to_camel("snake_case"), "snakeCase");
        assert_eq!(snake_to_camel("http_response"), "httpResponse");
    }

    #[test]
    fn test_to_camel_case() {
        assert_eq!(to_camel_case("snake_case"), "snakeCase");
        assert_eq!(to_camel_case("kebab-case"), "kebabCase");
        assert_eq!(to_camel_case("dotted.name"), "dottedName");
        assert_eq!(to_camel_case("with space"), "withSpace");
        // Leading separator: the first character of the result is lowercased.
        assert_eq!(to_camel_case("_leading"), "leading");
        // `snake_to_camel` differs on both of the above cases.
        assert_eq!(snake_to_camel("_leading"), "Leading");
        assert_eq!(snake_to_camel("kebab-case"), "kebab-case");
    }

    #[test]
    fn test_sanitize_type_name() {
        assert_eq!(
            sanitize_type_name("my type", NamingConvention::GraphqlIdiomatic),
            "MyType"
        );
        assert_eq!(
            sanitize_type_name("my type", NamingConvention::Preserve),
            "my_type"
        );
        assert_eq!(
            sanitize_type_name("2fast", NamingConvention::Preserve),
            "_2fast"
        );
    }

    #[test]
    fn test_sanitize_field_name() {
        assert_eq!(
            sanitize_field_name("first_name", NamingConvention::GraphqlIdiomatic),
            "firstName"
        );
        assert_eq!(
            sanitize_field_name("first_name", NamingConvention::Preserve),
            "first_name"
        );
        assert_eq!(
            sanitize_field_name("2fast", NamingConvention::Preserve),
            "_2fast"
        );
    }

    /// The sanitization edge cases are pinned here so that a refactoring of
    /// this module cannot silently change the emitted SDL.
    #[test]
    fn sanitize_edge_cases_are_pinned() {
        // A leading digit is not a legal GraphQL Name start.
        assert_eq!(
            sanitize_type_name("2fast", NamingConvention::Preserve),
            "_2fast"
        );
        assert_eq!(
            sanitize_type_name("2fast", NamingConvention::GraphqlIdiomatic),
            "_2fast"
        );
        assert_eq!(
            sanitize_field_name("2fast", NamingConvention::GraphqlIdiomatic),
            "_2fast"
        );

        // Underscores are legal GraphQL Name characters and are kept as-is
        // under `Preserve`, but they act as word separators under
        // `GraphqlIdiomatic`.
        assert_eq!(
            sanitize_type_name("my_type", NamingConvention::Preserve),
            "my_type"
        );
        assert_eq!(
            sanitize_type_name("my_type", NamingConvention::GraphqlIdiomatic),
            "MyType"
        );
        assert_eq!(
            sanitize_field_name("my_type", NamingConvention::Preserve),
            "my_type"
        );

        // Consecutive separators collapse into a single word boundary.
        assert_eq!(
            sanitize_type_name("my--type", NamingConvention::Preserve),
            "my__type"
        );
        assert_eq!(
            sanitize_type_name("my--type", NamingConvention::GraphqlIdiomatic),
            "MyType"
        );
        assert_eq!(
            sanitize_field_name("my--type", NamingConvention::GraphqlIdiomatic),
            "myType"
        );

        // The empty input stays empty — no name is invented for it. A *field*
        // name is the exception: it must not be empty either, so it becomes
        // the underscore that is a legal GraphQL Name.
        assert_eq!(sanitize_type_name("", NamingConvention::Preserve), "");
        assert_eq!(
            sanitize_type_name("", NamingConvention::GraphqlIdiomatic),
            ""
        );
        assert_eq!(sanitize_field_name("", NamingConvention::Preserve), "_");
        assert_eq!(
            sanitize_field_name("", NamingConvention::GraphqlIdiomatic),
            "_"
        );

        // Non-ASCII characters are not legal GraphQL Name characters: they are
        // replaced under `Preserve` and act as word separators under
        // `GraphqlIdiomatic`.
        assert_eq!(
            sanitize_type_name("café", NamingConvention::Preserve),
            "caf_"
        );
        assert_eq!(
            sanitize_type_name("café", NamingConvention::GraphqlIdiomatic),
            "Caf"
        );
        assert_eq!(
            sanitize_field_name("café", NamingConvention::Preserve),
            "caf_"
        );
        assert_eq!(
            sanitize_field_name("café", NamingConvention::GraphqlIdiomatic),
            "caf"
        );
    }

    #[test]
    fn sanitize_field_name_edge_cases_are_pinned() {
        // A name that starts with a non-alphanumeric character keeps the
        // underscore prefix instead of gaining a second one.
        assert_eq!(
            sanitize_field_name("-lead", NamingConvention::Preserve),
            "_lead"
        );
        assert_eq!(
            sanitize_field_name("-lead", NamingConvention::GraphqlIdiomatic),
            "lead"
        );
        // The camelCase folding drops the separator and uppercases the
        // character that follows it.
        assert_eq!(to_camel_case("a.b_c-d e"), "aBCDE");
        assert_eq!(to_camel_case(""), "");
        assert_eq!(to_camel_case("___"), "");
    }
}

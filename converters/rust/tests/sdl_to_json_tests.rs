//! Tests for the GraphQL SDL -> JSON Schema conversion direction.

use json_schema_x_graphql::{ConversionOptions, Converter};
use serde_json::Value;

fn converter() -> Converter {
    Converter::with_options(ConversionOptions {
        validate: false,
        include_descriptions: true,
        preserve_field_order: true,
        federation_version: 2,
        ..Default::default()
    })
}

fn to_json(sdl: &str) -> Value {
    let json = converter()
        .graphql_to_json_schema(sdl)
        .expect("SDL -> JSON Schema conversion should succeed");
    serde_json::from_str(&json).expect("output should be valid JSON")
}

/// The root type is emitted as the root schema and is not repeated inside
/// `definitions`. A self-reference must therefore point at `#` instead of
/// `#/definitions/<Root>`, which would be a dangling reference.
#[test]
fn self_referencing_root_type_uses_root_pointer() {
    let json = to_json(
        r#"
        type User {
            id: ID!
            friends: [User!]
        }
        "#,
    );

    let friends = &json["properties"]["friends"]["items"]["$ref"];
    assert_eq!(
        friends.as_str(),
        Some("#"),
        "self-reference to the root type must use the `#` pointer, got {friends}"
    );

    assert!(
        json.get("definitions").is_none(),
        "a schema with a single type should not emit `definitions`"
    );
}

/// A reference to the root type must survive the round trip: the generated
/// JSON Schema has to be consumable by the JSON Schema -> GraphQL direction.
#[test]
fn self_referencing_root_type_round_trips_back_to_sdl() {
    let sdl = r#"
        type User {
            id: ID!
            friends: [User!]
        }
        "#;

    let json = converter()
        .graphql_to_json_schema(sdl)
        .expect("SDL -> JSON Schema conversion should succeed");

    let round_tripped = converter()
        .json_schema_to_graphql(&json)
        .expect("the generated JSON Schema must convert back to GraphQL SDL");

    assert!(
        round_tripped.contains("friends: [User"),
        "round-tripped SDL should keep the self-reference, got:\n{round_tripped}"
    );
}

/// References to non-root types keep pointing at `definitions`.
#[test]
fn references_to_other_types_keep_definitions_pointer() {
    let json = to_json(
        r#"
        type User {
            id: ID!
            posts: [Post!]!
        }

        type Post {
            id: ID!
        }
        "#,
    );

    let posts = &json["properties"]["posts"]["items"]["$ref"];
    assert_eq!(
        posts.as_str(),
        Some("#/definitions/Post"),
        "references to non-root types must keep the `definitions` pointer, got {posts}"
    );
}

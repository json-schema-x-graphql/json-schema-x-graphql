/**
 * Regression tests for `x-graphql-validator`.
 *
 * The extension extraction in `validateExtensions` used to produce property
 * names that could never match `XGraphQLExtensions`, so the validator
 * silently reported every schema as valid — including through the shipped
 * `validate-x-graphql` CLI.
 */
import { validateExtensions, validateSchema } from "./x-graphql-validator.js";

describe("validateExtensions recognises x-graphql attributes", () => {
  const messages = (schema: Record<string, unknown>) =>
    validateExtensions(schema, "$").map((e) => e.message);

  it("validates an unknown x-graphql-type-kind", () => {
    expect(messages({ "x-graphql-type-kind": "NOT_A_KIND" })).toEqual([
      expect.stringContaining("x-graphql-type-kind must be one of"),
    ]);
  });

  it("validates a malformed x-graphql-type-name", () => {
    expect(messages({ "x-graphql-type-name": "1Bad" })).toEqual([
      expect.stringContaining("is not a valid GraphQL name"),
    ]);
  });

  it("accepts valid extensions", () => {
    expect(
      messages({
        "x-graphql-type-name": "Good",
        "x-graphql-type-kind": "OBJECT",
      }),
    ).toEqual([]);
  });

  it("maps multi-hyphen attributes to camelCase properties", () => {
    expect(messages({ "x-graphql-field-non-null": "yes" })).toEqual([
      expect.stringContaining("x-graphql-field-non-null must be a boolean"),
    ]);
    expect(messages({ "x-graphql-field-list-item-non-null": 1 })).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "x-graphql-field-list-item-non-null must be a boolean",
        ),
      ]),
    );
  });

  it("ignores attributes it does not constrain", () => {
    expect(messages({ "x-graphql-skip": true })).toEqual([]);
  });
});

describe("validateSchema recurses into property schemas", () => {
  it("reports an extension error nested under a property", () => {
    const result = validateSchema({
      type: "object",
      "x-graphql-type-name": "Ok",
      properties: {
        b: { type: "string", "x-graphql-field-non-null": "yes" },
      },
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.message)).toContain(
      "x-graphql-field-non-null must be a boolean",
    );
  });

  it("keeps a clean schema valid", () => {
    const result = validateSchema({
      type: "object",
      "x-graphql-type-name": "Ok",
      "x-graphql-type-kind": "OBJECT",
      properties: { b: { type: "string" } },
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

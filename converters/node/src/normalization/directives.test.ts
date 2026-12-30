/**
 * Tests for the federation `x-graphql-federation-*` extension -> `@directive`
 * conversion in `normalization/directives.ts`.
 */

import { parse } from "graphql";
import { extractDirectives, printDirectives } from "./directives";
import { jsonSchemaToGraphQL } from "../converter";
import type { JsonSchema } from "../interfaces";

const V2 = {
  federationVersion: "V2" as const,
  includeFederationDirectives: true,
};

function sdl(schema: Record<string, unknown>): string {
  return printDirectives(extractDirectives(schema as never, V2 as never));
}

describe("x-graphql-federation-tag(s)", () => {
  it("emits @tag from the singular string form", () => {
    expect(sdl({ "x-graphql-federation-tag": "public" })).toBe(
      ' @tag(name: "public")',
    );
  });

  it("emits @tag from the plural string-array form", () => {
    expect(sdl({ "x-graphql-federation-tags": ["public", "billing"] })).toBe(
      ' @tag(name: "public") @tag(name: "billing")',
    );
  });

  it("emits @tag from the plural array-of-objects form", () => {
    expect(
      sdl({ "x-graphql-federation-tags": [{ name: "a" }, { name: "b" }] }),
    ).toBe(' @tag(name: "a") @tag(name: "b")');
  });

  it("emits @tag from a single object form", () => {
    expect(sdl({ "x-graphql-federation-tags": { name: "solo" } })).toBe(
      ' @tag(name: "solo")',
    );
  });

  it("supports both spellings at once (repeatable @tag)", () => {
    expect(
      sdl({
        "x-graphql-federation-tag": "one",
        "x-graphql-federation-tags": ["two"],
      }),
    ).toBe(' @tag(name: "one") @tag(name: "two")');
  });

  it("ignores non-string, nameless values", () => {
    expect(sdl({ "x-graphql-federation-tags": [1, true, {}, null] })).toBe("");
  });

  it("emits one @tag per entry when both keys carry the same value", () => {
    expect(
      sdl({
        "x-graphql-federation-tag": "x",
        "x-graphql-federation-tags": ["x"],
      }),
    ).toBe(' @tag(name: "x") @tag(name: "x")');
  });

  it("end-to-end: jsonSchemaToGraphQL emits parseable @tag directives", () => {
    const sdlOut = jsonSchemaToGraphQL(
      {
        type: "object",
        "x-graphql-type-name": "User",
        "x-graphql-federation-keys": ["id"],
        "x-graphql-federation-tags": ["public", "billing"],
        properties: {
          id: { type: "string", "x-graphql-field-type": "ID" },
        },
        required: ["id"],
      } as JsonSchema,
      V2,
    );
    expect(sdlOut).toContain('@tag(name: "public")');
    expect(sdlOut).toContain('@tag(name: "billing")');
    expect(() => parse(sdlOut)).not.toThrow();
  });

  it("normalizes the deprecated nested `x-graphql-federation.tags` shape", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const sdlOut = jsonSchemaToGraphQL(
      {
        type: "object",
        "x-graphql-type-name": "Book",
        "x-graphql-federation": { tags: ["legacy"] },
        properties: { id: { type: "string" } },
      } as JsonSchema,
      V2,
    );
    warn.mockRestore();
    expect(sdlOut).toContain('@tag(name: "legacy")');
  });
});

describe("x-graphql-federation-context / from-context", () => {
  it("emits @context from a string or array", () => {
    expect(sdl({ "x-graphql-federation-context": "userContext" })).toBe(
      ' @context(name: "userContext")',
    );
    expect(sdl({ "x-graphql-federation-context": ["a", "b"] })).toBe(
      ' @context(name: "a") @context(name: "b")',
    );
  });

  it("emits @fromContext(field: ...) on an argument-bearing schema", () => {
    expect(
      sdl({ "x-graphql-federation-from-context": "$context { userId }" }),
    ).toBe(' @fromContext(field: "$context { userId }")');
  });
});

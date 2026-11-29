/**
 * #320 (P2-8) — the lossy fallback must only cover a failed `parse()`.
 *
 * This needs its own file because `jest.mock` is hoisted for the whole module.
 * The mock passes `parse` through unchanged except when the source contains a
 * marker, in which case the returned document throws when its `definitions`
 * are read — i.e. a defect *after* a successful parse.
 */
jest.mock("graphql", () => {
  const actual = jest.requireActual("graphql");
  const originalParse = actual.parse;
  return {
    ...actual,
    parse: (source: string, optionSet?: unknown) => {
      if (
        typeof source === "string" &&
        source.includes("__post_parse_boom__")
      ) {
        // Returned instead of the real document. graphql 17 AST nodes are
        // immutable class instances whose own properties are not enumerable,
        // so the real node is deliberately *not* spread here — only the one
        // member the converter reads is provided, and it throws.
        return {
          kind: "Document",
          get definitions(): never {
            throw new Error("post-parse boom");
          },
        };
      }
      return originalParse(source, optionSet);
    },
  };
});

import { graphqlToJsonSchema } from "./converter.js";

describe("#320 — the fallback is scoped to parse failures", () => {
  it("still falls back when the SDL does not parse at all", () => {
    // Unparseable input is the one case the weaker fallback is for.
    expect(() => graphqlToJsonSchema("type !@@## not sdl")).not.toThrow();
  });

  it("surfaces a failure that happens after a successful parse", () => {
    expect(() =>
      graphqlToJsonSchema("type User { id: ID } # __post_parse_boom__"),
    ).toThrow("post-parse boom");
  });
});

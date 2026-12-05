/**
 * Regression tests for the TypeScript skill-suite review findings.
 *
 * Each block pins the behaviour that the corresponding issue reported as
 * broken, and — where the Rust engine already had the correct behaviour —
 * states the Rust reference so the parity contract is explicit.
 *
 * Covered: #315 (P2-3), #316 (P2-4), #319 (P2-7), #320 (P2-8), #323 (P2-11),
 * #327 (P2-15), #397 (root type name divergence), #412 (argument types).
 */
import { parse } from "graphql";
import { graphqlToJsonSchema, jsonSchemaToGraphQL } from "./converter.js";
import { formatGraphQLValue } from "./graphql-literal.js";
import type { GraphQLArgumentConfig } from "./interfaces.js";

describe("#315 — excludePatterns applies to field names", () => {
  const schema = {
    type: "object" as const,
    "x-graphql-type-name": "Root",
    properties: {
      internalNotes: { type: "string" as const },
      name: { type: "string" as const },
    },
  };

  it("drops a field whose name matches the pattern", () => {
    const sdl = jsonSchemaToGraphQL(schema, {
      excludePatterns: ["internal.*"],
    });
    expect(sdl).not.toContain("internalNotes");
    expect(sdl).toContain("name: String");
  });

  it("still applies the pattern to type names", () => {
    const withDefs = {
      type: "object" as const,
      "x-graphql-type-name": "Root",
      properties: { a: { $ref: "#/$defs/SecretThing" } },
      $defs: {
        SecretThing: {
          type: "object" as const,
          "x-graphql-type-name": "SecretThing",
          properties: { x: { type: "string" as const } },
        },
      },
    };
    const sdl = jsonSchemaToGraphQL(withDefs, {
      excludePatterns: ["Secret.*"],
    });
    // The *definition* is dropped; the reference is left dangling, which is
    // exactly what the Rust engine does for the same input.
    expect(sdl).not.toMatch(/^type SecretThing\b/m);
  });

  it("matches against the sanitized field name, as Rust does", () => {
    // Rust checks `is_excluded(&gql_field_name, ...)` *after* sanitization
    // (json_to_graphql.rs convert_field), so the pattern sees the emitted name.
    const sdl = jsonSchemaToGraphQL(
      {
        type: "object",
        "x-graphql-type-name": "Root",
        properties: { internal_notes: { type: "string" } },
      },
      { excludePatterns: ["^internalNotes$"] },
    );
    expect(sdl).not.toContain("internalNotes");
  });
});

describe("#316 — excludePatterns are real regular expressions", () => {
  const filterThing = {
    type: "object" as const,
    "x-graphql-type-name": "Root",
    properties: { a: { $ref: "#/$defs/UserFilterThing" } },
    $defs: {
      UserFilterThing: {
        type: "object" as const,
        "x-graphql-type-name": "UserFilterThing",
        properties: { x: { type: "string" as const } },
      },
    },
  };

  it("honours patterns with two or more wildcards", () => {
    // The old heuristic literalized any pattern containing 2+ `*`/`+`, so this
    // silently stopped excluding.
    const sdl = jsonSchemaToGraphQL(filterThing, {
      excludePatterns: [".*Filter.*Thing"],
    });
    expect(sdl).not.toMatch(/^type UserFilterThing\b/m);
  });

  it("honours patterns that contain escapes", () => {
    const sdl = jsonSchemaToGraphQL(
      {
        type: "object",
        "x-graphql-type-name": "Root",
        properties: {
          a: { $ref: "#/$defs/Item1" },
          b: { $ref: "#/$defs/ItemX" },
        },
        $defs: {
          Item1: {
            type: "object",
            "x-graphql-type-name": "Item1",
            properties: { x: { type: "string" } },
          },
          ItemX: {
            type: "object",
            "x-graphql-type-name": "ItemX",
            properties: { x: { type: "string" } },
          },
        },
      },
      { excludePatterns: ["Item\\d"] },
    );
    expect(sdl).not.toMatch(/^type Item1\b/m);
    expect(sdl).toMatch(/^type ItemX\b/m);
  });

  it("ignores a malformed pattern instead of throwing", () => {
    // Rust wraps `Regex::new` in `if let Ok(re)`, so an invalid pattern is
    // skipped rather than escaping the API as a raw SyntaxError.
    expect(() =>
      jsonSchemaToGraphQL(filterThing, { excludePatterns: ["[a-"] }),
    ).not.toThrow();
    const sdl = jsonSchemaToGraphQL(filterThing, { excludePatterns: ["[a-"] });
    expect(sdl).toMatch(/^type UserFilterThing\b/m);
  });

  it("keeps excluding via the valid patterns alongside an invalid one", () => {
    const sdl = jsonSchemaToGraphQL(filterThing, {
      excludePatterns: ["[a-", ".*Filter.*Thing"],
    });
    expect(sdl).not.toMatch(/^type UserFilterThing\b/m);
  });
});

describe("#319 — enum members are always legal GraphQL names", () => {
  const withDef = (def: Record<string, unknown>) => ({
    type: "object" as const,
    "x-graphql-type-name": "Holder" as const,
    properties: { e: { $ref: "#/$defs/Level" } },
    $defs: { Level: { title: "Level", ...def } },
  });

  /** The member lines of the emitted `enum Level { ... }` block. */
  const membersOf = (sdl: string) => {
    const block = /enum Level\s*\{([^}]*)\}/.exec(sdl);
    if (!block) throw new Error(`no enum Level block in:\n${sdl}`);
    return block[1]
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  };

  it("derives names for numeric enum values", () => {
    const sdl = jsonSchemaToGraphQL(
      withDef({ type: "integer", enum: [0, 1, 2] }),
    );
    expect(membersOf(sdl)).toEqual(["V_0", "V_1", "V_2"]);
    expect(() => parse(sdl)).not.toThrow();
  });

  it("renders negative and fractional numbers without illegal characters", () => {
    const sdl = jsonSchemaToGraphQL(
      withDef({ type: "number", enum: [-1, 1.5] }),
    );
    expect(membersOf(sdl)).toEqual(["V_MINUS_1", "V_1_5"]);
    expect(() => parse(sdl)).not.toThrow();
  });

  it("keeps a falsy-but-present value in x-graphql-enum object form", () => {
    const sdl = jsonSchemaToGraphQL(
      withDef({ "x-graphql-enum": { values: [{ value: 0 }, { value: 1 }] } }),
    );
    expect(membersOf(sdl)).toEqual(["V_0", "V_1"]);
  });

  it("keeps a falsy-but-present value in the primitive form", () => {
    const sdl = jsonSchemaToGraphQL(withDef({ enum: [0, false, ""] }));
    // `""` sanitizes to the empty string and is dropped; 0 and false survive.
    expect(membersOf(sdl)).toEqual(["V_0", "FALSE"]);
  });

  it("reads members from x-graphql-enum.values as a map", () => {
    const sdl = jsonSchemaToGraphQL(
      withDef({
        type: "string",
        "x-graphql-enum": { values: { red: {}, green: {} } },
      }),
    );
    expect(sdl).toContain("enum Level");
    expect(membersOf(sdl)).toEqual(["red", "green"]);
  });

  it("uppercases and sanitizes string members (unchanged behaviour)", () => {
    const sdl = jsonSchemaToGraphQL(
      withDef({ type: "string", enum: ["low_value", "x-y"] }),
    );
    expect(membersOf(sdl)).toEqual(["LOW_VALUE", "X_Y"]);
  });

  it("sanitizes an explicit name rather than emitting it verbatim", () => {
    const sdl = jsonSchemaToGraphQL(
      withDef({
        "x-graphql-enum": { values: [{ value: "x", name: "my name!" }] },
      }),
    );
    expect(membersOf(sdl)).toEqual(["my_name_"]);
    expect(() => parse(sdl)).not.toThrow();
  });

  it("supports the shared lookup order x-graphql-enum.values > values > enum", () => {
    const sdl = jsonSchemaToGraphQL(
      withDef({ values: ["from_values"], enum: ["from_enum"] }),
    );
    expect(membersOf(sdl)).toEqual(["FROM_VALUES"]);
  });

  it("reads members from the root x-graphql-enums registry too", () => {
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Holder",
      "x-graphql-enums": { Code: { values: [0, 1] } },
      properties: { a: { type: "string" } },
    });
    const block = /enum Code\s*\{([^}]*)\}/.exec(sdl);
    expect(block).not.toBeNull();
    expect(
      block![1]
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    ).toEqual(["V_0", "V_1"]);
  });
});

describe("#320 — graphqlToJsonSchema keeps input and extension definitions", () => {
  it("registers input object definitions", () => {
    const out = JSON.parse(
      graphqlToJsonSchema(
        "type User { id: ID }\ninput UserFilter { name: String }",
      ),
    );
    expect(out.$defs.UserFilter).toBeDefined();
    expect(out.$defs.UserFilter.properties.name.type).toBe("string");
    expect(out.$defs.UserFilter["x-graphql-type-kind"]).toBe("INPUT_OBJECT");
  });

  it("merges an extension into the base type declared in the same document", () => {
    const out = JSON.parse(
      graphqlToJsonSchema(
        "type Account { id: ID }\nextend type Account { email: String }",
      ),
    );
    // `Account` has the most fields, so it becomes the root schema.
    expect(Object.keys(out.properties).sort()).toEqual(["email", "id"]);
  });

  it("registers an extension that has no base in the document", () => {
    const out = JSON.parse(
      graphqlToJsonSchema("extend type Remote { a: String }"),
    );
    const remote = out.$defs?.Remote ?? out;
    expect(remote["x-graphql-federation-extends"]).toBe(true);
    expect(remote.properties.a).toBeDefined();
  });

  it("round-trips an input type back to `input` SDL", () => {
    const json = graphqlToJsonSchema(
      "input PageInput { offset: Int }\ntype Holder { f(in: PageInput): Boolean }",
    );
    const parsed = JSON.parse(json);
    // The kind marker is what carries the information; `x-graphql-type-name`
    // preserves the exact spelling through the naming convention.
    parsed.$defs.PageInput["x-graphql-type-name"] = "PageInput";
    const sdl = jsonSchemaToGraphQL(parsed);
    expect(sdl).toMatch(/^input PageInput\s*\{/m);
    expect(() => parse(sdl)).not.toThrow();
  });
});

describe("#323 — values embedded in SDL are GraphQL literals", () => {
  it("serializes an object argument default with unquoted Name keys", () => {
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Search",
      properties: {
        q: {
          type: "string",
          "x-graphql-arguments": {
            filter: { type: "Filter", default: { name: "x", limit: 10 } },
          },
        },
      },
    });
    expect(sdl).toContain('filter: Filter = {name: "x", limit: 10}');
    expect(sdl).not.toContain('"name":');
    expect(() => parse(sdl)).not.toThrow();
  });

  it("escapes quotes in a string default so the SDL still parses", () => {
    // The reported trigger: `say "hi"` produced `echo(msg: String = "say "hi"")`.
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Echo",
      properties: {
        echo: {
          type: "string",
          "x-graphql-arguments": {
            msg: { type: "String", default: 'say "hi"' },
          },
        },
      },
    });
    expect(() => parse(sdl)).not.toThrow();
  });

  it("escapes directive argument strings", () => {
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Thing",
      "x-graphql-directives": [
        { name: "note", arguments: { text: 'a "b" c' } },
      ],
      properties: { a: { type: "string" } },
    });
    expect(() => parse(sdl)).not.toThrow();
  });

  it("formats nested lists and objects", () => {
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Feed",
      properties: {
        q: {
          type: "string",
          "x-graphql-arguments": {
            tags: { type: "[String]", default: ["a", 'b"c'] },
          },
        },
      },
    });
    expect(sdl).toContain('tags: [String] = ["a", "b\\"c"]');
    expect(() => parse(sdl)).not.toThrow();
  });

  it("never emits exponential notation", () => {
    expect(formatGraphQLValue(1e21)).toBe("1000000000000000000000");
    expect(formatGraphQLValue(1.5e-7)).toBe("0.00000015");
    expect(formatGraphQLValue(-0)).toBe("0");
  });

  it("coerces object keys that are not GraphQL Names", () => {
    expect(formatGraphQLValue({ "a-b": 1, "a b": 2 })).toBe(
      "{a_b: 1, a_b_1: 2}",
    );
  });

  it("keeps scalar and enum-like values GraphQL-shaped", () => {
    expect(formatGraphQLValue(null)).toBe("null");
    expect(formatGraphQLValue(true)).toBe("true");
    expect(formatGraphQLValue(42)).toBe("42");
    expect(formatGraphQLValue([])).toBe("[]");
    expect(formatGraphQLValue({})).toBe("{}");
  });
});

describe("#327 — field ordering is locale-independent", () => {
  const props = {
    type: "object" as const,
    "x-graphql-type-name": "T" as const,
    properties: {
      Beta: { type: "string" as const },
      alpha: { type: "string" as const },
    },
  };

  it("sorts by code unit, matching Rust's byte-order sort", () => {
    const sdl = jsonSchemaToGraphQL(props, { preserveFieldOrder: false });
    // `localeCompare` puts "alpha" first; code units put "Beta" (0x42) first,
    // which is what Rust's `prop_names.sort()` produces.
    expect(sdl.indexOf("Beta")).toBeLessThan(sdl.indexOf("alpha"));
    expect(() => parse(sdl)).not.toThrow();
  });

  it("is not affected by the runtime locale", () => {
    const a = jsonSchemaToGraphQL(props, { preserveFieldOrder: false });
    const b = jsonSchemaToGraphQL(
      {
        ...props,
        properties: { alpha: { type: "string" }, Beta: { type: "string" } },
      },
      { preserveFieldOrder: false },
    );
    expect(a).toBe(b);
  });

  it("orders $defs entries the same way", () => {
    const sdl = jsonSchemaToGraphQL(
      {
        type: "object",
        "x-graphql-type-name": "Root",
        properties: {
          x: { $ref: "#/$defs/Beta" },
          y: { $ref: "#/$defs/alpha" },
        },
        $defs: {
          Beta: {
            type: "object",
            "x-graphql-type-name": "Beta",
            properties: { b: { type: "string" } },
          },
          alpha: {
            type: "object",
            "x-graphql-type-name": "alpha",
            properties: { a: { type: "string" } },
          },
        },
      },
      { preserveFieldOrder: false },
    );
    expect(sdl.indexOf("type Beta")).toBeLessThan(sdl.indexOf("type alpha"));
  });
});

describe("description escaping round-trips (parity with Rust)", () => {
  // A GraphQL block string's only escape sequence is `\"""`; every other
  // backslash is literal. An inline string, by contrast, treats `\` as an
  // escape introducer. Getting either side wrong either changes the value on
  // the way back or emits SDL that does not parse at all.
  const roundTrip = (description: string) => {
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Thing",
      description,
      properties: { a: { type: "string" } },
    });
    expect(() => parse(sdl)).not.toThrow();
    const doc = parse(sdl);
    return (doc.definitions[0] as any).description.value as string;
  };

  const cases: Array<[string, string]> = [
    ["plain text", "plain text"],
    ["an interior backslash", "path C:\\temp"],
    ["a trailing backslash", "ends with a backslash \\"],
    ["a trailing quote", 'ends with a quote "'],
    ["a triple quote", 'has """ inside'],
    ["a quote and backslash", 'mixed "\\" together'],
  ];

  it.each(cases)("round-trips a block description with %s", (_l, text) => {
    // Long enough to exceed the 80-character block threshold.
    const long = `${text} ${"padding".repeat(20)}`;
    expect(roundTrip(long)).toBe(long);
  });

  it.each(cases)("round-trips an inline description with %s", (_l, text) => {
    expect(roundTrip(text)).toBe(text);
  });

  // The Rust engine renders a block string on one line whenever the value
  // allows it. graphql-js's own `printBlockString` instead breaks any value
  // longer than 70 characters onto multiple lines; delegating to it silently
  // diverged Node from Rust on every long description, so the single-line
  // shape is pinned here.
  it("keeps a long single-line description on one line (parity with Rust)", () => {
    const long =
      "A comprehensive test schema covering all JSON Schema features for round-trip validation";
    expect(long.length).toBeGreaterThan(70);
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Complextestschema",
      description: long,
      properties: { a: { type: "string" } },
    });
    expect(sdl).toContain(`"""${long}"""`);
    expect(sdl).not.toContain(`"""\n${long}\n"""`);
    expect(() => parse(sdl)).not.toThrow();
  });
});

describe("#397 — a root object type must be named", () => {
  it("refuses to invent `Root`, matching the Rust engine", () => {
    expect(() =>
      jsonSchemaToGraphQL({
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $id: "https://example.org/example.schema.json",
        type: "object",
        properties: { title: { type: "string" } },
      }),
    ).toThrow(/title or x-graphql-type-name \(required for root object type\)/);
  });

  it("does not error when the root declares $defs (Rust does not either)", () => {
    expect(() =>
      jsonSchemaToGraphQL({
        type: "object",
        properties: { a: { $ref: "#/$defs/A" } },
        $defs: {
          A: {
            "x-graphql-type-name": "A",
            type: "object",
            properties: { x: { type: "string" } },
          },
        },
      }),
    ).not.toThrow();
  });

  it("still honours an explicit x-graphql-type-name at the root", () => {
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      "x-graphql-type-name": "Example",
      properties: { a: { type: "string" } },
    });
    expect(sdl).toContain("type Example");
  });

  it("still honours a title at the root", () => {
    const sdl = jsonSchemaToGraphQL({
      type: "object",
      title: "Titled",
      properties: { a: { type: "string" } },
    });
    expect(sdl).toContain("type Titled");
  });
});

describe("#412 — field argument types resolve like the Rust engine", () => {
  // Renders the argument list of a single field, for example `(limit: Int = 10)`.
  // Mirrors `argument_types.rs` in the Rust converter.
  const renderArguments = (
    args: Record<string, GraphQLArgumentConfig>,
  ): string => {
    const sdl = jsonSchemaToGraphQL({
      $defs: {
        ArgFields: {
          type: "object",
          "x-graphql-type-name": "ArgFields",
          properties: {
            f: { type: "string", "x-graphql-arguments": args },
          },
        },
      },
    });
    const line = sdl
      .split("\n")
      .find((candidate) => candidate.trim().startsWith("f("));
    if (!line) throw new Error(`no field with arguments in:\n${sdl}`);
    return line.slice(line.indexOf("("), line.lastIndexOf(")") + 1);
  };

  it("infers the type from JSON Schema keywords", () => {
    expect(renderArguments({ limit: { type: "integer", default: 10 } })).toBe(
      "(limit: Int = 10)",
    );
    expect(renderArguments({ ratio: { type: "number" } })).toBe(
      "(ratio: Float)",
    );
    expect(renderArguments({ flag: { type: "boolean" } })).toBe(
      "(flag: Boolean)",
    );
    // A nullable union renders as its nullable member type. The entry is a
    // JSON Schema: `GraphQLArgumentConfig.type` is still a plain string.
    const union = {
      type: ["string", "null"],
      default: null,
    } as unknown as GraphQLArgumentConfig;
    expect(renderArguments({ term: union })).toBe("(term: String = null)");
    expect(renderArguments({ q: {} })).toBe("(q: String)");
  });

  it("uses a GraphQL type in the type shorthand as written", () => {
    expect(renderArguments({ declared: { type: "Int", default: 5 } })).toBe(
      "(declared: Int = 5)",
    );
    expect(
      renderArguments({ tags: { type: "[String]", default: ["a"] } }),
    ).toBe('(tags: [String] = ["a"])');
  });

  it("lets an explicit type extension win over the type shorthand", () => {
    expect(
      renderArguments({ id: { type: "string", "x-graphql-type": "ID!" } }),
    ).toBe("(id: ID!)");
    // Conflicting declarations resolve in favour of the explicit extension.
    expect(
      renderArguments({ id: { type: "Int", "x-graphql-type": "ID" } }),
    ).toBe("(id: ID)");
    expect(renderArguments({ cursor: { "x-graphql-type": "String" } })).toBe(
      "(cursor: String)",
    );
    expect(
      renderArguments({ x: { type: "Int", "x-graphql-field-type": "Float" } }),
    ).toBe("(x: Float)");
  });
});

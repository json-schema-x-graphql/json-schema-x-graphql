/**
 * Tests for the operations hint module.
 *
 * Covers:
 * - #318: `generateOperationsSdl` must never echo the existing SDL back and
 *   must guard Query/Mutation/Subscription independently, so that the
 *   assembled document is not duplicated.
 * - #235: operation arguments are rendered one per line, with the argument
 *   docstring on the preceding line, and the emitted SDL must parse.
 */

import { parse } from "graphql";
import {
  generateOperationsSdl,
  generateOperationType,
  injectOperations,
  parseOperations,
  type OperationsConfig,
  type OperationField,
} from "./operations.js";
import { applyHints } from "./index.js";
import { jsonSchemaToGraphQL } from "../converter.js";

const queryField: OperationField = {
  name: "dcatDataset",
  graphqlType: "DcatDataset",
  description: "Fetch a dataset by ID",
  arguments: [
    {
      name: "id",
      graphqlType: "ID!",
      description: "@id IRI of the dataset.",
    },
  ],
};

const mutationField: OperationField = {
  name: "createDataset",
  graphqlType: "DcatDataset",
  description: "Create a dataset",
  arguments: [],
};

const subscriptionField: OperationField = {
  name: "datasetChanged",
  graphqlType: "DcatDataset",
  arguments: [],
};

const fullConfig: OperationsConfig = {
  queries: [queryField],
  mutations: [mutationField],
  subscriptions: [subscriptionField],
};

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe("generateOperationsSdl — type guards (#318)", () => {
  it("returns only the generated blocks, never the existing SDL", () => {
    const existing = `type User {
  id: ID!
}

type Query {
  user: User
}`;

    const result = generateOperationsSdl(fullConfig, existing);

    expect(result).not.toContain("type User");
    expect(result).not.toContain("user: User");
    expect(result).toContain("type Mutation {");
    expect(result).toContain("type Subscription {");
    expect(result).not.toContain("type Query {");
  });

  it("skips only the operation type that is already defined", () => {
    const existing = `type Query {
  user: User
}`;

    const result = generateOperationsSdl(fullConfig, existing);

    expect(result).not.toContain("type Query");
    expect(result).toContain("type Mutation");
    expect(result).toContain("type Subscription");
  });

  it("returns an empty string when every operation type is already present", () => {
    const existing = `type Query {
  user: User
}

type Mutation {
  create: User
}

type Subscription {
  changed: User
}`;

    expect(generateOperationsSdl(fullConfig, existing)).toBe("");
  });

  it("does not mistake `type QueryFilter` for `type Query`", () => {
    const existing = `type QueryFilter {
  id: ID!
}`;

    const result = generateOperationsSdl(fullConfig, existing);

    expect(result).toContain("type Query {");
    expect(result).not.toContain("type QueryFilter");
  });

  it("does not mistake a type name inside a description for a definition", () => {
    const existing = `"""
type Query
"""

type User {
  id: ID!
}`;

    const result = generateOperationsSdl(fullConfig, existing);

    expect(result).toContain("type Query {");
  });

  it("still emits `type Query` next to an existing `extend type Query`", () => {
    const existing = `extend type Query {
  extra: String
}`;

    const result = generateOperationsSdl(fullConfig, existing);

    // An extension does not define the type, so the base type is still
    // required; `type Query` and `extend type Query` may coexist.
    expect(result).toContain("type Query {");
  });
});

describe("injectOperations — no document duplication (#318)", () => {
  it("leaves an SDL that already defines the operation type untouched", () => {
    const sdl = `type User {
  id: ID!
}

type Query {
  user: User
}`;

    const result = injectOperations(sdl, {
      queries: [queryField],
      mutations: [],
      subscriptions: [],
    });

    expect(result).toBe(sdl);
  });

  it("does not duplicate any part of the document", () => {
    const sdl = `type User {
  id: ID!
}

type Query {
  user: User
}`;

    const result = injectOperations(sdl, fullConfig);

    expect(countOccurrences(result, "type User {")).toBe(1);
    expect(countOccurrences(result, "type Query {")).toBe(1);
    expect(countOccurrences(result, "type Mutation {")).toBe(1);
    expect(countOccurrences(result, "type Subscription {")).toBe(1);
    expect(countOccurrences(result, "id: ID!")).toBe(1);
  });

  it("keeps the original document when nothing has to be added", () => {
    const sdl = `type Query {
  user: User
}`;

    expect(
      injectOperations(sdl, {
        queries: [queryField],
        mutations: [],
        subscriptions: [],
      }),
    ).toBe(sdl);
  });

  it("does not duplicate the document through applyHints either", () => {
    const schema = {
      "x-graphql-operations": {
        queries: {
          dcatDataset: { type: "DcatDataset" },
        },
      },
    };
    const sdl = `type User {
  id: ID!
}

type Query {
  user: User
}`;

    const result = applyHints(sdl, schema);

    expect(countOccurrences(result, "type User {")).toBe(1);
    expect(countOccurrences(result, "type Query {")).toBe(1);
  });
});

describe("operation type rendering (#235)", () => {
  it("puts each argument on its own line with the docstring above it", () => {
    const sdl = generateOperationType("Query", [queryField]) ?? "";

    expect(sdl).toContain('"""@id IRI of the dataset."""\n    id: ID!');
    expect(sdl).not.toMatch(/"""[^\S\r\n]+id: ID!/);
    expect(sdl).toContain("dcatDataset(\n");
  });

  it("emits SDL that parses", () => {
    const sdl = generateOperationType("Query", [queryField]) ?? "";

    expect(() => parse(sdl)).not.toThrow();
  });

  it("emits a document that parses when injected", () => {
    const result = injectOperations("type DcatDataset {\n  id: ID!\n}", {
      queries: [queryField],
      mutations: [mutationField],
      subscriptions: [subscriptionField],
    });

    expect(() => parse(result)).not.toThrow();
  });

  it("keeps arguments without descriptions on a single line", () => {
    const sdl =
      generateOperationType("Query", [
        {
          name: "user",
          graphqlType: "User",
          arguments: [
            { name: "id", graphqlType: "ID!" },
            { name: "limit", graphqlType: "Int", defaultValue: "10" },
          ],
        },
      ]) ?? "";

    expect(sdl).toContain("user(id: ID!, limit: Int = 10): User");
    expect(() => parse(sdl)).not.toThrow();
  });

  it("emits one argument per line when only some arguments are documented", () => {
    const sdl =
      generateOperationType("Query", [
        {
          name: "user",
          graphqlType: "User",
          arguments: [
            { name: "id", graphqlType: "ID!", description: "User identifier" },
            { name: "limit", graphqlType: "Int" },
          ],
        },
      ]) ?? "";

    expect(sdl).toContain('"""User identifier"""\n    id: ID!\n    limit: Int');
    expect(() => parse(sdl)).not.toThrow();
  });

  it("keeps descriptions that would break the block string parseable", () => {
    const sdl =
      generateOperationType("Query", [
        {
          name: "user",
          graphqlType: "User",
          arguments: [
            {
              name: "id",
              graphqlType: "ID!",
              description: 'The dataset\'s "identifier"',
            },
          ],
        },
      ]) ?? "";

    expect(() => parse(sdl)).not.toThrow();
  });

  it("serializes argument defaults as GraphQL literals", () => {
    const config = parseOperations({
      "x-graphql-operations": {
        queries: {
          user: {
            type: "User",
            args: {
              filter: { type: "UserFilter", default: { name: "a", limit: 10 } },
              tags: { type: "[String!]", default: ["a", "b"] },
            },
          },
        },
      },
    });

    const sdl = generateOperationType("Query", config.queries) ?? "";

    expect(sdl).toContain('filter: UserFilter = {name: "a", limit: 10}');
    expect(sdl).toContain('tags: [String!] = ["a", "b"]');
    expect(() => parse(sdl)).not.toThrow();
  });
});

describe("converter pipeline — includeOperationalTypes (#318)", () => {
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    title: "Dataset",
    "x-graphql-operations": {
      queries: {
        dcatDataset: { type: "Dataset", description: "Fetch a dataset" },
      },
    },
    properties: { name: { type: "string" } },
  };

  it("does not duplicate the document", () => {
    const sdl = jsonSchemaToGraphQL(schema, { includeOperationalTypes: true });

    expect(countOccurrences(sdl, "type Dataset {")).toBe(1);
    expect(countOccurrences(sdl, "type Query {")).toBe(1);
    expect(() => parse(sdl)).not.toThrow();
  });

  it("does not duplicate the document in AST_JSON output either", () => {
    const ast = jsonSchemaToGraphQL(schema, {
      includeOperationalTypes: true,
      outputFormat: "AST_JSON",
    });
    const serialized = typeof ast === "string" ? ast : JSON.stringify(ast);

    expect(countOccurrences(serialized, '"value":"Query"')).toBe(1);
  });
});

describe("block-string description escaping (CodeQL, #235)", () => {
  const describedValue = (description: string) => {
    const sdl = generateOperationType("Query", [
      {
        name: "q",
        graphqlType: "String",
        description,
        arguments: [],
      },
    ]);
    expect(sdl).not.toBeNull();
    const doc = parse(sdl!);
    const typeDef = doc.definitions[0] as any;
    // The description is attached to the field, not the type.
    return typeDef.fields[0].description.value as string;
  };

  const cases: Array<[string, string]> = [
    ["plain text", "plain text"],
    ["a backslash", "foo\\bar"],
    ["a trailing backslash", "trailing\\"],
    ["a triple quote", 'has """ inside'],
    ["a trailing quote", 'ends with "'],
    ["backslash before triple quote", 'back\\"""seq'],
    ["multiple lines", "one\ntwo"],
  ];

  it.each(cases)("round-trips a description containing %s", (_label, text) => {
    const sdl = generateOperationType("Query", [
      { name: "q", graphqlType: "String", description: text, arguments: [] },
    ]);
    expect(() => parse(sdl!)).not.toThrow();
    // The value must come back byte-identical: block strings treat `\` as
    // literal except in the `\"""` escape, so it must not be doubled.
    expect(describedValue(text)).toBe(text);
  });
});

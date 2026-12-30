/**
 * Tests for declarative `x-rest-binding` metadata (issue #174):
 * meta-schema registration, `validateRestBinding`, and SDL-neutral
 * preservation in `parseOperations`.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parseOperations, generateOperationsSdl } from "./hints/operations.js";
import { validateRestBinding, validateSchema } from "./x-graphql-validator.js";

const PILOT_BINDING = {
  method: "GET",
  path: "/search",
  params: { q: "{args.q}", format: "json", limit: "5" },
  responseMapping: {
    latitude: "lat",
    longitude: "lon",
    displayName: "display_name",
  },
  timeoutMs: 5000,
  maxResponseBytes: 1048576,
};

const messages = (binding: unknown, declared?: string[]) =>
  validateRestBinding(binding, "$.x-rest-binding", declared).map(
    (e) => e.message,
  );

describe("validateRestBinding", () => {
  it("accepts the pilot Nominatim binding", () => {
    expect(messages(PILOT_BINDING, ["q"])).toEqual([]);
  });

  it("rejects non-object bindings and unknown properties", () => {
    expect(messages("GET")).toEqual([
      expect.stringContaining("must be an object"),
    ]);
    expect(messages({ ...PILOT_BINDING, bogus: 1 }, ["q"])).toEqual([
      expect.stringContaining('Unknown x-rest-binding property "bogus"'),
    ]);
  });

  it("rejects baseUrls with credentials, query, or fragment", () => {
    for (const baseUrl of [
      "https://good.example@evil.example",
      "https://user:pass@example.test",
      "https://example.test?next=https://evil.example",
      "https://example.test/#fragment",
      "ftp://example.test",
    ]) {
      expect(messages({ ...PILOT_BINDING, baseUrl }, ["q"])).toEqual([
        expect.stringContaining(
          "must be an http:// or https:// URL without credentials, query, or fragment",
        ),
      ]);
    }
    expect(
      messages(
        { ...PILOT_BINDING, baseUrl: "https://example.test:8443/api" },
        ["q"],
      ),
    ).toEqual([]);
  });

  it("requires method GET and a leading-slash path", () => {
    expect(messages({ path: "/x" }, [])).toEqual([
      expect.stringContaining('must be "GET"'),
    ]);
    expect(messages({ method: "POST", path: "/x" }, [])).toEqual([
      expect.stringContaining('must be "GET"'),
    ]);
    expect(messages({ method: "GET", path: "search" }, [])).toEqual([
      expect.stringContaining('starting with "/"'),
    ]);
  });

  it("rejects unreachable and malformed placeholders", () => {
    expect(
      messages(
        { method: "GET", path: "/search", params: { q: "{args.missing}" } },
        ["q"],
      ),
    ).toEqual([
      expect.stringContaining("does not match a declared operation argument"),
    ]);
    expect(messages({ method: "GET", path: "/{foo}" }, [])).toEqual([
      expect.stringContaining(
        "must use {args.<name>} or {representations.<name>}",
      ),
    ]);
    expect(
      messages({ method: "GET", path: "/{representations.latitude}" }, []),
    ).toEqual([]);
  });

  it("rejects malformed responseMapping and non-positive limits", () => {
    expect(
      messages(
        { method: "GET", path: "/x", responseMapping: { a: "not a path" } },
        [],
      ),
    ).toEqual([expect.stringContaining("dot-separated field path")]);
    expect(messages({ method: "GET", path: "/x", timeoutMs: 0 }, [])).toEqual([
      expect.stringContaining("timeoutMs must be a positive integer"),
    ]);
    expect(
      messages({ method: "GET", path: "/x", maxResponseBytes: 1.5 }, []),
    ).toEqual([
      expect.stringContaining("maxResponseBytes must be a positive integer"),
    ]);
  });
});

describe("validateSchema integrates x-rest-binding validation", () => {
  const withBinding = (binding: unknown) => ({
    type: "object",
    "x-graphql-operations": {
      queries: {
        geocode: {
          type: "[GeocodedLocation!]",
          args: { q: { type: "String!" } },
          "x-rest-binding": binding,
        },
      },
    },
  });

  it("accepts a valid binding", () => {
    expect(validateSchema(withBinding(PILOT_BINDING) as never).valid).toBe(
      true,
    );
  });

  it("rejects an invalid binding with a specific path", () => {
    const result = validateSchema(
      withBinding({ method: "POST", path: "/x" }) as never,
    );
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.path)).toContain(
      "$.x-graphql-operations.queries.geocode.x-rest-binding.method",
    );
  });
});

describe("parseOperations preserves x-rest-binding without changing SDL", () => {
  const base = {
    type: "[SearchResult!]!",
    args: { q: { type: "String!" } },
  };

  it("retains the binding on the parsed field", () => {
    const config = parseOperations({
      "x-graphql-operations": {
        queries: { search: { ...base, "x-rest-binding": PILOT_BINDING } },
      },
    });
    expect(config.queries[0].restBinding).toEqual(PILOT_BINDING);
  });

  it("emits identical SDL with and without the binding", () => {
    const annotated = parseOperations({
      "x-graphql-operations": {
        queries: { search: { ...base, "x-rest-binding": PILOT_BINDING } },
      },
    });
    const unannotated = parseOperations({
      "x-graphql-operations": { queries: { search: base } },
    });
    expect(generateOperationsSdl(annotated, "")).toBe(
      generateOperationsSdl(unannotated, ""),
    );
  });

  it("ignores a non-object binding", () => {
    const config = parseOperations({
      "x-graphql-operations": {
        queries: { search: { ...base, "x-rest-binding": "/search" } },
      },
    });
    expect(config.queries[0].restBinding).toBeUndefined();
  });
});

describe("meta-schema validates every x-graphql-operations schema", () => {
  const repoRoot = join(__dirname, "..", "..", "..");
  const meta = JSON.parse(
    readFileSync(
      join(repoRoot, "schema", "x-graphql-extensions.schema.json"),
      "utf8",
    ),
  );
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addSchema(meta, "x-graphql-extensions");
  const validateOperations = ajv.compile({
    $ref: "x-graphql-extensions#/$defs/graphqlOperations",
  });

  const scan = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      return entry.isDirectory()
        ? scan(full)
        : entry.name.endsWith(".json")
          ? [full]
          : [];
    });

  it("accepts all real-world schemas declaring x-graphql-operations", () => {
    const files = [
      ...scan(join(repoRoot, "converters", "test-data")),
      ...scan(join(repoRoot, "examples", "mesh-gateway", "schemas")),
    ].filter((file) => {
      try {
        return Boolean(
          JSON.parse(readFileSync(file, "utf8"))["x-graphql-operations"],
        );
      } catch {
        return false;
      }
    });
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const schema = JSON.parse(readFileSync(file, "utf8"));
      expect({
        file,
        valid: validateOperations(schema["x-graphql-operations"]),
      }).toEqual({
        file,
        valid: true,
      });
    }
  });

  it("rejects a binding-annotated schema with a non-GET binding", () => {
    expect(
      validateOperations({
        queries: {
          search: {
            type: "String",
            "x-rest-binding": { method: "POST", path: "/x" },
          },
        },
      }),
    ).toBe(false);
  });
});

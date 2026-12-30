/**
 * Tests for the Directive Filter Framework.
 */

import { parse } from "graphql";
import {
  DirectiveFilterMode,
  classifyDirective,
  shouldIncludeDirective,
  filterLineDirectives,
  filterSdlDirectives,
  ensureFederationDirectives,
  sdlHasFederationDirectives,
  FEDERATION_DIRECTIVES_SDL,
  FEDERATION_VERSION,
  federationLinkDirective,
  FEDERATION_IMPORTS,
} from "./directive-filter";

describe("classifyDirective", () => {
  it("classifies GraphQL spec built-ins", () => {
    expect(classifyDirective("@deprecated")).toBe("spec");
    expect(classifyDirective("@skip")).toBe("spec");
    expect(classifyDirective("@include")).toBe("spec");
    expect(classifyDirective("deprecated")).toBe("spec");
  });

  it("classifies Federation directives", () => {
    expect(classifyDirective("@key")).toBe("federation");
    expect(classifyDirective("@shareable")).toBe("federation");
    expect(classifyDirective("@external")).toBe("federation");
    expect(classifyDirective("@requires")).toBe("federation");
    expect(classifyDirective("@authenticated")).toBe("federation");
    expect(classifyDirective("@context")).toBe("federation");
    expect(classifyDirective("@fromContext")).toBe("federation");
    expect(classifyDirective("@cacheTag")).toBe("federation");
  });

  it("classifies the @link directive as federation", () => {
    // Mirrors the canonical list in converters/rust/src/directive_filter.rs.
    expect(classifyDirective("@link")).toBe("federation");
    expect(classifyDirective("link")).toBe("federation");
  });

  it("classifies production custom directives", () => {
    expect(classifyDirective("@constraint")).toBe("custom");
    expect(classifyDirective("@cache")).toBe("custom");
    expect(classifyDirective("@authorize")).toBe("custom");
    expect(classifyDirective("@mask")).toBe("custom");
    expect(classifyDirective("@rateLimit")).toBe("custom");
  });

  it("classifies unknown directives as custom", () => {
    expect(classifyDirective("@unknown")).toBe("custom");
  });
});

describe("shouldIncludeDirective", () => {
  it("includes everything when mode is ALL", () => {
    expect(shouldIncludeDirective("@key", "ALL")).toBe(true);
    expect(shouldIncludeDirective("@deprecated", "ALL")).toBe(true);
    expect(shouldIncludeDirective("@custom", "ALL")).toBe(true);
  });

  it("only includes spec directives in VIEWER_FRIENDLY", () => {
    expect(shouldIncludeDirective("@deprecated", "VIEWER_FRIENDLY")).toBe(true);
    expect(shouldIncludeDirective("@key", "VIEWER_FRIENDLY")).toBe(false);
    expect(shouldIncludeDirective("@shareable", "VIEWER_FRIENDLY")).toBe(false);
  });

  it("includes everything except draft in EXCLUDE_DRAFT", () => {
    expect(shouldIncludeDirective("@key", "EXCLUDE_DRAFT")).toBe(true);
    expect(shouldIncludeDirective("@deprecated", "EXCLUDE_DRAFT")).toBe(true);
  });

  it("respects CUSTOM exclusion list", () => {
    const mode: DirectiveFilterMode = { CUSTOM: ["@key"] };
    expect(shouldIncludeDirective("@key", mode)).toBe(false);
    expect(shouldIncludeDirective("@shareable", mode)).toBe(true);
  });

  it("keeps the filtering output unchanged for @link", () => {
    // Classifying @link as federation must not change what the filter emits.
    expect(shouldIncludeDirective("@link", "ALL")).toBe(true);
    expect(shouldIncludeDirective("@link", "EXCLUDE_DRAFT")).toBe(true);
    expect(shouldIncludeDirective("@link", "VIEWER_FRIENDLY")).toBe(false);
  });
});

describe("filterLineDirectives", () => {
  it("strips federation directives in viewer-friendly mode", () => {
    const line = '  id: ID! @key(fields: "id") @deprecated';
    const result = filterLineDirectives(line, "VIEWER_FRIENDLY");
    expect(result).toContain("@deprecated");
    expect(result).not.toContain("@key");
  });

  it("is a noop for ALL mode", () => {
    const line = '  id: ID! @key(fields: "id") @shareable';
    expect(filterLineDirectives(line, "ALL")).toBe(line);
  });

  it("handles directives on type declarations", () => {
    const line = 'type User @key(fields: "id") @shareable {';
    const result = filterLineDirectives(line, "VIEWER_FRIENDLY");
    expect(result).not.toContain("@key");
    expect(result).not.toContain("@shareable");
    expect(result).toContain("type User");
  });
});

describe("filterSdlDirectives", () => {
  it("strips directives from full SDL", () => {
    const sdl = `type User @key(fields: "id") {
  id: ID! @deprecated
  name: String @shareable
}`;
    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");
    expect(result).not.toContain("@key");
    expect(result).not.toContain("@shareable");
    expect(result).toContain("@deprecated");
  });

  it("is a noop for ALL mode", () => {
    const sdl = 'type User @key(fields: "id") { id: ID! }';
    expect(filterSdlDirectives(sdl, "ALL")).toBe(sdl);
  });

  it("preserves email addresses in description strings", () => {
    const description = '"Contact support@acme.com for help"';
    const sdl = `type Query { ${description} help: String }`;

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain(description);
    expect(() => parse(result)).not.toThrow();
  });

  it("preserves email addresses in argument defaults and returns parseable SDL", () => {
    const sdl = 'type Query { email(notify: String = "a@b.com"): Boolean }';

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain('notify: String = "a@b.com"');
    expect(() => parse(result)).not.toThrow();
  });

  it("ignores parentheses inside directive string arguments", () => {
    const sdl =
      'type User @key(fields: "value(with") @deprecated(reason: "value(with)parens") { id: ID }';

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).not.toContain("@key");
    expect(result).toContain('@deprecated(reason: "value(with)parens")');
    expect(() => parse(result)).not.toThrow();
  });

  it("preserves at signs in multiline block-string descriptions", () => {
    const sdl = `type Query {
  """
  Contact support@acme.com for help
  or mention @admins
  """
  help: String @shareable
}`;

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain("Contact support@acme.com for help");
    expect(result).toContain("or mention @admins");
    expect(result).not.toContain("@shareable");
    expect(() => parse(result)).not.toThrow();
  });

  it("does not treat at signs after escaped quotes as directives", () => {
    const sdl = 'type Query { field(arg: String = "a\\"@b"): String }';

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain('"a\\"@b"');
    expect(() => parse(result)).not.toThrow();
  });

  it("filters directives after strings containing at signs", () => {
    const sdl =
      'type Query { "Contact support@acme.com" help: String @shareable @deprecated }';

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain("Contact support@acme.com");
    expect(result).not.toContain("@shareable");
    expect(result).toContain("@deprecated");
    expect(() => parse(result)).not.toThrow();
  });

  it("preserves at signs inside SDL comments", () => {
    const sdl = `# Contact us at support@example.com
type Query {
  # Mentions @admins or @oncall
  id: ID @shareable
}`;

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain("# Contact us at support@example.com");
    expect(result).toContain("# Mentions @admins or @oncall");
    expect(result).not.toContain("@shareable");
    expect(() => parse(result)).not.toThrow();
  });

  it("handles multiline directive arguments without corrupting SDL", () => {
    const sdl = `type User @key(
  fields: "id"
) {
  id: ID!
}`;

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).not.toContain("@key");
    expect(result).not.toContain('fields: "id"');
    expect(result).toContain("type User");
    expect(result).toContain("id: ID!");
    expect(() => parse(result)).not.toThrow();
  });

  it("preserves multiline retained directive arguments", () => {
    const sdl = `type User @deprecated(
  reason: "use NewUser instead"
) {
  id: ID!
}`;

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain("@deprecated");
    expect(result).toContain('reason: "use NewUser instead"');
    expect(() => parse(result)).not.toThrow();
  });

  it("handles escaped triple quotes inside block strings", () => {
    const sdl = `"""
This block string contains an escaped \\""" triple quote and an email: support@acme.com
"""
type Query { help: String @shareable }`;

    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");

    expect(result).toContain("support@acme.com");
    expect(result).toContain('\\"""');
    expect(result).not.toContain("@shareable");
    expect(() => parse(result)).not.toThrow();
  });

  // Guards the output assembly staying linear in the SDL size. Trimming each
  // line's trailing whitespace by re-scanning (or re-slicing) the whole buffer
  // made this quadratic: ~11s for the input below, versus ~0.1s.
  it("stays linear on large SDL while still trimming trailing whitespace", () => {
    const lines = 12_000;
    const sdl = Array.from(
      { length: lines },
      (_, i) =>
        `  field${i}: String @deprecated(reason: "old") @key(fields: "id")   `,
    ).join("\n");

    const started = performance.now();
    const result = filterSdlDirectives(sdl, "VIEWER_FRIENDLY");
    const elapsed = performance.now() - started;

    const outputLines = result.split("\n");
    expect(outputLines).toHaveLength(lines);
    expect(outputLines[0]).toBe('  field0: String @deprecated(reason: "old")');
    expect(outputLines[lines - 1]).toBe(
      `  field${lines - 1}: String @deprecated(reason: "old")`,
    );
    expect(result).not.toContain("@key");
    expect(elapsed).toBeLessThan(5_000);
  }, 20_000);
});

describe("ensureFederationDirectives", () => {
  it("adds directives when missing", () => {
    const sdl = "type User { id: ID! }";
    const result = ensureFederationDirectives(sdl);
    expect(result).toContain("directive @key");
    expect(result).toContain("type User");
  });

  it("is a noop when directives already present", () => {
    const sdl =
      "directive @key(fields: FieldSet!) on OBJECT\ntype User { id: ID! }";
    expect(ensureFederationDirectives(sdl)).toBe(sdl);
  });
});

describe("sdlHasFederationDirectives", () => {
  it("detects existing directives", () => {
    expect(
      sdlHasFederationDirectives("directive @key(fields: FieldSet!) on OBJECT"),
    ).toBe(true);
    expect(sdlHasFederationDirectives("directive @shareable on OBJECT")).toBe(
      true,
    );
  });

  it("returns false for plain SDL", () => {
    expect(sdlHasFederationDirectives("type User { id: ID! }")).toBe(false);
  });
});

describe("federationLinkDirective", () => {
  it("produces an @link extend schema directive", () => {
    const link = federationLinkDirective();
    expect(link).toContain("@link");
    expect(link).toContain(`federation/v${FEDERATION_VERSION}`);
    expect(link).toContain("2.15");
    expect(link).toContain("@key");
  });
});

describe("FEDERATION_IMPORTS", () => {
  it("contains expected directives", () => {
    expect(FEDERATION_IMPORTS).toContain("@key");
    expect(FEDERATION_IMPORTS).toContain("@shareable");
    expect(FEDERATION_IMPORTS).toContain("@authenticated");
  });
});

describe("FEDERATION_DIRECTIVES_SDL", () => {
  it("contains all standard directives", () => {
    expect(FEDERATION_DIRECTIVES_SDL).toContain("directive @key");
    expect(FEDERATION_DIRECTIVES_SDL).toContain("directive @shareable");
    expect(FEDERATION_DIRECTIVES_SDL).toContain("directive @authenticated");
    expect(FEDERATION_DIRECTIVES_SDL).toContain("directive @constraint");
    expect(FEDERATION_DIRECTIVES_SDL).toContain("directive @cache");
  });

  it("matches the Federation 2.x subgraph spec directive signatures", () => {
    // @shareable is repeatable since Federation 2.2.
    expect(FEDERATION_DIRECTIVES_SDL).toContain(
      "directive @shareable repeatable on FIELD_DEFINITION | OBJECT",
    );
    // @external has no `reason` argument in the subgraph spec SDL.
    expect(FEDERATION_DIRECTIVES_SDL).toContain(
      "directive @external on FIELD_DEFINITION | OBJECT",
    );
    expect(FEDERATION_DIRECTIVES_SDL).not.toContain(
      "directive @external(reason:",
    );
    // @composeDirective takes a non-null `name`.
    expect(FEDERATION_DIRECTIVES_SDL).toContain(
      "directive @composeDirective(name: String!) repeatable on SCHEMA",
    );
    // @context/@fromContext (Federation 2.8) and @cacheTag (2.12) are declared.
    expect(FEDERATION_DIRECTIVES_SDL).toContain(
      "directive @context(name: String!) repeatable on INTERFACE | OBJECT | UNION",
    );
    expect(FEDERATION_DIRECTIVES_SDL).toContain(
      "directive @fromContext(field: ContextFieldValue) on ARGUMENT_DEFINITION",
    );
    expect(FEDERATION_DIRECTIVES_SDL).toContain(
      "directive @cacheTag(format: String!) repeatable on OBJECT | FIELD_DEFINITION",
    );
  });

  it("parses as valid GraphQL SDL", () => {
    expect(() => parse(FEDERATION_DIRECTIVES_SDL)).not.toThrow();
  });
});

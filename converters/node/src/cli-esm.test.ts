/**
 * Regression guards for the published `validate-x-graphql` CLI.
 *
 * The package is published as ESM (`"type": "module"`), so the CLI has to
 * load under Node's ESM resolver:
 *
 * - every relative import needs an explicit `.js` extension, because the
 *   compiler emits specifiers verbatim and Node's ESM loader does not guess
 *   extensions;
 * - the "run when executed directly" guard cannot use the CommonJS-only
 *   `require.main === module` bindings, which do not exist in an ESM module;
 * - `package.json` has to expose the CLI through a `bin` entry, otherwise
 *   `npx validate-x-graphql` cannot resolve it.
 */

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";

const SRC_DIR = __dirname;
const PACKAGE_DIR = path.resolve(SRC_DIR, "..");

const CLI_SOURCE = "validate-x-graphql.ts";
const CLI_BIN_NAME = "validate-x-graphql";

interface PackageJson {
  name?: string;
  type?: string;
  bin?: Record<string, string>;
  files?: string[];
}

interface TsConfigJson {
  compilerOptions?: {
    outDir?: string;
    rootDir?: string;
  };
}

/**
 * Extract the module specifiers of a TypeScript source file.
 *
 * Covers the three static forms that end up in the emitted JavaScript:
 * `import ... from "..."`, `export ... from "..."` and `import("...")`.
 */
function collectSpecifiers(source: string): string[] {
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];

  const specifiers = new Set<string>();
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      specifiers.add(match[1]);
    }
  }

  return [...specifiers];
}

/**
 * Walk the relative import graph of the CLI entrypoint.
 *
 * @returns every relative specifier reachable from the entrypoint, together
 *   with the source file it was found in.
 */
function collectRelativeImports(
  entryFile: string,
): { from: string; specifier: string }[] {
  const found: { from: string; specifier: string }[] = [];
  const visited = new Set<string>();
  const queue = [entryFile];

  while (queue.length > 0) {
    const current = queue.shift() as string;
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);

    const source = fs.readFileSync(path.join(SRC_DIR, current), "utf-8");
    for (const specifier of collectSpecifiers(source)) {
      if (!specifier.startsWith(".")) {
        continue;
      }

      found.push({ from: current, specifier });
      queue.push(`${specifier.replace(/\.js$/, "")}.ts`);
    }
  }

  return found;
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
}

/**
 * Mirror the `rootDir`/`outDir` mapping the TypeScript compiler applies, so we
 * can predict which file the build produces for a given source file.
 */
function buildOutputPath(tsconfig: TsConfigJson, sourceFile: string): string {
  const outDir = (tsconfig.compilerOptions?.outDir ?? ".").replace(/^\.\//, "");
  const rootDir = (tsconfig.compilerOptions?.rootDir ?? ".").replace(
    /^\.\//,
    "",
  );

  const relativeToRoot = path
    .relative(
      path.join(PACKAGE_DIR, rootDir),
      path.join(PACKAGE_DIR, sourceFile),
    )
    .split(path.sep)
    .join("/");

  const compiled = relativeToRoot.replace(/\.ts$/, ".js");
  return `${outDir}/${compiled}`;
}

describe("validate-x-graphql CLI (ESM)", () => {
  describe("relative imports", () => {
    it("uses an explicit .js extension for every relative import", () => {
      const imports = collectRelativeImports(CLI_SOURCE);

      expect(imports.length).toBeGreaterThan(0);

      const extensionless = imports.filter(
        ({ specifier }) => !specifier.endsWith(".js"),
      );
      expect(extensionless).toEqual([]);
    });

    it("resolves every relative import to an existing source file", () => {
      const imports = collectRelativeImports(CLI_SOURCE);

      for (const { from, specifier } of imports) {
        const target = path.resolve(
          path.dirname(path.join(SRC_DIR, from)),
          specifier.replace(/\.js$/, ".ts"),
        );
        expect({ from, specifier, exists: fs.existsSync(target) }).toEqual({
          from,
          specifier,
          exists: true,
        });
      }
    });

    it("declares an ESM-safe direct-execution guard", () => {
      const source = fs.readFileSync(path.join(SRC_DIR, CLI_SOURCE), "utf-8");

      expect(source).toContain("import.meta.url");
      expect(source).toContain("process.argv[1]");
    });
  });

  describe("package manifest", () => {
    const pkg = readJson<PackageJson>(path.join(PACKAGE_DIR, "package.json"));
    const tsconfig = readJson<TsConfigJson>(
      path.join(PACKAGE_DIR, "tsconfig.json"),
    );

    it("publishes the package as ESM", () => {
      expect(pkg.type).toBe("module");
    });

    it("exposes the CLI through a bin entry", () => {
      expect(pkg.bin).toBeDefined();
      expect(pkg.bin?.[CLI_BIN_NAME]).toBe("dist/validate-x-graphql.js");
    });

    it("points the bin entry at a file the build produces", () => {
      const expected = buildOutputPath(tsconfig, `src/${CLI_SOURCE}`);

      expect(expected).toBe("dist/validate-x-graphql.js");
      expect(pkg.bin?.[CLI_BIN_NAME]).toBe(expected);
    });

    it("publishes the directory the bin entry lives in", () => {
      expect(pkg.files).toContain("dist");
    });

    it("gives the CLI source a shebang", () => {
      const source = fs.readFileSync(path.join(SRC_DIR, CLI_SOURCE), "utf-8");

      expect(source.startsWith("#!/usr/bin/env node")).toBe(true);
    });
  });

  describe("built CLI", () => {
    let outDir: string;

    beforeAll(() => {
      outDir = fs.mkdtempSync(path.join(os.tmpdir(), "jxql-cli-"));

      const configFile = ts.readConfigFile(
        path.join(PACKAGE_DIR, "tsconfig.json"),
        ts.sys.readFile,
      );
      const parsed = ts.parseJsonConfigFileContent(
        configFile.config,
        ts.sys,
        PACKAGE_DIR,
      );

      const program = ts.createProgram([path.join(SRC_DIR, CLI_SOURCE)], {
        ...parsed.options,
        outDir,
        rootDir: SRC_DIR,
        declaration: false,
        declarationMap: false,
        sourceMap: false,
        incremental: false,
        composite: false,
      });

      const diagnostics = [
        ...program.getConfigFileParsingDiagnostics(),
        ...program.getSyntacticDiagnostics(),
        ...program.getSemanticDiagnostics(),
      ];
      expect(
        diagnostics.map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
        ),
      ).toEqual([]);

      program.emit();

      // The compiled output is ESM, so the temporary directory has to declare
      // it as well - otherwise Node would load the files as CommonJS.
      fs.writeFileSync(
        path.join(outDir, "package.json"),
        JSON.stringify({ type: "module" }),
      );
    });

    afterAll(() => {
      fs.rmSync(outDir, { recursive: true, force: true });
    });

    function runCli(args: string[]): string {
      return execFileSync(
        process.execPath,
        [path.join(outDir, "validate-x-graphql.js"), ...args],
        { encoding: "utf-8" },
      );
    }

    it("does not emit CommonJS-only bindings", () => {
      const compiled = fs.readFileSync(
        path.join(outDir, "validate-x-graphql.js"),
        "utf-8",
      );

      expect(compiled).not.toMatch(/\brequire\s*\(/);
      expect(compiled).not.toMatch(/\brequire\.main\b/);
      expect(compiled).not.toMatch(/\bmodule\.exports\b/);
    });

    it("loads and prints the help text", () => {
      const stdout = runCli(["--help"]);

      expect(stdout).toContain("X-GraphQL Schema Validator");
      expect(stdout).toContain("validate-x-graphql <schema-file>");
    });

    it("validates a schema that uses x-graphql extensions", () => {
      const schemaPath = path.join(outDir, "valid-schema.json");
      fs.writeFileSync(
        schemaPath,
        JSON.stringify({
          type: "object",
          "x-graphql-typeName": "Widget",
          properties: {
            id: { type: "string", "x-graphql-fieldName": "identifier" },
          },
        }),
      );

      const stdout = runCli([schemaPath]);

      expect(stdout).toContain("Files validated: 1");
      expect(stdout).toContain("Total errors: 0");
    });

    it("exits with a non-zero status when no schema file is given", () => {
      expect(() => runCli([])).toThrow();
    });
  });
});

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "graphql";
import { Converter } from "@json-schema-x-graphql/core";

const require = createRequire(import.meta.url);
const {
  BINDINGS_FILE_NAME,
  DEFAULT_CONVERTER_OPTIONS,
  MANIFEST_COMPILER_OPTIONS,
  MANIFEST_FORMAT_VERSION,
  buildRestBindingsDocument,
  canonicalJson,
  collectEndpointSchemas,
  compareCodeUnits,
  formatCompiledSdl,
  loadEndpointsConfig,
  sha256Hex,
  writeFileAtomic,
} = require("../lib/artifacts.js");

const SAFE_ENDPOINT_NAME = /^[A-Za-z0-9_-]+$/;

export async function compileSchemas({
  gatewayDir = path.resolve(import.meta.dirname, ".."),
  compiledDirName = "compiled",
} = {}) {
  const { config, endpointsConfigSha256 } = loadEndpointsConfig(gatewayDir);
  const compiledDir = path.join(gatewayDir, compiledDirName);
  fs.mkdirSync(compiledDir, { recursive: true });

  const converter = new Converter();
  const artifacts = [];
  const bindingEntries = [];
  const expectedSdlFiles = new Set();

  const sortedEndpoints = [...config.endpoints].sort((a, b) =>
    compareCodeUnits(a.name, b.name),
  );

  for (const endpoint of sortedEndpoints) {
    if (!SAFE_ENDPOINT_NAME.test(endpoint.name)) {
      throw new Error(
        `Invalid endpoint name "${endpoint.name}": must match ${SAFE_ENDPOINT_NAME}.`,
      );
    }

    const schemaRefs = collectEndpointSchemas(gatewayDir, endpoint);
    if (schemaRefs.length !== 1) {
      throw new Error(
        `Endpoint "${endpoint.name}" references ${schemaRefs.length} distinct schema files; expected exactly 1.`,
      );
    }

    const primarySchemaRef = schemaRefs[0];
    const schemaBytes = fs.readFileSync(primarySchemaRef.absolutePath);
    const jsonSchema = JSON.parse(schemaBytes.toString("utf8"));

    const conversionResult = await converter.convert({
      jsonSchema,
      options: DEFAULT_CONVERTER_OPTIONS,
    });

    if (!conversionResult.success || !conversionResult.output) {
      throw new Error(
        `Failed to convert schema "${primarySchemaRef.relativePosixPath}" for endpoint "${endpoint.name}": ${JSON.stringify(conversionResult.diagnostics ?? [])}`,
      );
    }

    const sdlText = formatCompiledSdl(conversionResult.output);
    // Validate generated SDL parses cleanly before writing artifacts.
    parse(sdlText);

    const sdlFileName = `${endpoint.name}.graphql`;
    const sdlRelPath = `${compiledDirName}/${sdlFileName}`;
    const sdlAbsPath = path.join(compiledDir, sdlFileName);
    const sdlSha256 = sha256Hex(Buffer.from(sdlText, "utf8"));

    writeFileAtomic(sdlAbsPath, sdlText);
    expectedSdlFiles.add(sdlFileName);

    bindingEntries.push({ endpoint, jsonSchema });

    artifacts.push({
      name: endpoint.name,
      sdlPath: sdlRelPath,
      sdlSha256,
      sources: {
        endpointsConfig: endpointsConfigSha256,
        schemas: [
          {
            path: primarySchemaRef.relativePosixPath,
            sha256: sha256Hex(schemaBytes),
          },
        ],
      },
      // Filled in below once the shared bindings document is written.
      bindingsPath: null,
      bindingsSha256: null,
    });
  }

  for (const entry of fs.readdirSync(compiledDir)) {
    if (entry.endsWith(".graphql") && !expectedSdlFiles.has(entry)) {
      fs.rmSync(path.join(compiledDir, entry), { force: true });
    }
  }

  // Extract declarative x-rest-binding metadata into the shared sidecar.
  // Always written (possibly with an empty `bindings` map) so the manifest
  // contract is stable; only endpoints with bindings get a bindingsPath.
  const bindingsDocument = buildRestBindingsDocument(bindingEntries);
  const bindingsText = canonicalJson(bindingsDocument);
  const bindingsAbsPath = path.join(compiledDir, BINDINGS_FILE_NAME);
  writeFileAtomic(bindingsAbsPath, bindingsText);
  const bindingsSha256 = sha256Hex(Buffer.from(bindingsText, "utf8"));
  for (const artifact of artifacts) {
    if (bindingsDocument.bindings[artifact.name]) {
      artifact.bindingsPath = `${compiledDirName}/${BINDINGS_FILE_NAME}`;
      artifact.bindingsSha256 = bindingsSha256;
    }
  }

  const manifest = {
    formatVersion: MANIFEST_FORMAT_VERSION,
    compilerOptions: MANIFEST_COMPILER_OPTIONS,
    artifacts,
  };

  const manifestPath = path.join(compiledDir, "manifest.json");
  writeFileAtomic(manifestPath, canonicalJson(manifest));

  return {
    compiledDir,
    manifestPath,
    manifest,
    bindingsPath: bindingsAbsPath,
    bindings: bindingsDocument,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(new URL(import.meta.url))
    );
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (isMainModule()) {
  compileSchemas()
    .then(({ compiledDir, manifest }) => {
      console.log(
        `Compiled ${manifest.artifacts.length} gateway SDL artifact(s) into ${path.relative(process.cwd(), compiledDir) || "."}/`,
      );
      for (const artifact of manifest.artifacts) {
        console.log(`  - ${artifact.name} -> ${artifact.sdlPath}`);
      }
    })
    .catch((error) => {
      console.error(`Schema compilation failed: ${error.message}`);
      process.exit(1);
    });
}

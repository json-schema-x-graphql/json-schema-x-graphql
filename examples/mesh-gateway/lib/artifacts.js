const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("yaml");

const MANIFEST_FORMAT_VERSION = "1.0";
const REMEDY_MESSAGE =
  'Run "pnpm run compile-schemas" to regenerate compiled artifacts.';

const FEDERATION_HEADER = [
  "extend schema",
  '  @link(url: "https://specs.apollo.dev/federation/v2.9",',
  '        import: ["@key", "@shareable", "@external"])',
].join("\n");

const DEFAULT_CONVERTER_OPTIONS = {
  includeDescriptions: true,
  preserveFieldOrder: true,
  validate: false,
  inferIds: false,
  federationVersion: "V2",
  includeFederationDirectives: true,
  namingConvention: "GRAPHQL_IDIOMATIC",
  outputFormat: "SDL",
  excludeTypes: [],
  includeOperationalTypes: true,
};

const MANIFEST_COMPILER_OPTIONS = {
  federationVersion: DEFAULT_CONVERTER_OPTIONS.federationVersion,
  namingConvention: DEFAULT_CONVERTER_OPTIONS.namingConvention,
};

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sha256Hex(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function sortJsonKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort(compareCodeUnits)) {
      sorted[key] = sortJsonKeys(value[key]);
    }
    return sorted;
  }
  return value;
}

function canonicalJson(value) {
  return `${JSON.stringify(sortJsonKeys(value), null, 2)}\n`;
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`,
  );
  try {
    fs.writeFileSync(tempPath, content, "utf8");
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup failure when rethrowing original error.
    }
    throw error;
  }
}

function resolveContainedRelativePath(gatewayDir, candidatePath, label) {
  if (typeof candidatePath !== "string" || candidatePath.trim() === "") {
    throw new Error(`${label} must be a non-empty relative path.`);
  }
  if (path.isAbsolute(candidatePath)) {
    throw new Error(`${label} must be a relative path, got "${candidatePath}".`);
  }
  const resolvedRoot = path.resolve(gatewayDir);
  const resolvedTarget = path.resolve(resolvedRoot, candidatePath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `${label} "${candidatePath}" escapes gateway directory "${gatewayDir}".`,
    );
  }
  return {
    absolutePath: resolvedTarget,
    relativePosixPath: rel.split(path.sep).join("/"),
  };
}

function loadEndpointsConfig(gatewayDir) {
  const configPath = path.join(gatewayDir, "endpoints-config.yaml");
  if (!fs.existsSync(configPath)) {
    throw new Error(
      `Missing endpoints catalog at "${configPath}". ${REMEDY_MESSAGE}`,
    );
  }
  const rawBytes = fs.readFileSync(configPath);
  const parsed = yaml.parse(rawBytes.toString("utf8"));
  if (!parsed || !Array.isArray(parsed.endpoints)) {
    throw new Error(
      `Invalid endpoints-config.yaml: expected top-level "endpoints" array.`,
    );
  }
  const seenNames = new Set();
  for (const endpoint of parsed.endpoints) {
    if (!endpoint || typeof endpoint.name !== "string" || !endpoint.name) {
      throw new Error('Invalid endpoint entry: missing string "name".');
    }
    if (seenNames.has(endpoint.name)) {
      throw new Error(
        `Duplicate endpoint name "${endpoint.name}" in endpoints-config.yaml.`,
      );
    }
    seenNames.add(endpoint.name);
  }
  return {
    configPath,
    config: parsed,
    endpointsConfigSha256: `sha256:${sha256Hex(rawBytes)}`,
  };
}

function collectEndpointSchemas(gatewayDir, endpoint) {
  const ops = Array.isArray(endpoint.operations) ? endpoint.operations : [];
  if (ops.length === 0) {
    throw new Error(
      `Endpoint "${endpoint.name}" defines no operations in endpoints-config.yaml.`,
    );
  }
  const byRelPath = new Map();
  for (const op of ops) {
    if (!op || typeof op.schema !== "string" || !op.schema) {
      throw new Error(
        `Endpoint "${endpoint.name}" has an operation without a "schema" path.`,
      );
    }
    const resolved = resolveContainedRelativePath(
      gatewayDir,
      op.schema,
      `Endpoint "${endpoint.name}" operation schema`,
    );
    if (!byRelPath.has(resolved.relativePosixPath)) {
      byRelPath.set(resolved.relativePosixPath, resolved);
    }
  }
  return [...byRelPath.values()].sort((a, b) =>
    compareCodeUnits(a.relativePosixPath, b.relativePosixPath),
  );
}

function formatCompiledSdl(sdlBody) {
  const normalizedBody = sdlBody.replace(/^\s+/, "").replace(/\s+$/, "");
  return `${FEDERATION_HEADER}\n\n${normalizedBody}\n`;
}

function resolveCompileMode(env = process.env) {
  const raw = env.MESH_GATEWAY_COMPILE_MODE;
  if (raw === undefined || raw === "") {
    return "compiled";
  }
  if (raw === "compiled" || raw === "dev") {
    return raw;
  }
  throw new Error(
    `Invalid MESH_GATEWAY_COMPILE_MODE="${raw}". Expected "compiled" (or unset) or "dev".`,
  );
}

function loadCompiledArtifacts({
  gatewayDir = path.resolve(__dirname, ".."),
  compiledDirName = "compiled",
} = {}) {
  const { config, endpointsConfigSha256 } = loadEndpointsConfig(gatewayDir);
  const compiledDir = path.join(gatewayDir, compiledDirName);
  const manifestPath = path.join(compiledDir, "manifest.json");

  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Missing compiled manifest at "${manifestPath}". ${REMEDY_MESSAGE}`,
    );
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Corrupt compiled manifest at "${manifestPath}": ${error.message}. ${REMEDY_MESSAGE}`,
    );
  }

  if (!manifest || manifest.formatVersion !== MANIFEST_FORMAT_VERSION) {
    throw new Error(
      `Unsupported compiled manifest formatVersion "${manifest?.formatVersion}" in "${manifestPath}" (expected "${MANIFEST_FORMAT_VERSION}"). ${REMEDY_MESSAGE}`,
    );
  }

  if (!Array.isArray(manifest.artifacts)) {
    throw new Error(
      `Invalid compiled manifest at "${manifestPath}": "artifacts" must be an array. ${REMEDY_MESSAGE}`,
    );
  }

  const artifactsByManifestName = new Map();
  for (const entry of manifest.artifacts) {
    if (!entry || typeof entry.name !== "string" || !entry.name) {
      throw new Error(
        `Invalid artifact entry in "${manifestPath}": missing "name". ${REMEDY_MESSAGE}`,
      );
    }
    if (artifactsByManifestName.has(entry.name)) {
      throw new Error(
        `Duplicate artifact "${entry.name}" in "${manifestPath}". ${REMEDY_MESSAGE}`,
      );
    }
    artifactsByManifestName.set(entry.name, entry);
  }

  const endpointNames = new Set(config.endpoints.map((ep) => ep.name));
  for (const manifestName of artifactsByManifestName.keys()) {
    if (!endpointNames.has(manifestName)) {
      throw new Error(
        `Stale compiled artifact "${manifestName}" in "${manifestPath}" is no longer in endpoints-config.yaml. ${REMEDY_MESSAGE}`,
      );
    }
  }

  const loadedByName = new Map();
  for (const endpoint of config.endpoints) {
    const artifact = artifactsByManifestName.get(endpoint.name);
    if (!artifact) {
      throw new Error(
        `Missing compiled artifact entry for endpoint "${endpoint.name}" in "${manifestPath}". ${REMEDY_MESSAGE}`,
      );
    }

    let sdlResolved;
    try {
      sdlResolved = resolveContainedRelativePath(
        gatewayDir,
        artifact.sdlPath,
        `Artifact "${endpoint.name}" sdlPath`,
      );
    } catch (error) {
      throw new Error(`${error.message} ${REMEDY_MESSAGE}`);
    }

    if (!fs.existsSync(sdlResolved.absolutePath)) {
      throw new Error(
        `Missing compiled SDL file "${sdlResolved.relativePosixPath}" for endpoint "${endpoint.name}". ${REMEDY_MESSAGE}`,
      );
    }

    const sdlBytes = fs.readFileSync(sdlResolved.absolutePath);
    const actualSdlSha = sha256Hex(sdlBytes);
    if (artifact.sdlSha256 !== actualSdlSha) {
      throw new Error(
        `Stale or corrupt compiled SDL "${sdlResolved.relativePosixPath}" for endpoint "${endpoint.name}" (expected sha256 ${artifact.sdlSha256}, got ${actualSdlSha}). ${REMEDY_MESSAGE}`,
      );
    }

    if (artifact.sources?.endpointsConfig !== endpointsConfigSha256) {
      throw new Error(
        `Stale compiled artifact "${endpoint.name}": endpoints-config.yaml changed since compilation. ${REMEDY_MESSAGE}`,
      );
    }

    const expectedSchemas = collectEndpointSchemas(gatewayDir, endpoint);
    const manifestSchemas = Array.isArray(artifact.sources?.schemas)
      ? artifact.sources.schemas
      : null;

    if (!manifestSchemas || manifestSchemas.length !== expectedSchemas.length) {
      throw new Error(
        `Stale compiled artifact "${endpoint.name}": referenced schema list changed in endpoints-config.yaml. ${REMEDY_MESSAGE}`,
      );
    }

    const parsedSchemas = [];
    for (let i = 0; i < expectedSchemas.length; i += 1) {
      const expected = expectedSchemas[i];
      const recorded = manifestSchemas[i];
      if (!recorded || recorded.path !== expected.relativePosixPath) {
        throw new Error(
          `Stale compiled artifact "${endpoint.name}": schema path mismatch (expected "${expected.relativePosixPath}", got "${recorded?.path}"). ${REMEDY_MESSAGE}`,
        );
      }
      if (!fs.existsSync(expected.absolutePath)) {
        throw new Error(
          `Missing source schema "${expected.relativePosixPath}" for endpoint "${endpoint.name}". ${REMEDY_MESSAGE}`,
        );
      }
      const schemaBytes = fs.readFileSync(expected.absolutePath);
      const actualSchemaSha = sha256Hex(schemaBytes);
      if (recorded.sha256 !== actualSchemaSha) {
        throw new Error(
          `Stale compiled artifact "${endpoint.name}": source schema "${expected.relativePosixPath}" changed since compilation. ${REMEDY_MESSAGE}`,
        );
      }
      parsedSchemas.push(JSON.parse(schemaBytes.toString("utf8")));
    }

    loadedByName.set(endpoint.name, {
      name: endpoint.name,
      sdl: sdlBytes.toString("utf8"),
      sdlPath: sdlResolved.relativePosixPath,
      sdlSha256: actualSdlSha,
      jsonSchema: parsedSchemas[0],
      bindingsPath: artifact.bindingsPath ?? null,
    });
  }

  return {
    config,
    manifest,
    artifactsByName: loadedByName,
  };
}

module.exports = {
  DEFAULT_CONVERTER_OPTIONS,
  FEDERATION_HEADER,
  MANIFEST_COMPILER_OPTIONS,
  MANIFEST_FORMAT_VERSION,
  canonicalJson,
  collectEndpointSchemas,
  compareCodeUnits,
  formatCompiledSdl,
  loadCompiledArtifacts,
  loadEndpointsConfig,
  resolveCompileMode,
  resolveContainedRelativePath,
  sha256Hex,
  writeFileAtomic,
};

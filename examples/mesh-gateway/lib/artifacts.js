const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("yaml");

const MANIFEST_FORMAT_VERSION = "1.0";
const BINDINGS_FORMAT_VERSION = "1.0";
const BINDINGS_FILE_NAME = "rest-bindings.json";

const REST_BINDING_KEYS = new Set([
  "method",
  "baseUrl",
  "path",
  "params",
  "headers",
  "responseMapping",
  "timeoutMs",
  "maxResponseBytes",
]);
const BINDING_KIND_BY_GROUP = {
  queries: "query",
  mutations: "mutation",
  subscriptions: "subscription",
};
const DOTTED_FIELD_PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
const PLACEHOLDER_PATTERN = /\{([^{}]*)\}/g;
const VALID_PLACEHOLDER = /^(args|representations)\.([_A-Za-z][_0-9A-Za-z]*)$/;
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

// baseUrl must be a plain http(s) origin/prefix: credentials
// (`https://good@evil/`), query strings, and fragments would let a
// binding silently target a different origin than it appears to.
function isSafeBaseUrl(value) {
  if (typeof value !== "string") return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === ""
  );
}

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


function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateBindingPlaceholders(template, declaredArgNames, path) {
  for (const match of template.matchAll(PLACEHOLDER_PATTERN)) {
    const parsed = VALID_PLACEHOLDER.exec(match[1]);
    if (!parsed) {
      throw new Error(
        `Invalid x-rest-binding at ${path}: placeholder "{${match[1]}}" must use {args.<name>} or {representations.<name>}.`,
      );
    }
    if (parsed[1] === "args" && !declaredArgNames.has(parsed[2])) {
      throw new Error(
        `Invalid x-rest-binding at ${path}: placeholder "{args.${parsed[2]}}" does not match a declared operation argument.`,
      );
    }
  }
}

// Compile-time validation mirroring `validateRestBinding` in
// converters/node/src/x-graphql-validator.ts. Kept dependency-free so
// compiled mode never needs @json-schema-x-graphql/core.
function validateRestBinding(binding, path, declaredArgNames) {
  if (!isPlainObject(binding)) {
    throw new Error(`Invalid x-rest-binding at ${path}: must be an object.`);
  }
  for (const key of Object.keys(binding)) {
    if (!REST_BINDING_KEYS.has(key)) {
      throw new Error(
        `Invalid x-rest-binding at ${path}: unknown property "${key}".`,
      );
    }
  }
  if (binding.method !== "GET") {
    throw new Error(
      `Invalid x-rest-binding at ${path}.method: must be "GET" (received ${JSON.stringify(binding.method)}).`,
    );
  }
  if (binding.baseUrl !== undefined && !isSafeBaseUrl(binding.baseUrl)) {
    throw new Error(
      `Invalid x-rest-binding at ${path}.baseUrl: must be an http:// or https:// URL without credentials, query, or fragment.`,
    );
  }
  if (typeof binding.path !== "string" || !binding.path.startsWith("/")) {
    throw new Error(
      `Invalid x-rest-binding at ${path}.path: must be a string starting with "/".`,
    );
  }
  validateBindingPlaceholders(binding.path, declaredArgNames, `${path}.path`);
  for (const section of ["params", "headers"]) {
    const value = binding[section];
    if (value === undefined) continue;
    if (!isPlainObject(value)) {
      throw new Error(
        `Invalid x-rest-binding at ${path}.${section}: must be an object mapping strings to strings.`,
      );
    }
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry !== "string") {
        throw new Error(
          `Invalid x-rest-binding at ${path}.${section}.${key}: must be a string.`,
        );
      }
      if (section === "params") {
        validateBindingPlaceholders(entry, declaredArgNames, `${path}.params.${key}`);
      }
    }
  }
  if (binding.responseMapping !== undefined) {
    if (!isPlainObject(binding.responseMapping)) {
      throw new Error(
        `Invalid x-rest-binding at ${path}.responseMapping: must be an object mapping field names to dot-separated REST paths.`,
      );
    }
    for (const [key, entry] of Object.entries(binding.responseMapping)) {
      if (typeof entry !== "string" || !DOTTED_FIELD_PATH.test(entry)) {
        throw new Error(
          `Invalid x-rest-binding at ${path}.responseMapping.${key}: must be a dot-separated field path.`,
        );
      }
    }
  }
  for (const numericKey of ["timeoutMs", "maxResponseBytes"]) {
    const value = binding[numericKey];
    if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
      throw new Error(
        `Invalid x-rest-binding at ${path}.${numericKey}: must be a positive integer.`,
      );
    }
  }
}

// Extract and normalize every `x-rest-binding` declared by one endpoint's
// schema, keyed by `<kind>.<fieldName>`. `baseUrl` defaults to the endpoint
// config and `User-Agent` is defaulted from `userAgent`; explicit binding
// values win. Returns an empty object when the schema declares no bindings.
function extractRestBindingsForEndpoint(endpoint, jsonSchema) {
  const bindings = {};
  const operations = isPlainObject(jsonSchema) ? jsonSchema["x-graphql-operations"] : undefined;
  if (!isPlainObject(operations)) return bindings;
  for (const [group, kind] of Object.entries(BINDING_KIND_BY_GROUP)) {
    const fields = operations[group];
    if (!isPlainObject(fields)) continue;
    for (const [fieldName, fieldConfig] of Object.entries(fields)) {
      if (!isPlainObject(fieldConfig)) continue;
      const rawBinding = fieldConfig["x-rest-binding"];
      if (rawBinding === undefined) continue;
      const argsObj = isPlainObject(fieldConfig.args ?? fieldConfig.arguments)
        ? (fieldConfig.args ?? fieldConfig.arguments)
        : {};
      const declaredArgNames = new Set(Object.keys(argsObj));
      const path = `x-graphql-operations.${group}.${fieldName}.x-rest-binding`;
      validateRestBinding(rawBinding, path, declaredArgNames);
      const normalized = JSON.parse(JSON.stringify(rawBinding));
      if (normalized.baseUrl === undefined) {
        if (typeof endpoint.baseUrl !== "string" || !endpoint.baseUrl) {
          throw new Error(
            `Invalid x-rest-binding at ${path}: missing baseUrl and endpoint "${endpoint.name}" declares no baseUrl.`,
          );
        }
        normalized.baseUrl = endpoint.baseUrl;
      }
      if (typeof endpoint.userAgent === "string" && endpoint.userAgent) {
        normalized.headers = { ...(normalized.headers ?? {}) };
        const hasUserAgent = Object.keys(normalized.headers).some(
          (key) => key.toLowerCase() === "user-agent",
        );
        if (!hasUserAgent) normalized.headers["User-Agent"] = endpoint.userAgent;
      }
      bindings[`${kind}.${fieldName}`] = normalized;
    }
  }
  return bindings;
}

// Build the deterministic `rest-bindings.json` document from
// `{ endpoint, jsonSchema }` entries, keyed by endpoint name. Endpoints
// without bindings are omitted; the document itself is always produced.
function buildRestBindingsDocument(entries) {
  const bindings = {};
  for (const { endpoint, jsonSchema } of entries) {
    const endpointBindings = extractRestBindingsForEndpoint(endpoint, jsonSchema);
    if (Object.keys(endpointBindings).length > 0) {
      bindings[endpoint.name] = endpointBindings;
    }
  }
  return { bindingsFormatVersion: BINDINGS_FORMAT_VERSION, bindings };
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

  // Verify the shared rest-bindings.json once: every artifact that
  // declares a bindingsPath must point at the same file, whose contents
  // hash to each artifact's recorded bindingsSha256.
  const bindingsPaths = new Set(
    manifest.artifacts
      .map((entry) => entry.bindingsPath ?? null)
      .filter((value) => value !== null),
  );
  let restBindings = null;
  if (bindingsPaths.size > 1) {
    throw new Error(
      `Invalid compiled manifest at "${manifestPath}": multiple distinct bindingsPath values (${[...bindingsPaths].join(", ")}). ${REMEDY_MESSAGE}`,
    );
  }
  if (bindingsPaths.size === 1) {
    const [bindingsPath] = bindingsPaths;
    let bindingsResolved;
    try {
      bindingsResolved = resolveContainedRelativePath(
        gatewayDir,
        bindingsPath,
        "Compiled bindingsPath",
      );
    } catch (error) {
      throw new Error(`${error.message} ${REMEDY_MESSAGE}`);
    }
    if (!fs.existsSync(bindingsResolved.absolutePath)) {
      throw new Error(
        `Missing compiled bindings file "${bindingsResolved.relativePosixPath}". ${REMEDY_MESSAGE}`,
      );
    }
    const bindingsBytes = fs.readFileSync(bindingsResolved.absolutePath);
    const actualBindingsSha = sha256Hex(bindingsBytes);
    for (const entry of manifest.artifacts) {
      if (entry.bindingsPath !== null && entry.bindingsPath !== undefined) {
        if (entry.bindingsSha256 !== actualBindingsSha) {
          throw new Error(
            `Stale or corrupt compiled bindings "${bindingsResolved.relativePosixPath}" for endpoint "${entry.name}" (expected sha256 ${entry.bindingsSha256}, got ${actualBindingsSha}). ${REMEDY_MESSAGE}`,
          );
        }
      }
    }
    try {
      restBindings = JSON.parse(bindingsBytes.toString("utf8"));
    } catch (error) {
      throw new Error(
        `Corrupt compiled bindings at "${bindingsResolved.absolutePath}": ${error.message}. ${REMEDY_MESSAGE}`,
      );
    }
    if (!restBindings || restBindings.bindingsFormatVersion !== BINDINGS_FORMAT_VERSION) {
      throw new Error(
        `Unsupported compiled bindings formatVersion "${restBindings?.bindingsFormatVersion}" in "${bindingsResolved.absolutePath}" (expected "${BINDINGS_FORMAT_VERSION}"). ${REMEDY_MESSAGE}`,
      );
    }
    if (!isPlainObject(restBindings.bindings)) {
      throw new Error(
        `Invalid compiled bindings at "${bindingsResolved.absolutePath}": "bindings" must be an object. ${REMEDY_MESSAGE}`,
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
      bindingsSha256: artifact.bindingsSha256 ?? null,
    });
  }

  return {
    config,
    manifest,
    artifactsByName: loadedByName,
    restBindings,
  };
}

module.exports = {
  BINDINGS_FILE_NAME,
  BINDINGS_FORMAT_VERSION,
  DEFAULT_CONVERTER_OPTIONS,
  FEDERATION_HEADER,
  MANIFEST_COMPILER_OPTIONS,
  MANIFEST_FORMAT_VERSION,
  canonicalJson,
  buildRestBindingsDocument,
  collectEndpointSchemas,
  extractRestBindingsForEndpoint,
  compareCodeUnits,
  formatCompiledSdl,
  loadCompiledArtifacts,
  loadEndpointsConfig,
  resolveCompileMode,
  resolveContainedRelativePath,
  sha256Hex,
  writeFileAtomic,
};

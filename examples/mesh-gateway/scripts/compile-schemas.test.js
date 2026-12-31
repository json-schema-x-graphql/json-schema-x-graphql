const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { buildSubgraphSchema } = require("@apollo/subgraph");
const { parse } = require("graphql");
const { gql } = require("graphql-tag");

const {
  loadCompiledArtifacts,
  resolveCompileMode,
} = require("../lib/artifacts.js");

const GATEWAY_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(GATEWAY_DIR, "../..");
const COMPILE_SCRIPT = path.join(GATEWAY_DIR, "scripts", "compile-schemas.mjs");
const GATEWAY_ENTRY = path.join(GATEWAY_DIR, "gateway.js");

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function copyGatewayFixture(tempRoot) {
  const fixtureDir = path.join(tempRoot, "mesh-gateway");
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.cpSync(
    path.join(GATEWAY_DIR, "endpoints-config.yaml"),
    path.join(fixtureDir, "endpoints-config.yaml"),
  );
  fs.cpSync(
    path.join(GATEWAY_DIR, "schemas"),
    path.join(fixtureDir, "schemas"),
    { recursive: true },
  );
  fs.cpSync(
    path.join(GATEWAY_DIR, "compiled"),
    path.join(fixtureDir, "compiled"),
    { recursive: true },
  );
  return fixtureDir;
}

function readDirSnapshot(dir) {
  const snapshot = new Map();
  for (const name of fs.readdirSync(dir).sort()) {
    snapshot.set(name, fs.readFileSync(path.join(dir, name)));
  }
  return snapshot;
}

async function importCompileModule() {
  return import(pathToFileURL(COMPILE_SCRIPT).href);
}

test("checked-in compiled artifacts verify cleanly and produce valid federated subgraphs", () => {
  const { config, manifest, artifactsByName, restBindings } = loadCompiledArtifacts({
    gatewayDir: GATEWAY_DIR,
  });

  assert.equal(manifest.formatVersion, "1.0");
  assert.equal(artifactsByName.size, config.endpoints.length);
  assert.equal(artifactsByName.size, 4);

  // Only the pilot Nominatim binding is extracted; others stay null.
  assert.equal(restBindings.bindingsFormatVersion, "1.0");
  assert.deepEqual(Object.keys(restBindings.bindings), ["NominatimGeocoding"]);
  const pilot = restBindings.bindings.NominatimGeocoding["query.geocode"];
  assert.equal(pilot.method, "GET");
  assert.equal(pilot.baseUrl, "https://nominatim.openstreetmap.org");
  assert.equal(pilot.path, "/search");
  assert.equal(pilot.params.q, "{args.q}");
  assert.equal(pilot.headers["User-Agent"], "json-schema-x-graphql-gateway-demo");
  assert.equal(pilot.responseMapping.displayName, "display_name");
  assert.equal(pilot.timeoutMs, 5000);
  assert.equal(pilot.maxResponseBytes, 1048576);

  for (const artifact of manifest.artifacts) {
    if (artifact.name === "NominatimGeocoding") {
      assert.equal(artifact.bindingsPath, "compiled/rest-bindings.json");
      assert.match(artifact.bindingsSha256, /^[0-9a-f]{64}$/);
    } else {
      assert.equal(artifact.bindingsPath, null);
      assert.equal(artifact.bindingsSha256, null);
    }
    assert.ok(!path.isAbsolute(artifact.sdlPath));
    assert.ok(artifact.sources.endpointsConfig.startsWith("sha256:"));
    for (const schemaSource of artifact.sources.schemas) {
      assert.ok(!path.isAbsolute(schemaSource.path));
    }

    const sdlAbs = path.join(GATEWAY_DIR, artifact.sdlPath);
    const sdlBytes = fs.readFileSync(sdlAbs);
    assert.equal(sha256(sdlBytes), artifact.sdlSha256);

    const ast = parse(sdlBytes.toString("utf8"));
    assert.ok(ast.definitions.length > 0);
    assert.match(
      sdlBytes.toString("utf8"),
      /@link\(url: "https:\/\/specs\.apollo\.dev\/federation\/v2\.9"/,
    );

    const loaded = artifactsByName.get(artifact.name);
    const subgraphSchema = buildSubgraphSchema([{
      typeDefs: gql(loaded.sdl),
      resolvers: {},
    }]);
    assert.ok(subgraphSchema.getType("GeocodedLocation"));
  }

  const nominatimSdl = artifactsByName.get("NominatimGeocoding").sdl;
  assert.match(nominatimSdl, /geocode\(q: String!\): \[GeocodedLocation!\]/);
  assert.match(
    nominatimSdl,
    /type GeocodedLocation @shareable @key\(fields: "latitude longitude"\)/,
  );

  const ipSdl = artifactsByName.get("IpApiGeocoding").sdl;
  assert.match(ipSdl, /geocodeIP\(ip: String!\): IpLocation/);

  const zipSdl = artifactsByName.get("ZippopotamGeocoding").sdl;
  assert.match(
    zipSdl,
    /geocodeZip\(zip: String!, countryCode: String!\): ZipLocation/,
  );
});

test("compileSchemas is deterministic across repeated runs and different CWDs", async () => {
  const { compileSchemas } = await importCompileModule();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jxql-compile-"));

  try {
    const fixtureDir = copyGatewayFixture(tempRoot);
    fs.rmSync(path.join(fixtureDir, "compiled"), {
      recursive: true,
      force: true,
    });

    await compileSchemas({ gatewayDir: fixtureDir });
    const firstSnapshot = readDirSnapshot(path.join(fixtureDir, "compiled"));
    assert.equal(firstSnapshot.size, 6); // 4 SDL + manifest.json + rest-bindings.json

    const previousCwd = process.cwd();
    try {
      process.chdir(os.tmpdir());
      await compileSchemas({ gatewayDir: fixtureDir });
    } finally {
      process.chdir(previousCwd);
    }

    const secondSnapshot = readDirSnapshot(path.join(fixtureDir, "compiled"));
    assert.deepEqual([...secondSnapshot.keys()], [...firstSnapshot.keys()]);
    for (const [fileName, bytes] of firstSnapshot.entries()) {
      assert.equal(
        Buffer.compare(bytes, secondSnapshot.get(fileName)),
        0,
        `Artifact ${fileName} differed between runs`,
      );
    }

    const checkedInSnapshot = readDirSnapshot(path.join(GATEWAY_DIR, "compiled"));
    for (const [fileName, bytes] of checkedInSnapshot.entries()) {
      assert.equal(
        Buffer.compare(bytes, firstSnapshot.get(fileName)),
        0,
        `Checked-in artifact ${fileName} drifted from fresh compile`,
      );
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("compile-schemas CLI exits 0 from both repo root and examples/mesh-gateway without mutating tracked outputs", () => {
  const before = readDirSnapshot(path.join(GATEWAY_DIR, "compiled"));

  execFileSync("node", ["examples/mesh-gateway/scripts/compile-schemas.mjs"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
  execFileSync("node", ["scripts/compile-schemas.mjs"], {
    cwd: GATEWAY_DIR,
    stdio: "pipe",
  });

  const after = readDirSnapshot(path.join(GATEWAY_DIR, "compiled"));
  for (const [fileName, bytes] of before.entries()) {
    assert.equal(Buffer.compare(bytes, after.get(fileName)), 0);
  }
});

test("loadCompiledArtifacts fails fast on missing, corrupt, or stale inputs", async () => {
  const { compileSchemas } = await importCompileModule();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jxql-stale-"));

  try {
    const fixtureDir = copyGatewayFixture(tempRoot);

    // 1. Delete one SDL artifact
    const deletedSdl = path.join(
      fixtureDir,
      "compiled",
      "NominatimGeocoding.graphql",
    );
    fs.rmSync(deletedSdl);
    assert.throws(
      () => loadCompiledArtifacts({ gatewayDir: fixtureDir }),
      /Missing compiled SDL file.*NominatimGeocoding.*compile-schemas/,
    );

    // Recompile to restore clean state
    await compileSchemas({ gatewayDir: fixtureDir });

    // 2. Flip one byte in an SDL artifact
    const zipSdlPath = path.join(
      fixtureDir,
      "compiled",
      "ZippopotamGeocoding.graphql",
    );
    const originalZipSdl = fs.readFileSync(zipSdlPath, "utf8");
    fs.writeFileSync(zipSdlPath, `${originalZipSdl} `, "utf8");
    assert.throws(
      () => loadCompiledArtifacts({ gatewayDir: fixtureDir }),
      /Stale or corrupt compiled SDL.*ZippopotamGeocoding.*compile-schemas/,
    );
    fs.writeFileSync(zipSdlPath, originalZipSdl, "utf8");

    // 3. Edit a source schema without recompiling
    const fwdSchemaPath = path.join(
      fixtureDir,
      "schemas",
      "geocoding-forward.schema.json",
    );
    const originalSchema = fs.readFileSync(fwdSchemaPath, "utf8");
    fs.writeFileSync(fwdSchemaPath, `${originalSchema}\n`, "utf8");
    assert.throws(
      () => loadCompiledArtifacts({ gatewayDir: fixtureDir }),
      /source schema "schemas\/geocoding-forward\.schema\.json" changed.*compile-schemas/,
    );
    fs.writeFileSync(fwdSchemaPath, originalSchema, "utf8");

    // 4. Edit endpoints-config.yaml without recompiling
    const cfgPath = path.join(fixtureDir, "endpoints-config.yaml");
    const originalCfg = fs.readFileSync(cfgPath, "utf8");
    fs.writeFileSync(cfgPath, `${originalCfg}\n# edited\n`, "utf8");
    assert.throws(
      () => loadCompiledArtifacts({ gatewayDir: fixtureDir }),
      /endpoints-config\.yaml changed.*compile-schemas/,
    );
    fs.writeFileSync(cfgPath, originalCfg, "utf8");

    // 5. Unsupported manifest formatVersion
    const manifestPath = path.join(fixtureDir, "compiled", "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.formatVersion = "9.9";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");
    assert.throws(
      () => loadCompiledArtifacts({ gatewayDir: fixtureDir }),
      /Unsupported compiled manifest formatVersion "9\.9".*compile-schemas/,
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("resolveCompileMode validates default, dev, and invalid modes", () => {
  assert.equal(resolveCompileMode({}), "compiled");
  assert.equal(resolveCompileMode({ MESH_GATEWAY_COMPILE_MODE: "" }), "compiled");
  assert.equal(
    resolveCompileMode({ MESH_GATEWAY_COMPILE_MODE: "compiled" }),
    "compiled",
  );
  assert.equal(resolveCompileMode({ MESH_GATEWAY_COMPILE_MODE: "dev" }), "dev");
  assert.throws(
    () => resolveCompileMode({ MESH_GATEWAY_COMPILE_MODE: "bogus" }),
    /Invalid MESH_GATEWAY_COMPILE_MODE="bogus"/,
  );
});

test("default gateway module graph never imports @json-schema-x-graphql/core, while dev mode warns and matches compiled SDL", () => {
  const probeScript = [
    `const gw = require(${JSON.stringify(GATEWAY_ENTRY)});`,
    `gw.loadEndpointsForMode({ gatewayDir: ${JSON.stringify(GATEWAY_DIR)} }).then(({ mode, artifactsByName }) => {`,
    "  const loaded = Object.keys(require.cache);",
    "  const coreLoaded = loaded.filter((p) => p.includes('converters/node') || p.includes('json-schema-x-graphql/core'));",
    "  console.log(JSON.stringify({ mode, count: artifactsByName.size, coreLoaded, nominatimSdl: artifactsByName.get('NominatimGeocoding').sdl }));",
    "});",
  ].join("\n");

  const defaultRun = spawnSync(process.execPath, ["-e", probeScript], {
    cwd: GATEWAY_DIR,
    env: { ...process.env, MESH_GATEWAY_COMPILE_MODE: "" },
    encoding: "utf8",
  });
  assert.equal(defaultRun.status, 0, defaultRun.stderr);
  assert.doesNotMatch(defaultRun.stdout + defaultRun.stderr, /Converting JSON Schemas/);
  const defaultPayload = JSON.parse(defaultRun.stdout.trim());
  assert.equal(defaultPayload.mode, "compiled");
  assert.equal(defaultPayload.count, 4);
  assert.deepEqual(defaultPayload.coreLoaded, []);

  const devRun = spawnSync(process.execPath, ["-e", probeScript], {
    cwd: GATEWAY_DIR,
    env: { ...process.env, MESH_GATEWAY_COMPILE_MODE: "dev" },
    encoding: "utf8",
  });
  assert.equal(devRun.status, 0, devRun.stderr);
  assert.match(devRun.stderr, /\[WARN\] MESH_GATEWAY_COMPILE_MODE=dev/);
  const devPayload = JSON.parse(devRun.stdout.trim());
  assert.equal(devPayload.mode, "dev");
  assert.equal(devPayload.count, 4);
  assert.equal(devPayload.nominatimSdl, defaultPayload.nominatimSdl);

  const invalidRun = spawnSync(process.execPath, ["-e", probeScript], {
    cwd: GATEWAY_DIR,
    env: { ...process.env, MESH_GATEWAY_COMPILE_MODE: "nope" },
    encoding: "utf8",
  });
  assert.notEqual(invalidRun.status, 0);
  assert.match(invalidRun.stderr, /Invalid MESH_GATEWAY_COMPILE_MODE="nope"/);
});

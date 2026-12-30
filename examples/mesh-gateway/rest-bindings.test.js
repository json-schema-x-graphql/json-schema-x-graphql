const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  buildRestBindingsDocument,
  loadCompiledArtifacts,
} = require("./lib/artifacts.js");

const GATEWAY_DIR = path.resolve(__dirname);

const PILOT_SCHEMA = {
  "x-graphql-operations": {
    queries: {
      geocode: {
        type: "[GeocodedLocation!]",
        args: { q: { type: "String!" } },
        "x-rest-binding": {
          method: "GET",
          path: "/search",
          params: { q: "{args.q}", format: "json", limit: "5" },
          responseMapping: { latitude: "lat", longitude: "lon", displayName: "display_name" },
          timeoutMs: 5000,
          maxResponseBytes: 1048576,
        },
      },
    },
  },
};

const NOMINATIM = {
  name: "NominatimGeocoding",
  baseUrl: "https://nominatim.openstreetmap.org",
  userAgent: "json-schema-x-graphql-gateway-demo",
};

test("buildRestBindingsDocument defaults baseUrl and User-Agent from the endpoint", () => {
  const doc = buildRestBindingsDocument([
    { endpoint: NOMINATIM, jsonSchema: PILOT_SCHEMA },
  ]);
  assert.equal(doc.bindingsFormatVersion, "1.0");
  assert.deepEqual(doc.bindings.NominatimGeocoding["query.geocode"], {
    method: "GET",
    baseUrl: "https://nominatim.openstreetmap.org",
    path: "/search",
    params: { q: "{args.q}", format: "json", limit: "5" },
    responseMapping: { latitude: "lat", longitude: "lon", displayName: "display_name" },
    timeoutMs: 5000,
    maxResponseBytes: 1048576,
    headers: { "User-Agent": "json-schema-x-graphql-gateway-demo" },
  });
});

test("explicit binding baseUrl and headers win over endpoint defaults", () => {
  const schema = structuredClone(PILOT_SCHEMA);
  const binding = schema["x-graphql-operations"].queries.geocode["x-rest-binding"];
  binding.baseUrl = "https://override.example.test";
  binding.headers = { "User-Agent": "custom-agent" };
  const doc = buildRestBindingsDocument([{ endpoint: NOMINATIM, jsonSchema: schema }]);
  const extracted = doc.bindings.NominatimGeocoding["query.geocode"];
  assert.equal(extracted.baseUrl, "https://override.example.test");
  assert.deepEqual(extracted.headers, { "User-Agent": "custom-agent" });
});

test("schemas without bindings produce an empty bindings map", () => {
  const doc = buildRestBindingsDocument([
    { endpoint: NOMINATIM, jsonSchema: { type: "object" } },
  ]);
  assert.deepEqual(doc, { bindingsFormatVersion: "1.0", bindings: {} });
});

test("invalid bindings fail extraction with a specific path", () => {
  const nonGet = structuredClone(PILOT_SCHEMA);
  nonGet["x-graphql-operations"].queries.geocode["x-rest-binding"].method = "POST";
  assert.throws(
    () => buildRestBindingsDocument([{ endpoint: NOMINATIM, jsonSchema: nonGet }]),
    /x-graphql-operations\.queries\.geocode\.x-rest-binding\.method.*GET/,
  );

  const credentialedBase = structuredClone(PILOT_SCHEMA);
  credentialedBase["x-graphql-operations"].queries.geocode["x-rest-binding"].baseUrl =
    "https://good.example@evil.example";
  assert.throws(
    () => buildRestBindingsDocument([{ endpoint: NOMINATIM, jsonSchema: credentialedBase }]),
    /baseUrl: must be an http:\/\/ or https:\/\/ URL without credentials, query, or fragment/,
  );

  const badPlaceholder = structuredClone(PILOT_SCHEMA);
  badPlaceholder["x-graphql-operations"].queries.geocode["x-rest-binding"].params.q =
    "{args.missing}";
  assert.throws(
    () => buildRestBindingsDocument([{ endpoint: NOMINATIM, jsonSchema: badPlaceholder }]),
    /does not match a declared operation argument/,
  );
});

function copyGatewayFixture(tempRoot) {
  const fixtureDir = path.join(tempRoot, "mesh-gateway");
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.cpSync(
    path.join(GATEWAY_DIR, "endpoints-config.yaml"),
    path.join(fixtureDir, "endpoints-config.yaml"),
  );
  fs.cpSync(path.join(GATEWAY_DIR, "schemas"), path.join(fixtureDir, "schemas"), {
    recursive: true,
  });
  fs.cpSync(path.join(GATEWAY_DIR, "compiled"), path.join(fixtureDir, "compiled"), {
    recursive: true,
  });
  return fixtureDir;
}

test("checked-in rest-bindings.json loads and verifies; tampering fails fast", () => {
  const { restBindings, artifactsByName } = loadCompiledArtifacts({
    gatewayDir: GATEWAY_DIR,
  });
  assert.equal(restBindings.bindingsFormatVersion, "1.0");
  assert.equal(
    restBindings.bindings.NominatimGeocoding["query.geocode"].path,
    "/search",
  );
  const nominatim = artifactsByName.get("NominatimGeocoding");
  assert.equal(nominatim.bindingsPath, "compiled/rest-bindings.json");
  assert.match(nominatim.bindingsSha256, /^[0-9a-f]{64}$/);
  assert.equal(artifactsByName.get("IpApiGeocoding").bindingsPath, null);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jxql-bindings-"));
  try {
    const fixtureDir = copyGatewayFixture(tempRoot);
    const bindingsPath = path.join(fixtureDir, "compiled", "rest-bindings.json");

    // Flip a byte in the bindings file without recompiling.
    fs.writeFileSync(bindingsPath, `${fs.readFileSync(bindingsPath, "utf8")} `, "utf8");
    assert.throws(
      () => loadCompiledArtifacts({ gatewayDir: fixtureDir }),
      /Stale or corrupt compiled bindings.*NominatimGeocoding/,
    );

    // Delete the bindings file entirely.
    fs.rmSync(bindingsPath);
    assert.throws(
      () => loadCompiledArtifacts({ gatewayDir: fixtureDir }),
      /Missing compiled bindings file.*rest-bindings\.json/,
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

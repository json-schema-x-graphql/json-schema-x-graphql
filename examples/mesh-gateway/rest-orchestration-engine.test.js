const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const axios = require("axios");
const {
  RESTOrchestrationEngine,
  RestBindingError,
} = require("./rest-orchestration-engine.js");

const PILOT = {
  bindingsFormatVersion: "1.0",
  bindings: {
    NominatimGeocoding: {
      "query.geocode": {
        method: "GET",
        baseUrl: "https://nominatim.openstreetmap.org",
        path: "/search",
        params: { q: "{args.q}", format: "json", limit: "5" },
        headers: { "User-Agent": "json-schema-x-graphql-gateway-demo" },
        responseMapping: {
          latitude: "lat",
          longitude: "lon",
          displayName: "display_name",
        },
        timeoutMs: 5000,
        maxResponseBytes: 1048576,
      },
    },
  },
};

function fakeClient(response, calls = []) {
  return async (config) => {
    calls.push(config);
    return response;
  };
}

const jsonResponse = (data, extra = {}) => ({
  status: 200,
  headers: { "content-type": "application/json" },
  data,
  ...extra,
});

test("interpolates query params and applies responseMapping to array responses", async () => {
  const calls = [];
  const engine = new RESTOrchestrationEngine(
    PILOT,
    fakeClient(jsonResponse([{ lat: "52.52", lon: "13.405", display_name: "Berlin" }]), calls),
  );
  const result = await engine.execute("NominatimGeocoding", "query.geocode", {
    args: { q: "Berlin" },
  });
  assert.deepEqual(result, [
    { latitude: "52.52", longitude: "13.405", displayName: "Berlin" },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "https://nominatim.openstreetmap.org/search");
  assert.deepEqual(calls[0].params, { q: "Berlin", format: "json", limit: "5" });
  assert.equal(calls[0].headers["User-Agent"], "json-schema-x-graphql-gateway-demo");
  assert.equal(calls[0].timeout, 5000);
});

test("percent-encodes path placeholders", async () => {
  const doc = {
    bindingsFormatVersion: "1.0",
    bindings: {
      S: {
        "query.find": {
          method: "GET",
          baseUrl: "http://example.test",
          path: "/places/{args.q}",
        },
      },
    },
  };
  const calls = [];
  const engine = new RESTOrchestrationEngine(doc, fakeClient(jsonResponse({}), calls));
  await engine.execute("S", "query.find", { args: { q: "a/b?c&d" } });
  assert.equal(calls[0].url, "http://example.test/places/a%2Fb%3Fc%26d");
  // No timeoutMs on the binding: the engine default applies.
  assert.equal(calls[0].timeout, 10000);

  // Whole-segment dot values must not survive as dot-segments.
  await engine.execute("S", "query.find", { args: { q: ".." } });
  assert.equal(calls[1].url, "http://example.test/places/%2E%2E");
  await engine.execute("S", "query.find", { args: { q: "." } });
  assert.equal(calls[2].url, "http://example.test/places/%2E");
});

test("supports {representations.*} placeholders", async () => {
  const doc = {
    bindingsFormatVersion: "1.0",
    bindings: {
      S: {
        "query.byId": {
          method: "GET",
          baseUrl: "http://example.test",
          path: "/items/{representations.id}",
        },
      },
    },
  };
  const calls = [];
  const engine = new RESTOrchestrationEngine(doc, fakeClient(jsonResponse({}), calls));
  await engine.execute("S", "query.byId", { representations: { id: "42" } });
  assert.equal(calls[0].url, "http://example.test/items/42");
});

test("missing placeholder values and malformed bindings fail without any network call", async () => {
  const calls = [];
  const engine = new RESTOrchestrationEngine(PILOT, fakeClient(jsonResponse([]), calls));
  await assert.rejects(
    () => engine.execute("NominatimGeocoding", "query.geocode", { args: {} }),
    /Missing value for placeholder "\{args\.q\}"/,
  );
  assert.equal(calls.length, 0);

  const badDoc = {
    bindingsFormatVersion: "1.0",
    bindings: { S: { "query.x": { method: "POST", baseUrl: "http://x.test", path: "/x" } } },
  };
  const badEngine = new RESTOrchestrationEngine(badDoc, fakeClient(jsonResponse({}), calls));
  await assert.rejects(
    () => badEngine.execute("S", "query.x"),
    (error) => error instanceof RestBindingError && /method must be "GET"/.test(error.message),
  );
  assert.equal(calls.length, 0);

  for (const badBaseUrl of [
    "https://good.example@evil.example",
    "https://example.test?next=https://evil.example",
    "https://example.test/#fragment",
    "ftp://example.test",
    "not-a-url",
  ]) {
    const docForBadBase = structuredClone(PILOT);
    docForBadBase.bindings.NominatimGeocoding["query.geocode"].baseUrl = badBaseUrl;
    const badBaseEngine = new RESTOrchestrationEngine(
      docForBadBase,
      fakeClient(jsonResponse([]), calls),
    );
    await assert.rejects(
      () => badBaseEngine.execute("NominatimGeocoding", "query.geocode", { args: { q: "x" } }),
      /baseUrl must be an http:\/\/ or https:\/\/ URL without credentials, query, or fragment/,
    );
  }
  assert.equal(calls.length, 0);
});

test("unknown bindings fail with a sanitized error", async () => {
  const engine = new RESTOrchestrationEngine(PILOT, fakeClient(jsonResponse({})));
  await assert.rejects(
    () => engine.execute("Nope", "query.geocode"),
    /No REST binding for Nope\.query\.geocode/,
  );
});

test("non-2xx, non-JSON, and oversize responses are rejected without leaking bodies", async () => {
  const secret = "upstream-secret-body";
  const failing = new RESTOrchestrationEngine(
    PILOT,
    fakeClient({ status: 500, headers: { "content-type": "application/json" }, data: secret }),
  );
  await assert.rejects(
    () => failing.execute("NominatimGeocoding", "query.geocode", { args: { q: "x" } }),
    (error) => {
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /status 500/);
      assert.doesNotMatch(error.message, new RegExp(secret));
      return true;
    },
  );

  const nonJson = new RESTOrchestrationEngine(
    PILOT,
    fakeClient({ status: 200, headers: { "content-type": "text/html" }, data: "<html/>" }),
  );
  await assert.rejects(
    () => nonJson.execute("NominatimGeocoding", "query.geocode", { args: { q: "x" } }),
    /non-JSON response/,
  );

  const tiny = structuredClone(PILOT);
  tiny.bindings.NominatimGeocoding["query.geocode"].maxResponseBytes = 10;
  const oversize = new RESTOrchestrationEngine(
    tiny,
    fakeClient(jsonResponse([{ lat: "1", lon: "2", display_name: "x" }])),
  );
  await assert.rejects(
    () => oversize.execute("NominatimGeocoding", "query.geocode", { args: { q: "x" } }),
    /exceeded maxResponseBytes/,
  );
});

async function withMockServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

test("end-to-end against a local HTTP mock: query encoding and response mapping", async () => {
  await withMockServer(
    (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      assert.equal(url.pathname, "/search");
      assert.equal(url.searchParams.get("q"), "New York & Co");
      assert.equal(url.searchParams.get("format"), "json");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ lat: "40.7", lon: "-74", display_name: "New York" }]));
    },
    async (baseUrl) => {
      const doc = structuredClone(PILOT);
      doc.bindings.NominatimGeocoding["query.geocode"].baseUrl = baseUrl;
      const engine = new RESTOrchestrationEngine(doc, axios);
      const result = await engine.execute("NominatimGeocoding", "query.geocode", {
        args: { q: "New York & Co" },
      });
      assert.deepEqual(result, [
        { latitude: "40.7", longitude: "-74", displayName: "New York" },
      ]);
    },
  );
});

test("maxResponseBytes is enforced by real axios while streaming, not only after download", async () => {
  await withMockServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ blob: "x".repeat(4096) }));
    },
    async (baseUrl) => {
      const doc = structuredClone(PILOT);
      const binding = doc.bindings.NominatimGeocoding["query.geocode"];
      binding.baseUrl = baseUrl;
      binding.maxResponseBytes = 64;
      const engine = new RESTOrchestrationEngine(doc, axios);
      await assert.rejects(
        () => engine.execute("NominatimGeocoding", "query.geocode", { args: { q: "x" } }),
        (error) => error instanceof RestBindingError,
      );
    },
  );
});

test("cross-origin redirects are blocked while same-origin redirects work", async () => {
  await withMockServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    },
    async (otherOrigin) => {
      await withMockServer(
        (req, res) => {
          if (req.url.startsWith("/search")) {
            res.writeHead(302, { location: `${otherOrigin}/elsewhere` });
            res.end();
          } else if (req.url.startsWith("/local-redirect")) {
            res.writeHead(302, { location: "/final" });
            res.end();
          } else {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("[]");
          }
        },
        async (baseUrl) => {
          const doc = structuredClone(PILOT);
          const binding = doc.bindings.NominatimGeocoding["query.geocode"];
          binding.baseUrl = baseUrl;
          const engine = new RESTOrchestrationEngine(doc, axios);
          await assert.rejects(
            () => engine.execute("NominatimGeocoding", "query.geocode", { args: { q: "x" } }),
            (error) => error instanceof RestBindingError,
          );

          binding.path = "/local-redirect";
          const result = await engine.execute("NominatimGeocoding", "query.geocode", {
            args: { q: "x" },
          });
          assert.deepEqual(result, []);
        },
      );
    },
  );
});

test("timeout against a slow local server rejects with a timeout error", async () => {
  await withMockServer(
    (req, res) => {
      setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("[]");
        }
      }, 250);
    },
    async (baseUrl) => {
      const doc = structuredClone(PILOT);
      const binding = doc.bindings.NominatimGeocoding["query.geocode"];
      binding.baseUrl = baseUrl;
      binding.timeoutMs = 50;
      const engine = new RESTOrchestrationEngine(doc, axios);
      await assert.rejects(
        () => engine.execute("NominatimGeocoding", "query.geocode", { args: { q: "x" } }),
        /timed out/,
      );
    },
  );
});

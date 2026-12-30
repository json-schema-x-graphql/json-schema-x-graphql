# Mesh Gateway Example (`examples/mesh-gateway`)

This example demonstrates a federated GraphQL gateway composed from four REST microservices (`NominatimGeocoding`, `BigDataCloudReverseGeocoding`, `IpApiGeocoding`, `ZippopotamGeocoding`) whose GraphQL SDLs are **precompiled at build time** from JSON Schema definitions.

## Build-Time Compilation

Compile the schemas in `endpoints-config.yaml` into deterministic GraphQL SDL files and a self-verifying manifest under `examples/mesh-gateway/compiled/`:

```bash
# From the repository root
pnpm run compile-schemas

# Or from examples/mesh-gateway
pnpm run compile-schemas
```

Outputs:

- `compiled/<EndpointName>.graphql` — one federated subgraph SDL per entry in `endpoints-config.yaml` (includes the Federation v2.9 `@link` header).
- `compiled/manifest.json` — deterministic manifest (`formatVersion: "1.0"`, sorted keys, relative paths, no timestamps) recording:
  - `sdlPath` and `sdlSha256` (exact SHA-256 of the `.graphql` bytes)
  - `sources.endpointsConfig` (`sha256:<hex>` of `endpoints-config.yaml`)
  - `sources.schemas` (`path` + `sha256` for each referenced schema file)
  - `bindingsPath` + `bindingsSha256` (non-null only for endpoints whose schemas declare `x-rest-binding`; points at the shared `compiled/rest-bindings.json` sidecar — see `docs/reference/x-graphql/X-REST-BINDING.md`)

## Running the Gateway

In default mode, `gateway.js` loads the precompiled artifacts from `compiled/` without importing `@json-schema-x-graphql/core`, verifies `formatVersion` and all source/SDL SHA-256 hashes, and exits non-zero with a `pnpm run compile-schemas` prompt if any artifact is missing, corrupt, or stale:

```bash
pnpm --filter mesh-gateway-example run start
```

Query the composed gateway (port `4000`, subgraphs on `4001–4004`):

```bash
node examples/mesh-gateway/test-query.js
```

### Explicit Development Mode

To bypass compiled artifacts and convert JSON Schemas at runtime during local schema iteration, opt in explicitly:

```bash
MESH_GATEWAY_COMPILE_MODE=dev node examples/mesh-gateway/gateway.js
```

Any value other than unset, `compiled`, or `dev` causes startup to fail immediately.

## Tests

Run the hermetic artifact compilation, determinism, staleness detection, and module-isolation tests:

```bash
pnpm --filter mesh-gateway-example test
```

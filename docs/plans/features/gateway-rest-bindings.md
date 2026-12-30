# Declarative `x-rest-binding` Metadata + Generic RESTOrchestrationEngine (#174)

- Issue: [#174 — Feature: Declarative REST-to-GraphQL Operation Mappings (x-rest-binding)](https://github.com/json-schema-x-graphql/json-schema-x-graphql/issues/174)
- Status: **implemented (PR ready for review)**
- Baseline: `89fcdefa`, branch `feat/gateway-rest-bindings`
- Out of scope: [#173 — compiled SDL + manifest](https://github.com/json-schema-x-graphql/json-schema-x-graphql/issues/173), [#175 — OpenAPI `specSource`](https://github.com/json-schema-x-graphql/json-schema-x-graphql/issues/175)

## Ontology

This feature owns the **declarative `x-graphql-operations` / `x-rest-binding` metadata schema, its validation and lossless handling in both Node and Rust converter engines, compile-time extraction into `rest-bindings.json`, and a generic `RESTOrchestrationEngine`** that executes declarative bindings. It delivers **one narrow GET operation end-to-end** (argument/path/query interpolation, response field mapping, timeouts, response size limits, structured error handling, and parity/round-trip checks).

It explicitly does **NOT** own:

- Compiled SDL generation mechanics or manifest/staleness verification (#173).
- OpenAPI 2/3 spec ingestion or remote fetching (#175).
- gRPC/protobuf bindings, POST/mutation execution, or pagination.
- Arbitrary expression/template languages (`eval`, JSONPath) in binding values.

## Current-State Evidence (verified in this worktree)

- `examples/mesh-gateway/schemas/geocoding-forward.schema.json:26-38` declares `"x-graphql-operations": { "queries": { "geocode": { "type": "[GeocodedLocation!]", "args": { "q": { "type": "String!" } } } } }`; sibling schemas use `x-graphql-field-name` (L14-20), `x-graphql-federation-keys` (L9), and `x-graphql-federation-shareable` (L10).
- `converters/node/src/hints/operations.ts`:
  - `FieldConfig` (L41-47) accepts only `type`, `description`, `args`/`arguments`, `deprecated`.
  - `parseOperations` (L50), `parseOperationGroup` (L69-100), `generateOperationType` (L180), `generateOperationsSdl` (L252), `injectOperations` (L283) ignore unknown keys — so an `x-rest-binding` on an operation changes no SDL today, but is **discarded**.
- `converters/rust/src/hints/operations.rs` mirrors Node: `parse_operations` (L52), `parse_operation_group` (L68), `generate_operation_type` (L238), `generate_operations_sdl` (L331), `inject_operations` (L366); `converters/rust/src/hints/mod.rs:47` `apply_hints` matches `converters/node/src/hints/index.ts:65` `applyHints`.
- `converters/node/src/interfaces.ts:109-118` defines `GraphQLOperationField` / `GraphQLOperations` with no binding field; `converters/node/src/converter.ts:292` calls `applyHints`.
- `graphqlToJsonSchemaInternal` (`converters/node/src/converter.ts:339`) and `converters/rust/src/graphql_to_json.rs` do **not** reconstruct `x-graphql-operations` from SDL.
- `schema/x-graphql-extensions.schema.json` ends with `"unevaluatedProperties": false`; `patternProperties` (L402-620) contain **neither** `^x-graphql-operations$` **nor** a rest-binding key. `converters/node/src/x-graphql-validator.ts` (`validateExtensions` L128, `validateExtensionValue` L485) knows nothing about bindings. `converters/cli/src/scripts/validate-schemas.ts` only scans `converters/test-data`, so this gap stayed invisible.
- `examples/mesh-gateway/gateway.js:143-188` `executeRESTOperation(serviceConfig, operationNameOrEntity, args, representations)` is imperative:
  - Looks up `serviceConfig.operations` by `field`/`entity` (L144).
  - Substitutes `{args.<k>}` into `op.path` with `encodeURIComponent` (L149-158) and builds `params` from `op.query` templates (L160-175).
  - Calls `axios({method, url, params, headers})` (L181-187) with **no timeout, no response size limit, no status/content-type guard**.
- `examples/mesh-gateway/gateway.js:23-100` `mapRestToGraphQL` does recursive `$ref` resolution, space/hyphen normalization, `x-graphql-field-name`/`x-graphql-field-type` mapping, and `toCamelCase` (L102-106); called by all four resolvers (L236, L262, L291, L330). Errors become generic strings (L237-240, L266-269, L292-295, L331-334).
- `examples/mesh-gateway/endpoints-config.yaml:1-41` holds `baseUrl`, `userAgent`, and query templates (`q: "{args.q}"`, `latitude: "{representations.latitude}"`) outside the schemas; `examples/mesh-gateway/package.json:10` already depends on `axios ^1.23.0`.
- Parity/round-trip tools: `scripts/test-parity.sh` (byte-exact JSON Schema → SDL), `converters/node/src/parity.test.ts`, `converters/node/src/roundtrip.test.ts`, `scripts/roundtrip-ci.mjs`, root `package.json` scripts `test:parity`, `test:roundtrip:ci`, `converters:test`.

## Dependency Contracts

**From #173 (`compiled/manifest.json`, `compiled/<Service>.graphql`):** `formatVersion: "1.0"`, `artifacts[].{name, sdlPath, sdlSha256, sources, bindingsPath}`, where `bindingsPath` was reserved as `null` in v1. #174 keeps compiled SDL bytes unchanged and fills `bindingsPath`.

**Outputs of #174:** `examples/mesh-gateway/compiled/rest-bindings.json`, versioned sidecar keyed by `<subgraphName>` → `<kind>.<fieldName>`:

```json
{
  "bindingsFormatVersion": "1.0",
  "bindings": {
    "NominatimGeocoding": {
      "query.geocode": {
        "method": "GET",
        "baseUrl": "https://nominatim.openstreetmap.org",
        "path": "/search",
        "params": { "q": "{args.q}", "format": "json", "limit": "5" },
        "headers": { "User-Agent": "json-schema-x-graphql-gateway-demo" },
        "responseMapping": { "latitude": "lat", "longitude": "lon", "displayName": "display_name" },
        "timeoutMs": 5000,
        "maxResponseBytes": 1048576
      }
    }
  }
}
```

- Source location (per issue #174): nested inside `x-graphql-operations.queries|mutations.<field>["x-rest-binding"]`.
- Supported placeholders: `{args.<name>}`, `{representations.<name>}`, and literal strings only; no JS or template evaluation.
- `responseMapping`: GraphQL field path ← dot-separated REST JSON path; no computed fields in v1.
- `GeocodedLocation.__resolveReference` (`gateway.js:257-271`) uses `{representations.*}` and explicit latitude/longitude overrides; entity bindings stay outside v1 and use an `entityBindings` sidecar key if added later.

**With #175 (`gateway-openapi`):** #175 emits JSON Schemas + `x-rest-binding` annotations conforming to this metadata schema and artifact format, then delegates execution to this feature's engine. #175 must **not** invent a second executor.

## Staged Vertical Slices (dependency order)

1. **Metadata schema + validation**
   - Add `$defs.restBinding` (`method` enum starting with `"GET"`, `path`, `params`, `headers`, `responseMapping`, `timeoutMs`, `maxResponseBytes`) to `schema/x-graphql-extensions.schema.json`.
   - Register `^x-graphql-operations$` (currently missing under `unevaluatedProperties: false`) and nested `x-rest-binding` validation.
   - Extend `GraphQLOperationField` (`converters/node/src/interfaces.ts`), `FieldConfig` (`converters/node/src/hints/operations.ts`), and `validateExtensions` / `validateExtensionValue` (`converters/node/src/x-graphql-validator.ts`).
2. **Both converter engines preserve bindings without altering SDL**
   - Extend `parse_operation_group` in `converters/rust/src/hints/operations.rs` to parse/retain `x-rest-binding` identically to Node.
   - Add a binding-annotated parity fixture at `converters/test-data/x-rest-binding.json` (top-level `converters/test-data/`, since `converters/node/src/parity.test.ts` uses non-recursive `readdirSync` and ignores subdirectories); emit SDL byte-identical to the equivalent unannotated schema, with Node/Rust agreeing on both valid output and rejected invalid shapes.
3. **Compile-time binding extraction + artifact contract**
   - Add an extractor invoked by #173's `compile-schemas` that walks `x-graphql-operations`, validates each binding against the meta-schema, defaults `baseUrl`/`userAgent` from `endpoints-config.yaml` (binding may override), writes `compiled/rest-bindings.json` deterministically, and sets `manifest.json` `artifacts[].bindingsPath` plus a bindings source hash.
4. **`RESTOrchestrationEngine` + one narrow GET end-to-end**
   - Add `examples/mesh-gateway/rest-orchestration-engine.js`: constructor accepts bindings JSON + injectable `axios`-compatible HTTP client; `execute(fieldKey, {args, representations})` selects a binding.
   - Interpolate path segments with `encodeURIComponent` and query params via `URLSearchParams`; send `GET` with configured headers and `timeoutMs`; reject non-2xx, non-JSON content types, and bodies exceeding `maxResponseBytes`.
   - Apply `responseMapping`; throw sanitized `GraphQLError`-compatible errors that never expose auth headers or raw upstream bodies.
   - Wire **only** the Nominatim `geocode` resolver (`gateway.js:231-243`, GET `/search`, `q: "{args.q}"`) to the engine; leave the other three resolvers unchanged.
5. **Parity, round-trip, hermetic tests, docs**
   - Tests: Jest suites under `converters/node/src/*.test.ts` for meta-schema validation and Node/Rust SDL parity (`parity.test.ts`), plus `node:test` suites under `examples/mesh-gateway/` (since root `jest.config.js` excludes `examples/`) for artifact extraction determinism and `RESTOrchestrationEngine` behavior against a **local HTTP mock** (encoding, mapping, timeout abort, oversize rejection, 500/404 sanitization, missing placeholder error).
   - Round-trip assertion: source `x-rest-binding` → sidecar → normalized validated binding is identical.
   - Document the metadata contract in `docs/reference/x-graphql/`.

## Acceptance Criteria & Validation Commands

- [ ] Ajv validation of a binding-annotated schema passes with `unevaluatedProperties: false`; missing `method`, non-GET method, unreachable placeholder, and malformed `responseMapping` fail with specific paths/messages.
- [ ] Node and Rust emit **byte-identical SDL** for annotated vs unannotated pilot schema and agree under `scripts/test-parity.sh` / `converters/node/src/parity.test.ts` (`PARITY_FIXTURE_FILTER=x-rest-binding`).
- [ ] `compiled/rest-bindings.json` is deterministic across runs, contains the pilot `query.geocode` binding with `bindingsFormatVersion: "1.0"`, and `manifest.json` `bindingsPath` hashes verify.
- [ ] `RESTOrchestrationEngine` local-mock tests prove: `{args.q}` → `/search` query `q`, path placeholder encoding of `/`, `?`, `&`, camelCase `responseMapping`, 50 ms timeout abort, > `maxResponseBytes` rejection, sanitized 502 errors, and no network for malformed bindings.
- [ ] Gateway integration against a local mock endpoint returns the expected `geocode` result; the other three subgraphs remain unaffected.
- Implementation/validation commands (not run in this planning task): `pnpm run validate-schemas`, `pnpm run test:parity`, `pnpm run test:roundtrip:ci`, `pnpm test`, `node --test examples/mesh-gateway/*.test.js`, `cargo test --all-features`, `pnpm run compile-schemas`, `pnpm run format:check`, `pnpm run lint`.

## Risks / Owner Decisions

| Risk / Decision | Detail |
| --- | --- |
| Binding placement | Issue #174 shows nested under `x-graphql-operations`; root-level `x-rest-binding` is an alternative. Propose nested; confirm before #175 emits it. |
| `baseUrl` authority | Currently in `endpoints-config.yaml` (`gateway.js:178`); propose config default with optional binding override. |
| Entity bindings | `GeocodedLocation.__resolveReference` uses `{representations.*}` + hardcoded overrides; v1 pilot is one GET query only. |
| Mapping expressiveness | Dotted paths only, no JSONPath/JS; nested arrays or computed fields need a follow-up design. |

## Honest Blockers

- **Meta-schema gap:** `schema/x-graphql-extensions.schema.json` sets `unevaluatedProperties: false` and does not define `x-graphql-operations`; registering it is prerequisite to validating any binding-annotated schema.
- **No SDL → JSON Schema reconstruction of operations:** `converters/node/src/converter.ts:339` (`graphqlToJsonSchemaInternal`) and `converters/rust/src/graphql_to_json.rs` do not emit `x-graphql-operations`, so SDL-only round-trip cannot recover `x-rest-binding`. This plan scopes round-trip to source-schema ↔ sidecar fidelity plus parametric SDL parity; owner must decide if full SDL→JSON reconstruction is required to close #174.
- **Depends on #173's artifact contract:** development can use a fixture manifest, but gateway end-to-end verification needs #173 merged or coordinated.
- **Live REST APIs are non-deterministic:** acceptance tests require local HTTP mocks; **#419 (owner registry setup)** remains pending, leaving CODEOWNERS unresolved.

# Build-Time SDL Precompilation for `examples/mesh-gateway` (#173)

- Issue: [#173 — Refactor: Shift from Dynamic Runtime Schema Conversion to Build-Time Pre-Compilation](https://github.com/json-schema-x-graphql/json-schema-x-graphql/issues/173)
- Status: **implemented (PR ready for review)**
- Baseline: `89fcdefa`, branch `feat/gateway-precompile`
- Out of scope (assigned elsewhere): [#174 — `x-rest-binding` / `rest-bindings.json`](https://github.com/json-schema-x-graphql/json-schema-x-graphql/issues/174), [#175 — OpenAPI `specSource` / remote fetch](https://github.com/json-schema-x-graphql/json-schema-x-graphql/issues/175)

## Ontology

This feature owns **build-time compilation of the static JSON Schema catalog in `examples/mesh-gateway` into deterministic, self-verifying GraphQL SDL artifacts**, the `compile-schemas` command that produces them, and the `gateway.js` startup path that loads compiled SDL directly instead of importing and instantiating the converter. It also owns missing/stale/corrupt artifact detection and an explicit opt-in development/fallback mode.

It explicitly does **NOT** own:

- `rest-bindings.json` content, binding validation, or runtime execution (#174).
- OpenAPI spec ingestion, remote fetch, or caching (#175).
- Changes to REST request/response mapping (`executeRESTOperation`, `mapRestToGraphQL` remain untouched).
- Hot reload, gRPC/protobuf, or changes to Apollo composition/topology.

## Current-State Evidence (verified in this worktree)

- `examples/mesh-gateway/gateway.js:11-18` — `getConverter()` lazily calls `import('@json-schema-x-graphql/core')` because core is ESM-only and `gateway.js` is CommonJS.
- `examples/mesh-gateway/gateway.js:108-139` — `convertSchema(schemaPath)` reads JSON and calls `new Converter().convert({...})` with:
  - `includeDescriptions: true`, `preserveFieldOrder: true`, `validate: false`
  - `inferIds: false`, `federationVersion: 'V2'`, `includeFederationDirectives: true`
  - `namingConvention: 'GRAPHQL_IDIOMATIC'`, `outputFormat: 'SDL'`, `excludeTypes: []`, `includeOperationalTypes: true`
- `examples/mesh-gateway/gateway.js:193-223` — `start()` parses `endpoints-config.yaml`, **hardcodes** four service names at L199-212 (`NominatimGeocoding`, `BigDataCloudReverseGeocoding`, `IpApiGeocoding`, `ZippopotamGeocoding`) to resolve `operations[0].schema`, and defines `federationHeader` at L219-223 (`extend schema @link(url: "https://specs.apollo.dev/federation/v2.9", import: ["@key", "@shareable", "@external"])`).
- `examples/mesh-gateway/gateway.js:228,254,283,321` — prepends `federationHeader` to each converted SDL via `gql(...)`, feeds `buildSubgraphSchema` to four `ApolloServer` instances on ports 4001-4004 (L245-355), and composes them with `ApolloGateway` + `IntrospectAndCompose` on port 4000 (L362-374).
- `examples/mesh-gateway/endpoints-config.yaml:1-41` — static catalog of 4 endpoints with `baseUrl`, optional `userAgent`, and `operations[*]` `{field|entity, path, method: GET, query, schema: ./schemas/*.schema.json}`.
- `examples/mesh-gateway/schemas/geocoding-forward.schema.json:26-38` — `x-graphql-operations.queries.geocode` (`type: "[GeocodedLocation!]"`, `args.q: {type: "String!"}`) is already rendered by `converters/node/src/converter.ts:292` (`applyHints`) → `converters/node/src/hints/operations.ts:283` (`injectOperations`).
- `examples/mesh-gateway/package.json:17-19` — only `"start": "node gateway.js"`. Root `package.json` `scripts` has **no** `compile-schemas` command. `converters/cli/src/index.ts` `parseArgs` handles single `--input`/`--output`, not a catalog compiler. `pnpm-workspace.yaml:6` already includes `examples/mesh-gateway`.
- `converters/node/src/converter.ts:160,1817` — exports `jsonSchemaToGraphQL` and `Converter`; engines are deterministic (`compareCodeUnits` L61-69, `scripts/test-parity.sh` byte-exact SDL comparison).
- `.github/workflows/comprehensive-tests.yml` — runs `pnpm run format:check`, `pnpm run lint`, `pnpm test`, `pnpm run test:roundtrip:ci`, `cargo test`.

## Dependency Contracts

**Inputs (this feature):**

- `examples/mesh-gateway/endpoints-config.yaml` and every `schemas/*.schema.json` referenced by `operations[*].schema`.
- `@json-schema-x-graphql/core` with the exact converter options at `gateway.js:114-128` and `federationHeader` at `gateway.js:219-223`.

**Outputs (this feature):**

- `examples/mesh-gateway/compiled/<EndpointName>.graphql` — one per `endpoints[*]`, header included, byte-deterministic, single trailing newline.
- `examples/mesh-gateway/compiled/manifest.json`:

```json
{
  "formatVersion": "1.0",
  "compilerOptions": {
    "federationVersion": "V2",
    "namingConvention": "GRAPHQL_IDIOMATIC"
  },
  "artifacts": [
    {
      "name": "NominatimGeocoding",
      "sdlPath": "compiled/NominatimGeocoding.graphql",
      "sdlSha256": "<sha256 of exact SDL bytes>",
      "sources": {
        "endpointsConfig": "sha256:<...>",
        "schemas": [
          { "path": "schemas/geocoding-forward.schema.json", "sha256": "<...>" }
        ]
      },
      "bindingsPath": null
    }
  ]
}
```

- Sorted keys, 2-space indent, trailing newline; relative paths only; no timestamps, absolute paths, or insertion-order dependence.
- `bindingsPath: null` is a **reserved v1 slot** for #174; bump `formatVersion` only on incompatible schema changes.

**Adjacent contracts:**

| Neighbor                     | Contract with this feature                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #174 `gateway-rest-bindings` | Consumes compiled SDL + manifest; fills `bindingsPath` with `rest-bindings.json` and swaps `RESTOrchestrationEngine` in place of `executeRESTOperation`. Does not change static SDL compilation. |
| #175 `gateway-openapi`       | Produces cached local specs + generated schemas; feeds this `compile-schemas` pipeline and adds their hashes to `sources`. No network I/O in #173.                                               |

## Staged Vertical Slices (dependency order)

1. **Compiler CLI + deterministic artifacts**
   - Add `examples/mesh-gateway/scripts/compile-schemas.mjs` (ESM `.mjs`; neither root nor example `package.json` sets `"type": "module"`) and `"compile-schemas"` scripts in root `package.json` and `examples/mesh-gateway/package.json`.
   - Read YAML with existing `yaml` dependency; iterate `endpoints` by name instead of the hardcoded L199-212 list.
   - Call `jsonSchemaToGraphQL` with the L114-128 options, prepend `federationHeader`, parse via `graphql` to validate SDL, hash sources/SDL with `node:crypto`, write atomically (temp file + rename).
   - Decide `.gitignore` treatment for `compiled/` (see Risks).
2. **Determinism and drift tests**
   - Add `examples/mesh-gateway/scripts/compile-schemas.test.js` (using Node's built-in `node:test`, since `examples/mesh-gateway` has no Jest dependency) asserting: second run is byte-identical; compiling from a different CWD is byte-identical; editing a schema or `endpoints-config.yaml` changes the corresponding `sources` hash.
   - Assert SDL parses, includes `@link` plus `type Query` fields (`geocode`, `geocodeIP`, `geocodeZip`), and retains federation keys for `GeocodedLocation`.
3. **Compiled loading path in `gateway.js`**
   - Replace `getConverter`, `convertSchema`, and `import('@json-schema-x-graphql/core')` with `loadCompiledArtifacts()`.
   - Validate `formatVersion === "1.0"`, recompute and verify every `sdlSha256` and `sources` hash, then pass exact SDL bytes to `gql(...)`; drop `federationHeader` concatenation from `gateway.js`.
   - Keep resolver bodies, `executeRESTOperation`, `mapRestToGraphQL`, ports 4000-4004, and `test-query.js` unchanged.
4. **Stale/missing detection + explicit dev mode**
   - Default mode fails fast with the offending artifact/source and remedy `pnpm run compile-schemas`; never imports the converter.
   - `MESH_GATEWAY_COMPILE_MODE=dev` explicitly restores runtime conversion with a startup warning; reject any other value.
   - Assert `@json-schema-x-graphql/core` is absent from the default-mode module graph.
5. **Docs + CI wiring**
   - Document `pnpm run compile-schemas`, `MESH_GATEWAY_COMPILE_MODE=dev`, and manifest format in `examples/mesh-gateway/README.md`.
   - If `compiled/` is tracked, add a CI step running `pnpm run compile-schemas` and `git diff --exit-code -- examples/mesh-gateway/compiled`.

## Acceptance Criteria & Validation Commands

- [ ] `pnpm run compile-schemas` exits 0 from repo root **and** from `examples/mesh-gateway`, producing 4 `.graphql` files + `manifest.json`; rerun leaves outputs byte-identical (`git diff --exit-code`).
- [ ] Default `gateway.js` starts with **zero** `Converter` imports/instantiations and no `"Converting JSON Schemas"` log line.
- [ ] `examples/mesh-gateway/test-query.js` against `http://localhost:4000/` returns the baseline `CompareGeocoding` result shape (live-network dependent; otherwise use local mocks).
- [ ] Deleting one artifact, flipping one SDL byte, or editing one schema without recompiling makes `gateway.js` exit non-zero and name the stale/missing input.
- [ ] `MESH_GATEWAY_COMPILE_MODE=dev` explicitly warns and converts at runtime; invalid mode values exit non-zero.
- [ ] `manifest.json` has `formatVersion: "1.0"`, per-artifact `sdlSha256` matching `sha256sum`, and relative-only `sources`.
- Implementation/validation commands (not run in this planning task): `pnpm run compile-schemas`, `node --test examples/mesh-gateway/scripts/compile-schemas.test.js`, `pnpm run format:check`, `pnpm run lint`, `pnpm test`, `pnpm run test:roundtrip:ci`, `node examples/mesh-gateway/gateway.js`.

## Risks / Owner Decisions

| Risk / Decision           | Detail                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Track `compiled/` in git? | Committing enables CI drift detection but stores generated SDL in git; ignoring requires `compile-schemas` as a build gate. |
| Dev-mode switch           | `MESH_GATEWAY_COMPILE_MODE=dev` proposed vs `--dev` CLI flag; must be explicit opt-in, never silent fallback.               |
| #174 manifest extension   | `bindingsPath: null` must match #174's `rest-bindings.json` contract to avoid a v2 churn.                                   |
| Hardcoded service lookup  | `gateway.js:199-212` blocks adding endpoints without code edits; must be replaced by name-driven lookup.                    |
| ESM/CJS boundary          | Core is ESM-only; compiler must be `.mjs`/dynamic `import()` while `gateway.js` stays CommonJS.                             |

## Honest Blockers

- None for static-schema compilation: converter API, YAML catalog, and SDL header all exist at `89fcdefa`.
- Pending **#419 (owner registry setup)** means CODEOWNERS/review ownership for new `compiled/` artifacts is unresolved.
- `rest-bindings.json` shape (#174) and OpenAPI fetch (#175) are separate scopes; this plan guarantees only their artifact contract slot.

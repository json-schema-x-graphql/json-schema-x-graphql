# Ontologically Scoped Feature Worktrees & Plans

- Baseline: `main` at `89fcdefa` (clean green CI, 0 open Dependabot alerts, truthful release notes).
- Worktree parent: `.worktrees/` (locally excluded via `.git/info/exclude`; no tracked ignore changes).
- Each feature owns one branch, one worktree, and one plan document at
  `docs/plans/features/<slug>.md` **on that branch**. Plan documents are not on
  `main`, so branches can be developed independently without plan-file conflicts.
- Recreate a worktree elsewhere with:
  `git worktree add .worktrees/<slug> feat/<slug>`

## Scope inventory

| Scope                        | Issues     | Branch                            | Key decision / current status                                                                                                                                                                                                                              |
| ---------------------------- | ---------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gateway-precompile`         | #173       | `feat/gateway-precompile`         | Deterministic SDL + `manifest.json` (`formatVersion: "1.0"`, source/SDL hashes), reserved `bindingsPath` slot for #174; fail fast on stale/missing artifacts, runtime conversion only under explicit dev mode.                                             |
| `gateway-rest-bindings`      | #174       | `feat/gateway-rest-bindings`      | Meta-schema registration must precede `x-rest-binding` validation (`unevaluatedProperties: false`); parity scope is source-schema ↔ sidecar fidelity plus Node/Rust SDL parity (SDL does not reconstruct operations).                                      |
| `gateway-openapi`            | #175       | `feat/gateway-openapi`            | Build-time `specSource` resolution into #173 SDL + #174 bindings; allowlisted HTTPS, timeouts, 5 MiB cap; do not reuse unbounded `reqwest::get` from `converters/rust/src/bin/jxql.rs`.                                                                    |
| `gateway-hot-reload`         | #177       | `feat/gateway-hot-reload`         | Blocked on #173's compiled-artifact model; after that, authenticated admin updates via `@apollo/gateway` `SupergraphSdlHook` `update`/`healthCheck` with immutable generations and snapshot-per-request semantics.                                         |
| `gateway-protobuf-grpc`      | #176       | `feat/gateway-protobuf-grpc`      | Independent design spike first: no `.proto` fixtures or gRPC deps exist; resolve `oneof`, streaming, reflection SSRF, and #173 artifact-kind discriminator before runtime code.                                                                            |
| `meta-schema-dialect`        | #120, #121 | `feat/meta-schema-dialect`        | Evidence-first verification only; flat `schema/x-graphql-extensions.schema.json` does not close nested dialects and ≥20 runtime-read keywords are missing. Blanket tightening requires owner sign-off on v2.0 strictness.                                  |
| `standard-schema-validation` | #41, #44   | `feat/standard-schema-validation` | Document Zod-only boundary and add missing tests; `StandardSchemaV1.validate` exposes no AST, but `StandardJSONSchemaV1` in installed `@standard-schema/spec@1.1.0` enables a separate non-Zod slice.                                                      |
| `rust-simdjson`              | #43        | `feat/rust-simdjson`              | **KEEP** native `simd-json` path; **DEFER** broader swap until large-schema A/B benchmarks prove ≥15% gain without memory regression (WASM intentionally stays on `serde_json`).                                                                           |
| `typescript-7`               | #404       | `feat/typescript-7`               | **Blocked**: `@typescript/native` 404, `@typescript/typescript6` 6.0.2 (< `^6.0.3`), `ts-jest` pins `typescript <7`. Only `"types": ["node"]` tsconfig hardening is unblocked; keep Dependabot ignore.                                                     |
| `mermaid-renderer`           | #221       | `feat/mermaid-renderer`           | Decision required: replace two React runtime render sites with `beautiful-mermaid@1.1.3`, keep Mermaid for docs fences (`gantt`, `elk` unsupported), mandatory `dompurify` sanitization; reconcile with `feature/phase5a-datacontracts-mermaid`.           |
| `cli-usage-docs`             | #354       | `feat/cli-usage-docs`             | Decision required: freeze canonical Rust (`jxql.rs`) vs Node (`converters/cli/src/`) CLI surface first; `website/content/docs/cli.mdx` currently documents fictional commands and four entry points disagree on flags.                                     |
| `federation-composition-rs`  | #441       | `feat/federation-composition-rs`  | Conditional **adopt** via `@graphql-hive/federation-composition` gated on Node 26 requirement vs repo's Node 24 baseline plus byte-parity benchmarks against `output/federation/supergraph/*-supergraph.graphql`; keep current Apollo composition for now. |
| `graphql-codegen`            | #11        | `feat/graphql-codegen`            | Slice 0 owner decision: keep #11 deferred or un-defer with opt-in `--types <path>` contract; `generateTypeScript` and `--types` already exist but lack tests/CI and barrel export conflicts with browser bundling comment.                                 |
| `atlas-liquibase-review`     | #203, #206 | `feat/atlas-liquibase-review`     | Recommend close/defer with optional docs clarification: no Atlas/Liquibase integration exists, and `ddl/mod.rs` emits library-level Spark/Delta `CREATE TABLE` only.                                                                                       |
| `release-clean-baseline`     | #472, #419 | `feat/release-clean-baseline`     | Owner-only npm scope/crates.io email (#419) blocks registry verification; in-repo clean-consumer and release-asset checks can land now ahead of next work (#472).                                                                                          |

## Dependency order

1. **Foundation gates:** `release-clean-baseline` (#472 checkpoint) and `meta-schema-dialect` (evidence report) are independent of feature code; `typescript-7`, `federation-composition-rs`, and `graphql-codegen` require owner/toolchain decisions before implementation.
2. **Gateway spine:** `gateway-precompile` (#173) → `gateway-rest-bindings` (#174, also needs meta-schema registration) → `gateway-openapi` (#175). `gateway-hot-reload` (#177) consumes #173's compiled-artifact contract and can start implementation once that contract is stable. `gateway-protobuf-grpc` (#176) is an independent design spike.
3. **Independent converter/tooling slices:** `standard-schema-validation`, `rust-simdjson`, `mermaid-renderer`, `cli-usage-docs`, `atlas-liquibase-review`.

## Multi-agent execution rules

- One worktree and one branch per scope; agents never write outside their assigned worktree or shared plan path `docs/plans/features/<slug>.md`.
- Commit the plan before implementation; any code changes stay on that feature branch.
- Do not push branches or open PRs until the plan's owner decision (where required) and acceptance criteria are approved.
- Gateway features share `examples/mesh-gateway`; integrate in spine order above to avoid overlapping edits to `gateway.js` and package manifests.

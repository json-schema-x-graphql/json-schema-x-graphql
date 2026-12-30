# Federation ecosystem & governance research (as of 2026-12-30)

Research-only unit for the `docs/federation-ecosystem-research` worktree. Sources are Apollo's
official docs and changelogs, the `apollographql/federation` and `apollographql/subgraph-js`
GitHub repos, and `graphql/graphql-js` releases. Every claim is cited; open questions are listed
at the end.

## Executive summary

- The latest **federation spec / build-pipeline** version is **v2.15 (LTS), first released July 2026**.
  Composition in 2.15 is implemented in **Rust** (no new directives, supergraphs semantically
  equivalent). **Composition on Federation 2.0–2.14 ends on March 31, 2027** in GraphOS
  ([upgrade guide](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/upgrade-to-federation-2-15)).
- The latest **JS package** release line is **@apollo/composition/@apollo/gateway 2.14.x**
  (2.14.5, released 2026-11-20) — the JS packages stopped minor-bumping at 2.14 while the Rust
  composition became the 2.15 pipeline.
  [@apollo/subgraph](https://github.com/apollographql/subgraph-js) moved to its own repo and is at
  **2.17.2**; its 2.15.0 release is a **full rewrite on top of vanilla graphql-js**.
- This repo emits `@link(url: "https://specs.apollo.dev/federation/v2.9", …)` — that version line is
  **past end-of-support** (Router 1.61/Federation v2.9 LTS ended 2026-03) and its composition
  line is deprecated. Targeting **v2.15** is the recommended fix.
- graphql-js **17.0.0 GA'd 2026-06-15**; 17.1.0 (2026-11-04) and 17.2.0 (2026-12-28) followed; v16/v15
  still maintained. No release note in 17.x introduces a breaking change to federation-style
  subgraph SDL; Apollo federation packages now accept graphql v17 as a peer dependency.

## Version timeline

Federation spec versions and first-release dates are from Apollo's official
[Federation Changelog](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/versions)
(“versions.md” below). JS-package facts are from the
[federation repo releases](https://github.com/apollographql/federation/releases),
[composition-js CHANGELOG](https://github.com/apollographql/federation/blob/main/composition-js/CHANGELOG.md)
(“composition changelog”) and [subgraph-js CHANGELOG](https://github.com/apollographql/subgraph-js/blob/main/CHANGELOG.md)
(“subgraph changelog”).

| Version | First release | Key changes | Source |
| --- | --- | --- | --- |
| v2.0 | Apr 2022 | `@link` opt-in to Fed 2; `@shareable`, `@inaccessible`, `@override` introduced; `@key(resolvable:)`; entities no longer originate in one subgraph | versions.md |
| v2.1 | Aug 2022 | `@composeDirective` introduced | versions.md |
| v2.2 | Nov 2022 | `@shareable` becomes `repeatable`; error when `@shareable` on interface fields | versions.md |
| v2.3 | Feb 2023 | `@interfaceObject` introduced; `@key` allowed on interfaces (entity interfaces) | versions.md |
| v2.4 | Mar 2023 | Subscriptions composable in subgraphs | versions.md |
| v2.5 | Jul 2023 | `@authenticated`, `@requiresScopes` (+ `federation__Scope` scalar) introduced | versions.md |
| v2.6 | Nov 2023 | `@policy` (+ `federation__Policy` scalar); JS packages re-licensed Elastic License 2.0 | versions.md; composition changelog 2.6.0 |
| v2.7 | Feb 2024 | Progressive `@override(from:, label:)`; `@join__directive(graphs, name, args)` in supergraphs | versions.md; composition changelog 2.7.0 |
| v2.8 | May 2024 | `@context(name:)` and `@fromContext(field:)` introduced (`federation__ContextFieldValue` scalar) | versions.md |
| v2.9 | Aug 2024 | `@cost(weight:)` and `@listSize(...)` demand-control directives | versions.md |
| v2.10 | Feb 2025 | Apollo Connectors composition (`@connect`, `@source`) | versions.md; composition changelog 2.10.0 |
| v2.11 | Jun 2025 | Connect spec v0.2 support | versions.md; composition changelog 2.11.0 |
| v2.12 (LTS) | Nov 2025 | Connect v0.3; `@cacheTag` introduced (cache invalidation); auth merge rules tightened to `AND` across subgraphs; auth directives restricted on interfaces; `maxValidationSubgraphPaths` option | versions.md; composition changelog 2.12.0 |
| v2.13 | Jan 2026 | Connect spec v0.4; Node.js 18+ required in JS packages | versions.md; composition changelog 2.13.0 |
| v2.14 | May 2026 | `@composeDirective` validation relaxed (definition needs to exist in ≥1 subgraph on the latest spec version); `@link` name-conflict validation; `@interfaceObject` + Federation-1 coexistence scoped per-type; `@interfaceObject` directive propagation fixes | versions.md; composition changelog 2.14.x |
| **v2.15 (LTS)** | **Jul 2026** | **Composition rewritten in Rust**; no new directives; stricter validations (`FieldSet` args must be strings; merged directives on `@external` rejected; invalid `@override` labels dropped; custom specs can't import from `specs.apollo.dev`; `@tag` validated during composition; interfaces implementing `@interfaceObject` now fail); requires GraphOS Router ≥ 2.16.0 | versions.md; [upgrade-to-2.15](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/upgrade-to-federation-2-15) |

JS package releases (latest line as of Dec 2026):

| Package | Latest | Date | Notes | Source |
| --- | --- | --- | --- | --- |
| `@apollo/composition` (and gateway/query-planner/federation-internals) | 2.14.5 | 2026-11-20 | Allows graphql v17 peer dep (`^16.5.0 \|\| ^17.0.0`) “so these packages can be used with either Apollo Server 5 or the forthcoming Apollo Server 6, which will require graphql v17” | [releases](https://github.com/apollographql/federation/releases) |
| `@apollo/subgraph` | 2.17.2 (new repo `apollographql/subgraph-js`) | 2026 (2.15.0+ moved out of the federation repo) | 2.15.0: complete rewrite using graphql-js primitives; dropped `@apollo/federation-internals` dep; removed `LegacySchemaModule` (`buildSubgraphSchema({typeDefs, resolvers})` → `buildSubgraphSchema([{typeDefs, resolvers}])`); 2.16.0: graphql peer dep `^16.11.0 \|\| ^17.0.0`; 2.17.0: ships Connect spec definitions (connect/v0.1–v0.4) into `_service { sdl }`, honours `@link(as:)` for the federation link | [subgraph changelog](https://github.com/apollographql/subgraph-js/blob/main/CHANGELOG.md) |

### Federation “v3” signals

No “Federation 3” branding was found in any fetched source. The signals all point at a
re-architecture *within* the 2.x line ([versions.md](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/versions)):

1. Composition moved from JS (`@apollo/composition`) to **Rust** as of spec version 2.15; GraphOS/Rover
   use the Rust pipeline while JS packages remain on 2.14.x.
2. `@apollo/subgraph` was split into its own repo and rewritten on vanilla graphql-js (2.15.0+).
3. Apollo introduced an explicit LTS/EOS lifecycle with hard deprecation dates
   (composition on 2.0–2.14 ends 2027-03-31), and Router 3.x is on the 2026–2027 schedule
   ([runtime release lifecycle](https://www.apollographql.com/docs/graphos/resources/runtime-release-lifecycle)).

## graphql-js / graphql 17 status (relevance to subgraph SDL)

Sources: [graphql-js releases](https://github.com/graphql/graphql-js/releases).

- **v17.0.0 (GA 2026-06-15)**: graduated the “directives on directives” spec feature (`@on` locations),
  OneOf inhabitability fixes.
- **v17.1.0 (2026-11-04)**: spec change *“allow empty selection sets”* (parser-level; not an SDL
  schema-level break), new parser options (`maxComments`, `maxSourceLength`, `maxLexicalTokens`),
  configurable printer indentation.
- **v17.2.0 (2026-12-28)**: custom execution result maps, per-operation fragment-reuse validation rule,
  list-item completion observability.
- **v16.16.0 (2026-12-29)** and **v15.12.0 (2026-12-29)**: the 15.x/16.x lines are still actively
  maintained (fragment-reuse rule backported).
- Apollo federation packages accept `graphql ^16.5.0 || ^17.0.0` (JS packages 2.14.5) and
  `^16.11.0 || ^17.0.0` (`@apollo/subgraph` 2.16.0), citing Apollo Server 5 supporting graphql 17 and
  a forthcoming Apollo Server 6 requiring it.

**SDL impact:** none of the 17.x release notes describe a change that invalidates federation subgraph
SDL as printed by this repo (`extend schema @link(...)`, `directive @key(...)` definitions, etc.).
This repo pins `"graphql": "^17.1.0"` (`converters/node/package.json`), which is current
(17.2.0 is latest; the caret range will pick it up).

## Governance: who owns the federation spec today

1. **Apollo Graph Inc. stewards the federation/join specs.** The specs are published under Apollo's
   `specs.apollo.dev` domain (e.g. `https://specs.apollo.dev/federation/v2.9`), versioned in lockstep
   with composition releases, and documented in Apollo-owned docs. The
   [Federation Changelog](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/versions)
   explicitly directs subgraph-library maintainers to consult it and points at the
   [Subgraph Specification](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/subgraph-spec)
   as the authoritative directive-definition list. Cross-vendor compliance is tested via the
   [apollographql/federation-subgraph-compatibility](https://github.com/apollographql/federation-subgraph-compatibility)
   GitHub Action (MIT) and the
   [compatible-subgraphs reference](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/compatible-subgraphs).
2. **Licensing**: `@apollo/gateway`/`@apollo/composition` etc. moved to **Elastic License 2.0** in
   2.6.0 (composition changelog #2741); Apollo's
   [licensing page](https://www.apollographql.com/docs/graphos/resources/licensing) lists
   “Apollo Federation — Elastic License 2.0 (default), MIT-compatible license (specified)”, with the
   repo `LICENSE` file as authoritative. (`@apollo/subgraph` in its new repo remains MIT-licensed
   per its GitHub listing.)
3. **Versioning/deprecation policy** is documented, not ad-hoc: the
   [GraphOS Runtime Release Lifecycle](https://www.apollographql.com/docs/graphos/resources/runtime-release-lifecycle)
   (current LTS policy version **v2026.1**) defines Preview → Active → LTS → End-of-Support stages and
   states “Apollo Federation uses semantic versioning… patches go to the latest minor or the previous
   supported version used by an LTS GraphOS Router version if necessary.” Its support table maps
   Federation **v2.9 → Router 1.61 (LTS ended Mar 2026)**, **v2.12 → Router 2.10 (LTS ended Sep 2026)**,
   **v2.15 → Router 2.16 (LTS Jun 2026, EOS Mar 2027)**. The
   [upgrade-to-2.15 page](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/upgrade-to-federation-2-15)
   is the concrete deprecation notice (2.0–2.14 composition ends 2027-03-31).
4. **The GraphQL Foundation does not govern federation.** The Foundation governs the base GraphQL spec
   via the [graphql/graphql-spec](https://github.com/graphql/graphql-spec) repo (EasyCLA membership
   agreement, Working-Group RFC process; published spec at https://graphql.github.io/graphql-spec/).
   Federation is an Apollo-published extension spec layered on top via `@link`/`specs.apollo.dev`.

### Top governance sources (bookmarks)

| # | Document | URL |
| --- | --- | --- |
| 1 | Apollo Federation Changelog (per-spec-version directive record) | https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/versions |
| 2 | Apollo Federation Subgraph Specification (authoritative subgraph SDL) | https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/subgraph-spec |
| 3 | GraphOS Runtime Release Lifecycle (LTS/EOS + versioning policy) | https://www.apollographql.com/docs/graphos/resources/runtime-release-lifecycle |

Also useful: [Upgrade to Federation 2.15](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/upgrade-to-federation-2-15),
[Apollo Licensing](https://www.apollographql.com/docs/graphos/resources/licensing),
[Composition changelog](https://github.com/apollographql/federation/blob/main/composition-js/CHANGELOG.md),
[Subgraph-js changelog](https://github.com/apollographql/subgraph-js/blob/main/CHANGELOG.md).

## Repo gaps & recommended website updates

Repo state read from this worktree (`converters/node/src`, `website/content/docs/federation.mdx`,
`website/content/docs/x-graphql.mdx`, `converters/node/package.json`). The converter emits
`@link(url: "https://specs.apollo.dev/federation/v2.9", import: [...])` from
`FEDERATION_VERSION = "2.9"` in `converters/node/src/directive-filter.ts`.

Code-side facts (context for the doc updates, not edits in this unit):

- Options actually supported by the Node API: `federationVersion: "AUTO" | "NONE" | "V1" | "V2"`
  (default `"V2"`) and `includeFederationDirectives: boolean`
  (`converters/node/src/interfaces.ts`, `converters/node/src/generated/types.ts`).
- Directive extraction supports flat `x-graphql-federation-*` keys for `key(s)`, `shareable`,
  `inaccessible`, `authenticated`, `interface-object`, `requires-scopes`, `policy`, `requires`,
  `provides`, `external`, `extends`, `override-from` (`converters/node/src/normalization/directives.ts`);
  the nested `x-graphql-federation { … }` object is deprecated with a migration warning.
- Injected directive SDL (`FEDERATION_DIRECTIVES_SDL`) diverges from the current subgraph spec in
  three spots: `@shareable` is missing `repeatable` (repeatable since v2.2),
  `@external(reason: String)` carries an argument the current spec SDL omits
  (spec: `directive @external on FIELD_DEFINITION | OBJECT`), and `@composeDirective(name: String)`
  should be `name: String!`. `@requiresScopes`/`@policy` use `[[String!]!]!` where the spec uses the
  `federation__Scope` / `federation__Policy` custom scalars.
- Missing directive coverage vs the spec: `@context`/`@fromContext` (v2.8), `@cacheTag` (v2.12),
  and the Connectors `@connect`/`@source` pair (v2.10+).
- `x-graphql-federation-tags` is produced by `normalizeFederationExtensions` but never converted into
  an `@tag` directive by `extractDirectives` — looks like a latent gap (needs a test to confirm).

Recommended website updates (file-scoped, for the docs maintainer):

1. **`website/content/docs/federation.mdx` — fix the “Enable federation output” example.**
   It shows `federation: { enabled: true, version: 2, serviceName: "users" }`. That option shape does
   not exist in the Node API; the real option is
   `federationVersion: "V2" | "V1" | "AUTO" | "NONE"` (and `includeFederationDirectives`). There is no
   `serviceName` option anywhere in `converters/node/src`.
2. **`website/content/docs/federation.mdx` — fix the “Auto-detection mode” section.**
   `federation: { autoDetect: true }` does not exist; the supported spelling is
   `federationVersion: "AUTO"` (auto-detection inspects `x-graphql-federation-*` extensions).
3. **`website/content/docs/federation.mdx` — stop showcasing the deprecated nested format.**
   The examples use `"x-graphql-federation": { "key": true }`, which
   `normalizeFederationExtensions` warns is deprecated (per
   `docs/adr/0013-federation-extension-format-recommendation.md`). Switch examples to the flat
   `x-graphql-federation-keys` / `x-graphql-federation-shareable` … keys.
4. **`website/content/docs/federation.mdx` — expand the directive table.** The table stops at
   `@override`; the code additionally supports `@extends`, `@authenticated`, `@requiresScopes`,
   `@policy`, and `@interfaceObject` via flat extensions, and `@tag`/`@cost`/`@listSize`/`@link`/
   `@composeDirective` are recognized by the directive filter. Document which of these have
   `x-graphql-federation-*` inputs vs. only pass-through `x-graphql-directives`.
5. **`website/content/docs/federation.mdx` — add a “Federation version targeting” section.**
   State that output currently `@link`s `federation/v2.9`, that Apollo deprecated composition on
   2.0–2.14 (ends 2027-03-31) with 2.15 as the LTS target, and that the emitted version constant
   lives in `converters/node/src/directive-filter.ts` (`FEDERATION_VERSION`). Cite the
   [upgrade page](https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/reference/upgrade-to-federation-2-15).
6. **`website/content/docs/x-graphql.mdx` — replace the nested `x-graphql-federation` row** in the
   extensions table with the flat `x-graphql-federation-*` keys (or mark the nested object as
   deprecated), and update the example + output block accordingly.
7. **`website/content/docs/x-graphql.mdx` — soften the round-trip guarantee claim** (“all extension
   fields are preserved”) to match reality: nested `x-graphql-federation` is *normalized away* into
   flat keys by design, so byte-level schema identity does not hold across a nested-format round trip
   (it holds for the normalized/flat form).
8. **`converters/node/package.json` (description/keywords)** — “full Apollo Federation v2 support”
   could be qualified (targets the federation v2.9 subgraph SDL; directive set listed above). Low
   priority; no behavior change implied.
9. **Code follow-ups surfaced by this research** (separate unit, not docs): bump `FEDERATION_VERSION`
   to `2.15`; add `@context`/`@fromContext` (and optionally `@cacheTag`, `@connect`/`@source`) to
   `FEDERATION_DIRECTIVES_SDL` / `FEDERATION_IMPORTS` / `classifyDirective`; fix `@shareable`
   `repeatable`, `@external(reason:)`, `@composeDirective(name: String!)` in the injected SDL; verify
   `x-graphql-federation-tags` → `@tag` emission; refresh the “removed in v2.0” deprecation message
   (package is already at 2.2.1 in this worktree).

## Confidence & open questions

**High confidence** (primary sources fetched directly): the version timeline and dates (Apollo
versions.md), the 2.15 LTS / 2027-03-31 deprecation (upgrade page), JS package versions (GitHub
releases + changelogs), subgraph-js rewrite notes, graphql-js 17.x release contents, and the repo
file contents cited above.

**Could not verify / open questions:**

- Exact npm publish dates for `@apollo/subgraph` 2.15.0–2.17.2 — npmjs.com blocked fetching
  (Cloudflare). Version numbers and content are verified from the subgraph-js changelog; dates are
  approximate (2026).
- Whether an npm `@apollo/composition@2.15.x` JS release exists: the federation repo's latest JS
  release is 2.14.5, but the subgraph-js changelog references “composition (v2.15+)”. The 2.15
  pipeline appears to be the Rust composition shipped via GraphOS/Rover; I did not find a JS 2.15.0
  release note. Check `npm view @apollo/composition versions` before writing docs that name a JS 2.15.
- The fetched spec pages live under `specs.apollo.dev` by URL convention, but I could not fetch
  `https://specs.apollo.dev/federation/` directly (404 without a version path); I therefore cite
  Apollo's docs pages rather than raw spec pages as the authoritative governance links.
- Whether `@external(reason: String)` is *formally* removed from the spec or merely omitted from the
  current subgraph-spec SDL listing — the docs SDL omits it, so aligning the emitted SDL with the docs
  is safe, but I did not find an explicit deprecation note.
- The `x-graphql-federation-tags` → `@tag` gap is inferred from reading `extractDirectives` (no
  handler for the key); a runtime test would confirm.
- I did not test the converter end-to-end against composition 2.14.x/2.15 to verify emitted SDL
  composes cleanly; the “no breaking SDL changes in graphql 17” claim rests on release notes, not an
  integration run.

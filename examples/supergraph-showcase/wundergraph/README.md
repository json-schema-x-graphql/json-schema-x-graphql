# WunderGraph-style Supergraph Example

A federation supergraph built from the **genuine, publicly available WunderGraph
demo** — four Apollo Federation subgraphs (Accounts, Inventory, Products,
Reviews) — converted to JSON Schema with `x-graphql` federation extensions,
regenerated to SDL with the Node converter, and composed into a supergraph
with the repo's own composition tooling. A hermetic round-trip verifier
(`verify.mjs`) proves semantic fidelity at every step.

> **Provenance: real source, not a reconstruction.** The subgraph SDL in
> `original/` was retrieved verbatim (byte-length verified against the GitHub
> API) from the official WunderGraph org on 2026-12-31. Each file carries a
> provenance header with its exact source URL and git blob SHA. See
> [Research findings](#research-findings-wundergraph-public-examples) for what
> exists, what doesn't, and why.

```
original/     verbatim WunderGraph demo subgraph SDL (+ provenance headers)
schemas/      one JSON Schema per subgraph (x-graphql federation extensions)
generated/    (a) SDL regenerated from schemas/ via the Node converter
              (b) supergraph composed from those SDLs
verify.mjs    hermetic round-trip verifier (exit 0 = pass, 1 = fail)
README.md     this file
```

## Quick start

```sh
# from the worktree root — finishes in seconds, no network access
node examples/supergraph-showcase/wundergraph/verify.mjs          # verify
node examples/supergraph-showcase/wundergraph/verify.mjs --write  # verify + refresh generated/
```

`--write` only refreshes `generated/` when all checks pass; default mode also
checks that the committed `generated/` artifacts still match a fresh
regeneration (semantic equality, not bytes).

**Why `verify.mjs` imports the converter by relative path**
(`../../../converters/node/dist/converter.js`): the task brief suggested a bare
`@json-schema-x-graphql/core` import "from the worktree root", but pnpm links
workspace packages only into the *member's* `node_modules` (e.g.
`examples/mesh-gateway/node_modules/@json-schema-x-graphql/core`); the repo-root
`node_modules` has no such link (verified 2026-12-31 — a bare import from the
root fails with `Cannot find package`). Importing the built package entry
directly is cwd-independent and hermetic. `graphql`,
`@theguild/federation-composition` and `@apollo/subgraph` resolve normally from
the root `node_modules`.

## Research findings: WunderGraph public examples

Researched 2026-12-31 (GitHub REST API + direct fetches; limitations noted).

### What exists (and was used)

| Source | Status | Notes |
| --- | --- | --- |
| [`wundergraph/wundergraph-demo`](https://github.com/wundergraph/wundergraph-demo) | **public, not archived** — created 2021-01-12, last push 2022-12-20, 71 stars | **The source used here.** README: combines "4 Apollo GraphQL SubGraphs (Accounts, Inventory, Products, Reviews) combined as a SuperGraph" with a REST API, a standalone GraphQL API and a mock, served to Next.js as a JSON API. The four subgraphs were Go/gqlgen services; their `schema.graphql` files are the originals in `original/`. |
| [`wundergraph/cosmo-federation-demos`](https://github.com/wundergraph/cosmo-federation-demos) | public, not archived — last push 2024-10-16 | Cosmo-era (post-pivot) federation demos: Go + TypeScript subgraphs (employees/family/hobbies/mood/products) with `schema.graphqls` files. Not used — Cosmo-branded and later than the WunderGraph Platform demo this example mirrors; kept as a related reference. |
| [`wundergraph/cosmo`](https://github.com/wundergraph/cosmo) | public, active (1,298 stars) | The current WunderGraph product (Federation v1+v2 management). Not an example repo. |
| [`docs.wundergraph.com`](https://docs.wundergraph.com/) | live | Now serves **Cosmo** documentation ("WunderGraph Cosmo … supports monolithic GraphQL APIs as well as Federation v1 and v2"). The original WunderGraph Platform docs are gone from this domain. |
| Other org repos | — | `graphql-go-tools` (active), `federation-benchmarks`, `migrating-the-monolith`, `graphql-federation-monolith-to-microservices-workshop-nestjs`, `graphql-federation-typescript-demo`, `cosmo-demo`, `minimal-example`, `cloud-*` demos, `wunderbase`, `hopper`, Next.js realtime-chat example, … (`wunderctl` README is marked "**deprecated**"). |

### What doesn't exist (or couldn't be verified)

| Item | Finding |
| --- | --- |
| `wundergraph/wundergraph` (the original OSS TypeScript framework/gateway) | **404 Not Found** — deleted from GitHub. The Wayback Machine holds a snapshot from 2023-01-11 (`web.archive.org/web/20230111021416/https://github.com/wundergraph/wundergraph`, HTTP 200), confirming it existed and is now gone. The Platform-era composition code is therefore no longer publicly available as source. |
| WunderGraph "currency-converter" example | **No such public repo.** GitHub repo search `wundergraph currency-converter`: 0 results; no such repo in the org's repository list. |
| WunderGraph "space-fleet" example | **No such public repo.** GitHub repo search `wundergraph space-fleet`: 0 results; no such repo in the org's repository list. |
| General web search corroboration | **Blocked at research time**: DuckDuckGo returned a bot challenge; the Internet Archive CDX API reported "temporarily offline". So non-GitHub mentions (blog posts, deleted-user forks) could not be exhaustively ruled out — but no public *code artifact* under either name exists on GitHub, and the org list shows none. |

### Decision

**Route taken: adapt the genuine example.** `wundergraph/wundergraph-demo` is a
real, reachable, WunderGraph-published supergraph demo with four federation
subgraphs using exactly the patterns this example showcases (shared `Product`
and `User` entities across subgraphs, `@key`/`@external`/`@requires`/`@provides`,
root-type extensions, a federation subscription). Its domain model is the
canonical Apollo Federation users/products/reviews example that WunderGraph
repackaged as a gateway demo — stated plainly in the provenance headers rather
than dressed up as WunderGraph-unique design.

## Mapping: original SDL → JSON Schema → regenerated SDL

Per `docs/plans/FEDERATION_EXAMPLES_PLAN.md` ("Core Federation Directive
Mappings"), using the extensions the converter actually implements
(`converters/node/src/normalization/directives.ts`,
`schema/x-graphql-extensions.schema.json`):

| Original SDL | JSON Schema extension | Regenerated SDL |
| --- | --- | --- |
| `@key(fields: "id")` | `"x-graphql-federation-keys": ["id"]` (type level) | `@key(fields: "id")` |
| `@extends` / `extend type` | `"x-graphql-federation-extends": true` (type level) | `extend type … @extends` |
| `@external` | `"x-graphql-federation-external": true` (field level) | `@external` |
| `@requires(fields: "price weight")` | `"x-graphql-federation-requires": "price weight"` (field level) | `@requires(fields: "price weight")` |
| `@provides(fields: "username")` | `"x-graphql-federation-provides": "username"` (field level) | `@provides(fields: "username")` |
| `topProducts(first: Int = 5, random: Boolean)` | `x-graphql-arguments` entries: `{"type": "Int", "default": 5}`, `{"type": "Boolean"}` (the `default` JSON Schema keyword; non-JSON-Schema `type` values like `"String!"` are GraphQL types per `declaredArgumentType`) | `topProducts(first: Int = 5, random: Boolean)` |
| `type Query @extends { me: User }` | root-type definition named `Query` + `"x-graphql-federation-extends": true` | `extend type Query @extends { me: User }` (see gaps) |

Additional decisions:

- **One JSON Schema per subgraph** (`schemas/<service>.json`), definitions
  ordered to match the original file's type order.
- **All three exclusion options are set explicitly (#495 workarounds).** The
  converter's *defaults* silently drop `Query`/`Mutation`/`Subscription` (and
  `PageInfo`) via `excludeTypes`, and `*Connection`/`*Edge`/`*Filter`/… types
  via `excludeTypeSuffixes` — with empty diagnostics. `verify.mjs` therefore
  passes `excludeTypes: []`, `includeOperationalTypes: true` and
  `excludeTypeSuffixes: []`; see [Round-trip fidelity](#round-trip-fidelity)
  for the measured impact and the survival assertions that prove it. The
  remaining options mirror `examples/mesh-gateway/lib/artifacts.js`
  `DEFAULT_CONVERTER_OPTIONS` (minus REST-binding keys), with
  `federationVersion: "V2"`, `includeFederationDirectives: true`,
  `namingConvention: "GRAPHQL_IDIOMATIC"`.
- **No descriptions** in the schemas — the original SDL has none, so the
  regenerated output stays minimal (`includeDescriptions` remains enabled).
- Nullability via `required` + explicit `x-graphql-field-non-null`; explicit
  `x-graphql-field-type` for `ID`/`String`/`Int`/`Boolean`/entity references.
- Composition uses **`@theguild/federation-composition`** (`composeServices`)
  — the same tooling `scripts/validate-composition-drift.js` uses and that
  produced `output/federation/supergraph/*`. Subgraph validation uses
  **`@apollo/subgraph`** (`buildSubgraphSchema`) — the same package
  `converters/cli/src/scripts/validate-graphql.ts` uses. (Note: that script
  calls `buildSubgraphSchema([{ typeDefs }])`; the installed
  `@apollo/subgraph@2.17.0` expects the AST directly — `verify.mjs` calls it
  correctly.)

## What `verify.mjs` checks

1. **Convert** each `schemas/<service>.json` → SDL with the Node `Converter`
   (conversion must succeed; diagnostics surfaced on failure).
2. **Parse** every regenerated *and* original SDL with `graphql` `parse`
   (must not throw).
3. **Validate** each regenerated subgraph with `@apollo/subgraph`
   `buildSubgraphSchema` (must be a valid Federation subgraph).
4. **Compose** the four subgraphs with `@theguild/federation-composition`
   `composeServices` (no composition errors; supergraph parses).
5. **Semantic fidelity** (original ⊆ regenerated, per subgraph) — *not*
   byte-equality:
   - every original type present, same kind, same extension-ness (normalized:
     `extend type` keyword **or** `@extends` directive);
   - every original field present with the same GraphQL type, arguments
     (name/type/default) and directive signatures (`@external`,
     `@provides(fields: …)`, `@requires(fields: …)`, `@shareable`, …);
   - every original `@key` entity present with the same key field sets
     (whitespace-normalized, order-insensitive);
   - regenerated-only types/fields/directives → **warnings**, not failures.
6. **#495 survival assertions** — every operation type the converter's default
   options silently drop (`accounts.Query`, `products.{Query,Mutation,
   Subscription}`) must be present in the regenerated SDL with unchanged kind
   and extension-ness, and every original type must survive at all.
   Deliberately a second, independent code path from check 5
   (`checkSurvival`), negative-tested below.
7. **Supergraph semantics**: `@join__type` keys survive composition
   (`User`: `accounts|id`, `reviews|id`; `Product`: `inventory|upc`,
   `products|upc`, `reviews|upc`; `Review`: `reviews|id`), root fields
   (`Query.me`, `Query.topProducts`, `Mutation.setPrice`,
   `Subscription.updatedPrice`) survive, and `@requires`/`@provides` appear in
   the composed `@join__field` metadata.
8. **Artifact freshness** (default mode): `generated/*.graphql` semantically
   equal a fresh in-memory regeneration (strict, both directions) — stale
   artifacts fail with "run with --write".
9. **Fidelity metrics summary** — every run prints a coverage table: types,
   extension declarations, fields, field arguments, argument defaults, `@key`
   entities, per-directive instance counts (`@external`/`@requires`/
   `@provides`), enum values and descriptions (original → preserved → %).

Exit codes: `0` pass, `1` fail (every failure printed as a diff-style line).

**Negative-tested** (both make the run exit 1):

- deleting `x-graphql-federation-keys` from `schemas/accounts.json` — caught
  by the fidelity check (`entity 'User' missing @key(fields: "id")`) and
  independently by composition ("type 'User' has no @key defined in subgraph
  'accounts'");
- reverting `CONVERTER_OPTIONS` to the converter defaults (13 failures): the
  survival assertions report each dropped operation type
  (`operation type 'Query' silently dropped by converter defaults (#495)`),
  the metrics drop to 6/10 types and 21/25 fields, and composition itself
  fails ("No queries found in any subgraph").

## Round-trip fidelity

Measured 2026-12-31 (Node 24) by `verify.mjs`: semantic comparison of
`original/*.graphql` against the regenerated SDL. "Before" converts the same
schemas with the converter's **default** options (`{}`); "after" uses the
explicit `CONVERTER_OPTIONS` above. The gap is #495's silent default drops:

| Metric                                  | Before (converter defaults)                                                       | After (explicit options)                |
| --------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------- |
| Types preserved                         | 6/10 (60.0%) — `accounts.Query`, `products.{Query,Mutation,Subscription}` dropped | **10/10 (100.0%)**                      |
| Extension declarations                  | 3/7 (42.9%)                                                                       | **7/7 (100.0%)**                        |
| Fields preserved                        | 21/25 (84.0%)                                                                     | **25/25 (100.0%)**                      |
| Field arguments                         | 0/4 (0.0%) — all four live on dropped operation types                             | **4/4 (100.0%)**                        |
| Argument defaults                       | 0/1 (0.0%)                                                                        | **1/1 (100.0%)**                        |
| `@key` entities                         | 6/6 (100.0%) — entity types survive either way                                    | **6/6 (100.0%)**                        |
| `@external` / `@requires` / `@provides` | 6/6 · 1/1 · 1/1 (100.0%) — these live on entity types, not operation types        | **6/6 · 1/1 · 1/1 (100.0%)**            |
| Enum values / descriptions              | 0/0 · 0/0 (none in source)                                                        | **0/0 · 0/0 (none in source)**          |
| Diagnostics when dropping               | none — silent (#495)                                                              | survival assertions fail the run loudly |
| Composition                             | fails ("No queries found in any subgraph")                                        | succeeds, 3,052-byte supergraph         |

Per-subgraph after-metrics (types/fields/`@key` preserved): accounts 2/2 ·
4/4 · 1/1, inventory 1/1 · 5/5 · 1/1, products 4/4 · 7/7 · 1/1, reviews 3/3 ·
9/9 · 3/3 — **100% across the board, zero warnings** (the regenerated output
adds nothing beyond the original).

The four rescued operation types are asserted individually by the survival
check (`✓ survived #495 default-drop: products.Query (extend)` …). Note the
decomposition was already complete before this iteration — every type, field,
argument, default and directive in `original/` is represented in `schemas/`
(the baseline passed with `excludeTypes: []` alone); this iteration makes
that completeness *robust* (no converter default can silently undo it) and
*proven* (metrics + survival assertions + negative tests).

## Results (2026-12-31, Node 24, worktree `feat/wundergraph-deepen`)

```
PASS — 4 subgraphs round-tripped: 10/10 types (100.0%), 25/25 fields (100.0%),
6/6 @keys (100.0%); supergraph composed and checked.
```

Plus the full metrics table printed by `verify.mjs` (see
[Round-trip fidelity](#round-trip-fidelity) — 100.0% on every row with a
nonzero denominator; zero warnings). Composed supergraph: 3,052 bytes, 4
graphs (`ACCOUNTS`, `INVENTORY`, `PRODUCTS`, `REVIEWS`), entity keys and
`requires`/`provides` metadata intact (see `generated/supergraph.graphql`).
Runtime: a few seconds; no network; no repo-wide scans.

## Known gaps & converter limitations

Tracked centrally in
[#495](https://github.com/json-schema-x-graphql/json-schema-x-graphql/issues/495)
(converter fidelity gaps surfaced by the supergraph decompositions). Split
into what this example works around with explicit converter options vs. what
needs a converter / meta-schema change.

### Worked around here (explicit converter options in `verify.mjs`)

1. **Silent default drops of operation types** (#495). The converter defaults
   (`excludeTypes: ["Query","Mutation","Subscription","PageInfo"]`,
   `includeOperationalTypes: false`) drop `accounts.Query` and
   `products.{Query,Mutation,Subscription}` — 6/10 types, 21/25 fields,
   products SDL 329 → 93 bytes — with **empty diagnostics**. Workaround:
   `excludeTypes: []` (clears the list) **and** `includeOperationalTypes:
   true` (protects root types even if an exclusion list is ever re-introduced,
   belt and braces). `checkSurvival()` asserts all four rescued types round
   trip with unchanged kind/extension-ness; negative-tested (reverting the
   options exits 1 with 13 failures, including a composition error).
2. **Silent default drops of `*Connection`/`*Edge`/pagination types** (#495).
   The default `excludeTypeSuffixes`
   (`Filter/Sort/SortInput/FilterInput/Connection/Edge/Payload/Args`) would
   silently drop such types in any decomposition that has them. The
   WunderGraph originals define none, but the example sets
   `excludeTypeSuffixes: []` anyway, so the round trip stays faithful if the
   source ever grows connection/edge types.

### Remaining (need converter / meta-schema changes — not fixable from example code)

3. **`type X @extends` is not exactly expressible** (#495: `extend type` is
   coupled to v1 `@extends` semantics). The original gqlgen-style SDL writes
   `type Query @extends { … }` (the `type` keyword *plus* the `@extends`
   directive). The converter couples the two:
   `x-graphql-federation-extends` drives both the `extend` keyword and the
   `@extends` directive, so the output is `extend type Query @extends { … }`.
   Extension-ness and the directive are preserved; only the keyword differs.
   Verified composition-identical (same `@join__type`/`@join__field` metadata
   either way). Applied to every extension site (7 declarations across the
   four subgraphs).
4. **Directive order is converter-decided**: `@key(…) @extends` vs the
   original's `@extends @key(…)`. Directive order is insignificant in GraphQL;
   byte-equality is therefore impossible by design (the verifier compares
   parsed semantics).
5. **No `extend schema @link(…)` federation-v2 link statements** are emitted
   (#495; overlaps #482/#441) — the converter targets plain directive-style
   SDL; the repo's own `output/federation/node/*` artifacts look the same.
   Composition works — both `@theguild/federation-composition` and
   `@apollo/subgraph` detect federation by directives.
6. **Array-form `x-graphql-field-arguments` is documented but unread** (#495).
   The meta-schema (`schema/x-graphql-extensions.schema.json`) documents an
   array form, but the Node converter only reads the object-form
   `x-graphql-arguments`. This example uses the object form exclusively (see
   `schemas/products.json` — the `topProducts`/`setPrice` arguments).
7. **`x-graphql-schema-config` is inert** (#495). The schemas carry
   `{"federation-version": "V2"}` for documentation value only; no converter
   consumes it, so `verify.mjs` passes `federationVersion: "V2"` explicitly.
8. **Federation subscriptions are SDL-only here.** `Subscription.updatedPrice`
   round-trips and composes, but *running* the demo needs the original Go/gqlgen
   services and the WunderGraph gateway (or a Cosmo router) — out of scope for
   a hermetic example.
9. **Original runtime code is not public anymore** for the Platform era
   (`wundergraph/wundergraph` 404s); only the demo repo's SDL/services remain.
   The `wundergraph-demo` subgraph SDL is thus the most faithful WunderGraph
   Platform-era artifact available.
10. `x-graphql-federation-keys` accepts both `"id"` strings and
   `{fields, resolvable}` objects; this example uses the string form (single
   keys). Composite/multiple `@key`s were not present in the source.

## Reproduce end-to-end

```sh
cd <worktree-root>
node examples/supergraph-showcase/wundergraph/verify.mjs --write   # regenerate generated/
node examples/supergraph-showcase/wundergraph/verify.mjs           # verify (exit 0)
cat examples/supergraph-showcase/wundergraph/generated/supergraph.graphql
```

# Apollo Federation Supergraph Showcase — "Products world"

A hermetic JSON Schema → SDL → supergraph round-trip demo built on a canonical
multi-service Apollo Federation example that is **not** already in this repo
(the repo's existing `apollo-classic` users/reviews/products example lives under
`examples/federation/` and `output/federation/` — this showcase deliberately
uses a different one).

Four subgraphs compose into one supergraph:

| Subgraph     | Contributes                                                                  | Federation directives exercised                  |
| ------------ | ---------------------------------------------------------------------------- | ------------------------------------------------ |
| `products`   | `Product` entity (owns `id`/`name`/`price`/`size`/`weight`) + Query root     | `@key`, `@shareable`                             |
| `inventory`  | `Product.inStock`, `InStockCount`                                            | `@key`, `@external`, `@provides`                 |
| `shipping`   | computed `Product.shippingEstimate`                                          | `@key`, `@external`, `@requires`                 |
| `reviews`    | `Review` entity + non-resolvable `Product` stub                              | `@key` (with `resolvable: false`)                |

---

## 1. Example selection & provenance (read this first)

### 1.1 The "fruit/vegetable" question

The original request was for an "Apollo fruit/vegetable example". Research
performed **2026-12-31** (every source below was fetched and verified
reachable at research time):

- **Apollo docs indexes** — `https://www.apollographql.com/docs/llms.txt`
  (full docs index) and
  `https://www.apollographql.com/docs/graphos/schema-design/llms.txt`
  (federation-specific index): **zero** occurrences of "fruit" or "vegetable".
- **`apollographql/federation` GitHub repo** (full `main` tree, 542 paths,
  plus a content-level grep of the complete repo tarball): "fruit" appears
  only in (a) the README's "fruitful experience" (wordplay), (b)
  `Fruit`/`Apple`/`Banana` interfaces inside
  `query-planner-js/src/__tests__/buildPlan.test.ts` (unit-test fixtures for
  query planning over interfaces), and (c) `Fruit @shareable` inside
  `composition-js/src/__tests__/composeFed1Subgraphs.test.ts` (Federation 1
  `@shareable` composition fixtures). None of these is a canonical
  multi-service subgraph example — they are internal test fixtures for
  unrelated features with no entity/key design story.
- **`apollographql/router` repo** (`examples/`, `docs/source`,
  `apollo-federation/` crate): no fruit/vegetable example.
- **`apollographql/odyssey` repo**: does not exist (GitHub 404).

**Conclusion: no genuine fruit/vegetable example exists in official Apollo
sources.** The request appears to rest on a false premise (possibly a conflation
with non-Apollo tutorials). Nothing was fabricated to fill the gap.

### 1.2 Why not the accounts/inventory/reviews/products quickstart

The task suggested the classic quickstart family as the fallback example. Its
canonical home (the old Federation quickstart docs) is **no longer reachable**:

- `https://www.apollographql.com/docs/apollo-server/federation/federation-quickstart`
  → HTTP 301 to the generic federation intro (no quickstart content).
- `https://www.apollographql.com/docs/router/federation/quickstart` → HTTP 404.
- The Internet Archive (the only remaining source for the historical page) was
  rate-limited / "Temporarily Offline" for the entire research window
  (~20 minutes, 4 attempts: CDX API, availability API, direct snapshot URLs;
  the Memento aggregator `timetravel.mementoweb.org` was DNS-unresolvable).

Reproducing that quickstart's SDL from memory would violate the project's
no-fabricated-provenance rule, so it was **not** used.

### 1.3 What was used instead, and why

The **current official Apollo Federation docs'** own multi-subgraph entity
examples — the "Products world" (Products / Inventory / Shipping / Reviews
subgraphs). Both source pages were live and verified HTTP 200 on 2026-12-31:

1. `https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/entities/contribute-fields`
   ("Contribute and Reference Entity Fields")
2. `https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/entities/resolve-another-subgraphs-fields`
   ("Resolve another subgraph's fields")

This family exercises more of the plan doc's core directive mapping table
(`@key`, `@external`, `@requires`, `@provides`, `@shareable`, plus the
`resolvable: false` stub pattern) than the repo's existing example, and every
line of the original SDL is traceable to a live official URL.

(Related parallel work: `examples/supergraph-showcase/wundergraph/` — a
sibling showcase sourced from `wundergraph/wundergraph-demo`, which repackages
the Accounts/Inventory/Products/Reviews subgraphs. This Apollo example
avoids overlap by using the current official Apollo docs' Products-world
examples instead.)

### 1.4 Per-file provenance

| File                        | Source page(s) (§ = section)                                                                                                      | Fidelity                                            |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `original/products.graphql` | contribute-fields (§Contributing entity fields, §Contributing computed entity fields) + resolve-another-subgraphs-fields (§Using `@shareable`) | Merged across the two pages; `type Query` **added by this repo** (see §5.1) |
| `original/inventory.graphql`| contribute-fields (§Contributing entity fields) + resolve-another-subgraphs-fields (§Using `@provides`)                           | Merged; `name` becomes `@external` per the `@provides` example |
| `original/shipping.graphql` | contribute-fields (§Contributing computed entity fields, first example)                                                           | **Verbatim** from the docs                          |
| `original/reviews.graphql`  | contribute-fields (§Referencing an entity without contributing fields)                                                            | **Verbatim** from the docs                          |

Why the merges are faithful: both pages describe the *same* "Products world"
narrative — the `@provides` page literally continues the Inventory subgraph
introduced on the contribute-fields page ("suppose the Inventory subgraph can
resolve `Product.name`, but only when that product is part of an
`InStockCount`"). Subgraph *names* (`products`, `inventory`, `shipping`,
`reviews`, lowercase) are labels chosen by this repo; the docs label subgraphs
by display titles ("Products subgraph", …). Retrieval date for all sources:
**2026-12-31** (also recorded in each `original/*.graphql` header).

---

## 2. Decomposition: subgraph → JSON Schema → SDL

```
schemas/{products,inventory,shipping,reviews}.json   (source of truth)
        │  Node converter (@json-schema-x-graphql/core, Converter.convert)
        ▼
generated/{products,inventory,shipping,reviews}.graphql   (regenerated subgraph SDL)
        │  + Federation 2 @link preamble (v2.3) — see §4.3
        ▼  @theguild/federation-composition 0.28.0 (composeServices)
generated/supergraph.graphql   (join/v0.3 supergraph)
```

`original/*.graphql` are the published docs examples; `generated/*.graphql`
are what the JSON schemas produce. `verify.mjs` proves they are semantically
equivalent (§4).

### 2.1 Directive mapping decisions

Per `docs/plans/FEDERATION_EXAMPLES_PLAN.md` §"Core Federation Directive
Mappings" (and Pattern 3 for the object-form key):

| Federation directive                  | x-graphql extension                                          | Used in                      |
| ------------------------------------- | ------------------------------------------------------------ | ---------------------------- |
| `@key(fields: "id")`                  | `"x-graphql-federation-keys": ["id"]`                        | products, inventory, shipping |
| `@key(fields: "id", resolvable: false)` | `"x-graphql-federation-keys": [{ "fields": "id", "resolvable": false }]` | reviews stub |
| `@external`                           | `"x-graphql-federation-external": true`                      | `inventory.Product.name`; `shipping.Product.size`/`weight` |
| `@requires(fields: "size weight")`    | `"x-graphql-federation-requires": "size weight"`             | `shipping.Product.shippingEstimate` |
| `@provides(fields: "name")`           | `"x-graphql-federation-provides": "name"`                    | `inventory.InStockCount.product` |
| `@shareable`                          | `"x-graphql-federation-shareable": true`                     | `products.Product.name`      |

Additional decisions:

- **Federation 2 re-declaration style**: each subgraph re-declares `Product`
  with `@key` (no Federation 1 `extend type` / `@extends`). This matches the
  docs examples. The converter's `x-graphql-federation-extends` extension
  emits Fed 1-style `extend type` + `@extends`; it is intentionally not used.
- **Nullability**: explicit `x-graphql-field-non-null` / `x-graphql-nullable`
  per property (the convention used by the repo's reference schemas in
  `examples/federation/json-schemas/apollo-classic/`).
- **`x-graphql-schema-config`** (present in the apollo-classic reference
  schemas) is **not consumed** by the converter — it is decorative. These
  schemas omit it; conversion options are passed explicitly instead (§3).
- **No field/type descriptions** in the JSON schemas, so the generated SDL
  stays type-for-type identical to the published docs examples (no invented
  docstrings).

---

## 3. How to reproduce

Requires Node 24 and the already-installed workspace dependencies (no install
step). Run everything from the worktree root.

**Verify the round trip (the main command):**

```bash
node examples/supergraph-showcase/apollo/verify.mjs
```

Exits 0 on pass; exits 1 with a diff-style report on failure (also fails if
`generated/` artifacts are stale relative to `schemas/`).

**Regenerate `generated/` after editing `schemas/`** (same pipeline
`verify.mjs` runs internally — it does not write artifacts itself):

```bash
node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "graphql";
import { composeServices } from "@theguild/federation-composition";
import { Converter } from "./converters/node/dist/converter.js";

const ROOT = "examples/supergraph-showcase/apollo";
const LINK = `extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable", "@external", "@provides", "@requires"])`;
const converter = new Converter();
const services = [];
for (const name of ["products", "inventory", "shipping", "reviews"]) {
  const jsonSchema = JSON.parse(readFileSync(`${ROOT}/schemas/${name}.json`, "utf8"));
  const result = await converter.convert({
    jsonSchema,
    options: { federationVersion: "V2", includeFederationDirectives: true, includeOperationalTypes: true, excludeTypes: [], excludeTypeSuffixes: [] },
  });
  if (!result.success) throw new Error(`convert failed: ${name} ${JSON.stringify(result.diagnostics)}`);
  writeFileSync(`${ROOT}/generated/${name}.graphql`, result.output);
  services.push({ name, typeDefs: parse(`${LINK}\n${result.output}`) });
}
const composed = composeServices(services);
if (composed.errors?.length) throw new Error(composed.errors.map((e) => e.message).join("\n"));
writeFileSync(`${ROOT}/generated/supergraph.graphql`, composed.supergraphSdl);
console.log("regenerated OK");
'
```

Note the converter options — they are passed explicitly so the silent default
type drops tracked in #495 cannot lose data. In particular
`includeOperationalTypes: true` (without which the converter silently drops
the `Query` type, see §5.2) and `excludeTypes: []` / `excludeTypeSuffixes: []`
(which clear the converter's default exclusion lists, see §5.2). Since this
iteration the simplest way to regenerate is
`node examples/supergraph-showcase/apollo/verify.mjs --write` — it runs the
same pipeline and only writes to `generated/`, and only when every check
passes; the inline snippet above is the manual equivalent.

---

## 4. What `verify.mjs` checks

1. **Conversion** — each `schemas/*.json` converts successfully with the Node
   converter (`Converter` from `converters/node/dist/converter.js`, imported
   by relative path because the workspace root's `node_modules` does not link
   workspace packages; `graphql` and `@theguild/federation-composition`
   resolve from the root `node_modules`).
2. **Parse** — every regenerated SDL parses with `graphql`'s `parse` (must
   not throw). Originals are parsed too.
3. **Semantic fidelity** (original vs regenerated, per subgraph — byte
   equality is *not* expected; ordering/docstrings may differ):
   - every original type present with the same kind;
   - every original field present with the same type and arguments;
   - type-level and field-level directive sets equal after normalization
     (argument order-insensitive, values verbatim);
   - every `@key` entity keeps its key specs — including
     `resolvable: false` on the reviews stub;
   - extra types/fields in the regenerated output are reported as INFO, not
     failures (the contract is original coverage).
4. **Artifact freshness** — fresh converter output must byte-match
   `generated/*.graphql`; fresh composition must byte-match
   `generated/supergraph.graphql` (stale artifacts fail with the first
   differing line). With `--write` the artifacts are refreshed from the fresh
   output instead — writes go to `generated/` only, and only when every check
   in this list has passed.
5. **Composition** — the regenerated subgraphs compose with
   `@theguild/federation-composition` (`composeServices` — the same tooling
   `scripts/validate-federation-composition.js` and
   `scripts/validate-composition-drift.js` use) with zero errors, plus
   supergraph spot-checks that federation semantics survived:
   `@join__type(graph: REVIEWS, key: "id", resolvable: false)`,
   `shippingEstimate … requires: "size weight"`, `InStockCount` and `Review`
   types present.
6. **Fidelity metrics & rescue assertions** — a summary of type coverage %,
   field coverage %, and enum / description / `@key` preservation counts
   (original vs regenerated, per subgraph and total), plus an explicit
   assertion that `products.Query` — a type the converter's defaults would
   silently drop (#495) — survives the round trip. See §7.

Runtime: a few seconds (4 conversions + 1 composition). No network and no
repo-wide scans; the only writes are the `generated/` refreshes under
`--write` — hermetic by design.

### 4.1 Latest result (2026-12-31, Node 24.18.0)

```
$ node examples/supergraph-showcase/apollo/verify.mjs
INFO  RESCUE products.Query survives the round trip (default-drop workaround: includeOperationalTypes: true + excludeTypes: [] / excludeTypeSuffixes: [] — #495)
FIDELITY SUMMARY (original vs regenerated; preserved/total):
  products  types 2/2 (100.0%)       fields 7/7 (100.0%)        enums 0/0    descriptions 0/0     @key 1/1
  inventory types 2/2 (100.0%)       fields 5/5 (100.0%)        enums 0/0    descriptions 0/0     @key 1/1
  shipping  types 1/1 (100.0%)       fields 4/4 (100.0%)        enums 0/0    descriptions 0/0     @key 1/1
  reviews   types 2/2 (100.0%)       fields 3/3 (100.0%)        enums 0/0    descriptions 0/0     @key 1/1
  TOTAL     types 7/7 (100.0%)       fields 19/19 (100.0%)      enums 0/0    descriptions 0/0     @key 4/4
PASS  4 subgraphs: 7 types, 19 fields, 4 @key spec(s) verified semantically (original vs regenerated).
PASS  regenerated SDL parses; artifacts byte-fresh; supergraph composed with @theguild/federation-composition (join/v0.3) + semantic spot-checks.
RESULT: OK
```

The failure path was also exercised: a tampered artifact produces
`FAIL … generated/products.graphql is STALE …` and exit 1; a schema change
that drops `@shareable` produces `FAIL … field 'Product.name' directives
differ` and exit 1 (after which `--write` refuses to touch `generated/`).
`--write` was verified to repair a tampered artifact back to a byte-identical
file (exit 0, `git status` clean).

### 4.2 Composition preamble (why verify.mjs adds `@link`)

The converter intentionally does **not** inject Federation directive
definitions into its output (Node/Rust parity; see the comment in
`converters/node/dist/converter.js` around `ensureFederationDirectives`).
`@theguild/federation-composition` 0.28.0 rejects bare output with
`Unknown directive "@shareable"`, so the standard Federation 2 `@link`
preamble (v2.3) is prepended at composition time — exactly what subgraph
server libraries (e.g. `@apollo/subgraph`'s `buildSubgraphSchema`) do when
building executable schemas. v2.3 is used because the pinned composer rejects
newer versions (§5.3) and matches the repo's existing join/v0.3 supergraph
baselines in `output/federation/supergraph/`.

---

## 5. Converter gaps / limitations found

These were discovered while building this showcase; none were worked around
silently — the example scope was adjusted or the behavior documented, as
required. Each item is tagged **[worked around]** (neutralized in this example
via explicit converter options or a pipeline choice — the converter itself is
not modified) or **[remaining]** (converter-side, tracked in #495 and not fixed
here). #495 is the converter-fidelity tracking issue filed from these three
decompositions.

1. **[worked around]** **`resolvable: false` is only expressible via the object
   form of `x-graphql-federation-keys`** (`[{ "fields": "id", "resolvable":
   false }]`, i.e. the plan doc's Pattern 3). The string form (`["id"]`) always
   emits a resolvable key. Works end-to-end: the reviews stub composes and the
   supergraph carries `@join__type(graph: REVIEWS, key: "id", resolvable:
   false)`. (Converter limitation; not one of #495's listed items.)
2. **[worked around]** **Operational + connection types are excluded by
   default, silently** (#495). With `includeOperationalTypes` unset (default
   `false`), `Query`/`Mutation`/`Subscription` definitions are silently dropped
   from the output. The repo's federation test fixtures
   (`converters/node/src/federation-examples.test.ts`) do not pass this option,
   yet the checked-in `output/federation/node/*.graphql` files contain
   `type Query` — they must predate the current default or were generated with
   the option set. Separately, even with `includeOperationalTypes: true`, the
   default `excludeTypes` (`["Query", "Mutation", "Subscription", "PageInfo"]`)
   still drops `PageInfo`, and the default `excludeTypeSuffixes` (`Filter`,
   `Sort`, `SortInput`, `FilterInput`, `Connection`, `Edge`, `Payload`, `Args`)
   drops any type whose name ends in one of those — unconditionally. This
   pipeline passes `includeOperationalTypes: true` (same as
   `examples/mesh-gateway/lib/artifacts.js` `DEFAULT_CONVERTER_OPTIONS`) plus
   `excludeTypes: []` and `excludeTypeSuffixes: []`, closing all three
   default-drop vectors; `verify.mjs` asserts `products.Query` survives the
   round trip. (No `*Connection`/`*Edge`/`PageInfo` types exist in these
   originals today — the §7 audit confirms full coverage — but the empty lists
   make full preservation robust to schema growth.)
3. **[worked around]** **Federation version mismatch with the repo's composer** (#495). The converter
   targets federation v2.15 (`FEDERATION_VERSION` in
   `converters/node/src/directive-filter.ts`), but
   `@theguild/federation-composition` 0.28.0 rejects `@link` versions above
   v2.7 (`Invalid version v2.15 for the federation feature`). Composing here
   uses v2.3. (Related: the converter's own `ensureFederationDirectives()`
   preamble declares `scalar FieldSet`, which the same composer rejects in
   favor of its internal `_FieldSet` spec definitions — "argument \"fields\"
   should have type \"_FieldSet!\" but found type \"FieldSet!\"" plus
   duplicate-directive errors. Hence `@link`, not `ensureFederationDirectives`.)
4. **[worked around]** **`x-graphql-schema-config` is inert** (#495) — no code in `converters/node/src`
   reads it. Schemas here omit it; options are passed to `Converter.convert`.
5. **[remaining — out of scope]** **Stale federation baselines** (#495). The repo's existing
   `output/federation/node/*.graphql` subgraph SDLs lack any Fed2 preamble, so
   re-running `scripts/validate-federation-composition.js` against them today
   would fail with `Unknown directive "@key"`; the checked-in supergraph
   baselines predate that tooling state. Flagging for the orchestrator.
6. **[remaining]** **`extend type` coupled to v1 `@extends`** (#495). SDL
   `extend type` blocks are only handled under v1 `@extends` semantics; plain
   federation-v2 `extend` is not modeled. Not exercised here — every subgraph
   re-declares entities Fed2-style (§2.1), so this gap does not bite.
7. **[remaining]** **Array-form `x-graphql-field-arguments` documented but
   unread** (#495). The meta-schema (`schema/x-graphql-extensions.schema.json`)
   documents an array form, but the Node converter only reads the object-form
   `x-graphql-arguments`. This example uses the object form throughout
   (`schemas/products.json` `Query.product` arguments), so it is unaffected.

## 6. Known gaps in the example itself

- **No Query root in the docs examples.** All four published subgraph examples
  are entity-only, but the composer requires a query root in at least one
  subgraph ("No queries found in any subgraph" otherwise). A minimal
  `type Query { product(id: ID!): Product products: [Product!]! }` was added
  to the **products** subgraph only — clearly marked in
  `original/products.graphql`'s header and in `schemas/products.json`'s
  description. The other three subgraphs remain entity-only (verified legal).
  The added `Query` survives the round trip only because the converter options
  disable the default operational-type drop (§5.2, #495); `verify.mjs` asserts
  it explicitly.
- **The inventory merge** (`name: String! @external` + `InStockCount`) combines
  two docs pages describing the same subgraph narrative; documented in §1.4.
- **Not exercised here** (mappings exist in the plan doc and converter, but
  the docs examples don't use them): `@override`, `@extends` (Fed 1),
  `@inaccessible`, `@tag`, `@interfaceObject`, `@authenticated`,
  `@requiresScopes`, `@policy`. (Fed 1 `@extends` / SDL `extend type` is coupled
  to v1 semantics in the converter — #495, §5.6 — so plain federation-v2
  `extend` is deliberately not used; every subgraph re-declares entities
  Fed2-style.)
- **Byte-level differences** between `original/` and `generated/` are expected
  and fine: type/field ordering follows the JSON Schema definition order;
  docstrings appear only where schemas carry descriptions (none here).

---

## 7. Round-trip fidelity

`verify.mjs` reports explicit fidelity metrics — type coverage %, field
coverage %, and enum / description / `@key` preservation counts, original vs
regenerated — and asserts that types the converter's defaults would silently
drop (#495) survive the round trip. This iteration deepened the decomposition
audit and made those checks explicit; the converter itself is untouched.

### 7.1 Coverage audit (schemas vs originals)

Before deepening the verifier, the example's JSON schemas were audited directly
against `original/*.graphql` (independent of the converter): every type and
field in each original is defined in the corresponding schema, with no
schema-only extras. The shipping subgraph — the smallest schema — was checked
specifically and covers all of `original/shipping.graphql` (`Product` with
`id`/`size`/`weight`/`shippingEstimate`). So the 100% coverage below reflects a
faithful decomposition, not a lenient check.

### 7.2 Metrics (this run)

| Subgraph    | Type coverage      | Field coverage       | Enums | Descriptions | @key |
| ----------- | ------------------ | -------------------- | ----- | ------------ | ---- |
| `products`  | 2/2 (100.0%)       | 7/7 (100.0%)         | 0/0   | 0/0          | 1/1  |
| `inventory` | 2/2 (100.0%)       | 5/5 (100.0%)         | 0/0   | 0/0          | 1/1  |
| `shipping`  | 1/1 (100.0%)       | 4/4 (100.0%)         | 0/0   | 0/0          | 1/1  |
| `reviews`   | 2/2 (100.0%)       | 3/3 (100.0%)         | 0/0   | 0/0          | 1/1  |
| **TOTAL**   | **7/7 (100.0%)**   | **19/19 (100.0%)**   | 0/0   | 0/0          | 4/4  |

Enums and descriptions are `0/0` because the docs examples define no enum types
and no GraphQL docstrings (their `#` comments are not part of the SDL type
system, and the schemas carry no type/field `description`s, by design — §2.1).
The counters exist so a future schema that adds them is measured, not silently
skipped. The `@key` count is 4 — one entity key declaration per subgraph.

### 7.3 Before / after

| Aspect                            | Before (PR #494, merged)                | After (this branch)                                          |
| --------------------------------- | --------------------------------------- | ------------------------------------------------------------- |
| Type coverage                     | 7/7 verified, not reported as %         | 7/7 (100.0%) — reported per subgraph + total                  |
| Field coverage                    | 19/19 verified, not reported as %       | 19/19 (100.0%) — reported per subgraph + total                |
| Enum / description preservation   | not measured                            | 0/0 — measured (counters ready for future enums/docstrings)   |
| `@key` preservation               | 4 (aggregate count)                     | 4/4 — reported per subgraph                                   |
| Rescue assertion (default drops)  | none                                    | explicit PASS: `products.Query` survives (#495)               |
| Default-drop workarounds          | `includeOperationalTypes: true` only    | + `excludeTypes: []`, `excludeTypeSuffixes: []` (§5.2)        |
| Artifact refresh                  | manual inline `node -e` pipeline (§3)   | `verify.mjs --write` (writes `generated/` only on success)    |

Coverage was already 100% before this iteration — the round trip was faithful.
What changed is the *verification depth* (coverage %, preservation counters, a
named rescue assertion) and the *robustness* of the converter options (the
silent default drops of #495 are now explicitly disabled rather than narrowly
avoided). No data was gained or lost: the same 7 types / 19 fields / 4 keys
compose into the same supergraph.

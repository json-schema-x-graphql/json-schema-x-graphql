# GitHub GraphQL Supergraph Showcase

Decomposing the **GitHub GraphQL API** (`api.github.com/graphql`) into a federated
supergraph: a representative core subset of the real monolithic schema is extracted
into per-domain SDL (`original/`), re-expressed as per-domain JSON Schemas with
`x-graphql` federation extensions (`schemas/`), regenerated to subgraph SDL with the
Node converter (`generated/`), and composed into a join/v0.3 supergraph with the
repo's composition tooling.

The decomposition mirrors how a GitHub supergraph would actually be federated:
**`Repository` is one entity resolved across all four domains** (`@key(fields: "id")`
in `repository`, extended with `@external` keys in `issues`, `pull-requests`, and
`user-org`), while **`User`/`Organization` are identity entities** (`@key(fields: "login")`)
shared through the `Actor`/`RepositoryOwner` interfaces and entity extensions.

```
schemas/repository.json   --+
schemas/user-org.json     --+-- Converter (federation V2) --> generated/*.graphql
schemas/issues.json       --+                                      |
schemas/pull-requests.json--+                                      v
                       @theguild/federation-composition --> generated/supergraph.graphql
```

---

## Provenance

| | |
| --- | --- |
| Source | [`octokit/graphql-schema`](https://github.com/octokit/graphql-schema) — "GitHub's GraphQL Schema with validation. Automatically updated." (Octokit org, the official GitHub API client organization; MIT licensed) |
| File | [`schema.graphql`](https://github.com/octokit/graphql-schema/blob/35101cbbe5e9d8aaf38d8436a0d2db11c8e93c9e/schema.graphql) @ commit [`35101cb`](https://github.com/octokit/graphql-schema/commit/35101cbbe5e9d8aaf38d8436a0d2db11c8e93c9e) (2026-11-29) |
| Integrity | 1,519,559 bytes, sha256 `50f341397d0141b476032a7d33f932a20f51cb65bdd3524e0f5b775a9d5b2bc7` |
| Retrieved | 2026-12-31 via `raw.githubusercontent.com` |
| Generation chain | The mirror refreshes `schema.graphql`/`schema.json` by introspecting the live `api.github.com/graphql` endpoint (`npm run update`, tokenless — per the repo README), so field names/types are GitHub's real API surface, not hand-authored |
| Extraction | The full dump was downloaded to `/tmp` (never committed), the subset below was extracted mechanically (every selected type/field/argument validated against the parsed source AST; the extraction fails loudly on drift), and the dump was deleted after extraction |

Every `original/*.graphql` file carries this provenance as a header comment.
Field names, field types, enum values, and argument types are **verbatim from the
source**; nothing was invented. The only non-source content in `original/` is the
absence of federation annotations (those are decomposition design, see below) and
the omission of field-/argument-/enum-value-level descriptions (type-level
descriptions are kept verbatim).

## Scoping decisions

GitHub's GraphQL API is a **monolithic schema (~1,000+ types, ~10,000 fields)** —
not a federation supergraph — and full introspection requires a token. A faithful
"GitHub supergraph" therefore means: *a representative core subset, decomposed the
way a real federation would be*. This example picks **4 domains / 15 core types /
12 entities** that exercise the federation story end to end:

| Subgraph | Owns (entities) | Reaches into | Notable shapes |
| --- | --- | --- | --- |
| `repository` | `Repository`, `Ref` | `issues` (`Repository.issues`, `Repository.label`), `user-org` (`Repository.owner`) | interfaces `GitObject`, `RepositoryOwner`; `IssueConnection` |
| `user-org` | `User`, `Organization` | `repository` (`User.repositories`) | implements `Actor` + `RepositoryOwner`; `RepositoryConnection` |
| `issues` | `Issue`, `IssueComment`, `Label`, `Milestone` | `repository` (entity extension), `user-org` (`IssueComment.pinnedBy`) | `IssueCommentConnection`; `Actor` interface |
| `pull-requests` | `PullRequest`, `PullRequestReview`, `PullRequestReviewThread`, `Commit` | `repository` + `Ref` (entity extensions) | `Commit implements GitObject`; 4 enums |

**What was excluded, and why:**

- **The remaining ~98% of the schema** (Actions, ProjectsV2, Security, Sponsors,
  Enterprise, Telemetry, …): out of scope for a demo; the subset prioritizes the
  cross-domain entity graph over breadth.
- **`Node` interface + `Query.node`/`Query.nodes`**: every type implements `Node`
  in the real schema; carrying it across subgraphs would require re-declaring the
  interface in all four domains and `@external`-ing its fields in every entity
  extension. Excluded to keep the interface story to the two that matter
  (`Actor`, `RepositoryOwner`) plus `GitObject`.
- **Most connection fields**: `Repository.pullRequests`, `Repository.forks`,
  `User.issues`, `Issue.labels`, `Issue.timelineItems`, `PullRequest.commits`,
  `PullRequest.reviews`, `PullRequest.reviewThreads`, `IssueComment.reactions`, …
  Each would drag in another Connection/Edge pair plus more entity extensions.
  Three connection shapes are kept instead (see below) — enough to prove the
  converter can express Relay pagination.
- **`PullRequestCommit`, `GitActor`, `DiffSide`, `RepositoryPermission`, …**:
  only reachable through excluded fields (e.g. `PullRequestCommit` exists solely
  behind `PullRequest.commits`). `Commit` is kept directly (it is itself a
  `@key` entity and a `GitObject` implementer).
- **Field-level subsetting within kept types**: e.g. `User.email`,
  `Repository.primaryLanguage`/`licenseInfo`/`languages`, `Commit.author`
  (`GitActor`), `PullRequestReviewThread.resolvedBy`/`.comments`,
  `Milestone.closedIssueCount`. Argument subsetting: `Query.repository` drops
  `followRenames`; `Repository.issues` drops `filterBy`/`labels`/`orderBy`;
  `User.repositories` drops `affiliations`/`orderBy`/`visibility`/…;
  `Issue.comments` drops `orderBy`. Argument *names and types that are kept* are
  verbatim.
- **Synthetic subgraph entry points**: the real `Query` has no per-type root for
  issues/pull-requests (they are reached via `Repository.issues`,
  `Repository.pullRequests`, or `Query.node` — all excluded). The `issues` and
  `pull-requests` schemas therefore add **synthetic** roots
  (`issue(id: ID!): Issue`, `pullRequest(id: ID!): PullRequest`), clearly marked
  as synthetic in their JSON Schema descriptions and in `verify.mjs`. The
  `repository` and `user-org` roots (`repository`, `user`, `organization`,
  `repositoryOwner`) are real GitHub `Query` fields.

## Domain & entity design

Entity map (federation design — lives in `schemas/*.json`, **not** in the
source extraction):

| Entity | `@key` | Owned by | Extended in (via `extend type … @external`) |
| --- | --- | --- | --- |
| `Repository` | `id` | `repository` | `issues`, `pull-requests`, `user-org` |
| `Ref` | `id` | `repository` | `pull-requests` (`PullRequest.baseRef`/`headRef`) |
| `User` | `login` | `user-org` | `issues` (`IssueComment.pinnedBy`) |
| `Organization` | `login` | `user-org` | — |
| `Issue` | `id` | `issues` | `repository` (`IssueConnection.nodes`) |
| `IssueComment` | `id` | `issues` | — |
| `Label` | `id` | `issues` | `repository` (`Repository.label`) |
| `Milestone` | `id` | `issues` | — |
| `PullRequest` | `id` | `pull-requests` | — |
| `PullRequestReview` | `id` | `pull-requests` | — |
| `PullRequestReviewThread` | `id` | `pull-requests` | — |
| `Commit` | `id` | `pull-requests` | — |

Interfaces (declared identically in every subgraph that references or implements
them — the composer does not allow referencing types a subgraph has not declared):

| Interface | Fields (subset of real) | Declared in | Implemented by |
| --- | --- | --- | --- |
| `Actor` | `avatarUrl(size: Int): URI!`, `login: String!`, `url: URI!` | `user-org`, `issues`, `pull-requests` | `User`, `Organization` (`user-org`) |
| `RepositoryOwner` | `avatarUrl(size: Int): URI!`, `id: ID!`, `login: String!`, `url: URI!` | `repository`, `user-org` | `User`, `Organization` (`user-org`) |
| `GitObject` | `abbreviatedOid`, `commitResourcePath`, `commitUrl`, `id`, `oid: GitObjectID!`, `repository` (all real fields) | `repository` (`Ref.target`), `pull-requests` | `Commit` (`pull-requests`) |

Connection/pagination shapes (3 instantiations of the Relay pattern — see
[Known gaps](#known-gaps--converter-limitations) for what the converter can and
cannot do here):

| Shape | Fields (verbatim from source) | Used by | Declared in |
| --- | --- | --- | --- |
| `RepositoryConnection` / `RepositoryEdge` / `PageInfo` | `edges`, `nodes`, `pageInfo`, `totalCount`, `totalDiskUsage` / `cursor`, `node` / `endCursor`, `hasNextPage`, `hasPreviousPage`, `startCursor` | `User.repositories(...)` | `user-org` |
| `IssueConnection` / `IssueEdge` / `PageInfo` | same pattern | `Repository.issues(...)` | `repository` |
| `IssueCommentConnection` / `IssueCommentEdge` / `PageInfo` | same pattern | `Issue.comments(...)` | `issues` |

Enums (all values verbatim, source order): `IssueState`, `MilestoneState`,
`PullRequestState`, `PullRequestReviewDecision`, `PullRequestReviewState`,
`MergeableState`, `RepositoryVisibility`, `RepositoryPrivacy`.
Scalars: `URI`, `DateTime`, `GitObjectID` (declared per subgraph that uses them;
identical declarations compose cleanly).

## Mapping decisions

Federation directives map to `x-graphql` extensions exactly as specified in
[`docs/plans/FEDERATION_EXAMPLES_PLAN.md`](../../../docs/plans/FEDERATION_EXAMPLES_PLAN.md)
("Core Federation Directive Mappings"):

| Federation SDL | x-graphql extension | Where used |
| --- | --- | --- |
| `@key(fields: "id")` | `"x-graphql-federation-keys": ["id"]` | all 12 entities |
| `extend type X @key(...) { f @external }` | `"x-graphql-federation-extends": true` + `"x-graphql-federation-external": true` on the key field | all 7 entity extensions |
| `implements Actor & RepositoryOwner` | `"x-graphql-type-implements": ["Actor", "RepositoryOwner"]` | `User`, `Organization`, `Commit` |
| field arguments (`first: Int`, …) | `"x-graphql-arguments": { "first": { "x-graphql-type": "Int" } }` | connection/root fields (29 args) |
| custom scalars | `"x-graphql-scalar": "URI"` on a `type: "string"` definition | `URI`, `DateTime`, `GitObjectID` |
| enums | `"x-graphql-type-kind": "ENUM"` + `enum: [...]` | 8 enums |

Notes:

- **`@provides`/`@requires` are deliberately not used.** The converter supports
  them (`x-graphql-federation-provides`/`-requires`), but GitHub's monolithic
  schema has no entity-provides semantics to annotate — there is no field in this
  subset where one subgraph genuinely resolves another's sub-selection. Annotating
  anyway would be theater; the honest cross-domain mechanism here is
  `@key`/`@extends`/`@external`, which is what the demo exercises.
- **Argument extension spelling**: the converter reads the object/map form
  `x-graphql-arguments` (this is also what the repo's own
  `examples/federation/json-schemas/apollo-classic/*.json` use). The meta-schema
  `schema/x-graphql-extensions.schema.json` currently documents the *array* form
  `x-graphql-field-arguments`, which the Node converter does **not** read — a
  known vocabulary divergence (see Known gaps).
- **`x-graphql-schema-config`** is included (`federationVersion: "V2"`) for
  consistency with the repo's examples; note the Node converter does not read it —
  converter *options* (passed to `Converter.convert`) drive the output.

## Reproduce & verify

From the worktree root (Node 24; dependencies already installed — no install step,
no network, runs in well under a second):

```bash
node examples/supergraph-showcase/github/verify.mjs          # verify only (read-only)
node examples/supergraph-showcase/github/verify.mjs --write  # verify + regenerate generated/
```

`verify.mjs` is hermetic: it converts each `schemas/*.json` with the Node
converter (`@json-schema-x-graphql/core`, falling back to the built
`converters/node/dist/converter.js` when the workspace package is not linked),
parses each regenerated SDL with `graphql.parse` (must not throw), composes the
supergraph with **`@theguild/federation-composition`** — the same composition
tooling as `scripts/validate-composition-drift.js` — and asserts:

- **Check A — schema → SDL round trip**: every `definitions.*` reappears with the
  same kind; every property reappears as a field with the same type string
  (declared `x-graphql-field-type` or inferred from the JSON type) and the same
  argument name→type map; `@key` field sets, `@external` fields, `implements`
  lists, enum value lists, and scalar declarations all match;
  `x-graphql-federation-extends` definitions reappear as `extend type`.
- **Check B — source fidelity**: every type/field/argument/enum value in
  `original/<domain>.graphql` is present in the regenerated SDL with an identical
  type string (parsed-set comparison, not byte equality — description formatting
  may differ).
- **Check C — supergraph semantics**: composition succeeds with zero errors;
  every entity carries `@join__type(graph: …, key: "…")` in each subgraph that
  declares or extends it; the documented cross-domain entity graph holds
  (`Repository` keyed in all four domains, `User` in `user-org`+`issues`, …);
  interfaces keep their declaring graphs and `join__implements`
  (`User implements Actor & RepositoryOwner`, `Commit implements GitObject`);
  `join__Graph` carries exactly the four subgraphs; all six subgraph root fields
  survive in the supergraph `Query`.

Exit 0 = pass, exit 1 = diff-style failure report grouped by check.

Converter options used (mirrors `examples/mesh-gateway/lib/artifacts.js`
`DEFAULT_CONVERTER_OPTIONS`, plus one necessary override):

```js
{
  includeDescriptions: true, preserveFieldOrder: true, validate: false,
  inferIds: false, federationVersion: "V2", includeFederationDirectives: true,
  namingConvention: "GRAPHQL_IDIOMATIC", outputFormat: "SDL",
  excludeTypes: [], includeOperationalTypes: true,
  excludeTypeSuffixes: [], // required: default suffix filter drops *Connection/*Edge
}
```

## Results

`node examples/supergraph-showcase/github/verify.mjs` (2026-12-31, Node 24.18,
`@json-schema-x-graphql/core` 2.2.1, `@theguild/federation-composition` 0.28.0,
`graphql` 17.1.0):

```
✓ GitHub supergraph showcase verification passed
  domains:        repository, user-org, issues, pull-requests
  checks:         A schema->SDL round trip | B source subset fidelity | C supergraph semantics
  supergraph:     13441 bytes, 0 composition errors
```

- 58 JSON Schema definitions across 4 schemas → 4 subgraph SDLs
  (206 fields, 29 arguments, 7 entity extensions).
- Composed supergraph: 12 entities keyed across subgraphs, 3 interfaces with
  implementations preserved, 8 enums, 3 scalars, 3 connection shapes, unified
  `Query` with all six root fields.
- Round trip is semantic, not byte-identical: the converter re-renders
  descriptions (inline vs. block strings) and orders fields per the JSON Schema
  property order; `verify.mjs` compares parsed type/field/argument sets and
  directive semantics instead.

## Known gaps & converter limitations

1. **Connections/pagination have no dedicated vocabulary.** The x-graphql
   extension set has no `@connection`-style directive or pagination vocabulary.
   Relay shapes are expressible only as *plain object types*
   (`IssueConnection`/`IssueEdge`/`PageInfo`), which works — but two caveats:
   (a) the converter's default `excludeTypeSuffixes` silently drops
   `*Connection`/`*Edge`/`*Payload` types, so `excludeTypeSuffixes: []` is
   required; (b) identical Connection/PageInfo declarations must be repeated in
   every subgraph that uses them (verified to compose cleanly — the composer
   merges identical non-entity types). GitHub's real connection argument lists
   are long; this subset keeps only the canonical cursor args.
2. **`extend type` is coupled to the Federation v1 `@extends` directive.**
   `x-graphql-federation-extends: true` emits both `extend type X` **and**
   `@extends` (see `converters/node/src/normalization/directives.ts`). Pure
   v2-style `extend type X @key(...)` without `@extends` is not expressible
   today. `@theguild/federation-composition` accepts `@extends` and composes to
   join/v0.3 (verified here), so the demo is unaffected — but a converter change
   decoupling the two would be cleaner.
3. **Argument vocabulary divergence (meta-schema vs. converter).** The meta-schema
   defines `x-graphql-field-arguments` (array form); the Node converter reads
   `x-graphql-arguments` (object form, per `formatArgs` in
   `converters/node/src/converter.ts`). The repo's own examples use the latter.
   Relevant to the `meta-schema-dialect` workstream.
4. **Argument descriptions are dropped** by the converter (`formatArgs` emits
   name/type/default only), so `original/` omits them for consistency with what
   the pipeline can reproduce.
5. **Cross-subgraph type references require local declaration.** A subgraph
   cannot reference a type it has not declared or extended (the composer reports
   `Unknown type X`). This is federation-correct, but it means interfaces
   (`Actor`, `GitObject`, `RepositoryOwner`) and referenced entities must be
   re-declared/re-extended per domain — the `extend type … { key @external }`
   pattern, verified to compose with external-only extensions.
6. **Synthetic query roots** for `issues`/`pull-requests` (see Scoping) — the
   only non-source content in the pipeline, marked as such in the schemas and
   checked by `verify.mjs`.
7. **Node engine only.** This example verifies the Node converter. Rust-engine
   byte-parity is a repo-wide contract but was not exercised here (no cargo
   builds in this environment).

## File inventory

```
examples/supergraph-showcase/github/
├── original/                  # extracted source SDL subset (provenance headers)
│   ├── repository.graphql
│   ├── user-org.graphql
│   ├── issues.graphql
│   └── pull-requests.graphql
├── schemas/                   # JSON Schema + x-graphql federation extensions
│   ├── repository.json
│   ├── user-org.json
│   ├── issues.json
│   └── pull-requests.json
├── generated/                 # regenerated subgraph SDL + composed supergraph
│   ├── repository.graphql
│   ├── user-org.graphql
│   ├── issues.graphql
│   ├── pull-requests.graphql
│   └── supergraph.graphql     # join/v0.3, composed by @theguild/federation-composition
├── verify.mjs                 # hermetic round-trip test (exit 0/1)
└── README.md                  # this file
```
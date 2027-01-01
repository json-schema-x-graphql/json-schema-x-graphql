# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.45.0] - 2027-01-01

### 🚀 Features
- *(mesh-gateway)* Precompile JSON Schema catalog to deterministic GraphQL SDL artifacts (#173)
- *(frontend)* Rebuild editor UI on the Figtree design system
- *(federation)* Target Federation v2.15, align injected SDL, emit @tag from both tag keys (#482)
- *(mesh-gateway)* Declarative x-rest-binding extraction and REST orchestration engine (#174) (#478)
- *(examples)* Supergraph showcase — Apollo/WunderGraph/GitHub round-trip demos (#494)
- *(examples)* Deepen supergraph showcase — enforced round-trip fidelity + metrics (#499)

### 🐛 Bug Fixes
- *(release)* Dispatch the release pipeline and let tags carry release commits
- *(release)* Retry release-tooling installs on flaky CDN downloads
- *(security)* Raise advisory floors to restore the audit gate
- *(dashboard)* Make the dashboard build again and gate it in CI
- *(converter)* Resolve field argument types the same way in both engines
- *(security)* Clear the remaining dependency advisories
- *(security)* Raise protobufjs floor and update serde crates past advisories
- *(ci)* Clear dependency advisories and Rust beta clippy failures
- *(release)* Only claim registry availability when verified
- *(security)* Clear the last semver advisory in the legacy editor copy
- *(frontend)* Make browser builds runnable with Node-only converter deps
- *(website)* Generate the pagefind search index during docs build
- *(composer)* Hydrate saved schemas synchronously (stops reload duplication) (#483)
- *(composer)* Tolerate BOM/whitespace in schema content, actionable parse errors (#484)
- *(composer)* Let invalid active schema still generate the rest (#487)
- *(composer)* Make Statistics panel span the column and scroll (#488)
- *(deps)* Raise audit floors for new glob/ws/minimatch/js-yaml advisories (#491)
- *(release)* Install the full workspace in the validate job (#497)
- *(editor)* Self-heal stale converter chunk loads after a deploy (#498)

### 📚 Documentation
- *(website)* Refresh stale version headers to 2.11.0
- Add generic SECURITY.md policy
- *(plans)* Index ontologically scoped feature worktrees and plans
- *(dashboard)* Update stale next version comment in pnpm-workspace.yaml [skip release]
- *(plan)* Gateway-precompile feature implementation plan
- Add release/git deployment options and mise to quickstart
- Align website content with release v2.9.0 (#481)
- *(research)* Federation ecosystem and governance findings (Dec 2026) (#480)
- *(adr)* Refresh the ADR set — audit 0001–0010, add 0011–0024 (#493)

### 🧪 Testing
- *(subgraph-composer)* Mock ESM-only @xyflow/react in voyager integration test

### 📦 Dependencies
- *(deps)* Bump the graphql-editor-npm-dependencies group across 1 directory with 6 updates
- *(deps)* Bump the graphql-editor-npm-dependencies group across 1 directory with 6 updates
- *(deps)* Bump the graphql-editor-npm-dependencies group across 1 directory with 6 updates
- *(deps)* Bump the workspace-npm-dependencies group across 1 directory with 39 updates
- *(deps)* Reconcile lockfile with main's protobufjs security override
- *(deps)* Bump the cargo-dependencies group across 1 directory with 3 updates
- *(deps)* Bump the mockforge-npm-dependencies group across 1 directory with 12 updates
- *(deps)* Bump the github-actions-dependencies group across 1 directory with 7 updates
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 27 updates
- *(deps)* Bump the cargo-dependencies group with 2 updates
- *(deps)* Bump the github-actions-dependencies group across 1 directory with 7 updates
- *(deps)* Bump the graphql-editor-npm-dependencies group across 1 directory with 5 updates
- *(deps)* Bump the mockforge-npm-dependencies group across 1 directory with 13 updates
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 34 updates
- *(deps)* Align override floors with latest axios/tar patches and pin declared vite
- *(deps)* Bump the github-actions-dependencies group with 2 updates
- *(deps)* Bump the graphql-editor-npm-dependencies group
- *(deps)* Raise audit floors to patched versions in all workspaces (#489)
- *(deps)* Bump js-yaml from 4.3.2 to 5.6.2 in /frontend/dashboard (#490)

### ⚙️ Miscellaneous Tasks
- Make the dprint prek hook functional (json plugin + includes) (#492)

### Ci
- Minimize workflow capacity to essential checks and add caching (#479)

## [2.3.0] - 2026-11-30

### 🚀 Features
- *(mockforge)* Benchmarking gauntlet + ADR for upstream MockForge evaluation (#286)
- *(release)* Cut a minor release on every merge to main via mise + gitleaks + git-cliff

### 🐛 Bug Fixes
- *(security)* Patch braces to bound AST depth and detect parent cycles (#283)
- *(security)* Bump shell-quote floor and add handlebars override (#285)
- *(security)* Remediate critical and high security findings and rollup package updates (#295)
- *(node)* Wire validate/failOnWarning and populate conversion diagnostics (#344)
- *(rust)* Validate ConversionOptions contract at conversion entry points (#343)
- *(rust)* Preserve error source chains in ConversionError (#342)
- *(security)* Clear minimatch, glob and graphql-scalars advisories (#347)
- *(node)* Make directive filtering string-aware so @ inside strings is preserved (#358)
- *(rust)* Make directive filtering string-aware so @ inside strings is preserved (#346)
- *(rust)* Propagate dangling internal $ref resolution errors instead of swallowing them (#341)
- *(rust)* Reference the root type with the `#` pointer in SDL to JSON Schema
- *(scripts)* Restore the missing helper modules of the validation scripts
- *(rust)* Close the skill-suite review backlog in converters/rust
- *(node)* Close the skill-suite review backlog in converters/node
- *(converter)* Escape GraphQL string descriptions correctly in both engines
- *(converter)* Keep long block descriptions on one line (Rust/Node parity)

### 🚜 Refactor
- *(node)* Escape block strings through graphql-js's printer

### 📦 Dependencies
- *(deps-dev)* Bump the npm_and_yarn group across 3 directories with 1 update (#298)
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 6 updates (#296)
- *(deps-dev)* Bump workspace-npm-dependencies and resolve qs advisory (#297)
- *(deps)* Bump the github-actions-dependencies group across 1 directory with 5 updates (#355)
- *(deps)* Update simd-json requirement (#350)
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 25 updates (#363)
- *(deps)* Bump the workspace-npm-dependencies group with 20 updates (#366)
- *(deps-dev)* Bump the npm_and_yarn group across 3 directories with 1 update (#367)
- *(deps)* Bump next from 16.4.3 to 16.4.5
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 25 updates
- *(deps)* Bump the github-actions-dependencies group with 2 updates
- *(deps-dev)* Bump vite from 6.4.3 to 6.4.5
- *(deps)* Bump the cargo-dependencies group across 1 directory with 4 updates
- *(deps)* Bump next and fast-xml-parser past published advisories
- *(deps)* Bump next to 16.4.6
- *(deps)* Bump the github-actions-dependencies group with 3 updates
- *(deps)* Bump ajv in /frontend/dashboard/tools/graphql-editor
- *(deps)* Bump ajv
- *(deps)* Bump the dashboard-npm-dependencies group
- *(deps)* Bump clap
- *(deps)* Bump the mockforge-npm-dependencies group
- *(deps)* Bump @graphql-tools/utils
- *(deps)* Bump @graphql-tools/utils

### ⚙️ Miscellaneous Tasks
- Release main (#284)
- *(skill-suites)* Add review findings and cross-converter ports (#299)
- *(rust)* Sync Cargo.lock with simd-json 0.19 from #350 (#365)
- Sync the tracked build and test artifacts
- *(mockforge)* Sync the lockfile overrides block with the new dompurify floor
- *(security)* Document the block-string sanitizer for CodeQL
- *(security)* Place the CodeQL suppression markers adjacent to the sanitizer

### 🛡️ Security
- Regenerate the vendored graphql-editor lockfiles and add Dependabot coverage

### Ci
- *(dependabot)* Ignore plugin-react majors on Vite 6; manage cargo from workspace root (#364)
- Resolve package upgrades and fix CI checks
- Compare SDL to JSON Schema parity by the reconstructed GraphQL model
- Ignore TypeScript major updates until the TS 7 migration lands

### Deps
- Raise security override floors to clear the remaining dev-tree advisories
- Scope the mermaid override so subgraph-composer gets the version it declares
- *(mockforge)* Add the missing dompurify floor
- *(mockforge)* Regenerate the lockfile so the dompurify floor applies
- *(graphql-editor)* Cover the vulnerable vite 8.x range in all three copies

## [2.2.0] - 2026-10-07

### 🐛 Bug Fixes
- *(security)* Avoid polynomial regex in directive-filter trailing whitespace strip
- *(release-please)* Correct changelog-path for sub-package manifests
- *(ci)* Resolve PR #277 build failures (vite plugin-react, nextra zod)
- *(release-please)* Avoid duplicate v1.0.0 tag collision across packages

### 📚 Documentation
- *(readme)* Use dynamic GitHub release badge instead of static version

### 📦 Dependencies
- *(deps)* Bump the workspace-npm-dependencies group across 1 directory with 5 updates

### ⚙️ Miscellaneous Tasks
- Release main

### Ci
- *(release-please)* Mint short-lived GitHub App token instead of static PAT

## [1.0.0] - 2026-10-05

### 🚀 Features
- *(schema)* Add x-graphql-field-vocabulary and fix query argument SDL formatting (#232, #235)
- *(tooling)* Implement changelog, dprint, D2 export, and sync codegen types (#11, #210, #211, #212)

### 🐛 Bug Fixes
- *(converter)* Resolve nullability unions, array wrapping, root naming, and self-references (#245, #234, #233, #231, #236, #237)
- *(converter)* Close Node/Rust parity gaps found in review
- *(converter)* Resolve lenient root pointers to the root type (parity with Rust)
- *(converter)* Emit root-level x-graphql-enums registry definitions
- *(examples)* Repair invalid identifiers in legacy reference SDL
- *(converter)* Verbatim explicit names; shared scalar logic between engines
- *(ci)* Resolve beta clippy needless_bool and prettier format gate
- *(security)* Expand dependency audit coverage
- *(generator)* Resolve CI schema paths
- *(ci)* Align composer Vite plugin and vendor audits

### 📦 Dependencies
- *(deps)* Update workspace overrides and remediate 34 security audit vulnerabilities
- *(deps)* Complete nested workspace security remediation
- *(deps)* Override http-cache-semantics to clear GHSA-ch52-4w7c-c8xp
- *(deps)* Sync nested workspace security floors; clear 86 advisories
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 2 updates
- *(deps)* Update GitHub Actions dependencies
- *(deps)* Update workspace npm dependencies
- *(deps)* Bump next from 16.3.2 to 16.3.6
- *(deps)* Refresh pnpm lockfiles to clear resolvable Dependabot advisories
- *(deps)* Drop unused ajv-cli/json-schema-to-graphql-types dev deps

### ⚙️ Miscellaneous Tasks
- *(tooling)* Fix changelog generation and document vocabulary extension
- *(tooling)* Scope dprint to maintained SDL and drop orphaned mirror
- Release main

## [2.0.2] - 2026-09-28

### 🚀 Features
- *(gateway)* Implement federated REST emulation & stitching gateway
- *(gateway)* Add production-grade GraphQL Mesh in-memory gateway comparison
- *(ci)* Add comprehensive GitHub Actions publishing workflow
- *(federation)* Implement @policy directive and organic composition drift validator
- *(telemetry)* Instrument tests and library methods with OpenTelemetry
- Add unified support for ESLint, Oxlint, Prettier, and Oxfmt
- *(frontend)* Add federation ER diagram visualization to subgraph-composer
- *(frontend)* Add graphql-voyager visualization to subgraph-composer
- *(visual-editor)* Add field-level bezier linkages and federation orchestration edges
- *(editor)* Remove redundant individual subgraph text box
- *(editor)* Hide voyager preview and show visualize tab only after generation
- *(editor)* Implement custom panels, visual Mermaid rendering, CodeMirror integration, and remove react-split-pane
- Implement deprecation shim and migration script for nested federation object
- Implement visual editor design guide exclusions
- Incorporate mockforge and schema-sync scripts from petrified-forest
- Apply next.js caching optimization and webhook signatures
- Apply next.js caching optimization and webhook signatures
- Redesign subgraph-composer ER diagram with premium dark mode and glassmorphism
- *(ui)* Display @key and @provides as explicit PK and FK linkages in ER visualizers
- Consolidate issues, add Standard Schema & Codegen interop, SIMD optimizations
- *(subgraph-composer)* Update UI and editor dependencies
- *(release)* Update release workflow and CLI package config for multi-package publishing
- *(node)* Port P0 + P1 features from TTSE-petrified-forest
- Transplant P1 analysis features from TTSE-petrified-forest
- Transplant P1 field mapping system from TTSE-petrified-forest
- Transplant P2 schema to DDL pipeline from TTSE-petrified-forest
- Add Mermaid ER diagram generation from relational schema
- Transplant P0 features from TTSE-petrified-forest
- Add --directive-filter CLI option and document new features (#200)

### 🐛 Bug Fixes
- *(ci)* Add pnpm-lock.yaml and run install from root in workflows
- Resolve all CI failures across 4 categories
- *(pr-review)* Address copilot feedback with dynamic template routing and esm dynamic imports
- *(ci)* Address Copilot review feedback for release workflow
- *(ci)* Fix rust formatting errors and resolve axios vulnerability
- Resolve CodeQL insecure randomness and format node package files
- Resolve otel browser crashes, fix react 18/19 test mismatch, and lint errors
- *(SubgraphEditor)* Validate SDL not JSON, fix Statistics scroll overflow
- *(otel+security)* Add Resource to spans, crypto.getRandomValues, trace compose(), fix dead code & CSS
- *(pr-review)* Useless guard, unused vars, schemaDiff .then() on Set crash, landing page typo
- *(converter)* Circular reference protection and enhanced $ref resolution
- *(frontend)* Address ER diagram review feedback
- Resolve oxfmt/prettier formatting conflict
- *(ci)* Resolve CI failures from linter and missing script path
- Security audit — Dependabot/CodeQL findings, dead code, error handling
- Regex escapes, unused vars, monaco tokenizer & security upgrades
- Resolve all moderate+ audit vulnerabilities
- CodeQL escapes, remove tracked coverage, audit fixes
- CodeQL identity-replacement in esc(), remove spurious allowBuilds
- Restore allowBuilds with proper boolean values, add esbuild/wasm-pack
- Disable wasm-pack build script (broken postinstall 404)
- Batch uncommitted security fixes and editor build updates
- Harden VoyagerPanel SDL prep, api-server body limit, remove debug logs
- Resolve PR #108 CI failures and CodeQL alerts
- *(editor)* GitHub Pages base path, dev script, and ER diagram polish
- *(editor)* Eliminate Maximum update depth exceeded infinite render loops
- *(editor)* Resolve layout clipping and statistics scrollbar bug
- *(deploy)* Update editor base url and docs link for subpath deployment
- *(ci)* Pin release-please-action to tag v4 to resolve resolution error
- *(#93,#94)* Add x-graphql-federation-extends support and CI tests for federation examples
- *(ci)* Resolve package audit vulnerabilities and format federation examples tests
- *(ci)* Upgrade OpenTelemetry dependencies to v2.8.0 to resolve build compilation error
- *(ci)* Bypass wasm-opt 404 download errors and stabilize workspace build scripts
- *(ci)* Align lockfile and resolve security warnings by replacing execSync with execFileSync in tests
- *(converters)* Resolve roundtrip validation drift and fix CodeQL path vulnerability alert
- *(ui)* Resolve dark mode bugs and build three-tab layout for responsive mobile views
- *(ui)* Auto-select first schema to remove unneeded empty state panel
- Remove unused imports flagged by code-quality bot
- Remove codegen export from core package to fix browser build
- *(deps)* Align opentelemetry, export generateTypeScript from core, add cli node types, override auto-bind v4
- *(subgraph-composer)* Align react-dom version to v18 to prevent test crashes
- *(build)* Align vite 6 + plugin-react 5 and externalize codegen packages
- *(ci)* Resolve prettier formatting and clippy deprecation warnings
- *(ci)* Resolve validation benchmark clippy deprecation and improvements test linter rule error
- *(node)* Do not auto-inject federation directive definitions
- *(ci)* Centralize workspace overrides to pnpm-workspace.yaml, remediate remaining vulnerabilities, and fix release-please workflow
- *(ci)* Upgrade packageManager to stable pnpm v11.14.0 to resolve setup-pnpm broken release error
- *(security)* Upgrade transitive crate h2 to v0.4.18 to patch RUSTSEC-2026-0258
- *(deps)* Bump react to v19.2.8 in subgraph-composer to resolve version mismatch with react-dom
- *(deps)* Revert @vitejs/plugin-react to ^5.2.0 to resolve Vite build error in CI
- *(deps)* Revert website Next/Nextra/React-DOM versions to main branch state to avoid Nextra incompatibility
- *(security)* Remediate audited dependency versions
- *(ci)* Match only *.mjs files in release notes and asset upload for node bundles

### 📚 Documentation
- *(adr)* Add ADR 0013 — federation extension format recommendation
- *(adr)* Add ADR 0013 — federation extension format recommendation
- Add ADRs for federation visualization, authorization, and caching
- Create dvga secured guide and examples
- Update READMEs with Phase 1-4 features

### ⚡ Performance
- *(ci)* Enable pnpm caching in validation workflow

### 🚜 Refactor
- Extract CLI & validators into @json-schema-x-graphql/cli package
- Audit and harden viaduct/codegen/standard-schema integration

### 🎨 Styling
- *(converters/node)* Run prettier on all 19 ts files to fix format:check
- Apply prettier formatting to sources and tests

### 🧪 Testing
- Cherry-pick testing utilities for schema validation scripts from petrified-forest
- Mock vanilla-jsoneditor in JSDOM tests and fix TS deprecation warning

### 📦 Dependencies
- *(deps-dev)* Bump @babel/core
- *(deps-dev)* Bump the npm_and_yarn group across 3 directories with 1 update
- *(deps)* Bump the npm_and_yarn group across 1 directory with 4 updates
- *(deps)* Bump mermaid
- *(deps)* Bump json-2-csv
- *(deps)* Bump openssl in the cargo group across 1 directory
- *(deps-dev)* Bump glob from 7.2.3 to 13.0.6
- *(deps-dev)* Bump @faker-js/faker in /frontend/dashboard
- *(deps)* Update simd-json requirement in /converters/rust
- *(deps)* Update getrandom requirement in /converters/rust
- *(deps)* Update opentelemetry_sdk requirement in /converters/rust
- *(deps)* Bump actions/cache from 4.2.4 to 5.0.5
- *(deps)* Update dtolnay/rust-toolchain requirement to 67ef31d5b988238dd797d409d6f9574278e20537
- *(deps)* Bump codecov/codecov-action
- *(deps)* Bump actions/dependency-review-action from 4.9.0 to 5.0.0
- *(deps)* Bump googleapis/release-please-action from 4 to 5
- *(deps)* Upgrade opentelemetry to 0.32 and fix deprecation errors
- *(deps)* Consolidate and upgrade package dependencies across workspace
- *(deps)* Bump the github-actions-dependencies group with 11 updates
- *(deps)* Bump the cargo-dependencies group
- *(deps)* Bump the workspace-npm-dependencies group with 32 updates
- *(deps)* Bump the dashboard-npm-dependencies group
- *(deps)* Bump the github-actions-dependencies group with 5 updates
- *(deps)* Bump mermaid
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 33 updates
- *(deps)* Bump the workspace-npm-dependencies group across 1 directory with 29 updates
- *(deps)* Update simd-json requirement
- *(deps)* Bump the dashboard-npm-dependencies group
- *(deps)* Bump @faker-js/faker
- *(deps)* Bump the github-actions-dependencies group across 1 directory with 6 updates
- *(deps)* Bump csv-parse
- *(deps)* Bump the github-actions-dependencies group across 1 directory with 11 updates
- *(deps)* Bump the cargo-dependencies group
- *(deps)* Bump the dashboard-npm-dependencies group across 1 directory with 33 updates
- *(deps)* Bump the workspace-npm-dependencies group across 1 directory with 39 updates

### ⚙️ Miscellaneous Tasks
- Add build artifacts and cache to .gitignore
- Expand .gitignore to prevent large binaries and archives
- *(schema-authoring)* Use central build-wasm.sh script via npm script
- Resolve security vulnerabilities in Next.js and Rust dependencies
- *(dependabot)* Configure dependabot for pnpm & remove vestigial package-lock files
- Address PR review feedback for drift script and none id strategy description
- Run prettier on node converter files to resolve formatting warnings
- Update pnpm-lock.yaml to sync dependency specifiers for oxlint and oxfmt
- Run prettier and oxfmt formatting across all workspace files
- Lint cleanup, remove dead code, add voyager docs
- Reduce oxlint warnings from 59 to 38
- Format pnpm-lock.yaml
- Rename example files and address review
- Fix formatting
- Patch gray-matter to support js-yaml v4 and pass audit
- Isolate benchmarking logic to fix inaccurate execution time metrics
- *(scripts)* Remove unused execFileSync import
- Fix Rust/Node formatting and add prek pre-commit hooks
- Remove unused gray-matter patch and regenerate pnpm lockfile using v11
- Align nextra/next versions and add grouped dependabot updates
- *(pnpm)* Migrate overrides from package.json to pnpm-workspace.yaml for pnpm v11 compatibility
- *(pnpm)* Add unrs-resolver allowBuilds and regenerate lockfile with pnpm v11
- *(pnpm)* Update packageManager to pnpm@11.13.0 to match local self-updated version
- *(pnpm)* Update lockfile to apply auto-bind 4.0.0 override correctly
- Remove legacy project name reference from file comment
- Remove legacy project name references from Rust docs
- Remove legacy project name references from Rust docs
- Eliminate remaining unused variables and catch blocks to stabilize CI
- Harden pre-commit workflow with mise, prek, dprint, and x-graphql validation

### Ci
- Use cargo-deny binary directly in security audit workflow
- Run cargo-deny inside converters/rust to avoid version-specific CLI option differences
- *(release-please)* Tolerate org policy blocking GITHUB_TOKEN PR creation (#250)
- *(release)* Harden SBOM pipeline and add WASM + SLSA attestation (#254)
- *(release)* Fix action SHAs (upload-artifact, download-artifact, attest-build-provenance, softprops/action-gh-release)
- *(release)* Anchor binary & SBOM output paths to the workspace root
- *(release)* Decouple GitHub Release from publish steps
- *(release)* Fix attest-build-provenance input name (subject-path singular)
- *(release)* Anchor Node SBOM output paths via ${GITHUB_WORKSPACE}
- *(release)* Use .mjs extension for Node ESM bundles
- *(release)* Bundle entire dist/ for Node ESM packages and rename .js->.mjs
- *(release)* Rewrite ESM bundle imports + rename .js.map
- *(release)* Include .xml SBOMs in sanity check count + per-file validation

### Security
- *(audit)* Achieve 0 vulnerabilities with precise workspace overrides
- *(audit)* Override ts-deepmerge to resolve prototype pollution vulnerability
- *(deps)* Remediate all 35 vulnerabilities and stabilize next.js 15 & 16 overrides

<!-- generated by git-cliff -->


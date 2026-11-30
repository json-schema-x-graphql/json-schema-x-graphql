# Quick Release Reference

Releases are cut by two workflows, with tool versions managed by **mise**
(`mise install`), secrets gated by **gitleaks**, and changelogs/versions by
**git-cliff**:

| Workflow                | Trigger                                        | Job                                                                                  |
| ----------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Cut Release**         | every push to `main` (merge)                   | secret-scan → compute next version → sync versions + CHANGELOG → push tag → dispatch |
| **Release and Publish** | dispatched by **Cut Release**, or a manual tag | validate → build (binaries, WASM, SBOMs) → publish npm + crates.io → GitHub Release  |

## The default flow: a new minor release on every merge

Nothing to remember — merge a PR to `main` and the release happens:

1. The PR merges to `main`.
2. **Cut Release** runs:
   - `gitleaks` scans the full git history (a leak blocks the release),
   - the next version is computed from the latest `v*` tag
     (**minor** bump by policy: `v2.2.0` → `v2.3.0`),
   - version files (`package.json`, `converters/{node,cli}/package.json`,
     `converters/rust/Cargo.toml`, `Cargo.lock`) are synced and
     `CHANGELOG.md` is regenerated with git-cliff,
   - a `chore(release): vX.Y.Z [skip ci]` commit is pushed to `main` when
     allowed; when branch protection blocks the branch push, the tag
     carries the release commit instead (tag pushes aren't subject to
     branch protection), so the synced versions + changelog always ship
     with the tag,
   - tag `vX.Y.Z` is pushed and **Release and Publish** is dispatched on
     the tag (a manually pushed tag triggers it directly via its
     tag-push event),
3. **Release and Publish** runs the full quality gate, builds and attests
   binaries/WASM/SBOMs, publishes `@json-schema-x-graphql/core` and
   `@json-schema-x-graphql/cli` to npm, publishes the
   `json-schema-x-graphql` crate to crates.io, and creates the GitHub
   Release with the git-cliff changelog.

All published artifacts share **one version**: the repo release version.

## Releasing a MAJOR version (documented workflow)

Majors are deliberate — they are **never** cut automatically.

1. Confirm `main` is green and the breaking changes you want to ship are
   already merged.
2. GitHub → **Actions** → **Cut Release** → **Run workflow** →
   bump: **`major`** → **Run workflow**.
3. That cuts `vX.0.0` through exactly the same gated pipeline as the
   automatic flow (gitleaks → git-cliff changelog → tag → publish).
4. Edit the GitHub Release body to add migration notes for breaking
   changes, and announce the major.

Equivalent manual path (from a clean clone):

```bash
git checkout main && git pull
# Replace 3.0.0 with your next major:
git tag -a v3.0.0 -m "Release v3.0.0"
git push origin v3.0.0   # triggers Release and Publish
```

When to cut a major: any change since the last major that a consumer can
depend on breaks — npm package APIs, the crate's public API, CLI flags, or
converter output contracts.

### Patch releases

Same dispatch, but bump: **`patch`** — use for hotfixes already merged to
`main` (e.g. after reverting a bad change).

## Skipping a release

Include **`[skip release]`** in the merge commit message to land a change
without cutting a release. (`[skip ci]` also works but skips _all_
workflows for that push.)

## Local release tooling (mise-managed)

```bash
mise install          # node, python, rust + gitleaks, git-cliff (pinned)

# Preview the changelog for the next release
mise exec git-cliff -- git-cliff --unreleased

# Scan for secrets (same rules as the release gate)
mise exec gitleaks -- gitleaks detect --source . --config .gitleaks.toml

# Verify all version files agree (used by CI before publishing)
node scripts/release/sync-version.mjs <version> --check
```

gitleaks also runs as a pre-commit hook (see `prek.toml`) on staged
changes.

## Required secrets (GitHub Settings → Actions)

- `NPM_TOKEN` — npm automation token, for `@json-schema-x-graphql/*`
- `CARGO_TOKEN` — crates.io API token, for the `json-schema-x-graphql` crate

Both publish jobs are `continue-on-error`: a missing token fails the
publish but still creates the GitHub Release with binaries.

## Monitoring a release

```bash
gh run watch            # or watch "Cut Release" / "Release and Publish" on GitHub
gh release list
npm view @json-schema-x-graphql/core versions | tail
curl -s https://crates.io/api/v1/crates/json-schema-x-graphql | jq .crate.max_version
```

## Troubleshooting

| Symptom                                        | Fix                                                                                                                                                                                                                               |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cut Release** failed at gitleaks             | Treat it as a real leak until proven otherwise: rotate the credential, purge/rewrite if needed, add a narrowly-scoped allowlist entry in `.gitleaks.toml` if it's a fixture false positive, then re-run the workflow.             |
| Tag was cut but **Release and Publish** failed | Re-run the failed workflow run (the tag guard makes re-runs safe). The `validate` job re-runs the full test suite — a red suite blocks releases by design.                                                                        |
| npm/crates.io publish failed                   | `NPM_TOKEN`/`CARGO_TOKEN` missing or expired. Fix the secret, then re-run.                                                                                                                                                        |
| Two merges landed at once                      | Each gets its own tag — the runs serialize via the `cut-release` concurrency group.                                                                                                                                               |
| Version files drifted from the tag             | Only possible when a tag points directly at a merge commit (e.g. the re-run path). The publish jobs sync versions from the tag regardless. Running `node scripts/release/sync-version.mjs <tag-version>` locally fixes the drift. |

## Rollback

You cannot unpublish npm/crates.io artifacts, but you _can_ stop the damage:

1. Revert the bad change on `main` (`git revert`, merge the revert PR —
   this cuts a new minor containing the revert).
2. For an urgent fix without waiting for the next merge, dispatch
   **Cut Release** with bump: `patch`.
3. Mark a bad GitHub Release as a prerelease/yank discussion in its notes;
   `cargo yank` and `npm deprecate` are available for the registries.

## Conventional commits cheat sheet

Commits feed the git-cliff changelog (`cliff.toml`):

```
feat: new feature          → changelog "Features"
fix: bug fix               → changelog "Bug Fixes"
feat!:/fix!: breaking      → changelog "breaking" marker
docs/chore/ci/refactor     → grouped, never released on their own
chore(release): vX.Y.Z     → excluded from the changelog
```

Version **bumps are policy-driven, not commit-driven**: every merge cuts a
minor; majors and patches are dispatched deliberately (see above).

## Full documentation

See `PUBLISHING.md` for the detailed publishing guide, and
`.github/workflows/cut-release.yml` + `.github/workflows/release.yml` for
the pipeline definitions.

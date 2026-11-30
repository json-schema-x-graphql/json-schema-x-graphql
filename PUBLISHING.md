# Publishing Guide

This document explains how to publish releases of json-schema-x-graphql to npm, crates.io, and GitHub.

## Table of Contents

- [Overview](#overview)
- [Prerequisites](#prerequisites)
- [Publishing Methods](#publishing-methods)
- [Manual Release Process](#manual-release-process)
- [Automated Release Process](#automated-release-process)
- [Commit Convention](#commit-convention)
- [Troubleshooting](#troubleshooting)

---

## Overview

This project uses a fully automated, tag-driven publishing pipeline:

1. **Cut Release** (`.github/workflows/cut-release.yml`)
   - Runs on **every push to `main`** (i.e. every merged PR)
   - Gates on a full-history **gitleaks** secret scan
   - Cuts the next **minor** version by policy (latest `v*` tag + minor bump)
   - Syncs version files and regenerates `CHANGELOG.md` with **git-cliff**
   - Pushes the `vX.Y.Z` tag (plus a `chore(release)` commit — to `main`
     when allowed, otherwise carried by the tag, since tag pushes aren't
     subject to branch protection) and dispatches the release pipeline
   - Dispatchable for deliberate **major**/**patch** releases

2. **Release and Publish** (`.github/workflows/release.yml`)
   - Triggered by **Cut Release**'s dispatch, or directly by a `v*` tag
     pushed manually (GITHUB_TOKEN tag pushes can't trigger workflows —
     GitHub's anti-recursion rule — so the workflow dispatches it)
   - Runs the full quality gate (fmt, clippy, tests, lint, typecheck)
   - Builds binaries, WASM bundles, and SBOMs; attests build provenance
   - Publishes to npm and crates.io simultaneously
   - Creates the GitHub Release with the git-cliff changelog

Tool versions for the pipeline (gitleaks, git-cliff, node, python, rust)
are pinned in `.mise.toml` and installed via mise in CI.

## Prerequisites

### GitHub Setup

1. **NPM Token** (`NPM_TOKEN`)
   - Create at: https://www.npmjs.com/settings/~/tokens
   - Permissions: `automation` (read/write)
   - Store in repository secrets

2. **Cargo Token** (`CARGO_TOKEN`)
   - Create at: https://crates.io/me
   - Go to: API Tokens → New Token
   - Store in repository secrets

3. **GitHub Token** (auto-provided as `GITHUB_TOKEN`)
   - Used for creating releases and managing PRs
   - No additional setup required

### Local Setup (if publishing manually)

```bash
# One-time: install the pinned toolchain (node, python, rust, gitleaks,
# git-cliff, ...) — see .mise.toml
mise install

# Set up npm authentication
npm login

# Set up Cargo authentication
cargo login
```

## Publishing Methods

### Method 1: Automatic (the default — nothing to do)

Every merge to `main` cuts a new **minor** release automatically:

```
PR merge → Cut Release (gitleaks gate → git-cliff changelog → tag)
        → dispatch → Release and Publish (validate → build → publish)
```

**What happens:**

1. ✅ gitleaks scans the full git history for leaked secrets
2. ✅ Next minor version computed from the latest `v*` tag
3. ✅ `package.json`, `converters/{node,cli}/package.json`,
   `converters/rust/Cargo.toml`, and `Cargo.lock` synced to the version
4. ✅ CHANGELOG.md regenerated with git-cliff
5. ✅ Tag `vX.Y.Z` pushed → the full publish pipeline runs

Use `[skip release]` in a merge commit to land a change without a release.

### Method 2: Deliberate major or patch release

Majors (and patch hotfixes) are dispatched by a human — they are never cut
automatically:

1. Go to: **Actions** → **Cut Release**
2. Click **Run workflow**
3. Select bump type:
   - `minor` — next feature release (same as the automatic path)
   - `patch` — hotfix release
   - `major` — breaking release (`vX.0.0`)
4. Click **Run workflow**

The rest of the pipeline (gate, changelog, tag, build, publish) is
identical to the automatic flow. Add migration notes to the GitHub
Release body for majors.

### Method 3: Arbitrary version / dry run

**Actions** → **Release and Publish** → **Run workflow** accepts:

- `version` — an explicit semver to release (e.g. `3.0.0`)
- `dry_run` — run every step but skip publishing and the GitHub Release

---

## Manual Release Process (Step-by-Step)

### Step 1: Prepare Commits

Ensure all commits follow conventional commits format (they feed the
changelog):

```
feat(converter): add support for union types
fix(wasm): correct field nullability handling
docs(spec): update federation guide
```

### Step 2: Merge to main

Merge the PR. **Cut Release** tags the release automatically. For a major,
dispatch **Cut Release** with bump `major` (see Method 2 above).

### Step 3: Monitor the release pipeline

Watch **Cut Release** and then **Release and Publish** on the Actions tab,
and verify:

```bash
# Check npm package
npm view json-schema-x-graphql

# Check Cargo package
cargo search json-schema-x-graphql

# Check GitHub Release
https://github.com/json-schema-x-graphql/json-schema-x-graphql/releases
```

### Step 5: Announce Release

Update any relevant channels:

- GitHub discussions
- Discord/Slack channels
- Twitter/announcement channels
- Newsletter

---

## Commit Convention

This project uses **Conventional Commits** to determine version bumps automatically.

### Format

```
type(scope): subject

body

footer
```

### Examples

**Features** (bump `minor`):

```
feat(converter): add support for custom directives

Allows users to define custom GraphQL directives in JSON Schema
using the x-graphql-custom-directives extension.

Closes #123
```

**Bug Fixes** (bump `patch`):

```
fix(wasm): correct field nullability handling

Previously, fields marked with x-graphql-field-non-null were
incorrectly treated as nullable in generated SDL.
```

**Breaking Changes** (bump `major`):

```
feat(spec)!: replace x-graphql-keys with x-graphql-federation-keys

BREAKING CHANGE: The x-graphql-keys extension is deprecated.
Use x-graphql-federation-keys instead.

See MIGRATION.md for migration guide.
```

### Types

- **feat** - New feature (minor bump)
- **fix** - Bug fix (patch bump)
- **perf** - Performance improvement (patch bump)
- **refactor** - Code refactoring (no bump)
- **docs** - Documentation changes (no bump)
- **style** - Code style changes (no bump)
- **chore** - Dependency/build changes (no bump)
- **ci** - CI/CD changes (no bump)

### Breaking Changes

Add `!` before colon to trigger major version bump:

```
feat!: redesign schema structure
feat(converter)!: remove deprecated extensions
fix!: change behavior of field resolution
```

---

## Troubleshooting

### NPM Publishing Fails

**Issue**: `401 Unauthorized`

- **Fix**: Check `NPM_TOKEN` is set in repository secrets
- **Fix**: Verify token hasn't expired (create new token)
- **Fix**: Verify package.json `name` field is correct

**Issue**: `403 Forbidden`

- **Fix**: Verify account has publish permissions
- **Fix**: Check if package is private/restricted

### Cargo Publishing Fails

**Issue**: `error: token not provided`

- **Fix**: Check `CARGO_TOKEN` is set in repository secrets
- **Fix**: Token must be from crates.io (not GitHub)

**Issue**: `error: unable to verify the checksum`

- **Fix**: Delete `Cargo.lock` and regenerate
- **Fix**: Push Cargo.lock to git before publishing

### Release Workflow Hangs

**Issue**: Workflow stuck at "Publish to npm"

- **Fix**: Check npm registry status
- **Fix**: Manually cancel and retry

**Issue**: "Failed to push tag"

- **Fix**: Verify Git credentials are correct
- **Fix**: Check branch protection rules don't block tags

### Version Mismatch

**Issue**: package.json and Cargo.toml have different versions

- **Fix**: The release pipeline syncs them via `scripts/release/sync-version.mjs` before publishing; to fix local drift, run `node scripts/release/sync-version.mjs <version> --check` and re-run without `--check`

### CHANGELOG Conflicts

**Issue**: CHANGELOG.md merge conflicts

- **Fix**: Accept either side and let the next **Cut Release** run regenerate the file — git-cliff rewrites it deterministically from git history

---

## Release Checklist

Before a release ships (the pipeline verifies all of this automatically):

- [ ] All tests pass (Rust + Node)
- [ ] gitleaks scan is clean (a leak blocks **Cut Release**)
- [ ] CHANGELOG.md regenerated for the tag (git-cliff)
- [ ] package.json + Cargo.toml + Cargo.lock at the tag version
- [ ] npm and Cargo tokens are valid
- [ ] No security issues in dependencies

---

## Version Numbering

This project follows **Semantic Versioning** (SemVer), with one policy on
top: **every merge to `main` cuts a minor release**.

- **MAJOR.MINOR.PATCH** (e.g., 2.3.0)
- **MINOR**: cut automatically on every merge to `main`
- **MAJOR**: cut deliberately by dispatching **Cut Release** with bump `major`
- **PATCH**: cut deliberately by dispatching **Cut Release** with bump `patch`

Examples:

- v2.2.0 → v2.3.0 (merge lands: automatic minor)
- v2.3.0 → v3.0.0 (breaking release: dispatched major)
- v3.0.0 → v3.0.1 (hotfix already on main: dispatched patch)

---

## Integration with External Services

### Changelog Integration

The changelog is generated by **git-cliff** (`cliff.toml`) from
conventional commits:

- `CHANGELOG.md` is regenerated on every **Cut Release** run
- The same section is embedded in the GitHub Release body
- Re-running the release never duplicates entries (deterministic regeneration)

### GitHub Release Notes

Release notes include:

- The git-cliff changelog section for the release
- Download links with SHA-256 checksums (binaries, WASM, Node bundles)
- CycloneDX/SPDX SBOMs and signed build-provenance attestations

### npm Packages

The npm ecosystem consists of three published packages:

1. **`json-schema-x-graphql`** (root wrapper)
   - Built WASM binaries from `converters/rust/pkg/`
   - TypeScript definitions
   - README.md and LICENSE
2. **`@json-schema-x-graphql/core`** (TypeScript Core library)
   - Pure TypeScript implementation of converter and utilities
   - Compiled JS files under `dist/`
3. **`@json-schema-x-graphql/cli`** (Node CLI)
   - Executable wrapper for command line conversion: `npm install -g @json-schema-x-graphql/cli`

### Cargo Package

The Cargo package `json-schema-x-graphql` includes:

- All Rust source code and library
- The `jxql` CLI binary (installable via `cargo install json-schema-x-graphql --features cli`)
- README.md and LICENSE

---

## FAQ

**Q: How often should we release?**
A: Every merge to `main` releases automatically. Use `[skip release]` on merges that shouldn't ship.

**Q: Can I release multiple times a day?**
A: Yes — every merge gets its own tag, serialized by the `cut-release` concurrency group.

**Q: What if I need to revert a release?**
A: Revert the change on `main` (the merge cuts a new minor containing the revert), or dispatch a `patch` bump for an urgent fix. Registries can't be unpublished; use `cargo yank` / `npm deprecate` if needed.

**Q: How do I release a pre-release (alpha, beta)?**
A: Dispatch **Release and Publish** with an explicit `version` like `3.0.0-rc.1` (the sync script accepts full semver, including prerelease suffixes). Tag it manually beforehand if you want the tag to point at a specific commit.

**Q: Can I manually push to npm without using the workflow?**
A: Not recommended. Use the workflow to ensure:

- Tests pass before publishing
- Versions are synchronized
- Changelog is updated
- GitHub Release is created

---

## Resources

- [Conventional Commits](https://www.conventionalcommits.org/)
- [Semantic Versioning](https://semver.org/)
- [git-cliff Documentation](https://git-cliff.org/)
- [gitleaks Documentation](https://github.com/gitleaks/gitleaks)
- [mise Documentation](https://mise.jdx.dev/)
- [npm Publishing Guide](https://docs.npmjs.com/packages-and-modules/contributing-packages-to-the-registry)
- [Cargo Publishing Guide](https://doc.rust-lang.org/cargo/commands/cargo-publish.html)

---

**Last Updated**: 2024-01-XX
**Maintained by**: Project team

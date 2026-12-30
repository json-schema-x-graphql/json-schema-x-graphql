# Security Policy

## Supported Versions

Security fixes are developed on `main` and shipped in the latest release. Only
the most recent release is actively supported; older releases should be upgraded
before reporting or applying a fix.

## Reporting a Vulnerability

Please report suspected vulnerabilities privately using GitHub's private
vulnerability reporting:

[Report a vulnerability](https://github.com/json-schema-x-graphql/json-schema-x-graphql/security/advisories/new)

Do **not** disclose an unpatched vulnerability in a public issue, pull request,
or discussion. Include as much of the following as you can:

- Affected version(s) and component (Rust crate, Node packages, CLI, editor, or dashboard)
- Reproduction steps or a minimal proof of concept
- Expected vs. actual behavior and potential impact
- Any suggested remediation, CVE, or GHSA identifier

Reports are triaged on a best-effort basis. We will acknowledge receipt,
investigate and reproduce the issue, prepare a fix with regression tests, and
coordinate public disclosure once a release is available.

For already-public dependency advisories (GHSA/CVE), a Dependabot pull request
or a regular issue referencing the advisory ID is preferred.

## Dependency and Supply-Chain Policy

Production dependency advisories are checked in CI across the maintained
lockfiles (`scripts/audit-pnpm-workspaces.mjs`), alongside Rust `cargo audit` /
`cargo deny`, and secret scanning (`gitleaks`). Lockfiles are installed with
frozen resolutions and a minimum release age policy; any temporary allowlist
for an advisory without an upstream fix must be justified in the script.

## Release Verification

GitHub releases include a SHA-256 manifest (`SHA256SUMS.txt`), SBOMs, and
signed build-provenance attestations (`*.intoto.jsonl`). Verify downloaded
artifacts with `sha256sum -c SHA256SUMS.txt` and
`gh attestation verify <file> --repo json-schema-x-graphql/json-schema-x-graphql`.

Release notes state registry (npm / crates.io) availability explicitly rather
than assuming publication succeeded; the linked release workflow publish jobs
are the authoritative source for registry status.

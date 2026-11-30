#!/usr/bin/env node
/**
 * Sync every published artifact's version to a single release version.
 *
 * Usage:
 *   node scripts/release/sync-version.mjs <version>          # write files
 *   node scripts/release/sync-version.mjs <version> --check  # verify only, exit 1 on drift
 *
 * Synced files (all share the repo release version):
 *   package.json                    root npm package
 *   converters/node/package.json    @json-schema-x-graphql/core
 *   converters/cli/package.json     @json-schema-x-graphql/cli
 *   converters/rust/Cargo.toml      json-schema-x-graphql crate
 *   Cargo.lock                      workspace lockfile entry for the crate
 *
 * The lockfile entry is updated textually (same effect as
 * `cargo set-version`) so `cargo build --locked` /
 * `cargo publish --locked` keep working without network access or
 * extra tooling.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const [rawVersion, ...flags] = process.argv.slice(2);
const checkOnly = flags.includes("--check");

if (!rawVersion || !SEMVER.test(rawVersion) || flags.length > 1) {
  console.error(
    "Usage: node scripts/release/sync-version.mjs <semver-version> [--check]",
  );
  process.exit(2);
}

const version = rawVersion;

function readJsonVersion(file) {
  return String(JSON.parse(readFileSync(file, "utf8")).version ?? "");
}

function readCargoTomlVersion(file) {
  const match = readFileSync(file, "utf8").match(/^version\s*=\s*"([^"]+)"/m);
  return match ? match[1] : "";
}

function readCargoLockVersion(file) {
  const match = readFileSync(file, "utf8").match(
    /\[\[package\]\]\nname = "json-schema-x-graphql"\nversion = "([^"]+)"/,
  );
  return match ? match[1] : "";
}

/** @returns {string} version found in the file before any modification */
function syncJson(file) {
  const old = readJsonVersion(file);
  if (old === version) return old;
  const text = readFileSync(file, "utf8");
  const next = text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`);
  if (!checkOnly) writeFileSync(file, next);
  return old;
}

function syncCargoToml(file) {
  const old = readCargoTomlVersion(file);
  if (old === version) return old;
  const text = readFileSync(file, "utf8");
  // Replace the `version = "..."` line inside the single [package]
  // section.
  const next = text.replace(
    /(\[package\][^[]*?version\s*=\s*")[^"]+(")/s,
    `$1${version}$2`,
  );
  if (!checkOnly) writeFileSync(file, next);
  return old;
}

function syncCargoLock(file) {
  const old = readCargoLockVersion(file);
  if (old === version) return old;
  const text = readFileSync(file, "utf8");
  const next = text.replace(
    /(\[\[package\]\]\nname = "json-schema-x-graphql"\nversion = ")[^"]+(")/,
    `$1${version}$2`,
  );
  if (!checkOnly) writeFileSync(file, next);
  return old;
}

const targets = [
  {
    file: path.join(root, "package.json"),
    current: () => readJsonVersion(path.join(root, "package.json")),
    sync: syncJson,
  },
  {
    file: path.join(root, "converters/node/package.json"),
    current: () =>
      readJsonVersion(path.join(root, "converters/node/package.json")),
    sync: syncJson,
  },
  {
    file: path.join(root, "converters/cli/package.json"),
    current: () =>
      readJsonVersion(path.join(root, "converters/cli/package.json")),
    sync: syncJson,
  },
  {
    file: path.join(root, "converters/rust/Cargo.toml"),
    current: () =>
      readCargoTomlVersion(path.join(root, "converters/rust/Cargo.toml")),
    sync: syncCargoToml,
  },
  {
    file: path.join(root, "Cargo.lock"),
    current: () => readCargoLockVersion(path.join(root, "Cargo.lock")),
    sync: syncCargoLock,
  },
];

let changes = 0;
for (const target of targets) {
  const before = target.current();
  target.sync(target.file);
  const rel = path.relative(root, target.file);
  if (before === version) {
    console.log(`  ${rel}: already ${version}`);
    continue;
  }
  changes += 1;
  if (checkOnly) {
    console.error(`  ${rel}: expected ${version}, found ${before}`);
  } else {
    console.log(`  ${rel}: ${before} -> ${version}`);
  }
}

if (checkOnly && changes > 0) {
  console.error(`Version drift: ${changes} file(s) not at ${version}.`);
  process.exit(1);
}
if (!checkOnly) {
  console.log(
    changes > 0
      ? `Updated ${changes} file(s) to ${version}.`
      : `All version files already at ${version}.`,
  );
}

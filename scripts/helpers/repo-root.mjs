import path from "path";
import { fileURLToPath } from "url";

/**
 * Absolute path of the repository root.
 *
 * The helper is called with the `import.meta.url` of the calling script, which
 * lives directly in `scripts/`, so the repository root is one level above it.
 *
 * @param {string} importMetaUrl - `import.meta.url` of the calling module
 * @returns {string} absolute path of the repository root
 */
export function getRepoRoot(importMetaUrl) {
  const scriptDir = path.dirname(fileURLToPath(importMetaUrl));
  return path.resolve(scriptDir, "..");
}

import { pathToFileURL } from "url";

/**
 * Whether the module identified by `importMetaUrl` was executed directly
 * rather than imported by another module.
 *
 * @param {string} importMetaUrl - `import.meta.url` of the calling module
 * @returns {boolean}
 */
export function isDirectRun(importMetaUrl) {
  const entryPoint = process.argv[1];
  if (!entryPoint) {
    return false;
  }
  return importMetaUrl === pathToFileURL(entryPoint).href;
}

/**
 * Runs the entry point of a script.
 *
 * Failures are reported as a non-zero exit code instead of an unhandled
 * exception, so that the script keeps its readable output.
 *
 * @param {() => void | number} main
 */
export function runMain(main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

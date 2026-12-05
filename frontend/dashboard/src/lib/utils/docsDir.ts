import path from "path";

/**
 * Absolute path of the documentation tree. The dashboard has no `docs/` of its
 * own: documentation lives in the repository root's `docs/` directory, and
 * static generation runs with `frontend/dashboard` as the working directory.
 */
export const getDocsDir = () => path.resolve(process.cwd(), "..", "..", "docs");

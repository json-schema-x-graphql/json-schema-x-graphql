/* ============================================================
   Browser stub for the Node-only @graphql-codegen packages.

   The converter's barrel (`@json-schema-x-graphql/core`) statically
   re-exports `generateTypeScript`, whose module imports
   `@graphql-codegen/core` / `@graphql-codegen/typescript`. Those
   packages use Node-only APIs (createRequire, path, fs) and cannot
   run in a browser; Vite aliases them here so the converter's module
   graph can be evaluated in the web app.

   The web app never calls generateTypeScript — only the CLI does.
   ============================================================ */

export function codegen() {
  throw new Error(
    "generateTypeScript is only available in Node.js builds; " +
      "@graphql-codegen is stubbed in the browser bundle.",
  );
}

export default { codegen };
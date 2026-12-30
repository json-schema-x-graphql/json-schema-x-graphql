import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  base: process.env.VITE_BASE_URL || "/",
  plugins: [react()],
  resolve: {
    alias: {
      // The converter barrel re-exports generateTypeScript, which imports the
      // Node-only @graphql-codegen packages. Alias them to a browser stub so
      // the bundle contains no unresolvable bare specifiers (the web app never
      // calls generateTypeScript — only the CLI does).
      "@graphql-codegen/core": path.resolve(
        __dirname,
        "src/lib/browser-stubs/graphql-codegen.js",
      ),
      "@graphql-codegen/typescript": path.resolve(
        __dirname,
        "src/lib/browser-stubs/graphql-codegen.js",
      ),
    },
  },
  server: {
    port: 5176,
    strictPort: true,
    open: true,
  },
  build: {
    target: "esnext",
    minify: "esbuild",
    sourcemap: false,
    rollupOptions: {
      // @visual-json/react comes from the external/visual-json git submodule which is not
      // initialized in CI. The dynamic import in CodeMirrorEditor.jsx handles the missing
      // package gracefully at runtime via .catch(). Marking it external prevents Vite from
      // failing to resolve the package during the production build.
      external: ["@visual-json/react"],
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify(
      process.env.NODE_ENV || "development",
    ),
  },
});

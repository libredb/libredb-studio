import { defineConfig, type Options } from "tsup";
import fs from "fs";
import path from "path";

/** The library's stage directory, which `bun scripts/library-providers.ts stage` writes before tsup runs. */
const STAGING_DIRECTORY = path.join(__dirname, ".lib-build");

/** An esbuild plugin, as tsup's `esbuildPlugins` takes it. */
type EsbuildPlugin = NonNullable<Options["esbuildPlugins"]>[number];

/**
 * The library build's own inputs, the modules the stage step wrote into `staging`, resolved before the `@/` alias:
 * - `@/workspace/library-package-engines` is `library-package-engines.mjs`, the engines of the provider packages the
 *   build carries as data, composed at build time, so the browser catalog lists them
 *   (src/workspace/library-catalog.ts);
 * - `@/lib/provider-host/library-bundled-packages` is `library-bundled-packages.mjs`, the packages the stage step
 *   admitted, each with a literal import of its entry, `./providers/<name>/<version>/<entry>`, which the providers
 *   entry's admission reads (src/lib/provider-host/library-admission.ts);
 * - a `./providers/` specifier stays external only when that composed module imports it, as written: tsup writes the
 *   module's chunk at the root of dist, beside the `providers/` directory the place step copies there, so each format
 *   imports the package's entry from the dist; no other module can make the build carry an import of a file under
 *   `dist/providers/`.
 * A missing staged module fails the build by name.
 */
export function libraryBuildInputs(staging: string): EsbuildPlugin {
  const resolved = (file: string) => {
    const staged = path.join(staging, file);
    return () =>
      fs.existsSync(staged)
        ? { path: staged }
        : {
            errors: [
              {
                text: `${staged} is missing: run \`bun scripts/library-providers.ts stage\` before tsup, as \`bun run build:lib\` does`,
              },
            ],
          };
  };
  const composedModule = path.join(staging, "library-bundled-packages.mjs");
  return {
    name: "library-build-inputs",
    setup(build) {
      build.onResolve({ filter: /^@\/workspace\/library-package-engines$/ }, resolved("library-package-engines.mjs"));
      build.onResolve(
        { filter: /^@\/lib\/provider-host\/library-bundled-packages$/ },
        resolved("library-bundled-packages.mjs"),
      );
      build.onResolve({ filter: /^\.\/providers\// }, (args) =>
        args.importer === composedModule ? { path: args.path, external: true } : undefined,
      );
    },
  };
}

export default defineConfig({
  entry: {
    index: "src/exports/index.ts",
    providers: "src/exports/providers.ts",
    types: "src/exports/types.ts",
    components: "src/exports/components.ts",
    workspace: "src/exports/workspace.ts",
    security: "src/exports/security.ts",
  },
  format: ["esm", "cjs"],
  // The declarations are scripts/build-lib-declarations.ts, which `build:lib` runs after tsup: tsup's own declaration
  // step reads the compiler API from the `typescript` package, which TypeScript 7 does not ship.
  dts: false,
  splitting: true,
  sourcemap: true,
  clean: true,
  tsconfig: "tsconfig.lib.json",
  treeshake: true,
  // Keep `node:`-prefixed builtin imports intact: tsup strips the prefix by
  // default (import("node:sqlite") -> import("sqlite")), which breaks
  // node:sqlite — that builtin exists only WITH the prefix. The package
  // targets Node >= 24 + modern bundlers, which all understand `node:`.
  removeNodeProtocol: false,
  // The published JavaScript imports no stylesheet: Node cannot load a `.css` import, so a host importing the
  // package under Node would fail on the ER diagram's `@xyflow/react/dist/style.css`. Bundling every `.css` import
  // (`noExternal`, since tsup would otherwise mark a dependency's stylesheet external by its package name) and
  // loading it with esbuild's documented `empty` loader drops the import. The ER diagram's base styles reach a host
  // through `dist/styles.css` instead, which scripts/copy-theme.mjs starts with an `@import` of that stylesheet.
  noExternal: [/\.css$/],
  loader: { ".css": "empty" },
  external: [
    "react",
    "react-dom",
    "next",
    // Database drivers — consumers install what they need
    "pg",
    "better-sqlite3",
    // gRPC, which the SDK's gRPC entry loads for the provider packages that dial gRPC.
    "@grpc/grpc-js",
    // SSH and crypto
    "ssh2",
    // Monaco editor
    "monaco-editor",
    "@monaco-editor/react",
    // LLM SDKs
    "@google/generative-ai",
    // UI libs that consumers provide
    "elkjs",
    "recharts",
    "framer-motion",
    // Exact-pinned image-capture engine (html-to-image variants choke on
    // Tailwind 4 computed styles); external like every other UI lib - it is
    // a regular dependency, so consumers resolve it via npm.
    "@zumer/snapdom",
    // The Graph tab's canvas and layout, loaded by a dynamic import in
    // cytoscape-host.ts; both are regular dependencies, exact-pinned.
    "cytoscape",
    "cytoscape-fcose",
    "@tanstack/react-table",
    "@tanstack/react-virtual",
    "react-resizable-panels",
    "react-hook-form",
    "embla-carousel-react",
    "input-otp",
    "sonner",
    "vaul",
    "cmdk",
    "next-themes",
    // Radix primitives
    /^@radix-ui\//,
    // Utilities
    "class-variance-authority",
    "clsx",
    "tailwind-merge",
    "sql-formatter",
    "date-fns",
    "zod",
    "yaml",
    "jose",
    "openid-client",
    "lucide-react",
  ],
  esbuildPlugins: [
    libraryBuildInputs(STAGING_DIRECTORY),
    {
      name: "resolve-at-alias",
      setup(build) {
        // Rewrite @/ → ./  and let esbuild resolve from src/
        build.onResolve({ filter: /^@\// }, async (args) => {
          return build.resolve("./" + args.path.slice(2), {
            resolveDir: path.resolve(__dirname, "src"),
            kind: args.kind,
          });
        });
      },
    },
  ],
});

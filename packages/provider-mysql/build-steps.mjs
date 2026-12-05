/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `mysql2` 3.24.6 and the SDK included, bundled by esbuild's JS API into one ES module at the manifest's
 * `runtime.entry` under the output directory, and beside it, at the directory's root, THIRD_PARTY_NOTICES.txt with
 * the licence and notice files of every package the bundle includes (notices.mjs says how), and nothing else written
 * there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the bundle too.
 *
 * Two facts of the driver make the bundle one the pack step, the lock and admission take, each measured when the
 * build was first made (`mysql2` 3.24.6, esbuild 0.28.2):
 * 1. The driver and the packages it reaches are CommonJS, and a CommonJS `require()` of a Node built-in becomes a
 *    static ES import of it, through two virtual modules, so esbuild writes no `__require` shim that would need
 *    `createRequire` at run time.
 * 2. mysql2's optional load of `cardinal` (lib/helpers.js, in a try, under a template literal so a bundler cannot
 *    resolve it) is removed from its source by exact text: the load becomes the throw an install without `cardinal`
 *    answers, so the catch beside it keeps the plain debug printer it falls back to, which only the driver's `debug`
 *    option reaches and Studio never sets. The text must be found exactly once, or the build throws naming the file,
 *    so a driver upgrade that moves it fails the build instead of shipping a load.
 *
 * mysql2 compiles each result's row parser with `new Function` (generate-function) unless a pool sets `disableEval`,
 * which the legacy provider never set; that is code generation inside the bundle, not a load of anything beside it.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's
 * own would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

const here = path.dirname(fileURLToPath(import.meta.url));
const builtins = new Set(builtinModules);

/**
 * The CLI's arguments: `--outdir`, an absolute directory, and optionally `--metafile`, an absolute file outside the
 * artifact that receives esbuild's metafile. Anything else answers undefined.
 */
export function parseBuildArgs(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { outdir: { type: "string" }, metafile: { type: "string" } },
      strict: true,
    }));
  } catch {
    return undefined;
  }
  if (values.outdir === undefined || !path.isAbsolute(values.outdir)) return undefined;
  if (values.metafile !== undefined && !path.isAbsolute(values.metafile)) return undefined;
  return { outdir: values.outdir, ...(values.metafile === undefined ? {} : { metafile: values.metafile }) };
}

/**
 * `text` with its one occurrence of `from` replaced by `to`.
 *
 * @throws {Error} Naming `file`, when `from` occurs in `text` other than exactly once.
 */
export function removeExactlyOnce(text, from, to, file) {
  const found = text.split(from).length - 1;
  if (found !== 1) throw new Error(`${file}: expected exactly one ${JSON.stringify(from)}, found ${found}`);
  const at = text.indexOf(from);
  return `${text.slice(0, at)}${to}${text.slice(at + from.length)}`;
}

/** Fact 1: a CommonJS `require` of a built-in becomes a static import of it. */
const builtinRequires = {
  name: "builtin-require-to-import",
  setup(esbuild) {
    esbuild.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind !== "require-call") return undefined;
      if (args.path.startsWith("builtin-esm:")) return { path: args.path.slice(12), namespace: "builtin-esm" };
      const bare = args.path.startsWith("node:") ? args.path.slice(5) : args.path;
      if (!builtins.has(bare)) return undefined;
      return { path: bare, namespace: "builtin-cjs" };
    });
    esbuild.onLoad({ filter: /.*/, namespace: "builtin-cjs" }, (args) => ({
      contents: `module.exports = require(${JSON.stringify(`builtin-esm:${args.path}`)}).default;`,
      loader: "js",
    }));
    esbuild.onLoad({ filter: /.*/, namespace: "builtin-esm" }, (args) => ({
      contents: `import m from ${JSON.stringify(`node:${args.path}`)};\nexport default m;\n`,
      loader: "js",
    }));
  },
};

/** Fact 2: mysql2's optional run-time load of cardinal, removed from its source by exact text. */
const optionalLoads = {
  name: "leave-out-optional-loads",
  setup(esbuild) {
    esbuild.onLoad({ filter: /[\\/]mysql2[\\/]lib[\\/]helpers\.js$/ }, (args) => {
      const text = removeExactlyOnce(
        readFileSync(args.path, "utf8"),
        "highlightFn = require(`cardinal${REQUIRE_TERMINATOR}`).highlight;",
        'throw new Error("cardinal is not bundled");',
        args.path,
      );
      return { contents: text, loader: "js" };
    });
  },
};

/** Builds the package into `outdir`, and writes esbuild's metafile to `metafile` when it is given. */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const result = await build({
    absWorkingDir: here,
    entryPoints: ["src/index.ts"],
    bundle: true,
    // Minified with names kept, so the artifact every channel ships stays within the VS Code extension's size
    // budget, and its classes and functions keep their names.
    minify: true,
    keepNames: true,
    format: "esm",
    platform: "node",
    target: "node24",
    // The package's own compile settings, never a tsconfig.json above the package.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    outfile: path.join(outdir, manifest.runtime.entry),
    plugins: [builtinRequires, optionalLoads],
    // The notices are read from the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

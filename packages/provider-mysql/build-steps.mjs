/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `mysql2` 3.24.6 and the SDK included, bundled by esbuild's JS API with code splitting into the manifest's
 * `runtime.entry` under the output directory and the chunks it imports under `chunks/` beside it, and at the
 * directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of every package the bundle includes
 * (notices.mjs says how), and nothing else written there. esbuild's default for legal comments is kept, so a licence
 * banner an input carries stays in the bundle too.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. So the record reaches src/session.ts, the only value importer of mysql2, by one literal
 * relative `import("./session")` in its open, and esbuild writes the session and everything only it reaches into a
 * chunk of its own. Two checks read the metafile once esbuild has written the bundle and before the notices are
 * written, each throwing with what it found, so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds mysql2, at `MYSQL2_VERSION`
 *   exactly, read from the package.json in the directory its inputs name, and src/session.ts beside it.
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
import { isSdkInput, renderNotices } from "./notices.mjs";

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

/** The `mysql2` version the package is measured against, which its package.json pins exactly. */
export const MYSQL2_VERSION = "3.24.6";

/** The driver package the driver chunk holds. */
const DRIVER = "mysql2";

/** The package's own module the driver chunk must hold: the session, which alone imports the driver. */
const SESSION = "src/session.ts";

/** The `node_modules` package an input belongs to, by its last `node_modules/<name>` or `@scope/<name>`, or undefined. */
function packageOf(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  if (at === -1) return undefined;
  return segments.slice(at + 1, at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
}

/** The directory, relative like the input, of the `node_modules` package the input belongs to. */
function packageDirectoryOf(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  return segments.slice(0, at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
}

/** The outputs reached from `starts` by import edges of `kind`, the starts included. */
function closure(metafile, starts, kind) {
  const seen = new Set();
  const stack = [...starts];
  while (stack.length > 0) {
    const output = stack.pop();
    if (seen.has(output)) continue;
    const entry = metafile.outputs[output];
    if (entry === undefined) throw new Error(`The metafile names an output it does not describe: ${output}.`);
    seen.add(output);
    for (const edge of entry.imports) if (!edge.external && edge.kind === kind) stack.push(edge.path);
  }
  return seen;
}

/**
 * Whether the outputs `entryOutput` reaches by static imports hold no input from under `node_modules` other than the
 * SDK's published form (`isSdkInput`).
 *
 * @throws {Error} Naming each such input and the output that holds it, when there is one.
 */
export function refuseEntryClosure(metafile, entryOutput) {
  const found = [...closure(metafile, [entryOutput], "import-statement")]
    .flatMap((output) => Object.keys(metafile.outputs[output].inputs).map((input) => ({ output, input })))
    .filter(({ input }) => input.includes("node_modules/") && !isSdkInput(input));
  if (found.length > 0) {
    throw new Error(
      `The entry's static closure would load a package on import: ${found.map(({ output, input }) => `${input} (in ${output})`).join(", ")}. Only the chunk the record's open imports may hold the driver.`,
    );
  }
}

/**
 * The one output that the entry reaches only through a dynamic import and that holds `mysql2`, at `MYSQL2_VERSION`, read
 * from the package.json of the directory its inputs name under `workingDir` (the directory the metafile's input paths
 * are relative to), with the session beside it.
 *
 * @returns {string} The driver chunk's output path.
 * @throws {Error} Naming the outputs that hold the driver, the session the chunk lacks, or the copies or the version
 *   it holds.
 */
export function requireDriverChunk(metafile, entryOutput, workingDir = here) {
  const statics = closure(metafile, [entryOutput], "import-statement");
  const dynamicStarts = [...statics].flatMap((output) =>
    metafile.outputs[output].imports
      .filter((edge) => !edge.external && edge.kind === "dynamic-import")
      .map((edge) => edge.path),
  );
  const lazy = [...closure(metafile, dynamicStarts, "import-statement")].filter((output) => !statics.has(output));
  const holders = Object.keys(metafile.outputs).filter((output) =>
    Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === DRIVER),
  );
  if (holders.length !== 1 || !lazy.includes(holders[0])) {
    throw new Error(
      `Exactly one chunk the entry reaches only through a dynamic import must hold ${DRIVER}; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}.`,
    );
  }
  const [chunk] = holders;
  const inputs = Object.keys(metafile.outputs[chunk].inputs);
  if (!inputs.includes(SESSION)) {
    throw new Error(`The driver chunk ${chunk} would not hold ${SESSION}: the session loads only with the driver.`);
  }
  const directories = [
    ...new Set(inputs.filter((input) => packageOf(input) === DRIVER).map((input) => packageDirectoryOf(input))),
  ];
  if (directories.length !== 1) {
    throw new Error(
      `The driver chunk ${chunk} holds ${directories.length} copies of ${DRIVER}, where it must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== MYSQL2_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds ${DRIVER} ${version}, where the package is measured against ${MYSQL2_VERSION} exactly.`,
    );
  }
  return chunk;
}

/** Builds the package into `outdir`, and writes esbuild's metafile to `metafile` when it is given. */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const entry = path.posix.parse(manifest.runtime.entry);
  if (entry.ext !== ".mjs") throw new Error(`runtime.entry must name an .mjs file: ${manifest.runtime.entry}.`);
  const result = await build({
    absWorkingDir: here,
    entryPoints: { [entry.name]: "src/index.ts" },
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
    splitting: true,
    outdir: path.join(outdir, entry.dir),
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    plugins: [builtinRequires, optionalLoads],
    // The notices and the checks read the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const entryOutput = Object.keys(result.metafile.outputs).find(
    (output) => result.metafile.outputs[output].entryPoint === "src/index.ts",
  );
  if (entryOutput === undefined) throw new Error("The metafile names no output for src/index.ts.");
  refuseEntryClosure(result.metafile, entryOutput);
  requireDriverChunk(result.metafile, entryOutput);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

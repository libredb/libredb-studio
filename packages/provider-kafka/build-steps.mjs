/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `@platformatic/kafka` 2.14.0 and the SDK included, bundled by esbuild's JS API with code splitting into the
 * manifest's `runtime.entry` under the output directory and the chunks it imports under `chunks/` beside it, and at
 * the directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of every package the bundle includes
 * (notices.mjs says how), and nothing else written there. esbuild's default for legal comments is kept, so a licence
 * banner an input carries stays in the bundle too.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. The adapter's `loadPlatformatic()` (src/platformatic-client.ts) reaches the driver by one
 * literal `import("@platformatic/kafka")` when a call needs a connection, and esbuild writes the driver and everything
 * only it reaches into a chunk of its own. Two checks read the metafile once esbuild has written the bundle and before
 * the notices are written, each throwing with what it found, so a refused build leaves the bundle it refused and no
 * notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds `@platformatic/kafka`, at
 *   `PLATFORMATIC_KAFKA_VERSION` exactly, read from the package.json in the directory its inputs name.
 *
 * Four facts of the driver make the bundle one the pack step, the lock and admission take, each measured when the
 * build was first made (`@platformatic/kafka` 2.14.0, `@platformatic/wasm-utils` 0.3.0, `debug` 4.4.3, esbuild 0.28.2):
 * 1. `@platformatic/wasm-utils` resolves to its `bundled` entry, which inlines native.wasm as base64, so the artifact
 *    reads no file by URL.
 * 2. A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules, so
 *    esbuild writes no `__require` shim that would need `createRequire` at run time.
 * 3. The driver's two optional run-time loads are removed from its source by exact text: the native CRC32C of
 *    `@node-rs/crc32` (dist/protocol/crc32c.js, whose `loadNativeCRC32C` then answers null, so the WebAssembly CRC32C
 *    runs) and `protobufjs` (dist/registries/confluent-schema-registry.js, whose loader then throws an Error the
 *    method's own catch reports as an unsupported format). Each text must be found exactly once, or the build throws
 *    naming the file, so a driver upgrade that moves one fails the build instead of shipping a load.
 * 4. `debug`'s optional load of `supports-color` (src/node.js, in a try) is removed the same way: the constant it
 *    assigns becomes null, so debug keeps its basic colour list, which matters only with `DEBUG` set, and the bundle
 *    carries neither `supports-color` nor the `has-flag` it reads the environment and argv through, whatever the
 *    install holds.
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

/** Where `marker` is in `text`; throws, naming `file`, unless it occurs exactly once. */
function indexOfExactlyOnce(text, marker, file) {
  const found = text.split(marker).length - 1;
  if (found !== 1) throw new Error(`${file}: expected exactly one ${JSON.stringify(marker)}, found ${found}`);
  return text.indexOf(marker);
}

/** `text` with the one occurrence of `from` replaced by `to`; throws, naming `file`, unless `from` occurs exactly once. */
export function removeExactlyOnce(text, from, to, file) {
  const at = indexOfExactlyOnce(text, from, file);
  return `${text.slice(0, at)}${to}${text.slice(at + from.length)}`;
}

/** Fact 2: a CommonJS `require` of a built-in becomes a static import of it. */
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

const NATIVE_CRC32C_START = "export function loadNativeCRC32C() {";
const NATIVE_CRC32C_END = "export function jsCRC32C(";

/** Facts 3 and 4: the driver's two optional run-time loads and debug's one, removed from its source by exact text. */
const optionalLoads = {
  name: "leave-out-optional-loads",
  setup(esbuild) {
    esbuild.onLoad({ filter: /@platformatic[\\/]kafka[\\/]dist[\\/]protocol[\\/]crc32c\.js$/ }, (args) => {
      let text = readFileSync(args.path, "utf8");
      text = removeExactlyOnce(text, "import { createRequire } from 'node:module';\n", "", args.path);
      // loadNativeCRC32C's whole body, up to the function after it, becomes `return null;`.
      const start = indexOfExactlyOnce(text, NATIVE_CRC32C_START, args.path);
      const end = indexOfExactlyOnce(text, NATIVE_CRC32C_END, args.path);
      if (end < start) throw new Error(`${args.path}: ${JSON.stringify(NATIVE_CRC32C_END)} precedes loadNativeCRC32C`);
      text = `${text.slice(0, start)}${NATIVE_CRC32C_START}\n    return null;\n}\n${text.slice(end)}`;
      return { contents: text, loader: "js" };
    });
    esbuild.onLoad(
      { filter: /@platformatic[\\/]kafka[\\/]dist[\\/]registries[\\/]confluent-schema-registry\.js$/ },
      (args) => {
        let text = readFileSync(args.path, "utf8");
        text = removeExactlyOnce(text, "import { createRequire } from 'node:module';\n", "", args.path);
        text = removeExactlyOnce(text, "const require = createRequire(import.meta.url);\n", "", args.path);
        text = removeExactlyOnce(
          text,
          "return require('protobufjs').parse;",
          "throw new Error('protobufjs is left out of this build');",
          args.path,
        );
        return { contents: text, loader: "js" };
      },
    );
    esbuild.onLoad({ filter: /[\\/]debug[\\/]src[\\/]node\.js$/ }, (args) => {
      const text = removeExactlyOnce(
        readFileSync(args.path, "utf8"),
        "const supportsColor = require('supports-color');",
        "const supportsColor = null;",
        args.path,
      );
      return { contents: text, loader: "js" };
    });
  },
};

/** The `@platformatic/kafka` version the package is measured against, which its package.json pins exactly. */
export const PLATFORMATIC_KAFKA_VERSION = "2.14.0";

/** The driver package the driver chunk holds. */
const DRIVER = "@platformatic/kafka";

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
      `The entry's static closure would load a package on import: ${found.map(({ output, input }) => `${input} (in ${output})`).join(", ")}. Only the chunk the adapter's loadPlatformatic() imports may hold the driver.`,
    );
  }
}

/**
 * The one output that the entry reaches only through a dynamic import and that holds `@platformatic/kafka`, at
 * `PLATFORMATIC_KAFKA_VERSION`, read from the package.json of the directory its inputs name under `workingDir` (the
 * directory the metafile's input paths are relative to).
 *
 * @returns {string} The driver chunk's output path.
 * @throws {Error} Naming the outputs that hold the driver, or the copies or the version the chunk holds.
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
  const directories = [
    ...new Set(
      Object.keys(metafile.outputs[chunk].inputs)
        .filter((input) => packageOf(input) === DRIVER)
        .map((input) => packageDirectoryOf(input)),
    ),
  ];
  if (directories.length !== 1) {
    throw new Error(
      `The driver chunk ${chunk} holds ${directories.length} copies of ${DRIVER}, where it must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== PLATFORMATIC_KAFKA_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds ${DRIVER} ${version}, where the package is measured against ${PLATFORMATIC_KAFKA_VERSION} exactly.`,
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
    // Fact 1: the WebAssembly CRC32C inlined, never read from beside the bundle.
    alias: { "@platformatic/wasm-utils": "@platformatic/wasm-utils/bundled" },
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

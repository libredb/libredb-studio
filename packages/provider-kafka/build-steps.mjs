/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `@platformatic/kafka` 2.21.0 and the SDK included, bundled by esbuild's JS API with code splitting into the
 * manifest's `runtime.entry` under the output directory and the chunks it imports under `chunks/` beside it, and at
 * the directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of every package the bundle includes
 * (notices.mjs says how), and nothing else written there. esbuild's default for legal comments is kept, so a licence
 * banner an input carries stays in the bundle too.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. The adapter's `loadPlatformatic()` (src/platformatic-client.ts) reaches the driver by two
 * literal imports when a call needs a connection, `import("@platformatic/kafka")` for the clients and
 * `import("@platformatic/kafka/apis")` for the two codecs it sends itself, and esbuild writes the driver and everything
 * only it reaches into chunks of their own: one for each entry point of the driver and one for what the two share.
 * Two checks read the metafile once esbuild has written the bundle and before the notices are written, each throwing
 * with what it found, so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunks`: every output that holds `@platformatic/kafka` is one the entry reaches only through a
 *   dynamic import, there are at most three of them, and together they hold one copy of it, at
 *   `PLATFORMATIC_KAFKA_VERSION` exactly, read from the package.json in the directory their inputs name.
 *
 * Before them, and on the same terms, `requireDriverRewrites` throws unless the build rewrote every file facts 3 to 8
 * below rewrite, so a driver or debug upgrade that moves or renames one fails the build instead of shipping it
 * unrewritten.
 *
 * Eight facts of the driver make the bundle one the pack step, the lock and admission take, each measured when the
 * build was first made (`@platformatic/kafka` 2.14.0, `@platformatic/wasm-utils` 0.3.0, `debug` 4.4.3, esbuild 0.28.2)
 * or, for facts 5 to 8, when the driver moved to 2.21.0 (`@platformatic/wasm-utils` 0.5.0), and each measured again on
 * 2.21.0:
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
 * 5. The driver loads each protocol codec on first use, by a `require()` relative to its own file
 *    (dist/apis/lazy.js) or, where that finds no file, as a bundle answers, by one dynamic import per codec
 *    (dist/apis/loaders.js, which the driver generates). Each dynamic import becomes a static import of the same file,
 *    answered by a resolved promise, so the codecs stay in the driver's chunks instead of 270 chunks of one codec each.
 *    The rewrite throws, naming the file, unless every entry of the file's `apiLoaders` has the generated form and
 *    their count equals the count of `apiPaths`, so a driver upgrade that changes the file fails the build.
 * 6. The `require()` of fact 5 is removed by exact text, with the `createRequire` import it needs: the codec loader
 *    throws, which the driver's own `getApi` catches before it takes the imports of fact 5, so the bundle holds no
 *    `createRequire` and reads no file beside it; the file extension the `require()` added, which the driver reads from
 *    `import.meta.url`, goes with it. The driver's deprecated codecs on its main entry point (each a proxy
 *    that `lazy()` builds on the same loader) then throw on use, which is why the adapter takes its codecs from
 *    `@platformatic/kafka/apis`.
 * 7. The driver's ajv instance, which only reading a validator's schema or source, or the deprecated `ajv` export,
 *    creates, takes `ajv` and `ajv/dist/2020.js` by a `require()` that `createRequire` made (dist/ajv.js). The
 *    `createRequire` is removed by exact text, so each call is esbuild's own `require()`, which bundles the module: the
 *    bundle holds ajv and loads no copy from beside it.
 * 8. The driver's murmur2 cache takes `mnemonist/lru-cache.js` the same way, in a try (dist/protocol/murmur2.js), which
 *    in a bundle would load whatever copy a directory above it holds, or leave the cache off. Its `createRequire` is
 *    removed the same way, so the cache is on, as it is in the installed driver, from the copy the bundle holds.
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
/** Fact 5: one generated entry of `apiLoaders`, and one of `apiPaths`, in dist/apis/loaders.js. */
const CODEC_LOADER = /^ {4}[A-Za-z0-9]+: \(\) => import\("(\.\/[a-z]+\/[a-z0-9-]+\.js)"\),?$/;
const CODEC_PATH = /^ {4}[A-Za-z0-9]+: '\.\/[a-z]+\/[a-z0-9-]+',?$/;

/**
 * Fact 5: dist/apis/loaders.js with each codec's dynamic import made a static import of the same file, answered by a
 * resolved promise.
 *
 * @throws {Error} Naming `file`, when a line of `apiLoaders` is not of the generated form, or when the codecs it loads
 * are not as many as `apiPaths` names, or when an `import(` is left.
 */
export function staticCodecLoaders(text, file) {
  const lines = text.split("\n");
  const start = lines.indexOf("export const apiLoaders = {");
  if (start === -1) throw new Error(`${file}: expected the line "export const apiLoaders = {"`);
  const end = lines.indexOf("};", start);
  if (end === -1) throw new Error(`${file}: expected apiLoaders to end with a line "};"`);
  const specifiers = [];
  for (let at = start + 1; at < end; at++) {
    const match = CODEC_LOADER.exec(lines[at]);
    if (match === null)
      throw new Error(`${file}: an apiLoaders line of no generated form: ${JSON.stringify(lines[at])}`);
    lines[at] = lines[at].replace(/\(\) => import\("[^"]+"\)/, `() => Promise.resolve(codec${specifiers.length})`);
    specifiers.push(match[1]);
  }
  const paths = lines.filter((line) => CODEC_PATH.test(line)).length;
  if (specifiers.length === 0 || specifiers.length !== paths) {
    throw new Error(`${file}: apiLoaders loads ${specifiers.length} codecs where apiPaths names ${paths}`);
  }
  const rewritten = lines.join("\n");
  if (rewritten.includes("import(")) throw new Error(`${file}: an import( is left after the rewrite`);
  const imports = specifiers.map(
    (specifier, index) => `import * as codec${index} from ${JSON.stringify(specifier)};\n`,
  );
  return `${imports.join("")}${rewritten}`;
}
const NATIVE_CRC32C_END = "export function jsCRC32C(";

/**
 * The files facts 3 to 8 rewrite, each by its package and its path in it, in the order the plugin below rewrites them.
 * A build loads each one, so a build that loaded one of them under no rewrite (`requireDriverRewrites`) is a build of a
 * driver or a debug that moved the file.
 */
export const DRIVER_REWRITES = Object.freeze([
  "@platformatic/kafka/dist/protocol/crc32c.js",
  "@platformatic/kafka/dist/registries/confluent-schema-registry.js",
  "@platformatic/kafka/dist/apis/loaders.js",
  "@platformatic/kafka/dist/apis/lazy.js",
  "@platformatic/kafka/dist/ajv.js",
  "@platformatic/kafka/dist/protocol/murmur2.js",
  "debug/src/node.js",
]);

/**
 * Whether the build rewrote every file of `DRIVER_REWRITES`, `ran` being the ones it rewrote.
 *
 * @throws {Error} Naming each file it did not rewrite.
 */
export function requireDriverRewrites(ran) {
  const missing = DRIVER_REWRITES.filter((file) => !ran.has(file));
  if (missing.length > 0) {
    throw new Error(
      `The build loaded no ${missing.join(", ")}, so it rewrote none: a driver or debug upgrade moved a file facts 3 to 8 of build-steps.mjs rewrite, and the build must be measured again.`,
    );
  }
}

/**
 * Facts 3 to 8: the driver's two optional run-time loads and debug's one, removed from its source by exact text, the
 * codecs' dynamic imports made static and their `require()` removed by exact text, and the `createRequire` of ajv and
 * of mnemonist removed by exact text, so esbuild bundles what they load. Each rewrite adds its file of
 * `DRIVER_REWRITES` to `ran`.
 */
const optionalLoads = (ran) => ({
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
      ran.add(DRIVER_REWRITES[0]);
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
        ran.add(DRIVER_REWRITES[1]);
        return { contents: text, loader: "js" };
      },
    );
    esbuild.onLoad({ filter: /@platformatic[\\/]kafka[\\/]dist[\\/]apis[\\/]loaders\.js$/ }, (args) => {
      const contents = staticCodecLoaders(readFileSync(args.path, "utf8"), args.path);
      ran.add(DRIVER_REWRITES[2]);
      return { contents, loader: "js" };
    });
    esbuild.onLoad({ filter: /@platformatic[\\/]kafka[\\/]dist[\\/]apis[\\/]lazy\.js$/ }, (args) => {
      let text = readFileSync(args.path, "utf8");
      text = removeExactlyOnce(text, "import { createRequire } from 'node:module';\n", "", args.path);
      text = removeExactlyOnce(
        text,
        "    require ??= createRequire(import.meta.url);\n    return require(path + extension);\n",
        "    throw new Error(`${path} is loaded by import() in this build`);\n",
        args.path,
      );
      text = removeExactlyOnce(
        text,
        "// The sources are TypeScript files, which is how they are run by the tests\nconst extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';\n",
        "",
        args.path,
      );
      ran.add(DRIVER_REWRITES[3]);
      return { contents: text, loader: "js" };
    });
    esbuild.onLoad({ filter: /@platformatic[\\/]kafka[\\/]dist[\\/]ajv\.js$/ }, (args) => {
      let text = readFileSync(args.path, "utf8");
      text = removeExactlyOnce(text, "import { createRequire } from 'node:module';\n", "", args.path);
      text = removeExactlyOnce(text, "let require;\n", "", args.path);
      text = removeExactlyOnce(text, "    require ??= createRequire(import.meta.url);\n", "", args.path);
      ran.add(DRIVER_REWRITES[4]);
      return { contents: text, loader: "js" };
    });
    esbuild.onLoad({ filter: /@platformatic[\\/]kafka[\\/]dist[\\/]protocol[\\/]murmur2\.js$/ }, (args) => {
      let text = readFileSync(args.path, "utf8");
      text = removeExactlyOnce(text, "import { createRequire } from 'node:module';\n", "", args.path);
      text = removeExactlyOnce(text, "    const require = createRequire(import.meta.url);\n", "", args.path);
      ran.add(DRIVER_REWRITES[5]);
      return { contents: text, loader: "js" };
    });
    esbuild.onLoad({ filter: /[\\/]debug[\\/]src[\\/]node\.js$/ }, (args) => {
      const text = removeExactlyOnce(
        readFileSync(args.path, "utf8"),
        "const supportsColor = require('supports-color');",
        "const supportsColor = null;",
        args.path,
      );
      ran.add(DRIVER_REWRITES[6]);
      return { contents: text, loader: "js" };
    });
  },
});

/** The `@platformatic/kafka` version the package is measured against, which its package.json pins exactly. */
export const PLATFORMATIC_KAFKA_VERSION = "2.21.0";

/** The driver package the driver chunks hold. */
const DRIVER = "@platformatic/kafka";

/**
 * The most chunks that may hold the driver: one for each of its two entry points `loadPlatformatic()` imports and one
 * for what they share. A build that left the codecs' dynamic imports of fact 5 in place writes hundreds.
 */
const DRIVER_CHUNKS_MAX = 3;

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
 * The outputs that hold `@platformatic/kafka`, at most `DRIVER_CHUNKS_MAX` of them and each one the entry reaches only
 * through a dynamic import, which together hold one copy of it at `PLATFORMATIC_KAFKA_VERSION`, read from the package.json of the directory their inputs name
 * under `workingDir` (the directory the metafile's input paths are relative to).
 *
 * @returns {string[]} The driver chunks' output paths, sorted.
 * @throws {Error} Naming the outputs that hold the driver, or the copies or the version the chunks hold.
 */
export function requireDriverChunks(metafile, entryOutput, workingDir = here) {
  const statics = closure(metafile, [entryOutput], "import-statement");
  const dynamicStarts = [...statics].flatMap((output) =>
    metafile.outputs[output].imports
      .filter((edge) => !edge.external && edge.kind === "dynamic-import")
      .map((edge) => edge.path),
  );
  const lazy = [...closure(metafile, dynamicStarts, "import-statement")].filter((output) => !statics.has(output));
  const holders = Object.keys(metafile.outputs)
    .filter((output) => Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === DRIVER))
    .sort();
  const eager = holders.filter((output) => !lazy.includes(output));
  if (holders.length === 0 || eager.length > 0) {
    throw new Error(
      `Only chunks the entry reaches only through a dynamic import may hold ${DRIVER}, and at least one must; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}${eager.length === 0 ? "" : `, of which ${eager.join(", ")} not so`}.`,
    );
  }
  if (holders.length > DRIVER_CHUNKS_MAX) {
    throw new Error(
      `${DRIVER} is split into ${holders.length} chunks, where the build writes at most ${DRIVER_CHUNKS_MAX}: one for each of the driver's two entry points the adapter imports and one for what they share.`,
    );
  }
  const directories = [
    ...new Set(
      holders.flatMap((output) =>
        Object.keys(metafile.outputs[output].inputs)
          .filter((input) => packageOf(input) === DRIVER)
          .map((input) => packageDirectoryOf(input)),
      ),
    ),
  ];
  if (directories.length !== 1) {
    throw new Error(
      `The driver chunks ${holders.join(", ")} hold ${directories.length} copies of ${DRIVER}, where they must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== PLATFORMATIC_KAFKA_VERSION) {
    throw new Error(
      `The driver chunks ${holders.join(", ")} hold ${DRIVER} ${version}, where the package is measured against ${PLATFORMATIC_KAFKA_VERSION} exactly.`,
    );
  }
  return holders;
}

/** Builds the package into `outdir`, and writes esbuild's metafile to `metafile` when it is given. */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const entry = path.posix.parse(manifest.runtime.entry);
  if (entry.ext !== ".mjs") throw new Error(`runtime.entry must name an .mjs file: ${manifest.runtime.entry}.`);
  const rewritten = new Set();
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
    plugins: [builtinRequires, optionalLoads(rewritten)],
    // The notices and the checks read the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const entryOutput = Object.keys(result.metafile.outputs).find(
    (output) => result.metafile.outputs[output].entryPoint === "src/index.ts",
  );
  if (entryOutput === undefined) throw new Error("The metafile names no output for src/index.ts.");
  requireDriverRewrites(rewritten);
  refuseEntryClosure(result.metafile, entryOutput);
  requireDriverChunks(result.metafile, entryOutput);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

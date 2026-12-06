/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `mqtt-packet` 9.0.2's parser and the SDK included, bundled by esbuild's JS API into one ES module at the manifest's
 * `runtime.entry` under the output directory, and beside it, at the directory's root, THIRD_PARTY_NOTICES.txt with
 * the licence and notice files of every package the bundle includes (notices.mjs says how), and nothing else written
 * there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the bundle too.
 *
 * Three facts of the driver make the bundle one the pack step, the lock and admission take, each measured when the
 * build was first made (`mqtt-packet` 9.0.2, `readable-stream` 4.7.0, `debug` 4.4.3, esbuild 0.28.2):
 * 1. A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules, so
 *    esbuild writes no `__require` shim that would need `createRequire` at run time.
 * 2. `debug`'s optional load of `supports-color` (src/node.js, in a try) is removed from its source by exact text:
 *    the constant it assigns becomes null, so debug keeps its basic colour list, which matters only with `DEBUG` set,
 *    and the bundle carries neither `supports-color` nor the `has-flag` it reads the environment and argv through,
 *    whatever the install holds. The text must be found exactly once, or the build throws naming the file, so a
 *    driver upgrade that moves it fails the build instead of shipping a load.
 * 3. The bundle carries the driver's parser and none of its writer: the session loads `mqtt-packet/parser.js`, which
 *    reaches no writer module, and the build throws, naming each, when its metafile holds the package's root
 *    (mqtt.js) or either writer module (generate.js, writeToStream.js), so an import that would bring the writer into
 *    the artifact fails the build rather than ship a function that can write a PUBLISH.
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

/** `text` with the one occurrence of `from` replaced by `to`; throws, naming `file`, unless `from` occurs exactly once. */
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

/** Fact 2: debug's optional run-time load of supports-color, removed from its source by exact text. */
const optionalLoads = {
  name: "leave-out-optional-loads",
  setup(esbuild) {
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

/** Fact 3: the driver's modules the bundle must never carry, its root and its two writer modules. */
const WRITER_MODULES = /(^|\/)node_modules\/mqtt-packet\/(mqtt|generate|writeToStream)\.js$/;

/**
 * The inputs of `metafile` that are the driver's root or one of its writer modules.
 *
 * @throws {Error} Naming each such input, when there is one.
 */
export function refuseWriterModules(metafile) {
  const carried = Object.keys(metafile.inputs).filter((input) => WRITER_MODULES.test(input));
  if (carried.length > 0) {
    throw new Error(
      `The bundle would carry mqtt-packet's writer, which can write a PUBLISH: ${carried.join(", ")}. Import mqtt-packet/parser.js alone.`,
    );
  }
}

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
    // The notices and the writer check read the metafile, so it is always made; it is written out only for
    // `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  refuseWriterModules(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

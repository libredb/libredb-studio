/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API with code splitting into the manifest's `runtime.entry` under the output
 * directory and the chunks it imports under `chunks/` beside it, and at the directory's root THIRD_PARTY_NOTICES.txt
 * with the licence and notice files of every package the bundle includes (notices.mjs says how), and nothing else
 * written there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the bundle
 * too.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver, the
 * generated descriptor and the Arrow decoder are imported on the first open. Spark Connect is gRPC, spoken through
 * `@grpc/grpc-js` 1.14.7 and `@grpc/proto-loader` 0.8.1, which bring protobufjs and its helpers; its descriptor is the
 * generated JSON of Spark's vendored Spark Connect protos, and its results are Arrow IPC streams, read by `apache-arrow`
 * 21.2.0, which brings flatbuffers and tslib. Importing the SDK's gRPC entry (`@libredb/provider-sdk/grpc`) for any one
 * name brings the whole driver, since that entry imports grpc-js. So the record reaches src/wire.ts, the only module
 * that value-imports the client, and through it the gRPC client, the connection reader and the Arrow decoder, by one
 * literal relative `import("./wire")` when a session opens, and esbuild writes that module and everything only it
 * reaches into a chunk of its own. Four checks read the metafile after the build and before anything is written beside
 * the bundle, each throwing with what it found:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules` and
 *   no input of the SDK's gRPC entry, so importing the entry loads no driver and no Arrow.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds grpc-js, its version is 1.14.7
 *   exactly (read from the grpc-js package.json the chunk carries, since grpc-js reads its own version), and it also
 *   holds src/grpc-client.ts, src/connection-options.ts, src/proto/descriptor.ts and src/arrow.ts.
 * - `refuseDependencies`: the packages from under `node_modules` the whole bundle carries are exactly the reviewed set,
 *   `DRIVER_PACKAGES`; a new one, or one gone, is a reviewed change to this file and to notices.mjs.
 * - `requireGateModules`: the bundle carries src/grpc-client.ts, whose RPC allowlist names every call the package can
 *   send. Spark states no write gate (every write path is open), so the client is the one gate module.
 *
 * A CommonJS `require()` of a Node built-in becomes a static ES import of it, through two virtual modules, so esbuild
 * writes no `__require` shim that would need `createRequire` at run time (grpc-js and protobufjs are CommonJS).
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

/** A CommonJS `require` of a built-in becomes a static import of it. */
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

/** The grpc-js version the package is measured against, as the SDK's optional peer pins it. */
export const GRPC_JS_VERSION = "1.14.7";

/**
 * The packages from under `node_modules` the bundle carries, all in the driver chunk: the gRPC driver's set, which the
 * etcd, Oxia and Milvus packages' split builds read from their metafiles over the same driver at the same pins (grpc-js
 * 1.14.7, proto-loader 0.8.1, protobufjs 7.6.6, esbuild 0.28.2), and apache-arrow 21.2.0 with flatbuffers and tslib,
 * the two packages an esbuild bundle of the names the Arrow decoder imports from it carries (its json-with-bigint
 * dependency is not reached by those names). proto-loader's `yargs` is reached only by its command line, so the bundle
 * carries none of it.
 */
export const DRIVER_PACKAGES = Object.freeze([
  "@grpc/grpc-js",
  "@grpc/proto-loader",
  "@js-sdsl/ordered-map",
  "@protobufjs/aspromise",
  "@protobufjs/base64",
  "@protobufjs/codegen",
  "@protobufjs/eventemitter",
  "@protobufjs/fetch",
  "@protobufjs/float",
  "@protobufjs/path",
  "@protobufjs/pool",
  "@protobufjs/utf8",
  "apache-arrow",
  "flatbuffers",
  "lodash.camelcase",
  "long",
  "protobufjs",
  "tslib",
]);

/**
 * The package's own modules the driver chunk must hold: the gRPC client, the connection reader, the descriptor and the
 * Arrow decoder.
 */
const CHUNK_MODULES = ["src/grpc-client.ts", "src/connection-options.ts", "src/proto/descriptor.ts", "src/arrow.ts"];

/** The package's modules every bundle must carry: the gRPC client's RPC allowlist. */
const GATE_MODULES = ["src/grpc-client.ts"];

/**
 * The SDK's gRPC entry, by the path an input of it has: `src/grpc/` in the workspace form, `dist/grpc/` in the
 * published form, where the SDK's pack writes every module only the gRPC entry imports. A gRPC module the pack put
 * in a shared chunk would still reach `@grpc/grpc-js`, an input from under `node_modules` the same check refuses.
 */
const SDK_GRPC = /(^|\/)(provider-sdk|@libredb\/provider-sdk)\/(src|dist)\/grpc\//;

/** The `node_modules` package an input belongs to, by its last `node_modules/<name>` or `@scope/<name>`, or undefined. */
function packageOf(input) {
  const segments = input.split("/");
  const at = segments.lastIndexOf("node_modules");
  if (at === -1) return undefined;
  return segments.slice(at + 1, at + (segments[at + 1].startsWith("@") ? 3 : 2)).join("/");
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

/** The inputs of `outputs`, each with the output that holds it. */
function inputsOf(metafile, outputs) {
  return [...outputs].flatMap((output) =>
    Object.keys(metafile.outputs[output].inputs).map((input) => ({ output, input })),
  );
}

/**
 * Whether the outputs `entryOutput` reaches by static imports hold no input from under `node_modules` other than the
 * SDK's published form (`isSdkInput`) and no input of the SDK's gRPC entry.
 *
 * @throws {Error} Naming each such input and the output that holds it, when there is one.
 */
export function refuseEntryClosure(metafile, entryOutput) {
  const found = inputsOf(metafile, closure(metafile, [entryOutput], "import-statement")).filter(
    ({ input }) => (input.includes("node_modules/") && !isSdkInput(input)) || SDK_GRPC.test(input),
  );
  if (found.length > 0) {
    throw new Error(
      `The entry's static closure would load a gRPC module or a package on import: ${found.map(({ output, input }) => `${input} (in ${output})`).join(", ")}. Only the chunk the session's open imports may hold the driver.`,
    );
  }
}

/**
 * Whether exactly one output that the entry reaches only through a dynamic import holds grpc-js, at `GRPC_JS_VERSION`
 * as the grpc-js package.json among its inputs states (read under `workingDir`, the directory the metafile's input
 * paths are relative to), with the gRPC client, the connection reader, the descriptor and the Arrow decoder beside it.
 *
 * @throws {Error} Naming what the chunk lacks, the version it holds, or the outputs that hold grpc-js.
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
    Object.keys(metafile.outputs[output].inputs).some((input) => packageOf(input) === "@grpc/grpc-js"),
  );
  if (holders.length !== 1 || !lazy.includes(holders[0])) {
    throw new Error(
      `Exactly one chunk the entry reaches only through a dynamic import must hold @grpc/grpc-js; it is held by ${holders.length === 0 ? "no output" : holders.join(", ")}.`,
    );
  }
  const [chunk] = holders;
  const inputs = Object.keys(metafile.outputs[chunk].inputs);
  const missing = CHUNK_MODULES.filter((module) => !inputs.includes(module));
  if (missing.length > 0) {
    throw new Error(
      `The driver chunk ${chunk} would not hold ${missing.join(" and ")}: the gRPC client, the connection reader, the descriptor and the Arrow decoder load only with the driver.`,
    );
  }
  const manifest = inputs.find((input) => packageOf(input) === "@grpc/grpc-js" && input.endsWith("/package.json"));
  if (manifest === undefined) {
    throw new Error(`The driver chunk ${chunk} holds no @grpc/grpc-js package.json, so its version cannot be read.`);
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, manifest), "utf8")).version;
  if (version !== GRPC_JS_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds @grpc/grpc-js ${version}, where the package is measured against ${GRPC_JS_VERSION} exactly.`,
    );
  }
}

/**
 * Whether the packages from under `node_modules` the bundle carries are exactly `DRIVER_PACKAGES`, the SDK, in
 * either form, aside.
 *
 * @throws {Error} Naming each package outside the set and each package of the set the bundle no longer carries.
 */
export function refuseDependencies(metafile) {
  const carried = new Set(
    Object.keys(metafile.inputs)
      .map(packageOf)
      .filter((name) => name !== undefined && name !== "@libredb/provider-sdk"),
  );
  const extra = [...carried]
    .filter((name) => !DRIVER_PACKAGES.includes(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const gone = DRIVER_PACKAGES.filter((name) => !carried.has(name));
  if (extra.length > 0 || gone.length > 0) {
    const parts = [
      ...(extra.length > 0 ? [`would carry ${extra.join(", ")}, outside the driver's reviewed set`] : []),
      ...(gone.length > 0 ? [`would no longer carry ${gone.join(", ")}`] : []),
    ];
    throw new Error(
      `The bundle ${parts.join(", and ")}. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.`,
    );
  }
}

/**
 * Whether `metafile` holds the gRPC client.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireGateModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = GATE_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}: the gRPC client's RPC allowlist names every call the package can send, so the bundle must carry it.`,
    );
  }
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
    splitting: true,
    outdir: path.join(outdir, entry.dir),
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    // The package's own compile settings, never a tsconfig.json above the package.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    plugins: [builtinRequires],
    // The notices and the four checks read the metafile, so it is always made; it is written out only for
    // `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const entryOutput = Object.keys(result.metafile.outputs).find(
    (output) => result.metafile.outputs[output].entryPoint === "src/index.ts",
  );
  if (entryOutput === undefined) throw new Error("The metafile names no output for src/index.ts.");
  refuseEntryClosure(result.metafile, entryOutput);
  requireDriverChunk(result.metafile, entryOutput);
  refuseDependencies(result.metafile);
  requireGateModules(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

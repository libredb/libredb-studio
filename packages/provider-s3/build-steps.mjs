/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API with code splitting into the manifest's `runtime.entry` under the output
 * directory and the chunks it imports under `chunks/` beside it, and at the directory's root THIRD_PARTY_NOTICES.txt
 * with the licence and notice files of every package the bundle includes (notices.mjs says how), and nothing else
 * written there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the bundle
 * too.
 *
 * THE DRIVER. The object preview reads Parquet through hyparquet 1.34.3 and its codecs through hyparquet-compressors
 * 1.1.4, which brings fzstd and hysnappy, all four pure JavaScript (hysnappy holds an inline WebAssembly module), all
 * MIT, and all declared in the package's dependencies at the versions the preview is measured against. hyparquet is
 * imported by its `./src/*.js` export, `hyparquet/src/index.js`, never its root: under Node.js the root export resolves
 * to src/node.js, which imports `fs` for a file reader the package never calls.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first Parquet preview. src/preview-parquet.ts is the only module that value-imports the driver, by
 * two literal dynamic imports, so esbuild writes hyparquet into one chunk and hyparquet-compressors with fzstd and
 * hysnappy into another, each reached only through a dynamic import. Five checks read the metafile after the build and
 * before the notices are written, each throwing with what it found:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunks`: every output that holds a driver package is reached only through a dynamic import, and the
 *   bundle holds exactly one copy of hyparquet and of hyparquet-compressors, each at its version in `DRIVER_VERSIONS`,
 *   read from the package.json in the directory its inputs name.
 * - `refuseDependencies`: the packages from under `node_modules` the whole bundle carries are exactly the driver's
 *   reviewed set, `DRIVER_PACKAGES`; a new one, or one gone, is a reviewed change to this file and to notices.mjs.
 * - `refuseFileReads`: no output imports the file system (`fs`, `fs/promises`, bare or under `node:`), since the
 *   package opens no local file, as its declaration's `opensLocalFile: false` states.
 * - `requireReadOnlyModules`: the bundle carries what makes the package read only by structure:
 *   src/console/commands.ts, the console's closed command table, every command a read; src/client.ts, the client
 *   whose operations are GET and HEAD only; and src/agent-statement.ts, the agent's closed table of six metadata reads.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's
 * own would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { isSdkInput, renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

const here = path.dirname(fileURLToPath(import.meta.url));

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

/** The versions the object preview is measured against, as the package's dependencies pin them exactly. */
export const DRIVER_VERSIONS = Object.freeze({ hyparquet: "1.34.3", "hyparquet-compressors": "1.1.4" });

/**
 * The packages from under `node_modules` the bundle carries, all in the driver chunks: hyparquet, hyparquet-compressors
 * and the two packages it brings, fzstd 0.1.1 and hysnappy 1.1.1, read from the metafile of a split build of the
 * preview's two dynamic imports when the package was first measured (esbuild 0.28.2).
 */
export const DRIVER_PACKAGES = Object.freeze(["fzstd", "hyparquet", "hyparquet-compressors", "hysnappy"]);

/** The package's modules every bundle must carry: the command table, the GET and HEAD client, the agent's reads. */
const READ_ONLY_MODULES = ["src/console/commands.ts", "src/client.ts", "src/agent-statement.ts"];

/** The Node.js modules that open local files, which no output may import. */
const FILE_MODULES = Object.freeze(["fs", "node:fs", "fs/promises", "node:fs/promises"]);

/**
 * The `node_modules` package an input belongs to, by its last `node_modules/<name>` or `@scope/<name>`, or
 * undefined.
 */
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

/** The inputs of `outputs`, each with the output that holds it. */
function inputsOf(metafile, outputs) {
  return [...outputs].flatMap((output) =>
    Object.keys(metafile.outputs[output].inputs).map((input) => ({ output, input })),
  );
}

/**
 * Whether the outputs `entryOutput` reaches by static imports hold no input from under `node_modules` other than the
 * SDK's published form (`isSdkInput`).
 *
 * @throws {Error} Naming each such input and the output that holds it, when there is one.
 */
export function refuseEntryClosure(metafile, entryOutput) {
  const found = inputsOf(metafile, closure(metafile, [entryOutput], "import-statement")).filter(
    ({ input }) => input.includes("node_modules/") && !isSdkInput(input),
  );
  if (found.length > 0) {
    throw new Error(
      `The entry's static closure would load a package on import: ${found.map(({ output, input }) => `${input} (in ${output})`).join(", ")}. Only the chunks the first Parquet preview imports may hold the driver.`,
    );
  }
}

/**
 * Whether every output holding a driver package is one the entry reaches only through a dynamic import, and the bundle
 * holds exactly one copy of each package of `DRIVER_VERSIONS` at its version, read from the package.json of the
 * directory its inputs name under `workingDir` (the directory the metafile's input paths are relative to).
 *
 * @throws {Error} Naming the output a driver package is held in that the entry reaches statically or does not reach
 *   at all, the package the bundle does not hold or holds twice, or the chunk holding another version.
 */
export function requireDriverChunks(metafile, entryOutput, workingDir = here) {
  const statics = closure(metafile, [entryOutput], "import-statement");
  const dynamicStarts = [...statics].flatMap((output) =>
    metafile.outputs[output].imports
      .filter((edge) => !edge.external && edge.kind === "dynamic-import")
      .map((edge) => edge.path),
  );
  const lazy = closure(metafile, dynamicStarts, "import-statement");
  for (const [output, entry] of Object.entries(metafile.outputs)) {
    const held = [
      ...new Set(
        Object.keys(entry.inputs)
          .map(packageOf)
          .filter((name) => DRIVER_PACKAGES.includes(name)),
      ),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (held.length > 0 && (statics.has(output) || !lazy.has(output))) {
      const reach = statics.has(output) ? "reaches by a static import" : "does not reach";
      throw new Error(
        `The driver packages ${held.join(", ")} are held by ${output}, which the entry ${reach}: only a chunk the first Parquet preview imports may hold the driver.`,
      );
    }
  }
  for (const [name, measured] of Object.entries(DRIVER_VERSIONS)) {
    const holders = inputsOf(metafile, Object.keys(metafile.outputs)).filter(({ input }) => packageOf(input) === name);
    const directories = [...new Set(holders.map(({ input }) => packageDirectoryOf(input)))];
    if (directories.length === 0) throw new Error(`The bundle holds no ${name}, which the Parquet preview imports.`);
    if (directories.length > 1) {
      throw new Error(`The bundle holds ${directories.length} copies of ${name}, where it must hold exactly one.`);
    }
    const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
    if (version !== measured) {
      throw new Error(
        `The driver chunk ${holders[0].output} holds ${name} ${version}, where the package is measured against ${measured} exactly.`,
      );
    }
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
 * Whether no output imports a module of `FILE_MODULES`, the imports an output leaves to the runtime.
 *
 * @throws {Error} Naming each output and the file module it imports, when there is one.
 */
export function refuseFileReads(metafile) {
  const found = Object.entries(metafile.outputs).flatMap(([output, entry]) =>
    entry.imports
      .filter((edge) => edge.external && FILE_MODULES.includes(edge.path))
      .map((edge) => `${output} imports ${edge.path}`),
  );
  if (found.length > 0) {
    throw new Error(
      `The bundle would open local files: ${found.join(", ")}. The package opens no local file (opensLocalFile: false), so no output may import the file system.`,
    );
  }
}

/**
 * Whether `metafile` holds the command table, the GET and HEAD client and the agent's closed table of reads.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireReadOnlyModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = READ_ONLY_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}: the console's closed command table, the client of GET and HEAD operations and the agent's closed table of six reads keep every request a read, so the entry must reach all three.`,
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
    // Every provider package's build minifies, and keeps the names of classes and functions, which a class's `name`
    // and a thrown error's stack read.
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
    // The notices and the five checks read the metafile, so it is always made; it is written out only for
    // `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const entryOutput = Object.keys(result.metafile.outputs).find(
    (output) => result.metafile.outputs[output].entryPoint === "src/index.ts",
  );
  if (entryOutput === undefined) throw new Error("The metafile names no output for src/index.ts.");
  refuseEntryClosure(result.metafile, entryOutput);
  requireDriverChunks(result.metafile, entryOutput);
  refuseDependencies(result.metafile);
  refuseFileReads(result.metafile);
  requireReadOnlyModules(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

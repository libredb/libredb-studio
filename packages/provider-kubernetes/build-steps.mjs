/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API, minified with names kept, into the manifest's `runtime.entry` under the output
 * directory, and at the directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of every package
 * the bundle includes (notices.mjs says how), and nothing else written there. esbuild's default for legal comments is
 * kept, so a licence banner an input carries stays in the bundle too.
 *
 * THE ONE DEPENDENCY. The package reads and writes YAML through yaml, declared at 2.9.1 exactly in the package's
 * devDependencies (ISC, no dependency of its own), since the bundle carries it and nothing loads it from the package's
 * install at run time: the YAML view writes an object's YAML with it, and the kubeconfig importer reads a pasted
 * kubeconfig with it. The importer is a function of the package's function table, which Studio calls synchronously, so
 * yaml cannot wait in a chunk a dynamic import loads: the entry holds it, and the build writes one output and no chunk.
 *
 * YAML'S ES MODULE BUILD. yaml ships two builds: a CommonJS build for Node.js, which its exports map's `node`
 * condition names, and an ES module build, which the `default` condition names (`browser/index.js`). esbuild bundling
 * for Node.js picks the `node` condition, and that build reads the process: it requires `process` and `buffer`. The ES
 * module build imports nothing and names no `process`, so it reads nothing of the process the package runs in.
 * `yamlModuleBuild` resolves every import of `yaml` to the ES module build's `browser/index.js`, found beside the
 * package.json of the yaml the package resolves.
 *
 * The checks read the metafile once esbuild has written the bundle and before the notices are written, each throwing
 * with what it found, so a refused build leaves the bundle it refused and no notices beside it:
 * - `refuseDependencies`: the packages from under `node_modules` the bundle carries are exactly `BUNDLED_PACKAGES`,
 *   yaml alone; a new one, or yaml gone, is a reviewed change to this file and to notices.mjs.
 * - `requireDriverVersion`: the bundle holds exactly one copy of yaml, at `DRIVER_VERSION` exactly, read from the
 *   package.json in the directory its inputs name.
 * - `refuseRuntimeReads`: no input of yaml imports a Node.js built-in, and no input of yaml names `process` as a word
 *   of its text, so the bundled build is one that reads nothing of the process.
 * - `refuseExternals`: every import an output leaves to the runtime names a Node.js built-in, so the bundle meets
 *   Studio's admission rule, which refuses every bare specifier a package's modules import. The built-in list read
 *   here is the running Node.js's own; Studio's admission judges against its own committed list.
 * - `requireReadOnlyModules`: the bundle carries what keeps every request a read: src/request-policy.ts, which admits
 *   GET and the three self reviews only, on the final method, path and query; src/client.ts, the one module that
 *   builds the transport and sends every request through the policy; and src/commands.ts, the console's closed table
 *   of read commands.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's
 * own would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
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

/** The yaml version the YAML view and the importer are measured against, as the package's devDependencies pin it. */
export const DRIVER_VERSION = "2.9.1";

/** The packages from under `node_modules` the bundle carries: yaml, which has no dependency of its own. */
export const BUNDLED_PACKAGES = Object.freeze(["yaml"]);

/** The package's modules every bundle must carry: the request policy, the client and the command table. */
const READ_ONLY_MODULES = ["src/request-policy.ts", "src/client.ts", "src/commands.ts"];

/** A read of the process, as a whole word of an input's text. */
const PROCESS_WORD = /\bprocess\b/;

/**
 * The esbuild rule that resolves every import of `yaml` to yaml's ES module build: `browser/index.js` in the directory
 * of the yaml package.json that Node.js resolution finds from the importing module's directory (the exports map
 * exports `./package.json`).
 */
export const yamlModuleBuild = {
  name: "yaml-module-build",
  setup(esbuild) {
    esbuild.onResolve({ filter: /^yaml$/ }, (args) => {
      const manifest = createRequire(path.join(args.resolveDir, "noop.js")).resolve("yaml/package.json");
      return { path: path.join(path.dirname(manifest), "browser", "index.js") };
    });
  },
};

/**
 * The `node_modules` package an input belongs to, by its last `node_modules/<name>` or `@scope/<name>`, or undefined.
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

/** The inputs of `metafile` that belong to yaml. */
function yamlInputs(metafile) {
  return Object.keys(metafile.inputs).filter((input) => packageOf(input) === "yaml");
}

/** Whether `specifier` names a Node.js built-in, bare or under `node:`. */
function isBuiltin(specifier) {
  return builtins.has(specifier.startsWith("node:") ? specifier.slice(5) : specifier);
}

/**
 * Whether the packages from under `node_modules` the bundle carries are exactly `BUNDLED_PACKAGES`, the SDK, in
 * either form, aside.
 *
 * @throws {Error} Naming each package outside the set, and yaml when the bundle no longer carries it.
 */
export function refuseDependencies(metafile) {
  const carried = new Set(
    Object.keys(metafile.inputs)
      .map(packageOf)
      .filter((name) => name !== undefined && name !== "@libredb/provider-sdk"),
  );
  const extra = [...carried]
    .filter((name) => !BUNDLED_PACKAGES.includes(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const gone = BUNDLED_PACKAGES.filter((name) => !carried.has(name));
  if (extra.length > 0 || gone.length > 0) {
    const parts = [
      ...(extra.length > 0 ? [`would carry ${extra.join(", ")}, outside its reviewed set, yaml alone`] : []),
      ...(gone.length > 0 ? [`would no longer carry ${gone.join(", ")}`] : []),
    ];
    throw new Error(
      `The bundle ${parts.join(", and ")}. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.`,
    );
  }
}

/**
 * Whether the bundle holds exactly one copy of yaml, at `DRIVER_VERSION`, read from the package.json of the directory
 * its inputs name under `workingDir` (the directory the metafile's input paths are relative to).
 *
 * @throws {Error} Naming the version and the output holding it, or the count of copies, or that there is none.
 */
export function requireDriverVersion(metafile, workingDir = here) {
  const inputs = yamlInputs(metafile);
  const directories = [...new Set(inputs.map(packageDirectoryOf))];
  if (directories.length === 0) {
    throw new Error("The bundle holds no yaml, which the YAML view and the kubeconfig importer read with.");
  }
  if (directories.length > 1) {
    throw new Error(`The bundle holds ${directories.length} copies of yaml, where it must hold exactly one.`);
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== DRIVER_VERSION) {
    const holder = Object.keys(metafile.outputs).find((output) =>
      Object.hasOwn(metafile.outputs[output].inputs, inputs[0]),
    );
    throw new Error(
      `The bundle holds yaml ${version} in ${holder}, where the package is measured against ${DRIVER_VERSION} exactly.`,
    );
  }
}

/**
 * Whether no input of yaml imports a Node.js built-in or names `process` in its text, each input read from
 * `workingDir` (the directory the metafile's input paths are relative to). The rule reads the text, so a string or a
 * comment holding the word fails the build too, for a person to read.
 *
 * @throws {Error} Naming each such input and what it imports or names.
 */
export function refuseRuntimeReads(metafile, workingDir = here) {
  const found = [];
  for (const input of yamlInputs(metafile)) {
    for (const edge of metafile.inputs[input].imports) {
      if (isBuiltin(edge.path)) found.push(`${input} imports ${edge.path}`);
    }
    if (PROCESS_WORD.test(readFileSync(path.resolve(workingDir, input), "utf8"))) found.push(`${input} names process`);
  }
  if (found.length > 0) {
    throw new Error(
      `The bundle would read the process from yaml: ${found.join(", ")}. Only yaml's ES module build, which reads nothing of the process, may be bundled.`,
    );
  }
}

/**
 * Whether every import an output leaves to the runtime (esbuild's external edges) names a Node.js built-in.
 *
 * @throws {Error} Naming each such specifier and the output that imports it.
 */
export function refuseExternals(metafile) {
  const found = Object.entries(metafile.outputs).flatMap(([output, entry]) =>
    entry.imports.filter((edge) => edge.external && !isBuiltin(edge.path)).map((edge) => `${edge.path} (in ${output})`),
  );
  if (found.length > 0) {
    throw new Error(
      `The bundle would import ${found.join(", ")}, which is no Node.js built-in: Studio's admission refuses every bare specifier a package imports, and the package's one output imports nothing else.`,
    );
  }
}

/**
 * Whether `metafile` holds the request policy, the client and the command table.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireReadOnlyModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = READ_ONLY_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}: the request policy admits only reads, the client sends every request through it, and the command table holds only read commands, so the entry must reach all three.`,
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
    outdir: path.join(outdir, entry.dir),
    entryNames: "[name]",
    outExtension: { ".js": ".mjs" },
    plugins: [yamlModuleBuild],
    // The package's own compile settings, never a tsconfig.json above the package.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    // The notices and the five checks read the metafile, so it is always made; it is written out only for
    // `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  refuseDependencies(result.metafile);
  requireDriverVersion(result.metafile);
  refuseRuntimeReads(result.metafile);
  refuseExternals(result.metafile);
  requireReadOnlyModules(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

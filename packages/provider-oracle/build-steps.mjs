/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `oracledb` 26.0.0 and the SDK included, bundled by esbuild's JS API with code splitting into the manifest's
 * `runtime.entry` under the output directory and the chunks it imports under `chunks/` beside it; beside the entry, at
 * `dist/oracledb/thick-addon.cjs`, Thick mode's loader (native/thick-addon.cjs, copied unchanged) and the driver's
 * Thick mode addon of each target the manifest's `runtime.native` declares, at the `file` the target names; and at the
 * directory's root THIRD_PARTY_NOTICES.txt with the licence and notice files of every package the bundle includes
 * (notices.mjs says how). Nothing else is written there. esbuild's default for legal comments is kept, so a licence
 * banner an input carries stays in the bundle too.
 *
 * The boot budget rule (G10): the entry holds the record, the manifest and the function table, and the driver is
 * imported on the first open. So the record reaches src/session.ts by one literal relative `import("./session")` in its
 * open, and esbuild writes the session, src/thick-mode.ts (the session's other driver importer) and everything only
 * they reach into a chunk of its own, the driver and the import of Thick mode's loader among them. Three checks read
 * the metafile once esbuild has written the bundle and before the loader, the addons and the notices are written, each
 * throwing with what it found, so a refused build leaves the bundle it refused and nothing beside it:
 * - `refuseEntryClosure`: the outputs the entry reaches by static imports hold no input from under `node_modules`, so
 *   importing the entry loads no driver.
 * - `requireDriverChunk`: exactly one output reached only through a dynamic import holds oracledb, at
 *   `ORACLEDB_VERSION` exactly, read from the package.json in the directory its inputs name, and src/session.ts and
 *   src/thick-mode.ts beside it.
 * - `requireThickLoaderImport`: that chunk alone imports Thick mode's loader, and its literal resolved from the chunk's
 *   directory is the file the build writes.
 *
 * Two facts of the driver make the bundle one the pack step, the lock and admission take, each measured when the build
 * was first made (`oracledb` 26.0.0, esbuild 0.28.2):
 * 1. The driver is CommonJS, and a CommonJS `require()` of a Node built-in becomes a static ES import of it, through
 *    two virtual modules, so esbuild writes no `__require` shim that would need `createRequire` at run time.
 * 2. The driver's one run-time load is replaced in its source by exact text: `_initCLib` in lib/oracledb.js, which
 *    loads Thick mode's native binary through `require` (or webpack's `__non_webpack_require__`) from paths beside
 *    `__dirname`. Its body calls Thick mode's loader instead, which the driver chunk imports statically by the literal
 *    `../oracledb/thick-addon.cjs` through a virtual module, kept external, which the lock records and the import
 *    closure admits as a relative path inside the package; a load the loader refuses is raised as the driver's own
 *    NJS-045, the error its search raised for a binary it could not load. So the bundle holds no computed load, no
 *    `__dirname` and no webpack probe, and Thin mode, the package's default, loads nothing. The function's first line
 *    and the comment line after it must each be found exactly once, or the build throws naming the file, so a driver
 *    upgrade that moves them fails the build instead of shipping its own search.
 *
 * The addons are copied, never rebuilt: node-oracledb ships every platform's addon in its one npm package, under
 * build/Release, so the build checks the installed driver's version against the manifest's `runtime.native`, refuses
 * an addon there the manifest does not declare and a declared one the driver does not hold, each naming it, and copies
 * each declared addon unchanged. The manifest declares glibc alone on Linux, since the addons and Oracle Instant Client
 * are built for it. Admission admits the addons in Studio's bundled providers directory alone
 * (src/lib/provider-host/admission.ts, step 8), and a channel that ships one platform keeps only its own
 * (scripts/bundled-providers.ts, `--native-target`).
 *
 * The driver's source as the install holds it is what the bundle takes, so Studio's patch of it reaches the shipped
 * bundle: the install applies the repository's root patches/oracledb@26.0.0.patch, the package keeps a byte copy of it
 * at its own patches/oracledb@26.0.0.patch, and the build test holds that the installed driver carries every hunk of
 * the package's copy.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's
 * own would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { isSdkInput, renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

/**
 * The literal the driver chunk imports Thick mode's loader by, relative to the chunk's directory, `chunks/` beside the
 * entry (`chunkNames` below): the loader is written at `oracledb/thick-addon.cjs` beside the entry
 * (`THICK_ADDON_TARGET`), and `requireThickLoaderImport` holds the two in step on every build.
 */
export const THICK_ADDON_SPECIFIER = "../oracledb/thick-addon.cjs";

/** Where the build writes Thick mode's loader, relative to the entry's directory, with the addons beside it. */
const THICK_ADDON_TARGET = "oracledb/thick-addon.cjs";

/** The package's loader of the addon, which the build copies beside the bundle. */
const THICK_ADDON_LOADER = "native/thick-addon.cjs";

/** The specifier the replaced `_initCLib` requires, which a virtual module answers with the loader's import. */
const THICK_ADDON_MODULE = "libredb-thick-addon:";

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

const INIT_CLIB_START = "function _initCLib(options) {";
const INIT_CLIB_END = "\n// top-level functions\n";

/**
 * Fact 2: `_initCLib`'s whole body, up to the comment line that follows the function, becomes a call of Thick mode's
 * loader, a refusal of which is the driver's NJS-045 with the loader's words; throws, naming `file`, unless each marker
 * occurs exactly once and in order. `errors` is the driver's own module, which lib/oracledb.js requires at its top.
 */
export function loadThickModeFromPackage(text, file) {
  const start = indexOfExactlyOnce(text, INIT_CLIB_START, file);
  const end = indexOfExactlyOnce(text, INIT_CLIB_END, file);
  if (end < start) throw new Error(`${file}: ${JSON.stringify(INIT_CLIB_END)} precedes _initCLib`);
  const body = [
    `  const loadThickAddon = require(${JSON.stringify(THICK_ADDON_MODULE)}).default;`,
    "  try {",
    "    return loadThickAddon();",
    "  } catch (err) {",
    "    errors.throwErr(errors.ERR_CANNOT_LOAD_BINARY, `\\n  ${err.message}\\n`);",
    "  }",
  ].join("\n");
  return `${text.slice(0, start)}${INIT_CLIB_START}\n${body}\n}\n${text.slice(end)}`;
}

const thickMode = {
  name: "load-thick-mode-from-package",
  setup(esbuild) {
    esbuild.onLoad({ filter: /[\\/]oracledb[\\/]lib[\\/]oracledb\.js$/ }, (args) => ({
      contents: loadThickModeFromPackage(readFileSync(args.path, "utf8"), args.path),
      loader: "js",
    }));
    // The replaced body's require is answered by a virtual ES module that imports the loader by its literal, kept
    // external, so the driver chunk holds a static import of the file the build writes beside the entry.
    esbuild.onResolve({ filter: /^libredb-thick-addon:$/ }, () => ({
      path: THICK_ADDON_MODULE,
      namespace: "thick-addon",
    }));
    esbuild.onLoad({ filter: /.*/, namespace: "thick-addon" }, () => ({
      contents: `import loadThickAddon from ${JSON.stringify(THICK_ADDON_SPECIFIER)};\nexport default loadThickAddon;\n`,
      loader: "js",
    }));
    esbuild.onResolve({ filter: /^\.\.\/oracledb\/thick-addon\.cjs$/, namespace: "thick-addon" }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

/** The installed driver as the package resolves it: its directory and its package.json's version. */
export function installedDriver(packageDir = here) {
  const manifestFile = createRequire(path.join(packageDir, "package.json")).resolve("oracledb/package.json");
  return { directory: path.dirname(manifestFile), version: JSON.parse(readFileSync(manifestFile, "utf8")).version };
}

/**
 * The copy of each addon the manifest's `runtime.native` declares, `{ from, to }` with `from` the addon's file name in
 * the installed driver's build/Release and `to` the target's `file`, once `addons`, the `.node` file names there, and
 * `version`, the installed driver's, are checked against `native`: the one declared package, at the installed version,
 * every addon there declared and every declared addon there.
 *
 * @throws {Error} Naming the version, the first undeclared addon or the first declared addon the driver does not hold.
 */
export function addonsToCopy(addons, version, native) {
  const [declared] = native;
  if (declared.version !== version) {
    throw new Error(
      `${declared.package}@${version} is installed, and the manifest's runtime.native declares ${declared.version}.`,
    );
  }
  const copies = declared.targets.map((target) => ({ from: path.posix.basename(target.file), to: target.file }));
  for (const addon of addons) {
    if (!copies.some((copy) => copy.from === addon)) {
      throw new Error(
        `${addon} is an addon of the installed driver, and the manifest's runtime.native does not declare it.`,
      );
    }
  }
  for (const copy of copies) {
    if (!addons.includes(copy.from)) {
      throw new Error(
        `${copy.from} is declared in the manifest's runtime.native, and the installed driver holds no such addon.`,
      );
    }
  }
  return copies;
}

/** The `.node` file names in the installed driver's build/Release. */
function installedAddons(driver) {
  return readdirSync(path.join(driver.directory, "build", "Release")).filter((name) => name.endsWith(".node"));
}

/** The `oracledb` version the package is measured against, which its package.json pins exactly. */
export const ORACLEDB_VERSION = "26.0.0";

/** The driver package the driver chunk holds. */
const DRIVER = "oracledb";

/** The package's own modules the driver chunk must hold: the session and Thick mode, which alone import the driver. */
const DRIVER_SIDE = ["src/session.ts", "src/thick-mode.ts"];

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
 * The one output that the entry reaches only through a dynamic import and that holds `oracledb`, at
 * `ORACLEDB_VERSION`, read from the package.json of the directory its inputs name under `workingDir` (the directory the
 * metafile's input paths are relative to), with the session and Thick mode beside it.
 *
 * @returns {string} The driver chunk's output path.
 * @throws {Error} Naming the outputs that hold the driver, the module of the session's side the chunk lacks, or the
 *   copies or the version it holds.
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
  for (const own of DRIVER_SIDE) {
    if (!inputs.includes(own)) {
      throw new Error(
        `The driver chunk ${chunk} would not hold ${own}: the session and Thick mode load only with the driver.`,
      );
    }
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
  if (version !== ORACLEDB_VERSION) {
    throw new Error(
      `The driver chunk ${chunk} holds ${DRIVER} ${version}, where the package is measured against ${ORACLEDB_VERSION} exactly.`,
    );
  }
  return chunk;
}

/**
 * Whether the driver chunk, alone of the outputs, imports Thick mode's loader by `THICK_ADDON_SPECIFIER`, and the
 * literal resolved from the chunk's own directory (output paths are relative to `workingDir`) is `loaderTarget`, where
 * the build writes the loader. esbuild writes an external specifier as it is given, whichever output holds it, so this
 * is what keeps the literal and the chunk's directory in step, and the loader off the entry's import.
 *
 * @throws {Error} Naming the outputs that import the loader, or where the literal resolves from the driver chunk.
 */
export function requireThickLoaderImport(metafile, driverChunk, loaderTarget, workingDir = here) {
  const importers = Object.keys(metafile.outputs).filter((output) =>
    metafile.outputs[output].imports.some((edge) => edge.external === true && edge.path === THICK_ADDON_SPECIFIER),
  );
  if (importers.length !== 1 || importers[0] !== driverChunk) {
    throw new Error(
      `Thick mode's loader ${THICK_ADDON_SPECIFIER} must be imported by the driver chunk ${driverChunk} alone; it is imported by ${importers.length === 0 ? "no output" : importers.join(", ")}.`,
    );
  }
  const resolved = path.resolve(path.dirname(path.resolve(workingDir, driverChunk)), THICK_ADDON_SPECIFIER);
  if (resolved !== path.resolve(loaderTarget)) {
    throw new Error(
      `The driver chunk ${driverChunk} imports Thick mode's loader as ${THICK_ADDON_SPECIFIER}, which resolves to ${resolved}, where the build writes it at ${path.resolve(loaderTarget)}.`,
    );
  }
}

/**
 * Builds the package into `outdir`, and writes esbuild's metafile to `metafile` when it is given.
 *
 * @param {{ outdir: string, metafile?: string }} options
 */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const driver = installedDriver(here);
  const copies = addonsToCopy(installedAddons(driver), driver.version, manifest.runtime.native);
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
    plugins: [builtinRequires, thickMode],
    // The notices and the checks read the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const loaderTarget = path.join(outdir, entry.dir, ...THICK_ADDON_TARGET.split("/"));
  const entryOutput = Object.keys(result.metafile.outputs).find(
    (output) => result.metafile.outputs[output].entryPoint === "src/index.ts",
  );
  if (entryOutput === undefined) throw new Error("The metafile names no output for src/index.ts.");
  refuseEntryClosure(result.metafile, entryOutput);
  const driverChunk = requireDriverChunk(result.metafile, entryOutput);
  requireThickLoaderImport(result.metafile, driverChunk, loaderTarget);
  // Thick mode's loader, and each declared addon beside it, unchanged.
  mkdirSync(path.dirname(loaderTarget), { recursive: true });
  copyFileSync(path.join(here, ...THICK_ADDON_LOADER.split("/")), loaderTarget);
  for (const { from, to } of copies) {
    copyFileSync(path.join(driver.directory, "build", "Release", from), path.join(outdir, ...to.split("/")));
  }
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

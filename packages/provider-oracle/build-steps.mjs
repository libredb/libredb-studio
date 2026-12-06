/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the driver
 * `oracledb` 26.0.0 and the SDK included, bundled by esbuild's JS API into one ES module at the manifest's
 * `runtime.entry` under the output directory; beside it, at `dist/oracledb/thick-addon.cjs`, Thick mode's loader
 * (native/thick-addon.cjs, copied unchanged) and the driver's Thick mode addon of each target the manifest's
 * `runtime.native` declares, at the `file` the target names; and at the directory's root THIRD_PARTY_NOTICES.txt with
 * the licence and notice files of every package the bundle includes (notices.mjs says how). Nothing else is written
 * there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the bundle too.
 *
 * Two facts of the driver make the bundle one the pack step, the lock and admission take, each measured when the build
 * was first made (`oracledb` 26.0.0, esbuild 0.28.2):
 * 1. The driver is CommonJS, and a CommonJS `require()` of a Node built-in becomes a static ES import of it, through
 *    two virtual modules, so esbuild writes no `__require` shim that would need `createRequire` at run time.
 * 2. The driver's one run-time load is replaced in its source by exact text: `_initCLib` in lib/oracledb.js, which
 *    loads Thick mode's native binary through `require` (or webpack's `__non_webpack_require__`) from paths beside
 *    `__dirname`. Its body calls Thick mode's loader instead, which the bundle imports statically by the literal
 *    `./oracledb/thick-addon.cjs` through a virtual module, kept external, which the lock records and the import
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
 * The driver's source as the install holds it is what the bundle takes, so the repository's patch of it
 * (patches/oracledb@26.0.0.patch, applied by the install) reaches the shipped bundle; the build test holds that.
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
import { renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

/** The literal the bundle imports Thick mode's loader by, relative to the entry. */
export const THICK_ADDON_SPECIFIER = "./oracledb/thick-addon.cjs";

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
    // external, so the bundle holds a static import of the file the build writes beside it.
    esbuild.onResolve({ filter: /^libredb-thick-addon:$/ }, () => ({
      path: THICK_ADDON_MODULE,
      namespace: "thick-addon",
    }));
    esbuild.onLoad({ filter: /.*/, namespace: "thick-addon" }, () => ({
      contents: `import loadThickAddon from ${JSON.stringify(THICK_ADDON_SPECIFIER)};\nexport default loadThickAddon;\n`,
      loader: "js",
    }));
    esbuild.onResolve({ filter: /^\.\/oracledb\/thick-addon\.cjs$/, namespace: "thick-addon" }, (args) => ({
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
    plugins: [builtinRequires, thickMode],
    // The notices are read from the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  // Thick mode's loader, and each declared addon beside it, unchanged.
  const loaderTarget = path.join(
    path.dirname(path.join(outdir, manifest.runtime.entry)),
    ...THICK_ADDON_SPECIFIER.split("/"),
  );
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

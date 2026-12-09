/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK and
 * the LibreDB driver included, bundled by esbuild's JS API into one ES module at the manifest's `runtime.entry` under
 * the output directory; beside it, at the directory's root, THIRD_PARTY_NOTICES.txt with the licence and notice files
 * of the driver (notices.mjs says how); and the built-in sample, the file the manifest's `sample` member names as its
 * `asset`, copied from the package at that same relative path. Nothing else is written there. esbuild's default for
 * legal comments is kept, so a licence banner an input carries stays in the bundle too.
 *
 * THE DRIVER. `@libredb/libredb` is pure ESM with no dependency of its own and no `require`, so it bundles whole into
 * the entry, and every channel ships it inside the artifact rather than beside Studio. It publishes a `browser` export
 * condition beside `import`; the build's `platform: "node"` takes the Node.js entry, which opens files through
 * `node:fs`. `refuseDependencies` reads the metafile after the build: the packages from under `node_modules` the
 * bundle carries are exactly the driver, at the version the package pins (`DRIVER_VERSION`), read from the package.json
 * in the directory its inputs name; a new package, the driver gone or another version is a reviewed change to this file
 * and to notices.mjs.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's
 * own would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The one package from under `node_modules` the bundle carries: the LibreDB driver. */
export const DRIVER_PACKAGE = "@libredb/libredb";

/** The driver's version, as the package's dependencies pin it exactly. */
const DRIVER_VERSION = "0.2.2";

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

/**
 * Whether the packages from under `node_modules` the bundle carries are exactly the driver, the SDK, in either form,
 * aside, in one copy at `DRIVER_VERSION`, read from the package.json of the directory its inputs name under
 * `workingDir` (the directory the metafile's input paths are relative to).
 *
 * @throws {Error} Naming each package outside the driver, the driver when the bundle no longer carries it, the copies
 *   when it carries more than one, and the version when it is another.
 */
export function refuseDependencies(metafile, workingDir = here) {
  const inputs = Object.keys(metafile.inputs);
  const carried = new Set(
    inputs.map(packageOf).filter((name) => name !== undefined && name !== "@libredb/provider-sdk"),
  );
  const extra = [...carried].filter((name) => name !== DRIVER_PACKAGE).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (extra.length > 0 || !carried.has(DRIVER_PACKAGE)) {
    const parts = [
      ...(extra.length > 0 ? [`would carry ${extra.join(", ")}, outside the driver`] : []),
      ...(carried.has(DRIVER_PACKAGE) ? [] : [`would no longer carry ${DRIVER_PACKAGE}`]),
    ];
    throw new Error(
      `The bundle ${parts.join(", and ")}. A change of the bundled packages is a reviewed change to build-steps.mjs and notices.mjs.`,
    );
  }
  const directories = [
    ...new Set(inputs.filter((input) => packageOf(input) === DRIVER_PACKAGE).map(packageDirectoryOf)),
  ];
  if (directories.length > 1) {
    throw new Error(
      `The bundle holds ${directories.length} copies of ${DRIVER_PACKAGE}, where it must hold exactly one.`,
    );
  }
  const version = JSON.parse(readFileSync(path.resolve(workingDir, directories[0], "package.json"), "utf8")).version;
  if (version !== DRIVER_VERSION) {
    throw new Error(`The bundle holds ${DRIVER_PACKAGE} ${version}, where the package pins ${DRIVER_VERSION} exactly.`);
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
    // The notices and the dependency check read the metafile, so it is always made; it is written out only for
    // `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  refuseDependencies(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  copySample(manifest.engines[0].sample.asset, outdir);
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

/**
 * Copies the sample's `asset`, a package-relative POSIX path, from the package into `outdir` at the same relative
 * path. A file that is missing fails the build with the filesystem's own error, naming it.
 */
function copySample(asset, outdir) {
  const target = path.join(outdir, ...asset.split("/"));
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(path.join(here, ...asset.split("/")), target);
}

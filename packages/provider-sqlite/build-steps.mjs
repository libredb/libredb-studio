/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API into one ES module at the manifest's `runtime.entry` under the output
 * directory; beside it, at the directory's root, THIRD_PARTY_NOTICES.txt (notices.mjs says how); and the built-in
 * sample, the file the manifest's `sample` member names as its `asset`, copied from the package at that same relative
 * path with the ATTRIBUTION.md beside it, since Studio copies the sample from the artifact and its licence asks that
 * the attribution travel with it. Nothing else is written there. esbuild's default for legal comments is kept, so a
 * licence banner an input carries stays in the bundle too.
 *
 * The package has no run-time dependency: the driver is Node's own `node:sqlite`, and the child process that runs a
 * file's statements is started from `node:child_process` with its program inline. So the bundle includes no package from
 * under `node_modules` and its notices name none; a build whose metafile holds one throws, naming it, so a dependency
 * added later is a reviewed change to this file and to notices.mjs's allowlist rather than an unnoticed one.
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
 * The inputs of `metafile` that come from under `node_modules`, other than the workspace's SDK, which a bundle of this
 * package carries none of.
 *
 * @throws {Error} Naming each such input, when there is one.
 */
export function refuseDependencies(metafile) {
  const carried = Object.keys(metafile.inputs).filter(
    (input) => input.includes("node_modules/") && !input.includes("node_modules/@libredb/provider-sdk/"),
  );
  if (carried.length > 0) {
    throw new Error(
      `The bundle would carry a dependency, which this package has none of: ${carried.join(", ")}. A dependency is a reviewed change to build-steps.mjs and notices.mjs.`,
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
    // The notices and the dependency check read the metafile, so it is always made; it is written out only for
    // `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  refuseDependencies(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, {
      name: owner.name,
      license: owner.license,
      sample: manifest.engines[0].sample.asset,
    }),
  );
  copySample(manifest.engines[0].sample.asset, outdir);
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

/**
 * Copies the sample's `asset`, a package-relative POSIX path, and the ATTRIBUTION.md beside it from the package into
 * `outdir` at the same relative paths. A file that is missing fails the build with the filesystem's own error, naming
 * it.
 */
function copySample(asset, outdir) {
  for (const file of [asset, path.posix.join(path.posix.dirname(asset), "ATTRIBUTION.md")]) {
    const target = path.join(outdir, ...file.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(here, ...file.split("/")), target);
  }
}

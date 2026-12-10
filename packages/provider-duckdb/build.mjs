#!/usr/bin/env node
/**
 * The package's build, the `build` script of its package.json: Studio's pack step (scripts/providers-pack.ts) runs it
 * as `node build.mjs --outdir <absolute directory>` and holds no bundler configuration of the package.
 *
 * It writes the manifest's `runtime.entry`, the driver's bundle and each declared target's addon and library under
 * `dist/duckdb/`, and THIRD_PARTY_NOTICES.txt under `--outdir` and nothing else there (build-steps.mjs says how). With
 * `--metafile <absolute file>` it also writes esbuild's metafiles to that file, outside the artifact. Any other
 * argument, or a relative path, prints the usage on standard error and exits 2.
 */
import { buildPackage, parseBuildArgs, USAGE } from "./build-steps.mjs";

const args = parseBuildArgs(process.argv.slice(2));
if (args === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  await buildPackage(args);
}

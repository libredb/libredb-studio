/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API into one ES module at the manifest's `runtime.entry` under the output
 * directory, and beside it, at the directory's root, THIRD_PARTY_NOTICES.txt (notices.mjs says how), and nothing else
 * written there. esbuild's default for legal comments is kept, so a licence banner an input carries stays in the
 * bundle too.
 *
 * The package has no run-time dependency: InfluxDB's v1 `/query` API takes a form and InfluxDB 3's `/api/v3/query_sql`
 * a JSON body, both answer JSON, and the request is the SDK's own text transport (`@libredb/provider-sdk/net`), which
 * dials through node:http and node:https, with no driver. Nothing of the package is split off: it has no driver and no
 * large generated data, so the one module stays small (the provider plugins program's lazy-import decision, G10,
 * splits a package only for those).
 * So the bundle includes no package from under `node_modules` and its notices name none; a build whose metafile holds one
 * throws, naming it, so a dependency added later is a reviewed change to this file and to notices.mjs's allowlist
 * rather than an unnoticed one.
 *
 * The bundle must carry what makes the package read only by structure: src/routes.ts, the two closed route tables
 * (`INFLUXQL_ROUTES` and `SQL_ROUTES`) that hold every method, path and key a request may name, with no write,
 * configure, token or Flux path among them, the database listing, a GET, excepted, and src/client.ts, the route-table
 * client, the only module that builds the transport and builds a request from a row of those tables and nothing else.
 * A build whose metafile lacks either module throws, naming what is missing, so a refactor that bypassed them fails the
 * build rather than ship.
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

/** The package's modules every bundle must carry: the route tables and the route-table client. */
const REQUIRED_MODULES = ["src/routes.ts", "src/client.ts"];

/**
 * Whether `metafile` holds the route tables and the route-table client.
 *
 * @throws {Error} Naming each module the bundle would not carry, when there is one.
 */
export function requireReadOnlyModules(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  const missing = REQUIRED_MODULES.filter((module) => !inputs.has(module));
  if (missing.length > 0) {
    throw new Error(
      `The bundle would not carry ${missing.join(" and ")}, the route table and the route-table client that keep every request a read: the entry must reach both.`,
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
    // The notices and the two checks read the metafile, so it is always made; it is written out only for
    // `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  refuseDependencies(result.metafile);
  requireReadOnlyModules(result.metafile);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

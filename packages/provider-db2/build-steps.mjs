/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API into one ES module at the manifest's `runtime.entry` under the output
 * directory; beside it, under `dist/db2-node/`, the driver db2-node 1.0.25 as its npm package ships it, whose code no
 * ES module bundle can carry; and at the directory's root THIRD_PARTY_NOTICES.txt, which ends with the driver's
 * licence and its crates' notices from native/crate-notices.txt (notices.mjs says how). Nothing else is written there.
 *
 * Why the driver is copied rather than bundled, measured when the build was first made (db2-node 1.0.25, esbuild
 * 0.28.2): db2-node is a JavaScript API (`index.cjs`) over napi-rs's loader (`index.js`), which `require()`s one
 * prebuilt Node-API addon per platform (`db2-node.<triple>.node`) beside it, and has no JavaScript or WebAssembly
 * fallback. A native addon is loaded by `require()` from a file, so it has to be a file of the package, and the
 * manifest declares each addon under `runtime.native`, which admission admits in Studio's bundled providers directory
 * alone (src/lib/provider-host/admission.ts, step 8). The bundle reaches the driver through one literal dynamic import,
 * `./db2-node/index.cjs`, kept external, which the lock records and the import closure admits as a relative path
 * inside the package.
 *
 * The copy changes two texts, each found exactly once or the build fails naming the file:
 * - the loader is written as `binding.cjs`, not `index.js`, and the API's `require('./index.js')` is rewritten to
 *   `require('./binding.cjs')`: the package's package.json declares `"type": "module"`, so a `.js` file inside it is an
 *   ES module to Node.js, and the loader is CommonJS;
 * - each of the loader's fallbacks to a per-platform npm package, `require('db2-node-<triple>')`, becomes
 *   `FALLBACK_REFUSAL`, an expression that throws the loader's own last refusal, `Failed to load native binding`: no
 *   such package exists, and a bare name would leave the package's import closure. Throwing where the `require()`
 *   threw keeps the loader's control flow as napi-rs wrote it: on macOS the darwin-universal attempt, for which no
 *   addon is shipped, lands in its empty catch and the loader goes on to the arch's own addon (a `null` there ended the
 *   platform switch with no binding, so Db2 never loaded on macOS); and with no addon file for the platform the loader
 *   records the refusal and throws it, which the session reports as the driver's absence (src/driver.ts).
 * The eight addons are copied unchanged, each to the `file` the manifest's target names, and the build fails when the
 * install holds another set.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's
 * own would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The literal the bundle imports the driver by, relative to the entry, and the directory the build copies it to. */
export const DRIVER_SPECIFIER = "./db2-node/index.cjs";

/** The platforms db2-node's loader falls back to an npm package for, each `require('db2-node-<triple>')` once. */
export const FALLBACK_TRIPLES = Object.freeze([
  "android-arm64",
  "android-arm-eabi",
  "darwin-arm64",
  "darwin-universal",
  "darwin-x64",
  "freebsd-x64",
  "linux-arm64-gnu",
  "linux-arm64-musl",
  "linux-arm-gnueabihf",
  "linux-arm-musleabihf",
  "linux-riscv64-gnu",
  "linux-riscv64-musl",
  "linux-s390x-gnu",
  "linux-x64-gnu",
  "linux-x64-musl",
  "win32-arm64-msvc",
  "win32-ia32-msvc",
  "win32-x64-msvc",
]);

/**
 * What each fallback `require('db2-node-<triple>')` becomes: an expression that throws the loader's own last refusal,
 * where the `require()` of an absent package would have thrown (see the module's docblock).
 */
export const FALLBACK_REFUSAL = '(() => { throw new Error("Failed to load native binding"); })()';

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

/** `text` with `from` replaced by `to`, which must occur in it exactly once, or the build fails naming `file`. */
function replaceOnce(text, from, to, file) {
  const at = text.indexOf(from);
  if (at === -1 || text.indexOf(from, at + 1) !== -1) {
    throw new Error(`${file}: expected ${JSON.stringify(from)} exactly once; db2-node changed, so review the build.`);
  }
  return `${text.slice(0, at)}${to}${text.slice(at + from.length)}`;
}

/**
 * Copies db2-node, as the workspace's install holds it, into `<outdir>/dist/db2-node/`: its API, its loader rewritten
 * (see the module's docblock) and the addon of each target `targets` declares.
 */
function copyDriver(outdir, targets) {
  // db2-node exports only its entry, index.cjs at its root, so its directory is the entry's.
  const driverRoot = path.dirname(createRequire(path.join(here, "package.json")).resolve("db2-node"));
  const into = path.join(outdir, "dist", "db2-node");
  mkdirSync(into, { recursive: true });
  const api = path.join(driverRoot, "index.cjs");
  writeFileSync(
    path.join(into, "index.cjs"),
    replaceOnce(readFileSync(api, "utf8"), "require('./index.js')", "require('./binding.cjs')", api),
  );
  const loader = path.join(driverRoot, "index.js");
  let binding = readFileSync(loader, "utf8");
  for (const triple of FALLBACK_TRIPLES)
    binding = replaceOnce(binding, `require('db2-node-${triple}')`, FALLBACK_REFUSAL, loader);
  if (binding.includes("require('db2-node-")) {
    throw new Error(
      `${loader}: a fallback to a per-platform package is left after the build's list; review the build.`,
    );
  }
  writeFileSync(path.join(into, "binding.cjs"), binding);
  const addons = readdirSync(driverRoot)
    .filter((file) => file.endsWith(".node"))
    .sort();
  const declared = targets.map((target) => path.posix.basename(target.file)).sort();
  if (JSON.stringify(addons) !== JSON.stringify(declared)) {
    throw new Error(
      `${driverRoot}: the install holds the addons ${addons.join(", ")}, and the manifest's runtime.native declares ${declared.join(", ")}`,
    );
  }
  for (const target of targets) {
    copyFileSync(path.join(driverRoot, path.posix.basename(target.file)), path.join(outdir, ...target.file.split("/")));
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
  const result = await build({
    absWorkingDir: here,
    entryPoints: ["src/index.ts"],
    bundle: true,
    // Minified with names kept, so the artifact every channel ships stays small, and its classes and functions keep
    // their names.
    minify: true,
    keepNames: true,
    format: "esm",
    platform: "node",
    target: "node24",
    // The package's own compile settings, never a tsconfig.json above the package.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    outfile: path.join(outdir, manifest.runtime.entry),
    // The driver is copied beside the bundle, never bundled (see the module's docblock).
    external: [DRIVER_SPECIFIER],
    // The notices are read from the metafile, so it is always made; it is written out only for `--metafile`.
    metafile: true,
    logLevel: "warning",
  });
  const [native] = manifest.runtime.native;
  copyDriver(outdir, native.targets);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices(result.metafile, here, { name: owner.name, license: owner.license }, native),
  );
  if (metafile !== undefined) writeFileSync(metafile, JSON.stringify(result.metafile));
}

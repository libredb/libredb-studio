/**
 * The package's build, which build.mjs runs and its test imports: src/index.ts and everything it reaches, the SDK
 * included, bundled by esbuild's JS API into one ES module at the manifest's `runtime.entry` under the output
 * directory; beside it, at `dist/duckdb/api.cjs`, the driver `@duckdb/node-api` bundled into one CommonJS module; under
 * `dist/duckdb/<target>/`, each declared target's native addon and the shared library it links; and at the directory's
 * root THIRD_PARTY_NOTICES.txt (notices.mjs says how). Nothing else is written there.
 *
 * Why the driver is a bundle of its own, measured when the build was first made (@duckdb/node-api 1.5.5-r.5, esbuild
 * 0.28.2): `@duckdb/node-api` is CommonJS JavaScript over `@duckdb/node-bindings`, whose loader requires one prebuilt
 * Node-API addon per platform from another npm package by name (`@duckdb/node-bindings-<os>-<cpu>[-musl]`), choosing
 * the C library with `detect-libc`, with a computed require as its last fallback. Each addon links a shared library
 * beside it (`libduckdb.so`, `libduckdb.dylib` or `duckdb.dll`, found through the addon's own directory). A native addon
 * is loaded by `require()` from a file, so it has to be a file of the package, and no ES module bundle can carry it. So
 * the driver's JavaScript is bundled into `dist/duckdb/api.cjs` with `@duckdb/node-bindings` replaced by the package's
 * own loader, native/bindings.cjs (esbuild's `alias`), which requires each declared target's addon by a literal
 * relative path, `./<target>/duckdb.node`, kept external; the entry imports the driver's bundle by the literal
 * `./duckdb/api.cjs`, kept external, which the lock records and the import closure admits as a relative path inside the
 * package. The manifest declares each addon and its library under `runtime.native`, which admission admits in Studio's
 * bundled providers directory alone (src/lib/provider-host/admission.ts, step 8).
 *
 * The addons are copied, never rebuilt: for each bindings package the install holds, the build checks its name,
 * version, os, cpu and libc against the manifest's `runtime.native` and copies the addon and the library of its
 * target, unchanged, to the `file` and `libraries` the target names; an install holding a bindings package the
 * manifest does not declare, or another version or platform of one, fails the build naming it. A declared target whose
 * bindings package the install does not hold is left out, which admission admits as an absent declared file; a channel
 * that ships other platforms builds on them, or prunes to its own. What an install holds depends on the installer: npm
 * installs the one bindings package whose os, cpu and libc match the host, while bun (1.4.4) selects by os and cpu
 * alone, because bun.lock records no libc, so on a glibc Linux host it installs the musl bindings package beside the
 * glibc one and the build copies both targets.
 *
 * The TypeScript the build compiles is read under the package's own compile settings, `tsconfigRaw` below, never a
 * tsconfig.json esbuild would otherwise find above the package: class fields are defined (`useDefineForClassFields`),
 * as the SDK's own build compiles (packages/provider-sdk/tsconfig.build.json) and as a repository of the package's own
 * would, so the bundle's bytes do not depend on the repository that holds the package.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { renderNotices } from "./notices.mjs";

export const USAGE = "Usage: node build.mjs --outdir <absolute directory> [--metafile <absolute file>]";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The literal the entry imports the driver's bundle by, relative to the entry. */
export const DRIVER_SPECIFIER = "./duckdb/api.cjs";

/** The package's loader of the addon, which the driver's bundle holds in place of `@duckdb/node-bindings`. */
const BINDINGS_LOADER = "native/bindings.cjs";

/**
 * The CLI's arguments: `--outdir`, an absolute directory, and optionally `--metafile`, an absolute file outside the
 * artifact that receives esbuild's metafiles of the two bundles, as `{ entry, driver }`. Anything else answers
 * undefined.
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

/** The directory of the driver's bindings package, resolved as the driver resolves it. */
function bindingsDirectory(packageDir) {
  const driver = createRequire(path.join(packageDir, "package.json")).resolve("@duckdb/node-api/package.json");
  return path.dirname(createRequire(driver).resolve("@duckdb/node-bindings/package.json"));
}

/**
 * The per-platform bindings packages the install holds, read as the bindings package resolves its own optional
 * dependencies: each one's directory and its package.json's name, version, os, cpu and libc.
 */
export function installedBindingsPackages(packageDir = here) {
  const bindings = bindingsDirectory(packageDir);
  const owner = JSON.parse(readFileSync(path.join(bindings, "package.json"), "utf8"));
  const resolve = createRequire(path.join(bindings, "package.json")).resolve;
  const installed = [];
  for (const name of Object.keys(owner.optionalDependencies ?? {}).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    let manifestFile;
    try {
      manifestFile = resolve(`${name}/package.json`);
    } catch (error) {
      if (error?.code === "MODULE_NOT_FOUND") continue;
      throw error;
    }
    const pkg = JSON.parse(readFileSync(manifestFile, "utf8"));
    installed.push({
      directory: path.dirname(manifestFile),
      name: pkg.name,
      version: pkg.version,
      os: pkg.os,
      cpu: pkg.cpu,
      ...(pkg.libc === undefined ? {} : { libc: pkg.libc }),
    });
  }
  return installed;
}

/** A platform as `os cpu` or `os cpu libc`, for a refusal. */
function platformWords(os, cpu, libc) {
  return [os, cpu, ...(libc === undefined ? [] : [libc])].join(" ");
}

/**
 * Each installed bindings package with the manifest's target it serves, once every one is checked against `native`,
 * the manifest's `runtime.native`: declared by name, at the declared version, serving the declared target's os, cpu and
 * libc.
 *
 * @throws {Error} Naming the first bindings package the manifest does not declare, or declares otherwise.
 */
export function bindingsPackagesToCopy(installed, native) {
  return installed.map((pkg) => {
    const declared = native.find((entry) => entry.package === pkg.name);
    if (declared === undefined) {
      throw new Error(`${pkg.name} is installed, and the manifest's runtime.native does not declare it.`);
    }
    if (pkg.version !== declared.version) {
      throw new Error(
        `${pkg.name}@${pkg.version} is installed, and the manifest's runtime.native declares ${declared.version}.`,
      );
    }
    const [target] = declared.targets;
    const served = platformWords(pkg.os?.join("|"), pkg.cpu?.join("|"), pkg.libc?.join("|"));
    const expected = platformWords(target.os, target.cpu, target.libc);
    if (declared.targets.length !== 1 || served !== expected) {
      throw new Error(`${pkg.name} serves ${served}, and the manifest's runtime.native declares ${expected}.`);
    }
    return { ...pkg, target };
  });
}

/** Copies each checked bindings package's addon and library to the files its target names under `outdir`. */
function copyAddons(outdir, packages) {
  for (const { directory, target } of packages) {
    for (const file of [target.file, ...target.libraries]) {
      const into = path.join(outdir, ...file.split("/"));
      mkdirSync(path.dirname(into), { recursive: true });
      copyFileSync(path.join(directory, path.posix.basename(file)), into);
    }
  }
}

/**
 * Builds the package into `outdir`, and writes esbuild's metafiles to `metafile` when it is given.
 *
 * @param {{ outdir: string, metafile?: string }} options
 */
export async function buildPackage({ outdir, metafile }) {
  const manifest = JSON.parse(readFileSync(path.join(here, "libredb-provider.json"), "utf8"));
  const owner = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
  const packages = bindingsPackagesToCopy(installedBindingsPackages(here), manifest.runtime.native);
  // Each bundle states its settings in full, so every option a reader of the build looks for is in the call: minified with
  // names kept, so the artifact every channel ships stays small and its classes and functions keep their names; the
  // package's own compile settings, never a tsconfig.json above the package; and the metafiles always made, since the
  // notices are read from them, and written out only for `--metafile`.
  const entry = await build({
    absWorkingDir: here,
    bundle: true,
    minify: true,
    keepNames: true,
    platform: "node",
    target: "node24",
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    metafile: true,
    logLevel: "warning",
    entryPoints: ["src/index.ts"],
    format: "esm",
    outfile: path.join(outdir, manifest.runtime.entry),
    // The driver is bundled apart, never into the entry (see the module's docblock).
    external: [DRIVER_SPECIFIER],
  });
  const driver = await build({
    absWorkingDir: here,
    bundle: true,
    minify: true,
    keepNames: true,
    platform: "node",
    target: "node24",
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: true } },
    metafile: true,
    logLevel: "warning",
    entryPoints: ["@duckdb/node-api"],
    format: "cjs",
    outfile: path.join(outdir, "dist", "duckdb", "api.cjs"),
    alias: { "@duckdb/node-bindings": path.join(here, ...BINDINGS_LOADER.split("/")) },
    // Each target's addon is a file beside the driver's bundle, never bundled.
    external: ["./*/duckdb.node"],
  });
  copyAddons(outdir, packages);
  writeFileSync(
    path.join(outdir, "THIRD_PARTY_NOTICES.txt"),
    renderNotices([entry.metafile, driver.metafile], here, { name: owner.name, license: owner.license }, packages),
  );
  if (metafile !== undefined) {
    writeFileSync(metafile, JSON.stringify({ entry: entry.metafile, driver: driver.metafile }));
  }
}

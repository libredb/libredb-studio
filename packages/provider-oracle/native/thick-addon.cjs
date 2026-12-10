"use strict";
/**
 * Thick mode's loader of node-oracledb's native addon, which the package's build copies beside the bundle at
 * `dist/oracledb/thick-addon.cjs` with each declared target's addon beside it (build-steps.mjs, the manifest's
 * `runtime.native`), and which the driver's `_initCLib` calls in place of its own search (`loadThickModeFromPackage`
 * in build-steps.mjs). The driver chunk imports it statically, so its module body runs when the record's first open
 * loads that chunk, never at the package's import, and requires nothing: the addon is required only when `initOracleClient` asks for it, that is when ORACLE_CLIENT_LIB_DIR names a
 * directory (src/thick-mode.ts).
 *
 * It does what the driver's own search does without the two things a bundle inside a provider package must not hold:
 * a path computed at run time beside `__dirname`, and a require of a file outside the package. Each target is one
 * literal require below, which the lock and the import closure read, and the build test holds the literals equal to the
 * manifest's files.
 *
 * The target is read from `process.platform`, `process.arch` and, on Linux, the C library: glibc where Node.js's
 * diagnostic report names its runtime version (`header.glibcVersionRuntime`, present on glibc alone), musl otherwise.
 * The driver's Linux addons and Oracle Instant Client are built for glibc, so the manifest declares no musl target. A
 * platform the manifest declares no target for is refused in a sentence of its own, and an addon a build left out is
 * refused by Node.js's own resolution; the driver reports either as its missing binary, NJS-045.
 */
// A CommonJS file, so require() is its only import form.
/* eslint-disable @typescript-eslint/no-require-imports */

/** The target this process runs on: `<os>-<cpu>`, and on Linux `-glibc` or `-musl`. */
function runtimeTarget() {
  const platformArch = `${process.platform}-${process.arch}`;
  if (process.platform !== "linux") return platformArch;
  const glibc = process.report.getReport().header.glibcVersionRuntime !== undefined;
  return `${platformArch}-${glibc ? "glibc" : "musl"}`;
}

/** The addon of the target this process runs on, its exports as node-oracledb's Thick mode reads them. */
module.exports = function loadThickAddon() {
  const target = runtimeTarget();
  switch (target) {
    case "darwin-arm64":
      return require("./oracledb-26.0.0-darwin-arm64.node");
    case "linux-arm64-glibc":
      return require("./oracledb-26.0.0-linux-arm64.node");
    case "linux-x64-glibc":
      return require("./oracledb-26.0.0-linux-x64.node");
    case "win32-x64":
      return require("./oracledb-26.0.0-win32-x64.node");
    default:
      throw new Error(
        `The Oracle provider package carries no Thick mode addon for ${target}: it ships addons for darwin-arm64, linux-arm64-glibc, linux-x64-glibc, win32-x64.`,
      );
  }
};

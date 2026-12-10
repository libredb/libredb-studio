"use strict";
/**
 * The DuckDB addon's loader, which the package's build bundles in place of `@duckdb/node-bindings` (build-steps.mjs,
 * esbuild's `alias`), so the driver's bundle requires this platform's addon from beside it: `./<target>/duckdb.node`,
 * where the build copies each declared target's addon and the shared library it links (the manifest's
 * `runtime.native`), and where the library is found, since the addon looks for it in its own directory.
 *
 * It does what the bindings package's own loader does, without the two things a bundle inside a provider package must
 * not hold: a require of another npm package by name (the bindings package of each platform, and `detect-libc`), and
 * a require computed at run time. Each target is one literal require below, which the lock and the import closure
 * read, and the build test holds the literals equal to the manifest's files.
 *
 * The target is read from `process.platform`, `process.arch` and, on Linux, the C library: glibc where Node.js's
 * diagnostic report names its runtime version (`header.glibcVersionRuntime`, present on glibc alone, the first reading
 * detect-libc takes), musl otherwise. A platform the manifest declares no target for is refused in a sentence of its
 * own, which the session reports as the driver's absence (src/driver.ts).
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

const target = runtimeTarget();
switch (target) {
  case "darwin-arm64":
    module.exports = require("./darwin-arm64/duckdb.node");
    break;
  case "darwin-x64":
    module.exports = require("./darwin-x64/duckdb.node");
    break;
  case "linux-arm64-glibc":
    module.exports = require("./linux-arm64-glibc/duckdb.node");
    break;
  case "linux-arm64-musl":
    module.exports = require("./linux-arm64-musl/duckdb.node");
    break;
  case "linux-x64-glibc":
    module.exports = require("./linux-x64-glibc/duckdb.node");
    break;
  case "linux-x64-musl":
    module.exports = require("./linux-x64-musl/duckdb.node");
    break;
  case "win32-arm64":
    module.exports = require("./win32-arm64/duckdb.node");
    break;
  case "win32-x64":
    module.exports = require("./win32-x64/duckdb.node");
    break;
  default:
    throw new Error(
      `The DuckDB provider package carries no native addon for ${target}: it ships addons for darwin-arm64, darwin-x64, linux-arm64-glibc, linux-arm64-musl, linux-x64-glibc, linux-x64-musl, win32-arm64, win32-x64.`,
    );
}

#!/usr/bin/env node
/**
 * Runs the packed library's admission of its bundled providers directory under Node, in one format, and prints its
 * summary.
 *
 * Usage: `node scripts/load-lib-admission.mjs <packageDir> <esm|cjs>`. For `esm` it imports
 * `<packageDir>/dist/providers.mjs`, the way an `import` host loads the providers entry; for `cjs` it requires
 * `<packageDir>/dist/providers.js`, the way a `require` host does. It awaits the entry's `admitBundledProviders()`
 * (src/lib/provider-host/library-admission.ts) and prints `admission: <summary as JSON>` as its last line on stdout,
 * after any line the admission logs, then exits 0; an admission that throws prints the error and exits 1.
 *
 * scripts/check-lib-load.mjs runs this in a child `node` from a consumer-shaped install, with a bounded heap and a
 * timeout, and compares the summary with the packed lock. It is a script of its own so the same admission can be run
 * by hand against any extracted package.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [packageArgument, format, ...rest] = process.argv.slice(2);
if (packageArgument === undefined || (format !== "esm" && format !== "cjs") || rest.length > 0) {
  console.error("Usage: node scripts/load-lib-admission.mjs <packageDir> <esm|cjs>");
  process.exit(2);
}

const distDir = path.join(path.resolve(packageArgument), "dist");
const entry =
  format === "esm"
    ? await import(pathToFileURL(path.join(distDir, "providers.mjs")).href)
    : createRequire(path.join(distDir, "noop.js"))(path.join(distDir, "providers.js"));
const summary = await entry.admitBundledProviders();
console.log(`admission: ${JSON.stringify(summary)}`);

#!/usr/bin/env node
/**
 * What importing each provider package's entry adds to a Node process: `node --expose-gc
 * scripts/provider-import-memory.mjs <providers directory>`, over a providers directory one built (the payload's
 * `providers/`, or `bun scripts/bundled-providers.ts --out <directory>`).
 *
 * It reads `<directory>/providers.lock.json` and imports the entry of each of its `entries`, in the lock's order, from
 * `<directory>/<name>/<version>/<entry>`, the layout the host reads (`resolveArtifactDirectory` in
 * src/lib/provider-host/provider-artifact.ts). After each import it calls `gc()` three times, 50 ms apart, so what is
 * read is what the import still holds and not its garbage, and prints one row: the package's name and version and what
 * the process's resident set, V8 heap in use and external memory grew by, in KiB, tab-separated under a header. A
 * `total` row sums the package rows, then a `before` and an `after` row give the whole process's figures before the
 * first import and after the last.
 *
 * Every public built-in of `node:module`'s `builtinModules` (no leading underscore) is imported first, so no package is
 * charged for a built-in a server has already loaded: a package imported first would otherwise carry the cost of
 * `crypto`, `tls` or `http2` itself, which is how a package once read as the most expensive when it only came first.
 * Node prints its own deprecation and experimental warnings for some of those built-ins on standard error; they say
 * nothing about a package.
 *
 * Per-step resident figures are page-granular and land on whichever package crosses a page boundary, so they vary from
 * run to run; the heap figures repeat to within a few KiB. The script reports and gates nothing: no per-package limit
 * is set.
 *
 * It verifies no digest and runs each package's top level, so point it only at a providers directory one built.
 *
 * Exit codes: 0 reported; 1 when the lock cannot be read or holds an entry without a string `name`, `version` and
 * `entry` (one sentence naming the file), or when an entry's import throws (one sentence naming the package and its
 * version, then the thrown value's message); 2 without `--expose-gc` (one sentence naming the flag) or on any other
 * command line than one providers directory (the usage).
 */
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = "Usage: node --expose-gc scripts/provider-import-memory.mjs <providers directory>";

if (process.argv.length !== 3) {
  console.error(USAGE);
  process.exit(2);
}
if (typeof globalThis.gc !== "function") {
  console.error("This script reads memory after forced collections, so run it under node --expose-gc.");
  process.exit(2);
}
const directory = path.resolve(process.argv[2]);
const lockFile = path.join(directory, "providers.lock.json");

/** The lock's entries, or exit 1 naming the file. */
function readEntries() {
  let lock;
  try {
    lock = JSON.parse(readFileSync(lockFile, "utf8"));
  } catch (error) {
    console.error(
      `The providers lock ${lockFile} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
  const entries = lock?.entries;
  const valid =
    Array.isArray(entries) &&
    entries.every(
      (entry) =>
        typeof entry?.name === "string" && typeof entry.version === "string" && typeof entry.entry === "string",
    );
  if (!valid) {
    console.error(`The providers lock ${lockFile} holds no entries list of string name, version and entry.`);
    process.exit(1);
  }
  return entries;
}

/** Three forced collections, 50 ms apart, then the process's figures. */
async function settled() {
  for (let round = 0; round < 3; round++) {
    globalThis.gc();
    // oxlint-disable-next-line no-await-in-loop -- each collection runs after the timer the one before it waited on.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const usage = process.memoryUsage();
  return { rss: usage.rss, heap: usage.heapUsed, external: usage.external };
}

const kib = (bytes) => Math.round(bytes / 1024);

const entries = readEntries();
for (const name of builtinModules.filter((name) => !name.startsWith("_"))) {
  // oxlint-disable-next-line no-await-in-loop -- one built-in at a time, so a failing one is the one named.
  await import(name.startsWith("node:") ? name : `node:${name}`);
}

const before = await settled();
let previous = before;
const total = { rss: 0, heap: 0, external: 0 };
const lines = ["package\tversion\trss KiB\theap KiB\texternal KiB"];
for (const { name, version, entry } of entries) {
  const file = path.join(directory, ...name.split("/"), version, entry);
  try {
    // oxlint-disable-next-line no-await-in-loop -- one package at a time, so each row is what its own import added.
    await import(pathToFileURL(file).href);
  } catch (error) {
    console.error(
      `The entry of ${name} ${version} (${file}) threw at import: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
  // oxlint-disable-next-line no-await-in-loop -- read after this package's import and before the next one's.
  const now = await settled();
  const row = {
    rss: kib(now.rss - previous.rss),
    heap: kib(now.heap - previous.heap),
    external: kib(now.external - previous.external),
  };
  total.rss += row.rss;
  total.heap += row.heap;
  total.external += row.external;
  lines.push(`${name}\t${version}\t${row.rss}\t${row.heap}\t${row.external}`);
  previous = now;
}
lines.push(`total\t\t${total.rss}\t${total.heap}\t${total.external}`);
lines.push(`before\t\t${kib(before.rss)}\t${kib(before.heap)}\t${kib(before.external)}`);
lines.push(`after\t\t${kib(previous.rss)}\t${kib(previous.heap)}\t${kib(previous.external)}`);
console.log(lines.join("\n"));
// A package's top level may leave a timer or a socket open; the report is done, so the process ends here.
process.exit(0);

#!/usr/bin/env node
/**
 * Runs the packed library's admission of the packages its build composed under Node, from one providers entry file,
 * opens each admitted engine on a refused port, and prints what it found.
 *
 * Usage: `node scripts/load-lib-admission.mjs <entryFile> [--local-file <engine>]...`. An `.mjs` entry file is imported, the way an `import` host
 * loads the providers entry; a `.js` or `.cjs` one is required, the way a `require` host does. The entry file is the
 * packed `dist/providers.mjs` or `dist/providers.js`, or the one file a bundling host made of either. It awaits the
 * entry's `admitBundledProviders()` (src/lib/provider-host/library-admission.ts), then, for each engine of each
 * package admitted, one at a time:
 * 1. binds a server to a port the system chooses on 127.0.0.1 and closes it, so nothing listens there;
 * 2. builds the engine's provider with the entry's `createDatabaseProvider({ id, name, type, host: "127.0.0.1", port,
 *    createdAt })`, recording a rejection as the open's answer at `build`; an engine named by `--local-file`, one whose
 *    packed manifest grants it a local file, opens a file rather than dial a port, so its connection also names as its
 *    `database` an empty directory the child makes under the system's temporary directory, on which no database file
 *    opens, and the child removes it after the open;
 * 3. awaits its `connect()`, recording a rejection's name, code and outcome at `connect`, or that it resolved, and
 *    then disconnects it.
 * It takes no host, port or path from its environment or its command line. It prints
 * `admission: {"summary": <summary>, "opens": [...]}` as its last line on stdout, after any line the admission and
 * the opens log, then exits 0; an admission that throws prints the error and exits 1.
 *
 * scripts/check-lib-load.mjs runs this in a child `node` from a consumer-shaped install, with a bounded heap and a
 * timeout, and compares the summary with the packed lock and judges each open. It is a script of its own so the same
 * admission can be run by hand against any extracted package or bundled host.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = "Usage: node scripts/load-lib-admission.mjs <entryFile> [--local-file <engine>]...";

/** The engines `--local-file` names in `rest`, or null when `rest` is not a list of `--local-file <engine>` pairs. */
function localFileEngines(rest) {
  const engines = new Set();
  for (let at = 0; at < rest.length; at += 2) {
    if (rest[at] !== "--local-file" || rest[at + 1] === undefined || rest[at + 1].startsWith("-")) return null;
    engines.add(rest[at + 1]);
  }
  return engines;
}

const [fileArgument, ...rest] = process.argv.slice(2);
const localFile = localFileEngines(rest);
if (fileArgument === undefined || localFile === null) {
  console.error(USAGE);
  process.exit(2);
}

const file = path.resolve(fileArgument);
const entry = file.endsWith(".mjs") ? await import(pathToFileURL(file).href) : createRequire(file)(file);
const summary = await entry.admitBundledProviders();

/** A port on 127.0.0.1 that a server held and released, so a connect to it is refused. */
function closedPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** What `error` answered at `step`, by its name, code and outcome. */
function rejected(engine, step, error) {
  return { engine, step, settled: "rejected", name: error?.name, code: error?.code, outcome: error?.outcome };
}

/**
 * Opens the engine `engine` on a refused port, and on a directory as its database when it is granted a local file,
 * and answers what its build and its connect answered.
 */
async function open(engine) {
  const port = await closedPort();
  const directory = localFile.has(engine) ? fs.mkdtempSync(path.join(os.tmpdir(), "lib-load-file-")) : undefined;
  try {
    let provider;
    try {
      provider = await entry.createDatabaseProvider({
        id: `lib-load-${engine}`,
        name: engine,
        type: engine,
        host: "127.0.0.1",
        port,
        ...(directory === undefined ? {} : { database: directory }),
        createdAt: new Date(0),
      });
    } catch (error) {
      return rejected(engine, "build", error);
    }
    try {
      await provider.connect();
    } catch (error) {
      return rejected(engine, "connect", error);
    }
    await provider.disconnect?.();
    return { engine, step: "connect", settled: "resolved" };
  } finally {
    if (directory !== undefined) fs.rmSync(directory, { recursive: true, force: true });
  }
}

const opens = [];
for (const { engines } of summary.admitted) {
  for (const engine of engines) {
    // oxlint-disable-next-line no-await-in-loop -- one open at a time, so each answer belongs to its engine.
    opens.push(await open(engine));
  }
}
console.log(`admission: ${JSON.stringify({ summary, opens })}`);

#!/usr/bin/env node
/**
 * Runs the packed library's admission of the packages its build composed under Node, from one providers entry file,
 * opens each admitted engine on a refused port, and prints what it found.
 *
 * Usage: `node scripts/load-lib-admission.mjs <entryFile> [--local-file <engine> | --required-field <engine>:<field> |
 * --host-endpoint <engine>:<scheme> | --no-host <engine> | --no-port <engine>]...`.
 * An `.mjs` entry file is imported, the way an `import` host
 * loads the providers entry; a `.js` or `.cjs` one is required, the way a `require` host does. The entry file is the
 * packed `dist/providers.mjs` or `dist/providers.js`, or the one file a bundling host made of either. It refuses an
 * entry that exports no `isProviderPackageOpenFailure` function, the reader of the library's record of the failed opens
 * it answers as a provider package's own (src/lib/provider-host/package-open-failures.ts), by throwing an error naming
 * it before any admission or open. It awaits the entry's `admitBundledProviders()`
 * (src/lib/provider-host/library-admission.ts), then, for each engine of each package admitted, one at a time:
 * 1. binds a server to a port the system chooses on 127.0.0.1 and closes it, so nothing listens there;
 * 2. builds the engine's provider with the entry's `createDatabaseProvider({ id, name, type, host: "127.0.0.1", port,
 *    createdAt })`, recording a rejection as the open's answer at `build`; an engine named by `--local-file`, one whose
 *    packed manifest grants it a local file, opens a file rather than dial a port, so its connection also names as its
 *    `database` an empty directory the child makes under the system's temporary directory, on which no database file
 *    opens, and the child removes it after the open; and each field `--required-field` names for the engine, one its
 *    packed manifest's field rules refuse blank (`connection.fieldRules[].required`), holds a value the child generates
 *    (`crypto.randomUUID()`), so the open is not refused for a blank field before it dials; an engine named by
 *    `--host-endpoint`, one whose packed manifest states that its host is an endpoint URL (`connection.hostEndpoint`),
 *    takes no port field, so its connection names as its `host` the endpoint URL `<scheme>://127.0.0.1:<port>/` of the
 *    scheme named, and no `port`; an engine named by `--no-host` or `--no-port`, one whose packed manifest lists no
 *    `host` or no `port` among its connection's fields (`connection.fields`), is given none, since it may refuse a
 *    stored one, and answers by a refusal of its own; a field the child sets itself (`host`, `port`, and a local-file engine's `database`)
 *    keeps the child's value;
 * 3. awaits its `connect()`, recording a rejection's name, code and outcome at `connect`, and as `packageOwn` whether
 *    the entry's `isProviderPackageOpenFailure` answers it the package's own, or that it resolved, and then disconnects
 *    it.
 * It takes no host, port or path from its environment or its command line. It prints
 * `admission: {"summary": <summary>, "opens": [...]}` as its last line on stdout, after any line the admission and
 * the opens log, then exits 0; an admission that throws prints the error and exits 1.
 *
 * scripts/check-lib-load.mjs runs this in a child `node` from a consumer-shaped install, with a bounded heap and a
 * timeout, and compares the summary with the packed lock and judges each open. It is a script of its own so the same
 * admission can be run by hand against any extracted package or bundled host.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const USAGE =
  "Usage: node scripts/load-lib-admission.mjs <entryFile> [--local-file <engine> | --required-field <engine>:<field> | --host-endpoint <engine>:<scheme> | --no-host <engine> | --no-port <engine>]...";

/** A `--required-field` value: an engine id and a field name, each a letter then letters or digits, joined by `:`. */
const REQUIRED_FIELD = /^([a-z][a-z0-9]*):([A-Za-z][A-Za-z0-9]*)$/;

/** A `--host-endpoint` value: an engine id and a scheme in the manifest schema's form of one, joined by `:`. */
const HOST_ENDPOINT = /^([a-z][a-z0-9]*):([a-z][a-z0-9+.-]{0,31})$/;

/**
 * The engines `--local-file` names in `rest`, the fields `--required-field` names per engine, the scheme
 * `--host-endpoint` names per engine and the engines `--no-host` and `--no-port` name, or null when `rest` is not a
 * list of `--local-file <engine>`, `--required-field <engine>:<field>`, `--host-endpoint <engine>:<scheme>`,
 * `--no-host <engine>` and `--no-port <engine>` pairs.
 */
function openArguments(rest) {
  const localFile = new Set();
  const requiredFields = new Map();
  const hostEndpoints = new Map();
  const noHost = new Set();
  const noPort = new Set();
  for (let at = 0; at < rest.length; at += 2) {
    const [flag, value] = [rest[at], rest[at + 1]];
    if (value === undefined || value.startsWith("-")) return null;
    if (flag === "--local-file") {
      localFile.add(value);
      continue;
    }
    if (flag === "--no-host" || flag === "--no-port") {
      (flag === "--no-host" ? noHost : noPort).add(value);
      continue;
    }
    if (flag === "--host-endpoint") {
      const endpoint = HOST_ENDPOINT.exec(value);
      if (endpoint === null) return null;
      hostEndpoints.set(endpoint[1], endpoint[2]);
      continue;
    }
    const field = flag === "--required-field" ? REQUIRED_FIELD.exec(value) : null;
    if (field === null) return null;
    const [, engine, name] = field;
    requiredFields.set(engine, [...(requiredFields.get(engine) ?? []), name]);
  }
  return { localFile, requiredFields, hostEndpoints, noHost, noPort };
}

const [fileArgument, ...rest] = process.argv.slice(2);
const parsed = openArguments(rest);
if (fileArgument === undefined || parsed === null) {
  console.error(USAGE);
  process.exit(2);
}
const { localFile, requiredFields, hostEndpoints, noHost, noPort } = parsed;

const file = path.resolve(fileArgument);
const entry = file.endsWith(".mjs") ? await import(pathToFileURL(file).href) : createRequire(file)(file);
if (typeof entry.isProviderPackageOpenFailure !== "function") {
  throw new Error(
    `The providers entry ${file} exports no isProviderPackageOpenFailure function, so no open's answer can be told the package's own.`,
  );
}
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

/** A generated value for each field `--required-field` names for `engine`. */
function generatedFields(engine) {
  return Object.fromEntries((requiredFields.get(engine) ?? []).map((field) => [field, crypto.randomUUID()]));
}

/**
 * The address the connection of `engine` names: an endpoint URL of the scheme `--host-endpoint` names for it at
 * 127.0.0.1 and `port`, with no port field, or the host 127.0.0.1 and `port`, each left out for an engine `--no-host`
 * or `--no-port` names.
 */
function addressOf(engine, port) {
  const scheme = hostEndpoints.get(engine);
  if (scheme !== undefined) return { host: `${scheme}://127.0.0.1:${port}/` };
  return { ...(noHost.has(engine) ? {} : { host: "127.0.0.1" }), ...(noPort.has(engine) ? {} : { port }) };
}

/**
 * Opens the engine `engine` at its address (`addressOf`), and on a directory as its database when it is granted a local file,
 * with a generated value in each field its manifest requires, and answers what its build and its connect answered.
 */
async function open(engine) {
  const port = await closedPort();
  const directory = localFile.has(engine) ? fs.mkdtempSync(path.join(os.tmpdir(), "lib-load-file-")) : undefined;
  try {
    let provider;
    try {
      provider = await entry.createDatabaseProvider({
        ...generatedFields(engine),
        id: `lib-load-${engine}`,
        name: engine,
        type: engine,
        ...addressOf(engine, port),
        ...(directory === undefined ? {} : { database: directory }),
        createdAt: new Date(0),
      });
    } catch (error) {
      return rejected(engine, "build", error);
    }
    try {
      await provider.connect();
    } catch (error) {
      return { ...rejected(engine, "connect", error), packageOwn: entry.isProviderPackageOpenFailure(error) };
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

// A provider package in the backend's bundled directory, through the forked child on the runtime
// LIBREDB_BACKEND_RUNTIME names: the child admits the package at its start, before it answers initialize, lists its
// engine by the display name and fields its manifest declares, opens a connection of it and runs a statement through
// its package session. The package is planted on disk with neutral names (test/fakes/planted-package.ts) and answers by
// itself, since the child is another process; no container is started. The child is forked with the supervisor's
// options, the bundled directory pointed at the planted one in place of the extension's own dist/providers.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backendForkOptions } from "../../src/host/fork-options";
import {
  type EngineCatalog,
  METHODS,
  type OpenResult,
  type QueryPage,
  type RunTargetResult,
  type WireConnection,
} from "../../src/protocol";
import { type BackendSession, openSession } from "../backend-session";
import { PLANTED_ROWS, writePlantedPackages } from "../fakes/planted-package";
import { type BackendRuntime, backendRuntime } from "./runtime";

const EXTENSION_ROOT = join(__dirname, "..", "..");

const PLANTED = {
  name: "acme-it-planted",
  engine: "acmeitplanted",
  displayName: "Acme It Planted",
  commitKeyword: "SETTLE",
};

describe("a provider package in the backend child's bundled directory", () => {
  let runtime: BackendRuntime;
  let session: BackendSession;
  // The real path, so the lock's read reaches the same step on macOS, whose temporary directory is a link.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "libredb-it-planted-")));
  // The connection's file lies outside the bundled directory, since core refuses a path in a providers directory.
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), "libredb-it-planted-data-")));

  before(async () => {
    runtime = await backendRuntime();
    console.log(`runtime ${runtime.name}: ${runtime.execPath}`);
    writePlantedPackages(dir, [PLANTED]);
    const options = backendForkOptions(EXTENSION_ROOT, runtime.execPath);
    session = openSession(
      fork(join(EXTENSION_ROOT, "dist", "backend.js"), [], {
        ...options,
        env: { ...options.env, LIBREDB_BUNDLED_PROVIDERS_DIR: dir },
      }),
    );
  });

  after(async () => {
    assert.equal(await session.connection.sendRequest(METHODS.shutdown), null);
    session.connection.sendNotification("exit");
    rmSync(dir, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  });

  it("a planted package in the backend's bundled directory is admitted, listed, opened and queried", async () => {
    const initialized = await session.initialize();
    // Admitted before initialize was answered: its log line is out, and its engine is in the enabled set.
    assert.match(
      session.stdout(),
      /package=acme-it-planted 1\.0\.0.*directory=bundled.*A provider package was admitted/,
    );
    assert.ok(initialized.enabledProviders?.includes(PLANTED.engine));

    const { engines } = await session.connection.sendRequest<EngineCatalog>(METHODS.listEngines, {});
    const listed = engines.find((engine) => engine.type === PLANTED.engine);
    assert.ok(listed, "engines/list lists the planted engine");
    assert.equal(listed.label, PLANTED.displayName);
    assert.deepEqual(
      listed.fields.map(({ name }) => name),
      ["host", "port", "user", "password", "database"],
    );

    const connection: WireConnection = {
      id: "planted",
      name: "it planted",
      type: PLANTED.engine,
      host: "acme.example",
      port: 7000,
      user: "app",
      password: randomUUID(),
      // Absolute: a record with no register row is granted the restrictive file rule.
      database: join(data, "planted.db"),
      createdAt: new Date(0).toISOString(),
    } as WireConnection;
    const opened = await session.connection.sendRequest<OpenResult>(METHODS.openConnection, {
      connection,
      posture: { allowExternalFileAccess: true },
    });
    assert.equal(opened.description.commitKeyword, PLANTED.commitKeyword);
    assert.equal(opened.description.labels, null);

    // No register row reviews the engine's grammar, so the gate asks about every statement: the run carries the token
    // query/target offered.
    const statement = "SELECT 1";
    const target = await session.connection.sendRequest<RunTargetResult>(METHODS.runTarget, {
      connectionId: "planted",
      text: statement,
      selection: { start: 0, end: 0 },
      cursor: 0,
    });
    assert.ok(target.confirmation !== null);
    const page = await session.connection.sendRequest<QueryPage>(METHODS.runQuery, {
      connectionId: "planted",
      queryId: randomUUID(),
      statement,
      limit: 500,
      offset: 0,
      confirmation: { token: target.confirmation.token },
    });
    assert.deepEqual(
      page.rows.map((row) => [row.key, row.value]),
      PLANTED_ROWS,
    );
  });
});

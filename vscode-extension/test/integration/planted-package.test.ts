// A provider package in the backend's bundled directory, through the forked child on the runtime
// LIBREDB_BACKEND_RUNTIME names: the child admits the package at its start, before it answers initialize, lists its
// engine by the display name and fields its manifest declares, opens a connection of it and runs a statement through
// its package session, and a second package's Test Connection check answers through connection/test as on the server. The package is planted on disk with neutral names (test/fakes/planted-package.ts) and answers by
// itself, since the child is another process; no container is started. The child is forked with the supervisor's
// options, the bundled directory pointed at the planted one in place of the extension's own dist/providers, and
// NEXT_PUBLIC_APP_VERSION set, which the backend reads as Studio's version and hands every package call's context.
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
  type TestConnectionResult,
  type WireConnection,
} from "../../src/protocol";
import { type BackendSession, openSession } from "../backend-session";
import {
  PLANTED_FAILURE_CUES,
  PLANTED_FAILURE_WORDS,
  PLANTED_ROWS,
  PLANTED_VERSION_STATEMENT,
  writePlantedPackages,
} from "../fakes/planted-package";
import { type BackendRuntime, backendRuntime } from "./runtime";

const EXTENSION_ROOT = join(__dirname, "..", "..");

/** The Studio version the child is forked with, generated per run. */
const STUDIO_VERSION = `9.9.9-it-${randomUUID()}`;

const PLANTED = {
  name: "acme-it-planted",
  engine: "acmeitplanted",
  displayName: "Acme It Planted",
  commitKeyword: "SETTLE",
};

/** A second package, offering its Test Connection check; no register row grants it its own words. */
const CHECKED = {
  name: "acme-it-checked",
  engine: "acmeitchecked",
  displayName: "Acme It Checked",
  commitKeyword: "SETTLE",
  offersTestCheck: true,
};

/** Studio's caution in place of a package's cautions it refused (src/lib/api/test-connection.ts). */
const CHECKS_DID_NOT_FINISH =
  "The extra checks Test Connection runs for this connection did not finish, so a caution they would give may be missing.";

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
    writePlantedPackages(dir, [PLANTED, CHECKED]);
    const options = backendForkOptions(EXTENSION_ROOT, runtime.execPath);
    session = openSession(
      fork(join(EXTENSION_ROOT, "dist", "backend.js"), [], {
        ...options,
        env: { ...options.env, LIBREDB_BUNDLED_PROVIDERS_DIR: dir, NEXT_PUBLIC_APP_VERSION: STUDIO_VERSION },
      }),
    );
  });

  after(async () => {
    assert.equal(await session.connection.sendRequest(METHODS.shutdown), null);
    session.connection.sendNotification("exit");
    rmSync(dir, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  });

  it("a planted package in the backend's bundled directory is admitted, listed, opened and queried, its calls carrying Studio's version", async () => {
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

    // The execute's context carries the version the child reads from its environment.
    const versionTarget = await session.connection.sendRequest<RunTargetResult>(METHODS.runTarget, {
      connectionId: "planted",
      text: PLANTED_VERSION_STATEMENT,
      selection: { start: 0, end: 0 },
      cursor: 0,
    });
    assert.ok(versionTarget.confirmation !== null);
    const versionPage = await session.connection.sendRequest<QueryPage>(METHODS.runQuery, {
      connectionId: "planted",
      queryId: randomUUID(),
      statement: PLANTED_VERSION_STATEMENT,
      limit: 500,
      offset: 0,
      confirmation: { token: versionTarget.confirmation.token },
    });
    assert.deepEqual(
      versionPage.rows.map((row) => [row.key, row.value]),
      [["studioVersion", STUDIO_VERSION]],
    );
  });

  // Runs after the case above initialized the child, as mocha runs a describe's cases in order.
  it("a planted package's Test Connection check answers through connection/test as on the server", async () => {
    const tested = (user: string) =>
      session.connection.sendRequest<TestConnectionResult>(METHODS.testConnection, {
        connection: {
          id: `checked-${randomUUID()}`,
          name: "it checked",
          type: CHECKED.engine,
          host: "acme.example",
          port: 7000,
          user,
          password: randomUUID(),
          database: join(data, "checked.db"),
          createdAt: new Date(0).toISOString(),
        } as WireConnection,
        posture: { allowExternalFileAccess: true },
      });

    // No register row grants the package its words: the server's sentence naming the count, never the caution itself.
    const user = `reader-${randomUUID()}`;
    const answered = await tested(user);
    assert.equal(answered.success, true);
    assert.deepEqual(answered.warnings, [
      { message: "The provider package's Test Connection check gave 1 caution; the server's log holds its words." },
    ]);
    assert.ok(!JSON.stringify(answered).includes(user));

    // A check that throws answers Studio's caution, the test still a success, and none of the package's words.
    const failed = await tested(PLANTED_FAILURE_CUES.check);
    assert.equal(failed.success, true);
    assert.deepEqual(failed.warnings, [{ message: CHECKS_DID_NOT_FINISH }]);
    assert.ok(!JSON.stringify(failed).includes(PLANTED_FAILURE_WORDS));
  });
});

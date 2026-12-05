import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { forgetStorageLocation, storageLocation } from "@/lib/data-dir";
import { createDatabaseProvider } from "@/lib/db/factory";
import { RESERVED_STORAGE_PATH } from "@/lib/db/provider-files";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { ADMITTED_FILE, type DatabaseConnection, type WithAdmittedFile } from "@/lib/types";
import {
  builtLegacyStandIn,
  FakeLegacyProvider,
  fakeLegacyModule,
  LEGACY_STAND_IN,
} from "../../helpers/fake-legacy-provider";
import { craftedCatalog, withCatalog, withEngineRecord } from "../../helpers/package-catalog";

/** The host each build of the stand-in was handed, in order: the fake's build, recording its fourth argument. */
const hosts: unknown[] = [];
mock.module(LEGACY_STAND_IN.module, () => ({
  ...fakeLegacyModule(),
  [LEGACY_STAND_IN.buildName]: (
    connection: { readonly type: DatabaseConnection["type"] },
    _options: unknown,
    _context: unknown,
    host: unknown,
  ) => {
    hosts.push(host);
    return new FakeLegacyProvider(connection);
  },
}));

/**
 * The files Studio protects, and the file a provider opens, are decided against what this process held when they were
 * taken, not against whatever the working directory is when a provider connects (FND-2 slice 3, docs/SECURITY.md
 * control 3.45). This file changes its own working directory: it takes Studio's storage location in a scratch
 * directory T, as a boot does, then moves to another, U, as a module loaded into Studio's process could. Everything it
 * changes is restored in `afterAll`. Both directories are real paths, since on macOS the temporary directory is a
 * symbolic link.
 *
 * The engine granted a local file that a case builds is the legacy stand-in (tests/helpers/fake-legacy-provider.ts), its
 * provider module mounted with the fake legacy provider and its record crafted to open a local file (`FILED`) inside
 * `withCatalog`, build by build, or crafted to open none (`UNFILED`) for the engine that opens no file. The
 * fake opens no file, so a case reads the file core admitted (`ADMITTED_FILE`). The mount is the fake's module with a
 * build that records the host the legacy adapter's open hands it, so a case reads the root of a state directory
 * planted on the stand-in's record (`STATED`) as core decided it.
 */
const originalDirectory = process.cwd();
const originalStoragePath = process.env.STORAGE_SQLITE_PATH;
let first: string;
let later: string;

beforeAll(() => {
  first = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "libredb-cwd-first-")));
  later = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "libredb-cwd-later-")));
  delete process.env.STORAGE_SQLITE_PATH;
  process.chdir(first);
  forgetStorageLocation();
  // A real storage database holding a row of the server's own, which a connection that reached it could read.
  fs.mkdirSync(path.join(first, "data"));
  const own = new Database(path.join(first, "data", "libredb-storage.db"));
  own.run("CREATE TABLE own (secret TEXT)");
  own.run("INSERT INTO own VALUES ('server-own-row')");
  own.close();
  storageLocation();
});

afterAll(() => {
  process.chdir(originalDirectory);
  if (originalStoragePath === undefined) delete process.env.STORAGE_SQLITE_PATH;
  else process.env.STORAGE_SQLITE_PATH = originalStoragePath;
  forgetStorageLocation();
  fs.rmSync(first, { recursive: true, force: true });
  fs.rmSync(later, { recursive: true, force: true });
});

function connection(type: DatabaseConnection["type"], fields: Partial<DatabaseConnection>): DatabaseConnection {
  return { id: `cwd-${type}`, name: `cwd ${type}`, type, createdAt: new Date(0), ...fields } as DatabaseConnection;
}

/** The legacy stand-in, read under `FILED` as an engine granted a local file. */
const STAND_IN = LEGACY_STAND_IN.type;

/** Studio's catalog with the stand-in's record crafted to open a local file, its other grants its own. */
const FILED = craftedCatalog({ [STAND_IN]: { opensLocalFile: true } });

/**
 * Studio's catalog with the stand-in's record crafted to open no file: the engine that opens no file, a networked one's
 * record, which PostgreSQL's legacy record was until it moved into its provider package (#3177).
 */
const UNFILED = craftedCatalog({ [STAND_IN]: { opensLocalFile: false } });

/** A state directory planted on the stand-in's record, its variable named for this file alone and unset by it. */
const STATE_DIRECTORY = Object.freeze({ name: "acme-state", environment: "ACME_WORKING_DIRECTORY_STATE_ROOT" });

/** Studio's catalog with the stand-in's record declaring `STATE_DIRECTORY`. */
const STATED = withEngineRecord(
  craftedCatalog({}),
  STAND_IN,
  (engine) => ({ ...engine, stateDirectory: STATE_DIRECTORY }) as EngineRecord,
);

/** The one host the stand-in's build was handed since `hosts` was emptied, frozen. */
function onlyHost(): { readonly stateDirectory?: string } {
  expect(hosts).toHaveLength(1);
  const [host] = hosts as [{ readonly stateDirectory?: string }];
  expect(Object.isFrozen(host)).toBe(true);
  return host;
}

test("the provider the factory built is the fake", async () => {
  expect(await builtLegacyStandIn()).toBeInstanceOf(FakeLegacyProvider);
});

describe("the files Studio protects and the file a provider opens do not move with the working directory (FND-2 slice 3)", () => {
  test("after the working directory changes, LibreDB connections to Studio's storage database, its sidecars and the bootstrap file are refused by absolute path before the provider is built", async () => {
    process.chdir(later);
    const answers: [string, string, string | null][] = [];
    for (const type of ["libredb"] as const) {
      for (const name of [
        "libredb-storage.db",
        "libredb-storage.db-wal",
        "libredb-storage.db-shm",
        "auth-bootstrap.json",
      ]) {
        const database = path.join(first, "data", name);
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next build.
        const refused = await createDatabaseProvider(connection(type, { database })).then(
          () => null,
          (error: unknown) => (error as Error).message,
        );
        answers.push([type, name, refused]);
      }
    }
    expect(answers.filter(([, , refused]) => refused !== RESERVED_STORAGE_PATH)).toEqual([]);
    expect(fs.existsSync(path.join(first, "data", "auth-bootstrap.json"))).toBe(false);
  });

  test("a connection of an engine granted a local file, built with a relative path, is handed the file it named when it was built, after the working directory changes", async () => {
    process.chdir(first);
    const provider = await withCatalog(FILED, () =>
      createDatabaseProvider(connection(STAND_IN, { database: "user.db" })),
    );
    process.chdir(later);
    try {
      await provider.connect();
      expect((provider.config as WithAdmittedFile)[ADMITTED_FILE]).toBe(path.join(first, "user.db"));
    } finally {
      await provider.disconnect();
    }
    expect(fs.existsSync(path.join(later, "user.db"))).toBe(false);
  });

  test("a legacy provider is handed the state directory root core decided when it was built, after the working directory and its variable change", async () => {
    process.chdir(first);
    delete process.env[STATE_DIRECTORY.environment];
    hosts.length = 0;
    await withCatalog(STATED, () => createDatabaseProvider(connection(STAND_IN, { host: "db.example.test" })));
    process.chdir(later);
    process.env[STATE_DIRECTORY.environment] = path.join(later, "moved-state");
    try {
      const decided = path.join(first, "data", STATE_DIRECTORY.name);
      expect(onlyHost().stateDirectory).toBe(decided);
    } finally {
      delete process.env[STATE_DIRECTORY.environment];
    }
  });

  test("a legacy provider built after the working directory changed, with its state directory's variable unset, is handed the root under the storage location, not under the new working directory", async () => {
    process.chdir(later);
    delete process.env[STATE_DIRECTORY.environment];
    hosts.length = 0;
    await withCatalog(STATED, () => createDatabaseProvider(connection(STAND_IN, { host: "db.example.test" })));
    const root = onlyHost().stateDirectory as string;
    expect(root).toBe(path.join(first, "data", STATE_DIRECTORY.name));
    expect(root.startsWith(`${later}${path.sep}`)).toBe(false);
  });
});

describe("the first provider built takes the storage location, whatever its engine (FND-2 slice 3)", () => {
  afterAll(() => {
    process.chdir(first);
    forgetStorageLocation();
    storageLocation();
  });

  // The networked row is the stand-in under `UNFILED`, an engine that opens no file; the other row and the refused
  // target are the stand-in under `FILED`.
  test.each([
    ["a networked connection", false, { type: STAND_IN, host: "127.0.0.1", port: 1, database: "app" }],
    ["a :memory: connection of an engine granted a local file", true, { type: STAND_IN, database: ":memory:" }],
  ] as const)(
    "after %s is built first and the working directory changes, a connection to the storage database is still refused",
    async (_label, granted, fields) => {
      process.chdir(first);
      forgetStorageLocation();
      const build = () => createDatabaseProvider(connection(fields.type, fields as Partial<DatabaseConnection>));
      await withCatalog(granted ? FILED : UNFILED, build);
      process.chdir(later);
      const refused = await withCatalog(FILED, () =>
        createDatabaseProvider(connection(STAND_IN, { database: path.join(first, "data", "libredb-storage.db") })).then(
          () => null,
          (error: unknown) => (error as Error).message,
        ),
      );
      expect(refused).toBe(RESERVED_STORAGE_PATH);
    },
  );
});

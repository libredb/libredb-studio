import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { forgetStorageLocation } from "@/lib/data-dir";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  admittedFile,
  admittedFileConnection,
  FILE_NAME_NOT_TEXT,
  NO_FILE_AFTER_SCHEME,
  namesInMemoryDatabase,
} from "@/lib/db/provider-files";
import { DatabaseConfigError, UnknownProviderError } from "@/lib/db/errors";
import { type EngineConnection, type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { sessionCapacity } from "@/lib/db/session-capacity";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { ADMITTED_FILE, type DatabaseConnection, type DatabaseType, type WithAdmittedFile } from "@/lib/types";
import { PACKAGE_STAND_IN } from "../../helpers/fake-package-provider";
import { legacyRegisterTable } from "../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  craftedCatalog,
  opensLocalFile as declaresLocalFile,
  packageRow,
  withCatalog,
} from "../../helpers/package-catalog";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";

const opensLocalFile = legacyRegisterTable("opensLocalFile");

/**
 * The host's session capacity class (docs/providers/CONTRACT.md, clause C-66): whether a connection's object tree reads
 * on the editor's session (`one`) or on a metadata session of its own (`several`), decided from Studio's records and
 * the connection alone. The admission's reading of an in-memory name is the class's too, so the agreement case runs
 * the real admission against a storage location under its own scratch directory, as tests/unit/lib/db/provider-files.test.ts
 * does, and no file of this checkout is reserved or created.
 *
 * The file engine whose record names no reason for one session is the package stand-in
 * (tests/helpers/fake-package-provider.ts), the embedded store, served from its provider package since #3182, with its
 * record crafted to open a local file and keep no single-writer file (`FILED`), read inside `withCatalog`. The
 * connection string legs PostgreSQL's crafted record carried left with it: the stand-in accepts no connection string.
 */

const originalStoragePath = process.env.STORAGE_SQLITE_PATH;
const originalDirectory = process.cwd();
let scratch: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "libredb-session-capacity-")));
  process.env.STORAGE_SQLITE_PATH = path.join(scratch, "studio", "libredb-storage.db");
  forgetStorageLocation();
  process.chdir(scratch);
});

afterAll(() => {
  process.chdir(originalDirectory);
  if (originalStoragePath === undefined) delete process.env.STORAGE_SQLITE_PATH;
  else process.env.STORAGE_SQLITE_PATH = originalStoragePath;
  forgetStorageLocation();
  rmSync(scratch, { recursive: true, force: true });
});

/** A connection of `type`: a file where the engine opens a local file, a host otherwise, with `overrides` on top. */
function connection(type: DatabaseType, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  const opensFile = opensLocalFile[type];
  return {
    id: `capacity-${type}`,
    name: `Capacity ${type}`,
    type,
    ...(opensFile ? { database: "orders.db" } : { host: "db.example.com", port: 1, database: "orders" }),
    createdAt: new Date(0),
    ...overrides,
  } as DatabaseConnection;
}

/** A connection of the published engine `record`: a file where its record opens a local file, a host otherwise. */
function publishedConnection(record: EngineRecord, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: `capacity-${record.id}`,
    name: `Capacity ${record.id}`,
    type: record.id,
    ...(record.grants.opensLocalFile
      ? { database: "orders.db" }
      : { host: "db.example.com", port: 1, database: "orders" }),
    createdAt: new Date(0),
    ...overrides,
  } as DatabaseConnection;
}

/** The published server catalog and its records, in its order. */
const PUBLISHED = publishedServerCatalog();
const PUBLISHED_RECORDS = [...PUBLISHED.engines.values()];

/** The package stand-in, read under `FILED` as an engine granted a local file. */
const STAND_IN = PACKAGE_STAND_IN.type;

/** Studio's catalog with the stand-in's record crafted to open a local file and name no reason for one session. */
const FILED = craftedCatalog({ [STAND_IN]: { opensLocalFile: true, singleWriterFile: false, servesOneSession: null } });

/** The in-memory spellings the admission reads as `:memory:`, on the engines that accept them, read under `FILED`. */
const IN_MEMORY_CASES: readonly [string, DatabaseConnection][] = [
  ['a file engine\'s database ":memory:"', connection(STAND_IN, { database: ":memory:" })],
  // The connection string spellings ("file::memory:", ":memory:" without a scheme) left with PostgreSQL's move into its
  // provider package (#3177): the stand-in is LibreDB now, which reads its database and never a connection string, and
  // no legacy engine left accepts one (backlog PP398).
];

/** Names that only look like memory, read under `FILED`: the admission resolves each as a relative file path. */
const FILE_CASES: readonly [string, DatabaseConnection][] = [
  ['a file engine\'s database ":MEMORY:"', connection(STAND_IN, { database: ":MEMORY:" })],
  ['a file engine\'s database " :memory:"', connection(STAND_IN, { database: " :memory:" })],
  ['a file engine\'s database ":memory:x"', connection(STAND_IN, { database: ":memory:x" })],
  ['a file engine\'s database "orders.db"', connection(STAND_IN, { database: "orders.db" })],
  ['a file engine\'s database ":memory:named"', connection(STAND_IN, { database: ":memory:named" })],
];

describe("sessionCapacity", () => {
  test("the one-session engines are those whose record's grant states servesOneSession, over every published engine", async () => {
    const stating = nonEmptySubjects(
      "the published engines stating servesOneSession",
      PUBLISHED_RECORDS.filter(({ grants }) => grants.servesOneSession !== null).map(({ id }) => id),
    );
    // Vacuity: a record and a class that both answered everything would agree below.
    expect(stating.length).toBeLessThan(PUBLISHED_RECORDS.length);
    const one = await withCatalog(PUBLISHED, () =>
      PUBLISHED_RECORDS.filter((record) => sessionCapacity(publishedConnection(record), undefined) === "one").map(
        ({ id }) => id,
      ),
    );
    expect(one).toEqual([...stating]);
  });

  test("an in-memory database serves one session on every engine that opens a local file", async () => {
    await withCatalog(FILED, () => {
      for (const [label, record] of IN_MEMORY_CASES) {
        expect([label, sessionCapacity(record, record.type)]).toEqual([label, "one"]);
      }
      // The crafted record names no reason, so its in-memory answer is the connection's alone.
      expect(servedEngineRecord(STAND_IN).grants.servesOneSession).toBeNull();
      expect(sessionCapacity(connection(STAND_IN, { database: "orders.db" }), STAND_IN)).toBe("several");
    });
    // Every published engine that opens a local file answers one for an in-memory name, whatever its record says.
    const filed = nonEmptySubjects(
      "the published engines that open a local file",
      PUBLISHED_RECORDS.filter(({ grants }) => grants.opensLocalFile),
    );
    await withCatalog(PUBLISHED, () => {
      for (const record of filed) {
        const answer = sessionCapacity(publishedConnection(record, { database: ":memory:" }), undefined);
        expect([record.id, answer]).toEqual([record.id, "one"]);
      }
    });
  });

  test("a name the file admission reads as a file is a file, whatever it spells", async () => {
    await withCatalog(FILED, () => {
      for (const [label, record] of FILE_CASES.filter(([, each]) => each.type === STAND_IN)) {
        expect([label, sessionCapacity(record, record.type)]).toEqual([label, "several"]);
      }
    });
    // An engine that opens no local file never reads its database as memory, whatever it is named: the stand-in's
    // record crafted to open none.
    const networked = { opensLocalFile: false, singleWriterFile: false, servesOneSession: null };
    await withCatalog(craftedCatalog({ [STAND_IN]: networked }), () => {
      const named = connection(STAND_IN, { database: ":memory:" });
      expect(sessionCapacity(named, STAND_IN)).toBe("several");
      expect(namesInMemoryDatabase(named, STAND_IN)).toBe(false);
    });
  });

  test("the class and the file admission read one in-memory name", async () => {
    const admitted = (record: DatabaseConnection) =>
      (admittedFileConnection(record) as DatabaseConnection & WithAdmittedFile)[ADMITTED_FILE];
    await withCatalog(FILED, () => {
      for (const [label, record] of [...IN_MEMORY_CASES, ...FILE_CASES]) {
        expect([label, namesInMemoryDatabase(record, record.type)]).toEqual([label, admitted(record) === ":memory:"]);
      }
      // Vacuity: both sides of the agreement are reached.
      expect(IN_MEMORY_CASES.every(([, record]) => namesInMemoryDatabase(record, record.type))).toBe(true);
      expect(FILE_CASES.some(([, record]) => namesInMemoryDatabase(record, record.type))).toBe(false);
    });
  });

  test("a package engine's in-memory database serves one session, and its file serves several", async () => {
    const filed = admittedFor("acme-capacity-filed", admittedManifest("acmecapfiled", declaresLocalFile));
    const unfiled = admittedFor("acme-capacity-unfiled", admittedManifest("acmecapunfiled"));
    const catalog = composeServerCatalog(
      [filed, unfiled],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([
        packageRow(filed, "acmecapfiled", { opensLocalFile: true }),
        packageRow(unfiled, "acmecapunfiled", { opensLocalFile: false }),
      ]),
    );
    const planted = (type: string, overrides: Record<string, unknown>): EngineConnection =>
      ({ id: `capacity-${type}`, name: type, type, createdAt: new Date(0), ...overrides }) as EngineConnection;
    const inMemory = [
      planted("acmecapfiled", { database: ":memory:" }),
      planted("acmecapfiled", { connectionString: "file::memory:" }),
      planted("acmecapfiled", { connectionString: ":memory:" }),
    ];
    const files = [
      planted("acmecapfiled", { database: "orders.db" }),
      planted("acmecapfiled", { database: ":MEMORY:" }),
      planted("acmecapfiled", { database: " :memory:" }),
      planted("acmecapfiled", { database: ":memory:x" }),
    ];
    await withCatalog(catalog, () => {
      const filedEngine = servedEngineRecord("acmecapfiled");
      // Vacuity: the plant is a package engine granted a local file that accepts a connection string.
      expect(filedEngine.offers.legacyProvider).toBe(false);
      expect(filedEngine.grants.opensLocalFile).toBe(true);
      expect(filedEngine.grants.servesOneSession).toBeNull();
      expect(filedEngine.connection.connectionStringAccepted).toBe(true);

      for (const record of inMemory) expect([record, sessionCapacity(record, undefined)]).toEqual([record, "one"]);
      for (const record of files) expect([record, sessionCapacity(record, undefined)]).toEqual([record, "several"]);
      // A row that grants no local file never reads the database as memory.
      const unfiledMemory = planted("acmecapunfiled", { database: ":memory:" });
      expect(servedEngineRecord("acmecapunfiled").grants.opensLocalFile).toBe(false);
      expect(sessionCapacity(unfiledMemory, undefined)).toBe("several");
      expect(namesInMemoryDatabase(unfiledMemory, undefined)).toBe(false);

      // A name the admission refuses is refused by its sentence, naming the provider the caller states, or none.
      for (const [overrides, sentence] of [
        [{ database: 5 }, FILE_NAME_NOT_TEXT],
        [{ connectionString: "file:" }, NO_FILE_AFTER_SCHEME],
      ] as const) {
        const record = planted("acmecapfiled", overrides);
        for (const provider of [undefined, "acmecapfiled" as DatabaseType]) {
          const refused = (() => {
            try {
              sessionCapacity(record, provider);
            } catch (error) {
              return error;
            }
          })();
          expect(refused).toBeInstanceOf(DatabaseConfigError);
          expect([(refused as Error).message, (refused as DatabaseConfigError).provider]).toEqual([sentence, provider]);
        }
      }

      // The class and the admission, in a provider package's form, read one in-memory name.
      for (const record of [...inMemory, ...files]) {
        const admitted = admittedFile(filedEngine, record, { provider: undefined, filesystemDetail: "code" });
        expect([record, namesInMemoryDatabase(record, undefined)]).toEqual([record, admitted === ":memory:"]);
      }
    });
  });

  test("the class reads Studio's records and the connection, never a provider or a manifest", () => {
    const source = readFileSync(path.join(originalDirectory, "src/lib/db/session-capacity.ts"), "utf8");
    const imports = [...source.matchAll(/^import[^;]*?from\s+"([^"]+)";/gm)].map((match) => match[1]).sort();
    expect(imports).toEqual(["./provider-files", "./server-catalog", "@/lib/types"]);
    // A connection whose type names no engine is refused by name by the record's lookup, before the connection is read.
    const refused = (() => {
      try {
        sessionCapacity(connection("postgres", { type: "nonesuch" as DatabaseType }), undefined);
      } catch (error) {
        return error;
      }
    })();
    expect(refused).toBeInstanceOf(UnknownProviderError);
    expect((refused as Error).message).toBe(unknownTypeSentence("nonesuch"));
  });
});

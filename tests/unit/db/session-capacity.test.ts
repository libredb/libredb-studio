import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { forgetStorageLocation } from "@/lib/data-dir";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  admittedFile,
  admittedFileConnection,
  FILE_NAME_NOT_TEXT,
  NO_FILE_AFTER_SCHEME,
  namesInMemoryDatabase,
} from "@/lib/db/provider-files";
import { DatabaseConfigError, UnknownProviderError } from "@/lib/db/errors";
import { type EngineConnection, servedEngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { sessionCapacity } from "@/lib/db/session-capacity";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { ADMITTED_FILE, type DatabaseConnection, type DatabaseType, type WithAdmittedFile } from "@/lib/types";
import { legacyRegisterTable } from "../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  opensLocalFile as declaresLocalFile,
  packageRow,
  withCatalog,
} from "../../helpers/package-catalog";
import { legacyEngineIds, shippedEngines } from "../../helpers/shipped-engines";

const opensLocalFile = legacyRegisterTable("opensLocalFile");
const servesOneSession = legacyRegisterTable("servesOneSession");

/**
 * The host's session capacity class (docs/providers/CONTRACT.md, clause C-66): whether a connection's object tree reads
 * on the editor's session (`one`) or on a metadata session of its own (`several`), decided from Studio's records and
 * the connection alone. The admission's reading of an in-memory name is the class's too, so the agreement case runs
 * the real admission against a storage location under its own scratch directory, as tests/unit/lib/db/provider-files.test.ts
 * does, and no file of this checkout is reserved or created.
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

/** The in-memory spellings the admission reads as `:memory:`, on the engines that accept them. */
const IN_MEMORY_CASES: readonly [string, DatabaseConnection][] = [
  ['SQLite database ":memory:"', connection("sqlite", { database: ":memory:" })],
  ['SQLite connection string "file::memory:"', connection("sqlite", { connectionString: "file::memory:" })],
  ['DuckDB database ":memory:"', connection("duckdb", { database: ":memory:" })],
  ['SQLite connection string ":memory:" without a scheme', connection("sqlite", { connectionString: ":memory:" })],
];

/** Names that only look like memory: the admission resolves each as a relative file path. */
const FILE_CASES: readonly [string, DatabaseConnection][] = [
  ['SQLite database ":MEMORY:"', connection("sqlite", { database: ":MEMORY:" })],
  ['SQLite database " :memory:"', connection("sqlite", { database: " :memory:" })],
  ['SQLite database ":memory:x"', connection("sqlite", { database: ":memory:x" })],
  ['SQLite connection string "file::MEMORY:"', connection("sqlite", { connectionString: "file::MEMORY:" })],
  ['SQLite database "orders.db"', connection("sqlite")],
  ['DuckDB database ":memory:named"', connection("duckdb", { database: ":memory:named" })],
];

describe("sessionCapacity", () => {
  test("the one-session engines are those whose declaration or manifest grant states servesOneSession, over every shipped engine", () => {
    const stating = shippedEngines().filter(({ grants }) => grants.servesOneSession !== null);
    // Vacuity over the union: a record and a class that both answered nothing, or everything, would agree below.
    expect(stating.length).toBeGreaterThan(0);
    expect(stating.length).toBeLessThan(shippedEngines().length);
    const one = legacyEngineIds().filter((type) => sessionCapacity(connection(type), type) === "one");
    expect<readonly string[]>(one).toEqual(stating.filter(({ layout }) => layout === "legacy").map(({ id }) => id));
    expect(one).toEqual(SHIPPED_DATABASE_TYPES.filter((type) => servesOneSession[type] !== null));
  });

  test("an in-memory database serves one session on every engine that opens a local file", () => {
    for (const [label, record] of IN_MEMORY_CASES) {
      expect([label, sessionCapacity(record, record.type)]).toEqual([label, "one"]);
    }
    // SQLite is the engine whose record names no reason, so its in-memory answer is the connection's alone.
    expect(servesOneSession.sqlite).toBeNull();
    expect(sessionCapacity(connection("sqlite"), "sqlite")).toBe("several");
    // Every engine that opens a local file answers one for an in-memory name, whatever its record says.
    for (const type of SHIPPED_DATABASE_TYPES.filter((each) => opensLocalFile[each])) {
      expect([type, sessionCapacity(connection(type, { database: ":memory:" }), type)]).toEqual([type, "one"]);
    }
  });

  test("a name the file admission reads as a file is a file, whatever it spells", () => {
    for (const [label, record] of FILE_CASES.filter(([, each]) => each.type === "sqlite")) {
      expect([label, sessionCapacity(record, record.type)]).toEqual([label, "several"]);
    }
    // An engine that opens no local file never reads its database as memory, whatever it is named.
    expect(sessionCapacity(connection("postgres", { database: ":memory:" }), "postgres")).toBe("several");
    expect(namesInMemoryDatabase(connection("postgres", { database: ":memory:" }), "postgres")).toBe(false);
  });

  test("the class and the file admission read one in-memory name", () => {
    const admitted = (record: DatabaseConnection) =>
      (admittedFileConnection(record) as DatabaseConnection & WithAdmittedFile)[ADMITTED_FILE];
    for (const [label, record] of [...IN_MEMORY_CASES, ...FILE_CASES]) {
      expect([label, namesInMemoryDatabase(record, record.type)]).toEqual([label, admitted(record) === ":memory:"]);
    }
    // Vacuity: both sides of the agreement are reached.
    expect(IN_MEMORY_CASES.every(([, record]) => namesInMemoryDatabase(record, record.type))).toBe(true);
    expect(FILE_CASES.some(([, record]) => namesInMemoryDatabase(record, record.type))).toBe(false);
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

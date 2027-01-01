import assert from "node:assert/strict";
import { DatabaseConfigError } from "@/lib/db/errors";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { checkLocalFile } from "../../../src/backend/local-file";
import { committedPackageCatalog, opensFile, PACKAGE_ENGINE, plantedPackageCatalog } from "../../fakes/package-catalog";

const createdAt = new Date(0);
const trusted = { allowExternalFileAccess: true };
const restricted = { allowExternalFileAccess: false };

/**
 * LibreDB's catalog, its provider package's committed record, which grants a local file: the legacy engine whose record
 * granted one stood here until LibreDB, the last, moved into its provider package (#3182), and the legacy branch leaves
 * with the legacy machinery (backlog PP398). A package record's refusal names no provider.
 */
const LIBREDB_CATALOG: ServerCatalog = committedPackageCatalog("provider-libredb");
const LEGACY_FILE: EngineRecord = (() => {
  const engine = LIBREDB_CATALOG.engines.get("libredb");
  if (engine === undefined || !engine.grants.opensLocalFile) throw new Error("LibreDB's record grants no local file");
  return engine;
})();

/** A connection of `LEGACY_FILE`'s engine naming `database`, the file its record grants. */
const legacyFile = (database?: string): DatabaseConnection => ({
  id: "s",
  name: "s",
  type: LEGACY_FILE.id as DatabaseConnection["type"],
  database,
  createdAt,
});

/** LibreDB's catalog with its record crafted to grant no local file, so its connection is left alone as a server's is. */
function grantingNoneCatalog(): ServerCatalog {
  const engines = new Map(LIBREDB_CATALOG.engines);
  engines.set(
    LEGACY_FILE.id,
    Object.freeze({ ...LEGACY_FILE, grants: Object.freeze({ ...LEGACY_FILE.grants, opensLocalFile: false }) }),
  );
  return { engines, unavailable: new Map(), unloadedFieldClasses: new Map(), notInUse: new Map() };
}

/** `read`'s answer with `catalog` installed, forgotten again whatever `read` does. */
function withCatalog<T>(catalog: ServerCatalog, read: () => T): T {
  installServerCatalog(catalog);
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
}

/** The refusal checkLocalFile throws under LibreDB's catalog, or undefined when it lets the connection through. */
function refusalOf(connection: DatabaseConnection, posture = trusted): DatabaseConfigError | undefined {
  if (serverCatalogInstalled()) return refusalUnder(connection, posture);
  return withCatalog(LIBREDB_CATALOG, () => refusalUnder(connection, posture));
}

/** The refusal checkLocalFile throws under the installed catalog, or undefined when it lets the connection through. */
function refusalUnder(connection: DatabaseConnection, posture: typeof trusted): DatabaseConfigError | undefined {
  try {
    checkLocalFile(connection, posture);
    return undefined;
  } catch (error) {
    assert.ok(error instanceof DatabaseConfigError);
    return error;
  }
}

const RELATIVE = `Enter the ${LEGACY_FILE.displayName} database file as an absolute path: a relative path resolves inside the extension's own folder, which an update replaces.`;
const RESTRICTED = `Restricted Mode: LibreDB opens no ${LEGACY_FILE.displayName} database until you trust this workspace.`;

describe("checkLocalFile", () => {
  it("lets an absolute path through in a trusted workspace", () => {
    assert.equal(refusalOf(legacyFile("/home/you/app.db")), undefined);
  });

  it("lets an in-memory database through, named or left empty", () => {
    assert.equal(refusalOf(legacyFile(":memory:")), undefined);
    assert.equal(refusalOf(legacyFile("")), undefined);
    assert.equal(refusalOf(legacyFile()), undefined);
  });

  it("refuses a relative path, which would resolve inside the extension's own folder", () => {
    const refused = refusalOf(legacyFile("app.db"));
    assert.equal(refused?.message, RELATIVE);
    // A package record's refusal names no provider; the legacy record named its type (parity ledger row
    // libredb/refusalProvider).
    assert.equal(refused?.provider, undefined);
    assert.ok(refusalOf(legacyFile("./data/app.db")));
  });

  it("refuses every file-opening connection in Restricted Mode, in-memory included, naming workspace trust", () => {
    for (const database of ["/home/you/app.db", ":memory:"]) {
      assert.equal(refusalOf(legacyFile(database), restricted)?.message, RESTRICTED);
    }
    assert.equal(serverCatalogInstalled(), false);
  });

  it("leaves an engine that reaches a server alone, whatever its database field and the workspace's trust", () => {
    // PostgreSQL, served by its provider package, whose record grants no local file.
    const postgres: DatabaseConnection = { id: "p", name: "p", type: "postgres", database: "app", createdAt };
    withCatalog(committedPackageCatalog("provider-postgres"), () => {
      assert.equal(refusalOf(postgres), undefined);
      assert.equal(refusalOf(postgres, restricted), undefined);
    });
  });

  it("reads the connection's record's grant: an engine whose record grants a local file is checked, and one whose record grants none is left alone", () => {
    // One connection type under two records: LibreDB's package record, which grants a local file, and the crafted one
    // that grants none. Only the record differs.
    const connection = legacyFile("app.db");
    assert.equal(refusalOf(connection)?.message, RELATIVE);
    assert.equal(refusalOf(connection, restricted)?.message, RESTRICTED);
    withCatalog(grantingNoneCatalog(), () => {
      assert.equal(refusalOf(connection), undefined);
      assert.equal(refusalOf(connection, restricted), undefined);
    });
    assert.equal(serverCatalogInstalled(), false);
  });

  it("a package engine granted a local file is refused a relative path and Restricted Mode, naming no provider", () => {
    // The planted engine opens a local file named by `database` or by a connection string it accepts, as the file
    // admission reads the name (`opensFile`). `isAbsolute` is the platform's: `app.db` and `data/app.db` are relative
    // on every platform, and `/home/you/app.db` is absolute on every platform (rooted on Windows), as the cases above
    // rely on.
    const planted = (fields: Record<string, unknown>) =>
      ({ id: "a", name: "a", type: PACKAGE_ENGINE, createdAt, ...fields }) as unknown as DatabaseConnection;
    const relative =
      "Enter the Acme Form database file as an absolute path: a relative path resolves inside the extension's own folder, which an update replaces.";
    installServerCatalog(plantedPackageCatalog(opensFile));
    try {
      for (const fields of [{ database: "/home/you/app.db" }, { database: ":memory:" }]) {
        const refused = refusalOf(planted(fields), restricted);
        assert.equal(
          refused?.message,
          "Restricted Mode: LibreDB opens no Acme Form database until you trust this workspace.",
        );
        assert.equal(refused?.provider, undefined);
      }
      for (const fields of [{ database: "app.db" }, { connectionString: "file:data/app.db" }]) {
        const refused = refusalOf(planted(fields));
        assert.deepEqual([fields, refused?.message, refused?.provider], [fields, relative, undefined]);
      }
      // The connection string is the name the admission reads where it is set, so a relative database beside it is not.
      assert.equal(refusalOf(planted({ connectionString: "file:/home/you/app.db", database: "app.db" })), undefined);
      for (const fields of [
        { database: ":memory:" },
        { connectionString: "file::memory:" },
        { database: "" },
        {},
        { database: "/home/you/app.db" },
      ]) {
        assert.deepEqual([fields, refusalOf(planted(fields))], [fields, undefined]);
      }
    } finally {
      forgetServerCatalog();
    }
    assert.equal(serverCatalogInstalled(), false);
  });
});

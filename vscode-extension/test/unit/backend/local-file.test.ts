import assert from "node:assert/strict";
import { DatabaseConfigError } from "@/lib/db/errors";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import type { DatabaseConnection } from "@/lib/types";
import { checkLocalFile } from "../../../src/backend/local-file";
import { opensFile, PACKAGE_ENGINE, plantedPackageCatalog } from "../../fakes/package-catalog";

const createdAt = new Date(0);
/** A PostgreSQL connection naming `database`, a file under `GRANTING`, where its record grants a local file. */
const postgresFile = (database?: string): DatabaseConnection => ({
  id: "s",
  name: "s",
  type: "postgres",
  database,
  createdAt,
});
const trusted = { allowExternalFileAccess: true };
const restricted = { allowExternalFileAccess: false };

/**
 * The legacy adapter's records with PostgreSQL's record crafted to grant a local file, so a PostgreSQL connection is
 * checked as a file-opening engine's is. The child installs no catalog, so its legacy records answer; a case that reads
 * this one installs it and forgets it whatever happens (`withGrantingCatalog`).
 */
function grantingCatalog(): ServerCatalog {
  const engines = new Map(LEGACY_ENGINES);
  const engine = LEGACY_ENGINES.get("postgres") as EngineRecord;
  engines.set(
    "postgres",
    Object.freeze({ ...engine, grants: Object.freeze({ ...engine.grants, opensLocalFile: true }) }),
  );
  return { engines, unavailable: new Map() };
}

/** `read`'s answer with `grantingCatalog()` installed, forgotten again whatever `read` does. */
function withGrantingCatalog<T>(read: () => T): T {
  installServerCatalog(grantingCatalog());
  try {
    return read();
  } finally {
    forgetServerCatalog();
  }
}

/** The refusal checkLocalFile throws, or undefined when it lets the connection through. */
function refusalOf(connection: DatabaseConnection, posture = trusted): DatabaseConfigError | undefined {
  try {
    checkLocalFile(connection, posture);
    return undefined;
  } catch (error) {
    assert.ok(error instanceof DatabaseConfigError);
    return error;
  }
}

describe("checkLocalFile", () => {
  it("lets an absolute path through in a trusted workspace", () => {
    assert.equal(
      withGrantingCatalog(() => refusalOf(postgresFile("/home/you/app.db"))),
      undefined,
    );
  });

  it("lets an in-memory database through, named or left empty", () => {
    withGrantingCatalog(() => {
      assert.equal(refusalOf(postgresFile(":memory:")), undefined);
      assert.equal(refusalOf(postgresFile("")), undefined);
      assert.equal(refusalOf(postgresFile()), undefined);
    });
  });

  it("refuses a relative path, which would resolve inside the extension's own folder", () => {
    withGrantingCatalog(() => {
      const refused = refusalOf(postgresFile("app.db"));
      assert.equal(
        refused?.message,
        "Enter the PostgreSQL database file as an absolute path: a relative path resolves inside the extension's own folder, which an update replaces.",
      );
      assert.equal(refused?.provider, "postgres");
      assert.ok(refusalOf(postgresFile("./data/app.db")));
    });
  });

  it("refuses every file-opening connection in Restricted Mode, in-memory included, naming workspace trust", () => {
    withGrantingCatalog(() => {
      for (const database of ["/home/you/app.db", ":memory:"]) {
        assert.equal(
          refusalOf(postgresFile(database), restricted)?.message,
          "Restricted Mode: LibreDB opens no PostgreSQL database until you trust this workspace.",
        );
      }
    });
    assert.equal(serverCatalogInstalled(), false);
  });

  it("leaves an engine that reaches a server alone, whatever its database field and the workspace's trust", () => {
    const postgres: DatabaseConnection = { id: "p", name: "p", type: "postgres", database: "app", createdAt };
    assert.equal(refusalOf(postgres), undefined);
    assert.equal(refusalOf(postgres, restricted), undefined);
  });

  it("reads the connection's record's grant: an engine whose record grants a local file is checked, and one whose record grants none is left alone", () => {
    // One connection type under two records: the crafted one that grants a local file, and the legacy adapter's own,
    // which the child reads when no catalog is installed and which grants none. Only the record differs.
    const postgres = postgresFile("app.db");
    withGrantingCatalog(() => {
      assert.equal(
        refusalOf(postgres)?.message,
        "Enter the PostgreSQL database file as an absolute path: a relative path resolves inside the extension's own folder, which an update replaces.",
      );
      assert.equal(
        refusalOf(postgres, restricted)?.message,
        "Restricted Mode: LibreDB opens no PostgreSQL database until you trust this workspace.",
      );
    });
    assert.equal(serverCatalogInstalled(), false);
    assert.equal(refusalOf(postgres), undefined);
    assert.equal(refusalOf(postgres, restricted), undefined);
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

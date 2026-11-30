import assert from "node:assert/strict";
import { DatabaseConfigError } from "@/lib/db/errors";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import type { DatabaseConnection } from "@/lib/types";
import { checkLocalFile } from "../../../src/backend/local-file";
import { type Editable, PACKAGE_ENGINE, plantedPackageCatalog } from "../../fakes/package-catalog";

const createdAt = new Date(0);
const sqlite = (database?: string): DatabaseConnection => ({ id: "s", name: "s", type: "sqlite", database, createdAt });
const trusted = { allowExternalFileAccess: true };
const restricted = { allowExternalFileAccess: false };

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
    assert.equal(refusalOf(sqlite("/home/you/app.db")), undefined);
  });

  it("lets an in-memory database through, named or left empty", () => {
    assert.equal(refusalOf(sqlite(":memory:")), undefined);
    assert.equal(refusalOf(sqlite("")), undefined);
    assert.equal(refusalOf(sqlite()), undefined);
  });

  it("refuses a relative path, which would resolve inside the extension's own folder", () => {
    const refused = refusalOf(sqlite("app.db"));
    assert.equal(
      refused?.message,
      "Enter the SQLite database file as an absolute path: a relative path resolves inside the extension's own folder, which an update replaces.",
    );
    assert.equal(refused?.provider, "sqlite");
    assert.ok(refusalOf(sqlite("./data/app.db")));
  });

  it("refuses every file-opening connection in Restricted Mode, in-memory included, naming workspace trust", () => {
    for (const database of ["/home/you/app.db", ":memory:"]) {
      assert.equal(
        refusalOf(sqlite(database), restricted)?.message,
        "Restricted Mode: LibreDB opens no SQLite database until you trust this workspace.",
      );
    }
  });

  it("leaves an engine that reaches a server alone, whatever its database field and the workspace's trust", () => {
    const postgres: DatabaseConnection = { id: "p", name: "p", type: "postgres", database: "app", createdAt };
    assert.equal(refusalOf(postgres), undefined);
    assert.equal(refusalOf(postgres, restricted), undefined);
  });

  it("reads the connection's record's grant: an engine whose record grants a local file is checked, and one whose record grants none is left alone", () => {
    // The child installs no catalog, so the legacy adapter's records answer; this case installs one of its own, those
    // records with two grants changed, and forgets it whatever happens.
    const engines = new Map(LEGACY_ENGINES);
    for (const [id, opensLocalFile] of [
      ["postgres", true],
      ["sqlite", false],
    ] as const) {
      const engine = LEGACY_ENGINES.get(id) as EngineRecord;
      engines.set(id, Object.freeze({ ...engine, grants: Object.freeze({ ...engine.grants, opensLocalFile }) }));
    }
    const postgres: DatabaseConnection = { id: "p", name: "p", type: "postgres", database: "app.db", createdAt };
    installServerCatalog({ engines, unavailable: new Map() });
    try {
      assert.equal(
        refusalOf(postgres)?.message,
        "Enter the PostgreSQL database file as an absolute path: a relative path resolves inside the extension's own folder, which an update replaces.",
      );
      assert.equal(
        refusalOf(postgres, restricted)?.message,
        "Restricted Mode: LibreDB opens no PostgreSQL database until you trust this workspace.",
      );
      assert.equal(refusalOf(sqlite("app.db")), undefined);
      assert.equal(refusalOf(sqlite("/home/you/app.db"), restricted), undefined);
    } finally {
      forgetServerCatalog();
    }
    assert.equal(serverCatalogInstalled(), false);
  });

  it("a package engine granted a local file is refused a relative path and Restricted Mode, naming no provider", () => {
    // The planted engine opens a local file named by `database` or by a connection string it accepts, as the file
    // admission reads the name. `isAbsolute` is the platform's: `app.db` and `data/app.db` are relative on every
    // platform, and `/home/you/app.db` is absolute on every platform (rooted on Windows), as the cases above rely on.
    const opensFile = (engine: Editable) => {
      engine.connection.fields = ["database"];
      engine.connection.defaults = {};
      engine.connection.opensLocalFile = true;
      (engine.connection.connectionString as Record<string, unknown>).accepted = true;
      engine.connection.sshTunnel = {
        offered: false,
        refusal: "This engine opens a file, so there is no address to forward.",
      };
      engine.connection.dialog.labels = [];
      engine.connection.dialog.hints = [];
      engine.connection.dialog.placeholders = [];
    };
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

/**
 * The package's manifest, libredb-provider.json: Firebird's declaration, read as the SDK's validator reads it, and
 * the record over it, which `defineProvider` builds only where every function the manifest names is an own function
 * of the table and the table holds no other.
 *
 * The package serves the console, the object tree, maintenance and monitoring: an execute that binds parameters,
 * pages the cursor itself and runs the agent's read-only statements, its cancel and the held transaction, the tree and
 * the stored source, `analyze` and `kill`, the panels the `MON$` tables answer and the pool's counts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { defineProvider } from "@libredb/provider-sdk/calls";
import { engineDigests } from "@libredb/provider-sdk/digests";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { FIREBIRD_FUNCTIONS } from "../../src/functions";
import record from "../../src/index";
import { firebirdProviderImpl } from "../../src/provider";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifestJson.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine firebird", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    expect(compileManifestValidator(schema).validate(manifestJson)).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["firebird"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
    expect(record.impl).toBe(firebirdProviderImpl);
  });

  test("the connection reads the server's address, the database, the user, the role and the character set", () => {
    expect(engine.connection.fields).toEqual(["host", "port", "database", "user", "password", "role", "charset"]);
    expect(engine.connection.defaults).toEqual({ port: 3050 });
    expect(engine.connection.declaredFields.map((field) => field.name)).toEqual(["charset"]);
    // Wire encryption is the server's setting, so Studio offers no TLS mode; a local file is never opened.
    expect(engine.connection.tls).toEqual({ modes: [] });
    expect(engine.connection.opensLocalFile).toBe(false);
    expect(engine.connection.hostPathFields).toEqual([]);
  });

  test("the calls offer execute with params, offset and readOnly, its cancel, the transaction, the tree, the source, maintenance's run, the panels and the pool's counts", () => {
    expect(manifestJson.calls).toEqual({
      console: {
        execute: { honours: ["params", "offset", "readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "offered",
      },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "offered" },
    });
  });

  test("the panels are the three the MON$ tables answer, and maintenance is a table's index statistics and an attachment's end", () => {
    expect(engine.facets.monitoring).toEqual({
      overview: "offered",
      performance: "offered",
      slowQueries: "not-offered",
      activeSessions: "offered",
      tables: "not-offered",
      indexes: "not-offered",
      storage: "not-offered",
    });
    expect(engine.facets.maintenance).toEqual(["analyze", "kill"]);
    expect(engine.facets.maintenanceSpecs).toEqual([
      {
        operation: "analyze",
        label: "Set Index Statistics",
        perEntity: true,
        description:
          "Recomputes the selectivity of each index of the table with SET STATISTICS INDEX, which the optimizer reads to choose its plans.",
        confirmation: null,
        preview: false,
        kinds: ["table"],
      },
      { operation: "kill", label: "End Attachment", confirmation: null, preview: false, kinds: null },
    ]);
  });

  test("the object model has no container level and the six kinds the RDB$ tables list, a trigger under its table", () => {
    expect(engine.objects.containerLevels).toEqual([]);
    expect(
      engine.objects.objectKinds.map((kind) => [kind.id, kind.role, "sourceLanguage" in kind, kind.attachedTo ?? null]),
    ).toEqual([
      ["table", "relation", false, null],
      ["view", "relation", true, null],
      ["procedure", "routine", true, null],
      ["function", "routine", true, null],
      ["trigger", "attached", true, "table"],
      ["sequence", "config", false, null],
    ]);
    expect(engine.objects.declaresForeignKeys).toBe(true);
  });

  test("the session pages the cursor itself: the read query forms state its paging and no host paging", () => {
    expect(engine.sqlText.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine)",
      sessionPaging: {
        paging: "ORDER BY ... OFFSET m ROWS FETCH NEXT n ROWS ONLY",
        pagesWithOffset: true,
        rowLimit: { own: "FIRST, ROWS or OFFSET ... FETCH", add: "FETCH FIRST n ROWS ONLY" },
      },
    });
    expect("paging" in engine.sqlText).toBe(false);
    expect(engine.sqlStatements.selectRowBound).toBe("fetch-first");
  });

  test("the function names are the package's four, each an own function of the table, which holds no other", () => {
    expect(engine.sqlWriting.inlineEdit.boundEdit).toBe("firebirdBoundEdit");
    expect([engine.migrationDdl.columnDef, engine.migrationDdl.addColumn, engine.migrationDdl.dropColumn]).toEqual([
      "firebirdColumnDef",
      "firebirdAddColumn",
      "firebirdDropColumn",
    ]);
    expect(Object.keys(FIREBIRD_FUNCTIONS)).toEqual(["firebird"]);
    expect(Object.keys(FIREBIRD_FUNCTIONS.firebird).sort()).toEqual([
      "firebirdAddColumn",
      "firebirdBoundEdit",
      "firebirdColumnDef",
      "firebirdDropColumn",
    ]);
    // A table with one more function, or one fewer, is refused.
    const extra = { firebird: { ...FIREBIRD_FUNCTIONS.firebird, firebirdUnnamed: () => "" } };
    expect(() => defineProvider(manifestJson, firebirdProviderImpl, extra)).toThrow();
    const fewer = Object.fromEntries(
      Object.entries(FIREBIRD_FUNCTIONS.firebird).filter(([name]) => name !== "firebirdDropColumn"),
    );
    expect(() => defineProvider(manifestJson, firebirdProviderImpl, { firebird: fewer })).toThrow();
  });

  test("the grammar states Firebird's script blocks and the statements that ask before they run", () => {
    const grammar = engine.sqlText.grammar;
    expect(grammar.script.blocks.openers).toContainEqual(["EXECUTE", "BLOCK"]);
    // Every BEGIN of a body statement opens a block: BEGIN is a reserved word here, so no name carries it.
    expect(grammar.script.blocks.bodyStart).toEqual(["BEGIN"]);
    expect(grammar.script.blocks.declarationsAfter).toBe("AS");
    expect(grammar.alternateQuoting).toBe(true);
    expect(grammar.dollarTags).toBe(false);
    expect(engine.sqlText.updateTarget).toMatchObject({ selectListHeads: ["first-skip"] });
    expect(grammar.confirmForms).toEqual([
      ["RECREATE"],
      ["EXECUTE", "BLOCK"],
      ["EXECUTE", "PROCEDURE"],
      ["SET", "GENERATOR"],
      ["SET", "STATISTICS"],
      ["COMMENT", "ON"],
    ]);
    expect(grammar.confirmCodeForms).toEqual([["GEN_ID"], ["NEXT", "VALUE", "FOR"]]);
  });

  test("the grant reviews the grammar by its digest and exposes the engine to MCP, with no statement language, no agent execution and no statement read yet", () => {
    const { grammarSha256 } = engineDigests(manifest.engines[0] as NonNullable<(typeof manifest.engines)[0]>);
    if (grammarSha256 === null) throw new Error("the SDK answered no grammar digest for an engine that reads SQL text");
    expect(engine.grants).toEqual({
      grants: {
        writeReach: "open",
        readsFileAccessPosture: false,
        deniedFileAccessRefusal: null,
        readRootsRequired: false,
        agentCredentialForm: null,
        exposable: true,
        metadataReadChangesState: false,
        agentCredentialRequired: false,
        opensLocalFile: false,
        serverLevelWithoutDatabase: false,
        sshTunnel: null,
        ownWords: "scrubbed",
        redaction: { kind: "sql", nameQuote: null },
        readsSqlText: true,
        grammarSha256,
        connectionFieldClasses: [{ field: "charset", class: "public" }],
      },
    });
    // The claims the grant reviews: the engine is exposable to MCP, and states no statement read and no agent yet.
    expect(engine.mcp).toEqual({ exposable: true, metadataReadChangesState: false, agentCredentialRequired: false });
    expect("agent" in engine).toBe(false);
  });

  test("the compatibility names Firebird 5.0.4, measured through node-firebird 2.21.0", () => {
    expect(manifestJson.compatibility).toEqual([
      {
        engine: "firebird",
        product: "Firebird",
        versions: { kind: "list", list: ["5.0.4"] },
        tested: [{ version: "5.0.4" }],
        notes: ["Firebird 5.0.4, the firebirdsql/firebird image, through node-firebird 2.21.0 over the wire protocol."],
      },
    ]);
  });
});

/**
 * The package's manifest, libredb-provider.json: Firebird's declaration, read as the SDK's validator reads it, and
 * the record over it, which `defineProvider` builds only where every function the manifest names is an own function
 * of the table and the table holds no other.
 *
 * The package serves the console and the object tree so far: an execute that binds parameters and pages the cursor
 * itself, its cancel and the held transaction, the tree and the stored source, and no maintenance or panel, each
 * `not-offered` until its module exists.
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

  test("the calls offer execute with params and offset, its cancel, the transaction, the tree and the source", () => {
    expect(manifestJson.calls).toEqual({
      console: {
        execute: { honours: ["params", "offset"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "offered",
      },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    });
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

  test("the grant reviews the grammar by its digest and grants no agent read, no statement read and no exposure yet", () => {
    const { grammarSha256 } = engineDigests(manifest.engines[0] as NonNullable<(typeof manifest.engines)[0]>);
    if (grammarSha256 === null) throw new Error("the SDK answered no grammar digest for an engine that reads SQL text");
    expect(engine.grants).toEqual({
      grants: {
        writeReach: "open",
        readsFileAccessPosture: false,
        deniedFileAccessRefusal: null,
        readRootsRequired: false,
        agentCredentialForm: null,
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

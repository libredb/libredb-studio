/**
 * The package's manifest, libredb-provider.json: Db2 LUW's declaration, its object model, its grants, its native addons
 * and the calls its record serves, read as the SDK's validator reads it, the members a test below names held to the
 * legacy register row it was composed from.
 *
 * The legacy register row is copied under tests/fixtures from Studio's tree at the parent of the move (367669a4c), as
 * Studio held it: `legacy-register-row.json` is Db2's row of packages/grant-register/src/register.json. The package
 * imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it from that copy.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  type EngineGrant,
  type ProviderManifest,
  type SqlWritingFacts,
} from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { DB2_GRAMMAR } from "../../src/grammar";
import { DB2_OBJECT_MODEL } from "../../src/session";
import { LARGE_OBJECT_EDIT_REASON, LARGE_OBJECT_TYPE_SOURCE } from "../../src/values";
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The SQL writing facts the engine states: a record of its own, never Studio's standard SQL writing by name. */
function writingFacts(): SqlWritingFacts {
  const writing = engine?.sqlWriting;
  if (writing === undefined || writing === "standard")
    throw new Error("the manifest states no SQL writing facts of its own");
  return writing;
}

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine db2", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["db2"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("a pasted db2:// URL is read by the package's reader on Studio's server", () => {
    // The reader reads `security=SSL` and `ssl=` into the form's TLS mode, as the legacy reader did (tests/unit/paste);
    // a stored connection string's TLS parameters are read by the session itself (src/connection.ts).
    expect(engine?.connection.connectionString?.paste).toEqual({
      reader: "pasteReader",
      formats: ["db2://"],
      claims: ["db2://"],
    });
    expect(engine?.connection.fields).toContain("connectionString");
    expect(engine?.connection.readsTrustMaterial).toBe(true);
  });

  test("the statement facts quote with a double quote and bound Generate Query with LIMIT, and name the package's request functions", () => {
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "double",
      terminator: "semicolon",
      previewTimeWindow: null,
      selectRowBound: "limit",
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: { table: "db2Table", select: "db2Select" },
    });
  });

  test("Db2 states the read query forms run_read_query served it by", () => {
    // Byte-equal to the legacy row of src/lib/sql/read-query-forms.ts at 704cd08d5. Studio writes no page for Db2: its
    // session writes its own FETCH FIRST and OFFSET ... FETCH inside the derived table its read path sends, so no
    // paging clause, and the paging words and the row limiting clause are the session's own.
    expect(engine?.sqlText?.paging).toBeUndefined();
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), or VALUES",
      sessionPaging: {
        paging: "ORDER BY ... OFFSET m ROWS FETCH NEXT n ROWS ONLY",
        pagesWithOffset: true,
        rowLimit: { own: "FETCH FIRST, OFFSET ... FETCH or LIMIT", add: "FETCH FIRST n ROWS ONLY" },
      },
    });
  });

  test("the migration drops an index and a foreign key with the bare forms and declines altering a column", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    const reasons = [
      "Db2 changes a column with ALTER COLUMN ... SET DATA TYPE and may leave the table REORG-pending; write the change by hand.",
    ];
    // Db2 has no IF EXISTS on either drop, so the shared bare forms write the legacy DROP INDEX <index>; and
    // ALTER TABLE <table> DROP CONSTRAINT <name>;.
    expect(ddl.dropForeignKey).toBe("dropForeignKeyBare");
    expect(ddl.dropIndex).toBe("dropIndexBare");
    // The legacy text, the column's name filled by Studio as it filled it.
    expect(ddl.modifyColumn).toEqual({ decline: `-- Db2 LUW: Cannot alter column "{name}". ${reasons[0]}` });
    expect(ddl.addColumn).toBe("addColumnStandard");
    expect(ddl.dropTable).toBe("dropTableStandard");
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, the implicit commits, inline edit and test data", () => {
    // `schemaRefreshPattern` of the legacy base provider and `db2Capabilities` of
    // src/lib/db/providers/sql/db2/capabilities.ts at 367669a4c: no Create Table grammar, inline row edit and test data
    // offered, BEGIN and CALL committing implicitly, and the refused LOB columns with their reason.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    // An implicit commit with no exception leaves its exceptions out, their only spelling of none (#3252).
    expect(engine?.editor.implicitCommit).toStrictEqual({ statements: ["BEGIN", "CALL"] });
    // An engine that offers no Create Table form leaves it out (#3252).
    expect(writingFacts().forms).toEqual({ inlineRowEdit: "offered", testData: "offered" });
    expect(Object.hasOwn(engine?.editor ?? {}, "explainFormat")).toBe(false);
    expect(engine?.connection.defaults).toEqual({ port: 50000 });
    expect(engine?.safeguards.inlineEditRefusedColumns).toEqual({
      type: LARGE_OBJECT_TYPE_SOURCE,
      reason: LARGE_OBJECT_EDIT_REASON,
    });
  });

  test("the object model is the session's: one schema level, exact paths and the nine kinds in the tree's order", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined || objects === null) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([{ id: "schema", label: "Schema", labelPlural: "Schemas" }]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual([
      "table",
      "view",
      "materialized_query_table",
      "alias",
      "sequence",
      "module",
      "procedure",
      "function",
      "trigger",
    ]);
    expect(objects.objectKinds.filter((kind) => kind.acceptsRowWrites).map((kind) => kind.id)).toEqual(["table"]);
    expect(objects.objectKinds.filter((kind) => kind.hasSource).map((kind) => kind.id)).toEqual([
      "view",
      "materialized_query_table",
      "procedure",
      "function",
      "trigger",
    ]);
    expect(objects.objectKinds.find((kind) => kind.id === "module")?.childKinds).toEqual(["procedure", "function"]);
    expect(objects.objectKinds.find((kind) => kind.id === "trigger")?.attachedTo).toBe("table");
    // The session reads the manifest's model composed, never a copy of its own.
    expect(DB2_OBJECT_MODEL).toEqual(composeObjectModel(manifestJson.engines[0].objects as never));
  });

  test("the grants equal the legacy register row but the statementRead reason, which names the package's own module", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
    } as never);
    expect(engine?.grants?.reasons).toEqual({
      ...legacyRow.reasons,
      statementRead: legacyRow.reasons.statementRead.replace(
        "(docs/providers/db2.md section 10.1)",
        "(packages/provider-db2/src/agent-read.ts)",
      ),
    });
    expect(engine?.grants?.reasons?.statementRead).not.toBe(legacyRow.reasons.statementRead);
  });

  test("the presentation states the legacy labels, the database and 2 mark and the purple colour", () => {
    expect(engine?.presentation?.color).toBe("hue-purple");
    expect(engine?.presentation?.labels).toMatchObject({
      analyzeAction: "Run Statistics",
      vacuumAction: "Reorganize Table",
      vacuumActionOperation: "optimize",
    });
    // Db2Icon of src/components/icons/db-icons.tsx at 367669a4c, shape by shape.
    expect(engine?.presentation?.icon?.shapes).toEqual([
      { ellipse: { cx: 8, cy: 5.5, rx: 5, ry: 2.2 } },
      { path: { d: "M3 5.5v13c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2v-13" } },
      { path: { d: "M3 12c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2" } },
      { path: { d: "M16.5 10.2c0-1 .8-1.7 1.8-1.7s1.8.7 1.8 1.7c0 1.7-3.6 2.9-3.6 5.1h3.7" } },
    ]);
  });

  test("the calls offer execute with params, offset and readOnly, transactions, the tree, the source, maintenance runs and two panels, and no cancel, end of a scope or pool statistics", () => {
    // No cancel: db2-node's `Client.cancel()` and server-side `queryTimeout` need monitoring and cancel privileges
    // (D392). No end of a scope: the legacy provider ended no transaction a run's statement left open.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "offset", "readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "tables"]);
    expect(engine?.facets.maintenance).toEqual(["analyze", "optimize"]);
  });

  test("the native addons are db2-node 1.0.25's eight, each at the file the build copies it to", () => {
    // The Node-API version is the crate's napi feature, `napi8`, in crates/db2-napi/Cargo.toml at db2-node 1.0.25's
    // gitHead ae5730e1.
    expect(manifest.runtime.native).toEqual([
      {
        package: "db2-node",
        version: "1.0.25",
        nodeApi: 8,
        targets: [
          { os: "darwin", cpu: "arm64", file: "dist/db2-node/db2-node.darwin-arm64.node" },
          { os: "darwin", cpu: "x64", file: "dist/db2-node/db2-node.darwin-x64.node" },
          { os: "linux", cpu: "arm64", libc: "glibc", file: "dist/db2-node/db2-node.linux-arm64-gnu.node" },
          { os: "linux", cpu: "arm64", libc: "musl", file: "dist/db2-node/db2-node.linux-arm64-musl.node" },
          { os: "linux", cpu: "x64", libc: "glibc", file: "dist/db2-node/db2-node.linux-x64-gnu.node" },
          { os: "linux", cpu: "x64", libc: "musl", file: "dist/db2-node/db2-node.linux-x64-musl.node" },
          { os: "win32", cpu: "arm64", file: "dist/db2-node/db2-node.win32-arm64-msvc.node" },
          { os: "win32", cpu: "x64", file: "dist/db2-node/db2-node.win32-x64-msvc.node" },
        ],
      },
    ]);
    const owner = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(owner.dependencies).toEqual({ "db2-node": "1.0.25" });
  });

  test("the compatibility names one product, Db2 LUW, at the version the legacy provider was measured on", () => {
    // The engine's own product carries its display name: Studio reads a compatibility row naming any other product as a
    // wire-compatible relative of the engine.
    expect(manifest.compatibility.map(({ product }) => product)).toEqual([manifest.engines[0].displayName]);
    expect(manifest.compatibility).toEqual([
      {
        engine: "db2",
        product: "Db2 LUW",
        versions: { kind: "list", list: ["12.1.0.0"] },
        tested: [{ version: "12.1.0.0" }],
        notes: [
          "Db2 LUW 12.1, the icr.io/db2_community/db2 image Studio's database-compose.yml names, measured at 12.1.0.0 through db2-node 1.0.25.",
        ],
      },
    ]);
  });
});

/**
 * Db2 LUW, every fact probed 2026-10-03 on DB2/LINUXX8664 12.1.0.0 through db2-node 1.0.22, the
 * driver the provider uses (#786). Each statement below answered as quoted. Moved from Studio's
 * tests/unit/sql/grammar.test.ts, where Studio held Db2's declaration.
 */
describe("the grammar the manifest states", () => {
  const grammar = DB2_GRAMMAR;

  test("`#` is code: the rest of the line is not hidden", () => {
    // `SELECT 1 AS a FROM SYSIBM.SYSDUMMY1 # note` and `SELECT 1 # 2 AS a FROM SYSIBM.SYSDUMMY1`
    // are both SQLCODE -104, an unexpected token at the `#`.
    expect(grammar.hash).toBe("code");
  });

  test("block comments nest", () => {
    // `SELECT 1 AS a /* a /* b */ FROM SYSIBM.SYSDUMMY1 */ FROM SYSIBM.SYSDUMMY1` answers the
    // row, and `SELECT 1 AS a /* a /* b */ FROM SYSIBM.SYSDUMMY1` is SQLCODE -104: the inner `*/`
    // did not close the run.
    expect(grammar.blockComment).toBe("nesting");
  });

  test("`q'…'` and `//` are not in the grammar", () => {
    // `SELECT q'[x]' AS a FROM SYSIBM.SYSDUMMY1` and `SELECT 1 AS a FROM SYSIBM.SYSDUMMY1 // note`
    // are both SQLCODE -104.
    expect(grammar.alternateQuoting).toBe(false);
    expect(grammar.doubleSlashComment).toBe(false);
  });

  test("`[…]` is left at the compatibility default", () => {
    // `SELECT 1 AS [a] FROM SYSIBM.SYSDUMMY1` is SQLCODE -104, so it is no name quote, but SQL PL
    // writes an array element as `a[1]` and no subscript reading was established for plain SQL.
    expect(grammar.bracket).toBe(DEFAULT_SQL_GRAMMAR.bracket);
    expect(grammar.script).toEqual(DEFAULT_SQL_GRAMMAR.script);
  });
});

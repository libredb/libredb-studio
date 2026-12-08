/**
 * The package's manifest, libredb-provider.json: SQL Server's declaration, its object model, its grants and the calls
 * its record serves, read as the SDK's validator reads it, the members a test below names held to the legacy register
 * row it was composed from.
 *
 * The legacy register row is copied under tests/fixtures from Studio's tree at the parent of the move (99045ca7a), as
 * Studio held it: `legacy-register-row.json` is SQL Server's row of packages/grant-register/src/register.json. The
 * package imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it from that
 * copy.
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
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MSSQL_OBJECT_MODEL } from "../../src/session";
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
  test("the manifest validates with the SDK's validator for the one engine mssql", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["mssql"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("a pasted mssql:// or sqlserver:// URL or an ADO.NET string is read by the package's reader on Studio's server", () => {
    expect(engine?.connection.connectionString?.paste).toEqual({
      reader: "pasteReader",
      formats: ["mssql://", "sqlserver://", "Server=\u2026 (ADO.NET)"],
      claims: ["mssql://", "sqlserver://", "server=", "server ="],
    });
    expect(engine?.connection).not.toHaveProperty(["connectionString", "accepted"]);
    expect(engine?.connection.connectionString?.dialogOffersUri).toBeUndefined();
  });

  test("Generate Query bounds its rows with TOP at the head, under Studio's default quoting and generators", () => {
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: null,
      terminator: "semicolon",
      previewTimeWindow: null,
      selectRowBound: "top",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT_BIG(*)",
      requestFunctions: null,
    });
  });

  test("the inline edit's bound edit and the export's typed literal are the package's own", () => {
    expect(writingFacts().inlineEdit.boundEdit).toBe("mssqlBoundEdit");
    // A timestamp text read through CONVERT style 120, yyyy-mm-dd hh:mi:ss under every SET LANGUAGE and SET DATEFORMAT,
    // where quoted text read into a datetime or smalldatetime follows the session's date order; a date column reads
    // quoted yyyy-mm-dd the same way under every setting, so a date states no template.
    expect(writingFacts().temporalLiteral).toEqual({
      date: null,
      timestamp: "CONVERT(DATETIME2, '{text}', 120)",
    });
    expect(writingFacts().export.typedLiteral).toBe("mssqlLiteral");
    // The rest of the writing facts are the declaration's own.
    expect(writingFacts().escapeLiteral).toBe("literalUnicode");
    expect(writingFacts().quoteIdentifier).toBe("identifierBracket");
    expect(writingFacts().placeholder).toBe("placeholderAtP");
  });

  test("the migration adds a column, drops an index and alters a column with the package's own functions, and declines nothing", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    // The legacy writers' statements, ported into src/migration-ddl.ts, which Studio's server calls.
    expect(ddl.addColumn).toBe("mssqlAddColumn");
    expect(ddl.dropIndex).toBe("mssqlDropIndex");
    expect(ddl.modifyColumn).toBe("mssqlModifyColumn");
    expect(JSON.stringify(ddl)).not.toContain('"decline"');
    // The slots the shared functions write as SQL Server takes them stay the declaration's.
    expect(ddl.transactionWrapper).toEqual({ begin: "BEGIN TRANSACTION;", commit: "COMMIT;" });
    expect(ddl.createIndex).toBe("createIndexStandard");
    expect(ddl.dropColumn).toBe("dropColumnStandard");
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, Create Table, inline edit and test data", () => {
    // `schemaRefreshPattern` of the legacy base provider and `getCapabilities()` of MSSQLProvider at 99045ca7a, with
    // the Create Table grammar of src/lib/db/providers/sql/mssql-create-table.ts.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(writingFacts().forms).toEqual({
      createTable: {
        autoIncrement: { clause: "INT IDENTITY(1,1) PRIMARY KEY", sequence: false },
        columnConstraints: true,
        keyType: "INT",
        types: [
          "VARCHAR(255)",
          "NVARCHAR(MAX)",
          "INT",
          "BIGINT",
          "BIT",
          "DATETIME2",
          "DATE",
          "UNIQUEIDENTIFIER",
          "DECIMAL(10,2)",
        ],
      },
      inlineRowEdit: "offered",
      testData: "offered",
    });
    expect(engine?.connection.defaults).toEqual({ port: 1433 });
  });

  test("SQL Server states the read query forms run_read_query served it by", () => {
    // Byte-equal to the legacy row of src/lib/sql/read-query-forms.ts at 99045ca7a. Studio writes no page for SQL
    // Server: its session pages with OFFSET ... FETCH itself, so the paging words are the session's own.
    expect(engine?.sqlText).not.toHaveProperty("paging");
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine)",
      sessionPaging: { paging: "ORDER BY ... OFFSET m ROWS FETCH NEXT n ROWS ONLY", pagesWithOffset: true },
    });
  });

  test("the object model is the one the session's tree reads: two container levels and the seven kinds", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(MSSQL_OBJECT_MODEL.containerLevels as never);
    expect(objects.containerPathShapes).toBe(MSSQL_OBJECT_MODEL.containerPathShapes);
    expect(
      objects.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.label,
        kind.labelPlural,
        kind.hasSource,
        kind.sourceLanguage,
        kind.attachedTo,
        kind.acceptsRowWrites,
        kind.hasColumns,
      ]),
    ).toEqual(
      MSSQL_OBJECT_MODEL.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.label,
        kind.labelPlural,
        kind.hasSource === true,
        kind.sourceLanguage ?? null,
        kind.attachedTo ?? null,
        kind.acceptsRowWrites === true,
        kind.hasColumns === true,
      ]),
    );
    expect(objects.declaresForeignKeys).toBe(true);
  });

  test("the manifest declares instanceName as its own connection field behind Advanced, with the class and roles core gave it", () => {
    // The base's roles (#3309): stored identity, framed in the server fingerprint and the agent identity, and in the
    // provider cache key through the fingerprint only, and drawn behind Advanced as the smaller free box whose save
    // writes the text unless it is empty, under the dialog's own label and example.
    expect(engine?.connection.fields).toContain("instanceName");
    expect(engine?.connection.declaredFields).toEqual([
      {
        name: "instanceName",
        class: "identity",
        cacheKey: false,
        fingerprint: true,
        agentIdentity: true,
        dialog: { control: { kind: "text", typing: "free" }, save: "nonEmpty", advanced: true },
      },
    ]);
    expect(engine?.connection.dialog?.labels).toContainEqual({ field: "instanceName", text: "Instance Name" });
    expect(engine?.connection.dialog?.placeholders).toContainEqual({ field: "instanceName", text: "SQLEXPRESS" });
  });

  test("the grants equal the legacy register row, its reasons byte for byte, beside the class of its own connection field", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out. The field's class and
    // its reason came with its declaration (#3309).
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
      connectionFieldClasses: [{ field: "instanceName", class: "identity" }],
    } as never);
    const { connectionFieldClasses: classWhy, ...reasons } = (engine?.grants?.reasons ?? {}) as Record<string, string>;
    expect(reasons).toEqual(legacyRow.reasons as never);
    expect(classWhy).toContain("before SQL Server declared it for itself");
  });

  test("the presentation states the legacy labels, the database mark and the sky colour", () => {
    expect(engine?.presentation?.color).toBe("hue-sky");
    expect(engine?.presentation?.labels).toMatchObject({
      analyzeAction: "Update Statistics",
      vacuumAction: "Rebuild Indexes",
      vacuumActionOperation: "optimize",
      slowQueriesEmptyState:
        "Query stats come from sys.dm_exec_query_stats, which needs the VIEW SERVER STATE permission.",
    });
    // MSSQLIcon of src/components/icons/db-icons.tsx at 99045ca7a, shape by shape.
    expect(engine?.presentation?.icon?.shapes).toEqual([
      { ellipse: { cx: 12, cy: 5, rx: 8, ry: 3 } },
      { path: { d: "M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" } },
      { path: { d: "M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" } },
      { path: { d: "M4 8.5c0 1.66 3.58 3 8 3s8-1.34 8-3" } },
      { path: { d: "M4 15.5c0 1.66 3.58 3 8 3s8-1.34 8-3" } },
    ]);
  });

  test("the calls offer execute with params, offset and readOnly, cancel, transactions, the tree, the source, maintenance runs, the panels and pool statistics, and no end of a scope", () => {
    // No end of a scope: the legacy provider ended no transaction a run's statement left open
    // (`endOpenQueryTransaction` absent), so its bridged session offered none either, and the session's one
    // transaction is the transaction facet's, which a run's end must never roll back.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "offset", "readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual([
      "overview",
      "performance",
      "slowQueries",
      "activeSessions",
      "tables",
      "indexes",
      "storage",
    ]);
    expect(engine?.facets.maintenance).toEqual(["analyze", "check", "optimize", "kill"]);
  });

  test("the compatibility names one product, SQL Server 2022, at the version the legacy provider was measured on", () => {
    // The engine's own product carries its display name: Studio reads a compatibility row naming any other product as a
    // wire-compatible relative of the engine, and SQL Server has none.
    expect(manifest.compatibility.map(({ product }) => product)).toEqual([manifest.engines[0].displayName]);
    expect(manifest.compatibility).toEqual([
      {
        engine: "mssql",
        product: "SQL Server",
        versions: { kind: "list", list: ["16.0.4265.3"] },
        tested: [{ version: "16.0.4265.3" }],
        notes: [
          "SQL Server 2022, the mcr.microsoft.com/mssql/server:2022-latest image Studio's database-compose.yml names, measured at 16.0.4265.3 (CU26).",
        ],
      },
    ]);
  });
});

/**
 * The package's manifest, libredb-provider.json: SQL Server's declaration, its object model, its grants and the calls
 * its record serves, read as the SDK's validator reads it and held to the legacy declaration and register row it was
 * composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (99045ca7a), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/mssql.json, and
 * `legacy-register-row.json` is SQL Server's row of packages/grant-register/src/register.json. The package imports
 * nothing of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MSSQL_OBJECT_MODEL } from "../../src/session";
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** Every JSON pointer at which `a` and `b` differ, a member one of them lacks named with what happened to it. */
function differences(a: unknown, b: unknown, at = ""): string[] {
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (record(a) && record(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((key) => {
      if (!Object.hasOwn(a, key)) return [`${at}/${key} (added)`];
      if (!Object.hasOwn(b, key)) return [`${at}/${key} (removed)`];
      return differences(a[key], b[key], `${at}/${key}`);
    });
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [at];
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

  test("the engine entry equals SQL Server's legacy declaration but the rows this package states as data", () => {
    // Each difference is a row the move states as data in place of a function Studio held under the engine's id: the
    // paste's claims for the package's own paste reader and its formats naming sqlserver:// too, with no URL TLS
    // reader, the package's own bound edit and typed literal, a timestamp's temporal literal as data where the legacy
    // declaration stated none (an answer change), three migration functions of its own, Studio's default generators,
    // the statement facts that bound Generate Query at the head, and the schema
    // refresh pattern and the writing forms the legacy provider answered in code; and the object model, the grants and
    // the presentation it stated in code and in the register.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/connectionString/paste/claims (added)",
      "/connection/connectionString/paste/formats",
      "/connection/connectionString/urlTls",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/migrationDdl/addColumn",
      "/migrationDdl/dropIndex",
      "/migrationDdl/modifyColumn",
      "/objects (added)",
      "/presentation (added)",
      "/sqlGenerators",
      "/sqlStatements (added)",
      "/sqlText/readQueryForms (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/forms (added)",
      "/sqlWriting/inlineEdit/boundEdit",
      "/sqlWriting/temporalLiteral",
    ]);
  });

  test("a pasted mssql:// or sqlserver:// URL or an ADO.NET string is read by the package's reader on Studio's server", () => {
    expect(engine?.connection.connectionString.urlTls).toBeNull();
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["mssql://", "sqlserver://", "Server=\u2026 (ADO.NET)"],
      claims: ["mssql://", "sqlserver://", "server=", "server ="],
    });
    expect(engine?.connection.connectionString.accepted).toBe(false);
    expect(engine?.connection.connectionString.dialogOffersUri).toBe(false);
  });

  test("Generate Query bounds its rows with TOP at the head, under Studio's default quoting and generators", () => {
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: null,
      terminator: "semicolon",
      previewTimeWindow: null,
      writtenIn: null,
      selectRowBound: "top",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT_BIG(*)",
      requestFunctions: null,
    });
    expect(engine?.sqlGenerators).toBeNull();
  });

  test("the inline edit's bound edit and the export's typed literal are the package's own", () => {
    expect(engine?.sqlWriting?.inlineEdit.boundEdit).toBe("mssqlBoundEdit");
    // A timestamp text read through CONVERT style 120, yyyy-mm-dd hh:mi:ss under every SET LANGUAGE and SET DATEFORMAT,
    // where quoted text read into a datetime or smalldatetime follows the session's date order; a date column reads
    // quoted yyyy-mm-dd the same way under every setting, so a date states no template.
    expect(engine?.sqlWriting?.temporalLiteral).toEqual({
      date: null,
      timestamp: "CONVERT(DATETIME2, '{text}', 120)",
    });
    expect(engine?.sqlWriting?.export.typedLiteral).toBe("mssqlLiteral");
    // The rest of the writing facts are the declaration's own.
    expect(engine?.sqlWriting?.escapeLiteral).toBe("literalUnicode");
    expect(engine?.sqlWriting?.quoteIdentifier).toBe("identifierBracket");
    expect(engine?.sqlWriting?.placeholder).toBe("placeholderAtP");
  });

  test("the migration adds a column, drops an index and alters a column with the package's own functions, and declines nothing", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    // The legacy writers' statements, ported into src/migration-ddl.ts, which Studio's server calls.
    expect(ddl.addColumn).toBe("mssqlAddColumn");
    expect(ddl.dropIndex).toBe("mssqlDropIndex");
    expect(ddl.modifyColumn).toBe("mssqlModifyColumn");
    expect(ddl.reasons).toEqual([]);
    // The slots the shared functions write as SQL Server takes them stay the declaration's.
    expect(ddl.transactionWrapper).toEqual({ begin: "BEGIN TRANSACTION;", commit: "COMMIT;" });
    expect(ddl.createIndex).toBe("createIndexStandard");
    expect(ddl.dropColumn).toBe("dropColumnStandard");
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, Create Table, inline edit and test data", () => {
    // `schemaRefreshPattern` of the legacy base provider and `getCapabilities()` of MSSQLProvider at 99045ca7a, with
    // the Create Table grammar of src/lib/db/providers/sql/mssql-create-table.ts.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(engine?.sqlWriting?.forms).toEqual({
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
    const objects = engine?.objects;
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

  test("the grants equal the legacy register row, its reasons byte for byte", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants?.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false } as never);
    expect(engine?.grants?.reasons).toEqual(legacyRow.reasons as never);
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

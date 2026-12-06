/**
 * The package's manifest, libredb-provider.json: MySQL's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration and register row it was
 * composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (a3e79b594), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/mysql.json, and
 * `legacy-register-row.json` is MySQL's row of packages/grant-register/src/register.json. The package imports nothing
 * of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { grammarFromFacts } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MYSQL_OBJECT_MODEL } from "../../src/session";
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
  test("the manifest validates with the SDK's validator for the one engine mysql", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["mysql"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine entry equals MySQL's legacy declaration but the rows this package states as data", () => {
    // Each difference is a row the move states as data in place of a function Studio held under the engine's id: the
    // paste's claims for the package's own paste reader, with no URL TLS reader, two migration functions of its own
    // and the column restatement, Studio's default generators with the statement facts that quote with a backtick and
    // bound with LIMIT, the host paging and the read query forms that serve run_read_query, and the schema refresh
    // pattern, the implicit commit lists and the writing forms the legacy provider answered in code, the explain grammar
    // it measured at connect, which a session now states among the formats the manifest declares; the object model, the
    // grants and the presentation it stated in code and in the register; and the container discovery Studio's CapRover
    // discovery held in its own tables. The connection string joins the fields: the legacy provider read it off the
    // whole connection, and the host hands a package only the fields its declaration names.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/connectionString/paste/claims (added)",
      "/connection/connectionString/urlTls",
      "/connection/fields",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/discovery (added)",
      "/editor/explainFormatAlternatives (added)",
      "/editor/implicitCommit (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/migrationDdl/dropForeignKey",
      "/migrationDdl/dropIndex",
      "/migrationDdl/modifyColumn",
      "/objects (added)",
      "/presentation (added)",
      "/sqlGenerators",
      "/sqlStatements (added)",
      "/sqlText/paging (added)",
      "/sqlText/readQueryForms (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/forms (added)",
    ]);
  });

  test("a connection string is accepted, and a pasted mysql:// URL is read by the package's reader on Studio's server", () => {
    expect(engine?.connection.connectionString.urlTls).toBeNull();
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["mysql://"],
      claims: ["mysql://"],
    });
    expect(engine?.connection.connectionString.accepted).toBe(true);
    expect(engine?.connection.connectionString.dialogOffersUri).toBe(false);
    expect(engine?.connection.connectionString.scheme).toBe("mysql");
  });

  test("Studio writes the page as LIMIT and OFFSET, so run_read_query is served with MySQL's read query forms", () => {
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), VALUES, TABLE (MySQL, not MariaDB), or EXPLAIN without ANALYZE",
    });
  });

  test("Generate Query quotes with a backtick and bounds its rows with LIMIT, under Studio's default generators", () => {
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "backtick",
      terminator: "semicolon",
      previewTimeWindow: null,
      writtenIn: null,
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    expect(engine?.sqlGenerators).toBeNull();
  });

  test("the SQL writing names the shared functions the declaration named", () => {
    expect(engine?.sqlWriting?.escapeLiteral).toBe("literalDoubleAndBackslash");
    expect(engine?.sqlWriting?.unescapeLiteral).toBe("unquoteDoubleAndBackslash");
    expect(engine?.sqlWriting?.quoteIdentifier).toBe("identifierBacktickDoubled");
    expect(engine?.sqlWriting?.placeholder).toBe("placeholderQuestion");
    expect(engine?.sqlWriting?.inlineEdit.boundEdit).toBeNull();
    expect(engine?.sqlWriting?.export.typedLiteral).toBeNull();
  });

  test("the migration restates a column under MODIFY COLUMN and drops an index and a foreign key with the package's own functions", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    expect(ddl.modifyColumn).toEqual({
      restate: { words: "MODIFY COLUMN", nullability: "nullOrNotNull", removeDroppedDefault: null },
    });
    // The legacy writers' statements, ported into src/migration-ddl.ts, which Studio's server calls.
    expect(ddl.dropIndex).toBe("mysqlDropIndex");
    expect(ddl.dropForeignKey).toBe("mysqlDropForeignKey");
    expect(ddl.reasons).toEqual([]);
    // The slots the shared functions write as MySQL takes them stay the declaration's.
    expect(ddl.transactionWrapper).toEqual({ begin: "BEGIN;", commit: "COMMIT;" });
    expect(ddl.addColumn).toBe("addColumnStandard");
    expect(ddl.dropColumn).toBe("dropColumnStandard");
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, the implicit commits, Create Table, inline edit and test data", () => {
    // `schemaRefreshPattern` of the legacy base provider and `getCapabilities()` of MySQLProvider at a3e79b594, with
    // the Create Table grammar of src/lib/db/providers/sql/mysql-create-table.ts and the two implicit commit lists of
    // src/lib/db/providers/sql/mysql.ts.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(engine?.editor.implicitCommit).toEqual({
      statements: [
        "ALTER",
        "ANALYZE",
        "BEGIN",
        "CACHE",
        "CHANGE",
        "CHECK",
        "CREATE",
        "DROP",
        "FLUSH",
        "GRANT",
        "INSTALL",
        "LOCK",
        "OPTIMIZE",
        "RENAME",
        "REPAIR",
        "RESET",
        "REVOKE",
        "START",
        "STOP",
        "TRUNCATE",
        "UNINSTALL",
        "UNLOCK",
      ],
      exceptions: ["CREATE TEMPORARY", "DROP TEMPORARY", "ANALYZE SELECT", "ANALYZE FORMAT"],
    });
    expect(engine?.sqlWriting?.forms).toEqual({
      createTable: {
        autoIncrement: { clause: "INT AUTO_INCREMENT PRIMARY KEY", sequence: false },
        columnConstraints: true,
        keyType: "INT",
        types: [
          "VARCHAR(255)",
          "TEXT",
          "INT",
          "BIGINT",
          "BOOLEAN",
          "TIMESTAMP",
          "DATE",
          "JSON",
          "CHAR(36)",
          "DECIMAL(10,2)",
        ],
      },
      inlineRowEdit: "offered",
      testData: "offered",
    });
    expect(engine?.connection.defaults).toEqual({ port: 3306 });
  });

  test("the editor states the JSON explain format and the mariadb fence alias", () => {
    expect(engine?.editor.explainFormat).toBe("mysql-json");
    expect(engine?.editor.fenceAliases).toEqual(["mariadb"]);
    expect(engine?.editor.commitKeyword).toBe("COMMIT");
  });

  test("the grammar holds the confirmation forms of the statements that overwrite rows through an INSERT", () => {
    // REPLACE, with or without INTO, deletes the row a new one collides with on a primary or unique key, and ON
    // DUPLICATE KEY UPDATE updates it (MySQL 8.4 reference, "REPLACE Statement" and "INSERT ... ON DUPLICATE KEY UPDATE
    // Statement"); INSERT OVERWRITE, StarRocks' and Apache Doris', replaces every row of a table or of the partitions it
    // names.
    const grammar = grammarFromFacts(engine?.sqlText?.grammar as Parameters<typeof grammarFromFacts>[0]);
    expect(grammar.confirmForms).toContainEqual(["REPLACE"]);
    expect(grammar.confirmForms).toContainEqual(["INSERT", "OVERWRITE"]);
    expect(grammar.confirmCodeForms).toContainEqual(["ON", "DUPLICATE", "KEY", "UPDATE"]);
  });

  test("the grammar holds the confirmation forms of the loads and the CREATE that replace rows", () => {
    // LOAD DATA and LOAD XML with REPLACE before INTO TABLE delete the row a loaded one collides with (MySQL 8.4
    // reference, "LOAD DATA Statement" and "LOAD XML Statement"), and MariaDB's CREATE OR REPLACE TABLE drops the table
    // and its TEMPORARY form the session's temporary table (MariaDB reference, "CREATE TABLE"); MariaDB connects through
    // this type id.
    const grammar = grammarFromFacts(engine?.sqlText?.grammar as Parameters<typeof grammarFromFacts>[0]);
    expect(grammar.confirmCodeForms).toContainEqual(["REPLACE", "INTO", "TABLE"]);
    expect(grammar.confirmForms).toContainEqual(["CREATE", "OR", "REPLACE", "TABLE"]);
    expect(grammar.confirmForms).toContainEqual(["CREATE", "OR", "REPLACE", "TEMPORARY", "TABLE"]);
  });

  test("the object model is the one the session's tree reads: one Database level and the six MySQL kinds", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(MYSQL_OBJECT_MODEL.containerLevels as never);
    expect(objects.containerPathShapes).toBe(MYSQL_OBJECT_MODEL.containerPathShapes);
    expect(objects.schemaDiffScope).toBe("session-container");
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
      MYSQL_OBJECT_MODEL.objectKinds.map((kind) => [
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
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual([
      "table",
      "view",
      "procedure",
      "function",
      "trigger",
      "event",
    ]);
    expect(objects.declaresForeignKeys).toBe(true);
  });

  test("the grants equal the legacy register row, its reasons byte for byte", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants?.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false } as never);
    expect(engine?.grants?.reasons).toEqual(legacyRow.reasons as never);
  });

  test("the presentation states the legacy labels, the dolphin mark and the amber colour", () => {
    expect(engine?.presentation?.color).toBe("hue-amber");
    expect(engine?.presentation?.labels).toMatchObject({
      analyzeAction: "Analyze Table",
      vacuumAction: "Optimize Table",
      vacuumActionOperation: "optimize",
      vacuumGlobalLabel: "Run Optimize",
      slowQueriesEmptyState:
        "Query stats come from performance_schema.events_statements_summary_by_digest for this database. An empty list means it recorded nothing - the Performance Schema is off, or nothing has run against this database yet.",
    });
    // MySQLIcon of src/components/icons/db-icons.tsx at a3e79b594, shape by shape: seven strokes and one filled dot.
    expect(engine?.presentation?.icon?.shapes).toEqual([
      { path: { d: "M4.5 16c1-2 3-3 5.5-3s4.5 1 5.5 3" } },
      { path: { d: "M19 8c-1-3-4-5-7-5S5.5 5 5 8c-.3 1.5.5 3 2 4s3.5 1.5 5 1.5 3.5-.5 5-1.5 2.3-2.5 2-4z" } },
      { path: { d: "M16 6c1.5-.5 3.5 0 4 2s-.5 3.5-1.5 4" } },
      { path: { d: "M12 8v3" } },
      { circle: { cx: 9.5, cy: 9, r: 0.75, fill: "currentColor", stroke: "none" } },
      { path: { d: "M8 19l-2 3" } },
      { path: { d: "M16 19l2 3" } },
      { path: { d: "M12 19v3" } },
    ]);
  });

  test("the calls offer execute with params and readOnly, cancel, transactions, the tree, the source, maintenance runs and the panels, and no end of a scope and no pool statistics", () => {
    // No offset: Studio writes the page (sqlText.paging). No end of a scope: the legacy provider ended no transaction a
    // run's statement left open (`endOpenQueryTransaction` absent), and the session's one transaction is the
    // transaction facet's, which a run's end must never roll back. No pool statistics: the legacy provider read none.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "readOnly"] },
        cancel: "offered",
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
    expect(panels).toEqual([
      "overview",
      "performance",
      "slowQueries",
      "activeSessions",
      "tables",
      "indexes",
      "storage",
    ]);
    expect(engine?.facets.maintenance).toEqual(["analyze", "optimize", "check", "kill"]);
  });

  test("the compatibility names MySQL itself under its display name, and its eight wire relatives with their measured versions", () => {
    // The engine's own product carries its display name: Studio reads a compatibility row naming any other product as a
    // wire-compatible relative of the engine. The relatives are the eight `via: "mysql"` rows of WIRE_COMPATIBLE_ENGINES
    // (src/lib/db/compatibility.ts at a3e79b594), each caveat kept within the eight notes of 300 characters.
    expect(manifest.compatibility.map(({ engine: id, product, versions }) => [id, product, versions])).toEqual([
      ["mysql", "MySQL", { kind: "list", list: ["26.7.0"] }],
      ["mysql", "MariaDB", { kind: "list", list: ["12.3.2-MariaDB-ubu2404"] }],
      ["mysql", "Percona Server for MySQL", { kind: "list", list: ["8.4.11-11"] }],
      ["mysql", "TiDB", { kind: "list", list: ["8.5.1"] }],
      ["mysql", "StarRocks", { kind: "list", list: ["3.3.22-753696f"] }],
      ["mysql", "Apache Doris", { kind: "list", list: ["4.1.3-rc02-7126cf65d96"] }],
      ["mysql", "Vitess", { kind: "list", list: ["24.0.2"] }],
      ["mysql", "OceanBase", { kind: "list", list: ["4.4.2.1"] }],
      ["mysql", "SingleStore", { kind: "list", list: ["9.1.1"] }],
    ]);
    expect(manifest.compatibility[0]?.product).toBe(engine?.displayName);
    for (const entry of manifest.compatibility) {
      expect(entry.tested).toEqual([{ version: (entry.versions as unknown as { list: string[] }).list[0] as string }]);
    }
  });

  test("a relative that refuses the JSON explain grammar says the Explain panel shows the refusal, as the package states one format", () => {
    const notesOf = (product: string) =>
      manifest.compatibility.find((entry) => entry.product === product)?.notes?.join(" ") ?? "";
    for (const product of ["TiDB", "StarRocks", "SingleStore"]) {
      expect(notesOf(product)).toContain("the Explain panel shows that refusal");
    }
  });
});

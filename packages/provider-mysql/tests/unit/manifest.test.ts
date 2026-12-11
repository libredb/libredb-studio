/**
 * The package's manifest, libredb-provider.json: MySQL's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it, the members a test below names held to the legacy register row
 * it was composed from.
 *
 * The legacy register row is copied under tests/fixtures from Studio's tree at the parent of the move (a3e79b594), as
 * Studio held it: `legacy-register-row.json` is MySQL's row of packages/grant-register/src/register.json. The package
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
import { grammarFromFacts } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { planStatement, renderPlan } from "../../src/plan";
import { MARIADB_EXTRA_OBJECT_KINDS, MYSQL_OBJECT_MODEL } from "../../src/session";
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
  test("the manifest validates with the SDK's validator for the one engine mysql", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["mysql"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // Neither format's EXPLAIN runs what it explains, so the plan is asked beside a run; no plan reading is stated, so
    // an agent run reads MySQL's plan as unverified.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.mysql?.planStatement).toBe(planStatement);
    expect(record.functions?.mysql?.renderPlan).toBe(renderPlan);
  });

  test("a connection string is accepted, and a pasted mysql:// URL is read by the package's reader on Studio's server", () => {
    expect(engine?.connection.connectionString?.paste).toEqual({
      reader: "pasteReader",
      formats: ["mysql://"],
      claims: ["mysql://"],
    });
    expect(engine?.connection.fields).toContain("connectionString");
    expect(engine?.connection.connectionString?.dialogOffersUri).toBeUndefined();
    expect(engine?.connection.connectionString?.scheme).toBe("mysql");
  });

  test("Studio writes the page as LIMIT and OFFSET, so run_read_query is served with MySQL's read query forms", () => {
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset" });
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), VALUES, TABLE (MySQL, not MariaDB), or EXPLAIN without ANALYZE",
    });
  });

  test("Generate Query quotes with a backtick and bounds its rows with LIMIT, under Studio's default generators", () => {
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "backtick",
      terminator: "semicolon",
      previewTimeWindow: null,
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
  });

  test("the SQL writing names the shared functions the declaration named", () => {
    expect(writingFacts().escapeLiteral).toBe("literalDoubleAndBackslash");
    expect(writingFacts().unescapeLiteral).toBe("unquoteDoubleAndBackslash");
    expect(writingFacts().quoteIdentifier).toBe("identifierBacktickDoubled");
    expect(writingFacts().placeholder).toBe("placeholderQuestion");
    expect(writingFacts().inlineEdit.boundEdit).toBeNull();
    expect(writingFacts().export.typedLiteral).toBeNull();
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
    expect(writingFacts().forms).toEqual({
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

  test("the grammar states ANALYZE as a keyword that executes the statement after it", () => {
    // MariaDB's ANALYZE of a statement runs it and reports its plan (MariaDB reference, "ANALYZE Statement"), so the
    // gate reads the statement it runs; MariaDB connects through this type id.
    const grammar = grammarFromFacts(engine?.sqlText?.grammar as Parameters<typeof grammarFromFacts>[0]);
    expect(grammar.executingKeywords).toEqual(["ANALYZE"]);
  });

  test("the object model is the one the session's tree reads: one Database level and the six MySQL kinds", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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

  test("MariaDB's packages and sequences are stated as served only where the open names them, as the session states them (HATA-021)", () => {
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const facts = (kinds: readonly { id: string; role: string; label: string; labelPlural: string }[]) =>
      kinds.map(({ id, role, label, labelPlural }) => [id, role, label, labelPlural]);
    expect(facts(objects.openNamedKinds)).toEqual(facts(MARIADB_EXTRA_OBJECT_KINDS));
    expect(objects.openNamedKinds.map((kind) => [kind.id, kind.hasSource, kind.hasColumns, kind.childKinds])).toEqual(
      MARIADB_EXTRA_OBJECT_KINDS.map((kind) => [
        kind.id,
        kind.hasSource === true,
        kind.hasColumns === true,
        kind.childKinds ?? [],
      ]),
    );
  });

  test("the grants equal the legacy register row, its reasons byte for byte", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
    } as never);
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

  test("a relative that refuses the JSON explain grammar says the Explain panel draws its plain EXPLAIN, as the connect probe picks that format", () => {
    expect(engine?.editor.explainFormatAlternatives).toEqual(["mysql-text"]);
    const notesOf = (product: string) =>
      manifest.compatibility.find((entry) => entry.product === product)?.notes?.join(" ") ?? "";
    for (const product of ["TiDB", "StarRocks", "SingleStore"]) {
      expect(notesOf(product)).toContain("the Explain panel draws");
      expect(notesOf(product)).not.toContain("refusal;");
    }
  });
});

/**
 * The package's manifest, libredb-provider.json: Apache Cassandra's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration
 * and register row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (a3e79b594), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/cassandra.json, and
 * `legacy-register-row.json` is Cassandra's row of packages/grant-register/src/register.json. The object model, the
 * schema refresh pattern, the grammar facts and the labels are the legacy provider's `getCapabilities()` and
 * `getLabels()` at that tree, the migration sentences those of its migration DDL functions, and the icon and colour
 * Studio's `CassandraIcon` (src/components/icons/db-icons.tsx) and `DB_UI_CONFIG` row (src/lib/db-ui-config.ts). The
 * package imports nothing of Studio's core, so the move's every difference is stated here against those copies and
 * literals.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The legacy overlay's planning rules (CQL_PLANNING_RULES in src/lib/agent/languages/sql/engines/cassandra.ts at a3e79b594), as written there. */
const PLANNING_RULES = [
  "CQL reads one table per statement: there is no JOIN, no subquery, no UNION and no OFFSET, and GROUP BY and ORDER BY take only primary key columns in key order.",
  "Restrict the partition key with = or IN, then clustering columns in key order; a predicate on any other column needs ALLOW FILTERING, which scans the table, and ALLOW FILTERING goes last, after LIMIT.",
  "Name each table with its keyspace, as keyspace.table.",
];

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

/** The four sentences of the legacy migration DDL functions, in the legacy declaration's order. */
const NO_CREATE_TABLE =
  "A CQL primary key splits into a partition key and clustering columns, and a schema diff records neither role, so the partitioning cannot be derived; write the CREATE TABLE by hand.";
const NO_COLUMN_MODIFICATION =
  "Cassandra no longer supports altering a column's type; add a new column and migrate the values, or recreate the table.";
const NO_FOREIGN_KEY_CLAUSE = "The clause is not in CQL's grammar; enforce the relationship in the application.";
const NO_FOREIGN_KEY_TO_DROP = "CQL never declared one.";

describe("the manifest", () => {
  test("the manifest validates against the provider SDK's schema for the one engine cassandra", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["cassandra"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("each member but the paging, statement facts, SQL writing functions, migration DDL, grounding and compatibility equals the legacy declaration", () => {
    // Besides those, each difference is a fact the legacy provider stated in code or in the register and the package
    // states as data: the schema refresh pattern, the object model, the grants, the presentation and the writing forms.
    // The paging and the compatibility are no member of the declaration: the manifest states no host paging, and the
    // compatibility is the manifest's own list.
    // The grounding derivation is stated as data: its planning rules and no relations block.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/agent/overlay/grounding",
      "/agent/overlay/planning (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/migrationDdl/addColumn",
      "/migrationDdl/addForeignKey",
      "/migrationDdl/columnDef",
      "/migrationDdl/createTable/createTableRefusal",
      "/migrationDdl/dropColumn",
      "/migrationDdl/dropForeignKey",
      "/migrationDdl/modifyColumn",
      "/migrationDdl/reasons",
      "/objects (added)",
      "/presentation (added)",
      "/sqlStatements (added)",
      "/sqlText/readQueryForms (added)",
      "/sqlWriting/export/createTableKey/clause",
      "/sqlWriting/export/declareFromSample",
      "/sqlWriting/export/rewriteDeclared",
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/forms (added)",
    ]);
  });

  test("Apache Cassandra states the read query forms run_read_query served it by", () => {
    // Byte-equal to the legacy row of src/lib/sql/read-query-forms.ts at a3e79b594. CQL has no OFFSET, so Studio
    // states no host paging: the host sends the page bound to the session, which applies it as the driver's fetch
    // size, and the next page is asked for by token, so run_read_query names no next offset and refuses one.
    expect(engine?.sqlText).not.toHaveProperty("paging");
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT of one table of the connection's keyspace or of system_schema",
      sessionPaging: {
        paging:
          "LIMIT n, and for the next page add WHERE token(the partition key) > token(the last one read), or, within one partition, WHERE the clustering column > the last value read",
        pagesWithOffset: false,
      },
    });
  });

  test("the statement facts say the grammar takes no constant predicate and no multi-row INSERT, and name CQL", () => {
    // `getCapabilities()` answered supportsConstantPredicate and supportsMultiRowInsert false, and `getLabels()` the
    // statementLanguage words, which a statement plan and agent mode say as the written-in sentence.
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: null,
      terminator: "semicolon",
      previewTimeWindow: null,
      writtenIn: "CQL (Cassandra Query Language) - no JOIN, no subquery, no OFFSET",
      selectRowBound: "limit",
      constantPredicate: false,
      multiRowInsert: false,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    expect(engine?.sqlGenerators).toBeNull();
  });

  test("the export names the package's own typed literal, frozen declaration and CREATE TABLE key clause, and Create Table, inline row edit and test data are not offered", () => {
    // The legacy declaration named three Cassandra functions there, which no shared list of the SDK holds: the package
    // names its own typed literal and CREATE TABLE key clause, states the legacy declared-type rewrite as a declaration
    // from a sample that reads no sample (src/sql-writing.ts), and keeps the legacy key's note.
    expect(legacyDeclaration.sqlWriting.export).toMatchObject({
      rewriteDeclared: "rewriteDeclared",
      typedLiteral: "typedLiteral",
      createTableKey: { clause: "createTableKeyClause" },
    });
    expect(engine?.sqlWriting?.export).toMatchObject({
      rewriteDeclared: null,
      declareFromSample: "cassandraFrozenDeclaration",
      typedLiteral: "cassandraLiteral",
      createTableKey: {
        note: legacyDeclaration.sqlWriting.export.createTableKey.note,
        clause: "cassandraCreateTableKeyClause",
      },
    });
    expect(engine?.sqlWriting?.forms).toEqual({
      createTable: null,
      inlineRowEdit: "not-offered",
      testData: "not-offered",
    });
    // The rest of the writing facts are the declaration's own, each a shared function's name.
    expect(engine?.sqlWriting?.escapeLiteral).toBe("literalStandard");
    expect(engine?.sqlWriting?.unescapeLiteral).toBe("unquoteStandard");
    expect(engine?.sqlWriting?.quoteIdentifier).toBe("identifierDoubleQuoted");
    expect(engine?.sqlWriting?.inlineEdit.boundEdit).toBeNull();
  });

  test("the migration refuses CREATE TABLE, declines foreign keys, a dropped column and a column's change, and adds a column with the package's own functions", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    const dropColumn =
      "CQL writes ALTER TABLE ... DROP <column> with no COLUMN keyword; write the column change by hand.";
    expect(ddl.createTable).toEqual({
      kind: "refused",
      // The legacy line, the quoted table filled by Studio as the legacy writer filled it.
      createTableRefusal: {
        decline: `-- Apache Cassandra: Cannot generate CREATE TABLE for {table}. ${NO_CREATE_TABLE}`,
      },
    });
    expect(ddl.addForeignKey).toEqual({
      decline: `-- Apache Cassandra: Cannot add a foreign key on {column}. ${NO_FOREIGN_KEY_CLAUSE}`,
    });
    expect(ddl.dropForeignKey).toEqual({
      decline: `-- Apache Cassandra: Cannot drop a foreign key. ${NO_FOREIGN_KEY_TO_DROP}`,
    });
    expect(ddl.modifyColumn).toEqual({
      decline: `-- Apache Cassandra: Cannot alter column "{name}". ${NO_COLUMN_MODIFICATION}`,
    });
    // The legacy writers' statements, ported into src/migration-ddl.ts, which Studio's server calls.
    expect(ddl.addColumn).toBe("cassandraAddColumn");
    expect(ddl.columnDef).toBe("cassandraColumnDef");
    expect(ddl.dropColumn).toEqual({ decline: `-- Apache Cassandra: Cannot drop column "{name}". ${dropColumn}` });
    expect(legacyDeclaration.migrationDdl.reasons).toEqual([
      NO_CREATE_TABLE,
      NO_COLUMN_MODIFICATION,
      NO_FOREIGN_KEY_CLAUSE,
      NO_FOREIGN_KEY_TO_DROP,
    ]);
    expect(ddl.reasons).toEqual([...legacyDeclaration.migrationDdl.reasons, dropColumn]);
    // The slots the shared functions write as CQL takes them stay the declaration's.
    expect(ddl.transactionWrapper).toBeNull();
    expect(ddl.createIndex).toBe("createIndexStandard");
    expect(ddl.dropIndex).toBe("dropIndexStandard");
    expect(ddl.dropTable).toBe("dropTableStandard");
  });

  test("the agent overlay keeps the four catalog composers and states its planning as data, no grounding derivation", () => {
    expect(legacyDeclaration.agent.overlay.grounding).toBe("groundingOverride");
    expect(engine?.agent?.overlay).toEqual({
      dialect: {
        catalogRead: {
          compose: {
            columns: "catalogColumns",
            relations: "catalogRelations",
            indexes: "catalogIndexes",
            statistics: "catalogStatistics",
          },
          declaredSchema: null,
          retry: null,
          commandShaped: false,
          mapRows: null,
        },
        planEstimate: null,
        profileComposition: null,
        statistics: null,
        catalogCapture: null,
      },
      grounding: null,
      planning: { relations: false, rules: PLANNING_RULES },
    });
  });

  test("Cassandra states its three planning rules and asks for no relations block", () => {
    // The legacy overlay's grounding derivation (groundingOverride) added these rules and set relations false
    // (src/lib/agent/languages/sql/engines/cassandra.ts at a3e79b594, CQL_PLANNING_RULES); the package states the same as data, byte for byte, and no derivation.
    expect(engine?.agent?.overlay?.grounding).toBeNull();
    expect(engine?.agent?.overlay?.planning).toEqual({ relations: false, rules: PLANNING_RULES });
    expect(PLANNING_RULES).toHaveLength(3);
  });

  test("the schema refresh pattern is the legacy one", () => {
    expect(engine?.editor.schemaRefresh).toEqual({ source: "\\b(CREATE|DROP|ALTER)\\b", flags: "i" });
  });

  test("the object model states the keyspace level, the seven kinds, and that the engine declares no foreign keys", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([{ id: "schema", label: "Keyspace", labelPlural: "Keyspaces" }]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(
      objects.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.hasSource,
        kind.hasColumns,
        kind.attachedTo,
        kind.acceptsRowWrites,
      ]),
    ).toEqual([
      ["table", "relation", true, true, null, true],
      ["materialized_view", "relation", true, true, null, false],
      ["index", "config", true, false, null, false],
      ["type", "config", true, true, null, false],
      ["function", "routine", true, false, null, false],
      ["aggregate", "routine", true, false, null, false],
      ["trigger", "attached", false, false, "table", false],
    ]);
    expect(objects.declaresForeignKeys).toBe(false);
  });

  test("the grants equal the legacy register row but the statementRead reason, which names the package's module", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants?.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false } as never);
    const reasons = engine?.grants?.reasons as Record<string, string> | undefined;
    expect(reasons?.agentExecution).toBe(legacyRow.reasons.agentExecution);
    expect(reasons?.sshTunnel).toBe(legacyRow.reasons.sshTunnel);
    expect(reasons?.statementRead).toBe(
      legacyRow.reasons.statementRead.replace(
        "docs/providers/cassandra.md section 14",
        "packages/provider-cassandra/src/agent-boundary.ts",
      ),
    );
    expect(reasons?.statementRead).not.toBe(legacyRow.reasons.statementRead);
    expect(Object.keys(reasons ?? {}).sort()).toEqual(Object.keys(legacyRow.reasons).sort());
    // The digest of the grammar the register row granted stays: the grammar is the declaration's, unchanged.
    expect(engine?.grants?.grants.grammarSha256).toBe(
      "58394dadd8d98cb30432a7a45ee2c8bae297cd4b9ec6c7f872cd22af4a8be6e9",
    );
  });

  test("the presentation states the legacy labels, the eye icon and the alternate sky colour", () => {
    expect(engine?.presentation).toEqual({
      labels: {
        entityName: "Table",
        entityNamePlural: "Tables",
        rowName: "row",
        rowNamePlural: "rows",
        selectAction: "Select Top 50",
        generateAction: "Generate Query",
        analyzeAction: "Analyze Table",
        vacuumAction: "Vacuum Table",
        searchPlaceholder: "Search tables or columns...",
        analyzeGlobalLabel: "Update Statistics",
        analyzeGlobalTitle: "Statistics Belong to nodetool",
        analyzeGlobalDesc:
          "Cassandra recomputes table statistics during compaction, and `nodetool` is what triggers one. There is no CQL statement for it, so nothing runs from here.",
        vacuumGlobalLabel: "Reclaim Space",
        vacuumGlobalTitle: "Compaction Belongs to nodetool",
        vacuumGlobalDesc:
          "Space is reclaimed by compaction and by `nodetool cleanup` / `garbagecollect`, all of which run against a node rather than through a session. Nothing runs from here.",
      },
      // `CassandraIcon`'s four shapes in element order: the eye's two lids, its iris and its filled pupil.
      icon: {
        shapes: [
          { path: { d: "M2.5 12c2.6-3.7 5.8-5.5 9.5-5.5s6.9 1.8 9.5 5.5" } },
          { path: { d: "M2.5 12c2.6 3.7 5.8 5.5 9.5 5.5s6.9-1.8 9.5-5.5" } },
          { circle: { cx: 12, cy: 12, r: 3.4 } },
          { circle: { cx: 12, cy: 12, r: 1.1, fill: "currentColor", stroke: "none" } },
        ],
      },
      // The legacy row's class, `text-hue-sky-alt`, less its `text-` prefix.
      color: "hue-sky-alt",
    });
  });

  test("the calls offer console execute with readOnly, the tree, the source and the panels, and no cancel, end of a scope, transaction, key scan, maintenance or pool statistics", () => {
    // CQL has no positional parameters the legacy provider took and no OFFSET, the protocol no cancel and the engine
    // no transaction or maintenance statement.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "performance", "activeSessions"]);
    expect(engine?.facets.maintenance).toEqual([]);
  });

  test("the compatibility names Apache Cassandra 5.0.9 and ScyllaDB's two lines, each note within the schema's bound", () => {
    expect(manifest.compatibility.map(({ product }) => product)).toEqual(["Apache Cassandra", "ScyllaDB"]);
    expect(manifest.compatibility[0]).toEqual({
      engine: "cassandra",
      product: "Apache Cassandra",
      versions: { kind: "list", list: ["5.0.9"] },
      tested: [{ version: "5.0.9" }],
      notes: ["Reached over the native protocol (port 9042) through cassandra-driver 4.10.0."],
    });
    // The ScyllaDB row of Studio's src/lib/db/compatibility.ts at a3e79b594 held ten caveats with no length bound;
    // the manifest holds at most eight notes of at most 300 code units, so the same facts are said in eight.
    const scylla = manifest.compatibility[1];
    expect(scylla).toMatchObject({
      engine: "cassandra",
      versions: { kind: "list", list: ["2026.2.4", "2025.1.14"] },
      tested: [{ version: "2026.2.4" }, { version: "2025.1.14" }],
    });
    expect(scylla?.notes).toHaveLength(8);
    for (const note of scylla?.notes ?? []) expect(note.length).toBeLessThanOrEqual(300);
    expect(scylla?.notes?.some((note) => note.startsWith("The version shown is Apache Cassandra 3.0.8"))).toBe(true);
  });
});

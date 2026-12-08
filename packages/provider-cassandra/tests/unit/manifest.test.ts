/**
 * The package's manifest, libredb-provider.json: Apache Cassandra's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it, the members a test below names
 * held to the legacy declaration and register row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (a3e79b594), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/cassandra.json, and
 * `legacy-register-row.json` is Cassandra's row of packages/grant-register/src/register.json. The object model, the
 * schema refresh pattern, the grammar facts and the labels are the legacy provider's `getCapabilities()` and
 * `getLabels()` at that tree, the migration sentences those of its migration DDL functions, and the icon and colour
 * Studio's `CassandraIcon` (src/components/icons/db-icons.tsx) and `DB_UI_CONFIG` row (src/lib/db-ui-config.ts). The
 * package imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it from those
 * copies or literals.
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
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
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

/** The legacy overlay's planning rules (CQL_PLANNING_RULES in src/lib/agent/languages/sql/engines/cassandra.ts at a3e79b594), as written there. */
const PLANNING_RULES = [
  "CQL reads one table per statement: there is no JOIN, no subquery, no UNION and no OFFSET, and GROUP BY and ORDER BY take only primary key columns in key order.",
  "Restrict the partition key with = or IN, then clustering columns in key order; a predicate on any other column needs ALLOW FILTERING, which scans the table, and ALLOW FILTERING goes last, after LIMIT.",
  "Name each table with its keyspace, as keyspace.table.",
];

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
    // The rewrite member is gone from the SQL writing since #3247: no package could name a function there.
    expect(Object.hasOwn(writingFacts().export, "rewriteDeclared")).toBe(false);
    expect(writingFacts().export).toMatchObject({
      declareFromSample: "cassandraFrozenDeclaration",
      typedLiteral: "cassandraLiteral",
      createTableKey: {
        note: legacyDeclaration.sqlWriting.export.createTableKey.note,
        clause: "cassandraCreateTableKeyClause",
      },
    });
    // An engine that offers no Create Table form, no inline row edit and no test data leaves its forms out (#3252).
    expect(writingFacts().forms).toBeUndefined();
    // The rest of the writing facts are the declaration's own, each a shared function's name.
    expect(writingFacts().escapeLiteral).toBe("literalStandard");
    expect(writingFacts().unescapeLiteral).toBe("unquoteStandard");
    expect(writingFacts().quoteIdentifier).toBe("identifierDoubleQuoted");
    expect(writingFacts().inlineEdit.boundEdit).toBeNull();
  });

  test("the migration refuses CREATE TABLE, declines foreign keys and a column's change, and adds and drops a column with the package's own functions", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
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
    expect(ddl.dropColumn).toBe("cassandraDropColumn");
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
        },
        catalogCapture: null,
      },
      planning: { relations: false, rules: PLANNING_RULES },
    });
  });

  test("Cassandra states its three planning rules and asks for no relations block", () => {
    // The legacy overlay's grounding derivation (groundingOverride) added these rules and set relations false
    // (src/lib/agent/languages/sql/engines/cassandra.ts at a3e79b594, CQL_PLANNING_RULES); the package states the same as data, byte for byte, and no derivation.
    expect(Object.hasOwn(engine?.agent?.overlay ?? {}, "grounding")).toBe(false);
    expect(engine?.agent?.overlay?.planning).toEqual({ relations: false, rules: PLANNING_RULES });
    expect(PLANNING_RULES).toHaveLength(3);
  });

  test("the schema refresh pattern is the legacy one", () => {
    expect(engine?.editor.schemaRefresh).toEqual({ source: "\\b(CREATE|DROP|ALTER)\\b", flags: "i" });
  });

  test("the object model states the keyspace level, the seven kinds, and that the engine declares no foreign keys", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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

  test("the manifest declares localDataCenter as its own connection field, with the class and roles core gave it", () => {
    // The base's roles (#3309): the local data center is stored public and framed in none of the provider cache key,
    // the server fingerprint and the agent identity, and drawn in the open as a free monospace box whose save writes the
    // text unless it is empty, under the dialog's own label and example.
    expect(engine?.connection.fields).toContain("localDataCenter");
    expect(engine?.connection.declaredFields).toEqual([
      {
        name: "localDataCenter",
        class: "public",
        cacheKey: false,
        fingerprint: false,
        agentIdentity: false,
        dialog: { control: { kind: "text", typing: "free", monospace: true }, save: "nonEmpty", icon: "server" },
      },
    ]);
    expect(engine?.connection.dialog?.labels).toContainEqual({ field: "localDataCenter", text: "Local Data Center" });
    expect(engine?.connection.dialog?.placeholders).toContainEqual({ field: "localDataCenter", text: "datacenter1" });
  });

  test("the grants equal the legacy register row but the statementRead reason, which names the package's module", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out. The field's class and
    // its reason came with its declaration (#3309).
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
      connectionFieldClasses: [{ field: "localDataCenter", class: "public" }],
    } as never);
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
    expect(reasons?.connectionFieldClasses).toContain("before Apache Cassandra declared it for itself");
    expect(Object.keys(reasons ?? {}).sort()).toEqual(
      [...Object.keys(legacyRow.reasons), "connectionFieldClasses"].sort(),
    );
    // The grammar digest the row grants is the declaration's own text's, restated when #3253 left its none members out.
    expect(engine?.grants?.grants.grammarSha256).toBe(
      engineDigests(engine as NonNullable<typeof engine>).grammarSha256,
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
    expect(engine?.facets).not.toHaveProperty("maintenance");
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

/**
 * The package's manifest, libredb-provider.json: ClickHouse's declaration, its object model, its grants and the calls
 * its record serves, read as the SDK's validator reads it, the members a test below names held to the legacy
 * register row it was composed from.
 *
 * The legacy text is copied under tests/fixtures from Studio's tree at the parent of the move (4ea90e7c0), as Studio
 * held it: `legacy-register-row.json` is ClickHouse's row of packages/grant-register/src/register.json. The package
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
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { planStatement, renderPlan } from "../../src/plan";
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

/** The one line ClickHouse writes in place of an index statement, from tests/unit/db/migration-ddl/golden/clickhouse.txt. */
const INDEX_DECLINE =
  "-- ClickHouse: Cannot generate index DDL. The diff does not record the index kind, expression or granularity; write the index change by hand.";

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine clickhouse", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["clickhouse"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // ClickHouse's EXPLAIN never runs what it explains, so the plan is asked beside a run; no plan reading is stated, so
    // an agent run reads ClickHouse's plan as unverified, and the estimating plan's prefix stays data.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.clickhouse?.planStatement).toBe(planStatement);
    expect(record.functions?.clickhouse?.renderPlan).toBe(renderPlan);
  });

  test("the execute honours no bound params, so none rides a plan statement the function rewrote", () => {
    // The plan statement cuts a trailing FORMAT clause and trims the white space at the end (./plan.test.ts), so a
    // placeholder bound to the statement asked could move; Studio binds params to a plan statement only for an engine
    // whose execute honours them.
    expect(manifest.calls.console.execute.honours).not.toContain("params");
  });

  test("the SQL writing states the numeric wrapper its driver's declared types are spelled in", () => {
    // ClickHouse answers a nullable or dictionary-encoded column in a wrapper's spelling, as the declared types of
    // tests/integration/http-execute.test.ts's captured answer show; the wrapper's one group is the wrapped type, read
    // again until no wrapper is left.
    const stated = writingFacts().export.typeVocabulary.numericWrapper;
    if (stated === undefined) throw new Error("The manifest states no numeric wrapper.");
    const wrapper = new RegExp(stated.source, stated.flags);
    expect(wrapper.exec("Nullable(Float32)")?.[1]).toBe("Float32");
    expect(wrapper.exec("LowCardinality(Nullable(Float64))")?.[1]).toBe("Nullable(Float64)");
    expect(wrapper.exec("Float64")).toBeNull();
  });

  test("a pasted URL is read by its scheme: clickhouse:// defers TLS, http:// turns it off and https:// requires it", () => {
    // The legacy paste reader (src/lib/db/providers/sql/clickhouse/connection-string.ts at 4ea90e7c0): 8123 for the
    // first two, the server's https_port 8443 for the third, the user and the database from the URL, and a catch-all,
    // since http(s):// is every HTTP engine's transport.
    expect(engine?.connection.connectionString?.paste).toEqual({
      catchAll: true,
      formats: ["clickhouse://", "http://", "https://"],
      urlForm: {
        schemes: [
          { scheme: "clickhouse", defaultPort: 8123 },
          { scheme: "http", defaultPort: 8123, tls: "disable" },
          { scheme: "https", defaultPort: 8443, tls: "require" },
        ],
        user: true,
        database: true,
      },
    });
  });

  test("the migration writes ClickHouse's five declines, in the legacy golden's words", () => {
    expect(engine?.migrationDdl).toMatchObject({
      createTable: {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: { decline: "-- ClickHouse: Cannot add a foreign key. The engine has no foreign-key constraint." },
      },
      createIndex: { decline: INDEX_DECLINE },
      dropIndex: { decline: INDEX_DECLINE },
      addForeignKey: { decline: "-- ClickHouse: Cannot add a foreign key. The engine has no foreign-key constraint." },
      dropForeignKey: {
        decline: "-- ClickHouse: Cannot drop a foreign key. The engine has no foreign-key constraint.",
      },
      addColumn: "addColumnStandard",
      dropColumn: "dropColumnStandard",
      dropTable: "dropTableStandard",
    });
  });

  test("the SQL INSERT export states ClickHouse's Array, Map and Tuple literals as data, in place of a typed literal function", () => {
    // The legacy writer, `clickhouseLiteral` in src/lib/db/providers/sql/clickhouse/typed-literals.ts at 4ea90e7c0:
    // `[...]`, `map(k1, v1, ...)` from an object keyed by each key, and `tuple(...)` by position or from an object
    // keyed by every element name, each element by its declared type.
    expect(writingFacts().export.typedLiteral).toBeNull();
    expect(writingFacts().export.compositeLiterals).toEqual({
      array: { declared: "call", name: "Array", open: "[", close: "]" },
      map: { spelled: "interleaved", name: "Map", cell: "record", open: "map(", close: ")" },
      row: { spelled: "positional", name: "Tuple", open: "tuple(", close: ")" },
      numberType: { source: "^(U?Int\\d+|Float\\d+|BFloat16|Decimal\\d*(\\(.*\\))?)$", flags: "" },
    });
  });

  test("an element is written bare, or as a non-finite literal, for the type names the legacy writer read as numbers and floats", () => {
    // `CLICKHOUSE_NUMBER` and `CLICKHOUSE_FLOAT` of the legacy writer at 4ea90e7c0, which it tested against the type's
    // call name; Studio tests the declared forms' patterns against the whole type, its wrappers read off first.
    const LEGACY_NUMBER = /^(U?Int\d+|Float\d+|Decimal\d*|BFloat16)$/;
    const LEGACY_FLOAT = /^(Float\d+|BFloat16)$/;
    const exported = writingFacts().export;
    if (exported?.compositeLiterals === undefined) throw new Error("The manifest states no composite literal forms.");
    const pattern = ({ source, flags }: { source: string; flags: string }) => new RegExp(source, flags);
    const numberType = pattern(exported.compositeLiterals.numberType);
    const floatType = pattern(exported.typeVocabulary.floatType);
    // Every type name ClickHouse 26.7 reports in system.columns for a scalar a container may hold, and one of each
    // other family.
    const reported = [
      ...["8", "16", "32", "64", "128", "256"].flatMap((bits) => [`Int${bits}`, `UInt${bits}`]),
      "Float32",
      "Float64",
      "BFloat16",
      "Decimal(10, 2)",
      "Decimal32(4)",
      "Decimal64(2)",
      "Decimal128(3)",
      "Decimal256(5)",
      "String",
      "FixedString(4)",
      "Date",
      "Date32",
      "DateTime",
      "DateTime64(3, 'UTC')",
      "UUID",
      "Bool",
      "IPv4",
      "Enum8('a' = 1)",
      "JSON",
    ];
    for (const type of reported) {
      const name = type.split("(")[0] as string;
      expect([type, numberType.test(type), floatType.test(type)]).toEqual([
        type,
        LEGACY_NUMBER.test(name),
        LEGACY_FLOAT.test(name),
      ]);
    }
  });

  test("the migration writes a default of its own kind without DEFAULT, and restates a changed column under MODIFY COLUMN, removing a dropped default", () => {
    // The legacy writers, `CLICKHOUSE_COLUMN_DEF` and `CLICKHOUSE_MODIFY_COLUMN` in
    // src/lib/db/providers/sql/clickhouse/migration-ddl.ts at 4ea90e7c0: `CLICKHOUSE_DEFAULT_KINDS` name their own
    // clause, nullability is part of the type, and `REMOVE` takes `CLICKHOUSE_REMOVABLE_KINDS` only, any other kind's
    // removal written as a comment line in the legacy words.
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    expect(ddl.columnDef).toEqual({ ownClauseDefaultKinds: ["MATERIALIZED", "ALIAS", "EPHEMERAL"] });
    expect(ddl.modifyColumn).toEqual({
      restate: {
        words: "MODIFY COLUMN",
        nullability: "inType",
        removeDroppedDefault: {
          words: "REMOVE",
          kinds: ["DEFAULT", "MATERIALIZED", "ALIAS"],
          otherKind: {
            decline:
              '-- ClickHouse: Cannot remove the {kind} property of column "{name}". REMOVE accepts DEFAULT, MATERIALIZED or ALIAS only; recreate the column.',
          },
        },
      },
    });
  });

  test("the capability answers the legacy provider gave are stated as data: the page, the refresh pattern, Create Table, inline edit and test data", () => {
    // `prepareQuery`'s two trailing clauses, which LIMIT may not follow, as the endings host paging leaves unpaged.
    expect(engine?.sqlText?.paging).toEqual({
      clause: "limit-offset",
      unpagedEndings: [
        { source: "\\bFORMAT\\s+[A-Za-z][A-Za-z0-9_]*\\s*$", flags: "i" },
        { source: "\\bSETTINGS\\s+[A-Za-z_][A-Za-z0-9_]*\\s*=[\\s\\S]*$", flags: "i" },
      ],
    });
    expect(engine?.editor.schemaRefresh).toEqual({
      source: "\\b(CREATE|DROP|ALTER|RENAME|TRUNCATE|ATTACH|DETACH)\\b",
      flags: "i",
    });
    // An engine that offers no Create Table form, no inline row edit and no test data leaves its forms out (#3252).
    expect(writingFacts().forms).toBeUndefined();
    expect(engine?.editor.explainFormat).toBe("clickhouse-json");
    expect(engine?.connection.defaults).toEqual({ port: 8123 });
  });

  test("run_read_query names the statements the legacy row named, beside the limit-offset paging Studio writes", () => {
    // READ_QUERY_FORMS' clickhouse row in src/lib/sql/read-query-forms.ts at 4ea90e7c0.
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), or EXPLAIN without ANALYZE",
    });
  });

  test("the object model states one database level and the five kinds, and that the engine declares no foreign keys", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([{ id: "schema", label: "Database", labelPlural: "Databases" }]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.objectKinds.map((kind) => [kind.id, kind.role, kind.hasColumns, kind.acceptsRowWrites])).toEqual([
      ["table", "relation", true, false],
      ["view", "relation", true, false],
      ["materialized_view", "relation", true, false],
      ["dictionary", "config", true, false],
      ["function", "routine", false, false],
    ]);
    expect(objects.objectKinds.every((kind) => kind.hasSource && kind.sourceLanguage === "sql")).toBe(true);
    expect(objects.declaresForeignKeys).toBe(false);
  });

  test("the dictionary kind states that its count is its listing", () => {
    // The count and the listing of dictionaries read the one catalog, system.dictionaries, so a refused count is a
    // refused listing, and a walk over the kinds sends no listing the count already saw refused. Every other kind is
    // counted in a statement of its own beside its listing, so it states nothing.
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.objectKinds.filter((kind) => kind.countIsListing).map((kind) => kind.id)).toEqual(["dictionary"]);
  });

  test("the grants equal the legacy register row, with the reasons byte for byte but the statementRead doc path", () => {
    // The register gained connectionFieldClasses after the move, empty for an engine that declares no field of its own.
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
      connectionFieldClasses: [],
    } as never);
    const reasons = engine?.grants?.reasons as Record<string, string> | undefined;
    expect(reasons?.agentExecution).toBe(legacyRow.reasons.agentExecution);
    expect(reasons?.statementRead).toBe(
      legacyRow.reasons.statementRead.replace(
        "docs/providers/clickhouse.md section 5.6",
        'packages/provider-clickhouse/docs/clickhouse.md, "Agent mode and MCP"',
      ),
    );
    expect(reasons?.statementRead).not.toBe(legacyRow.reasons.statementRead);
    expect(Object.keys(reasons ?? {}).sort()).toEqual(Object.keys(legacyRow.reasons).sort());
  });

  test("the calls offer console execute with readOnly, cancel, the tree, the source, maintenance runs and the panels, and no end of a scope, transaction, key scan, preview or pool statistics", () => {
    // No surface sends ClickHouse bound parameters (inline edit and test data are not offered), so execute does not
    // honour `params`: the HTTP interface binds named parameters only, and a positional one has nowhere to go.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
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
    expect(engine?.facets.maintenance).toEqual(["optimize", "analyze", "kill"]);
  });

  test("the compatibility names one product, ClickHouse, tested on the image Studio's compose file pins", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "clickhouse",
        product: "ClickHouse",
        versions: { kind: "list", list: ["26.7.1.1315"] },
        tested: [{ version: "26.7.1.1315" }],
        notes: ["Reached over the HTTP interface (port 8123, 8443 for HTTPS); the native protocol is not used."],
      },
    ]);
  });
});

/**
 * The package's manifest, libredb-provider.json: DuckDB's declaration, its object model, its grants, its native addons
 * and the calls its record serves, read as the SDK's validator reads it, the members a test below names held to the
 * legacy register row it was composed from.
 *
 * The legacy register row is copied under tests/fixtures from Studio's tree at the parent of the move (1689df5c3), as
 * Studio held it: `legacy-register-row.json` is DuckDB's row of packages/grant-register/src/register.json. The package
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

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine duckdb", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["duckdb"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // DuckDB's `EXPLAIN (FORMAT JSON)` never runs what it explains, so the plan is asked beside a run; no plan reading
    // is stated, so an agent run reads DuckDB's plan as unverified, and the estimating plan's prefix stays data.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.duckdb?.planStatement).toBe(planStatement);
    expect(record.functions?.duckdb?.renderPlan).toBe(renderPlan);
  });

  test("the grants equal the legacy register row", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine?.grants as EngineGrant)).toEqual({
      grants: {
        ...legacyRow.grants,
        ...engineDigests(engine as NonNullable<typeof engine>),
        metadataEndpoint: false,
      },
      reasons: legacyRow.reasons,
    } as never);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.singleWriterFile).toBe(true);
    expect(engine?.grants?.grants.readsFileAccessPosture).toBe(true);
    // The legacy row's grammar digest was taken over the text before #3253 left its none members out.
    expect(engine?.grants?.grants.grammarSha256).not.toBe(legacyRow.grants.grammarSha256);
  });

  test("the migration writes a foreign key inside CREATE TABLE and declines adding or dropping one, as the legacy functions did", () => {
    // DUCKDB_CREATE_TABLE_FOREIGN_KEY, DUCKDB_ADD_FOREIGN_KEY and DUCKDB_DROP_FOREIGN_KEY of
    // src/lib/db/providers/sql/duckdb/migration-ddl.ts at 1689df5c3: the column Studio fills in place of {column}.
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    if (ddl.createTable.kind !== "written") throw new Error("The manifest writes no CREATE TABLE.");
    expect(ddl.createTable.foreignKey).toBe("createTableForeignKeyInside");
    expect(ddl.addForeignKey).toEqual({
      decline:
        "-- DuckDB: Cannot add a foreign key on {column}. ALTER TABLE cannot add one yet; recreate the table and copy the rows.",
    });
    expect(ddl.dropForeignKey).toEqual({
      decline: "-- DuckDB: Cannot drop a foreign key directly. Requires table recreation.",
    });
  });

  test("the export writes a list, a MAP and a STRUCT cell by its composite form, and an INTERVAL by the package's typed literal", () => {
    // duckdbLiteral of src/lib/db/providers/sql/duckdb/typed-literals.ts at 1689df5c3, its three containers as data;
    // its INTERVAL arm has no composite form, so the package's own typed literal writes it (src/sql-writing.ts).
    const exported = writingFacts().export;
    expect(exported?.typedLiteral).toBe("duckdbLiteral");
    expect(exported?.compositeLiterals).toEqual({
      array: { declared: "suffix", open: "[", close: "]" },
      map: { spelled: "pairs", name: "MAP", cell: "entries", separator: ": ", open: "MAP {", close: "}" },
      row: { spelled: "named", name: "STRUCT", separator: ": ", open: "{", close: "}" },
      numberType: {
        source:
          "^(tinyint|smallint|integer|bigint|hugeint|utinyint|usmallint|uinteger|ubigint|uhugeint|float|double|decimal(\\(.*\\))?)$",
        flags: "i",
      },
    });
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, the page, the read forms and the forms", () => {
    // `schemaRefreshPattern` of the legacy base provider, the duckdb rows of src/lib/sql/read-query-forms.ts and the
    // legacy capabilities (src/lib/db/providers/sql/duckdb/index.ts and create-table.ts at 1689df5c3).
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(engine?.editor.explainFormat).toBe("duckdb-json");
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset" });
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), VALUES, TABLE, or EXPLAIN without ANALYZE",
    });
    expect(writingFacts().forms).toEqual({
      createTable: {
        autoIncrement: { clause: "INTEGER PRIMARY KEY", sequence: true },
        columnConstraints: true,
        keyType: "INTEGER",
        types: [
          "VARCHAR(255)",
          "TEXT",
          "INTEGER",
          "BIGINT",
          "BOOLEAN",
          "TIMESTAMP",
          "DATE",
          "JSON",
          "UUID",
          "DECIMAL(10,2)",
        ],
      },
      inlineRowEdit: "offered",
      testData: "offered",
    });
    expect(engine?.facets.maintenance).toEqual(["vacuum", "analyze", "optimize"]);
  });

  test("the object model is the legacy provider's: a database and a schema level, prefix paths and the four kinds", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined || objects === null) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([
      { id: "catalog", label: "Database", labelPlural: "Databases" },
      { id: "schema", label: "Schema", labelPlural: "Schemas" },
    ]);
    expect(objects.containerPathShapes).toBe("prefixes");
    expect(objects.declaresForeignKeys).toBe(true);
    expect(
      objects.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.hasSource,
        kind.sourceLanguage,
        kind.hasColumns,
        kind.acceptsRowWrites,
      ]),
    ).toEqual([
      ["table", "relation", true, "sql", true, true],
      ["view", "relation", true, "sql", true, false],
      ["macro", "routine", true, "sql", false, false],
      ["sequence", "config", true, "sql", false, false],
    ]);
  });

  test("the presentation states the legacy labels with DuckDB's vacuum sentence, its icon and its colour", () => {
    const presentation = engine?.presentation;
    expect(presentation?.labels?.vacuumGlobalDesc).toBe(
      "Runs bare VACUUM over the whole database. DuckDB reclaims space at checkpoint time, so this is a no-op on a database that has just been checkpointed.",
    );
    expect(presentation?.labels?.entityName).toBe("Table");
    // DuckDBIcon of src/components/icons/db-icons.tsx and the duckdb row of src/lib/db-ui-config.ts at 1689df5c3.
    expect(presentation?.icon?.shapes).toEqual([
      { circle: { cx: 17.3, cy: 6, r: 3 } },
      { polyline: { points: "14.4 5 10.4 6 14.1 7.7" } },
      { path: { d: "M15.3 8.4 13.9 10.2" } },
      { ellipse: { cx: 9, cy: 12, rx: 5, ry: 2 } },
      { path: { d: "M4 12v5.2c0 1.1 2.2 2 5 2s5-.9 5-2V12" } },
      { circle: { cx: 18.3, cy: 5.2, r: 0.85, fill: "currentColor", stroke: "none" } },
    ]);
    expect(presentation?.color).toBe("hue-yellow-alt");
  });

  test("runtime.native declares each of the eight bindings packages with its addon and the library it links", () => {
    const native = manifest.runtime.native ?? [];
    expect(native.map((entry) => [entry.package, entry.version, entry.nodeApi, entry.targets.length] as const)).toEqual(
      [
        ["@duckdb/node-bindings-darwin-arm64", "1.5.5-r.5", 8, 1],
        ["@duckdb/node-bindings-darwin-x64", "1.5.5-r.5", 8, 1],
        ["@duckdb/node-bindings-linux-arm64", "1.5.5-r.5", 8, 1],
        ["@duckdb/node-bindings-linux-arm64-musl", "1.5.5-r.5", 8, 1],
        ["@duckdb/node-bindings-linux-x64", "1.5.5-r.5", 8, 1],
        ["@duckdb/node-bindings-linux-x64-musl", "1.5.5-r.5", 8, 1],
        ["@duckdb/node-bindings-win32-arm64", "1.5.5-r.5", 8, 1],
        ["@duckdb/node-bindings-win32-x64", "1.5.5-r.5", 8, 1],
      ],
    );
    const library = { darwin: "libduckdb.dylib", linux: "libduckdb.so", win32: "duckdb.dll" } as const;
    for (const entry of native) {
      for (const target of entry.targets) {
        const key = [target.os, target.cpu, ...(target.libc === undefined ? [] : [target.libc])].join("-");
        expect(target.file).toBe(`dist/duckdb/${key}/duckdb.node`);
        expect(target.libraries).toEqual([`dist/duckdb/${key}/${library[target.os as keyof typeof library]}`]);
        expect(target.libc === undefined).toBe(target.os !== "linux");
      }
    }
  });

  test("the calls are the legacy provider's: cancel, the end of a scope and no transaction", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "readOnly"] },
        cancel: "offered",
        endScope: "offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    } as never);
  });
});

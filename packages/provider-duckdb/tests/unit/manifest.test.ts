/**
 * The package's manifest, libredb-provider.json: DuckDB's declaration, its object model, its grants, its native addons
 * and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration and register
 * row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (1689df5c3), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/duckdb.json, and
 * `legacy-register-row.json` is DuckDB's row of packages/grant-register/src/register.json. The package imports nothing
 * of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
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
  test("the manifest validates with the SDK's validator for the one engine duckdb", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["duckdb"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine entry equals DuckDB's legacy declaration but the rows this package states as data", () => {
    // Each difference is a row the move states as data in place of a function Studio held under the engine's id: the
    // two foreign key changes DuckDB declines and the foreign key written inside CREATE TABLE (the legacy migration DDL
    // functions), the composite literals of the export in place of the typed literal writer, the page Studio writes
    // and the read query forms (Studio's per-engine rows), and the schema refresh pattern, the Create Table form,
    // inline edit and test data the legacy provider answered in code; and the object model, the grants and the
    // presentation it stated in code and in the register.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/migrationDdl/addForeignKey",
      "/migrationDdl/createTable/foreignKey",
      "/migrationDdl/dropForeignKey",
      "/objects (added)",
      "/presentation (added)",
      "/sqlText/paging (added)",
      "/sqlText/readQueryForms (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/export/compositeLiterals (added)",
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/forms (added)",
    ]);
  });

  test("the grants equal the legacy register row", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants).toEqual({
      grants: { ...legacyRow.grants, metadataEndpoint: false },
      reasons: legacyRow.reasons,
    } as never);
    expect(engine?.grants?.grants.singleWriterFile).toBe(true);
    expect(engine?.grants?.grants.readsFileAccessPosture).toBe(true);
    expect(engine?.grants?.grants.grammarSha256).toBe(
      "399ed678ad79dac9e87920db725c1e966518463bc5c63c19f8f80b12c4ffc396",
    );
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
    expect(ddl.reasons).toEqual([
      "ALTER TABLE cannot add one yet; recreate the table and copy the rows.",
      "Requires table recreation.",
    ]);
  });

  test("the export writes a list, a MAP and a STRUCT cell by its composite form, and an INTERVAL by the package's typed literal", () => {
    // duckdbLiteral of src/lib/db/providers/sql/duckdb/typed-literals.ts at 1689df5c3, its three containers as data;
    // its INTERVAL arm has no composite form, so the package's own typed literal writes it (src/sql-writing.ts).
    const exported = engine?.sqlWriting?.export;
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
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), VALUES, TABLE, or EXPLAIN without ANALYZE",
    });
    expect(engine?.sqlWriting?.forms).toEqual({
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
    const objects = engine?.objects;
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

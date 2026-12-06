/**
 * The package's manifest, libredb-provider.json: Trino's declaration, its object model, its grants, its presentation,
 * its caution and the calls its record serves, read as the SDK's validator reads it and held to the legacy texts it was
 * composed from.
 *
 * The four legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (543ead32f), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/trino.json, `legacy-register-row.json`
 * is Trino's row of packages/grant-register/src/register.json, `legacy-capabilities.json` is what the legacy
 * `TrinoProvider` answered from `getCapabilities()` and `getLabels()`, and `legacy-migration-ddl.json` is what each of
 * the legacy migration DDL functions (src/lib/db/providers/sql/trino/migration-ddl.ts) wrote, the column change for a
 * column named `price`. The package imports nothing of Studio's core, so the move's every difference is stated here
 * against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyDdl from "../fixtures/legacy-migration-ddl.json" with { type: "json" };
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
  test("the manifest validates with the SDK's validator for the one engine trino", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["trino"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: the open's caution, the schema
    // refresh pattern, the grants, the object model, the presentation, the statement quoting and terminator, the host
    // paging clause and the Create Table form, which its capabilities answered; the migration's declined changes in
    // place of its own functions; and the composite literal forms in place of its typed literal writer, which is then
    // null (its scalar literals have no member yet, an open gap of the move).
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/cautions (added)",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/migrationDdl/addForeignKey",
      "/migrationDdl/createIndex",
      "/migrationDdl/createTable/foreignKey",
      "/migrationDdl/createTable/primaryKey",
      "/migrationDdl/dropForeignKey",
      "/migrationDdl/dropIndex",
      "/migrationDdl/modifyColumn",
      "/objects (added)",
      "/presentation (added)",
      "/sqlStatements (added)",
      "/sqlText/paging (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/export/compositeLiterals (added)",
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/forms (added)",
    ]);
  });

  test("the grants equal the legacy register row, with both reasons byte for byte", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants?.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false } as never);
    expect(engine?.grants?.reasons).toEqual(legacyRow.reasons);
    expect(engine?.grants?.grants.grammarSha256).toBe(
      "785de0c50e7f795f39d4bddd06e5d75345de2408f7656547459cf92b95c75133",
    );
  });

  test("the capability answers the legacy provider gave are stated as data: the object model, the labels, the refresh pattern, the quoting, the terminator, the paging, the Create Table form and the port", () => {
    const legacy = legacyCapabilities.capabilities;
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    // A member the legacy kind left out is its default: no columns, no source edit, no row write.
    expect(
      objects.objectKinds.map((kind) => ({
        id: kind.id,
        role: kind.role,
        label: kind.label,
        labelPlural: kind.labelPlural,
        hasSource: kind.hasSource,
        sourceLanguage: kind.sourceLanguage,
        hasColumns: kind.hasColumns,
        acceptsSourceEdits: kind.acceptsSourceEdits,
        acceptsRowWrites: kind.acceptsRowWrites,
      })),
    ).toEqual(
      legacy.objectKinds.map((kind) => ({
        hasColumns: false,
        acceptsSourceEdits: false,
        acceptsRowWrites: false,
        ...kind,
      })) as never,
    );
    expect(engine?.presentation?.labels).toEqual(legacyCapabilities.labels as never);
    // The legacy consumer, `shouldRefreshSchema` in src/lib/query-generators.ts, compiled the pattern with the i flag.
    expect(engine?.editor.schemaRefresh).toEqual({ source: legacy.schemaRefreshPattern, flags: "i" });
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: legacy.identifierQuoting as "double",
      terminator: legacy.statementTerminator as "none",
      previewTimeWindow: null,
      writtenIn: null,
      // The legacy provider answered no TOP bound, so Generate Query wrote the shared LIMIT.
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    // The legacy `prepareQuery` wrote a page as OFFSET m LIMIT n, the only order Trino's grammar reads.
    expect(engine?.sqlText?.paging).toEqual({ clause: "offset-limit", unpagedEndings: [] });
    expect(engine?.sqlText?.readQueryForms).toBeUndefined();
    expect(engine?.sqlWriting?.forms).toEqual({
      createTable: { autoIncrement: null, ...legacy.createTable },
      inlineRowEdit: legacy.supportsInlineRowEdit ? "offered" : "not-offered",
      testData: legacy.supportsTestDataGeneration ? "offered" : "not-offered",
    });
    expect(engine?.connection.defaults).toEqual({ port: legacy.defaultPort });
    expect(engine?.editor.explainFormat).toBe(legacy.explainFormat as never);
    expect(engine?.facets.maintenance).toEqual(legacy.maintenanceOperations as never);
  });

  test("the presentation draws the legacy mark, three paths and a filled circle without its own stroke, in pink", () => {
    // TrinoIcon and Trino's row of DB_UI_CONFIG, src/components/icons/db-icons.tsx and src/lib/db-ui-config.ts at
    // 543ead32f.
    expect(engine?.presentation?.icon).toEqual({
      shapes: [
        { path: { d: "M8.5 11.5C7.2 9.6 6.5 7.2 6.8 4.8c.1-.8.9-1.2 1.5-.7 1.8 1.5 3 3.6 3.4 5.9" } },
        { path: { d: "M15.5 11.5c1.3-1.9 2-4.3 1.7-6.7-.1-.8-.9-1.2-1.5-.7-1.8 1.5-3 3.6-3.4 5.9" } },
        { path: { d: "M12 10.5c3 0 5.5 2.4 5.5 5.3S15 21 12 21s-5.5-2.3-5.5-5.2S9 10.5 12 10.5Z" } },
        { circle: { cx: 12, cy: 16.8, r: 1, fill: "currentColor", stroke: "none" } },
      ],
    });
    expect(engine?.presentation?.color).toBe("hue-pink");
  });

  test("the open's caution says the pinned catalog is missing in the legacy words, the catalog named by the form rather than the sentence", () => {
    // The legacy `connectWarnings()` named the catalog in its sentence; a caution's values are counts only, so the
    // sentence says "the pinned catalog" where the legacy one wrote `Catalog "<name>"`.
    expect(engine?.cautions).toEqual([
      {
        id: "pinned-catalog-missing",
        sentence:
          "The pinned catalog does not exist on this cluster: the connection works, but the schema reads and queries that rely on the pinned catalog will fail.",
      },
    ]);
  });

  test("each migration decline writes the line the legacy function wrote", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    expect(ddl.createTable).toEqual({
      kind: "written",
      primaryKey: { decline: legacyDdl.createTablePrimaryKey.after },
      foreignKey: { decline: legacyDdl.createTableForeignKey.after },
    });
    expect(ddl.createIndex).toEqual({ decline: legacyDdl.createIndex });
    expect(ddl.dropIndex).toEqual({ decline: legacyDdl.dropIndex });
    expect(ddl.addForeignKey).toEqual({ decline: legacyDdl.addForeignKey });
    expect(ddl.dropForeignKey).toEqual({ decline: legacyDdl.dropForeignKey });
    // Studio fills {name} with the column's name as the schema read it, as the legacy function wrote it.
    const modify = ddl.modifyColumn as { decline: string };
    expect([modify.decline.replace("{name}", legacyDdl.modifyColumn.columnName)]).toEqual(legacyDdl.modifyColumn.lines);
    expect([ddl.columnDef, ddl.addColumn, ddl.dropColumn, ddl.dropTable]).toEqual([
      "columnDefStandard",
      "addColumnStandard",
      "dropColumnStandard",
      "dropTableStandard",
    ]);
    expect(ddl.reasons).toEqual(legacyDeclaration.migrationDdl.reasons);
  });

  test("the composite literal forms write ARRAY, MAP and ROW as the legacy writer did", () => {
    // The legacy writer, `trinoValue` in src/lib/db/providers/sql/trino/typed-literals.ts at 543ead32f: `ARRAY[...]`,
    // `MAP(ARRAY[keys], ARRAY[values])` from an object keyed by each key (`MAP()` when empty), and `ROW(...)` by
    // position, each element by its declared type; its scalar forms are the package's own typed literal
    // (src/sql-writing.ts), which Studio asks first for a cell and for each element.
    expect(engine?.sqlWriting?.export.typedLiteral).toBe("trinoLiteral");
    const composite = engine?.sqlWriting?.export.compositeLiterals;
    expect(composite).toEqual({
      array: { declared: "call", name: "array", open: "ARRAY[", close: "]" },
      map: { spelled: "arrays", name: "map", cell: "record", open: "MAP(", close: ")" },
      row: { spelled: "positional", name: "row", open: "ROW(", close: ")" },
      numberType: { source: "^(tinyint|smallint|integer|int|bigint|double)$", flags: "i" },
    });
    if (composite === undefined) throw new Error("The manifest states no composite literal forms.");
    // `TRINO_BARE_NUMBER` of the legacy writer, which it tested against the lower-cased declared type.
    const LEGACY_BARE_NUMBER = /^(tinyint|smallint|integer|int|bigint|double)$/;
    const numberType = new RegExp(composite.numberType.source, composite.numberType.flags);
    // Trino's scalar type names, one or more of each family, as its type grammar spells them; each is also tested in
    // upper case, since the declared type reaches Studio in whatever case the reader wrote.
    const reported = [
      "tinyint",
      "smallint",
      "integer",
      "bigint",
      "real",
      "double",
      "decimal(10,2)",
      "varchar",
      "varchar(255)",
      "char(3)",
      "varbinary",
      "boolean",
      "date",
      "time(3)",
      "timestamp(3)",
      "timestamp(3) with time zone",
      "json",
      "uuid",
      "ipaddress",
    ];
    for (const type of reported) {
      expect([type, numberType.test(type), numberType.test(type.toUpperCase())]).toEqual([
        type,
        LEGACY_BARE_NUMBER.test(type),
        LEGACY_BARE_NUMBER.test(type),
      ]);
    }
  });

  test("the calls offer console execute with readOnly, cancel, the tree, source and edit, the panels and maintenance", () => {
    // No surface sends Trino bound parameters (inline edit and test data are not offered), so execute does not honour
    // `params`; a transaction lives in a session header the record does not carry between statements.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered", edit: "offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "performance", "slowQueries", "activeSessions", "tables", "storage"]);
    // The one kind whose source the record edits, as the legacy capabilities declared it.
    expect(engine?.objects?.objectKinds.filter((kind) => kind.acceptsSourceEdits).map((kind) => kind.id)).toEqual([
      "function",
    ]);
  });

  test("the compatibility names one product, Trino, tested on the image Studio's compose file pins", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "trino",
        product: "Trino",
        versions: { kind: "list", list: ["476"] },
        tested: [{ version: "476" }],
        notes: ["Reached over the client REST protocol, /v1/statement and /v1/query; the JDBC driver is not used."],
      },
    ]);
  });
});

/**
 * The package's manifest, libredb-provider.json: Apache Druid's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it and held to the legacy texts it
 * was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (0ebdf19d0), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/druid.json, byte for byte,
 * `legacy-register-row.json` is Druid's row of packages/grant-register/src/register.json, and
 * `legacy-capabilities.json` is what the legacy `DruidProvider` answered from `getCapabilities()` and `getLabels()`.
 * The package imports nothing of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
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
  test("the manifest validates with the SDK's validator for the one engine druid", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["druid"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
    // The legacy provider reads no environment variable, so the record declares none.
    expect(manifest.runtime.env).toBeUndefined();
  });

  test("the engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: the schema refresh pattern, the
    // page Studio writes, the identifier quoting of the statements Studio writes (the legacy generator quote, which
    // was the only member of its generator forms that was not Studio's default), the object model, the grants and the
    // presentation.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/sqlGenerators",
      "/sqlStatements (added)",
      "/sqlText/paging (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
    ]);
    // The generator forms the legacy declaration named were Studio's defaults but the quote, which sqlStatements states.
    expect(legacyDeclaration.sqlGenerators).toEqual({
      quote: "generatorQuote",
      table: null,
      select: null,
      selectList: null,
      countExpression: "COUNT(*)",
    });
    expect(engine?.sqlGenerators).toBeNull();
    // No statement run_read_query names: the legacy row of src/lib/sql/read-query-forms.ts was null for druid.
    expect(engine?.sqlText?.readQueryForms).toBeUndefined();
    expect(engine?.cautions).toBeUndefined();
  });

  test("the grants equal the legacy register row, with its three reasons byte for byte", () => {
    expect(legacyRow.engine).toBe("druid");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants?.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false } as never);
    expect(engine?.grants?.reasons).toEqual(legacyRow.reasons as never);
    expect(Object.keys(legacyRow.reasons).sort()).toEqual(["agentExecution", "statementRead", "writeReach"]);
  });

  test("the capability answers the legacy provider gave are stated as data: the object model, the labels, the refresh pattern, the quoting, the paging and the port", () => {
    const legacy = legacyCapabilities.capabilities;
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    // The members the legacy capabilities left out, each the default an absent member read as.
    expect({
      containerNameSpelling: objects.containerNameSpelling,
      rowActions: objects.rowActions,
      containersNameKinds: objects.containersNameKinds,
      tablesNeedContainer: objects.tablesNeedContainer,
      tablesAreDerivedGroupings: objects.tablesAreDerivedGroupings,
      agentWalkScope: objects.agentWalkScope,
      schemaDiffScope: objects.schemaDiffScope,
      maskedNameKinds: objects.maskedNameKinds,
    }).toEqual({
      containerNameSpelling: null,
      rowActions: [],
      containersNameKinds: false,
      tablesNeedContainer: false,
      tablesAreDerivedGroupings: false,
      agentWalkScope: null,
      schemaDiffScope: null,
      maskedNameKinds: [],
    });
    // Each legacy kind with the defaults its optional members read as.
    expect(objects.objectKinds).toEqual(
      legacy.objectKinds.map((kind) => ({
        id: kind.id,
        role: kind.role,
        label: kind.label,
        labelPlural: kind.labelPlural,
        hasSource: false,
        sourceLanguage: null,
        hasColumns: kind.hasColumns,
        acceptsSourceEdits: false,
        childKinds: [],
        attachedTo: null,
        acceptsRowWrites: false,
        enumeratedBy: null,
        countIsListing: false,
        machineNames: null,
        group: null,
      })) as never,
    );
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual(["datasource", "lookup", "system_table"]);

    expect(engine?.presentation?.labels).toEqual(legacyCapabilities.labels as never);
    expect(engine?.presentation?.labels?.entityName).toBe("Datasource");
    expect(engine?.presentation?.labels?.entityNamePlural).toBe("Datasources");
    // The one path of the legacy `DruidIcon` (src/components/icons/db-icons.tsx at 0ebdf19d0) and its colour
    // (`text-hue-teal` in src/lib/db-ui-config.ts at 0ebdf19d0).
    expect(engine?.presentation?.icon).toEqual({
      shapes: [
        {
          path: {
            d: "M12 3L14.65 8.36L20.56 9.22L16.28 13.39L17.29 19.28L12 16.5L6.71 19.28L7.72 13.39L3.44 9.22L9.35 8.36Z",
          },
        },
      ],
    });
    expect(engine?.presentation?.color).toBe("hue-teal");

    expect(engine?.editor.schemaRefresh).toEqual({ source: legacy.schemaRefreshPattern, flags: "i" });
    // The legacy generator quote, `DRUID_GENERATOR_QUOTE` (src/lib/db/providers/sql/druid/generators.ts at
    // 0ebdf19d0), double-quoted every name with `"` doubled inside: Studio's double-always.
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "double-always",
      terminator: "semicolon",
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
    // The legacy `prepareQuery` left a statement that ends in an OFFSET with no LIMIT as written, since Druid refuses
    // `OFFSET n LIMIT m`, its OFFSET with or without ROWS; a statement with its own LIMIT is one the limiter leaves
    // alone in either reading. Studio's tests/unit/db/package-parity/druid-paging.test.ts holds the page Studio writes
    // to the legacy prepare's titles.
    expect(legacy.supportsResultPagination).toBe(true);
    expect(engine?.sqlText?.paging).toEqual({
      clause: "limit-offset",
      unpagedEndings: [{ source: "\\bOFFSET\\s+\\d+(?:\\s+ROWS?)?\\s*$", flags: "i" }],
    });
    const [ending] = engine?.sqlText?.paging?.unpagedEndings ?? [];
    if (ending === undefined) throw new Error("The manifest states no unpaged ending.");
    const unpaged = new RegExp(ending.source, ending.flags);
    expect(unpaged.test("SELECT id FROM libredb_demo OFFSET 2")).toBe(true);
    expect(unpaged.test("SELECT id FROM libredb_demo offset 2")).toBe(true);
    // An OFFSET spelled with ROW or ROWS, which Druid's grammar reads as the same clause, is left as written too.
    expect(unpaged.test("SELECT id FROM libredb_demo OFFSET 2 ROWS")).toBe(true);
    expect(unpaged.test("SELECT id FROM libredb_demo offset 1 row")).toBe(true);
    expect(unpaged.test("SELECT id FROM libredb_demo")).toBe(false);
    expect(unpaged.test("SELECT id FROM libredb_demo LIMIT 3")).toBe(false);

    expect(engine?.connection.defaults).toEqual({ port: legacy.defaultPort });
    expect(engine?.editor.explainFormat).toBe(legacy.explainFormat);
    expect(engine?.connection.connectionString.accepted).toBe(legacy.supportsConnectionString);
    expect(engine?.facets.maintenance).toEqual(legacy.maintenanceOperations as never);
  });

  test("the calls offer console execute with params and readOnly, the tree and the panels, and no cancel, source, maintenance or key scan", () => {
    // The legacy `query(sql, params)` sends positional parameters, and agent mode's read-only execute; the legacy
    // console had no cancel, no kind has a source, and no maintenance operation has a Druid analogue reachable from SQL.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "activeSessions", "tables", "storage"]);
    expect(engine?.facets.maintenance).toEqual([]);
    expect(legacyCapabilities.capabilities.supportsMaintenance).toBe(false);
  });

  test("the compatibility names one product, Apache Druid, tested on the image Studio's compose file pins", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "druid",
        product: "Apache Druid",
        versions: { kind: "list", list: ["37.0.0"] },
        tested: [{ version: "37.0.0" }],
        notes: ["Reached over the SQL endpoint /druid/v2/sql of the Router or the Broker; Avatica JDBC is not used."],
      },
    ]);
  });
});

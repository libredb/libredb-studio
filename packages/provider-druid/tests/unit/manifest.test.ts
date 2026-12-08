/**
 * The package's manifest, libredb-provider.json: Apache Druid's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it, the members a test below names
 * held to the legacy texts it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (0ebdf19d0), as
 * Studio held them: `legacy-register-row.json` is Druid's row of packages/grant-register/src/register.json, and
 * `legacy-capabilities.json` is what the legacy `DruidProvider` answered from `getCapabilities()` and `getLabels()`.
 * The package imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it from
 * those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  type EngineGrant,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { planStatement, renderPlan } from "../../src/plan";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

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

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // Druid's EXPLAIN never runs what it explains, so the plan is asked beside a run; no plan reading is stated, so an
    // agent run reads Druid's plan as unverified.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.druid?.planStatement).toBe(planStatement);
    expect(record.functions?.druid?.renderPlan).toBe(renderPlan);
  });

  test("the engine names no SQL generator functions, no run_read_query forms and no caution", () => {
    // The generator forms the legacy declaration named were Studio's defaults but the quote, which sqlStatements states.
    // No statement run_read_query names: the legacy row of src/lib/sql/read-query-forms.ts was null for druid.
    expect(engine?.sqlText?.readQueryForms).toBeUndefined();
    expect(engine?.cautions).toBeUndefined();
  });

  test("the grants equal the legacy register row, with its three reasons byte for byte", () => {
    expect(legacyRow.engine).toBe("druid");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
    } as never);
    expect(engine?.grants?.reasons).toEqual(legacyRow.reasons as never);
    expect(Object.keys(legacyRow.reasons).sort()).toEqual(["agentExecution", "statementRead", "writeReach"]);
  });

  test("the capability answers the legacy provider gave are stated as data: the object model, the labels, the refresh pattern, the quoting, the paging and the port", () => {
    const legacy = legacyCapabilities.capabilities;
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    // The members the legacy capabilities left out, each the default an absent member read as.
    expect({
      containerNameSpelling: objects.containerNameSpelling,
      containersNameKinds: objects.containersNameKinds,
      tablesAreDerivedGroupings: objects.tablesAreDerivedGroupings,
      agentWalkScope: objects.agentWalkScope,
      schemaDiffScope: objects.schemaDiffScope,
      maskedNameKinds: objects.maskedNameKinds,
    }).toEqual({
      containerNameSpelling: null,
      containersNameKinds: false,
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
    // The legacy provider read no connection string, and the manifest leaves the acceptance out, its one spelling of
    // none (#3253).
    expect(legacy.supportsConnectionString).toBe(false);
    expect(engine?.connection).not.toHaveProperty(["connectionString", "accepted"]);
    // The legacy provider offered no maintenance operation, and the manifest leaves the list out, an engine's one
    // spelling of none (#3252).
    expect(legacy.maintenanceOperations).toEqual([]);
    expect(engine?.facets).not.toHaveProperty("maintenance");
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
    expect(engine?.facets).not.toHaveProperty("maintenance");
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

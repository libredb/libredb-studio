/**
 * The package's manifest, libredb-provider.json: Couchbase's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it, the members a test below names
 * held to the legacy declaration and register row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (99045ca7a), as
 * Studio held them: `legacy-declaration-couchbase.json` is src/lib/db/engine-declarations/couchbase.json, and
 * `legacy-register-row.json` is Couchbase's row of packages/grant-register/src/register.json. The object model, the
 * schema refresh pattern and the labels are the legacy provider's `getCapabilities()` and `getLabels()` at that tree,
 * and the icon and colour Studio's `CouchbaseIcon` (src/components/icons/db-icons.tsx) and `DB_UI_CONFIG` row
 * (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so a test below that holds a member to its
 * legacy text reads it from those copies or literals.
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
import legacyDeclaration from "../fixtures/legacy-declaration-couchbase.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The legacy overlay's planning rules (SQLPP_PLANNING_RULES in src/lib/agent/languages/sql/engines/couchbase.ts at 99045ca7a), as written there. */
const PLANNING_RULES = [
  "Name a collection as scope.collection with each part in backticks (`_default`.`_default` for the bucket's default collection): the query context is the connection's bucket, and a bare name reads as a collection of the _default scope.",
  "Documents are JSON: reach a nested field with a dot (d.address.city) and an array element with brackets, and alias the collection (FROM `s`.`c` AS d) so META(d).id names the document key.",
];

describe("the manifest", () => {
  test("the manifest validates against the provider SDK's schema for the one engine couchbase", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["couchbase"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // Couchbase's EXPLAIN never runs what it explains, so the plan is asked beside a run; no plan reading is stated, so
    // an agent run reads Couchbase's plan as unverified.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.couchbase?.planStatement).toBe(planStatement);
    expect(record.functions?.couchbase?.renderPlan).toBe(renderPlan);
  });

  test("the SQL generator forms are not stated, and every name Studio writes is quoted in backticks", () => {
    // The legacy generator functions quoted every name in backticks, a backtick doubled; the package states that
    // quoting as data, and its tree click and Generate Query are its own request functions (requests.test holds them
    // to the legacy forms).
    expect(legacyDeclaration.sqlGenerators.quote).toBe("generatorQuote");
    expect(Object.hasOwn(engine ?? {}, "sqlGenerators")).toBe(false);
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "backtick-always",
      terminator: "semicolon",
      previewTimeWindow: null,
      // The legacy provider answered no TOP bound, so Generate Query wrote the shared LIMIT.
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: { table: "couchbaseTable", select: "couchbaseSelect" },
    });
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

  test("Couchbase states its two planning rules and asks for no relations block", () => {
    // The legacy overlay's grounding derivation (groundingOverride) added these rules and set relations false
    // (src/lib/agent/languages/sql/engines/couchbase.ts at 99045ca7a, SQLPP_PLANNING_RULES); the package states the same as data, byte for byte, and no derivation.
    expect(Object.hasOwn(engine?.agent?.overlay ?? {}, "grounding")).toBe(false);
    expect(engine?.agent?.overlay?.planning).toEqual({ relations: false, rules: PLANNING_RULES });
    expect(PLANNING_RULES).toHaveLength(2);
  });

  test("a pasted URL is read by its scheme: couchbase:// on 8091 without TLS and couchbases:// on 18091 with it", () => {
    expect(engine?.connection.connectionString?.paste).toEqual({
      formats: ["couchbase://", "couchbases://"],
      urlForm: {
        schemes: [
          { scheme: "couchbase", defaultPort: 8091, tls: "disable" },
          { scheme: "couchbases", defaultPort: 18091, tls: "require" },
        ],
        user: true,
        database: true,
      },
    });
    expect(engine?.connection.defaults).toEqual({ port: 8091 });
  });

  test("Studio pages with LIMIT and OFFSET, run_read_query names a SELECT, and the refresh pattern is the legacy one", () => {
    // The legacy `prepareQuery` paged through the shared limiter with LIMIT n OFFSET m, and the read query forms row
    // of src/lib/sql/read-query-forms.ts at 99045ca7a named "a SELECT (a WITH is fine)".
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset" });
    expect(engine?.sqlText?.readQueryForms).toEqual({ statements: "a SELECT (a WITH is fine)" });
    expect(engine?.editor.schemaRefresh).toEqual({
      source: "\\b(CREATE|DROP|ALTER)\\s+(COLLECTION|SCOPE|INDEX)\\b",
      flags: "i",
    });
    expect(engine?.editor.explainFormat).toBe("couchbase-json");
  });

  test("the object model states the bucket and scope levels, the three kinds, and that the engine declares no foreign keys", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([
      { id: "catalog", label: "Bucket", labelPlural: "Buckets" },
      { id: "schema", label: "Scope", labelPlural: "Scopes" },
    ]);
    expect(objects.containerPathShapes).toBe("prefixes");
    expect(
      objects.objectKinds.map((kind) => [kind.id, kind.role, kind.hasSource, kind.hasColumns, kind.attachedTo]),
    ).toEqual([
      ["collection", "relation", false, true, null],
      ["function", "routine", true, false, null],
      ["index", "config", false, false, "collection"],
    ]);
    expect(objects.declaresForeignKeys).toBe(false);
  });

  test("the grants equal the legacy register row but the statementRead reason, which names the package's module", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
    } as never);
    const reasons = engine?.grants?.reasons as Record<string, string> | undefined;
    expect(reasons?.agentExecution).toBe(legacyRow.reasons.agentExecution);
    expect(reasons?.sshTunnel).toBe(legacyRow.reasons.sshTunnel);
    expect(reasons?.statementRead).toBe(
      legacyRow.reasons.statementRead.replace(
        "docs/providers/couchbase.md section 15",
        "packages/provider-couchbase/src/agent-boundary.ts",
      ),
    );
    expect(reasons?.statementRead).not.toBe(legacyRow.reasons.statementRead);
    expect(Object.keys(reasons ?? {}).sort()).toEqual(Object.keys(legacyRow.reasons).sort());
  });

  test("the presentation states the legacy labels, the bucket icon and the orange identity colour", () => {
    expect(engine?.presentation).toEqual({
      labels: {
        entityName: "Collection",
        entityNamePlural: "Collections",
        rowName: "document",
        rowNamePlural: "documents",
        selectAction: "Select Documents",
        generateAction: "Generate Query",
        analyzeAction: "Update Statistics",
        vacuumAction: "Compact",
        searchPlaceholder: "Search collections or fields...",
        analyzeGlobalLabel: "Update Statistics",
        analyzeGlobalTitle: "Update Statistics",
        analyzeGlobalDesc:
          "Runs UPDATE STATISTICS on a collection so the cost-based optimizer plans against current distributions. Enterprise Edition only.",
        vacuumGlobalLabel: "Compact",
        vacuumGlobalTitle: "Compact Storage",
        vacuumGlobalDesc: "Couchbase compacts its data files automatically; there is no manual equivalent to run here.",
        reindexGlobalLabel: "Build Indexes",
        reindexGlobalTitle: "Build Deferred GSI Indexes",
        reindexGlobalDesc:
          "Runs BUILD INDEX for the deferred global secondary indexes of one collection; it needs a collection, so run it from the collection rather than here.",
        slowQueriesEmptyState:
          "Query stats come from system:completed_requests, which keeps only requests over the query service's threshold.",
      },
      // `CouchbaseIcon`'s four paths in element order: the bucket's rim, its body and two dividers.
      icon: {
        shapes: [
          { path: { d: "M4 7l1.5-3h13L20 7" } },
          { path: { d: "M4 7h16l-1.5 12a2 2 0 01-2 1.8H7.5a2 2 0 01-2-1.8L4 7z" } },
          { path: { d: "M7.5 11h9" } },
          { path: { d: "M7.5 15h9" } },
        ],
      },
      // The legacy row's class, `text-hue-orange`, less its `text-` prefix.
      color: "hue-orange",
    });
  });

  test("the calls offer console execute with readOnly, the tree, the source, maintenance runs and the panels, and no cancel, end of a scope, transaction, key scan, preview or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    expect(engine?.facets.maintenance).toEqual(["analyze", "reindex", "kill"]);
  });

  test("the compatibility names one product, Couchbase, tested on the image Studio's compose file pins", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "couchbase",
        product: "Couchbase",
        versions: { kind: "list", list: ["8.0.2"] },
        tested: [{ version: "8.0.2" }],
        notes: [
          "Reached over the cluster management REST API (port 8091, 18091 for TLS) and the query service it advertises; the binary key-value protocol is not used.",
        ],
      },
    ]);
  });
});

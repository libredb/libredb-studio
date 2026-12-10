/**
 * The package's manifest, libredb-provider.json: BigQuery's declaration, its object model, its grants, the environment
 * it reads and the calls its record serves, read as the SDK's validator reads it, the members a test below names held
 * to the legacy declaration, register row and migration golden it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (99045ca7a), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/bigquery.json byte for byte,
 * `legacy-register-row.json` is BigQuery's row of packages/grant-register/src/register.json, and
 * `legacy-migration-golden.txt` is tests/unit/db/migration-ddl/golden/bigquery.txt, the migration Studio wrote through
 * the legacy provider's own DDL functions. The capability answers the legacy `BigQueryProvider` gave from
 * `getCapabilities()` (src/lib/db/providers/sql/bigquery/index.ts at 99045ca7a) are written out in the tests that hold
 * them. The package imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it
 * from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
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
import { renderPlan } from "../../src/plan";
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

/** The lines of the migration Studio wrote through the legacy provider's DDL functions. */
const GOLDEN_LINES = readFileSync(path.join(import.meta.dir, "../fixtures/legacy-migration-golden.txt"), "utf8").split(
  "\n",
);

describe("the manifest", () => {
  test("the manifest declares location as its own connection field, with the class and roles core gave it", () => {
    // The base's roles (#3309): stored public, framed in the provider cache key and the agent identity, never in the
    // server fingerprint, not resolved, and drawn as an unchecked monospace box whose save trims the text.
    expect(engine?.connection.fields).toContain("location");
    expect(engine?.connection.declaredFields).toEqual([
      {
        name: "location",
        class: "public",
        cacheKey: true,
        fingerprint: false,
        agentIdentity: true,
        dialog: { control: { kind: "text", typing: "unchecked", monospace: true }, save: "trimmed", icon: "globe" },
      },
    ]);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.connectionFieldClasses).toEqual([
      { field: "location", class: "public" },
    ]);
  });

  test("the manifest validates with the SDK's validator for the one engine bigquery", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["bigquery"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the grants equal the legacy register row, with its one reason byte for byte, and grant the metadata endpoint the manifest declares", () => {
    // The register gained metadataEndpoint after the move. The package declares the metadata server the legacy
    // provider's metadata lane dialled with the link-local refusal off, behind the same opt-in, and its row grants it.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    // The location's class and its reason came with its declaration (#3309).
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: true,
      connectionFieldClasses: [{ field: "location", class: "public" }],
    } as never);
    const {
      metadataEndpoint: why,
      connectionFieldClasses: classWhy,
      ...reasons
    } = (engine?.grants?.reasons ?? {}) as Record<string, string>;
    expect(reasons).toEqual(legacyRow.reasons);
    expect(classWhy).toContain("stored public before BigQuery declared it for itself");
    expect(why).toContain("BIGQUERY_SERVER_CREDENTIALS=true");
    expect(manifest.runtime.metadataEndpoint).toEqual({
      optInEnv: "BIGQUERY_SERVER_CREDENTIALS",
      hostEnv: "GCE_METADATA_HOST",
      defaultHost: "metadata.google.internal",
    });
  });

  test("the migration writes BigQuery's declines, in the legacy golden's words", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    const declined = {
      primaryKey:
        "-- BigQuery: Cannot declare a primary key. BigQuery accepts a primary key only as PRIMARY KEY (...) NOT ENFORCED.",
      index:
        "-- BigQuery: Cannot generate index DDL. BigQuery has search and vector indexes only; write the index change by hand.",
      addForeignKey: "-- BigQuery: Cannot add a foreign key. The engine has no foreign-key constraint.",
      dropForeignKey: "-- BigQuery: Cannot drop a foreign key. The engine has no foreign-key constraint.",
      modifyColumn:
        '-- BigQuery: Cannot alter column "{name}". BigQuery widens a column with ALTER COLUMN ... SET DATA TYPE only along its coercion rules, and nothing else; write the change by hand.',
    };
    // The legacy reasons list has no member in a manifest, since nothing read it (#3252).
    const legacyMigrationDdl: Record<string, unknown> = { ...legacyDeclaration.migrationDdl };
    delete legacyMigrationDdl.reasons;
    expect(ddl).toEqual({
      ...legacyMigrationDdl,
      createTable: {
        kind: "written",
        primaryKey: { decline: declined.primaryKey },
        foreignKey: { decline: declined.addForeignKey },
      },
      createIndex: { decline: declined.index },
      dropIndex: { decline: declined.index },
      addForeignKey: { decline: declined.addForeignKey },
      dropForeignKey: { decline: declined.dropForeignKey },
      modifyColumn: { decline: declined.modifyColumn },
    } as never);
    // Each decline is a whole line of the legacy golden, the column's name filled where the line names it.
    for (const line of [
      declined.primaryKey,
      declined.index,
      declined.addForeignKey,
      declined.dropForeignKey,
      declined.modifyColumn.replace("{name}", "status"),
    ]) {
      expect([line, GOLDEN_LINES.includes(line)]).toEqual([line, true]);
    }
  });

  test("the capability answers the legacy provider gave are stated as data: the page, the refresh pattern, the quoting, the container need and no foreign keys", () => {
    // `getCapabilities()` of the legacy provider: `supportsResultPagination` with the LIMIT and OFFSET of Studio's
    // former SQL base provider and no ending it leaves unpaged, `schemaRefreshPattern` "\\b(CREATE|DROP|ALTER)\\b" (Studio tests it with the flag i),
    // `identifierQuoting` "backtick" and no `statementTerminator` (so ;) or `previewTimeWindow`, `tablesNeedContainer`,
    // `declaresForeignKeys` false, and neither inline row edit, test data nor a Create Table form.
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset" });
    expect(engine?.editor.schemaRefresh).toEqual({ source: "\\b(CREATE|DROP|ALTER)\\b", flags: "i" });
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "backtick",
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
    // An engine that offers no Create Table form, no inline row edit and no test data leaves its forms out (#3252).
    expect(writingFacts().forms).toBeUndefined();
    expect(engine?.editor.explainFormat).toBe("bigquery-dryrun");
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([{ id: "schema", label: "Dataset", labelPlural: "Datasets" }]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.tablesNeedContainer).toBe(true);
    expect(objects.declaresForeignKeys).toBe(false);
    expect(
      objects.objectKinds.map((kind) => [kind.id, kind.role, kind.label, kind.labelPlural, kind.hasColumns]),
    ).toEqual([
      ["table", "relation", "Table", "Tables", true],
      ["view", "relation", "View", "Views", true],
      ["materialized_view", "relation", "Materialized View", "Materialized Views", true],
    ]);
    expect(objects.objectKinds.some((kind) => kind.hasSource || kind.acceptsRowWrites)).toBe(false);
  });

  test("the connect budget covers the dataset list and the probe job at the default statement timeout, plus 10 s", () => {
    // The open lists the datasets and then runs a probe job, each cut at the statement timeout plus the provider's
    // `CLIENT_GRACE_MS`, 5 s (src/lib/db/providers/sql/bigquery/index.ts at 99045ca7a), at Studio's default statement
    // timeout, 60 s (`DEFAULT_QUERY_TIMEOUT` in src/lib/db/types.ts), and 10 s for its own answer to arrive after them.
    const defaultStatementTimeoutMs = 60_000;
    const clientGraceMs = 5_000;
    expect(engine?.connection.connectBudgetMs).toBe(2 * (defaultStatementTimeoutMs + clientGraceMs) + 10_000);
  });

  test("the calls offer console execute honouring plan alone, the tree and the panels, and no cancel, source, maintenance, key scan or edit", () => {
    // Execute honours plan alone, its dry run: the legacy provider refused bound parameters, Studio pages by the SQL it
    // writes, and BigQuery states no statement language, so no read-only statement session is opened for it. A cancel
    // is not offered as a call; an abort of the call's signal still cancels the job.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["plan"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "performance", "slowQueries", "activeSessions", "tables", "storage"]);
    expect(engine?.facets).not.toHaveProperty("maintenance");
  });

  test("the manifest names the plan renderer, and the record's table serves it", () => {
    // No plan reading is stated, so an agent run reads BigQuery's plan as unverified; no statement function is named,
    // since BigQuery has no EXPLAIN statement.
    expect(engine?.editor.explainFormat).toBe("bigquery-dryrun");
    expect(engine?.editor.plan?.render).toBe("renderPlan");
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.bigquery?.renderPlan).toBe(renderPlan);
  });

  test("the plan is asked by request, beside every run and while a person types, and the execute honours plan", () => {
    // A plan with no statement function is asked by request: Studio sends the editor's statement with the execute
    // request field plan, which the package sends as a dry-run job (src/provider.ts). A dry run is free, so the plan is
    // asked beside every run and while the statement is typed, for the editor's live estimate.
    expect(engine?.editor.plan).toEqual({ render: "renderPlan", background: true, liveEstimate: true });
    expect(engine?.editor.plan).not.toHaveProperty("statement");
    expect(manifest.calls.console.execute.honours).toContain("plan");
  });

  test("the execute honours no bound params, so none rides a plan request", () => {
    expect(manifest.calls.console.execute.honours).toEqual(["plan"]);
    expect(manifest.calls.console.execute.honours).not.toContain("params");
  });

  test("the environment it reads is the six variables of the credential chain and the emulator, each with its purpose", () => {
    const env = manifest.runtime.env ?? [];
    expect(env.map((variable) => variable.name)).toEqual([
      "BIGQUERY_SERVER_CREDENTIALS",
      "BIGQUERY_EMULATOR_HOST",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GCE_METADATA_HOST",
      "HOME",
      "APPDATA",
    ]);
    for (const variable of env) expect([variable.name, variable.purpose.length > 0]).toEqual([variable.name, true]);
  });

  test("the credential file variable is the one declared as a path, so Studio hands the package an absolute one", () => {
    expect(
      (manifest.runtime.env ?? []).filter((variable) => variable.path === true).map((variable) => variable.name),
    ).toEqual(["GOOGLE_APPLICATION_CREDENTIALS"]);
  });

  test("the presentation draws the legacy picker's mark in cyan, and the compatibility names the service measured on 2026-10-13", () => {
    // `BigQueryIcon` in src/components/icons/db-icons.tsx and the `text-hue-cyan-alt` of its row in
    // src/lib/db-ui-config.ts at 99045ca7a; the legacy provider overrode no label.
    expect(engine?.presentation).toEqual({
      icon: {
        shapes: [
          { circle: { cx: 10.5, cy: 10.5, r: 6.5 } },
          { path: { d: "m15.5 15.5 5 5" } },
          { path: { d: "M8 12.5v-1.5" } },
          { path: { d: "M10.5 12.5v-4" } },
          { path: { d: "M13 12.5v-2.5" } },
        ],
      },
      color: "hue-cyan-alt",
    });
    expect(manifest.compatibility).toEqual([
      expect.objectContaining({
        engine: "bigquery",
        product: "BigQuery",
        versions: { kind: "service", measured: "2026-10-13" },
      }),
    ]);
  });
});

/**
 * The package's manifest, libredb-provider.json: BigQuery's declaration, its object model, its grants, the environment
 * it reads and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration,
 * register row and migration golden it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (99045ca7a), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/bigquery.json byte for byte,
 * `legacy-register-row.json` is BigQuery's row of packages/grant-register/src/register.json, and
 * `legacy-migration-golden.txt` is tests/unit/db/migration-ddl/golden/bigquery.txt, the migration Studio wrote through
 * the legacy provider's own DDL functions. The capability answers the legacy `BigQueryProvider` gave from
 * `getCapabilities()` (src/lib/db/providers/sql/bigquery/index.ts at 99045ca7a) are written out in the tests that hold
 * them. The package imports nothing of Studio's core, so the move's every difference is stated here against those
 * copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The lines of the migration Studio wrote through the legacy provider's DDL functions. */
const GOLDEN_LINES = readFileSync(path.join(import.meta.dir, "../fixtures/legacy-migration-golden.txt"), "utf8").split(
  "\n",
);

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
  test("the manifest validates with the SDK's validator for the one engine bigquery", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["bigquery"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a member the legacy provider stated in code or in the register, now data: the schema refresh
    // pattern, the page and the statement facts of `getCapabilities()`, the writing forms it did not offer, BigQuery's
    // seven declines in place of its own migration DDL functions (src/lib/db/providers/sql/bigquery/migration-ddl.ts
    // at 99045ca7a), the object model, the grants of its register row and the presentation of Studio's picker.
    expect(differences(legacyDeclaration, engine)).toEqual([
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
      "/sqlWriting/forms (added)",
    ]);
  });

  test("the grants equal the legacy register row, with its one reason byte for byte, and grant the metadata endpoint the manifest declares", () => {
    // The register gained metadataEndpoint after the move. The package declares the metadata server the legacy
    // provider's metadata lane dialled with the link-local refusal off, behind the same opt-in, and its row grants it.
    expect(engine?.grants?.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: true } as never);
    const { metadataEndpoint: why, ...reasons } = (engine?.grants?.reasons ?? {}) as Record<string, string>;
    expect(reasons).toEqual(legacyRow.reasons);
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
    expect(ddl).toEqual({
      ...legacyDeclaration.migrationDdl,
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
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine?.editor.schemaRefresh).toEqual({ source: "\\b(CREATE|DROP|ALTER)\\b", flags: "i" });
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "backtick",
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
    expect(engine?.sqlWriting?.forms).toEqual({
      createTable: null,
      inlineRowEdit: "not-offered",
      testData: "not-offered",
    });
    expect(engine?.editor.explainFormat).toBe("bigquery-dryrun");
    const objects = engine?.objects;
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
    expect(engine?.facets.maintenance).toEqual([]);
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

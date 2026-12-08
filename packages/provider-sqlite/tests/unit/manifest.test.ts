/**
 * The package's manifest, libredb-provider.json: SQLite's declaration, its object model, its grants, its declared
 * environment and the calls its record serves, read as the SDK's validator reads it, the members a test below names
 * held to the legacy declaration and register row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (f4b581dfe), as
 * Studio held them, and both are unchanged at 05e149a1a: `legacy-declaration.json` is
 * src/lib/db/engine-declarations/sqlite.json, and `legacy-register-row.json` is SQLite's row of
 * packages/grant-register/src/register.json. The package imports nothing of Studio's core, so a test below that holds a
 * member to its legacy text reads it from those copies.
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
import { planStatement, renderPlan, summarisePlan } from "../../src/plan";
import { WORKER_ENV_NAMES } from "../../src/worker";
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

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine sqlite", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["sqlite"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the grounding capture is the legacy declaration's", () => {
    // Its builder is served in the record's function table (./overlay.test.ts).
    expect(engine?.agent?.overlay?.dialect?.catalogCapture).toEqual(
      legacyDeclaration.agent.overlay.dialect.catalogCapture as never,
    );
  });

  test("the migration writes SQLite's three declines, the shared column drop and the key inside CREATE TABLE", () => {
    // The legacy golden's lines (tests/unit/db/migration-ddl/golden/sqlite.txt at f4b581dfe), each fill named.
    expect(engine?.migrationDdl).toMatchObject({
      createTable: {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: "createTableForeignKeyInside",
      },
      addForeignKey: {
        decline:
          "-- SQLite: Cannot add a foreign key on {column}. A foreign key is declarable only as a CREATE TABLE constraint; recreate the table and copy the rows.",
      },
      dropForeignKey: { decline: "-- SQLite: Cannot drop foreign key directly. Requires table recreation." },
      dropColumn: "dropColumnStandard",
      modifyColumn: { decline: '-- SQLite: Cannot alter column "{name}" type directly. Requires table recreation.' },
    });
  });

  test("the capability answers the legacy provider gave are stated as data: the page, the refresh pattern, Create Table, inline edit and test data", () => {
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset" });
    // The SQL base's pattern, which SQLite's provider did not override.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(writingFacts().forms).toEqual({
      createTable: {
        autoIncrement: { clause: "INTEGER PRIMARY KEY AUTOINCREMENT", sequence: false },
        columnConstraints: true,
        keyType: "INTEGER",
        types: ["TEXT", "INTEGER", "REAL", "BLOB", "NUMERIC"],
      },
      inlineRowEdit: "offered",
      testData: "offered",
    });
    expect(engine?.editor.explainFormat).toBe("sqlite-queryplan");
    // Its dialog fills in nothing, so the manifest leaves the defaults out (#3253).
    expect(engine?.connection).not.toHaveProperty("defaults");
  });

  test("the manifest names the three plan functions, and the record's table serves each", () => {
    // The plan is asked beside a run, since EXPLAIN QUERY PLAN never executes, and the agent's reading is uncosted.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toEqual({ summarise: "summarisePlan" });
    expect(record.functions?.sqlite?.planStatement).toBe(planStatement);
    expect(record.functions?.sqlite?.renderPlan).toBe(renderPlan);
    expect(record.functions?.sqlite?.summarisePlan).toBe(summarisePlan);
  });

  test("run_read_query names the statements the legacy row named, beside the limit-offset paging Studio writes", () => {
    // READ_QUERY_FORMS' sqlite row in src/lib/sql/read-query-forms.ts at f4b581dfe.
    expect(engine?.sqlText?.readQueryForms).toEqual({ statements: "a SELECT (a WITH is fine), VALUES, or EXPLAIN" });
  });

  test("the object model states zero container levels and the four kinds, and that the engine declares foreign keys", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.objectKinds.map((kind) => [kind.id, kind.role, kind.attachedTo, kind.acceptsRowWrites])).toEqual([
      ["table", "relation", null, true],
      ["view", "relation", null, false],
      ["index", "config", null, false],
      ["trigger", "attached", "table", false],
    ]);
    expect(objects.objectKinds.every((kind) => kind.hasSource && kind.sourceLanguage === "sql")).toBe(true);
    expect(objects.declaresForeignKeys).toBe(true);
  });

  test("the grants equal the legacy register row, with the reasons byte for byte but the two the move made false", () => {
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
    expect(Object.keys(reasons ?? {}).sort()).toEqual(Object.keys(legacyRow.reasons).sort());
    const unchanged = Object.keys(legacyRow.reasons).filter(
      (key) => key !== "opensLocalFile" && key !== "deniedFileAccessRefusal",
    );
    for (const key of unchanged) {
      expect(reasons?.[key]).toBe(legacyRow.reasons[key as keyof typeof legacyRow.reasons]);
    }
    // The package runs node:sqlite alone, and it opens no denied handle: Studio's open check refuses one first.
    expect(reasons?.opensLocalFile).toBe("A database file opened through `node:sqlite` in Studio's own process.");
    expect(reasons?.deniedFileAccessRefusal).toBe(
      "Studio's open check refuses a denied handle before the provider is built, so the package opens nothing for it.",
    );
  });

  test("the calls offer console execute with params and readOnly, cancel and the end of a scope, the tree, the source, maintenance runs and the panels, and no transaction, key scan, preview or pool statistics", () => {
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
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "tables", "indexes", "storage"]);
    expect(engine?.facets.maintenance).toEqual(["vacuum", "analyze", "reindex", "check"]);
  });

  test("the sample is the one Studio's sample table stated: its name, its copy's file name, and the package's own asset with the pinned digest and size", () => {
    // SQLite's row of SAMPLES in src/lib/seed/samples.ts at 7852e6c63; the seed id, the two variables and the roles
    // follow from the engine id and the grants, so the member states none of them. ./sample-asset.test.ts holds the
    // asset's bytes to the digest and size.
    expect(engine?.sample).toEqual({
      name: "Sample (Employees)",
      fileName: "sample-employees.db",
      asset: "sample/employee.db",
      sha256: "e640f759c20119081cbe7493f4bb2f812f965970aacc636fdfd4e8f8b5142acb",
      bytes: 815104,
    });
  });

  test("the declared environment is the two worker variables and exactly the names the child is handed", () => {
    // LIBREDB_SQLITE_DRIVER is not declared: the package runs node:sqlite alone, so nothing reads it.
    expect(manifest.runtime.env?.map((declaration) => declaration.name)).toEqual([
      "LIBREDB_SQLITE_WORKER",
      "LIBREDB_SQLITE_WORKER_TIMEOUT_MS",
      ...WORKER_ENV_NAMES.map(([declared]) => declared),
    ]);
  });

  test("the compatibility names one product, SQLite, tested on the library node:sqlite carries", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "sqlite",
        product: "SQLite",
        versions: { kind: "list", list: ["3.53.4"] },
        tested: [{ version: "3.53.4" }],
        notes: [
          "The SQLite library is the one node:sqlite carries in the runtime that serves Studio: 3.53.4 in Node v24.22.1 and in Bun 1.4.4.",
        ],
      },
    ]);
  });
});

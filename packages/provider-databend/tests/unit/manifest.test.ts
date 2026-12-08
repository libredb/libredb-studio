/**
 * The package's manifest, libredb-provider.json: Databend's declaration, its object model, its grants, its
 * presentation, its cautions and the calls its record serves, read as the SDK's validator reads it, the members a test
 * below names held to the legacy texts and answers it was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (fd6431523), as Studio
 * held or answered them: `legacy-declaration-databend.json` is src/lib/db/engine-declarations/databend.json,
 * `legacy-register-row.json` is Databend's row of packages/grant-register/src/register.json, `legacy-capabilities.json`
 * is the unconnected legacy provider's `getCapabilities()` and `getLabels()`, and `legacy-migration-ddl.json` is what
 * each of the legacy provider's migration functions wrote, the column named in its `column` member. The icon and colour
 * are Studio's `DatabendIcon` (src/components/icons/db-icons.tsx) and `DB_UI_CONFIG` row (src/lib/db-ui-config.ts) at
 * that tree, written below as literals. The package imports nothing of Studio's core, so a test below that holds a
 * member to its legacy text reads it from those copies or literals.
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
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration-databend.json" with { type: "json" };
import legacyMigration from "../fixtures/legacy-migration-ddl.json" with { type: "json" };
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
if (engine === undefined) throw new Error("The manifest states no engine.");

/** `DatabendIcon`'s published paths in element order, with their fills; its viewBox is `22 -20 98 98`. */
const PUBLISHED_PATHS: readonly { readonly fill: string; readonly d: string }[] = [
  {
    fill: "#B7E3FF",
    d: "M118.8,52.16c-.73.73-3.57-1.78-4.53-3.23.17,1.77-.47,5.3-1.35,5.27-1.65-.06-2.72-4.84-2.09-8.05C100.45,40.2,89.9,45.4,89.9,45.4l0,0c1.3.16,4.35.49,4.27,1.86,0,.9-4,3.59-16.38,2.59-3.89,3.28-19.59,10.34-33.5,8C34.25,55.53,28.84,50.86,26,46c2.57,1.81,13.38,7.91,34.59,1.18,24.48-7.75,32.3-12,52.59-6.73a.08.08,0,0,0,0,0A16.9,16.9,0,0,1,114.34,44h0C117.72,46.19,119.78,51.18,118.8,52.16Z",
  },
  {
    fill: "#52AAFF",
    d: "M108.76,32.91a33,33,0,0,1,4.45,7.55c-20.29-5.28-28.11-1-52.59,6.73C39.41,53.92,28.6,47.82,26,46l0,0v0a23.41,23.41,0,0,1-2.41-16c.45-.46,1-1,1.56-1.48C27.47,30.6,38.83,39.38,61,33.84,61,33.84,95.63,25.06,108.76,32.91Z",
  },
  {
    fill: "#0175F2",
    d: "M97.18,22.78a41.15,41.15,0,0,1,11.58,10.13C95.63,25.06,61,33.84,61,33.84,38.83,39.38,27.47,30.6,25.14,28.5A56.76,56.76,0,0,1,45,17.62h0a30.34,30.34,0,0,0,17.09,2.32C72.44,18.47,84.62,18.24,97.18,22.78Z",
  },
  {
    fill: "#015BCB",
    d: "M92.31,20.21a53.78,53.78,0,0,1,4.87,2.57c-12.56-4.54-24.74-4.31-35.07-2.84A30.38,30.38,0,0,1,45,17.62c10.33-3.35,23.66-4.73,39.1-.48A61.53,61.53,0,0,1,92.31,20.21Z",
  },
  {
    fill: "#015BCB",
    d: "M61.06,2.49A2.51,2.51,0,0,1,59.53,4.8h0a10.68,10.68,0,0,0-4.84,4.83,11.27,11.27,0,0,1-.24-2.27,10.64,10.64,0,0,1,2-6.18,3.8,3.8,0,0,1,.29-.38A2.43,2.43,0,0,1,58.55,0,2.49,2.49,0,0,1,61.06,2.49Z",
  },
  {
    fill: "#015BCB",
    d: "M52.43,12.17a11.11,11.11,0,0,1-.07,1.16A10.46,10.46,0,0,0,48,10.65l-.12,0A2.66,2.66,0,1,1,51,6.82,10.58,10.58,0,0,1,52.43,12.17Z",
  },
];

/** `DatabendIcon`'s one circle, in the published file's coordinates. */
const PUBLISHED_CIRCLE = { fill: "#0175F2", cx: 62.87, cy: 46.71, r: 2.28 };

/** The published viewBox's origin and the factor that maps its 98 units onto the 24-unit frame. */
const ORIGIN = { x: 22, y: -20 };
const SCALE = 24 / 98;

/** How many numbers each path command takes per repetition. */
const ARITY: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/**
 * A path's commands, each number paired with what it is: an x or y coordinate (absolute where its command is upper
 * case), a length, or an arc's rotation or flag, which a rescale keeps.
 */
function pathNumbers(d: string): { readonly commands: string; readonly numbers: [string, number][] } {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)/g) ?? [];
  let commands = "";
  const numbers: [string, number][] = [];
  let command = "";
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] as string;
    if (/^[A-Za-z]$/.test(token)) {
      command = token;
      commands += command;
      index += 1;
      if (command.toUpperCase() === "Z") continue;
    }
    const upper = command.toUpperCase();
    const arity = ARITY[upper];
    if (arity === undefined || arity === 0) throw new Error(`A number follows ${command} in ${d}.`);
    const relative = command !== upper;
    const roles =
      upper === "H"
        ? ["x"]
        : upper === "V"
          ? ["y"]
          : upper === "A"
            ? ["length", "length", "kept", "kept", "kept", "x", "y"]
            : Array.from({ length: arity }, (_, k) => (k % 2 === 0 ? "x" : "y"));
    for (const role of roles) {
      const value = Number(tokens[index]);
      if (Number.isNaN(value)) throw new Error(`${command} lacks a number in ${d}.`);
      numbers.push([role === "x" || role === "y" ? (relative ? `${role}-relative` : role) : role, value]);
      index += 1;
    }
  }
  return { commands, numbers };
}

/** A published number as the 24-unit frame places it: a relative coordinate and a length are only scaled. */
function rescaled(role: string, value: number): number {
  if (role === "x") return (value - ORIGIN.x) * SCALE;
  if (role === "y") return (value - ORIGIN.y) * SCALE;
  if (role === "kept") return value;
  return value * SCALE;
}

describe("the manifest", () => {
  test("the manifest validates against the provider SDK's schema for the one engine databend", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["databend"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // Databend's plain EXPLAIN plans without draining the pipeline, and the statement function declines what the binder
    // runs while it plans, so the plan is asked beside a run; no plan reading is stated, so an agent run reads
    // Databend's plan as unverified.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.databend?.planStatement).toBe(planStatement);
    expect(record.functions?.databend?.renderPlan).toBe(renderPlan);
  });

  test("the execute honours no bound params, so none rides a plan statement", () => {
    // Studio binds params to a plan statement only for an engine whose execute honours them; every statement the plan
    // function builds is the statement behind EXPLAIN (./plan.test.ts). The manifest states no `honours`, whose absent
    // reading is that the execute honours nothing.
    expect(manifest.calls.console.execute.honours).toBeUndefined();
  });

  test("the SQL writing states the numeric wrapper its driver's declared types are spelled in", () => {
    // Databend answers a nullable column's type in a wrapper's spelling, as every-type.json of each captured server
    // under tests/fixtures/databend shows; the wrapper's one group is the wrapped type.
    const stated = writingFacts().export.typeVocabulary.numericWrapper;
    if (stated === undefined) throw new Error("The manifest states no numeric wrapper.");
    const wrapper = new RegExp(stated.source, stated.flags);
    expect(wrapper.exec("Nullable(Int64)")?.[1]).toBe("Int64");
    expect(wrapper.exec("Int64")).toBeNull();
  });

  test("a pasted DSN is read by the package's reader under the legacy name, which names the three REST schemes", () => {
    // The legacy box named databend:// alone; the reader reads databend+http:// and databend+https:// too, so the box
    // names each (the answer change databend/pasteFormats). The claims are held by tests/unit/paste.test.ts.
    expect(legacyDeclaration.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["databend://"],
    });
    expect(engine.connection.connectionString?.paste).toMatchObject({
      reader: "pasteReader",
      formats: ["databend://", "databend+http://", "databend+https://"],
    });
    expect(engine.connection.defaults).toEqual({ port: legacyCapabilities.capabilities.defaultPort });
  });

  test("the SQL INSERT export names the package's own typed literal writer, the legacy engine's own being no shared function", () => {
    expect(legacyDeclaration.sqlWriting.export.typedLiteral).toBe("typedLiteral");
    expect(writingFacts().export.typedLiteral).toBe("databendLiteral");
    expect(writingFacts().export.binaryLiteral).toBe("binaryUnhex");
  });

  test("each declined migration line equals the legacy writer's", () => {
    const migration = engine.migrationDdl;
    if (migration === null || migration === undefined || migration.tableDdl !== "written") {
      throw new Error("The manifest states no written table DDL.");
    }
    const decline = (slot: unknown): string => {
      if (typeof slot !== "object" || slot === null || !("decline" in slot) || typeof slot.decline !== "string") {
        throw new Error(`Not a declined change: ${JSON.stringify(slot)}`);
      }
      return slot.decline;
    };
    if (migration.createTable.kind !== "written") throw new Error("The manifest's CREATE TABLE is not written.");
    expect(decline(migration.createTable.primaryKey)).toBe(legacyMigration.createTablePrimaryKey.after);
    expect(decline(migration.createTable.foreignKey)).toBe(legacyMigration.createTableForeignKey.after);
    expect(decline(migration.createIndex)).toBe(legacyMigration.createIndex);
    expect(decline(migration.dropIndex)).toBe(legacyMigration.dropIndex);
    expect(decline(migration.addForeignKey)).toBe(legacyMigration.addForeignKey);
    expect(decline(migration.dropForeignKey)).toBe(legacyMigration.dropForeignKey);
    // The one fill, the column's name, as Studio fills it.
    expect([decline(migration.modifyColumn).replace("{name}", legacyMigration.column)]).toEqual(
      legacyMigration.modifyColumn,
    );
    // The standard slots stay as the declaration named them.
    expect(migration.columnDef).toBe(legacyDeclaration.migrationDdl.columnDef);
    expect(migration.addColumn).toBe(legacyDeclaration.migrationDdl.addColumn);
    expect(migration.dropColumn).toBe(legacyDeclaration.migrationDdl.dropColumn);
    expect(migration.dropTable).toBe(legacyDeclaration.migrationDdl.dropTable);
  });

  test("a connection that names a Warehouse, or whose host is under a Databend Cloud domain, resumes billed compute", () => {
    // The legacy provider answered `resumesBilledCompute` for a non-empty Warehouse or a host, the tunnel's far end
    // where tunnelled, ending in one of these three domains (`isDatabendCloudHost`, cloud-host.ts at fd6431523).
    expect(engine.connection.billedCompute).toEqual({
      resumedWhen: "named",
      fields: ["warehouse"],
      hostDomains: [".databend.com", ".databend.cn", ".tidbcloud.com"],
    });
    expect(legacyCapabilities.capabilities).not.toHaveProperty("resumesBilledCompute");
    expect(legacyDeclaration.connection.fields).toContain("warehouse");
  });

  test("the grants equal the legacy register row", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine.grants as EngineGrant)).toEqual({
      grants: {
        ...legacyRow.grants,
        ...engineDigests(engine as NonNullable<typeof engine>),
        metadataEndpoint: false,
      },
      reasons: legacyRow.reasons,
    } as never);
    // The legacy row's grammar digest was taken over the text before #3253 left its none members out.
    expect(engine.grants?.grants.grammarSha256).not.toBe(legacyRow.grants.grammarSha256);
  });

  test("the object model and labels equal the legacy provider's", () => {
    const { capabilities, labels } = legacyCapabilities;
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(capabilities.containerLevels as never);
    expect(objects.containerPathShapes).toBe(capabilities.containerPathShapes as "exact");
    expect(objects.declaresForeignKeys).toBe(capabilities.declaresForeignKeys);
    // Each kind as the legacy provider declared it, every member it left out written out at its default.
    expect(objects.objectKinds).toEqual(
      capabilities.objectKinds.map((kind) =>
        Object.assign(
          {
            hasSource: false,
            sourceLanguage: null,
            hasColumns: false,
            acceptsSourceEdits: false,
            childKinds: [],
            attachedTo: null,
            acceptsRowWrites: false,
            enumeratedBy: null,
            countIsListing: false,
            machineNames: null,
            group: null,
          },
          kind,
        ),
      ) as never,
    );
    expect(objects).toMatchObject({
      containerNameSpelling: null,
      containersNameKinds: false,
      tablesAreDerivedGroupings: false,
      agentWalkScope: null,
      schemaDiffScope: null,
      maskedNameKinds: [],
    });
    expect(engine.presentation?.labels).toEqual(labels);
  });

  test("the statement facts, the paging and the refresh pattern are the legacy provider's", () => {
    const { capabilities } = legacyCapabilities;
    // The legacy provider quoted every name in backticks and set no terminator, so `;` ends a statement, and its
    // inherited `prepareQuery` paged with LIMIT n OFFSET m.
    expect(engine.sqlStatements).toEqual({
      identifierQuoting: capabilities.identifierQuoting as "backtick-always",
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
    expect(capabilities.supportsResultPagination).toBe(true);
    expect(engine.sqlText?.paging).toEqual({ clause: "limit-offset" });
    expect(engine.sqlText).not.toHaveProperty("readQueryForms");
    // Studio compiles the pattern with the flag i.
    expect(engine.editor.schemaRefresh).toEqual({ source: capabilities.schemaRefreshPattern, flags: "i" });
    expect(engine.editor.explainFormat).toBe(capabilities.explainFormat as "databend-text");
  });

  test("the schema refresh pattern matches a leading DDL word only", () => {
    const refresh = engine.editor.schemaRefresh;
    if (refresh === null || refresh === undefined) throw new Error("the manifest states no schema refresh pattern");
    const pattern = new RegExp(refresh.source, refresh.flags);
    for (const sql of [
      "CREATE TABLE t (a INT)",
      "  undrop table t",
      "RENAME TABLE a TO b",
      "replace into t values (1)",
    ]) {
      expect(pattern.test(sql)).toBe(true);
    }
    for (const sql of ["SELECT 'CREATE'", "INSERT INTO t SELECT * FROM created"]) expect(pattern.test(sql)).toBe(false);
  });

  test("the presentation draws Databend's published mark in its colours", () => {
    const shapes = engine.presentation?.icon?.shapes ?? [];
    expect(shapes).toHaveLength(PUBLISHED_PATHS.length + 1);
    PUBLISHED_PATHS.forEach((published, index) => {
      const shape = shapes[index] as { path?: { d: string; fill?: string; stroke?: string } };
      if (shape.path === undefined) throw new Error(`Shape ${index} is not a path.`);
      expect(shape.path.fill).toBe(published.fill);
      expect(shape.path.stroke).toBe("none");
      const drawn = pathNumbers(shape.path.d);
      const source = pathNumbers(published.d);
      expect(drawn.commands).toBe(source.commands);
      expect(drawn.numbers.map(([role]) => role)).toEqual(source.numbers.map(([role]) => role));
      // Each number is the published one moved into the 24-unit frame, written to three decimals.
      drawn.numbers.forEach(([role, value], at) => {
        const [, publishedValue] = source.numbers[at] as [string, number];
        expect(Math.abs(value - rescaled(role, publishedValue))).toBeLessThanOrEqual(0.0005 + 1e-9);
      });
    });
    expect(shapes[PUBLISHED_PATHS.length]).toEqual({
      circle: {
        cx: Number(((PUBLISHED_CIRCLE.cx - ORIGIN.x) * SCALE).toFixed(3)),
        cy: Number(((PUBLISHED_CIRCLE.cy - ORIGIN.y) * SCALE).toFixed(3)),
        r: Number((PUBLISHED_CIRCLE.r * SCALE).toFixed(3)),
        fill: PUBLISHED_CIRCLE.fill,
        stroke: "none",
      },
    });
    // The legacy row's class, `text-hue-red-alt`, less its `text-` prefix.
    expect(engine.presentation?.color).toBe("hue-red-alt");
  });

  test("the cautions name the missing database, the no_password user and the unverified certificate, with no value", () => {
    expect(engine.cautions).toEqual([
      {
        id: "database-missing",
        sentence:
          "The Database field names a database that is not in the default catalog's databases, so unqualified names will not resolve: check Database, or leave it empty.",
      },
      {
        id: "no-password",
        sentence: "The connection's user is created with no_password, so the server accepts any password for it.",
      },
      {
        // `DATABEND_PROVIDER_SENTENCES.unverifiedTls` of the legacy provider at fd6431523, word for word.
        id: "unverified-tls",
        sentence:
          "This connection does not check Databend's TLS certificate (SSL mode require), so an active man in the middle can read the password every request sends. Choose a verify mode with the server's CA under SSL / TLS.",
      },
    ]);
  });

  test("the calls offer console execute with no run control, cancel, the tree, the source, maintenance runs and the panels, and no end of a scope, transaction, key scan, preview or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: {},
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    expect(engine.facets.maintenance).toEqual(legacyCapabilities.capabilities.maintenanceOperations as ["kill"]);
  });

  test("the compatibility names one product, Databend, tested on the version the captures were recorded against", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "databend",
        product: "Databend",
        versions: { kind: "list", list: ["1.2.951-nightly"] },
        tested: [{ version: "1.2.951-nightly" }],
        notes: [
          "Reached over the HTTP query API, /v1/query on port 8000 self-hosted and 443 on Databend Cloud; the MySQL-wire and Flight SQL handlers are not used.",
        ],
      },
    ]);
  });
});

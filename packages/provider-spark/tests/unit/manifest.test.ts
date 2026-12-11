/**
 * The package's manifest, libredb-provider.json: Apache Spark's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it, the members a test below names
 * held to the legacy texts it was composed from.
 *
 * The four legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (fd6431523), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/spark.json, `legacy-register-row.json`
 * is Spark's row of packages/grant-register/src/register.json, `legacy-capabilities.json` is what the legacy
 * `SparkProvider` answered from `getCapabilities()` and `getLabels()`, and `legacy-migration-ddl.json` is what each of
 * its migration DDL writers wrote, modifyColumn called on a name holding a quote and a line break. The icon and colour
 * are Studio's `SparkIcon` (src/components/icons/db-icons.tsx) and `DB_UI_CONFIG` row (src/lib/db-ui-config.ts). The
 * package imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it from those
 * copies or literals.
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
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyDdl from "../fixtures/legacy-migration-ddl.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The manifest's engine as a plain record, for members the SDK's types narrow. */
function engineRecord(): Record<string, any> {
  if (engine === undefined) throw new Error("The manifest declares no engine.");
  return engine as unknown as Record<string, any>;
}

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine spark", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["spark"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine states no SQL generator functions, run_read_query forms, caution or credential warning, as the legacy engine stated none", () => {
    // The legacy engine states no SQL generator functions and no run_read_query forms, and neither does the package; it
    // states no caution at open, and no credential warning.
    expect(legacyDeclaration.sqlGenerators).toBeNull();
    expect(Object.hasOwn(engine ?? {}, "sqlGenerators")).toBe(false);
    expect(engineRecord().sqlText.readQueryForms).toBeUndefined();
    expect(engine?.cautions).toBeUndefined();
    expect(engine?.connection.credentialWarnings).toBeUndefined();
  });

  test("Studio writes Spark's first page as LIMIT n and offers no page after it, as the legacy provider's prepare did", () => {
    expect(engineRecord().sqlText.paging).toEqual({ clause: "limit" });
  });

  test("the paste is read by the package's reader under the legacy name, and the Host hint names Paste URL again", () => {
    // The legacy reader was Studio's own function for the engine; the package's reader reads the address on Studio's
    // server, ending the host at the first ;, so a token never reaches the unmasked Host box (review F1). The claims are
    // held by tests/unit/paste.test.ts.
    expect(legacyDeclaration.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["sc://"],
    });
    // The legacy paste less its catch-all flag: a paste that claims no generic transport scheme leaves it out (#3247).
    const { catchAll: _, ...legacyPaste } = legacyDeclaration.connection.connectionString.paste;
    expect(engine?.connection.connectionString?.paste).toMatchObject(legacyPaste);
    expect(engine?.connection.dialog?.hints).toEqual(legacyDeclaration.connection.dialog.hints);
    const host = engine?.connection.dialog?.hints?.find(({ field }) => field === "host")?.text ?? "";
    expect(host).toEndWith("Paste an sc:// address with Paste URL.");
  });

  test("the SQL INSERT export writes the package's own typed literal and no composite literal", () => {
    // The legacy typed literal writer was Studio's own function for the engine; the package names its port
    // (src/sql-writing.ts), which Studio's server calls.
    expect(legacyDeclaration.sqlWriting.export.typedLiteral).toBe("typedLiteral");
    expect(engineRecord().sqlWriting.export.typedLiteral).toBe("sparkLiteral");
    expect(engineRecord().sqlWriting.export.compositeLiterals).toBeUndefined();
    // An engine that offers no Create Table form, no inline row edit and no test data leaves its forms out (#3252).
    expect(engineRecord().sqlWriting.forms).toBeUndefined();
    expect(legacyCapabilities.capabilities.supportsInlineRowEdit).toBe(false);
    expect(legacyCapabilities.capabilities.supportsTestDataGeneration).toBe(false);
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
    // The row's grammar digest is the SHA-256 of the canonical text of the grammar the manifest states, so the
    // reviewed claims stay granted; the legacy row's was taken over the text before #3253 left its none members out.
    const { grammarSha256: digest } = engineDigests(engine as NonNullable<typeof engine>);
    expect(digest).toBe(engine?.grants?.grants.grammarSha256 as string);
    expect(digest).not.toBe(legacyRow.grants.grammarSha256);
    // Spark has no agent leg: no statement language and no agent execution.
    expect(legacyRow.grants.statementLanguage).toBeNull();
    expect(legacyRow.grants.agentExecution).toBe(false);
  });

  test("the capability answers the legacy provider gave are stated as data: the object model, the labels, the refresh pattern, the quoting, the terminator, the written-in words and the port", () => {
    const legacy = legacyCapabilities.capabilities;
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.containerNameSpelling).toBe(legacy.containerNameSpelling as never);
    expect(objects.agentWalkScope).toEqual({
      ...legacy.agentWalkScope,
      alsoWalk: [],
      whenNoDefault: { ...legacy.agentWalkScope.whenNoDefault, skip: [] },
    } as never);
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    // Each legacy kind's stated members, as the manifest states them.
    expect(
      objects.objectKinds.map((kind) => {
        const legacyKind = legacy.objectKinds.find((candidate) => candidate.id === kind.id) as Record<string, unknown>;
        return Object.fromEntries(
          Object.keys(legacyKind).map((member) => [member, (kind as unknown as Record<string, unknown>)[member]]),
        );
      }),
    ).toEqual(legacy.objectKinds as never);
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual(["table", "view", "function"]);
    // Every label the legacy provider answered is a schema label, but the statement language, which is the statement
    // facts' written-in words.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(engine?.presentation?.labels).toEqual(labels as never);
    expect(engine?.editor.schemaRefresh).toEqual({ source: legacy.schemaRefreshPattern, flags: "i" });
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: legacy.identifierQuoting as "backtick-always",
      terminator: "semicolon",
      previewTimeWindow: null,
      writtenIn: statementLanguage,
      // The legacy provider answered no TOP bound, so Generate Query wrote the shared LIMIT.
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    expect(engine?.sqlStatements?.writtenIn).toBe("Spark SQL");
    expect(engine?.connection.defaults?.port).toBe(legacy.defaultPort);
  });

  test("each migration decline writes the line the legacy function wrote", () => {
    const ddl = engineRecord().migrationDdl;
    expect(ddl.createTable).toEqual({
      kind: "written",
      primaryKey: { decline: legacyDdl.createTablePrimaryKey.after },
      foreignKey: { decline: legacyDdl.createTableForeignKey.after },
    });
    expect(ddl.createIndex).toEqual({ decline: legacyDdl.createIndex });
    expect(ddl.dropIndex).toEqual({ decline: legacyDdl.dropIndex });
    expect(ddl.addForeignKey).toEqual({ decline: legacyDdl.addForeignKey });
    expect(ddl.dropForeignKey).toEqual({ decline: legacyDdl.dropForeignKey });
    // Studio fills {name} with the column's name, every line break made a space, as the legacy writer wrote it.
    const filled = (ddl.modifyColumn.decline as string).replace(
      "{name}",
      legacyDdl.modifyColumn.columnName.replace(/[\r\n\u2028\u2029]/g, " "),
    );
    expect([filled]).toEqual(legacyDdl.modifyColumn.lines);
    // The shared writers stay as declared.
    for (const slot of ["tableDdl", "transactionWrapper", "columnDef", "addColumn", "dropColumn", "dropTable"]) {
      expect(ddl[slot]).toEqual((legacyDeclaration.migrationDdl as Record<string, unknown>)[slot]);
    }
  });

  test("the calls offer console execute, cancel and end scope, the tree and source, the overview panel, health and the Test Connection check", () => {
    expect(manifest.calls).toEqual({
      console: { execute: {}, cancel: "offered", endScope: "offered", transaction: "not-offered" },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered", edit: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
      testConnection: { check: "offered" },
    } as never);
    // The panel serves the overview alone, and the agent reads health alone, as the legacy facets state.
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([facet]) => facet);
    expect(offered).toEqual(["overview"]);
    expect(engine?.facets.agentReadings).toEqual(["health"]);
    // Spark offers no maintenance operation and no transaction.
    expect(engine?.facets).not.toHaveProperty("maintenance");
    expect(legacyCapabilities.capabilities.maintenanceOperations).toEqual([]);
    expect(legacyCapabilities.capabilities.supportsTransactions).toBe(false);
  });

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // No plan reading is stated, so an agent run reads Apache Spark's plan as unverified.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan" });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.spark?.planStatement).toBe(planStatement);
    expect(record.functions?.spark?.renderPlan).toBe(renderPlan);
  });

  test("the manifest asks no plan beside a run", () => {
    // EXPLAIN FORMATTED starts no Spark job, but Studio's Spark strategy asked no plan beside an ordinary run, and the
    // package keeps that: the manifest states no `editor.plan.background`, whose absent reading is false.
    expect(engine?.editor.plan).not.toHaveProperty("background");
    expect(engine?.editor.plan).not.toHaveProperty("liveEstimate");
  });

  test("the execute honours no bound params, so none rides a plan statement", () => {
    // Studio binds params to a plan statement only for an engine whose execute honours them; every statement the plan
    // function builds is the statement behind EXPLAIN FORMATTED (./plan.test.ts). The manifest states no `honours`,
    // whose absent reading is that the execute honours nothing.
    expect(manifest.calls.console.execute.honours).toBeUndefined();
  });

  test("the presentation is Studio's Spark icon and taupe", () => {
    const rect = (x: number, y: number) => ({ rect: { x, y, width: 4, height: 4, rx: 1 } });
    expect(engine?.presentation?.icon).toEqual({
      shapes: [
        rect(2, 10),
        rect(10, 2.5),
        rect(10, 17.5),
        rect(18, 10),
        { path: { d: "M6 10.13 9.87 6.5" } },
        { path: { d: "M6 13.87 9.87 17.5" } },
        { path: { d: "M14.13 6.5 18 10.13" } },
        { path: { d: "M14.13 17.5 18 13.87" } },
      ],
    } as never);
    expect(engine?.presentation?.color).toBe("hue-taupe");
  });

  test("the compatibility entry names Apache Spark 4.1.3 to 4.2.0 at the image digests the captures name", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "spark",
        product: "Apache Spark",
        versions: { kind: "range", from: "4.1.3", to: "4.2.0" },
        tested: [
          {
            version: "4.1.3",
            image: {
              repository: "apache/spark",
              digest: "sha256:bf9d035a7c32a8ca46aa58d6348182ffd7d2dff6409206ecfbb3915ff1fef211",
            },
          },
          {
            version: "4.2.0",
            image: {
              repository: "apache/spark",
              digest: "sha256:fc64959c04bd87b0ac686be9aaa9008b69cdb1afc695400528279c8b01f43d89",
            },
          },
        ],
        notes: ["Reached over Spark Connect, gRPC with Arrow results; the Thrift JDBC server is not used."],
      },
    ]);
  });
});

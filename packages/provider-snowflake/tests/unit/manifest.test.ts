/**
 * The package's manifest, libredb-provider.json: Snowflake's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it and held to the legacy
 * declaration and register row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (fd6431523), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/snowflake.json byte for byte, and
 * `legacy-register-row.json` is Snowflake's row of packages/grant-register/src/register.json. The capability answers
 * and labels the legacy `SnowflakeProvider` gave from `getCapabilities()` and `getLabels()`
 * (src/lib/db/providers/sql/snowflake/index.ts at fd6431523), the icon of Studio's `SnowflakeIcon`
 * (src/components/icons/db-icons.tsx at fd6431523) and the colour of its `DB_UI_CONFIG` row (src/lib/db-ui-config.ts
 * at fd6431523) are written out in the tests that hold them. The package imports nothing of Studio's core, so the move's every difference is
 * stated here against those copies and literals.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const MANIFEST_PATH = path.join(import.meta.dir, "../../libredb-provider.json");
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

/** The decline the legacy index writers printed, a whole line of the legacy migration golden. */
const INDEX_DECLINE =
  "-- Snowflake: Cannot generate index DDL. Snowflake has indexes only on hybrid tables; write the index change by hand.";

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine snowflake", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["snowflake"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("each member but the dialog functions, the paste's claims and formats, the SQL writing functions, the migration slots and the billed compute equals the legacy declaration", () => {
    // Besides those five, each difference is a fact the legacy provider stated in code or in the register and the
    // package states as data: the schema refresh pattern, the withheld column profile, the page, the statement facts,
    // the writing forms it did not offer, the object model, the grants and the presentation.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/billedCompute (added)",
      "/connection/connectionString/paste/claims (added)",
      "/connection/connectionString/paste/formats",
      "/connection/fieldRules",
      "/connection/hostHint",
      "/connection/hostIdentity",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/schemaRefresh (added)",
      "/editor/withholdsColumnProfile (added)",
      "/grants (added)",
      "/migrationDdl/createIndex",
      "/migrationDdl/dropIndex",
      "/migrationDdl/modifyColumn",
      "/migrationDdl/reasons",
      "/objects (added)",
      "/presentation (added)",
      "/sqlStatements (added)",
      "/sqlText/paging (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/export/declareFromSample",
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/forms (added)",
    ]);
  });

  test("the dialog functions are Studio's own, so none is stated, and the export's SQL writing functions are the package's", () => {
    // Studio binds a host check, a host hint and a host identity only from its own function tables. The host rule
    // keeps its required sentence; the open still refuses an unreadable account. The export's typed literal and sample
    // declaration are the package's own (src/sql-writing.ts), which Studio's server calls.
    expect(legacyDeclaration.connection.hostHint).toBe("hostHint");
    expect(legacyDeclaration.connection.hostIdentity).toBe("hostIdentity");
    expect(engine?.connection.hostHint).toBeNull();
    expect(engine?.connection.hostIdentity).toBeNull();
    expect(engine?.connection.connectionString.seedCheck).toBe("seedCheck");
    const legacyHost = legacyDeclaration.connection.fieldRules.find((rule) => rule.field === "host");
    expect(legacyHost?.check).toBe("hostCheck");
    expect(engine?.connection.fieldRules).toEqual(
      legacyDeclaration.connection.fieldRules.map((rule) => (rule.field === "host" ? { ...rule, check: null } : rule)),
    );
    expect(legacyDeclaration.sqlWriting.export.typedLiteral).toBe("typedLiteral");
    expect(legacyDeclaration.sqlWriting.export.declareFromSample).toBe("declareFromSample");
    expect(engine?.sqlWriting?.export.typedLiteral).toBe("snowflakeLiteral");
    expect(engine?.sqlWriting?.export.declareFromSample).toBe("snowflakeDeclareFromSample");
    expect(engine?.sqlWriting?.export.insertForm).toBe("select");
  });

  test("the paste is read by the package's reader under the legacy name, which claims the two schemes and https://", () => {
    // The legacy reader also claimed a bare Snowflake host, which starts with no prefix a claim can name, so the box
    // names an account URL alone; an https:// text whose host is not Snowflake's is answered unclaimed and walks on.
    expect(legacyDeclaration.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["jdbc:snowflake://", "snowflake://", "a Snowflake account URL or host"],
    });
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["jdbc:snowflake://", "snowflake://", "a Snowflake account URL"],
      claims: ["jdbc:snowflake://", "snowflake://", "https://"],
    });
  });

  test("the migration declines an index change in the legacy writers' words and modifies a column in Studio's standard form", () => {
    // The legacy writers printed the index decline as a whole line; the legacy modify writer's refusal of a default
    // is no longer printed, since Studio's standard form writes SET DEFAULT, so its sentence leaves the reasons.
    expect(legacyDeclaration.migrationDdl.modifyColumn).toBe("modifyColumn");
    expect(engine?.migrationDdl).toEqual({
      ...legacyDeclaration.migrationDdl,
      createIndex: { decline: INDEX_DECLINE },
      dropIndex: { decline: INDEX_DECLINE },
      modifyColumn: "modifyColumnStandard",
      reasons: [legacyDeclaration.migrationDdl.reasons[0]],
    } as never);
    expect(INDEX_DECLINE).toBe(`-- ${legacyDeclaration.migrationDdl.reasons[0]}`);
  });

  test("Snowflake states that every connection resumes billed compute, so Studio holds its reads and background checks until the person uses it", () => {
    // The legacy provider answered `resumesBilledCompute` true from `getCapabilities()` for every connection
    // (src/lib/db/providers/sql/snowflake/index.ts at fd6431523), a statement on any connection can resume its
    // warehouse; the legacy declaration held no member for it, so the package states it as data.
    expect(engine?.connection.billedCompute).toEqual({ resumedWhen: "always" });
    expect(legacyDeclaration.connection).not.toHaveProperty("billedCompute");
  });

  test("the grants equal the legacy register row with its three reasons byte for byte", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants).toEqual({
      grants: { ...legacyRow.grants, metadataEndpoint: false },
      reasons: legacyRow.reasons,
    } as never);
    expect(Object.keys(legacyRow.reasons).sort()).toEqual([
      "agentCredential",
      "confirmExemptForms",
      "metadataReadChangesState",
    ]);
  });

  test("the grammar hashes to the register row's digest", () => {
    // The digest is the SHA-256 of the grammar's canonical text, as Studio's register census and its key command
    // compute it, so the reviewed SQL text grants hold for the package's grammar unchanged.
    const grammar = engine?.sqlText?.grammar;
    expect(grammar).toEqual(legacyDeclaration.sqlText.grammar as never);
    const digest = createHash("sha256").update(canonicalJsonText(grammar, "grammar")).digest("hex");
    expect(digest).toBe(legacyRow.grants.grammarSha256);
    expect(digest).toBe("ef4009ef7a241d0e9979323053f316a0fdfbfa9559acf03e5d6407ba06b5d5d1");
  });

  test("the connect budget is two surface statements and their grace plus 10 s", () => {
    // The open sends two Studio statements, the connect statement and the role check, each cut at the surface timeout,
    // 30 s, plus the provider's deadline grace, 5 s (`SNOWFLAKE_SURFACE_TIMEOUT_S` and `SNOWFLAKE_DEADLINE_GRACE_MS` in
    // src/lib/db/providers/sql/snowflake/statements.ts at fd6431523), and 10 s for its own answer to arrive after them.
    const surfaceTimeoutMs = 30_000;
    const deadlineGraceMs = 5_000;
    expect(engine?.connection.connectBudgetMs).toBe(2 * (surfaceTimeoutMs + deadlineGraceMs) + 10_000);
  });

  test("the capabilities the legacy provider answered are stated as data: the walk scope, the diff scope, the quoting, the refresh pattern, no foreign keys, the withheld profile", () => {
    // `getCapabilities()` of the legacy provider: `agentWalkScope` session-default, reading the default database's
    // schemas but INFORMATION_SCHEMA when no schema is named, `schemaDiffScope` "agent-walk", `identifierQuoting`
    // "double-always" and no `statementTerminator` (so ;) or `previewTimeWindow`, `schemaRefreshPattern` (Studio tests
    // it with the flag i), `declaresForeignKeys` false, `supportsColumnProfiling` false, and neither inline row edit,
    // test data nor a Create Table form. Its page was LIMIT 500 appended through Studio's limiter; the package states
    // LIMIT and OFFSET paging.
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    // The legacy answer named no container to walk besides the default, which the schema states as an empty list.
    expect(objects.agentWalkScope).toEqual({
      mode: "session-default",
      alsoWalk: [],
      whenNoDefault: { walk: "parent-default-children", skip: ["INFORMATION_SCHEMA"] },
    });
    expect(objects.schemaDiffScope).toBe("agent-walk");
    expect(objects.declaresForeignKeys).toBe(false);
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
    expect(engine?.editor.schemaRefresh).toEqual({
      source: "^\\s*(CREATE|DROP|ALTER|UNDROP|TRUNCATE|RENAME)\\b",
      flags: "i",
    });
    expect(engine?.editor.withholdsColumnProfile).toBe(true);
    expect(engine?.editor.explainFormat).toBe("snowflake-json");
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine?.sqlWriting?.forms).toEqual({
      createTable: null,
      inlineRowEdit: "not-offered",
      testData: "not-offered",
    });
  });

  test("the object model states the Database and Schema levels and the ten kinds the tree lists, in the legacy order", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([
      { id: "catalog", label: "Database", labelPlural: "Databases" },
      { id: "schema", label: "Schema", labelPlural: "Schemas" },
    ]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(
      objects.objectKinds.map((kind) => [kind.id, kind.role, kind.label, kind.hasColumns, kind.hasSource]),
    ).toEqual([
      ["table", "relation", "Table", true, true],
      ["view", "relation", "View", true, true],
      ["stream", "relation", "Stream", false, true],
      ["task", "config", "Task", false, true],
      ["sequence", "config", "Sequence", false, true],
      ["stage", "config", "Stage", false, false],
      ["file-format", "config", "File format", false, true],
      ["pipe", "config", "Pipe", false, true],
      ["function", "routine", "Function", false, true],
      ["procedure", "routine", "Procedure", false, true],
    ]);
    expect(objects.objectKinds.filter((kind) => kind.hasSource).every((kind) => kind.sourceLanguage === "sql")).toBe(
      true,
    );
  });

  test("the calls offer console execute with no optional field and its cancel, the tree, the source, the panels and Test Connection's check, and no end of a scope, transaction, maintenance or pool statistics", () => {
    // Execute honours no optional field: the legacy provider refused bound parameters, Studio pages by the SQL it
    // writes, and Snowflake states no statement language, so no read-only statement session is opened for it. Test
    // Connection's check answers the cautions the open found, which the legacy provider's connectWarnings answered.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: [] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
      testConnection: { check: "offered" },
    });
    expect(engine?.facets).toEqual(legacyDeclaration.facets as never);
  });

  test("the presentation states the legacy labels, the six-armed mark and the mist identity colour", () => {
    expect(engine?.presentation).toEqual({
      labels: {
        entityName: "Table",
        entityNamePlural: "Tables",
        rowName: "row",
        rowNamePlural: "rows",
        selectAction: "Select Top 50",
        generateAction: "Generate Query",
        analyzeAction: "Analyze Table",
        vacuumAction: "Vacuum Table",
        searchPlaceholder: "Search tables or columns...",
        analyzeGlobalLabel: "Run Analyze",
        analyzeGlobalTitle: "Not Run from Studio",
        analyzeGlobalDesc: "Snowflake keeps table statistics itself; there is no statement to refresh them.",
        vacuumGlobalLabel: "Run Vacuum",
        vacuumGlobalTitle: "Not Run from Studio",
        vacuumGlobalDesc: "Snowflake reclaims storage itself, after Time Travel and Fail-safe; there is no VACUUM.",
        slowQueriesEmptyState: "Without MONITOR or OPERATE on the warehouse, Snowflake shows only this user's queries.",
        sessionsEmptyState: "Snowflake exposes no live session list here; these are running statements.",
      },
      // `SnowflakeIcon`'s nine paths in element order: the three strokes through the centre, then a chevron per arm.
      icon: {
        shapes: [
          { path: { d: "M12 2.5 V21.5" } },
          { path: { d: "M3.77 7.25 L20.23 16.75" } },
          { path: { d: "M3.77 16.75 L20.23 7.25" } },
          { path: { d: "M13.94 3.56 L12 5.5 L10.06 3.56" } },
          { path: { d: "M5.66 6.09 L6.37 8.75 L3.71 9.46" } },
          { path: { d: "M3.71 14.54 L6.37 15.25 L5.66 17.91" } },
          { path: { d: "M10.06 20.44 L12 18.5 L13.94 20.44" } },
          { path: { d: "M18.34 17.91 L17.63 15.25 L20.29 14.54" } },
          { path: { d: "M20.29 9.46 L17.63 8.75 L18.34 6.09" } },
        ],
      },
      // The legacy row's class, `text-hue-mist`, less its `text-` prefix.
      color: "hue-mist",
    });
  });

  test("the compatibility names the Snowflake service, measured on 2026-10-12 against server 10.37.100", () => {
    expect(manifest.compatibility).toEqual([
      expect.objectContaining({
        engine: "snowflake",
        product: "Snowflake",
        versions: { kind: "service", measured: "2026-10-12" },
        tested: [{ version: "10.37.100" }],
      }),
    ]);
  });

  test("the private key placeholder is the manifest's one text ending in KEY-----", () => {
    // A secret scanner's private key rule reads a line ending in KEY----- as the start of a key; the dialog's
    // placeholder is the one such text, and it is the armour line alone.
    const text = readFileSync(MANIFEST_PATH, "utf8");
    expect(text.match(/KEY-----/g)).toEqual(["KEY-----"]);
    expect(text).toContain('"text": "-----BEGIN PRIVATE KEY-----"');
  });
});

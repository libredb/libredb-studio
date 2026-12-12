/**
 * The package's manifest, libredb-provider.json: Snowflake's declaration, its object model, its grants, its
 * presentation and the calls its record serves, read as the SDK's validator reads it, the members a test below names
 * held to the legacy declaration and register row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (fd6431523), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/snowflake.json byte for byte, and
 * `legacy-register-row.json` is Snowflake's row of packages/grant-register/src/register.json. The capability answers
 * and labels the legacy `SnowflakeProvider` gave from `getCapabilities()` and `getLabels()`
 * (src/lib/db/providers/sql/snowflake/index.ts at fd6431523), the icon of Studio's `SnowflakeIcon`
 * (src/components/icons/db-icons.tsx at fd6431523) and the colour of its `DB_UI_CONFIG` row (src/lib/db-ui-config.ts at
 * fd6431523) are written out in the tests that hold them. The package imports nothing of Studio's core, so a test below
 * that holds a member to its legacy text reads it from those copies or literals.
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
import { checkSnowflakeAccount, SNOWFLAKE_FIELD_SENTENCES } from "../../src/account-host";
import { planStatement, renderPlan } from "../../src/plan";
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const MANIFEST_PATH = path.join(import.meta.dir, "../../libredb-provider.json");
const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The SQL writing facts the engine states: a record of its own, never Studio's standard SQL writing by name. */
function writingFacts(): SqlWritingFacts {
  const writing = engine?.sqlWriting;
  if (writing === undefined || writing === "standard")
    throw new Error("the manifest states no SQL writing facts of its own");
  return writing;
}

/** The decline the legacy index writers printed, a whole line of the legacy migration golden. */
const INDEX_DECLINE =
  "-- Snowflake: Cannot generate index DDL. Snowflake has indexes only on hybrid tables; write the index change by hand.";

describe("the manifest", () => {
  test("the manifest declares authMethod as its own connection field, with the class and roles core gave it", () => {
    // The base's roles (#3309): stored public, framed in the provider cache key and the agent identity, never in the
    // server fingerprint, resolved where a seed writes it as a reference, and drawn as a select with no None choice
    // whose save always writes the method, so a saved connection says how it signs in.
    expect(engine?.connection.fields).toContain("authMethod");
    expect(engine?.connection.declaredFields).toEqual([
      {
        name: "authMethod",
        class: "public",
        cacheKey: true,
        resolvable: true,
        fingerprint: false,
        agentIdentity: true,
        dialog: { control: { kind: "select", offerNone: false }, save: "always", icon: "key" },
      },
    ]);
    expect(engine?.connection.dialog?.labels?.find(({ field }) => field === "authMethod")?.text).toBe("Sign-in");
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.connectionFieldClasses).toEqual([
      { field: "authMethod", class: "public" },
    ]);
  });

  test("the manifest validates with the SDK's validator for the one engine snowflake", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["snowflake"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the dialog functions are stated as the Account field's host reading, and the export's SQL writing functions are the package's", () => {
    // The legacy declaration named a host check, a host hint and a host identity, which only Studio's own function
    // tables bound; the manifest states the three as data, the Account field's host reading (held to the package's own
    // reading below), and the host rule keeps its required sentence. The export's typed literal and sample declaration
    // are the package's own (src/sql-writing.ts), which Studio's server calls.
    expect(legacyDeclaration.connection.hostHint).toBe("hostHint");
    expect(legacyDeclaration.connection.hostIdentity).toBe("hostIdentity");
    expect([
      Object.hasOwn(engine?.connection ?? {}, "hostHint"),
      Object.hasOwn(engine?.connection ?? {}, "hostIdentity"),
    ]).toEqual([false, false]);
    expect(engine?.connection.hostReading?.refusal).toBe(SNOWFLAKE_FIELD_SENTENCES.accountFormat);
    expect(engine?.connection.connectionString?.seedCheck).toBe("seedCheck");
    const legacyHost = legacyDeclaration.connection.fieldRules.find((rule) => rule.field === "host");
    expect(legacyHost?.check).toBe("hostCheck");
    // The legacy rules less the check every one of them stated, the member the manifest no longer has, and less a
    // required sentence or format (#3252) or a length range (#3253) the legacy rule states as null, which the manifest
    // leaves out.
    expect(engine?.connection.fieldRules).toEqual(
      legacyDeclaration.connection.fieldRules.map(({ check: _, ...rule }) =>
        Object.fromEntries(Object.entries(rule).filter(([, value]) => value !== null)),
      ) as never,
    );
    expect(legacyDeclaration.sqlWriting.export.typedLiteral).toBe("typedLiteral");
    expect(legacyDeclaration.sqlWriting.export.declareFromSample).toBe("declareFromSample");
    expect(writingFacts().export.typedLiteral).toBe("snowflakeLiteral");
    expect(writingFacts().export.declareFromSample).toBe("snowflakeDeclareFromSample");
    expect(writingFacts().export.insertForm).toBe("select");
  });

  test("the Account field's host reading reads every account text the open takes into the host it connects to, and reads none the open refuses", () => {
    // The reading as the manifest schema states it (`hostReadingForm`): the text trimmed and lower-cased, read by the
    // first form whose pattern matches it, the host its template with the groups put in.
    const reading = engine?.connection.hostReading;
    if (reading === undefined) throw new Error("Snowflake states no host reading");
    const forms = reading.forms.map(({ pattern, host }) => ({
      pattern: new RegExp(pattern.source, pattern.flags),
      host,
    }));
    const read = (text: string): string | null => {
      const lower = text.trim().toLowerCase();
      const form = forms.find(({ pattern }) => pattern.test(lower));
      return form === undefined ? null : lower.replace(form.pattern, form.host);
    };
    const longLabel = "a".repeat(63);
    const corpus = [
      // Taken: identifiers, hosts, account URLs and Snowsight URLs, as 1.3.0 took them.
      "myorg-myacct",
      "MYORG-MYACCT",
      "  myorg-myacct  ",
      "myorg_myacct",
      "xy12345",
      "xy12345.eu-central-1",
      "xy12345.east-us-2.azure",
      "xy12345.us-east-1.privatelink",
      "myorg-myacct.privatelink",
      "myorg-myacct.",
      "myorg-myacct.snowflakecomputing.com",
      "myorg-myacct.snowflakecomputing.com.",
      "MyOrg-MyAcct.SnowflakeComputing.COM",
      "myorg-myacct.snowflakecomputing.cn",
      "https://myorg-myacct.snowflakecomputing.com",
      "https://myorg-myacct.snowflakecomputing.com/",
      "HTTPS://MYORG-MYACCT.SNOWFLAKECOMPUTING.COM/",
      "https://myorg-myacct.snowflakecomputing.com:443/",
      "https://myorg-myacct.snowflakecomputing.com./",
      "https://myorg-myacct.snowflakecomputing.cn",
      "https://xy12345.eu-central-1.snowflakecomputing.com",
      "https://app.snowflake.com/myorg/myacct/",
      "https://app.snowflake.com/myorg/myacct/worksheets",
      "https://app.snowflake.com/MyOrg/My_Acct",
      "https://app.snowflake.com/eu-central-1/xy12345/",
      "https://app.snowflake.com/east-us-2.azure/xy12345/worksheets",
      "https://app.snowflake.com/us-west-2/xy12345/",
      "https://app.snowflake.com/us-west-2.aws/xy12345",
      `${longLabel}.snowflakecomputing.com`,
      "a.b.c.d.e",
      // Refused: another scheme, a sentence, a path, a query, a port, userinfo, another domain, a label the identifier
      // cannot hold, a doubled suffix, an IPv4 literal, a PrivateLink locator without its region, Snowsight's host.
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?warehouse=WH2",
      "snowflake://myorg-myacct",
      "http://myorg-myacct.snowflakecomputing.com",
      "not an account!!",
      "",
      "   ",
      "https://myorg-myacct",
      "https://attacker.example/myorg-myacct",
      "https://myorg-myacct.snowflakecomputing.com/path",
      "https://myorg-myacct.snowflakecomputing.com/?token=x",
      "https://myorg-myacct.snowflakecomputing.com/#x",
      "https://myorg-myacct.snowflakecomputing.com:8443/",
      "https://user@myorg-myacct.snowflakecomputing.com/",
      "myorg-myacct.snowflakecomputing.com/",
      "myorg-myacct.snowflakecomputing.com:443",
      "myorg-myacct.snowflakecomputing.com.snowflakecomputing.com",
      "xsnowflakecomputingx",
      "snowflakecomputing.com",
      "app.snowflake.com",
      "a.snowflake.com.b",
      "10.0.0.1",
      "10.0.0.1.snowflakecomputing.com",
      "xy12345.privatelink",
      "xy12345.privatelink.snowflakecomputing.com",
      "-myorg",
      "myorg-",
      "myorg..myacct",
      `${longLabel}a`,
      "a.b.c.d.e.f",
      "my org",
      "https://app.snowflake.com/myorg/",
      "https://app.snowflake.com/myorg/myacct?x=1",
      "https://app.snowflake.com/myorg/myacct/#/worksheets",
      "https://app.snowflake.com/eu-central-1/xy_12345/",
      "https://app.snowflake.com/-myorg/myacct",
      "https://app.snowflake.com:8443/myorg/myacct",
    ];
    const taken: string[] = [];
    for (const text of corpus) {
      const answer = checkSnowflakeAccount(text);
      expect({ text, host: read(text) }).toEqual({ text, host: answer.ok ? answer.host : null });
      if (answer.ok) taken.push(text);
    }
    // Not vacuous: both sides of the corpus are read.
    expect(taken.length).toBeGreaterThan(20);
    expect(corpus.length - taken.length).toBeGreaterThan(30);
  });

  test("the paste is read by the package's reader under the legacy name, which claims the two schemes and https://", () => {
    // A bare Snowflake host, which the legacy reader also claimed, starts with no prefix a claim can name: Studio
    // offers it as its https:// URL, so the box names the host again; an https:// text whose host is not Snowflake's
    // is answered unclaimed and walks on.
    expect(legacyDeclaration.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["jdbc:snowflake://", "snowflake://", "a Snowflake account URL or host"],
    });
    expect(engine?.connection.connectionString?.paste).toEqual({
      reader: "pasteReader",
      formats: ["jdbc:snowflake://", "snowflake://", "a Snowflake account URL or host"],
      claims: ["jdbc:snowflake://", "snowflake://", "https://"],
    });
  });

  test("the migration declines an index change in the legacy writers' words and modifies a column in Studio's standard form", () => {
    // The legacy writers printed the index decline as a whole line; the legacy modify writer's refusal of a default
    // is no longer printed, since Studio's standard form writes SET DEFAULT. The legacy reasons list has no member in
    // a manifest, since nothing read it (#3252).
    expect(legacyDeclaration.migrationDdl.modifyColumn).toBe("modifyColumn");
    const legacyMigrationDdl: Record<string, unknown> = { ...legacyDeclaration.migrationDdl };
    delete legacyMigrationDdl.reasons;
    expect(engine?.migrationDdl).toEqual({
      ...legacyMigrationDdl,
      createIndex: { decline: INDEX_DECLINE },
      dropIndex: { decline: INDEX_DECLINE },
      modifyColumn: "modifyColumnStandard",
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

  test("the grants equal the legacy register row with its three reasons byte for byte, beside the public class of the sign-in method", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out. The sign-in method's
    // class and its reason came with its declaration (#3309).
    const { connectionFieldClasses: why, ...reasons } = (engine?.grants?.reasons ?? {}) as Record<string, string>;
    expect(composeEngineGrant(engine?.grants as EngineGrant)).toEqual({
      grants: {
        ...legacyRow.grants,
        ...engineDigests(engine as NonNullable<typeof engine>),
        metadataEndpoint: false,
        connectionFieldClasses: [{ field: "authMethod", class: "public" }],
      },
      reasons: { ...legacyRow.reasons, connectionFieldClasses: why },
    } as never);
    expect(reasons).toEqual(legacyRow.reasons);
    expect(why).toContain("stored public before Snowflake declared it for itself");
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
    const { grammarSha256: digest } = engineDigests(engine as NonNullable<typeof engine>);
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
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    // The legacy answer named no container to walk besides the default, which the manifest leaves out and the session
    // reads as none.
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
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset" });
    // An engine that offers no Create Table form, no inline row edit and no test data leaves its forms out (#3252).
    expect(writingFacts().forms).toBeUndefined();
  });

  test("the object model states the Database and Schema levels and the ten kinds the tree lists, in the legacy order", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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
        execute: {},
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
      testConnection: { check: "offered" },
    });
    // The legacy declaration's facets less the two maintenance lists it states empty, which the manifest now leaves out,
    // an engine's one spelling of none (#3252).
    const { maintenance, maintenanceSpecs, ...legacyFacets } = legacyDeclaration.facets;
    expect([maintenance, maintenanceSpecs]).toEqual([[], []]);
    expect(engine?.facets).toEqual(legacyFacets as never);
  });

  test("the manifest names the two plan functions, and the record's table serves each", () => {
    // Snowflake's EXPLAIN USING JSON compiles without running the query and left a suspended warehouse suspended on the
    // trial, and the statement function declines what the compiler evaluates, so the plan is asked beside a run; no
    // plan reading is stated, so an agent run reads Snowflake's plan as unverified.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toBeUndefined();
    expect(record.functions?.snowflake?.planStatement).toBe(planStatement);
    expect(record.functions?.snowflake?.renderPlan).toBe(renderPlan);
  });

  test("the execute honours no bound params, so none rides a plan statement", () => {
    // Studio binds params to a plan statement only for an engine whose execute honours them; every statement the plan
    // function builds is the statement behind EXPLAIN USING JSON (./plan.test.ts). The manifest states no `honours`,
    // whose absent reading is that the execute honours nothing.
    expect(manifest.calls.console.execute.honours).toBeUndefined();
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

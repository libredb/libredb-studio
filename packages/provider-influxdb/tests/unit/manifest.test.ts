/**
 * The package's manifest, libredb-provider.json: the two engines one record serves, `influxdb` (InfluxQL on InfluxDB
 * 1.x and 2.x) and `influxdb3` (SQL on InfluxDB 3), each engine's declaration, object model and grants, and the calls
 * the record serves, read as the SDK's validator reads it and held to the legacy declarations, register rows and
 * capabilities it was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (177f9e83a), as Studio
 * held them: `legacy-declaration-influxdb.json` and `legacy-declaration-influxdb3.json` are
 * src/lib/db/engine-declarations/influxdb.json and influxdb3.json, byte for byte, `legacy-register-rows.json` is the two
 * engines' rows of packages/grant-register/src/register.json, in register order, and
 * `legacy-capabilities-influxdb.json` and `legacy-capabilities-influxdb3.json` are what the legacy `InfluxDBProvider`
 * and `InfluxDB3Provider` answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's
 * core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { spelledName } from "@libredb/provider-sdk/completion";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { influxqlSelectQuery, influxqlTableQuery } from "../../src/influxql-generators";
import { InfluxqlQuoteError, influxqlSource } from "../../src/influxql-quote";
import record from "../../src/index";
import { influxqlConfirmation, readInfluxqlAgentRequest } from "../../src/language";
import legacyCapabilitiesInfluxdb from "../fixtures/legacy-capabilities-influxdb.json" with { type: "json" };
import legacyCapabilitiesInfluxdb3 from "../fixtures/legacy-capabilities-influxdb3.json" with { type: "json" };
import legacyDeclarationInfluxdb from "../fixtures/legacy-declaration-influxdb.json" with { type: "json" };
import legacyDeclarationInfluxdb3 from "../fixtures/legacy-declaration-influxdb3.json" with { type: "json" };
import legacyRows from "../fixtures/legacy-register-rows.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const manifest = manifestJson as unknown as ProviderManifest;
type Engine = ProviderManifest["engines"][number];

/** The engine the manifest declares under `id`. */
function engineOf(id: "influxdb" | "influxdb3"): Engine {
  const found = manifest.engines.find((declared) => declared.id === id);
  if (found === undefined) throw new Error(`The manifest declares no engine ${id}.`);
  return found;
}

/** Each engine id with its legacy declaration, register row and capabilities. */
const LEGACY = {
  influxdb: {
    declaration: legacyDeclarationInfluxdb,
    row: legacyRows[0],
    capabilities: legacyCapabilitiesInfluxdb.capabilities,
  },
  influxdb3: {
    declaration: legacyDeclarationInfluxdb3,
    row: legacyRows[1],
    capabilities: legacyCapabilitiesInfluxdb3.capabilities,
  },
} as const;
const IDS = ["influxdb", "influxdb3"] as const;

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
  test("the manifest validates with the SDK's validator and declares influxdb and influxdb3, in that order", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["influxdb", "influxdb3"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
    // The legacy pair reads no environment variable, so the record declares none.
    expect(manifest.runtime.env).toBeUndefined();
    expect(legacyRows.map((row) => row.engine)).toEqual(["influxdb", "influxdb3"]);
  });

  test("each engine equals its legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its grants, its object model
    // and its presentation, and the editor write path's proof, which names the package's own read policy. InfluxDB 3
    // also states the paging Studio writes and the statements run_read_query names, which the legacy row of
    // src/lib/sql/read-query-forms.ts held, and its SQL statement facts, which its legacy provider answered as three
    // capabilities and a label.
    expect(differences(LEGACY.influxdb.declaration, engineOf("influxdb"))).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect",
      "/editor/language/completionData (added)",
      "/editor/language/tokenizerData (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(differences(LEGACY.influxdb3.declaration, engineOf("influxdb3"))).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlStatements (added)",
      "/sqlText/paging (added)",
      "/sqlText/readQueryForms (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
    ]);
    // InfluxQL's language data, its dialect row, its tokenizer and its completions are stated (language.test,
    // confirmation.test, influxql-generators.test, grammar.test, editor-language.test and completions.test hold them to
    // the legacy leg).
    expect(LEGACY.influxdb.declaration.statementLanguageData).toBeNull();
    expect(engineOf("influxdb").statementLanguageData?.name).toBe("influxql");
    expect(engineOf("influxdb3").statementLanguageData).toBeNull();
    expect(LEGACY.influxdb.declaration.editor.dialect).toBeNull();
    expect(engineOf("influxdb").editor.dialect?.name).toBe("influxql");
    expect(engineOf("influxdb3").editor.dialect).toBeNull();
    for (const id of IDS) expect(engineOf(id).cautions).toBeUndefined();
  });

  test("each engine's grants equal its legacy register row but the reasons that named Studio's modules, restated over the package's, and the digest of InfluxQL's language data", () => {
    const influxdb = engineOf("influxdb");
    const stated = influxdb.grants;
    if (influxdb.statementLanguageData == null || stated === undefined) {
      throw new Error("The influxdb engine states no language data or no grants.");
    }
    // The digest is the SHA-256 of the language data's canonical text, as Studio's register census and its
    // providers:key command hash an engine that states no console as data.
    const digest = createHash("sha256")
      .update(canonicalJsonText(influxdb.statementLanguageData, "statement language"))
      .digest("hex");
    expect(LEGACY.influxdb.row.grants.languageSha256).toBeNull();
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({
      ...LEGACY.influxdb.row.grants,
      metadataEndpoint: false,
      languageSha256: digest,
    } as never);
    // The reasons are the legacy row's but those that named a module of Studio's the switch deleted, a legacy provider
    // method, the browser or a parked document: each now names where the package holds the claim. The digest's own
    // reason names what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    const restated = ["writeReach", "exposable", "readsSqlText", "decidesAlone"];
    const legacyReasons = LEGACY.influxdb.row.reasons as unknown as Record<string, string>;
    expect(Object.keys(reasons).sort()).toEqual(Object.keys(legacyReasons).sort());
    for (const [key, reason] of Object.entries(reasons)) {
      expect([key, reason === legacyReasons[key]]).toEqual([key, !restated.includes(key)]);
    }
    expect(reasons.writeReach).toContain("the package's InfluxQL read policy (`src/policy.ts`)");
    expect(reasons.exposable).toContain("Both engines' records implement the read-only execute for agent mode");
    expect(reasons.readsSqlText).toContain("the package's lexer (src/lexer.ts)");
    expect(reasons.decidesAlone).toStartWith(
      "The package's InfluxQL read policy (src/policy.ts), which the confirmation reader answers by on the server (src/language.ts)",
    );
    const influxdb3Reasons = engineOf("influxdb3").grants?.reasons as Record<string, string>;
    const legacyInfluxdb3Reasons = LEGACY.influxdb3.row.reasons as unknown as Record<string, string>;
    expect({ ...influxdb3Reasons, statementRead: null }).toEqual({ ...legacyInfluxdb3Reasons, statementRead: null });
    expect(influxdb3Reasons.statementRead).toContain("(src/sql-policy.ts)");
    expect(influxdb3Reasons.statementRead).toContain("(src/sql-agent-read.ts)");
    // No reason of either engine names a module of Studio's, a legacy provider method, the browser or a document.
    for (const reason of [
      ...Object.values(stated.reasons as Record<string, string>),
      ...Object.values(influxdb3Reasons),
    ]) {
      for (const stale of ["src/lib/", "queryReadOnly", "browser", "docs/"])
        expect([stale, reason.includes(stale)]).toEqual([stale, false]);
    }
    expect(reviewed).toStartWith("InfluxDB 1.x and 2.x: the package's read policy (src/policy.ts)");
    expect(stated.grants.statementLanguage).toBe(influxdb.statementLanguageData.name);
    const { row } = LEGACY.influxdb3;
    expect(row.engine).toBe("influxdb3");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engineOf("influxdb3").grants?.grants).toEqual({ ...row.grants, metadataEndpoint: false } as never);
    expect(row.grants.languageSha256).toBeNull();
    expect(engineOf("influxdb").grants?.grants).toMatchObject({
      writeReach: "none",
      statementRead: false,
      agentCredential: { form: "pair", supersededBy: [] },
      statementLanguage: "influxql",
      agentReadings: ["health"],
      redaction: { kind: "none" },
      readsSqlText: false,
      decidesAlone: true,
    });
    expect(engineOf("influxdb3").grants?.grants).toMatchObject({
      writeReach: "none",
      agentCredentialForm: "token",
      statementRead: true,
      agentCredential: { form: "secret", supersededBy: [] },
      statementLanguage: "sql",
      redaction: { kind: "sql", nameQuote: null },
      readsSqlText: true,
      decidesAlone: false,
    });
  });

  test("the function table holds InfluxQL's two readers and two request functions and InfluxDB 3's four catalog composers, and nothing else", () => {
    const influxdb = readFunctionSlots(engineOf("influxdb"));
    expect(influxdb.unread).toEqual([]);
    expect(influxdb.names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "influxqlAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "influxqlTableQuery" },
      { slot: "/editor/dialect/requestFunctions/select", name: "influxqlSelectQuery" },
      { slot: "/statementLanguageData/confirmation/function", name: "influxqlConfirmation" },
    ]);
    expect(Object.keys(record.functions?.influxdb ?? {}).sort()).toEqual([
      "influxqlAgentRequest",
      "influxqlConfirmation",
      "influxqlSelectQuery",
      "influxqlTableQuery",
    ]);
    expect(record.functions?.influxdb?.influxqlTableQuery).toBe(influxqlTableQuery);
    expect(record.functions?.influxdb?.influxqlSelectQuery).toBe(influxqlSelectQuery);
    expect(record.functions?.influxdb?.influxqlAgentRequest).toBe(readInfluxqlAgentRequest);
    expect(record.functions?.influxdb?.influxqlConfirmation).toBe(influxqlConfirmation);
    expect(Object.keys(record.functions?.influxdb3 ?? {}).sort()).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
    ]);
  });

  test("each object model is its legacy capabilities' model", () => {
    for (const id of IDS) {
      const objects = engineOf(id).objects;
      if (objects === undefined) throw new Error(`The manifest states no object model for ${id}.`);
      const legacy = LEGACY[id].capabilities as Record<string, unknown>;
      expect(objects.containerLevels).toEqual((legacy.containerLevels ?? []) as never);
      expect(objects.containerPathShapes).toBe((legacy.containerPathShapes ?? "exact") as never);
      expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys as boolean);
      expect(objects.agentWalkScope).toBeNull();
      // The members the legacy capabilities left out, each the default an absent member read as.
      expect({
        containerNameSpelling: objects.containerNameSpelling,
        rowActions: objects.rowActions,
        containersNameKinds: objects.containersNameKinds,
        tablesNeedContainer: objects.tablesNeedContainer,
        tablesAreDerivedGroupings: objects.tablesAreDerivedGroupings,
        maskedNameKinds: objects.maskedNameKinds,
        schemaDiffScope: objects.schemaDiffScope,
      }).toEqual({
        containerNameSpelling: legacy.containerNameSpelling ?? null,
        rowActions: legacy.rowActions ?? [],
        containersNameKinds: legacy.containersNameKinds ?? false,
        tablesNeedContainer: legacy.tablesNeedContainer ?? false,
        tablesAreDerivedGroupings: legacy.tablesAreDerivedGroupings ?? false,
        maskedNameKinds: legacy.maskedNameKinds ?? [],
        schemaDiffScope: legacy.schemaDiffScope ?? null,
      } as never);
      // Each legacy kind with the defaults its optional members read as.
      const legacyKinds = (legacy.objectKinds as Record<string, unknown>[]).map((kind) => ({
        id: kind.id,
        role: kind.role,
        label: kind.label,
        labelPlural: kind.labelPlural,
        hasColumns: kind.hasColumns ?? false,
        hasSource: kind.hasSource ?? false,
        sourceLanguage: kind.sourceLanguage ?? null,
        childKinds: kind.childKinds ?? [],
        attachedTo: kind.attachedTo ?? null,
        countIsListing: kind.countIsListing ?? false,
        enumeratedBy: kind.enumeratedBy ?? null,
        machineNames: kind.machineNames ?? null,
        group: kind.group ?? null,
        acceptsRowWrites: kind.acceptsRowWrites ?? false,
        acceptsSourceEdits: kind.acceptsSourceEdits ?? false,
      }));
      expect(
        objects.objectKinds.map((kind) => ({
          id: kind.id,
          role: kind.role,
          label: kind.label,
          labelPlural: kind.labelPlural,
          hasColumns: kind.hasColumns,
          hasSource: kind.hasSource,
          sourceLanguage: kind.sourceLanguage,
          childKinds: kind.childKinds,
          attachedTo: kind.attachedTo,
          countIsListing: kind.countIsListing,
          enumeratedBy: kind.enumeratedBy,
          machineNames: kind.machineNames,
          group: kind.group,
          acceptsRowWrites: kind.acceptsRowWrites,
          acceptsSourceEdits: kind.acceptsSourceEdits,
        })),
      ).toEqual(legacyKinds as never);
    }
    // InfluxQL reads a measurement inside a database; InfluxDB 3's session reads one database, so a table has none.
    expect(engineOf("influxdb").objects?.containerLevels).toEqual([
      { id: "schema", label: "Database", labelPlural: "Databases" },
    ]);
    expect(engineOf("influxdb").objects?.objectKinds.map((kind) => kind.id)).toEqual(["measurement"]);
    expect(engineOf("influxdb3").objects?.containerLevels).toEqual([]);
    expect(engineOf("influxdb3").objects?.objectKinds.map((kind) => kind.id)).toEqual(["table"]);
  });

  test("each editor write path proof names the package's own read policy", () => {
    // The editor's write path is absent on both engines, so its evidence is the proof form: the read policy every text
    // the record sends passes first, now a module of this package. That each module exports its symbol is held where
    // the module is ported.
    expect(engineOf("influxdb").safeguards.writePaths.editor).toEqual({
      reach: "absent",
      proof: { module: "src/policy.ts", symbol: "evaluateInfluxql" },
    });
    expect(engineOf("influxdb3").safeguards.writePaths.editor).toEqual({
      reach: "absent",
      proof: { module: "src/sql-policy.ts", symbol: "evaluateInfluxSql" },
    });
    expect(LEGACY.influxdb.declaration.safeguards.writePaths.editor.proof?.symbol).toBe("evaluateInfluxql");
    expect(LEGACY.influxdb3.declaration.safeguards.writePaths.editor.proof?.symbol).toBe("evaluateInfluxSql");
    for (const id of IDS) {
      for (const writePath of ["objectEdit", "maintenance", "transaction"] as const) {
        expect(engineOf(id).safeguards.writePaths[writePath]).toEqual({ reach: "absent", proof: null });
      }
    }
  });

  test("the calls offer the console with readOnly and cancel, the tree and the monitoring panel, and nothing else", () => {
    // One record serves both engines, so the calls are the package's: neither engine offers Source, a key scan,
    // maintenance, a transaction or bound parameters, and neither applies an offset of its own.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    for (const id of IDS) {
      const offered = Object.entries(engineOf(id).facets.monitoring)
        .filter(([, offer]) => offer !== "not-offered")
        .map(([panel]) => panel);
      expect(offered).toEqual(["overview"]);
      expect(engineOf(id).facets.maintenance).toEqual([]);
      expect(LEGACY[id].capabilities.supportsTransactions).toBe(false);
      expect(LEGACY[id].capabilities.supportsMaintenance).toBe(false);
    }
  });

  test("InfluxDB 3 alone is paged by Studio and answers run_read_query's statements", () => {
    // The legacy rows of src/lib/sql/read-query-forms.ts at 177f9e83a: influxdb null; influxdb3 these statements,
    // LIMIT n OFFSET m, pagesWithOffset true. The paging words and the offset come from the clause Studio writes.
    expect(engineOf("influxdb3").sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engineOf("influxdb3").sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), VALUES, or EXPLAIN without ANALYZE",
    });
    expect(LEGACY.influxdb3.capabilities.supportsResultPagination).toBe(true);
    expect(engineOf("influxdb3").mcp.statementRead).toBe(true);
    // InfluxQL is not paged by Studio and is no statement run_read_query reads.
    expect(engineOf("influxdb").sqlText?.paging).toBeUndefined();
    expect(engineOf("influxdb").sqlText?.readQueryForms).toBeUndefined();
    expect(LEGACY.influxdb.capabilities.supportsResultPagination).toBe(false);
    expect(engineOf("influxdb").mcp.statementRead).toBe(false);
  });

  test("InfluxDB 3's SQL statement facts are its legacy provider's quoting, terminator and preview window, and its legacy written-in words", () => {
    // The legacy InfluxDB 3 provider answered the first three as capabilities and the words as its statementLanguage
    // label; Studio composes the facts back into the same capabilities and says the words as the same label.
    const legacy = legacyCapabilitiesInfluxdb3;
    const facts = engineOf("influxdb3").sqlStatements;
    expect(facts).toEqual({
      identifierQuoting: legacy.capabilities.identifierQuoting,
      terminator: legacy.capabilities.statementTerminator,
      previewTimeWindow: legacy.capabilities.previewTimeWindow,
      writtenIn: legacy.labels.statementLanguage,
      // The legacy provider answered no TOP bound, so Generate Query wrote the shared LIMIT.
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    } as never);
    // Each also as written, so a stale capture cannot pass on both sides of the comparison above.
    expect(facts?.identifierQuoting).toBe("double-always");
    expect(facts?.terminator).toBe("none");
    expect(facts?.selectRowBound).toBe("limit");
    expect(facts?.previewTimeWindow?.column).toBe("time");
    expect(facts?.previewTimeWindow?.since).toBe("now() - INTERVAL '1 hour'");
    expect(facts?.writtenIn).toStartWith("Apache DataFusion SQL as InfluxDB 3 runs it, not InfluxQL and not Flux:");
    // The words are said only under the engine's grant of its statement language, which its row gives.
    expect(engineOf("influxdb3").grants?.grants.statementLanguage).toBe("sql");
    // InfluxQL states none: its query language is not SQL, so no reader reads such facts for it, and its words are its
    // statement language data's writtenIn. Its legacy terminator, none, was read by Studio's SQL forms and the SQL
    // run target only, and InfluxQL's tree click and Generate Query are its own request functions, which write none.
    expect(engineOf("influxdb").sqlStatements).toBeUndefined();
    expect(LEGACY.influxdb.capabilities.statementTerminator).toBe("none");
    expect(engineOf("influxdb").statementLanguageData?.agent?.text.writtenIn).toBe(
      legacyCapabilitiesInfluxdb.labels.statementLanguage,
    );
  });

  test("InfluxQL's object model names its measurements name list as its address name list, which writes every address the legacy grounding wrote", () => {
    const influxdb = engineOf("influxdb");
    expect(influxdb.objects?.addressNameList).toBe("measurements");
    const list = influxdb.editor.language.completionData?.nameLists.find(
      (candidate) => candidate.name === influxdb.objects?.addressNameList,
    );
    if (list === undefined) throw new Error("The completion table holds no list the address name list names.");
    expect(list.objectKinds).toEqual(["measurement"]);
    expect(list.segments).toBe("all");
    // InfluxDB 3's tables are addressed by their one segment, SQL's own qualification.
    expect(engineOf("influxdb3").objects?.addressNameList).toBeUndefined();
    // The legacy grounding wrote a measurement's [database, measurement] path with influxqlSource (the InfluxQL
    // generators' quotePath), and threw where it holds a control character the scanner has no escape for.
    const legacyAddress = (at: readonly [string, string]): string | undefined => {
      try {
        return influxqlSource(...at);
      } catch (error) {
        expect(error).toBeInstanceOf(InfluxqlQuoteError);
        return undefined;
      }
    };
    const paths: readonly (readonly [string, string])[] = [
      ["home", "home"],
      ["db", "cpu.load"],
      ["my db", 'say "hi"'],
      ["back\\slash", "m"],
      ["line\nbreak", "m"],
      ["d", "été"],
      ["d", "emoji\u{1F600}"],
      ["", "m"],
      ["d", ".."],
      ["d", "rp.m"],
      ["d", "a$b"],
      ["d", "'; DROP DATABASE x"],
      ["d", "tab\there"],
      ["d", "f\rx"],
      ["d", "t\u007f"],
      ["d", "nul\u0000"],
    ];
    for (const at of paths) expect([at, spelledName(list, at)]).toEqual([at, legacyAddress(at)]);
    // One difference, a name legacy wrote and the list has no spelling of: a lone surrogate, which InfluxDB's UTF-8
    // wire cannot answer; Studio refuses the grounding of such a path by its named error instead.
    expect(legacyAddress(["d", "lone\ud800"])).toBe('"d".."lone\ud800"');
    expect(spelledName(list, ["d", "lone\ud800"])).toBeUndefined();
  });

  test("the compatibility entries name InfluxDB 1.13.1, 2.9.1 and 3.12.0 Core at the image digests their captures name", () => {
    // The images are the ones the captures' manifest names, `tag@digest` as `docker inspect` reported them.
    const captures = JSON.parse(readFileSync(path.join(PACKAGE, "tests/fixtures/influxdb/manifest.json"), "utf8")) as {
      versions: { version: string; image: string }[];
    };
    const image = (version: string) => {
      const entry = captures.versions.find((captured) => captured.version === version);
      const found = entry === undefined ? null : /^([^:@]+):[^@]+@(sha256:[0-9a-f]{64})$/.exec(entry.image);
      if (found === null) throw new Error(`The captures' manifest names no image for ${version}.`);
      return { repository: found[1], digest: found[2] };
    };
    expect(manifest.compatibility).toEqual([
      {
        engine: "influxdb",
        product: "InfluxDB (InfluxQL)",
        versions: { kind: "list", list: ["1.13.1", "2.9.1"] },
        tested: [
          { version: "1.13.1", image: image("1.13.1") },
          { version: "2.9.1", image: image("2.9.1") },
        ],
      },
      {
        engine: "influxdb3",
        product: "InfluxDB 3 (SQL)",
        versions: { kind: "list", list: ["3.12.0"] },
        tested: [{ version: "3.12.0", image: image("3.12.0-core") }],
      },
    ]);
    // Each digest also as written, so a stale captures' manifest cannot pass on both sides of the comparison above.
    expect(manifest.compatibility.flatMap((entry) => entry.tested.map((tested) => tested.image))).toEqual([
      { repository: "influxdb", digest: "sha256:3e3913d3b7512d1749922c8183bbf2a76973dd9f98e1a1e3249c652ec1576fc0" },
      { repository: "influxdb", digest: "sha256:db0bdab1e5ad5ee899c127b8c13d9c986a3ced78cd9200dd80a1064bf1533b6e" },
      { repository: "influxdb", digest: "sha256:624d69bca6bf6fb174aca5a974e1d96e5c5486994e6ae35bc9b4fe02b9520076" },
    ]);
  });

  test("each compatibility entry names its engine's own product, so the package declares no relative", () => {
    // Studio serves an entry whose product differs from its engine's display name as a wire-compatible relative
    // (server-catalog-compose.ts, declaredRelatives); the legacy providers declared none, so neither does the package.
    expect(manifest.compatibility.map((entry) => [entry.engine, entry.product])).toEqual([
      ["influxdb", engineOf("influxdb").displayName],
      ["influxdb3", engineOf("influxdb3").displayName],
    ]);
  });
});

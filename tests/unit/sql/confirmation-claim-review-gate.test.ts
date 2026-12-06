/**
 * The confirmation gate counts a claim that loosens it only where the engine's register row grants it for the grammar
 * that row reviewed (`legacyEngineGrants` in src/lib/db/claim-grants.ts), reads any other claim as if the row had not
 * made it, so the gate asks wherever the SQL reading or the row's own vocabulary asks, and asks about every statement
 * of an engine whose grammar its register row did not review.
 *
 * The ungranted requests are planted, since no shipped declaration makes one: a decides-alone row is the stand-in
 * vocabulary row under the planted stand-in engine (tests/helpers/stand-in-vocabulary.ts), and an exempt form is a
 * planted package engine's grammar requesting `DELETE FROM` that its register row reviews and does not grant
 * (`plantedRowEngine`): LibreDB's generated SQL text, which held it, left with its move into its provider package
 * (#3182). The register is planted through its reader (tests/helpers/planted-legacy-register.ts):
 * SQL Server's row reviews no grammar, and PostgreSQL's row grants `DELETE FROM`. A row that lists the form though the
 * engine's grammar does not request it is a planted package engine's, composed beside the bundled ones with its own
 * register row (`rowListedEngine`). A text-not-SQL claim is a planted package engine's declared SQL text with
 * `readsSqlText: false`, which its register row reviews and does not grant (`textNotSqlEngine`). A row its register row
 * grants decides alone is a planted package engine whose
 * statement language data names a confirmation reader (`confirmationCatalog` in
 * tests/helpers/planted-confirmation-readers.ts). The register reader is mocked before anything that reaches the grant
 * reader is imported, because the legacy grants are composed from it when they load. So this file imports only
 * `bun:test` statically.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";

const { plantedRegisterReader } = await import("../../helpers/planted-legacy-register");
const realRegister = { ...(await import("@libredb/grant-register")) };
mock.module("@libredb/grant-register", () => ({
  ...realRegister,
  readGrantRegister: plantedRegisterReader(realRegister, {}),
}));

const gate = await import("@/lib/sql/dangerous-query");
const { hasUnreadableRun, isDangerousQuery, readingOfType } = await import("../../helpers/browser-gate-by-type");
const editorGate = await import("@/components/QuerySafetyDialog");
const { analyzeStatement, confirmationVerdict } = await import("@/lib/editor/statement-analysis");
const { editorLanguageOf } = await import("@/lib/editor/tab-language");
const { createDatabaseProvider } = await import("@/lib/db/factory");
const { censusConnection } = await import("../../helpers/census-connection");
const { installStandInVocabulary, STAND_IN_TYPE } = await import("../../helpers/stand-in-vocabulary");
const { randomUUID } = await import("node:crypto");
const { clientCatalogOf } = await import("@/lib/catalog/client-catalog-of");
const { canonicalJsonText } = await import("@/lib/db/canonical-json");
const { grammarSha256 } = await import("@/lib/db/grammar-digest");
const { composeServerCatalog } = await import("@/lib/db/server-catalog-compose");
const { LEGACY_ENGINE_IDS } = await import("@/lib/provider-host/legacy-adapter/identity");
const { agentRailOfRecords } = await import("../../helpers/bundled-agent-registry");
const { plantedEngineId } = await import("../../helpers/generator-engine");
const { admittedFor, admittedManifest, generatedDigest, packageRow } = await import("../../helpers/package-catalog");
const { confirmationCatalog, namingDrop } = await import("../../helpers/planted-confirmation-readers");
type ClientCatalog = import("@/lib/catalog/client-catalog").ClientCatalog;

/**
 * A planted SQL package engine whose grammar requests the exempt forms `requested` and whose register row lists the
 * forms `listed`, and reviews its grammar unless `reviewed` is false: its record in the composed server catalog, and
 * its entry in the browser's copy of that catalog.
 */
function rowListedEngine(requested: string[][], listed: string[][]) {
  return plantedRowEngine(requested, { confirmExemptForms: listed });
}

/**
 * A planted SQL package engine whose grammar requests the exempt forms `requested` and whose register row states
 * `grants` beside the digest of that grammar, which `grants` may replace: its record and its browser entry.
 */
function plantedRowEngine(requested: string[][], grants: Parameters<typeof packageRow>[2]) {
  const id = plantedEngineId();
  const manifest = admittedManifest(id, (engine) => {
    (engine.sqlText.grammar as Record<string, unknown>).confirmExemptForms = requested;
  });
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted engine states no SQL text");
  const row = packageRow(pkg, id, { grammarSha256: grammarSha256(sqlText.grammar), ...grants });
  const server = composeServerCatalog([pkg], [], realRegister.parseGrantRegister([row], LEGACY_ENGINE_IDS));
  const catalog: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted SQL engine catalog",
    ),
  );
  const record = server.engines.get(id);
  const engine = catalog.engines.find((candidate) => candidate.id === id);
  if (record === undefined || engine === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return { record, engine };
}

/**
 * A planted SQL package engine whose declared SQL text claims `readsSqlText: false`, and whose register row reviews its
 * grammar and grants no such claim: its record in the composed server catalog, and its entry in the browser's copy.
 */
function textNotSqlEngine() {
  const id = plantedEngineId();
  const manifest = admittedManifest(id, (engine) => {
    (engine.sqlText as Record<string, unknown>).readsSqlText = false;
  });
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted engine states no SQL text");
  const row = packageRow(pkg, id, { grammarSha256: grammarSha256(sqlText.grammar) });
  const server = composeServerCatalog([pkg], [], realRegister.parseGrantRegister([row], LEGACY_ENGINE_IDS));
  const catalog: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted text-not-SQL engine catalog",
    ),
  );
  const record = server.engines.get(id);
  const engine = catalog.engines.find((candidate) => candidate.id === id);
  if (record === undefined || engine === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return { record, engine };
}

let remove: (() => void) | undefined;
afterEach(() => {
  remove?.();
  remove = undefined;
});

describe("a grammar its register row did not review", () => {
  test("a grammar Studio did not review asks about every statement", () => {
    // A planted package engine whose row reviews no grammar: the legacy engine that stood here, the embedded store, is
    // this file's decides-alone stand-in since PostgreSQL's move into its provider package (#3177).
    const unreviewed = plantedRowEngine([], { grammarSha256: null });
    expect(unreviewed.record.grants.reviewedGrammar).toBe(false);
    expect(gate.isDangerousQuery("SELECT 1", unreviewed.engine)).toBe(true);
    expect(gate.isDangerousQuery("", unreviewed.engine)).toBe(true);
    // Nothing of the text is read, so no run is reported unreadable.
    expect(gate.hasUnreadableRun("SELECT 'x", unreviewed.engine)).toBe(false);
    expect(confirmationVerdict("SELECT 1", gate.readingOfEngine(unreviewed.engine), "census")).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    // Every other engine's reads still run: a planted engine whose row reviews its grammar, where LibreDB, read here
    // before its move into its provider package (#3182), was a bundled one.
    expect(gate.isDangerousQuery("SELECT 1", rowListedEngine([], []).engine)).toBe(false);
  });
});

describe("a form its register row grants", () => {
  test("a form the engine's register row grants is exempt, and a form only its row lists asks", () => {
    // The vacuity check: a package engine's grammar requests the form, and its row lists it. A planted one, since
    // PostgreSQL, whose legacy grammar and row stood here, is served from its provider package (#3177), and the legacy
    // engines left are each another case of this file.
    const granted = rowListedEngine([["DELETE", "FROM"]], [["DELETE", "FROM"]]);
    expect(granted.record.statementGrammar?.confirmExemptForms).toEqual([["DELETE", "FROM"]]);
    expect(granted.record.grants.confirmExemptForms).toEqual([["DELETE", "FROM"]]);
    expect(gate.isDangerousQuery("DELETE FROM t", granted.engine)).toBe(false);
    // A package engine's row lists the form, and its grammar does not request it.
    const listedOnly = rowListedEngine([], [["DELETE", "FROM"]]);
    expect(listedOnly.record.statementGrammar?.confirmExemptForms ?? []).toEqual([]);
    expect(listedOnly.record.grants.confirmExemptForms).toEqual([]);
    expect(gate.isDangerousQuery("DELETE FROM t", listedOnly.engine)).toBe(true);
  });
});

describe("a decides-alone claim its register row does not grant", () => {
  test("keeps the SQL reading in front of the row", () => {
    remove = installStandInVocabulary({});
    expect(isDangerousQuery("DROP TABLE t", STAND_IN_TYPE)).toBe(true);
    expect(isDangerousQuery("SELECT 1; DROP TABLE t", STAND_IN_TYPE)).toBe(true);
    expect(isDangerousQuery("SELECT 1", STAND_IN_TYPE)).toBe(false);
  });

  test("still reads the row's own vocabulary", () => {
    // Read as `decidesAlone: false` alone, the claim would drop the row: the stand-in's text is SQL, and a row on a SQL-text
    // type used to be read only when it decided alone.
    remove = installStandInVocabulary({ read: (text) => (text === "wipe" ? undefined : []) });
    expect(isDangerousQuery("wipe", STAND_IN_TYPE)).toBe(true);
    expect(isDangerousQuery("keep", STAND_IN_TYPE)).toBe(false);
  });
});

describe("an exempt form its register row does not grant", () => {
  /** A planted engine whose grammar requests `DELETE FROM` exempt, and whose row reviews that grammar and grants none. */
  const ungranted = () => {
    const planted = rowListedEngine([["DELETE", "FROM"]], []);
    // The vacuity check: the grammar requests the form, and the row grants it no exemption.
    expect(planted.record.statementGrammar?.confirmExemptForms).toEqual([["DELETE", "FROM"]]);
    expect(planted.record.grants.confirmExemptForms).toEqual([]);
    return planted.engine;
  };

  test("asks at the operative keyword", () => {
    const engine = ungranted();
    expect(gate.isDangerousQuery("DELETE FROM t", engine)).toBe(true);
    expect(gate.isDangerousQuery("SELECT 1; DELETE FROM t", engine)).toBe(true);
  });

  test("asks inside a block", () => {
    expect(gate.isDangerousQuery("BEGIN DELETE FROM t; END", ungranted())).toBe(true);
  });
});

describe("a text-not-sql claim its register row does not grant", () => {
  test("asks about a write in a later statement", () => {
    const { record, engine } = textNotSqlEngine();
    // The row grants the claim no loosening: the record reads the text as SQL.
    expect(record.grants.readsSqlText).toBe(true);
    expect(gate.isDangerousQuery("SELECT 1; DROP TABLE t", engine)).toBe(true);
    expect(gate.isDangerousQuery("SELECT 1; SELECT 2", engine)).toBe(false);
  });

  test("asks about a run it cannot read, and says so", () => {
    const { engine } = textNotSqlEngine();
    const hidden = "SELECT '\\'; DELETE FROM t";
    expect(gate.hasUnreadableRun(hidden, engine)).toBe(true);
    expect(gate.isDangerousQuery(hidden, engine)).toBe(true);
  });
});

describe("a listed claim", () => {
  test("a row its register row grants decides alone is the whole answer, and a write asks where the grant is withheld", () => {
    const granted = confirmationCatalog(plantedEngineId(), namingDrop);
    expect(granted.record.grants.decidesAlone).toBe(true);
    // The row names no operation in an update, and its answer stands alone: the SQL reading is not asked.
    expect(gate.statementAsks("update t set a = 1", gate.readingOfRecord(granted.record))).toBe(false);
    // The control: the operation the row names asks.
    expect(gate.statementAsks("drop x", gate.readingOfRecord(granted.record))).toBe(true);
    // The same row with the grant withheld keeps the reading in front of it, and the write asks.
    const withheld = confirmationCatalog(plantedEngineId(), namingDrop, { grants: { decidesAlone: false } });
    expect(withheld.record.grants.decidesAlone).toBe(false);
    expect(gate.statementAsks("update t set a = 1", gate.readingOfRecord(withheld.record))).toBe(true);
    // The browser holds no package function, so its entry of the same engine asks about every statement.
    expect(gate.isDangerousQuery("update t set a = 1", granted.entry)).toBe(true);
  });

  test("a granted exempt form stays exempt, inside a block too, and a longer form that only begins with its words asks", () => {
    const sessions = [
      ["ALTER", "SESSION", "SET"],
      ["ALTER", "SESSION", "UNSET"],
    ];
    const granted = rowListedEngine(sessions, sessions);
    expect(granted.record.grants.confirmExemptForms).toEqual(sessions);
    expect(gate.isDangerousQuery("ALTER SESSION SET QUERY_TAG = 'x'", granted.engine)).toBe(false);
    expect(gate.isDangerousQuery("ALTER SESSION UNSET QUERY_TAG", granted.engine)).toBe(false);
    expect(gate.isDangerousQuery("BEGIN ALTER SESSION SET TIMEZONE = 'UTC'; END", granted.engine)).toBe(false);
    // An account object outlives the statement, so this form was never exempt.
    expect(gate.isDangerousQuery("ALTER SESSION POLICY p", granted.engine)).toBe(true);
  });

  // The case of a text that is not SQL left: MongoDB's move took the last legacy engine whose text is not SQL (backlog PP383 plants one).
});

describe("the readers of the verdict", () => {
  test("the editor's gate is the gate", () => {
    expect(editorGate.isDangerousQuery).toBe(gate.isDangerousQuery);
    expect(isDangerousQuery("DELETE FROM t", "libredb")).toBe(true);
    remove = installStandInVocabulary({});
    expect(isDangerousQuery("DROP TABLE t", STAND_IN_TYPE)).toBe(true);
  });
});

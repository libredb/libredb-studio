import { beforeAll, describe, expect, test } from "bun:test";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { confirmationReadByServer } from "@/lib/db/destructive-commands";
import type { ProviderCapabilities, TypedConfirmationAsk } from "@/lib/db/types";
import {
  analyzeStatement,
  confirmationVerdict,
  type ConfirmationVerdict,
  escalatedAsk,
  type OffsetRange,
  runsAsScript as entryRunsAsScript,
  type StatementAnalysis,
  statementVerdict,
  type StatementAnalysisInput,
  type StatementRoute,
  TYPED_NAME_MISSING_REFUSAL,
  type TypedConfirmation,
  typedConfirmationExpected,
  typedConfirmationFor,
} from "@/lib/editor/statement-analysis";
import { consoleTextOverLimit, type GateGrants, rowRefusal } from "@/lib/db/statement-language-row";
import type { ConfirmationReading, ProviderFunction } from "@libredb/provider-sdk/calls";
import {
  grantsWithoutGrammarDefect,
  readingOfEngine,
  readingOfRecord,
  type StatementReading,
  statementAsks,
  unreadableRun,
} from "@/lib/sql/dangerous-query";
import { cursorTarget, RunTargetRangeError, selectionTarget } from "@/lib/sql/run-target";
import { countCodeStatements } from "@/lib/sql/statement-splitter";
import type { GrammarFacts } from "@libredb/provider-sdk/manifest";
import {
  hasUnreadableRun,
  isDangerousQuery,
  readingOfType,
  runsAsScript,
  statementRefusal,
} from "../../helpers/browser-gate-by-type";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { grammarFromFacts } from "@/lib/db/sql-grammar";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { declaredSessionModel, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { PLANTED_GATE_IDS, plantedGateCatalog } from "../../helpers/planted-gate-catalog";
import { admittedManifest } from "../../helpers/package-catalog";
import {
  TRIGGER_BODY_SCRIPT,
  withBatchScript,
  withHashComment,
  withProceduralScript,
} from "../../helpers/planted-sql-grammar";
import { plantedSqlEngine, type PlantedSqlEngineOptions } from "../../helpers/planted-sql-engine";
import { confirmationCatalog, DROP_CONFIRMATION, namingDrop } from "../../helpers/planted-confirmation-readers";
import { answering } from "../../helpers/planted-redaction-readers";
import { counting } from "../../helpers/planted-request-readers";
import { standInRecord } from "../../helpers/stand-in-record";
import { STAND_IN_TYPE, standInCatalog } from "../../helpers/stand-in-vocabulary";

/**
 * One row per acceptance case of #2204, section 5 (the HTTP rows aside), with its expected answer as the issue states
 * it. Offsets are UTF-16 code units; a case with no `name` runs on a connection named "census".
 */
interface Case {
  readonly id: string;
  readonly type: string;
  readonly text: string;
  readonly selection: OffsetRange;
  readonly cursor: number;
  readonly name?: string;
  readonly expected: StatementAnalysis;
}

/** A caret at `cursor` with no selection. */
const at = (cursor: number) => ({ selection: { start: cursor, end: cursor }, cursor });
/** A selection of `[start, end)` with the caret at its end. */
const selected = (start: number, end: number) => ({ selection: { start, end }, cursor: end });

const NOTHING: StatementAnalysis = { decision: "nothing" };
const run = (statement: string, start: number, end: number, route: StatementRoute = "query"): StatementAnalysis => ({
  decision: "run",
  statement,
  range: { start, end },
  route,
});
const confirm = (
  statement: string,
  start: number,
  end: number,
  more: { route?: StatementRoute; unreadable?: boolean; typedConfirmation?: TypedConfirmation } = {},
): StatementAnalysis => ({
  decision: "confirm",
  statement,
  range: { start, end },
  route: more.route ?? "query",
  unreadable: more.unreadable ?? false,
  typedConfirmation: more.typedConfirmation ?? null,
});
const refuse = (statement: string, start: number, end: number, refusal: string): StatementAnalysis => ({
  decision: "refuse",
  statement,
  range: { start, end },
  refusal,
});

const TWO = "SELECT 1;\nDELETE FROM t;";
const NESTED = "/* a /* b */ ; DROP TABLE users; -- */ SELECT 1";
const NOTE = "SELECT 1;\n-- note";
/**
 * The texts of the stand-in's row on its record (tests/helpers/stand-in-record.ts), which every reading of the stand-in
 * below reads (`readingOf`): the row asks about one operation, `wipe`, a text ask of `/App/` before `WIPE_PREFIX`, a
 * text ask of `/a` before `WIPE_TWO`, and the connection's name before `WIPE_ALL`, a delete of every key. A typed ask is
 * a package's own reader's, which runs on the server, so the row is read on the stand-in's record, as the server reads
 * it. PostgreSQL's grammar reads each text as no write, so the row's asks are the whole answer.
 */
const WIPE_PREFIX = "wipe-prefix /App/";
const WIPE_TWO = "wipe-two /a/ /b/";
const WIPE_ALL = "wipe-all";
/** A connection name; the typed asks below expect it as it is written. */
const ORDERS = "orders";

const CASES: readonly Case[] = [
  // 5.1 Run target and routing.
  { id: "RT1", type: "postgres", text: TWO, ...at(19), expected: confirm("DELETE FROM t", 10, 23) },
  { id: "RT2", type: "postgres", text: TWO, ...at(3), expected: run("SELECT 1", 0, 8) },
  { id: "RT3", type: "postgres", text: TWO, ...at(9), expected: run("SELECT 1", 0, 8) },
  { id: "RT4", type: "postgres", text: `  ${TWO}`, ...at(0), expected: run("SELECT 1", 2, 10) },
  {
    id: "RT5",
    type: "postgres",
    text: TWO,
    ...selected(0, 24),
    expected: confirm(TWO, 0, 24, { route: "multi-query" }),
  },
  {
    id: "RT6",
    type: "postgres",
    text: "SELECT 1;  \nDELETE FROM t;",
    selection: { start: 9, end: 11 },
    cursor: 11,
    expected: run("SELECT 1", 0, 8),
  },
  { id: "RT7", type: "postgres", text: "SELECT 1;\n\nSELECT 2;", ...at(10), expected: run("SELECT 1", 0, 8) },
  {
    id: "RT8",
    type: "postgres",
    text: "SELECT '😀';\nDELETE FROM t;",
    ...at(22),
    expected: confirm("DELETE FROM t", 13, 26),
  },
  {
    id: "RT9",
    type: "postgres",
    text: "SELECT $$a;b$$;\nSELECT 2;",
    ...at(11),
    expected: run("SELECT $$a;b$$", 0, 14),
  },
  {
    id: "RT10",
    type: "postgres",
    text: "CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$;",
    ...at(64),
    expected: run("CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$", 0, 63),
  },
  { id: "RT25", type: "postgres", text: NESTED, ...at(46), expected: run(NESTED, 0, 47) },

  // 5.2 Nothing to run.
  { id: "N1", type: "postgres", text: NOTE, ...at(17), expected: NOTHING },
  { id: "N2", type: "postgres", text: "SELECT 1; -- note", ...at(17), expected: NOTHING },
  { id: "N3", type: "postgres", text: NOTE, ...selected(10, 17), expected: NOTHING },
  { id: "N4", type: "postgres", text: "", ...at(0), expected: NOTHING },
  { id: "N5", type: "postgres", text: "    ", ...at(2), expected: NOTHING },
  { id: "N6", type: "postgres", text: NOTE, ...selected(0, 17), expected: run(NOTE, 0, 17, "multi-query") },

  // 5.3 Write detection.
  {
    id: "W1",
    type: "postgres",
    text: "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
    ...at(52),
    expected: confirm("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", 0, 53),
  },
  {
    id: "W2",
    type: "postgres",
    text: "EXPLAIN ANALYZE DELETE FROM t",
    ...at(28),
    expected: confirm("EXPLAIN ANALYZE DELETE FROM t", 0, 29),
  },
  {
    id: "W3",
    type: "postgres",
    text: "EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1",
    ...at(44),
    expected: confirm("EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1", 0, 45),
  },
  {
    id: "W4",
    type: "postgres",
    text: "EXPLAIN DELETE FROM t",
    ...at(20),
    expected: run("EXPLAIN DELETE FROM t", 0, 21),
  },
  {
    id: "W5",
    type: "postgres",
    text: "WITH d AS (SELECT 1) SELECT * FROM d",
    ...at(35),
    expected: run("WITH d AS (SELECT 1) SELECT * FROM d", 0, 36),
  },
  {
    id: "W6",
    type: "postgres",
    text: "INSERT INTO t VALUES (1)",
    ...at(22),
    expected: run("INSERT INTO t VALUES (1)", 0, 24),
  },
  {
    id: "W7",
    type: "postgres",
    text: "CREATE TABLE x (a int)",
    ...at(13),
    expected: run("CREATE TABLE x (a int)", 0, 22),
  },
  { id: "W8", type: "postgres", text: "UPDATE t SET a = 1", ...at(17), expected: confirm("UPDATE t SET a = 1", 0, 18) },
  {
    id: "W9",
    type: "postgres",
    text: "SELECT * FROM t FOR UPDATE",
    ...at(26),
    expected: run("SELECT * FROM t FOR UPDATE", 0, 26),
  },
  {
    id: "W10",
    type: "postgres",
    text: "DO $$ BEGIN DELETE FROM t; END $$;\nSELECT 1;",
    ...at(34),
    expected: confirm("DO $$ BEGIN DELETE FROM t; END $$", 0, 33),
  },
  {
    id: "W11",
    type: "postgres",
    text: "SELECT 1 -- note\rDELETE FROM t",
    ...at(30),
    expected: confirm("SELECT 1 -- note\rDELETE FROM t", 0, 30, { unreadable: true }),
  },
  {
    id: "W12",
    type: "postgres",
    text: "SELECT 'abc",
    ...at(11),
    expected: confirm("SELECT 'abc", 0, 11, { unreadable: true }),
  },
  {
    id: "W13",
    type: "postgres",
    text: "SELECT 1; DROP TABLE x",
    ...selected(0, 22),
    expected: confirm("SELECT 1; DROP TABLE x", 0, 22, { route: "multi-query" }),
  },

  // 5.4 Engines whose text is not SQL: C15 had LibreDB as its last bundled subject, served by its provider package since
  // #3182, whose gate is its package's confirmation reader.
];

/**
 * Cases section 5 does not list, pinned beside it: what the review of the first pull request for #2204 measured. A caret
 * target that is an unclosed block comment holds no code. M1, the embedded store reading its text as SQL, had LibreDB as
 * its subject, served by its provider package since #3182.
 */
const MORE_CASES: readonly Case[] = [
  { id: "M2", type: "postgres", text: "SELECT 1;\n/* open", ...at(17), expected: NOTHING },
  { id: "M3", type: "postgres", text: "SELECT 1;\n/* a /* b */ DELETE FROM t", ...at(36), expected: NOTHING },
];

/**
 * Cases on the stand-in row, pinned beside section 5: a text ask, a name ask, and the name ask on a connection whose name
 * is empty, each the rule section 5's typed-confirmation cases state, on a row of this file's own.
 */
const STAND_IN_CASES: readonly Case[] = [
  {
    id: "S1",
    type: STAND_IN_TYPE,
    text: WIPE_PREFIX,
    ...at(17),
    name: ORDERS,
    expected: confirm(WIPE_PREFIX, 0, 17, { typedConfirmation: { type: "text", expected: "/App/" } }),
  },
  {
    id: "S2",
    type: STAND_IN_TYPE,
    text: WIPE_ALL,
    ...at(8),
    name: ORDERS,
    expected: confirm(WIPE_ALL, 0, 8, {
      typedConfirmation: { type: "connection-name", expected: ORDERS, targets: ["every key"] },
    }),
  },
  {
    id: "S3",
    type: STAND_IN_TYPE,
    text: WIPE_ALL,
    ...at(8),
    name: "",
    expected: refuse(WIPE_ALL, 0, 8, TYPED_NAME_MISSING_REFUSAL),
  },
];

const ALL_CASES: readonly Case[] = [...CASES, ...MORE_CASES, ...STAND_IN_CASES];

/**
 * The cases whose target holds no code: the web editor sends it, where `analyzeStatement` answers nothing to run, the
 * divergence backlog U200 records. Where the target is an unclosed comment (M2, M3), the web asks first,
 * with the notice that part of it could not be read. RT23, whose target is the rest of a flat block comment, runs on a
 * planted package engine (`HASH_COMMENT_CASES`), outside this comparison.
 */
const NO_CODE_TARGETS: readonly string[] = ["N1", "N2", "N3", "N4", "N5", "M2", "M3"];

/**
 * The cases the web editor's own composition is compared on: every case but the stand-in's, whose row is read on the
 * stand-in's record, as the server reads a package's own reader; the browser holds no package code, so the web editor
 * has no typed ask of that row to compose and sends the run to the server's gate instead.
 */
const WEB_CASES: readonly Case[] = ALL_CASES.filter((c) => c.type !== STAND_IN_TYPE);

/**
 * The editor language every case analyses its text in: each case pins the analysis under SQL. A target read in another
 * editor language is held by the analysis route's package engine tests
 * (tests/api/db/statement-analyze-package-engine.test.ts) and the VS Code channel's query/target cases.
 */
const SQL_EDITOR = "sql" as const;

/**
 * Each engine's capabilities from its real provider, built without connecting as `POST /api/db/provider-meta` builds
 * it, so no fixture here can drift from a shipped declaration.
 */
const capabilitiesOf = new Map<string, ProviderCapabilities>();
/** The server's reading of the stand-in's record with this file's row. */
const STAND_IN_READING = readingOfRecord(
  standInRecord({
    operations: new Set(["wipe"]),
    read: (text) => (text.startsWith("wipe") ? ["wipe"] : []),
    typedConfirmation: (text) => {
      if (text === WIPE_PREFIX) return { type: "text", text: "/App/" };
      if (text === WIPE_TWO) return { type: "text", text: "/a" };
      if (text === WIPE_ALL) return { type: "connection-name", targets: ["every key"] };
      return undefined;
    },
  }),
);
/** The reading of `type`: the stand-in's record's with this file's row, or the browser's reading of its entry. */
const readingOf = (type: string): StatementReading => (type === STAND_IN_TYPE ? STAND_IN_READING : readingOfType(type));
/**
 * PostgreSQL's record as the server serves it from its provider package's committed manifest (#3177), and the stand-in's
 * as the stand-in's catalog serves it (tests/helpers/stand-in-vocabulary.ts): each case reads its record's reading and
 * grammar and the capabilities `POST /api/db/provider-meta` answers from it, since no legacy engine is left (#3182).
 */
const SERVED = standInCatalog().server;
const POSTGRES_RECORD = SERVED.engines.get("postgres") as EngineRecord;
/** The record of `type` in the stand-in's catalog. */
const recordOf = (type: string): EngineRecord => {
  const record = SERVED.engines.get(type);
  if (record === undefined) throw new Error(`the stand-in's catalog serves no ${type}`);
  return record;
};
/** The grammar of `type`'s record. */
const grammarOf = (type: string) => recordOf(type).statementGrammar as SqlGrammar;
beforeAll(() => {
  for (const type of new Set(ALL_CASES.map((c) => c.type))) {
    const record = recordOf(type);
    capabilitiesOf.set(type, recordCapabilities(record, declaredSessionModel(record), servedPackage(record).session));
  }
});

function inputOf(c: Case): StatementAnalysisInput {
  const capabilities = capabilitiesOf.get(c.type);
  if (capabilities === undefined) throw new Error(`no capabilities were read for ${c.type}`);
  return {
    text: c.text,
    selection: c.selection,
    cursor: c.cursor,
    reading: c.type === "postgres" ? readingOfRecord(POSTGRES_RECORD) : readingOf(c.type),
    capabilities,
    editorLanguage: SQL_EDITOR,
    connectionName: c.name ?? "census",
  };
}

/**
 * The cases of section 5 that read PL/SQL units and SQL*Plus's `/` line on an engine whose statements take no
 * terminator, each run on a planted package engine whose grammar and statement facts state them (the describe
 * "analyzeStatement of a package engine's reading"): no engine Studio bundles states either since Oracle moved into its
 * provider package.
 */
const PROCEDURAL_CASES: readonly Omit<Case, "type">[] = [
  { id: "RT16", text: "SELECT 1 FROM dual;", ...at(16), expected: run("SELECT 1 FROM dual", 0, 18) },
  {
    id: "RT17",
    text: "SELECT 1 FROM dual;",
    ...selected(0, 19),
    expected: run("SELECT 1 FROM dual", 0, 19),
  },
  {
    id: "RT18",
    text: "SELECT 1 FROM dual;\nSELECT 2 FROM dual;",
    ...selected(0, 39),
    expected: run("SELECT 1 FROM dual;\nSELECT 2 FROM dual;", 0, 39, "multi-query"),
  },
  {
    id: "RT19",
    text: "BEGIN\n  DELETE FROM t;\nEND;\n/\nSELECT 1 FROM dual",
    ...at(22),
    expected: confirm("BEGIN\n  DELETE FROM t;\nEND;", 0, 27),
  },
  {
    id: "RT20",
    text: "SELECT 1 FROM dual;",
    ...selected(0, 19),
    expected: run("SELECT 1 FROM dual", 0, 19),
  },
];

/** The planted package engine the procedural cases run on: a procedural script, and statements that take no terminator. */
function proceduralEngine() {
  return plantedSqlEngine({
    edit: (planted) => {
      withProceduralScript(planted.sqlText.grammar as Record<string, unknown>);
      planted.sqlStatements = {
        identifierQuoting: null,
        terminator: "none",
        previewTimeWindow: null,
        selectRowBound: "limit",
        constantPredicate: true,
        multiRowInsert: true,
        countExpression: "COUNT(*)",
        requestFunctions: null,
      };
    },
  });
}

/**
 * The cases of section 5 that read a script run in batches between GO lines, each run on a planted package engine whose
 * grammar states one (the describe "analyzeStatement of a package engine's reading"): no engine Studio bundles states a
 * batch script since SQL Server moved into its provider package.
 */
const BATCH_CASES: readonly Omit<Case, "type">[] = [
  {
    id: "RT11",
    text: "CREATE PROCEDURE p AS BEGIN SELECT 1; DELETE FROM t; END\nGO\nSELECT 2",
    ...at(47),
    expected: confirm("CREATE PROCEDURE p AS BEGIN SELECT 1; DELETE FROM t; END", 0, 56, { route: "multi-query" }),
  },
  {
    id: "RT12",
    text: "SELECT 1; DELETE FROM t\nGO\nSELECT 2",
    ...at(3),
    expected: run("SELECT 1", 0, 8),
  },
  { id: "RT13", text: "SELECT 1\nGO", ...at(7), expected: run("SELECT 1", 0, 8) },
  {
    id: "RT14",
    text: "SELECT 1\nGO",
    ...selected(0, 11),
    expected: run("SELECT 1\nGO", 0, 11, "multi-query"),
  },
  {
    id: "RT15",
    text: "MERGE INTO t USING s ON 1 = 1 WHEN MATCHED THEN DELETE;",
    ...at(55),
    expected: confirm("MERGE INTO t USING s ON 1 = 1 WHEN MATCHED THEN DELETE;", 0, 55),
  },
];

/**
 * The cases of section 5 that read a `#` comment, a flat block comment or a `DELIMITER` script, each run on a planted
 * package engine whose grammar reads `#` as a comment and ends a block comment at its first closer (the describe
 * "analyzeStatement of a package engine's reading"): no engine Studio bundles reads them so since MySQL moved into its
 * provider package.
 */
const HASH_COMMENT_CASES: readonly Omit<Case, "type">[] = [
  {
    id: "RT21",
    text: "DELIMITER //\nCREATE PROCEDURE p() BEGIN DELETE FROM t; END //\nDELIMITER ;\nCALL p();",
    ...at(79),
    expected: run("CALL p()", 74, 82),
  },
  {
    id: "RT22",
    text: "DELIMITER //\nCREATE PROCEDURE p() BEGIN DELETE FROM t; END //\nDELIMITER ;",
    ...selected(0, 73),
    expected: run("DELIMITER //\nCREATE PROCEDURE p() BEGIN DELETE FROM t; END //\nDELIMITER ;", 0, 73, "multi-query"),
  },
  { id: "RT23", text: NESTED, ...at(46), expected: NOTHING },
  {
    id: "RT24",
    text: NESTED,
    ...selected(0, 47),
    expected: confirm(NESTED, 0, 47, { route: "multi-query" }),
  },
  {
    id: "W14",
    text: "SELECT 1 # DELETE FROM t\n",
    ...at(25),
    expected: run("SELECT 1 # DELETE FROM t", 0, 24),
  },
];

describe("control 3.47: analyzeStatement", () => {
  test("the table holds the 46 cases of section 5 that are not about HTTP and not one engine's own, each id once", () => {
    // W15, a trigger body, the batch cases (`BATCH_CASES`), the `#` comment cases (`HASH_COMMENT_CASES`) and the
    // procedural cases (`PROCEDURAL_CASES`) run on a package engine whose grammar reads one (the
    // describe "analyzeStatement of a package engine's reading"). The thirteen cases that are one engine's own (N7, C1 to C5, and C8 to C14) run in that
    // engine's own statement-analysis test under tests/unit/db/, which its switch removes with it; the rules C8 to C14
    // stated are held here on the stand-in row (S1 to S3). C6 and C7, MongoDB's commands, left with MongoDB's move into
    // its provider package, whose confirmation tests hold its verdicts. C15, LibreDB's, left with LibreDB's move (#3182).
    const ids = [
      ...CASES.map((c) => c.id),
      ...BATCH_CASES.map((c) => c.id),
      ...HASH_COMMENT_CASES.map((c) => c.id),
      ...PROCEDURAL_CASES.map((c) => c.id),
      "W15",
    ];
    expect(ids.length).toBe(46);
    expect(new Set(ids).size).toBe(46);
  });

  test.each(ALL_CASES.map((c) => [c.id, c] as const))("%s", (_id, c) => {
    expect(analyzeStatement(inputOf(c))).toStrictEqual(c.expected);
  });

  test("a name-typed confirmation on a connection with no name is refused with its own sentence", () => {
    expect(TYPED_NAME_MISSING_REFUSAL).toBe(
      "This statement is confirmed by typing the connection's name, and this connection has no name, so it cannot run.",
    );
    const s2 = ALL_CASES.find((c) => c.id === "S2") as Case;
    expect(analyzeStatement({ ...inputOf(s2), connectionName: undefined })).toStrictEqual(
      refuse(WIPE_ALL, 0, 8, TYPED_NAME_MISSING_REFUSAL),
    );
  });

  test("analyzeStatement refuses a reading with no grammar as a host defect, naming the engine", () => {
    // The analysis serves an engine whose declaration states SQL text, whose record holds a grammar; a reading without
    // one is the host's defect, raised before anything is read, never read as some other grammar.
    const rt1 = inputOf(CASES[0]);
    const grammarless: StatementReading = {
      engine: "acmenogrammar",
      row: null,
      grammar: null,
      grants: { reviewedGrammar: false, readsSqlText: true, confirmExemptForms: [], decidesAlone: false },
      explainReading: "either",
    };
    expect(() => analyzeStatement({ ...rt1, reading: grammarless })).toThrow(
      'The engine "acmenogrammar"\'s reading holds no SQL grammar, so its statement cannot be analysed: a host defect, since only an engine whose declaration states SQL text is analysed.',
    );
  });

  test("throws the run target's RangeError, with its sentence, on offsets it cannot honour", () => {
    const rt1 = inputOf(CASES[0]);
    expect(() => analyzeStatement({ ...rt1, selection: { start: 5, end: 2 } })).toThrow(RunTargetRangeError);
    expect(() => analyzeStatement({ ...rt1, selection: { start: 5, end: 2 } })).toThrow(
      "run target: selection [5, 2) is not within a text of length 24",
    );
    expect(() => analyzeStatement({ ...rt1, selection: { start: 0, end: 0 }, cursor: 99 })).toThrow(
      "run target: cursor 99 is not within a text of length 24",
    );
  });
});

/**
 * What the web editor decides for the same input, composed from the exported parts the way it calls them: the target
 * as `QueryEditor.tsx`'s `getEffectiveQuery` picks it (a non-blank selection through `selectionTarget`, then the
 * caret's statement through `cursorTarget`, then the whole text); the refusal, then the confirmation gate, as
 * `use-query-execution.ts` asks them of that text; its route; and the typed value and the unreadable notice as
 * `QuerySafetyDialog` reads them. The browser's row of an engine states no typed ask, so the web editor's dialog draws a
 * typed field only for the connection's environment, which these cases do not set. Nothing here decides "nothing": the
 * web editor has no such step.
 */
type WebDecision = StatementAnalysis;

function webDecision(c: Case, capabilities: ProviderCapabilities): WebDecision {
  const rule = {
    editorLanguage: SQL_EDITOR,
    statementTerminator: capabilities.statementTerminator,
    grammar: grammarOf(c.type),
  };
  let statement = c.text;
  let range: OffsetRange = { start: 0, end: c.text.length };
  const selection = selectionTarget(c.text.slice(c.selection.start, c.selection.end), rule);
  const current = selection === null ? cursorTarget(c.text, c.cursor, rule) : null;
  if (selection !== null) {
    statement = selection;
    range = { start: c.selection.start, end: c.selection.end };
  } else if (current !== null) {
    statement = current.sql;
    range = { start: current.start, end: current.end };
  }
  const refusal = statementRefusal(statement, c.type);
  if (refusal !== undefined) return { decision: "refuse", statement, range, refusal };
  const route = runsAsScript(statement, c.type, capabilities.queryLanguage) ? "multi-query" : "query";
  if (!isDangerousQuery(statement, c.type)) return { decision: "run", statement, range, route };
  return {
    decision: "confirm",
    statement,
    range,
    route,
    unreadable: hasUnreadableRun(statement, c.type),
    typedConfirmation: null,
  };
}

describe("analyzeStatement and the web editor's own composition", () => {
  test("the cases that answer nothing to run are exactly the ones whose target holds no code", () => {
    expect(ALL_CASES.filter((c) => c.expected.decision === "nothing").map((c) => c.id)).toEqual([...NO_CODE_TARGETS]);
  });

  test.each(WEB_CASES.map((c) => [c.id, c] as const))("%s decides as the web editor does", (id, c) => {
    const input = inputOf(c);
    const web = webDecision(c, input.capabilities);
    if (!NO_CODE_TARGETS.includes(id)) {
      expect<WebDecision>(analyzeStatement(input)).toStrictEqual(web);
      return;
    }
    // The recorded divergence: the web editor sends a target that holds no code, asking first only where part of it
    // could not be read.
    expect(analyzeStatement(input)).toStrictEqual(NOTHING);
    if (web.decision === "confirm") expect(web.unreadable).toBe(true);
    else expect(web.decision).toBe("run");
    const sent = web.decision === "run" || web.decision === "confirm" ? web.statement : undefined;
    expect(sent).toBeDefined();
    expect(countCodeStatements(sent as string, grammarOf(c.type))).toBe(0);
  });

  test("an unclosed comment is the no-code target the web asks about before it sends it", () => {
    const asked = ALL_CASES.filter((c) => NO_CODE_TARGETS.includes(c.id)).filter(
      (c) => webDecision(c, inputOf(c).capabilities).decision === "confirm",
    );
    expect(asked.map((c) => c.id)).toEqual(["M2", "M3"]);
  });
});

describe("runsAsScript", () => {
  test("a text of more than one statement runs as a script", () => {
    expect(runsAsScript("SELECT 1; SELECT 2", "postgres", "sql")).toBe(true);
  });

  test("one statement written with a separator line runs as a script, which strips the line", () => {
    expect(entryRunsAsScript("SELECT 1 FROM dual\n/", proceduralEngine().engine, "sql")).toBe(true);
  });

  test("one statement runs on the single-statement route", () => {
    expect(runsAsScript("SELECT 1", "postgres", "sql")).toBe(false);
    expect(runsAsScript("SELECT 1;", "postgres", "sql")).toBe(false);
  });

  test("a type whose vocabulary bounds its console text never runs as a script, whatever language is passed", () => {
    // The web passes "sql" while the provider's metadata is still loading, and the bound is static. A planted package
    // engine whose statement language states the bound; the control is the same engine stating none.
    const bounded = confirmationCatalog("acmeboundedtext", namingDrop as ProviderFunction, {
      confirmation: { ...DROP_CONFIRMATION, maxTextBytes: 4096 },
    }).entry;
    const unbounded = confirmationCatalog("acmeunboundedtext", namingDrop as ProviderFunction).entry;
    expect(entryRunsAsScript("SELECT 1; SELECT 2", unbounded, "sql")).toBe(true);
    expect(entryRunsAsScript("SELECT 1; SELECT 2", bounded, "sql")).toBe(false);
  });

  test("a text in a query language other than SQL never runs as a script", () => {
    expect(runsAsScript("SELECT 1; SELECT 2", "postgres", "json")).toBe(false);
  });

  test("an engine whose entry serves no grammar is never cut into a script in the browser, and one whose entry serves its grammar is cut under it", () => {
    // A package engine states SQL text; where no register row reviewed its grammar its entry serves none, so its whole
    // text goes to the single-statement route rather than to a split under a grammar it was not declared with.
    const planted = plantedGateCatalog();
    expect(readingOfEngine(planted.entry("sql")).grammar).toBeNull();
    expect(entryRunsAsScript("SELECT 1; SELECT 2", planted.entry("sql"), "sql")).toBe(false);
    // Where its row reviewed the grammar, the entry serves it, and the text is cut under it.
    expect(readingOfEngine(planted.entry("sqlReviewed")).grammar).not.toBeNull();
    expect(entryRunsAsScript("SELECT 1; SELECT 2", planted.entry("sqlReviewed"), "sql")).toBe(true);
    expect(entryRunsAsScript("SELECT 1", planted.entry("sqlReviewed"), "sql")).toBe(false);
    expect(entryRunsAsScript("SELECT 'a;b'", planted.entry("sqlReviewed"), "sql")).toBe(false);
  });
});

describe("control 3.47: typedConfirmationExpected", () => {
  const NAME_ASK: TypedConfirmationAsk = { type: "connection-name", targets: ["every key"] };

  test("a text ask expects its own text, whatever the connection is called", () => {
    expect(typedConfirmationExpected({ type: "text", text: "/App/" }, ORDERS)).toBe("/App/");
    expect(typedConfirmationExpected({ type: "text", text: "/App/" }, undefined)).toBe("/App/");
  });

  test("a name ask expects the connection's name, exactly as it is written", () => {
    expect(typedConfirmationExpected(NAME_ASK, ORDERS)).toBe(ORDERS);
    expect(typedConfirmationExpected(NAME_ASK, " Orders ")).toBe(" Orders ");
  });

  test("a name ask with an empty name or no name expects nothing, so no field can confirm it", () => {
    expect(typedConfirmationExpected(NAME_ASK, "")).toBeUndefined();
    expect(typedConfirmationExpected(NAME_ASK, undefined)).toBeUndefined();
  });
});

describe("control 3.47: confirmationVerdict", () => {
  test("answers run for a read", () => {
    expect(confirmationVerdict("SELECT 1", readingOfType("postgres"), "census")).toStrictEqual({ decision: "run" });
  });

  test("answers confirm for a write", () => {
    expect(confirmationVerdict("DELETE FROM t", readingOfType("postgres"), "census")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
  });

  test("says an unreadable run is unreadable", () => {
    // #297: in `E'\'` PostgreSQL reads `\'` as an escaped quote, so the literal never closes and the DELETE is inside it.
    expect(confirmationVerdict("SELECT E'\\'; DELETE FROM t", readingOfType("postgres"), "census")).toStrictEqual({
      decision: "confirm",
      unreadable: true,
      typedConfirmation: null,
    });
  });

  test("answers confirm for a read whose executable comment the server runs as code", () => {
    for (const sql of [
      "SELECT 1 /*! ; DROP TABLE t */",
      "SELECT 1 /*!80000 ; DELETE FROM t */",
      "SELECT 1 /*M! ; DELETE FROM t */",
      "SELECT * FROM t /*! INTO OUTFILE '/tmp/x' */",
      "/*! CREATE TABLE x AS */ SELECT 1",
      "SELECT 1 --/*! 1 INTO OUTFILE '/tmp/x' */",
      "SELECT 1 --/*! ; DELETE FROM t */",
      "SELECT $a$ /*! INTO OUTFILE '/tmp/x' */ FROM t WHERE $a$ = 1",
      "SELECT 1 /*T! , sleep(1) */",
      "SELECT 1 /*T![auto_rand] , sleep(1) */",
    ]) {
      const asked: ConfirmationVerdict = { decision: "confirm", unreadable: false, typedConfirmation: null };
      expect([sql, confirmationVerdict(sql, readingOfType("mysql"), "census")]).toStrictEqual([sql, asked]);
      expect([sql, statementVerdict(sql, readingOfType("mysql"), "census")]).toStrictEqual([sql, asked]);
    }
    expect(confirmationVerdict("SELECT 1 /*m! ; DELETE FROM t */", readingOfType("mysql"), "census")).toStrictEqual({
      decision: "run",
    });
    expect(confirmationVerdict("SELECT /*+ SET_VAR(x=1) */ 1", readingOfType("mysql"), "census")).toStrictEqual({
      decision: "run",
    });
    expect(confirmationVerdict("SELECT 1 /* x */", readingOfType("mysql"), "census")).toStrictEqual({
      decision: "run",
    });
  });

  test("carries the row's typed confirmation", () => {
    expect(confirmationVerdict(WIPE_PREFIX, STAND_IN_READING, ORDERS)).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "text", expected: "/App/" },
    });
    expect(confirmationVerdict(WIPE_ALL, STAND_IN_READING, ORDERS)).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: ORDERS, targets: ["every key"] },
    });
  });

  test("refuses a connection-name ask on a nameless connection", () => {
    expect(confirmationVerdict(WIPE_ALL, STAND_IN_READING, "")).toStrictEqual({
      decision: "refuse",
      refusal: TYPED_NAME_MISSING_REFUSAL,
    });
    expect(confirmationVerdict(WIPE_ALL, STAND_IN_READING, undefined)).toStrictEqual({
      decision: "refuse",
      refusal: TYPED_NAME_MISSING_REFUSAL,
    });
  });

  test("confirmationVerdict reads the reading it is handed and never a type: a row in the reading decides, whatever the engine's type", () => {
    // A row of the test's own, naming the statement's first word, and asking about SELECT.
    const firstWord: DestructiveVocabulary = {
      operations: new Set(["SELECT"]),
      read: (text) => [text.trim().split(/\s+/)[0].toUpperCase()],
      decidesAlone: false,
    };
    // PostgreSQL's reading as the browser reads its entry, served from its provider package since #3177: its register
    // row reviewed the grammar, so its explain claim is read as declared, as the legacy gate read it.
    const served = readingOfType("postgres");
    expect(served.row).toBeNull();
    expect(served.grammar).toEqual(grammarOf("postgres"));
    expect(served.explainReading).toBe("declared");
    const postgres: StatementReading = { ...served, explainReading: "declared" };
    const reading: StatementReading = { ...postgres, row: firstWord };

    // The engine's type has no row and reads a SELECT as a read; the reading's row asks about it.
    expect(isDangerousQuery("SELECT 1", "postgres")).toBe(false);
    expect(confirmationVerdict("SELECT 1", postgres, "census")).toStrictEqual({ decision: "run" });
    expect(confirmationVerdict("SELECT 1", reading, "census")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    // A statement the row names no listed operation of runs, and a SQL write still asks beside the row.
    expect(confirmationVerdict("VALUES (1)", reading, "census")).toStrictEqual({ decision: "run" });
    expect(confirmationVerdict("DELETE FROM t", reading, "census")).toMatchObject({ decision: "confirm" });

    // The explain claim is read as the reading says: PostgreSQL's grammar declares that EXPLAIN ANALYZE executes, so a
    // planned write runs under the declared value and asks where the reading takes either value.
    expect(grammarOf("postgres").explainExecutesWithAnalyze).toBe(true);
    expect(confirmationVerdict("EXPLAIN UPDATE t SET x = 1", postgres, "census")).toStrictEqual({ decision: "run" });
    expect(
      confirmationVerdict("EXPLAIN UPDATE t SET x = 1", { ...postgres, explainReading: "either" }, "census"),
    ).toStrictEqual({ decision: "confirm", unreadable: false, typedConfirmation: null });
    for (const explainReading of ["declared", "either"] as const) {
      expect([
        explainReading,
        confirmationVerdict("EXPLAIN ANALYZE DELETE FROM t", { ...postgres, explainReading }, "census"),
      ]).toMatchObject([explainReading, { decision: "confirm" }]);
    }
  });

  test("analyzeStatement answers what confirmationVerdict answers for the sent statement", () => {
    const compared = ALL_CASES.filter((c) => {
      const analysis = analyzeStatement(inputOf(c));
      return analysis.decision !== "nothing" && statementRefusal(analysis.statement, c.type) === undefined;
    });
    expect(compared.length).toBeGreaterThan(0);
    for (const c of compared) {
      const analysis = analyzeStatement(inputOf(c));
      if (analysis.decision === "nothing") throw new Error(`${c.id} has nothing to run`);
      const verdict = confirmationVerdict(analysis.statement, readingOf(c.type), c.name ?? "census");
      if (analysis.decision === "run") expect(verdict).toStrictEqual({ decision: "run" });
      else if (analysis.decision === "refuse") {
        expect(verdict).toStrictEqual({ decision: "refuse", refusal: analysis.refusal });
      } else {
        expect(verdict).toStrictEqual({
          decision: "confirm",
          unreadable: analysis.unreadable,
          typedConfirmation: analysis.typedConfirmation,
        });
      }
    }
  });
});

describe("control 3.47: statementVerdict", () => {
  test("statementVerdict answers the row's refusal first, the text bound before the row's own sentence, then the confirmation verdict", () => {
    // The planted reader refuses a text of more than one line, asks for a typed key beside `drop` for `drop all`, names
    // `drop` for any other text starting with `drop`, and names nothing otherwise.
    const sentence = `refused ${crypto.randomUUID()}`;
    const key = `/keys/${crypto.randomUUID().slice(0, 8)}`;
    const reader = (text: string): ConfirmationReading => {
      if (text.includes("\n")) return { kind: "refusal", sentence };
      if (text.startsWith("drop all")) {
        return { kind: "operations", operations: ["drop"], typed: { type: "text", text: key } };
      }
      return namingDrop(text);
    };
    const counted = counting(reader as ProviderFunction);
    const { record } = confirmationCatalog("acmeverdictorder", counted.reader as ProviderFunction, {
      confirmation: { ...DROP_CONFIRMATION, maxTextBytes: 32 },
    });
    const reading = readingOfRecord(record);

    // A 40 byte text the reader would refuse as well: the declared bound answers, and the reader is never handed it.
    const oversize = `drop\n${"x".repeat(35)}`;
    expect(new TextEncoder().encode(oversize).length).toBe(40);
    const bound = consoleTextOverLimit(oversize, 32);
    if (bound === undefined) throw new Error("the 40 byte text is under the 32 byte bound");
    expect(statementVerdict(oversize, reading, "Keys")).toStrictEqual({ decision: "refuse", refusal: bound });
    expect(counted.calls).toHaveLength(0);

    expect(statementVerdict("read a\nread b", reading, "Keys")).toStrictEqual({
      decision: "refuse",
      refusal: sentence,
    });
    expect(statementVerdict("drop all", reading, "Keys")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "text", expected: key },
    });
    expect(statementVerdict("drop x", reading, "Keys")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    expect(statementVerdict("read x", reading, "Keys")).toStrictEqual({ decision: "run" });
    expect(counted.calls.map((call) => call.args[0])).toEqual(["read a\nread b", "drop all", "drop x", "read x"]);
  });
});

describe("control 3.47: the connection's environment", () => {
  const OTHER_ENVIRONMENTS = ["staging", "development", "local", "other", undefined] as const;

  test("a write on a production connection asks for the connection's name", () => {
    const name = crypto.randomUUID();
    expect(confirmationVerdict("DELETE FROM t", readingOfType("postgres"), name, "production")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: name, targets: [] },
    });
  });

  test("a read on a production connection runs", () => {
    expect(confirmationVerdict("SELECT 1", readingOfType("postgres"), crypto.randomUUID(), "production")).toStrictEqual(
      {
        decision: "run",
      },
    );
  });

  test("an unreadable run on production asks for the name and stays unreadable", () => {
    const name = crypto.randomUUID();
    expect(
      confirmationVerdict("SELECT E'\\'; DELETE FROM t", readingOfType("postgres"), name, "production"),
    ).toStrictEqual({
      decision: "confirm",
      unreadable: true,
      typedConfirmation: { type: "connection-name", expected: name, targets: [] },
    });
  });

  test("a row's text ask becomes the name on production, its text the one target", () => {
    const name = crypto.randomUUID();
    expect(confirmationVerdict(WIPE_TWO, STAND_IN_READING, name, "production")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: name, targets: ["/a"] },
    });
  });

  test("a row's name ask keeps its targets on production", () => {
    const name = crypto.randomUUID();
    expect(confirmationVerdict(WIPE_ALL, STAND_IN_READING, name, "production")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: name, targets: ["every key"] },
    });
  });

  test("a write on a nameless production connection is refused", () => {
    for (const name of ["", undefined]) {
      expect(confirmationVerdict("DELETE FROM t", readingOfType("postgres"), name, "production")).toStrictEqual({
        decision: "refuse",
        refusal: TYPED_NAME_MISSING_REFUSAL,
      });
    }
  });

  test("every other environment answers as before", () => {
    const statements: ReadonlyArray<readonly [string, string]> = [
      ["SELECT 1", "postgres"],
      ["DELETE FROM t", "postgres"],
      ["SELECT E'\\'; DELETE FROM t", "postgres"],
      [WIPE_TWO, STAND_IN_TYPE],
      [WIPE_PREFIX, STAND_IN_TYPE],
      [WIPE_ALL, STAND_IN_TYPE],
    ];
    for (const environment of OTHER_ENVIRONMENTS) {
      for (const [statement, type] of statements) {
        for (const name of [ORDERS, "", undefined]) {
          expect(confirmationVerdict(statement, readingOf(type), name, environment)).toStrictEqual(
            confirmationVerdict(statement, readingOf(type), name),
          );
        }
      }
    }
  });

  test("analyzeStatement answers the production ask when given the environment", () => {
    const capabilities = capabilitiesOf.get("postgres");
    if (capabilities === undefined) throw new Error("no capabilities were read for postgres");
    const name = crypto.randomUUID();
    const input: StatementAnalysisInput = {
      text: "DELETE FROM t",
      ...at(0),
      reading: readingOfType("postgres"),
      capabilities,
      editorLanguage: SQL_EDITOR,
      connectionName: name,
    };
    expect(analyzeStatement({ ...input, connectionEnvironment: "production" })).toStrictEqual(
      confirm("DELETE FROM t", 0, 13, {
        typedConfirmation: { type: "connection-name", expected: name, targets: [] },
      }),
    );
    expect(analyzeStatement(input)).toStrictEqual(confirm("DELETE FROM t", 0, 13));
    expect(analyzeStatement({ ...input, connectionEnvironment: "staging" })).toStrictEqual(
      confirm("DELETE FROM t", 0, 13),
    );
  });

  test("escalatedAsk reads no statement", () => {
    const textAsk: TypedConfirmationAsk = { type: "text", text: "/a" };
    const nameAsk: TypedConfirmationAsk = { type: "connection-name", targets: ["every key"] };
    expect(escalatedAsk(textAsk, "production")).toStrictEqual({ type: "connection-name", targets: ["/a"] });
    expect(escalatedAsk(nameAsk, "production")).toStrictEqual({ type: "connection-name", targets: ["every key"] });
    expect(escalatedAsk(undefined, "production")).toStrictEqual({ type: "connection-name", targets: [] });
    for (const environment of OTHER_ENVIRONMENTS) {
      expect(escalatedAsk(textAsk, environment)).toBe(textAsk);
      expect(escalatedAsk(nameAsk, environment)).toBe(nameAsk);
      expect(escalatedAsk(undefined, environment)).toBeUndefined();
    }
  });

  test("typedConfirmationFor answers the verdict's typed confirmation, and undefined where the name is missing", () => {
    const name = crypto.randomUUID();
    expect(typedConfirmationFor(name, "production")).toStrictEqual({
      type: "connection-name",
      expected: name,
      targets: [],
    });
    expect(typedConfirmationFor(name, "development")).toBeNull();
    expect(typedConfirmationFor("", "production")).toBeUndefined();
  });
});

describe("control 3.47: analyzeStatement of a package engine's reading", () => {
  test.each(BATCH_CASES.map((c) => [c.id, c] as const))("%s: under a batch script grammar", (_id, c) => {
    const { engine, capabilities } = plantedSqlEngine({
      edit: (planted) => withBatchScript(planted.sqlText.grammar as Record<string, unknown>),
    });
    expect(
      analyzeStatement({
        text: c.text,
        selection: c.selection,
        cursor: c.cursor,
        reading: readingOfEngine(engine),
        capabilities,
        editorLanguage: SQL_EDITOR,
        connectionName: c.name ?? "census",
      }),
    ).toStrictEqual(c.expected);
  });

  test.each(HASH_COMMENT_CASES.map((c) => [c.id, c] as const))("%s: under a `#` comment grammar", (_id, c) => {
    const { engine, capabilities } = plantedSqlEngine({
      edit: (planted) => withHashComment(planted.sqlText.grammar as Record<string, unknown>),
    });
    expect(
      analyzeStatement({
        text: c.text,
        selection: c.selection,
        cursor: c.cursor,
        reading: readingOfEngine(engine),
        capabilities,
        editorLanguage: SQL_EDITOR,
        connectionName: c.name ?? "census",
      }),
    ).toStrictEqual(c.expected);
  });

  test.each(PROCEDURAL_CASES.map((c) => [c.id, c] as const))(
    "%s: under a procedural script grammar on an engine whose statements take no terminator",
    (_id, c) => {
      const { engine, capabilities } = proceduralEngine();
      expect(
        analyzeStatement({
          text: c.text,
          selection: c.selection,
          cursor: c.cursor,
          reading: readingOfEngine(engine),
          capabilities,
          editorLanguage: SQL_EDITOR,
          connectionName: c.name ?? "census",
        }),
      ).toStrictEqual(c.expected);
    },
  );

  test("W15: a trigger body is one statement to run", () => {
    // The engine's grammar reads a trigger body, so the `;` inside it ends no statement and the caret after the
    // trigger's own `;` targets the whole trigger, whose inner DELETE is the body's, not a statement of its own.
    const { engine, capabilities } = plantedSqlEngine({
      edit: (planted) => {
        (planted.sqlText.grammar as Record<string, unknown>).script = TRIGGER_BODY_SCRIPT;
      },
    });
    const text = "CREATE TRIGGER tr AFTER INSERT ON t BEGIN DELETE FROM u; END;";
    expect(
      analyzeStatement({
        text,
        ...at(61),
        reading: readingOfEngine(engine),
        capabilities,
        editorLanguage: SQL_EDITOR,
        connectionName: "census",
      }),
    ).toStrictEqual(run("CREATE TRIGGER tr AFTER INSERT ON t BEGIN DELETE FROM u; END", 0, 60));
  });

  test("a package engine's stated terminator has a one-statement selection read through the splitter", () => {
    const analysed = (edit: PlantedSqlEngineOptions["edit"]) => {
      const { engine, capabilities } = plantedSqlEngine({ edit });
      const text = "SELECT 1;";
      // The selection rule the web editor applies first (`getEffectiveQuery` in QueryEditor.tsx), then the gate.
      const rule = {
        editorLanguage: SQL_EDITOR,
        statementTerminator: capabilities.statementTerminator,
        grammar: readingOfEngine(engine).grammar,
      };
      return {
        selected: selectionTarget(text, rule),
        analysis: analyzeStatement({
          text,
          ...selected(0, text.length),
          reading: readingOfEngine(engine),
          capabilities,
          editorLanguage: SQL_EDITOR,
          connectionName: "census",
        }),
      };
    };
    const unterminated = analysed((engine) => {
      engine.sqlStatements = {
        identifierQuoting: null,
        terminator: "none",
        previewTimeWindow: null,
        selectRowBound: "limit",
        constantPredicate: true,
        multiRowInsert: true,
        countExpression: "COUNT(*)",
        requestFunctions: null,
      };
    });
    expect(unterminated.selected).toBe("SELECT 1");
    expect(unterminated.analysis).toStrictEqual(run("SELECT 1", 0, 9));
    // An engine stating none sends the selection as selected.
    const stating = analysed(undefined);
    expect(stating.selected).toBe("SELECT 1;");
    expect(stating.analysis).toStrictEqual(run("SELECT 1;", 0, 9));
  });
});

describe("control 3.47: confirmationVerdict of a package engine's reading", () => {
  /** The engine whose record the gate reads, by its id. */
  const ENGINE = "acmeverdict";
  /** The grammar the minimal manifest declares, composed as the server catalog composes a package engine's. */
  const grammar = grammarFromFacts(
    (admittedManifest(ENGINE).engines[0] as { sqlText: { grammar: GrammarFacts } }).sqlText.grammar,
  );
  /** The SQL text grants of an engine whose register row reviewed its grammar and grants no loosening claim. */
  /** The reading gateRun hands the verdict for a package engine's record holding `grammar` and `grants`. */
  const packageReading = (grammar: SqlGrammar | null, grants: GateGrants): StatementReading => ({
    engine: ENGINE,
    row: null,
    grammar,
    grants,
    explainReading: "either",
  });
  const reviewed: GateGrants = {
    reviewedGrammar: true,
    readsSqlText: true,
    confirmExemptForms: [],
    decidesAlone: false,
  };

  test("the verdict of a package engine's reading answers run, confirm with unreadable, and refuse for a nameless production connection", () => {
    expect(confirmationVerdict("SELECT 1", packageReading(grammar, reviewed), "Keys", undefined)).toStrictEqual({
      decision: "run",
    });
    expect(
      confirmationVerdict("DELETE FROM t", packageReading(grammar, reviewed), "Keys", "development"),
    ).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    // A write in a later statement asks, as the split the multi-statement route runs reads it.
    expect(
      confirmationVerdict("SELECT 1; DROP TABLE x", packageReading(grammar, reviewed), "Keys", undefined),
    ).toMatchObject({
      decision: "confirm",
      unreadable: false,
    });
    expect(confirmationVerdict("SELECT 'a", packageReading(grammar, reviewed), "Keys", undefined)).toStrictEqual({
      decision: "confirm",
      unreadable: true,
      typedConfirmation: null,
    });
    expect(confirmationVerdict("DELETE FROM t", packageReading(grammar, reviewed), "Keys", "production")).toStrictEqual(
      {
        decision: "confirm",
        unreadable: false,
        typedConfirmation: { type: "connection-name", expected: "Keys", targets: [] },
      },
    );
    expect(
      confirmationVerdict("DELETE FROM t", packageReading(grammar, reviewed), undefined, "production"),
    ).toStrictEqual({
      decision: "refuse",
      refusal: TYPED_NAME_MISSING_REFUSAL,
    });
    // An exempt form the declaration states and the row does not grant is not counted: the shared keyword asks.
    const exempting = { ...grammar, confirmExemptForms: [["ALTER", "SESSION", "SET"]] };
    expect(
      confirmationVerdict("ALTER SESSION SET x = 1", packageReading(exempting, reviewed), "Keys", undefined),
    ).toMatchObject({
      decision: "confirm",
    });
    // The explain claim is read both ways: an analyzed write asks under a declaration of false, a planned write
    // under a declaration of true, and an analyzed read runs under either.
    for (const explainExecutesWithAnalyze of [false, true]) {
      const explaining = { ...grammar, explainExecutesWithAnalyze };
      for (const sql of ["EXPLAIN ANALYZE DELETE FROM t", "EXPLAIN UPDATE t SET x = 1"]) {
        expect([
          explainExecutesWithAnalyze,
          sql,
          confirmationVerdict(sql, packageReading(explaining, reviewed), "Keys", undefined),
        ]).toMatchObject([explainExecutesWithAnalyze, sql, { decision: "confirm" }]);
      }
      expect(
        confirmationVerdict("EXPLAIN ANALYZE SELECT 1", packageReading(explaining, reviewed), "Keys", undefined),
      ).toStrictEqual({
        decision: "run",
      });
    }
  });

  test("a record with no grammar and no statement language row asks about every statement and reads none, whatever its grants", () => {
    const form = ["ALTER", "SESSION", "SET"];
    // The record holds no grammar and no statement language row: the loosening claims count for nothing.
    const unreviewed: GateGrants = {
      reviewedGrammar: false,
      readsSqlText: false,
      confirmExemptForms: [form],
      decidesAlone: false,
    };
    for (const sql of ["SELECT 1", "ALTER SESSION SET x = 1", "EXPLAIN ANALYZE SELECT 1"]) {
      expect([sql, statementAsks(sql, packageReading(null, unreviewed))]).toEqual([sql, true]);
    }
    expect(unreadableRun("SELECT 'a", packageReading(null, unreviewed))).toBe(false);
    expect(confirmationVerdict("SELECT 1", packageReading(null, unreviewed), "Keys", undefined)).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });
    expect(confirmationVerdict("SELECT 1", packageReading(null, unreviewed), "Keys", "production")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: "Keys", targets: [] },
    });
    expect(confirmationVerdict("SELECT 1", packageReading(null, unreviewed), undefined, "production")).toStrictEqual({
      decision: "refuse",
      refusal: TYPED_NAME_MISSING_REFUSAL,
    });

    // Grants that say a row reviewed a grammar the record does not hold cannot be composed: a host defect, raised and
    // naming the engine.
    const defect = `The engine "acmeverdict"'s record grants a grammar its register row reviewed but holds no grammar: a host defect, since an engine that states no SQL text requests no grammar digest for a row to review.`;
    expect(grantsWithoutGrammarDefect(ENGINE)).toBe(defect);
    for (const readsSqlText of [true, false]) {
      const claiming: GateGrants = {
        reviewedGrammar: true,
        readsSqlText,
        confirmExemptForms: [form],
        decidesAlone: false,
      };
      expect(() => statementAsks("SELECT 1", packageReading(null, claiming))).toThrow(defect);
      expect(() => unreadableRun("SELECT 'a", packageReading(null, claiming))).toThrow(defect);
      expect(() => confirmationVerdict("SELECT 1", packageReading(null, claiming), "Keys", undefined)).toThrow(defect);
    }
  });

  test("a statement of an engine with no SQL text is answered by its language row alone where its grants grant that, and asks otherwise", () => {
    // A request language row naming `purge` in a statement that holds it, and no operation it cannot tell from the
    // text `?`, which it cannot read.
    const row = (decidesAlone: boolean): DestructiveVocabulary => ({
      operations: new Set(["purge"]),
      read: (statement) => (statement === "?" ? undefined : statement.includes("purge") ? ["purge"] : []),
      decidesAlone,
    });
    /** The reading of an engine with no SQL text: no grammar, no grammar reviewed, no exempt form. */
    const noSqlText = (vocabulary: DestructiveVocabulary | null, readsSqlText: boolean, decidesAlone: boolean) =>
      ({
        ...packageReading(null, { reviewedGrammar: false, readsSqlText, confirmExemptForms: [], decidesAlone }),
        row: vocabulary,
      }) as StatementReading;
    const answered = noSqlText(row(true), false, true);

    // Granted: the row's reading is the whole answer, so a read that SQL would read as a write runs, and only what the
    // row names, or what its reader cannot read, asks. Nothing is checked for an unreadable run.
    for (const [sql, asks] of [
      ['{"read": "topics"}', false],
      ["DELETE FROM t", false],
      ["SELECT 'never closed", false],
      ["", false],
      ['{"purge": "orders"}', true],
      ["?", true],
    ] as const) {
      expect([sql, statementAsks(sql, answered)]).toEqual([sql, asks]);
    }
    expect(confirmationVerdict("DELETE FROM t", answered, "Keys", undefined)).toStrictEqual({ decision: "run" });
    expect(confirmationVerdict('{"purge": "orders"}', answered, "Keys", undefined)).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: null,
    });

    // Anything less: the text is read as SQL, a row that does not decide alone, grants that do not grant it, or no
    // row: every statement asks, a read included.
    for (const reading of [
      noSqlText(row(true), true, true),
      noSqlText(row(true), false, false),
      noSqlText(row(false), false, true),
      noSqlText(null, false, true),
    ]) {
      for (const sql of ['{"read": "topics"}', ""]) {
        expect([sql, reading.grants, statementAsks(sql, reading)]).toEqual([sql, reading.grants, true]);
      }
    }
  });

  test("the verdict of a package engine's reading asks about every statement under a grammar no register row reviewed, and reads none of it", () => {
    const unreviewed: GateGrants = {
      reviewedGrammar: false,
      readsSqlText: true,
      confirmExemptForms: [],
      decidesAlone: false,
    };
    // A read, an empty text and a run that never closes each ask, and none is reported unreadable: nothing is read.
    for (const sql of ["SELECT 1", "", "SELECT 'a", "DELETE FROM t"]) {
      expect([sql, confirmationVerdict(sql, packageReading(grammar, unreviewed), "Keys", undefined)]).toStrictEqual([
        sql,
        { decision: "confirm", unreadable: false, typedConfirmation: null },
      ]);
    }
    expect(confirmationVerdict("SELECT 1", packageReading(grammar, unreviewed), "Keys", "production")).toStrictEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: "Keys", targets: [] },
    });
    expect(confirmationVerdict("SELECT 1", packageReading(grammar, unreviewed), undefined, "production")).toStrictEqual(
      {
        decision: "refuse",
        refusal: TYPED_NAME_MISSING_REFUSAL,
      },
    );
  });

  test("the verdict of a package engine's reading counts a granted text-not-SQL claim and a granted exempt form", () => {
    const form = ["ALTER", "SESSION", "SET"];
    const exempting = { ...grammar, confirmExemptForms: [form] };
    const granted: GateGrants = {
      reviewedGrammar: true,
      readsSqlText: false,
      confirmExemptForms: [form],
      decidesAlone: false,
    };
    // The granted form runs, and the text is neither checked for an unreadable run nor split.
    for (const sql of ["ALTER SESSION SET x = 1", "SELECT 'a", "SELECT 1; DROP TABLE x"]) {
      expect([sql, confirmationVerdict(sql, packageReading(exempting, granted), "Keys", undefined)]).toStrictEqual([
        sql,
        { decision: "run" },
      ]);
      // The same statements ask where the row grants neither claim.
      expect([sql, confirmationVerdict(sql, packageReading(exempting, reviewed), "Keys", undefined)]).toMatchObject([
        sql,
        { decision: "confirm" },
      ]);
    }
    // The whole text's own write still asks under both values of the explain claim.
    for (const explainExecutesWithAnalyze of [false, true]) {
      const explaining = { ...exempting, explainExecutesWithAnalyze };
      for (const sql of ["DELETE FROM t", "EXPLAIN ANALYZE DELETE FROM t", "EXPLAIN UPDATE t SET x = 1"]) {
        expect([
          explainExecutesWithAnalyze,
          sql,
          confirmationVerdict(sql, packageReading(explaining, granted), "Keys", undefined),
        ]).toStrictEqual([
          explainExecutesWithAnalyze,
          sql,
          { decision: "confirm", unreadable: false, typedConfirmation: null },
        ]);
      }
    }
  });
});

describe("control 3.47: the browser's reading of an engine whose confirmation reader is its package's", () => {
  test("the browser's row of a package-function engine asks about every statement and states no ask and no refusal", () => {
    // The server's reader names nothing for any text, so every difference below is the browser's row asking.
    const counted = counting(answering({ kind: "operations", operations: [] }) as ProviderFunction);
    const { record, entry } = confirmationCatalog("acmebrowserconfirm", counted.reader as ProviderFunction, {
      confirmation: { ...DROP_CONFIRMATION, maxTextBytes: 4096 },
    });
    const browser = readingOfEngine(entry);
    const server = readingOfRecord(record);
    for (const text of ["read x", "drop x", "SELECT 1", ""]) {
      expect([text, confirmationVerdict(text, browser, "Keys")]).toEqual([
        text,
        { decision: "confirm", unreadable: false, typedConfirmation: null },
      ]);
      expect([text, rowRefusal(browser.row, text)]).toEqual([text, undefined]);
      expect([text, browser.row?.typedConfirmation, browser.row?.refuse, browser.row?.refusesOnServer]).toEqual([
        text,
        undefined,
        undefined,
        undefined,
      ]);
      // The server's reading of the same record runs it.
      expect([text, confirmationVerdict(text, server, "Keys").decision]).toEqual([text, "run"]);
    }
    // The declared bound is the browser's as well, so an oversize text is refused before it is sent.
    expect(rowRefusal(browser.row, "x".repeat(4097))).toStartWith("The statement is 4097 bytes");
    // The browser's reading never called the package's reader: only the server's did.
    expect(counted.calls).toHaveLength(4);
  });

  test("an engine whose reader is the package's takes its verdict from the server", () => {
    // The reader answers each kind of reading: a typed ask, a refusal, an operation, and none.
    const key = `/keys/${crypto.randomUUID()}`;
    const sentence = `refused ${crypto.randomUUID()}`;
    const reader = (text: string): ConfirmationReading => {
      if (text.startsWith("drop all")) {
        return { kind: "operations", operations: ["drop"], typed: { type: "text", text: key } };
      }
      if (text.startsWith("refuse")) return { kind: "refusal", sentence };
      return namingDrop(text);
    };
    const { record, entry } = confirmationCatalog("acmebrowserdefers", reader as ProviderFunction);
    expect(confirmationReadByServer(entry)).toBe(true);
    const browser = readingOfEngine(entry);
    const server = readingOfRecord(record);
    const cases: readonly [text: string, verdict: ConfirmationVerdict, refusal: string | undefined][] = [
      ["read x", { decision: "run" }, undefined],
      ["drop x", { decision: "confirm", unreadable: false, typedConfirmation: null }, undefined],
      [
        "drop all",
        { decision: "confirm", unreadable: false, typedConfirmation: { type: "text", expected: key } },
        undefined,
      ],
      ["refuse x", { decision: "confirm", unreadable: false, typedConfirmation: null }, sentence],
    ];
    for (const [text, verdict, refusal] of cases) {
      // The browser cannot tell what the text runs: it asks one click and states no typed ask and no refusal.
      expect([text, confirmationVerdict(text, browser, "Keys"), rowRefusal(browser.row, text)]).toEqual([
        text,
        { decision: "confirm", unreadable: false, typedConfirmation: null },
        undefined,
      ]);
      // The server's reading of the same engine is the reader's, which its run gate answers with a 428 or a 400.
      expect([text, confirmationVerdict(text, server, "Keys"), rowRefusal(server.row, text)]).toEqual([
        text,
        verdict,
        refusal,
      ]);
    }
  });

  test("no engine but one whose reader is its package's takes its verdict from the server", () => {
    expect(confirmationReadByServer(undefined)).toBe(false);
    const planted = plantedGateCatalog();
    // Every planted engine stating another reader, or no language at all; no bundled engine is left (#3182).
    expect(planted.client.engines.map((engine) => engine.id)).toEqual(
      expect.arrayContaining(Object.values(PLANTED_GATE_IDS)),
    );
    for (const engine of planted.client.engines)
      expect([engine.id, confirmationReadByServer(engine)]).toEqual([engine.id, false]);
  });
});

/**
 * Redis's statement analysis cases: the section 5 cases of #2204 that run on Redis (N7, C1, C2, C3, C4), moved out of
 * the shared test tests/unit/editor/statement-analysis.test.ts with their ids, texts, offsets and expected answers
 * kept. Each runs under the same three titles there: describe "analyzeStatement" (`%s`), describe "analyzeStatement and
 * the web editor's own composition" (`%s decides as the web editor does`), and describe "confirmationVerdict"
 * ("analyzeStatement answers what confirmationVerdict answers for the sent statement", split: the shared file keeps it
 * over its own cases). The machinery is copied from that file: `Case`, `at`, `selected`, `run`, `confirm`, `refuse`,
 * the capabilities read from the real provider, `inputOf`, `WebDecision` and `webDecision`. None of the five targets
 * holds no code and none is name-typed, so the web composition is asserted equal directly, as the shared test does
 * for such cases. Moving them took five cases out of the shared table. Redis's switch removes tests/unit/db/redis/
 * whole and names each title here in its case table.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { ProviderCapabilities, TypedConfirmationAsk } from "@/lib/db/types";
import {
  analyzeStatement,
  confirmationVerdict,
  type OffsetRange,
  type StatementAnalysis,
  type StatementAnalysisInput,
  type StatementRoute,
  type TypedConfirmation,
  typedConfirmationExpected,
} from "@/lib/editor/statement-analysis";
import { editorLanguageOf } from "@/lib/editor/tab-language";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { cursorTarget, selectionTarget } from "@/lib/sql/run-target";
import type { DatabaseType } from "@/lib/types";
import {
  hasUnreadableRun,
  isDangerousQuery,
  readingOfType,
  runsAsScript,
  statementRefusal,
  vocabularyTypedConfirmation,
} from "../../../helpers/browser-gate-by-type";
import { censusConnection } from "../../../helpers/census-connection";

/** One acceptance case of #2204, section 5, with its expected answer as the issue states it. */
interface Case {
  readonly id: string;
  readonly type: DatabaseType;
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

const REDIS_TWO = "GET a\nDEL b";
const REDIS_SECOND_COMMAND =
  'Line 2 holds a second command, which begins with "DEL": each line is one Redis command, and Studio runs one command per run. Select the line to run it, and the editor sends the selection. A command continues onto the next line only inside a quoted argument or an unfinished JSON command.';

const CASES: readonly Case[] = [
  // 5.2 Nothing to run.
  { id: "N7", type: "redis", text: "# note", ...at(6), expected: run("# note", 0, 6) },

  // 5.4 Engines whose text is not SQL.
  { id: "C1", type: "redis", text: "SET k 'a;b'", ...at(6), expected: confirm("SET k 'a;b'", 0, 11) },
  { id: "C2", type: "redis", text: "GET a", ...at(4), expected: run("GET a", 0, 5) },
  { id: "C3", type: "redis", text: REDIS_TWO, ...at(10), expected: refuse(REDIS_TWO, 0, 11, REDIS_SECOND_COMMAND) },
  { id: "C4", type: "redis", text: REDIS_TWO, ...selected(6, 11), expected: confirm("DEL b", 6, 11) },
];

/**
 * Each engine's capabilities from its real provider, built without connecting as `POST /api/db/provider-meta` builds
 * it, so no fixture here can drift from a shipped declaration.
 */
const capabilitiesOf = new Map<DatabaseType, ProviderCapabilities>();
beforeAll(async () => {
  const types = [...new Set(CASES.map((c) => c.type))];
  const providers = await Promise.all(types.map((type) => createDatabaseProvider(censusConnection(type))));
  types.forEach((type, index) => capabilitiesOf.set(type, providers[index].getCapabilities()));
});

function inputOf(c: Case): StatementAnalysisInput {
  const capabilities = capabilitiesOf.get(c.type);
  if (capabilities === undefined) throw new Error(`no capabilities were read for ${c.type}`);
  return {
    text: c.text,
    selection: c.selection,
    cursor: c.cursor,
    reading: readingOfType(c.type),
    capabilities,
    editorLanguage: editorLanguageOf(capabilities),
    connectionName: c.name ?? "census",
  };
}

/**
 * What the web editor decides for the same input, composed from the exported parts the way it calls them, as the
 * shared file's `webDecision` composes it.
 */
type WebDecision =
  | StatementAnalysis
  | { decision: "confirm-disabled"; statement: string; range: OffsetRange; route: StatementRoute; unreadable: boolean };

function webDecision(c: Case, capabilities: ProviderCapabilities): WebDecision {
  const rule = {
    editorLanguage: editorLanguageOf(capabilities),
    statementTerminator: capabilities.statementTerminator,
    grammar: resolveSqlGrammar(c.type),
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
  const ask: TypedConfirmationAsk | undefined = vocabularyTypedConfirmation(c.type, statement);
  let typedConfirmation: TypedConfirmation | null = null;
  if (ask !== undefined) {
    const expected = typedConfirmationExpected(ask, c.name ?? "census");
    if (expected === undefined) {
      return { decision: "confirm-disabled", statement, range, route, unreadable: hasUnreadableRun(statement, c.type) };
    }
    typedConfirmation =
      ask.type === "text"
        ? { type: "text", expected }
        : { type: "connection-name", expected, targets: [...ask.targets] };
  }
  return {
    decision: "confirm",
    statement,
    range,
    route,
    unreadable: hasUnreadableRun(statement, c.type),
    typedConfirmation,
  };
}

describe("analyzeStatement", () => {
  test.each(CASES.map((c) => [c.id, c] as const))("%s", (_id, c) => {
    expect(analyzeStatement(inputOf(c))).toStrictEqual(c.expected);
  });
});

describe("analyzeStatement and the web editor's own composition", () => {
  test.each(CASES.map((c) => [c.id, c] as const))("%s decides as the web editor does", (_id, c) => {
    const input = inputOf(c);
    expect<WebDecision>(analyzeStatement(input)).toStrictEqual(webDecision(c, input.capabilities));
  });
});

describe("confirmationVerdict", () => {
  test("analyzeStatement answers what confirmationVerdict answers for the sent statement", () => {
    const compared = CASES.filter((c) => {
      const analysis = analyzeStatement(inputOf(c));
      return analysis.decision !== "nothing" && statementRefusal(analysis.statement, c.type) === undefined;
    });
    expect(compared.length).toBeGreaterThan(0);
    for (const c of compared) {
      const analysis = analyzeStatement(inputOf(c));
      if (analysis.decision === "nothing") throw new Error(`${c.id} has nothing to run`);
      const verdict = confirmationVerdict(analysis.statement, readingOfType(c.type), c.name ?? "census");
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

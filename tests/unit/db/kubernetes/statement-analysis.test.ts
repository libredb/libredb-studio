/**
 * Kubernetes' statement analysis case: the section 5 case of #2204 that runs on Kubernetes (C5), moved out of the
 * shared test tests/unit/editor/statement-analysis.test.ts with its id, text, offsets and expected answer kept, and the
 * sentence it expects. It runs under the same two titles there: describe "analyzeStatement" (`%s`) and describe
 * "analyzeStatement and the web editor's own composition" (`%s decides as the web editor does`); the shared file's
 * "analyzeStatement answers what confirmationVerdict answers for the sent statement" never compared it, since it is a
 * refusal. The machinery is copied from tests/unit/db/etcd/statement-analysis.test.ts, itself copied from that file:
 * `Case`, `at`, `refuse`, the capabilities read from the real provider, `inputOf`, `WebDecision` and `webDecision`. The
 * rules over every engine stay in the shared file; its table's count dropped to 49. Kubernetes' switch ports or removes
 * tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { ProviderCapabilities, TypedConfirmationAsk } from "@/lib/db/types";
import {
  analyzeStatement,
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

const refuse = (statement: string, start: number, end: number, refusal: string): StatementAnalysis => ({
  decision: "refuse",
  statement,
  range: { start, end },
  refusal,
});

const KUBECTL_DELETE =
  "kubectl delete is refused: it is not read-only, and this console only reads the cluster. Nothing was sent.";

const CASES: readonly Case[] = [
  // 5.4 Engines whose text is not SQL.
  {
    id: "C5",
    type: "kubernetes",
    text: "kubectl delete pod web-1",
    ...at(24),
    expected: refuse("kubectl delete pod web-1", 0, 24, KUBECTL_DELETE),
  },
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

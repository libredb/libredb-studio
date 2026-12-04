import "../../../setup-dom";

import React from "react";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { AnswerCard } from "@/components/agent/AnswerCard";
import { foldLedgerEntries } from "@/components/agent/timeline";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import type { AgentRunEvent } from "@/lib/agent/types";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

/**
 * The tint of a PromQL block on the agent's answer card: describe "AnswerCard \u2014 a plan run's statement" > "tints a
 * PromQL block as PromQL, in an accent that is neither SQL's nor a verdict's (#1085)", moved out of the shared test
 * tests/components/agent/AnswerCard.test.tsx with its title, describe path, inputs, assertions and control kept, and
 * the ledger builders it reads (`planTimeline`, `draftEvent`, `checkedTimeline` and the entries they fold) and
 * `engineFor` copied, as tests/unit/db/etcd/answer-card.test.tsx copies them. The rule over every language stays in
 * that file: the block is tinted in the accent of the language its tab renders in on the Cypher, InfluxQL, S3 and
 * Firestore tint titles. The describe title is the shared file's, its dash written as an escape. Prometheus's switch
 * ports or removes tests/unit/db/prometheus/ and names each title here in its case table.
 */

afterEach(cleanup);

const FENCE = "```";

const ACTOR = { sessionId: "ada", role: "user" } as const;

const opened = (mode: "planning" | "agent"): AgentLedgerEntry => ({
  kind: "run-opened",
  atMs: 1_000,
  runId: "arun_1",
  mode,
  actor: ACTOR,
  connectionId: "seed:sales",
  objective: "why is checkout slow",
});

const event = (value: AgentRunEvent): AgentLedgerEntry => ({ kind: "event", event: value });

const started = (mode: "planning" | "agent") => event({ kind: "run-started", atMs: 1_001, mode });

const captured = event({ kind: "context-captured", atMs: 1_002, fingerprint: "ctx_7dfa9911", tableCount: 2 });

const closing = (text: string) => event({ kind: "closing-statement", atMs: 1_010, text });

const finished = (status: "succeeded" | "failed" | "cancelled") => event({ kind: "run-finished", atMs: 1_020, status });

const STATEMENT = "SELECT count(*) FROM orders";

/**
 * The served engine of the bundled catalog whose entry states `queryLanguage` and, where given, the dialect
 * `queryDialect` (its tab type), or no dialect where not: the first one in the catalog's order.
 */
const engineFor = (
  queryLanguage: ProviderCapabilities["queryLanguage"],
  queryDialect?: ProviderCapabilities["queryDialect"],
): ClientEngine => {
  const engine = bundledClientCatalog().engines.find(
    ({ client: { editor } }) =>
      editor.queryLanguage === queryLanguage &&
      (queryDialect === undefined ? editor.dialect === null : editor.tabType === queryDialect),
  );
  if (engine === undefined) throw new Error(`no bundled engine states ${queryLanguage} ${queryDialect ?? ""}`);
  return engine;
};

function draftEvent(options: {
  readonly sql?: string;
  readonly readOnly: boolean;
  readonly guardApplicable?: boolean;
  readonly identifiers:
    | { readonly kind: "checked"; readonly unknownTables: readonly string[] }
    | { readonly kind: "not-applicable" };
  /** The editor language the server recorded with the draft; absent, as a ledger written before it. */
  readonly language?: EditorLanguage;
}): AgentLedgerEntry {
  return event({
    kind: "plan-statement-drafted",
    atMs: 1_011,
    sql: options.sql ?? STATEMENT,
    dialect: "postgres",
    readOnly: options.readOnly,
    ...(options.language === undefined ? {} : { language: options.language }),
    ...(options.guardApplicable === undefined ? {} : { guardApplicable: options.guardApplicable }),
    identifiers: options.identifiers,
  });
}

/** A plan run that drafted a statement, with the guard's verdict the caller names. */
function planTimeline(options: Parameters<typeof draftEvent>[0]) {
  return foldLedgerEntries([
    opened("planning"),
    started("planning"),
    captured,
    closing(`Here is the read:\n${FENCE}sql\n${options.sql ?? STATEMENT}\n${FENCE}`),
    draftEvent(options),
    finished("succeeded"),
  ]);
}

describe("AnswerCard \u2014 a plan run's statement", () => {
  const checkedTimeline = () => planTimeline({ readOnly: true, identifiers: { kind: "checked", unknownTables: [] } });

  test("tints a PromQL block as PromQL, in an accent that is neither SQL's nor a verdict's (#1085)", () => {
    const promqlDraft = planTimeline({
      sql: "sum by (job) (rate(prometheus_http_requests_total[5m]))",
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    const promql = render(<AnswerCard timeline={promqlDraft} engine={engineFor("promql")} />);
    const block = promql.getByTestId("agent-answer-statement");
    expect(block.getAttribute("data-language")).toBe("promql");
    expect(block.className).toContain("border-hue-indigo/40");
    cleanup();

    // The control: SQL keeps its own accent, so the class above is the language's and not a default.
    const sql = render(<AnswerCard timeline={checkedTimeline()} engine={engineFor("sql")} />);
    const sqlBlock = sql.getByTestId("agent-answer-statement");
    expect(sqlBlock.className).toContain("border-hue-blue/40");
    expect(sqlBlock.className).not.toContain("border-hue-indigo/40");
  });
});

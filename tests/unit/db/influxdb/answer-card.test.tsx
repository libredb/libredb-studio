import "../../../setup-dom";

import React from "react";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { AnswerCard } from "@/components/agent/AnswerCard";
import { foldLedgerEntries } from "@/components/agent/timeline";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import type { AgentRunEvent } from "@/lib/agent/types";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import { renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

/**
 * The tint of an InfluxQL read on the agent's answer card: describe "AnswerCard \u2014 a plan run's statement" >
 * "tints an InfluxQL read in the influxql language its tab renders in, in green (InfluxDB spec I12, R11)", moved out of
 * the shared test tests/components/agent/AnswerCard.test.tsx with its title, describe path, inputs, assertions and
 * comments kept, and the ledger builders it reads (`planTimeline`, `draftEvent` and the entries they fold, with the
 * recorded language) copied as etcd's copy (tests/unit/db/etcd/answer-card.test.tsx) cuts them. Its control rows name
 * other languages, as written there. The rules over every language stay in that file: the block is tinted in the
 * accent of the language its tab renders in, and the language the server recorded tints a draft with no engine to
 * hand, on the Cypher and Firestore tint titles. The describe title is the shared file's, its dash written as an
 * escape. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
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

function draftEvent(options: {
  readonly sql?: string;
  readonly readOnly: boolean;
  readonly guardApplicable?: boolean;
  readonly identifiers: { readonly kind: "not-applicable" };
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
  test("tints an InfluxQL read in the influxql language its tab renders in, in green (InfluxDB spec I12, R11)", () => {
    // No guard here reads InfluxQL (`validatePlanStatement` declines it), so the draft always stands beside the amber
    // "not checked" chip and never beside emerald's `checked` one, which is why green, emerald's neighbour, is safe.
    // Read from the language the server recorded, as the rail renders the card with no engine.
    const influxqlDraft = (language: EditorLanguage) =>
      planTimeline({
        sql: 'SELECT "temp" FROM "home" WHERE time > now() - 1h ORDER BY time DESC',
        readOnly: false,
        guardApplicable: false,
        identifiers: { kind: "not-applicable" },
        language,
      });
    const influxql = render(<AnswerCard timeline={influxqlDraft("influxql")} />);
    const block = influxql.getByTestId("agent-answer-statement");
    expect(block.getAttribute("data-language")).toBe("influxql");
    expect(block.className).toContain("border-hue-green/40");
    cleanup();

    // The controls: every other recorded language's accent is not it, so the class above is InfluxQL's own.
    for (const language of ["sql", "graph-cypher"] as const) {
      const other = render(<AnswerCard timeline={influxqlDraft(language)} />);
      expect(other.getByTestId("agent-answer-statement").className).not.toContain("border-hue-green/40");
      cleanup();
    }
  });
});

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
 * The tint of an S3 command on the agent's answer card: describe "AnswerCard \u2014 a plan run's statement" > "tints
 * an S3 command in the s3 language its tab renders in, in indigo's -alt step", moved out of the shared test
 * tests/components/agent/AnswerCard.test.tsx with its title, describe path, inputs and assertions kept, and the ledger
 * builders it reads (`planTimeline`, `draftEvent` and the entries they fold, with the recorded language) and
 * `engineFor` copied from etcd's own answer-card test. Its control rows name other languages, as written there.
 * Indigo's base step told from its -alt step stays in that file as its own title, "a package engine stating a step's base accent is drawn in the base, never in its -alt
 * step", on a planted package engine. The rules over every language stay in that file on the other tint titles. The
 * describe title is the shared file's, its dash written as an escape. S3's switch ports or removes tests/unit/db/s3/
 * and names each title here in its case table.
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
  test("tints an S3 command in the s3 language its tab renders in, in indigo's -alt step", () => {
    // No guard here reads an S3 command, so the draft is shown beside the "not checked" chip, as a Cypher one is.
    const s3Draft = planTimeline({
      sql: "aws s3 ls s3://sales/2026/",
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    const s3 = render(<AnswerCard timeline={s3Draft} engine={engineFor("json", "s3")} />);
    const block = s3.getByTestId("agent-answer-statement");
    expect(block.getAttribute("data-language")).toBe("s3");
    expect(block.className).toContain("border-hue-indigo-alt/40");
    cleanup();

    // The ledger's own record of the language tints it the same way when no engine is at hand.
    const recorded = render(
      <AnswerCard
        timeline={planTimeline({
          sql: "aws s3api head-object --bucket sales --key 2026/orders.csv",
          readOnly: false,
          guardApplicable: false,
          identifiers: { kind: "not-applicable" },
          language: "s3",
        })}
      />,
    );
    expect(recorded.getByTestId("agent-answer-statement").className).toContain("border-hue-indigo-alt/40");
    cleanup();

    // The controls: no other language's block carries it.
    for (const [language, dialect] of [
      ["sql", undefined],
      ["json", undefined],
      ["cypher", undefined],
      ["json", "libredb"],
      ["influxql", undefined],
    ] as const) {
      const other = render(<AnswerCard timeline={s3Draft} engine={engineFor(language, dialect)} />);
      expect(other.getByTestId("agent-answer-statement").className).not.toContain("border-hue-indigo-alt/40");
      cleanup();
    }
  });
});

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
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

/**
 * The tint of a Qdrant request on the agent's answer card: Qdrant's case moved out of the shared test
 * tests/components/agent/AnswerCard.test.tsx, with its title, describe path, inputs and assertions kept, and the
 * ledger builders it reads (`planTimeline`, `draftEvent` and the entries they fold) and `engineFor` copied. Its
 * control rows name other engines, as written there. The rule over every language, that the block is tinted in the
 * accent of the language its tab renders in, stays in that file on the other languages' tint titles. The describe
 * title is the shared file's, its dash built from its code point. Qdrant's switch removes tests/unit/db/qdrant/ whole and
 * names this title in its case table.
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
}): AgentLedgerEntry {
  return event({
    kind: "plan-statement-drafted",
    atMs: 1_011,
    sql: options.sql ?? STATEMENT,
    dialect: "postgres",
    readOnly: options.readOnly,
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

/** The dash of the shared file's describe titles, built from its code point so this file holds no dash character. */
const DASH = String.fromCodePoint(0x2014);

describe(`AnswerCard ${DASH} a plan run's statement`, () => {
  test("tints a Qdrant request in the qdrant language its tab renders in, in an accent of its own (vector-family spec 6.7)", () => {
    // No guard here reads a Qdrant request (`validatePlanStatement` declines it), so the draft is shown beside the
    // "not checked" chip, as a PromQL or etcd one is.
    const qdrantDraft = planTimeline({
      sql: 'POST /collections/docs/points/scroll\n{"limit": 5, "with_payload": true}',
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    const qdrant = render(<AnswerCard timeline={qdrantDraft} engine={engineFor("json", "qdrant")} />);
    const block = qdrant.getByTestId("agent-answer-statement");
    expect(block.getAttribute("data-language")).toBe("qdrant");
    expect(block.className).toContain("border-hue-pink/40");
    cleanup();

    // The controls: SQL's blue, JSON's cyan and etcd's sky are not it, so the class above is Qdrant's own.
    for (const [language, dialect] of [
      ["sql", undefined],
      ["json", undefined],
      ["json", "etcd"],
    ] as const) {
      const other = render(<AnswerCard timeline={qdrantDraft} engine={engineFor(language, dialect)} />);
      expect(other.getByTestId("agent-answer-statement").className).not.toContain("border-hue-pink/40");
      cleanup();
    }
  });
});

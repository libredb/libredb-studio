import "../../../setup-dom";

import React from "react";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { AnswerCard } from "@/components/agent/AnswerCard";
import { foldLedgerEntries } from "@/components/agent/timeline";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import type { AgentRunEvent } from "@/lib/agent/types";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { BUNDLED_EDITOR_LANGUAGES } from "@/lib/db/engine-catalog/query-editor.generated";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

/**
 * The tint of an etcd command on the agent's answer card: describe "AnswerCard \u2014 a plan run's statement" >
 * "tints an etcd command in the etcd language its tab renders in, in an accent of its own (#1089)" and "with no engine
 * to hand, the language the server recorded with the draft tints it (#1089)", moved out of the shared test
 * tests/components/agent/AnswerCard.test.tsx with their titles, describe path, inputs, assertions and comments kept, and
 * the ledger builders they read (`planTimeline`, `draftEvent` and the entries they fold, with the recorded language)
 * and `engineFor` copied. Their control rows name other languages, as written there. The rules over every language stay
 * in that file: the block is tinted in the accent of the language its tab renders in on the Cypher, InfluxQL and
 * Firestore tint titles, and the language the server recorded tints a draft with no engine to hand on the
 * recorded lines of the Cypher and Firestore titles. The describe title is the shared file's, its dash written as an escape.
 * etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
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
  test("tints an etcd command in the etcd language its tab renders in, in an accent of its own (#1089)", () => {
    // No guard here reads an etcdctl command either (`validatePlanStatement` declines it), so the draft
    // is shown beside the "not checked" chip, as a PromQL one is.
    const etcdDraft = planTimeline({
      sql: "get /app/config/ --prefix --limit=50",
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    const etcd = render(<AnswerCard timeline={etcdDraft} engine={engineFor("json", "etcd")} />);
    const block = etcd.getByTestId("agent-answer-statement");
    expect(block.getAttribute("data-language")).toBe("etcd");
    expect(block.className).toContain("border-hue-sky/40");
    cleanup();

    // The controls: SQL's blue and JSON's cyan are not it, so the class above is etcd's own.
    for (const [language, dialect] of [
      ["sql", undefined],
      ["json", undefined],
    ] as const) {
      const other = render(<AnswerCard timeline={etcdDraft} engine={engineFor(language, dialect)} />);
      expect(other.getByTestId("agent-answer-statement").className).not.toContain("border-hue-sky/40");
      cleanup();
    }
  });

  test("with no engine to hand, the language the server recorded with the draft tints it (#1089)", () => {
    // How the rail renders the card: no engine, so before the server recorded the language
    // every etcd draft was "unknown" and the sky accent never rendered in the product (Task 27).
    const etcd = render(
      <AnswerCard
        timeline={planTimeline({
          sql: "get /app/config/ --prefix --limit=50",
          readOnly: false,
          guardApplicable: false,
          identifiers: { kind: "not-applicable" },
          language: "etcd",
        })}
      />,
    );
    const block = etcd.getByTestId("agent-answer-statement");
    expect(block.getAttribute("data-language")).toBe("etcd");
    expect(block.className).toContain("border-hue-sky/40");
    cleanup();

    // The control: another recorded language, LibreDB's, takes its own accent, so the reading is the record's.
    const libredb = render(
      <AnswerCard
        timeline={planTimeline({
          sql: "SHOW TABLES",
          readOnly: false,
          guardApplicable: false,
          identifiers: { kind: "not-applicable" },
          language: "libredb",
        })}
      />,
    );
    const libredbBlock = libredb.getByTestId("agent-answer-statement");
    expect(libredbBlock.getAttribute("data-language")).toBe("libredb");
    expect(libredbBlock.className).toContain(BUNDLED_EDITOR_LANGUAGES.libredb.accent);
    expect(libredbBlock.className).not.toContain("border-hue-sky/40");
  });
});

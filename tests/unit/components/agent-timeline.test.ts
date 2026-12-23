/**
 * The run timeline the rail renders (#329 T10a).
 *
 * A ledger line is not a UI string, and the translation between them is where two
 * of this milestone's invariants become visible to a user:
 *
 *  - A policy denial is described as a denial, by its deny code, and never as
 *    something the engine said. T2 made that structural (the policy variant of
 *    `AgentToolRefusal` declares no readable message), so this test pins the
 *    resulting user-facing wording rather than the type.
 *  - Text that came from the database or the model is carried in a separate field
 *    from the wording the app itself chose, so the rail can quote it as untrusted
 *    content instead of splicing it into a sentence.
 */

import { randomUUID } from "node:crypto";
import { describe, test, expect } from "bun:test";
import {
  connectionRefusalSentence,
  describeRunFailure,
  foldLedgerEntries,
  parseLedgerLine,
} from "@/components/agent/timeline";
import { AGENT_MAX_REPAIR_ATTEMPTS, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { PLAN_NO_STATEMENT_MARKER } from "@/lib/agent/plan-draft";
import type { PlanDraftRequestCheck } from "@/lib/agent/plan-statement";
import { enginesNamedIn } from "../../helpers/published-engines";
import { clientPacksOf, composeDeclaredLanguages } from "@/lib/agent/languages/declared-registry";
import { agentRailOf } from "@/lib/agent/posture";
import type { ClientAgentRail, ClientAgentReadingWords } from "@/lib/catalog/client-catalog";
import {
  type AgentCuratedReading,
  type AgentRecommendationCard,
  composeStatementLanguageData,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { nextStatus, type AgentLedgerEntry } from "@/lib/agent/run-store";
import {
  DEFAULT_AGENT_WORKFLOW_READING,
  DEFAULT_AGENT_WORKFLOW_SOURCE,
  DEFAULT_AGENT_WORKFLOW_TYPE,
  type AgentRunEvent,
  type AgentRunFailureReason,
  type AgentRunStatus,
} from "@/lib/agent/types";
import { streamedLedgerEntry } from "@/lib/agent/streamed-entry";
import type { EditorLanguage } from "@/lib/editor/tab-language";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";
import { acmereadCard, acmereadCardData, acmereadReadingData } from "../../helpers/declared-agent-language";

const OPENED: AgentLedgerEntry = {
  kind: "run-opened",
  atMs: 1_000,
  runId: "arun_1",
  mode: "agent",
  actor: { sessionId: "ada", role: "user" },
  connectionId: "seed:sales",
  objective: "why is checkout slow",
};

function event(event: AgentLedgerEntry & { kind: "event" }): AgentLedgerEntry {
  return event;
}

describe("the two status folds agree", () => {
  test("run-store's nextStatus and the timeline fold answer the same status at every prefix", () => {
    const entries: readonly AgentLedgerEntry[] = [
      OPENED,
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
      event({ kind: "event", event: { kind: "run-paused", atMs: 3 } }),
      event({ kind: "event", event: { kind: "run-resumed", atMs: 4 } }),
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 5, status: "succeeded", stopReason: "model-stopped" },
      }),
    ];

    // Compared at EVERY prefix, not only after `run-finished`: both folds take the
    // status from that event unconditionally, so a paused disagreement would be
    // invisible if the check waited for the end. The run-paused arm is a prefix of
    // its own, and this is what makes it load-bearing.
    let status: AgentRunStatus = "queued";
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry.kind === "event") status = nextStatus(status, entry.event);
      expect(foldLedgerEntries(entries.slice(0, i + 1)).status, `prefix ${i}`).toBe(status);
    }
  });
});

describe("parseLedgerLine", () => {
  test("reads a run-opened header", () => {
    expect(parseLedgerLine(JSON.stringify(OPENED))).toEqual(OPENED);
  });

  test("reads an event line", () => {
    const line = { kind: "event", event: { kind: "run-started", atMs: 2, mode: "planning" } };

    expect(parseLedgerLine(JSON.stringify(line))).toEqual(line as AgentLedgerEntry);
  });

  test("reads a cancellation record", () => {
    const line = { kind: "cancellation-requested", atMs: 3, bySessionId: "ada" };

    expect(parseLedgerLine(JSON.stringify(line))).toEqual(line as AgentLedgerEntry);
  });

  // The rail must survive a line it does not understand rather than tearing down
  // the timeline it has already shown: a newer server may write a kind this build
  // has never heard of, and a truncated final chunk is a line too.
  test("skips a line that is not JSON", () => {
    expect(parseLedgerLine('{"kind":"event"')).toBeNull();
  });

  test("skips a line whose kind is not a ledger kind", () => {
    expect(parseLedgerLine(JSON.stringify({ kind: "something-newer", atMs: 1 }))).toBeNull();
  });

  test("skips a line that is not an object at all", () => {
    expect(parseLedgerLine("42")).toBeNull();
    expect(parseLedgerLine("null")).toBeNull();
  });

  test("skips an event line carrying no event", () => {
    expect(parseLedgerLine(JSON.stringify({ kind: "event" }))).toBeNull();
  });
});

describe("foldLedgerEntries", () => {
  test("an empty ledger is a run with nothing to show yet", () => {
    const view = foldLedgerEntries([]);

    expect(view.items).toEqual([]);
    expect(view.status).toBe("queued");
  });

  test("the header names the mode and carries the user's own objective", () => {
    const view = foldLedgerEntries([OPENED]);

    expect(view.status).toBe("queued");
    expect(view.items).toHaveLength(1);
    // A header written before `workflowType` existed says exactly what it always
    // said, rather than being narrated as an investigation it never declared.
    expect(view.items[0].headline).toBe("Run opened in agent mode");
    expect(view.items[0].quoted).toBe("why is checkout slow");
    expect(view.items[0].atMs).toBe(1_000);
  });

  test("a header that declares what the run is FOR says so, in words rather than in identifiers", () => {
    const view = foldLedgerEntries([{ ...OPENED, workflowType: "query-optimization" }]);

    expect(view.items[0].headline).toBe("Run opened in agent mode for query optimization");
  });

  test("every workflow type has words a reader can read", () => {
    for (const [workflowType, words] of [
      ["investigation", "an investigation"],
      ["query-optimization", "query optimization"],
      ["database-assessment", "a database assessment"],
      ["operations", "an operations reading"],
      ["data-analysis", "a data analysis"],
    ] as const) {
      const view = foldLedgerEntries([{ ...OPENED, workflowType }]);
      expect(view.items[0].headline, workflowType).toBe(`Run opened in agent mode for ${words}`);
    }
  });

  test("a started run is running, and a finished one carries its terminal status", () => {
    const opened: AgentLedgerEntry[] = [
      OPENED,
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
    ];
    expect(foldLedgerEntries(opened).status).toBe("running");

    const finished = foldLedgerEntries([
      ...opened,
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "failed" } }),
    ]);
    expect(finished.status).toBe("failed");
    expect(finished.items.at(-1)?.headline).toBe("Run failed");
    expect(finished.items.at(-1)?.tone).toBe("refused");
  });

  test("a paused run folds to paused, and a resumed one back to running", () => {
    const paused = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
      event({ kind: "event", event: { kind: "run-paused", atMs: 3 } }),
    ]);
    expect(paused.status).toBe("paused");
    expect(paused.items.at(-1)?.headline).toBe("Paused");

    const resumed = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
      event({ kind: "event", event: { kind: "run-paused", atMs: 3 } }),
      event({ kind: "event", event: { kind: "run-resumed", atMs: 4 } }),
    ]);
    expect(resumed.status).toBe("running");
    expect(resumed.items.at(-1)?.headline).toBe("Resumed");
  });

  test("a run that failed before it could start carries why, in the entry's own words", () => {
    // The reason is the difference between a rail that says "failed" and one a user
    // can act on: an unconfigured model provider and a transient fault look
    // identical without it, and only one of them is worth fixing before retrying.
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "failed", reason: "model-unavailable" } }),
    ]);

    expect(view.status).toBe("failed");
    expect(view.failureReason).toBe("model-unavailable");
    expect(view.items.at(-1)?.detail).toBe("The model provider is not configured or could not be reached.");
  });

  /*
    The two causes of one profile refusal, each pinned to the sentence a user reads
    (#459). Both used to render the engine sentence, so a PostgreSQL
    run whose agent credential no longer decrypted was told its engine offers no
    read-only execution profile.
  */
  test("an engine with no read-only profile is described as the engine's limit", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "failed", reason: "engine-unsupported" },
      }),
    ]);

    expect(view.items.at(-1)?.detail).toBe(
      "The agent cannot run on this database engine: it offers no read-only execution profile.",
    );
  });

  test("a misconfigured agent credential is described as the credential, and says nothing about the engine", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "failed", reason: "agent-credential-unusable" },
      }),
    ]);

    const detail = view.items.at(-1)?.detail ?? "";
    expect(detail).toBe(
      "This connection's agent credential cannot be used: check that it has the form its database takes (an agent user and password; an agent token or service-account key alone where the database takes one; an agent user other than the connection's own where it asks for one; none where it takes none), that the password still decrypts under the current secret key, and that no connection string is set beside it.",
    );
    // The whole point of the second reason: the sentence must not send the reader
    // after their engine, which is not what refused the run.
    expect(detail).not.toContain("engine");
  });

  /*
    Every reason against the sentence the rail shows for it, total over the reason union, so a reason added to
    `AgentRunFailureReason` does not compile here until its sentence is pinned. The four profile refusals each name
    their own repair: a credential holding too much, a credential lacking a privilege, a server that enforces nothing,
    and a target the profile is not measured against. One sentence for two of them could only ever give one repair.
  */
  const FAILURE_SENTENCE_OF = {
    "model-unavailable": "The model provider is not configured or could not be reached.",
    "model-rate-limited": "The model provider is limiting this key's requests. Waiting a minute usually clears it.",
    "model-unauthorized": "The model provider rejected the configured credentials.",
    "context-overflow":
      "This question and its data did not fit the model's context window. Ask for fewer rows or columns, or serve the model with a larger window.",
    "context-window-too-small":
      "The model server gives this model fewer tokens than the agent needs. The agent starts at 16,384 and is tested from 32,768.",
    "engine-unsupported": "The agent cannot run on this database engine: it offers no read-only execution profile.",
    "agent-credential-unusable":
      "This connection's agent credential cannot be used: check that it has the form its database takes (an agent user and password; an agent token or service-account key alone where the database takes one; an agent user other than the connection's own where it asks for one; none where it takes none), that the password still decrypts under the current secret key, and that no connection string is set beside it.",
    "agent-principal-refused":
      "The credential this run would execute as, a database user or a token, holds privileges the read-only boundary cannot contain, so the profile refused it. Connect with a credential that holds only read privileges.",
    "agent-principal-underprivileged":
      "The credential this run would execute as, a database user or a token, lacks a privilege the read-only path needs, so the profile refused it. Grant it that privilege, or connect with a credential that holds it.",
    "server-authorization-off":
      "This database server does not enforce authorization, so no user's read-only boundary holds there and agent mode cannot run. Turn on the server's authorization and connect as a read-only user.",
    "profile-target-unsupported":
      "Agent mode runs on this engine, but not against this server or target: a compatible server whose read-only enforcement is not measured, or an in-memory database. Plan mode and the operations workflow still work.",
    "connection-unresolvable": "This run's database connection no longer resolves on the server.",
    "connection-changed":
      "This run's database connection was changed while the run was open: its address, its login or its connection string is not the one the run started on, so the run stopped before reading it. Start a new run to read the connection as it is now.",
    "provider-unknown": "No provider for this run's connection type is installed in this LibreDB Studio.",
    "read-roots-required":
      "This connection declares no read roots, so agent mode cannot read it: an operator adds agentReadRoots to its seed entry. Plan mode still drafts requests for the editor.",
    internal: "The server could not carry this run. The reason is in the server log.",
  } as const satisfies Record<AgentRunFailureReason, string>;

  const failureDetail = (reason: AgentRunFailureReason): string =>
    foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "failed", reason } }),
    ]).items.at(-1)?.detail ?? "";

  test.each(Object.entries(FAILURE_SENTENCE_OF) as [AgentRunFailureReason, string][])(
    "a run that failed %s says so in its own sentence",
    (reason, sentence) => {
      expect(failureDetail(reason)).toBe(sentence);
    },
  );

  const overflowed = (modelWindow: unknown, reason: AgentRunFailureReason = "context-overflow") =>
    foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "failed", reason, modelWindow } as never,
      }),
    ]);

  test("an overflow is described with the two numbers the server gave, on the timeline and outside it", () => {
    const view = overflowed({ limitTokens: 32_768, requestedTokens: 40_012 });
    const sentence =
      "This question and its data did not fit the model's context window (40,012 of 32,768 tokens). Ask for fewer rows or columns, or serve the model with a larger window.";

    expect(view.items.at(-1)?.detail).toBe(sentence);
    expect(describeRunFailure(view)).toBe(sentence);
  });

  // The ledger line is a wire value, so a number that is no token count is no number.
  test.each([
    undefined,
    null,
    "32768",
    {},
    { limitTokens: 32_768 },
    { requestedTokens: 40_012 },
    { limitTokens: "32768", requestedTokens: 40_012 },
    { limitTokens: 0, requestedTokens: 40_012 },
    { limitTokens: 32_768, requestedTokens: 1.5 },
  ])("an overflow recorded with %p is described without numbers", (modelWindow) => {
    const view = overflowed(modelWindow);

    expect(view.items.at(-1)?.detail).toBe(FAILURE_SENTENCE_OF["context-overflow"]);
    expect(describeRunFailure(view)).toBe(FAILURE_SENTENCE_OF["context-overflow"]);
  });

  test.each([
    ["question", "The question itself is 31,000 tokens.", "Ask a shorter question"],
    ["instructions", "The agent's instructions and tools are 31,000 tokens.", "Ask for fewer rows or columns"],
    ["schema", "What the agent is told of the schema is 31,000 tokens.", "Ask for fewer rows or columns"],
    ["conversation", "The earlier questions are 31,000 tokens.", "Ask for fewer rows or columns"],
    ["notes", "The notes about the database are 31,000 tokens.", "Ask for fewer rows or columns"],
    [
      "attachments",
      "The text attached to the question is 31,000 tokens.",
      "Remove the attached text or attach less of it",
    ],
    ["steps", "What this question has read is 31,000 tokens.", "Ask for fewer rows or columns"],
  ])("a request that could not be made smaller names its largest part: %s", (part, sentence, repair) => {
    const view = overflowed({ limitTokens: 32_768, requestedTokens: 35_000, largest: { part, tokens: 31_000 } });
    const whole = `This question and its data did not fit the model's context window of 32,768 tokens, which also holds the reply. ${sentence} ${repair}, or serve the model with a larger window.`;

    expect(view.items.at(-1)?.detail).toBe(whole);
    expect(describeRunFailure(view)).toBe(whole);
  });

  test("an ending without a stated window names its largest part and no window", () => {
    expect(
      describeRunFailure(overflowed({ requestedTokens: 35_000, largest: { part: "question", tokens: 31_000 } })),
    ).toBe(
      "This question and its data did not fit the model's context window, which also holds the reply. The question itself is 31,000 tokens. Ask a shorter question, or serve the model with a larger window.",
    );
  });

  test.each([null, {}, { part: "question" }, { part: "toString", tokens: 5 }, { part: "question", tokens: "5" }])(
    "a largest part recorded as %p is left out",
    (largest) => {
      expect(describeRunFailure(overflowed({ limitTokens: 32_768, requestedTokens: 40_012, largest }))).toContain(
        "(40,012 of 32,768 tokens)",
      );
    },
  );

  test("the ending says what the last request took of the window, and whose count it is", () => {
    const used = (contextUse: unknown) =>
      foldLedgerEntries([
        OPENED,
        event({
          kind: "event",
          event: { kind: "run-finished", atMs: 9, status: "succeeded", contextUse } as never,
        }),
      ]).contextUse;

    expect(used({ usedTokens: 21_400, windowTokens: 32_768, measured: true })).toBe("Used 21,400 of 32,768 tokens.");
    expect(used({ usedTokens: 21_400, windowTokens: 32_768, measured: false })).toBe(
      "Used about 21,400 of 32,768 tokens, by Studio's estimate.",
    );
    expect(used({ usedTokens: 21_400, measured: true })).toBe("Used 21,400 tokens.");
    expect(used({ usedTokens: 21_400, measured: false })).toBe("Used about 21,400 tokens, by Studio's estimate.");
    for (const unknown of [undefined, null, {}, { usedTokens: 0, windowTokens: 32_768 }]) {
      expect(used(unknown)).toBeNull();
    }
  });

  test("the ending says whether earlier questions were shortened, and one that recorded nothing says no", () => {
    const shortened = (contextUse?: unknown) =>
      foldLedgerEntries([
        OPENED,
        event({
          kind: "event",
          event: { kind: "run-finished", atMs: 9, status: "succeeded", contextUse } as never,
        }),
      ]).earlierShortened;
    const use = { usedTokens: 5, windowTokens: 32_768, measured: true };
    expect(shortened({ ...use, earlierShortened: true })).toBe(true);
    expect(shortened(use)).toBe(false);
    expect(shortened()).toBe(false);
  });

  describe("a window the agent does not start in", () => {
    const resolved = (window: unknown) =>
      event({
        kind: "event",
        event: {
          kind: "driver-resolved",
          atMs: 8,
          modelId: "m",
          provider: "custom",
          tuning: { origin: "bundled" },
          window,
        } as never,
      });
    const refused = (window: unknown, modelWindow: unknown = { limitTokens: 4_096 }, earlier: unknown[] = []) =>
      foldLedgerEntries([
        OPENED,
        ...earlier.map(resolved),
        resolved(window),
        event({
          kind: "event",
          event: {
            kind: "run-finished",
            atMs: 9,
            status: "failed",
            reason: "context-window-too-small",
            modelWindow,
          } as never,
        }),
      ]);
    const REST =
      "The agent starts at 16,384 and is tested from 32,768. With 4,096, part of your question can be lost without an error.";

    test("is described with its size, on the timeline and outside it", () => {
      const view = refused({ total: 4_096, basis: "served", overflow: "silent" });
      const sentence = `The model server gives this model 4,096 tokens. ${REST}`;

      expect(view.items.at(-1)?.detail).toBe(sentence);
      expect(describeRunFailure(view)).toBe(sentence);
    });

    test("names the setting where the drive recorded that it decided", () => {
      const view = refused({ total: 4_096, basis: "setting", overflow: "error" });

      expect(describeRunFailure(view)).toBe(`LLM_CONTEXT_WINDOW is set to 4,096 tokens. ${REST}`);
    });

    test.each([undefined, null, "setting"])("claims no setting when the drive recorded %p", (window) => {
      expect(describeRunFailure(refused(window))).toBe(`The model server gives this model 4,096 tokens. ${REST}`);
    });

    // The last drive is the one that refused. An earlier one started, so its window is not what ended the run.
    test("names what decided the window of the last drive, not of the one before it", () => {
      const setting = { total: 4_096, basis: "setting", overflow: "error" };
      const served = { total: 4_096, basis: "served", overflow: "silent" };
      const ofTwo = (first: unknown, last: unknown) =>
        describeRunFailure(refused(last, { limitTokens: 4_096 }, [first]));

      expect(ofTwo(served, setting)).toBe(`LLM_CONTEXT_WINDOW is set to 4,096 tokens. ${REST}`);
      expect(ofTwo(setting, served)).toBe(`The model server gives this model 4,096 tokens. ${REST}`);
    });

    test("without its size is described without a number of its own", () => {
      expect(describeRunFailure(refused(undefined, null))).toBe(FAILURE_SENTENCE_OF["context-window-too-small"]);
    });
  });

  test("a window recorded beside another reason changes nothing about that reason's sentence", () => {
    const view = overflowed({ limitTokens: 32_768, requestedTokens: 40_012 }, "model-unavailable");

    expect(describeRunFailure(view)).toBe(FAILURE_SENTENCE_OF["model-unavailable"]);
  });

  // A failure sentence is the repair any engine's user follows, so an engine's own spelling of that repair belongs to
  // its package's refusal text, never to Studio's sentence.
  test.each(Object.keys(FAILURE_SENTENCE_OF) as AgentRunFailureReason[])(
    "the sentence a run that failed %s shows names no engine",
    (reason) => {
      expect(enginesNamedIn(failureDetail(reason))).toEqual([]);
    },
  );

  test("no sentence a MongoDB run can reach names an agent credential or the plan that admits a statement", () => {
    // Only the credential reason names an agent credential, which a MongoDB run reaches only on a seed that sets one,
    // and every other sentence must give advice any MongoDB run can follow: no credential field and no SQL Server
    // SHOWPLAN step, neither of which a MongoDB connection without an agent credential has.
    const reachable = (Object.keys(FAILURE_SENTENCE_OF) as AgentRunFailureReason[]).filter(
      (reason) => reason !== "agent-credential-unusable",
    );
    for (const reason of reachable) {
      expect(failureDetail(reason), reason).not.toContain("agent credential");
      expect(failureDetail(reason), reason).not.toContain("plan that admits");
    }
  });

  /*
    The prose a run ends on used to be returned to the caller and dropped. These pin
    the two halves of showing it: the entry that carries the words, and the ending
    that says the run stopped without a cited report — which is the difference
    between "succeeded" and "answered".
  */
  test("the rail names the model that drove the run, and never the document behind it", () => {
    /*
      Two halves, and the second is the one worth having.

      SHOWN: which model produced a run was not visible anywhere in this interface. For somebody
      running several local models it is the first thing they want to know about a run they are
      reading back, and the ledger now carries it.

      NOT SHOWN: the tuning provenance the same event carries. Its digest is an auditing detail —
      it answers "which settings drove this" for whoever deploys the server, and that reader has
      `GET /api/agent/config`. Asserted as an absence rather than trusted to the mapping, which is
      how the path would have been caught had it stayed on the event at all.
    */
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
      event({
        kind: "event",
        event: {
          kind: "driver-resolved",
          atMs: 3,
          modelId: "qwen3:8b",
          provider: "ollama",
          tuning: { origin: "operator", digest: "c".repeat(64) },
        },
      }),
    ]);

    const driver = view.items.at(-1);
    expect(driver?.headline).toBe("Driven by qwen3:8b");
    expect(driver?.chrome).toBe(true);
    expect(driver?.tone).toBe("neutral");
    // The digest is the whole of what the event carries about the document now — the path was
    // removed from the event itself, because this record is served to the run's owner and a
    // server path is not theirs. The rail still must not print the digest: it identifies a
    // deployment's configuration and answers a question the user did not ask.
    expect(JSON.stringify(view.items)).not.toContain("c".repeat(64));
  });

  test("the model's closing prose becomes an entry of its own", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "closing-statement", atMs: 8, text: "Start with the salary index." },
      }),
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "succeeded", stopReason: "model-stopped" },
      }),
    ]);

    const closing = view.items.at(-2);
    expect(closing?.headline).toBe("Closing statement");
    // Carried as PROSE rather than as a detail: `detail` is the app's own words, and
    // this is the model's — a distinction the surface reads, because prose is what it
    // renders with the structure the model wrote (#373 review).
    expect(closing?.prose).toBe("Start with the salary index.");
    expect(closing?.detail).toBeUndefined();
    expect(closing?.tone).toBe("progress");
    expect(view.items.at(-1)?.detail).toBe("The model stopped without composing a cited report.");
  });

  /*
    A plan run's drafted statement, as the timeline reads it (item 5 of the plan-mode
    SQL-generator design of 2026-08-15). The statement CARD is item 7; what is pinned
    here is the honesty of the line the fold produces in the meantime, because every
    sentence in it is a claim about a statement the user may be about to run.
  */
  describe("a plan run's drafted statement", () => {
    const drafted = (entry: AgentLedgerEntry) => foldLedgerEntries([OPENED, entry]).items.at(-1);

    test("a read of known tables is reported without claiming it will run", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "SELECT title FROM film",
            dialect: "postgres",
            readOnly: true,
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      );

      expect(item?.headline).toBe("Statement drafted");
      expect(item?.detail).toContain("had no objection, which is not a promise about what it does");
      // The limit item 6 of the design says must be stated wherever the claim is made:
      // an inventory records what exists, not what this user's role may select from.
      expect(item?.detail).toContain("not what your role is permitted to read");
      // No hand-off from this entry yet: the statement card that can mark a write as a
      // write is item 7, and an "Open in new tab" control here would run ahead of it.
      expect(item?.applySql).toBeUndefined();
    });

    test("a guard objection is marked in the headline, with the guard's own reason", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "DELETE FROM film",
            dialect: "postgres",
            readOnly: false,
            guardViolation: "NON_READ_STATEMENT",
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      );

      expect(item?.headline).toBe("Statement drafted, not classified as a read");
      expect(item?.detail).toContain("NON_READ_STATEMENT");
      expect(item?.detail).toContain("marked, not blocked");
    });

    /*
      `readOnly` is `inspectAgentStatement(sql) === null` and nothing more, and four of
      that guard's six objections say only that it could not READ the text: unclosed
      spans, a run two dialects disagree about, a second statement, and no statement at
      all. Its own header records that it over-refuses legitimate reads on purpose —
      PostgreSQL's `#>`/`#>>` jsonb operators among them.

      So the headline states the CLASSIFICATION and never the effect. A pure jsonb read
      announced as "not a read" is the overstatement this repository is repeatedly
      caught in, and it would be made about the one statement on this surface a user is
      most likely to act on.
    */
    test("an objection the guard could not classify is not announced as a write", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "SELECT payload #>> '{a,b}' FROM events",
            dialect: "postgres",
            readOnly: false,
            guardViolation: "DIALECT_AMBIGUOUS_TEXT",
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      );

      expect(item?.headline).toBe("Statement drafted, not classified as a read");
      expect(`${item?.headline} ${item?.detail}`).not.toContain("change or delete");
      expect(item?.detail).toContain("DIALECT_AMBIGUOUS_TEXT");
    });

    /*
      The names are COUNTED and not spoken: they are model and engine text, and the
      rule this whole fold follows is that untrusted content never enters a sentence
      the user reads as the application speaking.
    */
    test("names the inventory does not hold are counted, not quoted into the app's sentence", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "SELECT * FROM payments",
            dialect: "postgres",
            readOnly: true,
            identifiers: { kind: "checked", unknownTables: ["payments"] },
          },
        }),
      );

      expect(item?.detail).toContain("1 name(s) it uses are not in the inventory this run read");
      expect(item?.detail).not.toContain("payments");
    });

    test("a run with no inventory says nothing was checked, rather than that nothing was wrong", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "SELECT 1",
            dialect: "mongodb",
            readOnly: true,
            identifiers: { kind: "no-inventory" },
          },
        }),
      );

      expect(item?.detail).toContain("were not checked at all");
    });

    /*
      #414. Both of this entry's checks are SQL readers, and grounding plan mode on the
      engines that speak no SQL made both wrong at once. The guard reads every string as
      SQL: a correct MongoDB aggregation leads with the word `DB`, which is in no read
      allowlist, so it came back `NON_READ_STATEMENT` — and the two-way headline then
      announced a purely-reading pipeline as a statement the guard had objected to.

      What is wrong there is not the verdict's strength but its SUBJECT. So both
      sentences move to the CHECK: what it can read, and that it did not read this. The
      three sentences below are distinct from both of the branches they sit beside,
      because a reader who cannot tell "the guard objected" from "the guard never
      looked" has been told the same thing about two different situations.
    */
    test("a draft the guard cannot read is reported as unexamined, not as one it objected to", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: 'db.orders.aggregate([{ $group: { _id: "$customerId" } }])',
            dialect: "mongodb",
            readOnly: false,
            guardApplicable: false,
            identifiers: { kind: "not-applicable" },
          },
        }),
      );

      expect(item?.headline).toBe("Statement drafted, not examined by the statement guard");
      expect(item?.detail).toContain("The statement guard reads SQL, and this engine's statements are not SQL");
      expect(item?.detail).toContain("nothing here examined this draft at all");
      // Never the sentence that blames the draft, and never a reason code: there was no
      // objection to record.
      expect(item?.detail).not.toContain("did not read this as a bounded read");
      expect(item?.detail).not.toContain("NON_READ_STATEMENT");
    });

    /*
      The identifier half says something the `no-inventory` branch cannot: an inventory
      usually WAS read on this path — grounding is what reached these engines — and what
      is missing is a reader that can find a collection name inside an aggregation
      pipeline. A user told "no inventory was read" would go looking for a grounding
      failure that did not happen.
    */
    test("the name check says its own reach failed, not that no inventory was read", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "prefix users:",
            dialect: "libredb",
            readOnly: false,
            guardApplicable: false,
            identifiers: { kind: "not-applicable" },
          },
        }),
      );

      expect(item?.detail).toContain("The name check reads SQL too");
      expect(item?.detail).not.toContain("No schema inventory was read for this run");
    });

    /*
      The field is optional on the event because ledgers under `.workflow-data` written
      before #414 do not carry it — and an absent value reads as `true` truthfully,
      since plan mode was then grounded on PostgreSQL and SQLite alone and every draft
      it recorded was SQL the guard did read. So an old entry must fold exactly as it
      always did.
    */
    test("a ledger written before the field existed folds to the branches it was written under", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "DELETE FROM film",
            dialect: "postgres",
            readOnly: false,
            guardViolation: "NON_READ_STATEMENT",
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      );

      expect(item?.headline).toBe("Statement drafted, not classified as a read");
      expect(item?.detail).toContain("NON_READ_STATEMENT");
      // And the card is handed the DEFAULT rather than the absence: the fold resolves
      // it once, here, so no consumer can spell the derivation the wrong way round and
      // report a PostgreSQL draft as one written in a language the guard cannot read.
      expect(item?.planStatement?.guardApplicable).toBe(true);
    });

    test("the card is handed the guard's reach when the ledger recorded it", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "prefix users:",
            dialect: "libredb",
            readOnly: false,
            guardApplicable: false,
            identifiers: { kind: "not-applicable" },
          },
        }),
      );

      expect(item?.planStatement).toEqual({
        sql: "prefix users:",
        readOnly: false,
        guardApplicable: false,
        identifiers: { kind: "not-applicable" },
        // This ledger holds no capture, so the fold's default word stands (#414).
        noun: { singular: "table", plural: "tables" },
      });
    });

    /*
      #3379. A draft the guard cannot read is read by the engine's own request check where its provider package
      states one, and the entry says which check it was and what it said, never more: a refusal is marked in the
      headline with the check's own sentence quoted, and a draft the check did not refuse reads as drafted, with what
      that does not promise.
    */
    const requestChecked = (
      requestCheck: PlanDraftRequestCheck,
      identifiers: Extract<AgentRunEvent, { kind: "plan-statement-drafted" }>["identifiers"] = {
        kind: "not-applicable",
      },
    ) =>
      drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "scan orders",
            dialect: "acme",
            readOnly: false,
            guardApplicable: false,
            identifiers,
            requestCheck,
          },
        }),
      );

    test("a draft the editor's check refuses is marked in the headline, and the check's sentence is quoted", () => {
      const sentence = `refused ${randomUUID()}`;
      const requestCheck: PlanDraftRequestCheck = { rules: "editor", verdict: "refused", sentence };
      const item = requestChecked(requestCheck);

      expect(item?.headline).toBe("Statement drafted, refused by the engine's request check");
      expect(
        item?.detail?.startsWith(
          "The check this engine's editor runs before it sends a statement refuses this draft, in the sentence quoted below. It is marked, not blocked: nothing was run.",
        ),
      ).toBe(true);
      // The check's words are content, quoted, never spliced into the app's sentence.
      expect(item?.quoted).toBe(sentence);
      expect(item?.detail).not.toContain(sentence);
      expect(item?.planStatement?.requestCheck).toEqual(requestCheck);
    });

    test("a draft the agent request rules refuse says whose rules they are", () => {
      const sentence = `refused ${randomUUID()}`;
      const item = requestChecked({ rules: "agent", verdict: "refused", code: "bad-sequence", sentence });

      expect(item?.headline).toBe("Statement drafted, refused by the engine's request check");
      expect(
        item?.detail?.startsWith(
          "This engine's request rules refuse this draft, in the sentence quoted below. It is marked, not blocked: nothing was run.",
        ),
      ).toBe(true);
      expect(item?.quoted).toBe(sentence);
    });

    test("a draft a request check did not refuse reads as drafted, with what that does not promise", () => {
      const editor = requestChecked({ rules: "editor", verdict: "accepted" });
      expect(editor?.headline).toBe("Statement drafted");
      expect(
        editor?.detail?.startsWith(
          "The check this engine's editor runs before it sends a statement read this draft and did not refuse it, which is not a promise about what it does.",
        ),
      ).toBe(true);
      expect(editor?.quoted).toBeUndefined();

      const agent = requestChecked({ rules: "agent", verdict: "accepted" });
      expect(agent?.headline).toBe("Statement drafted");
      expect(
        agent?.detail?.startsWith(
          "This engine's request rules read this draft and did not refuse it, which is not a promise about what it does.",
        ),
      ).toBe(true);
      expect(agent?.quoted).toBeUndefined();
      expect(agent?.planStatement?.requestCheck).toEqual({ rules: "agent", verdict: "accepted" });
    });

    test("a request-checked draft whose names nothing read says so without naming SQL", () => {
      const item = requestChecked({ rules: "agent", verdict: "accepted" });

      expect(
        item?.detail?.endsWith(
          "The objects this draft names were not looked for in the inventory: the request check reads how a request is written, not whether what it names exists.",
        ),
      ).toBe(true);
      expect(item?.detail).not.toContain("reads SQL");
    });

    test("a request-checked draft keeps the name check's finding", () => {
      const item = requestChecked(
        { rules: "agent", verdict: "accepted" },
        { kind: "checked", unknownTables: ["ghost"] },
      );

      expect(
        item?.detail?.endsWith(
          "1 name(s) it uses are not in the inventory this run read, so it may not run as written.",
        ),
      ).toBe(true);
      expect(item?.detail).not.toContain("ghost");
    });

    test("a request-checked entry holds no em or en dash", () => {
      const entries = [
        requestChecked({ rules: "editor", verdict: "refused", sentence: "refused" }),
        requestChecked({ rules: "editor", verdict: "accepted" }),
        requestChecked({ rules: "agent", verdict: "refused", code: "c", sentence: "refused" }),
        requestChecked({ rules: "agent", verdict: "accepted" }, { kind: "checked", unknownTables: ["ghost"] }),
      ];
      for (const item of entries) {
        const text = `${item?.headline} ${item?.detail} ${item?.quoted ?? ""}`;
        // By code point, so no dash is written in this file: U+2013 is the en dash and U+2014 the em dash.
        expect(text).not.toContain(String.fromCodePoint(0x2013));
        expect(text).not.toContain(String.fromCodePoint(0x2014));
      }
    });

    /*
      The language the server resolved from the run's capabilities when it recorded the draft
      (#1089). The rail renders the card with no capabilities, so this is the one fact that tints
      a draft of a JSON dialect in its own accent rather than the neutral one, and the fold carries
      it as recorded. A ledger written before the field existed carries none, and the fold adds none.
      The dialect and its tab's Monaco id are read at run time from a planted package engine whose
      entry states a dialect: no bundled engine states one since LibreDB's moved into its provider
      package (#3182).
    */
    test("the card is handed the editor language the server recorded with the draft", () => {
      const editor = plantedEditorEngine().engine.client.editor;
      if (editor.queryDialect === null) throw new Error("the planted engine's entry states no dialect");
      const language = editor.tabEditor.monacoId as EditorLanguage;
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "get /config/ --prefix",
            dialect: editor.queryDialect,
            language,
            readOnly: false,
            guardApplicable: false,
            identifiers: { kind: "not-applicable" },
          },
        }),
      );

      expect(item?.planStatement?.language).toBe(language);
    });

    /*
      Item 7: the statement itself has to REACH the surface, or the card cannot show
      it. The fold carries the ledger's own record — the text, the guard's verdict and
      what the identifier check found — rather than a rendering of it, because the
      card decides how a write is marked and the fold decides nothing about pixels.
    */
    test("the ledger's own record is carried to the surface, verbatim", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "DELETE FROM film WHERE id = 1",
            dialect: "postgres",
            readOnly: false,
            guardViolation: "NON_READ_STATEMENT",
            identifiers: { kind: "checked", unknownTables: ["payments"] },
          },
        }),
      );

      expect(item?.planStatement).toEqual({
        sql: "DELETE FROM film WHERE id = 1",
        readOnly: false,
        // Resolved by the fold rather than absent: the card reads a plain boolean.
        guardApplicable: true,
        guardViolation: "NON_READ_STATEMENT",
        identifiers: { kind: "checked", unknownTables: ["payments"] },
        // Defaulted the same way, and for the same reason: no capture, no other word.
        noun: { singular: "table", plural: "tables" },
      });
      // Still no `applySql`, and that stays deliberate: that field drives the rail's
      // shared hydration control, whose "Open in new tab" carries no mark at all. The
      // card offers this statement through its OWN control, whose accessible name says
      // what the statement is.
      expect(item?.applySql).toBeUndefined();
    });

    test("a read carries no guard reason, because there was no objection to carry", () => {
      const item = drafted(
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "SELECT title FROM film",
            dialect: "sqlite",
            readOnly: true,
            identifiers: { kind: "no-inventory" },
          },
        }),
      );

      expect(item?.planStatement?.readOnly).toBe(true);
      expect(item?.planStatement?.guardViolation).toBeUndefined();
      expect(item?.planStatement?.identifiers).toEqual({ kind: "no-inventory" });
    });
  });

  /*
    The OTHER legitimate ending of a plan run (item 7 of the plan-mode SQL-generator
    design of 2026-08-15): the run says the schema does not support the question, on a
    line beginning with the marker its rules gave it.

    The marker is a PROTOCOL token, not something the model was writing for a reader,
    so it is stripped here and the rail renders the rest as its own card. What is
    pinned below is mostly the reading's deference to the ledger: the browser is not
    allowed to decide that a run refused when the SERVER recorded a statement for it,
    because the server's reader is fence-aware and this one is not.
  */
  describe("a plan run's refusal", () => {
    const PLANNING_OPENED: AgentLedgerEntry = { ...OPENED, mode: "planning" };

    /** The closing entry itself, which is the second item of every ledger below. */
    const closing = (text: string, ...rest: readonly AgentLedgerEntry[]) =>
      foldLedgerEntries([
        PLANNING_OPENED,
        event({ kind: "event", event: { kind: "closing-statement", atMs: 8, text } }),
        ...rest,
      ]).items[1];

    test("the marker becomes a refusal entry, and never reaches the user as text", () => {
      const item = closing("NO STATEMENT: there is no table holding rentals.\n\nWhich table records them?");

      expect(item?.planRefusal).toBe(true);
      expect(item?.headline).toBe("No statement drafted");
      // The model's own words survive in full; only the token is gone.
      expect(item?.prose).toBe("there is no table holding rentals.\n\nWhich table records them?");
      expect(item?.prose).not.toContain("NO STATEMENT");
    });

    test("the marker is read the way the SERVER reads it, or the two would disagree about the same run", () => {
      // The characters themselves, from the module that defines them. A second
      // spelling in the browser is a spelling that drifts, and the drift would show
      // as a run whose ledger says "refused" while the rail shows a closing statement.
      const item = closing(`${PLAN_NO_STATEMENT_MARKER} nothing here has a price.`);

      expect(item?.planRefusal).toBe(true);
      expect(item?.prose).toBe("nothing here has a price.");
    });

    /*
      The marker INSIDE a fenced block is that block's text, not the run's refusal —
      the server's reader ignores everything between fences, so a run like this records
      no statement AND no refusal, and the verdict scores it `no-statement`. The browser
      used a fence-blind regex and called it a successful refusal, so the same run was
      reported two different ways by two different readers. It now asks the server's
      reader (#396 review).

      Note the block is tagged `text`: that is what makes this survive the ledger check
      above. A query-tagged block would have recorded a statement and never reached the
      refusal path at all, which is why the earlier "only consulted when no statement
      was recorded" argument did not close the hole.
    */
    test("a marker inside a fenced block is that block's text, not the run's refusal", () => {
      const item = closing(
        ["Here is the shape of a refusal:", "", "```text", "NO STATEMENT: example", "```"].join("\n"),
      );

      expect(item?.planRefusal).toBeUndefined();
      expect(item?.headline).not.toBe("No statement drafted");
    });

    test("a lower-cased marker still refuses, matching the server's own reading", () => {
      const item = closing("no statement: I cannot see a customers table.");

      expect(item?.planRefusal).toBe(true);
      expect(item?.prose).toBe("I cannot see a customers table.");
    });

    test("a closing statement with no marker is a closing statement", () => {
      const item = closing("Start with the salary index.");

      expect(item?.planRefusal).toBeUndefined();
      expect(item?.headline).toBe("Closing statement");
      expect(item?.prose).toBe("Start with the salary index.");
    });

    /*
      The case the naive reading would get wrong. The server's reader ignores
      everything inside a fence, so a statement quoting the marker is still a
      statement — and it RECORDED one. The browser defers to that rather than
      overruling it, and the prose keeps every character the model wrote.
    */
    test("a run whose ledger holds a statement is not re-read as a refusal", () => {
      const text = "```sql\nSELECT 'NO STATEMENT: not this one'\n```";
      const item = closing(
        text,
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 9,
            sql: "SELECT 'NO STATEMENT: not this one'",
            dialect: "postgres",
            readOnly: true,
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      );

      expect(item?.planRefusal).toBeUndefined();
      expect(item?.headline).toBe("Closing statement");
      expect(item?.prose).toBe(text);
    });

    /*
      The real ledger shape, and the one no test had: a plan run's closing prose HOLDS
      the fenced statement, and `recordPlanStatement` writes the drafted event from it
      immediately afterwards. So the same SQL reaches the rail twice — once as a fenced
      block inside the prose, where #389's per-block "Open in new tab" carries no mark
      at all, and once in the statement card that marks it.

      The unmarked control is the silent hand-off the design's item 4 exists to
      prevent, so the fold tells the surface which closing entry the run's deliverable
      was already offered from. The card is the marked hand-off; the prose keeps its
      copy controls and loses only the editor button it could not label honestly.
    */
    test("the closing prose a statement was read out of is flagged, so its blocks are not offered unmarked", () => {
      const item = closing(
        "```postgres\nDELETE FROM film WHERE rental_count = 0\n```\n\nIt removes the unrented titles.",
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 9,
            sql: "DELETE FROM film WHERE rental_count = 0",
            dialect: "postgres",
            readOnly: false,
            guardViolation: "NON_READ_STATEMENT",
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      );

      expect(item?.planStatementRecorded).toBe(true);
    });

    test("a plan run that drafted nothing keeps the fence reading #389 gave it", () => {
      // The fallback is unchanged where there is no card to defer to: a run whose
      // ledger records no statement has nothing else offering its blocks.
      expect(closing("```postgres\nSELECT 1\n```")?.planStatementRecorded).toBeUndefined();
    });

    test("an agent run's closing statement is never read as a plan refusal", () => {
      // Only a PLAN run has this contract. An agent run's closing prose is the model
      // talking, and the marker is not a token it was given.
      const item = foldLedgerEntries([
        OPENED,
        event({ kind: "event", event: { kind: "closing-statement", atMs: 8, text: "NO STATEMENT: nothing to add." } }),
      ]).items.at(-1);

      expect(item?.planRefusal).toBeUndefined();
      expect(item?.prose).toBe("NO STATEMENT: nothing to add.");
    });
  });

  test("the app's own lines carry no prose, so nothing else is rendered as the model's", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "succeeded", stopReason: "model-stopped" },
      }),
    ]);

    expect(view.items[0]?.prose).toBeUndefined();
    expect(view.items[1]?.prose).toBeUndefined();
  });

  test("a run that ran out of steps says so, and keeps what it gathered", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "failed", stopReason: "turn-limit" } }),
    ]);

    expect(view.items.at(-1)?.detail).toBe(
      "The run reached its step limit before it finished. What it had gathered is above.",
    );
  });

  /*
    The limit named, and named as the ANSWER's length (#2291).

    The reader's next question about this ending is why an answer stopped mid-sentence, and the
    two limits this run can meet are repaired in opposite ways: one by waiting less, this one by
    writing less. A sentence that said "time limit" would send a user to restart a run that was
    never short of time.
  */
  test("a run whose answer was cut names the length limit rather than the clock", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "failed", stopReason: "model-output-limit" },
      }),
    ]);

    expect(view.items.at(-1)?.detail).toBe(
      "The model's answer was cut at the model server's length limit for one reply.",
    );
  });

  /*
    Which surface says WHAT, pinned against the shape a real run writes (#2291).

    A run the loop ends at an output limit also carries a verdict with `no-report`, because it
    filed nothing, and the timeline prefers the shortfall: the entry says what the run did not
    produce. The stop sentence is then read off the timeline, by the answer card and the rail,
    through `describeRunFailure`, which never consults the verdict. Both are the design, and the
    test above alone would hide half of it by building a record no real run writes.
  */
  test("a cut answer that also missed its report says so on each surface, and the card still names the limit", () => {
    const timeline = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "run-finished",
          atMs: 9,
          status: "failed",
          stopReason: "model-output-limit",
          goalVerdict: { outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["no-report"] },
        },
      } as AgentLedgerEntry & { kind: "event" }),
    ]);

    // The timeline says what is missing, which is the more specific fact about the run.
    expect(timeline.items.at(-1)?.detail).toBe(
      "The run finished without composing a cited report, so nothing it found was written down.",
    );
    // Above the timeline, the same run is told how it ended.
    expect(describeRunFailure(timeline)).toBe(
      "The model's answer was cut at the model server's length limit for one reply.",
    );
  });

  test("a deadline and a cancellation each get their own account", () => {
    const ended = (stopReason: "deadline-exceeded" | "cancelled") =>
      foldLedgerEntries([
        OPENED,
        event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "failed", stopReason } }),
      ]).items.at(-1)?.detail;

    expect(ended("deadline-exceeded")).toBe("The run reached its time limit before it finished.");
    expect(ended("cancelled")).toBe("Stopped because it was cancelled.");
  });

  test("a run that composed a report does not also announce that it stopped", () => {
    // The report is already in the timeline above; a line saying a report exists
    // would be the entry repeating its neighbour.
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "succeeded", stopReason: "report-composed" },
      }),
    ]);

    expect(view.items.at(-1)?.detail).toBeUndefined();
  });

  test("a drive that died outside the loop is described by that, not by the loop's exit", () => {
    // Both can be present on a ledger written by a drive that failed after the loop
    // had already recorded how it stopped. The drive failure is the more specific
    // account of what happened, so it is the one a user reads.
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "run-finished",
          atMs: 9,
          status: "failed",
          reason: "model-unavailable",
          stopReason: "model-stopped",
        },
      }),
    ]);

    expect(view.items.at(-1)?.detail).toBe("The model provider is not configured or could not be reached.");
  });

  test("a run the loop ended on a model timeout keeps its stop reason beside a null failure reason (#1461)", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "failed", stopReason: "model-timeout" } }),
    ]);

    expect(view.failureReason).toBeNull();
    expect(view.stopReason).toBe("model-timeout");
  });

  test("an ending with no reason claims none", () => {
    // Most endings need none: succeeded, cancelled, and a loop that stopped on its
    // own terms are fully described by the status. A default sentence here would
    // invent a cause for runs that had one recorded nowhere.
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "failed" } }),
    ]);

    expect(view.failureReason).toBeNull();
    expect(view.stopReason).toBeNull();
    expect(view.items.at(-1)?.detail).toBeUndefined();
  });

  test("a run that succeeded says so", () => {
    const view = foldLedgerEntries([
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "succeeded" } }),
    ]);

    expect(view.status).toBe("succeeded");
    expect(view.items[0].headline).toBe("Run succeeded");
    expect(view.items[0].tone).toBe("done");
  });

  test("a cancelled run says so", () => {
    const view = foldLedgerEntries([
      event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "cancelled" } }),
    ]);

    expect(view.status).toBe("cancelled");
    expect(view.items[0].headline).toBe("Run cancelled");
  });

  test("a planning run's header says planning", () => {
    const view = foldLedgerEntries([
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "planning" } }),
    ]);

    expect(view.items[0].headline).toBe("Run started in planning mode");
  });

  /**
   * What is SCAFFOLDING and what a run found, named by the fold (the rail redesign of
   * 2026-08-21).
   *
   * The rail collapses the run's chrome behind one summary line, and the flag is why it
   * can: matching headlines would make the app's own copy a protocol, and the first
   * reworded headline would silently promote a chrome entry to a substantive one. What is
   * chrome is a property of the event KIND, which is a fact this function holds.
   */
  describe("which entries are the run's own scaffolding", () => {
    test("the header, the drive starting and the schema capture are all chrome", () => {
      const view = foldLedgerEntries([
        OPENED,
        event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
        event({
          kind: "event",
          event: { kind: "context-captured", atMs: 3, fingerprint: "abcdef1234567890", tableCount: 12 },
        }),
      ]);

      expect(view.items.map((item) => item.chrome)).toEqual([true, true, true]);
      // And they are still folded in FULL: the flag is a presentation hint, not a filter,
      // so the objective quoted under the header is still there to read.
      expect(view.items[0].quoted).toBe("why is checkout slow");
      expect(view.items[2].detail).toBe("12 tables, fingerprint abcdef12");
    });

    /**
     * U189: a capture whose provider could list nothing without configuration the connection lacks. "0 tables" read
     * as a database holding none; the line says nothing was listed, with the provider's reason.
     */
    test("a capture that listed nothing for want of configuration says so with its reason, not a count of none", () => {
      const reason = "this connection keeps no register map, so none of its points can be listed";
      const kinds = [
        { id: "coil", role: "relation", label: "Coil", labelPlural: "Coils", unavailable: reason },
        {
          id: "holding_register",
          role: "relation",
          label: "Holding register",
          labelPlural: "Holding registers",
          unavailable: reason,
        },
      ] as const;
      const snapshot = { connectionId: "c1", fingerprint: "abcdef1234567890", capturedAtMs: 1, objects: [], kinds };
      const view = foldLedgerEntries([
        event({
          kind: "event",
          event: { kind: "context-captured", atMs: 3, fingerprint: "abcdef1234567890", tableCount: 0, snapshot },
        } as AgentLedgerEntry & { kind: "event" }),
        event({
          kind: "event",
          event: {
            kind: "context-captured",
            atMs: 4,
            fingerprint: "1234567890abcdef",
            tableCount: 0,
            snapshot: {
              ...snapshot,
              fingerprint: "1234567890abcdef",
              kinds: [{ ...kinds[0], unavailable: undefined }],
            },
          },
        } as AgentLedgerEntry & { kind: "event" }),
      ]);

      expect(view.items[0].detail).toBe(`no tables listed (${reason}), fingerprint abcdef12`);
      expect(view.items[1].detail).toBe("0 tables, fingerprint 12345678");
    });

    test("anything the run FOUND is not chrome", () => {
      const view = foldLedgerEntries([
        event({
          kind: "event",
          event: {
            kind: "statement-drafted",
            atMs: 4,
            stepId: "s1",
            sql: "SELECT 1",
            rationale: "count the orders",
          },
        }),
        event({ kind: "event", event: { kind: "run-finished", atMs: 9, status: "succeeded" } }),
      ]);

      expect(view.items.every((item) => item.chrome === undefined)).toBe(true);
    });
  });

  /**
   * #3377: an inventory its reading left in part. The entry is the one place a reader learns, before the answer, that
   * an object of an unread part was not given to the run, so it is a substantive entry with its own headline and not
   * folded under Run setup; the part is named in Studio's words and the reason quoted as the engine said it.
   */
  describe("an inventory read in part", () => {
    const FUNCTION_REASON = "Redis refused the read: the 'function|list' command is not granted (NOPERM).";
    const CATALOG_REASON = "[CATALOG_NOT_FOUND] The catalog studio_unloaded is not loaded.";
    const KINDS = [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
      { id: "function", role: "routine", label: "Function Library", labelPlural: "Function Libraries" },
    ] as const;
    const captured = (snapshot: Record<string, unknown>): AgentLedgerEntry =>
      event({
        kind: "event",
        event: {
          kind: "context-captured",
          atMs: 3,
          fingerprint: "abcdef1234567890",
          tableCount: 1,
          snapshot: {
            connectionId: "c1",
            fingerprint: "abcdef1234567890",
            capturedAtMs: 1,
            objects: [{ name: "orders", kind: "table", columns: [] }],
            kinds: KINDS,
            ...snapshot,
          },
        },
      } as unknown as AgentLedgerEntry & { kind: "event" });
    const reused = (extra: Record<string, unknown>): AgentLedgerEntry =>
      event({
        kind: "event",
        event: { kind: "context-reused", atMs: 3, fingerprint: "abcdef1234", tableCount: 1, ageMs: 0, ...extra },
      } as AgentLedgerEntry & { kind: "event" });

    test("a capture that left a part unread folds to its own headline, names the part and quotes the reason, outside Run setup", () => {
      const view = foldLedgerEntries([
        captured({
          unreadParts: [
            { read: "list", container: "0", containerLabel: "Database", kind: "function", reason: FUNCTION_REASON },
          ],
        }),
      ]);

      expect(view.items[0].headline).toBe("Schema captured in part");
      expect(view.items[0].detail).toBe(
        '1 table, fingerprint abcdef12. Not given to this run, because the server could not read it: the Function Libraries of the Database "0".',
      );
      expect(view.items[0].quoted).toBe(FUNCTION_REASON);
      expect(view.items[0].chrome).toBeUndefined();
      // Still the run's grounding: the surfaces that state where an answer came from read it as they read a whole one.
      expect(view.capture?.fingerprint).toBe("abcdef1234567890");
    });

    test("a kind that could not be read and a catalog that could not be listed are stated the same way", () => {
      const view = foldLedgerEntries([
        captured({
          kinds: [KINDS[0], { ...KINDS[1], unavailable: FUNCTION_REASON }],
          unreadContainers: {
            count: 1,
            label: "Catalog",
            labelPlural: "Catalogs",
            read: ["spark_catalog"],
            unlistedParents: [{ path: "studio_unloaded", label: "Catalog", reason: CATALOG_REASON }],
          },
        }),
      ]);

      expect(view.items[0].headline).toBe("Schema captured in part");
      expect(view.items[0].detail).toBe(
        '1 table, fingerprint abcdef12. Not given to this run, because the server could not read them: the Function Libraries; and the Catalog "studio_unloaded".',
      );
      // Each distinct reason on its own line.
      expect(view.items[0].quoted).toBe(`${FUNCTION_REASON}\n${CATALOG_REASON}`);
      expect(view.items[0].chrome).toBeUndefined();
    });

    test("a reused inventory that left a part unread says so", () => {
      const view = foldLedgerEntries([
        reused({
          unread: {
            named: [
              { part: 'the Function Libraries of the Database "0"', reason: FUNCTION_REASON },
              { part: 'the Function Libraries of the Database "1"', reason: FUNCTION_REASON },
              { part: 'the Catalog "studio_unloaded"', reason: CATALOG_REASON },
            ],
            notNamed: 2,
          },
        }),
      ]);

      expect(view.items[0].headline).toBe("Schema reused in part");
      expect(view.items[0].detail).toBe(
        '1 table, fingerprint abcdef12, read by an earlier run and under a minute old. Not given to this run, because the server could not read them: the Function Libraries of the Database "0"; the Function Libraries of the Database "1"; the Catalog "studio_unloaded"; and 2 more.',
      );
      expect(view.items[0].quoted).toBe(`${FUNCTION_REASON}\n${CATALOG_REASON}`);
      expect(view.items[0].chrome).toBeUndefined();
    });

    test("a capture whose foreign keys or indexes were not read names the part", () => {
      const reason = "row budget: 61204 rows > 50000 allowed";
      const view = foldLedgerEntries([captured({ unreadCatalogParts: [{ part: "foreign-keys", reason }] })]);

      expect(view.items[0].headline).toBe("Schema captured in part");
      expect(view.items[0].detail).toBe(
        "1 table, fingerprint abcdef12. Not given to this run, because the server could not read it: the foreign keys.",
      );
      expect(view.items[0].quoted).toBe(reason);
    });

    test("a capture reads the same as the stream sends it, with its objects counted, as it does whole", () => {
      const unavailable = KINDS.map((kind) => ({ ...kind, unavailable: "no register map is configured" }));
      for (const snapshot of [
        {},
        { kinds: unavailable },
        { kinds: unavailable, objects: [] },
        { unreadCatalogParts: [{ part: "indexes", reason: "refused" }] },
      ]) {
        const whole = captured(snapshot);
        const line = JSON.stringify(streamedLedgerEntry(whole));

        expect(line).toContain('"objects":[]');
        expect(foldLedgerEntries([parseLedgerLine(line) as AgentLedgerEntry])).toEqual(foldLedgerEntries([whole]));
      }
    });

    test("a whole capture and a whole reuse fold exactly as before", () => {
      const view = foldLedgerEntries([captured({}), reused({})]);

      expect(view.items.map(({ headline, detail, quoted, chrome }) => ({ headline, detail, quoted, chrome }))).toEqual([
        { headline: "Schema captured", detail: "1 table, fingerprint abcdef12", quoted: undefined, chrome: true },
        {
          headline: "Schema reused",
          detail: "1 table, fingerprint abcdef12, read by an earlier run and under a minute old",
          quoted: undefined,
          chrome: undefined,
        },
      ]);
    });
  });

  /**
   * The run's grounding, folded once for the surfaces that state where an answer came
   * from rather than the order it arrived in.
   */
  describe("the capture a run was grounded on", () => {
    const captured = (fingerprint: string, tableCount: number, noun?: unknown): AgentLedgerEntry =>
      event({
        kind: "event",
        event: { kind: "context-captured", atMs: 3, fingerprint, tableCount, ...(noun === undefined ? {} : { noun }) },
      } as AgentLedgerEntry & { kind: "event" });

    test("it carries what the capture covered, in the word the capture recorded", () => {
      const view = foldLedgerEntries([captured("ctx_druid00", 3, { singular: "datasource", plural: "datasources" })]);

      expect(view.capture).toEqual({
        fingerprint: "ctx_druid00",
        tableCount: 3,
        noun: { singular: "datasource", plural: "datasources" },
      });
    });

    test("a run that captured nothing has no capture, which is not an empty one", () => {
      expect(foldLedgerEntries([OPENED]).capture).toBeNull();
    });

    test("a run that captured twice reports the reading it finished with", () => {
      // A citation is resolved by fingerprint and keeps every capture; this field is the
      // provenance of the ANSWER, and the answer was composed on the last reading.
      const view = foldLedgerEntries([captured("ctx_first0", 2), captured("ctx_second", 9)]);

      expect(view.capture?.fingerprint).toBe("ctx_second");
      expect(view.capture?.tableCount).toBe(9);
      // The default word, for a ledger written before the field: unchanged.
      expect(view.capture?.noun).toEqual({ singular: "table", plural: "tables" });
    });
  });

  test("a captured schema reports what it covers, not the inventory", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: { kind: "context-captured", atMs: 3, fingerprint: "abcdef1234567890", tableCount: 12 },
      }),
    ]);

    expect(view.items[0].headline).toBe("Schema captured");
    expect(view.items[0].detail).toBe("12 tables, fingerprint abcdef12");
    expect(view.items[0].quoted).toBeUndefined();
  });

  /*
    The capture that was REFUSED (B54).

    It reads as a capture that did not happen rather than as a failure of the run: an
    ungrounded run continues, and on the engines this server cannot ground that is its
    ordinary state. What must never appear is a count — "0 tables" would be this
    component stating a fact about the database from an event that measured nothing.
  */
  test("a refused capture says so, and names the row budget when that is what refused it", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "context-unavailable",
          atMs: 3,
          reasonCode: "CATALOG_READ_REFUSED",
          detail: "The columns inventory was refused.",
          rowBudget: { projected: 536, allowed: 200 },
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Schema not captured");
    expect(view.items[0].detail).toBe("CATALOG_READ_REFUSED: 536 rows read against a bound of 200");
    // Chrome, like the successful capture beside it: it is the run's own scaffolding
    // rather than something the run found.
    expect(view.items[0].chrome).toBe(true);
    // And it is NOT a capture. The fold's `capture` field is what other surfaces read as
    // the provenance of an answer, and a refusal is provenance for nothing.
    expect(view.capture).toBeNull();
  });

  /*
    The inventory the run REUSED (B56).

    `heldSnapshotForConnection` has no expiry, so a plan run can be grounded on a reading
    taken before the user added the collection they are asking about — and such a run's
    ledger used to carry no context entry at all, which reads as a run that needed no
    grounding. The age is what the line exists to say.
  */
  test("a reused inventory says so, in the engine's own word, with the age of the reading", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "context-reused",
          atMs: 3,
          fingerprint: "abcdef1234",
          tableCount: 17,
          ageMs: 3 * 3_600_000 + 90_000,
          noun: { singular: "key pattern", plural: "key patterns" },
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Schema reused");
    expect(view.items[0].detail).toBe("17 key patterns, fingerprint abcdef12, read by an earlier run and 3 hours old");
    // It IS provenance: the run reasoned over this inventory, so the surfaces that state
    // where an answer came from read it exactly as they read a capture.
    expect(view.capture).toEqual({
      fingerprint: "abcdef1234",
      tableCount: 17,
      noun: { singular: "key pattern", plural: "key patterns" },
    });
    // And it charged nothing, which is the fact rather than an omission: the reuse is why
    // no catalog read happened.
    expect(view.budget.map((entry) => entry.used)).toEqual([0, 0, 0]);
  });

  test("a reused inventory with no noun on it is described in the default word", () => {
    // A ledger written before the noun was recorded reads as it always read.
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: { kind: "context-reused", atMs: 3, fingerprint: "abcdef1234", tableCount: 1, ageMs: 0 },
      }),
    ]);

    expect(view.items[0].detail).toBe("1 table, fingerprint abcdef12, read by an earlier run and under a minute old");
  });

  /*
    The age, in the coarsest unit that is still true. Every step rounds DOWN, so the line
    cannot claim a reading is older than it is — and under a minute is said in words,
    because a reading taken in this same drive is not a stale one.
  */
  test.each([
    [0, "under a minute old"],
    [59_999, "under a minute old"],
    [60_000, "1 minute old"],
    [119_000, "1 minute old"],
    [120_000, "2 minutes old"],
    [3_599_999, "59 minutes old"],
    [3_600_000, "1 hour old"],
    [7_200_000, "2 hours old"],
    [86_399_999, "23 hours old"],
    [86_400_000, "1 day old"],
    [172_800_000, "2 days old"],
  ])("an age of %ims reads as %s", (ageMs, said) => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: { kind: "context-reused", atMs: 3, fingerprint: "abcdef1234", tableCount: 2, ageMs },
      }),
    ]);

    expect(view.items[0].detail).toBe(`2 tables, fingerprint abcdef12, read by an earlier run and ${said}`);
  });

  test("a refused capture with no budget in it shows the reason alone", () => {
    // The other refusal family — a provider that cannot describe itself — where there is
    // no bound to name. The entry states the reason and stops, rather than printing a
    // pair of zeros (#477).
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "context-unavailable",
          atMs: 3,
          reasonCode: "PROVIDER_INVENTORY_TIMED_OUT",
          detail: "This database did not describe its own schema in time.",
        },
      }),
    ]);

    expect(view.items[0].detail).toBe("PROVIDER_INVENTORY_TIMED_OUT");
  });

  /*
    The word the timeline calls the inventory's rows by (#414).

    The prompt half of this was fixed first, and a live drive against a seeded Redis
    then showed the half a user actually reads still saying the other thing: the model
    was told "17 key pattern(s)", the sidebar called them Key Patterns, and the rail
    said "Schema captured — 17 tables, fingerprint ctx_f409" on run
    `arun_492bf2a7228e47e48f0caafa4da5d057`.

    The noun comes off the CAPTURE EVENT, so what is pinned here is that the fold reads
    it from the ledger and nowhere else: this function is pure over entries, it is what
    renders a run resumed weeks later, and a connection's labels are not a fact about
    a run that has already happened.
  */
  describe("the word an engine's inventory rows go by", () => {
    const KEY_PATTERNS = { singular: "key pattern", plural: "key patterns" };

    const captured = (event_: Record<string, unknown>): AgentLedgerEntry =>
      event({
        kind: "event",
        event: { kind: "context-captured", atMs: 3, fingerprint: "ctx_f4090000", tableCount: 17, ...event_ } as never,
      });

    test("a capture says what the engine calls what it read", () => {
      const view = foldLedgerEntries([captured({ noun: KEY_PATTERNS })]);

      expect(view.items[0].detail).toBe("17 key patterns, fingerprint ctx_f409");
    });

    test("one of them is not pluralized, and the plural is the provider's own", () => {
      // The plural is carried rather than derived because "key prefixes" is not
      // "key prefix" plus an s: the singular arm and the plural arm are separate
      // words the provider declared.
      const view = foldLedgerEntries([captured({ tableCount: 1, noun: KEY_PATTERNS })]);

      expect(view.items[0].detail).toBe("1 key pattern, fingerprint ctx_f409");
    });

    test("a ledger written before the noun existed reads exactly as it always did", () => {
      const view = foldLedgerEntries([captured({})]);

      expect(view.items[0].detail).toBe("17 tables, fingerprint ctx_f409");
    });

    test("a snapshot citation is resolved in the same words the capture used", () => {
      const view = foldLedgerEntries([
        captured({ noun: KEY_PATTERNS }),
        event({
          kind: "event",
          event: {
            kind: "report-composed",
            atMs: 11,
            claims: [
              {
                claim: "the keyspace groups under six prefixes",
                evidence: [{ source: "context-snapshot", fingerprint: "ctx_f4090000" }],
              },
            ] as never,
          },
        }),
      ]);

      expect(view.report?.claims[0].citations[0].detail).toBe("17 key patterns");
    });

    test("a plan run's name check speaks of the objects the engine names", () => {
      // The check itself is unchanged — it is the inventory's names against the
      // statement's — and only the sentence about it moves. It comes after the
      // capture in every real ledger, which is what lets a pure fold know the word.
      const view = foldLedgerEntries([
        { ...OPENED, mode: "planning" },
        captured({ noun: { singular: "datasource", plural: "datasources" } }),
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "SELECT page FROM wikipedia",
            dialect: "postgres",
            readOnly: true,
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      ]);
      const item = view.items.at(-1);

      expect(item?.detail).toContain("Every datasource it names is in the inventory this run read");
      // And the card below the entry is handed the same word, because the mark in its
      // applying control is a sentence too.
      expect(item?.planStatement?.noun).toEqual({ singular: "datasource", plural: "datasources" });
    });

    test("a plan run with no capture behind it still speaks of tables", () => {
      const view = foldLedgerEntries([
        { ...OPENED, mode: "planning" },
        event({
          kind: "event",
          event: {
            kind: "plan-statement-drafted",
            atMs: 8,
            sql: "SELECT title FROM film",
            dialect: "postgres",
            readOnly: true,
            identifiers: { kind: "checked", unknownTables: [] },
          },
        }),
      ]);

      expect(view.items.at(-1)?.detail).toContain("Every table it names is in the inventory this run read");
      expect(view.items.at(-1)?.planStatement?.noun).toEqual({ singular: "table", plural: "tables" });
    });
  });

  test("a drafted statement quotes the statement and states the reason separately", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "statement-drafted",
          atMs: 4,
          stepId: "s1",
          sql: "SELECT 1",
          rationale: "count the orders",
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Statement drafted");
    expect(view.items[0].detail).toBe("count the orders");
    expect(view.items[0].quoted).toBe("SELECT 1");
  });

  test("an invocation names the tool, and the operation when it reaches the operation layer", () => {
    const view = foldLedgerEntries([
      event({ kind: "event", event: { kind: "tool-invoked", atMs: 5, stepId: "s1", tool: "compose_report" } }),
      event({
        kind: "event",
        event: { kind: "tool-invoked", atMs: 6, stepId: "s2", tool: "run_read_query", operationId: "sql.query.read" },
      }),
    ]);

    expect(view.items[0].detail).toBe("compose_report");
    expect(view.items[1].detail).toBe("run_read_query via sql.query.read");
  });

  test("a completed tool reports the shape of its result and its audit join key", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-completed",
          atMs: 7,
          stepId: "s1",
          artifact: {
            correlationId: "corr_9",
            runId: "arun_1",
            operationId: "sql.query.read",
            summary: { rowCount: 3, columnNames: ["id", "total"], elapsedMs: 12 },
          },
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Result stored");
    expect(view.items[0].detail).toBe("3 rows, 2 columns, 12 ms (corr_9)");
    expect(view.items[0].tone).toBe("progress");
  });

  test("an operational reading says it is a MOMENT, which an ordinary read does not", () => {
    // A curated reading settles as an ordinary `tool-completed`, so without this the
    // timeline would show a session list exactly as it shows a table read and a
    // reader would have no way to tell the rows describe an instant already past.
    // Attached on the operation id, the only thing on the event that identifies it.
    const reading = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-completed",
          atMs: 7,
          stepId: "s1",
          artifact: {
            correlationId: "corr_ops",
            runId: "arun_1",
            operationId: "db.operations.read",
            summary: { rowCount: 3, columnNames: ["pid", "state"], elapsedMs: 4 },
          },
        },
      }),
    ]);

    expect(reading.items[0].detail).toContain("3 rows, 2 columns, 4 ms (corr_ops)");
    expect(reading.items[0].detail).toContain("A moment, not a history");
  });

  /**
   * The point of the whole refusal split: a denial is reported as a denial by its
   * deny code, with no engine text anywhere in the item, because there is none to
   * read.
   */
  test("a policy denial is described as a denial, by its code, with nothing quoted", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId: "s1",
          refusal: { class: "policy-denied", reasonCode: "TARGET_OUT_OF_SCOPE" },
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Refused by policy");
    expect(view.items[0].detail).toBe("TARGET_OUT_OF_SCOPE");
    expect(view.items[0].quoted).toBeUndefined();
    expect(view.items[0].tone).toBe("refused");
  });

  test("an approval requirement is its own outcome, naming the operation", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 9,
          stepId: "s1",
          refusal: { class: "approval-required", operationId: "sql.plan.analyze" },
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Approval required");
    expect(view.items[0].detail).toBe("sql.plan.analyze");
  });

  test("a call refused before the database says so, with the tool's own reason, and counts no statement", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "tool-invoked", atMs: 8, stepId: "s1", tool: "run_read_query" } }),
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 9,
          stepId: "s1",
          refusal: {
            class: "not-sent",
            reasonCode: "STATEMENT_NOT_ADMITTED",
            detail: 'An aggregate takes no "filter". Nothing was sent.',
          },
        },
      }),
    ]);

    const refused = view.items.find((item) => item.tone === "refused");
    expect(refused?.headline).toBe("Refused before the database");
    expect(refused?.detail).toBe('An aggregate takes no "filter". Nothing was sent.');
    expect(refused?.quoted).toBeUndefined();
    // Nothing reached a database, so neither a statement nor a repair attempt is counted for it.
    expect(view.budget.find((meter) => meter.id === "statements")?.used).toBe(0);
    expect(view.budget.find((meter) => meter.id === "repairs")?.used).toBe(0);
  });

  test("an engine error carries the engine's own text as quoted content", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 10,
          stepId: "s1",
          refusal: {
            class: "database-error",
            statementFingerprint: "fp1",
            message: 'relation "custmers" does not exist',
          },
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("The database refused the statement");
    expect(view.items[0].quoted).toBe('relation "custmers" does not exist');
  });

  test("a statement the provider refused before sending it says so, and quotes nothing as the engine's", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 10,
          stepId: "s1",
          refusal: {
            class: "database-error",
            statementFingerprint: "fp1",
            message: "Read-only execution refused the statement before sending it: not-a-real-fence",
            elapsedMs: 1,
            answered: false,
            sent: false,
          },
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Refused before the database");
    expect(view.items[0].detail).toBe("Read-only execution refused the statement before sending it: not-a-real-fence");
    expect(view.items[0].quoted).toBeUndefined();
    // The run still spent a statement and a repair attempt on it, as the tool layer charged them.
    expect(view.budget.find((meter) => meter.id === "statements")?.used).toBe(1);
    expect(view.budget.find((meter) => meter.id === "repairs")?.used).toBe(1);
  });

  test("a refused reading is its own outcome, and quotes nothing, because no engine wrote it", () => {
    // The two reading refusals are the server's own decision about a curated reading
    // it will not deliver, so the item names what happened rather than fencing text.
    const unsupported = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 10,
          stepId: "s1",
          refusal: { class: "reading-refused", reasonCode: "KIND_UNSUPPORTED_BY_PROVIDER" },
        },
      }),
    ]);
    const oversized = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 10,
          stepId: "s1",
          refusal: { class: "reading-refused", reasonCode: "READING_OVER_BUDGET" },
        },
      }),
    ]);

    expect(unsupported.items[0].headline).toBe("This engine serves no reading of that kind");
    expect(unsupported.items[0].detail).toBe("KIND_UNSUPPORTED_BY_PROVIDER");
    expect(unsupported.items[0].quoted).toBeUndefined();
    expect(oversized.items[0].headline).toBe("The reading was larger than the run may carry");
    // The call WAS made and charged, so it counts against the statement budget — and
    // it is not a repair, because no rewording of the request would change it.
    expect(unsupported.budget.find((meter) => meter.id === "statements")?.used).toBe(1);
    expect(unsupported.budget.find((meter) => meter.id === "repairs")?.used).toBe(0);
  });

  test("a composed report reports how many claims it carries", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "report-composed",
          atMs: 11,
          claims: [
            { claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_9" }] },
            { claim: "an index is missing", evidence: [{ source: "context-snapshot", fingerprint: "abc" }] },
          ],
        },
      }),
    ]);

    expect(view.items[0].headline).toBe("Report composed");
    expect(view.items[0].detail).toBe("2 claims, each citing evidence");
  });

  test("one claim is not pluralized", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "report-composed",
          atMs: 12,
          claims: [{ claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_9" }] }],
        },
      }),
    ]);

    expect(view.items[0].detail).toBe("1 claim, each citing evidence");
  });

  /**
   * A stop is a request, not an outcome: the run is still running until its own loop
   * reaches a checkpoint. The wording has to say that, or a user reads a cancelled
   * run that is still holding a statement open.
   */
  test("a stop request is reported as requested, and the run stays running", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
      { kind: "cancellation-requested", atMs: 13, bySessionId: "ada" },
    ]);

    expect(view.status).toBe("running");
    expect(view.items.at(-1)?.headline).toBe("Stop requested");
    // #356: what the checkpoint IS, rather than that there is one. "Ends at its next
    // checkpoint" was read as a promise the run ends, and twice the run then composed
    // a report and answered — composing one reaches no database, and the checkpoint
    // is in the step that does.
    expect(view.items.at(-1)?.detail).toBe("the run takes no further step and ends as stopped; what it had read stays");
  });

  test("items are keyed uniquely even when two entries share a timestamp", () => {
    const view = foldLedgerEntries([
      event({ kind: "event", event: { kind: "tool-invoked", atMs: 5, stepId: "s1", tool: "inspect_schema" } }),
      event({ kind: "event", event: { kind: "tool-invoked", atMs: 5, stepId: "s1", tool: "inspect_schema" } }),
    ]);

    expect(new Set(view.items.map((item) => item.id)).size).toBe(2);
  });
});

/**
 * The stop flag (#329 T10b). T10a deliberately did NOT fold one, because nothing
 * asked a run to stop and this repository's standing position is that a
 * declared-but-unread field is the state to avoid. T10b's stop control is its
 * reader, so the flag arrives with it.
 */
describe("foldLedgerEntries — a pending stop", () => {
  test("a run nobody has asked to stop reports none", () => {
    expect(foldLedgerEntries([OPENED]).stopRequested).toBe(false);
  });

  test("a stop request is visible to the controls, not only in the timeline", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "agent" } }),
      { kind: "cancellation-requested", atMs: 13, bySessionId: "ada" },
    ]);

    expect(view.stopRequested).toBe(true);
    // Still running: the request is an ask, and the run's own loop is what ends it.
    expect(view.status).toBe("running");
  });
});

/**
 * The budget meter (#329 T10b).
 *
 * Every figure here is one the SERVER enforces, and every consumption is read off
 * the run's own durable ledger rather than estimated in the browser:
 *
 *  - A statement is charged once per execution the pipeline ALLOWED and invoked
 *    (`execution.ts` charges `statements: 1` on the success and the failure path
 *    alike), so a completed read and an engine error each cost one.
 *  - A policy denial and an approval requirement cost NOTHING: `execution.ts`
 *    returns before `tracker.beginExecution` on any non-allow, and
 *    `AgentRepairLedger.recordFailure` consumes an attempt only for a
 *    `database-error`. A meter that charged them would be describing a bound
 *    nobody enforces.
 */
describe("foldLedgerEntries — the budget meter", () => {
  const gauge = (view: ReturnType<typeof foldLedgerEntries>, id: string) => {
    const found = view.budget.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error(`no gauge "${id}"`);
    return found;
  };

  const completed = (stepId: string, correlationId: string, elapsedMs: number): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "tool-completed",
        atMs: 7,
        stepId,
        artifact: {
          correlationId,
          runId: "arun_1",
          operationId: "sql.query.read",
          summary: { rowCount: 3, columnNames: ["id"], elapsedMs },
        },
      },
    });

  /**
   * The ceilings differ per workflow, so a meter that read one row would state a
   * number the server is not enforcing for four runs out of five. The workflow is
   * taken off the run's own header — the only entry that carries it.
   */
  test.each(["investigation", "query-optimization", "database-assessment", "operations", "data-analysis"] as const)(
    "a %s run's gauges are that workflow's own ceilings",
    (workflowType) => {
      const view = foldLedgerEntries([{ ...OPENED, workflowType }]);
      const budgets = AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets;

      expect(view.workflowType).toBe(workflowType);
      expect(gauge(view, "statements").limit).toBe(budgets.maxStatementsPerRun);
      expect(gauge(view, "database-time").limit).toBe(budgets.maxTotalRunMs);
      expect(gauge(view, "repairs").limit).toBe(AGENT_MAX_REPAIR_ATTEMPTS);
    },
  );

  /**
   * Two ledgers fold to the default, and for the same reason `run-store.ts` reads one
   * that way: a header written before the field can only have been an investigation,
   * and a stream joined after its header has gone past has nothing else to read.
   */
  test("a header with no workflow, and a ledger with no header, both fold to the default", () => {
    const budgets = AGENT_WORKFLOW_BUDGETS[DEFAULT_AGENT_WORKFLOW_TYPE].policy.budgets;

    for (const entries of [[OPENED], []]) {
      const view = foldLedgerEntries(entries);
      expect(view.workflowType).toBe(DEFAULT_AGENT_WORKFLOW_TYPE);
      expect(gauge(view, "statements").limit).toBe(budgets.maxStatementsPerRun);
      expect(gauge(view, "database-time").limit).toBe(budgets.maxTotalRunMs);
    }
  });

  /**
   * The provenance travels with the workflow, because the sentence the rail owes the
   * user depends on it: a workflow somebody picked needs no explanation, one read out
   * of their objective needs both the claim and the way out of it. Folded here rather
   * than remembered by whoever sent the open request, so a surface that joins the
   * stream — or the same surface after a reload — reads the same answer.
   */
  test("a header records whether the workflow was inferred or chosen", () => {
    expect(foldLedgerEntries([{ ...OPENED, workflowSource: "inferred" }]).workflowSource).toBe("inferred");
    expect(foldLedgerEntries([{ ...OPENED, workflowSource: "chosen" }]).workflowSource).toBe("chosen");
  });

  test("a header with no source, and a ledger with no header, both fold to a chosen workflow", () => {
    // The reading that claims the least: no classifier existed when such a header was
    // written, and offering the way out of a classification that never ran would be
    // the surface inventing a decision.
    for (const entries of [[OPENED], []]) {
      expect(foldLedgerEntries(entries).workflowSource).toBe(DEFAULT_AGENT_WORKFLOW_SOURCE);
    }
  });

  /**
   * And how that reading went, which is the second half of the same sentence: "read
   * from your objective" and "could not be classified" are different claims, and only
   * the run's own header can tell a rail which of them it is entitled to make.
   */
  test("a header records what the reading of the objective produced", () => {
    expect(foldLedgerEntries([{ ...OPENED, workflowReading: "classified" }]).workflowReading).toBe("classified");
    expect(foldLedgerEntries([{ ...OPENED, workflowReading: "unclassified" }]).workflowReading).toBe("unclassified");
  });

  test("a header with no reading, and a ledger with no header, both fold to no recorded reading", () => {
    // Neither of the other two can be read out of an absence: one would present a
    // fallback as a verdict, the other asserts a failure nobody recorded.
    for (const entries of [[OPENED], []]) {
      expect(foldLedgerEntries(entries).workflowReading).toBe(DEFAULT_AGENT_WORKFLOW_READING);
    }
  });

  /**
   * The run's OWN mode, which the fold already read for its wording and now states.
   *
   * The rail describes an open run from this rather than from the header toggle, which is
   * live again the moment the run opens: a click on Plan beside a run that is executing
   * reads used to relabel that run as plan mode on the safety strip and on the objective
   * line beside it.
   */
  test("the run's own mode is folded from whichever entry carries it", () => {
    expect(foldLedgerEntries([OPENED]).mode).toBe("agent");
    expect(foldLedgerEntries([{ ...OPENED, mode: "planning" }]).mode).toBe("planning");
    // A stream joined after the header has gone past reads it off `run-started`, which is
    // the same pair of entries the wording is folded from.
    const started = event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "planning" } });
    expect(foldLedgerEntries([started]).mode).toBe("planning");
    // And a ledger with neither reads as agent, because that is what such a fold has
    // always been described with. The default is only reachable for a ledger whose
    // beginning the rail does not hold.
    expect(foldLedgerEntries([]).mode).toBe("agent");
  });

  test("a run that has done nothing has consumed nothing", () => {
    const view = foldLedgerEntries([OPENED]);

    expect(view.budget.map((entry) => entry.used)).toEqual([0, 0, 0]);
  });

  /**
   * The schema capture's own spend (B13).
   *
   * Its catalog reads reach the execution layer through `captureContextSnapshot` and
   * never through `runStep`, the only writer of `tool-completed`, so the meter of a run
   * whose first three statements were catalog reads read "0 of 20" before its first
   * model turn.
   */
  test("a capture contributes the statements and the span the tracker charged it", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "context-captured",
          atMs: 5,
          fingerprint: "ctx_1",
          tableCount: 3,
          charged: { statements: 3, elapsedMs: 41 },
        },
      }),
      completed("s1", "corr_1", 12),
    ]);

    expect(gauge(view, "statements").used).toBe(4);
    expect(gauge(view, "database-time").used).toBe(53);
    // Nothing was repaired and nothing is missing a duration: the capture measured its
    // own span, so the caveat about missing durations has nothing to say about this run.
    expect(gauge(view, "repairs").used).toBe(0);
    expect(view.statementsWithoutDuration).toBe(0);
  });

  test("a REFUSED capture contributes what it paid, because the read was charged before it was answered", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "context-unavailable",
          atMs: 5,
          reasonCode: "CATALOG_READ_REFUSED",
          detail: "row budget: 536 rows > 200 allowed",
          rowBudget: { projected: 536, allowed: 200 },
          charged: { statements: 1, elapsedMs: 18 },
        },
      }),
    ]);

    expect(gauge(view, "statements").used).toBe(1);
    expect(gauge(view, "database-time").used).toBe(18);
  });

  /*
    A ledger written before the measurement existed. It contributes nothing rather than
    a zero: a capture whose spend nobody measured is not a free capture, and the fold has
    no figure to state (#477). Such a run reads exactly as it always read.
  */
  test("a capture carrying no charge contributes nothing rather than a fabricated zero", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: { kind: "context-captured", atMs: 5, fingerprint: "ctx_1", tableCount: 3 },
      }),
      event({
        kind: "event",
        event: { kind: "context-unavailable", atMs: 6, reasonCode: "CATALOG_READ_REFUSED", detail: "denied" },
      }),
    ]);

    expect(view.budget.map((entry) => entry.used)).toEqual([0, 0, 0]);
  });

  test("a completed read costs one statement and the database time it reported", () => {
    const view = foldLedgerEntries([completed("s1", "corr_1", 12), completed("s2", "corr_2", 30)]);

    expect(gauge(view, "statements").used).toBe(2);
    expect(gauge(view, "database-time").used).toBe(42);
    expect(gauge(view, "repairs").used).toBe(0);
  });

  test("a statement that failed at the database costs a statement and a repair attempt", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId: "s1",
          refusal: { class: "database-error", statementFingerprint: "fp1", message: 'relation "custmers"' },
        },
      }),
    ]);

    expect(gauge(view, "statements").used).toBe(1);
    expect(gauge(view, "repairs").used).toBe(1);
    /*
      An entry with no duration on it — the shape every refusal had before #512, and
      the shape a ledger written by an older build still holds: every entry written
      before the refusal here carries one, and every hand-written fixture. The meter adds nothing for it
      rather than a zero — a zero would say this statement cost the database no time,
      which is not what the absence records — and the run is COUNTED as holding an
      unmeasured statement, so the rail can say so rather than presenting a total it
      cannot stand behind (#477).
    */
    expect(gauge(view, "database-time").used).toBe(0);
    expect(view.statementsWithoutDuration).toBe(1);
  });

  /**
   * Since #512 a failed statement carries the span the tracker charged it. The tracker
   * charges a failed execution's elapsed time against `maxTotalRunMs` exactly as it
   * charges a completed one's, so a meter that skipped it reported less than the bound
   * the server was enforcing.
   */
  test("a failed statement that recorded its duration is counted, like the read that succeeded", () => {
    const view = foldLedgerEntries([
      completed("s1", "corr_1", 12),
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId: "s2",
          refusal: {
            class: "database-error",
            statementFingerprint: "fp1",
            message: 'relation "custmers"',
            elapsedMs: 30,
          },
        },
      }),
    ]);

    expect(gauge(view, "statements").used).toBe(2);
    expect(gauge(view, "database-time").used).toBe(42);
    // Nothing is unmeasured on this run, so the rail owes it no such sentence.
    expect(view.statementsWithoutDuration).toBe(0);
  });

  /**
   * A MEASURED zero is a measurement, and `0` is the one duration that can be mistaken for
   * an absence: the fold asks `refusal.elapsedMs === undefined`, and rewriting that as a
   * truthiness check would move a statement the tracker charged 0 ms into the count of
   * statements that recorded nothing - a refusal reported as "we do not know" about a span
   * the server does know. The two tests above separate `undefined` from `30`, which a
   * falsy check passes either way, so neither of them can see that inversion.
   */
  test("a failed statement charged zero milliseconds is measured, not counted as unmeasured", () => {
    const view = foldLedgerEntries([
      completed("s1", "corr_1", 12),
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId: "s2",
          refusal: {
            class: "reading-refused",
            reasonCode: "READING_OVER_BUDGET",
            elapsedMs: 0,
          },
        },
      }),
    ]);

    expect(gauge(view, "statements").used).toBe(2);
    // 12 + 0: the zero is added as a span, which is why the sum does not move.
    expect(gauge(view, "database-time").used).toBe(12);
    expect(view.statementsWithoutDuration).toBe(0);
  });

  /**
   * The same sum, but reached the way the rail really reaches it. Every other test in
   * this describe folds object literals, and the only fixture here that carried a
   * duration through `parseLedgerLine` is a `tool-completed` — so `refusal.elapsedMs`
   * was never pinned across the NDJSON the run store is written as.
   *
   * It does survive today: `run-service.ts` puts the whole `settlement.refusal` on the
   * `tool-refused` event, and `parseLedgerLine` validates `kind` and then casts, so it
   * narrows nothing. This is the assertion that would notice if either end ever started
   * dropping fields it does not name.
   */
  test("a refusal's duration survives the NDJSON line the ledger is actually written as", () => {
    const refused = event({
      kind: "event",
      event: {
        kind: "tool-refused",
        atMs: 8,
        stepId: "s2",
        refusal: {
          class: "database-error",
          statementFingerprint: "fp1",
          message: 'relation "custmers"',
          elapsedMs: 30,
        },
      },
    });

    const parsed = [completed("s1", "corr_1", 12), refused]
      .map((entry) => parseLedgerLine(JSON.stringify(entry)))
      .filter((entry): entry is AgentLedgerEntry => entry !== null);

    // Non-vacuous: a line dropped by the parser would leave a shorter list and a
    // smaller sum that this length check catches first.
    expect(parsed).toHaveLength(2);
    expect(parsed[1]).toEqual(refused);
    expect(gauge(foldLedgerEntries(parsed), "database-time").used).toBe(42);
  });

  /**
   * The refused operational reading is charged the same way and for the same reason:
   * it is decided inside the invoke callback, after `beginExecution`, so the tracker
   * has already charged whatever the provider method spent getting there.
   */
  test("a refused reading's recorded duration is counted too", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId: "s1",
          refusal: { class: "reading-refused", reasonCode: "READING_OVER_BUDGET", elapsedMs: 9 },
        },
      }),
    ]);

    expect(gauge(view, "statements").used).toBe(1);
    expect(gauge(view, "database-time").used).toBe(9);
    expect(gauge(view, "repairs").used).toBe(0);
    expect(view.statementsWithoutDuration).toBe(0);
  });

  /**
   * A refusal that charged NOTHING must not be reported as an unmeasured spend: the
   * pipeline returned before `beginExecution`, so there is no missing duration to
   * confess — the absence is the truth, not a gap in the record.
   */
  test("a denial is not an unmeasured spend, because nothing was charged", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId: "s1",
          refusal: { class: "policy-denied", reasonCode: "ROLE_FORBIDDEN" },
        },
      }),
    ]);

    expect(view.statementsWithoutDuration).toBe(0);
  });

  test("a policy denial and an approval requirement cost nothing, because nothing ran", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId: "s1",
          refusal: { class: "policy-denied", reasonCode: "ROLE_FORBIDDEN" },
        },
      }),
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 9,
          stepId: "s2",
          refusal: { class: "approval-required", operationId: "sql.plan.execute" },
        },
      }),
    ]);

    expect(view.budget.map((entry) => entry.used)).toEqual([0, 0, 0]);
  });

  /**
   * An invocation is written BEFORE its effect (T7a), so a step with no outcome is
   * a run interrupted between the two — or a call that failed while acquiring its
   * provider, which `tools.ts` accounts as a spent statement even though nothing
   * ran. The fold charges neither, because the ledger cannot tell them apart and a
   * meter that guessed would be the one figure here that is not an enforced value.
   * The second case is a known under-count, and a deliberate one: the ledger cannot
   * tell it apart from an interruption, so the fold declines to guess.
   */
  /**
   * The fold reports what the ledger holds and does NOT clamp it to a ceiling:
   * clamping would hide that a run has cost more than its ceiling suggests, which
   * is the direction that misleads. What the tracker enforces and what the ledger
   * records are measured differently (the rail's caveat says so), so the two can
   * disagree, and this pins which of them the fold answers with.
   */
  test("a run whose ledger holds more than a ceiling folds to what it actually spent", () => {
    const failed = (stepId: string): AgentLedgerEntry =>
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 8,
          stepId,
          refusal: { class: "database-error", statementFingerprint: stepId, message: "boom" },
        },
      });
    const view = foldLedgerEntries([failed("s1"), failed("s2"), failed("s3"), failed("s4")]);

    expect(gauge(view, "repairs").used).toBeGreaterThan(AGENT_MAX_REPAIR_ATTEMPTS);
  });

  test("an invocation with no recorded outcome is charged to nothing", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: { kind: "tool-invoked", atMs: 6, stepId: "s1", tool: "run_read_query", operationId: "sql.query.read" },
      }),
    ]);

    expect(view.budget.map((entry) => entry.used)).toEqual([0, 0, 0]);
  });
});

/**
 * Evidence citations (#329 T10b).
 *
 * `composeReportTool` already refuses a claim whose evidence does not match
 * something the run produced, so what the rail adds is the other half: showing the
 * user WHAT each claim rests on, resolved out of the same ledger. The claim itself
 * is the model's prose and is carried as quoted content, never as the app speaking.
 */
describe("foldLedgerEntries — the report and its citations", () => {
  const CAPTURED: AgentLedgerEntry = event({
    kind: "event",
    event: { kind: "context-captured", atMs: 3, fingerprint: "fingerprint_9", tableCount: 8 },
  });

  const COMPLETED: AgentLedgerEntry = event({
    kind: "event",
    event: {
      kind: "tool-completed",
      atMs: 7,
      stepId: "s1",
      artifact: {
        correlationId: "corr_9",
        runId: "arun_1",
        operationId: "sql.query.read",
        summary: { rowCount: 3, columnNames: ["id", "total"], elapsedMs: 12 },
      },
    },
  });

  const DRAFTED: AgentLedgerEntry = event({
    kind: "event",
    event: { kind: "statement-drafted", atMs: 6, stepId: "s1", sql: "SELECT 1", rationale: "count the orders" },
  });

  const reportOf = (claims: readonly { claim: string; evidence: readonly unknown[] }[]): AgentLedgerEntry =>
    event({
      kind: "event",
      event: { kind: "report-composed", atMs: 11, claims: claims as never },
    });

  test("a run that composed no report has none", () => {
    expect(foldLedgerEntries([OPENED, COMPLETED]).report).toBeNull();
  });

  test("a claim is carried as the model's own words, quoted rather than narrated", () => {
    const view = foldLedgerEntries([
      COMPLETED,
      reportOf([{ claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_9" }] }]),
    ]);

    expect(view.report?.claims).toHaveLength(1);
    expect(view.report?.claims[0].quoted).toBe("checkout is slow");
  });

  test("an artifact citation resolves to the read that produced it, and to its statement", () => {
    const view = foldLedgerEntries([
      DRAFTED,
      COMPLETED,
      reportOf([{ claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_9" }] }]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.resolved).toBe(true);
    expect(citation.label).toBe("Artifact corr_9");
    expect(citation.detail).toBe("3 rows via sql.query.read");
    expect(citation.quoted).toBe("SELECT 1");
  });

  /*
    A correlation id is a UUID in a real run, and a chip in a 384px panel cannot hold one:
    `Artifact 722b2a10-e3f2-4b9c-8177-367359a21500` was measured filling one on 2026-08-21
    with no room left for `detail`, which is the half that says what the read returned. So
    the fold carries both readings of the same words — whole for the surface with the width
    for it, and cut to the length the schema-snapshot label has always been written at for
    the one without.
  */
  test("a citation names its evidence at two lengths, and the short one keeps the label's words", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-completed",
          atMs: 5,
          stepId: "step_1",
          artifact: {
            correlationId: "722b2a10-e3f2-4b9c-8177-367359a21500",
            runId: "arun_1",
            operationId: "sql.query.read",
            summary: { rowCount: 3, columnNames: ["a"], elapsedMs: 4 },
          },
        },
      }),
      reportOf([
        {
          claim: "checkout is slow",
          evidence: [{ source: "artifact", correlationId: "722b2a10-e3f2-4b9c-8177-367359a21500" }],
        },
      ]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.label).toBe("Artifact 722b2a10-e3f2-4b9c-8177-367359a21500");
    expect(citation.shortLabel).toBe("Artifact 722b2a10");
  });

  test("an unresolved artifact citation is named at both lengths too, because it is still a reference", () => {
    const view = foldLedgerEntries([
      reportOf([
        {
          claim: "checkout is slow",
          evidence: [{ source: "artifact", correlationId: "722b2a10-e3f2-4b9c-8177-367359a21500" }],
        },
      ]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.resolved).toBe(false);
    expect(citation.shortLabel).toBe("Artifact 722b2a10");
  });

  test("a schema citation's two labels are one string: a fingerprint is already read at that length", () => {
    const view = foldLedgerEntries([
      CAPTURED,
      reportOf([{ claim: "orders is wide", evidence: [{ source: "context-snapshot", fingerprint: "fingerprint_9" }] }]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.shortLabel).toBe("Schema snapshot fingerpr");
    expect(citation.shortLabel).toBe(citation.label);
  });

  test("an artifact read without a drafted statement cites the read alone", () => {
    const view = foldLedgerEntries([
      COMPLETED,
      reportOf([{ claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_9" }] }]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.resolved).toBe(true);
    expect(citation.quoted).toBeUndefined();
  });

  test("a schema citation resolves to the capture it names", () => {
    const view = foldLedgerEntries([
      CAPTURED,
      reportOf([
        {
          claim: "orders has no index on placed_at",
          evidence: [{ source: "context-snapshot", fingerprint: "fingerprint_9" }],
        },
      ]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.resolved).toBe(true);
    expect(citation.label).toBe("Schema snapshot fingerpr");
    expect(citation.detail).toBe("8 tables");
  });

  test("one row and one table are not pluralized", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: { kind: "context-captured", atMs: 3, fingerprint: "solo", tableCount: 1 },
      }),
      event({
        kind: "event",
        event: {
          kind: "tool-completed",
          atMs: 7,
          stepId: "s2",
          artifact: {
            correlationId: "corr_1",
            runId: "arun_1",
            operationId: "sql.query.read",
            summary: { rowCount: 1, columnNames: ["id"], elapsedMs: 4 },
          },
        },
      }),
      reportOf([
        {
          claim: "one of each",
          evidence: [
            { source: "artifact", correlationId: "corr_1" },
            { source: "context-snapshot", fingerprint: "solo" },
          ],
        },
      ]),
    ]);

    const citations = view.report?.claims[0].citations ?? [];
    expect(citations[0].detail).toBe("1 row via sql.query.read");
    expect(citations[1].detail).toBe("1 table");
  });

  // The server verified every reference against the run's log before recording the
  // report, so an unresolved citation means this TIMELINE is missing the entry —
  // a line the reader skipped, or a stream joined late. Saying so beats rendering a
  // reference as if the rail had checked it.
  test("a citation this timeline cannot resolve says so rather than inventing a source", () => {
    const view = foldLedgerEntries([
      reportOf([{ claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_absent" }] }]),
      reportOf([{ claim: "still slow", evidence: [{ source: "context-snapshot", fingerprint: "absent" }] }]),
    ]);

    const first = view.report?.claims[0].citations[0];
    expect(first?.resolved).toBe(false);
    expect(first?.detail).toBe("not in the part of this run's timeline the rail has read");
    expect(first?.quoted).toBeUndefined();
  });

  test("a locator the model supplied is carried through as its own untrusted text", () => {
    const view = foldLedgerEntries([
      COMPLETED,
      reportOf([
        {
          claim: "checkout is slow",
          evidence: [{ source: "artifact", correlationId: "corr_9", locator: "row 2, total" }],
        },
      ]),
    ]);

    expect(view.report?.claims[0].citations[0].locator).toBe("row 2, total");
  });

  test("every claim and citation is keyed uniquely, even when two claims are identical", () => {
    const evidence = [{ source: "artifact", correlationId: "corr_9" }];
    const view = foldLedgerEntries([
      COMPLETED,
      reportOf([
        { claim: "checkout is slow", evidence },
        { claim: "checkout is slow", evidence },
      ]),
    ]);

    const claims = view.report?.claims ?? [];
    expect(new Set(claims.map((claim) => claim.id)).size).toBe(2);
    expect(new Set(claims.flatMap((claim) => claim.citations.map((citation) => citation.id))).size).toBe(2);
  });

  // A run that composed twice (a resumed run may — `composeReport` says so) shows
  // the LAST report: it is the one the run ended on.
  test("a second report replaces the first", () => {
    const view = foldLedgerEntries([
      COMPLETED,
      reportOf([{ claim: "first", evidence: [{ source: "artifact", correlationId: "corr_9" }] }]),
      reportOf([{ claim: "second", evidence: [{ source: "artifact", correlationId: "corr_9" }] }]),
    ]);

    expect(view.report?.claims).toHaveLength(1);
    expect(view.report?.claims[0].quoted).toBe("second");
  });

  /*
   * The hydration affordances (#329 T11). What a citation may OFFER is decided here,
   * from the ledger, so the rail renders a control only where the run recorded
   * something to hydrate from — never a button that would ask for an artifact this
   * timeline never saw.
   */
  test("a resolved artifact citation names the artifact a result can be fetched by", () => {
    const view = foldLedgerEntries([
      DRAFTED,
      COMPLETED,
      reportOf([{ claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_9" }] }]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.artifactId).toBe("corr_9");
  });

  test("a citation this timeline cannot resolve offers nothing to fetch", () => {
    const view = foldLedgerEntries([
      reportOf([{ claim: "checkout is slow", evidence: [{ source: "artifact", correlationId: "corr_missing" }] }]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.resolved).toBe(false);
    expect(citation.artifactId).toBeUndefined();
  });

  test("a schema citation offers nothing to fetch: a snapshot is not an artifact", () => {
    const view = foldLedgerEntries([
      CAPTURED,
      reportOf([{ claim: "orders is wide", evidence: [{ source: "context-snapshot", fingerprint: "fingerprint_9" }] }]),
    ]);

    const [citation] = view.report?.claims[0].citations ?? [];
    expect(citation.resolved).toBe(true);
    expect(citation.artifactId).toBeUndefined();
  });
});

describe("foldLedgerEntries — what a timeline item offers to hydrate", () => {
  test("a completed tool names its artifact, so its rows can be asked for", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: {
          kind: "tool-completed",
          atMs: 7,
          stepId: "s1",
          artifact: {
            correlationId: "corr_9",
            runId: "arun_1",
            operationId: "sql.query.read",
            summary: { rowCount: 3, columnNames: ["id"], elapsedMs: 12 },
          },
        },
      }),
    ]);

    expect(view.items[0].artifactId).toBe("corr_9");
    expect(view.items[0].applySql).toBeUndefined();
  });

  test("a drafted statement offers the statement itself, which is what the editor takes", () => {
    const view = foldLedgerEntries([
      event({
        kind: "event",
        event: { kind: "statement-drafted", atMs: 6, stepId: "s1", sql: "SELECT 1", rationale: "why" },
      }),
    ]);

    expect(view.items[0].applySql).toBe("SELECT 1");
    expect(view.items[0].artifactId).toBeUndefined();
  });

  test("an entry that produced neither offers neither", () => {
    const view = foldLedgerEntries([OPENED]);

    expect(view.items[0].applySql).toBeUndefined();
    expect(view.items[0].artifactId).toBeUndefined();
  });
});

// ─── the query-optimization template's entries (#330 T3) ────────────────────

describe("a plan comparison reads as a comparison, and says what those plans are", () => {
  const comparison = (
    before: { access: string; estimatedRows?: number; estimatedCost?: number; uninterpretedStep?: boolean },
    after: { access: string; estimatedRows?: number; estimatedCost?: number; uninterpretedStep?: boolean },
  ): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "plan-comparison",
        atMs: 5,
        before: { correlationId: "corr-1", sql: "SELECT * FROM orders", summary: before },
        after: { correlationId: "corr-2", sql: "SELECT id FROM orders", summary: after },
      },
    } as AgentLedgerEntry & { kind: "event" });

  test("names both access paths and carries the engine's estimates when it reported them", () => {
    const view = foldLedgerEntries([
      OPENED,
      comparison(
        { access: "full-scan", estimatedRows: 1000, estimatedCost: 210.5 },
        { access: "index", estimatedRows: 3, estimatedCost: 8.3 },
      ),
    ]);

    const item = view.items[1];
    expect(item?.headline).toBe("Plans compared");
    expect(item?.detail).toContain("a full scan (1000 row(s), cost 210.5)");
    expect(item?.detail).toContain("an index (3 row(s), cost 8.3)");
  });

  test("states that the plans were estimated and never executed, in the app's own words", () => {
    // The honesty #330 asks for, said by the app rather than left to the model to
    // remember: the executing form of EXPLAIN is policy-denied precisely because it
    // would have run the statement.
    const view = foldLedgerEntries([OPENED, comparison({ access: "full-scan" }, { access: "index" })]);

    expect(view.items[1]?.detail).toContain("Estimates only");
    expect(view.items[1]?.detail).toContain("EXPLAIN ANALYZE is policy-denied");
  });

  test("a partly-read plan is described exactly as a fully-read one of the same access", () => {
    // `uninterpretedStep` was added for the auto-execute gate (#373) and this is the
    // constraint that came with it: a comparison is about how two statements differ in
    // the access they were read to have, and whether one of them also sorted is not a
    // difference this reading measured. So the sentence is the one it was before the
    // field existed, and the field is read by the gate alone.
    const flagged = foldLedgerEntries([
      OPENED,
      comparison({ access: "full-scan", uninterpretedStep: true }, { access: "index", uninterpretedStep: true }),
    ]);
    const plain = foldLedgerEntries([OPENED, comparison({ access: "full-scan" }, { access: "index" })]);

    expect(flagged.items[1]?.detail).toBe(plain.items[1]?.detail ?? "");
  });

  test("an engine that reports no estimates gets no parenthetical, rather than a zero", () => {
    const view = foldLedgerEntries([OPENED, comparison({ access: "full-scan" }, { access: "index" })]);

    expect(view.items[1]?.detail).toContain("a full scan to an index");
    expect(view.items[1]?.detail).not.toContain("(");
  });

  test("offers the improved statement to the editor, and quotes it rather than narrating it", () => {
    const view = foldLedgerEntries([OPENED, comparison({ access: "full-scan" }, { access: "index" })]);

    expect(view.items[1]?.applySql).toBe("SELECT id FROM orders");
    expect(view.items[1]?.quoted).toBe("SELECT id FROM orders");
  });

  test("every access path has words, so none renders blank", () => {
    for (const [access, words] of [
      ["full-scan", "a full scan"],
      ["index", "an index"],
      ["mixed", "a mix of index and full scan"],
      ["unknown", "an access path this reading could not interpret"],
    ] as const) {
      const view = foldLedgerEntries([OPENED, comparison({ access }, { access })]);
      expect(view.items[1]?.detail, access).toContain(words);
    }
  });

  test("a row estimate without a cost reports only what the engine gave", () => {
    const view = foldLedgerEntries([OPENED, comparison({ access: "index", estimatedRows: 4 }, { access: "index" })]);

    expect(view.items[1]?.detail).toContain("an index (4 row(s))");
  });
});

describe("a recommendation reads as a proposal, never as something that happened", () => {
  const recommendation = (change: "index" | "rewrite", statement: string): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "recommendation",
        atMs: 6,
        change,
        statement,
        rationale: "The filtered column has no index.",
        evidence: [{ source: "artifact", correlationId: "corr-1" }],
      },
    } as AgentLedgerEntry & { kind: "event" });

  test("an index recommendation is named as one, and says it was not applied", () => {
    const view = foldLedgerEntries([OPENED, recommendation("index", "CREATE INDEX ix ON orders (customer_id)")]);

    expect(view.items[1]?.headline).toBe("Index recommended");
    expect(view.items[1]?.detail).toContain("Not applied");
  });

  test("a rewrite recommendation is named as one", () => {
    const view = foldLedgerEntries([OPENED, recommendation("rewrite", "SELECT id FROM orders")]);

    expect(view.items[1]?.headline).toBe("Rewrite recommended");
  });

  test("the statement is offered to the editor and quoted, which is the whole affordance", () => {
    const ddl = "CREATE INDEX ix ON orders (customer_id)";
    const view = foldLedgerEntries([OPENED, recommendation("index", ddl)]);

    expect(view.items[1]?.applySql).toBe(ddl);
    expect(view.items[1]?.quoted).toBe(ddl);
  });
});

/*
  Studio's own cards are the statement card's two words. A card an earlier Studio's own arm recorded under another word
  reads as any stored card does: by the card the run's engine's package declares for its word, and in Studio's sentence
  naming the word where no card the browser holds reads it.
*/
describe("a stored card of a word Studio's own cards no longer hold", () => {
  /** The card words of `card`, stated by the planted language `acmestoredcard` of the engine `acmestoredengine`. */
  const wordsOf = (card: AgentRecommendationCard) => {
    const packs = clientPacksOf(
      composeDeclaredLanguages([
        composeStatementLanguageData(acmereadCardData("acmestoredcard", "run_acmestoredcard_read", card)),
      ]),
    );
    const rail = agentRailOf({ id: "acmestoredengine", grants: { statementLanguage: "acmestoredcard" } }, packs);
    const words = (JSON.parse(JSON.stringify(rail)) as ClientAgentRail).readings;
    if (words?.card === undefined) throw new Error("the rail of a language that states a card carries no card words");
    return words;
  };
  const text = (name: string, required: boolean, maxLength: number) =>
    ({ name, kind: "text", required, maxLength }) as const;
  const quantities = (name: string) =>
    ({ name, kind: "group", fields: [text("cpu", false, 32), text("memory", false, 32)] }) as const;
  const side = (name: string) =>
    ({ name, kind: "group", fields: [quantities("requests"), quantities("limits")] }) as const;

  /** A planted card of the word `resources` reading the members a stored resources card holds. */
  const resourcesCard = (): AgentRecommendationCard => ({
    ...acmereadCard(),
    change: "resources",
    fields: [
      text("namespace", true, 1024),
      text("ownerKind", true, 1024),
      text("ownerName", true, 1024),
      text("container", true, 1024),
      side("current"),
      side("proposed"),
    ],
    text: {
      recorded: ["Recorded new sizes for ", { fill: "container" }, "."],
      priorProgress: ["New sizes for ", { fill: "container" }, " were already recommended."],
    },
    timeline: {
      headline: "Planted sizes recommended",
      caveat: "Not applied: nothing here changes the planted server.",
      quoted: [
        { fill: "ownerKind" },
        "/",
        { fill: "ownerName" },
        ", container ",
        { fill: "container" },
        ": requests ",
        { fill: "current.requests" },
        " to ",
        { fill: "proposed.requests" },
        "; limits ",
        { fill: "current.limits" },
        " to ",
        { fill: "proposed.limits" },
      ],
    },
  });

  /** A planted card of the word `document-index` whose fields are text, as a declared card's are. */
  const documentIndexCard = (): AgentRecommendationCard => ({
    ...acmereadCard(),
    change: "document-index",
    fields: [
      text("collection", true, 256),
      text("keys", true, 1024),
      text("database", false, 256),
      text("options", false, 1024),
    ],
    text: {
      recorded: ["Recorded an index on ", { fill: "collection" }, "."],
      priorProgress: ["An index on ", { fill: "collection" }, " was already recommended."],
    },
    timeline: {
      headline: "Planted index recommended",
      caveat: "Not applied: nothing here changes the planted server.",
      quoted: ["index ", { fill: "keys" }, " on ", { fill: "collection" }],
    },
  });

  const stored = (members: Record<string, unknown>): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "recommendation",
        atMs: 6,
        evidence: [{ source: "artifact", correlationId: "u1" }],
        ...members,
      },
    } as unknown as AgentLedgerEntry & { kind: "event" });
  const undeclared = (word: string) => ({
    tone: "progress" as const,
    headline: "Change recommended",
    detail: `A change was recommended under the card ${word}, which its provider package no longer declares. The run made no change.`,
    quoted: undefined,
    applySql: undefined,
  });
  const entryOf = (entry: AgentLedgerEntry, words?: ClientAgentReadingWords) => {
    const item = foldLedgerEntries([OPENED, entry], words).items[1];
    return {
      tone: item?.tone,
      headline: item?.headline,
      detail: item?.detail,
      quoted: item?.quoted,
      applySql: item?.applySql,
    };
  };

  test("a stored resources card reads by the card its engine's package declares, and in Studio's sentence without the package", () => {
    const full = stored({
      change: "resources",
      namespace: "shop",
      ownerKind: "Deployment",
      ownerName: "web",
      container: "web",
      current: { requests: { cpu: "500m", memory: "256Mi" }, limits: { cpu: "1", memory: "512Mi" } },
      proposed: { requests: { cpu: "150m", memory: "128Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
      rationale: "The container uses a third of its request.",
    });
    // A side with nothing set reads as unset, and a half-set side names the missing half, by Studio's group rule.
    const halfSet = stored({
      change: "resources",
      namespace: "shop",
      ownerKind: "StatefulSet",
      ownerName: "db",
      container: "postgres",
      current: { requests: {}, limits: {} },
      proposed: { requests: { cpu: "250m" }, limits: { memory: "1Gi" } },
      rationale: "The container has no requests at all.",
    });
    const words = wordsOf(resourcesCard());

    expect(entryOf(full, words)).toEqual({
      tone: "progress",
      headline: "Planted sizes recommended",
      detail: "The container uses a third of its request. Not applied: nothing here changes the planted server.",
      quoted:
        "Deployment/web, container web: requests cpu 500m, memory 256Mi to cpu 150m, memory 128Mi; limits cpu 1, memory 512Mi to cpu 500m, memory 256Mi",
      applySql: undefined,
    });
    expect(entryOf(halfSet, words)).toEqual({
      tone: "progress",
      headline: "Planted sizes recommended",
      detail: "The container has no requests at all. Not applied: nothing here changes the planted server.",
      quoted:
        "StatefulSet/db, container postgres: requests unset to cpu 250m, memory unset; limits unset to cpu unset, memory 1Gi",
      applySql: undefined,
    });
    expect(entryOf(full)).toEqual(undeclared("resources"));
    expect(entryOf(halfSet)).toEqual(undeclared("resources"));
  });

  test("a stored document-index card reads by a card that declares its word, and in Studio's sentence where none does", () => {
    const words = wordsOf(documentIndexCard());
    const asText = stored({
      change: "document-index",
      collection: "orders",
      keys: '{"customer":1}',
      database: "app",
      rationale: "The plan reads a COLLSCAN on a filtered customer.",
    });
    // As an earlier Studio's own arm stored it: its keys an object, which no text field of a card reads.
    const legacy = stored({
      change: "document-index",
      collection: "orders",
      database: "app",
      keys: { customer: 1, status: -1 },
      rationale: "The plan reads a COLLSCAN on a filtered customer.",
    });

    expect(entryOf(asText, words)).toEqual({
      tone: "progress",
      headline: "Planted index recommended",
      detail: "The plan reads a COLLSCAN on a filtered customer. Not applied: nothing here changes the planted server.",
      quoted: 'index {"customer":1} on orders',
      applySql: undefined,
    });
    expect(entryOf(legacy, words)).toEqual(undeclared("document-index"));
    expect(entryOf(legacy)).toEqual(undeclared("document-index"));
  });
});

describe("a table profile reads as counts and findings, never as values", () => {
  const profiled = (findings: readonly { code: string; column: string; detail: string }[]): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "table-profiled",
        atMs: 7,
        artifact: {
          correlationId: "corr-1",
          runId: "run-1",
          operationId: "sql.table.profile",
          summary: { rowCount: 1, columnNames: ["row_count"], elapsedMs: 9 },
        },
        profile: {
          table: "public.customers",
          depth: "pattern",
          rowCount: 4120,
          columns: [{ column: "email", present: 4118, distinct: 4100, shaped: 4090 }],
          findings,
        },
      },
    } as AgentLedgerEntry & { kind: "event" });

  test("names the table, the depth and every finding", () => {
    const view = foldLedgerEntries([
      OPENED,
      profiled([{ code: "suspected_pii", column: "email", detail: "99% look like an email address." }]),
    ]);

    expect(view.items[1]?.headline).toBe("Profiled public.customers");
    expect(view.items[1]?.detail).toContain("4120 row(s) at pattern depth");
    expect(view.items[1]?.detail).toContain("email: suspected_pii");
  });

  test("a profile that crossed no threshold says so rather than listing nothing", () => {
    const view = foldLedgerEntries([OPENED, profiled([])]);

    expect(view.items[1]?.detail).toContain("Nothing stood out");
    expect(view.items[1]?.detail).toContain("1 column(s)");
  });
});

describe("an ending says whether the run ANSWERED, not only how it stopped (B24)", () => {
  const finished = (
    status: "succeeded" | "failed" | "cancelled",
    goalVerdict?: { outcome: "answered" | "unanswered"; verifier: string; unmet?: string[] },
    stopReason?: string,
  ): AgentLedgerEntry =>
    event({
      kind: "event",
      event: { kind: "run-finished", atMs: 9, status, stopReason, goalVerdict },
    } as AgentLedgerEntry & { kind: "event" });

  test("a run that answered says so, whatever word its status carries", () => {
    const view = foldLedgerEntries([
      OPENED,
      finished("succeeded", { outcome: "answered", verifier: "agent-investigation.1" }, "report-composed"),
    ]);

    expect(view.items[1]?.headline).toBe("Run answered");
  });

  test("the two live shapes that made this necessary read the same way", () => {
    // Observed on 2026-08-13: one run ended `succeeded` (the model stopped) and one
    // ended `failed` (the turn ceiling), and both answered nothing. The status word
    // told them apart; nothing told them apart from a run that answered.
    const stopped = foldLedgerEntries([
      OPENED,
      finished(
        "succeeded",
        { outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["no-report"] },
        "model-stopped",
      ),
    ]);
    const exhausted = foldLedgerEntries([
      OPENED,
      finished(
        "failed",
        { outcome: "unanswered", verifier: "agent-query-optimization.1", unmet: ["no-report"] },
        "turn-limit",
      ),
    ]);

    expect(stopped.items[1]?.headline).toBe("Run did not answer");
    expect(exhausted.items[1]?.headline).toBe("Run did not answer");
    // And the STATUS is still its own fact, unchanged.
    expect(stopped.status).toBe("succeeded");
    expect(exhausted.status).toBe("failed");
  });

  test("what was missing is said in the app's own words, more specific than the stop reason", () => {
    const view = foldLedgerEntries([
      OPENED,
      finished(
        "succeeded",
        { outcome: "unanswered", verifier: "agent-query-optimization.1", unmet: ["no-plan-comparison"] },
        "report-composed",
      ),
    ]);

    expect(view.items[1]?.detail).toContain("before-and-after plan comparison");
  });

  test("every shortfall has words, so none reaches a user as a raw code", () => {
    for (const code of [
      "no-report",
      "empty-evidence",
      "no-plan",
      "no-statement",
      "no-plan-comparison",
      "no-plan-evidence",
      "no-table-profile",
      "no-reading",
      "no-answer",
      "cancelled",
    ]) {
      const view = foldLedgerEntries([
        OPENED,
        finished("failed", { outcome: "unanswered", verifier: "agent-investigation.1", unmet: [code] }),
      ]);
      expect(view.items[1]?.detail, code).toBeTruthy();
      expect(view.items[1]?.detail, code).not.toContain(code);
    }
  });

  test("a drive that died outside the loop still reports its reason, which is more specific", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "run-finished",
          atMs: 9,
          status: "failed",
          reason: "model-rate-limited",
          goalVerdict: { outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["no-report"] },
        },
      } as AgentLedgerEntry & { kind: "event" }),
    ]);

    expect(view.items[1]?.detail).toContain("limiting this key's requests");
  });

  test("an older ending, with no verdict, reads exactly as it always did", () => {
    const view = foldLedgerEntries([OPENED, finished("succeeded", undefined, "model-stopped")]);

    expect(view.items[1]?.headline).toBe("Run succeeded");
    expect(view.items[1]?.detail).toContain("stopped without composing a cited report");
  });

  /**
   * #356 finding 2, observed twice on 2026-08-12: Stop was pressed, the request was
   * recorded, and the run composed its report 2.4s later and ended
   * `succeeded / answered`. Correct by contract, and the rail said "Run answered"
   * and never mentioned the stop again.
   */
  describe("a run that was asked to stop and finished anyway says so", () => {
    const stop: AgentLedgerEntry = { kind: "cancellation-requested", atMs: 13, bySessionId: "ada" };

    test("the ending accounts for the stop it outran", () => {
      const view = foldLedgerEntries([
        OPENED,
        stop,
        finished("succeeded", { outcome: "answered", verifier: "agent-investigation.1" }, "report-composed"),
      ]);

      // The verdict is unchanged: the run answered, and who asked for what is a
      // different fact from what the run produced.
      expect(view.items.at(-1)?.headline).toBe("Run answered");
      expect(view.items.at(-1)?.detail).toBe(
        "A stop was requested before this ending: the run took no further database step, and finished what it already had in hand.",
      );
    });

    test("a shortfall still leads, and the stop is added after it", () => {
      const view = foldLedgerEntries([
        OPENED,
        stop,
        finished(
          "failed",
          { outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["no-report"] },
          "turn-limit",
        ),
      ]);

      expect(view.items.at(-1)?.detail).toContain("without composing a cited report");
      expect(view.items.at(-1)?.detail).toContain("A stop was requested before this ending");
    });

    test("a run that ended cancelled is not told about its own cancellation twice", () => {
      const view = foldLedgerEntries([
        OPENED,
        stop,
        finished(
          "cancelled",
          { outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["cancelled"] },
          "cancelled",
        ),
      ]);

      expect(view.items.at(-1)?.detail).toBe("The run was stopped before it could finish.");
    });

    test("an ending nobody asked for says nothing about a stop", () => {
      const view = foldLedgerEntries([
        OPENED,
        finished("succeeded", { outcome: "answered", verifier: "agent-investigation.1" }, "report-composed"),
      ]);

      expect(view.items.at(-1)?.detail).toBeUndefined();
    });
  });
});

/*
  #350's second finding, and the reason it survived every existing assertion: the
  headline and the sentence under it were each pinned alone, and the defect is only
  visible in the PAIR. A planning run that ended exactly as planning runs are meant
  to ended `model-stopped`, and the rail rendered "Run answered" with "The model
  stopped without composing a cited report." directly beneath it — a verdict and a
  shortfall about the same run, in the same breath, one of them false.

  Every test here therefore reads BOTH fields of one ending. Asserting either half
  on its own is what let the contradiction through the first time.
*/
describe("the verdict and the sentence beneath it are read as one pair (#350)", () => {
  const openedIn = (mode: "agent" | "planning"): AgentLedgerEntry => ({ ...OPENED, mode });

  const stoppedAnswering = (verifier: string): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "run-finished",
        atMs: 9,
        status: "succeeded",
        stopReason: "model-stopped",
        goalVerdict: { outcome: "answered", verifier },
      },
    } as AgentLedgerEntry & { kind: "event" });

  test("a planning run that answered is not also told it composed no report", () => {
    // Planning is TOOLLESS by contract: `compose_report` does not exist in that
    // mode, so stopping without one is how a good planning run ends.
    const view = foldLedgerEntries([openedIn("planning"), stoppedAnswering("agent-planning.1")]);
    const ending = view.items[1];

    expect(ending?.headline).toBe("Run answered");
    expect(ending?.detail ?? "").not.toContain("without composing a cited report");
    // And it is not merely silent: the pair still says what happened.
    expect(ending?.detail).toContain("plan");
  });

  test("an agent run that answered nothing still reads as the shortfall it is", () => {
    const view = foldLedgerEntries([
      openedIn("agent"),
      event({
        kind: "event",
        event: {
          kind: "run-finished",
          atMs: 9,
          status: "succeeded",
          stopReason: "model-stopped",
          goalVerdict: { outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["no-report"] },
        },
      } as AgentLedgerEntry & { kind: "event" }),
    ]);
    const ending = view.items[1];

    expect(ending?.headline).toBe("Run did not answer");
    expect(ending?.detail).toContain("without composing a cited report");
  });

  test("a planning run that fell short says what it lacked, not how the loop exited", () => {
    const view = foldLedgerEntries([
      openedIn("planning"),
      event({
        kind: "event",
        event: {
          kind: "run-finished",
          atMs: 9,
          status: "succeeded",
          stopReason: "model-stopped",
          goalVerdict: { outcome: "unanswered", verifier: "agent-planning.1", unmet: ["no-plan"] },
        },
      } as AgentLedgerEntry & { kind: "event" }),
    ]);
    const ending = view.items[1];

    expect(ending?.headline).toBe("Run did not answer");
    expect(ending?.detail).toContain("no plan at all");
  });

  test("a planning run's other endings are still the failures they were", () => {
    const view = foldLedgerEntries([
      openedIn("planning"),
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "failed", stopReason: "deadline-exceeded" },
      } as AgentLedgerEntry & { kind: "event" }),
    ]);

    expect(view.items[1]?.detail).toContain("time limit");
  });

  test("a ledger whose header the rail never read keeps the agent-mode reading", () => {
    // A stream joined after the header — the fold has no mode to go on, and the
    // agent wording is what this component has always shown.
    const view = foldLedgerEntries([stoppedAnswering("agent-investigation.1")]);

    expect(view.items[0]?.detail).toContain("without composing a cited report");
  });

  test("the mode is taken from a run-started event when that is all there is", () => {
    const view = foldLedgerEntries([
      event({ kind: "event", event: { kind: "run-started", atMs: 2, mode: "planning" } } as AgentLedgerEntry & {
        kind: "event";
      }),
      stoppedAnswering("agent-planning.1"),
    ]);

    expect(view.items[1]?.detail ?? "").not.toContain("without composing a cited report");
  });

  /*
    Keying the sentence on the mode made a two-level lookup out of a one-level one,
    and the second index is the one that throws. `parseLedgerLine` validates the
    entry KIND and deliberately nothing else — its own docblock says a newer server
    may write things this bundle has never heard of, and that is not a reason to
    tear down a timeline a user is already reading. A mode is exactly such a thing:
    it arrives off parsed JSON, so `AgentRunMode` describes what this bundle knows,
    not what the line contains.

    The rail must therefore degrade for an unknown mode the way it already degrades
    for an unknown stop reason — no sentence, everything else intact — rather than
    blanking the run.
  */
  test("a mode this bundle has never heard of does not tear down the timeline", () => {
    const line = JSON.stringify({ ...OPENED, mode: "supervised" });
    const parsed = parseLedgerLine(line);
    if (parsed === null) throw new Error("the header itself must still parse: its kind is one this bundle knows");

    const view = foldLedgerEntries([parsed, stoppedAnswering("agent-supervised.1")]);

    // The run is still readable, and the ending still carries its verdict.
    expect(view.items).toHaveLength(2);
    expect(view.items[1]?.headline).toBe("Run answered");
    // No invented sentence: unknown mode degrades exactly like an unknown stop
    // reason, which yields no detail rather than another mode's wording.
    expect(view.items[1]?.detail).toBeUndefined();
  });

  test("an unknown stop reason still degrades to no sentence, in a mode this bundle knows", () => {
    const view = foldLedgerEntries([
      openedIn("agent"),
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "succeeded", stopReason: "abandoned-by-operator" },
      } as unknown as AgentLedgerEntry & { kind: "event" }),
    ]);

    expect(view.items[1]?.detail).toBeUndefined();
  });
});

describe("an answer reads as the app's decision, with the model's caption quoted", () => {
  const ANSWER_SQL = "SELECT region, SUM(net_total) AS net_total FROM orders GROUP BY region";

  const answer = (presentation: unknown): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "answer-composed",
        atMs: 9,
        sql: ANSWER_SQL,
        artifact: {
          correlationId: "corr-answer",
          runId: "run-1",
          operationId: "sql.query.read",
          summary: { rowCount: 4, columnNames: ["region", "net_total"], elapsedMs: 11 },
        },
        presentation,
        handover: "none",
      },
    } as AgentLedgerEntry & { kind: "event" });

  /** The same answer, with the handover the gate decided. */
  const handedOver = (handover: string, handoverWarning?: string): AgentLedgerEntry =>
    event({
      kind: "event",
      event: {
        kind: "answer-composed",
        atMs: 9,
        sql: ANSWER_SQL,
        artifact: {
          correlationId: "corr-answer",
          runId: "run-1",
          operationId: "sql.query.read",
          summary: { rowCount: 4, columnNames: ["region", "net_total"], elapsedMs: 11 },
        },
        presentation: { kind: "table" },
        handover,
        ...(handoverWarning === undefined ? {} : { handoverWarning }),
      },
    } as AgentLedgerEntry & { kind: "event" });

  test("a chart answer names the type in the app's own words and quotes the caption", () => {
    const view = foldLedgerEntries([
      OPENED,
      answer({
        kind: "chart",
        spec: { type: "bar", x: "region", y: ["net_total"], caption: "Net total by region, largest first." },
      }),
    ]);

    expect(view.items[1]?.headline).toBe("Answer composed");
    expect(view.items[1]?.detail).toContain("bar chart");
    // The caption is the model's own prose and is rendered as quoted content, never
    // spliced into a sentence a user would read as the app speaking.
    expect(view.items[1]?.quoted).toBe("Net total by region, largest first.");
  });

  test("a table answer is stated as an answer, not as a fallback", () => {
    const view = foldLedgerEntries([OPENED, answer({ kind: "table" })]);

    expect(view.items[1]?.headline).toBe("Answer composed");
    expect(view.items[1]?.detail).toContain("table");
    // There is no caption on a table answer, so there is nothing to quote.
    expect(view.items[1]?.quoted).toBeUndefined();
  });

  test("the result is offered by id, and the statement is offered to the editor", () => {
    const view = foldLedgerEntries([OPENED, answer({ kind: "table" })]);

    expect(view.items[1]?.artifactId).toBe("corr-answer");
    expect(view.items[1]?.applySql).toBe(ANSWER_SQL);
  });

  test("the answer entry says it IS the answer, and no other entry does", () => {
    // The rail shows an answer as it arrives (#373 review) and shows no other stored result
    // on its own, so which entry that is has to be a fact the fold states. Inferring
    // it from the fields beside it does not work: a table answer with no hand-over
    // carries what a drafted statement and a stored result carry between them.
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "tool-completed",
          atMs: 8,
          stepId: "s1",
          artifact: {
            correlationId: "corr-read",
            runId: "run-1",
            operationId: "sql.query.read",
            summary: { rowCount: 2, columnNames: ["id"], elapsedMs: 3 },
          },
        },
      } as AgentLedgerEntry & { kind: "event" }),
      answer({ kind: "table" }),
    ]);

    expect(view.items[2]?.isAnswer).toBe(true);
    expect(view.items[1]?.isAnswer).toBeUndefined();
    expect(view.items[0]?.isAnswer).toBeUndefined();
  });

  test("a chart answer carries its spec, so the surface is chosen from the record", () => {
    // The spec travels with the entry rather than being asked of the rows later:
    // this is what makes the app's chart the one the RUN composed, and it is the
    // same rule the explain surface follows.
    const spec = { type: "bar", x: "region", y: ["net_total"], caption: "Net total by region." } as const;
    const view = foldLedgerEntries([OPENED, answer({ kind: "chart", spec })]);

    expect(view.items[1]?.chartSpec).toEqual(spec);
  });

  test("a table answer carries no spec, and neither does any other entry", () => {
    const view = foldLedgerEntries([OPENED, answer({ kind: "table" })]);

    expect(view.items[1]?.chartSpec).toBeUndefined();
    expect(view.items[0]?.chartSpec).toBeUndefined();
  });

  test("the entry says what did NOT happen: nothing was sent anywhere to be run", () => {
    // `handover` records the outcome. The sentence is keyed on it as a total record,
    // so the wording cannot outlive its truth.
    const view = foldLedgerEntries([OPENED, answer({ kind: "table" })]);

    expect(view.items[1]?.detail).toContain("Nothing was sent to the editor");
  });

  test("a handed-over statement is stated as a handover, and what the editor did is the editor's own", () => {
    // §2.3: the editor's re-run produces no ledger event and cannot — it happens in
    // the browser, against a route this runtime does not own. So the entry records
    // that the run HANDED OVER, and says the rest is visible in the editor rather
    // than claiming a result it never saw.
    const view = foldLedgerEntries([OPENED, handedOver("auto-executed")]);

    expect(view.items[1]?.detail).toContain("handed the statement to your editor to run");
    expect(view.items[1]?.detail).toContain("What the editor did with it is visible there");
    // The editor may have taken nothing, and the ledger does not know that it did not (#3881).
    expect(view.items[1]?.detail).not.toMatch(/\bran on\b/);
  });

  test("a gate that declined says so, in the run's own words, and never silently", () => {
    const view = foldLedgerEntries([
      OPENED,
      handedOver("applied", "Not run for you: the plan reads as a full table read, so this one is yours to run."),
    ]);

    expect(view.items[1]?.detail).toContain("This run handed the statement to your editor, not to be run there.");
    expect(view.items[1]?.detail).toContain("Not run for you: the plan reads as a full table read");
  });

  test("an applied answer with no recorded warning still reads as a refusal, not as a run", () => {
    // A ledger is read long after it is written, and an entry missing a field must
    // not fall through to the sentence describing the outcome that DID run.
    const view = foldLedgerEntries([OPENED, handedOver("applied")]);

    expect(view.items[1]?.detail).toContain("This run handed the statement to your editor, not to be run there.");
    expect(view.items[1]?.detail).not.toContain("to your editor to run");
  });

  describe("the four entries a run writes about being turned back", () => {
    /*
      Each of these exists because a run that was corrected reads as a run that never tried.
      A held call, a declined one, the prose a model stopped on and the notice the drive sent
      are the difference between "it answered nothing" and "it tried, was asked for something
      else, and tried again" — so all four are rendered, and all four are pinned here.
    */
    test("a held call is shown as the server turning it back, with what it asked for instead", () => {
      const view = foldLedgerEntries([
        OPENED,
        event({
          kind: "event",
          event: {
            kind: "call-held",
            atMs: 3_000,
            tool: "compose_report",
            reason: "This workflow answers by presenting a result you have read.",
          },
        }),
      ]);

      expect(view.items[1]?.tone).toBe("refused");
      expect(view.items[1]?.headline).toContain("compose_report");
      expect(view.items[1]?.detail).toContain("presenting a result");
    });

    test("a look up, what the model said before a call and a shortening are each a line, and no step", () => {
      const view = foldLedgerEntries([
        OPENED,
        event({
          kind: "event",
          event: { kind: "schema-looked-up", atMs: 1, tool: "search_schema", tables: ["public.orders"], found: 3 },
        }),
        event({
          kind: "event",
          event: { kind: "schema-looked-up", atMs: 1, tool: "describe_tables", tables: ["public.orders"], found: 1 },
        }),
        event({ kind: "event", event: { kind: "text-before-call", atMs: 2, text: "I look first." } }),
        event({ kind: "event", event: { kind: "request-shortened", atMs: 3, results: 2, steps: 0 } }),
      ]);
      expect(view.items.slice(1).map(({ headline, prose }) => prose ?? headline)).toEqual([
        "Looked up 1 of 3 matching tables",
        "Looked up 1 of 1 matching table",
        "I look first.",
        "Shortening earlier messages.",
      ]);
    });

    test("a declined call names the reason CODE, which is the word the server used", () => {
      const view = foldLedgerEntries([
        OPENED,
        event({
          kind: "event",
          event: {
            kind: "call-declined",
            atMs: 4_000,
            tool: "present_answer",
            reasonCode: "ANSWER_NOT_A_DATA_READ",
          },
        }),
      ]);

      expect(view.items[1]?.tone).toBe("refused");
      // The code rather than a paraphrase: it is what a search of this repository finds.
      expect(`${view.items[1]?.headline} ${view.items[1]?.detail}`).toContain("ANSWER_NOT_A_DATA_READ");
    });

    test("what a model said as it stopped is carried as quoted text, not as the app speaking", () => {
      const view = foldLedgerEntries([
        OPENED,
        event({
          kind: "event",
          event: { kind: "model-stopped-saying", atMs: 5_000, text: "I have finished looking at the tables." },
        }),
      ]);

      // The model's own words go in `prose`, not in `detail`: `detail` is the field for this
      // application's sentences, and a model's paragraph put there renders as one run of
      // literal characters. Neutral rather than refused — nothing was turned back here.
      expect(view.items[1]?.tone).toBe("neutral");
      expect(view.items[1]?.prose).toContain("finished looking at the tables");
      expect(view.items[1]?.detail ?? "").not.toContain("finished looking at the tables");
    });

    /*
      A held delivery is ONE entry, and this is what keeps it that way (B51). The notice id
      is a field on the hold rather than a second `guidance-issued` beside it, because two
      entries for one delivery would render twice in the rail — and the entry the ledger
      needs is the one that says the call was not run.
    */
    test("a held call names its notice on the ledger and still renders as one line", () => {
      const view = foldLedgerEntries([
        OPENED,
        event({
          kind: "event",
          event: {
            kind: "call-held",
            atMs: 6_000,
            tool: "compose_report",
            reason: "Cite the reading you took.",
            notice: "cite-what-you-read",
          },
        }),
      ]);

      expect(view.items).toHaveLength(2);
      expect(view.items[1]?.headline).toBe("Held back compose_report");
      // The prose the model was sent, which is what a reader needs; the id is for the fold
      // that bounds the notice across a resume, not for the line.
      expect(view.items[1]?.detail).toBe("Cite the reading you took.");
    });

    test("a notice the drive issued is shown, so a reminded run does not read as an idle one", () => {
      const view = foldLedgerEntries([
        OPENED,
        event({ kind: "event", event: { kind: "guidance-issued", atMs: 6_000, notice: "report-reminder" } }),
      ]);

      expect(view.items).toHaveLength(2);
      expect(`${view.items[1]?.headline} ${view.items[1]?.detail}`.length).toBeGreaterThan(0);
    });

    test.each([
      "report-reminder",
      "plan-statement",
      "turn-cut-off",
      "model-output-limit",
      "report-reserve",
      "usage-bar",
      "unread-stop",
      // The three delivered as a tool result (B51). They reach a reader through the
      // `call-held` entry, so these ids only render here for a ledger written by a build
      // that recorded one this way — and a headline map with no word for an id it can be
      // handed renders `undefined` at the top of a timeline item.
      "present-before-report",
      "cite-what-you-read",
      "compare-before-report",
    ] as const)("the %s notice reads as a sentence rather than as its own event name", (notice) => {
      /*
          Every notice at once, because the headline map is DATA: a missing entry renders
          `undefined` at the top of a timeline item and the line still counts as covered the
          moment the module loads. Only rendering each one asks the question.
        */
      const view = foldLedgerEntries([
        OPENED,
        event({ kind: "event", event: { kind: "guidance-issued", atMs: 6_000, notice } }),
      ]);

      const headline = view.items[1]?.headline ?? "";
      expect(headline.length).toBeGreaterThan(0);
      expect(headline).not.toContain(notice);
    });
  });

  test("the columns the chart names never reach the app's own sentence", () => {
    // Column names are engine-supplied text. They belong in the quoted field or in
    // the result itself, never in a line the user reads as the app speaking.
    const view = foldLedgerEntries([
      OPENED,
      answer({
        kind: "chart",
        spec: { type: "pie", x: "region", y: ["net_total"], caption: "share by region" },
      }),
    ]);

    expect(view.items[1]?.detail).not.toContain("net_total");
    expect(view.items[1]?.detail).not.toContain("region");
  });
});

describe("a refusal of the connection itself", () => {
  const ended = (reason: string) =>
    foldLedgerEntries([
      OPENED,
      event({ kind: "event", event: { kind: "run-finished", atMs: 5, status: "failed", reason } as never }),
    ]);

  test("is named for the five reasons a run on that connection meets again until it is changed", () => {
    for (const reason of [
      "agent-credential-unusable",
      "agent-principal-refused",
      "agent-principal-underprivileged",
      "server-authorization-off",
      "profile-target-unsupported",
    ]) {
      expect(connectionRefusalSentence(ended(reason)), reason).not.toBeNull();
    }
    expect(connectionRefusalSentence(ended("agent-principal-refused"))).toContain("holds privileges");
  });

  test("is not every failure, and not a run with none", () => {
    expect(connectionRefusalSentence(ended("model-unavailable"))).toBeNull();
    expect(connectionRefusalSentence(foldLedgerEntries([OPENED]))).toBeNull();
  });
});

describe("a provider package's own refusal of the read-only profile", () => {
  /*
    The heading each reason a package's refusal is recorded under is shown with, beside the package's sentence: what
    the reason code states, and no repair and no example, so it cannot contradict the package's own words. Total over
    the five reasons, so a sixth does not compile here until its heading is pinned.
  */
  const HEADING_OF = {
    "engine-unsupported":
      "This connection's provider package grants no read-only execution profile here, so agent mode cannot run on it.",
    "profile-target-unsupported":
      "Agent mode runs on this engine, but its provider package does not grant the read-only profile against this server or target.",
    "agent-principal-refused":
      "The credential this run would execute as, a database user or a token, holds privileges the read-only boundary cannot contain, so the profile refused it.",
    "agent-principal-underprivileged":
      "The credential this run would execute as, a database user or a token, lacks a privilege the read-only path needs, so the profile refused it.",
    "server-authorization-off":
      "This database server does not enforce what a read-only boundary needs, so no user is held read-only there and agent mode cannot run.",
  } as const satisfies Partial<Record<AgentRunFailureReason, string>>;
  type PackageReason = keyof typeof HEADING_OF;
  const REASONS = Object.keys(HEADING_OF) as PackageReason[];

  /** The full sentence each of the five reasons reads where no package sentence is recorded, as it always has. */
  const FULL_SENTENCE_OF: Readonly<Record<PackageReason, string>> = {
    "engine-unsupported": "The agent cannot run on this database engine: it offers no read-only execution profile.",
    "profile-target-unsupported":
      "Agent mode runs on this engine, but not against this server or target: a compatible server whose read-only enforcement is not measured, or an in-memory database. Plan mode and the operations workflow still work.",
    "agent-principal-refused":
      "The credential this run would execute as, a database user or a token, holds privileges the read-only boundary cannot contain, so the profile refused it. Connect with a credential that holds only read privileges.",
    "agent-principal-underprivileged":
      "The credential this run would execute as, a database user or a token, lacks a privilege the read-only path needs, so the profile refused it. Grant it that privilege, or connect with a credential that holds it.",
    "server-authorization-off":
      "This database server does not enforce authorization, so no user's read-only boundary holds there and agent mode cannot run. Turn on the server's authorization and connect as a read-only user.",
  };

  const LABEL = "The provider package's reason, in its own words:";

  const refusedBy = (reason: string, packageSentence: unknown, before: readonly AgentLedgerEntry[] = []) =>
    foldLedgerEntries([
      OPENED,
      ...before,
      event({
        kind: "event",
        event: { kind: "run-finished", atMs: 9, status: "failed", reason, packageSentence } as never,
      }),
    ]);

  test.each(REASONS)(
    "a failed run whose ending records a provider package's sentence is described by its reason's heading, and the sentence is folded beside it: %s",
    (reason) => {
      const words = `The read-only profile needs another server setting ${randomUUID()}.`;
      const view = refusedBy(reason, words);

      expect(describeRunFailure(view)).toBe(HEADING_OF[reason]);
      expect(view.packageRefusal).toBe(words);
      // A heading names no engine and holds no dash, as every sentence of the rail.
      expect(enginesNamedIn(HEADING_OF[reason])).toEqual([]);
      expect(/[\u2013\u2014]/.test(HEADING_OF[reason])).toBe(false);
    },
  );

  test.each(REASONS)("an ending with no package sentence reads the sentence it always read: %s", (reason) => {
    const view = refusedBy(reason, undefined);

    expect(describeRunFailure(view)).toBe(FULL_SENTENCE_OF[reason]);
    expect(view.packageRefusal).toBeNull();
    expect(view.items.at(-1)?.detail).toBe(FULL_SENTENCE_OF[reason]);
    expect(view.items.at(-1)?.quoted).toBeUndefined();
  });

  test("the run-finished entry quotes the package's sentence under the heading and the label, a late stop's note before the label", () => {
    const words = `Run, as an administrator, the grant this check names ${randomUUID()}.`;
    const plain = refusedBy("agent-principal-refused", words).items.at(-1);
    expect(plain?.detail).toBe(`${HEADING_OF["agent-principal-refused"]} ${LABEL}`);
    expect(plain?.quoted).toBe(words);
    // The package's words are quoted, never spliced into a sentence of Studio's.
    expect(plain?.detail).not.toContain(words);

    const stopped = refusedBy("agent-principal-refused", words, [
      { kind: "cancellation-requested", atMs: 7, bySessionId: "ada" },
    ]).items.at(-1);
    expect(stopped?.detail).toBe(
      `${HEADING_OF["agent-principal-refused"]} A stop was requested before this ending: the run took no further database step, and finished what it already had in hand. ${LABEL}`,
    );
    expect(stopped?.quoted).toBe(words);
  });

  test.each([
    ["a number", 7],
    ["an object", { words: "refused" }],
    ["an empty string", ""],
  ] as const)("a package sentence that is %s is not read", (_label, value) => {
    const view = refusedBy("agent-principal-refused", value);

    expect(view.packageRefusal).toBeNull();
    expect(describeRunFailure(view)).toBe(FULL_SENTENCE_OF["agent-principal-refused"]);
    expect(view.items.at(-1)?.detail).toBe(FULL_SENTENCE_OF["agent-principal-refused"]);
    expect(view.items.at(-1)?.quoted).toBeUndefined();
  });

  test("a package sentence beside a reason no package refusal is recorded under is not read", () => {
    // The server records one only for a package's profile refusal, whose reasons are the five above; a line holding
    // one beside another reason is not that, so it reads as the reason alone.
    const view = refusedBy("model-unavailable", `words ${randomUUID()}`);

    expect(view.packageRefusal).toBeNull();
    expect(describeRunFailure(view)).toBe("The model provider is not configured or could not be reached.");
    expect(view.items.at(-1)?.quoted).toBeUndefined();
  });

  test("the connection refusal sentence is the heading where the package spoke", () => {
    for (const reason of REASONS.filter((each) => each !== "engine-unsupported")) {
      expect(connectionRefusalSentence(refusedBy(reason, `words ${randomUUID()}`)), reason).toBe(HEADING_OF[reason]);
      expect(connectionRefusalSentence(refusedBy(reason, undefined)), reason).toBe(FULL_SENTENCE_OF[reason]);
    }
    // An unsupported engine is not a refusal of the connection, with or without the package's words.
    expect(connectionRefusalSentence(refusedBy("engine-unsupported", `words ${randomUUID()}`))).toBeNull();
  });
});

describe("what a provider package's curated reading wrote, in Studio's own sentence", () => {
  test("a declared evidence event, a declared refusal code and a declared shortfall each read in Studio's own sentence", () => {
    // The browser holds none of the package's words, so each reads in a sentence true whether or not it ever does.
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "declared-evidence",
          atMs: 2,
          event: "widgets-sampled" as never,
          artifact: {
            correlationId: "corr-sample",
            runId: "arun_1",
            operationId: "acmeread.sample.read",
            summary: { rowCount: 1, columnNames: ["widget"], elapsedMs: 3 },
          },
          values: { space: "w1" },
        },
      }),
      event({
        kind: "event",
        event: { kind: "declared-evidence", atMs: 3, event: "sampler-offline" as never, values: { space: "w1" } },
      }),
      event({
        kind: "event",
        event: {
          kind: "tool-refused",
          atMs: 4,
          stepId: "s1",
          refusal: { class: "reading-refused", reasonCode: "SAMPLER_OFFLINE" as never, elapsedMs: 2 },
        },
      }),
      event({
        kind: "event",
        event: {
          kind: "run-finished",
          atMs: 5,
          status: "succeeded",
          stopReason: "report-composed",
          goalVerdict: {
            outcome: "unanswered",
            verifier: "agent-database-assessment-acmeread.1" as never,
            unmet: ["no-widget-sample" as never, "no-report"],
          },
        },
      }),
    ]);
    expect(
      view.items.slice(1).map(({ tone, headline, detail, artifactId }) => ({ tone, headline, detail, artifactId })),
    ).toEqual([
      {
        tone: "progress",
        headline: "Recorded a reading its provider package declares",
        detail: "widgets-sampled: 1 row(s).",
        artifactId: "corr-sample",
      },
      {
        tone: "neutral",
        headline: "The provider package recorded a fact about the engine",
        detail: "sampler-offline",
        artifactId: undefined,
      },
      {
        tone: "refused",
        headline: "The engine's provider package refused the reading",
        detail: "SAMPLER_OFFLINE",
        artifactId: undefined,
      },
      {
        tone: expect.any(String),
        headline: "Run did not answer",
        detail:
          "The run fell short of its provider package's goal rule (no-widget-sample). The run finished without composing a cited report, so nothing it found was written down.",
        artifactId: undefined,
      },
    ]);
  });

  test("a declared reading's events and shortfalls are shown in the language's declared words", () => {
    // The words travel as the browser holds them: composed by the server into the engine's agent rail (`agentRailOf`
    // over the registry composed from the language's data), sent as JSON and read back.
    const data = acmereadReadingData("acmeread");
    const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
    const [reading] = agent.readings as readonly AgentCuratedReading[];
    const stated: AgentCuratedReading = {
      ...(reading as AgentCuratedReading),
      evidence: {
        ...(reading as AgentCuratedReading).evidence,
        // An optional field the model left out fills as the empty string, as the server's texts do.
        timeline: {
          headline: ["Sampled the widgets of ", { fill: "space" }, ' under "', { fill: "filter" }, '"'],
          detail: [{ fill: "rows" }, " widget(s)."],
        },
      },
    };
    const packs = clientPacksOf(
      composeDeclaredLanguages([composeStatementLanguageData({ ...data, agent: { ...agent, readings: [stated] } })]),
    );
    const rail = agentRailOf({ id: "acmeengine", grants: { statementLanguage: "acmeread" } }, packs);
    const words = (JSON.parse(JSON.stringify(rail)) as ClientAgentRail).readings;
    if (words === undefined) throw new Error("the rail of a language that states a reading carries no reading words");

    const sampled = (atMs: number, spelling: string, values: Record<string, string>) =>
      event({
        kind: "event",
        event: {
          kind: "declared-evidence",
          atMs,
          event: spelling as never,
          artifact: {
            correlationId: `corr-${atMs}`,
            runId: "arun_1",
            operationId: "acmeread.sample.read",
            summary: { rowCount: 3, columnNames: ["widget"], elapsedMs: 3 },
          },
          values,
        },
      });
    const view = foldLedgerEntries(
      [
        OPENED,
        sampled(2, "widgets-sampled", { space: "w1" }),
        sampled(3, "widgets-sampled", { space: "w2", filter: "big" }),
        event({
          kind: "event",
          event: { kind: "declared-evidence", atMs: 4, event: "sampler-offline" as never, values: { space: "w3" } },
        }),
        event({
          kind: "event",
          event: {
            kind: "tool-refused",
            atMs: 5,
            stepId: "s1",
            refusal: { class: "reading-refused", reasonCode: "SAMPLER_OFFLINE" as never, elapsedMs: 2 },
          },
        }),
        // A spelling the language no longer states, and one it states for the other role, read in Studio's sentence.
        sampled(6, "widgets-counted", { space: "w4" }),
        sampled(7, "sampler-offline", { space: "w5" }),
        event({
          kind: "event",
          event: {
            kind: "tool-refused",
            atMs: 8,
            stepId: "s2",
            refusal: { class: "reading-refused", reasonCode: "SAMPLER_GONE" as never, elapsedMs: 2 },
          },
        }),
        event({
          kind: "event",
          event: {
            kind: "run-finished",
            atMs: 9,
            status: "succeeded",
            stopReason: "report-composed",
            goalVerdict: {
              outcome: "unanswered",
              verifier: "agent-database-assessment-acmeread.1" as never,
              unmet: ["no-widget-sample" as never, "no-widget-gauge" as never],
            },
          },
        }),
      ],
      words,
    );
    expect(
      view.items.slice(1).map(({ tone, headline, detail, artifactId }) => ({ tone, headline, detail, artifactId })),
    ).toEqual([
      {
        tone: "progress",
        headline: 'Sampled the widgets of w1 under ""',
        detail: "3 widget(s).",
        artifactId: "corr-2",
      },
      {
        tone: "progress",
        headline: 'Sampled the widgets of w2 under "big"',
        detail: "3 widget(s).",
        artifactId: "corr-3",
      },
      { tone: "neutral", headline: "No sampler", detail: "No sampler answers in w3.", artifactId: undefined },
      { tone: "refused", headline: "This server runs no sampler", detail: "SAMPLER_OFFLINE", artifactId: undefined },
      {
        tone: "progress",
        headline: "Recorded a reading its provider package declares",
        detail: "widgets-counted: 3 row(s).",
        artifactId: "corr-6",
      },
      {
        tone: "progress",
        headline: "Recorded a reading its provider package declares",
        detail: "sampler-offline: 3 row(s).",
        artifactId: "corr-7",
      },
      {
        tone: "refused",
        headline: "The engine's provider package refused the reading",
        detail: "SAMPLER_GONE",
        artifactId: undefined,
      },
      {
        tone: expect.any(String),
        headline: "Run did not answer",
        detail: "No widgets were sampled. The run fell short of its provider package's goal rule (no-widget-gauge).",
        artifactId: undefined,
      },
    ]);
  });

  test("a declared card's entry quotes the change by its declared line and offers nothing to an editor", () => {
    // The card's words travel as the reading words do: composed into the engine's agent rail and read back from JSON.
    const packs = clientPacksOf(
      composeDeclaredLanguages([composeStatementLanguageData(acmereadCardData("acmecarded", "run_acmecarded_read"))]),
    );
    const rail = agentRailOf({ id: "acmeengine", grants: { statementLanguage: "acmecarded" } }, packs);
    const words = (JSON.parse(JSON.stringify(rail)) as ClientAgentRail).readings;
    if (words?.card === undefined) throw new Error("the rail of a language that states a card carries no card words");

    const evidence = [{ source: "artifact" as const, correlationId: "corr-2" }] as const;
    const recommended = (atMs: number, members: Record<string, unknown>) =>
      event({
        kind: "event",
        event: { kind: "recommendation", atMs, rationale: "The gauge reads low.", evidence, ...members } as never,
      });
    const view = foldLedgerEntries(
      [
        OPENED,
        recommended(2, { change: "resize", space: "w1", ownerKind: "Deployment", current: { limits: { low: "2" } } }),
        // A group written empty is read as a group of no written leaf: `unset` alone.
        recommended(3, { change: "resize", space: "w2", ownerKind: "Job", current: { limits: {} } }),
        // A word the language no longer declares, and a member its card no longer reads: Studio's stated sentence.
        recommended(4, { change: "regrow", space: "w3" }),
        recommended(5, { change: "resize", space: "w4", ownerKind: "Job", current: { limits: {} }, retired: "x" }),
      ],
      words,
    );
    const items = view.items.slice(1);
    expect(items.map(({ tone, headline, detail, quoted }) => ({ tone, headline, detail, quoted }))).toEqual([
      {
        tone: "progress",
        headline: "Recommended a resize",
        detail: "The gauge reads low. Not applied: nothing here changes the server.",
        quoted: "resize Deployment from low 2",
      },
      {
        tone: "progress",
        headline: "Recommended a resize",
        detail: "The gauge reads low. Not applied: nothing here changes the server.",
        quoted: "resize Job from unset",
      },
      {
        tone: "progress",
        headline: "Change recommended",
        detail:
          "A change was recommended under the card regrow, which its provider package no longer declares. The run made no change.",
        quoted: undefined,
      },
      {
        tone: "progress",
        headline: "Change recommended",
        detail:
          "A change was recommended under the card resize, which its provider package no longer declares. The run made no change.",
        quoted: undefined,
      },
    ]);
    // Nothing is handed to an editor: a declared card states its change as data, never as a statement.
    for (const item of items) expect(item.applySql).toBeUndefined();

    // Without the run's engine's words the browser cannot read the card, and says so in the same sentence.
    expect(foldLedgerEntries([OPENED, recommended(2, { change: "resize", space: "w1" })]).items[1]?.detail).toBe(
      "A change was recommended under the card resize, which its provider package no longer declares. The run made no change.",
    );
  });

  test("a run whose provider package no longer states its goal rule ends with no verdict, in Studio's sentence", () => {
    const view = foldLedgerEntries([
      OPENED,
      event({
        kind: "event",
        event: {
          kind: "run-finished",
          atMs: 5,
          status: "succeeded",
          stopReason: "report-composed",
          goalRuleWithdrawn: "agent-database-assessment-acmeread.1" as never,
        },
      }),
    ]);
    expect(view.items[1]).toMatchObject({
      headline: "Run succeeded",
      detail:
        'This run is judged by the goal rule "agent-database-assessment-acmeread.1", which its provider package no longer states, so it has no goal verdict.',
    });
  });
});

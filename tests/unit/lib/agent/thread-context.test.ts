import { describe, expect, test } from "bun:test";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { AGENT_THREAD_MAX_STEPS, AGENT_THREAD_STEP_OBJECTIVE_MAX_CHARS } from "@/lib/agent/execution-policy";
import { deriveThreadContext, threadContextFor } from "@/lib/agent/thread-context";
import type { AgentRunRecord, AgentThreadContext, AgentThreadStep } from "@/lib/agent/types";
import type { DatabaseConnection } from "@/lib/types";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

/**
 * Which conversation a later run continues, as `deriveThreadContext` writes it on its header: the questions and the runs
 * they belong to, and no text. What the model is told of them is `context/history.ts`'s own test.
 */

const ACTOR = { sessionId: "sess_1", role: "admin" } as const;

function threadOf(steps: readonly AgentThreadStep[], threadId = "arun_1"): AgentThreadContext {
  return { threadId, steps, text: "" };
}

function record(overrides: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return {
    runId: "arun_prev",
    mode: "agent",
    workflowType: "data-analysis",
    workflowSource: "chosen",
    workflowReading: "unrecorded",
    autoExecute: false,
    status: "succeeded",
    actor: ACTOR,
    connectionId: "conn_1",
    objective: "chart those",
    thread: threadOf([], "arun_prev"),
    createdAtMs: 1,
    updatedAtMs: 2,
    events: [],
    ...overrides,
  };
}

describe("deriveThreadContext", () => {
  test("the predecessor becomes the newest step, after the steps it already carried", () => {
    const previous = record({
      runId: "arun_2",
      objective: "chart those",
      thread: threadOf([{ runId: "arun_1", objective: "count by department" }]),
    });

    const derived = deriveThreadContext(previous);

    expect(derived.threadId).toBe("arun_1");
    expect(derived.steps).toEqual([
      { runId: "arun_1", objective: "count by department" },
      { runId: "arun_2", objective: "chart those" },
    ]);
  });

  test("a run that starts a conversation contributes the only step, under its own id", () => {
    const derived = deriveThreadContext(record({ runId: "arun_1", objective: "count by department" }));

    expect(derived.threadId).toBe("arun_prev");
    expect(derived.steps).toEqual([{ runId: "arun_1", objective: "count by department" }]);
  });

  test("the header holds no text, whatever the predecessor answered", () => {
    const answered = record({ events: [{ kind: "closing-statement", atMs: 3, text: "Nine departments." }] });

    expect(deriveThreadContext(answered).text).toBe("");
  });

  test("a carried objective is capped, and says it was cut", () => {
    const derived = deriveThreadContext(record({ objective: "x".repeat(500) }));

    const carried = derived.steps.at(-1)?.objective ?? "";
    expect(carried.length).toBeLessThanOrEqual(AGENT_THREAD_STEP_OBJECTIVE_MAX_CHARS);
    expect(carried.endsWith("...")).toBe(true);
  });

  test("an objective inside the cap is carried whole", () => {
    const derived = deriveThreadContext(record({ objective: "count by department" }));

    expect(derived.steps.at(-1)?.objective).toBe("count by department");
  });

  test("past the step cap the OLDEST steps are dropped, and the header says how many", () => {
    const carried = Array.from({ length: AGENT_THREAD_MAX_STEPS }, (_, index) => ({
      runId: `arun_${index}`,
      objective: `step ${index}`,
    }));
    const derived = deriveThreadContext(record({ runId: "arun_new", thread: threadOf(carried, "arun_0") }));

    expect(derived.steps).toHaveLength(AGENT_THREAD_MAX_STEPS);
    expect(derived.steps[0]?.runId).toBe("arun_1");
    expect(derived.steps.at(-1)?.runId).toBe("arun_new");
    expect(derived.droppedSteps).toBe(1);
  });

  test("the dropped count is CUMULATIVE, so a long conversation does not keep saying one", () => {
    /*
      Each header carries at most the cap, so the per-derivation figure is 1 forever
      once a conversation passes it. A thirty-step thread reporting that a single step
      was dropped is a number that is only ever right on the first link.
    */
    const carried = Array.from({ length: AGENT_THREAD_MAX_STEPS }, (_, index) => ({
      runId: `arun_${index}`,
      objective: `step ${index}`,
    }));
    const previous = record({
      runId: "arun_new",
      thread: { threadId: "arun_0", steps: carried, text: "", droppedSteps: 7 },
    });

    const derived = deriveThreadContext(previous);

    expect(derived.droppedSteps).toBe(8);
  });

  test("a conversation that has dropped nothing carries no count at all", () => {
    const derived = deriveThreadContext(record({ objective: "chart those" }));

    expect(derived).not.toHaveProperty("droppedSteps");
  });
});

/*
  B68: a conversation is single-connection by INDUCTION — every link checks the
  connection ID at its own open, which is an identity check on the RECORD and not on
  the database behind it. A user who edits a saved connection to address another
  server keeps its id, so a follow-up asked afterwards was handed the earlier steps'
  reports about the OLD database while reading the NEW one.

  The three arms below are one argument. The repoint arm is the defect; the unchanged
  arm is what stops the fix from ending every conversation; the rotated-credential arm
  is what proves the identity is about the DATABASE and not about the record, because a
  password rotation must not cost a user the conversation they were having.
*/
describe("the database a conversation was established against", () => {
  const PROD: DatabaseConnection = {
    id: "conn-1",
    name: "primary",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    database: "production",
    password: "s3cret",
    createdAt: new Date(0),
  };

  /** The predecessor: one step, established against `PROD`. */
  const established = record({
    runId: "arun_1",
    objective: "count orders by region",
    connectionIdentity: connectionIdentity(PROD, []),
  });

  test("a follow-up on a connection re-pointed at another database carries no steps", () => {
    const repointed = threadContextFor(established, connectionIdentity({ ...PROD, database: "staging" }, []));

    expect(repointed.steps).toEqual([]);
    expect(repointed.text).toBe("");
    /*
      Since #512 it has its OWN code, not the `unavailable` the other five share. What
      differs is that this is the only one that is not a failure — it is reached only
      after the route's five checks have passed, and the carry is refused on purpose — so
      a shared sentence would report a deliberate refusal as something that went wrong. It is NOT split out
      for a remedy that outlasts the question: the route writes the current identity onto
      the run this question opens, so the follow-up after it carries (`runs.test.ts`, "the
      decline lasts one question").
    */
    expect(repointed.declined).toBe("repointed");
    // No thread id, on the rule the route already follows for a refused continuation:
    // naming the new conversation after the run it was refused would hand a later
    // follow-up a root that was never part of it.
    expect(repointed.threadId).toBeUndefined();
  });

  test("a follow-up on an unchanged connection carries the conversation exactly as before", () => {
    const carried = threadContextFor(established, connectionIdentity(PROD, []));

    expect(carried).toEqual(deriveThreadContext(established));
    expect(carried.steps).toEqual([{ runId: "arun_1", objective: "count orders by region" }]);
  });

  test("a rotated credential is the same database, so the conversation survives it", () => {
    const rotated = threadContextFor(established, connectionIdentity({ ...PROD, password: "rotated" }, []));

    expect(rotated.declined).toBeUndefined();
    expect(rotated.steps).toEqual([{ runId: "arun_1", objective: "count orders by region" }]);
  });

  test("a renamed connection is the same database too", () => {
    const renamed = threadContextFor(established, connectionIdentity({ ...PROD, name: "primary (prod)" }, []));

    expect(renamed.declined).toBeUndefined();
    expect(renamed.steps).toHaveLength(1);
  });

  test("a follow-up after a BigQuery location moved carries no steps, because another region answers", () => {
    // The location is a field BigQuery's package declares for itself with the agent identity role (#3309).
    const fields = publishedServerCatalog().engines.get("bigquery")?.connection.agentIdentityFields;
    expect(fields).toEqual(["location"]);
    const bigquery = { ...PROD, type: "bigquery", location: "EU" } as DatabaseConnection;
    const inEu = record({
      runId: "arun_1",
      objective: "count orders by region",
      connectionIdentity: connectionIdentity(bigquery, fields ?? []),
    });

    const moved = threadContextFor(
      inEu,
      connectionIdentity({ ...bigquery, location: "US" } as DatabaseConnection, fields ?? []),
    );
    expect(moved.declined).toBe("repointed");
    expect(moved.steps).toEqual([]);
    expect(threadContextFor(inEu, connectionIdentity(bigquery, fields ?? [])).steps).toHaveLength(1);
  });

  test("a predecessor whose ledger recorded no database identity is carried, not refused", () => {
    /*
      The compatibility half, and the same rule every other optional header field
      here follows: a run opened before this field existed says nothing about which
      database it read, and inventing a mismatch out of that silence would end every
      conversation in flight across a deploy. Absent is carried; a recorded identity
      that DISAGREES is what declines.
    */
    const older = record({ runId: "arun_1", objective: "count orders by region" });

    expect(threadContextFor(older, connectionIdentity(PROD, [])).steps).toHaveLength(1);
  });
});

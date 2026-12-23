import { afterEach, describe, expect, test } from "bun:test";
import { lastResultNumber, numberedEvents, resultNameOf, withCorrelationIds } from "@/lib/agent/result-ids";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore, ledgerStreamName } from "@/lib/agent/run-store";
import type { AgentRunActor, AgentRunEvent } from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import type { QueryResult } from "@/lib/types";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";

/**
 * The names of a conversation's stored results and how long their rows stay (#3886), over a real ledger backend: a name
 * is only worth something when another store over the same files reads the same one.
 */

const ACTOR: AgentRunActor = { sessionId: "sess_1", role: "admin" };
const OTHER: AgentRunActor = { sessionId: "sess_2", role: "admin" };
const HOUR = 3_600_000;

afterEach(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

function harness() {
  let now = 1_700_000_000_000;
  const clock = () => now;
  const world = localWorldAt(ledgerFolder("agent-run-results-"));
  const store = new AgentRunStore({ world, clock });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: HOUR, maxArtifacts: 20 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts }, clock });

  const reference = (runId: string, correlationId: string) => ({
    correlationId,
    runId,
    operationId: "sql.query.read",
    summary: { rowCount: 1, columnNames: ["id"], elapsedMs: 1 },
  });
  const hold = (runId: string, correlationId: string) =>
    artifacts.put(
      {
        ...reference(runId, correlationId),
        createdAtMs: now,
        value: { rows: [{ id: correlationId }], fields: ["id"], rowCount: 1, executionTime: 1 },
      },
      now,
    );
  /** A run of the conversation the runs in `previous` make, as the route derives it. */
  const open = async (
    previous: readonly string[] = [],
    actor = ACTOR,
    connectionId = "conn_1",
    connectionIdentity?: string,
  ) => {
    const steps = previous.map((runId) => ({ runId, objective: "before" }));
    const { runId } = await service.start({
      mode: "agent",
      actor,
      connectionId,
      objective: "now",
      ...(connectionIdentity === undefined ? {} : { connectionIdentity }),
      ...(steps.length === 0 ? {} : { thread: { threadId: previous[0] as string, steps, text: "before" } }),
    });
    await service.markRunning(runId);
    return runId;
  };
  /** One completed read; answers the name `runStep` gave it. */
  const read = async (runId: string, correlationId: string, sql?: string) => {
    let named = "";
    if (sql !== undefined) {
      await service.recordEvent(runId, { kind: "statement-drafted", stepId: correlationId, sql, rationale: "why" });
    }
    await service.runStep(
      runId,
      { stepId: correlationId, tool: "run_read_query", operationId: "sql.query.read" },
      async (name) => {
        named = name;
        hold(runId, correlationId);
        return { kind: "completed", artifact: reference(runId, correlationId), rowsShown: 1 };
      },
    );
    return named;
  };
  /** What a release without `resultId` wrote for a completed read. */
  const readOfOlderRelease = (runId: string, correlationId: string) =>
    store.appendEvent(runId, {
      kind: "tool-completed",
      atMs: now,
      stepId: correlationId,
      artifact: reference(runId, correlationId),
    });
  const recordOf = async (runId: string) => {
    const report = await service.status(runId);
    if (report === null) throw new Error(`no run ${runId}`);
    return report.record;
  };
  const names = async (runId: string) =>
    (await recordOf(runId)).events.flatMap((event) => (event.kind === "tool-completed" ? [event.resultId] : []));
  const pass = (ms: number) => {
    now += ms;
  };
  /** Leaves a ledger no release can read. */
  const spoil = (runId: string) => world.streams.write(runId, ledgerStreamName(runId), "{not json}\n");
  return { spoil, service, store, artifacts, clock, open, read, readOfOlderRelease, recordOf, names, hold, pass };
}

describe("the name of a stored result", () => {
  test("goes on over the runs of a conversation, and is recorded with the rows the model was shown", async () => {
    const h = harness();
    const first = await h.open();
    expect(await h.read(first, "corr_a")).toBe("r1");
    expect(await h.read(first, "corr_b")).toBe("r2");
    // A question that read nothing takes no number and does not break the row of them.
    const silent = await h.open([first]);
    const third = await h.open([first, silent]);
    expect(await h.read(third, "corr_c")).toBe("r3");

    const stored = (await h.store.read(third))?.record.events.at(-1);
    expect(stored).toMatchObject({ kind: "tool-completed", resultId: "r3", rowsShown: 1 });
    // A conversation of its own starts at one.
    expect(await h.read(await h.open(), "corr_d")).toBe("r1");
  });

  test("a step that was refused leaves its name to the next", async () => {
    const h = harness();
    const run = await h.open();
    const names: string[] = [];
    await h.service.runStep(run, { stepId: "s1", tool: "run_read_query" }, async (name) => {
      names.push(name);
      return { kind: "refused", refusal: { class: "policy-denied", reasonCode: "INPUT_VALIDATION_FAILED" } };
    });
    names.push(await h.read(run, "corr_a"));
    expect(names).toEqual(["r1", "r1"]);
  });

  test("a ledger that recorded none is counted in the order of its events, and a newer step goes on from there", async () => {
    const h = harness();
    const first = await h.open();
    await h.readOfOlderRelease(first, "corr_a");
    await h.readOfOlderRelease(first, "corr_b");
    const second = await h.open([first]);
    await h.readOfOlderRelease(second, "corr_c");
    expect(await h.read(second, "corr_d")).toBe("r4");

    expect(await h.names(first)).toEqual(["r1", "r2"]);
    expect(await h.names(second)).toEqual(["r3", "r4"]);
    expect((await h.service.resume(second)).record.events).toEqual((await h.recordOf(second)).events);
  });

  test("a name no release writes is an error, not a number", () => {
    const event = {
      kind: "tool-completed",
      resultId: "corr_x",
      artifact: { correlationId: "corr_x" },
    } as AgentRunEvent;
    expect(() => numberedEvents([event], 0)).toThrow('"corr_x" is not the name of a result');
    expect(() => lastResultNumber([event])).toThrow('"corr_x" is not the name of a result');
  });

  test("the arguments of a tool are read back to the ledger's key, wherever a result is named in them", () => {
    const events = [{ kind: "tool-completed", resultId: "r1", artifact: { correlationId: "corr_a" } } as AgentRunEvent];
    const evidence = [
      { source: "artifact", correlationId: " r1 " },
      { source: "artifact", correlationId: "r2" },
    ];
    expect(
      withCorrelationIds(events, { artifact: "r1", claims: [{ claim: "r1", evidence }], limit: 3, none: null }),
    ).toEqual({
      artifact: "corr_a",
      claims: [
        {
          claim: "r1",
          evidence: [
            { source: "artifact", correlationId: "corr_a" },
            { source: "artifact", correlationId: "r2" },
          ],
        },
      ],
      limit: 3,
      none: null,
    });
    expect(withCorrelationIds(events, "r1")).toBe("r1");
    expect(resultNameOf(events, "corr_a")).toBe("r1");
    // An id the ledger does not hold is said as it is.
    expect(resultNameOf(events, "corr_z")).toBe("corr_z");
  });
});

describe("finding a result of a conversation", () => {
  test("finds one of this run and one of a run before it, by name or by id, with the statement that read it", async () => {
    const h = harness();
    const first = await h.open();
    await h.read(first, "corr_a", "SELECT 1");
    const second = await h.open([first]);
    await h.read(second, "corr_b");
    const record = await h.recordOf(second);

    expect(await h.service.findResult(record, "r1")).toMatchObject({
      runId: first,
      resultId: "r1",
      tool: "run_read_query",
      statement: "SELECT 1",
      artifact: { correlationId: "corr_a" },
    });
    const own = await h.service.findResult(record, "corr_b");
    expect(own).toMatchObject({ runId: second, resultId: "r2" });
    expect(own).not.toHaveProperty("statement");
    expect(await h.service.findResult(record, "r3")).toBeNull();
  });

  test("a step whose invocation is not in the ledger is named by its operation", async () => {
    const h = harness();
    const run = await h.open();
    await h.readOfOlderRelease(run, "corr_a");
    expect(await h.service.findResult(await h.recordOf(run), "r1")).toMatchObject({ tool: "sql.query.read" });
  });

  test("does not find a result of another conversation, another person or another connection, although its rows are held", async () => {
    const h = harness();
    const foreign = [await h.open([], OTHER), await h.open([], ACTOR, "conn_2"), await h.open()];
    for (const [index, runId] of foreign.entries()) await h.read(runId, `corr_${index}`);
    // The first two are even named by the header, which the route would never write.
    for (const header of [[foreign[0] as string], [foreign[1] as string], []]) {
      const mine = await h.recordOf(await h.open(header));
      for (const index of [0, 1, 2]) {
        expect(h.artifacts.get(`corr_${index}`, h.clock())).toBeDefined();
        expect(await h.service.findResult(mine, `corr_${index}`)).toBeNull();
      }
      expect(await h.service.findResult(mine, "r1")).toBeNull();
    }
  });
});

describe("the runs a run continues", () => {
  const ended = async (h: ReturnType<typeof harness>, ...given: Parameters<ReturnType<typeof harness>["open"]>) => {
    const runId = await h.open(...given);
    await h.read(runId, `corr_${runId}`, "SELECT 1");
    await h.service.finish(runId, "succeeded");
    return runId;
  };
  const earlier = async (h: ReturnType<typeof harness>, runId: string) =>
    (await h.service.earlierRuns(await h.recordOf(runId))).map((run) => run.runId);

  test("are its ended ones, oldest first, also those its own header no longer names", async () => {
    const h = harness();
    const runs: string[] = [];
    for (let at = 0; at < 5; at += 1) {
      // Each header names the two runs before it, as one names the last twenty.
      // oxlint-disable-next-line no-await-in-loop -- each run continues the ones before it.
      runs.push(await ended(h, runs.slice(-2)));
    }
    const live = await h.open(runs.slice(-2));
    expect(await earlier(h, live)).toEqual(runs);
    // A run that has not ended is no earlier question, and the ones before it still are.
    expect(await earlier(h, await h.open([...runs.slice(-2), live]))).toEqual(runs);
    expect(await earlier(h, runs[0] as string)).toEqual([]);
  });

  test("carry the name of every result, also where a release wrote none, and no schema capture", async () => {
    const h = harness();
    const first = await h.open();
    await h.service.recordEvent(first, {
      kind: "context-captured",
      fingerprint: "ctx_1",
      tableCount: 0,
      snapshot: { connectionId: "conn_1", capturedAtMs: 1, fingerprint: "ctx_1", kinds: [], objects: [] },
    });
    await h.readOfOlderRelease(first, "corr_a");
    await h.readOfOlderRelease(first, "corr_b");
    await h.service.finish(first, "succeeded");
    const second = await h.open([first]);
    await h.readOfOlderRelease(second, "corr_c");
    await h.service.finish(second, "succeeded");

    const runs = await h.service.earlierRuns(await h.recordOf(await h.open([first, second])));
    expect(runs.map(({ events }) => events.flatMap((event) => ("resultId" in event ? [event.resultId] : [])))).toEqual([
      ["r1", "r2"],
      ["r3"],
    ]);
    expect(runs[0]?.events.map(({ kind }) => kind)).not.toContain("context-captured");
  });

  test("leave out a run of another person, connection or database, and say nothing of it", async () => {
    const h = harness();
    const mine = await ended(h, [], ACTOR, "conn_1", "db_1");
    const foreign = [
      await ended(h, [mine], OTHER, "conn_1", "db_1"),
      await ended(h, [mine], ACTOR, "conn_2", "db_1"),
      await ended(h, [mine], ACTOR, "conn_1", "db_2"),
      "arun_missing",
    ];
    for (const runId of foreign) {
      // oxlint-disable-next-line no-await-in-loop -- one ledger backend, one case after the other.
      const next = await h.open([mine, runId], ACTOR, "conn_1", "db_1");
      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(await earlier(h, next)).toEqual([mine]);
    }
  });

  test("go on before a ledger that cannot be read, and a later question can still read", async () => {
    const h = harness();
    const first = await ended(h);
    const second = await h.open([first]);
    await h.read(second, "corr_b");
    const third = await h.open([first, second]);
    await h.spoil(second);

    expect(await earlier(h, third)).toEqual([first]);
    expect(await h.service.findResult(await h.recordOf(third), "r1")).toMatchObject({ runId: first });
    expect(await h.service.findResult(await h.recordOf(third), "r2")).toBeNull();
    expect(await h.read(third, "corr_c")).toBe("r2");
  });

  test("a store that cannot be reached is an error and not a shorter conversation", async () => {
    const h = harness();
    const first = await ended(h);
    const record = await h.recordOf(await h.open([first]));
    h.store.read = () => Promise.reject(new Error("the disk is gone"));
    await expect(h.service.earlierRuns(record)).rejects.toThrow("the disk is gone");
  });
});

describe("the rows after their run ended", () => {
  test("stay for an hour from the end, and what no step recorded goes with the run", async () => {
    const h = harness();
    const run = await h.open();
    await h.read(run, "corr_a");
    h.hold(run, "corr_catalog");
    h.pass(HOUR / 2);

    await h.service.finish(run, "succeeded");

    expect(h.artifacts.get("corr_catalog", h.clock())).toBeUndefined();
    h.pass(HOUR - 1);
    expect(h.artifacts.get("corr_a", h.clock())?.value.rows).toEqual([{ id: "corr_a" }]);
    h.pass(1);
    expect(h.artifacts.get("corr_a", h.clock())).toBeUndefined();
  });
});

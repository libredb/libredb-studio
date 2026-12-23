import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { DEPARTMENTS, type EvalEngine, type EvalRun, openEvalRun } from "../isolated/fixtures/agent-eval-harness";
import { answersProse, callsTool, reportOnAll } from "../isolated/fixtures/agent-scripted-model";
import { admitEvalPackageEngine, forgetEvalPackageEngine } from "../isolated/fixtures/agent-eval-package";

/**
 * A question asked with a permission (#3890), driven end to end on both reference engines: `read-data` takes in one run
 * what took a workflow each, and `suggest-only` answers in words where the question needs no query.
 */

const runs: EvalRun[] = [];
let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitEvalPackageEngine();
});
afterAll(async () => {
  await forgetEvalPackageEngine();
  forgetHostCore();
});

beforeEach(() => {
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
  forgetHeldSnapshots();
});
afterEach(async () => {
  consoleSpy.mockRestore();
  await Promise.all(runs.splice(0).map((run) => run.dispose()));
});

async function open(engine: EvalEngine, options: Parameters<typeof openEvalRun>[0]): Promise<EvalRun> {
  const run = await openEvalRun({ engine, ...options });
  runs.push(run);
  return run;
}

/** One row of aggregates, as a profile of the sample table answers, and a row of its own for every other statement. */
const answer = async (sql: string) => {
  const row = sql.includes("count(") ? { row_count: 1000, present_0: 1000, present_1: 400 } : { x: 1 };
  return { rows: [row], fields: Object.keys(row), rowCount: 1, executionTime: 2 };
};

describe("read-data", () => {
  for (const engine of ["postgres", "package"] as const) {
    test(`${engine}: one run reads rows, profiles a table and reads what the engine reports of itself`, async () => {
      const run = await open(engine, { permission: "read-data", answer });
      const drive = await run.drive([
        callsTool("run_read_query", { sql: "SELECT 1 AS x", rationale: "look" }, "call_read"),
        callsTool("profile_table", { table: "engineering" }, "call_profile"),
        callsTool("inspect_operations", { kind: "storage" }, "call_storage"),
        reportOnAll("The table is complete and small."),
      ]);

      expect(drive.events.filter((event) => event.kind === "tool-refused")).toEqual([]);
      expect(drive.events.flatMap((event) => (event.kind === "tool-invoked" ? [event.tool] : []))).toEqual([
        "run_read_query",
        "profile_table",
        "inspect_operations",
      ]);
      expect(drive.kinds.filter((kind) => kind === "tool-completed")).toHaveLength(3);
      expect(drive.kinds).toContain("table-profiled");
      expect(drive.verdict).toEqual({ outcome: "answered", verifier: "agent-investigation.1", unmet: [] });
    });
  }
});

describe("suggest-only", () => {
  test('"What is in this database?" is answered in words, without a query and without being asked for one', async () => {
    const run = await open("postgres", {
      mode: "planning",
      permission: "suggest-only",
      objective: "What is in this database?",
    });
    const drive = await run.drive([answersProse("It holds one table for each department.")]);

    expect(drive.modelStatements).toEqual([]);
    expect(drive.kinds).not.toContain("guidance-issued");
    expect(drive.verdict).toEqual({ outcome: "answered", verifier: "agent-planning.2", unmet: [] });
    const sent = drive.transcripts[0] ?? "";
    for (const table of DEPARTMENTS) expect(sent).toContain(table);
    // The rules ask for a statement only where the question needs one, and for no marker a person would have to read.
    expect(sent).toContain("If the question needs no statement, answer it in words");
    expect(sent).not.toContain("NO STATEMENT:");
    expect(sent).not.toContain("Produce ONE runnable statement");
  });

  test("a statement it writes is recorded as its suggestion and never sent", async () => {
    const run = await open("postgres", { mode: "planning", permission: "suggest-only" });
    const drive = await run.drive([
      answersProse("```postgres\nSELECT count(*) FROM engineering\n```\nIt counts them."),
    ]);

    expect(drive.kinds).toContain("plan-statement-drafted");
    expect(drive.modelStatements).toEqual([]);
    expect(drive.verdict.outcome).toBe("answered");
  });

  test("where the schema could not be read it says so and invents nothing", async () => {
    const run = await open("libredb", { mode: "planning", permission: "suggest-only" });
    const drive = await run.drive([answersProse("I was not given the schema. Which table holds the orders?")]);

    const sent = drive.transcripts[0] ?? "";
    expect(sent).toContain("No schema inventory is available to this run");
    expect(sent).not.toContain("NO STATEMENT:");
    expect(drive.verdict).toEqual({ outcome: "answered", verifier: "agent-planning.2", unmet: [] });
  });
});

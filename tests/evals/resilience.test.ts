import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { QueryError } from "@/lib/db/errors";
import {
  type EvalRun,
  forgetEvalPostgres,
  serveEvalPostgres,
  openEvalRun,
} from "../isolated/fixtures/agent-eval-harness";
import {
  type Turn,
  answersProse,
  callsTool,
  modelOver,
  reportOn,
  scriptedModel,
} from "../isolated/fixtures/agent-scripted-model";
import { chatToolCallStream } from "../isolated/fixtures/agent-transport";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);
// A run on PostgreSQL reads the record and agent functions of its committed provider package.
beforeAll(serveEvalPostgres);
afterAll(forgetEvalPostgres);

/**
 * A drive that dies, a statement that is repaired, and a stop that is observed
 * (#330 T1).
 *
 * These properties are pinned in depth by `tests/isolated/agent-investigation.test.ts`,
 * which is where they belong: they are properties of the run loop. What they are
 * doing HERE is different and narrower — a scenario suite that could not express a
 * crash, a repair or a cancellation would be a harness that only measures the happy
 * path, and every real run this milestone has to grade will contain at least one of
 * the three. Each is therefore asserted once, as a ledger, in the idiom the template
 * scenarios of T3 will be written in.
 */

const runs: EvalRun[] = [];
let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;

beforeEach(() => {
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  consoleSpy.mockRestore();
  await Promise.all(runs.splice(0).map((run) => run.dispose()));
});

async function open(options: Parameters<typeof openEvalRun>[0] = {}): Promise<EvalRun> {
  const run = await openEvalRun(options);
  runs.push(run);
  return run;
}

const FIRST = "SELECT department, count(*) FROM employees GROUP BY department";
const SECOND = "SELECT department, count(*) FROM staff GROUP BY department";

describe("a drive that dies mid-run leaves a run another process can finish", () => {
  test("the resumed drive reads the statement again, once, because its rows died with the process", async () => {
    const run = await open();

    // The script runs out after one turn, which IS the process death: the driving
    // process stops answering, exactly as it would if it had been killed.
    await expect(run.drive([callsTool("run_read_query", { sql: FIRST, rationale: "count" })])).rejects.toThrow(
      /died before turn/,
    );

    const afterCrash = (await run.events()).map((event) => event.kind);
    expect(afterCrash).toEqual([
      "run-started",
      "driver-resolved",
      "context-captured",
      "statement-drafted",
      "tool-invoked",
      "tool-completed",
    ]);

    // A genuinely second set of in-memory objects over the same directory: nothing
    // is carried across but the ledger.
    const resumed = await run.drive([
      callsTool("run_read_query", { sql: FIRST, rationale: "count again" }),
      reportOn(),
    ]);

    expect(resumed.status).toBe("succeeded");
    expect(resumed.verdict.outcome).toBe("answered");
    // The rows of the settled step were in the memory of the process that died, so the statement is sent once more, as
    // a new step with a name of its own (#3886). Nothing else is: the catalog is in the ledger.
    expect(resumed.statements).toEqual([FIRST]);
    const completed = resumed.events.flatMap((event) => (event.kind === "tool-completed" ? [event] : []));
    expect(completed.map((event) => event.resultId)).toEqual(["r1", "r2"]);
    expect(new Set(completed.map((event) => event.stepId)).size).toBe(2);
  });

  test("each stretch of a resumed run records what drove IT, not what drove the first", async () => {
    const run = await open();

    await expect(run.drive([callsTool("run_read_query", { sql: FIRST, rationale: "count" })])).rejects.toThrow(
      /died before turn/,
    );

    // The resume names a DIFFERENT model, which is the case the entry exists for: an
    // operator changed the configuration between the crash and the restart, and a run
    // recorded once at its start would attribute the whole of it to the model it opened
    // on. Driven through `driveModel` rather than `drive` because the model id is what
    // is under test here and only that entry point lets a drive choose one.
    const resumed = await run.driveModel(
      await modelOver(scriptedModel(reportOn()).fetch, "https://api.openai.com/v1", "gpt-4o-nano"),
    );
    expect(resumed.status).toBe("succeeded");

    const drivers = (await run.events()).filter((event) => event.kind === "driver-resolved");
    // Two, in the order they drove, naming what each ran on. One entry — the shape a
    // once-per-run regression would leave — cannot satisfy this, and neither can two
    // that both name the opening model.
    expect(drivers.map((event) => event.modelId)).toEqual(["gpt-4o-mini", "gpt-4o-nano"]);
  });

  test("a resumed run is told what it established, without being handed the rows again", async () => {
    const run = await open();

    await expect(run.drive([callsTool("run_read_query", { sql: FIRST, rationale: "count" })])).rejects.toThrow();
    const resumed = await run.drive([reportOn()]);

    const firstTurn = resumed.transcripts[0] ?? "";
    expect(firstTurn).toContain("This run was interrupted and has been resumed");
    expect(firstTurn).toContain("Its rows are no longer held. Its statement can be run again.");
    expect(firstTurn).toMatch(/\\nr1: 1 row, \d+ columns?\. It came from run_read_query: /);
    expect(firstTurn).toContain(`${FIRST} (count).`);
  });
});

describe("a failed statement is told what the table actually holds", () => {
  /*
    The largest refusal in the system, answered. Of 368 `database-error` refusals on record, some
    eighty are one shape — a column that is not there:

        no such column: salary.dept_no
        no such column: employee.dept_no
        no such column: d.dept_name

    The engine says which name failed. It never says which names would have worked, and this
    process is holding exactly that: the inventory captured for this connection at the top of the
    run. Naming it is the same move that was worth nineteen cells at the tool layer today, on the
    busiest path there is.

    Driven rather than unit-tested, because what matters is that the drive hands its own capture
    on with the call that sends the statement.
  */
  test("the columns that exist are named, from the run's own captured inventory", async () => {
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: engineering.dept_no");
      },
    });
    // Three turns: the read that fails, the report the run makes anyway, and one more for the
    // drive to conclude on. A refused statement opens a repair turn, so the arc is longer than
    // the two calls the scenario is about.
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT dept_no FROM engineering", rationale: "count" }),
      // Prose rather than a report: the read failed, so this run holds no artifact to cite and
      // `reportOn` has nothing to build a citation from. What the test is about is the sentence
      // the refusal sent back, which is already in the transcript by then.
      answersProse("I could not read that."),
      answersProse("done"),
    );

    // A model whose ledger earned the advice; every other model gets the engine's words alone.
    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    // The fixture's tables carry `id` and `name`, and neither came from the error text: the
    // qualifier was pulled out of it and used only to find the table in our own snapshot.
    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("has no dept_no");
    expect(told).toContain("id");
    expect(told).toContain("name");
  });

  test("a plan of a statement with a missing column is told the same", async () => {
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: engineering.dept_no");
      },
    });
    const scripted = scriptedModel(
      callsTool("inspect_plan", { sql: "SELECT dept_no FROM engineering" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    expect(scripted.turns.at(-1)?.transcript ?? "").toContain("has no dept_no");
  });

  test("and a column named with no table at all is answered by naming where it lives", async () => {
    /*
      The same remedy, and the shape it could not reach. `columnsThatExist` requires the engine to
      have QUALIFIED the column - `no such column: salary.dept_no` - because the qualifier is what
      finds the table in our snapshot. A model that writes a bare column name gets nothing:

          SELECT dept_name, SUM(amount) FROM salary JOIN employee ...
          -> no such column: dept_name          (no qualifier, no remedy)
          SELECT dept_no,   SUM(amount) FROM salary JOIN employee ...
          -> no such column: dept_no            (same wall)
          -> gives up, presents the table profile instead
          -> ANSWER_NOT_A_DATA_READ

      Measured 2026-09-23 on `granite4:3b`: 121 refusals of that last step in one sweep, and the
      cell - data-analysis, 0/5 - is the only one between that model and 30/30. The run was never
      short of ability; it was never told that `dept_name` lives in another table.

      Unqualified, there is no table to list columns for, so what is named is where the column IS.
      The inventory already in hand answers that, and it is the half of the sentence that moves a
      model: a join it can write, rather than a fact about a table it did not ask about.
    */
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: name");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT name FROM orders", rationale: "count" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("name is in");
  });

  test("and an alias the inventory cannot resolve still gets told where the column lives", async () => {
    /*
      The step after the one above, measured on the same model in the same cell.

      Told where a bare `dept_name` lived, `granite4:3b` rewrote its statement with the right join
      and met `no such column: e.dept_no` - qualified, but by an ALIAS. That branch returned
      nothing, on the reasoning that resolving `e` to `employee` needs the FROM clause and
      inventing a mapping is worse than silence. The run then sent the identical statement three
      more times, because the refusal carried nothing to act on.

      Listing a table's columns does need the table. Saying where the column LIVES does not, and
      that is the half that moves a model - it is the join, not a fact about a table it did not
      name.
    */
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: e.name");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT e.name FROM engineering e", rationale: "count" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("name is in");
    // The transcript is JSON, so the quotes around the alias arrive escaped; the sentence is what
    // matters, not how the transport spelled it.
    expect(told).toContain("is not one of them");
  });

  test("but an alias over a column no table holds is answered with the engine's words alone", async () => {
    // Nothing in the inventory names it, so there is no table to point the join at, and a
    // sentence saying so would lead nowhere: the inventory is already in the prompt.
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: e.salary_band");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT e.salary_band FROM engineering e", rationale: "count" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("no such column: e.salary_band");
    expect(told).not.toContain("salary_band is in");
    expect(told).not.toContain("is not one of them");
  });

  test("and the ledger records that answering it is what made the attempt free", async () => {
    /*
      The other half of the same decision, and the half a reader of the ledger could not see.

      Whether the inventory is in hand decides what a `no such column` COSTS: answered from our own
      snapshot it consumes none of the three attempts, unanswered it consumes one. The gauge on
      screen reads `used / 3` either way, so the entry says which happened.

      Driven rather than unit-tested for the same reason as its neighbours: only a drive hands its
      own capture on with the call.
    */
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: engineering.dept_no");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT dept_no FROM engineering", rationale: "count" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    const drive = await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    const refusals = drive.events.filter((event) => event.kind === "tool-refused");
    expect(refusals).toHaveLength(1);
    const refusal = refusals[0].refusal;
    if (refusal.class !== "database-error") throw new Error(`expected database-error, got ${refusal.class}`);
    // The inventory was in hand, the columns went back, and the flag says the attempt was free.
    expect(refusal.answered).toBe(true);
  });

  test("and where that column actually lives, when the inventory has it elsewhere", async () => {
    /*
      Naming what a table holds does not answer a model looking for a join key. Measured:
      One evaluated model asked for `department.emp_no` twice in one run, having been told after the first
      that department holds dept_no and dept_name. It was not confused about department — it was
      looking for where emp_no lives, and that is in the inventory too.

      The fixture's tables all carry `name`, so a column missing from one is present in the
      others, which is the shape this asserts.
    */
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: engineering.name_x");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT name_x FROM engineering", rationale: "count" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("has no name_x");
    // No other table holds it either, so nothing is claimed about where it lives.
    expect(told).not.toContain("join through");
  });

  test("the tables that do hold it are named, so a join key can be found", async () => {
    // Every fixture table carries `name`, so a run told that one lacks it should be pointed at
    // the others. This is the arm that model needed and did not get: it asked twice for a column
    // that exists, in a different table, and was twice told only what the first one holds.
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: engineering.name");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT name FROM engineering", rationale: "count" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("join through");
    expect(told).toContain("sales");
  });

  test("an alias in front of the table does not hide it", async () => {
    /*
      Measured, and it is why this case exists. Across a whole sweep of the three models that
      carry the advice, exactly ONE database error could have been answered by it — and it read
      `no such column: e.dept_emp.dept_no`: alias, table, column. The first version of the reader
      took the first two segments, looked up "e", found nothing, and said nothing.

      The last two are the table and the column. The alias in front is the statement's, not the
      schema's.
    */
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: e.engineering.dept_no");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT e.dept_no FROM engineering e", rationale: "count" }),
      answersProse("I could not read that."),
      answersProse("done"),
    );

    await run.driveModel(await modelOver(scripted.fetch, "https://api.openai.com/v1", "granite4.1:8b"));

    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("has no dept_no");
    expect(told).toContain("name");
  });

  test("a model carrying no settings at all is told the same thing", async () => {
    /*
      This used to assert the opposite, under the rule every behaviour added that day obeyed: off
      by default, on where a ledger earned it. That rule is right for a WORKED EXAMPLE — a whole
      tool call built from the run's own events, long enough to crowd a small model's turn, which
      is why the three of those stay behind `refusalExamples`. It was wrong here, and the entry
      that proved it was `lfm2:24b` on data-analysis.

      Five runs, 0/5, and every one is the same three steps: draft
      `... JOIN department ON employee.dept_no = department.dept_no`, be told `no such column:
      employee.dept_no` and nothing else, call `inspect_schema` twice, then draft the SAME
      statement again. It is not a model ignoring advice. It is a model that was never given any,
      going back to the schema and failing to spot the one column it was wrong about.

      What this sentence carries is a FACT about the operator's own database — which columns that
      table has, and which table holds the one that was asked for — and it is one line. Withholding
      it made the product worse for fourteen of sixteen shipped models and for every model nobody
      has measured yet, which is most of them. So it goes to all of them, and the lever above keeps
      gating only the thing the lever was measured on.
    */
    const run = await open({
      answer: async () => {
        throw new QueryError("no such column: engineering.dept_no");
      },
    });
    const scripted = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT dept_no FROM engineering", rationale: "count" }),
      // Prose rather than a report: the read failed, so this run holds no artifact to cite and
      // `reportOn` has nothing to build a citation from. What the test is about is the sentence
      // the refusal sent back, which is already in the transcript by then.
      answersProse("I could not read that."),
      answersProse("done"),
    );

    // No model id, so no profile and no `refusalExamples` — the case that used to get nothing.
    await run.driveModel(await modelOver(scripted.fetch));

    const told = scripted.turns.at(-1)?.transcript ?? "";
    expect(told).toContain("no such column");
    expect(told).toContain("has no dept_no");
  });
});

describe("a statement that fails at the database is repaired, not repeated", () => {
  test("the failure and its replacement both reach the ledger, and the run still answers", async () => {
    const run = await open({
      answer: async (sql) => {
        if (sql === FIRST) throw new QueryError('relation "employees" does not exist');
        return { rows: [{ department: "engineering" }], fields: ["department"], rowCount: 1, executionTime: 5 };
      },
    });

    const drive = await run.drive([
      callsTool("run_read_query", { sql: FIRST, rationale: "count" }),
      callsTool("run_read_query", { sql: SECOND, rationale: "the table is called staff" }, "call_2"),
      reportOn("Engineering is the largest department."),
    ]);

    expect(drive.kinds).toEqual([
      "run-started",
      "driver-resolved",
      "context-captured",
      "statement-drafted",
      "tool-invoked",
      "tool-refused",
      "statement-drafted",
      "tool-invoked",
      "tool-completed",
      "report-composed",
      "run-finished",
    ]);
    expect(drive.verdict.outcome).toBe("answered");
  });

  test("the engine's own words reach the model fenced as untrusted content", async () => {
    const run = await open({
      answer: async (sql) => {
        if (sql === FIRST) throw new QueryError('relation "employees" does not exist');
        return { rows: [{ department: "engineering" }], fields: ["department"], rowCount: 1, executionTime: 5 };
      },
    });

    const drive = await run.drive([
      callsTool("run_read_query", { sql: FIRST, rationale: "count" }),
      callsTool("run_read_query", { sql: SECOND, rationale: "the table is called staff" }, "call_2"),
      reportOn(),
    ]);

    // Second turn: what the model was told about the failure.
    expect(drive.transcripts[1]).toContain("BEGIN UNTRUSTED DATABASE CONTENT");
  });
});

describe("a cancellation is observed and ends the run", () => {
  test("a stop recorded while the model was thinking ends the run before its statement runs", async () => {
    const run = await open();

    const stopsThenAsks = async (_turn: Turn): Promise<Response> => {
      await run.requestCancellation();
      return chatToolCallStream("run_read_query", JSON.stringify({ sql: FIRST, rationale: "count" }), "call_1");
    };

    const drive = await run.drive([stopsThenAsks]);

    expect(drive.status).toBe("cancelled");
    expect(drive.stopReason).toBe("cancelled");
    // The statement was never sent: only the drive's own catalog reads are here.
    expect(drive.modelStatements).toEqual([]);
    // A user's stop is not reported as a model that would not answer.
    expect(drive.verdict.unmet).toEqual(["cancelled"]);
  });
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import {
  type EvalRun,
  forgetEvalPostgres,
  serveEvalPostgres,
  openEvalRun,
} from "../isolated/fixtures/agent-eval-harness";
import { sentQuestion } from "../helpers/agent-question";
import { callsTool, reportOn } from "../isolated/fixtures/agent-scripted-model";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);
// A run on PostgreSQL reads the record and agent functions of its committed provider package.
beforeAll(serveEvalPostgres);
afterAll(forgetEvalPostgres);

/**
 * The mechanism: a run continuing a conversation is handed the questions before it as what happened, before it does
 * anything (#3888).
 *
 * The defect this closes was measured live on 2026-08-15: "and how many of those employees are there in each group?"
 * was answered about DEPARTMENTS, because a run carried no referent for "those groups". The note that closed it then
 * still held no statement, so a model counted from memory.
 *
 * What a SCRIPTED model establishes here is that the exchanges reach the request. That a model RESOLVES a referent
 * against them it cannot show: the script writes the SQL it then asserts came back. That half belongs to a live
 * measurement (`tests/evals/real-model.ts`).
 */

const runs: EvalRun[] = [];

beforeEach(() => {
  forgetHeldSnapshots();
});

afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.dispose()));
  forgetHeldSnapshots();
});

async function open(options: Parameters<typeof openEvalRun>[0] = {}): Promise<EvalRun> {
  const run = await openEvalRun({ engine: "postgres", ...options });
  runs.push(run);
  return run;
}

interface SentMessage {
  readonly role: string;
  readonly content: unknown;
  readonly tool_calls?: readonly { readonly function: { readonly name: string; readonly arguments: string } }[];
}

/** The first request's messages from the one that asks `question` to its end. */
function sentFrom(transcripts: readonly string[], question: string): readonly SentMessage[] {
  const messages = JSON.parse(transcripts[0] ?? "[]") as SentMessage[];
  // An earlier question is sent as it was asked, and the one that is asked now with the day behind it.
  const at = messages.findIndex(
    ({ role, content }) =>
      role === "user" &&
      (content === question || (typeof content === "string" && sentQuestion(question).test(content))),
  );
  return at < 0 ? [] : messages.slice(at);
}
const statementOf = (message: SentMessage | undefined): unknown =>
  JSON.parse(message?.tool_calls?.[0]?.function.arguments ?? "{}").sql;

/** A report that cites this run's own result by its name, because the request also names those of earlier questions. */
const reportCiting = (result: string, claim: string) =>
  callsTool(
    "compose_report",
    { claims: [{ claim, evidence: [{ source: "artifact", correlationId: result }] }] },
    "call_report",
  );

const FIRST_OBJECTIVE = "compare the average salary of employees hired before 1990 with those hired after";

const SALARY_SQL = "SELECT hire_year < 1990 AS before_1990, avg(salary) AS avg_salary FROM employees GROUP BY 1";

const GROUP_COUNT_SQL = "SELECT hire_year < 1990 AS before_1990, count(*) AS headcount FROM employees GROUP BY 1";

describe("a run is told about the conversation it continues", () => {
  test("the second run is handed the first question, its statement and its answer, before it does anything", async () => {
    const first = await open({ objective: FIRST_OBJECTIVE });
    const firstDrive = await first.drive([
      callsTool("run_read_query", { sql: SALARY_SQL, rationale: "one read answers the comparison" }),
      reportOn("Before 1990 averaged 41k; after 1990 averaged 38k."),
    ]);
    expect(firstDrive.verdict.outcome).toBe("answered");

    const second = await open({
      objective: "and how many of those employees are there in each group?",
      continues: first,
    });
    const secondDrive = await second.drive([
      callsTool("run_read_query", { sql: GROUP_COUNT_SQL, rationale: "the groups are the two hire cohorts" }),
      reportCiting("r2", "The before-1990 group has 12 employees; the after group has 29."),
    ]);

    const sent = sentFrom(secondDrive.transcripts, FIRST_OBJECTIVE);
    expect(sent.slice(0, 4).map(({ role }) => role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(statementOf(sent[1])).toBe(SALARY_SQL);
    expect(String(sent[2]?.content)).toContain("r1: 1 row, columns department, headcount.");
    expect(sent[3]?.content).toBe("Before 1990 averaged 41k; after 1990 averaged 38k.");
    expect(sent.at(-1)).toEqual({
      role: "user",
      content: expect.stringMatching(sentQuestion("and how many of those employees are there in each group?")),
    });

    // The scripted model echoes the SQL it was handed, so these two assert the
    // pipeline ran to a cited answer — not that the model resolved the referent.
    expect(secondDrive.modelStatements).toEqual([GROUP_COUNT_SQL]);
    expect(secondDrive.verdict.outcome).toBe("answered");
  });

  test("a third run is handed both questions before it with their answers, which a middle step cannot pass on", async () => {
    const first = await open({ objective: "count my employees by department" });
    const COUNT_SQL = "SELECT department, count(*) FROM employees GROUP BY 1";
    await first.drive([
      callsTool("run_read_query", { sql: COUNT_SQL, rationale: "one read" }),
      reportOn("There are nine departments."),
    ]);

    const second = await open({ objective: "chart those", continues: first });
    await second.drive([
      callsTool("run_read_query", { sql: COUNT_SQL, rationale: "re-read to chart" }),
      reportCiting("r2", "The nine departments are shown."),
    ]);

    const third = await open({ objective: "show the highest paid of those", continues: second });
    const drive = await third.drive([
      callsTool("run_read_query", {
        sql: "SELECT * FROM employees ORDER BY salary DESC LIMIT 1",
        rationale: "one read",
      }),
      reportCiting("r3", "The highest paid employee is named."),
    ]);

    const sent = sentFrom(drive.transcripts, "count my employees by department");
    expect(sent.filter(({ role }) => role === "assistant" || role === "user").map(({ content }) => content)).toEqual(
      expect.arrayContaining([
        "count my employees by department",
        "There are nine departments.",
        "chart those",
        "The nine departments are shown.",
      ]),
    );
    expect(String(sent[2]?.content)).toContain("r1: ");
    expect(String(sent[6]?.content)).toContain("r2: ");
    expect(sent.at(-1)?.content).toMatch(sentQuestion("show the highest paid of those"));
  });

  test("a run that starts a conversation is handed no earlier question", async () => {
    const question = "and how many of those employees are there in each group?";
    const run = await open({ objective: question });
    const drive = await run.drive([
      callsTool("run_read_query", { sql: GROUP_COUNT_SQL, rationale: "count per cohort" }),
      reportOn(),
    ]);

    // Non-vacuous: the drive DID run and DID send a request, so the absence below is
    // about the conversation rather than about nothing having happened.
    expect(drive.verdict.outcome).toBe("answered");
    expect(sentFrom(drive.transcripts, question)).toHaveLength(1);
    expect(drive.transcripts[0]).not.toContain("read_result shows its rows again");
  });
});

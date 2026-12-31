import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { type EvalRun, openEvalRun } from "../isolated/fixtures/agent-eval-harness";
import { admitEvalPackageEngine, forgetEvalPackageEngine } from "../isolated/fixtures/agent-eval-package";
import { answersProse, callsTool } from "../isolated/fixtures/agent-scripted-model";

/**
 * The values of columns in a question, driven end to end: they reach the model where the connection, the question and
 * the package say so, nothing keeps them, and a reading that fails costs the question nothing.
 */

const runs: EvalRun[] = [];
const quiet: ReturnType<typeof spyOn>[] = [];

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitEvalPackageEngine();
});
afterAll(async () => {
  await forgetEvalPackageEngine();
  forgetHostCore();
});
beforeEach(() => {
  forgetHeldSnapshots();
  for (const method of ["log", "info", "warn", "error"] as const) {
    quiet.push(spyOn(console, method).mockImplementation(() => {}));
  }
});
afterEach(async () => {
  for (const spy of quiet.splice(0)) spy.mockRestore();
  await Promise.all(runs.splice(0).map((run) => run.dispose()));
});

/** A value no other text of a run holds. */
const VALUE = "succeeded-7f3a";
const isValuesRead = (sql: string) => sql.includes("most_common_vals");

const listed = (columns: Readonly<Record<string, readonly string[]>>): QueryResult => {
  const rows = Object.entries(columns).map(([column_name, values]) => ({
    table_schema: "public",
    table_name: "engineering",
    column_name,
    listed: values,
  }));
  return {
    rows,
    fields: ["table_schema", "table_name", "column_name", "listed"],
    rowCount: rows.length,
    executionTime: 1,
  };
};

async function open(options: Parameters<typeof openEvalRun>[0] = {}, answer = listed({ name: [VALUE, "failed"] })) {
  const run = await openEvalRun({
    engine: "postgres",
    permission: "read-data",
    verifier: "agent-investigation.2",
    columnValues: { except: [] },
    connectionFields: { agentColumnValues: true },
    catalogAnswer: (sql) => (isValuesRead(sql) ? answer : null),
    ...options,
  });
  runs.push(run);
  return run;
}

const DESCRIBE = callsTool("describe_tables", { tables: ["engineering"] }, "call_describe");
const captured = (events: Awaited<ReturnType<EvalRun["events"]>>) =>
  events.flatMap((event) => (event.kind === "context-captured" ? [event] : []));

/** Everything the run left on the disk. */
const storedText = (run: EvalRun): string =>
  readdirSync(run.dataDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");

describe("the values of columns", () => {
  test("stand in the schema and in describe_tables, and nothing keeps them", async () => {
    const run = await open();
    const drive = await run.drive([DESCRIBE, answersProse("Done."), answersProse("Done.")]);
    expect(drive.transcripts[0]).toContain(`name text in ('failed', '${VALUE}')`);
    expect(drive.transcripts[0]).toContain("The values after a column's in come from the engine's statistics");
    // Once in the schema and once in the answer of the tool.
    expect(drive.transcripts[1].split(`'${VALUE}'`)).toHaveLength(3);

    const [event] = captured(drive.events);
    expect(event).toMatchObject({ columnValues: { columns: 1 }, charged: { statements: 4 } });
    expect(storedText(run)).toContain("context-captured");
    expect(storedText(run)).not.toContain(VALUE);
    expect(
      quiet
        .flatMap((spy) => spy.mock.calls)
        .map((call) => JSON.stringify(call))
        .join("\n"),
    ).not.toContain(VALUE);

    // The same schema without them has the same fingerprint.
    forgetHeldSnapshots();
    const without = await (await open({ connectionFields: {} })).drive([answersProse("Done."), answersProse("Done.")]);
    expect(captured(without.events)[0].fingerprint).toBe(event.fingerprint);
  });

  test("a drive that goes on in another process reads them again", async () => {
    const run = await open();
    await expect(run.drive([DESCRIBE])).rejects.toThrow(/died before turn/);
    forgetHeldSnapshots();
    const drive = await run.drive(Array(2).fill(answersProse("Done.")));
    expect(drive.statements.filter(isValuesRead)).toHaveLength(1);
    expect(drive.statements).toHaveLength(1);
    expect(drive.transcripts[0]).toContain(VALUE);
    expect(captured(drive.events)).toHaveLength(1);
    expect(storedText(run)).not.toContain("column-values-unread");
  });

  test("a drive that goes on and cannot read them again works without them and says so", async () => {
    let answer = listed({ name: [VALUE] });
    const run = await open({ catalogAnswer: (sql) => (isValuesRead(sql) ? answer : null) });
    await expect(run.drive([DESCRIBE])).rejects.toThrow(/died before turn/);
    forgetHeldSnapshots();
    answer = listed({ name: [] });
    const drive = await run.drive(Array(2).fill(answersProse("Done.")));
    expect(drive.status).toBe("succeeded");
    expect(drive.transcripts.join("\n")).not.toContain(VALUE);
    expect(storedText(run)).toContain('"kind":"column-values-unread","reason":"PACKAGE_ANSWER_REFUSED"');
  });

  test("a drive that goes on does not read them where the first one could not", async () => {
    let answer = listed({ name: [] });
    const run = await open({ catalogAnswer: (sql) => (isValuesRead(sql) ? answer : null) });
    await expect(run.drive([DESCRIBE])).rejects.toThrow(/died before turn/);
    forgetHeldSnapshots();
    answer = listed({ name: [VALUE] });
    const drive = await run.drive(Array(2).fill(answersProse("Done.")));
    expect(drive.statements).toEqual([]);
    expect(drive.transcripts.join("\n")).not.toContain(VALUE);
  });

  test.each<[string, Parameters<typeof openEvalRun>[0]]>([
    ["the setting is off", { connectionFields: { agentColumnValues: false } }],
    ["the question does not mention them", { columnValues: undefined }],
    ["the question only suggests queries", { permission: "suggest-only", mode: "planning" }],
    ["the question is about server activity", { permission: "server-activity", workflowType: "operations" }],
  ])("are neither read nor sent where %s", async (_, options) => {
    const drive = await (await open(options)).drive(Array(4).fill(answersProse("Done.")));
    expect(drive.kinds).toContain("context-captured");
    expect(drive.statements.filter(isValuesRead)).toEqual([]);
    expect(drive.transcripts.join("\n")).not.toContain(VALUE);
    expect(captured(drive.events)[0]).not.toHaveProperty("columnValues");
  });

  test("a masked column's are read and not sent", async () => {
    const answer = listed({ name: [VALUE], id: ["shown"] });
    const drive = await (
      await open({ columnValues: { except: ["NAME"] } }, answer)
    ).drive(Array(2).fill(answersProse("Done.")));
    expect(drive.transcripts[0]).toContain("in ('shown')");
    expect(drive.transcripts.join("\n")).not.toContain(VALUE);
    expect(captured(drive.events)[0]).toMatchObject({ columnValues: { columns: 1 } });
  });

  test("that cannot be read do not end the question", async () => {
    const run = await open({}, listed({ name: [] }));
    const drive = await run.drive(Array(2).fill(answersProse("Done.")));
    expect(drive.status).toBe("succeeded");
    expect(captured(drive.events)[0]).toMatchObject({ columnValues: { unread: "PACKAGE_ANSWER_REFUSED" } });
    expect(drive.transcripts[0]).toContain("engineering(");
    expect(drive.transcripts[0]).not.toContain("come from the engine's statistics");
  });
});

import "../../setup-dom";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ResultRows } from "@/components/agent/result-rows";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { AgentConversationServer, json } from "../../helpers/agent-conversation-server";
import { turnResult } from "../../helpers/agent-turn";
import { restoreGlobalFetch } from "../../helpers/mock-fetch";

const HELD = "GET /api/agent/runs/arun_1/artifacts/c1";
const AGAIN = "POST /api/agent/runs/arun_1/results/r1/read";
const result = turnResult();
const rowsOf = (...names: string[]) => ({ rows: names.map((name) => ({ name })), fields: ["name"], rowCount: 1 });
const served = { runId: "arun_1", correlationId: "c1", operationId: "sql.query.read", result: rowsOf("Acme") };

let server: AgentConversationServer;
let rows: ResultRows;
beforeEach(() => {
  server = new AgentConversationServer();
  rows = new ResultRows();
});
afterEach(restoreGlobalFetch);

describe("the rows of a result", () => {
  test("they are read once, also when two ask at the same time", async () => {
    server.instead.set(HELD, () => json(served));
    expect(rows.of(result)).toEqual({ state: "unasked" });
    const reading = [rows.read(result), rows.read(result)];
    expect(rows.of(result)).toEqual({ state: "reading" });
    await Promise.all(reading);
    await rows.read(result);
    expect(server.requests).toHaveLength(1);
    expect(rows.of(result)).toMatchObject({ state: "held", result: { fields: ["name"] }, readAgainAt: null });
  });

  test("the columns the server exempts from masking come with them", async () => {
    const maskingExemptColumns = { column: "key", reason: "the engine's own word" };
    server.instead.set(HELD, () => json({ ...served, maskingExemptColumns }));
    await rows.read(result);
    expect(rows.of(result)).toMatchObject({ maskingExemptColumns });
  });

  test("rows that are gone are read again by a press, with the time", async () => {
    server.instead.set(HELD, () => json({ error: "gone" }, 410));
    await rows.read(result);
    expect(rows.of(result)).toEqual({ state: "released" });
    expect(await rows.forPanel(result, "Who?")).toEqual({ refused: "The rows are no longer held." });
    const readAtMs = new Date(2026, 11, 23, 14, 2).getTime();
    server.instead.set(AGAIN, () => json({ ...served, correlationId: undefined, readAtMs, result: rowsOf("Birch") }));
    await rows.readAgain(result);
    expect(rows.of(result)).toMatchObject({
      state: "held",
      readAgainAt: "14:02",
      result: { rows: [{ name: "Birch" }] },
    });
    expect(await rows.forPanel(result, "Who?")).toMatchObject({
      shown: { provenance: 'Rows read again for "Who?". Read-only.' },
    });
  });

  test("a result without a number is not read again", async () => {
    await rows.readAgain({ ...result, resultId: null });
    expect(server.requests).toEqual([]);
  });

  test("a refusal is said in the server's words and can be repeated", async () => {
    server.instead.set(HELD, () => json({ error: "Too many requests.", code: ApiErrorCode.RATE_LIMITED }, 429));
    await rows.read(result);
    expect(rows.of(result)).toEqual({ state: "unreadable", sentence: "Too many requests." });
    expect(await rows.forPanel(result, "Who?")).toEqual({ refused: "Too many requests." });
    server.instead.set(HELD, () => json(served));
    await rows.read(result);
    expect(rows.of(result).state).toBe("held");
    server.instead.set(AGAIN, () => json({ error: "no such column", reason: "statement-failed" }, 400));
    await rows.readAgain(result);
    expect(rows.of(result)).toEqual({ state: "unreadable", sentence: "no such column" });
  });

  test("an answer of another shape is no rows", async () => {
    server.instead.set(HELD, () => json({ rows: 1 }));
    await rows.read(result);
    expect(rows.of(result)).toEqual({ state: "unreadable", sentence: null });
    expect(await rows.forPanel(result, "Who?")).toEqual({ refused: "The rows could not be read." });
  });

  test("the bottom panel gets the same rows with the question, and the chart the answer asked for", async () => {
    server.instead.set(HELD, () => json(served));
    expect(await rows.forPanel(result, "Who?")).toMatchObject({
      shown: { surface: "results", chartSpec: null, provenance: 'Rows from the agent\'s answer to "Who?". Read-only.' },
    });
    const chart = { chartType: "bar", x: "name", y: ["total"] } as never;
    expect(await rows.forPanel({ ...result, chart }, "Who?")).toMatchObject({
      shown: { surface: "charts", chartSpec: chart, explainPlan: null },
    });
    expect(server.requests).toHaveLength(1);
  });
});

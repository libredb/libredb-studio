/**
 * The driver of protocol 2 over HTTP, `scripts/agent-model-protocol.ts`, against a small server that answers Studio's
 * routes: what it asks and in which order, what it keeps, and that it goes on where it was interrupted.
 */
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { attachmentsOf } from "@/lib/agent/attachment-request";
import { main, tabOf } from "../../../scripts/agent-model-protocol";
import type { ProtocolKey } from "../../../scripts/agent-model-protocol-runs";
import keyFile from "../../fixtures/agent/model-protocol/key.json";

const key = keyFile as unknown as ProtocolKey;
const PASSWORD = randomUUID();

interface Asked {
  readonly objective: string;
  readonly connectionId: string;
  readonly permission: string;
  readonly conversationId?: string;
  readonly attachments?: readonly unknown[];
}

const rowsAsStudio = (rows: readonly (readonly unknown[])[]) => ({
  fields: rows[0].map((_, index) => `c${index}`),
  rows: rows.map((row) => Object.fromEntries(row.map((cell, index) => [`c${index}`, cell]))),
});

/** Answers the routes the driver uses, as a Studio whose model does everything right. */
class SmallStudio {
  readonly asked: Asked[] = [];
  readonly calls: string[] = [];
  readonly sent: Record<string, unknown>[] = [];
  window: unknown = { total: 32_768, basis: "served" };
  /** What a question's run ends with, where that is not an answer. */
  ending: Record<string, unknown> = { status: "succeeded" };
  endingOf: (task: string) => Record<string, unknown> = () => this.ending;
  /** Why Studio hands no earlier question over, where it does not. */
  declined: string | undefined;
  /** Whether a further question is opened in the conversation it names. */
  continues = true;
  /** Whether it hands a conversation over without its first question, and does not say so. */
  forgets = false;
  /** The questions of each conversation, as the header of its next run holds them. */
  private readonly conversations = new Map<string, readonly string[]>();
  /** Answers these before anything else, once each. */
  readonly first: { readonly call: string; readonly response: () => Response }[] = [];
  suggested = "SELECT 1";
  /** The entries of a question's run in place of the right ones, where it answers any. */
  instead: (task: string) => readonly unknown[] | undefined = () => undefined;
  connections = Object.entries(key.connections).map(([name, id]) => ({ id, type: key.engines[name] }));

  private readonly server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => this.answer(request) });

  get url(): string {
    return this.server.url.origin;
  }
  stop(): Promise<void> {
    return this.server.stop(true);
  }

  private async answer(request: Request): Promise<Response> {
    const route = new URL(request.url).pathname;
    const call = `${request.method} ${route.replace(/run-\d+/, "[run]")}`;
    this.calls.push(call);
    const body = request.method === "POST" ? await request.text() : "";
    const sent = (body === "" ? {} : JSON.parse(body)) as Record<string, unknown>;
    this.sent.push(sent);
    const early = this.first.findIndex((each) => each.call === call);
    if (early >= 0) return this.first.splice(early, 1)[0].response();

    if (route === "/api/auth/login") {
      if (sent.password !== PASSWORD) return Response.json({ message: "Invalid email or password" }, { status: 401 });
      return Response.json({ success: true }, { headers: { "set-cookie": "auth-token=yes; Path=/; HttpOnly" } });
    }
    if (request.headers.get("cookie") !== "auth-token=yes" || request.headers.get("origin") !== this.url) {
      return Response.json({ error: "Authentication required" }, { status: 401 });
    }
    if (route === "/api/agent/window") return Response.json({ model: "maker/m:1b", window: this.window });
    if (route === "/api/connections/managed") return Response.json({ connections: this.connections });
    if (call === "POST /api/agent/runs") {
      this.asked.push(sent as unknown as Asked);
      const runId = `run-${this.asked.length}`;
      const continued = this.continues ? sent.conversationId : undefined;
      const threadId = String(continued ?? runId);
      const isRefused = continued !== undefined && this.declined !== undefined;
      // As Studio: a run that was refused the earlier questions is all that the next one is handed.
      const before = isRefused ? [] : (this.conversations.get(threadId) ?? []).slice(this.forgets ? 1 : 0);
      this.conversations.set(threadId, [...before, runId]);
      const thread = {
        threadId,
        steps: before.map((each) => ({ runId: each })),
        ...(isRefused ? { declined: this.declined } : {}),
      };
      return Response.json({ runId, thread }, { status: 202 });
    }
    if (route === "/api/db/query") return Response.json(rowsAsStudio(this.right("suggest", "sample")));
    if (request.method === "DELETE") return Response.json({});
    return this.answerAboutRun(route, Number(/run-(\d+)/.exec(route)?.[1]));
  }

  private answerAboutRun(route: string, number: number): Response {
    const { objective, connectionId, permission } = this.asked[number - 1];
    const task = key.tasks.find(({ question }) => question === objective)?.id as string;
    const database = connectionId === key.connections.sample ? "sample" : "app-500";
    if (route.endsWith("/stream")) {
      return new Response('{"kind":"answer-text","turn":2,"text":"It is"}\n{"kind":"run-finished"}\n');
    }
    if (route.includes("/artifacts/")) return Response.json({ result: { rows: [{ state: "idle" }] } });
    if (route.endsWith("/read")) return Response.json({ result: rowsAsStudio(this.right(task, database)) });
    const operationId = { slow: "sql.explain.estimate", server: "db.operations.read" }[task] ?? "sql.query.read";
    const artifact = { correlationId: `c${number}`, operationId, summary: { rowCount: 3 } };
    const events = [
      { kind: "driver-resolved", atMs: 1_000, modelId: "maker/m:1b", window: this.window },
      ...(this.instead(task) ??
        (task === "suggest"
          ? [{ kind: "plan-statement-drafted", atMs: 2_000, sql: this.suggested }]
          : [
              { kind: "statement-drafted", atMs: 2_000, stepId: "s", sql: "SELECT 1" },
              { kind: "tool-completed", atMs: 3_000, stepId: "s", artifact },
            ])),
      { kind: "run-finished", atMs: 5_500, answerText: "It is so.", ...this.endingOf(task) },
    ];
    return Response.json({ record: { permission, events } });
  }

  private right(task: string, database: string): readonly (readonly unknown[])[] {
    return key.tasks.find(({ id }) => id === task)?.databases[database]?.readings?.[0].rows ?? [];
  }
}

let studio: SmallStudio;
let out: string;
let lines: string[];
let pauses: number[];

beforeEach(() => {
  studio = new SmallStudio();
  out = mkdtempSync(path.join(tmpdir(), "protocol-2-"));
  lines = [];
  pauses = [];
});
afterEach(async () => {
  await studio.stop();
  rmSync(out, { recursive: true });
});

const outside = (password: string | undefined = PASSWORD) => ({
  env: { ADMIN_PASSWORD: password },
  log: (line: string) => void lines.push(line),
  pause: async (ms: number) => void pauses.push(ms),
});
const ask = (more: readonly string[] = [], password?: string) =>
  main(["ask", "--studio", studio.url, "--server", "llama.cpp b1", "--out", out, ...more], outside(password));
const folder = () => path.join(out, "maker-m-1b-32768");
const read = (name: string) => readFileSync(path.join(folder(), name), "utf8");

describe("the attachment of the slow query", () => {
  test("is one that Studio takes", () => {
    const text = "SELECT 1\nFROM t";
    const tab = tabOf(text);
    expect(tab).toMatchObject({ whole: true, text, range: { startLine: 1, startColumn: 1, endLine: 2, endColumn: 7 } });
    expect(attachmentsOf([tab])).toEqual({ attachments: [tab] });
  });
});

describe("a measurement", () => {
  test("asks every task of the key as the key has it, and writes the runs, the reading and the table", async () => {
    expect(await ask()).toBe(0);
    expect(studio.asked).toHaveLength(35);
    expect(studio.asked[0]).toEqual({
      objective: "Which part of the company costs us the most in salary?",
      connectionId: "seed:sqlite-embedded-sample",
      permission: "read-data",
    });
    expect(studio.asked[1]).toMatchObject({ conversationId: "run-1", connectionId: "seed:sqlite-embedded-sample" });
    expect(studio.asked[2].conversationId).toBeUndefined();
    expect(studio.asked.filter(({ connectionId }) => connectionId === "seed:app-500")).toHaveLength(15);
    const slow = studio.asked.find(({ objective }) => objective === "Why is this query slow?");
    expect(slow?.attachments).toEqual([tabOf(key.tasks.find(({ id }) => id === "slow")?.attachment as string)]);
    expect(studio.asked.filter(({ permission }) => permission === "suggest-only")).toHaveLength(5);

    const files = readdirSync(path.join(folder(), "runs"));
    expect(files).toHaveLength(70);
    expect(read("runs/001-cost-sample.stream.ndjson")).toContain('"text":"It is"');
    const first = JSON.parse(read("runs/001-cost-sample.json"));
    expect(first).toMatchObject({ number: 1, runId: "run-1", ended: { seconds: 4.5, turns: 2 } });
    expect(first.ended.again.rows[0].slice(0, 2)).toEqual(["Development", 14121582]);
    // The rows of a reading are on no ledger, so they are kept with the run.
    const reading = JSON.parse(read("runs/031-server-app-500.json"));
    expect(reading.ended.results).toEqual([
      { correlationId: "c31", answer: { result: { rows: [{ state: "idle" }] } } },
    ]);
    expect(read("to-read.md").match(/^Verdict:$/gm)).toHaveLength(35);
    expect(read("table.md")).toContain("| slow on sample | yes | 5 of 5 | 5 | 0 | 5 |");
  });

  test("goes on where it was interrupted: it follows the open run, and asks nothing twice", async () => {
    studio.first.push({ call: "GET /api/agent/runs/[run]", response: () => new Response("gone", { status: 502 }) });
    expect(await ask()).toBe(1);
    expect(lines.at(-1)).toContain("502");
    expect(studio.asked).toHaveLength(1);
    expect(JSON.parse(read("runs/001-cost-sample.json")).ended).toBeUndefined();

    expect(await ask()).toBe(0);
    expect(lines).toContain("Following run 1 again, which was asked before.");
    expect(studio.asked).toHaveLength(35);
    expect(readdirSync(path.join(folder(), "runs"))).toHaveLength(70);

    expect(await ask()).toBe(0);
    expect(studio.asked).toHaveLength(35);
  });

  test("keeps the verdicts, writes them into the table by the second call, and asks on after a pass is taken away", async () => {
    await ask();
    const file = path.join(folder(), "to-read.md");
    const verdict = "\nVerdict: fail: the text names Sales";
    writeFileSync(file, readFileSync(file, "utf8").replace(/(## 21\. .*\n)\nVerdict:/, `$1${verdict}`));
    expect(await main(["table", "--out", folder()], outside())).toBe(0);
    expect(read("table.md")).toContain("| slow on sample | open | 4 of 5 | 4 | 0 | 5 |");
    expect(read("table.md")).toContain("fail: the text names Sales");

    expect(await ask()).toBe(0);
    expect(studio.asked).toHaveLength(36);
    expect(read("table.md")).toContain("| slow on sample | yes | 5 of 6 | 5 | 0 | 5 |");
    expect(read("to-read.md")).toContain(verdict);
  });

  test("runs a suggested query once, and nothing that is not one reading query", async () => {
    await ask();
    expect(studio.calls.filter((call) => call === "POST /api/db/query")).toHaveLength(5);
    expect(studio.sent.find(({ sql }) => sql !== undefined)).toMatchObject({ sql: "SELECT 1", confirmation: "ask" });

    for (const [written, why] of [
      ["SELECT 1; DROP TABLE t", "MULTIPLE_STATEMENTS"],
      ["WITH gone AS (DELETE FROM t RETURNING id) SELECT id FROM gone", "SIDE_EFFECT_KEYWORD"],
      ["EXPLAIN SELECT 1", "it leads with neither SELECT nor WITH"],
    ]) {
      rmSync(folder(), { recursive: true });
      studio.calls.length = 0;
      studio.suggested = written;
      await ask();
      expect(studio.calls).not.toContain("POST /api/db/query");
      expect(read("table.md")).toContain(`it was not run: ${why}`);
      expect(read("table.md")).toContain("| suggest on sample | no | 0 of 6 |");
    }
  });

  test("counts a model whose tool calls cannot be read as failed, and goes on to the next task", async () => {
    const isCost = (task: string) => task === "cost";
    studio.instead = (task) =>
      isCost(task) ? [{ kind: "guidance-issued", atMs: 2_000, notice: "tool-call-unreadable" }] : undefined;
    studio.endingOf = (task) =>
      isCost(task) ? { status: "failed", reason: "model-unavailable" } : { status: "succeeded" };
    expect(await ask()).toBe(0);
    expect(read("table.md")).toContain("| cost on sample | no | 0 of 6 | 0 | 0 |");
    expect(read("table.md")).toContain("| slow on sample | yes | 5 of 5 |");
  });

  test("asks a follow-up that was cut again, in the same conversation as the first time", async () => {
    let asked = 0;
    studio.endingOf = (task) =>
      task === "large" && (asked = studio.asked.length) === 2
        ? { status: "failed", reason: "model-unavailable" }
        : { status: "succeeded" };
    expect(await ask()).toBe(0);
    expect(asked).toBeGreaterThan(2);
    expect(studio.asked[1]).toMatchObject({ conversationId: "run-1" });
    expect(studio.asked[2]).toEqual(studio.asked[1]);
    expect(studio.asked).toHaveLength(36);
    expect(read("table.md")).toContain("| large on sample | yes | 5 of 5 | 5 | 1 | 5 |");
  });

  test("goes on and ends after a person failed the first of three follow-ups that were cut", async () => {
    studio.endingOf = (task) =>
      task === "large" ? { status: "failed", reason: "model-unavailable" } : { status: "succeeded" };
    expect(await ask()).toBe(1);
    expect(studio.asked).toHaveLength(4);
    const file = path.join(folder(), "to-read.md");
    const verdict = "\nVerdict: fail: the fault was the model's";
    writeFileSync(file, readFileSync(file, "utf8").replace(/(## 2\. .*\n)\nVerdict:/, `$1${verdict}`));

    // Without an end this would ask for ever, so Studio is gone after more questions than a measurement has.
    studio.endingOf = () => {
      if (studio.asked.length > 60) throw new Error("it never ends");
      return { status: "succeeded" };
    };
    expect(await ask()).toBe(0);
    expect(studio.asked[4].conversationId).toBeUndefined();
    expect(read("table.md")).toContain("| cost on sample | yes | 6 of 6 | 6 | 0 | 5 |");
    expect(read("table.md")).toContain("| large on sample | yes | 5 of 6 | 5 | 2 | 5 |");
  });

  test.each([
    ["declines to continue", "declined", "disabled", "disabled"],
    ["hands over without it, and does not say so", "forgets", true, "its conversation does not hold that question"],
  ] as const)("stops a follow-up that Studio %s, and asks a new round", async (_name, how, value, why) => {
    Object.assign(studio, { [how]: value });
    expect(await ask()).toBe(1);
    expect(lines.at(-1)).toContain(`without the question before it (${why})`);
    expect(studio.calls.at(-1)).toBe("DELETE /api/agent/runs/[run]");
    expect(JSON.parse(read("runs/002-large-sample.json"))).toMatchObject({ runId: "run-2", refused: why });

    // Its conversation holds the stopped run from now on, so nothing more is asked in it.
    Object.assign(studio, { declined: undefined, forgets: false });
    expect(await ask()).toBe(0);
    expect(studio.asked.filter(({ conversationId }) => conversationId === "run-1")).toHaveLength(1);
    expect(studio.asked[2].conversationId).toBeUndefined();
    expect(studio.asked[3].conversationId).toBe("run-3");
    expect(read("to-read.md")).not.toContain("## 2. ");
    expect(read("table.md")).toContain("| cost on sample | yes | 6 of 6 | 6 | 0 | 5 |");
    expect(read("table.md")).toContain("| large on sample | yes | 5 of 5 | 5 | 1 | 5 |");
    expect(read("table.md")).toContain(
      `- 2. large on sample, round 1: not counted; Studio opened it without the question before it (${why})\n`,
    );
  });

  test("stops a follow-up that began a conversation of its own", async () => {
    studio.continues = false;
    expect(await ask()).toBe(1);
    expect(lines.at(-1)).toContain("without the question before it");
    expect(studio.asked).toHaveLength(2);
  });

  test.each([
    ["the rows of the answer", "POST /api/agent/runs/[run]/results/c1/read", 500, { error: "Studio restarts" }],
    ["a connection that changed", "POST /api/agent/runs/[run]/results/c1/read", 409, { reason: "connection-changed" }],
    ["a request that Studio refuses", "POST /api/agent/runs/[run]/results/c1/read", 400, { error: "no such field" }],
    ["a connection that is set up wrongly", "POST /api/db/query", 400, { code: "CONFIG_ERROR" }],
    ["a stored result", "GET /api/agent/runs/[run]/artifacts/c1", 500, { error: "Studio restarts" }],
    ["a suggested query", "POST /api/db/query", 503, { code: "CONNECTION_ERROR" }],
  ])("keeps no fault of Studio as the model's: %s", async (_name, call, status, body) => {
    studio.first.push({ call, response: () => Response.json(body, { status }) });
    expect(await ask()).toBe(1);
    expect(lines.at(-1)).toContain(String(status));
    const asked = studio.asked.length;
    expect(await ask()).toBe(0);
    expect(lines).toContain(`Following run ${asked} again, which was asked before.`);
    expect(studio.asked).toHaveLength(35);
    expect(read("table.md")).not.toContain("failed");
  });

  test("keeps the database's own refusal of a statement, and a result that is no longer held", async () => {
    studio.first.push(
      {
        call: "POST /api/agent/runs/[run]/results/c1/read",
        response: () => Response.json({ error: "no such table: x", reason: "statement-failed" }, { status: 400 }),
      },
      {
        call: "POST /api/db/query",
        response: () => Response.json({ error: "no such column: y", code: "QUERY_ERROR" }, { status: 400 }),
      },
      {
        call: "GET /api/agent/runs/[run]/artifacts/c1",
        response: () => Response.json({ reason: "released" }, { status: 410 }),
      },
    );
    expect(await ask()).toBe(0);
    expect(read("table.md")).toContain("statement: the statement did not run again: no such table: x");
    expect(read("table.md")).toContain("statement: the statement did not run again: no such column: y");
    expect(JSON.parse(read("runs/001-cost-sample.json")).ended.results[0].answer).toEqual({ reason: "released" });
  });

  test("waits as long as the rate limit says, and signs in again when the session ended", async () => {
    const call = "POST /api/agent/runs";
    studio.first.push(
      { call, response: () => new Response("{}", { status: 429, headers: { "retry-after": "7" } }) },
      { call, response: () => new Response("{}", { status: 401 }) },
    );
    expect(await ask()).toBe(0);
    expect(pauses).toEqual([7_000]);
    expect(studio.calls.filter((each) => each === "POST /api/auth/login")).toHaveLength(2);
    expect(studio.asked).toHaveLength(35);
  });

  test("asks the stream again when it ended before the answer", async () => {
    studio.first.push({
      call: "GET /api/agent/runs/[run]",
      response: () => Response.json({ record: { events: [] } }),
    });
    expect(await ask()).toBe(0);
    expect(studio.asked).toHaveLength(35);
    expect(studio.calls.filter((each) => each.endsWith("/stream"))).toHaveLength(36);
  });
});

describe("what the driver refuses", () => {
  test.each([
    ["another window", { total: 16_384, basis: "served" }, "16384 tokens (served)"],
    ["a model server that states nothing", { total: 32_768, basis: "assumed" }, "states no window"],
    ["a window that a setting made", { total: 32_768, basis: "setting" }, "(setting)"],
    ["a model that is not loaded", undefined, "has no window yet"],
  ])("to begin with %s", async (_name, window, words) => {
    studio.window = window;
    expect(await ask()).toBe(1);
    expect(lines.join("\n")).toContain(words);
    expect(studio.asked).toHaveLength(0);
    expect(existsSync(folder())).toBe(false);
  });

  test("a Studio that is not there, and names its address", async () => {
    const url = `http://127.0.0.1:${REFUSED_LOOPBACK_PORT}`;
    expect(await main(["ask", "--studio", url, "--server", "x", "--out", out], outside())).toBe(1);
    expect(lines.at(-1)).toStartWith(`Studio at ${url} did not answer: `);
  });

  test("another connection for the database of the suggested queries, and one of another engine", async () => {
    expect(await ask(["--connection", "sample=seed:mine"])).toBe(1);
    expect(lines.at(-1)).toBe("Suggested queries are run on sample, so it is always the key's own sample.");
    expect(await ask(["--connection", "app-500=seed:gone"])).toBe(1);
    expect(lines.at(-1)).toBe("app-500: Studio's connection seed:gone is not there, not postgres.");
    studio.connections = studio.connections.map(({ id }) => ({ id, type: "other" }));
    expect(await ask()).toBe(1);
    expect(lines.at(-1)).toContain("seed:sqlite-embedded-sample is other");
    expect(studio.asked).toHaveLength(0);
  });

  test("takes another connection with the same engine", async () => {
    studio.connections.push({ id: "seed:copy", type: key.engines["app-500"] });
    expect(await ask(["--connection", "app-500=seed:copy"])).toBe(0);
    expect(studio.asked.filter(({ connectionId }) => connectionId === "seed:copy")).toHaveLength(15);
  });

  test("takes a larger window when it is named", async () => {
    studio.window = { total: 131_072, basis: "served" };
    expect(await ask(["--window", "131072"])).toBe(0);
    expect(existsSync(path.join(out, "maker-m-1b-131072", "table.md"))).toBe(true);
  });

  test("to go on when the window changed under it, and keeps the run that showed it", async () => {
    studio.first.push({
      call: "POST /api/agent/runs",
      response: () => {
        studio.asked.push({ objective: key.tasks[0].question, connectionId: "x", permission: "read-data" });
        studio.window = { total: 4_096, basis: "served" };
        return Response.json({ runId: "run-1" });
      },
    });
    expect(await ask()).toBe(1);
    expect(lines.at(-1)).toContain("4096 served");
    expect(studio.asked).toHaveLength(1);
    expect(read("to-read.md")).toContain("## 1. cost on sample");
  });

  test("to go on when another model answered", async () => {
    studio.instead = () => [{ kind: "driver-resolved", atMs: 2_000, modelId: "another", window: studio.window }];
    expect(await ask()).toBe(1);
    expect(lines.at(-1)).toContain("another 32768 served");
    expect(studio.asked).toHaveLength(1);
  });

  test("to ask on when three runs in a row did not count", async () => {
    studio.ending = { status: "failed", reason: "model-unavailable" };
    expect(await ask()).toBe(1);
    expect(studio.asked).toHaveLength(3);
    expect(lines.at(-1)).toBe("3 runs in a row did not count. The last one: failed, model-unavailable.");
  });

  test("a folder that holds a measurement with another server", async () => {
    await ask();
    const args = ["ask", "--studio", studio.url, "--server", "llama.cpp b2", "--out", out];
    expect(await main(args, outside())).toBe(1);
    expect(lines.at(-1)).toContain("holds another measurement");
  });

  test("a wrong password, a missing option and an unknown database, and prints no password", async () => {
    const wrong = randomUUID();
    expect(await ask([], wrong)).toBe(1);
    expect(await ask([], "")).toBe(1);
    expect(await ask(["--connection", "other=seed:x"])).toBe(1);
    expect(await main(["ask", "--studio", studio.url], outside())).toBe(1);
    expect(await main(["table", "--out", out], outside())).toBe(1);
    expect(lines).toEqual([
      'Studio refused the sign-in: 401 {"message":"Invalid email or password"}',
      "ADMIN_PASSWORD is missing.",
      'The key has no database for "other=seed:x".',
      "--out is missing.",
      `${out}/measurement.json is missing.`,
    ]);
    expect(await main([], outside())).toBe(2);
    expect(lines.join("\n")).not.toContain(wrong);
  });
});

import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, createEvent, fireEvent, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";

/** The window is read from its own route on its own schedule (ModelWindowLine.test.tsx), so it stands in here. */
mock.module("@/components/agent/use-model-window", () => ({
  useModelWindow: () => ({
    answer: { model: "m", window: { total: 32_768, basis: "served", overflow: "error" }, fix: "Raise it." },
    tooSmall: false,
    checking: false,
    checkAgain: () => {},
  }),
}));

import { AgentRail } from "@/components/agent/AgentRail";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { AGENT_THREAD_KEY, clearAccountWorkspace } from "@/lib/storage/local-storage";
import { restoreGlobalFetch } from "../../helpers/mock-fetch";

/**
 * An answer leaves the screen when the next question has a run of its own, and for no other reason (#3882): not on the
 * press of Start, not on a refusal and not on a reload. Everything here is read off the screen, off the requests and off
 * what the shell is handed, so it holds for whatever draws the conversation.
 */

const encoder = new TextEncoder();
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Json = Record<string, unknown>;
const event = (body: Json): Json => ({ kind: "event", event: { atMs: 1_002, ...body } });

const SQL = "SELECT region, SUM(net_total) AS net_total FROM orders GROUP BY region";
const answer = (handover: "none" | "applied" | "auto-executed", presentation: Json = { kind: "table" }): Json =>
  event({
    kind: "answer-composed",
    sql: SQL,
    artifact: {
      correlationId: "corr_9",
      runId: "any",
      operationId: "sql.query.read",
      summary: { rowCount: 4, columnNames: ["region", "net_total"], elapsedMs: 12 },
    },
    presentation,
    handover,
  });
const CHART = { kind: "chart", spec: { type: "bar", xAxis: "region", yAxis: ["net_total"] } };
const claim = (text: string): Json =>
  event({
    kind: "report-composed",
    claims: [{ claim: text, evidence: [{ source: "artifact", correlationId: "corr_9" }] }],
  });
const FINISHED = event({ kind: "run-finished", status: "succeeded" });

interface ServedRun {
  readonly lines: Json[];
  readonly readers: Set<ReadableStreamDefaultController<Uint8Array>>;
}

/** A Studio server that keeps runs, as far as the panel can tell: it opens, reports, streams and stops them. */
class Server {
  readonly runs = new Map<string, ServedRun>();
  readonly requests: { readonly method: string; readonly path: string; readonly body?: Json }[] = [];
  /** Answers instead of the server, for the paths it knows. */
  readonly instead = new Map<string, () => Response | Promise<Response>>();

  constructor() {
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) =>
      this.answer(String(input), init),
    ) as unknown as typeof fetch;
  }

  /** Keeps a run that began before this page did. */
  keep(runId: string, objective: string, events: readonly Json[], thread?: Json, connectionId = "seed:sales"): void {
    const header = {
      kind: "run-opened",
      atMs: 1_000,
      runId,
      mode: "agent",
      workflowType: "data-analysis",
      autoExecute: true,
      actor: { sessionId: "ada", role: "user" },
      connectionId,
      objective,
      ...(thread === undefined ? {} : { thread }),
    };
    this.runs.set(runId, {
      lines: [header, event({ kind: "run-started", mode: "agent" }), ...events],
      readers: new Set(),
    });
  }

  /** What the run records from now on; its end closes the stream, as the ledger's does. */
  record(runId: string, ...lines: readonly Json[]): void {
    const run = this.runs.get(runId) as ServedRun;
    run.lines.push(...lines);
    for (const reader of run.readers) {
      reader.enqueue(encoder.encode(lines.map((line) => `${JSON.stringify(line)}\n`).join("")));
      if (lines.includes(FINISHED)) reader.close();
    }
  }

  get asked(): readonly Json[] {
    return this.requests.flatMap((request) =>
      request.method === "POST" && request.path === "/api/agent/runs" ? [request.body as Json] : [],
    );
  }

  private async answer(path: string, init?: RequestInit): Promise<Response> {
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Json);
    this.requests.push({ method, path, ...(body === undefined ? {} : { body }) });
    const instead = this.instead.get(`${method} ${path}`);
    if (instead !== undefined) return instead();
    if (path === "/api/agent/classify") return json({ workflowType: "investigation", outcome: "classified" });
    if (path === "/api/agent/runs") return this.open(body as Json);

    const [, runId, stream] = /^\/api\/agent\/runs\/([^/]+)(\/stream)?$/.exec(path) ?? [];
    const run = this.runs.get(runId);
    if (run === undefined) return json({ error: "No such agent run" }, 404);
    if (method === "DELETE") {
      this.record(runId, { kind: "cancellation-requested", atMs: 1_004, bySessionId: "ada" });
      return json({});
    }
    if (stream === undefined) return json({ record: this.recordOf(run), cancellationRequested: false });
    let own: ReadableStreamDefaultController<Uint8Array>;
    return new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          own = controller;
          run.readers.add(controller);
          controller.enqueue(encoder.encode(run.lines.map((line) => `${JSON.stringify(line)}\n`).join("")));
          if (run.lines.includes(FINISHED)) controller.close();
        },
        cancel: () => {
          run.readers.delete(own);
        },
      }),
    );
  }

  private open(body: Json): Response {
    const runId = `arun_${this.runs.size + 1}`;
    const previous = this.runs.get(String(body.previousRunId));
    const before = previous === undefined ? undefined : this.recordOf(previous);
    const thread = {
      threadId: before === undefined ? runId : (before.thread as Json).threadId,
      steps:
        before === undefined
          ? []
          : [...((before.thread as Json).steps as Json[]), { runId: before.runId, objective: before.objective }],
      text: "",
    };
    this.keep(runId, String(body.objective), [], thread, String(body.connectionId));
    return json({ runId, status: "queued", thread }, 202);
  }

  private recordOf(run: ServedRun): Json {
    const [header] = run.lines;
    return {
      thread: { threadId: header.runId, steps: [], text: "" },
      ...header,
      events: run.lines.flatMap((line) => (line.kind === "event" ? [line.event] : [])),
    };
  }
}

let server: Server;
/** What the shell is handed: a statement for a tab, a statement to run there, a result to open. */
const delivered = { apply: mock(() => {}), run: mock(() => {}), show: mock(() => {}) };

beforeEach(() => {
  localStorage.clear();
  server = new Server();
  for (const callback of Object.values(delivered)) callback.mockClear();
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

const SALES = { connectionId: { id: "seed:sales" }, connectionName: "Sales" };
const CRM = { connectionId: { id: "seed:crm" }, connectionName: "Crm" };

function openPanel(connection: typeof SALES = SALES) {
  const element = (on: typeof SALES) => (
    <AgentRail
      {...on}
      flushStorage={async () => ({ ok: true })}
      onApplyStatement={delivered.apply}
      onRunStatement={delivered.run}
      onShowArtifact={delivered.show}
    />
  );
  const view = render(element(connection));
  const box = () => view.getByTestId("agent-objective") as HTMLTextAreaElement;
  return {
    ...view,
    box,
    switchTo: (on: typeof SALES) => view.rerender(element(on)),
    screen: () => view.getByTestId("agent-rail-panel").textContent ?? "",
    type: (text: string) => fireEvent.change(box(), { target: { value: text } }),
    press: async (testId: string) => {
      await act(async () => {
        fireEvent.click(view.getByTestId(testId));
      });
    },
  };
}
type Panel = ReturnType<typeof openPanel>;

/** Asks and has the question answered, with the answer handed over as the run recorded it. */
async function askAndAnswer(panel: Panel, question: string, said: string): Promise<string> {
  panel.type(question);
  await panel.press("agent-start");
  const runId = `arun_${server.runs.size}`;
  await waitFor(() => expect(panel.getByTestId("agent-run-id").textContent).toBe(runId));
  await act(async () => server.record(runId, answer("applied"), claim(said), FINISHED));
  await waitFor(() => expect(panel.getByTestId("agent-run-status").textContent).toBe("succeeded"));
  return runId;
}

/** The page goes and comes again, with nothing but what the browser stores. */
function reload(connection?: typeof SALES): Panel {
  cleanup();
  for (const callback of Object.values(delivered)) callback.mockClear();
  server.requests.length = 0;
  return openPanel(connection);
}

const nothingDelivered = () => {
  for (const callback of Object.values(delivered)) expect(callback).not.toHaveBeenCalled();
};

describe("the next question", () => {
  test("the answer stays until the server has opened the next run, and then goes in one step", async () => {
    const panel = openPanel();
    await askAndAnswer(panel, "sales by region", "EMEA sells the most");
    let open = (_: Response): void => {};
    server.instead.set("POST /api/agent/runs", () => new Promise((resolve) => (open = resolve)));

    panel.type("only this year");
    await panel.press("agent-start");

    expect(panel.screen()).toContain("EMEA sells the most");
    expect(panel.getByTestId("agent-run-id").textContent).toBe("arun_1");
    expect((panel.getByTestId("agent-start") as HTMLButtonElement).disabled).toBe(true);

    server.keep("arun_2", "only this year", []);
    const thread = { threadId: "arun_1", steps: [{ runId: "arun_1", objective: "sales by region" }], text: "" };
    await act(async () => open(json({ runId: "arun_2", thread }, 202)));

    await waitFor(() => expect(panel.getByTestId("agent-run-status").textContent).toBe("running"));
    expect(panel.screen()).not.toContain("EMEA sells the most");
    expect(panel.getByTestId("agent-objective-summary").textContent).toContain("only this year");
    expect(panel.getByTestId("agent-thread-steps").textContent).toContain("sales by region");
  });

  test("a refusal leaves the answer, the conversation and the typed question, and the next attempt continues it", async () => {
    const panel = openPanel();
    await askAndAnswer(panel, "sales by region", "EMEA sells the most");
    await askAndAnswer(panel, "only this year", "APAC sells the most this year");
    expect(delivered.apply).toHaveBeenCalledTimes(2);
    expect(delivered.show).toHaveBeenCalledTimes(2);
    server.instead.set("POST /api/agent/runs", () => json({ error: "The model did not answer." }, 503));

    panel.type("and last year?");
    await panel.press("agent-start");
    await waitFor(() => expect(panel.getByTestId("agent-error").textContent).toBe("The model did not answer."));

    expect(panel.screen()).toContain("APAC sells the most this year");
    expect(panel.getByTestId("agent-timeline").textContent).toContain("only this year");
    expect(panel.getByTestId("agent-thread-steps").textContent).toContain("sales by region");
    expect(panel.queryByTestId("agent-thread-ended")).toBeNull();
    expect(panel.box().value).toBe("and last year?");

    server.instead.clear();
    await panel.press("agent-start");
    await waitFor(() => expect(panel.getByTestId("agent-run-id").textContent).toBe("arun_3"));

    expect(server.asked.map((body) => body.previousRunId)).toEqual([undefined, "arun_1", "arun_2", "arun_2"]);
    expect(delivered.apply).toHaveBeenCalledTimes(2);
    expect(delivered.show).toHaveBeenCalledTimes(2);
  });

  test("a refusal keeps the wish to start a new conversation", async () => {
    const panel = openPanel();
    await askAndAnswer(panel, "sales by region", "EMEA sells the most");
    await askAndAnswer(panel, "only this year", "APAC sells the most this year");
    await panel.press("agent-thread-new");
    server.instead.set("POST /api/agent/runs", () => json({ error: "The model did not answer." }, 503));

    panel.type("who are our customers?");
    await panel.press("agent-start");
    await panel.findByTestId("agent-error");
    server.instead.clear();
    await panel.press("agent-start");
    await waitFor(() => expect(panel.getByTestId("agent-run-id").textContent).toBe("arun_3"));

    expect(server.asked.at(-1)).not.toHaveProperty("previousRunId");
    expect(panel.queryByTestId("agent-thread")).toBeNull();
  });

  test("a question refused on another connection leaves the run with the connection it read", async () => {
    const panel = openPanel();
    await askAndAnswer(panel, "sales by region", "EMEA sells the most");
    panel.switchTo(CRM);
    server.instead.set("POST /api/agent/runs", () => json({ error: "The model did not answer." }, 503));
    panel.type("who are our customers?");
    await panel.press("agent-start");
    await panel.findByTestId("agent-error");
    expect(panel.queryByTestId("agent-thread-notice")).toBeNull();

    panel.switchTo(SALES);
    server.instead.clear();
    await panel.press("agent-start");
    await waitFor(() => expect(panel.getByTestId("agent-run-id").textContent).toBe("arun_2"));

    expect(server.asked.at(-1)?.previousRunId).toBe("arun_1");
  });

  test("a run stopped for another workflow is followed to its end when the other one is refused", async () => {
    const panel = openPanel();
    panel.type("sales by region");
    await panel.press("agent-start");
    await waitFor(() => expect(panel.getByTestId("agent-run-status").textContent).toBe("running"));
    // This server's header names no source, so the way out is offered once it says that the workflow was read.
    cleanup();
    const [header] = (server.runs.get("arun_1") as ServedRun).lines;
    header.workflowSource = "inferred";
    header.workflowReading = "classified";
    const again = openPanel();
    await again.findByTestId("agent-opened-as-change");
    let refuse = (_: Response): void => {};
    server.instead.set("POST /api/agent/runs", () => new Promise((resolve) => (refuse = resolve)));

    await again.press("agent-opened-as-change");
    await again.press("agent-change-workflow-query-optimization");
    await waitFor(() => expect(server.asked).toHaveLength(2));
    // Nothing asks for a second replacement while the first one waits for its answer.
    expect(again.queryByTestId("agent-opened-as-change")).toBeNull();
    await act(async () => refuse(json({ error: "The model did not answer." }, 503)));
    await act(async () => server.record("arun_1", event({ kind: "run-finished", status: "cancelled" })));

    await waitFor(() => expect(again.getByTestId("agent-run-status").textContent).toBe("cancelled"));
    expect(again.getByTestId("agent-error").textContent).toBe("The model did not answer.");
  });
});

describe("after a reload", () => {
  test.each([
    ["an auto-executed answer", answer("auto-executed")],
    ["a drafted query", answer("applied")],
    ["a chart", answer("none", CHART)],
  ])("an ended run with %s is opened with its answer and delivers nothing", async (_, recorded) => {
    await askAndAnswer(openPanel(), "sales by region", "unused");
    server.keep("arun_1", "sales by region", [recorded, claim("EMEA sells the most"), FINISHED]);

    const panel = reload();

    await waitFor(() => expect(panel.screen()).toContain("EMEA sells the most"));
    expect(panel.getByTestId("agent-run-status").textContent).toBe("succeeded");
    expect(panel.queryByTestId("agent-stop")).toBeNull();
    expect(panel.queryByTestId("agent-thread-ended")).toBeNull();
    nothingDelivered();
    expect(server.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/agent/runs/arun_1",
      "GET /api/agent/runs/arun_1/stream",
    ]);
  });

  test("the next question continues the conversation, and a third one after another reload does too", async () => {
    await askAndAnswer(openPanel(), "sales by region", "EMEA sells the most");
    const second = reload();
    await waitFor(() => expect(second.screen()).toContain("EMEA sells the most"));
    await askAndAnswer(second, "only this year", "APAC sells the most this year");
    expect(server.asked.at(-1)?.previousRunId).toBe("arun_1");

    const third = reload();
    await waitFor(() => expect(third.screen()).toContain("APAC sells the most this year"));
    expect(third.getByTestId("agent-thread-steps").textContent).toContain("sales by region");
    third.type("and last year?");
    await third.press("agent-start");
    await waitFor(() => expect(server.asked.at(-1)?.previousRunId).toBe("arun_2"));
  });

  test("a working run has its steps and Stop, and Stop ends it", async () => {
    const before = openPanel();
    before.type("sales by region");
    await before.press("agent-start");
    await waitFor(() => expect(before.getByTestId("agent-run-status").textContent).toBe("running"));
    await act(async () =>
      server.record("arun_1", event({ kind: "statement-drafted", stepId: "s1", sql: SQL, rationale: "by region" })),
    );

    const panel = reload();

    await panel.findByTestId("agent-stop");
    expect(panel.getByTestId("agent-timeline").textContent).toContain(SQL);
    expect(panel.getByTestId("agent-objective-summary").textContent).toContain("sales by region");
    await panel.press("agent-stop");
    expect(server.requests.at(-1)).toEqual({ method: "DELETE", path: "/api/agent/runs/arun_1" });
    await act(async () => server.record("arun_1", event({ kind: "run-finished", status: "cancelled" })));
    await waitFor(() => expect(panel.getByTestId("agent-run-status").textContent).toBe("cancelled"));
  });

  test("a working run that answers later delivers that answer once, and nothing it had answered before", async () => {
    await askAndAnswer(openPanel(), "sales by region", "unused");
    server.keep("arun_1", "sales by region", [answer("applied")]);
    const panel = reload();
    await panel.findByTestId("agent-stop");
    nothingDelivered();

    await act(async () => server.record("arun_1", answer("auto-executed")));
    await waitFor(() => expect(delivered.run).toHaveBeenCalledTimes(1));
    await act(async () => server.record("arun_1", claim("EMEA sells the most"), FINISHED));
    await waitFor(() => expect(panel.getByTestId("agent-run-status").textContent).toBe("succeeded"));

    expect(delivered.run.mock.calls as unknown[]).toEqual([[SQL, "arun_1"]]);
    expect(delivered.show).toHaveBeenCalledTimes(1);
    expect(delivered.apply).not.toHaveBeenCalled();
  });

  test("an answer recorded between the report and the stream is new, although both arrive in one piece", async () => {
    await askAndAnswer(openPanel(), "sales by region", "unused");
    server.keep("arun_1", "sales by region", [answer("applied")]);
    server.instead.set("GET /api/agent/runs/arun_1", () => {
      server.instead.clear();
      const { lines } = server.runs.get("arun_1") as ServedRun;
      const events = lines.flatMap((line) => (line.kind === "event" ? [line.event] : []));
      server.record("arun_1", answer("auto-executed"), FINISHED);
      return json({ record: { ...lines[0], events } });
    });

    const panel = reload();

    await waitFor(() => expect(delivered.run).toHaveBeenCalledTimes(1));
    expect(panel.getByTestId("agent-run-status").textContent).toBe("succeeded");
    expect(delivered.apply).not.toHaveBeenCalled();
    expect(delivered.show).toHaveBeenCalledTimes(1);
  });

  test("the run is opened with the connection it was stored with, whatever connection is active", async () => {
    await askAndAnswer(openPanel(), "sales by region", "unused");
    server.keep("arun_1", "sales by region", []);
    const panel = reload(CRM);
    await panel.findByTestId("agent-stop");

    await act(async () => server.record("arun_1", answer("auto-executed"), FINISHED));

    await waitFor(() => expect(panel.getByTestId("agent-run-status").textContent).toBe("succeeded"));
    expect(delivered.run).not.toHaveBeenCalled();
    expect(panel.getByTestId("agent-handover-declined").textContent).toContain("Sales");
    panel.type("who are our customers?");
    await panel.press("agent-start");
    await waitFor(() => expect(server.asked).toHaveLength(1));
    expect(server.asked[0]).not.toHaveProperty("previousRunId");
  });

  test("what was typed while the run was being opened stays in the box", async () => {
    await askAndAnswer(openPanel(), "sales by region", "EMEA sells the most");
    let report = (): void => {};
    server.instead.set(
      "GET /api/agent/runs/arun_1",
      () =>
        new Promise((resolve) => {
          report = () => {
            server.instead.clear();
            void fetch("/api/agent/runs/arun_1").then(resolve);
          };
        }),
    );
    const panel = reload();
    panel.type("only this year");
    // A question sent now would not continue the conversation that is being opened.
    expect((panel.getByTestId("agent-start") as HTMLButtonElement).disabled).toBe(true);

    await act(async () => report());

    await waitFor(() => expect(panel.screen()).toContain("EMEA sells the most"));
    expect(panel.box().value).toBe("only this year");
    expect((panel.getByTestId("agent-start") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("a last run that cannot be opened", () => {
  const UNAVAILABLE = 'This run names the goal rule "x", which this LibreDB Studio does not have.';

  test.each([
    ["404", { error: "No such agent run" }, 404, "The last conversation cannot be opened any more.", false],
    ["409", { error: UNAVAILABLE, code: ApiErrorCode.AGENT_RUN_UNAVAILABLE }, 409, UNAVAILABLE, true],
  ])("%s: the sentence, an empty panel, and a new conversation", async (_, body, status, sentence, stillStored) => {
    await askAndAnswer(openPanel(), "sales by region", "EMEA sells the most");
    server.instead.set("GET /api/agent/runs/arun_1", () => json(body, status));

    const panel = reload();

    expect((await panel.findByTestId("agent-thread-ended")).textContent).toBe(sentence);
    expect(panel.getByTestId("agent-timeline-empty")).toBeTruthy();
    expect(panel.getByTestId("agent-run-id").textContent).toBe("");
    expect(panel.queryByTestId("agent-error")).toBeNull();
    expect(panel.screen()).not.toContain("sales by region");
    expect(localStorage.getItem(AGENT_THREAD_KEY) !== null).toBe(stillStored);

    panel.type("who are our customers?");
    await panel.press("agent-start");
    await waitFor(() => expect(panel.getByTestId("agent-run-id").textContent).toBe("arun_2"));
    expect(server.asked[0]).not.toHaveProperty("previousRunId");
    expect(panel.queryByTestId("agent-thread-ended")).toBeNull();
  });

  test.each([
    [
      "the report fails",
      "GET /api/agent/runs/arun_1",
      () => json({ error: "The ledger is locked." }, 500),
      "The ledger is locked.",
    ],
    [
      "the report has no body to read",
      "GET /api/agent/runs/arun_1",
      () => json({ record: {} }),
      "The server's answer names no run.",
    ],
    [
      "a 409 is another refusal",
      "GET /api/agent/runs/arun_1",
      () => new Response("", { status: 409 }),
      "The server answered 409.",
    ],
    [
      "the stream fails",
      "GET /api/agent/runs/arun_1/stream",
      () => json({ error: "The ledger is locked." }, 500),
      "The ledger is locked.",
    ],
    [
      "the stream ends early",
      "GET /api/agent/runs/arun_1/stream",
      () => new Response("{}\n"),
      "The server sent less of it than it recorded.",
    ],
  ])("%s: the error is shown as one, and the conversation stays stored", async (_, path, respond, said) => {
    await askAndAnswer(openPanel(), "sales by region", "EMEA sells the most");
    server.instead.set(path, respond);

    const panel = reload();

    expect((await panel.findByTestId("agent-error")).textContent).toBe(
      `The last conversation could not be opened. ${said} Reload the page to try again. A question you ask now starts a new conversation.`,
    );
    expect(panel.queryByTestId("agent-thread-ended")).toBeNull();
    expect(panel.getByTestId("agent-timeline-empty")).toBeTruthy();

    server.instead.clear();
    const again = reload();
    await waitFor(() => expect(again.screen()).toContain("EMEA sells the most"));
  });

  test.each([
    ["no JSON", "{ not json"],
    ["null", "null"],
    ["what an earlier release stored", JSON.stringify({ threadId: "arun_a", steps: 3 })],
  ])("a stored value that names no run is no conversation: %s", async (_, stored) => {
    localStorage.setItem(AGENT_THREAD_KEY, stored);
    const panel = openPanel();
    await act(async () => {});
    expect(server.requests).toEqual([]);
    expect(panel.queryByTestId("agent-thread")).toBeNull();
    expect(panel.queryByTestId("agent-error")).toBeNull();
  });

  test("a browser that refuses to be read has no conversation, and still asks", async () => {
    const read = localStorage.getItem.bind(localStorage);
    localStorage.getItem = () => {
      throw new Error("SecurityError");
    };
    try {
      const panel = openPanel();
      await askAndAnswer(panel, "sales by region", "EMEA sells the most");
      expect(panel.screen()).toContain("EMEA sells the most");
    } finally {
      localStorage.getItem = read;
    }
  });

  test("after a sign-out another user on the same browser sees nothing of the first one", async () => {
    await askAndAnswer(openPanel(), "sales by region", "EMEA sells the most");
    clearAccountWorkspace();

    const panel = reload();
    await act(async () => {});

    expect(server.requests).toEqual([]);
    expect(panel.queryByTestId("agent-thread")).toBeNull();
    expect(panel.getByTestId("agent-timeline-empty")).toBeTruthy();
    expect(panel.screen()).not.toContain("sales by region");
  });
});

describe("the question box", () => {
  test("Enter sends once, and the box says how to add a line", async () => {
    const panel = openPanel();
    panel.type("sales by region");
    expect(document.getElementById(panel.box().getAttribute("aria-describedby") as string)?.textContent).toBe(
      "Enter sends. Shift+Enter adds a line.",
    );

    const press = createEvent.keyDown(panel.box(), { key: "Enter" });
    await act(async () => {
      fireEvent(panel.box(), press);
    });
    await act(async () => {
      if (panel.queryByTestId("agent-objective") !== null) fireEvent.keyDown(panel.box(), { key: "Enter" });
    });

    expect(press.defaultPrevented).toBe(true);
    await waitFor(() => expect(server.asked).toHaveLength(1));
    expect(server.asked[0].objective).toBe("sales by region");
  });

  test.each([
    ["Shift+Enter", { key: "Enter", shiftKey: true }],
    ["Enter while an input method composes", { key: "Enter", isComposing: true }],
    ["another key", { key: "a" }],
  ])("%s sends nothing and is left to the box", async (_, init) => {
    const panel = openPanel();
    panel.type("sales by region");
    const press = createEvent.keyDown(panel.box(), init);
    await act(async () => {
      fireEvent(panel.box(), press);
    });

    expect(press.defaultPrevented).toBe(false);
    expect(server.requests).toEqual([]);
  });
});

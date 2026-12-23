import "../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useAgentRun } from "@/components/agent/use-agent-run";
import type { ClientAgentRail, ClientCatalog } from "@/lib/catalog/client-catalog";

/** A page's engine catalog that serves no engine: a run's timeline then reads no engine's reading words. */
const CATALOG: ClientCatalog = { engines: [], unavailable: [] };

const NOTES = { connectionName: "Conn", connectionDropped: false };

/**
 * The rail's ledger follower, at the one property the rest of the suite cannot see
 * (the data-analyst design, §1.4).
 *
 * `foldLedgerEntries` walks the whole accumulated ledger — items, status, gauges,
 * artifact map and statement map — and it used to be called in the hook's return
 * expression, so it re-ran on every render of the rail rather than on every new
 * event. That cost nothing while a drive was sixteen turns and is worth removing now
 * that one may take forty-eight turns and forty-five statements. What is asserted is
 * the property, not the mechanism: the folded timeline is the SAME object across a
 * render that added no entry.
 */
describe("useAgentRun — the fold is memoised on the entries", () => {
  test("a re-render that added no ledger entry re-uses the timeline it already folded", () => {
    const { result, rerender } = renderHook(() => useAgentRun(CATALOG));
    const first = result.current.timeline;

    rerender();

    expect(result.current.timeline).toBe(first);
    cleanup();
  });
});

describe("useAgentRun: the run's engine's reading words", () => {
  test("the timeline reads a declared event in the words the page's catalog entry of the run's engine carries", async () => {
    const readings: NonNullable<ClientAgentRail["readings"]> = {
      evidence: {
        "widgets-sampled": {
          fields: ["space"],
          headline: ["Sampled the widgets of ", { fill: "space" }],
          detail: [{ fill: "rows" }, " widget(s)."],
        },
      },
      refusalEvents: {},
      refusalHeadlines: {},
      shortfalls: {},
    };
    // The one member the hook reads of the entry; the rest of a catalog entry is no part of this case.
    const catalog = {
      engines: [{ id: "acmeengine", agentRail: { reads: { qualifier: "q", title: "t", body: "b" }, readings } }],
      unavailable: [],
    } as unknown as ClientCatalog;
    const lines = [
      {
        kind: "run-opened",
        atMs: 1,
        runId: "arun_1",
        mode: "agent",
        actor: { sessionId: "s", role: "user" },
        connectionId: "conn-1",
        objective: "sample",
        engine: "acmeengine",
      },
      {
        kind: "event",
        event: {
          kind: "declared-evidence",
          atMs: 2,
          event: "widgets-sampled",
          artifact: {
            correlationId: "corr-1",
            runId: "arun_1",
            operationId: "acmeread.sample.read",
            summary: { rowCount: 2, columnNames: ["widget"], elapsedMs: 1 },
          },
          values: { space: "w1" },
        },
      },
    ];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if ((init?.method ?? "GET") === "GET" && url.includes("/stream")) {
        return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { status: 200 });
      }
      return new Response(JSON.stringify({ runId: "arun_1", thread: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    try {
      const { result } = renderHook(() => useAgentRun(catalog));
      await act(async () => {
        await result.current.start({ mode: "agent", objective: "sample", connectionId: "conn-1" }, NOTES);
      });
      await waitFor(() => expect(result.current.timeline.items).toHaveLength(2));
      expect(result.current.timeline.items[1]).toMatchObject({
        headline: "Sampled the widgets of w1",
        detail: "2 widget(s).",
      });
    } finally {
      globalThis.fetch = original;
      cleanup();
      localStorage.clear();
    }
  });
});

describe("useAgentRun — pause and resume", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }

  function routeFetch(handler: (url: string, method: string) => Response | Promise<Response>): () => void {
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      return handler(url, method);
    }) as unknown as typeof fetch;
    return () => {
      globalThis.fetch = original;
    };
  }

  test("without a run there is nothing to pause or resume", async () => {
    const { result } = renderHook(() => useAgentRun(CATALOG));

    let paused = true;
    let resumed = true;
    await act(async () => {
      paused = await result.current.pause();
      resumed = await result.current.resume();
    });

    expect(paused).toBe(false);
    expect(resumed).toBe(false);
  });

  test("pause asks the server and reports success", async () => {
    const restore = routeFetch((url, method) => {
      if (method === "GET" && url.includes("/stream")) return new Response(null, { status: 200 });
      if (method === "POST") return json({ runId: "arun_1", thread: null });
      if (method === "PATCH") return json({ status: "paused" });
      return json({ error: "no route" }, 404);
    });
    try {
      const { result } = renderHook(() => useAgentRun(CATALOG));
      await act(async () => {
        await result.current.start({ mode: "agent", objective: "count the rows", connectionId: "conn-1" }, NOTES);
      });

      let ok = false;
      await act(async () => {
        ok = await result.current.pause();
      });

      expect(ok).toBe(true);
      expect(result.current.error).toBeNull();
    } finally {
      restore();
    }
  });

  test("a refusal from the server is reported and answered false", async () => {
    const restore = routeFetch((url, method) => {
      if (method === "GET" && url.includes("/stream")) return new Response(null, { status: 200 });
      if (method === "POST") return json({ runId: "arun_1", thread: null });
      if (method === "PATCH") return json({ error: "The run is not running" }, 409);
      return json({ error: "no route" }, 404);
    });
    try {
      const { result } = renderHook(() => useAgentRun(CATALOG));
      await act(async () => {
        await result.current.start({ mode: "agent", objective: "count the rows", connectionId: "conn-1" }, NOTES);
      });

      let ok = true;
      await act(async () => {
        ok = await result.current.resume();
      });

      expect(ok).toBe(false);
      expect(result.current.error).toBeTruthy();
    } finally {
      restore();
    }
  });

  test("a request that never reaches the server reports failure rather than success", async () => {
    const restore = routeFetch((url, method) => {
      if (method === "GET" && url.includes("/stream")) return new Response(null, { status: 200 });
      if (method === "POST") return json({ runId: "arun_1", thread: null });
      if (method === "PATCH") throw new Error("network down");
      return json({ error: "no route" }, 404);
    });
    try {
      const { result } = renderHook(() => useAgentRun(CATALOG));
      await act(async () => {
        await result.current.start({ mode: "agent", objective: "count the rows", connectionId: "conn-1" }, NOTES);
      });

      let ok = true;
      await act(async () => {
        ok = await result.current.pause();
      });

      expect(ok).toBe(false);
      expect(result.current.error).toBeTruthy();
    } finally {
      restore();
    }
  });
});

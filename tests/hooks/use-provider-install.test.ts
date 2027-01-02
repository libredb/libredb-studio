/**
 * What the provider install screen does, apart from how it looks (src/components/admin/providers/use-provider-install.ts):
 * it reads the catalog and the rollout, polls the rollout every 30 s while the page is visible and never while it is
 * hidden, plans an action and answers the plan, a downgrade to confirm, a failure or a cancellation, cancels a plan by
 * aborting its request, and applies a plan through the apply route or, for a removal, DELETE with its plan.
 */
import "../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { mockToastSuccess } from "../helpers/mock-sonner";
import { useProviderInstall } from "@/components/admin/providers/use-provider-install";
import { catalogAnswer, planAnswer, rolloutAnswer } from "../helpers/provider-install-screen-ui";

type Handler = (request: {
  method: string;
  path: string;
  search: string;
  body: unknown;
  signal?: AbortSignal | null;
}) => Response | Promise<Response>;

const realFetch = globalThis.fetch;
const calls: { method: string; path: string; search: string; body: unknown }[] = [];
let handlers: Record<string, Handler> = {};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function route(key: string, handler: Handler | Response | (() => Response)) {
  handlers[key] = typeof handler === "function" ? (handler as Handler) : () => (handler as Response).clone();
}

beforeEach(() => {
  calls.length = 0;
  handlers = {};
  mockToastSuccess.mockClear();
  route("GET /api/admin/providers/catalog", () => json(200, catalogAnswer()));
  route("GET /api/admin/providers/rollout", () => json(200, rolloutAnswer()));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost:3000");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, search: url.search, body });
    const handler = handlers[`${method} ${url.pathname}`];
    if (handler === undefined) return json(404, { error: "Not found" });
    return handler({ method, path: url.pathname, search: url.search, body, signal: init?.signal });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

function reads(path: string): number {
  return calls.filter((call) => call.method === "GET" && call.path === path).length;
}

describe("useProviderInstall", () => {
  test("reads the catalog and the rollout once enabled, and nothing while disabled", async () => {
    const { result, rerender } = renderHook(({ enabled }) => useProviderInstall(enabled, 0, () => {}), {
      initialProps: { enabled: false },
    });
    expect(result.current.catalog).toEqual({ kind: "loading" });
    expect(calls).toEqual([]);
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.catalog.kind).toBe("ready"));
    await waitFor(() => expect(result.current.rollout.kind).toBe("ready"));
    expect(result.current.catalog).toEqual({ kind: "ready", answer: catalogAnswer() });
  });

  test("a failed read is shown as failed, and refreshing reads again", async () => {
    route("GET /api/admin/providers/catalog", () => json(504, { error: "No catalog.", reason: "catalog-timeout" }));
    route("GET /api/admin/providers/rollout", () => {
      throw new TypeError("Failed to fetch");
    });
    const { result } = renderHook(() => useProviderInstall(true, 0, () => {}));
    await waitFor(() => expect(result.current.catalog.kind).toBe("failed"));
    await waitFor(() => expect(result.current.rollout.kind).toBe("failed"));
    expect(result.current.rollout.kind === "failed" ? result.current.rollout.failure.sentence : null).toBe(
      "Studio could not be reached (Failed to fetch).",
    );
    route("GET /api/admin/providers/catalog", () => json(200, catalogAnswer()));
    route("GET /api/admin/providers/rollout", () => json(200, rolloutAnswer()));
    act(() => {
      result.current.refreshCatalog();
      result.current.refreshRollout();
    });
    await waitFor(() => expect(result.current.catalog.kind).toBe("ready"));
    await waitFor(() => expect(result.current.rollout.kind).toBe("ready"));
  });

  test("polls the rollout every 30 s while the page is visible, stops while hidden, and reads at once when shown again", async () => {
    const intervals: { ms: number; tick: () => void; cleared: boolean }[] = [];
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    globalThis.setInterval = ((tick: () => void, ms: number) => {
      const entry = { ms, tick, cleared: false };
      intervals.push(entry);
      return entry as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    globalThis.clearInterval = ((entry: { cleared: boolean }) => {
      entry.cleared = true;
    }) as unknown as typeof clearInterval;
    try {
      const { unmount } = renderHook(() => useProviderInstall(true, 0, () => {}));
      await waitFor(() => expect(reads("/api/admin/providers/rollout")).toBe(1));
      const poll = intervals.find((entry) => entry.ms === 30_000);
      expect(poll).toBeDefined();
      act(() => poll?.tick());
      await waitFor(() => expect(reads("/api/admin/providers/rollout")).toBe(2));
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(poll?.cleared).toBe(true);
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => expect(reads("/api/admin/providers/rollout")).toBe(3));
      const resumed = intervals.filter((entry) => entry.ms === 30_000);
      expect(resumed.length).toBe(2);
      unmount();
      expect(resumed[1]?.cleared).toBe(true);
    } finally {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
    }
  });

  test("a page hidden when the screen opens starts no poll until it is shown", async () => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    const realSetInterval = globalThis.setInterval;
    const set = mock(realSetInterval);
    globalThis.setInterval = set as unknown as typeof setInterval;
    try {
      const { unmount } = renderHook(() => useProviderInstall(true, 0, () => {}));
      await waitFor(() => expect(reads("/api/admin/providers/rollout")).toBe(1));
      expect(set.mock.calls.some((call) => call[1] === 30_000)).toBe(false);
      unmount();
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });

  test("a plan answers the plan, and a downgrade to confirm with the packages named, a failure or a cancellation", async () => {
    route("POST /api/admin/providers/plans", () => json(201, planAnswer()));
    const { result } = renderHook(() => useProviderInstall(true, 0, () => {}));
    const body = { action: "install", name: "@libredb/provider-redis", version: "0.1.4" } as const;
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.plan(body, "@libredb/provider-redis@0.1.4");
    });
    expect(outcome).toEqual({ kind: "plan", answer: planAnswer() });
    expect(calls.find((call) => call.method === "POST")?.body).toEqual(body);
    expect(result.current.pending).toBeNull();

    route("POST /api/admin/providers/plans", () =>
      json(409, { error: "Confirm.", reason: "downgrade-unconfirmed", packages: ["@libredb/provider-redis"] }),
    );
    await act(async () => {
      outcome = await result.current.plan(body, "x");
    });
    expect(outcome).toEqual({ kind: "downgrade", packages: ["@libredb/provider-redis"] });

    route("POST /api/admin/providers/plans", () =>
      json(409, { error: "A trial is running.", reason: "trial-running" }),
    );
    await act(async () => {
      outcome = await result.current.plan(body, "x");
    });
    expect(outcome).toMatchObject({ kind: "failed", failure: { reason: "trial-running" } });

    route("POST /api/admin/providers/plans", () => {
      throw new TypeError("Failed to fetch");
    });
    await act(async () => {
      outcome = await result.current.plan(body, "x");
    });
    expect(outcome).toMatchObject({ kind: "failed", failure: { status: null } });
  });

  test("while a plan waits it is pending with its subject, and Cancel aborts its request", async () => {
    route(
      "POST /api/admin/providers/plans",
      ({ signal }) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
        }),
    );
    const { result } = renderHook(() => useProviderInstall(true, 0, () => {}));
    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.plan({ action: "revert", toVersion: 1 }, "version 1");
    });
    await waitFor(() => expect(result.current.pending?.subject).toBe("version 1"));
    act(() => result.current.cancelPlan());
    expect(await pending).toEqual({ kind: "cancelled" });
    await waitFor(() => expect(result.current.pending).toBeNull());
  });

  test("a Cancel after the server answered aborts nothing, so the plan the server stored is answered", async () => {
    let signal: AbortSignal | null | undefined;
    let finish!: () => void;
    route("POST /api/admin/providers/plans", (call) => {
      signal = call.signal;
      // The server's answer has arrived; its body is still being read when Cancel is pressed.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          finish = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(planAnswer())));
            controller.close();
          };
        },
      });
      return Promise.resolve(new Response(body, { status: 201, headers: { "content-type": "application/json" } }));
    });
    const { result } = renderHook(() => useProviderInstall(true, 0, () => {}));
    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.plan({ action: "revert", toVersion: 1 }, "version 1");
    });
    await waitFor(() => expect(signal).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 0));
    act(() => result.current.cancelPlan());
    expect(signal?.aborted).toBe(false);
    finish();
    expect(await pending).toEqual({ kind: "plan", answer: planAnswer() });
  });

  test("unmounting while a plan waits aborts its request", async () => {
    let signal: AbortSignal | null | undefined;
    route("POST /api/admin/providers/plans", (call) => {
      signal = call.signal;
      return new Promise<Response>((_resolve, reject) => {
        call.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      });
    });
    const { result, unmount } = renderHook(() => useProviderInstall(true, 0, () => {}));
    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.plan({ action: "revert", toVersion: 1 }, "version 1");
    });
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({ kind: "cancelled" });
  });

  test("applies a plan through the apply route, announces the version, and reads the rollout and the catalog again", async () => {
    route("POST /api/admin/providers/plans/00000000000000000000000000000001/apply", () =>
      json(200, { version: 2, digest: "d", action: "install", subject: "s", author: "admin", createdAt: "t" }),
    );
    const onApplied = mock(() => {});
    const { result } = renderHook(() => useProviderInstall(true, 0, onApplied));
    await waitFor(() => expect(reads("/api/admin/providers/rollout")).toBe(1));
    let failure: unknown;
    await act(async () => {
      failure = await result.current.apply(planAnswer());
    });
    expect(failure).toBeNull();
    expect(mockToastSuccess).toHaveBeenCalledWith(
      "Set version 2 applied: it takes effect when the deployment restarts.",
    );
    expect(onApplied).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(reads("/api/admin/providers/rollout")).toBe(2));
    expect(reads("/api/admin/providers/catalog")).toBe(2);
  });

  test("applies a removal by DELETE with its plan, and answers a refused apply", async () => {
    const removal = planAnswer({
      plan: { ...planAnswer().plan, action: "remove", subject: "@libredb/provider-redis@0.1.4" },
    });
    route("DELETE /api/admin/providers/packages/redis", () =>
      json(410, { error: "The plan has expired.", reason: "plan-expired" }),
    );
    const onApplied = mock(() => {});
    const { result } = renderHook(() => useProviderInstall(true, 0, onApplied));
    let failure: unknown;
    await act(async () => {
      failure = await result.current.apply(removal);
    });
    expect(calls.find((call) => call.method === "DELETE")?.search).toBe(`?plan=${removal.plan.id}`);
    expect(failure).toMatchObject({ status: 410, reason: "plan-expired" });
    expect(onApplied).not.toHaveBeenCalled();
    route("DELETE /api/admin/providers/packages/redis", () => {
      throw new TypeError("Failed to fetch");
    });
    await act(async () => {
      failure = await result.current.apply(removal);
    });
    expect(failure).toMatchObject({ status: null, sentence: "Studio could not be reached (Failed to fetch)." });
  });
});

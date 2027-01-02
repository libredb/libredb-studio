"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { appFetch } from "@/lib/config/base-path";
import { readScreenAnswer, type ScreenFailure, type ScreenRead, unreachable } from "./screen-answer";
import type {
  AppliedAnswer,
  CatalogAnswer,
  Loadable,
  PlanAnswer,
  PlanRequestBody,
  RolloutAnswer,
} from "./screen-types";

/**
 * Everything the provider install screen does in store mode, kept apart from how it looks, as the Accounts screen keeps
 * `use-accounts.ts`:
 *
 * - reads the verified catalog and the rollout, and polls the rollout every 30 s while the page is visible, never while
 *   it is hidden, reading it at once when the page is shown again (replicas report every 60 s), and once more for each of
 *   `changes`, the choices of engines saved beside it;
 * - plans one action and answers the plan, a downgrade the server asks to confirm with the packages it named, a
 *   failure, or a cancellation: `cancelPlan` aborts the request while the server has not answered, and the server,
 *   which aborts a request's signal when its client disconnects, kills the trial's child and stores nothing
 *   (docs/API_DOCS.md), unless the trial had already ended, in which case it stored the plan; once the server has
 *   answered, its answer is read to the end, so a stored plan is answered rather than called cancelled; a plan still
 *   waiting when the screen unmounts is aborted;
 * - applies a plan through the apply route, or a removal by DELETE with its plan, and on success announces the new set
 *   version with a toast and reads the rollout and the catalog again.
 */

/** How often the rollout is read while the page is visible. */
const ROLLOUT_POLL_MS = 30_000;

const PACKAGE_PREFIX = "@libredb/provider-";

/** What a plan request came to. */
export type PlanOutcome =
  | { readonly kind: "plan"; readonly answer: PlanAnswer }
  | { readonly kind: "downgrade"; readonly packages: readonly string[] }
  | { readonly kind: "failed"; readonly failure: ScreenFailure }
  | { readonly kind: "cancelled" };

/** One request of the screen, its answer read, or the failure of a request that never reached Studio. */
async function request<T>(path: string, init?: RequestInit): Promise<ScreenRead<T>> {
  try {
    return await readScreenAnswer<T>(await appFetch(path, init));
  } catch (error) {
    return { ok: false, failure: unreachable(error) };
  }
}

function loadable<T>(read: ScreenRead<T>): Loadable<T> {
  return read.ok ? { kind: "ready", answer: read.body } : { kind: "failed", failure: read.failure };
}

export function useProviderInstall(enabled: boolean, changes: number, onApplied: () => void) {
  const [catalog, setCatalog] = useState<Loadable<CatalogAnswer>>({ kind: "loading" });
  const [rollout, setRollout] = useState<Loadable<RolloutAnswer>>({ kind: "loading" });
  const [pending, setPending] = useState<{ readonly subject: string; readonly startedAt: number } | null>(null);
  /** The plan request in flight, and whether the server has answered it, after which Cancel aborts nothing. */
  const running = useRef<{ readonly controller: AbortController; answered: boolean } | null>(null);

  const refreshCatalog = useCallback(() => {
    void request<CatalogAnswer>("/api/admin/providers/catalog").then((read) => setCatalog(loadable(read)));
  }, []);

  const refreshRollout = useCallback(() => {
    void request<RolloutAnswer>("/api/admin/providers/rollout").then((read) => setRollout(loadable(read)));
  }, []);

  useEffect(() => {
    if (enabled) refreshCatalog();
  }, [enabled, refreshCatalog]);

  useEffect(() => {
    if (enabled) refreshRollout();
  }, [enabled, changes, refreshRollout]);

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      timer = setInterval(refreshRollout, ROLLOUT_POLL_MS);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        refreshRollout();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [enabled, refreshRollout]);

  // A plan still waiting when the screen goes away is aborted, so the server stops its trial.
  useEffect(() => () => running.current?.controller.abort(), []);

  async function plan(body: PlanRequestBody, subject: string): Promise<PlanOutcome> {
    const controller = new AbortController();
    const inFlight = { controller, answered: false };
    running.current = inFlight;
    setPending({ subject, startedAt: Date.now() });
    try {
      const response = await appFetch("/api/admin/providers/plans", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      inFlight.answered = true;
      const read = await readScreenAnswer<PlanAnswer>(response);
      if (read.ok) return { kind: "plan", answer: read.body };
      if (read.failure.reason === "downgrade-unconfirmed")
        return { kind: "downgrade", packages: read.failure.packages };
      return { kind: "failed", failure: read.failure };
    } catch (error) {
      if (controller.signal.aborted) return { kind: "cancelled" };
      return { kind: "failed", failure: unreachable(error) };
    } finally {
      running.current = null;
      setPending(null);
    }
  }

  function cancelPlan() {
    if (running.current !== null && !running.current.answered) running.current.controller.abort();
  }

  async function apply(answer: PlanAnswer): Promise<ScreenFailure | null> {
    const { plan: stored } = answer;
    const read =
      stored.action === "remove"
        ? await request<AppliedAnswer>(
            `/api/admin/providers/packages/${encodeURIComponent(
              stored.subject.slice(PACKAGE_PREFIX.length, stored.subject.lastIndexOf("@")),
            )}?plan=${stored.id}`,
            { method: "DELETE" },
          )
        : await request<AppliedAnswer>(`/api/admin/providers/plans/${stored.id}/apply`, { method: "POST" });
    if (!read.ok) return read.failure;
    toast.success(`Set version ${read.body.version} applied: it takes effect when the deployment restarts.`);
    refreshRollout();
    refreshCatalog();
    onApplied();
    return null;
  }

  return { catalog, rollout, pending, refreshCatalog, refreshRollout, plan, cancelPlan, apply };
}

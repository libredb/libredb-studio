"use client";

import { useEffect, useState } from "react";
import { appFetch } from "@/lib/config/base-path";
import type { OwnerBulkResult, OwnerDecision, OwnerKeyList } from "@/lib/storage/owner-decisions";

const PATH = "/api/admin/storage-owners";

/** `absent`: the route answers 404, where no earlier key is decided (local sign-in, no server store, governance). */
export type StorageOwnersView =
  | { kind: "loading" }
  | { kind: "absent" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; list: OwnerKeyList };

export interface DecisionResult {
  /** Why the decision was not made, or null when it was. */
  error: string | null;
  /** The values an approval left out, each as its connection id, field path and reason. */
  omitted: string[];
  /** What "approve all uncontested" did with each key. */
  results: OwnerBulkResult[];
}

async function readOwners(): Promise<StorageOwnersView> {
  try {
    const res = await appFetch(PATH);
    if (res.status === 404) return { kind: "absent" };
    if (!res.ok) return { kind: "failed", message: `HTTP ${res.status}` };
    return { kind: "ready", list: (await res.json()) as OwnerKeyList };
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The earlier storage keys and the decisions on them (GET and POST /api/admin/storage-owners), for the tab, its link
 * and the Overview card. The list is read again after every decision, a refused one included, since a refusal says
 * that the list shown is no longer what the store holds.
 */
export function useStorageOwners() {
  const [view, setView] = useState<StorageOwnersView>({ kind: "loading" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let ignore = false;
    void readOwners().then((next) => {
      if (!ignore) setView(next);
    });
    return () => {
      ignore = true;
    };
  }, [reload]);

  const refresh = () => setReload((value) => value + 1);

  async function decide(decision: OwnerDecision): Promise<DecisionResult> {
    let result: DecisionResult;
    try {
      const res = await appFetch(PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(decision),
      });
      const { error, omitted = [], results = [] } = (await res.json()) as Partial<DecisionResult>;
      result = { error: res.ok ? null : (error ?? `HTTP ${res.status}`), omitted, results };
    } catch {
      const error = "The server gave no readable answer. Close this and check the list for what was decided.";
      result = { error, omitted: [], results: [] };
    }
    refresh();
    return result;
  }

  return { view, refresh, decide };
}

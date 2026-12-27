"use client";

import { useEffect, useState } from "react";
import { appFetch } from "@/lib/config/base-path";
import { containerListKey } from "@/lib/container-list-key";
import type { DatabaseConnection } from "@/lib/types";

/** What a host answers for the names a typed connection's server lists. */
export type ListDatabasesAnswer =
  | { readonly success: true; readonly databases: readonly string[] }
  | { readonly success: false; readonly error: string };

/** A host's own reading of the names, in place of POST /api/db/connection-containers. */
type ListDatabases = (connection: DatabaseConnection) => Promise<ListDatabasesAnswer>;

export interface ContainerList {
  /** `waiting`: the names were read while someone typed, and the next press opens them. */
  readonly status: "idle" | "reading" | "waiting" | "open" | "empty" | "failed";
  readonly names: readonly string[];
  readonly failure: string | null;
  press(): void;
  close(): void;
}

/** One press and what became of it, for the connection `key` stands for. */
interface ListRecord extends Pick<ContainerList, "status" | "names" | "failure"> {
  readonly key: string;
  /** Aborted once the record is no longer the one being read. */
  readonly request: AbortController;
}

const IDLE = { status: "idle", names: [], failure: null } as const;

/** Where a menu that opened by itself would take the focus from someone who is typing or choosing. */
const TYPING_IN = "input, textarea, select";

/** The names `connection`'s server lists, from the host's own reading or from the route, a failed read in its words. */
async function readNames(
  connection: DatabaseConnection,
  signal: AbortSignal,
  onListDatabases: ListDatabases | undefined,
): Promise<ListDatabasesAnswer> {
  if (onListDatabases) {
    try {
      return await onListDatabases(connection);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  try {
    const response = await appFetch("/api/db/connection-containers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connection }),
      signal,
    });
    const body = await response.json();
    return response.ok ? { success: true, databases: body.containers } : { success: false, error: body.error };
  } catch {
    return { success: false, error: "Network error - could not reach server" };
  }
}

/** What the dialog shows for `answer` at the moment it arrives. */
function shownFor(answer: ListDatabasesAnswer): Pick<ContainerList, "status" | "names" | "failure"> {
  if (!answer.success) return { status: "failed", names: [], failure: answer.error };
  if (answer.databases.length === 0) return { status: "empty", names: [], failure: null };
  const typing = document.activeElement?.matches(TYPING_IN) === true;
  return { status: typing ? "waiting" : "open", names: answer.databases, failure: null };
}

/**
 * The names `field` can take on the server of the connection being typed, read only when `press` is called and kept
 * nowhere: what was read is dropped once its menu closes, and once an edit names another server, login or way to it
 * (`containerListKey`), which also ends a request still running.
 */
export function useContainerList({
  field,
  connection,
  refusal,
  onListDatabases,
}: {
  readonly field: string;
  /** The connection as typed, as Test Connection would send it. */
  readonly connection: () => DatabaseConnection;
  /** Why the connection would not be sent, or undefined where it would. */
  readonly refusal: () => string | undefined;
  readonly onListDatabases?: ListDatabases;
}): ContainerList {
  const [held, setHeld] = useState<ListRecord | null>(null);
  // Dropped during render and not in an effect, so another server's names are never painted beside the edited fields.
  const record = held !== null && held.key === containerListKey(connection(), field) ? held : null;
  if (held !== record) setHeld(record);

  // A record that is replaced, dropped or unmounted while it is read ends its request.
  const request = record?.status === "reading" ? record.request : null;
  useEffect(() => () => request?.abort(), [request]);

  const press = () => {
    if (record?.status === "reading") return;
    if (record?.status === "waiting") {
      setHeld({ ...record, status: "open" });
      return;
    }
    // The timeout limits statements, and the list runs none of the person's.
    const typed = connection();
    delete typed.queryTimeout;
    const next = { key: containerListKey(typed, field), request: new AbortController() };
    const refused = refusal();
    if (refused !== undefined) {
      setHeld({ ...next, status: "failed", names: [], failure: refused });
      return;
    }
    setHeld({ ...next, status: "reading", names: [], failure: null });
    void readNames(typed, next.request.signal, onListDatabases).then((answer) => {
      if (!next.request.signal.aborted) setHeld({ ...next, ...shownFor(answer) });
    });
  };

  const { status, names, failure } = record ?? IDLE;
  return { status, names, failure, press, close: () => setHeld(null) };
}

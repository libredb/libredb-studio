"use client";

import { type RefObject, useEffect, useState } from "react";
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
  /** `waiting`: the names arrived while another control had the focus, and the next press opens them. */
  readonly status: "idle" | "reading" | "waiting" | "open" | "empty" | "failed";
  readonly names: readonly string[];
  /** What the field held when the names were read; empty where it took no part. */
  readonly readIn: string;
  /** What to say of a failure, whole. */
  readonly failure: string | null;
  press(): void;
  close(): void;
}

/** One press and what became of it, for the connection `key` stands for. */
interface ListRecord extends Pick<ContainerList, "status" | "names" | "readIn" | "failure"> {
  readonly key: string;
  /** Aborted once the record is no longer the one being read. */
  readonly request: AbortController;
}

const IDLE = { status: "idle", names: [], readIn: "", failure: null } as const;

/**
 * Whether the focus is on a control other than `button`, from which a menu that opened by itself would take it. What
 * holds the button, such as the dialog or the page, is no control.
 */
function focusIsElsewhere(button: HTMLButtonElement | null): boolean {
  const focused = document.activeElement;
  return focused !== null && !focused.contains(button);
}

/** Said after an answered failure where a name in the box took part, which may be the cause: the browser cannot tell. */
const WAY_OUT = "If the name in the box is wrong, empty it and press List again.";

/** Names a menu draws: 10,000 opened in 0.7 s and moved in 0.15 s per Arrow Down, headless Chromium, 2026-12-27. */
const MAX_NAMES = 10_000;

/** Characters of one name. */
const MAX_NAME_LENGTH = 1024;

const TOO_LONG = "The list is too long to show here. Type the name.";

/** What `connection` holds in `field`, whose name is the engine's own. */
export function nameIn(connection: DatabaseConnection, field: string): string {
  return String((connection as unknown as Readonly<Record<string, unknown>>)[field] ?? "");
}

/**
 * `answer`, what the route or a host's adapter answered, read as data: a list of names, or a failure in the answer's
 * words, or in Test Connection's own where it has none, as a proxy's answer can.
 */
function readAnswer(answer: unknown): ListDatabasesAnswer {
  const { success, databases, error } = (answer ?? {}) as Record<string, unknown>;
  if (success === true && Array.isArray(databases) && databases.every((name) => typeof name === "string")) {
    return { success, databases };
  }
  const words = typeof error === "string" ? error.trim() : "";
  return { success: false, error: words === "" ? "Connection failed" : words };
}

/**
 * The names `connection`'s server lists, from the host's own reading or from the route; null where the route could not
 * be reached.
 */
async function readNames(
  connection: DatabaseConnection,
  signal: AbortSignal,
  onListDatabases: ListDatabases | undefined,
): Promise<ListDatabasesAnswer | null> {
  if (onListDatabases) {
    try {
      return readAnswer(await onListDatabases(connection));
    } catch (error) {
      return readAnswer({ error: error instanceof Error ? error.message : error });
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
    return readAnswer({ success: response.ok, databases: body?.containers, error: body?.error });
  } catch {
    return null;
  }
}

/**
 * What the dialog shows for `answer` at the moment it arrives; `named`: a name in the box took part in the reading;
 * `button`: List's own.
 */
function shownFor(
  answer: ListDatabasesAnswer | null,
  named: boolean,
  button: HTMLButtonElement | null,
): Pick<ContainerList, "status" | "names" | "failure"> {
  if (answer === null) return { status: "failed", names: [], failure: "Network error - could not reach server" };
  if (!answer.success) {
    const { error } = answer;
    const failure = named ? `${error}${error.endsWith(".") ? "" : "."} ${WAY_OUT}` : error;
    return { status: "failed", names: [], failure };
  }
  if (answer.databases.length > MAX_NAMES || answer.databases.some((listed) => listed.length > MAX_NAME_LENGTH)) {
    return { status: "failed", names: [], failure: TOO_LONG };
  }
  if (answer.databases.length === 0) return { status: "empty", names: [], failure: null };
  return { status: focusIsElsewhere(button) ? "waiting" : "open", names: answer.databases, failure: null };
}

/**
 * The names `field` can take on the server of the connection being typed, read only when `press` is called and kept
 * nowhere: what was read is dropped once its menu closes, and once an edit names another server, login or way to it
 * (`containerListKey`), which also ends a request still running.
 */
export function useContainerList({
  field,
  fieldLeftOut,
  button,
  connection,
  refusal,
  onListDatabases,
}: {
  readonly field: string;
  /** Whether the server reads the names without what `field` holds. */
  readonly fieldLeftOut: boolean;
  /** The button that calls `press`, on which the names may open while it has the focus. */
  readonly button: RefObject<HTMLButtonElement | null>;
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
    if (record?.status === "reading" || record?.status === "open") return;
    if (record?.status === "waiting") {
      setHeld({ ...record, status: "open" });
      return;
    }
    // The timeout limits statements, and the list runs none of the person's.
    const typed = connection();
    delete typed.queryTimeout;
    const readIn = fieldLeftOut ? "" : nameIn(typed, field);
    const next = { key: containerListKey(typed, field), readIn, request: new AbortController() };
    const refused = refusal();
    if (refused !== undefined) {
      setHeld({ ...next, status: "failed", names: [], failure: refused });
      return;
    }
    setHeld({ ...next, status: "reading", names: [], failure: null });
    void readNames(typed, next.request.signal, onListDatabases).then((answer) => {
      if (!next.request.signal.aborted) setHeld({ ...next, ...shownFor(answer, readIn.trim() !== "", button.current) });
    });
  };

  const { status, names, readIn, failure } = record ?? IDLE;
  return { status, names, readIn, failure, press, close: () => setHeld(null) };
}

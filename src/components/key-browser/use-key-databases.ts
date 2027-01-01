"use client";

/**
 * The containers a walk can be pointed at, read so a reader can choose one.
 *
 * A WALK NAMES ONE DATABASE AND NOT THE ENGINE'S WHOLE KEY SPACE. A key-value engine may hold a fixed
 * number of NUMBERED databases, `SELECT` decides which one a connection talks to, and the walk takes the
 * number as an argument — so a panel that never read the list could only ever walk whichever
 * database the session happened to be in, and a reader would have no way to reach the other fifteen.
 *
 * THE COUNT IS READ AND NEVER ASSUMED. `CONFIG GET databases` answers 16 on a stock server and 1 on
 * the same image started in cluster mode (measured 2026-09-11), and
 * an engine is not obliged to number its containers at all. So this reads the engine's own container
 * list — the same `POST /api/db/objects/containers` the object tree's top level comes from, because
 * a database on this engine IS that tree's container level — rather than inventing a range.
 *
 * IT IS NOT A FAILURE THAT COSTS THE PANEL WHEN NO DATABASE WAS REQUESTED. The list is a convenience
 * for a session walk, because an absent database means the session's own; a refused read is kept as
 * a sentence beside that walk. A request that names a database does not fall back to the session's
 * database while the list has failed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ContainerLevelSpec } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import { appFetch } from "@/lib/config/base-path";

export interface KeyDatabaseList {
  /** The containers the engine listed, in its own order. Empty until the read answers. */
  readonly names: readonly string[];
  /**
   * Whether the read has answered at all.
   *
   * NOT THE SAME QUESTION AS "ARE THERE ANY", and the caller that needs the difference is the one
   * holding a database somebody asked for: until this is true, a walk cannot be pointed at it, and
   * starting one anyway would take a page of the session's database and throw it away.
   */
  readonly answered: boolean;
  /** The container the session is already in, when the engine publishes that. */
  readonly sessionDefault: string | null;
  /** Why the read failed, in the route's own words where it gave one, or null. */
  readonly error: string | null;
  /** Re-reads the list only when the last read for this connection failed; otherwise a no-op. */
  readonly retry: () => void;
}

interface DatabasesRead {
  readonly connectionId: string;
  readonly names: readonly string[];
  readonly sessionDefault: string | null;
  readonly error: string | null;
  readonly answered: boolean;
}

/** Nothing read yet for this connection: not an answer, and drawn as one. */
function unread(connectionId: string): DatabasesRead {
  return { connectionId, names: [], sessionDefault: null, error: null, answered: false };
}

/** One entry of the container list, as far as this panel is about to dereference it. */
interface ListedContainer {
  readonly name: string;
  readonly isSessionDefault?: boolean;
}

function isListedContainer(value: unknown): value is ListedContainer {
  return typeof value === "object" && value !== null && typeof (value as { name?: unknown }).name === "string";
}

/**
 * The sentence a refusal carries, which is the route's own where it wrote one.
 *
 * The body is `unknown` on purpose: it arrives over the wire, and a response is not a type
 * guarantee — so the shape is checked rather than asserted into the render (the same rule
 * `useTreeNodes` applies to every answer it accepts).
 */
function sentenceOf(body: unknown, status: number): string {
  if (typeof body === "object" && body !== null) {
    const error = (body as { error?: unknown }).error;
    if (typeof error === "string") return error;
  }
  return `The database list failed with HTTP ${status}`;
}

export function useKeyDatabases(
  connection: DatabaseConnection,
  level: ContainerLevelSpec | undefined,
): KeyDatabaseList {
  const [stored, setStored] = useState<DatabasesRead>(() => unread(connection.id));
  const [attempt, setAttempt] = useState(0);
  // Tracks which connection's latest settled read failed so repeated synchronous retry() calls
  // trigger only one re-fetch and never re-read an answered or in-flight list.
  const failedConnectionRef = useRef<string | null>(null);

  // An answer about another connection is not an answer about this one, so it is not shown while this
  // connection's read is in flight — the derivation `useTreeNodes` uses, for the same reason.
  const fresh = useMemo(() => unread(connection.id), [connection.id]);
  const read = stored.connectionId === connection.id ? stored : fresh;

  const retry = useCallback(() => {
    if (level === undefined || failedConnectionRef.current !== connection.id) return;
    failedConnectionRef.current = null;
    setStored(unread(connection.id));
    setAttempt((count) => count + 1);
  }, [connection.id, level]);

  useEffect(() => {
    // No level to choose from means no question to ask: an engine with no container level is walked
    // as a whole, and its own answer for "which database" is the only one there is.
    if (level === undefined) return;

    // A fresh fetch (including a rebuilt connection object with the same id) supersedes any prior
    // failure marker so retry() cannot launch a duplicate request while this fetch is in flight.
    failedConnectionRef.current = null;
    let live = true;
    void (async () => {
      try {
        const payload = buildConnectionPayload(connection);
        const response = await appFetch("/api/db/objects/containers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body: unknown = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(sentenceOf(body, response.status));
        if (!Array.isArray(body) || !body.every(isListedContainer)) {
          throw new Error("The database list answered with a body this panel cannot render");
        }

        if (!live) return;
        failedConnectionRef.current = null;
        const session = body.find((entry) => entry.isSessionDefault === true);
        setStored({
          connectionId: connection.id,
          names: body.map((entry) => entry.name),
          sessionDefault: session?.name ?? null,
          error: null,
          answered: true,
        });
      } catch (thrown) {
        if (!live) return;
        failedConnectionRef.current = connection.id;
        setStored({
          connectionId: connection.id,
          names: [],
          sessionDefault: null,
          error: thrown instanceof Error ? thrown.message : String(thrown),
          // A refusal IS an answer about the list, and the caller waiting for one must stop waiting:
          // without a requested database the walk goes to the session's database, while a requested
          // database must not fall back to the session's database until the list answers.
          answered: true,
        });
      }
    })();

    // A read that settles after the panel has moved on must not land on the connection that replaced
    // it, and must not write to an unmounted panel.
    return () => {
      live = false;
    };
  }, [connection, level, attempt]);

  return {
    names: read.names,
    answered: read.answered,
    sessionDefault: read.sessionDefault,
    error: read.error,
    retry,
  };
}

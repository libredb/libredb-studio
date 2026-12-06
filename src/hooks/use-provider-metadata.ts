"use client";

import { appFetch } from "@/lib/config/base-path";
import { useCallback, useState, useEffect, useRef } from "react";
import type { DatabaseConnection } from "@/lib/types";
import type { ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { declaredFieldNames } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "./use-client-catalog";
import { buildConnectionPayload, connectionResolutionKey } from "./use-connection-payload";

export interface ProviderMetadata {
  capabilities: ProviderCapabilities;
  /**
   * Optional because two producers do not supply it. `/api/db/provider-meta`
   * answers a legacy engine's capabilities and labels, but a provider package's
   * engine with its capabilities and object model, and labels only where its
   * presentation declares them (docs/providers/CONTRACT.md, clauses C-107 and
   * C-119). The embedded shell has no such
   * route: the host declares each connection's metadata, and
   * `WorkspaceConnection.labels` is optional there so a host that only knows the
   * capabilities need not restate fifteen strings (#427). Every consumer already
   * reads labels through `?.` with its own fallback wording, so this states what
   * was already true rather than changing any behaviour, and it removes an
   * `as ProviderLabels` cast that was laundering `undefined` into a field
   * declared required.
   */
  labels?: ProviderLabels;
  /**
   * Which answer `capabilities.supportsQueryCancel`, `capabilities.blocksServerWhileRunning`,
   * `capabilities.supportsExplain` and `capabilities.explainFormat` are, as `/api/db/provider-meta` states it for a
   * provider package's engine: `"session"` where they are the run controls of the connection's open editor session,
   * its cancel offer, its blocking claim and the plan its open stated, `"declared"` where no such session was open and
   * they are its declared calls' and its record's plan. Absent for a legacy engine, whose provider answers both before any open, and in the embedded shell, whose
   * host declares them. `readRunControls` asks again only while it is `"declared"`.
   */
  runControls?: "declared" | "session";
}

/**
 * `held` with the run controls `answer` states, `supportsQueryCancel`, `blocksServerWhileRunning` and `explainFormat`
 * (each of the last two removed where `answer` states none) and `supportsExplain`, and its `runControls`; every other
 * member stays as held. The `capabilities` object is kept where no control changed, and `held` itself where the source
 * did not change either, so a re-read that changes nothing re-renders nothing.
 */
function withRunControls(held: ProviderMetadata, answer: ProviderMetadata): ProviderMetadata {
  const { supportsQueryCancel, blocksServerWhileRunning, supportsExplain, explainFormat } = answer.capabilities;
  const same =
    held.capabilities.supportsQueryCancel === supportsQueryCancel &&
    held.capabilities.blocksServerWhileRunning === blocksServerWhileRunning &&
    held.capabilities.supportsExplain === supportsExplain &&
    held.capabilities.explainFormat === explainFormat;
  if (same && held.runControls === answer.runControls) return held;
  let { capabilities } = held;
  if (!same) {
    const { blocksServerWhileRunning: _held, explainFormat: _format, ...rest } = held.capabilities;
    capabilities = {
      ...rest,
      supportsQueryCancel,
      supportsExplain,
      ...(blocksServerWhileRunning === undefined ? {} : { blocksServerWhileRunning }),
      ...(explainFormat === undefined ? {} : { explainFormat }),
    };
  }
  return { ...held, capabilities, runControls: answer.runControls };
}

/**
 * What one connection's declaration read answered.
 *
 * `error` is the third state and it is the one this hook used to lose (#789). A refused read
 * logged a warning and set the metadata to null, which is byte-identical to "not read yet" at
 * every consumer: the sidebar renders its pending spinner whenever metadata is absent, so a
 * reader whose read failed watched "Reading the connection..." for ever with no message and
 * nothing to press. This epic's rule everywhere else is that a refusal is shown in the engine's
 * own words rather than as an absence, and a log line is not a surface a reader can see.
 */
export interface ProviderMetadataState {
  metadata: ProviderMetadata | null;
  isLoading: boolean;
  /** Why the read failed, in the route's own words, or null when nothing has failed. */
  error: string | null;
  /** Read this connection's declaration again. */
  retry: () => void;
  /**
   * Read the connection's run controls again, where the held answer's `runControls` is `"declared"`, so a run sent
   * after a session opened draws the control that session states. Stable across renders.
   *
   * It resolves at once and sends nothing with no connection, no held answer, or a held answer whose `runControls` is
   * not `"declared"`. Otherwise it posts the first read's payload under the first read's 10 s abort, one request in
   * flight per read key, so a second call while one is in flight answers the same promise. An answer for the read key
   * still current takes `runControls` and the controls (`withRunControls`); a failure, a refused read or an answer
   * for a read key no longer current changes nothing and sets no `error`, since the held answer is still the route's,
   * and a failure logs the hook's warning. It never rejects.
   */
  readRunControls: () => Promise<void>;
}

export function useProviderMetadata(connection: DatabaseConnection | null): ProviderMetadataState {
  const engineCatalog = useEngineCatalog();
  const [metadataState, setMetadata] = useState<ProviderMetadata | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * How many times the reader has asked for the current connection again.
   *
   * A counter rather than a boolean, because a retry that fails must be retryable again. It is
   * part of the READ KEY below rather than a bare effect dependency, so what a settled response
   * is checked against is the exact read that asked for it: without that, a retry issued while
   * the first attempt is still in flight would let the first one's answer stand for it.
   */
  const [attempt, setAttempt] = useState(0);
  const lastReadKey = useRef<string | null>(null);
  /** The connection and the answer held for the read key `lastReadKey` names, as the last commit left them. */
  const heldRef = useRef<{ connection: DatabaseConnection | null; metadata: ProviderMetadata | null }>({
    connection: null,
    metadata: null,
  });
  /** The run controls read in flight, and the read key it was sent for. */
  const controlsRead = useRef<{ key: string; promise: Promise<void> } | null>(null);

  const retry = useCallback(() => setAttempt((previous) => previous + 1), []);

  /**
   * Which read is wanted: one connection as it reaches its database now, one attempt. Null means there is nothing
   * to read.
   *
   * The resolution key is part of it because a declaration may depend on any field that decides where a read goes
   * (a provider answers `resumesBilledCompute` from the connection's own settings), so an edit of the same
   * connection is read again, while a rename, which changes no such field, is not.
   */
  const readKey =
    connection === null
      ? null
      : `${attempt}:${connection.id}:${connectionResolutionKey(connection, declaredFieldNames(engineCatalog, connection.type))}`;

  /**
   * Clear the previous answer for the render readKey changes ON, not the one after.
   *
   * An effect-based reset commits one render late: React runs this component's render
   * with the NEW `connection` prop and the OLD `metadataState` in the same pass, because
   * the reset only happens once the effect below fires after commit. A consumer that
   * reads `metadata` alongside `connection` in that render (`Sidebar` passing both to
   * `ObjectTree`) is handed the new connection's id paired with the previous one's
   * capabilities, and `useTreeNodes` derives the shape of its first read from
   * capabilities alone - so that one render is enough to send a read built for the
   * wrong engine (#846). Calling `setState` here, during render, is React's own escape
   * hatch for exactly this: it discards this render and re-runs the component
   * immediately with the cleared state, so the mismatched pair is never committed.
   */
  const [clearedFor, setClearedFor] = useState(readKey);
  if (clearedFor !== readKey) {
    setClearedFor(readKey);
    setMetadata(null);
    setError(null);
  }

  useEffect(() => {
    if (!connection || readKey === null) {
      lastReadKey.current = null;
      return;
    }

    // Avoid refetching for the same connection, and the same attempt at it.
    if (lastReadKey.current === readKey) {
      return;
    }

    const requestedKey = readKey;
    lastReadKey.current = requestedKey;
    // Callers gate controls on these capabilities (the inline-edit affordance, the
    // maintenance actions), so the previous connection's answer must not stand in
    // for this one while the new answer is in flight - that offers a control the
    // engine rejects. Absent capabilities read as unsupported everywhere. The render
    // above already cleared it for THIS readKey; this also covers a retry of the SAME
    // connection (readKey changes via `attempt`, same connection id) with no extra
    // render-time branch needed.
    setMetadata(null);
    setError(null);
    setIsLoading(true);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    appFetch("/api/db/provider-meta", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // `buildConnectionPayload`, not the connection object: a managed (seed)
      // connection reaches the browser with its credentials stripped, and one
      // defined by `connectionString` alone keeps nothing that identifies a
      // database at all. Posting that object made the route answer 400 for the
      // MongoDB seed, leaving capabilities null - which is what made the schema
      // tree offer SQL labels and generate `SELECT * FROM <collection> LIMIT 50`
      // against MongoDB. The server resolves `seed:<id>` to its own descriptor,
      // exactly as the schema, query and monitoring routes are already called.
      body: JSON.stringify(buildConnectionPayload(connection)),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.ok) return res.json();
        // The route's own sentence, never a rewrite of it, and the status only when the body
        // carries none: a reader acts on "authentication failed for user postgres" and can do
        // nothing at all with "Failed to fetch provider metadata".
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `The connection could not be read (HTTP ${res.status})`);
      })
      // Requests can land out of order, so every settle path checks that this
      // connection is still the selected one before it answers for it. The check
      // is against the ref rather than an effect-cleanup flag on purpose: a
      // cleanup that fires for the SAME connection (React re-running the effect)
      // would otherwise discard the only response, and the id guard above means
      // no refetch would follow.
      .then((data: ProviderMetadata) => {
        if (lastReadKey.current === requestedKey) setMetadata(data);
      })
      .catch((err) => {
        logger.warn("Provider metadata request failed", {
          route: "use-provider-metadata",
          error: err instanceof Error ? err.message : String(err),
        });
        if (lastReadKey.current !== requestedKey) return;
        setMetadata(null);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        clearTimeout(timeoutId);
        if (lastReadKey.current === requestedKey) setIsLoading(false);
      });
  }, [connection, readKey]);

  useEffect(() => {
    heldRef.current = { connection, metadata: metadataState };
  }, [connection, metadataState]);

  const readRunControls = useCallback((): Promise<void> => {
    const key = lastReadKey.current;
    const { connection: held, metadata } = heldRef.current;
    if (key === null || held === null || metadata?.runControls !== "declared") return Promise.resolve();
    if (controlsRead.current?.key === key) return controlsRead.current.promise;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    const promise = appFetch("/api/db/provider-meta", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildConnectionPayload(held)),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`The connection's run controls could not be read (HTTP ${res.status})`);
        const data = (await res.json()) as ProviderMetadata;
        if (lastReadKey.current !== key) return;
        setMetadata((previous) => (previous === null ? previous : withRunControls(previous, data)));
      })
      .catch((err) => {
        logger.warn("Provider metadata request failed", {
          route: "use-provider-metadata",
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        clearTimeout(timeoutId);
        if (controlsRead.current?.key === key) controlsRead.current = null;
      });
    controlsRead.current = { key, promise };
    return promise;
  }, []);

  // Derived, not reset in the effect: with no connection there is nothing to
  // describe and nothing can have failed, and answering null during render costs no
  // extra pass. The state itself is still cleared at request time (see above) so a
  // previous connection's capabilities can never stand in for the one being fetched.
  const noConnection = connection === null;
  return {
    metadata: noConnection ? null : metadataState,
    isLoading,
    error: noConnection ? null : error,
    retry,
    readRunControls,
  };
}

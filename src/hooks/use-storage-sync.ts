"use client";

import { appFetch, heldWorkspaceOwner } from "@/lib/config/base-path";
import { useState, useEffect, useRef, useCallback } from "react";
import {
  storage,
  type StorageConfigResponse,
  type StorageChangeDetail,
  type StorageData,
  STORAGE_COLLECTIONS,
} from "@/lib/storage";
import {
  claimAccountWorkspace,
  keepUnsavedCollections,
  SERVER_MIGRATED_KEY as MIGRATION_FLAG,
  takeUnsavedCollections,
  WORKSPACE_OWNER_KEY,
} from "@/lib/storage/local-storage";
import { registerWorkspaceSync } from "@/lib/storage/sign-out";
import { readSignedInUsername } from "@/lib/storage/workspace-owner";
import { logger } from "@/lib/logger";

const DEBOUNCE_MS = 500;
/** First retry delay after a failed push; doubles per consecutive failure. */
const RETRY_BASE_MS = 1000;
/** Ceiling for the backoff, so a long outage settles into a slow poll. */
const RETRY_MAX_MS = 30_000;
/** Longest refusal message shown; a longer one is cut and ends with "...". */
const MAX_MESSAGE_LENGTH = 300;
/**
 * Shown for a failure of the store (5xx) instead of the server's text, which can name the store's
 * host, port or role.
 */
const STORE_FAILURE_MESSAGE = "The storage server could not save the change. It is retried.";
/** Shown for a push that got no answer. */
const UNREACHABLE_MESSAGE = "The storage server could not be reached. The change is retried.";

interface PushResult {
  ok: boolean;
  retry: boolean;
  message: string;
}

export interface StorageSyncState {
  isServerMode: boolean;
  isSyncing: boolean;
  isReady: boolean;
  lastSyncedAt: Date | null;
  syncError: string | null;
}

/**
 * Write-through cache sync hook.
 * Mounts in Studio.tsx after useAuth.
 *
 * - Discovers storage mode via GET /api/storage/config
 * - In server mode: pulls data on mount, pushes mutations (debounced)
 * - Handles first-login migration from localStorage to server
 * - Binds the browser copy to the signed-in account (server mode): a copy another account
 *   left behind is cleared before anything is migrated, pulled or pushed
 * - Graceful degradation: if server unreachable, localStorage continues
 */
export function useStorageSync(): StorageSyncState {
  const [isServerMode, setIsServerMode] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * The retry timer is NOT the debounce timer.
   *
   * They overlap: a push takes as long as the network does, and the user keeps
   * typing while it is in flight, so by the time a failure comes back the
   * debounce slot usually holds a fresh 500ms timer for whatever they just
   * edited. Sharing one ref made the retry clear that timer and put its own
   * backoff — up to 30s — in its place, so a single failed push could hold a
   * later, unrelated, perfectly healthy edit off the server for half a minute.
   */
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCollectionsRef = useRef<Set<string>>(new Set());
  const blockedCollectionsRef = useRef<Map<string, string>>(new Map());
  /**
   * The collections whose local copy the server has not taken yet and that must survive a reload:
   * each one a push refused, and each one a sign-in found kept. Recorded in the browser copy
   * (`keepUnsavedCollections`) so the next mount pushes them before it pulls, and so a pull never
   * replaces their local copy; a collection leaves the record only when its push lands.
   */
  const keptCollectionsRef = useRef<Set<string>>(new Set());
  const retryDelayRef = useRef(RETRY_BASE_MS);
  const serverModeRef = useRef(false);
  /** The push in flight, so a sign-out can wait for it while the session cookie is still valid. */
  const inFlightRef = useRef<Promise<unknown> | null>(null);
  /**
   * Set while a sign-out is under way and after it: changes are queued but not pushed, and no
   * timer pushes, so nothing pushes the copy once it is cleared. A sign-out that did not happen
   * resets it (`resume`).
   */
  const signingOutRef = useRef(false);
  /**
   * Whether this hook is still mounted. A push that is in flight when the user
   * navigates away resolves AFTER teardown, and the failure branch would arm a
   * timer no cleanup can reach — leaving a dead hook retrying, forever, on a
   * backoff that settles at one request every 30 seconds.
   */
  const mountedRef = useRef(true);

  // Self-reference so a failed flush can schedule the next one without
  // `flushPending` and `schedulePush` depending on each other.
  const flushPendingRef = useRef<() => void>(() => {});

  // ── Push pending collections ──
  const pushPending = useCallback(async (includeBlocked = false) => {
    // Declared inside the flush rather than as its own `useCallback`: it has
    // exactly one caller, and hoisting it only bought this memo a dependency
    // that could never change. It closes over nothing but refs, module-level
    // helpers and stable setters, so a fresh closure per flush costs one
    // allocation per debounce window and can hold nothing stale.
    const pushToServer = async (collection: string, data: unknown): Promise<PushResult> => {
      try {
        const res = await appFetch(`/api/storage/${collection}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: unknown };
          const serverMessage =
            typeof body.error === "string" && body.error.length > 0 ? body.error : `HTTP ${res.status}`;
          logger.warn("StorageSync push failed", { collection, error: serverMessage, status: res.status });
          const message = res.status >= 500 ? STORE_FAILURE_MESSAGE : boundMessage(serverMessage);
          return { ok: false, retry: isRetryableStatus(res.status), message };
        }
        setLastSyncedAt(new Date());
        return { ok: true, retry: false, message: "" };
      } catch (err) {
        logger.warn("StorageSync push failed", { collection, error: err instanceof Error ? err.message : String(err) });
        return { ok: false, retry: true, message: UNREACHABLE_MESSAGE };
      }
    };

    const queued = Array.from(pendingCollectionsRef.current);
    const collections = queued.filter((col) => includeBlocked || !blockedCollectionsRef.current.has(col));
    if (collections.length === 0) return;
    for (const col of collections) pendingCollectionsRef.current.delete(col);

    setIsSyncing(true);
    try {
      const pushes = Promise.all(
        collections.map(async (col) => [col, await pushToServer(col, getCollectionData(col))] as const),
      );
      inFlightRef.current = pushes;
      const outcomes = await pushes;

      const keptBefore = keptCollectionsRef.current.size;
      for (const [col, outcome] of outcomes) {
        if (!outcome.ok) continue;
        blockedCollectionsRef.current.delete(col);
        keptCollectionsRef.current.delete(col);
      }
      let keptChanged = keptCollectionsRef.current.size !== keptBefore;

      const failed = outcomes.filter(([, outcome]) => !outcome.ok);
      const retryFailures = failed.filter(([, outcome]) => outcome.retry);
      const blockedFailures = failed.filter(([, outcome]) => !outcome.retry);

      for (const [col] of retryFailures) pendingCollectionsRef.current.add(col);
      for (const [col, outcome] of blockedFailures) {
        pendingCollectionsRef.current.add(col);
        blockedCollectionsRef.current.set(col, outcome.message);
        keptCollectionsRef.current.add(col);
        keptChanged = true;
      }
      // Written only when this push changed it, so a tab that keeps nothing never touches the
      // record another tab of the same account keeps.
      if (keptChanged) recordKeptCollections(keptCollectionsRef.current);

      const shownFailure = blockedFailures[0] ?? retryFailures[0];
      setSyncError(shownFailure ? shownFailure[1].message : firstBlockedMessage(blockedCollectionsRef.current));

      if (retryFailures.length > 0) {
        // Requeued above regardless, so the write is still recoverable if this
        // hook mounts again; what must not happen is arming a timer after
        // teardown, when nothing is left to clear it.
        if (!mountedRef.current) return;
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        const delay = retryDelayRef.current;
        retryDelayRef.current = Math.min(delay * 2, RETRY_MAX_MS);
        retryTimerRef.current = setTimeout(() => flushPendingRef.current(), delay);
      } else {
        retryDelayRef.current = RETRY_BASE_MS;
      }
    } finally {
      setIsSyncing(false);
    }
  }, []);

  // ── Flush pending collections, unless a sign-out is under way ──
  // Every timer goes through here, so a debounce or retry that fires during or after a sign-out
  // sends nothing; the sign-out's own flush pushes through `pushPending` directly.
  const flushPending = useCallback(async () => {
    if (signingOutRef.current) return;
    await pushPending();
  }, [pushPending]);

  // Filled after commit, never during render: React forbids writing `ref.current`
  // while rendering, and the ref's only reader — the retry timer armed inside
  // `flushPending` — cannot fire before the first commit, so it never sees the
  // placeholder. Keyed on `flushPending` so the ref re-syncs if it ever becomes
  // reactive again.
  useEffect(() => {
    flushPendingRef.current = flushPending;
  }, [flushPending]);

  // ── Schedule debounced push ──
  const schedulePush = useCallback(
    (collection: string) => {
      blockedCollectionsRef.current.delete(collection);
      pendingCollectionsRef.current.add(collection);
      if (signingOutRef.current) return;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        flushPending();
      }, DEBOUNCE_MS);
    },
    [flushPending],
  );

  // ── Pull all data from server → localStorage ──
  /**
   * `owner` is the account the copy was claimed for. Each collection of the answer is written
   * only while the copy still belongs to it, checked again before every write: a sign-out, or
   * another tab claiming the copy for a different account, while the pull was out or between two
   * of its writes, keeps the copy as that left it. A collection still waiting to be pushed keeps
   * its local value.
   */
  const pullFromServer = useCallback(async (owner: string) => {
    setIsSyncing(true);
    try {
      const res = await appFetch("/api/storage");
      if (!res.ok) return;
      const data = (await res.json()) as Partial<StorageData>;

      // Write server data to localStorage (overwrite)
      for (const collection of STORAGE_COLLECTIONS) {
        const value = data[collection];
        if (!isPulled(collection, value) || pendingCollectionsRef.current.has(collection)) continue;
        if (localStorage.getItem(WORKSPACE_OWNER_KEY) !== owner) return;
        writeCollectionToLocal(collection, value);
      }

      setLastSyncedAt(new Date());
      // A refusal of a push before this pull (a sign-in pushes kept collections first) stays shown.
      setSyncError(firstBlockedMessage(blockedCollectionsRef.current));
    } catch (err) {
      logger.warn("StorageSync pull failed", { error: err instanceof Error ? err.message : String(err) });
      setSyncError(UNREACHABLE_MESSAGE);
    } finally {
      setIsSyncing(false);
    }
  }, []);

  // ── Migration: localStorage → server ──
  const migrateToServer = useCallback(async () => {
    if (typeof window === "undefined") return;
    if (localStorage.getItem(MIGRATION_FLAG)) return;

    // Check if localStorage actually has any libredb data to migrate.
    // On a fresh browser, no libredb_* keys exist — skip migration to
    // avoid overwriting server data with empty defaults.
    const hasLocalData = STORAGE_COLLECTIONS.some((col) => localStorage.getItem(`libredb_${col}`) !== null);

    if (!hasLocalData) {
      localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
      return;
    }

    setIsSyncing(true);
    try {
      const allData: Partial<StorageData> = {};
      for (const col of STORAGE_COLLECTIONS) {
        // Only include collections that actually exist in localStorage
        const raw = localStorage.getItem(`libredb_${col}`);
        if (raw !== null) {
          const data = getCollectionData(col);
          if (data !== null && data !== undefined) {
            (allData as Record<string, unknown>)[col] = data;
          }
        }
      }

      if (Object.keys(allData).length === 0) {
        localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
        return;
      }

      const res = await appFetch("/api/storage/migrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(allData),
      });

      if (res.ok) {
        localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
      }
    } catch (err) {
      logger.warn("StorageSync migration failed", { error: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsSyncing(false);
    }
  }, []);

  // ── Lifecycle: one place that owns the timers ──
  // Assigning `true` rather than relying on the ref's initial value is what makes
  // a remount (StrictMode's double-invoke, or a real one) work: the ref survives
  // the teardown that set it false.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  // ── Initialize: discover storage mode ──
  useEffect(() => {
    let cancelled = false;

    async function init() {
      let ready = true;
      try {
        const res = await appFetch("/api/storage/config");
        if (!res.ok || cancelled) return;
        const config = (await res.json()) as StorageConfigResponse;

        if (config.serverMode && !cancelled) {
          // The browser copy belongs to the signed-in account. Without the account's name the
          // copy cannot be matched to it, so it is neither used nor pushed: isReady stays false.
          let username: string;
          try {
            username = await readSignedInUsername();
          } catch (err) {
            ready = false;
            const message = err instanceof Error ? err.message : String(err);
            logger.warn("StorageSync could not read the signed-in account", { error: message });
            setSyncError(message);
            return;
          }
          if (cancelled) return;
          // The page's owner check claimed the copy for another account than the one signed in
          // now: the page reloads, so the check runs again for this one.
          const held = heldWorkspaceOwner();
          if (held !== null && held !== username) {
            ready = false;
            window.location.reload();
            return;
          }

          setIsServerMode(true);
          serverModeRef.current = true;

          // Records `username` as the owner of the copy it keeps or clears.
          claimAccountWorkspace(username);
          // Migration first, then the changes a sign-out of this account could not push, then pull
          await migrateToServer();
          const unsaved = takeUnsavedCollections();
          for (const collection of unsaved) {
            pendingCollectionsRef.current.add(collection);
            keptCollectionsRef.current.add(collection);
          }
          if (unsaved.length > 0) {
            // Recorded again until each push lands, so a reload before then still keeps them.
            recordKeptCollections(keptCollectionsRef.current);
            await pushPending(true);
          }
          if (!cancelled) {
            await pullFromServer(username);
          }
        }
      } catch {
        // Server unreachable — stay in local mode
        logger.debug("Storage server unreachable, staying in local mode");
      } finally {
        if (!cancelled && ready) {
          setIsReady(true);
        }
      }
    }

    void init();
    return () => {
      cancelled = true;
    };
  }, [migrateToServer, pullFromServer, pushPending]);

  // ── Sign-out: push what is pending while the session cookie is still valid ──
  useEffect(() => {
    if (!isServerMode) return;
    return registerWorkspaceSync({
      flush: async () => {
        signingOutRef.current = true;
        const clearTimers = () => {
          if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
          if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        };
        clearTimers();
        await inFlightRef.current;
        // The push awaited above arms a retry when it failed: cleared again, and after this
        // flush's own push for the same reason.
        clearTimers();
        await pushPending(true);
        clearTimers();
        if (pendingCollectionsRef.current.size > 0) {
          // Kept in the copy for this account's next sign-in here, which pushes them first.
          keepUnsavedCollections(Array.from(pendingCollectionsRef.current));
          throw new Error("Unsaved changes could not be saved to server storage");
        }
      },
      resume: () => {
        signingOutRef.current = false;
        // Held here again, so a later sign-in pushes only what still has to survive a reload.
        takeUnsavedCollections();
        recordKeptCollections(keptCollectionsRef.current);
        const held = Array.from(pendingCollectionsRef.current);
        for (const collection of held) schedulePush(collection);
      },
    });
  }, [isServerMode, pushPending, schedulePush]);

  // ── Listen for storage mutations ──
  useEffect(() => {
    if (!isServerMode) return;

    function handleStorageChange(event: Event) {
      const detail = (event as CustomEvent<StorageChangeDetail>).detail;
      if (detail?.collection) {
        schedulePush(detail.collection);
      }
    }

    window.addEventListener("libredb-storage-change", handleStorageChange);
    // Timers are torn down by the lifecycle effect above, not here: a retry can
    // be armed after this effect's cleanup has already run.
    return () => window.removeEventListener("libredb-storage-change", handleStorageChange);
  }, [isServerMode, schedulePush]);

  return { isServerMode, isSyncing, isReady, lastSyncedAt, syncError };
}

// ── Helpers ──

/**
 * A failure of the store (5xx), a timeout and a rate limit are retried, and so is a 401: the session can come back
 * without the collection changing. Every other refusal is final until the collection changes again, a 409 for stored
 * connections that do not parse among them (`StoredConnectionsUnreadable`): its sentence is shown and nothing is resent.
 */
function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 401 || status === 408 || status === 429;
}

function boundMessage(message: string): string {
  return message.length <= MAX_MESSAGE_LENGTH ? message : `${message.slice(0, MAX_MESSAGE_LENGTH - 3)}...`;
}

/** The message of a refused collection, or null when none is refused. */
function firstBlockedMessage(blocked: ReadonlyMap<string, string>): string | null {
  return blocked.values().next().value ?? null;
}

/** Write the kept collections to the browser copy, or remove the record when none is left. */
function recordKeptCollections(kept: ReadonlySet<string>): void {
  if (kept.size > 0) keepUnsavedCollections(Array.from(kept));
  else takeUnsavedCollections();
}

/** Read a collection's current data from the storage facade */
function getCollectionData(collection: string): unknown {
  switch (collection) {
    case "connections":
      return storage.getConnections();
    case "history":
      return storage.getHistory();
    case "saved_queries":
      return storage.getSavedQueries();
    case "schema_snapshots":
      return storage.getSchemaSnapshots();
    case "saved_charts":
      return storage.getSavedCharts();
    case "active_connection_id":
      return storage.getActiveConnectionId();
    case "audit_log":
      return storage.getAuditLog();
    case "masking_config":
      return storage.getMaskingConfig();
    case "threshold_config":
      return storage.getThresholdConfig();
    case "dismissed_seeds":
      return storage.getDismissedSeeds();
    case "favorite_connections":
      return storage.getFavoriteConnectionIds();
    case "connection_order":
      return storage.getConnectionOrder();
    case "connection_groups":
      return storage.getConnectionGroups();
    default:
      return null;
  }
}

/**
 * Whether the pull writes a collection the server answered: one it holds a value for, and
 * `active_connection_id` also when that value is null (the account has no active connection).
 */
function isPulled(collection: string, value: unknown): boolean {
  return collection === "active_connection_id" ? value !== undefined : Boolean(value);
}

/** Write server data directly to localStorage via storage key */
function writeCollectionToLocal(collection: string, data: unknown): void {
  const key = `libredb_${collection}`;
  if (data === null || data === undefined) {
    localStorage.removeItem(key);
  } else if (typeof data === "string") {
    localStorage.setItem(key, data);
  } else {
    localStorage.setItem(key, JSON.stringify(data));
  }
}

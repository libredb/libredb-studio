"use client";

import { appFetch } from "@/lib/config/base-path";
import { useState, useEffect, useRef, useCallback } from "react";
import { storage, type StorageChangeDetail, type StorageData, STORAGE_COLLECTIONS } from "@/lib/storage";
import {
  addUnsavedCollections,
  dropCollections,
  getKey,
  holdsServerRows,
  isPulledAfter,
  type OwnerMove,
  type OwnerRefusalReason,
  recordOwnerRefusal,
  recordedConnections,
  recordPulledMove,
  removeUnsavedCollections,
  takeUnsavedCollections,
  takeUnshownRefusals,
  unsentCollections,
  WORKSPACE_OWNER_KEY,
  writeCollection,
} from "@/lib/storage/local-storage";
import type { RefusedConnection } from "@/lib/storage/types";
import { joinServerRows, withRecordedConnections } from "@/lib/storage/join-copy";
import { registerWorkspaceSync } from "@/lib/storage/sign-out";
import type { SessionOwnerState } from "@/lib/storage/session-owner";
import { ASK_AGAIN_FIRST_MS, ASK_AGAIN_MAX_MS, readStorageOwnerState } from "@/lib/storage/workspace-owner";
import { logger } from "@/lib/logger";
import { storageHoldSentence } from "@/lib/storage/hold-sentences";
import { useWorkspaceClaim } from "@/hooks/use-workspace-claim";

const DEBOUNCE_MS = 500;
/** Longest refusal message shown; a longer one is cut and ends with "...". */
const MAX_MESSAGE_LENGTH = 300;
/**
 * Shown for a failure of the store (5xx) instead of the server's text, which can name the store's
 * host, port or role.
 */
const STORE_FAILURE_MESSAGE = "The storage server could not save the change. It is retried.";
/** Shown for a push that got no answer. */
const UNREACHABLE_MESSAGE = "The storage server could not be reached. The change is retried.";
/** Added to the message of a push that was refused when the browser could not record the change either. */
const NOT_RECORDED_MESSAGE =
  "This browser could not record it for the next load: keep this page open until it is saved.";
/** What a storage route answers instead of a write while it keeps nothing for the caller (src/lib/storage/owner-refusal.ts). */
const OWNER_REFUSALS: Readonly<Record<string, OwnerRefusalReason>> = {
  STORAGE_OWNER_PENDING: "pending",
  STORAGE_OWNER_ISSUER: "issuer",
};

interface PushResult {
  ok: boolean;
  retry: boolean;
  message: string;
  /** Set when the server keeps nothing for this account yet. */
  hold?: OwnerRefusalReason;
  /** Set when the server took the connections list without these. */
  refused?: readonly RefusedConnection[];
}

/** A hold for what the server says, or does not say, of the account's saved work. */
interface OwnerHold {
  reason: OwnerRefusalReason | "unread" | "ready";
  /** The earlier keys the user waits for; empty when the server has not named them. */
  legacyKeys: string[];
  /** Set on `unread` and `ready` for a copy that never held the server's rows: of its changes, only new entries will be kept. */
  addsOnly?: true;
}

/**
 * Why the browser copy is held: nothing is pushed or pulled. `unread` is the one that ends by itself: the server did not
 * say whose the user's earlier rows are, or did not hand over the rows that a copy that never held them, or one with
 * connections recorded by themselves, needs first, and is asked again. `ready` follows it for such a copy once the
 * server answers: the next load adds the copy, or those connections, to the rows.
 * `failed` is a step of opening the copy that threw, with the browser's message: only a reload ends it, and on a full
 * browser storage only once room was made.
 */
export type StorageHold = OwnerHold | { reason: "failed"; error: string; storageFull: boolean };

/** Whether the server took every change this browser holds for it (`flush`), or the error that kept one back. */
export type StorageFlushResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** How a copy that has held the server's rows is held while the server does not answer: its changes are sent later. */
const UNREAD_HOLD: OwnerHold = { reason: "unread", legacyKeys: [] };
/** The same for a copy that never held them: the next load joins it with the rows. */
const UNREAD_ADDS_HOLD: OwnerHold = { reason: "unread", legacyKeys: [], addsOnly: true };
/** How a copy that has held the server's rows is held once they can be read: the next load sends its changes. */
const READY_HOLD: OwnerHold = { reason: "ready", legacyKeys: [] };
/** The same for a copy that never held them: the next load joins it with the rows. */
const READY_ADDS_HOLD: OwnerHold = { reason: "ready", legacyKeys: [], addsOnly: true };

export interface StorageSyncState {
  isServerMode: boolean;
  isSyncing: boolean;
  isReady: boolean;
  /** Whether this page read the server's rows, which a failed pull leaves false. Always true outside server mode. */
  hasServerRows: boolean;
  lastSyncedAt: Date | null;
  syncError: string | null;
  hold: StorageHold | null;
  /** The earlier keys that belong to another account, on the one load that tells the user. */
  refusedKeys: string[];
  /**
   * The connections the server did not store from the list it was sent last, each with the sentence that says why. The
   * others of that list are stored, so this is no `syncError`.
   */
  refusedConnections: readonly RefusedConnection[];
  /** Asks the server again whether the copy is still held, and reloads the page when only a load can end the hold. */
  checkHold: () => Promise<void>;
  /**
   * Pushes every pending change now, after the push in flight, and answers once the server took each one or with the
   * error of the push that failed. Outside server mode it sends nothing; while the copy is held it sends nothing and
   * answers the hold. A start on a user's own connection awaits it, so the server opens the copy the browser shows, and
   * names it in `connectionId`: when the server did not store that connection, the answer is its error.
   */
  flush: (connectionId?: string) => Promise<StorageFlushResult>;
}

/**
 * Write-through cache sync hook.
 * Mounts in Studio.tsx, under `WorkspaceOwnerGate`.
 *
 * - Takes the storage mode and the signed-in account from the claim the page's gate rendered it for
 *   (`useWorkspaceClaim`): the page reads GET /api/storage/config each time it opens, and this hook never reads it
 * - In server mode: pulls data on mount, pushes mutations (debounced)
 * - Asks whose the user's earlier rows are before any of that, and holds the copy while they wait
 *   for a decision; once they moved, a copy that was not pulled after the move is replaced by them
 * - Sends nothing of a copy that has not held the account's server rows (`holdsServerRows`): it pulls first, what it
 *   holds that the server never took is added to the rows (`joinServerRows`), and a first pull that fails holds it
 * - Takes a connections list the server stored in part (422 `CONNECTIONS_PARTLY_STORED`) as saved, names the connections
 *   it did not store (`refusedConnections`), and records each of them the server holds no version of: the next load
 *   reads the server's list, puts them in and sends it again, and one that cannot read it holds the copy
 * - Records every change as unsaved while the copy is held, from the first render, and holds the copy with the
 *   browser's message when a step of opening it throws
 *
 * In server mode a load runs in this order: the gate claims the copy for the signed-in account
 * (src/lib/storage/workspace-owner.ts), then this hook asks GET /api/storage/owner whether the copy is held. A copy that
 * has held the server's rows then pushes what an earlier sign-out kept, pulls GET /api/storage and sends the connections recorded by
 * themselves with what it read; any other copy pulls
 * first and then pushes what it adds. After that each collection the facade reports changed is pushed, DEBOUNCE_MS
 * after the last change, with PUT /api/storage/[collection]. localStorage stays the only source the components read.
 */
export function useStorageSync(): StorageSyncState {
  const claim = useWorkspaceClaim();
  const isServerMode = claim.mode === "server";
  const [isSyncing, setIsSyncing] = useState(false);
  // Outside server mode nothing is read before the copy is used.
  const [isReady, setIsReady] = useState(!isServerMode);
  const [hasServerRows, setHasServerRows] = useState(!isServerMode);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [hold, setHold] = useState<StorageHold | null>(null);
  const [refusedKeys, setRefusedKeys] = useState<string[]>([]);
  const [refusedConnections, setRefusedConnections] = useState<readonly RefusedConnection[]>([]);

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
  /** The connections of `refusedConnections`, for a flush and a load that ask about one of them. */
  const refusedConnectionsRef = useRef<readonly RefusedConnection[]>([]);
  /** How many pushes carried the connections list, and which of them the newest answer taken was to. */
  const listsSentRef = useRef(0);
  const listAnsweredRef = useRef(0);
  /** `NOT_RECORDED_MESSAGE` while the browser could not write what the last push left to send, or null. */
  const notRecordedRef = useRef<string | null>(null);
  /**
   * The connections the server holds no version of and the browser could not record either: the next load would not know
   * of them. Every later write of the record takes those the copy still holds along, until one succeeds.
   */
  const unrecordedRef = useRef<readonly string[]>([]);
  /**
   * The collections whose local copy the server has not taken yet and that must survive a reload: each one a push was
   * refused for with no retry, each one changed under a hold or left unsent by a sign-out, and each one a load found
   * recorded. Recorded in the browser copy (`addUnsavedCollections`) so the next mount pushes them before it pulls, and
   * so a pull never replaces their local copy; a collection leaves the record only when a push of it lands, from any tab.
   */
  const keptCollectionsRef = useRef<Set<string>>(new Set());
  const retryDelayRef = useRef(ASK_AGAIN_FIRST_MS);
  /** The push in flight, so a sign-out can wait for it while the session cookie is still valid. */
  const inFlightRef = useRef<Promise<unknown> | null>(null);
  /** The collections of each push that is out. Two can be, since a debounce does not wait for the one before it. */
  const pushesOutRef = useRef<Set<readonly string[]>>(new Set());
  /** The collections whose copy is newer than the answer of the pull that is out: waiting, out or changed since. */
  const aheadOfPullRef = useRef<Set<string>>(new Set());
  /**
   * Set while a sign-out is under way and after it: changes are queued but not pushed, and no
   * timer pushes, so nothing pushes the copy once it is cleared. A sign-out that did not happen
   * resets it (`resume`).
   */
  const signingOutRef = useRef(false);
  /**
   * Why nothing may be sent, or null once the server said the account's storage is ready. It starts
   * as `asking`, since until that answer a push could replace rows that are about to come back.
   */
  const holdRef = useRef<StorageHold["reason"] | "asking" | null>("asking");
  /** The hold the notice shows, for the answer of a flush while `holdRef` is set; an unread one while it is `asking`. */
  const shownHoldRef = useRef<StorageHold>(UNREAD_HOLD);
  /**
   * Whether the lists this page shows were read from a copy that held the server's rows. A page opened before the first
   * pull shows a copy without them, and a list it saves whole would replace them, also once another tab has joined them.
   */
  const shownRowsRef = useRef(false);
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
  // The same for an owner read that fails again.
  const askAgainRef = useRef<() => void>(() => {});

  const clearTimers = useCallback(() => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
  }, []);

  // ── Retry: one timer for both, since nothing is pushed while the owner is unread ──
  const armRetry = useCallback((retry: () => void) => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    // Not after teardown and not during a sign-out, when nothing is left to clear the timer.
    if (!mountedRef.current || signingOutRef.current) return;
    const delay = retryDelayRef.current;
    retryDelayRef.current = Math.min(delay * 2, ASK_AGAIN_MAX_MS);
    retryTimerRef.current = setTimeout(retry, delay);
  }, []);

  // ── Record a push: what landed leaves the record, and the connections the server did not store enter it ──
  /** Answers whether the browser could write it. `notRecordedRef` says so until a write succeeds. */
  const recordPush = useCallback((landed: readonly string[]): boolean => {
    if (unrecordedRef.current.length > 0) {
      // Another tab may have deleted one since: nothing of it is left to send.
      const listed = new Set(storage.getConnections().map((connection) => connection?.id));
      unrecordedRef.current = unrecordedRef.current.filter((id) => listed.has(id));
    }
    try {
      // Whichever tab recorded it: the copy is shared, and the server now holds what it holds.
      removeUnsavedCollections(landed, unrecordedRef.current);
      unrecordedRef.current = [];
      notRecordedRef.current = null;
      return true;
    } catch (err) {
      // A full browser storage. The record is as it was before.
      logger.error("StorageSync could not record the changes to send at the next load", err);
      notRecordedRef.current = NOT_RECORDED_MESSAGE;
      return false;
    }
  }, []);

  // ── Hold the copy: nothing is sent until the hold ends, in place for `unread` and by a load for the others ──
  const holdCopy = useCallback(
    (next: OwnerHold) => {
      holdRef.current = next.reason;
      shownHoldRef.current = next;
      clearTimers();
      recordOwnerRefusal(next.reason === "unread" || next.reason === "ready" ? null : next.reason);
      // Named in the copy, so a reload that does not replace the copy pushes them.
      for (const collection of takeUnsavedCollections()) pendingCollectionsRef.current.add(collection);
      for (const collection of pendingCollectionsRef.current) keptCollectionsRef.current.add(collection);
      addUnsavedCollections(Array.from(keptCollectionsRef.current));
      if (notRecordedRef.current !== null) recordPush([]);
      blockedCollectionsRef.current.clear();
      setSyncError(notRecordedRef.current);
      setHold(next);
      if (next.reason === "unread") armRetry(() => askAgainRef.current());
    },
    [armRetry, clearTimers, recordPush],
  );

  // ── Hold the copy for good: a step of opening it threw, and the same step would throw again ──
  // The browser may refuse the write of the record the way it refused that step, so nothing here waits on it.
  const failStart = useCallback(
    (err: unknown) => {
      const failed: StorageHold = {
        reason: "failed",
        error: boundMessage(err instanceof Error ? err.message : String(err)),
        storageFull: isStorageFull(err),
      };
      holdRef.current = failed.reason;
      shownHoldRef.current = failed;
      clearTimers();
      try {
        // A change that waited for its push is recorded as one made under the hold is, since this page sends it no more.
        addUnsavedCollections(Array.from(pendingCollectionsRef.current));
      } catch (refusal) {
        logger.error("StorageSync could not record the changes to send at the next load", refusal);
      }
      setSyncError(notRecordedRef.current);
      setHold(failed);
      logger.error("StorageSync could not open this browser's copy", err);
    },
    [clearTimers],
  );

  // ── Push pending collections ──
  const pushPending = useCallback(
    /** Answers the message of the first push that failed, or null when the server took every one. */
    async (includeBlocked = false): Promise<string | null> => {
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
            const body = (await res.json().catch(() => ({}))) as {
              error?: unknown;
              code?: unknown;
              refused?: unknown;
            };
            if (res.status === 422 && body.code === "CONNECTIONS_PARTLY_STORED" && Array.isArray(body.refused)) {
              setLastSyncedAt(new Date());
              return { ok: true, retry: false, message: "", refused: body.refused as RefusedConnection[] };
            }
            const serverMessage =
              typeof body.error === "string" && body.error.length > 0 ? body.error : `HTTP ${res.status}`;
            logger.warn("StorageSync push failed", { collection, error: serverMessage, status: res.status });
            const message = res.status >= 500 ? STORE_FAILURE_MESSAGE : boundMessage(serverMessage);
            return {
              ok: false,
              retry: isRetryableStatus(res.status),
              message,
              hold: OWNER_REFUSALS[String(body.code)],
            };
          }
          setLastSyncedAt(new Date());
          return { ok: true, retry: false, message: "" };
        } catch (err) {
          logger.warn("StorageSync push failed", {
            collection,
            error: err instanceof Error ? err.message : String(err),
          });
          return { ok: false, retry: true, message: UNREACHABLE_MESSAGE };
        }
      };

      const queued = Array.from(pendingCollectionsRef.current);
      const collections = queued.filter((col) => includeBlocked || !blockedCollectionsRef.current.has(col));
      if (collections.length === 0) return null;
      for (const col of collections) pendingCollectionsRef.current.delete(col);

      setIsSyncing(true);
      pushesOutRef.current.add(collections);
      const whenSent = copyValues(collections);
      const listSent = collections.includes("connections") ? ++listsSentRef.current : 0;
      try {
        const pushes = Promise.all(
          collections.map(async (col) => [col, await pushToServer(col, getCollectionData(col))] as const),
        );
        inFlightRef.current = pushes;
        const outcomes = await pushes;

        const landed: string[] = [];
        for (const [col, outcome] of outcomes) {
          if (!outcome.ok) continue;
          blockedCollectionsRef.current.delete(col);
          // Changed since, in this tab or another: still recorded, until a push of that change lands.
          if (localStorage.getItem(getKey(col)) !== whenSent.get(col)) continue;
          keptCollectionsRef.current.delete(col);
          landed.push(col);
        }
        const list = outcomes.find(([col, outcome]) => col === "connections" && outcome.ok)?.[1];
        // Two pushes can be out at once: what a newer list was answered says more than this answer to an older one.
        if (list !== undefined && listSent > listAnsweredRef.current) {
          listAnsweredRef.current = listSent;
          refusedConnectionsRef.current = list.refused ?? [];
          setRefusedConnections(refusedConnectionsRef.current);
          // Of the others the server keeps the version it has, and the next load takes that one.
          unrecordedRef.current = refusedConnectionsRef.current.filter(({ stored }) => !stored).map(({ id }) => id);
        }
        if (landed.length > 0 || unrecordedRef.current.length > 0) recordPush(landed);

        const failed = outcomes.filter(([, outcome]) => !outcome.ok);
        const refusal = failed.find(([, outcome]) => outcome.hold !== undefined)?.[1].hold;
        if (refusal !== undefined) {
          // A sign-in in another tab made the offer after this page was ready.
          for (const [col] of failed) pendingCollectionsRef.current.add(col);
          holdCopy({ reason: refusal, legacyKeys: [] });
          return failed[0][1].message;
        }
        const retryFailures = failed.filter(([, outcome]) => outcome.retry);
        const blockedFailures = failed.filter(([, outcome]) => !outcome.retry);

        for (const [col] of failed) pendingCollectionsRef.current.add(col);
        let notRecorded = "";
        if (blockedFailures.length > 0) {
          // Recorded at each refusal, since another tab can have taken it out meanwhile. A failure that is retried stays
          // with this page: the next load would send the whole collection before it reads what another computer saved.
          const refused = blockedFailures.map(([col]) => col);
          for (const col of refused) keptCollectionsRef.current.add(col);
          try {
            addUnsavedCollections(refused);
          } catch (err) {
            // A full browser storage: only this page knows of the change.
            logger.error("StorageSync could not record the changes to send at the next load", err);
            notRecorded = ` ${NOT_RECORDED_MESSAGE}`;
          }
        }
        const refusals = new Map(blockedFailures.map(([col, { message }]) => [col, `${message}${notRecorded}`]));
        for (const [col, message] of refusals) blockedCollectionsRef.current.set(col, message);
        setSyncError(
          firstBlockedMessage(refusals) ??
            retryFailures[0]?.[1].message ??
            firstBlockedMessage(blockedCollectionsRef.current) ??
            notRecordedRef.current,
        );

        if (retryFailures.length > 0) {
          // Requeued above regardless, so the write is still recoverable if this
          // hook mounts again.
          armRetry(() => flushPendingRef.current());
        } else {
          retryDelayRef.current = ASK_AGAIN_FIRST_MS;
        }
        return (blockedFailures[0] ?? retryFailures[0])?.[1].message ?? null;
      } finally {
        pushesOutRef.current.delete(collections);
        setIsSyncing(false);
      }
    },
    [armRetry, holdCopy, recordPush],
  );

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
      aheadOfPullRef.current.add(collection);
      if (signingOutRef.current) return;
      if (holdRef.current !== null) {
        // Recorded at once, so a page closed under the hold does not lose the change.
        keptCollectionsRef.current.add(collection);
        addUnsavedCollections([collection]);
        return;
      }
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        flushPending();
      }, DEBOUNCE_MS);
    },
    [flushPending],
  );

  // ── Flush now: a start on a user's own connection waits for the server to take the copy ──
  const flush = useCallback(
    async (connectionId?: string): Promise<StorageFlushResult> => {
      if (!isServerMode) return { ok: true };
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      await inFlightRef.current;
      // Read after the push in flight, which can be refused into a hold.
      if (holdRef.current !== null) return { ok: false, error: storageHoldSentence(shownHoldRef.current) };
      // Refused collections included: a start may not run on a copy the server refused.
      const failure = await pushPending(true);
      if (failure !== null) return { ok: false, error: failure };
      const refused = refusedConnectionsRef.current.find(({ id }) => id === connectionId);
      return refused === undefined ? { ok: true } : { ok: false, error: refused.message };
    },
    [isServerMode, pushPending],
  );

  // ── First pull: the copy takes the server's rows, and what it holds unsent is added to them ──
  /**
   * With `move` the user's earlier rows have come back and replace the copy, changes waiting to be pushed included.
   * Answers whether the copy holds the rows now: false when the server did not hand them over, or when the copy is no
   * longer the account's (`owner`). Nothing is sent until the caller opens the copy.
   */
  const takeServerRows = useCallback(async (owner: string, move: OwnerMove | null): Promise<boolean> => {
    setIsSyncing(true);
    try {
      const rows = await readServerRows();
      if (rows === null || localStorage.getItem(WORKSPACE_OWNER_KEY) !== owner) return false;
      // When another tab took them meanwhile, these rows are older than what it may have pushed since.
      if (move === null ? !holdsServerRows() : !isPulledAfter(move)) {
        if (move !== null) dropCollections();
        if (!joinServerRows(rows)) return false;
        if (move !== null) recordPulledMove(move);
      }
      // Only what the copy adds is still to be sent, and a sign-out before `openCopy` sends it has to find it here.
      pendingCollectionsRef.current = new Set(unsentCollections());
      keptCollectionsRef.current = new Set(unsentCollections());
      setLastSyncedAt(new Date());
      setHasServerRows(true);
      return true;
    } finally {
      setIsSyncing(false);
    }
  }, []);

  // ── Pull all data from server → localStorage, for a copy that has held the server's rows ──
  /**
   * Each collection of the answer is written only while the copy still belongs to `owner`, checked again before every
   * write: a sign-out, or another tab claiming the copy for a different account, while the pull was out or between two of
   * its writes, keeps the copy as that left it. A collection whose copy may be newer than the answer keeps its local
   * value: one this tab had waiting or out when the pull was sent, and one changed since, in any tab. A change another
   * tab had not sent yet at that moment is not known here, and is replaced. A connections list that is recorded
   * unsent is kept too, as a push the browser could not record leaves it, and of one that is not, each connection
   * recorded by itself. Answers whether the server's rows were read and the copy is still the account's. Throws the
   * browser's error when its storage is full for a row while a connection is recorded by itself, so a start ends in
   * `failStart`.
   */
  const pullFromServer = useCallback(async (owner: string): Promise<boolean> => {
    setIsSyncing(true);
    aheadOfPullRef.current = new Set([...pendingCollectionsRef.current, ...[...pushesOutRef.current].flat()]);
    // Another tab's change dispatches no event here, so it shows only as another value.
    const whenSent = copyValues(STORAGE_COLLECTIONS);
    try {
      const res = await appFetch("/api/storage");
      if (!res.ok) return false;
      const data = (await res.json()) as Partial<StorageData>;
      for (const collection of STORAGE_COLLECTIONS) {
        const value = data[collection];
        if (!isPulled(collection, value) || aheadOfPullRef.current.has(collection)) continue;
        if (localStorage.getItem(getKey(collection)) !== whenSent.get(collection)) continue;
        if (localStorage.getItem(WORKSPACE_OWNER_KEY) !== owner) return false;
        if (collection === "connections" && unsentCollections().includes(collection)) continue;
        const recorded = collection === "connections" ? recordedConnections() : null;
        writeCollection(collection, recorded === null ? value : withRecordedConnections(value, recorded));
      }
      setLastSyncedAt(new Date());
      setHasServerRows(true);
      // A refusal of a push before this pull (a sign-in pushes kept collections first) stays shown.
      setSyncError(firstBlockedMessage(blockedCollectionsRef.current) ?? notRecordedRef.current);
      return true;
    } catch (err) {
      // Only then: such a page is held until a load has read the list, so without it each load would be held again and
      // the notice would name the server. A page with none recorded stays open on the copy it has.
      if (isStorageFull(err) && recordedConnections() !== null) throw err;
      logger.warn("StorageSync pull failed", { error: err instanceof Error ? err.message : String(err) });
      setSyncError(notRecordedRef.current ?? UNREACHABLE_MESSAGE);
      return false;
    } finally {
      setIsSyncing(false);
    }
  }, []);

  // ── Send the connections recorded by themselves, in the list the pull just put them into ──
  const sendRecordedConnections = useCallback(
    async (owner: string, recorded: readonly unknown[]): Promise<void> => {
      // Also with none of them left in the copy: the push writes the record anew.
      pendingCollectionsRef.current.add("connections");
      await pushPending();
      if (pendingCollectionsRef.current.has("connections")) return;
      const refused = new Set<unknown>(refusedConnectionsRef.current.map(({ id }) => id));
      // The page may hold one that is stored now as the sealed text an earlier read handed it.
      if (recorded.some((connection) => !refused.has((connection as { id?: unknown } | null)?.id))) {
        await pullFromServer(owner);
      }
    },
    [pullFromServer, pushPending],
  );

  // ── Open the copy: release the hold, then push the changes the server has not taken ──
  const openCopy = useCallback(async (): Promise<void> => {
    holdRef.current = null;
    recordOwnerRefusal(null);
    setHold(null);
    retryDelayRef.current = ASK_AGAIN_FIRST_MS;
    const unsaved = takeUnsavedCollections();
    for (const collection of unsaved) {
      pendingCollectionsRef.current.add(collection);
      keptCollectionsRef.current.add(collection);
    }
    if (pendingCollectionsRef.current.size > 0) {
      // Recorded again until each push lands, so a reload before then still keeps them.
      addUnsavedCollections(Array.from(keptCollectionsRef.current));
      if (!signingOutRef.current) await pushPending(true);
    }
  }, [pushPending]);

  // ── Lifecycle: one place that owns the timers ──
  // Assigning `true` rather than relying on the ref's initial value is what makes
  // a remount (StrictMode's double-invoke, or a real one) work: the ref survives
  // the teardown that set it false.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimers();
    };
  }, [clearTimers]);

  // ── Start: in server mode, ask whose the earlier rows are, then open the copy and pull ──
  useEffect(() => {
    if (claim.mode !== "server") return;
    const { owner } = claim;
    let cancelled = false;

    async function start() {
      try {
        shownRowsRef.current = holdsServerRows();
        shownHoldRef.current = unreadHold();
        // Known from the first request on, so a sign-out before it answers keeps them.
        for (const collection of unsentCollections()) {
          pendingCollectionsRef.current.add(collection);
          keptCollectionsRef.current.add(collection);
        }
        const { hold: ownerHold, claims } = await readHold();
        if (cancelled) return;
        // Nothing is sent once a sign-out is under way; one that does not happen asks again (`resume`).
        if (ownerHold !== null || signingOutRef.current) {
          holdCopy(ownerHold ?? unreadHold());
          return;
        }
        const move = moveToPull(claims);
        if (move === null && holdsServerRows()) {
          shownRowsRef.current = true;
          setRefusedKeys(newlyRefusedKeys(claims));
          // Read first: a push of the whole list, which `openCopy` may send, records anew and needs no second one.
          const recorded = recordedConnections();
          await openCopy();
          if (cancelled) return;
          const read = await pullFromServer(owner);
          if (cancelled || recorded === null) return;
          if (!read || signingOutRef.current) {
            // They go only in a list that was just read, which this page cannot write under what it shows: a load does.
            holdCopy(unreadHold());
            return;
          }
          await sendRecordedConnections(owner, recorded);
        } else {
          const taken = await takeServerRows(owner, move);
          if (cancelled) return;
          if (!taken) {
            holdCopy(unreadHold());
            return;
          }
          shownRowsRef.current = true;
          setRefusedKeys(newlyRefusedKeys(claims));
          await openCopy();
        }
      } catch (err) {
        if (!cancelled) failStart(err);
      } finally {
        if (!cancelled) setIsReady(true);
      }
    }

    void start();
    return () => {
      cancelled = true;
    };
  }, [claim, failStart, holdCopy, openCopy, pullFromServer, sendRecordedConnections, takeServerRows]);

  // ── Ask again ──
  // A hold ends in place only from `unread`, on a page that shows a copy with the server's rows and has no connection
  // recorded by itself: nothing is written under the open page then. Every other way out is a reload, so each component
  // reads the copy as that load left it, and a recorded connection is sent in a list that load read.
  const askAgain = useCallback(async () => {
    try {
      const { hold: next, claims } = await readHold();
      // A page that is gone, a sign-out under way (`resume` asks again) or an answer to another ask that came first.
      if (!mountedRef.current || signingOutRef.current || holdRef.current === null) return;
      if (next !== null) {
        holdCopy(next);
      } else if (holdRef.current !== "unread") {
        window.location.reload();
      } else if (moveToPull(claims) !== null) {
        holdCopy({ reason: "moved", legacyKeys: [] });
      } else {
        if (shownRowsRef.current && recordedConnections() === null) {
          setRefusedKeys(newlyRefusedKeys(claims));
          await openCopy();
          return;
        }
        const rows = await readServerRows();
        if (!mountedRef.current || signingOutRef.current || holdRef.current !== "unread") return;
        holdCopy(rows === null ? unreadHold() : holdsServerRows() ? READY_HOLD : READY_ADDS_HOLD);
      }
    } catch (err) {
      failStart(err);
    }
  }, [failStart, holdCopy, openCopy]);

  useEffect(() => {
    askAgainRef.current = () => void askAgain();
  }, [askAgain]);

  const checkHold = useCallback(async () => {
    // Only a load ends these: rows this page does not show, or a step of opening the copy that would throw again.
    if (holdRef.current === "moved" || holdRef.current === "ready" || holdRef.current === "failed") {
      window.location.reload();
      return;
    }
    await askAgain();
  }, [askAgain]);

  // ── Sign-out: push what is pending while the session cookie is still valid ──
  useEffect(() => {
    if (!isServerMode) return;
    return registerWorkspaceSync({
      flush: async () => {
        signingOutRef.current = true;
        clearTimers();
        await inFlightRef.current;
        // The push awaited above arms a retry when it failed: cleared again, and after this
        // flush's own push for the same reason.
        clearTimers();
        if (holdRef.current === null) await pushPending(true);
        clearTimers();
        // The server never takes these changes, so they end with the copy, as the notice says.
        const held = holdRef.current;
        if (held === "pending" || held === "issuer" || held === "moved") return;
        // The browser may have room by now; while it has none, the copy is the only place these connections are in.
        const recorded = unrecordedRef.current.length === 0 || recordPush([]);
        if (recorded && pendingCollectionsRef.current.size === 0) return;
        // Kept in the copy for this account's next sign-in here, which pushes them first.
        for (const collection of pendingCollectionsRef.current) keptCollectionsRef.current.add(collection);
        addUnsavedCollections(Array.from(pendingCollectionsRef.current));
        throw new Error("Unsaved changes could not be saved to server storage");
      },
      resume: () => {
        signingOutRef.current = false;
        // The sign-out may have recorded what the browser could not before.
        setSyncError((shown) => (shown === NOT_RECORDED_MESSAGE ? notRecordedRef.current : shown));
        const held = Array.from(pendingCollectionsRef.current);
        for (const collection of held) schedulePush(collection);
        if (holdRef.current === "unread") armRetry(() => askAgainRef.current());
      },
    });
  }, [armRetry, clearTimers, isServerMode, pushPending, recordPush, schedulePush]);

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

  return {
    isServerMode,
    isSyncing,
    isReady,
    hasServerRows,
    lastSyncedAt,
    syncError,
    hold,
    refusedKeys,
    refusedConnections,
    checkHold,
    flush,
  };
}

// ── Helpers ──

/** The hold of a copy whose server rows cannot be read yet, which says what becomes of the changes made meanwhile. */
function unreadHold(): OwnerHold {
  return holdsServerRows() ? UNREAD_HOLD : UNREAD_ADDS_HOLD;
}

/** Whether a write failed because this site's browser storage is full. Firefox has a name of its own for it. */
function isStorageFull(err: unknown): boolean {
  return err instanceof Error && (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED");
}

/**
 * Whether the copy is held, and the user's claims. A read that fails holds it as well: without the answer nothing says
 * that a push would not replace rows that are about to come back.
 */
async function readHold(): Promise<{ hold: OwnerHold | null; claims: SessionOwnerState["claims"] }> {
  try {
    const { state, claims } = await readStorageOwnerState();
    if (state === "ready") return { hold: null, claims };
    const waiting = claims.filter((claim) => claim.state === "pending");
    return { hold: { reason: state, legacyKeys: waiting.map(({ legacyKey }) => legacyKey) }, claims };
  } catch (err) {
    logger.warn("StorageSync could not read the storage owner", {
      error: err instanceof Error ? err.message : String(err),
    });
    return { hold: unreadHold(), claims: [] };
  }
}

/** The user's move when this browser's copy was not pulled after it, so the rows that came back replace the copy. */
function moveToPull(claims: SessionOwnerState["claims"]): OwnerMove | null {
  const move = claims.find(({ state }) => state === "moved");
  return move === undefined || isPulledAfter(move) ? null : move;
}

/**
 * The earlier keys found to belong to another account that this browser has not told its user about yet, recorded as
 * told: read only where the copy opens, since a hold's notice takes the place of the line that tells them.
 */
function newlyRefusedKeys(claims: SessionOwnerState["claims"]): string[] {
  return takeUnshownRefusals(claims.filter(({ state }) => state === "refused")).map(({ legacyKey }) => legacyKey);
}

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

/** What the browser copy holds for these collections now, to find out later which changed since, in any tab. */
function copyValues(collections: readonly string[]): ReadonlyMap<string, string | null> {
  return new Map(collections.map((name) => [name, localStorage.getItem(getKey(name))]));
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

/** The account's rows, from GET /api/storage, or null when the server did not hand them over. */
async function readServerRows(): Promise<Partial<StorageData> | null> {
  try {
    const res = await appFetch("/api/storage");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Partial<StorageData>;
  } catch (err) {
    logger.warn("StorageSync first pull failed", { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

import { randomUUID } from "node:crypto";
import { transactionKey } from "@/lib/api/transaction-records";
import { providerOwner } from "@/lib/db/provider-cache-key";
import type { EngineConnection } from "@/lib/db/server-catalog";

/**
 * In-process session coordinator across `POST /api/db/schema-migration`, `POST /api/db/transaction`,
 * `POST /api/db/query`, and `POST /api/db/multi-query`.
 *
 * Stored on `globalThis` under a registered symbol so Next.js route bundles compiled apart share the same
 * coordination table within the process, matching `transaction-records.ts` and `run-confirmation-token.ts`.
 * Free of Next.js, governance, and query-event imports so it cannot leak server-only boundaries.
 */
const SESSION_EXCLUSIVITY_KEY = Symbol.for("libredb-studio.session-exclusivity");

export interface ExclusiveSessionHolder {
  readonly id: string;
  readonly principal: string;
  readonly startedAt: number;
}

interface SessionActivity {
  exclusive: ExclusiveSessionHolder | null;
  /** Active shared/transaction callers keyed by request call id -> principal. */
  readonly holders: Map<string, { readonly kind: "query" | "transaction"; readonly principal: string }>;
}

export type SessionAccessResult =
  | { readonly ok: true; readonly release: () => void }
  | {
      readonly ok: false;
      readonly samePrincipal: boolean;
      readonly holderPrincipal: string;
      readonly startedAt: number;
    };

type ExclusivityHolder = { [SESSION_EXCLUSIVITY_KEY]?: Map<string, SessionActivity> };

function store(): Map<string, SessionActivity> {
  const holder = globalThis as ExclusivityHolder;
  holder[SESSION_EXCLUSIVITY_KEY] ??= new Map();
  return holder[SESSION_EXCLUSIVITY_KEY];
}

function getOrCreateActivity(key: string): SessionActivity {
  const map = store();
  let entry = map.get(key);
  if (!entry) {
    entry = { exclusive: null, holders: new Map() };
    map.set(key, entry);
  }
  return entry;
}

function pruneIfIdle(key: string, entry: SessionActivity): void {
  if (entry.exclusive === null && entry.holders.size === 0) {
    store().delete(key);
  }
}

/**
 * Resolves the stable cache/session key shared by `editorTarget` routes for a resolved connection.
 * Returns `undefined` when `connection.id` is empty/missing (which `factory.ts` refuses before opening).
 */
export function sessionScopeKey(
  connection: EngineConnection,
  catalog: string | undefined,
  owner: string | undefined,
): string | undefined {
  if (!connection.id) return undefined;
  return transactionKey(connection.id, catalog, providerOwner(connection, owner));
}

/**
 * Atomically claims exclusive access to `key` (used by `POST /api/db/schema-migration`). Refuses if another
 * exclusive migration OR any active query/transaction call currently uses `key`.
 */
export function acquireExclusiveSession(key: string, principal: string): SessionAccessResult {
  const entry = getOrCreateActivity(key);
  if (entry.exclusive !== null) {
    return {
      ok: false,
      samePrincipal: entry.exclusive.principal === principal,
      holderPrincipal: entry.exclusive.principal,
      startedAt: entry.exclusive.startedAt,
    };
  }
  if (entry.holders.size > 0) {
    const first = entry.holders.values().next().value!;
    const samePrincipal = [...entry.holders.values()].every((h) => h.principal === principal);
    return {
      ok: false,
      samePrincipal,
      holderPrincipal: first.principal,
      startedAt: Date.now(),
    };
  }
  const id = randomUUID();
  entry.exclusive = { id, principal, startedAt: Date.now() };
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      const current = store().get(key);
      if (current && current.exclusive?.id === id) {
        current.exclusive = null;
        pruneIfIdle(key, current);
      }
    },
  };
}

/**
 * Enters a shared or transactional call on `key` (`query`, `multi-query`, or `transaction`).
 * Refuses when an exclusive schema migration holds `key`.
 */
export function enterSessionCall(key: string, principal: string, kind: "query" | "transaction"): SessionAccessResult {
  const entry = getOrCreateActivity(key);
  if (entry.exclusive !== null) {
    return {
      ok: false,
      samePrincipal: entry.exclusive.principal === principal,
      holderPrincipal: entry.exclusive.principal,
      startedAt: entry.exclusive.startedAt,
    };
  }
  const id = randomUUID();
  entry.holders.set(id, { kind, principal });
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      const current = store().get(key);
      if (current) {
        current.holders.delete(id);
        pruneIfIdle(key, current);
      }
    },
  };
}

/** Test seam: clears all session exclusivity records. */
export function resetSessionExclusivity(): void {
  delete (globalThis as ExclusivityHolder)[SESSION_EXCLUSIVITY_KEY];
}

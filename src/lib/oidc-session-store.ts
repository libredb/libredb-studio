import { createBoundedSessionRecordStore } from "@/lib/session-record-store";

/**
 * Server-side OIDC refresh-token records, keyed by the random session handle in the signed session cookie
 * (`UserPayload.sessionHandle`) and bound to the session's subject and issuer. A refresh token never reaches
 * a cookie, a log, an audit record, storage, a URL, or a response.
 *
 * Like the OpenShift token store, this lives on `globalThis` so separately bundled Next.js route handlers
 * share the same process-local records and in-flight renewal map.
 */

const STORE_KEY = Symbol.for("libredb-studio.oidc-session-records");
const INFLIGHT_KEY = Symbol.for("libredb-studio.oidc-session-inflight");
const MAX_RECORDS = 4096;
const MAX_RECORDS_PER_SUBJECT = 8;

/** Negative cache duration after a transient provider outage so concurrent/immediate requests do not hammer the IdP. */
export const OIDC_NEGATIVE_CACHE_MS = 5_000;

export interface OidcSessionRecord {
  readonly refreshToken: string;
  readonly subject: string;
  readonly issuer: string;
  readonly expiresAtMs: number;
  readonly lastCheckedAtMs: number;
  readonly negativeCachedUntilMs?: number;
}

export interface OidcSessionKey {
  readonly sessionHandle: string;
  readonly subject: string;
  readonly issuer: string;
}

export type OidcRefreshResult =
  | { readonly kind: "valid"; readonly refreshToken?: string }
  | { readonly kind: "revoked" }
  | { readonly kind: "provider_unavailable"; readonly error: unknown };

export type OidcSessionCheckOutcome =
  | { readonly kind: "valid" }
  | { readonly kind: "missing" }
  | { readonly kind: "revoked" }
  | { readonly kind: "provider_unavailable"; readonly error: unknown };

type InflightMap = Map<string, Promise<OidcSessionCheckOutcome>>;
type InflightHolder = Record<symbol, InflightMap | undefined>;

function inflightMap(): InflightMap {
  const holder = globalThis as InflightHolder;
  return (holder[INFLIGHT_KEY] ??= new Map());
}

const sessionRecords = createBoundedSessionRecordStore<OidcSessionRecord, OidcSessionKey>({
  key: STORE_KEY,
  maxRecords: MAX_RECORDS,
  maxRecordsPerUser: MAX_RECORDS_PER_SUBJECT,
  userId: (record) => record.subject,
  expiresAtMs: (record) => record.expiresAtMs,
  isBound: (record, session) => record.subject === session.subject && record.issuer === session.issuer,
});

/** Build the binding key from a verified session, or null if any required field is missing. */
export function oidcSessionKey(session: {
  sessionHandle?: string;
  idpSubject?: string;
  idpIssuer?: string;
}): OidcSessionKey | null {
  const { sessionHandle, idpSubject, idpIssuer } = session;
  if (
    typeof sessionHandle !== "string" ||
    sessionHandle === "" ||
    typeof idpSubject !== "string" ||
    idpSubject === "" ||
    typeof idpIssuer !== "string" ||
    idpIssuer === ""
  ) {
    return null;
  }
  return { sessionHandle, subject: idpSubject, issuer: idpIssuer };
}

/** Store a new OIDC session record under `handle`. */
export function storeOidcSession(handle: string, record: OidcSessionRecord, nowMs = Date.now()): void {
  sessionRecords.store(handle, record, nowMs);
}

/** Remove an OIDC session record (on logout, revocation, or sub mismatch). */
export function endOidcSession(sessionHandle: string): boolean {
  return sessionRecords.delete(sessionHandle);
}

/** Test seam: clears all records and in-flight renewals. */
export function resetOidcSessions(limits?: { total?: number; perSubject?: number }): void {
  inflightMap().clear();
  sessionRecords.reset({
    maxRecords: limits?.total ?? MAX_RECORDS,
    maxRecordsPerUser: limits?.perSubject ?? MAX_RECORDS_PER_SUBJECT,
  });
}

/**
 * Check an OIDC session against its stored refresh-token record, running at most one in-flight
 * renewal per handle when the check interval has elapsed.
 */
export async function checkOidcSession(
  key: OidcSessionKey,
  options: {
    readonly intervalMs: number;
    readonly nowMs?: number;
    readonly refresh: (refreshToken: string, subject: string) => Promise<OidcRefreshResult>;
  },
): Promise<OidcSessionCheckOutcome> {
  const nowMs = options.nowMs ?? Date.now();
  const record = sessionRecords.get(key.sessionHandle, key, nowMs);
  if (record === null) return { kind: "missing" };

  if (nowMs - record.lastCheckedAtMs < options.intervalMs) {
    return { kind: "valid" };
  }

  if (record.negativeCachedUntilMs !== undefined && nowMs < record.negativeCachedUntilMs) {
    return { kind: "provider_unavailable", error: new Error("Identity provider recently unavailable") };
  }

  const pending = inflightMap();
  const existing = pending.get(key.sessionHandle);
  if (existing !== undefined) return existing;

  const task = (async (): Promise<OidcSessionCheckOutcome> => {
    const result = await options.refresh(record.refreshToken, key.subject);
    const settledAtMs = options.nowMs ?? Date.now();

    if (result.kind === "revoked") {
      sessionRecords.delete(key.sessionHandle);
      return { kind: "revoked" };
    }

    if (sessionRecords.get(key.sessionHandle, key, settledAtMs) === null) {
      return { kind: "missing" };
    }

    if (result.kind === "provider_unavailable") {
      sessionRecords.store(
        key.sessionHandle,
        {
          ...record,
          negativeCachedUntilMs: settledAtMs + OIDC_NEGATIVE_CACHE_MS,
        },
        settledAtMs,
      );
      return { kind: "provider_unavailable", error: result.error };
    }

    sessionRecords.store(
      key.sessionHandle,
      {
        ...record,
        refreshToken: result.refreshToken ?? record.refreshToken,
        lastCheckedAtMs: settledAtMs,
        negativeCachedUntilMs: undefined,
      },
      settledAtMs,
    );
    return { kind: "valid" };
  })().finally(() => {
    pending.delete(key.sessionHandle);
  });

  pending.set(key.sessionHandle, task);
  return task;
}

import { isSubjectOwnerKey } from "./owner-key";
import {
  OWNER_CLAIM_EVIDENCE,
  OWNER_CLAIM_STATES,
  OwnerClaimConflict,
  type OwnerClaimOffer,
  type OwnerRowsMove,
  type StoredOwnerClaim,
  type StoredOwnerKey,
} from "./types";

/**
 * The rows of `storage_owner_claims` as both drivers return them, the owner listing read from `user_storage`, and the
 * rules both providers decide a claim by, so the two cannot drift. An evidence or a state this version does not know
 * throws by name, as in ./provider-set-row.ts.
 */

/** Columns of `storage_owner_claims`. */
export interface OwnerClaimRow {
  legacy_key: string;
  issuer: string;
  subject: string;
  display_name: string;
  evidence: string;
  state: string;
  blocked_reason: string | null;
  offered_at: string;
  decided_at: string | null;
  decided_by: string | null;
}

export const OWNER_CLAIM_COLUMNS =
  "legacy_key, issuer, subject, display_name, evidence, state, blocked_reason, offered_at, decided_at, decided_by";
export const OWNER_CLAIM_ORDER = "legacy_key, offered_at, subject";

function known<T extends string>(values: readonly T[], value: string, where: string, what: string): T {
  const found = values.find((each) => each === value);
  if (found === undefined) {
    throw new Error(`${where} has ${what} ${JSON.stringify(value)}, which this version does not know`);
  }
  return found;
}

export function ownerClaimFromRow(row: OwnerClaimRow): StoredOwnerClaim {
  const where = `storage_owner_claims row ${row.legacy_key}, ${row.subject}`;
  return {
    legacyKey: row.legacy_key,
    issuer: row.issuer,
    subject: row.subject,
    displayName: row.display_name,
    evidence: known(OWNER_CLAIM_EVIDENCE, row.evidence, where, "evidence"),
    state: known(OWNER_CLAIM_STATES, row.state, where, "state"),
    blockedReason: row.blocked_reason,
    offeredAt: row.offered_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
  };
}

/** The claim `offer` is recorded as, when its subject has none on the key; `movedAway`: the key moved to another one. */
export function claimOfOffer(offer: OwnerClaimOffer, movedAway: boolean): StoredOwnerClaim {
  return {
    ...offer,
    state: movedAway ? "refused" : "pending",
    blockedReason: null,
    decidedAt: movedAway ? offer.offeredAt : null,
    decidedBy: null,
  };
}

/** The claim's columns in `OWNER_CLAIM_COLUMNS` order, as both drivers bind them. */
export function ownerClaimValues(claim: StoredOwnerClaim): (string | null)[] {
  return [
    claim.legacyKey,
    claim.issuer,
    claim.subject,
    claim.displayName,
    claim.evidence,
    claim.state,
    claim.blockedReason,
    claim.offeredAt,
    claim.decidedAt,
    claim.decidedBy,
  ];
}

/** Throws unless `key` is an earlier key: the rows of a subject's own key are never offered to anyone nor deleted. */
export function assertLegacyKey(key: string): void {
  if (isSubjectOwnerKey(key)) {
    throw new Error(`${JSON.stringify(key)} is the key of a provider subject, not an earlier owner key`);
  }
}

/** Whether a claim, or its row, still waits for a decision. */
export function isUndecidedClaim(claim: { readonly state: string }): boolean {
  return claim.state === "pending" || claim.state === "blocked";
}

/** `claim` while it is undecided, the only claim a move or a refusal may decide. */
export function undecidedClaim(claim: StoredOwnerClaim | undefined): StoredOwnerClaim {
  if (claim === undefined) throw new OwnerClaimConflict("claim-missing");
  if (!isUndecidedClaim(claim)) throw new OwnerClaimConflict("claim-settled");
  return claim;
}

/** The claim `move` decides, from every claim on its key and every claim of its subject. */
export function claimToMove(claims: readonly StoredOwnerClaim[], move: OwnerRowsMove): StoredOwnerClaim {
  const claim = undecidedClaim(
    claims.find((each) => each.legacyKey === move.legacyKey && each.subject === move.subject),
  );
  if (claims.some((each) => each.subject === move.subject && each.state === "moved")) {
    throw new OwnerClaimConflict("subject-bound");
  }
  if (move.onlyUncontested && claims.some((each) => each.subject !== move.subject)) {
    throw new OwnerClaimConflict("contested");
  }
  return claim;
}

/** One `user_storage` row without its data; `updated_at` is text on SQLite and a Date on PostgreSQL. */
export interface OwnerRow {
  user_id: string;
  collection: string;
  updated_at: string | Date;
}

/** `datetime('now')` of SQLite: UTC, with neither the `T` nor the zone of ISO-8601. */
const SQLITE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function writeTime(row: OwnerRow): string {
  const value = row.updated_at;
  const time = new Date(typeof value === "string" && SQLITE_TIME.test(value) ? `${value.replace(" ", "T")}Z` : value);
  if (Number.isNaN(time.getTime())) {
    throw new Error(
      `user_storage row ${row.user_id}, ${row.collection} has updated_at ${JSON.stringify(value)}, which is no time`,
    );
  }
  return time.toISOString();
}

/** The owners of `rows`, which are ordered by owner and collection. */
export function ownerKeysOf(rows: readonly OwnerRow[]): StoredOwnerKey[] {
  const keys = new Map<string, StoredOwnerKey>();
  for (const row of rows) {
    const updatedAt = writeTime(row);
    const key = keys.get(row.user_id);
    if (key === undefined) {
      keys.set(row.user_id, { key: row.user_id, collections: [row.collection], updatedAt });
      continue;
    }
    key.collections.push(row.collection);
    if (updatedAt > key.updatedAt) key.updatedAt = updatedAt;
  }
  return [...keys.values()];
}

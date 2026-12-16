import { auditOwnerDecision, auditOwnerMove } from "./owner-audit";
import { isUndecidedClaim } from "./owner-claim-row";
import { isSubjectOwnerKey } from "./owner-key";
import {
  OwnerClaimConflict,
  type OwnerClaimConflictReason,
  type OwnerClaimEvidence,
  type OwnerClaimState,
  type SealedStorageProvider,
  type StoredOwnerClaim,
} from "./types";

/**
 * What an administrator sees and decides of the rows earlier releases filed under an OIDC user's email, username or
 * bare subject (docs/STORAGE.md, Rows filed under an earlier key; GET and POST /api/admin/storage-owners). An
 * administrator approves only a claim a real sign-in recorded, never a subject of their own choosing. Nothing here
 * answers a stored value: a blocked claim's reason names connection ids and field paths.
 */

/**
 * `unclaimed`: it has rows and nobody waits for them. `pending`: one subject ever offered for it, and waits.
 * `contested`: one waits and another offered too, whatever became of that offer, so it is never approved in bulk.
 * `blocked`: an approval or a sign-in found a value it could not seal again. `moved`: its rows are a subject's now.
 * `reappeared`: it moved and has rows again, which an older release wrote; they can only be deleted.
 */
export type OwnerKeyState = "unclaimed" | "pending" | "contested" | "blocked" | "moved" | "reappeared";

/** One subject's claim on a key, as stored. */
export interface OwnerKeyClaimant {
  subject: string;
  issuer: string;
  displayName: string;
  evidence: OwnerClaimEvidence;
  state: OwnerClaimState;
  blockedReason: string | null;
  offeredAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

export interface OwnerKeyEntry {
  legacyKey: string;
  state: OwnerKeyState;
  /** The collections its rows hold; empty once they moved. */
  collections: string[];
  /** The newest write among its rows, or null when it has none. */
  updatedAt: string | null;
  claimants: OwnerKeyClaimant[];
}

/** The body of `GET /api/admin/storage-owners`. */
export interface OwnerKeyList {
  keys: OwnerKeyEntry[];
  /** How many of them wait for a decision. */
  waiting: number;
}

function stateOf(claims: readonly StoredOwnerClaim[], hasRows: boolean): OwnerKeyState {
  if (claims.some((claim) => claim.state === "moved")) return hasRows ? "reappeared" : "moved";
  if (!claims.some(isUndecidedClaim)) return "unclaimed";
  if (claims.some((claim) => claim.state === "blocked")) return "blocked";
  return claims.length > 1 ? "contested" : "pending";
}

/**
 * Every earlier key that has rows, waits for a decision or moved, in order. A key with neither rows nor a claim that
 * waits or moved is over, and left out; one that waits without rows is kept, since it holds its user until it is decided.
 */
export async function listEarlierKeys(provider: SealedStorageProvider): Promise<OwnerKeyList> {
  const stored = (await provider.listOwnerKeys()).filter(({ key }) => !isSubjectOwnerKey(key));
  const rows = new Map(stored.map((each) => [each.key, each]));
  const claims = Map.groupBy(await provider.listOwnerClaims(), (claim) => claim.legacyKey);
  const keys: OwnerKeyEntry[] = [];
  for (const legacyKey of [...new Set([...rows.keys(), ...claims.keys()])].sort()) {
    const held = rows.get(legacyKey);
    const onKey = claims.get(legacyKey) ?? [];
    const state = stateOf(onKey, held !== undefined);
    if (held === undefined && state === "unclaimed") continue;
    keys.push({
      legacyKey,
      state,
      collections: held?.collections ?? [],
      updatedAt: held?.updatedAt ?? null,
      claimants: onKey.map(({ legacyKey: _key, ...claimant }) => claimant),
    });
  }
  return { keys, waiting: keys.filter(({ claimants }) => claimants.some(waitsIn)).length };
}

function waitsIn({ state }: OwnerKeyClaimant): boolean {
  return state === "pending" || state === "blocked";
}

/** The body of `POST /api/admin/storage-owners`. */
export type OwnerDecision =
  | { action: "approve" | "approve-without-unreadable" | "reject"; legacyKey: string; subject: string }
  | { action: "approve-uncontested" }
  | { action: "delete"; legacyKey: string };

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The decision `body` asks for, or null when it is none. A subject's own key is never one to decide on. */
export function readOwnerDecision(body: Record<string, unknown> | null): OwnerDecision | null {
  if (body === null) return null;
  const { action, legacyKey, subject } = body;
  if (action === "approve-uncontested") return { action };
  if (!isText(legacyKey) || isSubjectOwnerKey(legacyKey)) return null;
  if (action === "delete") return { action, legacyKey };
  if (action !== "approve" && action !== "approve-without-unreadable" && action !== "reject") return null;
  return isText(subject) ? { action, legacyKey, subject } : null;
}

const OWNER_CONFLICT_SENTENCES: Record<OwnerClaimConflictReason, string> = {
  "claim-missing": "No sign-in has offered this claim.",
  "claim-settled": "This claim is decided already.",
  "claim-open": "A claim on this key still waits for a decision. Approve or reject it first.",
  "subject-bound": "This user already received the rows of another key, and a user receives one key only.",
  contested: "Another user offered for this key too, so it is approved for one of them by name.",
  "key-empty": "This key has no saved work.",
  "subject-has-rows": "This user has saved work of their own already, and the two are never merged.",
};

const BLOCKED_SENTENCE =
  "Nothing moved: some saved credentials do not open here, or a connection cannot be sealed again. The claim names them.";

/** What `approve-uncontested` did with one claim. */
export type OwnerBulkResult = { legacyKey: string; subject: string } & (
  | { outcome: "moved" | "blocked" }
  | { outcome: "conflict"; reason: OwnerClaimConflictReason }
);

export interface OwnerDecisionAnswer {
  status: number;
  body: Record<string, unknown>;
}

export interface OwnerDecider {
  /** The administrator's username, recorded on the claim and in the audit trail. */
  user: string;
  ip: string;
}

/** Runs `write`, and on the store's refusal records it and answers its reason instead. */
async function orConflict<T>(
  write: () => Promise<T>,
  refused: (reason: OwnerClaimConflictReason) => void,
): Promise<T | OwnerClaimConflictReason> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof OwnerClaimConflict)) throw error;
    refused(error.reason);
    return error.reason;
  }
}

function conflictAnswer(reason: OwnerClaimConflictReason): OwnerDecisionAnswer {
  return { status: 409, body: { error: OWNER_CONFLICT_SENTENCES[reason], reason } };
}

/**
 * Moves every claim that is the only one ever made on its key, by a subject that waits for no other key and received
 * none. The store checks the first again inside each move. A key left out stays in the list for a decision by name.
 */
async function approveUncontested(provider: SealedStorageProvider, by: OwnerDecider): Promise<OwnerBulkResult[]> {
  const { keys } = await listEarlierKeys(provider);
  const claims = keys.flatMap(({ claimants }) => claimants);
  const results: OwnerBulkResult[] = [];
  for (const { legacyKey, state, claimants } of keys) {
    if (state !== "pending") continue;
    const [{ subject }] = claimants;
    if (claims.filter((each) => each.subject === subject && each.state !== "refused").length > 1) continue;
    const facts = { action: "approve" as const, ...by };
    // oxlint-disable-next-line no-await-in-loop -- each move is a transaction of its own, one at a time.
    const result = await orConflict(
      () =>
        provider.moveOwnerRows({
          legacyKey,
          subject,
          decidedAt: new Date().toISOString(),
          decidedBy: by.user,
          onlyUncontested: true,
          omitUnreadable: false,
        }),
      () => auditOwnerDecision({ ...facts, legacyKey, subject, reason: "owner_claim_conflict" }),
    );
    if (typeof result === "string") {
      results.push({ legacyKey, subject, outcome: "conflict", reason: result });
      continue;
    }
    auditOwnerMove(result, facts);
    results.push({ legacyKey, subject, outcome: result.claim.state === "moved" ? "moved" : "blocked" });
  }
  return results;
}

/** Carries out one decision and records it, the store's refusals included. */
export async function decideOwner(
  provider: SealedStorageProvider,
  decision: OwnerDecision,
  by: OwnerDecider,
): Promise<OwnerDecisionAnswer> {
  if (decision.action === "approve-uncontested") {
    return { status: 200, body: { results: await approveUncontested(provider, by) } };
  }
  const { action, legacyKey } = decision;
  const decided = { decidedAt: new Date().toISOString(), decidedBy: by.user };
  if (decision.action === "delete") {
    const facts = { action, legacyKey, ...by };
    const deleted = await orConflict(
      async () => {
        const count = await provider.deleteOwnerRows(legacyKey);
        if (count === 0) throw new OwnerClaimConflict("key-empty");
        return count;
      },
      () => auditOwnerDecision({ ...facts, reason: "owner_claim_conflict" }),
    );
    if (typeof deleted === "string") return conflictAnswer(deleted);
    auditOwnerDecision({ ...facts, reason: "owner_rows_deleted" });
    return { status: 200, body: { deleted } };
  }
  const { subject } = decision;
  const facts = { action, legacyKey, subject, ...by };
  const refused = () => auditOwnerDecision({ ...facts, reason: "owner_claim_conflict" });
  if (decision.action === "reject") {
    const claim = await orConflict(() => provider.refuseOwnerClaim({ legacyKey, subject, ...decided }), refused);
    if (typeof claim === "string") return conflictAnswer(claim);
    auditOwnerDecision({ ...facts, reason: "owner_claim_rejected" });
    return { status: 200, body: { claim } };
  }
  const omitUnreadable = decision.action === "approve-without-unreadable";
  const result = await orConflict(
    () => provider.moveOwnerRows({ legacyKey, subject, ...decided, onlyUncontested: false, omitUnreadable }),
    refused,
  );
  if (typeof result === "string") return conflictAnswer(result);
  auditOwnerMove(result, { action, ...by });
  const { claim, omitted } = result;
  if (claim.state === "blocked") return { status: 409, body: { error: BLOCKED_SENTENCE, reason: "blocked", claim } };
  return { status: 200, body: { claim, omitted } };
}

import type { UserPayload } from "@/lib/auth";
import { governedIdentityAccepted } from "@/lib/oidc-identity";
import { isUndecidedClaim } from "./owner-claim-row";
import { ownerClaimsApply, storageOwnerKey } from "./owner-key";
import { StorageOwnerRefused } from "./owner-refusal";
import type { ServerStorageProvider, StoredOwnerClaim } from "./types";

/**
 * The owner a storage route reads and writes for a session (docs/STORAGE.md, Rows filed under an earlier key): its key,
 * unless its user's earlier rows still wait for a decision. Asked on every request, so a decision another server or an
 * administrator made counts at the next one.
 */

/**
 * Whether a subject with `claims` waits: one is undecided and none moved. A subject that has rows of its own never
 * waits, since a move into them is refused: that is a request that had read the claims before the offer was recorded.
 */
async function waits(provider: ServerStorageProvider, owner: string, claims: StoredOwnerClaim[]): Promise<boolean> {
  if (!claims.some(isUndecidedClaim) || claims.some((claim) => claim.state === "moved")) return false;
  return !(await provider.hasOwnerRows(owner));
}

/** The key to file `session`'s rows under. Throws `StorageOwnerRefused` while they wait, or for another issuer. */
export async function sessionStorageOwner(provider: ServerStorageProvider, session: UserPayload): Promise<string> {
  const owner = storageOwnerKey(session);
  if (!ownerClaimsApply()) return owner;
  const claims = await provider.readOwnerClaims(session.idpSubject as string);
  if (await waits(provider, owner, claims)) throw new StorageOwnerRefused("STORAGE_OWNER_PENDING");
  return owner;
}

/** One earlier key the caller's own ID token named, and what became of it. */
export interface SessionOwnerClaim {
  legacyKey: string;
  state: "pending" | "moved" | "refused";
  offeredAt: string;
  decidedAt: string | null;
}

/** The body of `GET /api/storage/owner`. */
export interface SessionOwnerState {
  /** `pending` and `issuer` are the two refusals of the storage routes; `ready` is anyone else. */
  state: "ready" | "pending" | "issuer";
  claims: SessionOwnerClaim[];
}

/**
 * What `session`'s user may know of their own claims. A blocked claim reads as pending: its reason names connections in
 * rows that are not confirmed to be theirs, so only an administrator reads it, and so is who else offered or decided.
 */
export async function sessionOwnerState(
  provider: ServerStorageProvider,
  session: UserPayload,
): Promise<SessionOwnerState> {
  if (!ownerClaimsApply()) return { state: "ready", claims: [] };
  if (!governedIdentityAccepted(session.idpSubject, session.idpIssuer)) return { state: "issuer", claims: [] };
  const owner = storageOwnerKey(session);
  const claims = await provider.readOwnerClaims(session.idpSubject as string);
  return {
    state: (await waits(provider, owner, claims)) ? "pending" : "ready",
    claims: claims.map(({ legacyKey, state, offeredAt, decidedAt }) => ({
      legacyKey,
      state: state === "blocked" ? "pending" : state,
      offeredAt,
      decidedAt,
    })),
  };
}

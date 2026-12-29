import { AuthConfigError } from "@/lib/auth-errors";
import { logger } from "@/lib/logger";
import {
  emailMarkedUnverified,
  emailMarkedVerified,
  governedIdentityAccepted,
  nonEmptyString,
} from "@/lib/oidc-identity";
import { getStorageProvider } from "./factory";
import { auditOwnerMove } from "./owner-audit";
import { isUndecidedClaim } from "./owner-claim-row";
import { isSubjectOwnerKey, OWNER_RULE, ownerClaimsApply } from "./owner-key";
import { OwnerClaimConflict, type OwnerClaimEvidence } from "./types";

/**
 * The rows earlier releases filed under an OIDC user's email, username or bare subject (docs/STORAGE.md, Rows filed
 * under an earlier key). Nothing in the store says which subject wrote them, so a sign-in only offers for the keys its
 * ID token names, and what is proven moves: the key that is the subject itself, and the email where the operator states
 * that the provider never gives an address to someone else. Everything else waits for an administrator
 * (./owner-decisions.ts).
 */

/** What STORAGE_LEGACY_OWNER_PROOF lets a sign-in move by itself besides the subject's own key: nothing, or an email. */
export type LegacyOwnerProof = "review" | "verified-email" | "email";

/** The setting as a sign-in and the boot check read it. A value that is none of its own is refused, never taken as unset. */
export function legacyOwnerProof(): LegacyOwnerProof {
  const raw = process.env.STORAGE_LEGACY_OWNER_PROOF ?? "";
  const value = raw.trim().toLowerCase();
  if (value === "") return "review";
  if (value === "verified-email" || value === "email") return value;
  throw new AuthConfigError(
    `STORAGE_LEGACY_OWNER_PROOF is ${JSON.stringify(raw)}; it must be verified-email or email, or unset to have an administrator confirm each one`,
  );
}

const MOVES_AT_SIGN_IN: Record<LegacyOwnerProof, readonly OwnerClaimEvidence[]> = {
  review: ["subject"],
  "verified-email": ["subject", "verified-email"],
  email: ["subject", "verified-email", "email"],
};

/** One earlier key a token names, and what in the token names it. */
export interface LegacyKeyCandidate {
  legacyKey: string;
  evidence: OwnerClaimEvidence;
}

/**
 * Every key any earlier release could have filed the token's user under, strongest evidence first: the subject, the
 * email by its marker, and the username, which is never more than an offer. A key two claims name is offered once, on
 * the stronger evidence, and a value in the namespace of subject keys is no earlier key.
 */
export function legacyKeyCandidates(claims: Record<string, unknown>): LegacyKeyCandidate[] {
  const email: OwnerClaimEvidence = emailMarkedVerified(claims.email_verified)
    ? "verified-email"
    : emailMarkedUnverified(claims.email_verified)
      ? "unverified-email"
      : "email";
  const named: [unknown, OwnerClaimEvidence][] = [
    [claims.sub, "subject"],
    [claims.email, email],
    [claims.preferred_username, "username"],
  ];
  const candidates: LegacyKeyCandidate[] = [];
  for (const [value, evidence] of named) {
    const legacyKey = nonEmptyString(value);
    if (legacyKey === null || isSubjectOwnerKey(legacyKey)) continue;
    if (!candidates.some((each) => each.legacyKey === legacyKey)) candidates.push({ legacyKey, evidence });
  }
  return candidates;
}

export interface OwnerSignIn {
  claims: Record<string, unknown> & { sub: string; iss: string };
  displayName: string;
  ip: string;
}

/**
 * Run by the OIDC callback before it mints a session: offer for the earlier keys the token names, and move the one that
 * is proven. Answers the rule the session is then minted under, or undefined where no claim is kept for it.
 *
 * The offer and the move are two store transactions. A server that stops between them has minted no session and left
 * the claim pending, and the next sign-in offers again and moves it. A failure of either is thrown, so no session is
 * minted whose offers were not made.
 *
 * Nothing moves by itself when the subject has more than one undecided claim, since it can receive one key only and
 * which one is an administrator's choice, nor on a claim this token does not name.
 */
export async function offerEarlierKeys({
  claims,
  displayName,
  ip,
}: OwnerSignIn): Promise<typeof OWNER_RULE | undefined> {
  if (!ownerClaimsApply() || !governedIdentityAccepted(claims.sub, claims.iss)) return undefined;
  const proof = legacyOwnerProof();
  // Not null: ownerClaimsApply() answers true only with a server store configured.
  const provider = (await getStorageProvider())!;
  const now = new Date().toISOString();
  const { sub: subject, iss: issuer } = claims;
  const candidates = legacyKeyCandidates(claims);
  await provider.recordOwnerClaims(
    candidates.map((candidate) => ({ ...candidate, issuer, subject, displayName, offeredAt: now })),
  );
  const open = (await provider.readOwnerClaims(subject)).filter(isUndecidedClaim);
  if (open.length !== 1) return OWNER_RULE;
  const [{ legacyKey }] = open;
  const named = candidates.find((candidate) => candidate.legacyKey === legacyKey);
  if (named === undefined || !MOVES_AT_SIGN_IN[proof].includes(named.evidence)) return OWNER_RULE;
  try {
    const result = await provider.moveOwnerRows({
      legacyKey,
      subject,
      decidedAt: now,
      decidedBy: null,
      onlyUncontested: true,
      omitUnreadable: false,
    });
    auditOwnerMove(result, { action: "sign-in-move", user: displayName, ip });
  } catch (error) {
    // A conflict is the store's answer, not a failure: another subject offered too, or another server or an
    // administrator decided first. The storage routes read the claims as they now stand.
    if (!(error instanceof OwnerClaimConflict)) throw error;
    logger.info("Earlier storage rows were not moved at sign-in", { route: "storage-owner", reason: error.reason });
  }
  return OWNER_RULE;
}

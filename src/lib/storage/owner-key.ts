/**
 * The key a session's server storage rows are filed under, the `user_id` of `user_storage` (docs/STORAGE.md, "Whose rows
 * a session reads").
 *
 * In local sign-in mode it is the session's username, the account's email. Under governance, in oidc mode and in
 * openshift mode (where the subject is the OpenShift user's uid), it is `sub:` followed by the identity provider's
 * subject, the `sub` a control plane writes grants under (docs/GOVERNANCE.md, Sign-in). An OIDC session's username is
 * the user's email when the ID token carries one, and an email can change or name another person later, while the
 * subject stays and is never given to anyone else. So the username is a display label there, and a deployment that
 * turns governance on keeps its rows.
 *
 * A subject is unique only within its issuer, so in oidc mode the key is built only for a session of the identity
 * provider at `OIDC_ISSUER` (`governedIdentityAccepted`); any other is refused server storage by name. Under governance
 * such a session never gets here.
 *
 * A username that starts with `sub:` is refused, so no username can ever reach the namespace subjects are filed in:
 * rows filed under one would belong to the user whose subject it names once the sign-in mode changes.
 *
 * In oidc mode rows an earlier release filed under an email, a username or a bare subject stay where they are until
 * they are confirmed to be a subject's (./legacy-owner.ts). No session is ever served such a key.
 *
 * The browser copy's owner is the session's principal (src/lib/session-principal.ts), which names the issuer too: it
 * tells the browser whose copy it holds, and the server files every row under this key.
 */
import type { UserPayload } from "@/lib/auth";
import { authProvider } from "@/lib/config/auth-provider";
import { governanceEnabled } from "@/lib/governance/config";
import { governedIdentityAccepted } from "@/lib/oidc-identity";
import type { SessionIdentity } from "@/lib/session-principal";
import { StorageOwnerRefused } from "./owner-refusal";
import { getStorageProviderType } from "./provider-type";

// One line, never a concatenation across lines: bun's line coverage under-counts the continuation lines of a message
// built that way.
const SUBJECT_PREFIX = "sub:";

/** The key a subject's rows are filed under. */
export function subjectOwnerKey(subject: string): string {
  return `${SUBJECT_PREFIX}${subject}`;
}

/** Whether `key` is in the namespace of subjects, which no earlier key is. */
export function isSubjectOwnerKey(key: string): boolean {
  return key.startsWith(SUBJECT_PREFIX);
}

const RESERVED_USERNAME_MESSAGE = `A username that starts with "${SUBJECT_PREFIX}" cannot use server storage: the prefix is reserved for identity provider subjects`;
const SUBJECT_MISSING_MESSAGE = `Server storage under governance, OIDC or openshift sign-in is keyed by the identity provider's subject, and this session carries none`;

export function storageOwnerKey(session: SessionIdentity): string {
  const governed = governanceEnabled();
  const mode = governed ? null : authProvider();
  if (mode === "local") {
    if (isSubjectOwnerKey(session.username)) throw new Error(RESERVED_USERNAME_MESSAGE);
    return session.username;
  }
  const subject = session.idpSubject;
  // getSession() refuses a session without a subject in each of these modes (src/lib/auth.ts, src/lib/local-accounts.ts),
  // so one that gets here is an error, never a reason to file the rows under the username.
  if (typeof subject !== "string" || subject === "") throw new Error(SUBJECT_MISSING_MESSAGE);
  if (mode === "oidc" && !governedIdentityAccepted(subject, session.idpIssuer)) {
    throw new StorageOwnerRefused("STORAGE_OWNER_ISSUER");
  }
  return subjectOwnerKey(subject);
}

/**
 * The key a principal's own connections are read under for Agent, Plan and MCP, or null when it has none here. In local
 * sign-in a principal that carries an identity provider subject has none, so a run started under oidc never reads the
 * row of a local account named like its display name; in oidc sign-in only a subject of the identity provider at
 * `OIDC_ISSUER` has one. Called only after the feature's availability passed, which holds every other mode and
 * governance.
 */
export function ownConnectionsOwnerKey(principal: SessionIdentity): string | null {
  if (authProvider() === "local") return principal.idpSubject === undefined ? storageOwnerKey(principal) : null;
  return governedIdentityAccepted(principal.idpSubject, principal.idpIssuer) ? storageOwnerKey(principal) : null;
}

/**
 * Whether rows under earlier keys are offered, claimed and decided here: oidc mode with a server store and without
 * governance. Local mode files under the username still, so no key there is an earlier one, and governance and openshift
 * mode leave the rows of an earlier mode as they are (docs/STORAGE.md, Governance Mode).
 */
export function ownerClaimsApply(): boolean {
  return !governanceEnabled() && authProvider() === "oidc" && getStorageProviderType() !== "local";
}

/** The rule a session was minted under: its callback offered the earlier keys its ID token names (./legacy-owner.ts). */
export const OWNER_RULE = 2;

/**
 * Whether a cookie session was minted before its user's earlier keys were offered: by an older release, or while this
 * server kept no claims. It reads as signed out once, and the callback's next session carries the rule. A session of
 * another issuer is not held to it, since no offer is made for one and it gets no server storage either way.
 */
export function ownerRuleMissing(session: UserPayload): boolean {
  return (
    ownerClaimsApply() &&
    session.ownerRule !== OWNER_RULE &&
    governedIdentityAccepted(session.idpSubject, session.idpIssuer)
  );
}

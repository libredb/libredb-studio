import type { UserPayload } from "@/lib/auth";

const RECENT_SIGN_IN_SECONDS = 600;

/**
 * Whether the session's person signed in within the last ten minutes, for an action that an open session alone does
 * not allow. A session cannot always be revoked on the server and can last 24 hours; someone who can no longer sign in
 * stops passing this check after ten minutes.
 *
 * It reads `signedInAt` and never `iat`, which is also new on a session Studio issued again after a change of one's own
 * account. A session without the claim is not recent: it signs in once more. An identity provider's access token
 * (src/lib/oidc-bearer.ts) never carries it. A time ahead of this clock counts as recent, however far, because the
 * clock of the replica that signed the session may run ahead of this one.
 */
export function signedInRecently(session: UserPayload): boolean {
  // Checked at run time because verifyJWT hands on the signed payload without checking its claims.
  const signedInAt: unknown = session.signedInAt;
  return typeof signedInAt === "number" && Date.now() / 1000 - signedInAt <= RECENT_SIGN_IN_SECONDS;
}

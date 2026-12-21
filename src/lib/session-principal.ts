import { comparableIssuer } from "@/lib/oidc-identity";

/** What of a session says whose it is. Every `UserPayload` is one, and so are an MCP caller and a verified cookie. */
export interface SessionIdentity {
  readonly username: string;
  readonly idpSubject?: string;
  readonly idpIssuer?: string;
}

const ISSUER_MISSING_MESSAGE = "The session carries an identity provider subject without a valid issuer";

/**
 * The person a session stands for, as the key of everything the server keeps or compares per user: request budgets, an
 * open transaction, agent runs and their history, confirmations, and the owner of the browser copy.
 *
 * A session that carries an identity provider's subject (oidc and openshift sign-in, and governance) is that subject at
 * its issuer, since a subject is unique only within its issuer, and its username is a display label two people can
 * share. Any other session is its username, the account it signed in to. The username stays what audit lines, logs and
 * the UI show in every mode.
 *
 * Server storage rows have a key of their own (src/lib/storage/owner-key.ts), which a control plane writes grants under
 * and which refuses a session of another issuer. This key refuses none: it holds the issuer, the subject first because
 * the rate limiter cuts a long key at its end. Imports nothing but the identity rules, because the proxy and the
 * browser use it too.
 */
export function sessionPrincipal({ username, idpSubject, idpIssuer }: SessionIdentity): string {
  if (idpSubject === undefined) return username;
  const issuer = typeof idpIssuer === "string" ? comparableIssuer(idpIssuer) : null;
  // Every sign-in that writes a subject writes its issuer, so this is an error, never a reason to use the username.
  if (issuer === null) throw new Error(ISSUER_MISSING_MESSAGE);
  return JSON.stringify([idpSubject, issuer]);
}

/**
 * The inverse of `sessionPrincipal` for a subject principal: its subject and its comparable issuer, so a run's actor,
 * which records only the principal, is keyed by the same rules as the session that started it. Only a JSON array of two
 * non-empty strings whose second is already its own comparable issuer is one, which is every text `sessionPrincipal`
 * writes for a subject; any other text is a username, and answers null.
 */
export function principalSubject(
  principal: string,
): { readonly idpSubject: string; readonly idpIssuer: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(principal);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return null;
  const [idpSubject, idpIssuer] = parsed;
  if (typeof idpSubject !== "string" || idpSubject === "" || typeof idpIssuer !== "string") return null;
  return comparableIssuer(idpIssuer) === idpIssuer ? { idpSubject, idpIssuer } : null;
}

/**
 * How Studio names the person an identity provider's token stands for, in an import-free module, because the OIDC
 * callback, the governed sign-in rule (src/lib/local-accounts.ts) and the bearer verifier the proxy loads
 * (src/lib/oidc-bearer.ts) need the same answers, and the proxy must not reach the governance state the second imports.
 */

/**
 * An issuer as Studio compares it: serialized by the URL parser, so the host's case and a default port read the same,
 * with one trailing slash dropped, because a bare-host issuer such as Auth0's ends in a slash that `OIDC_ISSUER` may
 * leave out. Null when the value is not a URL.
 */
export function comparableIssuer(value: string): string | null {
  // canParse, not URL.parse: the browser reads this too (src/lib/session-principal.ts), and Next polyfills only canParse.
  if (!URL.canParse(value)) return null;
  const { href } = new URL(value);
  return href.endsWith("/") ? href.slice(0, -1) : href;
}

/**
 * Whether a token's subject and issuer identify someone here: the governed sign-in rule (docs/GOVERNANCE.md#sign-in),
 * and the rule for filing an OIDC user's storage rows under the subject (src/lib/storage/owner-key.ts). The subject must
 * be a non-empty string, because openid-client accepts `sub: ""`, and the issuer must be the identity provider at
 * `OIDC_ISSUER`, because openid-client accepts another `iss` for Microsoft Entra ID and Azure AD B2C, and a subject is
 * unique only within its issuer. With `OIDC_ISSUER` unset or not a URL no issuer matches it.
 *
 * `storedAccountAllows()` (src/lib/local-accounts.ts) applies it to a session's `idpSubject` and `idpIssuer`, which only
 * the OIDC callback and a native client's access token (src/lib/oidc-bearer.ts) write, and the callback applies it to
 * the ID token before it mints a session, so under governance it never mints one that is refused.
 */
export function governedIdentityAccepted(subject: unknown, issuer: unknown): boolean {
  if (typeof subject !== "string" || subject === "" || typeof issuer !== "string") return false;
  const comparable = comparableIssuer(issuer);
  return comparable !== null && comparable === comparableIssuer(process.env.OIDC_ISSUER ?? "");
}

export function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Whether the provider marks the email unverified: `false`, or the string "false" some providers send instead of a
 * boolean. A provider that sends no `email_verified` at all, such as Microsoft Entra ID, marks nothing, and its email
 * is taken as it was before this rule.
 */
export function emailMarkedUnverified(value: unknown): boolean {
  return value === false || (typeof value === "string" && value.trim().toLowerCase() === "false");
}

/** Whether the provider marks the email verified: `true`, or the string "true". */
export function emailMarkedVerified(value: unknown): boolean {
  return value === true || value === "true";
}

/**
 * The session's `username` from a token's claims, or null when no claim can carry it. `username` names the person in
 * the audit lines and the admin views, and keys nothing: their saved work is the subject's
 * (src/lib/storage/owner-key.ts), and so is everything else kept per user (src/lib/session-principal.ts). It still
 * comes only from a claim another person cannot copy: the `email`, unless the provider marks it unverified
 * (`email_verified: false`), else a `preferred_username` that is not email-shaped, because a provider may let a user
 * choose that one freely, and `bob@example.com` chosen as a username would otherwise read as Bob.
 */
export function oidcUsername(claims: Record<string, unknown>): string | null {
  const email = nonEmptyString(claims.email);
  if (email !== null && !emailMarkedUnverified(claims.email_verified)) return email;
  const name = nonEmptyString(claims.preferred_username);
  return name !== null && !name.includes("@") ? name : null;
}

/** Google's issuer, the one whose `hd` claim is a domain source. */
const GOOGLE_ISSUER = "https://accounts.google.com";

/** Whether the configured issuer is Google's, compared the way a URL is: case and a trailing slash do not matter. */
function isGoogleIssuer(issuer: string): boolean {
  return issuer.trim().replace(/\/$/, "").toLowerCase() === GOOGLE_ISSUER;
}

/**
 * The domain an ID token speaks for, lowercased, or null when it names none Studio may trust: Google's `hd` claim
 * when `issuer` is Google's, else the domain of an email the provider marks verified.
 */
export function emailDomainOf(claims: Record<string, unknown>, issuer: string): string | null {
  const hosted = nonEmptyString(claims.hd)?.trim().toLowerCase();
  if (isGoogleIssuer(issuer)) return hosted || null;

  const email = nonEmptyString(claims.email);
  if (email === null || !emailMarkedVerified(claims.email_verified)) return null;
  const at = email.lastIndexOf("@");
  if (at === -1) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return domain || null;
}

/** Whether OIDC_ALLOWED_EMAIL_DOMAINS admits this token: an empty list admits every account the provider authenticates. */
export function isEmailDomainAllowed(
  claims: Record<string, unknown>,
  allowedDomains: readonly string[],
  issuer: string,
): boolean {
  if (allowedDomains.length === 0) return true;
  const domain = emailDomainOf(claims, issuer);
  return domain !== null && allowedDomains.includes(domain);
}

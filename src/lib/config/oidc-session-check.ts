import { AuthConfigError } from "@/lib/auth-errors";

const OIDC_SESSION_CHECK_INVALID_MESSAGE =
  "OIDC_SESSION_CHECK_SECONDS must be a whole number of seconds of at least 1.";
const OIDC_SESSION_CHECK_OFFLINE_SCOPE_MESSAGE =
  "OIDC_SESSION_CHECK_SECONDS cannot be combined with offline_access in OIDC_SCOPE: offline tokens survive provider sign-out, so session checking would not end the Studio session when the provider session ends.";

/**
 * Interval in seconds for re-checking an OIDC session against the identity provider via refresh_token grant.
 *
 * Returns `null` when `OIDC_SESSION_CHECK_SECONDS` is unset or blank, leaving OIDC sessions unchanged.
 * When set, validates that the value is a positive whole number and refuses `offline_access` in `OIDC_SCOPE`
 * as `AuthConfigError` (surfaced as `oidc_config` on auth routes and fatal at standalone boot preflight).
 */
export function readOidcSessionCheckSeconds(): number | null {
  const raw = process.env.OIDC_SESSION_CHECK_SECONDS?.trim();
  if (!raw) return null;

  const seconds = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(seconds) || seconds < 1) {
    throw new AuthConfigError(OIDC_SESSION_CHECK_INVALID_MESSAGE);
  }

  const scope = process.env.OIDC_SCOPE || "openid profile email";
  if (scope.split(/\s+/).some((token) => token.toLowerCase() === "offline_access")) {
    throw new AuthConfigError(OIDC_SESSION_CHECK_OFFLINE_SCOPE_MESSAGE);
  }

  return seconds;
}

import * as client from "openid-client";
import { SignJWT, jwtVerify } from "jose";
import { logger } from "@/lib/logger";
import { derivedSigningKey } from "@/lib/config/auth-env";
import { getBasePath } from "@/lib/config/base-path";
import { AuthConfigError } from "@/lib/auth-errors";
import { configuredHosts } from "@/lib/api/origin-check";
import { readOidcSessionCheckSeconds } from "@/lib/config/oidc-session-check";
import type { OidcRefreshResult } from "@/lib/oidc-session-store";
import { readTrustProxyHeaders } from "@/lib/security/config";

// ─── Types ──────────────────────────────────────────────────────────────────

/**
 * The `prompt` sent on the authorization request (OIDC_PROMPT). `omit` sends none, so a live
 * identity provider session signs the user in without asking again (single sign-on).
 */
export type OIDCPrompt = "login" | "consent" | "select_account" | "omit";

const OIDC_PROMPTS: readonly OIDCPrompt[] = ["login", "consent", "select_account", "omit"];

export interface OIDCConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  roleClaim: string;
  rolePrefix?: string;
  adminRoles: string[];
  /**
   * OIDC_USER_ROLES. Empty (the default): an account that matches no admin role is a user. Non-empty: an account must
   * match an admin or a user role, and any other is refused at sign-in.
   */
  userRoles: string[];
  prompt: OIDCPrompt;
}

export interface OIDCState {
  code_verifier: string;
  state: string;
  nonce: string;
  /** The app-relative page to land on after sign-in (#1420); absent for the default landing page. */
  return_to?: string;
}

// ─── Configuration ──────────────────────────────────────────────────────────

// Hoisted single-line message, matching the JWT_SECRET_MISSING_MESSAGE precedent in
// src/lib/config/auth-env.ts (bun coverage under-counts multi-line string continuations).
const OIDC_CONFIG_MISSING_MESSAGE =
  "OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_CLIENT_SECRET are required when using OIDC authentication";
const OIDC_ISSUER_NOT_HTTPS_MESSAGE =
  "OIDC_ISSUER must be an https:// URL; openid-client refuses plain http, localhost included";
const OIDC_PROMPT_INVALID_MESSAGE = "OIDC_PROMPT must be one of login, consent, select_account, omit; got ";
const OIDC_USER_ROLES_WITHOUT_CLAIM_MESSAGE =
  "OIDC_USER_ROLES is set but OIDC_ROLE_CLAIM is empty: with no claim to read roles from, every sign-in would be refused";
const OIDC_ROLE_PREFIX_WITHOUT_CLAIM_MESSAGE =
  "OIDC_ROLE_PREFIX is set but OIDC_ROLE_CLAIM is empty: with no claim to read roles from, no claim role could ever be extracted";

/**
 * Unset or empty keeps `login`, the value Studio always sent before OIDC_PROMPT existed. `none` is
 * refused with the other unknown values: it fails with login_required whenever the provider has no
 * session, which leaves the user on an error page instead of a sign-in form.
 */
function readOIDCPrompt(): OIDCPrompt {
  const value = (process.env.OIDC_PROMPT ?? "").trim().toLowerCase() || "login";
  if (!(OIDC_PROMPTS as readonly string[]).includes(value)) {
    throw new AuthConfigError(OIDC_PROMPT_INVALID_MESSAGE + value);
  }
  return value as OIDCPrompt;
}

export function getOIDCConfig(): OIDCConfig {
  const issuer = process.env.OIDC_ISSUER;
  const clientId = process.env.OIDC_CLIENT_ID;
  const clientSecret = process.env.OIDC_CLIENT_SECRET;

  if (!issuer || !clientId || !clientSecret) {
    // AuthConfigError (not a plain Error), so the OIDC callback route can classify this as
    // oidc_config by TYPE - see AuthConfigError's own doc comment and the callback route. The
    // message intentionally does not need to contain any particular substring: "config" was never
    // a reliable signal (this message doesn't even use the word "config"), and substring matching
    // on error.message was the bug (the callback route's own review comment; the message that
    // ships here happened to not contain "config" until this fix, which is exactly how it was
    // caught misclassifying itself as oidc_failed).
    throw new AuthConfigError(OIDC_CONFIG_MISSING_MESSAGE);
  }

  // openid-client v6 refuses a non-https issuer before it sends anything. Checked on the parsed
  // URL rather than the raw string, the way openid-client does: `HTTPS://host` is https, and a
  // scheme-less value either fails to parse or parses with a bogus scheme (`localhost:8080/...`
  // becomes protocol `localhost:`). Either way it is the operator's .env, not the network, so it
  // is named here as configuration rather than surfacing as a discovery failure that "try again
  // later" cannot fix.
  if (URL.parse(issuer)?.protocol !== "https:") {
    throw new AuthConfigError(OIDC_ISSUER_NOT_HTTPS_MESSAGE);
  }

  const roleClaim = process.env.OIDC_ROLE_CLAIM || "";
  const rolePrefix = process.env.OIDC_ROLE_PREFIX || "";
  const userRoles = (process.env.OIDC_USER_ROLES || "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);

  // User roles are read from the role claim, so without one every account would be refused, one sign-in at a time, as
  // oidc_no_role. Named once as configuration instead, which the login route reports as oidc_config.
  if (userRoles.length > 0 && !roleClaim) {
    throw new AuthConfigError(OIDC_USER_ROLES_WITHOUT_CLAIM_MESSAGE);
  }

  if (rolePrefix && !roleClaim) {
    throw new AuthConfigError(OIDC_ROLE_PREFIX_WITHOUT_CLAIM_MESSAGE);
  }

  readOidcSessionCheckSeconds();

  return {
    issuer,
    clientId,
    clientSecret,
    scope: process.env.OIDC_SCOPE || "openid profile email",
    roleClaim,
    rolePrefix: rolePrefix || undefined,
    adminRoles: (process.env.OIDC_ADMIN_ROLES || "admin")
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean),
    userRoles,
    prompt: readOIDCPrompt(),
  };
}

// ─── Discovery (cached) ────────────────────────────────────────────────────

let cachedConfig: client.Configuration | null = null;
let cachedRefreshConfig: client.Configuration | null = null;
let cacheExpiry = 0;
let refreshCacheExpiry = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * The provider's discovery document as openid-client's Configuration, cached for five minutes per process, so a sign-in
 * does not fetch `/.well-known/openid-configuration` each time. A changed provider setting reaches Studio within that.
 */
export async function discoverProvider(oidcConfig?: OIDCConfig): Promise<client.Configuration> {
  const now = Date.now();
  if (cachedConfig && now < cacheExpiry) {
    return cachedConfig;
  }

  const config = oidcConfig || getOIDCConfig();
  const discovered = await client.discovery(
    new URL(config.issuer),
    config.clientId,
    config.clientSecret,
    client.ClientSecretPost(config.clientSecret),
  );

  cachedConfig = discovered;
  cacheExpiry = now + CACHE_TTL;
  return discovered;
}

/**
 * Separate cached Configuration for refresh-token session checks so the 5-second timeout never leaks
 * onto the shared login/discovery Configuration singleton.
 */
async function discoverRefreshProvider(): Promise<client.Configuration> {
  const now = Date.now();
  if (cachedRefreshConfig && now < refreshCacheExpiry) {
    return cachedRefreshConfig;
  }

  const config = getOIDCConfig();
  const discovered = await client.discovery(
    new URL(config.issuer),
    config.clientId,
    config.clientSecret,
    client.ClientSecretPost(config.clientSecret),
    { timeout: OIDC_REFRESH_TIMEOUT_SECONDS },
  );
  if (typeof discovered === "object" && discovered !== null) {
    (discovered as { timeout?: number }).timeout = OIDC_REFRESH_TIMEOUT_SECONDS;
  }

  cachedRefreshConfig = discovered;
  refreshCacheExpiry = now + CACHE_TTL;
  return discovered;
}

/** Reset discovery cache (for testing) */
export function resetDiscoveryCache(): void {
  cachedConfig = null;
  cachedRefreshConfig = null;
  cacheExpiry = 0;
  refreshCacheExpiry = 0;
}

// ─── Authorization URL ─────────────────────────────────────────────────────

export async function generateAuthUrl(
  config: client.Configuration,
  redirectUri: string,
  scope: string,
  prompt: OIDCPrompt = "login",
): Promise<{ url: URL; state: OIDCState }> {
  const code_verifier = client.randomPKCECodeVerifier();
  const code_challenge = await client.calculatePKCECodeChallenge(code_verifier);
  const state = client.randomState();
  const nonce = client.randomNonce();

  const parameters: Record<string, string> = {
    redirect_uri: redirectUri,
    scope,
    code_challenge,
    code_challenge_method: "S256",
    state,
    nonce,
  };
  if (prompt !== "omit") {
    parameters.prompt = prompt;
  }

  const url = client.buildAuthorizationUrl(config, parameters);

  return {
    url,
    state: { code_verifier, state, nonce },
  };
}

// ─── Token Exchange ────────────────────────────────────────────────────────

export interface OIDCClaims {
  sub: string;
  /** openid-client has checked it against the issuer discovered at OIDC_ISSUER. */
  iss: string;
  email?: string;
  preferred_username?: string;
  [claim: string]: unknown;
}

/** The ID token's claims, raw token (OIDC_LOGOUT_HINT), and refresh token when issued. */
export interface OIDCExchange {
  claims: OIDCClaims;
  idToken: string;
  refreshToken?: string;
}

export async function exchangeCode(
  config: client.Configuration,
  callbackUrl: URL,
  codeVerifier: string,
  expectedState: string,
  expectedNonce: string,
): Promise<OIDCExchange | null> {
  const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
    pkceCodeVerifier: codeVerifier,
    expectedState,
    expectedNonce,
    idTokenExpected: true,
  });

  const claims = tokens.claims();
  if (!claims || !tokens.id_token) {
    logger.warn("OIDC token exchange succeeded but the ID token or its claims are missing", { route: "oidc" });
    return null;
  }

  return {
    claims: claims as unknown as OIDCClaims,
    idToken: tokens.id_token,
    refreshToken: tokens.refresh_token,
  };
}

const OIDC_REFRESH_TIMEOUT_SECONDS = 5;

/**
 * Re-check an active OIDC session by running a refresh_token grant against the discovered token endpoint
 * with a 5-second timeout bound.
 *
 * - `invalid_grant` or an ID token `sub` mismatch ends the session (`revoked`).
 * - Any transient provider/network/client fault (`invalid_client`, 5xx, timeout) returns `provider_unavailable`
 *   so the caller keeps the cookie and record and answers 503.
 */
export async function refreshOidcToken(refreshToken: string, expectedSubject: string): Promise<OidcRefreshResult> {
  try {
    const config = await discoverRefreshProvider();
    const tokens = await client.refreshTokenGrant(config, refreshToken);
    const claims = tokens.claims();
    if (claims && typeof claims.sub === "string" && claims.sub !== expectedSubject) {
      logger.warn("OIDC session refresh returned a mismatched subject; ending session", { route: "oidc" });
      return { kind: "revoked" };
    }
    return { kind: "valid", refreshToken: tokens.refresh_token };
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "error" in error &&
      (error as { error?: unknown }).error === "invalid_grant"
    ) {
      return { kind: "revoked" };
    }
    return { kind: "provider_unavailable", error };
  }
}

const OIDC_MAX_CLAIM_ROLES = 20;
const OIDC_MAX_CLAIM_ROLE_BYTES = 64;

const RESERVED_ROLES = new Set(["*", "admin", "user"]);

export interface OIDCClaimRolesResult {
  roles: string[];
  overflow: boolean;
}

/**
 * Extract normalized string values from an OIDC claim path.
 * Supports dot-notation for nested claims (e.g. "realm_access.roles"); a top-level claim named exactly `roleClaim` is
 * read whole first, because a namespaced claim such as Auth0's "https://libredb.org/roles" holds dots of its own.
 * An object claim yields its keys, as Zitadel's "urn:zitadel:iam:org:project:roles" maps each role name to its orgs.
 */
export function readRoleClaimValues(claims: Record<string, unknown>, roleClaim: string): string[] {
  if (!roleClaim) return [];

  let value: unknown = claims;
  if (Object.hasOwn(claims, roleClaim)) {
    value = claims[roleClaim];
  } else {
    for (const part of roleClaim.split(".")) {
      if (value == null || typeof value !== "object") return [];
      value = (value as Record<string, unknown>)[part];
    }
  }

  if (value == null) return [];

  if (Array.isArray(value)) return value.map(String);
  return typeof value === "object" ? Object.keys(value) : [String(value)];
}

/**
 * Extract role from OIDC claims using configured claim path.
 * Supports dot-notation for nested claims (e.g. "realm_access.roles").
 * Returns 'admin' if any claim value matches OIDC_ADMIN_ROLES, which wins when the claim also holds a user role.
 * Otherwise, with `userRoles` (OIDC_USER_ROLES) empty, returns 'user'; with it set, returns 'user' only when a claim
 * value matches one of them, and null for an account that holds neither role.
 */
export function mapOIDCRole(
  claims: Record<string, unknown>,
  roleClaim: string,
  adminRoles: string[],
  userRoles: string[] = [],
): "admin" | "user" | null {
  // What an account that matches no role gets: everyone is at least a user until OIDC_USER_ROLES says otherwise.
  const unmatched = userRoles.length === 0 ? "user" : null;
  const values = readRoleClaimValues(claims, roleClaim);
  if (values.length === 0) return unmatched;

  // Check if any value matches admin roles
  const isAdmin = values.some((v) => adminRoles.some((ar) => v.toLowerCase() === ar.toLowerCase()));
  if (isAdmin) return "admin";

  const isUser = values.some((v) => userRoles.some((ur) => v.toLowerCase() === ur.toLowerCase()));
  return isUser ? "user" : unmatched;
}

/**
 * Extract custom claim roles that start with the configured prefix.
 * Keeps values exactly as the IdP sent them (prefix included), deduplicated and sorted.
 * Reserved names ('*', 'admin', 'user') never become claim roles under any casing.
 * Limits: at most 20 claim roles, each at most 64 bytes (UTF-8); exceeding either marks overflow: true.
 */
export function mapOIDCClaimRoles(
  valuesOrClaims: readonly string[] | Record<string, unknown>,
  prefix: string,
  roleClaim?: string,
): OIDCClaimRolesResult {
  if (!prefix) return { roles: [], overflow: false };

  const values = Array.isArray(valuesOrClaims)
    ? (valuesOrClaims as readonly string[])
    : readRoleClaimValues(valuesOrClaims as Record<string, unknown>, roleClaim || "");

  const matching: string[] = [];
  let overflow = false;

  for (const val of values) {
    if (val.startsWith(prefix)) {
      if (RESERVED_ROLES.has(val.toLowerCase())) {
        continue;
      }
      if (Buffer.byteLength(val, "utf8") > OIDC_MAX_CLAIM_ROLE_BYTES) {
        overflow = true;
      }
      matching.push(val);
    }
  }

  const deduped = Array.from(new Set(matching)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (deduped.length > OIDC_MAX_CLAIM_ROLES) {
    overflow = true;
  }

  return { roles: overflow ? [] : deduped, overflow };
}

// ─── State Cookie Encryption ───────────────────────────────────────────────

// Hoisted single-line message (SonarCloud/bun coverage: keep throw messages on one line).
const OIDC_STATE_SECRET_MISSING_MESSAGE = "JWT_SECRET is required for OIDC state encryption";

/**
 * The label the state signing key is derived with, and the typ its header pins: the state token follows the
 * purpose-derived key convention of the other non-session tokens (agent drive, MCP, object-edit plan, passkey
 * ceremony). Changing either makes outstanding state cookies fail their check, which is harmless: they live five
 * minutes and the user simply signs in again.
 */
const OIDC_STATE_KEY_LABEL = "libredb.oidc.state.v1";
const OIDC_STATE_TOKEN_TYPE = "libredb-oidc-state+jwt";

function stateSigningKey(): Promise<Uint8Array> {
  // No dev fallback here: OIDC state must never be signed with a key derived from a
  // well-known secret, so a missing JWT_SECRET throws in every environment. Derived
  // on every call (not memoized), so a rotated secret takes effect at once.
  return derivedSigningKey(OIDC_STATE_KEY_LABEL, {
    allowDevFallback: false,
    missingMessage: OIDC_STATE_SECRET_MISSING_MESSAGE,
  });
}

export async function encryptState(data: OIDCState): Promise<string> {
  return await new SignJWT({ ...data })
    .setProtectedHeader({ alg: "HS256", typ: OIDC_STATE_TOKEN_TYPE })
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(await stateSigningKey());
}

export async function decryptState(token: string): Promise<OIDCState> {
  const { payload } = await jwtVerify(token, await stateSigningKey(), {
    algorithms: ["HS256"],
    typ: OIDC_STATE_TOKEN_TYPE,
  });
  return {
    code_verifier: payload.code_verifier as string,
    state: payload.state as string,
    nonce: payload.nonce as string,
    ...(typeof payload.return_to === "string" ? { return_to: payload.return_to } : {}),
  };
}

// ─── Public Origin (reverse proxy / PaaS) ──────────────────────────────────

let warnedUnlistedForwardedHost = false;

/** Test seam: clears the warn-once latch so each case observes a fresh process. */
export function resetOidcOriginWarnings(): void {
  warnedUnlistedForwardedHost = false;
}

/** Read the browser-facing Studio URL and return its origin for use with withBasePath(). */
export function readOidcPublicOrigin(): string | undefined {
  const configured = process.env.OIDC_PUBLIC_URL?.trim();
  if (!configured) return undefined;

  const url = URL.parse(configured);
  const path = url?.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url?.pathname;
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    configured.includes("?") ||
    configured.includes("#") ||
    path !== getBasePath()
  ) {
    throw new AuthConfigError(
      "OIDC_PUBLIC_URL must be the browser-facing HTTP(S) URL with the build base path and without credentials, query or fragment",
    );
  }
  return url.origin;
}

/**
 * Derive an HTTP(S) origin from trusted forwarded headers, then the Host header,
 * falling back to the request URL when no usable authority is available.
 *
 * Forwarded headers are read only behind readTrustProxyHeaders(), the gate
 * request-scheme.ts and origin-check.ts use for the identical headers, so an
 * operator who sets TRUST_PROXY_HEADERS=false has that decision honoured here
 * too. When no valid trusted forwarded protocol is available, a forwarded host
 * keeps the https default the PaaS platforms need, while a Host fallback uses
 * the request URL's scheme, so a direct http deployment is not rebranded
 * https. Forwarded values are taken as the first comma-separated entry and
 * validated as an authority; a malformed value must degrade to the next
 * source, not poison every redirect and URL built from the origin (#2270).
 */
export function getPublicOrigin(request: Request): string {
  const requestUrl = new URL(request.url);
  const trusted = readTrustProxyHeaders();

  const forwardedHost = trusted ? request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() : undefined;
  const forwardedProto = trusted
    ? request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase()
    : undefined;
  const proto = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : null;

  const requestHost = request.headers.get("host")?.trim();
  if (forwardedHost && !warnedUnlistedForwardedHost) {
    const allowedHosts = configuredHosts();
    const normalizedForwarded = forwardedHost.toLowerCase();
    if (
      allowedHosts.length > 0 &&
      normalizedForwarded !== requestHost?.toLowerCase() &&
      !allowedHosts.includes(normalizedForwarded)
    ) {
      warnedUnlistedForwardedHost = true;
      logger.warn(
        "Derived OIDC redirect origin from X-Forwarded-Host outside ALLOWED_ORIGINS; set OIDC_PUBLIC_URL to pin the public origin.",
        { route: "oidc", forwardedHost },
      );
    }
  }

  const candidates = [
    [forwardedHost, "https"],
    [requestHost, requestUrl.protocol === "https:" ? "https" : "http"],
  ] as const;

  for (const [host, fallbackProto] of candidates) {
    if (!host || /[\s,@?#*]/.test(host) || host.includes("/") || host.includes("\\")) continue;
    try {
      return new URL(`${proto ?? fallbackProto}://${host}`).origin;
    } catch {
      // Try the next source; a malformed header must not poison error redirects.
    }
  }

  return requestUrl.origin;
}

// ─── Logout URL ─────────────────────────────────────────────────────────────

/**
 * Build the OIDC provider's logout URL.
 * Auth0, recognised by an issuer host on auth0.com: /v2/logout?client_id=...&returnTo=...
 * Zitadel, recognised by a role claim that names `zitadel` (its project-roles URN), not by host: /oidc/v1/end_session.
 * Generic: the discovered end_session_endpoint. A provider that advertises none, such as Google, makes openid-client
 * throw, so the answer is null and logout ends Studio's session only.
 * `idTokenHint` is added as `id_token_hint` on the Zitadel and generic end-session paths; Auth0's /v2/logout takes
 * no such parameter, so its URL stays the same.
 */
export async function buildLogoutUrl(returnTo: string, idTokenHint?: string): Promise<string | null> {
  try {
    const config = getOIDCConfig();
    const issuerUrl = new URL(config.issuer);
    const roleClaim = config.roleClaim;

    // Auth0 uses /v2/logout
    if (issuerUrl.hostname === "auth0.com" || issuerUrl.hostname.endsWith(".auth0.com")) {
      const logoutUrl = new URL("/v2/logout", config.issuer);
      logoutUrl.searchParams.set("client_id", config.clientId);
      logoutUrl.searchParams.set("returnTo", returnTo);
      return logoutUrl.toString();
    }

    // Zitadel RP-Initiated Logout
    if (roleClaim.includes("zitadel")) {
      const logoutUrl = new URL("/oidc/v1/end_session", config.issuer);
      logoutUrl.searchParams.set("client_id", config.clientId);
      logoutUrl.searchParams.set("post_logout_redirect_uri", returnTo);
      if (idTokenHint !== undefined) logoutUrl.searchParams.set("id_token_hint", idTokenHint);
      return logoutUrl.toString();
    }

    // Generic OIDC — RP-Initiated Logout via the provider's discovered endpoint
    const discovered = await discoverProvider(config);
    const logoutUrl = client.buildEndSessionUrl(discovered, {
      post_logout_redirect_uri: returnTo,
      ...(idTokenHint === undefined ? {} : { id_token_hint: idTokenHint }),
    });
    return logoutUrl.toString();
  } catch (error) {
    logger.warn("Failed to build OIDC logout URL", {
      route: "oidc",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

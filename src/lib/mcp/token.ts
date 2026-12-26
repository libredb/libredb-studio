import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { jwtVerify, SignJWT, type JWTPayload } from "jose";
import type { Role } from "@/lib/auth";
import { getJwtSecret } from "@/lib/config/auth-env";
import { McpConfigError, mcpProblems, readMcpTokenLabel, readMcpTokenTtlDays, readMcpUrl } from "./config";

/**
 * The credential an MCP client presents on /api/mcp (#246), verified by the route, and before it by
 * src/proxy.ts while the environment holds the address and the token label:
 *
 *  - Not a session, by construction rather than by inspection. The signing key is DERIVED from
 *    JWT_SECRET under "libredb.mcp.token:" plus the configured label, so a session token does not
 *    verify here and an MCP token does not verify as a session. The fixed prefix frames the label,
 *    so no configured value can reproduce the session key.
 *  - Revoked as a whole by a change of the label, in the environment or on Admin, Settings, which
 *    changes the key under every token at once; the route also refuses the token of a stored account that changed since it was
 *    minted (./account-check.ts). Nothing about a token is stored, so there is no per-token
 *    revocation and no list.
 *  - Bound to one deployment: aud is the canonical LIBREDB_MCP_URL, read from configuration and
 *    never from a request's Host, so two deployments sharing a JWT_SECRET refuse each other's.
 *  - It names its owner as the session it was minted from did: `sub` is the username, for display,
 *    and idpSubject with idpIssuer the identity provider's subject where the session had one. In
 *    oidc mode a token without them is refused by the route (./account-check.ts).
 *  - It carries the owner's role at minting time. What that role may reach is decided again on
 *    every call, over the seed file, so a claimed role is never sufficient on its own.
 *
 * Every token fault is one answer to the caller; the closed reason
 * goes to the audit line through the OAuthError's cause.
 */

export const MCP_TOKEN_SCOPE = "mcp:read";
export const MCP_TOKEN_TYPE = "libredb-mcp+jwt";
export const MCP_TOKEN_INVALID_MESSAGE = "The MCP token is invalid, expired or revoked";

const KEY_LABEL_PREFIX = "libredb.mcp.token:";
const DAY_SECONDS = 86_400;
const REQUIRED_CLAIMS = ["sub", "role", "scope", "jti", "iat", "exp", "aud"];

export interface McpTokenOwner {
  readonly username: string;
  readonly role: Role;
  /** The stored account's session version (src/lib/local-accounts.ts), when it has one. */
  readonly sessionVersion?: number;
  readonly claimRoles?: readonly string[];
  /** The session's identity provider subject and its issuer, set together. */
  readonly idpSubject?: string;
  readonly idpIssuer?: string;
}

export interface MintedMcpToken {
  readonly token: string;
  readonly expiresAt: Date;
  readonly url: string;
}

export interface McpTokenClaims {
  readonly sub: string;
  readonly role: Role;
  readonly scope: typeof MCP_TOKEN_SCOPE;
  readonly jti: string;
  readonly iat: number;
  readonly exp: number;
  readonly aud: string;
  readonly sv?: number;
  readonly claimRoles?: readonly string[];
  readonly idpSubject?: string;
  readonly idpIssuer?: string;
}

export type McpTokenFailure = "invalid" | "channel_unconfigured";

export class McpTokenError extends Error {
  constructor(readonly reason: McpTokenFailure) {
    super(reason === "invalid" ? MCP_TOKEN_INVALID_MESSAGE : "The MCP token channel is not configured on this server");
    this.name = "McpTokenError";
  }
}

/** The identity claims of a payload: both non-empty text, none at all, or null for anything else. */
function identityClaims({ idpSubject, idpIssuer }: JWTPayload): Pick<McpTokenOwner, "idpSubject" | "idpIssuer"> | null {
  if (idpSubject === undefined && idpIssuer === undefined) return {};
  if (typeof idpSubject !== "string" || idpSubject === "") return null;
  if (typeof idpIssuer !== "string" || idpIssuer === "") return null;
  return { idpSubject, idpIssuer };
}

/**
 * HMAC(JWT_SECRET, prefix + label), through Web Crypto so it runs in the proxy and in a route.
 * Derived per call, as the drive key is: a cache would outlive a rotated secret or label.
 */
async function mcpSigningKey(label: string): Promise<Uint8Array> {
  const raw = getJwtSecret().slice().buffer as ArrayBuffer;
  const base = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", base, new TextEncoder().encode(KEY_LABEL_PREFIX + label)));
}

export async function mintMcpToken(owner: McpTokenOwner, clock: () => number = Date.now): Promise<MintedMcpToken> {
  const label = readMcpTokenLabel();
  const url = readMcpUrl();
  const ttl = readMcpTokenTtlDays();
  if (!label.ok || !url.ok || !ttl.ok) {
    throw new McpConfigError(mcpProblems([label, url, ttl]));
  }
  const issuedAt = Math.floor(clock() / 1000);
  const expiresAt = issuedAt + ttl.value * DAY_SECONDS;
  const sessionVersion = owner.sessionVersion === undefined ? {} : { sv: owner.sessionVersion };
  const claimRolesClaim = owner.claimRoles && owner.claimRoles.length > 0 ? { claimRoles: owner.claimRoles } : {};
  const token = await new SignJWT({
    role: owner.role,
    scope: MCP_TOKEN_SCOPE,
    ...sessionVersion,
    ...claimRolesClaim,
    ...(owner.idpSubject === undefined ? {} : { idpSubject: owner.idpSubject, idpIssuer: owner.idpIssuer }),
  })
    .setProtectedHeader({ alg: "HS256", typ: MCP_TOKEN_TYPE })
    .setSubject(owner.username)
    .setJti(crypto.randomUUID())
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .setAudience(url.value)
    .sign(await mcpSigningKey(label.value));
  return { token, expiresAt: new Date(expiresAt * 1000), url: url.value };
}

export async function verifyMcpToken(token: string): Promise<McpTokenClaims> {
  const label = readMcpTokenLabel();
  // Read beside the label, before the first await, so that a token is judged by the settings of one moment.
  const url = readMcpUrl();
  if (!label.ok) throw new McpTokenError("channel_unconfigured");
  // Outside the try on purpose: a missing JWT_SECRET is the server's fault, not the token's.
  const key = await mcpSigningKey(label.value);
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      typ: MCP_TOKEN_TYPE,
      requiredClaims: REQUIRED_CLAIMS,
    }));
  } catch {
    throw new McpTokenError("invalid");
  }
  const { sub, role, scope, jti, iat, exp, aud, sv, claimRoles } = payload;
  const identity = identityClaims(payload);
  if (
    identity === null ||
    (sv !== undefined && (typeof sv !== "number" || !Number.isSafeInteger(sv) || sv < 0)) ||
    (claimRoles !== undefined && (!Array.isArray(claimRoles) || !claimRoles.every((r) => typeof r === "string"))) ||
    typeof sub !== "string" ||
    sub === "" ||
    (role !== "admin" && role !== "user") ||
    scope !== MCP_TOKEN_SCOPE ||
    typeof jti !== "string" ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    typeof aud !== "string"
  ) {
    throw new McpTokenError("invalid");
  }
  if (!url.ok) throw new McpTokenError("channel_unconfigured");
  if (aud !== url.value) throw new McpTokenError("invalid");
  return {
    sub,
    role,
    scope: MCP_TOKEN_SCOPE,
    jti,
    iat,
    exp,
    aud,
    ...(sv === undefined ? {} : { sv }),
    ...(claimRoles !== undefined ? { claimRoles: claimRoles as string[] } : {}),
    ...identity,
  };
}

export const mcpTokenVerifier: OAuthTokenVerifier = {
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    let claims: McpTokenClaims;
    try {
      claims = await verifyMcpToken(token);
    } catch (error) {
      if (error instanceof McpTokenError) {
        // The cause is attached after construction: OAuthError's third parameter is errorUri,
        // which would add error_uri to the body and break the byte-identical 401s.
        throw Object.assign(new OAuthError(OAuthErrorCode.InvalidToken, MCP_TOKEN_INVALID_MESSAGE), { cause: error });
      }
      throw error;
    }
    return {
      token,
      clientId: claims.jti,
      scopes: [MCP_TOKEN_SCOPE],
      expiresAt: claims.exp,
      resource: new URL(claims.aud),
      extra: {
        username: claims.sub,
        role: claims.role,
        ...(claims.sv === undefined ? {} : { sessionVersion: claims.sv }),
        ...(claims.claimRoles === undefined ? {} : { claimRoles: claims.claimRoles }),
        ...(claims.idpSubject === undefined ? {} : { idpSubject: claims.idpSubject, idpIssuer: claims.idpIssuer }),
      },
    };
  },
};

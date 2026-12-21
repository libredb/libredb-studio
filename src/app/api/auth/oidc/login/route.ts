import { getBasePath, withBasePath } from "@/lib/config/base-path";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  getOIDCConfig,
  discoverProvider,
  generateAuthUrl,
  encryptState,
  getPublicOrigin,
  readOidcPublicOrigin,
} from "@/lib/oidc";
import { OIDC_STATE_COOKIE, cookieDeletion } from "@/lib/auth-cookies";
import { studioCookie } from "@/lib/studio-cookie";
import { logger } from "@/lib/logger";
import { clientAddress } from "@/lib/api/client-address";
import { emitAuditEvent, type AuditReason } from "@/lib/audit";
import { AuthConfigError } from "@/lib/auth-errors";
import { RETURN_PATH_PARAM, safeReturnPath } from "@/lib/api/session-ended";
import { accessReviewEnabled } from "@/lib/kubernetes-access/config";
import { ACCESS_REVIEW_RETRY_COOKIE, retryLoopTripped } from "@/lib/kubernetes-access/session-guard";

const ROUTE = "GET /api/auth/oidc/login";

/** Same shape and isolation as the callback route's auditFailure: a broken audit sink must never change the redirect. */
function auditFailure(reason: AuditReason, ip: string): void {
  try {
    emitAuditEvent({
      type: "login_failure",
      action: "login",
      target: ROUTE,
      user: "anonymous",
      result: "failure",
      reason,
      ip,
    });
  } catch (auditError) {
    logger.error("Failed to record OIDC login_failure audit event", auditError, { route: ROUTE });
  }
}

export async function GET(request: Request) {
  let origin: string | undefined;
  const ip = clientAddress(request);

  // Set once discovery has answered, so the catch below can tell a failure on the way to the
  // provider from a failure after it answered. A boolean rather than a nested try so the redirect
  // is still built in exactly one place.
  let discovered = false;
  try {
    origin = readOidcPublicOrigin() ?? getPublicOrigin(request);
    const cookieStore = await cookies();
    const marker = await studioCookie(ACCESS_REVIEW_RETRY_COOKIE, getBasePath() || "/");

    // The Kubernetes access review's loop guard (src/lib/kubernetes-access/session-guard.ts): a session's groups record
    // went missing again right after the silent sign-in that wrote it, so another round trip to the provider would only
    // repeat it. The sign-in page says so instead, and the marker is consumed, so signing in by hand tries once more.
    if (accessReviewEnabled() && retryLoopTripped(cookieStore.get(marker.name)?.value)) {
      cookieStore.delete(cookieDeletion(marker));
      auditFailure("oidc_groups_lost", ip);
      return NextResponse.redirect(`${origin}${withBasePath("/login")}?error=oidc_groups_lost`);
    }

    const oidcConfig = getOIDCConfig();
    const config = await discoverProvider(oidcConfig);
    discovered = true;

    const redirectUri = `${origin}${withBasePath("/api/auth/oidc/callback")}`;

    const { url, state } = await generateAuthUrl(config, redirectUri, oidcConfig.scope, oidcConfig.prompt);

    // Store PKCE state in signed cookie. The Secure flag follows the same rule
    // as the session cookie: a state cookie the browser drops takes the PKCE
    // verifier with it, and the callback fails on a missing state. The return path (#1420) rides
    // in the same signed cookie, so the provider round trip cannot alter it.
    const returnTo = safeReturnPath(new URL(request.url).searchParams.get(RETURN_PATH_PARAM));
    const stateCookie = await encryptState(returnTo === null ? state : { ...state, return_to: returnTo });
    const stateScope = await studioCookie(OIDC_STATE_COOKIE, getBasePath() || "/");
    cookieStore.set(stateScope.name, stateCookie, {
      httpOnly: true,
      secure: stateScope.secure,
      sameSite: "lax",
      maxAge: 300, // 5 minutes
      path: stateScope.path,
    });

    return NextResponse.redirect(url.toString());
  } catch (error) {
    logger.error("OIDC login error", error, { route: ROUTE });
    // Classified by type first, as the callback route does: AuthConfigError is the operator's
    // problem (missing OIDC_* variables, a non-https issuer, an unusable JWT secret) wherever it
    // was thrown, and trying again cannot fix it. Anything else is placed by where it happened.
    // Before discovery answered, it is the provider that did not: an issuer that does not
    // resolve, a TLS failure, a response that is not JSON or names a different issuer. After it
    // answered - a document that parses but lacks an endpoint, PKCE, the state cookie, the cookie
    // store - it is the callback route's generic oidc_failed, for which "try again" is the right
    // advice.
    const errorCode = error instanceof AuthConfigError ? "oidc_config" : discovered ? "oidc_failed" : "oidc_discovery";
    auditFailure(errorCode, ip);
    return NextResponse.redirect(`${origin ?? getPublicOrigin(request)}${withBasePath("/login")}?error=${errorCode}`);
  }
}

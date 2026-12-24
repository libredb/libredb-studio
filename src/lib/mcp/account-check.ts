import type { AuthInfo } from "@modelcontextprotocol/server";
import { authProvider } from "@/lib/config/auth-provider";
import { storedAccountAllows } from "@/lib/local-accounts";
import { logger } from "@/lib/logger";
import { MCP_PATH } from "./setting-rules";

/**
 * Whether the account behind a verified MCP token still backs it (#784). A token lives for days,
 * so an account that is disabled, demoted, deleted, has its password reset or has a passkey removed
 * must lose it at the next call, exactly as its session does. Called by the route only: src/proxy.ts is a separately compiled entry that
 * must not load the storage drivers, and stays a signature check.
 *
 * In oidc mode a token must name its owner's provider subject, as a cookie session must (src/lib/auth.ts): one minted by
 * an earlier release, or in local mode before a switch, names only a display name two people can share, so it is
 * refused and its owner mints another. The subject is not handed on: MCP stays off under governance (./config.ts).
 *
 * A registry that cannot be read reports an outage (store_unavailable) rather than refusing or trusting the token (#1942).
 */
export async function mcpTokenOwnerAllowed(authInfo: AuthInfo): Promise<boolean | "store_unavailable"> {
  const { username, role, sessionVersion, idpSubject } = authInfo.extra ?? {};
  if (typeof username !== "string" || (role !== "admin" && role !== "user")) return false;
  try {
    if (authProvider() === "oidc" && idpSubject === undefined) return false;
    return await storedAccountAllows({
      username,
      role,
      sessionVersion: typeof sessionVersion === "number" ? sessionVersion : undefined,
    });
  } catch (error) {
    logger.error("Could not read the account registry, store unavailable", error, { route: MCP_PATH });
    return "store_unavailable";
  }
}

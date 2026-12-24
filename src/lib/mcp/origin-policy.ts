import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { configuredOriginHostnames } from "@/lib/api/origin-check";
import { readMcpUrl } from "./config";

/**
 * The MCP endpoint's Origin and Host gate (#246), called by the proxy and by the route, so the two
 * layers cannot answer one request differently. The Origin is checked in both, always. The Host is
 * the proxy's to check only while the environment holds the address and the token label or for a
 * method the route does not serve, and the route's in every case.
 *
 * Origin runs on every method, GET included, which checkOrigin exempts, because the transport's
 * Origin rule binds every connection. Host runs only on a loopback bind, where DNS rebinding is
 * what reaches a local server; containers resolve HOSTNAME to "::" or 0.0.0.0 and rely on the
 * Origin check and the token. The allowlists are the localhost names and the ALLOWED_ORIGINS hosts,
 * never the request's Host or X-Forwarded-Host, which under rebinding carry the attacker's name.
 * The Host list also takes the canonical URL's host; the Origin list does not, because it runs
 * before the token, and an answer that changed with LIBREDB_MCP_URL would tell an unauthenticated
 * caller whether MCP is configured. MCP clients are not browsers and send no Origin, so only a
 * browser-based client needs its origin in ALLOWED_ORIGINS. The SDK's validators ignore ports,
 * refuse a present but unparseable Origin, and refuse a missing Host.
 */

export type McpOriginHostReason = "origin_mismatch" | "mcp_host_not_allowed";

export interface McpOriginHostRefusal {
  readonly response: Response;
  readonly reason: McpOriginHostReason;
}

/**
 * Whether HOSTNAME binds this machine only, by the launcher's rule (bin/lib/launcher-utils.mjs):
 * 127.0.0.0/8, ::1 bracketed or not, or localhost (#2244). An unset or empty HOSTNAME is not a
 * loopback bind: the standalone server then binds 0.0.0.0.
 */
export function isLoopbackBind(): boolean {
  const host = (process.env.HOSTNAME ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1");
  return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The canonical URL's host when LIBREDB_MCP_URL is valid. An invalid URL adds nothing here: the
 * bearer gate refuses the request for it as an unconfigured channel.
 */
function canonicalHostnames(): string[] {
  const url = readMcpUrl();
  return url.ok ? [new URL(url.value).hostname] : [];
}

export function mcpOriginAllowlist(): string[] {
  return [...localhostAllowedOrigins(), ...configuredOriginHostnames()];
}

export function mcpHostAllowlist(): string[] {
  return [...localhostAllowedHostnames(), ...canonicalHostnames(), ...configuredOriginHostnames()];
}

/** The Origin half; mcpOriginHostRefusal calls it, so the two cannot differ. */
export function mcpOriginRefusal(request: Request): McpOriginHostRefusal | null {
  const origin = originValidationResponse(request, mcpOriginAllowlist());
  return origin === undefined ? null : { response: origin, reason: "origin_mismatch" };
}

export function mcpOriginHostRefusal(request: Request): McpOriginHostRefusal | null {
  const origin = mcpOriginRefusal(request);
  if (origin !== null) return origin;
  if (!isLoopbackBind()) return null;
  const host = hostHeaderValidationResponse(request, mcpHostAllowlist());
  return host === undefined ? null : { response: host, reason: "mcp_host_not_allowed" };
}

/**
 * What the reader of the address of MCP (./config.ts) and the page that saves them (src/lib/settings/accepted.ts) both
 * hold it to, so that a saved text is one its reader takes as it stands. It imports nothing: the reader is reached
 * by src/proxy.ts, and the page's rule by the service that holds the stored settings.
 */

export const MCP_PATH = "/api/mcp";

/** What keeps a text from being the address of MCP. */
export type McpAddressFault = "unreadable" | "scheme" | "user" | "query" | "path";

/** The address of MCP in `text`, in the spelling every token is bound to, or what is wrong with it. */
export function mcpAddress(text: string): { readonly address: string } | { readonly fault: McpAddressFault } {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (url === null) return { fault: "unreadable" };
  if (url.protocol !== "http:" && url.protocol !== "https:") return { fault: "scheme" };
  if (url.username !== "" || url.password !== "") return { fault: "user" };
  // A `?` or a `#` with nothing behind it is in the text alone.
  if (text.includes("?") || text.includes("#")) return { fault: "query" };
  if (!url.pathname.endsWith(MCP_PATH)) return { fault: "path" };
  return { address: `${url.origin}${url.pathname}` };
}

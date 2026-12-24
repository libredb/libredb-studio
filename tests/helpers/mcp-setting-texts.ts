/** The texts the page takes for each setting of MCP and those it does not, asked of its rule and of a save. */
import { readMcpSwitch, readMcpTokenLabel, readMcpTokenTtlDays, readMcpUrl } from "@/lib/mcp/config";
import type { SettingSource } from "@/lib/settings/values";

export const MCP_READERS = {
  LIBREDB_MCP_ENABLED: readMcpSwitch,
  LIBREDB_MCP_URL: readMcpUrl,
  LIBREDB_MCP_TOKEN_LABEL: readMcpTokenLabel,
  LIBREDB_MCP_TOKEN_TTL_DAYS: readMcpTokenTtlDays,
} as const satisfies Record<string, (source: SettingSource) => object>;

export type McpName = keyof typeof MCP_READERS;

/** The setting, what is typed and what is stored. */
export const MCP_ACCEPTED: readonly (readonly [McpName, string, string])[] = [
  ["LIBREDB_MCP_ENABLED", "true", "true"],
  ["LIBREDB_MCP_ENABLED", " false\n", "false"],
  ["LIBREDB_MCP_URL", "https://studio.test/api/mcp", "https://studio.test/api/mcp"],
  ["LIBREDB_MCP_URL", " http://127.0.0.1:3000/api/mcp\n", "http://127.0.0.1:3000/api/mcp"],
  ["LIBREDB_MCP_URL", "https://studio.test/tools/studio/api/mcp", "https://studio.test/tools/studio/api/mcp"],
  ["LIBREDB_MCP_URL", "HTTPS://Studio.TEST:443/x/../api/mcp", "https://studio.test/api/mcp"],
  ["LIBREDB_MCP_URL", "https://[::1]:8443/api/mcp", "https://[::1]:8443/api/mcp"],
  ["LIBREDB_MCP_URL", "https://studio.test/a b/api/mcp", "https://studio.test/a%20b/api/mcp"],
  ["LIBREDB_MCP_TOKEN_LABEL", " team a, 2026 \n", "team a, 2026"],
  ["LIBREDB_MCP_TOKEN_LABEL", "Ünïcode?#://", "Ünïcode?#://"],
  ["LIBREDB_MCP_TOKEN_TTL_DAYS", "1", "1"],
  ["LIBREDB_MCP_TOKEN_TTL_DAYS", " 007 ", "7"],
  ["LIBREDB_MCP_TOKEN_TTL_DAYS", "365", "365"],
];

const EMPTY = "Type a value, or use the default.";
const UNSEEN = "This text holds a character that cannot be seen. Type it instead of pasting it.";
const SWITCH = "Choose true or false.";
const SCHEME = "Type an address that begins with http:// or https://.";
const UNREADABLE = "Studio cannot read this address. Check the host and the port.";
const USER = "An address cannot hold a user name or a password.";
const QUERY = "An address cannot hold a query or a fragment.";
const PATH = "Type an address that ends in /api/mcp, with nothing behind it.";
const DAYS = "Type a whole number of days from 1 to 365.";

/** The setting, what is typed and what is wrong with it. */
export const MCP_REFUSED: readonly (readonly [McpName, string, string])[] = [
  ...(["yes", "on", "1", "TRUE"] as const).map((typed) => ["LIBREDB_MCP_ENABLED", typed, SWITCH] as const),
  ["LIBREDB_MCP_URL", "", EMPTY],
  ["LIBREDB_MCP_URL", "ftp://studio.test/api/mcp", SCHEME],
  ["LIBREDB_MCP_URL", "studio.test/api/mcp", SCHEME],
  ["LIBREDB_MCP_URL", "https://studio.test:99999/api/mcp", UNREADABLE],
  ["LIBREDB_MCP_URL", "https://ada@studio.test/api/mcp", USER],
  ["LIBREDB_MCP_URL", "https://studio.test/api/mcp?x", QUERY],
  ["LIBREDB_MCP_URL", "https://studio.test/api/mcp#x", QUERY],
  ["LIBREDB_MCP_URL", "https://studio.test/api/mcp?", QUERY],
  ["LIBREDB_MCP_URL", "https://studio.test/api/mcp#", QUERY],
  ["LIBREDB_MCP_URL", "https://studio.test/api/mcp/", PATH],
  ["LIBREDB_MCP_URL", "https://studio.test/elsewhere", PATH],
  ["LIBREDB_MCP_URL", "https://studio.test/\u200bapi/mcp", UNSEEN],
  ["LIBREDB_MCP_TOKEN_LABEL", " ", EMPTY],
  ["LIBREDB_MCP_TOKEN_LABEL", "two\nlines", UNSEEN],
  ...(["0", "366", "1.5", "-1", "30d"] as const).map((typed) => ["LIBREDB_MCP_TOKEN_TTL_DAYS", typed, DAYS] as const),
];

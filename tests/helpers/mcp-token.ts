/**
 * The MCP channel for one test (#246): enabled, the harness's URL as the canonical address, and a
 * label written in words, each replaceable and each removable with null, plus tokens minted at run
 * time with the test JWT_SECRET, never committed ones.
 */
import {
  MCP_ENABLED_ENV,
  MCP_TOKEN_LABEL_ENV,
  MCP_TOKEN_TTL_DAYS_ENV,
  MCP_URL_ENV,
} from "@/lib/mcp/config";
import { mintMcpToken, type McpTokenOwner } from "@/lib/mcp/token";
import { MCP_DEFAULT_URL_ENV } from "@/lib/settings/values";
import { MCP_TEST_URL } from "./mcp-harness";
import { NOTHING_FOR_MCP, type StoredTexts, useStoredSettings } from "./stored-settings";

export const TEST_CHANNEL_LABEL = "test-channel-label";

export interface ChannelOverrides {
  readonly url?: string | null;
  readonly label?: string | null;
  readonly enabled?: string | null;
  readonly ttlDays?: string | null;
}

export function useMcpChannel(overrides: ChannelOverrides = {}): () => void {
  const values: Array<[string, string | null]> = [
    [MCP_ENABLED_ENV, overrides.enabled === undefined ? "true" : overrides.enabled],
    [MCP_URL_ENV, overrides.url === undefined ? MCP_TEST_URL : overrides.url],
    // With `url: null` there is no address at all, whatever the shell of the test run holds.
    [MCP_DEFAULT_URL_ENV, null],
    [MCP_TOKEN_LABEL_ENV, overrides.label === undefined ? TEST_CHANNEL_LABEL : overrides.label],
    [MCP_TOKEN_TTL_DAYS_ENV, overrides.ttlDays === undefined ? null : overrides.ttlDays],
  ];
  const saved = values.map(([name]) => [name, process.env[name]] as const);
  for (const [name, value] of values) {
    if (value === null) delete process.env[name];
    else process.env[name] = value;
  }
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/** An environment that says nothing about MCP. */
export const NO_MCP_ENVIRONMENT: ChannelOverrides = { url: null, label: null, enabled: null, ttlDays: null };

/** What the page saves to turn MCP on. */
const STORED_MCP = {
  ...NOTHING_FOR_MCP,
  LIBREDB_MCP_ENABLED: "true",
  LIBREDB_MCP_URL: MCP_TEST_URL,
  LIBREDB_MCP_TOKEN_LABEL: "stored-channel-label",
  // Asked with the status of MCP: whether it may use the connections people keep for themselves.
  LIBREDB_AI_ON_USER_CONNECTIONS: null,
} as const satisfies StoredTexts;

/**
 * The MCP channel for one test out of the stored settings: `stored` over what the page saves, or the reason no stored
 * value is known, behind an environment that says nothing about MCP unless the test gives one.
 */
export function useStoredMcpChannel(
  stored: Parameters<typeof useStoredSettings>[0] = {},
  environment: ChannelOverrides = NO_MCP_ENVIRONMENT,
): () => void {
  const removeStore = useStoredSettings(typeof stored === "string" ? stored : { ...STORED_MCP, ...stored });
  const restoreEnvironment = useMcpChannel(environment);
  return () => {
    restoreEnvironment();
    removeStore();
  };
}

export async function mintTestToken(
  owner: McpTokenOwner = { username: "alice", role: "admin" },
  clock?: () => number,
): Promise<string> {
  return (await mintMcpToken(owner, clock)).token;
}

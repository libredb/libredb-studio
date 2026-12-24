/** What the card of MCP works out before a save: what the change ends, and what it suggests for an empty field. */
import { MCP_PATH, mcpAddress, mcpSwitch } from "@/lib/mcp/setting-rules";
import type { SettingRow } from "@/lib/settings/answer";
import type { SettingTexts } from "./setting-texts";

export const MCP_ENABLED = "LIBREDB_MCP_ENABLED";
export const MCP_ADDRESS = "LIBREDB_MCP_URL";
export const MCP_LABEL = "LIBREDB_MCP_TOKEN_LABEL";

export interface McpChange {
  readonly set: SettingTexts;
  readonly unset: readonly string[];
}

/** What a token is bound to, as the reader of each makes it of a text; null for a text it does not take. */
const READERS: Readonly<Record<string, (text: string) => string | null>> = {
  [MCP_ADDRESS]: (text) => {
    const read = mcpAddress(text.trim());
    return "address" in read ? read.address : null;
  },
  [MCP_LABEL]: (text) => text.trim() || null,
};

const rowOf = (rows: readonly SettingRow[], name: string) => rows.find((row) => row.name === name);

/**
 * The value in force that a token is bound to; undefined where there is none, which one with a problem is too. A usable
 * one the page hides is null.
 */
function boundTo(row: SettingRow | undefined): string | null | undefined {
  if (row === undefined || !row.isSet || row.problem !== null) return undefined;
  if (row.value === null) return null;
  return READERS[row.name]!(row.value) ?? undefined;
}

/** Whether `change` puts another value of `row` in force than the one there is. */
function isReplaced(row: SettingRow, { set, unset }: McpChange): boolean {
  const { name, lockedBy } = row;
  const read = READERS[name]!;
  if (lockedBy !== null) return false;
  if (unset.includes(name)) return read(row.default ?? "") !== boundTo(row);
  const text = Object.hasOwn(set, name) ? read(set[name]!) : null;
  // The server refuses a text its reader does not take. It refuses some others too, which are asked about all the same.
  return text !== null && text !== boundTo(row);
}

/**
 * True when an address and a label are in force and this change puts another one of either in force; a removed address
 * leaves `row.default`, which is the launcher's.
 */
export function endsMcpTokens(rows: readonly SettingRow[], change: McpChange): boolean {
  const bound = Object.keys(READERS).map((name) => rowOf(rows, name));
  return (
    bound.every((row) => boundTo(row) !== undefined) &&
    bound.some((row) => row !== undefined && isReplaced(row, change))
  );
}

/** Whether MCP is switched on and nothing holds it off. */
export function isMcpSwitchedOn(rows: readonly SettingRow[]): boolean {
  const row = rowOf(rows, MCP_ENABLED);
  return row?.problem === null && mcpSwitch(row.value ?? "") === "on";
}

/** What to fill in for the address and the label where neither the environment, the store nor the launcher has one. */
export function mcpSuggestions(
  rows: readonly SettingRow[],
  { origin, basePath, label }: { readonly origin: string; readonly basePath: string; readonly label: string },
): SettingTexts {
  const texts = { [MCP_ADDRESS]: `${origin}${basePath}${MCP_PATH}`, [MCP_LABEL]: label };
  return Object.fromEntries(
    // A value the page does not show has another source.
    Object.entries(texts).filter(([name]) => rowOf(rows, name)?.source === "unset"),
  );
}

/**
 * Whether the server puts a new label in place of the one in `set`, by which a record is replaced as a whole: it keeps
 * only the label that both this Studio holds and the record in the store shows, and only beside the address in force.
 */
function renewsLabel(rows: readonly SettingRow[], set: SettingTexts): boolean {
  const label = rowOf(rows, MCP_LABEL);
  if (label === undefined || label.lockedBy !== null || set[MCP_LABEL] === undefined) return false;
  const isHeld = set[MCP_LABEL] === label.stored?.held;
  if (!isHeld || label.stored?.value !== label.stored?.held) return true;
  const address = rowOf(rows, MCP_ADDRESS);
  if (address === undefined || address.lockedBy !== null) return false;
  const read = (text: string | null | undefined) => READERS[MCP_ADDRESS]!(text ?? address.default ?? "");
  return read(set[MCP_ADDRESS]) !== read(address.stored?.held);
}

/**
 * What replacing the record as a whole by `set` does to the tokens made so far: "renewed" where a new label ends them,
 * "ended" where another address or label does, or none, and null where they stay. A Studio that started on a refused
 * record does not know what is in force, so there a label or an address the record shows and `set` lacks counts too.
 */
export function recordEndsMcpTokens(rows: readonly SettingRow[], set: SettingTexts): "renewed" | "ended" | null {
  if (renewsLabel(rows, set)) return "renewed";
  const unset = Object.keys(READERS).filter((name) => !Object.hasOwn(set, name));
  const isLost = unset.some((name) => {
    const row = rowOf(rows, name);
    return row?.source === "unknown" && row.stored !== null && row.stored.value !== null;
  });
  return isLost || endsMcpTokens(rows, { set, unset }) ? "ended" : null;
}

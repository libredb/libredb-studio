/** What Admin, Settings works out about MCP before a save: what the change ends, and what an empty field is filled with. */
import { MCP_PATH, mcpAddress, mcpSwitch } from "@/lib/mcp/setting-rules";
import type { RevertChange, SettingRow } from "@/lib/settings/answer";
import type { SettingTexts } from "./setting-texts";

export const MCP_ENABLED = "LIBREDB_MCP_ENABLED";
export const MCP_ADDRESS = "LIBREDB_MCP_URL";
export const MCP_LABEL = "LIBREDB_MCP_TOKEN_LABEL";

export interface McpChange {
  readonly set: SettingTexts;
  readonly unset: readonly string[];
}

/**
 * What a change of the stored values as a whole does to the tokens made so far: "renewed" where a new label ends them,
 * "ended" where another address or label does, or none, and "uncertain" where this Studio cannot tell that they stay.
 */
export type McpTokensEnd = "renewed" | "ended" | "uncertain";

/** What a token is bound to, as the reader of each makes it of a text; null for a text it does not take. */
const READERS: Readonly<Record<string, (text: string) => string | null>> = {
  [MCP_ADDRESS]: (text) => {
    const read = mcpAddress(text.trim());
    return "address" in read ? read.address : null;
  },
  [MCP_LABEL]: (text) => text.trim() || null,
};

const rowOf = (rows: readonly SettingRow[], name: string) => rows.find((row) => row.name === name);

/** The rows of what a token is bound to. */
const boundRows = (rows: readonly SettingRow[]) => rows.filter(({ name }) => Object.hasOwn(READERS, name));

const isUnknown = (row: SettingRow | undefined): boolean => row?.source === "unknown";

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
  if (unset.includes(name)) {
    const left = read(row.default ?? "");
    return left === null || left !== boundTo(row);
  }
  const text = Object.hasOwn(set, name) ? read(set[name]!) : null;
  // The server refuses a text its reader does not take. It refuses some others too, which are asked about all the same.
  return text !== null && text !== boundTo(row);
}

/** Whether an address and a label are in force, without which no token works; null where this Studio does not know it. */
function canTokensWork(rows: readonly SettingRow[]): boolean | null {
  const bound = Object.keys(READERS).map((name) => rowOf(rows, name));
  if (bound.some((row) => !isUnknown(row) && boundTo(row) === undefined)) return false;
  return bound.some(isUnknown) ? null : true;
}

/**
 * True when an address and a label are in force and this change puts another one of either in force; a removed address
 * leaves `row.default`, which is the launcher's.
 */
export function endsMcpTokens(rows: readonly SettingRow[], change: McpChange): boolean {
  return canTokensWork(rows) === true && boundRows(rows).some((row) => isReplaced(row, change));
}

/**
 * What a change of the stored values as a whole does to the tokens, null where they stay. A Studio that started on a
 * refused record does not know what is in force, so there a label or an address the record shows and the change takes
 * away counts too.
 */
function tokensEnd(rows: readonly SettingRow[], change: McpChange, isRenewed: boolean): McpTokensEnd | null {
  const canWork = canTokensWork(rows);
  if (canWork === false) return null;
  if (isRenewed) return "renewed";
  const isLost = boundRows(rows).some(
    (row) => isUnknown(row) && change.unset.includes(row.name) && (row.stored?.value ?? null) !== null,
  );
  if (isLost || endsMcpTokens(rows, change)) return "ended";
  return canWork === null ? "uncertain" : null;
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

/** What replacing the record as a whole by `set` does to the tokens made so far, null where they stay. */
export function recordEndsMcpTokens(rows: readonly SettingRow[], set: SettingTexts): McpTokensEnd | null {
  const unset = Object.keys(READERS).filter((name) => !Object.hasOwn(set, name));
  return tokensEnd(rows, { set, unset }, renewsLabel(rows, set));
}

/** What going back does to the tokens made so far, by the changes of its preview; null where they stay. */
export function goingBackEndsMcpTokens(
  rows: readonly SettingRow[],
  changes: readonly RevertChange[],
): McpTokensEnd | null {
  const set = Object.fromEntries(changes.flatMap(({ name, after }) => (after === null ? [] : [[name, after]])));
  const unset = changes.filter(({ after }) => after === null).map(({ name }) => name);
  const isRenewed = changes.some(({ renewed, lockedBy }) => renewed === true && lockedBy === null);
  return tokensEnd(rows, { set, unset }, isRenewed);
}

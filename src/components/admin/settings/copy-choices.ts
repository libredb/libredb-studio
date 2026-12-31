/** Which settings a copy from the environment takes, and what it means for the key of the AI model and where it goes. */
import type { EnvironmentCopy, SettingRow } from "@/lib/settings/answer";

export const KEY = "LLM_API_KEY";
/** The settings that say where the key goes. */
const PLACES = ["LLM_PROVIDER", "LLM_API_URL"];

/** A setting whose variable is set, on a server that knows what is stored. */
export type CopyRow = SettingRow & { readonly copy: EnvironmentCopy };

export const copyRows = (settings: readonly SettingRow[]): CopyRow[] =>
  settings.filter((row): row is CopyRow => row.copy !== null);

export const isPlace = ({ name }: SettingRow): boolean => PLACES.includes(name);

/** Whether a copy would change what Studio holds, and nothing stands against it. */
export const canBeCopied = ({ copy }: SettingRow): boolean =>
  copy !== null && copy.stored !== "same" && copy.problem === null;

/** The saved provider and address that are not used, because the key's variable is there and theirs are not. */
export const placesBehindTheKey = (settings: readonly SettingRow[]): SettingRow[] =>
  settings.filter((row) => isPlace(row) && row.copy === null && row.stored !== null && row.lockedBy === KEY);

/** One line of the list to choose from. */
export interface CopyLine {
  readonly row: CopyRow;
  readonly isChosen: boolean;
  /** Whether the person decides about it. */
  readonly isOpen: boolean;
  /** Whether only a new sign-in opens it. */
  readonly needsSignIn: boolean;
  /** Whether it goes because the key does. */
  readonly goesWithTheKey: boolean;
}

/**
 * The lines of `rows`: chosen is what can be copied and was not taken out. The key takes its provider and its address
 * with it, and some settings need a recent sign-in.
 */
export function copyLines(
  rows: readonly CopyRow[],
  takenOut: ReadonlySet<string>,
  signedInRecently: boolean,
): CopyLine[] {
  const needsSignIn = (row: CopyRow) => canBeCopied(row) && !signedInRecently && row.needsRecentSignIn;
  const isFree = (row: CopyRow) => canBeCopied(row) && !needsSignIn(row);
  const isKeyChosen = rows.some((row) => row.name === KEY && isFree(row) && !takenOut.has(KEY));
  return rows.map((row) => {
    const isFreeRow = isFree(row);
    const goesWithTheKey = isFreeRow && isKeyChosen && isPlace(row);
    return {
      row,
      needsSignIn: needsSignIn(row),
      goesWithTheKey,
      isOpen: isFreeRow && !goesWithTheKey,
      isChosen: isFreeRow && (goesWithTheKey || !takenOut.has(row.name)),
    };
  });
}

/**
 * The document of one settings version: its members, and how the stored text is read.
 *
 * Reading says what a text holds and never whether Studio wrote it; the signature beside it says that. A member and an
 * action this Studio does not know are ignored, so a later one adds such only where an older one may ignore it, and
 * raises `v` otherwise.
 *
 * It imports nothing at run time, so that reading a document needs neither the store nor the list of settings.
 */

export interface SettingsDocument {
  readonly v: 1;
  /** The number of its row. */
  readonly version: number;
  /** When it was saved, as `toISOString` writes it. */
  readonly at: string;
  /** Who saved it. */
  readonly by: string;
  /** What it was saved for: a label, which a newer Studio may have more of. */
  readonly action: string;
  /** The names whose stored text this version changed. */
  readonly changed: readonly string[];
  /** The stored text of each setting that is not a secret. */
  readonly values: Readonly<Record<string, string>>;
  /** The name of each stored secret, with the SHA-256 of its sealed text. */
  readonly secrets: Readonly<Record<string, string>>;
  /** The version whose values it took, only with the action `revert`. */
  readonly wentBackTo?: number;
}

export type ReadDocument =
  | { readonly kind: "document"; readonly document: SettingsDocument }
  /** Its `v` is not this Studio's. */
  | { readonly kind: "newer" }
  | { readonly kind: "unreadable" };

/** The most characters the text of one setting holds. */
export const SETTING_TEXT_MAX = 4096;

const UNREADABLE: ReadDocument = { kind: "unreadable" };

const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

const isText = (value: unknown): value is string => typeof value === "string";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTexts(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every(isText);
}

function isTime(value: unknown): value is string {
  if (!isText(value)) return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value;
}

/** The JSON object `text` holds, or null for anything else. */
function objectIn(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function readDocument(text: string): ReadDocument {
  const read = objectIn(text);
  if (read === null || read.v === undefined) return UNREADABLE;
  if (read.v !== 1) return { kind: "newer" };
  const { version, at, by, action, changed, values, secrets, wentBackTo } = read;
  if (!isVersion(version) || (wentBackTo !== undefined && !isVersion(wentBackTo))) return UNREADABLE;
  if (!isTime(at) || !isText(by) || !isText(action)) return UNREADABLE;
  if (!Array.isArray(changed) || !changed.every(isText)) return UNREADABLE;
  if (!isTexts(values) || !isTexts(secrets)) return UNREADABLE;
  const document: SettingsDocument = { v: 1, version, at, by, action, changed, values, secrets };
  return { kind: "document", document: wentBackTo === undefined ? document : { ...document, wentBackTo } };
}

/** A name as an environment variable is written, which is how a setting is named. */
const SHOWN_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Whether `name` has the form of a setting's name: any other one that nobody signed can be anything. */
export const isSettingName = (name: string): boolean => SHOWN_NAME.test(name);

/** Puts names, each there once, in the order of their characters, which the language of a host does not change. */
export const byName = (one: string, other: string): number => (one < other ? -1 : 1);

/** Several times what any Studio has settings, so that a page never draws whatever somebody wrote into the store. */
const SHOWN_NAMES_MAX = 1000;

/**
 * The names and texts of a document nobody vouches for, for display only: those of a form a setting has, since the rest
 * can be anything. Null when the text holds no values to read, or more than SHOWN_NAMES_MAX.
 */
export function shownValues(text: string): Readonly<Record<string, string>> | null {
  const values = objectIn(text)?.values;
  if (!isObject(values)) return null;
  const shown = Object.entries(values).filter(
    (entry): entry is [string, string] =>
      isSettingName(entry[0]) && isText(entry[1]) && entry[1].length <= SETTING_TEXT_MAX,
  );
  return shown.length > SHOWN_NAMES_MAX ? null : Object.fromEntries(shown);
}

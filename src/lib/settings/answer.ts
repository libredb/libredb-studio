/**
 * What `GET /api/admin/settings` answers (./screen), imported by the page as types only, so the list of settings itself
 * never reaches the browser.
 */

/** The part of Studio a setting belongs to, in the order the page shows them. */
export type SettingGroup =
  | "ai"
  | "agent"
  | "mcp"
  | "rate-limits"
  | "file-limits"
  | "policy"
  | "sign-in"
  | "storage"
  | "network"
  | "connections"
  | "providers"
  | "cluster"
  | "governance";

/** How the page edits a setting; other kinds and units join with the first setting that has them. */
export interface SettingControl {
  readonly kind: "number";
  readonly min: number;
  /** Null where the only bound is the largest whole number JavaScript holds exactly. */
  readonly max: number | null;
  /** What 0 does where it is accepted beside the range, or null where it is not. */
  readonly zero: string | null;
  readonly unit: "bytes";
}

/** One setting of the server as an administrator sees it. */
export interface SettingRow {
  /** The name of its environment variable. */
  readonly name: string;
  readonly group: SettingGroup;
  readonly label: string;
  /** What it does, in one sentence. */
  readonly help: string;
  /** Whether its value never leaves the server. */
  readonly secret: boolean;
  /**
   * Where the value comes from; `generated` is a secret Studio made at its first start, `launcher` a value the npx
   * launcher gives each start and an operator may replace.
   */
  readonly source: "environment" | "generated" | "launcher" | "default" | "unset";
  /**
   * The value the server was given, which its reader may refuse, limit or ignore, or the default. Null for a secret, for
   * a setting with no value, and for a set value that may hold a password or a key: the last is the only row that is set,
   * not secret and null.
   */
  readonly value: string | null;
  /** Whether the server was given a value; a blank one counts as none. */
  readonly isSet: boolean;
  /** What applies while it is not set, where the page knows it. */
  readonly default: string | null;
  /** The default for each model provider, null for a setting whose default does not depend on it. */
  readonly defaultsByProvider: Readonly<Record<string, string | null>> | null;
  /** Whether the value was fixed when Studio was built, so that no environment of the server changes it. */
  readonly fixedAtBuild: boolean;
  /** Why the value has no effect on this server, or null. */
  readonly problem: string | null;
}

export interface SettingsAnswer {
  readonly settings: readonly SettingRow[];
}

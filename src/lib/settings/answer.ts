/**
 * What `/api/admin/settings` and the routes below it take and answer (./screen, ./copy, ./going-back, ./model-test),
 * imported by the page as types only, so the list of settings itself never reaches the browser.
 */
import type { RefusedReason, SettingsReadOnlyReason } from "./screen-sentences";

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
export type SettingControl =
  | NumberControl
  | { readonly kind: "choice"; readonly values: readonly string[] }
  | { readonly kind: "switch" | "text" | "address" | "secret" };

export interface NumberControl {
  readonly kind: "number";
  readonly min: number;
  /** Null where the only bound is the largest whole number JavaScript holds exactly. */
  readonly max: number | null;
  /** What 0 does where it is accepted beside the range, or null where it is not. */
  readonly zero: string | null;
  readonly unit: "bytes" | "tokens" | "ms" | "s" | "days" | "requests" | "attempts";
  /** Why the page takes no number below `min` or above `max`, each as a sentence, where the variable takes one. */
  readonly reason?: { readonly below?: string; readonly above?: string };
}

/** What the server store holds of one setting. Of a secret it says only that there is one: both texts are null. */
export interface StoredValue {
  /**
   * What the newest record in the store says, in force or not, as a save would store it; null where it says nothing a
   * save would take. So it can differ from the text that is stored, which is then not in force.
   */
  readonly value: string | null;
  /**
   * Why a save cannot take over what the record says, from "its value ..." to the full stop, or null, also where it says
   * nothing or the setting is a secret.
   */
  readonly valueLeftOut: string | null;
  /** What the record this Studio holds says, which is the same one unless the newest is refused. */
  readonly held: string | null;
  /** The same of `held`. */
  readonly heldLeftOut: string | null;
  /** Whether what is held is in force: false behind a variable, and for a text or a key this version cannot use. */
  readonly inForce: boolean;
  /**
   * What has to be so in the environment before what is held is used, to follow "It is used once", such as "LLM_API_KEY
   * and LLM_PROVIDER are gone from the environment"; null where no variable keeps it out.
   */
  readonly usedOnce: string | null;
}

/** What copying a setting from the environment into the store would do. */
export interface EnvironmentCopy {
  /** What the store holds of it: nothing, something else, or already what a copy would leave there. */
  readonly stored: "none" | "other" | "same";
  /** Why it cannot be copied, or null. It repeats no part of the value. */
  readonly problem: string | null;
  /**
   * Whether the variable can go from the environment of the server that answers: with every variable marked so deleted at
   * once, everything in force there stays as it is.
   */
  readonly removable: boolean;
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
   * launcher gives each start and an operator may replace, `store` a value saved on the page, and `unknown` a setting
   * whose stored value Studio cannot tell, for the reason in `problem`.
   */
  readonly source: "environment" | "store" | "generated" | "launcher" | "default" | "unset" | "unknown";
  /**
   * The value the server was given, which its reader may refuse, limit or ignore, or the default. Null for a secret, for
   * a setting with no value or an unknown one, and for a set value that is not shown, because it may hold a
   * password or a key or because a save would not take it: the last is the only row that is set, not secret and null.
   */
  readonly value: string | null;
  /** Whether the server was given a value, in its environment or on the page; a blank one counts as none. */
  readonly isSet: boolean;
  /** What applies while it is not set, where the page knows it. */
  readonly default: string | null;
  /** The default for each model provider, null for a setting whose default does not depend on it. */
  readonly defaultsByProvider: Readonly<Record<string, string | null>> | null;
  /** Whether the value was fixed when Studio was built, so that no environment of the server changes it. */
  readonly fixedAtBuild: boolean;
  /** How the page edits it; null for a setting that is changed only in the environment. */
  readonly control: SettingControl | null;
  /** Whether a change of it on the page needs a sign-in from the last 10 minutes. */
  readonly needsRecentSignIn: boolean;
  /** The variable that keeps a value saved on the page out of force, or null. */
  readonly lockedBy: string | null;
  /**
   * Null where neither the newest record nor the one this Studio holds names the setting. Over a refused record a secret
   * has one also where only its sealed text is in the store.
   */
  readonly stored: StoredValue | null;
  /**
   * Null where the setting has no variable set or no control, on a server that stores no settings, and while the stored
   * record is not in force or the store does not answer: nobody then knows what would be left without the variable.
   */
  readonly copy: EnvironmentCopy | null;
  /** Why the value has no effect on this server, cannot be used or is not known, as a full sentence, or null. */
  readonly problem: string | null;
}

/** The record of the stored settings as a whole. */
export interface SettingsRecord {
  /**
   * - `none`: this server stores no settings, see `readOnly`;
   * - `unread`: the store has not answered since Studio started;
   * - `empty`: nothing was ever saved;
   * - `applied`: the newest record is in force;
   * - `refused`: it is not, and an administrator has to decide about it.
   */
  readonly state: "none" | "unread" | "empty" | "applied" | "refused";
  /** The highest version in the store, 0 for none: the `baseVersion` of the next save, also over a refused record. */
  readonly version: number;
  /** The version whose values this Studio holds, 0 for an empty store; null where it holds none. */
  readonly heldVersion: number | null;
  /** When and by whom the newest record was saved; null for one Studio did not sign as it stands. */
  readonly at: string | null;
  readonly by: string | null;
  /** Why it is refused, or null. */
  readonly reason: RefusedReason | null;
  /** Why it is not in force, or that the store does not answer; null while there is nothing to say. */
  readonly sentence: string | null;
  /**
   * The names this version does not edit, while the record is refused with those of every stored secret. A plain save
   * keeps them; a save with `startOver` drops them.
   */
  readonly unknownNames: readonly string[];
}

/** Whether a feature works on this server, asked of the code the feature itself asks. */
export interface FeatureState {
  readonly on: boolean;
  /**
   * What is missing or keeps it off, for the AI model without where to set it. Null while it is on, for the agent
   * also while its switch is off and nothing holds it, whatever else it lacks, and for MCP while only its switch is off.
   */
  readonly sentence: string | null;
}

/** One version of the stored settings. It holds the names of settings and never a value. */
export interface HistoryLine {
  readonly version: number;
  /**
   * `genuine` as this Studio signed it, `changed` when it was changed outside Studio or signed under another encryption
   * key, `newer` when a newer Studio saved it in a form this one cannot read. Nobody vouches for what the last two say,
   * so their other members are null and `changed` is empty.
   */
  readonly state: "genuine" | "changed" | "newer";
  readonly at: string | null;
  readonly by: string | null;
  /** What it was saved for, a word this Studio may not know when a newer one saved it. */
  readonly action: string | null;
  /** The version whose values it took, or null. */
  readonly wentBackTo: number | null;
  /** The names whose stored text it changed. */
  readonly changed: readonly string[];
}

/** Something about the store an administrator should know. It never holds up a save. */
export interface SettingsWarning {
  readonly id:
    "store-role" | "store-role-unchecked" | "seed-role" | "seed-role-unchecked" | "key-beside-store" | "not-persistent";
  readonly sentence: string;
}

/** The answer of GET, and of a POST that was carried out. */
export interface SettingsAnswer {
  /** Why nothing can be saved on this server, or null. */
  readonly readOnly: { readonly reason: SettingsReadOnlyReason; readonly sentence: string } | null;
  readonly record: SettingsRecord;
  /**
   * Whether this session's sign-in is recent enough to decide about a refused record, and to change the model's key, its
   * provider or its address.
   */
  readonly signedInRecently: boolean;
  /**
   * The AI model, as a question asks it, the agent, as GET /api/agent/config tells an administrator, and MCP, as GET
   * /api/mcp/token does. The first two also name a variable no call can succeed with, and the agent a context window it
   * does not start with.
   */
  readonly states: { readonly ai: FeatureState; readonly agent: FeatureState; readonly mcp: FeatureState };
  /** Empty on a server where nothing can be saved. */
  readonly warnings: readonly SettingsWarning[];
  /**
   * The newest 20 versions in the store, newest first, so the first one is `record.version`; empty on a server that
   * stores no settings, and null when the store did not answer, or answered three times with another newest version.
   */
  readonly history: readonly HistoryLine[] | null;
  readonly settings: readonly SettingRow[];
}

/** Whom a typed key is for, as the page shows it with the texts of the change in it. */
export interface ShownKeyPlace {
  readonly provider: string;
  /** "" where none is set, so that the provider's own applies, and null where the page says that it is not shown. */
  readonly address: string | null;
}

/** The body of POST. */
export interface SettingsSave {
  /** `record.version` of the answer the change was made on. */
  readonly baseVersion: number;
  /** The new text of each setting to change, by name. With `startOver`, every value of the new version. */
  readonly set?: Readonly<Record<string, string>>;
  /**
   * The names whose stored value goes. With `startOver` only the model's key can be named: it stays without that where it
   * opens for the provider and the address of the new version.
   */
  readonly unset?: readonly string[];
  /** Replaces a refused record as a whole, by `set` alone. */
  readonly startOver?: boolean;
  /**
   * Needed with a key in `set`, and refused without one. The key goes nowhere else: the environment can change with a
   * restart, which leaves `baseVersion` as it is.
   */
  readonly keyFor?: ShownKeyPlace;
}

/** The body of POST /api/admin/settings/model-test: a save that is tested and not carried out. */
export type SettingsModelTest = Omit<SettingsSave, "startOver">;

/** The body of POST /api/admin/settings/copy. */
export interface SettingsCopy {
  /** `record.version` of the answer the copy was chosen on. */
  readonly baseVersion: number;
  /** The settings to copy from the environment into the store. The key takes its provider and its address with it. */
  readonly names: readonly string[];
}

/** The body of `POST /api/admin/settings/revert`: what the preview said, so that what was approved is what happens. */
export interface SettingsRevert {
  /** `base` of the preview. */
  readonly baseVersion: number;
  /** The version whose values are wanted. */
  readonly version: number;
  readonly at: RevertPreview["at"];
  readonly key: RevertPreview["key"];
  readonly mcpLabel: RevertPreview["mcpLabel"];
}

/** A value that going back changes, or another secret than the model's key that goes with it. */
export interface RevertChange {
  readonly name: string;
  /** Null for a name this version does not know. */
  readonly label: string | null;
  /**
   * What this Studio holds now, or the store where it holds nothing, and what is stored after going back. Either can be
   * out of force behind a variable. Null for the default, and for both where `shown` is false.
   */
  readonly now: string | null;
  readonly after: string | null;
  /** False where one of the two is not shown: a save would refuse it, or this version does not edit the name. */
  readonly shown: boolean;
  /** The variable that keeps the value out of force, or null. */
  readonly lockedBy: string | null;
  /** Only on the MCP token label, where the write makes a new one; `after` is null, as no text is known yet. */
  readonly renewed?: true;
}

/** The answer of `GET /api/admin/settings/revert`: what going back to a version changes. */
export interface RevertPreview {
  readonly version: number;
  readonly at: string;
  readonly by: string;
  /** The `baseVersion` of the write. */
  readonly base: number;
  /** False where this Studio holds nothing and cannot read what is stored, so that `now` is null whatever it is. */
  readonly nowKnown: boolean;
  /** Empty where the values are the same; over a refused record, going back writes them all the same. */
  readonly changes: readonly RevertChange[];
  /**
   * What becomes of the stored key of the AI model. It is removed where it was typed for another provider or address, and
   * where this Studio holds nothing also unless it is the one the version was saved with.
   */
  readonly key: "none" | "stays" | "removed";
  /**
   * What becomes of the MCP token label: `none` is left, it is the `same` in the version and now, the one of now is `kept`
   * while the version has another one, or Studio makes a `new` one.
   */
  readonly mcpLabel: "none" | "same" | "kept" | "new";
  /** Why the version cannot be gone back to, a sentence for each name; empty where it can. */
  readonly problems: Readonly<Record<string, string>>;
  readonly needsRecentSignIn: boolean;
}

export type SettingsRefusalReason =
  | SettingsReadOnlyReason
  | "settings-invalid"
  | "settings-locked"
  | "settings-sign-in-again"
  | "settings-conflict"
  | "settings-record-refused"
  | "settings-store-unavailable"
  /** The browser ended its request for a model test, so nobody reads this one. */
  | "settings-test-cancelled";

/** What a test of the AI model found: whether the agent can work with it, or what is in the way. */
export type ModelTestResult =
  /** The model called the tool it was offered, with values that fit, in an answer sent piece by piece. */
  | "ready"
  /** It answered and called no tool. The agent asks such a model for each step as text. */
  | "no-tools"
  /** It answered in a way the agent cannot work with. */
  | "unsuitable"
  /** The server refused a request that offers a tool. */
  | "request-refused"
  | "key-refused"
  /** The server sent Studio on to another address, which gets no key and gave no model's answer. */
  | "redirected"
  /** The server does not know the address or the model. */
  | "not-found"
  | "rate-limited"
  | "timeout"
  /** The settings do not make a request, so none was sent. */
  | "configuration"
  /** No usable answer came. */
  | "unreachable";

/** The answer of POST /api/admin/settings/model-test. Nothing in it is a text of the model's server. */
export interface ModelTestAnswer {
  readonly result: ModelTestResult;
  readonly sentence: string;
  /** The HTTP status the server refused with, where it stated one. */
  readonly status?: number;
}

/** The answer of a save or a model test that was not carried out, or whose outcome is not known; `error` says which. */
export interface SettingsRefusal {
  readonly error: string;
  readonly reason: SettingsRefusalReason;
  /** With `settings-invalid`: a sentence for each name, none where the body itself could not be read. */
  readonly problems?: Readonly<Record<string, string>>;
  /** With `settings-locked`: the names a variable of the environment locks, their own or another one. */
  readonly names?: readonly string[];
  /** With `settings-conflict`, the version the store is at; with `settings-store-unavailable`, the one that is saved. */
  readonly version?: number;
  /** With `settings-store-unavailable`: whether it is certain that nothing was saved; else it may have been. */
  readonly nothingSaved?: true;
}

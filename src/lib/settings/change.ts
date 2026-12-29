/**
 * The steps that every change of the stored settings shares: whether the caller may ask for it, what the store holds
 * after it, and carrying it out. A change is taken as a whole or not at all, and the first step that fails answers.
 *
 * A key is taken apart from the other values at once. It is in no value, answer, audit event or log line of these steps:
 * `ChangedSettings.typedKey` holds it until `plannedChange` has it sealed (./model-key.ts).
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { INVALID_REQUEST_BODY, isJsonObject } from "@/lib/api/json-object-body";
import { signedInRecently } from "@/lib/api/recent-sign-in";
import { type AuditReason, emitAuditEvent } from "@/lib/audit";
import type { UserPayload } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { MCP_TOKEN_LABEL_ENV, readMcpUrl } from "@/lib/mcp/config";
import { newMcpTokenLabel } from "@/lib/mcp/token-label";
import { HIGHEST_SETTINGS_VERSION, type SettingsWrite } from "@/lib/storage/types";
import { acceptedText } from "./accepted";
import type { SettingsRefusal, ShownKeyPlace } from "./answer";
import {
  decidesAboutASecret,
  EDITABLE_SETTINGS,
  type EditableSettingName,
  isEditableSetting,
  SETTINGS,
} from "./definitions";
import { isSettingName } from "./document";
import { lockFor, lockOf } from "./locks";
import { isKeptFor, MODEL_KEY, readModelKey, sameDestination, sealModelKey, type StoredRecord } from "./model-key";
import { answerInMemory, isShownWith, storedSettings } from "./screen";
import { settingsReadOnly } from "./screen-guard";
import { SETTINGS_READ_ONLY_SENTENCES } from "./screen-sentences";
import { shownSentence } from "./shown";
import type { SettingsAction, SettingsSnapshot } from "./stored";
import { storedSource } from "./stored-source";
import { type Problems, problemsOf } from "./validate";
import { settingSource } from "./values";

type Texts = Readonly<Record<string, string>>;

/** The route's answer: its HTTP status and JSON body. */
export interface ScreenAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** Why a change is not carried out: the answer, and the reason in its audit event. */
export interface RefusedChange {
  readonly answer: { readonly status: number; readonly body: SettingsRefusal };
  readonly audit: AuditReason;
}

function refuse(
  status: number,
  audit: AuditReason,
  reason: SettingsRefusal["reason"],
  error: string,
  more: Omit<SettingsRefusal, "error" | "reason"> = {},
): RefusedChange {
  return { answer: { status, body: { error, reason, ...more } }, audit };
}

export const unusableValues = (purpose: ChangePurpose) => `Nothing was ${purpose}: some values cannot be used.`;

export const invalid = (problems: Problems, error = unusableValues("saved"), status = 400) =>
  refuse(status, "settings_invalid", "settings-invalid", error, { problems });

export const conflict = (
  version: number,
  error = `Nothing was saved: the stored settings are at version ${version} now.`,
) => refuse(409, "settings_conflict", "settings-conflict", error, { version });

export const recordRefused = (error: string) =>
  refuse(409, "settings_record_refused", "settings-record-refused", error);

export const unavailable = (error: string, more: { readonly nothingSaved?: true } = {}) =>
  refuse(503, "settings_unavailable", "settings-store-unavailable", error, more);

/** The refusal of every change on a server that stores no settings, or null. */
export function refusedServer(): RefusedChange | null {
  const readOnly = settingsReadOnly();
  if (readOnly === null) return null;
  return refuse(409, "settings_unavailable", readOnly, SETTINGS_READ_ONLY_SENTENCES[readOnly]);
}

/** The most bytes of a body the routes read: more than every setting the page edits needs at its longest text. */
export const SETTINGS_BODY_MAX_BYTES = 256 * 1024;

/** The refusal of a body that is too large or not one of its route. */
export function refusedBody(read: BoundedJson): RefusedChange {
  if (!read.ok && read.status === 413) {
    return invalid({}, "The request body is larger than this route reads.", read.status);
  }
  return invalid({}, INVALID_REQUEST_BODY);
}

/** A change as it was sent, its names and texts not looked at yet. */
export interface RequestedChange {
  readonly set: Texts;
  readonly unset: readonly string[];
  /** `set` is the complete new record, in place of the one that is stored. */
  readonly startOver?: boolean;
  /** Whom the key in `set` is for, there exactly where `set` has one. */
  readonly keyFor?: ShownKeyPlace;
}

/** The `baseVersion` of a body, or null where it is no version. */
export function readBaseVersion({ baseVersion }: Record<string, unknown>): number | null {
  // Not held to the numbers JavaScript counts exactly: a row above them is answered as its nearest one and named here.
  return typeof baseVersion === "number" && Number.isInteger(baseVersion) && baseVersion >= 0 ? baseVersion : null;
}

const isText = (value: unknown): value is string => typeof value === "string";

function isKeyPlace(value: unknown): value is ShownKeyPlace {
  return isJsonObject(value) && isText(value.provider) && (value.address === null || isText(value.address));
}

/**
 * The `set`, `unset` and `keyFor` of a body, or null where one is not of its kind, a key does not say whom it is for, or
 * `keyFor` comes without a key.
 */
export function readChange({ set = {}, unset = [], keyFor }: Record<string, unknown>): RequestedChange | null {
  if (!isJsonObject(set) || !Object.values(set).every(isText)) return null;
  if (!Array.isArray(unset) || !unset.every(isText)) return null;
  if (!Object.hasOwn(set, MODEL_KEY)) return keyFor === undefined ? { set: set as Texts, unset } : null;
  return isKeyPlace(keyFor) ? { set: set as Texts, unset, keyFor } : null;
}

/** What a change is checked for: a save, or a test of the AI model before one. It is the word of the refusals too. */
export type ChangePurpose = "saved" | "tested";

const MODEL_SETTINGS: ReadonlySet<string> = new Set(
  SETTINGS.filter(({ group }) => group === "ai").map(({ name }) => name),
);

/** The names each purpose takes, and what it says of any other. */
const TAKEN: Readonly<Record<ChangePurpose, { takes(name: string): boolean; readonly otherwise: string }>> = {
  saved: { takes: isEditableSetting, otherwise: "This page does not edit this setting." },
  tested: { takes: (name) => MODEL_SETTINGS.has(name), otherwise: "The model test does not take this setting." },
};

/** What is wrong with the names of a change, before any value is looked at. */
function problemsOfNames({ set, unset, startOver }: RequestedChange, purpose: ChangePurpose): Problems {
  const { takes, otherwise } = TAKEN[purpose];
  const problems = new Map<string, string>();
  for (const name of [...Object.keys(set), ...unset]) {
    if (!takes(name)) problems.set(name, otherwise);
  }
  const cleared = new Set<string>();
  for (const name of unset) {
    if (problems.has(name)) continue;
    // Starting over already clears whatever it does not set, except a key that still opens for the result.
    if (startOver && name !== MODEL_KEY) {
      problems.set(name, "Starting over clears what it does not set, so leave this name out.");
    } else if (Object.hasOwn(set, name)) problems.set(name, "Set this setting or clear it, not both.");
    else if (cleared.has(name)) problems.set(name, "This setting is named twice.");
    cleared.add(name);
  }
  return Object.fromEntries(problems);
}

const listed = new Intl.ListFormat("en-GB");

/** The refusal of new values behind variables, or null. */
function locked(names: readonly EditableSettingName[], purpose: ChangePurpose): RefusedChange | null {
  const own: string[] = [];
  const byAnother = new Map<string, string[]>();
  for (const name of names) {
    const lock = lockFor(name);
    if (lock?.variable === name) own.push(name);
    else if (lock !== null) byAnother.set(lock.words, [...(byAnother.get(lock.words) ?? []), name]);
  }
  const sentences = [...byAnother].map(
    ([words, held]) => `${listed.format(held)} cannot be changed here while ${words} in the environment of the server.`,
  );
  if (own.length > 0) {
    const are = own.length === 1 ? "is" : "are";
    sentences.unshift(
      `${listed.format(own)} ${are} set in the environment of the server, which wins over a value saved here.`,
    );
  }
  if (sentences.length === 0) return null;
  return refuse(409, "settings_locked", "settings-locked", `Nothing was ${purpose}: ${sentences.join(" ")}`, {
    names: names.filter((name) => lockOf(name) !== null),
  });
}

export const signInAgain = (purpose: ChangePurpose = "saved"): RefusedChange =>
  refuse(
    403,
    "settings_sign_in_again",
    "settings-sign-in-again",
    `Nothing was ${purpose}: this needs a sign-in from the last 10 minutes.`,
  );

/**
 * The refusal of a change nobody may make or that names what it cannot, or null: its names, then the locks, then the
 * sign-in. Nothing here looks at a text, so an old session learns nothing about one.
 */
export function refusedChange(
  change: RequestedChange,
  session: UserPayload,
  purpose: ChangePurpose = "saved",
): RefusedChange | null {
  const names = [...Object.keys(change.set), ...change.unset];
  // No change of the page is that long, and each name would get a sentence of its own.
  if (names.length > EDITABLE_SETTINGS.size) return invalid({}, INVALID_REQUEST_BODY);
  const misnamed = problemsOfNames(change, purpose);
  if (Object.keys(misnamed).length > 0) return invalid(misnamed, unusableValues(purpose));
  const behindVariables = change.startOver ? null : locked(Object.keys(change.set) as EditableSettingName[], purpose);
  if (behindVariables !== null) return behindVariables;
  const needsSignIn = change.startOver || names.some(decidesAboutASecret);
  return !needsSignIn || signedInRecently(session) ? null : signInAgain(purpose);
}

/**
 * What becomes of the model key of `record` when `to` are the values: it stays where it opens for them, and where the
 * change leaves its provider and address alone, whether it opens now or not. `from` are the values before, null when no
 * values are in force that the change could leave alone.
 */
export function keyAfter(
  record: StoredRecord,
  from: StoredRecord["values"] | null,
  to: StoredRecord["values"],
): "none" | "stays" | "removed" {
  if (record.secrets[MODEL_KEY] === undefined) return "none";
  if (from !== null && sameDestination(from, to)) return "stays";
  return readModelKey({ ...record, values: to }).from === "store" ? "stays" : "removed";
}

/**
 * The record a change is made on: the one this Studio holds, also when the change replaces a refused one. A refused
 * record that Studio did sign is an older one, so the key it names is one that was removed or replaced since.
 */
export function startingRecord({ held, sealed }: SettingsSnapshot): StoredRecord {
  return { values: held?.values ?? {}, secrets: held?.secrets ?? {}, sealed };
}

export interface ChangedSettings {
  /** What is stored after the change, without a key that came with it. */
  readonly record: StoredRecord;
  /** The key that came with the change, in the text it is stored as. */
  readonly typedKey: string | undefined;
  /** The problems the change causes, which stop it. */
  readonly problems: Problems;
  /** Whether the result takes the place of the whole store, with the rows nobody here can see. */
  readonly startOver: boolean;
  /** Whether a person typed the MCP token label for this change; without it `plannedChange` judges the one in `record`. */
  readonly typedLabel?: boolean;
}

/** The outcome of a change that `refusedChange` let pass, made on `held`. */
export function changedSettings(held: StoredRecord, change: RequestedChange): ChangedSettings {
  const { set, unset, startOver = false } = change;
  const values: Record<string, string> = startOver ? {} : { ...held.values };
  for (const name of unset) delete values[name];
  const problems: Record<string, string> = {};
  let typedKey: string | undefined;
  for (const [name, text] of Object.entries(set)) {
    const accepted = acceptedText(name as EditableSettingName, text);
    if ("problem" in accepted) problems[name] = accepted.problem;
    else if (name === MODEL_KEY) typedKey = accepted.text;
    else values[name] = accepted.text;
  }
  // What was wrong before stays on its row and holds nothing up, unless this change gives another text a reader refuses.
  const before = problemsOf(held.values);
  for (const [name, problem] of Object.entries(problemsOf(values, Object.keys(problems)))) {
    // A problem of a variable is not this change's to solve, and its sentence quotes the variable.
    if (lockOf(name as EditableSettingName) !== null) continue;
    const given = Object.hasOwn(set, name) && values[name] !== held.values[name];
    // A key is for the provider, and one this version does not know is shown to nobody.
    const isKeyFor = typedKey !== undefined && name === "LLM_PROVIDER";
    if (given || isKeyFor || !Object.hasOwn(before, name)) problems[name] = problem;
  }

  const goes = typedKey !== undefined || unset.includes(MODEL_KEY);
  const key = goes ? "removed" : keyAfter(held, startOver ? null : held.values, values);
  // Starting over keeps nothing nobody asked for, so a sealed row that no record names goes too.
  const keeps = (name: string) => (name === MODEL_KEY ? key === "stays" || (key === "none" && !startOver) : !startOver);
  const kept = (texts: Texts): Texts => Object.fromEntries(Object.entries(texts).filter(([name]) => keeps(name)));
  const record = { values, secrets: kept(held.secrets), sealed: kept(held.sealed) };
  // Starting over sends the whole record, the label of which nobody typed for it.
  const typedLabel = !startOver && Object.hasOwn(set, MCP_TOKEN_LABEL_ENV);
  return { record, typedKey, problems, startOver, typedLabel };
}

/** `text` as a save would store it, and unchanged where it would refuse it. */
function asStored(name: EditableSettingName, text: string): string {
  const accepted = acceptedText(name, text);
  return "text" in accepted ? accepted.text : text;
}

/**
 * The refusal of a typed key that would go to another provider or address than the page showed, or null. The version of
 * the store does not tell: a restart with another environment leaves it as it is. A change with a problem is refused
 * for that.
 */
export function refusedKeyPlace(
  { record: { values }, typedKey, problems }: ChangedSettings,
  { keyFor }: RequestedChange,
  version: number,
  purpose: ChangePurpose = "saved",
): RefusedChange | null {
  if (typedKey === undefined || keyFor === undefined || Object.keys(problems).length > 0) return null;
  const provider = asStored("LLM_PROVIDER", keyFor.provider);
  const address = keyFor.address === null ? null : asStored("LLM_API_URL", keyFor.address);
  // Of an address the page does not show, it can only say so.
  const isAsShown = isShownWith("LLM_API_URL", values) === (address !== null);
  if (isAsShown && isKeptFor(values, provider, address)) return null;
  return conflict(
    version,
    `Nothing was ${purpose}: Studio's environment now gives the AI model another provider or address than the page showed.`,
  );
}

/** The address MCP has with `values` in the store, null for none that can be used. */
function mcpAddressWith(values: Texts): string | null {
  const url = readMcpUrl(settingSource(storedSource({ values, secrets: {}, sealed: {} })));
  return url.ok ? url.value : null;
}

/**
 * `values` with the MCP token label of the result. A token is bound to the label and the address, so a label that stays
 * while the address changes would let tokens of an earlier time work again once their address is back. The label
 * therefore stays only where a person typed it for this change, or where it is the one this Studio holds and the address
 * in force stays too; any other gives way to a new one. Over a refused record it also has to be the one that record
 * shows: another Studio may have replaced the label there, and a record that shows none does not say that it did not.
 */
function withTokenLabel(state: SettingsSnapshot, { record: { values }, typedLabel = false }: ChangedSettings): Texts {
  const label = values[MCP_TOKEN_LABEL_ENV];
  if (label === undefined || typedLabel) return values;
  const held = state.held?.values ?? {};
  // Without the space around either: a save hands on the held text as it stands, and the page sends back what it shows.
  const isIn = (texts: Texts | null) => texts?.[MCP_TOKEN_LABEL_ENV]?.trim() === label.trim();
  const isHeld = isIn(held);
  const isNewest = state.refused === null || isIn(state.refused.shown);
  if (isHeld && isNewest && mcpAddressWith(held) === mcpAddressWith(values)) return values;
  return { ...values, [MCP_TOKEN_LABEL_ENV]: newMcpTokenLabel() };
}

/** `problems` as a person may read them: the sentence of a reader can quote a value that is shown nowhere. */
export const shownProblems = (problems: Problems): Problems =>
  Object.fromEntries(Object.entries(problems).map(([name, problem]) => [name, shownSentence(problem)]));

/** What a change writes. */
export interface PlannedChange {
  /** The complete values of the new version, with no secret among them, and the digest of each secret by name. */
  readonly values: Texts;
  readonly secrets: Texts;
  /** The sealed texts to insert or replace, and what goes of those that are stored. */
  readonly seal: Texts;
  readonly remove: SettingsWrite["remove"];
  /** Everything that stops the change, what the readers refuse included. */
  readonly problems: Problems;
}

/**
 * What a change of any kind writes over the store as `state` has it: the MCP token label is the one `withTokenLabel`
 * gives, a key that came with it is sealed for the values of the result, and every sealed row the result neither keeps
 * nor writes goes. Starting over leaves it to the store to find those, because the store hands over no row at all once
 * they are too long together. Any other change names them: the rows Studio saw, and those of the secrets that the record
 * in force names and the new one does not.
 */
export function plannedChange(state: SettingsSnapshot, changed: ChangedSettings): PlannedChange {
  const { record, typedKey, problems, startOver } = changed;
  const key = typedKey === undefined ? null : sealModelKey(typedKey, record.values);
  const seal: Texts = key === null ? {} : { [MODEL_KEY]: key.sealed };
  const secrets = key === null ? record.secrets : { ...record.secrets, [MODEL_KEY]: key.digest };
  const stays = new Set(Object.keys({ ...record.sealed, ...seal }));
  const dropped = Object.keys(state.held?.secrets ?? {}).filter((name) => !Object.hasOwn(secrets, name));
  const goes = new Set([...Object.keys(state.sealed), ...dropped].filter((name) => !stays.has(name)));
  return {
    values: withTokenLabel(state, changed),
    secrets,
    seal,
    remove: startOver ? { allBut: [...stays] } : [...goes],
    problems,
  };
}

/** What the audit event of a change names. */
interface AskedChange {
  readonly action: SettingsAction;
  /** The version the change was made on; null for a body that names none. */
  readonly base: number | null;
  /** The names the caller gave, for the event of a refusal. */
  readonly names: readonly string[];
  /** The version whose values the caller asked for, only with the action `revert`. */
  readonly wentBackTo?: number;
}

export interface ChangeOrder extends AskedChange {
  readonly base: number;
  /** Over a record that is not in force: `stop` refuses, `go-on` is carried out, and `only` is refused over any other. */
  readonly whenRefused: "stop" | "go-on" | "only";
  /** Called on the state read afresh, once the base was compared. A refusal of its own ends the change. */
  plan(state: SettingsSnapshot): Promise<PlannedChange | RefusedChange>;
}

/** The names of an event. One this version does not know is the client's text, or a newer Studio's, and only counted. */
export function namesFor(names: readonly string[]): { readonly settings?: string } {
  const known = [...new Set(names)].filter(isEditableSetting);
  const unknown = new Set(names).size - known.length;
  const told: string[] = [...known];
  if (unknown > 0) told.push(`${unknown} unknown ${unknown === 1 ? "name" : "names"}`);
  return told.length === 0 ? {} : { settings: told.join(", ") };
}

/** One `settings` event. The change is decided already, and an audit sink that fails must not turn its answer around. */
function record(
  { action, wentBackTo }: AskedChange,
  session: UserPayload,
  event: { readonly target: string; readonly names: readonly string[]; readonly reason?: AuditReason },
): void {
  const { target, names, reason } = event;
  const result = reason === undefined ? { result: "success" as const } : { result: "failure" as const, reason };
  const details = wentBackTo === undefined ? {} : { details: `to version ${wentBackTo}` };
  const user = session.username;
  try {
    emitAuditEvent({ type: "settings", action, user, target, ...details, ...result, ...namesFor(names) });
  } catch (error) {
    logger.error("Failed to record settings audit event", error, { route: "stored-settings" });
  }
}

/** Records the refusal of a change, and gives its answer. */
export function answerRefusal(refused: RefusedChange, asked: AskedChange, session: UserPayload): ScreenAnswer {
  const target = `version ${asked.base ?? "unknown"}`;
  record(asked, session, { target, names: asked.names, reason: refused.audit });
  return refused.answer;
}

/** The names whose text is not the same in both. */
export function differing(before: Texts, after: Texts): string[] {
  return Object.keys({ ...before, ...after }).filter((name) => before[name] !== after[name]);
}

/** The names a change is about. */
interface ChangedNames {
  /** For the audit event. */
  readonly all: ReadonlySet<string>;
  /** For the new version, which Studio signs: without those only a record it did not sign says. */
  readonly signed: ReadonlySet<string>;
}

/** The names of the sealed rows in the store that `remove` takes away. */
function removedOf(sealed: Texts, remove: SettingsWrite["remove"]): readonly string[] {
  return "allBut" in remove ? Object.keys(sealed).filter((name) => !remove.allBut.includes(name)) : remove;
}

/**
 * The names of the secrets a change changes, with every sealed row that goes, whether a record names it or not. Each
 * sealing of a key has a text of its own, so a key that was typed is always among them.
 */
export function changedSecrets({ held, refused, sealed }: SettingsSnapshot, after: PlannedChange): string[] {
  const genuine = refused?.genuine ?? null;
  return [
    // Where nothing is held, a secret that stays is the one in the store: only one that is sealed now is another.
    ...(held === null ? Object.keys(after.seal) : differing(held.secrets, after.secrets)),
    ...(genuine === null ? [] : differing(genuine.secrets, after.secrets)),
    ...removedOf(sealed, after.remove).filter(isSettingName),
  ];
}

/**
 * The names whose stored text a change changes: against what this Studio holds, and over a refused record against what
 * that says too, with those of the secrets.
 */
function changedNames(state: SettingsSnapshot, after: PlannedChange): ChangedNames {
  const { held, refused } = state;
  const { shown = null, genuine = null } = refused ?? {};
  const stored = shown === null ? [] : differing(shown, after.values);
  const signed = new Set([
    // Where neither side says anything, the change is about what it sets.
    ...(held !== null || shown === null ? differing(held?.values ?? {}, after.values) : []),
    ...(genuine === null ? stored.filter(isEditableSetting) : stored),
    ...changedSecrets(state, after),
  ]);
  return { all: new Set([...signed, ...stored]), signed };
}

/** Why the store as it was just read takes no change of this order, or null. */
function refusedByState({ base, whenRefused }: ChangeOrder, state: SettingsSnapshot): RefusedChange | null {
  const { storeVersion, refused } = state;
  if (base !== storeVersion) return conflict(storeVersion);
  if (base >= HIGHEST_SETTINGS_VERSION) {
    return recordRefused(
      `Nothing was saved: the newest row of settings_versions has the highest number there is. Delete every row whose version is ${HIGHEST_SETTINGS_VERSION} or higher first (docs/STORAGE.md, "The settings tables").`,
    );
  }
  if (refused !== null && whenRefused === "stop") {
    return recordRefused("Nothing was saved: the stored settings are not in force. Decide about them first.");
  }
  if (refused === null && whenRefused === "only") {
    return conflict(storeVersion, "Nothing was saved: the stored settings are in force again.");
  }
  return null;
}

/**
 * Reads the store afresh, has the change planned on it, writes it and answers as GET does. Whoever calls it has asked
 * `refusedChange`, or what stands for it, first. Every change and every refusal is one audit event; a change that
 * alters nothing writes neither a version nor an event.
 */
export async function carryOut(order: ChangeOrder, session: UserPayload): Promise<ScreenAnswer> {
  const stop = (refused: RefusedChange) => answerRefusal(refused, order, session);
  const service = storedSettings();
  if (!(await service.readNow())) {
    return stop(unavailable("Nothing was saved: the settings store did not answer.", { nothingSaved: true }));
  }
  const state = service.snapshot();
  const refused = refusedByState(order, state);
  if (refused !== null) return stop(refused);

  const planned = await order.plan(state);
  if ("answer" in planned) return stop(planned);
  if (Object.keys(planned.problems).length > 0) return stop(invalid(shownProblems(planned.problems)));
  const changed = changedNames(state, planned);
  // Over a record that is not in force, writing the same values again is what puts them in force.
  if (changed.all.size === 0 && state.refused === null) {
    return { status: 200, body: await answerInMemory(session) };
  }
  const { base, wentBackTo } = order;
  const { values, secrets, seal, remove } = planned;
  // Starting over with no value is discarding, unless the key stays.
  const action = order.action === "discard" && Object.keys(secrets).length > 0 ? "start-over" : order.action;
  const by = session.username;
  const write = { base, by, action, changed: [...changed.signed], values, secrets, seal, remove, wentBackTo };
  const outcome = await service.write(write);
  if (outcome.kind === "conflict") return stop(conflict(outcome.version));
  if (outcome.kind === "unconfirmed") {
    return stop(
      unavailable(
        "The settings store did not confirm the save, so Studio does not know whether it was written. Load the settings again to see.",
      ),
    );
  }
  const { version } = outcome;
  record({ ...order, action }, session, { target: `version ${version}`, names: [...changed.all] });
  if (outcome.inForce) return { status: 200, body: await answerInMemory(session) };
  const error = `Version ${version} is saved, but Studio could not read it back from the settings store, so this server does not use it yet. Load the settings again to see what is stored.`;
  return { status: 503, body: { error, reason: "settings-store-unavailable", version } satisfies SettingsRefusal };
}

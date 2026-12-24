/**
 * What POST /api/admin/settings does: one save of Admin, Settings, all of it or nothing.
 *
 * The steps run in a fixed order and the first that fails answers: whether this server stores settings, the body, its
 * names, the locks, the sign-in, the store, the version, the values, the write. A refusal carries `error`, a `reason`
 * (./answer.ts) and what the page needs with it. Every save and every refusal is one `settings` audit event, with the
 * names of the settings and never a value; a save that would change nothing writes neither a version nor an event.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { INVALID_REQUEST_BODY, isJsonObject } from "@/lib/api/json-object-body";
import { signedInRecently } from "@/lib/api/recent-sign-in";
import { type AuditReason, emitAuditEvent } from "@/lib/audit";
import type { UserPayload } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { HIGHEST_SETTINGS_VERSION } from "@/lib/storage/types";
import { acceptedText } from "./accepted";
import type { SettingsRefusal, SettingsSave } from "./answer";
import { EDITABLE_SETTINGS, type EditableSettingName, isEditableSetting } from "./definitions";
import { isSettingName } from "./document";
import { answerInMemory, storedSettings } from "./screen";
import { settingsReadOnly } from "./screen-guard";
import { SETTINGS_READ_ONLY_SENTENCES } from "./screen-sentences";
import type { SettingsAction, SettingsSnapshot } from "./stored";
import { type Problems, problemsOf } from "./validate";
import { lockedBy } from "./values";

type Texts = Readonly<Record<string, string>>;

/** The route's answer: its HTTP status and JSON body. */
export interface ScreenAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** The body of a save as it was sent, its names not looked at yet. */
type SaveRequest = Required<SettingsSave>;

/** A save whose names are all settings the page edits. */
interface NamedRequest extends SaveRequest {
  readonly set: Readonly<Partial<Record<EditableSettingName, string>>> & Texts;
  readonly unset: readonly EditableSettingName[];
}

interface Refusal {
  readonly status: number;
  readonly body: SettingsRefusal;
  readonly auditReason: AuditReason;
}

type Outcome =
  | { readonly refusal: Refusal }
  | { readonly unchanged: true }
  | { readonly version: number; readonly names: readonly string[]; readonly inForce: boolean };

const BODY_TOO_LARGE = "The request body is larger than this route reads.";

const isText = (value: unknown): value is string => typeof value === "string";

/** Null for a body that is not one of a save, which one that names more settings than there are to edit is not either. */
function readRequest(body: unknown): SaveRequest | null {
  if (!isJsonObject(body)) return null;
  const { baseVersion, set = {}, unset = [], startOver = false } = body;
  // Not held to the numbers JavaScript counts exactly: a row above them is answered as its nearest one and named here.
  if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 0) return null;
  if (!isJsonObject(set) || !Object.values(set).every(isText)) return null;
  if (!Array.isArray(unset) || !unset.every(isText) || typeof startOver !== "boolean") return null;
  if (Object.keys(set).length + unset.length > EDITABLE_SETTINGS.size) return null;
  return { baseVersion, set: set as Texts, unset, startOver };
}

function refuse(
  status: number,
  auditReason: AuditReason,
  reason: SettingsRefusal["reason"],
  error: string,
  more: Omit<SettingsRefusal, "error" | "reason"> = {},
): { readonly refusal: Refusal } {
  return { refusal: { status, auditReason, body: { error, reason, ...more } } };
}

const invalid = (problems: Problems, error = "Nothing was saved: some values cannot be used.", status = 400) =>
  refuse(status, "settings_invalid", "settings-invalid", error, { problems });

const conflict = (version: number, error = `Nothing was saved: the stored settings are at version ${version} now.`) =>
  refuse(409, "settings_conflict", "settings-conflict", error, { version });

const recordRefused = (error: string) => refuse(409, "settings_record_refused", "settings-record-refused", error);

const unavailable = (error: string, more: { readonly nothingSaved?: true } = {}) =>
  refuse(503, "settings_unavailable", "settings-store-unavailable", error, more);

/** What is wrong with the names of a save, before any value is looked at. */
function problemsOfNames({ set, unset, startOver }: SaveRequest): Problems {
  const problems = new Map<string, string>();
  for (const name of [...Object.keys(set), ...unset]) {
    if (!isEditableSetting(name)) problems.set(name, "This page does not edit this setting.");
  }
  const cleared = new Set<string>();
  for (const name of unset) {
    if (problems.has(name)) continue;
    if (startOver) problems.set(name, "Starting over clears what it does not set, so leave this name out.");
    else if (Object.hasOwn(set, name)) problems.set(name, "Set this setting or clear it, not both.");
    else if (cleared.has(name)) problems.set(name, "This setting is named twice.");
    cleared.add(name);
  }
  return Object.fromEntries(problems);
}

function hasNoProblem(request: SaveRequest, problems: Problems): request is NamedRequest {
  return Object.keys(problems).length === 0;
}

/** The refusal of new values behind variables, or null. */
function locked(names: readonly EditableSettingName[]): { readonly refusal: Refusal } | null {
  const behind = names.filter((name) => lockedBy(name) !== null);
  if (behind.length === 0) return null;
  const variables = [...new Set(behind.map(lockedBy))];
  const sentence = `${variables.join(" and ")} ${variables.length === 1 ? "is" : "are"} set in the environment of the server`;
  return refuse(
    409,
    "settings_locked",
    "settings-locked",
    `Nothing was saved: ${sentence}, which wins over a value saved here.`,
    { names: behind },
  );
}

/** The names whose text is not the same in both. */
function differing(before: Texts, after: Texts): string[] {
  return Object.keys({ ...before, ...after }).filter((name) => before[name] !== after[name]);
}

/** The new values, each new text as it is stored, or the problems this save would cause. */
function valuesAfter({ set, unset, startOver }: NamedRequest, held: Texts): { values: Texts } | { problems: Problems } {
  const values: Record<string, string> = startOver ? {} : { ...held };
  for (const name of unset) delete values[name];
  const problems: Record<string, string> = {};
  for (const [name, text] of Object.entries(set)) {
    const accepted = acceptedText(name as EditableSettingName, text);
    if ("problem" in accepted) problems[name] = accepted.problem;
    else values[name] = accepted.text;
  }
  // What was wrong before stays on its row and holds nothing up, unless this save gives the value a reader refuses.
  const before = problemsOf(held);
  for (const [name, problem] of Object.entries(problemsOf(values))) {
    const given = Object.hasOwn(set, name) && lockedBy(name as EditableSettingName) === null;
    if (given || !Object.hasOwn(before, name)) problems[name] ??= problem;
  }
  return Object.keys(problems).length === 0 ? { values } : { problems };
}

/** The names a save is about. */
interface ChangedNames {
  /** For the audit event. */
  readonly all: ReadonlySet<string>;
  /** For the new version, which Studio signs: without those only a record it did not sign says. */
  readonly signed: ReadonlySet<string>;
}

/**
 * The names whose stored text a save changes: against what this Studio holds, and over a refused record against what
 * that says too. Such a save deletes every secret and every sealed row.
 */
function changedNames({ held, refused, sealed }: SettingsSnapshot, after: Texts): ChangedNames {
  if (refused === null) {
    const names = new Set(differing(held?.values ?? {}, after));
    return { all: names, signed: names };
  }
  const { shown, genuine } = refused;
  // Where neither says anything, the save is about what it sets.
  const ours = held !== null || shown === null ? differing(held?.values ?? {}, after) : [];
  const stored = shown === null ? [] : differing(shown, after);
  const signed = new Set([
    ...ours,
    ...(genuine === null ? stored.filter(isEditableSetting) : stored),
    ...Object.keys({ ...held?.secrets, ...genuine?.secrets }),
    ...Object.keys(sealed).filter(isSettingName),
  ]);
  return { all: new Set([...signed, ...stored]), signed };
}

function actionOf(request: SaveRequest | null): SettingsAction {
  if (!request?.startOver) return "save";
  return Object.keys(request.set).length === 0 ? "discard" : "start-over";
}

async function carryOut(read: BoundedJson, request: SaveRequest | null, session: UserPayload): Promise<Outcome> {
  const readOnly = settingsReadOnly();
  if (readOnly !== null) return refuse(409, "settings_unavailable", readOnly, SETTINGS_READ_ONLY_SENTENCES[readOnly]);
  if (!read.ok && read.status === 413) return invalid({}, BODY_TOO_LARGE, read.status);
  if (request === null) return invalid({}, INVALID_REQUEST_BODY);
  const { baseVersion: base, startOver } = request;
  const misnamed = problemsOfNames(request);
  if (!hasNoProblem(request, misnamed)) return invalid(misnamed);
  const behindVariables = startOver ? null : locked(Object.keys(request.set) as EditableSettingName[]);
  if (behindVariables !== null) return behindVariables;
  if (startOver && !signedInRecently(session)) {
    const error = "Nothing was saved: this needs a sign-in from the last 10 minutes.";
    return refuse(403, "settings_sign_in_again", "settings-sign-in-again", error);
  }

  const service = storedSettings();
  if (!(await service.readNow())) {
    return unavailable("Nothing was saved: the settings store did not answer.", { nothingSaved: true });
  }
  const snapshot = service.snapshot();
  const { held, storeVersion, refused, sealed } = snapshot;
  if (base !== storeVersion) return conflict(storeVersion);
  if (base >= HIGHEST_SETTINGS_VERSION) {
    return recordRefused(
      `Nothing was saved: the newest row of settings_versions has the highest number there is. Delete it first: DELETE FROM settings_versions WHERE version >= ${HIGHEST_SETTINGS_VERSION}`,
    );
  }
  if (refused !== null && !startOver) {
    return recordRefused("Nothing was saved: the stored settings are not in force. Decide about them first.");
  }
  if (refused === null && startOver) {
    return conflict(storeVersion, "Nothing was saved: the stored settings are in force again.");
  }

  const after = valuesAfter(request, held?.values ?? {});
  if ("problems" in after) return invalid(after.problems);
  const changed = changedNames(snapshot, after.values);
  if (changed.all.size === 0 && !startOver) return { unchanged: true };
  const outcome = await service.write({
    base,
    by: session.username,
    action: actionOf(request),
    changed: [...changed.signed],
    values: after.values,
    secrets: startOver ? {} : (held?.secrets ?? {}),
    seal: {},
    remove: startOver ? Object.keys(sealed) : [],
  });
  if (outcome.kind === "conflict") return conflict(outcome.version);
  if (outcome.kind === "unconfirmed") {
    return unavailable(
      "The settings store did not confirm the save, so Studio does not know whether it was written. Load the settings again to see.",
    );
  }
  return { version: outcome.version, names: [...changed.all], inForce: outcome.inForce };
}

/** The names of an event. One this version does not know is the client's text, or a newer Studio's, and only counted. */
function namesFor(names: readonly string[]): { readonly settings?: string } {
  const known = [...new Set(names)].filter(isEditableSetting);
  const unknown = new Set(names).size - known.length;
  const listed: string[] = [...known];
  if (unknown > 0) listed.push(`${unknown} unknown ${unknown === 1 ? "name" : "names"}`);
  return listed.length === 0 ? {} : { settings: listed.join(", ") };
}

function record(request: SaveRequest | null, outcome: Exclude<Outcome, { unchanged: true }>, user: string): void {
  const event = { type: "settings", action: actionOf(request), user } as const;
  // The save is decided already, and an audit sink that fails must not turn its answer into another one.
  try {
    if ("refusal" in outcome) {
      const sent = request === null ? [] : [...Object.keys(request.set), ...request.unset];
      emitAuditEvent({
        ...event,
        target: `version ${request?.baseVersion ?? "unknown"}`,
        result: "failure",
        reason: outcome.refusal.auditReason,
        ...namesFor(sent),
      });
    } else {
      const target = `version ${outcome.version}`;
      emitAuditEvent({ ...event, target, result: "success", ...namesFor(outcome.names) });
    }
  } catch (error) {
    logger.error("Failed to record settings audit event", error, { route: "POST /api/admin/settings" });
  }
}

/** Carries out the save in the body `read` for the administrator of `session`. */
export async function saveSettings(read: BoundedJson, session: UserPayload): Promise<ScreenAnswer> {
  const request = read.ok ? readRequest(read.body) : null;
  const outcome = await carryOut(read, request, session);
  if (!("unchanged" in outcome)) record(request, outcome, session.username);
  if ("refusal" in outcome) return { status: outcome.refusal.status, body: outcome.refusal.body };
  if ("version" in outcome && !outcome.inForce) {
    const { version } = outcome;
    const error = `Version ${version} is saved, but Studio could not read it back from the settings store, so this server does not use it yet. Load the settings again to see what is stored.`;
    return { status: 503, body: { error, reason: "settings-store-unavailable", version } satisfies SettingsRefusal };
  }
  return { status: 200, body: await answerInMemory(session) };
}

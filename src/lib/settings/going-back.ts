/**
 * Going back to an earlier version of the stored settings: a new version with the values of the older one. What it
 * changes is worked out in one place, for the preview and for the write, by the rules of every other change
 * (./change.ts). A version names its key and does not hold it, so the only one that can stay is the key stored now.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { isJsonObject } from "@/lib/api/json-object-body";
import { signedInRecently } from "@/lib/api/recent-sign-in";
import type { UserPayload } from "@/lib/auth";
import { MCP_TOKEN_LABEL_ENV } from "@/lib/mcp/config";
import { HIGHEST_SETTINGS_VERSION } from "@/lib/storage/types";
import type { RevertChange, RevertPreview, SettingsRevert } from "./answer";
import {
  answerRefusal,
  carryOut,
  changedSecrets,
  type ChangedSettings,
  changedSettings,
  conflict,
  differing,
  invalid,
  type PlannedChange,
  plannedChange,
  recordRefused,
  refusedBody,
  type RefusedChange,
  refusedServer,
  type ScreenAnswer,
  shownProblems,
  signInAgain,
  startingRecord,
  unavailable,
} from "./change";
import { decidesAboutASecret, isEditableSetting, SETTINGS } from "./definitions";
import { byName, type SettingsDocument } from "./document";
import { lockOf } from "./locks";
import { MODEL_KEY, type StoredRecord } from "./model-key";
import { newestValues, storedSettings, storesSecret } from "./screen";
import { versionSentence } from "./screen-sentences";
import type { SettingsSnapshot } from "./stored";
import { judgeStoredText } from "./stored-source";

type Texts = Readonly<Record<string, string>>;

export interface GoingBack {
  /** The values of the version, with the MCP token label of now where both have one. */
  readonly wanted: Texts;
  readonly planned: PlannedChange;
  /** What becomes of the model's key. */
  readonly key: RevertPreview["key"];
  /** What becomes of the MCP token label. */
  readonly mcpLabel: RevertPreview["mcpLabel"];
  readonly needsRecentSignIn: boolean;
}

const picked = (texts: Texts, keeps: (name: string) => boolean): Texts =>
  Object.fromEntries(Object.entries(texts).filter(([name]) => keeps(name)));

const isUnknown = (name: string): boolean => !isEditableSetting(name);

/**
 * The values of `target` with the MCP token label of `now` where both have one: an earlier label would let its old tokens
 * work again, and a new one would end those of now.
 */
function withLabelOfNow(target: Texts, now: Texts): Texts {
  const label = now[MCP_TOKEN_LABEL_ENV];
  if (label === undefined || target[MCP_TOKEN_LABEL_ENV] === undefined) return target;
  return { ...target, [MCP_TOKEN_LABEL_ENV]: label };
}

/**
 * What going back to `target` starts from. A Studio that holds a record knows which key it has. One that holds none, after
 * a start on a record that is not in force, takes the word of the version, which Studio signed: the key it names is then
 * looked for beside the record, so one that was replaced or removed since is not found.
 */
function startOf(target: SettingsDocument, state: SettingsSnapshot): StoredRecord {
  const start = startingRecord(state);
  return state.held === null ? { ...start, secrets: target.secrets } : start;
}

/** What becomes of the MCP token label: `wanted` is the one before a new one takes its place, `after` the one stored. */
function endOfLabel(version: Texts, wanted: Texts, after: Texts): RevertPreview["mcpLabel"] {
  const label = after[MCP_TOKEN_LABEL_ENV];
  if (label === undefined) return "none";
  if (label !== wanted[MCP_TOKEN_LABEL_ENV]) return "new";
  return label === version[MCP_TOKEN_LABEL_ENV] ? "same" : "kept";
}

/**
 * What the store holds after going back to `target`. Over a record that is not in force this is a decision about it like
 * starting over, so what neither the version nor the kept key accounts for goes.
 */
export function goingBackTo(target: SettingsDocument, state: SettingsSnapshot): GoingBack {
  const start = startOf(target, state);
  const startOver = state.refused !== null;
  const wanted = withLabelOfNow(target.values, start.values);
  // A text that is the stored one already is no part of the change, so what was wrong with it holds nothing up.
  const set = picked(wanted, (name) => isEditableSetting(name) && (startOver || start.values[name] !== wanted[name]));
  const unset = Object.keys(start.values).filter((name) => isEditableSetting(name) && wanted[name] === undefined);
  const known = changedSettings(
    { ...start, values: picked(start.values, isEditableSetting) },
    { set, unset, startOver },
  );
  // Nobody typed the label for this change, and tokens of the version's may have been ended since.
  // The names this Studio does not know are the version's too, as they stand.
  const values = { ...known.record.values, ...picked(wanted, isUnknown) };
  const changed: ChangedSettings = { ...known, record: { ...known.record, values }, typedLabel: false };

  const stays = changed.record.secrets[MODEL_KEY] !== undefined;
  const key = stays ? "stays" : storesSecret(MODEL_KEY, state) ? "removed" : "none";
  const needsRecentSignIn = startOver || differing(start.values, wanted).some(decidesAboutASecret);
  const planned = plannedChange(state, changed);
  const mcpLabel = endOfLabel(target.values, values, planned.values);
  return { wanted, planned, key, mcpLabel, needsRecentSignIn };
}

const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= HIGHEST_SETTINGS_VERSION;

/** The version to go back to, or why there is none; `unanswered` is the refusal where the store did not answer. */
async function versionToTake(
  version: number,
  unanswered: RefusedChange,
): Promise<{ readonly document: SettingsDocument } | RefusedChange> {
  const judged = await storedSettings().version(version);
  if (judged === null) return unanswered;
  if (judged === "absent") return recordRefused(`The store holds no version ${version}.`);
  return judged.kind === "genuine" ? judged : recordRefused(versionSentence(judged.kind, version));
}

/** The listed settings in the order of the page, with their labels. */
const LABELS: ReadonlyMap<string, string> = new Map(SETTINGS.map(({ name, label }) => [name, label]));

function revertChange(name: string, held: Texts, stored: Texts): RevertChange {
  const label = LABELS.get(name) ?? null;
  if (!isEditableSetting(name)) return { name, label, now: null, after: null, shown: false, lockedBy: null };
  const [now, after] = [held, stored].map(({ [name]: text }) =>
    text === undefined ? null : judgeStoredText(name, text).text,
  );
  const shown = (now !== null || held[name] === undefined) && (after !== null || stored[name] === undefined);
  return { name, label, now: shown ? now : null, after: shown ? after : null, shown, lockedBy: lockOf(name) };
}

/**
 * What `goingBackTo` changes of the values this Studio holds, or of those the store shows where it holds none. The values
 * a problem kept out of the plan are among them, and the secrets that go, but for the model's key.
 */
function revertChanges(state: SettingsSnapshot, { wanted, planned, mcpLabel }: GoingBack): RevertChange[] {
  const { values, secrets, problems } = planned;
  const before = state.held?.values ?? newestValues(state);
  const after = { ...values, ...picked(wanted, (name) => Object.hasOwn(problems, name)) };
  const gone = changedSecrets(state, planned).filter((name) => name !== MODEL_KEY && secrets[name] === undefined);
  const names = new Set([...differing(before, after), ...gone]);
  const listed = [...LABELS.keys()].filter((name) => names.has(name));
  const unlisted = [...names].filter((name) => !LABELS.has(name)).toSorted(byName);
  return [...listed, ...unlisted].map((name) => {
    const change = revertChange(name, before, after);
    // The write makes a label of its own, so the one in `planned` is nobody's to read. One that cannot be used is a problem.
    const renewed = mcpLabel === "new" && name === MCP_TOKEN_LABEL_ENV && !Object.hasOwn(problems, name);
    return renewed ? { ...change, after: null, renewed } : change;
  });
}

/** What `POST` would do for the version in `text`, a part of the address. It changes nothing and is no audit event. */
export async function revertPreview(text: string | null): Promise<ScreenAnswer> {
  const readOnly = refusedServer();
  if (readOnly !== null) return readOnly.answer;
  const version = /^\d+$/.test(text ?? "") ? Number(text) : null;
  if (!isVersion(version)) {
    return invalid({}, `Name a version as a whole number from 1 to ${HIGHEST_SETTINGS_VERSION}.`).answer;
  }
  const unanswered = unavailable("The settings store did not answer.");
  const service = storedSettings();
  if (!(await service.readNow())) return unanswered.answer;
  const taken = await versionToTake(version, unanswered);
  if ("answer" in taken) return taken.answer;
  const { document } = taken;
  const state = service.snapshot();
  const back = goingBackTo(document, state);
  const { planned, key, mcpLabel, needsRecentSignIn } = back;
  const preview: RevertPreview = {
    version,
    at: document.at,
    by: document.by,
    base: state.storeVersion,
    nowKnown: state.held !== null || state.refused?.shown !== null,
    changes: revertChanges(state, back),
    key,
    mcpLabel,
    problems: shownProblems(planned.problems),
    needsRecentSignIn,
  };
  return { status: 200, body: preview };
}

const KEY_ENDS: readonly unknown[] = ["none", "stays", "removed"] satisfies RevertPreview["key"][];
const LABEL_ENDS: readonly unknown[] = ["none", "same", "kept", "new"] satisfies RevertPreview["mcpLabel"][];
const isKeyEnd = (value: unknown): value is RevertPreview["key"] => KEY_ENDS.includes(value);
const isLabelEnd = (value: unknown): value is RevertPreview["mcpLabel"] => LABEL_ENDS.includes(value);

function readRequest(body: unknown): SettingsRevert | null {
  if (!isJsonObject(body)) return null;
  const { baseVersion, version, at, key, mcpLabel } = body;
  // As in a save, a base above the numbers JavaScript counts exactly is answered as its nearest one.
  if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 0) return null;
  if (!isVersion(version) || typeof at !== "string") return null;
  return isKeyEnd(key) && isLabelEnd(mcpLabel) ? { baseVersion, version, at, key, mcpLabel } : null;
}

/** Writes the values of the version the body `read` names as a new version, for the administrator of `session`. */
export async function revertSettings(read: BoundedJson, session: UserPayload): Promise<ScreenAnswer> {
  const request = read.ok ? readRequest(read.body) : null;
  const asked = {
    action: "revert",
    base: request?.baseVersion ?? null,
    names: [],
    wentBackTo: request?.version,
  } as const;
  const readOnly = refusedServer();
  if (readOnly !== null) return answerRefusal(readOnly, asked, session);
  if (request === null) return answerRefusal(refusedBody(read), asked, session);
  const { baseVersion: base, version } = request;
  const plan = async (state: SettingsSnapshot): Promise<PlannedChange | RefusedChange> => {
    const unanswered = unavailable("Nothing was saved: the settings store did not answer.", { nothingSaved: true });
    const taken = await versionToTake(version, unanswered);
    if ("answer" in taken) return taken;
    const { planned, key, mcpLabel, needsRecentSignIn } = goingBackTo(taken.document, state);
    // Before the values are judged, as in a save.
    if (needsRecentSignIn && !signedInRecently(session)) return signInAgain();
    // A replica with another environment, or one that started on a refused record, decides otherwise about the key and
    // the label, and a number is used again once its row was deleted.
    if (taken.document.at !== request.at || key !== request.key || mcpLabel !== request.mcpLabel) {
      const error = `Nothing was saved: going back to version ${version} does not change what its preview said. Look at the preview again.`;
      return conflict(state.storeVersion, error);
    }
    return planned;
  };
  return carryOut({ ...asked, base, whenRefused: "go-on", plan }, session);
}

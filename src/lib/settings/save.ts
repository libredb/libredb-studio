/**
 * What POST /api/admin/settings does: one save of Admin, Settings, all of it or nothing.
 *
 * The steps run in a fixed order and the first that fails answers: whether this server stores settings, the body, its
 * names, the locks, the sign-in, the store, the version, the values, the write. All but the first two are in ./change.ts.
 * A refusal carries `error`, a `reason` (./answer.ts) and what the page needs with it. Every save and every refusal is
 * one `settings` audit event, with the names of the settings and never a value; a save that would change nothing writes
 * neither a version nor an event.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { INVALID_REQUEST_BODY, isJsonObject } from "@/lib/api/json-object-body";
import type { UserPayload } from "@/lib/auth";
import type { SettingsSave } from "./answer";
import {
  answerRefusal,
  carryOut,
  changedSettings,
  invalid,
  plannedChange,
  refuse,
  refusedChange,
  type ScreenAnswer,
} from "./change";
import type { StoredRecord } from "./model-key";
import { settingsReadOnly } from "./screen-guard";
import { SETTINGS_READ_ONLY_SENTENCES } from "./screen-sentences";
import type { SettingsAction, SettingsSnapshot } from "./stored";

/** The body of a save as it was sent, its names not looked at yet. */
type SaveRequest = Required<SettingsSave>;

const BODY_TOO_LARGE = "The request body is larger than this route reads.";

const isText = (value: unknown): value is string => typeof value === "string";

function readRequest(body: unknown): SaveRequest | null {
  if (!isJsonObject(body)) return null;
  const { baseVersion, set = {}, unset = [], startOver = false } = body;
  // Not held to the numbers JavaScript counts exactly: a row above them is answered as its nearest one and named here.
  if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 0) return null;
  if (!isJsonObject(set) || !Object.values(set).every(isText)) return null;
  if (!Array.isArray(unset) || !unset.every(isText) || typeof startOver !== "boolean") return null;
  return { baseVersion, set: set as Record<string, string>, unset, startOver };
}

function actionOf(request: SaveRequest | null): SettingsAction {
  if (!request?.startOver) return "save";
  return Object.keys(request.set).length === 0 ? "discard" : "start-over";
}

/**
 * The record a change is made on: the one this Studio holds, also when a save starts over. A refused record that Studio
 * did sign is an older one, so the key it names is one that was removed or replaced since.
 */
export function startingRecord({ held, sealed }: SettingsSnapshot): StoredRecord {
  return { values: held?.values ?? {}, secrets: held?.secrets ?? {}, sealed };
}

/** Carries out the save in the body `read` for the administrator of `session`. */
export async function saveSettings(read: BoundedJson, session: UserPayload): Promise<ScreenAnswer> {
  const request = read.ok ? readRequest(read.body) : null;
  const action = actionOf(request);
  const names = request === null ? [] : [...Object.keys(request.set), ...request.unset];
  const asked = { action, base: request?.baseVersion ?? null, names };
  const readOnly = settingsReadOnly();
  if (readOnly !== null) {
    const sentence = SETTINGS_READ_ONLY_SENTENCES[readOnly];
    return answerRefusal(refuse(409, "settings_unavailable", readOnly, sentence), asked, session);
  }
  if (!read.ok && read.status === 413) return answerRefusal(invalid({}, BODY_TOO_LARGE, read.status), asked, session);
  if (request === null) return answerRefusal(invalid({}, INVALID_REQUEST_BODY), asked, session);
  const refused = refusedChange(request, session);
  if (refused !== null) return answerRefusal(refused, asked, session);
  const whenRefused = request.startOver ? "only" : "stop";
  const plan = async (state: SettingsSnapshot) => plannedChange(state, changedSettings(startingRecord(state), request));
  return carryOut({ action, base: request.baseVersion, names, whenRefused, plan }, session);
}

/**
 * What POST /api/admin/settings/copy does: it stores the values some variables of the environment hold, all of them or
 * nothing, through the steps of ./change.ts.
 *
 * Nothing in force on this server changes by it, because a variable wins over a stored value, and nothing changes either
 * once the variables that `environmentCopies` calls removable are gone. A server on the same store without the variables
 * uses the copied values at once. The key goes together with its provider and its address: it is sealed for the two in
 * force, and a stored one that is not in force is removed, since it would come into force with the key's variable gone.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { INVALID_REQUEST_BODY, isJsonObject } from "@/lib/api/json-object-body";
import type { UserPayload } from "@/lib/auth";
import { secretsMatch } from "@/lib/auth-compare";
import type { SettingsCopy } from "./answer";
import {
  answerRefusal,
  bodyTooLarge,
  carryOut,
  type ChangedSettings,
  changedSettings,
  invalid,
  plannedChange,
  refuse,
  refusedChange,
  type ScreenAnswer,
} from "./change";
import type { EditableSettingName } from "./definitions";
import { copyOf, goesWithTheKey, KEY_GOES_TO } from "./from-environment";
import { MODEL_KEY, readModelKey, type StoredRecord } from "./model-key";
import { startingRecord } from "./save";
import { settingsReadOnly } from "./screen-guard";
import { SETTINGS_READ_ONLY_SENTENCES } from "./screen-sentences";
import type { SettingsSnapshot } from "./stored";
import { problemsOf } from "./validate";

const nothingToCopy = (name: string) =>
  `${name} is not set in the environment of the server, so there is nothing to copy.`;

const isText = (value: unknown): value is string => typeof value === "string";

/** Null for a body that is not one of a copy. */
function readRequest(body: unknown): SettingsCopy | null {
  if (!isJsonObject(body)) return null;
  const { baseVersion, names } = body;
  if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 0) return null;
  if (!Array.isArray(names) || names.length === 0 || !names.every(isText)) return null;
  return { baseVersion, names };
}

/** The outcome of copying `names` over `held`. */
function copiedSettings(held: StoredRecord, names: readonly EditableSettingName[]): ChangedSettings {
  const inForce = problemsOf(held.values);
  const besideTheKey = names.includes(MODEL_KEY) ? KEY_GOES_TO.filter(goesWithTheKey) : [];
  const set: Record<string, string> = {};
  const unset: EditableSettingName[] = [];
  const problems: Record<string, string> = {};
  for (const name of new Set([...names, ...besideTheKey])) {
    const copy = copyOf(name, inForce);
    if (copy === null) {
      if (names.includes(name)) problems[name] = nothingToCopy(name);
      else unset.push(name);
    } else if ("problem" in copy) problems[name] = copy.problem;
    else set[name] = copy.text;
  }
  const { [MODEL_KEY]: key, ...places } = set;
  const changed = changedSettings(held, { set: places, unset });
  // Each sealing has a text of its own, so the same key is not sealed again where the stored one opens for the result.
  const stored = readModelKey(changed.record);
  const holdsIt = key === undefined || (stored.from === "store" && secretsMatch(stored.text, key));
  const result = holdsIt ? changed : changedSettings(held, { set, unset });
  return { ...result, problems: { ...result.problems, ...problems } };
}

/** Carries out the copy in the body `read` for the administrator of `session`. */
export async function copySettings(read: BoundedJson, session: UserPayload): Promise<ScreenAnswer> {
  const request = read.ok ? readRequest(read.body) : null;
  const names = request?.names ?? [];
  const asked = { action: "copy", base: request?.baseVersion ?? null, names } as const;
  const readOnly = settingsReadOnly();
  if (readOnly !== null) {
    const sentence = SETTINGS_READ_ONLY_SENTENCES[readOnly];
    return answerRefusal(refuse(409, "settings_unavailable", readOnly, sentence), asked, session);
  }
  if (!read.ok && read.status === 413) return answerRefusal(bodyTooLarge(), asked, session);
  if (request === null) return answerRefusal(invalid({}, INVALID_REQUEST_BODY), asked, session);
  // As names alone, since the lock of a variable does not stop its own copy.
  const refused = refusedChange({ set: {}, unset: names }, session);
  if (refused !== null) return answerRefusal(refused, asked, session);
  const plan = async (state: SettingsSnapshot) =>
    plannedChange(state, copiedSettings(startingRecord(state), names as readonly EditableSettingName[]));
  return carryOut({ ...asked, base: request.baseVersion, whenRefused: "stop", plan }, session);
}

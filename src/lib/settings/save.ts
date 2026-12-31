/**
 * What POST /api/admin/settings does: one save of Admin, Settings, all of it or nothing.
 *
 * The steps run in a fixed order and the first that fails answers: whether this server stores settings, the body, its
 * names, the locks, the sign-in, the store, the version, the values, whom a typed key is for, the write. All but the
 * first two are in ./change.ts.
 * A refusal carries `error`, a `reason` (./answer.ts) and what the page needs with it. Every save and every refusal is
 * one `settings` audit event, with the names of the settings and never a value; a save that would change nothing writes
 * neither a version nor an event.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { isJsonObject } from "@/lib/api/json-object-body";
import type { UserPayload } from "@/lib/auth";
import {
  answerRefusal,
  carryOut,
  changedSettings,
  plannedChange,
  readBaseVersion,
  readChange,
  refusedBody,
  refusedChange,
  refusedKeyPlace,
  refusedServer,
  type RequestedChange,
  type ScreenAnswer,
  startingRecord,
} from "./change";
import type { SettingsAction, SettingsSnapshot } from "./stored";

/** The body of a save as it was sent, its names not looked at yet. */
type SaveRequest = RequestedChange & { readonly baseVersion: number; readonly startOver: boolean };

function readRequest(body: unknown): SaveRequest | null {
  if (!isJsonObject(body)) return null;
  const { startOver = false } = body;
  const baseVersion = readBaseVersion(body);
  const change = readChange(body);
  if (baseVersion === null || change === null || typeof startOver !== "boolean") return null;
  return { ...change, baseVersion, startOver };
}

function actionOf(request: SaveRequest | null): SettingsAction {
  if (!request?.startOver) return "save";
  return Object.keys(request.set).length === 0 ? "discard" : "start-over";
}

/** Carries out the save in the body `read` for the administrator of `session`. */
export async function saveSettings(read: BoundedJson, session: UserPayload): Promise<ScreenAnswer> {
  const request = read.ok ? readRequest(read.body) : null;
  const action = actionOf(request);
  const names = request === null ? [] : [...Object.keys(request.set), ...request.unset];
  const asked = { action, base: request?.baseVersion ?? null, names };
  const readOnly = refusedServer();
  if (readOnly !== null) return answerRefusal(readOnly, asked, session);
  if (request === null) return answerRefusal(refusedBody(read), asked, session);
  const refused = refusedChange(request, session);
  if (refused !== null) return answerRefusal(refused, asked, session);
  const whenRefused = request.startOver ? "only" : "stop";
  const plan = async (state: SettingsSnapshot) => {
    const changed = changedSettings(startingRecord(state), request);
    return refusedKeyPlace(changed, request, state.storeVersion) ?? plannedChange(state, changed);
  };
  return carryOut({ action, base: request.baseVersion, names, whenRefused, plan }, session);
}

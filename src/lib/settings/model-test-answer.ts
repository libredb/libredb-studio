/**
 * What POST /api/admin/settings/model-test does: one question to the AI model, with the settings in force or with a
 * change nobody saved yet.
 *
 * A change goes through the steps of a save (./change.ts) up to the values and is never written, so what a save refuses
 * is not tested either: no typed address is asked while the key is in the environment, and the saved key goes to the
 * place it was typed for alone. A test names the version it was made on and whom a typed key is for, as a save does, so
 * the key goes only to the provider and the address the person saw. Every test and every refusal is one `settings` audit event, which names the settings and the
 * result and neither a value nor an address.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { isJsonObject } from "@/lib/api/json-object-body";
import { type AuditEvent, emitAuditEvent } from "@/lib/audit";
import type { UserPayload } from "@/lib/auth";
import { logger } from "@/lib/logger";
import type { SettingsRefusal } from "./answer";
import {
  changedSettings,
  conflict,
  invalid,
  namesFor,
  readBaseVersion,
  readChange,
  recordRefused,
  refusedBody,
  type RefusedChange,
  refusedChange,
  refusedKeyPlace,
  refusedServer,
  type RequestedChange,
  type ScreenAnswer,
  shownProblems,
  startingRecord,
  unavailable,
  unusableValues,
} from "./change";
import { draftSource, testModel } from "./model-test";
import { storedSettings } from "./screen";
import { settingsReadOnly } from "./screen-guard";
import { shownSentence } from "./shown";
import { readSetting, type SettingSource } from "./values";

const NOT_IN_FORCE = "Nothing was tested: the stored settings are not in force. Decide about them first.";
const NOT_READ = "Nothing was tested: the settings store did not answer.";

const CANCELLED: ScreenAnswer = {
  // The status servers log for a caller that went away. No standard names one.
  status: 499,
  body: { error: "The test was cancelled.", reason: "settings-test-cancelled" } satisfies SettingsRefusal,
};

type ModelTestRequest = RequestedChange & { readonly baseVersion: number };

function readRequest(body: unknown): ModelTestRequest | null {
  if (!isJsonObject(body)) return null;
  const baseVersion = readBaseVersion(body);
  const change = readChange(body);
  return baseVersion === null || change === null ? null : { ...change, baseVersion };
}

const namesOf = ({ set, unset }: RequestedChange): string[] => [...Object.keys(set), ...unset];

/**
 * The settings to test: what is in force for a change that is empty, and otherwise what a save of it would give. Both
 * only on the version this Studio is at.
 */
async function sourceOf(change: ModelTestRequest, session: UserPayload): Promise<SettingSource | RefusedChange> {
  const { baseVersion } = change;
  const isEmpty = namesOf(change).length === 0;
  const readOnly = refusedServer();
  // Such a server is at version 0. A page that names another one was opened before a restart changed that.
  if (readOnly !== null) return isEmpty && baseVersion === 0 ? readSetting : readOnly;
  const service = storedSettings();
  // Another server on the store may have saved since this one looked, so the store is read before that is a conflict.
  if (baseVersion !== service.snapshot().storeVersion && !(await service.readNow())) return unavailable(NOT_READ);
  const state = service.snapshot();
  const { storeVersion } = state;
  if (baseVersion !== storeVersion) {
    return conflict(storeVersion, `Nothing was tested: the stored settings are at version ${storeVersion} now.`);
  }
  if (isEmpty) return readSetting;
  const notAllowed = refusedChange(change, session, "tested");
  if (notAllowed !== null) return notAllowed;
  if (state.refused !== null) return recordRefused(NOT_IN_FORCE);
  if (state.held === null) return unavailable(NOT_READ);
  const changed = changedSettings(startingRecord(state), change);
  if (Object.keys(changed.problems).length > 0) {
    return invalid(shownProblems(changed.problems), unusableValues("tested"));
  }
  return refusedKeyPlace(changed, change, storeVersion, "tested") ?? draftSource(changed);
}

/** The version whose values are held here, which a change is made on. */
function target(): string {
  if (settingsReadOnly() !== null) return "environment";
  return `version ${storedSettings().snapshot().held?.version ?? "unknown"}`;
}

/** Tests the model with the change in the body `read`, until `signal` ends it. */
export async function modelTestAnswer(
  read: BoundedJson,
  session: UserPayload,
  signal: AbortSignal,
): Promise<ScreenAnswer> {
  const change = read.ok ? readRequest(read.body) : null;
  const names = change === null ? {} : namesFor(namesOf(change));
  const source = change === null ? refusedBody(read) : await sourceOf(change, session);
  // After the source, which may have read a newer version.
  const asked = { type: "settings", action: "model-test", user: session.username, target: target() } as const;
  // The answer is decided already, and an audit sink that fails must not turn it around.
  const record = (outcome: Pick<AuditEvent, "result" | "details" | "duration" | "reason">): void => {
    try {
      emitAuditEvent({ ...asked, ...outcome });
    } catch (error) {
      logger.error("Failed to record settings audit event", error, { route: "stored-settings" });
    }
  };

  if ("answer" in source) {
    record({ result: "failure", reason: source.audit, ...names });
    return source.answer;
  }
  const started = performance.now();
  const recordTest = (result: "success" | "failure", found: string): void =>
    record({ result, ...names, details: found, duration: Math.round(performance.now() - started) });
  const tested = await testModel(source, { signal }).catch((error: unknown) => {
    recordTest("failure", "failed");
    throw error;
  });
  const works = tested?.result === "ready" || tested?.result === "no-tools";
  recordTest(works ? "success" : "failure", tested?.result ?? "cancelled");
  if (tested === null) return CANCELLED;
  // The one sentence that is not Studio's word on a result is the reader's, and it quotes the value it refuses.
  const sentence = tested.result === "configuration" ? shownSentence(tested.sentence) : tested.sentence;
  return { status: 200, body: { ...tested, sentence } };
}

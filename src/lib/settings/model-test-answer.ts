/**
 * What POST /api/admin/settings/model-test does: one question to the AI model, with the settings in force or with a
 * change nobody saved yet.
 *
 * A change goes through the steps of a save (./change.ts) up to the values and is never written, so what a save refuses
 * is not tested either: no typed address is asked while the key is in the environment, and the saved key goes to the
 * place it was typed for alone. Every test and every refusal is one `settings` audit event, which names the settings and
 * the result and neither a value nor an address.
 */
import type { BoundedJson } from "@/lib/api/bounded-json";
import { isJsonObject } from "@/lib/api/json-object-body";
import { type AuditEvent, emitAuditEvent } from "@/lib/audit";
import type { UserPayload } from "@/lib/auth";
import { logger } from "@/lib/logger";
import type { SettingsRefusal } from "./answer";
import {
  changedSettings,
  invalid,
  namesFor,
  readChange,
  recordRefused,
  refusedBody,
  type RefusedChange,
  refusedChange,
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

const namesOf = ({ set, unset }: RequestedChange): string[] => [...Object.keys(set), ...unset];

/** The settings to test: what is in force for a change that is empty, and otherwise what a save of it would give. */
function sourceOf(change: RequestedChange, session: UserPayload): SettingSource | RefusedChange {
  if (namesOf(change).length === 0) return readSetting;
  const readOnly = refusedServer();
  if (readOnly !== null) return readOnly;
  const notAllowed = refusedChange(change, session, "tested");
  if (notAllowed !== null) return notAllowed;
  // The guard of the route has just had the store checked, and nothing is written, so it is not read again.
  const state = storedSettings().snapshot();
  if (state.refused !== null) return recordRefused(NOT_IN_FORCE);
  if (state.held === null) return unavailable(NOT_READ);
  const changed = changedSettings(startingRecord(state), change);
  if (Object.keys(changed.problems).length > 0) {
    return invalid(shownProblems(changed.problems), unusableValues("tested"));
  }
  return draftSource(changed);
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
  const change = read.ok && isJsonObject(read.body) ? readChange(read.body) : null;
  const names = change === null ? {} : namesFor(namesOf(change));
  const asked = { type: "settings", action: "model-test", user: session.username, target: target() } as const;
  // The answer is decided already, and an audit sink that fails must not turn it around.
  const record = (outcome: Pick<AuditEvent, "result" | "details" | "duration" | "reason">): void => {
    try {
      emitAuditEvent({ ...asked, ...outcome });
    } catch (error) {
      logger.error("Failed to record settings audit event", error, { route: "stored-settings" });
    }
  };

  const source = change === null ? refusedBody(read) : sourceOf(change, session);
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

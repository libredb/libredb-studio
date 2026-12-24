import { NextResponse } from "next/server";
import { availabilityWithoutIO, mayHoldQuestions } from "@/lib/agent/config";
import type { ApiErrorResponse } from "@/lib/api/error-body";
import { ApiErrorCode } from "@/lib/api/error-codes";

/**
 * Why a route of the agent answers nothing on this server, or null while the agent runs.
 *
 * While the agent's switch or a setting of the model is not known, that is a 503 with the sentence of the setting.
 * While the agent is off it is a 404 whose code says so, which a missing run or conversation does not have. Both are
 * the same for everyone who is signed in: the caller asks after the session check and before it looks anything up, so
 * the answer says nothing of whether a run or a conversation exists, and the panel does not take a conversation for
 * gone.
 *
 * `toEndQuestions` is for a route that ends a question and starts nothing, which is Stop. It works as long as a
 * question can still be under way.
 */
export function agentOff(toEndQuestions = false): NextResponse<ApiErrorResponse> | null {
  const availability = availabilityWithoutIO();
  if (availability.available || (toEndQuestions && mayHoldQuestions(availability))) return null;
  if (availability.reason === "SETTINGS_UNKNOWN") {
    return refused(503, ApiErrorCode.LLM_CONFIG, availability.detail);
  }
  const code = availability.reason === "NO_MODEL_CONFIGURED" ? ApiErrorCode.LLM_UNCONFIGURED : ApiErrorCode.AGENT_OFF;
  return refused(404, code, "The agent runtime is not enabled on this server");
}

const refused = (statusCode: number, code: ApiErrorCode, error: string): NextResponse<ApiErrorResponse> =>
  NextResponse.json({ error, code, statusCode }, { status: statusCode });

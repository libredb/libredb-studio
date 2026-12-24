import { NextResponse } from "next/server";
import { availabilityWithoutIO } from "@/lib/agent/config";
import type { ApiErrorResponse } from "@/lib/api/error-body";
import { ApiErrorCode } from "@/lib/api/error-codes";

/**
 * Why a route of the agent answers nothing on this server, or null while the agent runs.
 *
 * While the agent's switch or a setting of the model is not known, that is a 503 with the sentence of the setting, the
 * same for everyone who is signed in. The caller asks after the session check and before it looks anything up, so the answer says nothing of
 * whether a run or a conversation exists, and the panel does not take a conversation for gone. For every other reason
 * the route gives the answer it has for an agent that is off.
 *
 * `opensWhileUnknown` is for a route that asks no model and has to work in that state too, which is Stop.
 */
export function agentOff(otherwise: () => NextResponse, opensWhileUnknown = false): NextResponse | null {
  const availability = availabilityWithoutIO();
  if (availability.available) return null;
  if (availability.reason !== "SETTINGS_UNKNOWN") return otherwise();
  if (opensWhileUnknown) return null;
  const body: ApiErrorResponse = { error: availability.detail, code: ApiErrorCode.LLM_CONFIG, statusCode: 503 };
  return NextResponse.json(body, { status: 503 });
}

/** The answer of the routes that name no run or conversation, for an agent that is off. */
export function agentNotEnabled(): NextResponse {
  return NextResponse.json({ error: "The agent runtime is not enabled on this server" }, { status: 404 });
}

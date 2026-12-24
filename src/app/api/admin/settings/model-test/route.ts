import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { SETTINGS_BODY_MAX_BYTES } from "@/lib/settings/change";
import { modelTestAnswer } from "@/lib/settings/model-test-answer";

const ROUTE = "POST /api/admin/settings/model-test";

/** No answer of this route is kept by a browser or a proxy, refusals included. */
function uncached(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Asks the AI model once whether the agent can work with it, with the settings in force or with changes nobody saved yet
 * (src/lib/settings/model-test-answer.ts). It is counted with the questions, since it is one, and it ends when the
 * browser ends its request.
 */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: ROUTE, bucket: "ai", request });
  if ("response" in guard) return uncached(guard.response);
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    const read = await readBoundedJson(request, SETTINGS_BODY_MAX_BYTES);
    const { status, body } = await modelTestAnswer(read, guard.session, request.signal);
    return uncached(NextResponse.json(body, { status }));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: ROUTE }));
  }
}

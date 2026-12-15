import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { readJsonObject } from "@/lib/api/json-object-body";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { planAnswer } from "@/lib/provider-install/screen";
import { SCREEN_DEPENDENCIES } from "@/lib/provider-install/screen-dependencies";

const POST_ROUTE = "POST /api/admin/providers/plans";

/**
 * A plan of one install, upgrade, removal or revert: its set tried by the installer as a child and stored with the
 * trial's report (src/lib/provider-install/screen.ts). The request waits for the trial, and a client that stops waiting
 * ends it: the server aborts the request's signal, which kills the trial's child.
 */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: POST_ROUTE, bucket: "query", request });
  if ("response" in guard) return guard.response;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: POST_ROUTE, user: guard.session.username, request });
    return adminRequiredResponse();
  }
  try {
    const answer = await planAnswer(
      await readJsonObject(request),
      guard.session.username,
      SCREEN_DEPENDENCIES,
      request.signal,
    );
    return NextResponse.json(answer.body, { status: answer.status });
  } catch (error) {
    return createErrorResponse(error, { route: POST_ROUTE });
  }
}

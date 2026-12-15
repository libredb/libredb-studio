import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { applyAnswer } from "@/lib/provider-install/screen";
import { SCREEN_DEPENDENCIES } from "@/lib/provider-install/screen-dependencies";

const POST_ROUTE = "POST /api/admin/providers/plans/[id]/apply";

/**
 * A stored plan applied as the next set version by the store's compare and set (src/lib/provider-install/screen.ts);
 * a removal plan is applied by DELETE /api/admin/providers/packages/[name] instead. The replicas install it when they
 * are restarted.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await guardRoute({ route: POST_ROUTE, bucket: "query", request });
  if ("response" in guard) return guard.response;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: POST_ROUTE, user: guard.session.username, request });
    return adminRequiredResponse();
  }
  try {
    const { id } = await params;
    const answer = await applyAnswer(id, null, guard.session.username, POST_ROUTE, SCREEN_DEPENDENCIES);
    return NextResponse.json(answer.body, { status: answer.status });
  } catch (error) {
    return createErrorResponse(error, { route: POST_ROUTE });
  }
}

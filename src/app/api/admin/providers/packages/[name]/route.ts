import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { removalAnswer } from "@/lib/provider-install/screen";
import { SCREEN_DEPENDENCIES } from "@/lib/provider-install/screen-dependencies";

const DELETE_ROUTE = "DELETE /api/admin/providers/packages/[name]";

/**
 * The removal of `@libredb/provider-<name>` from the desired set, applied from its plan, `?plan=<id>`, made by
 * POST /api/admin/providers/plans (src/lib/provider-install/screen.ts).
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const guard = await guardRoute({ route: DELETE_ROUTE, bucket: "query", request });
  if ("response" in guard) return guard.response;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: DELETE_ROUTE, user: guard.session.username, request });
    return adminRequiredResponse();
  }
  try {
    const answer = await removalAnswer((await params).name, request.url, guard.session.username, SCREEN_DEPENDENCIES);
    return NextResponse.json(answer.body, { status: answer.status });
  } catch (error) {
    return createErrorResponse(error, { route: DELETE_ROUTE });
  }
}

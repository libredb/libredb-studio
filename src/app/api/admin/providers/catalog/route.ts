import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { catalogAnswer } from "@/lib/provider-install/screen";
import { SCREEN_DEPENDENCIES } from "@/lib/provider-install/screen-dependencies";

const GET_ROUTE = "GET /api/admin/providers/catalog";

/**
 * The newest provider catalog the installer verified, each row with whether this Studio could install it and whether
 * the desired set holds it (src/lib/provider-install/screen.ts). Read through the installer child, kept five minutes.
 */
export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "query", request });
  if ("response" in guard) return guard.response;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: GET_ROUTE, user: guard.session.username, request });
    return adminRequiredResponse();
  }
  try {
    const answer = await catalogAnswer(SCREEN_DEPENDENCIES);
    return NextResponse.json(answer.body, { status: answer.status });
  } catch (error) {
    return createErrorResponse(error, { route: GET_ROUTE });
  }
}

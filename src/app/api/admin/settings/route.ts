import { NextResponse } from "next/server";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { settingsAnswer } from "@/lib/settings/screen";

const GET_ROUTE = "GET /api/admin/settings";

/**
 * Every setting of the server for Admin, Settings, in every storage mode and under governance: its value or only that
 * it is set, where the value comes from and what applies without one (src/lib/settings/screen.ts). It reads the
 * environment of this process and changes nothing.
 */
export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "settings", request });
  if ("response" in guard) return guard.response;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: GET_ROUTE, session: guard.session, request });
    return adminRequiredResponse();
  }
  return NextResponse.json(settingsAnswer(), { headers: { "Cache-Control": "no-store" } });
}

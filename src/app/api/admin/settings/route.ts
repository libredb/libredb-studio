import { NextResponse } from "next/server";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { settingsAnswer } from "@/lib/settings/screen";

const GET_ROUTE = "GET /api/admin/settings";

/**
 * Every setting of the server for Admin, Settings, in every storage mode and under governance: its value or only that
 * it is set, where the value comes from and what applies without one, and the record of the stored settings
 * (src/lib/settings/screen.ts). It changes nothing.
 */
export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "settings", request });
  if ("response" in guard) return guard.response;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: GET_ROUTE, session: guard.session, request });
    return adminRequiredResponse();
  }
  return NextResponse.json(await settingsAnswer(guard.session), { headers: { "Cache-Control": "no-store" } });
}

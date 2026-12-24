import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { saveSettings } from "@/lib/settings/save";
import { settingsAnswer } from "@/lib/settings/screen";

const GET_ROUTE = "GET /api/admin/settings";
const POST_ROUTE = "POST /api/admin/settings";

/** The most bytes of a body this route reads: more than every setting the page edits needs at its longest text. */
const SETTINGS_BODY_MAX_BYTES = 256 * 1024;

/** No answer of this route is kept by a browser or a proxy, refusals included. */
function uncached(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Every setting of the server for Admin, Settings, in every storage mode and under governance: its value or only that
 * it is set, where the value comes from and what applies without one, and the record of the stored settings
 * (src/lib/settings/screen.ts). It changes nothing.
 */
export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "settings", request });
  if ("response" in guard) return uncached(guard.response);
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: GET_ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    return uncached(NextResponse.json(await settingsAnswer(guard.session)));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: GET_ROUTE }));
  }
}

/**
 * Saves new texts of settings the page edits, clears stored ones, or decides about a record that is not in force
 * (src/lib/settings/save.ts), and answers as GET does. The limit of its own is what lets the page undo any other limit.
 */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: POST_ROUTE, bucket: "settings", request });
  if ("response" in guard) return uncached(guard.response);
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: POST_ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    const { status, body } = await saveSettings(await readBoundedJson(request, SETTINGS_BODY_MAX_BYTES), guard.session);
    return uncached(NextResponse.json(body, { status }));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: POST_ROUTE }));
  }
}

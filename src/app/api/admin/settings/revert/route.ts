import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { SETTINGS_BODY_MAX_BYTES } from "@/lib/settings/change";
import { revertPreview, revertSettings } from "@/lib/settings/going-back";

const GET_ROUTE = "GET /api/admin/settings/revert";
const POST_ROUTE = "POST /api/admin/settings/revert";

/** No answer of this route is kept by a browser or a proxy, refusals included. */
function uncached(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/** What going back to the version in `?version=` would change (src/lib/settings/going-back.ts). It changes nothing. */
export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "settings", request });
  if ("response" in guard) return uncached(guard.response);
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: GET_ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    const { status, body } = await revertPreview(new URL(request.url).searchParams.get("version"));
    return uncached(NextResponse.json(body, { status }));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: GET_ROUTE }));
  }
}

/** Goes back to an earlier version of the stored settings, and answers as GET /api/admin/settings does. */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: POST_ROUTE, bucket: "settings", request });
  if ("response" in guard) return uncached(guard.response);
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: POST_ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    const read = await readBoundedJson(request, SETTINGS_BODY_MAX_BYTES);
    const { status, body } = await revertSettings(read, guard.session);
    return uncached(NextResponse.json(body, { status }));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: POST_ROUTE }));
  }
}

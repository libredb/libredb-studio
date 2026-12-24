import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { SETTINGS_BODY_MAX_BYTES } from "@/lib/settings/change";
import { copySettings } from "@/lib/settings/copy";

const ROUTE = "POST /api/admin/settings/copy";

/** No answer of this route is kept by a browser or a proxy, refusals included. */
function uncached(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Copies settings from the environment of the server into its store (src/lib/settings/copy.ts), and answers as GET
 * /api/admin/settings does. The body holds names and never a value.
 */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: ROUTE, bucket: "settings", request });
  if ("response" in guard) return uncached(guard.response);
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    const { status, body } = await copySettings(await readBoundedJson(request, SETTINGS_BODY_MAX_BYTES), guard.session);
    return uncached(NextResponse.json(body, { status }));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: ROUTE }));
  }
}

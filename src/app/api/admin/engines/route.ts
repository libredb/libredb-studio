import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { createErrorResponse } from "@/lib/api/errors";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { changeEngines, ENGINES_BODY_MAX_BYTES } from "@/lib/provider-install/engines-change";
import { ENGINES_DEPENDENCIES } from "@/lib/provider-install/engines-dependencies";
import { enginesAnswer } from "@/lib/provider-install/engines-screen";

const GET_ROUTE = "GET /api/admin/engines";
const POST_ROUTE = "POST /api/admin/engines";

/** No answer of this route is kept by a browser or a proxy, refusals included: it names people's connections. */
function uncached(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * The engines on this server for Admin, Engines, by package: which are in use, which an administrator chose, which the
 * page proposes before anybody did, the connections and the running copies of Studio that depend on them, and the
 * earlier choices (src/lib/provider-install/engines-screen.ts). A stored connection is named by its owner, id, name and
 * engine and nothing else. It changes nothing.
 */
export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "query", request });
  if ("response" in guard) return uncached(guard.response);
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: GET_ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    const { status, body } = await enginesAnswer(ENGINES_DEPENDENCIES);
    return uncached(NextResponse.json(body, { status }));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: GET_ROUTE }));
  }
}

/**
 * Saves which packages' engines are in use, `{ from, inUse }`, adds one package to those of the newest version,
 * `{ from, add }`, or goes back to an earlier version, `{ from, restore }`, as the next version over `from`, and answers
 * as GET does (src/lib/provider-install/engines-change.ts). It applies when each running copy of Studio restarts.
 */
export async function POST(request: Request) {
  const guard = await guardRoute({ route: POST_ROUTE, bucket: "query", request });
  if ("response" in guard) return uncached(guard.response);
  const { session } = guard;
  if (session.role !== "admin") {
    auditRoleDenial({ route: POST_ROUTE, session, request });
    return uncached(adminRequiredResponse());
  }
  try {
    const read = await readBoundedJson(request, ENGINES_BODY_MAX_BYTES);
    const { status, body } = await changeEngines(read, session.username, ENGINES_DEPENDENCIES);
    return uncached(NextResponse.json(body, { status }));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: POST_ROUTE }));
  }
}

import { NextResponse } from "next/server";
import { clientAddress } from "@/lib/api/client-address";
import { createErrorResponse } from "@/lib/api/errors";
import { INVALID_REQUEST_BODY, readJsonObject } from "@/lib/api/json-object-body";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { getStorageProvider } from "@/lib/storage/factory";
import { decideOwner, listEarlierKeys, type OwnerKeyAnswer, readOwnerDecision } from "@/lib/storage/owner-decisions";
import { ownerClaimsApply } from "@/lib/storage/owner-key";

const GET_ROUTE = "GET /api/admin/storage-owners";
const POST_ROUTE = "POST /api/admin/storage-owners";

const NOT_KEPT =
  "Storage owners are decided only with OIDC sign-in, a server store and no governance: every other mode has no earlier keys.";

async function requireAdmin(request: Request, route: string) {
  const guard = await guardRoute({ route, bucket: "query", request });
  if ("response" in guard) return guard;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route, session: guard.session, request });
    return { response: adminRequiredResponse() };
  }
  return guard;
}

/**
 * The earlier storage keys and who offered for each (src/lib/storage/owner-decisions.ts). Every admin page asks, so a
 * mode without earlier keys is answered as `{ keys: null }` and not as an error.
 */
export async function GET(request: Request) {
  const guard = await requireAdmin(request, GET_ROUTE);
  if ("response" in guard) return guard.response;
  if (!ownerClaimsApply()) return NextResponse.json({ keys: null } satisfies OwnerKeyAnswer);
  try {
    // Not null: ownerClaimsApply() answers true only with a server store configured.
    return NextResponse.json(await listEarlierKeys((await getStorageProvider())!));
  } catch (error) {
    return createErrorResponse(error, { route: GET_ROUTE });
  }
}

/** One decision on an earlier key, or every uncontested claim at once. */
export async function POST(request: Request) {
  const guard = await requireAdmin(request, POST_ROUTE);
  if ("response" in guard) return guard.response;
  // In local sign-in mode every account's key would read as an earlier one, so nothing is decided or deleted there.
  if (!ownerClaimsApply()) return NextResponse.json({ error: NOT_KEPT }, { status: 404 });
  try {
    const decision = readOwnerDecision(await readJsonObject(request));
    if (decision === null) return NextResponse.json({ error: INVALID_REQUEST_BODY }, { status: 400 });
    const answer = await decideOwner((await getStorageProvider())!, decision, {
      user: guard.session.username,
      ip: clientAddress(request),
    });
    return NextResponse.json(answer.body, { status: answer.status });
  } catch (error) {
    return createErrorResponse(error, { route: POST_ROUTE });
  }
}

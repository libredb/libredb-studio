/**
 * GET /api/storage/owner
 * Whether the caller's earlier rows wait for a decision, and the earlier keys their own ID token named.
 * Only works when server storage is enabled.
 */

import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { guardRoute } from "@/lib/api/require-session";
import { getStorageProvider } from "@/lib/storage/factory";
import { sessionOwnerState } from "@/lib/storage/session-owner";

const GET_ROUTE = "GET /api/storage/owner";

export async function GET(request: Request) {
  // See GET /api/storage for why the guard runs first and why this shares the "query" bucket.
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "query", request });
  if ("response" in guard) return guard.response;

  try {
    const provider = await getStorageProvider();
    if (!provider) {
      return NextResponse.json({ error: "Server storage is not enabled" }, { status: 404 });
    }

    return NextResponse.json(await sessionOwnerState(provider, guard.session));
  } catch (error) {
    return createErrorResponse(error, { route: GET_ROUTE });
  }
}

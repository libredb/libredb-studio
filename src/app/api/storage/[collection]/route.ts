/**
 * PUT /api/storage/[collection]
 * Updates a single storage collection for the authenticated user.
 * Only works when server storage is enabled.
 */

import { NextRequest, NextResponse } from "next/server";
import { getStorageProvider } from "@/lib/storage/factory";
import { sessionStorageOwner } from "@/lib/storage/session-owner";
import { STORAGE_COLLECTIONS, type StorageCollection } from "@/lib/storage/types";
import { createErrorResponse } from "@/lib/api/errors";
import { guardRoute } from "@/lib/api/require-session";

export async function PUT(request: NextRequest, { params }: { params: Promise<{ collection: string }> }) {
  // See GET /api/storage for why the guard runs first and why this shares the "query" bucket.
  const guard = await guardRoute({ route: "PUT /api/storage/[collection]", bucket: "query", request });
  if ("response" in guard) return guard.response;

  try {
    const provider = await getStorageProvider();
    if (!provider) {
      return NextResponse.json({ error: "Server storage is not enabled" }, { status: 404 });
    }

    const { collection } = await params;

    if (!STORAGE_COLLECTIONS.includes(collection as StorageCollection)) {
      return NextResponse.json({ error: `Invalid collection: ${collection}` }, { status: 400 });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON in request body" }, { status: 400 });
    }

    if (body.data === undefined || body.data === null) {
      return NextResponse.json({ error: "Missing required field: data" }, { status: 400 });
    }

    await provider.setCollection(
      await sessionStorageOwner(provider, guard.session),
      collection as StorageCollection,
      body.data,
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    return createErrorResponse(error, { route: "PUT /api/storage/[collection]" });
  }
}

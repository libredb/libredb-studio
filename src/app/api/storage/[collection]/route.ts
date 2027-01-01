/**
 * PUT /api/storage/[collection]
 * Updates a single storage collection for the authenticated user.
 * Only works when server storage is enabled.
 */

import { NextRequest, NextResponse } from "next/server";
import { getStorageProvider } from "@/lib/storage/factory";
import { sessionStorageOwner } from "@/lib/storage/session-owner";
import { STORAGE_COLLECTIONS, type StorageCollection, type StorageData } from "@/lib/storage/types";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { createErrorResponse } from "@/lib/api/errors";
import { isJsonObject } from "@/lib/api/json-object-body";
import { guardRoute } from "@/lib/api/require-session";

// Stay below the 10 MB proxy ceiling noted in bounded-json.ts so a proxy-truncated payload
// (with rewritten Content-Length just under 10 MB) still returns 413 instead of 400 Invalid JSON.
const STORAGE_BODY_MAX_BYTES = 9 * 1024 * 1024;

function isValidCollectionData(collection: StorageCollection, data: unknown): boolean {
  switch (collection) {
    case "active_connection_id":
      return typeof data === "string";
    case "masking_config":
      return isJsonObject(data);
    default:
      return Array.isArray(data);
  }
}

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

    const read = await readBoundedJson(request, STORAGE_BODY_MAX_BYTES);
    if (!read.ok) {
      if (read.status === 413) {
        return NextResponse.json({ error: "Request body too large" }, { status: 413 });
      }
      return NextResponse.json({ error: "Invalid JSON in request body" }, { status: 400 });
    }

    if (!isJsonObject(read.body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }

    const body = read.body;
    if (body.data === undefined || body.data === null) {
      return NextResponse.json({ error: "Missing required field: data" }, { status: 400 });
    }

    if (!isValidCollectionData(collection as StorageCollection, body.data)) {
      return NextResponse.json({ error: `Invalid data shape for collection: ${collection}` }, { status: 400 });
    }

    await provider.setCollection(
      await sessionStorageOwner(provider, guard.session),
      collection as StorageCollection,
      body.data as StorageData[StorageCollection],
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    return createErrorResponse(error, { route: "PUT /api/storage/[collection]" });
  }
}

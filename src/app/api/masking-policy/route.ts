/**
 * GET /api/masking-policy — returns the deployment-wide display masking policy for any signed-in user.
 * PUT /api/masking-policy — updates the deployment-wide masking policy (admin only, server storage mode).
 */

import { NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/api/bounded-json";
import { clientAddress } from "@/lib/api/client-address";
import { createErrorResponse } from "@/lib/api/errors";
import { isJsonObject } from "@/lib/api/json-object-body";
import { adminRequiredResponse, auditRoleDenial, guardRoute } from "@/lib/api/require-session";
import { emitAuditEvent } from "@/lib/audit";
import { MASKING_POLICY_MAX_BYTES } from "@/lib/masking-policy-config";
import { readMaskingPolicy, writeMaskingPolicy } from "@/lib/masking-policy-service";

const GET_ROUTE = "GET /api/masking-policy";
const PUT_ROUTE = "PUT /api/masking-policy";

function uncached(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "query", request });
  if ("response" in guard) return uncached(guard.response);

  try {
    const payload = await readMaskingPolicy(guard.session.role);
    return uncached(NextResponse.json(payload));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: GET_ROUTE }));
  }
}

export async function PUT(request: Request) {
  const guard = await guardRoute({ route: PUT_ROUTE, bucket: "settings", request });
  if ("response" in guard) return uncached(guard.response);

  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: PUT_ROUTE, session: guard.session, request });
    return uncached(adminRequiredResponse());
  }

  try {
    const read = await readBoundedJson(request, MASKING_POLICY_MAX_BYTES);
    if (!read.ok) {
      const error =
        read.reason === "too_large"
          ? `Request body exceeds maximum size of ${MASKING_POLICY_MAX_BYTES} bytes`
          : "Invalid JSON in request body";
      return uncached(NextResponse.json({ error }, { status: read.status }));
    }
    if (!isJsonObject(read.body) || read.body.policy === undefined) {
      return uncached(NextResponse.json({ error: "Missing required field: policy" }, { status: 400 }));
    }

    const result = await writeMaskingPolicy(read.body.policy);
    if (!result.ok) {
      return uncached(NextResponse.json({ error: result.error }, { status: result.status }));
    }

    emitAuditEvent({
      type: "masking_config",
      action: "updated",
      target: "masking_policy",
      user: guard.session.username,
      result: "success",
      ip: clientAddress(request),
    });

    return uncached(NextResponse.json(result.response));
  } catch (error) {
    return uncached(createErrorResponse(error, { route: PUT_ROUTE }));
  }
}

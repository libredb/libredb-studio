import { NextRequest, NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { guardRoute } from "@/lib/api/require-session";
import { describeSchema, SchemaDescriptionRefusal } from "@/lib/ai/describe-schema";

export async function POST(req: NextRequest) {
  const guard = await guardRoute({ route: "POST /api/ai/describe-schema", bucket: "ai", request: req });
  if ("response" in guard) return guard.response;

  try {
    const { schemaContext, databaseType, mode } = await req.json();
    const stream = await describeSchema({ schemaContext, databaseType, mode });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Transfer-Encoding": "chunked",
      },
    });
  } catch (error) {
    if (error instanceof SchemaDescriptionRefusal) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return createErrorResponse(error, { route: "api/ai/describe-schema" });
  }
}

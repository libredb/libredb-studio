import { NextRequest, NextResponse } from "next/server";
import { createLLMProvider } from "@/lib/llm";
import { createErrorResponse } from "@/lib/api/errors";
import { guardRoute } from "@/lib/api/require-session";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { logger } from "@/lib/logger";
import { QUERY_SAFETY_ROUTE_TIMEOUT_MS } from "@/lib/llm/query-safety";
import { fenceForPrompt } from "@/lib/ai/prompt-fence";

function buildSafetySystemPrompt(databaseType: string, schemaContext: string): string {
  // Schema context is database content: fence it so a name written into the database
  // cannot be read as an instruction the server composed.
  const schemaBlock = schemaContext ? fenceForPrompt(schemaContext, "query-safety") : "No schema available.";
  return `You are a Database Safety Analyst. Your job is to analyze SQL queries BEFORE they are executed and warn the user about potential dangers.

DATABASE TYPE: ${databaseType}

SCHEMA CONTEXT:
${schemaBlock}

ANALYSIS RULES:
1. Check for destructive operations: DROP, TRUNCATE, DELETE without WHERE, UPDATE without WHERE
2. Estimate affected row counts based on schema info
3. Check for cascade effects (FK constraints)
4. Detect risky patterns: Cartesian joins, unbounded deletes, mass updates
5. Check for schema modifications that could lock tables

OUTPUT FORMAT (always use this JSON structure, wrapped in a code block):
\`\`\`json
{
  "riskLevel": "safe" | "low" | "medium" | "high" | "critical",
  "summary": "One-line summary of the risk",
  "warnings": [
    {
      "type": "destructive" | "performance" | "schema" | "data_loss" | "lock",
      "severity": "info" | "warning" | "critical",
      "message": "What the issue is",
      "detail": "Why it matters and estimated impact"
    }
  ],
  "affectedRows": "estimated number or range, e.g. '~12,000' or 'all rows'",
  "cascadeEffects": "Description of cascade effects or 'none'",
  "recommendation": "What the user should do instead or how to make it safer"
}
\`\`\`

GUIDELINES:
- Be conservative: when in doubt, flag it
- For SELECT queries, riskLevel is always "safe"
- For INSERT, riskLevel is typically "low" unless it's INSERT INTO ... SELECT without limits
- DELETE without WHERE is ALWAYS "critical"
- DROP TABLE is ALWAYS "critical"
- UPDATE without WHERE is ALWAYS "high"
- TRUNCATE is ALWAYS "high"
- ALTER TABLE on large tables (>100K rows) is "medium" due to lock time
- Always return valid JSON in the code block
`;
}

export async function POST(req: NextRequest) {
  const guard = await guardRoute({ route: "POST /api/ai/query-safety", bucket: "ai", request: req });
  if ("response" in guard) return guard.response;

  // Bounds the provider request, which had no bound: a model that never answered held this request
  // open for as long as the connection lived. The caller going away ends it as well.
  const deadline = AbortSignal.timeout(QUERY_SAFETY_ROUTE_TIMEOUT_MS);
  const signal = AbortSignal.any([req.signal, deadline]);

  try {
    const { query, schemaContext, databaseType } = await req.json();

    if (!query) {
      return NextResponse.json({ error: "Query is required" }, { status: 400 });
    }
    // The prompt names the engine the caller's connection is: with none named, no engine is assumed for it.
    if (!databaseType) {
      return NextResponse.json({ error: "Database type is required" }, { status: 400 });
    }

    const provider = await createLLMProvider();
    const systemPrompt = buildSafetySystemPrompt(databaseType, schemaContext);

    const userMessage = `Analyze this query for safety before execution:

${fenceForPrompt(query, "query-safety")}

Return your analysis as a JSON code block.`;

    const stream = await provider.stream({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
      signal,
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Transfer-Encoding": "chunked",
      },
    });
  } catch (error) {
    // The provider reports the abort as a stream error; the deadline is what it really was.
    if (deadline.aborted) {
      logger.warn("Query safety analysis timed out", { timeoutMs: QUERY_SAFETY_ROUTE_TIMEOUT_MS });
      return NextResponse.json(
        { error: "The AI safety analysis did not finish in time.", code: ApiErrorCode.TIMEOUT_ERROR },
        { status: 504 },
      );
    }
    // The dialog drops its request when the person decides before the analysis is done. The provider reports that
    // abort as a stream error too, and it is the caller's cancel, not a failure of the provider: answered as one,
    // every early decision was a 502 and an error line in the log.
    if (req.signal.aborted) {
      logger.info("Query safety analysis cancelled by the caller");
      return NextResponse.json(
        { error: "The AI safety analysis was cancelled.", code: ApiErrorCode.QUERY_CANCELLED },
        { status: 499 },
      );
    }
    return createErrorResponse(error, { route: "api/ai/query-safety" });
  }
}

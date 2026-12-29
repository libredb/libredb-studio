import { NextResponse } from "next/server";
import { getAgentRunService } from "@/lib/agent/runtime";
import { historyFilterRequest, historyPageRequest } from "@/lib/api/agent-history-page";
import { agentOff } from "@/lib/api/agent-off";
import { createErrorResponse } from "@/lib/api/errors";
import { guardRoute } from "@/lib/api/require-session";
import { sessionPrincipal } from "@/lib/session-principal";

/**
 * The conversations of this session's person, newest first, each with how it stands (#3890).
 *
 * Where `GET /api/agent/runs` lists finished conversations only, this lists one from the moment its first question is
 * asked. `connectionId` and `catalog` ask for those about one database, and `others=true` beside them for the rest. The
 * scope is the verified session's principal, and no parameter of the request can name another.
 */
export async function GET(req: Request) {
  const guard = await guardRoute({
    route: "GET /api/agent/conversations",
    bucket: "query",
    aiAssistance: true,
    request: req,
  });
  if ("response" in guard) return guard.response;
  const off = agentOff();
  if (off !== null) return off;

  const page = historyPageRequest(req);
  if ("refusal" in page) return NextResponse.json({ error: page.refusal }, { status: 400 });
  const filter = historyFilterRequest(req);
  if ("refusal" in filter) return NextResponse.json({ error: filter.refusal }, { status: 400 });

  try {
    const service = await getAgentRunService();
    return NextResponse.json(await service.conversations(sessionPrincipal(guard.session), { ...page, ...filter }));
  } catch (error) {
    return createErrorResponse(error, { route: "api/agent/conversations" });
  }
}

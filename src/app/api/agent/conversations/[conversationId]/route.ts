import { NextResponse } from "next/server";
import { readerEvent } from "@/lib/agent/streamed-entry";
import { getAgentRunService } from "@/lib/agent/runtime";
import { agentOff } from "@/lib/api/agent-off";
import { createErrorResponse } from "@/lib/api/errors";
import { noSuchConversation } from "@/lib/api/conversation-answers";
import { guardRoute } from "@/lib/api/require-session";
import { sessionPrincipal } from "@/lib/session-principal";

type ConversationParams = { params: Promise<{ conversationId: string }> };

/**
 * One conversation with its questions, what was recorded for each and its answer (#3890).
 *
 * The rule is `accessAgentRun`'s: the person's own, an admin not exempt, and "no such conversation", "not yours" and
 * "the runtime is off" are one answer. It holds by construction: the id is looked up in the caller's own index only,
 * and each run found there is held to the actor its ledger names. What the model's server said when it failed a run is
 * for an administrator only (`readerEvent`).
 */
export async function GET(req: Request, { params }: ConversationParams) {
  const { conversationId } = await params;
  const guard = await guardRoute({
    route: "GET /api/agent/conversations/[conversationId]",
    bucket: "query",
    aiAssistance: true,
    request: req,
  });
  if ("response" in guard) return guard.response;
  const off = agentOff(noSuchConversation);
  if (off !== null) return off;

  try {
    const service = await getAgentRunService();
    const conversation = await service.conversation(sessionPrincipal(guard.session), conversationId);
    if (conversation === null) return noSuchConversation();
    const { role } = guard.session;
    const turns = conversation.turns.map((turn) => ({
      ...turn,
      events: turn.events.map((event) => readerEvent(event, role)),
    }));
    return NextResponse.json({ ...conversation, turns });
  } catch (error) {
    return createErrorResponse(error, { route: "api/agent/conversations/[conversationId]" });
  }
}

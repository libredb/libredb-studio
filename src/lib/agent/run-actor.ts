import type { UserPayload } from "@/lib/auth";
import { sessionPrincipal } from "@/lib/session-principal";
import type { AgentRunActor } from "./types";

/**
 * The actor a run persists for the session that starts it: the session's principal, which every later request on the
 * run is matched with, and its display name beside it where the two differ.
 */
export function runActorOf(session: UserPayload): AgentRunActor {
  const sessionId = sessionPrincipal(session);
  const { username, role } = session;
  return sessionId === username ? { sessionId, role } : { sessionId, username, role };
}

/** Who a run's connection is resolved as: the actor's recorded role, and the name its log lines show. */
export function runActorIdentity(actor: AgentRunActor): Pick<UserPayload, "role" | "username"> {
  return { role: actor.role, username: actor.username ?? actor.sessionId };
}

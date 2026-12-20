import type { UserPayload } from "@/lib/auth";
import { principalSubject, sessionPrincipal } from "@/lib/session-principal";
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

/**
 * Who a run's connection is resolved as: the actor's recorded role, the name its log lines show, and, for an actor whose
 * principal is a subject, that subject and its comparable issuer, from which its owner key is derived again at each drive
 * (src/lib/storage/owner-key.ts).
 */
export function runActorIdentity(
  actor: AgentRunActor,
): Pick<UserPayload, "role" | "username" | "idpSubject" | "idpIssuer"> {
  const identity = { role: actor.role, username: actor.username ?? actor.sessionId };
  const subject = principalSubject(actor.sessionId);
  return subject === null ? identity : { ...identity, ...subject };
}

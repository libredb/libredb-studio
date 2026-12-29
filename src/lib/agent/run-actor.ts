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
 *
 * Only an actor that records a display name is read as a subject, since `runActorOf` records one exactly where the
 * principal is not the username. An actor without one is a username, even one spelled like a subject principal, which a
 * local account may be named: it never reads as that subject's once the sign-in mode changes (design D3).
 */
export function runActorIdentity(
  actor: AgentRunActor,
): Pick<UserPayload, "role" | "username" | "idpSubject" | "idpIssuer"> {
  if (actor.username === undefined) return { role: actor.role, username: actor.sessionId };
  const identity = { role: actor.role, username: actor.username };
  const subject = principalSubject(actor.sessionId);
  return subject === null ? identity : { ...identity, ...subject };
}

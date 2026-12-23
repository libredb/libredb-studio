/**
 * Which conversation a new run continues, written on its header when it opens.
 *
 * The header holds the questions of the conversation, for the panel and for finding the runs again. What the model is
 * told about them is built from those runs' own ledgers when the run is driven (`context/history.ts`, #3888), so a
 * header carries no text for a model. `text` stays empty: a release before #3888 and the panel read it as a string.
 *
 * Everything here is what a person typed. It is inert, and it is not fenced here because no model reads it from here.
 */

import { AGENT_THREAD_MAX_STEPS, AGENT_THREAD_STEP_OBJECTIVE_MAX_CHARS } from "./execution-policy";
import type { AgentRunRecord, AgentThreadContext, AgentThreadHeader } from "./types";

const cap = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 3)}...`);

/** The conversation of `previous` with `previous` as its newest step. */
export function deriveThreadContext(previous: AgentRunRecord): AgentThreadContext {
  const all = [
    ...previous.thread.steps,
    { runId: previous.runId, objective: cap(previous.objective, AGENT_THREAD_STEP_OBJECTIVE_MAX_CHARS) },
  ];
  const shed = Math.max(0, all.length - AGENT_THREAD_MAX_STEPS);
  // Over the whole conversation: `shed` alone is 1 for ever once a conversation has passed the cap.
  const droppedSteps = (previous.thread.droppedSteps ?? 0) + shed;
  return {
    threadId: previous.thread.threadId,
    steps: all.slice(shed),
    ...(droppedSteps === 0 ? {} : { droppedSteps }),
    text: "",
  };
}

/**
 * Whether `previous` read the database a connection of this identity addresses. A run that recorded none says nothing
 * about the database it read, and that is no reason to end its conversation.
 */
export const isSameDatabase = (
  previous: Pick<AgentRunRecord, "connectionIdentity">,
  identity: string | undefined,
): boolean =>
  previous.connectionIdentity === undefined || identity === undefined || previous.connectionIdentity === identity;

/**
 * The conversation a follow-up may have, once the DATABASE behind it has been checked.
 *
 * Everything above assembles a conversation from a predecessor's ledger. This decides
 * whether the predecessor was even talking about the same database, which is a separate
 * question and was not being asked: a conversation was single-connection by INDUCTION,
 * because every link checked the connection ID at its own open. That is an identity
 * check on the RECORD. A user who edits a saved connection to address another server
 * keeps its id — an ordinary thing to do, and nothing about the id says it happened —
 * so a follow-up asked afterwards was handed the earlier steps' answers about the old
 * database while reading the new one. Nothing was refused and nothing looked wrong; the
 * run simply reported on one database using what had been established against another
 * (#509).
 *
 * The identity is `connectionIdentity`'s and not a second fingerprint, and its two
 * exclusions are what make it the right one here. It carries engine, host, port,
 * database, service, instance, role, the declared location and the SSH tunnel the database is reached through,
 * so re-pointing any of those ends the conversation. It does NOT carry the password, so rotating a credential does not — a
 * rotation changes who may reach the database, never which database it is, and it must
 * not cost a user the conversation they were having.
 *
 * Absent on the predecessor is CARRIED rather than refused. A run opened before the
 * field existed records nothing about the database it read, and a mismatch invented out
 * of that silence would end every conversation in flight across a deploy — the same
 * read-side compatibility rule every other optional header field here follows.
 *
 * A header rather than a context, and `declined: "repointed"` rather than the
 * `"unavailable"` the five other ways a continuation does not happen share. The line is
 * that this is the only one that is not a FAILURE. It is reached only after the
 * predecessor was found, was this session's, was on this connection and had ended — every
 * check the route makes has passed — and the carry is then refused on purpose, because
 * the earlier steps' answers are about a database this run is not reading. The five are
 * the caller's own bug, transient, or another session's (`types.ts`,
 * `AgentThreadContext.declined`), and a sentence covering all six was true of each and
 * specific about none (#512).
 *
 * What the split is NOT is a longer-lived remedy. The decline lasts one question: the
 * route writes the current identity onto the run that question opens, and the rail's next
 * follow-up continues that run, so it matches and carries. Pointing the connection back
 * afterwards declines once more rather than restoring anything.
 *
 * It leaks nothing the route was withholding either, for the same reason the split is
 * earned: a caller told `"repointed"` has already been told everything a carried
 * conversation would have told it. That is why the five stay collapsed and this one does
 * not have to.
 *
 * It carries no `threadId`, so the refused follow-up starts a conversation of its own
 * named after itself — a later question must not inherit a root that was never part of it.
 */
export function threadContextFor(previous: AgentRunRecord, currentIdentity: string): AgentThreadHeader {
  if (!isSameDatabase(previous, currentIdentity)) return { steps: [], text: "", declined: "repointed" };
  return deriveThreadContext(previous);
}

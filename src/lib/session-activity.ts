import type { ActiveSessionDetails, SessionActivity, StatementSender } from "@/lib/db/types";

/**
 * One summary card, counted from `activity`.
 *
 * A refused read and a list the engine did not classify are both N/A: either one printed as 0
 * would claim a measurement that was not made. An empty list is a measurement and stays 0.
 * One unclassified row makes every card N/A, because a partial classification is not a count.
 */
export function sessionActivityFigure(
  sessions: readonly Pick<ActiveSessionDetails, "activity">[],
  activity: SessionActivity,
  unavailable: boolean,
): string {
  if (unavailable || sessions.some((session) => session.activity === undefined)) return "N/A";
  return String(sessions.filter((session) => session.activity === activity).length);
}

/** Whether the session runs the statement its row shows. Any other row, one without a class too, shows its last one. */
export function runsItsStatement({ activity }: Pick<ActiveSessionDetails, "activity">): boolean {
  return activity === "active" || activity === "waiting";
}

/** A sender's name and part on one line, or the one of them that is there. */
export function senderLabel({ name, part }: StatementSender): string {
  return [name, part].filter(Boolean).join(" / ");
}

/** Who the session's statement says sent it, on one line, or undefined where it names nobody. */
export function senderText(session: Pick<ActiveSessionDetails, "activity" | "sender">): string | undefined {
  if (session.sender === undefined) return undefined;
  const sender = senderLabel(session.sender);
  return runsItsStatement(session) ? sender : `last statement: ${sender}`;
}

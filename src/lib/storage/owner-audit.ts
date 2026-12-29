import { randomUUID } from "node:crypto";
import { type AuditReason, emitAuditEvent, MAX_AUDIT_FIELD_LENGTH } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { subjectOwnerKey } from "./owner-key";
import type { OwnerRowsMoveResult } from "./types";

/** What was done to the rows of one earlier key: by a sign-in, or by an administrator under Storage owners. */
export type OwnerAction = "sign-in-move" | "approve" | "approve-without-unreadable" | "reject" | "delete";

export interface OwnerAuditFacts {
  action: OwnerAction;
  legacyKey: string;
  /** The subject whose claim was decided; none for a deletion. */
  subject?: string;
  /** The administrator, or the user who signed in. */
  user: string;
  ip: string;
  reason: AuditReason;
  /** Each value a move left out, as `<connection id> <field path> (<reason>)`, never the value. */
  omitted?: readonly string[];
}

const FAILURES: ReadonlySet<AuditReason> = new Set(["owner_rows_blocked", "owner_claim_conflict"]);

/** `names` joined into as few texts as hold them, each within the length an audit field keeps. */
function joined(names: readonly string[]): string[] {
  const texts: string[] = [];
  for (const name of names) {
    const last = texts.at(-1);
    if (last !== undefined && last.length + 2 + name.length <= MAX_AUDIT_FIELD_LENGTH) {
      texts[texts.length - 1] = `${last}, ${name}`;
    } else texts.push(name);
  }
  return texts;
}

/**
 * One `storage_owner_claim` event for a decision, or, when the values a move left out do not fit one field, as many as
 * name them all, joined by one correlation id. The decision stands in the store already, so an audit sink that fails is
 * logged and changes nothing.
 */
export function auditOwnerDecision(facts: OwnerAuditFacts): void {
  const { action, legacyKey, subject, user, ip, reason, omitted = [] } = facts;
  const event = {
    type: "storage_owner_claim",
    action,
    target: legacyKey,
    user,
    result: FAILURES.has(reason) ? "failure" : "success",
    reason,
    ip,
    ...(subject === undefined ? {} : { owner: subjectOwnerKey(subject) }),
  } as const;
  const parts = joined(omitted);
  const correlation = parts.length > 1 ? { correlationId: randomUUID() } : {};
  try {
    if (parts.length === 0) emitAuditEvent(event);
    for (const part of parts) emitAuditEvent({ ...event, omitted: part, ...correlation });
  } catch (error) {
    logger.error("Failed to record storage_owner_claim audit event", error, { route: "storage-owner" });
  }
}

/** The event of a move that ran: its rows moved, or one of its values blocked it. */
export function auditOwnerMove(
  { claim, omitted }: OwnerRowsMoveResult,
  facts: Pick<OwnerAuditFacts, "action" | "user" | "ip">,
): void {
  const reason = claim.state === "moved" ? "owner_rows_moved" : "owner_rows_blocked";
  auditOwnerDecision({ ...facts, legacyKey: claim.legacyKey, subject: claim.subject, reason, omitted });
}

/**
 * The host's record of the refusals core's socket egress service raised for a provider package's calls
 * (`packageSocketEgress` in ./open-context.ts, docs/providers/CONTRACT.md, clause C-109).
 *
 * The service hands a package the very refusal object core raised, so the package, or a driver it dials through, holds
 * it and may change its members in place, as a driver that adds its own words to a socket error's message or sets its
 * own `code` does. Each refusal is recorded here when the service raises it, by identity, with the sentence and code
 * core raised it with, and Studio answers a recorded refusal from this record, never from the object's members as they
 * stand when it is answered (`studioFailureAnswer` in src/lib/api/package-errors.ts). The record holds each object
 * weakly, so a refusal nothing holds any more leaves it.
 */
import type { ApiErrorCode } from "@/lib/api/error-codes";
import { DatabaseConfigError, markNotSent } from "@/lib/db/errors";

/** What core raised a refusal with: its sentence and its code. */
interface RaisedRefusal {
  readonly sentence: string;
  readonly code: ApiErrorCode | undefined;
}

const raised = new WeakMap<object, RaisedRefusal>();

/** Records `refusal`, raised by core's socket egress service, with the sentence and code it holds now. */
export function recordSocketEgressRefusal(refusal: DatabaseConfigError): void {
  raised.set(refusal, { sentence: refusal.message, code: refusal.code });
}

/**
 * The answer of `error` where it is a refusal core's socket egress service raised (`recordSocketEgressRefusal`): a
 * fresh `DatabaseConfigError` in the sentence and code core raised it with, marked not-sent, since a refused dial sends
 * nothing; `undefined` for any other value.
 */
export function recordedSocketEgressRefusal(error: unknown): DatabaseConfigError | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = raised.get(error);
  if (record === undefined) return undefined;
  const answer = new DatabaseConfigError(record.sentence, undefined, record.code);
  markNotSent(answer);
  return answer;
}

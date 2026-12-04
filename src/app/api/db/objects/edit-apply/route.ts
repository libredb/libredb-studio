import { NextRequest } from "next/server";
import {
  type EditSessionRun,
  ObjectRouteError,
  type ObjectRequestContext,
  type TreeRequestContext,
  handleObjectRequest,
  optionalStringArray,
  readObjectRouteBody,
  requireString,
} from "@/lib/api/object-route";
import { isObjectEditOutcomeShape, isObjectEditPlanShape } from "@/lib/api/object-edit-wire";
import { digestPreimage, verifyPlanToken } from "@/lib/api/object-edit-plan-token";
import {
  APPLY_NOT_SENT_REFUSAL,
  CURRENT_UNREAD_REFUSAL,
  packageEdit,
  packageFingerprint,
  packageOutcome,
  READ_ONLY_EDIT_REFUSAL,
} from "@/lib/api/object-edit-session";
import { sourceModel } from "@/lib/api/object-source";
import { ApiErrorCode } from "@/lib/api/error-codes";
import {
  EDIT_BODY_BYTE_LIMIT,
  EDIT_PLAN_EXECUTABLE_LIMIT,
  auditReadingFor,
  planExecutableLength,
} from "@/lib/db/object-edit";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { errorOutcome } from "@/lib/db/error-record";
import { StudioTimeoutRefusal } from "@/lib/db/errors";
import { providerConnection } from "@/lib/db/provider-connection";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { requireEditableKind } from "@/lib/db/object-kinds";
import { emitAuditEvent } from "@/lib/audit";
import { logger } from "@/lib/logger";
import {
  type ProviderWords,
  readObjectEditOutcome,
  recordedProviderCode,
  scrubObjectEditOutcome,
  withholdProviderError,
} from "@/lib/db/operations/provider-text";
import { clientAddress } from "@/lib/api/client-address";
import { admitQueryExecution } from "@/lib/query-events/admission";
import { queryEventStart } from "@/lib/query-events/build";
import { recordQueryEvent } from "@/lib/query-events/sink";
import type { GovernedConnection } from "@/lib/governance/visible";
import type { QueryEventInput, QueryEventStatus } from "@/lib/query-events/types";
import type { ObjectEditOutcome, ObjectEditPlan, ObjectEditUnit } from "@/lib/db/types";

export const dynamic = "force-dynamic";

const ROUTE = "api/db/objects/edit-apply";

/**
 * `POST /api/db/objects/edit-apply`: the half that WRITES (#789 Phase 3, discussion #778).
 *
 * IT TAKES THE PLAN AND NEVER THE TEXT AGAIN, which is ruling 1a in the letter: the bytes the user
 * approved in the preview are `plan.unit`, and `plan.unit` is what the engine receives. The seal
 * (`planToken`) is what makes that binding unforgeable while leaving the plan READABLE, which is
 * adjudication 2d: "opaque" means sealed, not unreadable.
 *
 * THIS IS THE FIRST RECORD OF A USER'S WRITE ANYWHERE IN THIS PRODUCT, and ruling 1c is why it is a
 * new `AuditEventType` arm rather than a reused `query_execution`: MEASURED, three DDL statements
 * through `POST /api/db/query` added ZERO events to the ring while one VACUUM on the same
 * connection in the same minute added exactly one.
 *
 * THE TWO EVENTS AND WHY THEY ARE TWO. The DECISION event is emitted BEFORE the provider is called
 * and is NOT wrapped in a try/catch, so any audit-sink failure propagates and the apply never
 * happens: the path fails closed on an unauditable write rather than performing it silently. That
 * is the rule the header of `src/lib/db/operations/execution.ts` states for the agent path, applied here for the
 * same reason. The OUTCOME event is emitted after and IS wrapped, which is the rule of the
 * completed-run audit row in `POST` of `src/app/api/db/maintenance/route.ts`, and its stated
 * reason: the engine has
 * already acted, and a broken sink must never turn a completed apply into a 500 that invites a
 * retry that would be a SECOND DDL.
 *
 * WHAT AN EVENT MAY NEVER CARRY: the statement, the command payload, the reader's text, the
 * pre-image, the engine's message, the engine's code, the revision token, the plan token, or any
 * other part of the plan. `emitAuditEvent`'s docblock in `src/lib/audit.ts` forbids SQL text,
 * request bodies and raw `Error.message` by name, `AuditReason` is closed precisely so no path can
 * put a driver string into a record, and `MAX_AUDIT_FIELD_LENGTH` is 254, so an unvalidated string
 * would be TRUNCATED rather than refused. What the two events carry instead is the object address,
 * the kind, the part, the resolved strategy and one correlation id, which is `plan.planId`.
 *
 * `target` IS `plan.path.join("/")`, which is design 5.5's own spelling and is used here unchanged,
 * with its limit named rather than discovered: it is a FOURTH spelling of a path key in a
 * repository whose `pathKey` docblock says by name that a slash collides, so `["a/b"]` and
 * `["a","b"]` produce the same audit target. It is inherited rather than introduced, the audit
 * target is a human-readable label and never a lookup key, and changing it here would put the
 * audit's spelling out of step with the design.
 *
 * NO ADMIN GATE, and the ruling is MEASURED rather than preferred: it is recorded in full on
 * `edit-plan/route.ts` beside the same decision, with the limit that the measurement covers SQL
 * engines and Redis was not probed. This route inherits the seed role filter for free by going
 * through `resolveServedConnection` and adds no role test of its own.
 *
 * ONCE `applyObjectEdit` HAS BEEN CALLED, NO ERROR ESCAPES AS AN HTTP ERROR. Every throw becomes
 * `{ outcome: "interrupted", committed: "unknown" }` at 200, and so does an answer the outcome
 * predicate cannot read. That one rule closes three measured defects at once: a deliberate engine
 * refusal can never be a 500, a timeout can never answer `retryable: true`, and a provider that
 * forgets to classify one of its engine's errors degrades to "the disposition is unknown" rather
 * than to a false success. There is NO `retryable` on this route at any status: a client that
 * retries an apply whose disposition is unknown applies twice.
 *
 * TWO ARMS, by the engine's record (`handleObjectRequest`): a legacy provider applies the plan it
 * built and compares the object itself, below; a provider package's engine whose package offers
 * `objects.edit` applies only after Studio's own checks, its preimage compare included
 * (`packageApply` below). The seal, the bound, the acknowledgement, the admission gate, the two
 * audit events, the query event and the `interrupted` answer are this file's functions, shared by
 * both arms.
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    ROUTE,
    async (provider, body, context) => {
      // 1. THE SHAPE, BEFORE THE SEAL. The seal's own refusal emits an audit event that reads
      //    `plan.kind`, `plan.path` and `plan.planId`, and a body that is not a plan has none of
      //    them, so checking the seal first would write `undefined:undefined:undefined` into an
      //    operator's log. It is also design 7.9's second seam: a `command` unit carrying `steps`
      //    compiles, and only this predicate stops it.
      const plan: unknown = body.plan;
      if (!isObjectEditPlanShape(plan)) {
        throw new ObjectRouteError('"plan" must be an object edit plan this server can read', 400);
      }
      const planToken = requireString(body, "planToken");
      const audit = auditFields(plan, context);

      // 2. THE SEAL, against the fingerprint of the connection THIS request resolved. The
      //    fingerprint is recomputed here and never taken from the plan, which is the whole of the
      //    different-server check: a plan is bound to a SERVER and never to `connection.id`, and
      //    MEASURED, `resolveServedConnection` returns an inline connection object verbatim, id included,
      //    so an id check is satisfied by a caller typing the id it wants. Framed on `providerConnection`
      //    of it, the copy the provider was built from, so the plan's seal and this one digest the same
      //    fields (FND-2 slice 6), with the fields its engine declares for the fingerprint.
      await assertSealed(planToken, plan, audit, {
        fingerprint: await connectionFingerprint(
          providerConnection(context.connection),
          servedEngineRecord(context.connection.type).connection.fingerprintFields,
        ),
        session: context.session,
        preimage: "none",
      });

      // 3. THE EXECUTABLE BOUND, re-checked here (`assertExecutableBound`).
      assertExecutableBound(plan);

      // 4. THE ACKNOWLEDGEMENT, enforced by the SERVER (`assertAcknowledged`).
      assertAcknowledged(plan, body);

      // 5. EDITABILITY, re-resolved on the CONNECTED provider (D57). `requireEditableKind` throws a
      //    `QueryError`, which `createErrorResponse` already answers 400 with the refusal's own
      //    sentence, so it is not re-wrapped: two mappings of one refusal is how two sentences
      //    drift apart.
      requireEditableKind(provider.getCapabilities(), plan.kind, {
        displayName: provider.type,
        type: provider.type,
      });
      // BOUND to the provider: read off the instance as a value, a method reaching its own pool
      // through `this` would be called with no receiver. The absence is refused BEFORE the
      // decision event, so an apply that could never run leaves no record claiming it was about to.
      const applyEdit = provider.applyObjectEdit;
      if (applyEdit === undefined) {
        throw new ObjectRouteError(`${provider.type} declares no edit applier for kind "${plan.kind}"`, 400);
      }

      // 6. THE ADMISSION GATE (`admitApply`), before the decision event.
      const recordEditEvent = admitApply(plan, context, req);

      // 7. THE DECISION EVENT, NOT WRAPPED, so an unauditable apply never happens.
      emitAuditEvent({ ...audit, action: "PLAN", result: "success" });

      // 8. THE APPLY. Everything below answers 200.
      const started = Date.now();
      let outcome: ObjectEditOutcome;
      try {
        outcome = await applyEdit.call(provider, plan);
      } catch (error) {
        logger.error("Object edit apply threw", withholdProviderError(context.scrub, error), { route: ROUTE });
        outcome = interrupted(Date.now() - started);
      }
      if (!isObjectEditOutcomeShape(outcome)) {
        // The engine has already acted, so the honest answer is that the disposition is unknown. A
        // 400 would say the CALLER made a mistake, and a success would be the lie this arm exists
        // to prevent.
        logger.error("Object edit apply answered an outcome this server cannot read", undefined, { route: ROUTE });
        outcome = interrupted(Date.now() - started);
      }

      // The outcome the caller reads, its sentences and engine codes through the connection's scrub. The events
      // below read the outcome's classes, never its text.
      const answered = scrubObjectEditOutcome(context.scrub, outcome);

      // 9 and 10. THE QUERY EVENT and THE OUTCOME EVENT (`recordOutcome`), with the engine's code of a refusal that gave
      //    one, and no code when that code holds a credential of the connection.
      recordOutcome(plan, outcome, audit, recordEditEvent, (code) => recordedProviderCode(context.scrub, code));

      return answered;
    },
    {
      request: "editApply",
      sessionRun: (open, body, context) => packageApply(open, body, context, req),
      readBody: (request) => readObjectRouteBody(request, EDIT_BODY_BYTE_LIMIT),
    },
  );
}

/**
 * The apply of a provider package's engine, whose package offers `objects.edit`, in this order; every step up to the
 * open is made before the package is opened, so a refusal there reaches no package code.
 *
 * 1. THE SHAPE, then THE SEAL (`assertSealed`), against the fingerprint of the connection this request resolved
 *    (`packageFingerprint`), the Studio session the guard answered, and the digest of the text the plan read, which a
 *    package's token must seal.
 * 2. READ-ONLY MODE: a connection whose read-only switch is on (`readOnly: true`) is answered 200 `refused` with
 *    Studio's refusal (`READ_ONLY_EDIT_REFUSAL`) and duration 0, after ONE audit event (`object_edit_refused`) and no
 *    decision event or query event, since nothing was admitted or sent. It answers before the open's own check of the
 *    mode (`assertReadOnlyHonoured` in src/lib/db/open-check.ts), whatever the engine's write reach.
 * 3. THE EXECUTABLE BOUND and THE ACKNOWLEDGEMENT, as the legacy arm holds them.
 * 4. THE OPEN, then EDITABILITY on the opened session's object model (`requireEditableKind`).
 * 5. THE ADMISSION GATE and THE DECISION EVENT, unwrapped, so an unauditable apply never happens.
 * 6. THE PREIMAGE COMPARE: Studio reads what the part holds now (`action: "current"`) and compares its digest with the
 *    sealed one. A different text, or a current text the package cut, is answered 200 `conflict`, `object-changed`,
 *    with that text, and the apply is never called. A current read that fails, stops or answers off its form is
 *    answered 200 `refused` with Studio's guard refusal (`CURRENT_UNREAD_REFUSAL`), and the apply is never called.
 *    The compare narrows the window in which another session can change the object and does not close it: another
 *    write can still land between the compare and the apply, which only the package's own guard, its revision's
 *    check, closes.
 * 7. THE APPLY, handed the sealed plan rebuilt into a fresh request and never the reader's text, nor an unavailable
 *    revision's reason, waiting under its deadline only, never the caller's signal (`packageEdit`). Each failure is
 *    logged once. An apply the host core refused before calling the package, the error's outcome `not-sent`, is
 *    answered 200 `refused` with Studio's guard refusal (`APPLY_NOT_SENT_REFUSAL`): nothing was sent. An apply Studio
 *    stopped waiting for at its deadline is answered 200 `interrupted`, `committed: "unknown"`, in the deadline's own
 *    sentence (`interruptedAtDeadline`). Any other throw, and an answer off its form, is answered 200 `interrupted`,
 *    `committed: "unknown"`, in this route's sentence (`interrupted`).
 * 8. THE WORDS (`readObjectEditOutcome`): the outcome's sentences reach the client as the record grants the package
 *    its words, and the duration is Studio's, measured from before the current read to the outcome.
 * 9. THE QUERY EVENT, with the engine code of a refusal only where the record grants the package its words, and THE
 *    OUTCOME EVENT, wrapped (`recordOutcome`).
 */
async function packageApply(
  open: Parameters<EditSessionRun>[0],
  body: Record<string, unknown>,
  context: TreeRequestContext,
  req: NextRequest,
): Promise<unknown> {
  const plan: unknown = body.plan;
  if (!isObjectEditPlanShape(plan)) {
    throw new ObjectRouteError('"plan" must be an object edit plan this server can read', 400);
  }
  const planToken = requireString(body, "planToken");
  const audit = auditFields(plan, context);
  const { engine } = context;
  const preimage = await assertSealed(planToken, plan, audit, {
    fingerprint: await packageFingerprint(context.connection, engine),
    session: context.session,
    preimage: "sealed",
  });

  if (context.connection.readOnly === true) {
    emitAuditEvent({ ...audit, result: "failure", reason: "object_edit_refused" });
    return { outcome: "refused", refusal: READ_ONLY_EDIT_REFUSAL, duration: 0 } satisfies ObjectEditOutcome;
  }

  assertExecutableBound(plan);
  assertAcknowledged(plan, body);

  const target = await open();
  requireEditableKind(sourceModel(target.session), plan.kind, {
    displayName: engine.displayName,
    // A package's engine has no bundled type for the refusal to name its provider by.
    type: undefined,
  });

  const recordEditEvent = admitApply(plan, context, req);
  emitAuditEvent({ ...audit, action: "PLAN", result: "success" });

  const started = Date.now();
  const edit = packageEdit(target, req.signal, context.route);
  const { outcome, answered } = await comparedApply(edit, plan, preimage, context, started);

  recordOutcome(plan, outcome, audit, recordEditEvent, (code) => grantedCode(context.words, code));
  return answered;
}

/**
 * Steps 6 to 8 of `packageApply`: the part's current text compared with `preimage`, the sealed digest of the text the
 * plan read, then the apply where they are equal, each failure answered as `packageApply` states. Answers the outcome
 * the events read and the one the caller reads: an outcome holding a package's words, its own outcome or the current
 * text it answered, reaches the caller as the record grants them (`readObjectEditOutcome`), and an outcome Studio wrote
 * in its own sentence is the caller's as written. `started` is when Studio's wait began, which the outcome's duration
 * is measured from.
 */
async function comparedApply(
  edit: ReturnType<typeof packageEdit>,
  plan: ObjectEditPlan,
  preimage: string | undefined,
  context: TreeRequestContext,
  started: number,
): Promise<{ readonly outcome: ObjectEditOutcome; readonly answered: ObjectEditOutcome }> {
  const studioWords = (outcome: ObjectEditOutcome) => ({ outcome, answered: outcome });
  const packageWords = (outcome: ObjectEditOutcome) => ({
    outcome,
    answered: readObjectEditOutcome(context.words, outcome),
  });
  let current: Awaited<ReturnType<typeof edit.current>>["current"];
  try {
    ({ current } = await edit.current(plan));
  } catch (error) {
    logger.error("Object edit current read failed", withholdProviderError(context.scrub, error), { route: ROUTE });
    return studioWords({ outcome: "refused", refusal: CURRENT_UNREAD_REFUSAL, duration: Date.now() - started });
  }
  if (current.truncated !== undefined || (await digestPreimage(current.text)) !== preimage) {
    return packageWords({ outcome: "conflict", conflict: "object-changed", current, duration: Date.now() - started });
  }
  try {
    const answer = await edit.apply(plan);
    return packageWords(packageOutcome(answer, Date.now() - started));
  } catch (error) {
    logger.error("Object edit apply threw", withholdProviderError(context.scrub, error), { route: ROUTE });
    const duration = Date.now() - started;
    if (errorOutcome(error) === "not-sent") {
      return studioWords({ outcome: "refused", refusal: APPLY_NOT_SENT_REFUSAL, duration });
    }
    if (error instanceof StudioTimeoutRefusal) return studioWords(interruptedAtDeadline(error, duration));
    return studioWords(interrupted(duration));
  }
}

/**
 * The engine code of a provider package's refusal for the query event's code column: as a legacy provider's is
 * recorded (`recordedProviderCode`) where the record grants the package its words, and none where it does not, since
 * the code is the package's word.
 */
function grantedCode(words: ProviderWords, code: string | undefined): string | undefined {
  return words.ownWords === "scrubbed" ? recordedProviderCode(words.scrub, code) : undefined;
}

/**
 * THE SEAL, against what `expected` names: the fingerprint of the connection THIS request resolved,
 * recomputed here and never taken from the plan, which is the whole of the different-server check:
 * a plan is bound to a SERVER and never to `connection.id`, and MEASURED, `resolveServedConnection`
 * returns an inline connection object verbatim, id included, so an id check is satisfied by a caller
 * typing the id it wants; the Studio session the guard answered; and whether the token seals the
 * text the plan read. Answers the sealed digest of that text where the token seals one.
 *
 * A refused plan is ONE event and no provider call: a decision this route made about a write that
 * never happened, and the one an operator most needs to see.
 *
 * @throws {ObjectRouteError} 400 `EDIT_PLAN_INVALID`, in the verdict's own sentence.
 */
async function assertSealed(
  planToken: string,
  plan: ObjectEditPlan,
  audit: ReturnType<typeof auditFields>,
  expected: Parameters<typeof verifyPlanToken>[2],
): Promise<string | undefined> {
  const verdict = await verifyPlanToken(planToken, plan, expected);
  if (!verdict.valid) {
    emitAuditEvent({ ...audit, result: "failure", reason: "object_edit_plan_invalid" });
    throw new ObjectRouteError(verdict.reason, 400, ApiErrorCode.EDIT_PLAN_INVALID);
  }
  return verdict.preimage;
}

/**
 * THE EXECUTABLE BOUND, RE-CHECKED HERE, enforcing rather than trusting (design 5.2). A valid token
 * proves the plan is the one this server issued; it proves NOTHING about what this server's bound
 * is TODAY. A plan minted before the bound moved, or by a build path a later phase adds, meets the
 * number here rather than the framework's silent truncation. The sentence is the same sentence
 * `edit-plan/route.ts` answers, written out in both files because a Next route module may export
 * nothing but its handler.
 *
 * @throws {ObjectRouteError} 400, naming the plan's length and the bound.
 */
function assertExecutableBound(plan: ObjectEditPlan): void {
  const executable = planExecutableLength(plan.unit);
  if (executable > EDIT_PLAN_EXECUTABLE_LIMIT) {
    throw new ObjectRouteError(
      `this apply would send ${executable} characters and this server sends at most ${EDIT_PLAN_EXECUTABLE_LIMIT}`,
      400,
    );
  }
}

/**
 * THE ACKNOWLEDGEMENT, enforced by the SERVER. A client-only confirmation satisfies nothing a
 * server can assert: the shipped query confirmation is a client modal with a `skipSafety` bypass.
 * Every consequence class the plan names must be in `acknowledged`, and an acknowledgement of some
 * other class is not an acknowledgement of this one.
 *
 * @throws {ObjectRouteError} 400, naming each class the request did not acknowledge.
 */
function assertAcknowledged(plan: ObjectEditPlan, body: Record<string, unknown>): void {
  const acknowledged = optionalStringArray(body, "acknowledged") ?? [];
  const unacknowledged = plan.consequences.filter((consequence) => !acknowledged.includes(consequence.loses));
  if (unacknowledged.length > 0) {
    throw new ObjectRouteError(
      `this apply destroys something the plan warned about and the request did not acknowledge: ` +
        `${unacknowledged.map((consequence) => consequence.loses).join(", ")}`,
      400,
    );
  }
}

/**
 * THE ADMISSION GATE (docs/GOVERNANCE.md, "Query events"), before the decision event: while a governed Studio cannot
 * record query events it refuses the apply with 503 AUDIT_UNAVAILABLE, and the one event it leaves is the `refused`
 * query event. With governance off it never refuses and nothing is recorded. Answers how the apply records its query
 * event once its outcome is known.
 */
function admitApply(
  plan: ObjectEditPlan,
  context: Pick<ObjectRequestContext, "session"> & { readonly connection: EventConnection },
  req: NextRequest,
): (status: QueryEventStatus, errorCode?: string) => void {
  const eventStart = queryEventStart();
  const recordEditEvent = (status: QueryEventStatus, errorCode?: string) =>
    recordQueryEvent(objectEditEvent(plan, context, req, eventStart, status, errorCode));
  try {
    admitQueryExecution();
  } catch (error) {
    recordEditEvent("refused", ApiErrorCode.AUDIT_UNAVAILABLE);
    throw error;
  }
  return recordEditEvent;
}

/**
 * THE QUERY EVENT, once the outcome is known, with the engine's code of a refusal as `code` records it, then THE
 * OUTCOME EVENT in its OWN try/catch: the engine has already acted, and a broken sink must never turn a completed
 * apply into a 500 that invites a retry that would be a second write. `recordQueryEvent` never throws, so it needs no
 * try/catch of its own.
 */
function recordOutcome(
  plan: ObjectEditPlan,
  outcome: ObjectEditOutcome,
  audit: ReturnType<typeof auditFields>,
  recordEditEvent: (status: QueryEventStatus, errorCode?: string) => void,
  code: (code: string | undefined) => string | undefined,
): void {
  const reading = auditReadingFor(outcome);
  recordEditEvent(
    reading.result === "success" ? "success" : "error",
    outcome.outcome === "refused" ? code(outcome.refusal.code) : undefined,
  );
  try {
    emitAuditEvent({
      ...audit,
      action: plan.strategy,
      result: reading.result,
      ...(reading.reason === undefined ? {} : { reason: reading.reason }),
      duration: outcome.duration,
    });
  } catch (auditError) {
    logger.error("Failed to record object edit outcome audit event", auditError, { route: ROUTE });
  }
}

/**
 * The fields both events share, built once so the two records cannot disagree about which object
 * was addressed or which edit they belong to.
 *
 * `action` and `result` are supplied per event and `reason` and `duration` only by the outcome, so
 * they are not here: a shared default for either would be a value one of the two events did not
 * mean.
 *
 * THE TWO FALLBACKS ARE NOT THE SAME KIND OF THING, and the difference is measured rather than
 * assumed. `connectionName`'s two arms both have a live population: `resolveServedConnection` returns an
 * INLINE caller-supplied connection object verbatim, so a connection whose `name` is empty is the
 * caller's to send, and both the database arm and the `"unknown"` arm are driven by
 * `tests/api/db/objects/edit-apply.test.ts`. `user`'s arm has NONE: `guardRoute` keys the rate
 * limiter on `session.username` before this handler runs, and a session without one dies at
 * `truncatedKey` in `src/lib/api/rate-limit.ts` with
 * `TypeError: undefined is not an object (evaluating 'key.slice')`, which is what a draft of that
 * test MEASURED. `SessionPayload.username` is a required `string`, so the fallback here is an
 * obligation of `ObjectRouteContext`'s looser `username?: string` and nothing more; it is kept
 * because the type requires it and because `src/app/api/db/maintenance/route.ts` spells the same
 * expression the same way.
 */
function auditFields(
  plan: ObjectEditPlan,
  context: { readonly connection: { name?: string; database?: string }; readonly session: { username?: string } },
) {
  return {
    type: "object_edit",
    action: "PLAN",
    target: `${plan.kind}:${plan.path.join("/")}:${plan.partId}`,
    details: plan.strategy,
    correlationId: plan.planId,
    connectionName: context.connection.name || context.connection.database || "unknown",
    user: context.session.username || "unknown",
  } as const;
}

/** What every `interrupted` answer this route mints tells the reader to do next. */
const RETRY_IS_A_SECOND_APPLY = "Re-read the object before trying again: a retry would be a second apply.";

/**
 * The `interrupted` outcome this ROUTE mints for an apply it sent and read no answer of. Besides it, the package arm
 * mints only Studio's `refused` answers, each with Studio's own refusal (`packageApply`).
 *
 * `committed: "unknown"` and never `"rolled-back"`: that claim may be made ONLY by a provider that
 * opened and closed the transaction itself, and this route opened nothing. The sentence carries no
 * engine words, because it is not the engine speaking: nothing arrived.
 */
function interrupted(duration: number): ObjectEditOutcome {
  return {
    outcome: "interrupted",
    committed: "unknown",
    sentence:
      "This apply was sent and no answer this server could read came back, so whether it was applied is unknown. " +
      RETRY_IS_A_SECOND_APPLY,
    duration,
  };
}

/**
 * The `interrupted` outcome of a provider package's apply Studio stopped waiting for at its deadline, `committed:
 * "unknown"` as `interrupted` holds it: the deadline's own sentence, which Studio wrote from the facade's view of the
 * call (`packageEdit`), naming the statement timeout and the slack, then what the reader does next.
 */
function interruptedAtDeadline(error: StudioTimeoutRefusal, duration: number): ObjectEditOutcome {
  return {
    outcome: "interrupted",
    committed: "unknown",
    sentence: `${error.message} Whether it was applied is unknown. ${RETRY_IS_A_SECOND_APPLY}`,
    duration,
  };
}

/**
 * The query event of one apply (docs/GOVERNANCE.md, "Query events"): source `object-edit`, `correlation_id` set to
 * `plan.planId`, the id the two audit events carry too, and the statement `plan.unit`, the text the reader approved
 * and the engine received. Under governance the connection is a governed record, which carries the level of its
 * credential, and the session carries the identity provider subject its grant names.
 */
function objectEditEvent(
  plan: ObjectEditPlan,
  context: {
    readonly connection: EventConnection;
    readonly session: { role: string; username?: string; idpSubject?: string };
  },
  req: NextRequest,
  started: QueryEventInput["started"],
  status: QueryEventStatus,
  errorCode: string | undefined,
): QueryEventInput {
  const { connection, session } = context;
  return {
    source: "object-edit",
    principal: {
      subject: session.idpSubject ?? "",
      username: session.username ?? "",
      role: session.role === "admin" ? "admin" : "user",
    },
    connection: {
      id: connection.id,
      name: connection.name,
      engine: connection.type,
      accessLevel: connection.grantLevel ?? null,
    },
    statement: unitText(plan.unit),
    status,
    started,
    errorCode,
    correlationId: plan.planId,
    clientIp: clientAddress(req),
  };
}

/**
 * The connection fields a query event reads: its id, name and engine, a legacy engine's type or a provider package's
 * engine id, and, under governance, the level of the credential a governed record carries.
 */
interface EventConnection {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly grantLevel?: GovernedConnection["grantLevel"];
}

/**
 * The text of a unit as the engine receives it: the statements of each round trip, one per line, or the command line
 * with its payload between the tokens before and after it.
 */
function unitText(unit: ObjectEditUnit): string {
  if (unit.medium === "statement") return unit.steps.map((step) => step.text).join("\n");
  return [unit.name, ...unit.arguments, unit.payload.text, ...(unit.trailing ?? [])].join(" ");
}

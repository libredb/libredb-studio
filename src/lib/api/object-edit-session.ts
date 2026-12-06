import type {
  EditAnswerOf,
  EditApplyAnswer,
  EditApplyRevision,
  EditCurrentAnswer,
  EditPlanAnswer,
  EditRequest,
} from "@libredb/provider-sdk/calls";
import { callContext, EXECUTE_SLACK_MS, executeDeadlineFor } from "@/lib/api/editor-query";
import { catalogAddress, type SessionTarget, type SourceTarget } from "@/lib/api/session-target";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { waitedSeconds } from "@/lib/db/errors";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { ObjectEditOutcome, ObjectEditPlan, ObjectEditRefusal } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { type CallerView, refusalError, stopError } from "@/lib/provider-host/access";
import type { EditRecord, ObjectsSession } from "@/lib/provider-host/core/objects";
import { hostCore } from "@/lib/provider-host/instance";
import type { DatabaseType } from "@/lib/types";

/*
 * THE OBJECT EDIT OF A PROVIDER PACKAGE ON THE PROVIDER HOST CORE.
 *
 * `packageEdit` is the caller facade of a provider package's object edit: the edit plan route
 * (`POST /api/db/objects/edit-plan`) plans an edit through it, and the edit apply route (`POST /api/db/objects/edit-apply`)
 * reads the part's current text and applies a sealed plan through it, each on the source target of the record's editor
 * session (`editorSourceTarget` in src/lib/api/editor-provider.ts). Each of its three calls is one host core edit call
 * (`editCall` in src/lib/provider-host/core/objects.ts) on the session of the target its caller hands it, so the
 * facade builds no session and reads nothing of who serves the engine. Each call carries the target's environment and
 * socket egress service, is counted on the target from its start until it ended (`started`, `ended`), and reads the
 * core the process's composition root installed when it starts, so a call made before the install fails by name as
 * `HostCoreBootOrderError` and sends the session no call. Each builds a fresh request from its caller's values, so the
 * core freezes nothing a caller holds; the apply's request is rebuilt from the sealed plan alone, its address, strategy,
 * unit, session pins, revision and consequences, and never carries the reader's text again, nor an unavailable
 * revision's reason, which the sealed plan holds as the reader was shown it (`applyRevision`).
 *
 * Deadline. Each call waits until its own deadline, taken at its start from `clock`, the target's statement timeout
 * plus `EXECUTE_SLACK_MS` (`executeDeadlineFor`). The plan and the current read also wait until the caller's signal,
 * as every read does. The apply waits under its deadline only, never the caller's signal: a caller that leaves while a
 * write is in flight must not turn the apply into a disposition Studio stopped reading, so the apply's own deadline is
 * the only thing that ends Studio's wait for it.
 *
 * Answer. A call answers the frozen copy the host core's `checkEditAnswer` built from what it read, in the form of the
 * request's action, so the facade checks nothing of its own: a plan whose steps render the reader's text and whose unit
 * is within `EDIT_PLAN_EXECUTABLE_LIMIT`, a preimage within `EDIT_CHARACTER_LIMIT` and never cut, a current text, or
 * one of the seven outcomes with no duration.
 *
 * Errors. A call the caller left is answered as `QueryCancelledError`, a call past its deadline as
 * `StudioTimeoutRefusal` naming the edit call, the statement timeout and the slack. A session that does not offer
 * `objects.edit`, or a request its object model does not admit, is refused before any call as the core refuses it,
 * outcome not-sent, and an answer that is not the form of the request's action is refused by the core and answered by
 * the accessor as a `HostDefectError` naming the rule `edit-answer-unreadable` and its pointer, never a value of the
 * answer. A provider's error passes as the same object. A call's failure after its wait ended is logged by route and the
 * request's action, and the failure's kind and code, never its text, which can carry a server's words.
 *
 * Studio decides the rest. `stampPackagePlan` writes the plan's identity, its version, id, time, engine, address and
 * the fingerprint of the server the plan request resolved (`packageFingerprint`), so a package can neither address a
 * plan to another object nor name a server; `READ_ONLY_EDIT_REFUSAL` is Studio's refusal of an edit while the
 * connection's read-only mode holds, made by the routes before any open; `CURRENT_UNREAD_REFUSAL` is Studio's refusal of
 * an apply whose part it could not read for the compare; `APPLY_NOT_SENT_REFUSAL` is Studio's answer to an apply the
 * host core refused before calling the package; `packageOutcome` writes the apply's duration, which Studio measures.
 *
 * This module value-imports no provider factory module, so a caller hands it a target of any session.
 */

/**
 * Studio's refusal of an object edit while the connection's read-only mode holds (`readOnly: true`): class `privilege`,
 * pointing nowhere in the reader's text, its sentence Studio's own. Both edit routes answer it for a provider package's
 * engine before the editor session is opened, so the package is neither opened nor called and nothing is sent.
 */
export const READ_ONLY_EDIT_REFUSAL: ObjectEditRefusal = Object.freeze({
  refusal: "privilege",
  sentence: "This connection is in read-only mode, so Studio refused this edit and sent nothing to the database.",
  at: Object.freeze({ within: "none" }),
});

/**
 * Studio's refusal of an apply whose part it could not read before sending anything: the current read that the apply
 * compares with the text the plan read failed, stopped or answered off its form, so Studio sent nothing. Class `guard`,
 * since the precondition Studio places, the compare, could not be made; the audit files it under its own reason
 * (`auditReadingFor` in src/lib/db/object-edit.ts).
 */
export const CURRENT_UNREAD_REFUSAL: ObjectEditRefusal = Object.freeze({
  refusal: "guard",
  sentence:
    "Studio could not read what this object holds now, so it could not compare it with the preview, and sent nothing to the database.",
  at: Object.freeze({ within: "none" }),
});

/**
 * Studio's refusal of an apply the host core refused before calling the package, the error's outcome `not-sent`
 * (`errorOutcome` in src/lib/db/error-record.ts): its deadline had passed when it started, or its request is one the
 * session's object model does not admit. Class `guard`, one sentence for every such cause, since the reader's next step
 * is the same; the server's log keeps the error's kind and code.
 */
export const APPLY_NOT_SENT_REFUSAL: ObjectEditRefusal = Object.freeze({
  refusal: "guard",
  sentence:
    "Studio refused this apply before calling the provider package, so it sent nothing to the database and nothing changed.",
  at: Object.freeze({ within: "none" }),
});

/** The object part an edit addresses: the object's path, its kind and the part's id, as the request named them. */
export interface EditAddress {
  readonly path: readonly string[];
  readonly kind: string;
  readonly partId: string;
}

/** A plan the package built: what an apply would send, and the text the part held as the plan read it. */
export type BuiltPackagePlan = Extract<EditPlanAnswer, { readonly built: true }>;

/** A provider package's object edit on one session target: each call one host core edit call. */
export interface PackageEdit {
  /** What an apply of `text` to the part `address` names would send, or why no plan was built. */
  plan(address: EditAddress, text: string): Promise<EditPlanAnswer>;
  /** The text the part `address` names holds now. */
  current(address: EditAddress): Promise<EditCurrentAnswer>;
  /** What applying `plan`, as Studio sealed it, did. Its wait ends at its deadline only. */
  apply(plan: ObjectEditPlan): Promise<EditApplyAnswer>;
}

/** The noun each action's sentences and log lines name the call by. */
const ACTION_NOUNS: Readonly<Record<EditRequest["action"], string>> = Object.freeze({
  plan: "object edit plan",
  current: "object edit current read",
  apply: "object edit apply",
});

/**
 * The late port of an edit call: a failure after Studio stopped waiting, logged under `route` and the request's action,
 * by the failure's kind and code, never its text.
 */
function editLate(route: string, action: EditRequest["action"]): (failure: unknown) => void {
  return (failure) => {
    logger.warn("An object edit call Studio stopped waiting for failed afterwards", {
      route,
      action,
      kind: errorKind(failure),
      code: errorCode(failure),
    });
  };
}

/**
 * The object edit of `target`'s session: each call a host core edit call on it under its own deadline, taken from
 * `clock` at its start and the target's timeout, with the target's environment, counted on the target, its failure
 * after the wait ended logged under `route`. The plan and the current read also end at `caller`; the apply does not.
 * On a server-level connection's target each call runs on the session of the catalog its path names first, with the
 * path within that catalog (`SourceTarget.catalogs`); a path that names no catalog is refused as
 * `StudioObjectModelRefusal`, not-sent, before any call.
 */
export function packageEdit(
  target: SourceTarget,
  caller: AbortSignal,
  route: string,
  clock: () => number = Date.now,
): PackageEdit {
  // A signal no one aborts, for the apply: its wait ends at its deadline alone.
  const applying = new AbortController().signal;
  // One host core edit call of `request` on `on`'s session, under `signal` and a deadline of its own.
  const sessionCall = async <R extends EditRequest>(
    on: SessionTarget<ObjectsSession>,
    request: R,
    signal: AbortSignal,
  ): Promise<EditAnswerOf<R["action"]>> => {
    const noun = ACTION_NOUNS[request.action];
    const view: CallerView = {
      caller: signal,
      deadlineSentence: `The ${noun} did not answer within the statement timeout of ${waitedSeconds(on.timeout())} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`,
    };
    const core = hostCore();
    const ctx = callContext(executeDeadlineFor(on.timeout(), clock()), signal, on.env, on.socketEgress);
    on.started();
    let record: EditRecord<EditAnswerOf<R["action"]>> | undefined;
    try {
      record = await core.editCall(on.session, request, ctx, { late: editLate(route, request.action) });
    } finally {
      on.ended(record);
    }
    if (record.kind === "refused") throw refusalError(record, view);
    if (record.kind === "stopped") throw stopError(record.reason, view);
    return record.answer;
  };
  const { catalogs } = target;
  const call = async <R extends EditRequest>(request: R, signal: AbortSignal): Promise<EditAnswerOf<R["action"]>> => {
    if (catalogs === undefined) return sessionCall(target, request, signal);
    // A server-level connection's edit runs on the session of the catalog its path names first, the path within it.
    const { catalog, within } = catalogAddress(request.path);
    return sessionCall(await catalogs.open(catalog), { ...request, path: [...within] }, signal);
  };
  return {
    plan: (address, text) =>
      call({ action: "plan", path: [...address.path], kind: address.kind, partId: address.partId, text }, caller),
    current: (address) =>
      call({ action: "current", path: [...address.path], kind: address.kind, partId: address.partId }, caller),
    apply: (plan) =>
      call(
        {
          action: "apply",
          path: [...plan.path],
          kind: plan.kind,
          partId: plan.partId,
          strategy: plan.strategy,
          unit: structuredClone(plan.unit),
          session: structuredClone(plan.session),
          revision: applyRevision(plan.revision),
          consequences: structuredClone(plan.consequences),
        },
        applying,
      ),
  };
}

/**
 * The revision an apply request hands the package back, from the sealed plan's: a token, its basis and scope as sealed,
 * and an `unavailable` revision with no reason. The sealed plan holds the reason as the reader was shown it, the
 * package's words or Studio's sentence in their place (`PACKAGE_SENTENCE_WITHHELD`), so neither goes back to the
 * package as its own.
 */
function applyRevision(revision: ObjectEditPlan["revision"]): EditApplyRevision {
  return revision.check === "unavailable" ? { check: "unavailable" } : structuredClone(revision);
}

/**
 * The fingerprint of the server a provider package's plan is addressed to: `connectionFingerprint` of `connection`,
 * the connection the request resolved, with the fields `engine`'s record declares for it. Studio frames that record on
 * both sides, the plan route that stamps the plan and the apply route that verifies it, since no provider frames a
 * config of its own on this path.
 */
export function packageFingerprint(connection: EngineConnection, engine: EngineRecord): Promise<string> {
  return connectionFingerprint(connection, engine.connection.fingerprintFields);
}

/**
 * The plan Studio seals and the reader approves, from `answer`, what the package said an apply would send: version 1,
 * a fresh id, the time `clock` reads, `engine`'s id, the address the REQUEST named, never one a package answered, and
 * `fingerprint`, the server the plan request resolved.
 *
 * The plan's `type` holds the engine's id. `ObjectEditPlan.type` is typed as the published `DatabaseType` union, which
 * a package's engine id need not be; every reader of a plan reads it as a filled string (`isObjectEditPlanShape` in ./object-edit-wire)
 * and the seal's digest covers it, so a plan stamped for one engine never verifies for another.
 */
export function stampPackagePlan(
  answer: BuiltPackagePlan,
  address: EditAddress,
  engine: string,
  fingerprint: string,
  clock: () => number = Date.now,
): ObjectEditPlan {
  return {
    planVersion: 1,
    planId: crypto.randomUUID(),
    issuedAt: new Date(clock()).toISOString(),
    connectionFingerprint: fingerprint,
    type: engine as DatabaseType,
    path: [...address.path],
    kind: address.kind,
    partId: address.partId,
    strategy: answer.strategy,
    unit: answer.unit,
    session: answer.session,
    revision: answer.revision,
    consequences: answer.consequences,
  };
}

/** The outcome an apply answered, with `duration`, the milliseconds Studio measured for it. */
export function packageOutcome(answer: EditApplyAnswer, duration: number): ObjectEditOutcome {
  return { ...answer, duration };
}

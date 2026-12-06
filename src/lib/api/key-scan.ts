import { isKeyScanCursor, type KeyScanAnswer, type KeyScanRequest } from "@libredb/provider-sdk/calls";
import type { KeyScanShape } from "@libredb/provider-sdk/manifest";
import { callContext, EXECUTE_SLACK_MS, executeDeadlineFor } from "@/lib/api/editor-query";
import type { SessionTarget } from "@/lib/api/session-target";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { waitedSeconds } from "@/lib/db/errors";
import { logger } from "@/lib/logger";
import { type CallerView, refusalError, stopError } from "@/lib/provider-host/access";
import type { KeyScanRecord, ObjectsSession } from "@/lib/provider-host/core/objects";
import { hostCore } from "@/lib/provider-host/instance";

/*
 * THE KEY SCAN ON THE PROVIDER HOST CORE (docs/providers/CONTRACT.md, clauses C-117, C-111 and C-112).
 *
 * `keyScanPage` is the caller facade of a provider package's key scan: the key scan route (`POST /api/db/keys/scan`)
 * reads one page of a package engine's walk through it, on the source target of the record's editor session
 * (`editorSourceTarget` in src/lib/api/editor-provider.ts). Each page is one host core key scan call on the session of
 * the target its caller hands it, so the facade builds no session and reads nothing of who serves the engine. Each read
 * carries the target's environment and socket egress service, is counted on the target from its start until it ended
 * (`started`, `ended`), and reads the core the process's composition root installed when it starts, so a read made
 * before the install fails by name as `HostCoreBootOrderError` and sends the session no call. It builds a fresh request for each read from the
 * caller's, so the core freezes nothing a caller holds, with a `level` and a `database` exactly where the caller's
 * request has one.
 *
 * Deadline. Each read waits until its own deadline, taken at its start from `clock`, the target's statement timeout plus
 * `EXECUTE_SLACK_MS` (`executeDeadlineFor`), and until the caller's signal.
 *
 * Answer. A read answers the page the host core checked once with `checkKeyScanAnswer` against the request and the
 * engine's key scan shape, by reference, so the facade checks nothing of its own; its sentences are the route's to
 * read under the record's words grant (`scrubKeyScanPage` in src/lib/db/operations/provider-text.ts).
 *
 * Errors. A read the caller left is answered as `QueryCancelledError`, outcome unknown, or not-sent when refused before
 * the call; a read past its deadline as `StudioTimeoutRefusal` naming the key scan, the statement timeout and the
 * slack. A session that does not offer `objects.keyScan`, a session whose open's refinement withdrew it included, is
 * refused before any call as `FacetNotOfferedError` naming the call, outcome not-sent. A request the engine's shape does
 * not admit, which its caller refuses in its own words before it calls the facade (`keyScanCountRefusal` for the count,
 * `keyScanCursorRefusal` for the cursor, `keyScanLevelRefusal` for the level, `keyScanDatabaseRefusal` for the number
 * of a database, and a database sent to a shape that states none in the caller's own sentence),
 * is a `HostDefectError` of Studio's,
 * and a page the core refuses is a `HostDefectError` naming the rule `key-scan-answer-unreadable` and its pointer,
 * never a value of the page. A provider's error passes as the same object. A read's failure after its wait ended is
 * logged by route, and the failure's kind and code, never its text, which can carry a server's words.
 *
 * This module value-imports no provider factory module, so a caller hands it a target of any session.
 */

/**
 * The sentence refusing a key scan's `count` outside `[1, maxCount]`, the batch sizes the engine's key scan shape
 * declares, or undefined for a count within them: what the key scan route answers 400 and the published library's
 * session-backed provider (src/lib/provider-host/session-backed-provider.ts) throws, each before calling this facade.
 * A count above the bound is refused rather than clamped, as `KeyScanCapability.maxCount` states.
 */
export function keyScanCountRefusal(count: unknown, maxCount: number): string | undefined {
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) {
    return '"count" must be a positive integer';
  }
  if (count > maxCount) return `"count" must be at most ${maxCount}, which is the batch size this engine declares`;
  return undefined;
}

/**
 * The sentence refusing a key scan's `cursor` that is not in the spelling `shape`, the engine's declared key scan shape,
 * states (`isKeyScanCursor`), or undefined for one it admits: what the key scan route answers 400 for a provider
 * package's walk and the published library's session-backed provider throws, each before calling this facade, so a
 * caller's cursor the session would refuse is the caller's mistake in its own words and never a defect of Studio's.
 * The sentences are the ones the route answers a legacy walk's cursor of the same spelling in.
 */
export function keyScanCursorRefusal(shape: KeyScanShape, cursor: unknown): string | undefined {
  if (isKeyScanCursor(shape, cursor)) return undefined;
  return shape.cursor === "decimal"
    ? '"cursor" must be a decimal cursor the previous page answered with'
    : '"cursor" must be the cursor the previous page answered with';
}

/**
 * The sentence refusing a key scan's `level`, or undefined for an absent level or a `true` one asked of a walk that
 * `stated` levels: a level other than the literal `true`, or one asked of a walk that states none, named by `type`, the
 * engine's id. What the key scan route answers 400 for every walk, a legacy declaration's `levels` or a package shape's
 * read as `stated`, and the published library's session-backed provider throws, each before calling this facade.
 * Absent means a walk of keys, the walk every engine answers. Only the literal `true` asks for a level: `false`,
 * `"true"`, `1` and `null` are values a caller can send, and reading any of them as a choice would forward a question
 * the caller did not spell.
 */
export function keyScanLevelRefusal(type: string, stated: boolean, level: unknown): string | undefined {
  if (level === undefined) return undefined;
  if (level !== true) return '"level" must be true, or absent for a walk of keys only';
  if (!stated) return `${type} declares no folder listing: its walk pages keys only, so "level" has nothing to ask for`;
  return undefined;
}

/**
 * The sentence refusing a key scan's `database` that is no number of a database, anything but a non-negative safe
 * integer, or undefined for an absent one or a number: what the published library's session-backed provider throws for a
 * provider package whose key scan shape states `database: "numbered"`, before calling this facade, in the sentence the
 * key scan route answers the same value with (`optionalDatabase` in src/lib/api/object-route.ts). Whether the shape
 * takes a database at all is its caller's to answer, before this.
 */
export function keyScanDatabaseRefusal(database: unknown): string | undefined {
  if (database === undefined) return undefined;
  if (typeof database !== "number" || !Number.isSafeInteger(database) || database < 0) {
    return '"database" must be a non-negative integer';
  }
  return undefined;
}

/** The late port of a key scan: a failure after the caller stopped waiting, logged under `route` by its kind and code. */
function keyScanLate(route: string): (failure: unknown) => void {
  return (failure) => {
    logger.warn("A key scan Studio stopped waiting for failed afterwards", {
      route,
      kind: errorKind(failure),
      code: errorCode(failure),
    });
  };
}

/**
 * One page of the walk `request` asks `target`'s session for: a host core key scan call on it under its own deadline,
 * taken from `clock` at its start and the target's timeout, the target's environment, its socket egress service and
 * `caller`, counted on the target, its failure after the caller left logged under `route`.
 */
export async function keyScanPage(
  target: SessionTarget<ObjectsSession>,
  request: KeyScanRequest,
  caller: AbortSignal,
  route: string,
  clock: () => number = Date.now,
): Promise<KeyScanAnswer> {
  const view: CallerView = {
    caller,
    deadlineSentence: `The key scan did not answer within the statement timeout of ${waitedSeconds(target.timeout())} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`,
  };
  const core = hostCore();
  const ctx = callContext(executeDeadlineFor(target.timeout(), clock()), caller, target.env, target.socketEgress);
  const fresh: KeyScanRequest = {
    cursor: request.cursor,
    ...(request.pattern === undefined ? {} : { pattern: request.pattern }),
    count: request.count,
    ...(request.level === undefined ? {} : { level: request.level }),
    ...(request.database === undefined ? {} : { database: request.database }),
  };
  target.started();
  let record: KeyScanRecord | undefined;
  try {
    record = await core.keyScanCall(target.session, fresh, ctx, { late: keyScanLate(route) });
  } finally {
    target.ended(record);
  }
  if (record.kind === "refused") throw refusalError(record, view);
  if (record.kind === "stopped") throw stopError(record.reason, view);
  return record.answer;
}

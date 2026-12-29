import {
  CONTENT_CHUNK_MAX_BYTES,
  type ContentAnswerOf,
  type ContentReadAnswer,
  type ContentRequest,
  type ContentStatAnswer,
  type ContentStated,
} from "@libredb/provider-sdk/calls";
import { withCallContext, EXECUTE_SLACK_MS, executeDeadlineFor } from "@/lib/api/editor-query";
import { catalogAddress, type SessionTarget, type SourceTarget } from "@/lib/api/session-target";
import { errorCode, errorKind } from "@/lib/db/error-record";
import { waitedSeconds } from "@/lib/db/errors";
import { logger } from "@/lib/logger";
import { type CallerView, refusalError, stopError } from "@/lib/provider-host/access";
import type { ContentRecord, ObjectsSession } from "@/lib/provider-host/core/objects";
import { hostCore } from "@/lib/provider-host/instance";

/*
 * AN OBJECT'S CONTENT ON THE PROVIDER HOST CORE.
 *
 * `objectContent` is the caller facade of one object's stored bytes: the content route (`POST /api/db/objects/content`)
 * reads what they are (`stat`) and one range of them (`read`) through it. Each is one host core content call on the
 * session of the target its caller hands it, any session offering `objects.content`, so the facade builds no session
 * and reads nothing of who serves the engine. Each call carries the target's environment, is counted on the target from
 * its start until it ended, and reads the core the process's composition root installed when it starts, so a call made
 * before the install fails by name as `HostCoreBootOrderError`. It builds a fresh request for each call, with a copy of
 * the caller's path, so the core freezes nothing a caller holds.
 *
 * `hold` counts a whole download on the target as well: between two ranges no call runs, and the time the browser takes
 * over one range is not idleness, so without the count the idle sweep could close the session under the file it is
 * handing over.
 *
 * Deadline. Each call waits until its own deadline, taken at its start from `clock`, the target's statement timeout plus
 * `EXECUTE_SLACK_MS` (`executeDeadlineFor`), and until the caller's signal, so a file is bounded by the time one range
 * takes and never by the time the whole of it does.
 *
 * Answer. A call answers the copy the host core's check built (`checkContentAnswer`), a range of exactly the bytes its
 * request makes it, so the facade checks nothing of its own; a stat's `unavailable` is the route's to read under the
 * record's words grant.
 *
 * Errors are the source read's (./object-source): `QueryCancelledError` for a call the caller left, `StudioTimeoutRefusal`
 * naming the content read for one past its deadline, `StudioObjectModelRefusal`, not-sent, for a kind the session's model
 * states no content for, a version of a kind it states none of, or a path deeper than it admits, `FacetNotOfferedError`,
 * not-sent, for a session that does not offer `objects.content`, and `HostDefectError` naming the rule
 * `content-answer-unreadable` and its pointer for an answer that is not its request's. A provider's error passes as the
 * same object. A call's failure after its wait ended is logged by route, the request's object kind, and the failure's
 * kind and code, never its text.
 *
 * A server-level connection's target routes each path to the session of the catalog it names first, as the source read
 * does (`SourceTarget.catalogs`), resolved once, so every range of one file runs on one session.
 */

/** The stored bytes of one object, read through its session. */
export interface ObjectContent {
  /** What the bytes are now, or those of the older version `version` names, for as long as `caller` waits. */
  stat(version: string | undefined, caller: AbortSignal): Promise<ContentStatAnswer>;
  /**
   * The range of `stated`, what a `stat` of this object answered, that starts at `offset`: at most
   * `CONTENT_CHUNK_MAX_BYTES`, cut only by the end of the object.
   */
  read(stated: ContentStated, offset: number, caller: AbortSignal): Promise<ContentReadAnswer>;
  /** Counts a download on the session until the function it answers is called. */
  hold(): () => void;
}

/** Logs, under `route` and the object kind, a content call that failed after its caller stopped waiting for it. */
function contentLate(route: string, objectKind: string): (failure: unknown) => void {
  return (failure) => {
    logger.warn("A content read Studio stopped waiting for failed afterwards", {
      route,
      objectKind,
      kind: errorKind(failure),
      code: errorCode(failure),
    });
  };
}

/**
 * The content of the object `path` names, of kind `kind`, on `target`'s session, or on the session of the catalog the
 * path names first where the target routes catalogs; each call's deadline is taken from `clock` at its start.
 */
export async function objectContent(
  target: SourceTarget,
  path: readonly string[],
  kind: string,
  route: string,
  clock: () => number = Date.now,
): Promise<ObjectContent> {
  const { catalogs } = target;
  if (catalogs === undefined) return targetContent(target, path, kind, route, clock);
  const { catalog, within } = catalogAddress(path);
  return targetContent(await catalogs.open(catalog), within, kind, route, clock);
}

/** The content of one object on `target`'s session alone, as `objectContent` reads a target that routes no catalog. */
function targetContent(
  target: SessionTarget<ObjectsSession>,
  path: readonly string[],
  kind: string,
  route: string,
  clock: () => number,
): ObjectContent {
  const call = async <R extends ContentRequest>(
    request: R,
    caller: AbortSignal,
  ): Promise<ContentAnswerOf<R["action"]>> => {
    const view: CallerView = {
      caller,
      deadlineSentence: `The content read did not answer within the statement timeout of ${waitedSeconds(target.timeout())} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`,
    };
    const core = hostCore();
    const deadline = executeDeadlineFor(target.timeout(), clock());
    target.started();
    let record: ContentRecord<ContentAnswerOf<R["action"]>> | undefined;
    try {
      record = await withCallContext(deadline, caller, target, (ctx) =>
        core.contentCall(target.session, request, ctx, { late: contentLate(route, kind) }),
      );
    } finally {
      target.ended(record);
    }
    if (record.kind === "refused") throw refusalError(record, view);
    if (record.kind === "stopped") throw stopError(record.reason, view);
    return record.answer;
  };
  return {
    stat: (version, caller) =>
      call({ action: "stat", path: [...path], kind, ...(version === undefined ? {} : { version }) }, caller),
    read: ({ revision, size }, offset, caller) =>
      call({ action: "read", path: [...path], kind, revision, size, offset, length: CONTENT_CHUNK_MAX_BYTES }, caller),
    hold: () => {
      target.started();
      return () => target.ended(undefined);
    },
  };
}

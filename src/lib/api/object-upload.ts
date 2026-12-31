import type {
  UploadAnswerOf,
  UploadBeginRequest,
  UploadFinishRequest,
  UploadPartRequest,
  UploadRequest,
  UploadWholeRequest,
} from "@libredb/provider-sdk/calls";
import { withCallContext, EXECUTE_SLACK_MS, executeDeadlineFor } from "@/lib/api/editor-query";
import { catalogAddress, type SessionTarget, type SourceTarget } from "@/lib/api/session-target";
import { errorCode, errorKind, errorOutcome } from "@/lib/db/error-record";
import { StudioTimeoutRefusal, waitedSeconds } from "@/lib/db/errors";
import { logger } from "@/lib/logger";
import { type CallerView, HostDefectError, refusalError, stopError } from "@/lib/provider-host/access";
import type { ObjectsSession, UploadRecord } from "@/lib/provider-host/core/objects";
import { hostCore } from "@/lib/provider-host/instance";

/*
 * A FILE PUT UNDER AN OBJECT'S NAME, ON THE PROVIDER HOST CORE.
 *
 * `objectUpload` is the caller facade of one object's upload: the upload route (`POST /api/db/objects/upload`) looks at
 * what the name holds, puts a whole file, and begins, fills, finishes and gives up an upload in parts through it. Each is
 * one host core upload call on the session of the target its caller hands it, any session offering `objects.upload`, so
 * the facade builds no session and reads nothing of who serves the engine. Each call carries the target's environment,
 * is counted on the target from its start until it ended, and reads the core the process's composition root installed
 * when it starts. It builds a fresh request for each call, with copies of the caller's path, expectation and receipts, so
 * the core freezes nothing a caller holds; the bytes are the caller's own and are handed over as they are.
 *
 * Nothing is kept between two calls: what a package must know again of an upload in parts is the text its begin answered,
 * so the calls of one upload may run on different sessions, and on different processes.
 *
 * Deadline. Each call waits until its own deadline, taken at its start from `clock`, the target's statement timeout plus
 * `EXECUTE_SLACK_MS` (`executeDeadlineFor`), so a file is bounded by the time one part takes and never by the time the
 * whole of it does. A look and a part also wait until the caller's signal: neither changes the object. A whole, a begin,
 * a finish and an abort wait under their deadline only, as the edit apply does (./object-edit-session): a browser that
 * leaves while a write is in flight must not turn it into one whose outcome Studio stopped reading.
 *
 * Errors are the content read's (./object-content): `QueryCancelledError` for a call the caller left,
 * `StudioTimeoutRefusal` naming the upload for one past its deadline, `StudioObjectModelRefusal`, not-sent, for a kind the
 * session's model states takes no file, `FacetNotOfferedError`, not-sent, for a session that does not offer
 * `objects.upload`, and `HostDefectError` naming the rule and its pointer for an answer that is not its request's. A
 * provider's error passes as the same object; the contract lets a whole and a finish raise one only where the write was
 * not carried out. `uploadOutcomeUnknown` says of an error whether the write may have been carried out all the same.
 */

/** One object's upload, sent through its session. */
export interface ObjectUpload {
  /** What a file put under the object's name would replace, or why the name takes none, for as long as `caller` waits. */
  look(caller: AbortSignal): Promise<UploadAnswerOf<"look">>;
  /** Puts a whole file, of at most one part's bytes. */
  whole(file: Pick<UploadWholeRequest, "expected" | "mediaType" | "bytes">): Promise<UploadAnswerOf<"whole">>;
  /** Begins an upload in parts. */
  begin(file: Pick<UploadBeginRequest, "expected" | "mediaType" | "size">): Promise<UploadAnswerOf<"begin">>;
  /** Puts one part of an upload `begin` answered, for as long as `caller` waits. */
  part(
    part: Pick<UploadPartRequest, "upload" | "size" | "number" | "bytes">,
    caller: AbortSignal,
  ): Promise<UploadAnswerOf<"part">>;
  /** Makes the object from an upload's parts. */
  finish(
    upload: Pick<UploadFinishRequest, "upload" | "expected" | "size" | "receipts">,
  ): Promise<UploadAnswerOf<"finish">>;
  /** Gives an upload up, with every part the engine holds of it. */
  abort(upload: string): Promise<UploadAnswerOf<"abort">>;
}

/** The rules that refuse what a write answered: the write itself was made, or an upload was left open. */
const WRITE_ANSWER_RULES: ReadonlySet<string> = new Set([
  "upload-write-answer-unreadable",
  "upload-begin-answer-unreadable",
]);

/**
 * Whether `error`, what a whole, a begin or a finish of an upload failed with, leaves open whether the write was carried
 * out: Studio stopped waiting for it after it was handed over, or could not read what it answered. Any other error says
 * that it was not: the package's own by the contract, and one of Studio's because nothing was sent.
 */
export function uploadOutcomeUnknown(error: unknown): boolean {
  if (error instanceof StudioTimeoutRefusal) return errorOutcome(error) !== "not-sent";
  return error instanceof HostDefectError && error.refusals.some(({ rule }) => WRITE_ANSWER_RULES.has(rule));
}

/** Logs, under `route`, the object kind and the action, an upload call that failed after Studio stopped waiting for it. */
function uploadLate(route: string, objectKind: string, action: UploadRequest["action"]): (failure: unknown) => void {
  return (failure) => {
    logger.warn("An upload call Studio stopped waiting for failed afterwards", {
      route,
      objectKind,
      action,
      kind: errorKind(failure),
      code: errorCode(failure),
    });
  };
}

/**
 * The upload of the object `path` names, of kind `kind`, on `target`'s session, or on the session of the catalog the
 * path names first where the target routes catalogs; each call's deadline is taken from `clock` at its start.
 */
export async function objectUpload(
  target: SourceTarget,
  path: readonly string[],
  kind: string,
  route: string,
  clock: () => number = Date.now,
): Promise<ObjectUpload> {
  const { catalogs } = target;
  if (catalogs === undefined) return targetUpload(target, path, kind, route, clock);
  const { catalog, within } = catalogAddress(path);
  return targetUpload(await catalogs.open(catalog), within, kind, route, clock);
}

/** The upload of one object on `target`'s session alone, as `objectUpload` sends it where the target routes no catalog. */
function targetUpload(
  target: SessionTarget<ObjectsSession>,
  path: readonly string[],
  kind: string,
  route: string,
  clock: () => number,
): ObjectUpload {
  // A signal no one aborts, for the calls whose wait ends at their deadline alone.
  const writing = new AbortController().signal;
  const call = async <R extends UploadRequest>(
    request: R,
    signal: AbortSignal,
  ): Promise<UploadAnswerOf<R["action"]>> => {
    const view: CallerView = {
      caller: signal,
      deadlineSentence: `The upload did not answer within the statement timeout of ${waitedSeconds(target.timeout())} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`,
    };
    const core = hostCore();
    const deadline = executeDeadlineFor(target.timeout(), clock());
    target.started();
    let record: UploadRecord<UploadAnswerOf<R["action"]>> | undefined;
    try {
      record = await withCallContext(deadline, signal, target, (ctx) =>
        core.uploadCall(target.session, request, ctx, { late: uploadLate(route, kind, request.action) }),
      );
    } finally {
      target.ended(record);
    }
    if (record.kind === "refused") throw refusalError(record, view);
    if (record.kind === "stopped") throw stopError(record.reason, view);
    return record.answer;
  };
  const address = () => ({ path: [...path], kind });
  return {
    look: (caller) => call({ action: "look", ...address() }, caller),
    whole: ({ expected, mediaType, bytes }) =>
      call({ action: "whole", ...address(), expected: { ...expected }, mediaType, bytes }, writing),
    begin: ({ expected, mediaType, size }) =>
      call({ action: "begin", ...address(), expected: { ...expected }, mediaType, size }, writing),
    part: ({ upload, size, number, bytes }, caller) =>
      call({ action: "part", ...address(), upload, size, number, bytes }, caller),
    finish: ({ upload, expected, size, receipts }) =>
      call(
        { action: "finish", ...address(), upload, expected: { ...expected }, size, receipts: [...receipts] },
        writing,
      ),
    abort: (upload) => call({ action: "abort", ...address(), upload }, writing),
  };
}

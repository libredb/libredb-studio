import type { ExecuteRequest } from "@libredb/provider-sdk/calls";
import { callContext, executeDeadlineFor, executeViewsFor, hostPorts } from "@/lib/api/editor-query";
import { type ConsoleTarget, markedCall, type TargetReadForm } from "@/lib/api/session-target";
import type { ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { refusalError, stopError } from "@/lib/provider-host/access";
import type { PageRecord } from "@/lib/provider-host/core/console";
import { hostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";

/*
 * THE DATA PROFILE'S READS ON THE PROVIDER HOST CORE (docs/providers/CONTRACT.md, clause C-86).
 *
 * `openProfileReads` is the caller facade of `POST /api/db/profile` (src/app/api/db/profile/route.ts): every read the
 * route sends is one host core execute (clause C-48) on the editor's console target the route opened, so the route
 * calls no provider statement member and forks on no form. A read the route composes, the row count, a column's
 * measures and its null count, MongoDB's sample aggregate and its count, runs as the target's composed read
 * (`ConsoleTarget.composedRead`), so it reaches the engine exactly as written, with every row as its page: a legacy
 * provider's on the legacy bridge's composed statement session (clause C-50), a provider package's as the composed
 * statement form of its session, which Studio never pages. The SQL sample runs as the target's sample read
 * (`ConsoleTarget.sampleRead`), asking a page of the given rows: a legacy provider writes its own bound, one row past
 * the page (`probePastPage`), and a provider package's session is sent the bound Studio wrote where its record states
 * paging and the page otherwise, one row past it either way; at most the page's rows are answered.
 *
 * The process's host core is read and the views built when the reads are opened, synchronously, so a profile run before
 * the install throws `HostCoreBootOrderError` before any read and outside every measure's refusal (clause C-52). Each
 * read builds its request and its context fresh when it starts: its own deadline, the target's statement timeout plus
 * the host's slack from that read's start read off `now` (`executeDeadlineFor`), a signal that aborts at it or when the
 * request leaves, and the target's environment and socket egress service. Each read is counted on the target's entry
 * while it runs (`markedCall`), until the call a stop answered has settled; a legacy provider's target counts nothing.
 * The host pumps the first result within its 32 MiB page (clause C-53): a row larger than one page is refused
 * `StudioByteBudgetRefusal` with the page's sentence, a provider package's page the host cut by bytes is refused in the
 * profile's sentence, never answered short, and an answer over 1 MiB waits for the core's large-page slot within the
 * read's deadline. A page record is released in a `finally` (clause C-51).
 *
 * A read that answers no page answers the accessor's class (src/lib/provider-host/access.ts): `QueryCancelledError`
 * when the request left, `StudioTimeoutRefusal` with the editor statement's sentence when its deadline ended it, each
 * not-sent when refused at its start, outcome unknown otherwise. No read sends a run id, so no cancel is sent, and a
 * read's failure after the stop is logged under the route by kind and code, never its text (`hostPorts`). Every failure
 * of a read is thrown as the request's answer of it (`ProfileRequest.answer`), the route's one answer of the engine's
 * failures, which answers a legacy record's failure and Studio's own as themselves.
 */

/** The reads of one profile, each one host core execute under a deadline of its own and the request's signal. */
export interface ProfileReads {
  /** Runs `statement` exactly as written and answers its whole result: a legacy provider's by reference. */
  composed(statement: string): Promise<QueryResult>;
  /** Runs `statement` asking a page of `rows` and answers at most that many of its rows. */
  sample(statement: string, rows: number): Promise<readonly Record<string, unknown>[]>;
}

/** What the reads of one profile read of their request. */
export interface ProfileRequest {
  /** The request's signal: a read stops when it aborts. */
  readonly caller: AbortSignal;
  /** The route a read's late failures and a provider package's failures are logged under. */
  readonly route: string;
  /** Core's scrub of the request's connection. */
  readonly scrub: ProviderTextScrub;
  /** The request's answer of a read's failure, which each read throws in its place. */
  readonly answer: (error: unknown) => unknown;
}

/**
 * Opens the reads of one profile on `target`, the editor's console target of the request's connection, for `request`.
 * `now` is the clock each read's deadline is read from when the read starts.
 *
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before any read.
 */
export function openProfileReads(
  target: ConsoleTarget,
  request: ProfileRequest,
  now: () => number = Date.now,
): ProfileReads {
  const core = hostCore();
  const { caller, route, scrub } = request;
  const views = executeViewsFor(target.timeout(), caller);
  const read = async <Answer>(
    form: TargetReadForm,
    answered: (result: QueryResult, record: PageRecord) => Answer,
  ): Promise<Answer> => {
    const sent: ExecuteRequest = { statement: form.statement, page: form.page };
    const context = callContext(executeDeadlineFor(target.timeout(), now()), caller, target.env, target.socketEgress);
    let record: Awaited<ReturnType<typeof core.executeCall>>;
    try {
      record = await markedCall(target, () =>
        core.executeCall(form.session, sent, context, form.pumpLimits, hostPorts(route)),
      );
    } catch (error) {
      throw request.answer(error);
    }
    if (record.kind === "refused") throw request.answer(refusalError(record, views.view));
    if (record.kind === "stopped") throw request.answer(stopError(record.reason, views.stopView(record)));
    try {
      return answered(form.answered(record), record);
    } catch (error) {
      throw request.answer(error);
    } finally {
      record.release();
    }
  };
  return {
    composed: (statement) => read(target.composedRead({ statement, scrub, route }), (result) => result),
    sample: (statement, rows) =>
      read(target.sampleRead({ statement, scrub, route }, rows), (result, record) =>
        result.rows.slice(0, Math.min(rows, record.page.rows.length)),
      ),
  };
}

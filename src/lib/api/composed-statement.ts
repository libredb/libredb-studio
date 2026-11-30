import {
  type CallContext,
  COMPOSED_STATEMENT_MAX_BYTES,
  type Column,
  deadlineSignal,
  type ExecuteAnswer,
  type ExecuteRequest,
  type PumpLimits,
} from "@libredb/provider-sdk/calls";
import { contextOn, hostPorts } from "@/lib/api/editor-query";
import { packageStatementFailure } from "@/lib/api/package-errors";
import { type BudgetGrant, budgetGrantEnd } from "@/lib/api/provider-monitoring";
import {
  type ComposedStatementsTarget,
  markedCall,
  providerComposedRead,
  readOnlyPageResult,
} from "@/lib/api/session-target";
import { markNotSent, QueryError } from "@/lib/db/errors";
import type { DatabaseProvider } from "@/lib/db/types";
import type { RefusedRecord, StoppedRecord } from "@/lib/provider-host/core/console";
import type { HostCore } from "@/lib/provider-host/core/host-core";
import { hostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";

/*
 * A STATEMENT STUDIO COMPOSED, ON THE PROVIDER HOST CORE (docs/providers/CONTRACT.md, clause C-80).
 *
 * `runComposedStatement` is the caller facade of a statement Studio composed and its statement guard admitted, which
 * must reach the provider exactly as composed: plan mode's statistics read under the operations profile
 * (`readStatisticsForGrounding` in src/lib/agent/tools.ts), SQL Server's estimates and libSQL's availability probe and
 * estimates. The operations profile opens no read-only statement path, and the console session's prepare would append
 * a page bound to the statement on both dialects, so it runs on the legacy bridge's composed statement session
 * (`bridgedComposedStatements`, clause C-50), whose execute sends the provider's plain `query` the statement alone,
 * built as the provider's composed read (`providerComposedRead` in src/lib/api/session-target.ts).
 * `composedStatementOn` is this facade's opener of that session, which builds its context and reads its end of a call
 * that answered no page. The data profile's reads (`openProfileReads`, src/lib/api/profile-reads.ts, clause C-86) run
 * on the editor's console target instead, whose composed read a legacy provider's target builds over the same session
 * (`ConsoleTarget.composedRead`).
 *
 * The process's host core is read and the session built when this is called, synchronously, so a call made before the
 * install throws `HostCoreBootOrderError` before any promise and is never taken for a provider's failure. The call is
 * one host core execute: a fresh request of the statement and every row as its page, and a fresh context of the grant's
 * deadline, a signal that aborts at it alone, and the empty environment. The host pumps the first result within its
 * 32 MiB page (clause C-53), so a row larger than one page is refused as `StudioByteBudgetRefusal` with the page's
 * sentence, outcome unknown, and an answer over 1 MiB waits for the core's large-page slot within the deadline.
 *
 * The answer is the provider's result by reference, the page record released in a `finally`; the caller holds its rows
 * to the run's budget. A stop at whatever wait of the run, and a start refused at the deadline, is the grant's own time
 * refusal (`budgetGrantEnd`), a stopped call's settlement handed to the grant's hold first, so the run counts the call
 * until it settles; the session offers no cancel, so a stopped statement runs on, and its later failure is logged
 * under the grant's route by kind and code, never its text (`hostPorts`). A provider's error passes as the same object.
 *
 * A provider package's session has no legacy composed read: a statement Studio composed reaches it through the console
 * target's statement form marked `composed` (`ConsoleTarget.statement` of `entryConsoleTarget` in
 * src/lib/api/session-target.ts), which sends it exactly as composed, every row within the page's 32 MiB as its page,
 * and refuses a non-zero offset before anything is sent; its body is the editor's, so a page the host cut by bytes is
 * answered short. The query route's plan statement is its first user, and the data profile's composed read its second:
 * a package's console target builds that read over the same form (`ConsoleTarget.composedRead` of
 * `entryConsoleTarget`), reading its session and limits and answering its own result, which refuses a page the host cut
 * by bytes rather than answer a shorter aggregate. A facade that composes a statement for a package's session reads
 * that form's session and limits and answers its own result.
 *
 * `runComposedSessionStatement` is that facade for the agent's composed statements on a provider package's engine
 * (clause M-69): plan mode's and agent mode's statistics availability probe and statistics read
 * (`readStatisticsForGrounding`), sent on the console target of the engine's read-only metadata session, opened under
 * the read-only policy that does not send the model's statements (`ComposedStatementsTarget`, clause C-66), as the
 * legacy operations profile's session sends a bundled engine's. A statement longer than `COMPOSED_STATEMENT_MAX_BYTES`
 * UTF-8 bytes, the bound a composer's answer is held to, is refused as a not-sent `QueryError` before anything is
 * read. The call is one host core execute of the form's request, the statement and every row as its page, with no
 * `readOnly` member, counted on the session's cache entry (`markedCall`), on a context of the grant's deadline, a signal
 * that aborts at it alone, and the session's declared environment and socket egress. A stop or a refused start is the
 * grant's own time refusal (`budgetGrantEnd`), a refused start answered by the record as a statement failure; a failure
 * the package raised is a statement failure in the words its record grants (`packageStatementFailure`), logged once
 * under the grant's route. The page is read into a result (`readOnlyPageResult`), and a page the host cut by bytes is
 * refused as `StudioByteBudgetRefusal`, none of its rows answered, as a read-only statement's is; the caller holds its
 * rows to the run's budget.
 */

/** One composed statement for the host core, and the grant it runs under. */
export interface ComposedStatementCall extends BudgetGrant {
  /** The statement exactly as Studio composed it and its statement guard admitted it. */
  readonly statement: string;
}

/**
 * Runs `call.statement` on `provider`'s plain query path through the host core, exactly as composed, within
 * `call`'s grant.
 *
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before any call.
 * @returns A promise of the provider's result by reference; it rejects with the grant's time refusal when the deadline
 * ended the call, with `StudioByteBudgetRefusal` for a row larger than one page, and with the provider's error as the
 * same object.
 */
export function runComposedStatement(provider: DatabaseProvider, call: ComposedStatementCall): Promise<QueryResult> {
  return composedStatementOn(hostCore(), provider, {
    statement: call.statement,
    context: contextOn(call.deadline, deadlineSignal(call.deadline)),
    route: call.route,
    end: (record) => budgetGrantEnd(record, call),
  });
}

/** One composed statement on a host core: its context, the route its late failures are logged under, and its end. */
export interface ComposedStatementOn {
  /** The statement exactly as Studio composed it. */
  readonly statement: string;
  /** The call's context, built by its facade. */
  readonly context: CallContext;
  /** The route a failure after the stop is logged under, by kind and code. */
  readonly route: string;
  /** The error a call that answered no page throws, in its facade's own reading. */
  readonly end: (record: RefusedRecord | StoppedRecord) => Error;
}

/**
 * Runs `call.statement` on `provider`'s plain query path through `core`, exactly as composed: `runComposedStatement`'s
 * opener of the composed statement session (`providerComposedRead`). The session is built when this is called,
 * synchronously; the call is one host core execute of a fresh request of the statement and every row as its page, on
 * `call.context`.
 *
 * @returns A promise of the provider's result by reference, the page record released in a `finally`; it rejects with
 * `call.end(record)` for a call that answered no page, and with the provider's error as the same object.
 */
function composedStatementOn(
  core: HostCore,
  provider: DatabaseProvider,
  call: ComposedStatementOn,
): Promise<QueryResult> {
  const form = providerComposedRead(provider);
  const request: ExecuteRequest = { statement: call.statement, page: { unlimited: true } };
  return core
    .executeCall(form.session, request, call.context, form.pumpLimits, hostPorts(call.route))
    .then((record) => {
      if (record.kind !== "page") throw call.end(record);
      try {
        return form.answered();
      } finally {
        record.release();
      }
    });
}

/** Studio's sentence for a composed statement past the bound a composer's answer is held to. */
const OVER_BOUND_SENTENCE = `A statement Studio composed is longer than the ${COMPOSED_STATEMENT_MAX_BYTES} bytes a composed statement may be, so Studio sent nothing.`;

/**
 * Runs `call.statement` on `target`, a provider package's read-only metadata session, through the host core, exactly as
 * composed, within `call`'s grant; see the module's last paragraph.
 *
 * @throws {QueryError} Not-sent, for a statement past `COMPOSED_STATEMENT_MAX_BYTES` UTF-8 bytes, before anything is read.
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before any call.
 * @returns A promise of the page's result; it rejects with the grant's time refusal when the deadline ended the call,
 * with `StudioByteBudgetRefusal` for a page the host cut by bytes, and with a package's failure as a statement failure.
 */
export async function runComposedSessionStatement(
  target: ComposedStatementsTarget,
  call: ComposedStatementCall,
): Promise<QueryResult> {
  if (Buffer.byteLength(call.statement, "utf8") > COMPOSED_STATEMENT_MAX_BYTES) {
    const refused = new QueryError(OVER_BOUND_SENTENCE);
    markNotSent(refused);
    throw refused;
  }
  const core = hostCore();
  const { console: consoleTarget, engine, scrub } = target;
  const form = consoleTarget.statement({
    statement: call.statement,
    options: {},
    composed: true,
    scrub,
    route: call.route,
  });
  // The first result's columns, kept from the answer the pump reads, since a page record carries none.
  let columns: readonly Column[] = [];
  const pumpLimits = (answer: ExecuteAnswer): PumpLimits => {
    columns = answer.results[0]?.columns ?? [];
    return form.pumpLimits(answer);
  };
  const request: ExecuteRequest = { statement: form.statement, page: form.page };
  const answered = (error: unknown) => packageStatementFailure(engine, error, scrub, call.route);
  let record: Awaited<ReturnType<HostCore["executeCall"]>>;
  try {
    record = await markedCall(consoleTarget, () =>
      core.executeCall(
        form.session,
        request,
        contextOn(call.deadline, deadlineSignal(call.deadline), consoleTarget.env, consoleTarget.socketEgress),
        pumpLimits,
        hostPorts(call.route),
      ),
    );
  } catch (error) {
    throw answered(error);
  }
  if (record.kind === "stopped") throw budgetGrantEnd(record, call);
  if (record.kind === "refused") throw answered(budgetGrantEnd(record, call));
  try {
    return readOnlyPageResult(record, columns);
  } finally {
    record.release();
  }
}

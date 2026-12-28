import { type Column, type ExecuteAnswer, type ExecuteRequest, type PumpLimits } from "@libredb/provider-sdk/calls";
import { hostPorts, withCallContext } from "@/lib/api/editor-query";
import { packageStatementFailure } from "@/lib/api/package-errors";
import { VALUE_ROWS } from "@/lib/api/page-rows";
import { type BudgetGrant, budgetGrantEnd } from "@/lib/api/provider-monitoring";
import { type ComposedStatementsTarget, markedCall, readOnlyPageResult } from "@/lib/api/session-target";
import type { HostCore } from "@/lib/provider-host/core/host-core";
import { hostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";

/*
 * A STATEMENT STUDIO COMPOSED, ON THE PROVIDER HOST CORE.
 *
 * A statement Studio composed reaches a provider package's session through the console target's statement form marked `composed` (`ConsoleTarget.statement` of `entryConsoleTarget` in
 * src/lib/api/session-target.ts), which sends it exactly as composed, every row within the page's 32 MiB as its page,
 * and refuses a non-zero offset before anything is sent; its body is the editor's, so a page the host cut by bytes is
 * answered short. The query route's plan statement is its first user, and the data profile's composed read its second:
 * a package's console target builds that read over the same form (`ConsoleTarget.composedRead` of
 * `entryConsoleTarget`), reading its session and limits and answering its own result, which refuses a page the host cut
 * by bytes rather than answer a shorter aggregate. A facade that composes a statement for a package's session reads
 * that form's session and limits and answers its own result.
 *
 * `runComposedSessionStatement` is that facade for the agent's composed statements on a provider package's engine:
 * plan mode's and agent mode's statistics availability probe and statistics read
 * (`readStatisticsForGrounding`), sent on the console target of the engine's read-only metadata session, opened under
 * the read-only policy that does not send the model's statements (`ComposedStatementsTarget`). Each statement it is
 * handed is already bounded where it was made: a composer's answer within `COMPOSED_STATEMENT_MAX_BYTES` UTF-8 bytes
 * by the SDK's answer check (`callPackageFunction` in src/lib/provider-host/package-functions.ts), and the declared
 * availability probe within the 2000 characters the manifest schema admits, so no bound is checked a second time here.
 * The call is one host core execute of the form's request, the statement and every row as its page, with no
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
 * Runs `call.statement` on `target`, a provider package's read-only metadata session, through the host core, exactly as
 * composed, within `call`'s grant; see the module's docblock.
 *
 * @throws {HostCoreBootOrderError} Synchronously, before the host core is installed, before any call.
 * @returns A promise of the page's result; it rejects with the grant's time refusal when the deadline ended the call,
 * with `StudioByteBudgetRefusal` for a page the host cut by bytes, and with a package's failure as a statement failure.
 */
export async function runComposedSessionStatement(
  target: ComposedStatementsTarget,
  call: ComposedStatementCall,
): Promise<QueryResult> {
  const core = hostCore();
  const { console: consoleTarget, engine, scrub } = target;
  const form = consoleTarget.statement({
    statement: call.statement,
    options: {},
    rows: VALUE_ROWS,
    composed: true,
    scrub,
    route: call.route,
  });
  // The first result's columns, kept from the answer the pump reads: a page record carries only those its rows brought.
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
      withCallContext(call.deadline, undefined, consoleTarget, (ctx) =>
        core.executeCall(form.session, request, ctx, pumpLimits, hostPorts(call.route)),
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

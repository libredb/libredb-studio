import { type AgentReadingRequest, type DeclaredAgentReadingAnswer, deadlineSignal } from "@libredb/provider-sdk/calls";
import type { AgentCuratedReading } from "@libredb/provider-sdk/manifest";
import { contextOn, hostPorts } from "@/lib/api/editor-query";
import { isPackageFailure, packageStatementFailure } from "@/lib/api/package-errors";
import { packageRows } from "@/lib/api/package-rows";
import { packageColumnChannels } from "@/lib/api/package-result-columns";
import { type AgentReadingTarget, markedCall } from "@/lib/api/session-target";
import { StudioTimeBudgetRefusal } from "@/lib/db/errors";
import { holdReadOnlyRows } from "@/lib/db/operations/read-only-statement";
import { assertReadOnlyBudget, TIME_BUDGET_PREFIX } from "@/lib/db/read-only-budget";
import { assertStatementsReviewed } from "@/lib/db/statement-review";
import type { ReadOnlyStatementBudget } from "@/lib/db/types";
import { type BudgetView, budgetRefusalError, budgetStopError } from "@/lib/provider-host/access";
import type { AgentReadingRecord } from "@/lib/provider-host/core/curated-reading";
import { hostCore } from "@/lib/provider-host/instance";
import { packageReadAllowance } from "@/lib/provider-host/package-read-allowance";
import type { QueryResult } from "@/lib/types";

/*
 * A PROVIDER PACKAGE'S CURATED READING ON THE PROVIDER HOST CORE.
 *
 * `runAgentReading` is the caller facade of one curated reading, a reading a provider package's engine's statement
 * language states (`statementLanguageData.agent.readings`) and its package answers with `agent.reading`, taken with an
 * input the model wrote. It runs on an agent reading target (`AgentReadingTarget` in ./session-target), the engine's
 * read-only statement session the provider factory opened through its package under the read-only statement policy
 * (`readOnlyStatementSession` in ./editor-provider answers it beside the read-only execute's target of the same entry),
 * since the input reaches the engine. Its caller is the run loop's tool of a declared
 * curated reading (`declaredReadingTool` in src/lib/agent/languages/declared-execution.ts), inside the audited call.
 *
 * In this order: the engine is refused by name when Studio's review record does not list it
 * (`assertStatementsReviewed`), then a budget that is not whole positive numbers (`assertReadOnlyBudget`), so neither
 * reads the host core or reaches the package. Then the process's host core is read (`hostCore`), so a call made before
 * the install fails by name. The call is one host core agent reading call (`agentReadingCall` in
 * src/lib/provider-host/core/curated-reading.ts) on the target's session: a fresh request of the reading's id, the
 * caller's input, the reading's own row ceiling as its `maxRows` and the budget's bytes as its `maxBytes`; and a fresh
 * context whose deadline is the statement timeout from now and whose signal aborts at it or when the caller's does,
 * with the session's declared environment and its open's socket egress service, and, where the budget carries the run's
 * ledger, the host's service over it (`packageReadAllowance` in src/lib/provider-host/package-read-allowance.ts). It is
 * counted on the session's cache entry while it runs and until a stopped call settles (`markedCall`). The host core
 * refuses, before the package is called, a session that does not offer the reading, one not opened read-only to be sent
 * statements, a reading the engine's register row does not grant, and an input outside the reading's fields, so every
 * check of a model-written input runs before the package is reached.
 *
 * A stop the deadline ended is `StudioTimeBudgetRefusal` in the time sentence, outcome unknown, a caller that leaves
 * `QueryCancelledError`, each through the accessor's budget view, and the stopped call's settlement is handed to the
 * caller's `holdUntilSettled` before the refusal is thrown, as the read-only execute answers a stop. A refused record
 * is the accessor's answer (`budgetRefusalError`): a refusal of what Studio sent is `HostDefectError`, Studio's own
 * defect, since no agent caller hands an input the reading's schema refuses; a refusal of what the package answered is
 * the package's failure. A failure the package raised, or a refusal of what it answered, is a statement failure in the
 * words its record grants (`packageStatementFailure` in ./package-errors), logged once and handed to the caller's
 * `packageAnswered`; Studio's own failures pass as raised.
 *
 * Answered: `rows` becomes a result, the rows as records keyed by their column names, each cell in Studio's
 * row form (`packageRows` in ./package-rows), with the column types and vector shapes the package states
 * (`packageColumnChannels` in ./package-result-columns), the rows answered as its row count and the call's own time as
 * its execution time, held by `holdReadOnlyRows` to the budget's bytes in the caller's own refusal (`refuseBytes`),
 * since a reading past the bytes is answered in its own advice, and to no row bound, since the host core's check
 * already answered rows past the ceiling as `over-ceiling` before any was read. A declared refusal, with the row the
 * reading states for its code, and `over-ceiling` are answered as outcomes, never as rows, for the caller to word.
 */

/** One curated reading for the host core, with the budget its answer is held to. */
export interface AgentReadingCall {
  /** The reading, as the engine's statement language data states it. */
  readonly reading: AgentCuratedReading;
  /** The values the model wrote for the reading's fields, by field name. */
  readonly input: Readonly<Record<string, string>>;
  /** Its deadline's statement timeout and its byte budget; its rows are the reading's own ceiling. */
  readonly budget: ReadOnlyStatementBudget;
  /** The caller's own signal: its abort is the caller leaving, answered `QueryCancelledError`. */
  readonly caller: AbortSignal;
  /** The label a late failure is logged under. */
  readonly route: string;
  /** Handed a stopped call's settlement, so a caller that accounts the call keeps it counted until it settles. */
  readonly holdUntilSettled?: (call: PromiseLike<unknown>) => void;
  /** The refusal of rows past the budget's bytes, in the reading's own words. */
  readonly refuseBytes: (bytes: number, allowed: number) => Error;
  /**
   * Handed each failure the engine's record answered as the package's (`packageStatementFailure`), the value then
   * thrown, so a caller tells it by identity from Studio's own failures, which pass as raised.
   */
  readonly packageAnswered?: (answer: unknown) => void;
}

/**
 * What a curated reading answered: its rows as a held result, one of its declared refusals with the row the reading
 * states for its code, or its over-ceiling.
 */
export type AgentReadingOutcome =
  | { readonly kind: "rows"; readonly result: QueryResult }
  | Exclude<DeclaredAgentReadingAnswer, { readonly kind: "rows" }>;

/**
 * Reads `call.reading` on `target`'s read-only statement session through the host core and holds the answer to
 * `call.budget`, as the module's comment says.
 *
 * @throws {StudioProfileRefusal} For an engine off the review record.
 * @throws {QueryError} For a budget that is not whole positive numbers.
 * @throws {HostCoreBootOrderError} Before the host core is installed.
 * @throws {HostDefectError} For a request the host core refused before the call, the package never called.
 * @throws {StudioTimeBudgetRefusal} For a reading its deadline stopped or refused.
 * @throws {QueryCancelledError} For a reading whose caller left.
 * @throws The caller's `refuseBytes` error past the byte budget, or the package's failure as its record answers it.
 */
export async function runAgentReading(
  target: AgentReadingTarget,
  call: AgentReadingCall,
): Promise<AgentReadingOutcome> {
  const { engine, session, scrub } = target;
  const { reading, budget } = call;
  assertStatementsReviewed(engine.id);
  assertReadOnlyBudget(budget, undefined);
  const core = hostCore();
  const request: AgentReadingRequest = {
    reading: reading.id,
    input: { ...call.input },
    maxRows: reading.rowCeiling,
    maxBytes: budget.maxResultBytes,
  };
  const deadline = Date.now() + budget.statementTimeoutMs;
  const view: BudgetView = {
    caller: call.caller,
    timeRefusal: () =>
      new StudioTimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`),
  };
  const packageAnswer = (error: unknown) => {
    const answer = packageStatementFailure(engine, error, scrub, call.route);
    if (isPackageFailure(error)) call.packageAnswered?.(answer);
    return answer;
  };
  const started = Date.now();
  let record: AgentReadingRecord;
  try {
    record = await markedCall(target, () =>
      core.agentReadingCall(
        session,
        request,
        {
          ...contextOn(deadline, deadlineSignal(deadline, call.caller), target.env, target.socketEgress),
          // The run's or the call's ledger, the one a read-only execute is handed in its budget, as a host service.
          ...(budget.readAllowance !== undefined && { readAllowance: packageReadAllowance(budget.readAllowance) }),
        },
        hostPorts(call.route),
      ),
    );
  } catch (error) {
    throw packageAnswer(error);
  }
  if (record.kind === "stopped") {
    call.holdUntilSettled?.(record.settled);
    throw budgetStopError(record.reason, view);
  }
  if (record.kind === "refused") throw packageAnswer(budgetRefusalError(record, view));
  const { answer } = record;
  if (answer.kind !== "rows") return answer;
  const fields = answer.columns.map((column) => column.name);
  const rows = packageRows(fields, answer.rows);
  holdReadOnlyRows(rows, {
    type: undefined,
    statement: reading.id,
    maxRows: null,
    maxBytes: budget.maxResultBytes,
    refuseBytes: call.refuseBytes,
  });
  return {
    kind: "rows",
    result: {
      rows,
      fields,
      ...packageColumnChannels(answer.columns),
      rowCount: rows.length,
      executionTime: Date.now() - started,
    },
  };
}

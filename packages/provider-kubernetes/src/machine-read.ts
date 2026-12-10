/**
 * The agent's read of a cluster: one kubectl statement run in a MACHINE context.
 *
 * What makes it the agent's and not the editor's: it refuses unless the session was opened under the agent read-only
 * profile; the statement's whole time, discovery included, is the budget's `statementTimeoutMs`, not the connection's
 * query timeout; a command stops reading at `maxRows + 1` where it can; the result is refused, never truncated, past
 * the row or byte budget, in the SQL providers' own sentences; and the output projection is masked. The editor's run
 * never comes here, so the editor's console is unchanged.
 *
 * The budget's rows and bytes are the read-only execute's, which Studio checks before the call, and its time is what
 * the call has left (`read-only-budget.ts`), so this module checks none of the three again.
 *
 * The deadline is a race, not a signal alone: a cold or expired discovery load is shared by every caller of the
 * session, so one caller's deadline stops that caller waiting and never cancels the load the others are waiting on.
 */
import type { ReadOnlyMode } from "@libredb/provider-sdk/calls";
import type { KubernetesSeams } from "./client";
import { type ExplainCache, type KubectlContext, type KubectlResult, resultOf, statementCall } from "./console/context";
import { runKubectl } from "./console/run";
import { ByteBudgetRefusal, QueryError, RowBudgetRefusal } from "./failures";
import type { KubernetesSurface } from "./objects";
import {
  byteBudgetSentence,
  type KubernetesAgentBudget,
  measureResultBytes,
  rowBudgetSentence,
} from "./read-only-budget";

export { MACHINE_WATCH_SENTENCE } from "./console/run";

export const MACHINE_PROFILE_SENTENCE =
  "Read-only execution requires a provider opened under the agent read-only profile";
export const MACHINE_ESTIMATE_SENTENCE =
  "kubectl has no estimated plan: an agent read runs the read itself. Nothing was sent.";
export const MACHINE_DEADLINE_SENTENCE =
  "The statement reached the agent's statement time limit before it finished, discovery included: narrow it with -n, -l or --field-selector.";

export interface MachineSession {
  readonly surface: KubernetesSurface;
  readonly explainCache: ExplainCache;
  /** Aborted at close, so no request outlives its session. */
  readonly lifetime: AbortSignal;
}

export interface MachineOptions {
  /** Whether the session was opened under the agent read-only profile. */
  readonly readOnly: boolean;
  readonly seams: Pick<KubernetesSeams, "now" | "sleep">;
  readonly appVersion: string | null;
}

const EXPIRED = Symbol("expired");

/**
 * Runs `work` in the machine context: refused unless the session was opened under the agent read-only profile, the
 * budget's rows and bytes as the context's machine limits, and the whole of `work`, discovery included, raced against
 * the budget's statement time, past which its requests are aborted and the deadline sentence is raised. The agent's
 * read and the curated readings (`readings.ts`) both run in it.
 */
export async function withMachineContext<T>(
  session: MachineSession,
  budget: KubernetesAgentBudget,
  options: MachineOptions,
  work: (context: KubectlContext) => Promise<T>,
): Promise<T> {
  if (!options.readOnly) throw new QueryError(MACHINE_PROFILE_SENTENCE);
  const stop = new AbortController();
  const signal = AbortSignal.any([session.lifetime, stop.signal]);
  const context: KubectlContext = {
    surface: session.surface,
    call: statementCall(signal, options.seams.now() + budget.statementTimeoutMs, options.seams.now),
    now: options.seams.now,
    explainCache: session.explainCache,
    queryTimeoutMs: budget.statementTimeoutMs,
    appVersion: options.appVersion,
    machine: { maxRows: budget.maxResultRows, maxBytes: budget.maxResultBytes },
  };
  const timer = new AbortController();
  // Settles only when the time is up; an aborted timer leaves it pending for ever, which nothing awaits after the race.
  const expiry = options.seams.sleep(budget.statementTimeoutMs, timer.signal).then(
    (): typeof EXPIRED => EXPIRED,
    () => new Promise<never>(() => {}),
  );
  const pending = work(context);
  // A read abandoned at the deadline rejects once its requests are aborted; that rejection is expected, not unhandled.
  pending.catch(() => {});
  try {
    const answer = await Promise.race([pending, expiry]);
    if (answer === EXPIRED) {
      stop.abort();
      throw new QueryError(MACHINE_DEADLINE_SENTENCE);
    }
    return answer;
  } finally {
    timer.abort();
  }
}

/** The result as the agent may receive it: refused, never truncated, past either budget. */
function withinBudget(result: KubectlResult, budget: KubernetesAgentBudget): KubectlResult {
  if (result.rows.length > budget.maxResultRows)
    throw new RowBudgetRefusal(rowBudgetSentence(result.rows.length, budget.maxResultRows));
  const bytes = measureResultBytes(result.rows);
  if (bytes > budget.maxResultBytes) throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes));
  return result;
}

export async function readKubectlForMachine(
  session: MachineSession,
  statement: string,
  budget: KubernetesAgentBudget,
  mode: ReadOnlyMode | undefined,
  options: MachineOptions,
): Promise<KubectlResult> {
  if (mode === "estimate-plan") throw new QueryError(MACHINE_ESTIMATE_SENTENCE);
  return withMachineContext(session, budget, options, async (context) => {
    const started = context.now();
    const grid = await runKubectl(context, statement);
    return withinBudget(resultOf(grid, context.now() - started), budget);
  });
}

/**
 * The agent read-only execution profile's request settings on ClickHouse: the settings every agent request carries,
 * the open's proof included, and the cap on the bytes an answer may carry on the wire.
 *
 * The boundary is the engine's own: every request carries `readonly = 1`, under which ClickHouse refuses every write,
 * DDL, SYSTEM statement, grant and temporary table with code 164, and refuses a change of any setting in the
 * statement, `readonly` itself included, so a trailing `SETTINGS readonly = 0` cannot lower it and a trailing
 * `SETTINGS max_result_rows = ...` cannot raise a budget (all measured on 26.7.1.1315). `readonly = 2` would let a
 * statement change settings, so the value is pinned to 1, never 2. What `readonly` does not restrict is the
 * principal's to hold, and is proved at open (`agent-boundary.ts`).
 */
import type { ReadBudget } from "@libredb/provider-sdk/calls";

const MILLISECONDS_PER_SECOND = 1000;

/**
 * The settings every agent request carries, the open's probes included, for a read within `budget` that has `timeMs`
 * milliseconds left.
 *
 * - `readonly: 1`: the boundary itself, see the module docblock.
 * - `max_execution_time`: the server's own deadline, in whole seconds, rounded up so it never ends a statement before
 *   the budget does, and never below one second: `0` is ClickHouse's word for no limit at all. The call's signal ends
 *   the wait at the budget itself.
 * - `max_result_rows` with `result_overflow_mode: "throw"`: the server refuses a result past the row budget (code
 *   396) rather than cutting it, measured: 10 rows under a bound of 10 answer, 11 are refused.
 * - `cancel_http_readonly_queries_on_client_close: 1`: a request the client abandons, at its deadline or at the body
 *   cap, is cancelled on the server rather than left to run to its own end.
 */
export function agentRequestSettings(budget: ReadBudget, timeMs: number): Record<string, string | number> {
  return {
    readonly: 1,
    max_execution_time: Math.max(1, Math.ceil(timeMs / MILLISECONDS_PER_SECOND)),
    max_result_rows: budget.maxRows,
    result_overflow_mode: "throw",
    cancel_http_readonly_queries_on_client_close: 1,
  };
}

/**
 * How far past the byte budget the raw answer may run before the transport stops reading it. The budget counts the
 * rows as the caller receives them, and the raw answer carries each row as a positional array plus the column list and
 * the statistics once, so the rows are never smaller than the answer less its envelope. One MiB covers the column list
 * of any ordinary result; a result whose column list alone runs past it is refused, the fail-closed direction.
 */
const AGENT_ENVELOPE_ALLOWANCE_BYTES = 1024 * 1024;

/** The most bytes an agent answer may carry on the wire: the byte budget plus the envelope. */
export function agentBodyCap(budget: ReadBudget): number {
  return budget.maxBytes + AGENT_ENVELOPE_ALLOWANCE_BYTES;
}

/**
 * What the record's two sessions share (`provider.ts` for InfluxQL, `sql-session.ts` for InfluxDB 3's SQL): the seams
 * the implementation was built over with its one limiter table per engine, the permit every request takes, the facts
 * the error table words a failure from, the bounds a result is shaped under, the statuses that read as the server's
 * refusal, and a shaped result as the contract carries it. Nothing here reads the engine: each session hands its own
 * client, limiter and options.
 */
import { type ExecuteAnswer, type OpenContext, rowsSource, type Warning } from "@libredb/provider-sdk/calls";
import type { InfluxAnswer, InfluxClient, InfluxRequest, InfluxTransportFactory } from "./client";
import {
  INFLUX_CELL_BUDGET,
  INFLUX_ROW_CUT,
  INFLUX_SURFACE_TIMEOUT_MS,
  type InfluxConnectionOptions,
  type InfluxType,
} from "./connection-options";
import type { InfluxErrorContext } from "./errors";
import type { EngineTable, ProviderLimiter } from "./limiter";
import type { CallBudget } from "./time";
import { InfluxTransportFailure } from "./transport-failures";
import type { InfluxGeneration } from "./versions";

/** What the implementation's calls share: the seams it was built over and its one limiter table per engine. */
export interface Built {
  readonly createTransport?: InfluxTransportFactory;
  readonly now: () => number;
  readonly tables: Readonly<Record<InfluxType, EngineTable>>;
}

/** A run's bounds (spec 5.5): the row cut and the cell budget, reported on the answer's `boundApplied`. */
export const SHAPE_LIMITS = { rowCut: INFLUX_ROW_CUT, cellBudget: INFLUX_CELL_BUDGET } as const;

/**
 * The statuses with which the server refuses a read (spec 7: "a read the server refuses yields its empty answer"),
 * as the error table reads them: a credential it does not accept, one without the grant, and a route it does not serve.
 */
export const REFUSAL_STATUSES: ReadonlySet<number> = new Set([401, 403, 404]);

/**
 * The most an open's reads wait (`callBudget`'s cap): `INFLUX_SURFACE_TIMEOUT_MS`, lowered to the statement timeout the
 * open is handed (`OpenContext.statementTimeoutMs`, which Test Connection hands), as the legacy providers bounded their
 * connect by `min(10 s, the query timeout)`. The open's time left lowers it further, and its timeout sentence names the
 * wait it made. The statement timeout bounds the open alone: Studio hands it on the open's context only.
 */
export function openCapMs(ctx: Pick<OpenContext, "statementTimeoutMs">): number {
  return ctx.statementTimeoutMs === undefined
    ? INFLUX_SURFACE_TIMEOUT_MS
    : Math.min(INFLUX_SURFACE_TIMEOUT_MS, ctx.statementTimeoutMs);
}

/** What a permit wait stopped says, in the shared transport's words for a stop. */
const WAIT_STOPPED = "The request was stopped while it waited for a permit";

/** What errors.ts needs to word a failure of one call. */
export function errorContext(
  options: InfluxConnectionOptions,
  phase: InfluxErrorContext["phase"],
  generation: InfluxGeneration,
  budget: CallBudget,
  database: string | undefined = options.database,
): InfluxErrorContext {
  return {
    type: options.type,
    phase,
    endpoint: options.endpoint,
    generation,
    hasUser: options.hasUser,
    database,
    timeoutMs: budget.ms,
    stoppedAtDeadline: () => budget.stoppedAtDeadline(),
    responseCapBytes: options.responseCapBytes,
    secretForms: options.secretForms,
  };
}

/**
 * The words a stopped permit wait answers: the transport's stop, which the error table words as the timeout when the
 * stop came at the deadline and as a cancel when the caller went before it (`InfluxErrorContext.stoppedAtDeadline`),
 * the one rule a request stopped in flight is worded by too.
 */
function waitStop(): Error {
  return new InfluxTransportFailure("aborted", WAIT_STOPPED);
}

/** One request under its own limiter permit, released when it settles; `maxResponseBytes` lowers its response cap. */
export async function permitted<Id extends string>(
  limiter: ProviderLimiter,
  client: InfluxClient<Id>,
  request: InfluxRequest<Id>,
  signal: AbortSignal,
  maxResponseBytes?: number,
): Promise<InfluxAnswer> {
  const ticket = await limiter.acquire(signal, waitStop);
  try {
    return await client.send(request, signal, maxResponseBytes);
  } finally {
    ticket.release();
  }
}

/** One warning as the contract carries it: its message, and its code and severity where it states them. */
function contractWarning({ message, code, severity }: Warning): Warning {
  return { message, ...(code === undefined ? {} : { code }), ...(severity === undefined ? {} : { severity }) };
}

/**
 * One result as the contract carries it: one positional result of the shaped fields and rows, the server's notices
 * as its warnings, and its time. A result the row cut or the cell budget cut is `boundApplied`, as the legacy
 * provider answered its `pagination.wasLimited`; no page is applied, since the text carries its own bounds (I19).
 */
export function answerOf(
  shaped: {
    readonly fields: readonly string[];
    readonly rows: readonly Record<string, unknown>[];
    readonly warnings: readonly Warning[];
  },
  cut: boolean,
  executionTimeMs: number,
): ExecuteAnswer {
  const { fields } = shaped;
  return {
    results: [
      rowsSource(
        fields.map((name) => ({ name })),
        shaped.rows.map((row) => fields.map((field) => row[field])),
        shaped.rows.length,
      ),
    ],
    warnings: shaped.warnings.map(contractWarning),
    executionTimeMs,
    pageApplied: false,
    ...(cut ? { boundApplied: true as const } : {}),
  };
}

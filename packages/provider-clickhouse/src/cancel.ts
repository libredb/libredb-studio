/**
 * The cancel of a statement the session is running: the server query id each run is sent under, and the `KILL QUERY`
 * that stops it.
 *
 * A statement whose request nothing aborts runs on: measured on 26.9.9.28 through Studio's legacy provider, whose
 * request did not carry the editor's abort, `system.processes` still listed it 19 s and 29 s after the editor's Cancel,
 * until it was killed by hand. This package's request carries the call's signal, and on 26.7.1.1315 a statement whose
 * request was aborted was no longer listed 1.5 s later (a read, a write and an aggregation, each measured through
 * Studio's routes); the KILL is what makes a stop the server confirms. So each run the caller names is sent
 * under a server query id this package makes up (a random UUID) rather than the caller's: ClickHouse keeps a query id
 * unique per server USER only, so a caller-chosen id that another Studio user's run already carries, on the same
 * ClickHouse account, would let `KILL QUERY WHERE query_id = ...` stop both. The cancel refuses a run id the map does
 * not hold, so it reaches only statements this session started.
 */
import { randomUUID } from "node:crypto";
import { literal } from "./objects";
import { type ClickHouseQueryOptions, type ClickHouseQueryResult, ClickHouseTransportError } from "./transport";

/** Runs one statement and answers it, or throws the transport's failure. */
export type CancelExecute = (sql: string, options?: ClickHouseQueryOptions) => Promise<ClickHouseQueryResult>;

/** The statements one session is running: the caller's run id for each, and the server query id it runs under. */
export class RunningQueries {
  readonly #serverIds = new Map<string, string>();

  /** Records a run `runId` names and answers the server query id it is to be sent under, a fresh one per run. */
  begin(runId: string): string {
    const serverQueryId = randomUUID();
    this.#serverIds.set(runId, serverQueryId);
    return serverQueryId;
  }

  /** Forgets the run `runId` names, once its statement has answered or failed. */
  end(runId: string): void {
    this.#serverIds.delete(runId);
  }

  /** The server query id the run `runId` names runs under, or undefined for a run this session is not running. */
  serverQueryId(runId: string): string | undefined {
    return this.#serverIds.get(runId);
  }
}

/**
 * Stops the run `runId` names, and answers whether the server stopped it.
 *
 * `KILL QUERY ... SYNC` answers once the statement has stopped, with one row per statement it reached (`kill_status`
 * `finished`, measured on 26.9.9.28), and with an empty body when nothing matched because the statement had already
 * ended. So true means stopped, and anything else, including `cant_cancel`, is false. Nothing is sent for a run this
 * session is not running, and a KILL the transport fails (the server refused it, or the request never completed)
 * answers false: the run was not stopped, which is the whole answer the caller asks for. Anything else the KILL throws
 * (a refusal of the egress service, a defect of ours) raises as itself, so it is never answered as a run not stopped.
 */
export async function cancelRun(running: RunningQueries, execute: CancelExecute, runId: string): Promise<boolean> {
  const serverQueryId = running.serverQueryId(runId);
  if (serverQueryId === undefined) return false;
  let result: ClickHouseQueryResult;
  try {
    result = await execute(`KILL QUERY WHERE query_id = ${literal(serverQueryId)} SYNC`);
  } catch (error) {
    if (error instanceof ClickHouseTransportError) return false;
    throw error;
  }
  return result.rows.some((row) => row.kill_status === "finished");
}

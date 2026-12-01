/**
 * The cancel of a statement the session is running (src/cancel.ts): which failures of the `KILL QUERY` answer that the
 * run was not stopped, and which raise.
 *
 * The server's own answers to the KILL, and the run id map, are held through the provider's cancel call in
 * tests/integration/clickhouse-provider.test.ts; here `cancelRun` is handed a statement runner that fails as the case
 * needs.
 */
import { describe, expect, test } from "bun:test";
import { cancelRun, RunningQueries, STOPPED_RUNS_KEPT } from "../../src/cancel";
import { type ClickHouseQueryResult, ClickHouseTransportError } from "../../src/transport";

/** A session running the run `q-1`. */
function running(): RunningQueries {
  const queries = new RunningQueries();
  queries.begin("q-1");
  return queries;
}

describe("cancelRun", () => {
  test("a KILL the transport fails to send or the server refuses answers false: the run was not stopped", async () => {
    const refused = new ClickHouseTransportError(
      "Code: 497. DB::Exception: Not enough privileges",
      497,
      "ACCESS_DENIED",
    );
    const unreached = new ClickHouseTransportError("The request failed", 0, undefined, "refused");

    const answers = await Promise.all(
      [refused, unreached].map((failure) => cancelRun(running(), () => Promise.reject(failure), "q-1")),
    );

    expect(answers).toEqual([false, false]);
  });

  test("a stopped run's answer is kept after it ended for the newest runs only, and a run never stopped is forgotten", async () => {
    const queries = new RunningQueries();
    const kills: string[] = [];
    const killed = (sql: string) => {
      kills.push(sql);
      return Promise.resolve({ rows: [{ kill_status: "finished" }] } as unknown as ClickHouseQueryResult);
    };
    const runIds = Array.from({ length: STOPPED_RUNS_KEPT + 1 }, (_, index) => `q-${index}`);
    for (const runId of runIds) {
      queries.begin(runId);
      // oxlint-disable-next-line no-await-in-loop -- one run stopped and ended at a time, so their order is the case's.
      await cancelRun(queries, killed, runId);
      queries.end(runId);
    }
    queries.begin("q-never-stopped");
    queries.end("q-never-stopped");

    const answers = await Promise.all(
      [runIds[0], runIds[1], runIds.at(-1), "q-never-stopped"].map((runId) =>
        cancelRun(queries, killed, runId as string),
      ),
    );

    expect(answers).toEqual([false, true, true, false]);
    expect(kills).toHaveLength(STOPPED_RUNS_KEPT + 1);
  });

  test("a defect while sending the KILL raises, rather than being answered as a run not stopped", async () => {
    const defect = new TypeError("Cannot read properties of undefined (reading 'rows')");

    await expect(cancelRun(running(), () => Promise.reject(defect), "q-1")).rejects.toBe(defect);
  });
});

/**
 * The run registry a session cancels by: a run id of the browser's form only, one run per id, a cancel that aborts the
 * run's signal with the cancel sentence, and a count of the runs in flight that a refused begin never moves.
 */
import { describe, expect, test } from "bun:test";
import { QueryCancelledError, QueryError } from "../../src/failures";
import { createRunRegistry, DuplicateRunError } from "../../src/limiter";

const ID_SENTENCE = 'queryId must be 1 to 128 characters of letters, digits, "_" and "-"';
const DUPLICATE_SENTENCE =
  "A run with this queryId is already running or waiting on this connection. Start the next run with a new queryId.";

const deadline = () => new AbortController().signal;

describe("the run registry", () => {
  test("a run id outside 1 to 128 letters, digits, _ and - is refused, and counts nothing", () => {
    const registry = createRunRegistry();
    for (const id of ["", "a".repeat(129), "q 1", "q/1", "q\u202e1"]) {
      expect(() => registry.begin(id, deadline())).toThrow(ID_SENTENCE);
    }
    expect(registry.runsInFlight()).toBe(0);
    registry.begin("a".repeat(128), deadline()).end();
    registry.begin("q-1765000000000-ab_C9", deadline()).end();
  });

  test("a duplicate run id is refused while its run is in flight, and names a new run once it ended", () => {
    const registry = createRunRegistry();
    const run = registry.begin("q-dup", deadline());
    const refused = (() => {
      try {
        registry.begin("q-dup", deadline());
      } catch (error) {
        return error;
      }
    })();
    expect(refused).toBeInstanceOf(DuplicateRunError);
    expect(refused).toBeInstanceOf(QueryError);
    expect((refused as Error).message).toBe(DUPLICATE_SENTENCE);
    expect(registry.runsInFlight()).toBe(1);
    run.end();
    expect(registry.runsInFlight()).toBe(0);
    registry.begin("q-dup", deadline()).end();
  });

  test("a cancel aborts the run's signal with the cancel sentence; an unknown id answers false", () => {
    const registry = createRunRegistry();
    const run = registry.begin("q-1", deadline());
    expect(registry.cancel("q-other")).toBe(false);
    expect(run.signal.aborted).toBe(false);
    expect(registry.cancel("q-1")).toBe(true);
    expect(run.signal.aborted).toBe(true);
    expect(run.signal.reason).toBeInstanceOf(QueryCancelledError);
    expect((run.signal.reason as QueryCancelledError).message).toBe("The query was cancelled.");
    expect((run.signal.reason as QueryCancelledError).kind).toBe("cancelled");
    run.end();
    expect(registry.cancel("q-1")).toBe(false);
  });

  test("a run's signal aborts at its deadline too", () => {
    const registry = createRunRegistry();
    const controller = new AbortController();
    const run = registry.begin("q-1", controller.signal);
    controller.abort(new Error("deadline"));
    expect(run.signal.aborted).toBe(true);
    run.end();
  });

  test("a run without an id takes the deadline as its signal, and is counted until it ends", () => {
    const registry = createRunRegistry();
    const signal = deadline();
    const run = registry.begin(undefined, signal);
    expect(run.signal).toBe(signal);
    expect(registry.runsInFlight()).toBe(1);
    run.end();
    run.end();
    expect(registry.runsInFlight()).toBe(0);
  });

  test("an ended run's second end never removes a newer run of the same id", () => {
    const registry = createRunRegistry();
    const old = registry.begin("q-1", deadline());
    old.end();
    const newer = registry.begin("q-1", deadline());
    old.end();
    expect(registry.runsInFlight()).toBe(1);
    expect(registry.cancel("q-1")).toBe(true);
    expect(newer.signal.aborted).toBe(true);
    newer.end();
  });
});

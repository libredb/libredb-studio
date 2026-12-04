/**
 * The run registry a Firestore session cancels by: a package copy of the run registry of Studio core's bounded limiter
 * (`createRunRegistry`), engine neutral, with no module state. The legacy provider kept one registry per session and
 * no in-flight bound of its own, so the copy holds the registry alone.
 *
 * A run's signal aborts at its deadline or at its cancel, whichever comes first; `console.cancel` names a run by its id
 * alone. A cancelled run's signal carries the package's `QueryCancelledError` as its reason.
 *
 * WHY A COPY. No SDK member holds a registry of this shape, and the rule is a few lines the package owns; its two
 * refusal sentences and its cancel sentence are core's, byte for byte.
 */
import { QueryCancelledError, QueryError } from "./kinds";

/** The refusal of a run id already running or waiting on this session; nothing was sent. */
export class DuplicateRunError extends QueryError {
  constructor(message: string) {
    super(message);
    this.name = "DuplicateRunError";
  }
}

/** One run's view of the registry: the signal its calls take, and the end it reports when it settles. */
export interface RunHandle {
  readonly signal: AbortSignal;
  end(): void;
}

/** A session's runs by run id, which `console.cancel` reaches. */
export interface RunRegistry {
  /** Throws `DuplicateRunError` for a run id already running or queued. */
  begin(runId: string | undefined, deadline: AbortSignal): RunHandle;
  /** Aborts a running or queued run; false for an unknown id. */
  cancel(runId: string): boolean;
  /** The runs begun and not yet ended, with or without a run id, running or queued. */
  runsInFlight(): number;
}

/** The browser's `q-<epoch ms>-<id>` fits, and nothing a client could use to make the registry hold a large key. */
const QUERY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const QUERY_ID_SENTENCE = 'queryId must be 1 to 128 characters of letters, digits, "_" and "-"';
const DUPLICATE_RUN_SENTENCE =
  "A run with this queryId is already running or waiting on this connection. Start the next run with a new queryId.";
const CANCELLED_SENTENCE = "The query was cancelled.";

/**
 * The runs of one session. A run's signal aborts at its deadline or at its cancel, whichever comes first; a cancel
 * names a run by its id alone, as Studio's cancel route does for every provider that offers `console.cancel`.
 */
export function createRunRegistry(): RunRegistry {
  const runs = new Map<string, AbortController>();
  // Counted after both refusals below, so a refused begin counts nothing; each handle subtracts once.
  let inFlight = 0;
  const counted = (): (() => void) => {
    inFlight += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      inFlight -= 1;
    };
  };
  return {
    begin(runId, deadline) {
      if (runId === undefined) {
        const uncount = counted();
        return { signal: deadline, end: uncount };
      }
      if (typeof runId !== "string" || !QUERY_ID.test(runId)) throw new QueryError(QUERY_ID_SENTENCE);
      if (runs.has(runId)) throw new DuplicateRunError(DUPLICATE_RUN_SENTENCE);
      const controller = new AbortController();
      runs.set(runId, controller);
      const uncount = counted();
      return {
        signal: AbortSignal.any([deadline, controller.signal]),
        end() {
          uncount();
          // Only this run's own entry: once it ended, the same id may name a newer run, which must stay cancellable.
          if (runs.get(runId) === controller) runs.delete(runId);
        },
      };
    },
    cancel(runId) {
      const controller = runs.get(runId);
      if (controller === undefined) return false;
      controller.abort(new QueryCancelledError(CANCELLED_SENTENCE));
      return true;
    },
    runsInFlight: () => inFlight,
  };
}

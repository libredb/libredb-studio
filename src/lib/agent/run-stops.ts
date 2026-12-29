/**
 * How the route that is asked to stop a run reaches the drive of that run, where one process holds both (#3890).
 *
 * The ledger is what decides: a stop is recorded there first, and a drive in another process reads it between two
 * turns. This only lets a drive in the same process leave its model call at once instead of waiting for the answer.
 *
 * The drives stand on a global under a registered symbol for the reason `runtime.ts` gives for its resources: the
 * resume sweep, which drives runs, is bundled apart from the route handlers, so a module's variable would exist twice.
 */
const DRIVES_KEY = Symbol.for("studio.agent-driven-runs");

function drives(): Map<string, AbortController> {
  const holder = globalThis as { [DRIVES_KEY]?: Map<string, AbortController> };
  holder[DRIVES_KEY] ??= new Map();
  return holder[DRIVES_KEY];
}

/** Registers a drive of `runId` that has claimed it. Its signal fires when the run is asked to stop here. */
export function registerDrive(runId: string): AbortController {
  const stop = new AbortController();
  drives().set(runId, stop);
  return stop;
}

/** Ends the registration of one drive, and never that of a later one of the same run. */
export function unregisterDrive(runId: string, stop: AbortController): void {
  if (drives().get(runId) === stop) drives().delete(runId);
}

/** Tells the drive of `runId` in this process, if there is one, that the run was asked to stop. */
export function stopDrive(runId: string): void {
  drives().get(runId)?.abort();
}

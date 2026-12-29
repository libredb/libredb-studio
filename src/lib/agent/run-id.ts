/**
 * Ids are `[A-Za-z0-9_]` and bounded: no `-` (see the docblock of `run-store.ts`), no `.` (the
 * backend refuses it). It is a property of the LEDGER, because a run id becomes a stream name, so
 * every check of a run id reads this one definition rather than a second copy that could drift from it.
 * It lives in a module of its own, which imports nothing.
 */
export const AGENT_RUN_ID_PATTERN = /^[A-Za-z0-9_]{1,64}$/;

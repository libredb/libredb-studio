/**
 * The published library's record of the failed opens it answers as a provider package's own.
 *
 * A session-backed provider's `connect()`, and `getOrCreateProvider`'s acquisition of a package engine's cached
 * session, answer a failed open in one of two ways (./session-backed-provider.ts): as the package's own failure, where
 * the package's open itself threw (`isPackageFailure` in src/lib/api/package-errors.ts), a configuration error it
 * raised before any dial among them; or as Studio's own, where core refused the open (the open check, the open
 * context's refusals, a socket egress refusal), the engine's connect budget ended it, a `disconnect()` overtook it, or a
 * caller's own wait ended its call. Both may answer the same class, a `DatabaseConfigError` for instance, so a host that
 * needs to tell them apart reads this record instead of the class: `isProviderPackageOpenFailure(error)` is true exactly
 * for an error the library answered as the package's own failed open.
 *
 * The record is written only by the library's answer of a failed open (`answeredBy` in ./session-backed-provider.ts),
 * on the very object the caller receives, after any credential was withheld from it; it changes no answer. It holds
 * each object by identity and weakly, as the host's records of the refusals core raised do
 * (./socket-egress-refusals.ts, ./package-read-allowance.ts), so an error nothing holds any more leaves it. A value a
 * package or a host built is never recorded, however alike it is to a recorded one: no member, prototype or class marks
 * a recorded error, so package code cannot make Studio's refusal read as its own. The providers entry publishes the
 * reader alone (src/exports/providers.ts), and `bun run lib:load` reads it (scripts/load-lib-admission.mjs).
 */

const recorded = new WeakSet<Error>();

/** Records `answer`, the error the library answers for a failed open as its provider package's own failure. */
export function recordPackageOpenFailure(answer: Error): void {
  recorded.add(answer);
}

/**
 * Whether `error` is an error the library answered for a failed open as its provider package's own failure
 * (`recordPackageOpenFailure`), by identity: false for every other value, a primitive included.
 */
export function isProviderPackageOpenFailure(error: unknown): boolean {
  return error instanceof Error && recorded.has(error);
}

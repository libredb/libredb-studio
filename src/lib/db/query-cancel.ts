/**
 * The shape of a provider that can cancel a running statement (#1364).
 *
 * Cancellation is optional surface: a provider that can stop its engine's statement
 * implements `cancelQuery(queryId)`, and one that cannot (two shipped engines) leaves it out.
 */

/** A provider that can be asked to stop the statement it runs under `queryId`. */
export interface QueryCancelProvider {
  /** Resolves true only when the engine stopped the statement; false when it did not or could not. */
  cancelQuery(queryId: string): Promise<boolean>;
}

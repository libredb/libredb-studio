/**
 * One console answer in the legacy provider's shape (Studio's `QueryResult`, the members S3 fills), which the record
 * turns into the contract's result source: its rows keyed by `fields`, each column's type, and its notices where it
 * earned any, absent rather than empty. The package imports nothing of Studio's, so the shape is stated here, as the
 * Oxia and Qdrant packages state theirs.
 */
export interface QueryResult {
  readonly rows: readonly Record<string, unknown>[];
  readonly fields: readonly string[];
  readonly rowCount: number;
  readonly executionTime: number;
  readonly columnTypes?: Readonly<Record<string, string>>;
  readonly warnings?: readonly QueryWarning[];
}

/** One notice of a console answer, worded whole. */
export interface QueryWarning {
  readonly message: string;
}

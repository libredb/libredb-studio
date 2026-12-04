/**
 * The S3 object preview: the request a console `preview` command builds for it, with the format it forces, the
 * columns, the rows and the schema-only answer. Pure.
 */

export type S3PreviewFormat = "text" | "json" | "ndjson" | "csv" | "tsv" | "parquet" | "hex";

export interface S3PreviewRequest {
  /** Forces a format instead of detection (console `--format`). Validation still applies: Parquet still needs PAR1. */
  readonly format?: S3PreviewFormat;
  /** Columns to show, in this order (console `--columns`); Parquet: top-level names; row formats: final names. */
  readonly columns?: readonly string[];
  /** Rows to show, a whole number from 1 to `limits.maxRows` (console `--max-rows`). */
  readonly maxRows?: number;
  /** Parquet only: answer the schema and statistics even when rows fit (console `--schema`). */
  readonly schemaOnly?: boolean;
}

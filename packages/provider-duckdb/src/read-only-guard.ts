/**
 * The agent read-only statement guard (#328), moved from Studio's legacy provider
 * (`assertReadOnlyStatementIsBounded` in src/lib/db/providers/sql/duckdb/index.ts at 1689df5c3) with its list and
 * sentences unchanged, read under DuckDB's grammar (./grammar.ts).
 */
import { findCodeWord, hasUnterminatedSpan } from "@libredb/provider-sdk/sql";
import { RefusedBeforeSendError } from "./errors";
import { DUCKDB_GRAMMAR } from "./grammar";

/**
 * Statement forms whose reach the read-only profile does not want, named so they can be
 * refused with a sentence a human can act on.
 *
 * **This list is DEFENCE IN DEPTH, not the boundary.** The boundary is
 * `enable_external_access: 'false'`, fixed at open in `driver.ts`, which refuses every
 * one of these engine-side with `Permission Error: Cannot access file "..." - file
 * system operations are disabled by configuration`. This layer exists because a
 * refusal that names the construct and says why is worth more to the reader than the
 * engine's sentence, because it costs nothing to run before the engine, and because a
 * future option change here would otherwise be a silent single point of failure.
 *
 * Every entry was measured succeeding against an instance opened with
 * `access_mode: 'READ_ONLY'` ALONE - whose `INSERT` was refused in the same session -
 * so the list is a record of real holes rather than a precaution:
 *
 * | statement | outcome on a read-only-only handle |
 * | --- | --- |
 * | `COPY (SELECT 1) TO '<path>' (FORMAT CSV)` | file written |
 * | `EXPORT DATABASE '<path>'` | directory written |
 * | `INSTALL httpfs` / `LOAD json` | extension installed / loaded |
 * | `SELECT * FROM read_text('/etc/hostname')` | file contents returned |
 * | `SELECT * FROM glob('/etc/*')` | directory listing returned |
 *
 * The words are matched as CODE words through `findCodeWord`, not by regex over the
 * text: a keyword inside a comment, a string or a quoted identifier is not the
 * statement doing it, and this repo has fixed that same defect four times over (#275,
 * #280, #287, #294). `COPY` is refused in both directions rather than only in its
 * `TO` form - `COPY ... FROM` is a write the engine refuses anyway, so refusing the
 * keyword outright costs nothing and leaves no `TO`-detection to get wrong.
 *
 * **What this matcher CANNOT see, and therefore what this list does not cover.** Do not
 * read it as exhaustive; all three of these were measured executing when the denylist
 * was the only control, and all three are refused by the engine option today:
 *
 * - **A quoted function name.** `findCodeWord` skips `quoted-identifier` spans by
 *   design - right for a keyword, wrong for a function name, because DuckDB resolves
 *   `"read_text"(...)` and `main."read_text"(...)` exactly like `read_text(...)`.
 * - **A bare path in `FROM`.** DuckDB's replacement scan turns `FROM '/tmp/x.csv'` into
 *   a `read_csv_auto`, and there is no forbidden word anywhere in the statement to find.
 * - **A statement inside a string literal.** `json_execute_serialized_sql` (denied
 *   below by NAME) carries a whole second statement in a literal the scanner correctly
 *   refuses to read as code; so does `query('...')`, which is deliberately NOT denied -
 *   a bare `query` is a plausible column name, and with external access off it can
 *   reach nothing this profile does not already allow.
 *
 * The package's integration test derives the file-reaching table functions from the live
 * `duckdb_functions()` catalog and fails when one of them is missing here, so a DuckDB
 * version that ships a new reader breaks the build rather than widening the list.
 */
const READ_ONLY_FORBIDDEN_WORDS: ReadonlyArray<{ word: string; reason: string }> = [
  { word: "COPY", reason: "COPY writes to a path of its own choosing, which a read-only handle does not refuse" },
  { word: "EXPORT", reason: "EXPORT DATABASE writes the whole database to a directory" },
  { word: "IMPORT", reason: "IMPORT DATABASE replays arbitrary SQL from a directory" },
  { word: "INSTALL", reason: "INSTALL fetches and installs an extension" },
  { word: "LOAD", reason: "LOAD activates an extension whose functions are outside this boundary" },
  { word: "ATTACH", reason: "ATTACH opens a second database outside the one this profile was granted" },
  { word: "DETACH", reason: "DETACH removes the database this profile was granted" },
  { word: "READ_CSV", reason: "read_csv reads an arbitrary local file" },
  { word: "READ_CSV_AUTO", reason: "read_csv_auto reads an arbitrary local file" },
  { word: "SNIFF_CSV", reason: "sniff_csv reads an arbitrary local file" },
  { word: "READ_PARQUET", reason: "read_parquet reads an arbitrary local file" },
  { word: "PARQUET_SCAN", reason: "parquet_scan reads an arbitrary local file" },
  { word: "READ_JSON", reason: "read_json reads an arbitrary local file" },
  { word: "READ_JSON_AUTO", reason: "read_json_auto reads an arbitrary local file" },
  { word: "READ_JSON_OBJECTS", reason: "read_json_objects reads an arbitrary local file" },
  { word: "READ_JSON_OBJECTS_AUTO", reason: "read_json_objects_auto reads an arbitrary local file" },
  { word: "READ_NDJSON", reason: "read_ndjson reads an arbitrary local file" },
  { word: "READ_NDJSON_AUTO", reason: "read_ndjson_auto reads an arbitrary local file" },
  { word: "READ_NDJSON_OBJECTS", reason: "read_ndjson_objects reads an arbitrary local file" },
  {
    word: "READ_DUCKDB",
    reason: "read_duckdb reads a whole other DuckDB database file, which is the ATTACH refusal by another name",
  },
  { word: "PARQUET_METADATA", reason: "parquet_metadata reads an arbitrary local file" },
  { word: "PARQUET_FILE_METADATA", reason: "parquet_file_metadata reads an arbitrary local file" },
  { word: "PARQUET_KV_METADATA", reason: "parquet_kv_metadata reads an arbitrary local file" },
  { word: "PARQUET_FULL_METADATA", reason: "parquet_full_metadata reads an arbitrary local file" },
  { word: "PARQUET_SCHEMA", reason: "parquet_schema reads an arbitrary local file" },
  { word: "PARQUET_BLOOM_PROBE", reason: "parquet_bloom_probe reads an arbitrary local file" },
  {
    word: "JSON_EXECUTE_SERIALIZED_SQL",
    reason:
      "json_execute_serialized_sql runs a whole statement carried in a string literal, which no reader of the surrounding text can inspect",
  },
  { word: "READ_TEXT", reason: "read_text returns the contents of an arbitrary local file" },
  { word: "READ_BLOB", reason: "read_blob returns the contents of an arbitrary local file" },
  { word: "READ_XLSX", reason: "read_xlsx reads an arbitrary local file" },
  { word: "GLOB", reason: "glob lists an arbitrary local directory" },
  { word: "DELTA_SCAN", reason: "delta_scan reads a table outside this database" },
  { word: "ICEBERG_SCAN", reason: "iceberg_scan reads a table outside this database" },
];

/**
 * Refuse a named form before the engine is asked - the belt, not the boundary.
 *
 * The engine owns both halves of the boundary and neither is delegated here:
 * `access_mode: 'READ_ONLY'` owns "no write reaches this database" and
 * `enable_external_access: 'false'` owns "no statement reaches the filesystem around
 * it", both fixed at open and neither reachable from a statement. What this function
 * adds is a refusal that NAMES the construct and says why, in front of an engine
 * sentence that says only that the file system is disabled by configuration.
 *
 * It is a name denylist, so it is not exhaustive and cannot be made so - see the list
 * above for the three forms its matcher cannot see. Do not let anything come to depend
 * on it as the only control.
 *
 * Fails closed on text it cannot read. An unterminated literal or comment means the
 * scanner has no reliable view of what follows it (the span reader reports the run as
 * reaching the end of the input), and a guard that guesses there is a guard that can
 * be walked past.
 *
 * Every refusal is a `RefusedBeforeSendError`: the engine is never asked, so the
 * sentence is this package's, not DuckDB's.
 */
export function assertReadOnlyStatementIsBounded(sql: string): void {
  if (hasUnterminatedSpan(sql, DUCKDB_GRAMMAR)) {
    throw new RefusedBeforeSendError(
      "Read-only execution refused a statement with an unterminated string or comment: it cannot be read reliably, and this boundary does not guess",
    );
  }

  for (const { word, reason } of READ_ONLY_FORBIDDEN_WORDS) {
    if (findCodeWord(sql, word, 0, DUCKDB_GRAMMAR) !== null) {
      throw new RefusedBeforeSendError(
        `Read-only execution refused ${word}: ${reason}. DuckDB's read-only access mode governs this database only, not the filesystem around it, which is why this profile also opens the handle with external access disabled.`,
      );
    }
  }
}

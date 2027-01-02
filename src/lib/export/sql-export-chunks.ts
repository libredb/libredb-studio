/**
 * The result export's file in a shell where its SQL forms may be written by Studio's server: an engine whose provider
 * package names its own typed literal, type read from a sample or CREATE TABLE key clause (`sqlWrittenOnServer`,
 * src/lib/db/sql-writing) has
 * its SQL INSERT and CREATE TABLE written there, since the browser never runs a package's code
 * (src/lib/provider-host/server-sql-writing.ts); every other engine, and every other format, is written in the browser
 * by `buildResultExport`, as before. Both shells build their export with `buildResultFileWith`: the standalone shell
 * hands the writer that posts to `POST /api/db/sql-writing`, and the embedded workspace its host's `writeEngineSql`, or
 * none where the host declares none, which refuses those forms with a fixed sentence and writes nothing.
 *
 * The server reads a body of at most `SQL_WRITING_BODY_MAX_BYTES`, so the INSERT form is written in row chunks: each
 * chunk an input of the rows that fit under the shell's byte budget, carrying the columns resolved over every row and
 * the index of its first row, so the chunks' texts joined by line breaks are the text one write of every row answers
 * (each row is one line, numbered from its index where it is skipped). The CREATE TABLE form reads each column's first
 * value that is not null, so it is written in one write from one row of those values, which answers the types every
 * row answers. A row whose input alone is over the budget is refused by name, never cut.
 *
 * Imports nothing of the server: the shells' bundles load it.
 */
import { sqlWrittenOnServer } from "@/lib/db/sql-writing";
import type { SqlWritingAnswerOf, SqlWritingInput } from "@/lib/db/types";
import { engineText } from "@/lib/results/json-texts";
import { cellOf, resolveColumns } from "./csv";
import {
  buildResultExport,
  INVALID_DATE_REASON,
  type ResultExportFile,
  type ResultExportFormat,
  type ResultExportSource,
  skippedRow,
  type SqlExportFormat,
} from "./result-export";

/**
 * The most bytes a body of `POST /api/db/sql-writing` may hold: 4 MiB, below the 10 MiB the framework buffers a body to
 * before it truncates it (src/lib/api/object-route.ts, `readObjectRouteBody`). The route reads its body under it, and
 * the standalone shell sends an export's rows in chunks under it.
 */
export const SQL_WRITING_BODY_MAX_BYTES = 4_194_304;

/**
 * The sentence the SQL forms of an engine whose package writes them are refused with where the shell has no writer to
 * ask Studio's server with: the embedded workspace of a host that declares no `writeEngineSql`.
 */
export const SQL_WRITER_UNAVAILABLE_SENTENCE =
  "This host cannot write this engine's SQL: its provider package writes it on a server, and the host declares no SQL writer.";

/** The sentence an export is refused with where one row's input alone is over the shell's byte budget. */
export const SQL_EXPORT_ROW_TOO_LARGE_SENTENCE =
  "A row of this result is too large to send to Studio's server to be written: export it as CSV or JSON instead.";

/** The SQL forms of an engine whose package writes them, refused before anything is written. */
export class SqlExportUnavailableError extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = "SqlExportUnavailableError";
  }
}

/**
 * How a shell asks Studio's server for SQL, answered with the arm the input's form asks for (`answerOfForm` in
 * src/lib/db/sql-writing-answer.ts), and how many bytes of an input's JSON one ask may carry.
 */
export interface ServerSqlWriter {
  readonly write: <I extends SqlWritingInput>(input: I) => Promise<SqlWritingAnswerOf<I["form"]>>;
  /** The most UTF-8 bytes of an input's JSON one ask carries, its connection's share of the body taken out. */
  readonly inputBytes: number;
}

/** The UTF-8 length of `text`. */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Whether `value` is a `Date` whose time value is `NaN` (which `JSON.stringify` would turn into `null`). */
function isInvalidDate(value: unknown): boolean {
  return value instanceof Date && Number.isNaN(value.getTime());
}

/** The first column whose cell in `row` is an invalid `Date`, in `fields` order, or `undefined` when none is. */
function firstInvalidDateColumn(row: Record<string, unknown>, fields: readonly string[]): string | undefined {
  for (const column of fields) {
    if (isInvalidDate(cellOf(row, column))) return column;
  }
  return undefined;
}

/**
 * One row of the first value each column holds that is neither nullish nor an invalid `Date` (which JSON would turn
 * into `null`), built with `Object.fromEntries` so a column named `__proto__` is kept as an own property.
 */
function sampleRow(rows: readonly Record<string, unknown>[], columns: readonly string[]): Record<string, unknown> {
  const entries: [string, unknown][] = [];
  for (const column of columns) {
    for (const row of rows) {
      const value = cellOf(row, column);
      if (value !== null && value !== undefined && !isInvalidDate(value)) {
        entries.push([column, value]);
        break;
      }
    }
  }
  return Object.fromEntries(entries);
}

/**
 * `row` as the server is sent it. The request is JSON and would carry only the parsed document, so a document that
 * arrived with the engine's text is replaced by that text, which `sqlValue` quotes as it quotes any text. A row with no
 * such document is sent as it is, so a large result is not held twice.
 */
function sentRow(row: Record<string, unknown>): Record<string, unknown> {
  if (!Object.values(row).some(engineText)) return row;
  return Object.fromEntries(Object.entries(row).map(([column, value]) => [column, engineText(value) ?? value]));
}

/**
 * The SQL form `format` of `source` as Studio's server writes it through `writer`: the CREATE TABLE in one write from
 * the sample row, the INSERT statements in row chunks under `writer.inputBytes`, their texts joined by line breaks.
 *
 * @throws {SqlExportUnavailableError} With `SQL_EXPORT_ROW_TOO_LARGE_SENTENCE`, where one row's input alone is over the
 * budget, before that row is sent.
 */
async function serverSqlExport(
  format: SqlExportFormat,
  source: ResultExportSource,
  writer: ServerSqlWriter,
): Promise<ResultExportFile> {
  const fields = resolveColumns(source.rows, source.fields);
  const base = {
    form: "export" as const,
    format,
    fields,
    tabName: source.tabName,
    ...(source.query === undefined ? {} : { query: source.query }),
    ...(source.columnTypes === undefined ? {} : { columnTypes: source.columnTypes }),
  };
  const sql = (content: string): ResultExportFile => ({ content, mimeType: "text/sql", extension: "sql" });
  if (format === "sql-ddl" || source.rows.length === 0) {
    const rows = format === "sql-ddl" && source.rows.length > 0 ? [sampleRow(source.rows, fields)] : [];
    return sql((await writer.write({ ...base, rows, firstRow: 0 })).text);
  }
  const empty = utf8Bytes(JSON.stringify({ ...base, rows: [], firstRow: source.rows.length }));
  const texts: string[] = [];
  let chunk: Record<string, unknown>[] = [];
  let bytes = empty;
  let firstRow = 0;
  const send = async (): Promise<void> => {
    texts.push((await writer.write({ ...base, rows: chunk, firstRow })).text);
    chunk = [];
    bytes = empty;
  };
  for (const [rowIndex, read] of source.rows.entries()) {
    const invalidColumn = firstInvalidDateColumn(read, fields);
    if (invalidColumn !== undefined) {
      if (chunk.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- flush rows before the skipped row so order is preserved.
        await send();
      }
      texts.push(skippedRow(rowIndex, invalidColumn, INVALID_DATE_REASON, source.engine?.id));
      continue;
    }
    const row = sentRow(read);
    // A row's share of the body: its JSON and the comma before it.
    const share = utf8Bytes(JSON.stringify(row)) + 1;
    if (empty + share > writer.inputBytes) throw new SqlExportUnavailableError(SQL_EXPORT_ROW_TOO_LARGE_SENTENCE);
    if (bytes + share > writer.inputBytes) {
      // oxlint-disable-next-line no-await-in-loop -- each chunk is sent after the one before, in row order.
      await send();
    }
    if (chunk.length === 0) firstRow = rowIndex;
    chunk.push(row);
    bytes += share;
  }
  if (chunk.length > 0) await send();
  return sql(texts.join("\n"));
}

/**
 * The file `format` writes of `source`: for a SQL form of an engine whose package writes its typed cells or column types
 * (`sqlWrittenOnServer(engine).export`), the text Studio's server writes through `writer` (`serverSqlExport`); for any
 * other format or engine, `buildResultExport`'s file, written in the browser, `writer` never asked.
 *
 * @throws {SqlExportUnavailableError} With `SQL_WRITER_UNAVAILABLE_SENTENCE`, for a SQL form of such an engine where
 * `writer` is undefined, before anything is written; with `SQL_EXPORT_ROW_TOO_LARGE_SENTENCE`, for a row over the
 * budget.
 * @throws {SqlExportRefusedError} As `buildResultExport` does, for a SQL form of an engine that states no SQL writing.
 */
export async function buildResultFileWith(
  format: ResultExportFormat,
  source: ResultExportSource,
  writer: ServerSqlWriter | undefined,
): Promise<ResultExportFile> {
  if (!sqlExportWrittenOnServer(format, source)) return buildResultExport(format, source);
  if (writer === undefined) throw new SqlExportUnavailableError(SQL_WRITER_UNAVAILABLE_SENTENCE);
  return serverSqlExport(format as SqlExportFormat, source, writer);
}

/**
 * Whether Studio's server writes the file `format` writes of `source`: a SQL form of an engine whose package writes its
 * typed cells or column types (`sqlWrittenOnServer(engine).export`). A shell reads it to keep every other file
 * synchronous, as it always was.
 */
export function sqlExportWrittenOnServer(
  format: ResultExportFormat,
  source: Pick<ResultExportSource, "engine">,
): boolean {
  return (format === "sql-insert" || format === "sql-ddl") && sqlWrittenOnServer(source.engine).export;
}

/**
 * Hands `deliver` the file `built` is: at once where it is a file, once it settles where it is a promise of one (a SQL form
 * Studio's server writes), and never where it is or settles to null, a refusal its builder already told the person of.
 * The one place a shell's Export and Copy read a file that may arrive later, so a file the browser writes is still
 * handed over in the same turn as the click.
 */
export function withResultFile(
  built: ResultExportFile | null | Promise<ResultExportFile | null>,
  deliver: (file: ResultExportFile) => void,
): void {
  if (built instanceof Promise) {
    void built.then((file) => {
      if (file !== null) deliver(file);
    });
    return;
  }
  if (built !== null) deliver(built);
}

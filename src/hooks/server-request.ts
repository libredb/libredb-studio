import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import type { ServerRequestWriter, ServerRowActionWriter } from "@/hooks/use-tab-manager";
import { appFetch } from "@/lib/config/base-path";
import { answerOfForm } from "@/lib/db/sql-writing-answer";
import type { SqlWritingAnswer, SqlWritingInput } from "@/lib/db/types";
import { SQL_WRITING_BODY_MAX_BYTES, type ServerSqlWriter } from "@/lib/export/sql-export-chunks";
import type { TestDataRequestWriter } from "@/lib/test-data/values";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Posts `body` to `POST /api/db/objects/request` and answers the text the route wrote. Rejects with the route's
 * sentence where it refused, with the status where it answered no sentence, and where its body holds no text.
 */
async function requestedText(body: Record<string, unknown>): Promise<string> {
  const response = await appFetch("/api/db/objects/request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = (await response.json()) as { readonly error?: unknown; readonly text?: unknown };
  if (!response.ok) {
    throw new Error(
      typeof answer.error === "string" ? answer.error : `The object request failed with HTTP ${response.status}`,
    );
  }
  if (typeof answer.text !== "string") throw new Error("The object request answered no text.");
  return answer.text;
}

/**
 * The standalone shell's `writeServerRequest` for `connection`: posts the connection's payload (`buildConnectionPayload`,
 * a managed seed by id and anything else in full, as every db route is called), the request form, the object's path,
 * its columns, `namesKey: true` where the path names one key, and the object's `readRanges` where the scope states
 * them, to `POST /api/db/objects/request`, and answers the text the route wrote. It posts no read-only mode: the route
 * reads that from the connection it serves. Each column is posted as
 * its name and type alone, the record the route reads, since a column the tree holds carries more members at run time. Rejects with the route's sentence where it
 * refused, with the status where it answered no sentence, and where its body holds no text.
 */
export function httpServerRequestWriter(connection: DatabaseConnection): ServerRequestWriter {
  return (form, path, columns, scope) =>
    requestedText({
      ...buildConnectionPayload(connection),
      form,
      path,
      columns: columns.map(({ name, type }) => ({ name, type })),
      ...(scope.namesKey ? { namesKey: true } : {}),
      ...(scope.readRanges === undefined ? {} : { readRanges: scope.readRanges }),
    });
}

/**
 * The standalone shell's `writeServerRowAction` for `connection`: posts the connection's payload, the `rowAction` form,
 * the object's path, the action's id as `action` and the object's kind as `kind` to `POST /api/db/objects/request`,
 * and answers the text the route wrote. It posts no columns, key mark or read-only mode: a row action is written from
 * the path, the action and the kind, and the route reads the mode from the connection it serves. Rejects as
 * `httpServerRequestWriter` does.
 */
export function httpServerRowActionWriter(connection: DatabaseConnection): ServerRowActionWriter {
  return (path, action) =>
    requestedText({
      ...buildConnectionPayload(connection),
      form: "rowAction",
      path,
      action: action.id,
      kind: action.kind,
    });
}

/**
 * The standalone shell's writer of Generate Test Data's whole request for `connection`, for an engine whose provider
 * package writes it: posts the connection's payload, the `insert` form, the object's path, each column's name and type
 * alone, the row count as `rows` and the unique columns as `unique` to `POST /api/db/objects/request`, and answers the
 * text the route wrote. It posts no read-only mode: the route reads that from the connection it serves. Rejects as
 * `httpServerRequestWriter` does.
 */
export function httpServerTestDataWriter(connection: DatabaseConnection): TestDataRequestWriter {
  return (path, columns, { rows, unique }) =>
    requestedText({
      ...buildConnectionPayload(connection),
      form: "insert",
      path,
      columns: columns.map(({ name, type }) => ({ name, type })),
      rows,
      unique,
    });
}

/**
 * Posts `body` to `POST /api/db/sql-writing` and answers what the route wrote: a text, or values and binds, each held to
 * its form. Rejects with the route's sentence where it refused, with the status where it answered no sentence, and where
 * its body is of neither form.
 */
async function writtenSql(body: Record<string, unknown>): Promise<SqlWritingAnswer> {
  const response = await appFetch("/api/db/sql-writing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof answer.error === "string" ? answer.error : `The SQL writing request failed with HTTP ${response.status}`,
    );
  }
  if (typeof answer.text === "string") return { text: answer.text };
  const texts = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string");
  if (texts(answer.values) && texts(answer.binds)) return { values: answer.values, binds: answer.binds };
  throw new Error("The SQL writing request answered neither a text nor values and binds.");
}

/**
 * The standalone shell's writer of the SQL Studio's server writes with a provider package engine's own functions, for
 * `connection`: posts the connection's payload (`buildConnectionPayload`) and the input to `POST /api/db/sql-writing`,
 * and answers what the route wrote (`writtenSql`), read as the arm the input's form asks for (`answerOfForm`). Its byte budget for one input is the route's body bound less the
 * payload's share, so an export's row chunks (src/lib/export/sql-export-chunks.ts) fit the body the route reads.
 */
export function httpSqlWriter(connection: DatabaseConnection): ServerSqlWriter {
  const payload = buildConnectionPayload(connection);
  return {
    write: async <I extends SqlWritingInput>(input: I) =>
      answerOfForm(input.form as I["form"], await writtenSql({ ...payload, ...input })),
    inputBytes: SQL_WRITING_BODY_MAX_BYTES - new TextEncoder().encode(JSON.stringify(payload)).length,
  };
}

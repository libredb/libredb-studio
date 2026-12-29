/**
 * The result exports on a JSON document that arrived with the engine's own text (src/lib/results/json-texts.ts): the
 * files a database or a spreadsheet reads hold the numbers the engine sent, and the SQL INSERT, written in the browser
 * or by Studio's server, the engine's text itself, so a replay stores the document it was read from.
 */
import { describe, expect, test } from "bun:test";
import { answerOfForm } from "@/lib/db/sql-writing-answer";
import type { SqlWritingInput } from "@/lib/db/types";
import { buildResultExport, type ResultExportFormat, type ResultExportSource } from "@/lib/export/result-export";
import { buildResultFileWith, SQL_EXPORT_ROW_TOO_LARGE_SENTENCE } from "@/lib/export/sql-export-chunks";
import { writeEngineSql } from "@/lib/provider-host/server-sql-writing";
import { keepJsonTexts } from "@/lib/results/json-texts";
import { type EditableEngine, withSqlWritingFacts } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

const TEXT = '{"n": 9007199254740993, "s": "a\'b", "p": 0.10000000000000001}';
const EXACT = '{"n":9007199254740993,"s":"a\'b","p":0.10000000000000001}';

/** Three rows as a tab holds them: a document that arrived with its text, an ordinary one, and a mask in its place. */
function heldRows(text = TEXT): Record<string, unknown>[] {
  const document = { ...(JSON.parse(text) as object), n: "9007199254740993" };
  const rows = [
    { id: 1, doc: document },
    { id: 2, doc: { n: "9007199254740993" } },
    { id: 3, doc: "***" },
  ];
  const jsonTexts = [0, 2].map((row) => ({ row, column: 1, text }));
  return keepJsonTexts({ rows, fields: ["id", "doc"], rowCount: 3, executionTime: 1, jsonTexts }).rows;
}

const sourceOf = (engine: ResultExportSource["engine"], rows = heldRows()): ResultExportSource => ({
  rows,
  fields: ["id", "doc"],
  tabName: "docs",
  columnTypes: { id: "integer", doc: "jsonb" },
  engine,
});

describe("an export of a document that arrived with the engine's text", () => {
  const { engine } = plantedSqlEngine();
  const contentOf = (format: ResultExportFormat) => buildResultExport(format, sourceOf(engine)).content;

  test("the CSV, the Markdown table and the HTML table hold its numbers as the engine sent them", () => {
    const csv = contentOf("csv").split("\n");
    expect(csv[1]).toBe(`1,"${EXACT.replace(/"/g, '""')}"`);
    expect(csv[2]).toBe('2,"{""n"":""9007199254740993""}"');
    expect(csv[3]).toBe("3,***");
    expect(contentOf("markdown")).toContain(EXACT);
    expect(contentOf("html")).toContain(EXACT.replace(/"/g, "&quot;").replace(/'/g, "&#39;"));
  });

  test("an INSERT written in the browser holds the engine's text itself, and the JSON export the document as it arrived", () => {
    const lines = contentOf("sql-insert").split("\n");
    expect(lines[0]).toEndWith(`VALUES (1, '${TEXT.replace(/'/g, "''")}');`);
    expect(lines[1]).toEndWith(`VALUES (2, '{"n":"9007199254740993"}');`);
    expect(lines[2]).toEndWith("VALUES (3, '***');");
    expect(JSON.parse(contentOf("json"))[0].doc).toEqual({ n: "9007199254740993", s: "a'b", p: 0.1 });
  });

  /** A planted engine whose INSERT Studio's server writes, and its writer as the route runs it. */
  function writtenOnServer() {
    const planted = plantedSqlEngine({
      functions: { acmeTyped: () => null },
      edit: (editable: EditableEngine) => {
        withSqlWritingFacts(editable).export.typedLiteral = "acmeTyped";
      },
    });
    const inputs: SqlWritingInput[] = [];
    const write = async <I extends SqlWritingInput>(input: I) => {
      // As the route reads it: what crosses HTTP is JSON, which names no document.
      const sent = JSON.parse(JSON.stringify(input)) as I;
      inputs.push(sent);
      return answerOfForm(input.form as I["form"], writeEngineSql(planted.record, sent));
    };
    return { engine: planted.engine, inputs, write };
  }

  test("an INSERT written by Studio's server is the one the browser would write, from rows no larger than it may be sent", async () => {
    const { engine: written, inputs, write } = writtenOnServer();
    const source = sourceOf(written);
    const file = await buildResultFileWith("sql-insert", source, { write, inputBytes: 4_096 });
    expect(file.content).toBe(contentOf("sql-insert"));
    // The rows on screen are the person's, so nothing of them is replaced.
    expect(source.rows).toEqual(heldRows());

    // The CREATE TABLE reads a document's kind, never its numbers, so its row goes as it arrived.
    const ddl = await buildResultFileWith("sql-ddl", source, { write, inputBytes: 4_096 });
    expect(ddl.content).toBe(contentOf("sql-ddl"));

    // A row is measured as it is sent, so one whose text alone is past the bound is refused and never sent.
    inputs.length = 0;
    const spaced = `{"n": 9007199254740993,${" ".repeat(4_096)}"s": 1}`;
    const large = buildResultFileWith("sql-insert", sourceOf(written, heldRows(spaced)), { write, inputBytes: 4_096 });
    await expect(large).rejects.toThrow(SQL_EXPORT_ROW_TOO_LARGE_SENTENCE);
    expect(inputs).toEqual([]);
  });

  test("an INSERT written by Studio's server reads no row before its chunk, and copies only a row that has a text", async () => {
    const { engine: written, write } = writtenOnServer();
    const rows = [...heldRows(), ...Array.from({ length: 200 }, (_, n) => ({ id: n + 4, doc: { n } }))];
    let lastRead = false;
    const doc = { enumerable: true, get: () => ((lastRead = true), { n: 199 }) };
    Object.defineProperty(rows[rows.length - 1], "doc", doc);
    const readAtChunk: boolean[] = [];
    const sent: unknown[] = [];
    await buildResultFileWith("sql-insert", sourceOf(written, rows), {
      write: (input) => {
        readAtChunk.push(lastRead);
        sent.push(...(input as unknown as { rows: unknown[] }).rows);
        return write(input);
      },
      inputBytes: 2_048,
    });
    expect([readAtChunk[0], readAtChunk.at(-1)]).toEqual([false, true]);
    expect(sent.map((row, at) => row === rows[at])).toEqual(rows.map((_, at) => at !== 0));
  });
});

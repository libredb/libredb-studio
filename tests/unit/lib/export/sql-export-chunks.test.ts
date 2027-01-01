/**
 * The result export's file where its SQL forms may be written by Studio's server (src/lib/export/sql-export-chunks.ts):
 * an engine whose provider package names its own typed literal or type read from a sample has its SQL forms written by
 * the writer the shell hands, in row chunks under the body bound, joined into one file equal to one write of every row;
 * a shell that hands no writer is refused with a fixed sentence and nothing is written; every other engine and format
 * is written in the browser, as before.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts) and its writer is Studio's own server writer
 * (`writeEngineSql`), called in process, so the chunks are written exactly as the route writes them. Every marker is
 * generated at run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { answerOfForm } from "@/lib/db/sql-writing-answer";
import type { SqlWritingInput } from "@/lib/db/types";
import {
  buildResultFileWith,
  SQL_EXPORT_ROW_TOO_LARGE_SENTENCE,
  SQL_WRITER_UNAVAILABLE_SENTENCE,
  SqlExportUnavailableError,
} from "@/lib/export/sql-export-chunks";
import type { ResultExportSource } from "@/lib/export/result-export";
import { writeEngineSql } from "@/lib/provider-host/server-sql-writing";
import { type EditableEngine, withSqlWritingFacts } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

/** A planted engine whose package writes a typed literal of every text cell and skips a cell holding `skip`. */
function writingEngine(skip: string) {
  return plantedSqlEngine({
    functions: {
      acmeTyped: (value: unknown) => {
        if (value === skip) return { unwritable: "a value Acme reads no literal for" };
        return typeof value === "string" ? `ACME '${value}'` : null;
      },
    },
    edit: (engine: EditableEngine) => {
      withSqlWritingFacts(engine).export.typedLiteral = "acmeTyped";
    },
  });
}

describe("the server-written SQL export", () => {
  test("an export over the bound goes in row chunks whose concatenation equals one write", async () => {
    const skip = randomUUID();
    const planted = writingEngine(skip);
    const inputs: SqlWritingInput[] = [];
    const writer = async <I extends SqlWritingInput>(input: I) => {
      inputs.push(input);
      return answerOfForm(input.form as I["form"], writeEngineSql(planted.record, input));
    };
    const rows = Array.from({ length: 60 }, (_, index) => ({
      id: index,
      tag: index === 37 ? skip : `${randomUUID()}-${"x".repeat(index * 7)}`,
    }));
    // The fields are left out, so each chunk is sent the columns resolved over every row: the last row alone holds `note`.
    rows.push({ id: 60, tag: "last", note: "n" } as never);
    const source: ResultExportSource = { rows, fields: [], tabName: "acme_rows", engine: planted.engine };

    const whole = await buildResultFileWith("sql-insert", source, { write: writer, inputBytes: 64 * 1024 * 1024 });
    expect(inputs).toHaveLength(1);
    inputs.length = 0;
    const chunked = await buildResultFileWith("sql-insert", source, { write: writer, inputBytes: 2_048 });
    expect(inputs.length).toBeGreaterThan(5);
    expect(chunked).toEqual(whole);
    expect(whole?.content.split("\n")).toHaveLength(61);
    expect(whole?.content).toContain('-- Row 38 skipped: column "tag" holds a value Acme reads no literal for');
    expect(whole?.content.split("\n")[0]).toStartWith('INSERT INTO acme_rows ("id", "tag", "note") VALUES (0, ');
    // Every chunk is under the bound, and each carries the index of its first row and every column.
    let next = 0;
    for (const input of inputs) {
      if (input.form !== "export") throw new Error("a chunk of another form was written");
      expect(new TextEncoder().encode(JSON.stringify(input)).length).toBeLessThanOrEqual(2_048);
      expect(input.firstRow).toBe(next);
      expect(input.fields).toEqual(["id", "tag", "note"]);
      next += input.rows.length;
    }
    expect(next).toBe(rows.length);

    // The CREATE TABLE is written from each column's first value, one row of them, in one write.
    inputs.length = 0;
    const ddl = await buildResultFileWith(
      "sql-ddl",
      { ...source, columnTypes: { tag: "TEXT" } },
      { write: writer, inputBytes: 2_048 },
    );
    expect(inputs).toHaveLength(1);
    expect(ddl?.content).toBe('CREATE TABLE acme_rows (\n  "id" BIGINT,\n  "tag" TEXT,\n  "note" TEXT\n);');
  });

  test("a row larger than the bound is refused by name, and a shell with no writer is refused before anything is written", async () => {
    const planted = writingEngine(randomUUID());
    const source: ResultExportSource = {
      rows: [{ tag: "x".repeat(4_096) }],
      fields: ["tag"],
      tabName: "t",
      engine: planted.engine,
    };
    let writes = 0;
    const writer = async <I extends SqlWritingInput>(input: I) => {
      writes += 1;
      return answerOfForm(input.form as I["form"], writeEngineSql(planted.record, input));
    };
    await expect(buildResultFileWith("sql-insert", source, { write: writer, inputBytes: 1_024 })).rejects.toThrow(
      SQL_EXPORT_ROW_TOO_LARGE_SENTENCE,
    );
    await expect(buildResultFileWith("sql-ddl", source, undefined)).rejects.toThrow(SqlExportUnavailableError);
    await expect(buildResultFileWith("sql-insert", source, undefined)).rejects.toThrow(SQL_WRITER_UNAVAILABLE_SENTENCE);
    expect(writes).toBe(0);
    // Every other format of that engine is written in the browser, with no writer.
    expect((await buildResultFileWith("csv", source, undefined))?.extension).toBe("csv");
  });

  test("an engine whose SQL its package does not write is exported in the browser, the writer never asked", async () => {
    const planted = plantedSqlEngine();
    let writes = 0;
    const writer = async <I extends SqlWritingInput>(input: I) => {
      writes += 1;
      return answerOfForm(input.form as I["form"], { text: "" });
    };
    const file = await buildResultFileWith(
      "sql-insert",
      { rows: [{ a: "b" }], fields: ["a"], tabName: "t", engine: planted.engine },
      { write: writer, inputBytes: 1_024 },
    );
    expect(file?.content).toBe(`INSERT INTO t ("a") VALUES ('b');`);
    expect(writes).toBe(0);
  });

  /** A writer that serializes its input through JSON, as POST /api/db/sql-writing does. */
  function jsonWriter(planted: ReturnType<typeof writingEngine>, inputs: SqlWritingInput[] = []) {
    return async <I extends SqlWritingInput>(input: I) => {
      const sent = JSON.parse(JSON.stringify(input)) as I;
      inputs.push(sent);
      return answerOfForm(sent.form as I["form"], writeEngineSql(planted.record, sent));
    };
  }

  test("skips a row holding an invalid date in one chunk with the same comment the browser writes", async () => {
    const planted = writingEngine(randomUUID());
    const inputs: SqlWritingInput[] = [];
    const rows = [
      { id: 1, at: new Date("invalid") },
      { id: 2, at: new Date(0) },
    ];
    const file = await buildResultFileWith(
      "sql-insert",
      { rows, fields: ["id", "at"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted, inputs), inputBytes: 1e6 },
    );
    expect(file.content).toBe(
      [
        `-- Row 1 skipped: column "at" holds an invalid date, which ${planted.engine.id} has no literal for.`,
        `INSERT INTO t ("id", "at") VALUES (2, ACME '1970-01-01T00:00:00.000Z');`,
      ].join("\n"),
    );
    expect(inputs).toHaveLength(1);
    expect(file.content).not.toContain("NULL");
  });

  test("skips invalid-date rows across multiple chunks with their row numbers in the whole result", async () => {
    const skip = randomUUID();
    const planted = writingEngine(skip);
    const inputs: SqlWritingInput[] = [];
    const rows = Array.from({ length: 12 }, (_, index) => ({
      id: index,
      at: index === 0 || index === 5 || index === 11 ? new Date("invalid") : new Date(index * 1_000),
      tag: index === 8 ? skip : `row-${index}-${"x".repeat(40)}`,
    }));
    const file = await buildResultFileWith(
      "sql-insert",
      { rows, fields: ["id", "at", "tag"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted, inputs), inputBytes: 420 },
    );
    const lines = file.content.split("\n");
    expect(lines).toHaveLength(rows.length);
    expect(inputs.length).toBeGreaterThan(2);
    expect(lines[0]).toBe(
      `-- Row 1 skipped: column "at" holds an invalid date, which ${planted.engine.id} has no literal for.`,
    );
    expect(lines[5]).toBe(
      `-- Row 6 skipped: column "at" holds an invalid date, which ${planted.engine.id} has no literal for.`,
    );
    expect(lines[8]).toBe(
      `-- Row 9 skipped: column "tag" holds a value Acme reads no literal for, ` +
        `which ${planted.engine.id} has no literal for.`,
    );
    expect(lines[11]).toBe(
      `-- Row 12 skipped: column "at" holds an invalid date, which ${planted.engine.id} has no literal for.`,
    );
    expect(file.content).not.toContain("-- No rows to export.");
    expect(file.content).not.toContain("NULL");
    for (const input of inputs) {
      if (input.form !== "export") throw new Error("a chunk of another form was written");
      expect(input.rows.length).toBeGreaterThan(0);
    }
  });

  test("skips every row without calling the writer when all rows hold an invalid date", async () => {
    const planted = writingEngine(randomUUID());
    const inputs: SqlWritingInput[] = [];
    const rows = [{ at: new Date("invalid") }, { at: new Date("invalid") }];
    const file = await buildResultFileWith(
      "sql-insert",
      { rows, fields: ["at"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted, inputs), inputBytes: 1e6 },
    );
    expect(inputs).toHaveLength(0);
    expect(file.content).toBe(
      [
        `-- Row 1 skipped: column "at" holds an invalid date, which ${planted.engine.id} has no literal for.`,
        `-- Row 2 skipped: column "at" holds an invalid date, which ${planted.engine.id} has no literal for.`,
      ].join("\n"),
    );
  });

  test("leaves an invalid date nested inside a JSON value as null, as the browser export does", async () => {
    const planted = writingEngine(randomUUID());
    const rows = [{ id: 1, meta: { at: new Date("invalid") } }];
    const file = await buildResultFileWith(
      "sql-insert",
      { rows, fields: ["id", "meta"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted), inputBytes: 1e6 },
    );
    expect(file.content).toBe(`INSERT INTO t ("id", "meta") VALUES (1, '{"at":null}');`);
  });

  test("types a column named __proto__ from its first value in a server-written CREATE TABLE", async () => {
    const planted = writingEngine(randomUUID());
    const numberInputs: SqlWritingInput[] = [];
    const numberRow = JSON.parse('{"id":1,"__proto__":10}') as Record<string, unknown>;
    const numberDdl = await buildResultFileWith(
      "sql-ddl",
      { rows: [numberRow], fields: ["id", "__proto__"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted, numberInputs), inputBytes: 1e6 },
    );
    expect(numberDdl.content).toBe('CREATE TABLE t (\n  "id" BIGINT,\n  "__proto__" BIGINT\n);');
    if (numberInputs[0]?.form !== "export") throw new Error("expected an export request");
    expect(Object.hasOwn(numberInputs[0].rows[0], "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(numberInputs[0].rows[0])).toBe(Object.prototype);

    const plainObjectInputs: SqlWritingInput[] = [];
    const plainObjectRow = JSON.parse('{"id":1,"__proto__":{"a":1}}') as Record<string, unknown>;
    const plainObjectDdl = await buildResultFileWith(
      "sql-ddl",
      { rows: [plainObjectRow], fields: ["id", "__proto__"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted, plainObjectInputs), inputBytes: 1e6 },
    );
    expect(plainObjectDdl.content).toBe('CREATE TABLE t (\n  "id" BIGINT,\n  "__proto__" TEXT\n);');
    if (plainObjectInputs[0]?.form !== "export") throw new Error("expected an export request");
    expect(Object.hasOwn(plainObjectInputs[0].rows[0], "__proto__")).toBe(true);
    expect(plainObjectInputs[0].rows[0]["__proto__"]).toEqual({ a: 1 });
    expect(Object.getPrototypeOf(plainObjectInputs[0].rows[0])).toBe(Object.prototype);

    const binaryInputs: SqlWritingInput[] = [];
    const binaryRow = JSON.parse('{"id":1,"__proto__":{"type":"Buffer","data":[1,2]}}') as Record<string, unknown>;
    const binaryDdl = await buildResultFileWith(
      "sql-ddl",
      { rows: [binaryRow], fields: ["id", "__proto__"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted, binaryInputs), inputBytes: 1e6 },
    );
    expect(binaryDdl.content).toBe('CREATE TABLE t (\n  "id" BIGINT,\n  "__proto__" BLOB\n);');
    if (binaryInputs[0]?.form !== "export") throw new Error("expected an export request");
    expect(Object.hasOwn(binaryInputs[0].rows[0], "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(binaryInputs[0].rows[0])).toBe(Object.prototype);
  });

  test("skips an invalid date when picking the sample value for a server-written CREATE TABLE", async () => {
    const planted = writingEngine(randomUUID());
    const inputs: SqlWritingInput[] = [];
    const rows = [
      { id: 1, at: new Date("invalid") },
      { id: 2, at: new Date(0) },
    ];
    const ddl = await buildResultFileWith(
      "sql-ddl",
      { rows, fields: ["id", "at"], tabName: "t", engine: planted.engine },
      { write: jsonWriter(planted, inputs), inputBytes: 1e6 },
    );
    if (inputs[0]?.form !== "export") throw new Error("expected an export request");
    expect(inputs[0].rows[0]).toEqual({ id: 1, at: "1970-01-01T00:00:00.000Z" });
    expect(ddl.content).toBe('CREATE TABLE t (\n  "id" BIGINT,\n  "at" TEXT\n);');
  });
});

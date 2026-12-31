/**
 * The JSON texts of a provider package's page (src/lib/api/json-texts.ts): the engine's own text of each cell that is a
 * JSON document whose parse changed a number, answered beside the rows it belongs to by the editor's page body
 * (`packagePageBody`), a script's unit and a read-only statement, and counted in the bytes a page may hold.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { encodedRowBytes, envReader, PAGE_MAX_BYTES, rowsSource } from "@libredb/provider-sdk/calls";
import { packagePage, packagePageBody, type PackagePage } from "@/lib/api/editor-query";
import { VALUE_ROWS } from "@/lib/api/page-rows";
import { entryConsoleTarget } from "@/lib/api/session-target";
import type { CachedSession } from "@/lib/db/factory";
import type { EngineConnection } from "@/lib/db/server-catalog";
import type { PageRecord } from "@/lib/provider-host/core/console";
import { splitExecutionUnits } from "@/lib/sql/statement-splitter";
import type { JsonCellText, QueryResult } from "@/lib/types";
import { committedPackageGrammar } from "../../../helpers/committed-package-catalog";
import { valuePage } from "../../../helpers/package-cells";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

const COLUMNS = [{ name: "id" }, { name: "doc" }];
const TEXT = '{"n": 9007199254740993}';
const DOCUMENT = { n: "9007199254740993" };
const scrub = { type: undefined, forms: [] };

/** A page record holding `rows` and stating `jsonTexts`, every row the package answered unless `over` says otherwise. */
function pageRecord(
  rows: readonly (readonly unknown[])[],
  jsonTexts: Iterable<JsonCellText> | undefined,
  over: Partial<PageRecord> = {},
): PageRecord {
  const bytes = rows.reduce((sum, row) => sum + encodedRowBytes(row.map((cell) => cell ?? null)), 0);
  return {
    kind: "page",
    page: { rows, bytes, end: "done" },
    resultCount: 1,
    rowCount: rows.length,
    ...(jsonTexts === undefined ? {} : { jsonTexts }),
    pageApplied: false,
    executionTimeMs: 1,
    warnings: [],
    release: () => {},
    ...over,
  };
}

/** The editor's page body of `record` under `page`. */
function editorBody(record: PageRecord, page: Partial<PackagePage> = {}) {
  const asked = { limit: 100, offset: 0, holds: 100, nextPage: true, ...page };
  return packagePageBody(record, valuePage(record, COLUMNS), asked, "code-only", scrub, "/api/db/query").body;
}

/** One document cell whose row with its text takes `share` of a page: the document half of it, the text the other. */
const filling = (share: number): readonly [{ s: string }, string] => {
  const s = "x".repeat(Math.floor((PAGE_MAX_BYTES * share) / 2));
  return [{ s }, `{"s":"${s}"}`];
};

describe("the JSON texts of the editor's page", () => {
  test("a page answers the text of each of its document cells that has one, and no member where none has", () => {
    const texts = [
      { row: 0, column: 1, text: "[0.33333333333333333333]" },
      { row: 1, column: 1, text: TEXT },
    ];
    const rows = [
      [1, [1 / 3]],
      [2, DOCUMENT],
      [3, { p: 19.9 }],
    ];
    const body = editorBody(pageRecord(rows, texts));
    expect(body.jsonTexts).toEqual(texts);
    expect(body.rows).toEqual([
      { id: 1, doc: [1 / 3] },
      { id: 2, doc: DOCUMENT },
      { id: 3, doc: { p: 19.9 } },
    ]);
    expect(body.pagination).toMatchObject({ hasMore: false, wasLimited: false, totalReturned: 3 });

    const plain = editorBody(pageRecord(rows, undefined));
    expect("jsonTexts" in plain).toBe(false);
    expect({ ...body, jsonTexts: undefined }).toEqual({ ...plain, jsonTexts: undefined });
  });

  test("the texts are counted with the rows by what holds them, and said to whoever asked", () => {
    const record = pageRecord([[1, DOCUMENT]], [{ row: 0, column: 1, text: TEXT }]);
    const read = valuePage(record, COLUMNS);
    const counted: [rows: number, beside: number][] = [];
    const rows = {
      ...read.rows,
      first(count: number, beside: number) {
        counted.push([count, beside]);
        return read.rows.first(count, beside);
      },
    };
    const page = { limit: 100, offset: 0, holds: 100, nextPage: true };

    const { textBytes } = packagePage(record, { ...read, rows }, page, []);

    expect(textBytes).toBeGreaterThanOrEqual(TEXT.length);
    expect(counted).toEqual([[1, textBytes]]);
  });

  test("the row read only to prove a next page, and a row the page never held, send no text", () => {
    const texts = [0, 1, 2, 9].map((row) => ({ row, column: 1, text: TEXT }));
    const record = pageRecord(
      [1, 2, 3].map((id) => [id, DOCUMENT]),
      texts,
    );
    const body = editorBody(record, { limit: 2, holds: 2 });
    expect(body.rows).toHaveLength(2);
    expect(body.jsonTexts).toEqual(texts.slice(0, 2));
    expect(body.pagination).toMatchObject({ hasMore: true, wasLimited: true });
  });

  test("a page ends before the row that would take it past its bytes together with its text, and says it is cut", () => {
    const [document, text] = filling(0.4);
    const rows = [1, 2, 3].map((id) => [id, document]);
    const texts = [0, 1, 2].map((row) => ({ row, column: 1, text }));
    // Control: the rows alone are far within a page.
    expect(editorBody(pageRecord(rows, undefined)).rows).toHaveLength(3);

    const body = editorBody(pageRecord(rows, texts));
    expect(body.rows.map((row) => row.id)).toEqual([1, 2]);
    expect(body.jsonTexts?.map(({ row }) => row)).toEqual([0, 1]);
    expect(body.rowCount).toBe(2);
    expect(body.pagination).toMatchObject({ hasMore: true, wasLimited: true, totalReturned: 2 });
    // Every row it holds has its text, so nothing is said of one left out.
    expect("warnings" in body).toBe(false);
    expect(Buffer.byteLength(JSON.stringify({ rows: body.rows, jsonTexts: body.jsonTexts }))).toBeLessThan(
      PAGE_MAX_BYTES,
    );
  });

  test("a page that its rows and their texts fill to the last byte holds every one of them", () => {
    const [document, text] = filling(0.4);
    const rows = [1, 2, 3].map((id) => [id, document]);
    const texts = [0, 1, 2].map((row) => ({ row, column: 1, text }));
    // Each text as the answer holds it, and the comma after it.
    const taken = 2 * (encodedRowBytes(rows[0]) + JSON.stringify(texts[0]).length + 1);
    const longer = (by: number) => [texts[0], { ...texts[1], text: `${" ".repeat(by)}${text}` }, texts[2]];

    expect(editorBody(pageRecord(rows, longer(PAGE_MAX_BYTES - taken))).rows).toHaveLength(2);
    expect(editorBody(pageRecord(rows, longer(PAGE_MAX_BYTES - taken + 1))).rows).toHaveLength(1);
  });

  test("a page whose next page cannot be asked for keeps every text where they fill it to the last byte, and none past it", () => {
    const [document, text] = filling(0.3);
    const rows = [
      [1, document],
      [2, document],
      [3, DOCUMENT],
    ];
    const bodyOf = (jsonTexts: readonly JsonCellText[]) =>
      editorBody(pageRecord(rows, jsonTexts), { holds: Number.MAX_SAFE_INTEGER, nextPage: false });
    const entry = (row: number, by = 0) => ({ row, column: 1, text: `${" ".repeat(by)}${text}` });
    // The rows, and each text as the answer holds it with the comma after it.
    const taken = rows.reduce((sum, row) => sum + encodedRowBytes(row), 0) + 2 * (JSON.stringify(entry(0)).length + 1);
    const filled = (by: number) => [entry(0), entry(1, PAGE_MAX_BYTES - taken + by)];

    const exact = bodyOf(filled(0));
    expect(exact.rows).toHaveLength(3);
    expect(exact.jsonTexts).toEqual(filled(0));
    expect("warnings" in exact).toBe(false);

    // One byte more, or one more text after the last byte, and the result goes without any, and says so.
    for (const jsonTexts of [filled(1), [...filled(0), { row: 2, column: 1, text: TEXT }]]) {
      const over = bodyOf(jsonTexts);
      expect(over.rows).toHaveLength(3);
      expect("jsonTexts" in over).toBe(false);
      expect(over.warnings).toHaveLength(1);
    }
  });

  test("both documents of a row count, and the row read only to prove a next page does not", () => {
    const [document, text] = filling(0.4);
    const columns = [...COLUMNS, { name: "other" }];
    const rows = [1, 2, 3].map((id) => [id, document, { n: 1 }]);
    // Each row takes 0.6 of a page with both its texts and 0.4 with one.
    const texts = [0, 1].flatMap((row) => [1, 2].map((column) => ({ row, column, text })));
    const page = { limit: 2, offset: 0, holds: 2, nextPage: true };
    const bodyOf = (jsonTexts: readonly JsonCellText[]) => {
      const record = pageRecord(rows, jsonTexts);
      return packagePageBody(record, valuePage(record, columns), page, "code-only", scrub, "/api/db/query").body;
    };
    expect(bodyOf(texts).rows).toHaveLength(1);
    expect(bodyOf(texts).jsonTexts).toEqual(texts.slice(0, 2));

    // All three rows with a text each pass a page, and the two the page answers do not.
    const single = [0, 1, 2].map((row) => ({ row, column: 1, text }));
    expect(bodyOf(single).rows).toHaveLength(2);
    expect(bodyOf(single).jsonTexts).toEqual(single.slice(0, 2));
  });

  test("a page whose next page cannot be asked for answers every row, and goes without its texts where both pass a page", () => {
    const [document, text] = filling(0.4);
    const bodyOf = (count: number, over: Partial<PageRecord> = {}) => {
      const places = Array.from({ length: count }, (_, row) => row);
      const texts = places.map((row) => ({ row, column: 1, text }));
      const rows = places.map((id) => [id, document]);
      return editorBody(pageRecord(rows, texts, over), { holds: Number.MAX_SAFE_INTEGER, nextPage: false });
    };
    const fitting = bodyOf(2);
    expect(fitting.jsonTexts).toHaveLength(2);
    expect("warnings" in fitting).toBe(false);

    const large = bodyOf(3, { warnings: [{ message: "a package's own" }] });
    expect(large.rows.map((row) => row.id)).toEqual([0, 1, 2]);
    expect(large.rowCount).toBe(3);
    expect("jsonTexts" in large).toBe(false);
    expect(large.pagination).toMatchObject({ hasMore: false, wasLimited: false, totalReturned: 3 });
    // The package's warnings first, then Studio's own.
    expect(large.warnings).toHaveLength(2);
    expect(large.warnings?.[1]).toEqual({
      message:
        "This result is too large to carry the engine's own text of its JSON documents, so in them an integer past 2^53 is shown and exported as a string, and a number of more digits than a double keeps is rounded.",
    });
  });

  test("no more texts are made than an answer can carry", () => {
    const [document, text] = filling(0.2);
    const rows = Array.from({ length: 8 }, (_, id) => [id, document]);
    let made = 0;
    const textsOf = (written: string) => ({
      *[Symbol.iterator]() {
        for (const row of rows.keys()) {
          made += 1;
          yield { row, column: 1, text: written };
        }
      },
    });
    // The rows take a little over 0.8 of a page, so the second text of 0.1 passes it, and no later one is made.
    const body = editorBody(pageRecord(rows, textsOf(text)), { nextPage: false });
    expect("jsonTexts" in body).toBe(false);
    expect(made).toBe(2);

    // A row past the page ends the walk.
    made = 0;
    expect(editorBody(pageRecord(rows, textsOf(text)), { limit: 2, holds: 2 }).jsonTexts).toHaveLength(2);
    expect(made).toBe(3);

    // So does the text with which the texts alone pass a page, here the fourth of 0.3, where a next page can be asked for.
    made = 0;
    const small = rows.map(([id]) => [id, DOCUMENT]);
    expect(editorBody(pageRecord(small, textsOf(text.repeat(3)))).jsonTexts).toHaveLength(3);
    expect(made).toBe(4);
  });

  test("a first row that no page can hold with its text is answered without it, so the next page starts after it", () => {
    const [document, text] = filling(1.2);
    const rows = [
      [1, document],
      [2, DOCUMENT],
    ];
    const texts = [
      { row: 0, column: 1, text },
      { row: 1, column: 1, text: TEXT },
    ];
    const body = editorBody(pageRecord(rows, texts));
    expect(body.rows.map((row) => row.id)).toEqual([1]);
    expect("jsonTexts" in body).toBe(false);
    expect(body.warnings).toHaveLength(1);
    expect(body.pagination).toMatchObject({ hasMore: true, wasLimited: true, totalReturned: 1 });
  });

  test("an empty page that lists a text answers none", () => {
    const body = editorBody(pageRecord([], [{ row: 0, column: 1, text: TEXT }]));
    expect(body.rows).toEqual([]);
    expect("jsonTexts" in body).toBe(false);
    expect(body.pagination).toMatchObject({ hasMore: false, wasLimited: false });
  });

  test("a row that lacks a member is measured with its text as one that holds null there", () => {
    const [document, text] = filling(0.6);
    const rows = [
      [undefined, document],
      [2, document],
    ];
    const texts = [0, 1].map((row) => ({ row, column: 1, text }));
    const body = editorBody(pageRecord(rows, texts, { sparseRows: true }));
    expect(body.rows).toEqual([{ doc: document }]);
    expect(body.jsonTexts).toEqual(texts.slice(0, 1));
  });
});

describe("the JSON texts of a script's unit", () => {
  const rows = [
    [1, DOCUMENT],
    [2, null],
  ];
  const texts = [{ row: 0, column: 1, text: TEXT }];

  /** What both a unit of a script and a unit inside a transaction answer for `record`. */
  function unitResults(record: PageRecord): QueryResult[] {
    const [unit] = splitExecutionUnits("SELECT * FROM t", committedPackageGrammar("provider-postgres", "postgres"));
    if (unit === undefined) throw new Error("the splitter answered no unit");
    const entry = {
      opened: { session: {}, env: envReader([], () => undefined) },
      engine: plantedSqlEngine().record,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    const target = entryConsoleTarget(entry, { id: randomUUID() } as unknown as EngineConnection);
    const read = { rows: 500 };
    return [
      target.scriptUnit({ unit, read, rows: VALUE_ROWS, scrub, route: "json-texts-test" }),
      target.transactionScriptUnit({ unit, read, rows: VALUE_ROWS }),
    ].map((form) => {
      const answer = { results: [rowsSource(COLUMNS, [])], warnings: [], executionTimeMs: 0, pageApplied: false };
      form.pumpLimits(answer);
      return form.answered(record).body;
    });
  }

  test("a script's unit answers its texts, and no member where it has none", () => {
    for (const result of unitResults(pageRecord(rows, texts))) {
      expect(result.jsonTexts).toEqual(texts);
      expect(result.rows).toEqual([
        { id: 1, doc: DOCUMENT },
        { id: 2, doc: null },
      ]);
    }
    for (const result of unitResults(pageRecord(rows, undefined))) expect("jsonTexts" in result).toBe(false);
  });

  test("a unit whose rows and texts together pass a page's bytes answers every row and no text, and says so", () => {
    const [document, text] = filling(0.6);
    const large = [1, 2].map((id) => [id, document]);
    const largeTexts = [0, 1].map((row) => ({ row, column: 1, text }));
    for (const result of unitResults(pageRecord(large, largeTexts))) {
      expect(result.rows).toHaveLength(2);
      expect("jsonTexts" in result).toBe(false);
      expect(result.warnings).toHaveLength(1);
    }
  });
});

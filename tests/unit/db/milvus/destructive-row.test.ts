/**
 * Milvus's row of the confirmation gate's vocabulary: the describe moved whole out of the shared test
 * tests/unit/db/destructive-commands.test.ts, with its docblock, title, its tests' titles, inputs and assertions kept,
 * and the file-local `rowAsks` it reads copied. The rules over every row stay in that file: its title over the rows
 * that declare a refusal and a bound, and the stand-in vocabulary describes. Milvus's switch removes
 * tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import { milvusRefusal } from "@/lib/db/providers/vector/milvus/guard";
import { MILVUS_CONSOLE } from "@/lib/db/providers/vector/milvus/routes";
import { rowNamesAsked } from "@/lib/db/statement-language-row";
import type { DatabaseType } from "@/lib/types";
import {
  consoleTextByteLimit,
  statementRefusal,
  typeStatementLanguageRow,
  vocabularySendsToModel,
} from "../../../helpers/browser-gate-by-type";

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

/**
 * Milvus's row (vector-family spec 5.7, E10): the provider's own guard.ts decides, a v1 request only reads, so no
 * operation asks, the row keeps every statement from the AI analysis, and the editor refuses what guard.ts refuses,
 * before the lexer, past the dialect's own byte bound.
 */
describe("the milvus row", () => {
  const READ = 'POST /v2/vectordb/entities/query\n{"collectionName": "docs_int64", "filter": "seq > 1", "limit": 5}';
  const WRITE = 'POST /v2/vectordb/entities/insert\n{"collectionName": "docs_int64", "data": [{"seq": 1}]}';

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.milvus;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    // guard.ts answers the route's class, and no class a v1 route has is a destructive operation.
    expect(row?.read(READ)).toEqual(["read"]);
    expect(row?.operations.has("read")).toBe(false);
    expect(rowAsks(READ, "milvus")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("keeps every statement from the AI analysis", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.milvus?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("milvus")).toBe(false);
  });

  test("refuses with guard.ts's verdict, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.milvus?.refuse).toBe(milvusRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.milvus?.maxTextBytes).toBe(MILVUS_CONSOLE.maxTextBytes);
    expect(consoleTextByteLimit("milvus")).toBe(1_048_576);
    expect(statementRefusal(WRITE, "milvus")).toBe(milvusRefusal(WRITE));
    expect(statementRefusal(WRITE, "milvus")).toBeDefined();
    expect(statementRefusal(READ, "milvus")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before guard.ts reads it", () => {
    const over = `# ${"x".repeat(MILVUS_CONSOLE.maxTextBytes)}\n${READ}`;
    expect(statementRefusal(over, "milvus")).toContain(`over the ${MILVUS_CONSOLE.maxTextBytes}-byte limit`);
  });
});

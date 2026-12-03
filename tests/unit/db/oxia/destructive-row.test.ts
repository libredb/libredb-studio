/**
 * Oxia's row of the confirmation gate's vocabulary: the describe moved whole out of the shared test
 * tests/unit/db/destructive-commands.test.ts, with its docblock, title, its tests' titles, inputs and assertions kept,
 * and the file-local `rowAsks` it reads copied. The rules over every row stay in that file: its title over the rows
 * that declare a refusal and a bound, and the stand-in vocabulary describes (a row that decides alone, its refusal and
 * its byte bound before the refusal). Oxia's switch ports or retires each title here through its case table.
 */
import { describe, expect, test } from "bun:test";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import { rowNamesAsked } from "@/lib/db/statement-language-row";
import { OXIA_MAX_TEXT_BYTES } from "@/lib/languages/oxiacli/constants";
import { OXIA_DESTRUCTIVE_OPERATIONS, oxiaRefusal, readOxiaOperations } from "@/lib/languages/oxiacli/guard";
import type { DatabaseType } from "@/lib/types";
import {
  consoleTextByteLimit,
  isDangerousQuery,
  statementRefusal,
  typeStatementLanguageRow,
  vocabularySendsToModel,
} from "../../../helpers/browser-gate-by-type";

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

/**
 * Oxia's row (SB2-4.2; O10, C17): the provider's own guard.ts reads the text with the parser the provider runs, v1
 * only reads, so nothing asks, the row keeps every statement from the AI analysis, and the editor refuses what
 * guard.ts refuses, past the dialect's own byte bound.
 */
describe("the oxia row", () => {
  const READ = "get /a";
  const WRITE = "put /a b";

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.oxia;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations).toBe(OXIA_DESTRUCTIVE_OPERATIONS);
    expect(row?.operations.size).toBe(0);
    expect(row?.read).toBe(readOxiaOperations);
    expect(row?.read(READ)).toEqual(["get"]);
    expect(rowAsks(READ, "oxia")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("never reads a key spelled like SQL as SQL", () => {
    expect(isDangerousQuery("get /delete/from", "oxia")).toBe(false);
    expect(isDangerousQuery("list --key-min /drop/table --key-max /drop/tablf", "oxia")).toBe(false);
    // A shell-escaped quote a SQL span reader would read as an unterminated string, and prompt on (the oxia
    // module's `readsSqlText: false`): the SQL half answers true, the oxia row false.
    const escapedQuote = "get /it\\'s";
    expect(isDangerousQuery(escapedQuote, "postgres")).toBe(true);
    expect(isDangerousQuery(escapedQuote, "oxia")).toBe(false);
  });

  test("keeps every statement from the AI analysis (SEC-05)", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.oxia?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("oxia")).toBe(false);
  });

  test("refuses a write with guard.ts's browser sentence, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.oxia?.refuse).toBe(oxiaRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.oxia?.maxTextBytes).toBe(OXIA_MAX_TEXT_BYTES);
    expect(consoleTextByteLimit("oxia")).toBe(65_536);
    expect(oxiaRefusal(WRITE)).toBeDefined();
    expect(statementRefusal(WRITE, "oxia")).toBe(oxiaRefusal(WRITE));
    expect(statementRefusal(READ, "oxia")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before guard.ts reads it", () => {
    const over = `get /${"x".repeat(OXIA_MAX_TEXT_BYTES - 4)}`;
    expect(Buffer.byteLength(over, "utf8")).toBe(OXIA_MAX_TEXT_BYTES + 1);
    expect(statementRefusal(over, "oxia")).toContain(`over the ${OXIA_MAX_TEXT_BYTES}-byte limit`);
  });
});

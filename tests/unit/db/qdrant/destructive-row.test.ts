/**
 * Qdrant's row of the confirmation gate's vocabulary: the describe moved whole out of the shared test
 * tests/unit/db/destructive-commands.test.ts, with its docblock, title, its tests' titles, inputs and assertions kept,
 * and the file-local `rowAsks` it reads copied. The rules over every row stay in that file: its title over the rows
 * that declare a refusal and a bound, and the stand-in vocabulary describes. Qdrant's switch removes
 * tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import { qdrantRefusal } from "@/lib/db/providers/vector/qdrant/guard";
import { QDRANT_CONSOLE } from "@/lib/db/providers/vector/qdrant/routes";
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
 * Qdrant's row (vector-family spec 6.7): the provider's own guard.ts decides, a v1 request only reads, so no
 * operation asks, the row keeps every statement from the AI analysis, and the editor refuses what guard.ts refuses,
 * before the lexer, past the dialect's own byte bound.
 */
describe("the qdrant row", () => {
  const READ = 'POST /collections/docs/points/scroll\n{"limit": 5, "with_payload": true}';
  const WRITE = 'PUT /collections/docs/points\n{"points": [{"id": 1, "vector": [0.1, 0.2]}]}';

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    // guard.ts answers the route's class, and no class a v1 route has is a destructive operation.
    expect(row?.read(READ)).toEqual(["read"]);
    expect(row?.operations.has("read")).toBe(false);
    expect(rowAsks(READ, "qdrant")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("keeps every statement from the AI analysis (vector-family spec 4.4)", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("qdrant")).toBe(false);
  });

  test("refuses with guard.ts's verdict, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant?.refuse).toBe(qdrantRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant?.maxTextBytes).toBe(QDRANT_CONSOLE.maxTextBytes);
    expect(consoleTextByteLimit("qdrant")).toBe(1_048_576);
    expect(statementRefusal(WRITE, "qdrant")).toBe(qdrantRefusal(WRITE));
    expect(statementRefusal(WRITE, "qdrant")).toBeDefined();
    expect(statementRefusal(READ, "qdrant")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before guard.ts reads it", () => {
    const over = `# ${"x".repeat(QDRANT_CONSOLE.maxTextBytes)}\n${READ}`;
    expect(statementRefusal(over, "qdrant")).toContain(`over the ${QDRANT_CONSOLE.maxTextBytes}-byte limit`);
  });
});

/**
 * Kubernetes' row of the destructive-command vocabulary: describe "the kubernetes row", with its docblock, moved out of
 * the shared test tests/unit/db/destructive-commands.test.ts with its titles, inputs, assertions and comments kept, and
 * the file-local `rowAsks` it reads copied. The rules over every row stay in that file on its other rows. Kubernetes'
 * switch ports or removes tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import { rowNamesAsked } from "@/lib/db/statement-language-row";
import { KUBECTL_MAX_TEXT_BYTES } from "@/lib/languages/kubectl/commands";
import { kubectlRefusal } from "@/lib/languages/kubectl/guard";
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
 * Kubernetes's row: the console's own parser reads the text, so what the editor refuses and what the provider
 * refuses are one parse; v1 only reads, so nothing asks; no statement is posted for an AI analysis.
 */
describe("the kubernetes row", () => {
  const READ = "kubectl get pods -n shop";
  const WRITE = "kubectl delete pod web -n shop";

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.kubernetes;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    expect(row?.read(READ)).toEqual([]);
    expect(rowAsks(WRITE, "kubernetes")).toBe(false);
    expect(isDangerousQuery("kubectl get configmap drop-table -n delete", "kubernetes")).toBe(false);
    expect(vocabularySendsToModel("kubernetes")).toBe(false);
  });

  test("refuses with the console parser's sentence, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.kubernetes?.refuse).toBe(kubectlRefusal);
    expect(consoleTextByteLimit("kubernetes")).toBe(KUBECTL_MAX_TEXT_BYTES);
    expect(statementRefusal(WRITE, "kubernetes")).toBe(kubectlRefusal(WRITE));
    expect(statementRefusal(WRITE, "kubernetes")).toContain("it is not read-only");
    expect(statementRefusal("kubectl get pods --token=abc", "kubernetes")).toBe(
      "The flag --token is refused: the connection decides this. Nothing was sent.",
    );
    expect(statementRefusal(READ, "kubernetes")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before the parser reads it", () => {
    const over = `${READ} # ${"x".repeat(KUBECTL_MAX_TEXT_BYTES)}`.slice(0, KUBECTL_MAX_TEXT_BYTES + 1);
    expect(statementRefusal(over, "kubernetes")).toBe(
      "The statement is 65537 bytes in UTF-8, over the 65536-byte limit for this connection type. Shorten it to run it.",
    );
  });
});

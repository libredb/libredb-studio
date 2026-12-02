/**
 * MTConnect's execution context case: "the execution context rides along to mtconnect" of the shared test
 * tests/isolated/factory.test.ts ("createDatabaseProvider"), moved here with its title, describe path, inputs and
 * assertions kept, and the budget that file reads (`AGENT_BUDGET`) copied. The connection is built here with only the
 * fields the case reads, and no credential, since MTConnect takes none; the real factory builds it, as nothing connects
 * and MTConnect reads no native driver. The rule that the factory hands every provider its execution context stays in
 * that file, on the other engines' "rides along" cases. MTConnect's switch ports or retires tests/unit/db/mtconnect/
 * whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { DatabaseConnection, ReadOnlyStatementBudget } from "@/lib/db/types";

/** Enforcement caps for the agent-profile assertions below. */
const AGENT_BUDGET: ReadOnlyStatementBudget = {
  statementTimeoutMs: 5_000,
  maxResultRows: 100,
  maxResultBytes: 64 * 1024,
};

describe("createDatabaseProvider", () => {
  test("the execution context rides along to mtconnect: queryReadOnly answers only under the agent profile", async () => {
    const conn: DatabaseConnection = {
      id: "test-mtconnect",
      name: "Test mtconnect",
      type: "mtconnect",
      host: "127.0.0.1",
      port: 5000,
      createdAt: new Date(),
    };
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // Neither is connected, so only the context tells the two apart: the editor's refusal comes before the connection
    // check, and the profiled handle meets the connection check.
    await expect(editor.queryReadOnly("/current", AGENT_BUDGET)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    await expect(profiled.queryReadOnly("/current", AGENT_BUDGET)).rejects.toThrow("Provider is not connected");
  });
});

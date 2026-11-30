/**
 * A libSQL provider built through the factory carries the execution context it was built with: `queryReadOnly` answers
 * only on a handle opened under the agent read-only profile. Built from the census connection
 * (tests/helpers/census-connection.ts), with a transport in place of a connection, so nothing is dialled.
 */
import { expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { ReadOnlyStatementBudget } from "@/lib/db/types";
import { censusConnection } from "../../../helpers/census-connection";

const AGENT_BUDGET: ReadOnlyStatementBudget = {
  statementTimeoutMs: 5_000,
  maxResultRows: 100,
  maxResultBytes: 64 * 1024,
};

test("the execution context rides along to libsql: queryReadOnly answers only under the agent profile", async () => {
  const conn = { ...censusConnection("libsql"), port: 18081, password: crypto.randomUUID() };
  const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
  const editor = await createDatabaseProvider(conn);
  if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
  // A transport in place of a connection, answering one row, so only the context tells the two apart.
  const sent: string[] = [];
  const transport = {
    kind: "hrana-http",
    execute: async (sql: string) => {
      sent.push(sql);
      return {
        rows: [{ x: 1 }],
        fieldNames: ["x"],
        columnTypes: {},
        affectedRowCount: 0,
        lastInsertRowId: null,
        executionTimeMs: 1,
      };
    },
    close: async () => undefined,
  };
  for (const provider of [profiled, editor]) {
    Object.assign(provider, { transport, connected: true });
    Object.assign(provider, { ensureConnected: () => undefined });
  }
  await expect(editor.queryReadOnly("SELECT 1", AGENT_BUDGET)).rejects.toThrow(
    "Read-only execution requires a provider opened under the agent read-only profile",
  );
  expect(sent).toEqual([]);
  await expect(profiled.queryReadOnly("SELECT 1", AGENT_BUDGET)).resolves.toMatchObject({ rows: [{ x: 1 }] });
  expect(sent).toEqual(["SELECT 1"]);
});

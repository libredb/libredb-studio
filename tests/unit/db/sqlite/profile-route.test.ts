/**
 * The column profile on a real SQLite database: SQLite's cases moved out of the shared test tests/api/db/profile.test.ts,
 * each with its title, describe path, inputs and assertions kept. The route's claims they carried over any engine (a
 * number written as its digits, a binary min and max as hex, a NULL sample, a reserved-word column quoted) are held on a
 * planted engine in tests/api/db/profile-package-engine.test.ts. SQLite's switch removes tests/unit/db/sqlite/ whole and
 * names each title here in its case table.
 *
 * The route runs as it is served: the real connection resolution, the real profile reads and an installed host core.
 * Only the session and the editor's open are replaced: the open hands back the case's own seeded provider (`current`),
 * once, through the provider-form entry a legacy record's open answers.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import type { DatabaseProvider } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { editorEntryOf } from "../../../helpers/editor-session-entry";
import { createMockRequest, parseResponseJSON } from "../../../helpers/mock-next";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin" })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role: "admin", username: "admin" } })),
}));

/** The provider the next editor open hands back, set by the case and taken by that open. */
let current: DatabaseProvider | null = null;
// The real factory is held before its module is mocked: a mocked module's namespace object answers the mock.
const realFactory = { ...(await import("@/lib/db/factory")) };
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  getOrCreateEditorSession: async () => {
    if (current === null) throw new Error("the case stated no provider for the editor's open");
    const entry = editorEntryOf(current);
    current = null;
    return entry;
  },
}));

const { POST } = await import("@/app/api/db/profile/route");
const { SQLiteProvider } = await import("@/lib/db/providers/sql/sqlite");
const { admittedFileConnection } = await import("@/lib/db/provider-files");

describe("POST /api/db/profile", () => {
  // E2E-007's root cause: one PostgreSQL-only statement for every engine. Every statement
  // the route writes is now plain SQL with no cast, so it is checked here on an engine that
  // is not PostgreSQL, through the real provider: SQLite rejected `::text` outright.
  describe("on a real SQLite database", () => {
    const sqliteConnection = {
      id: "test-sqlite",
      name: "Test SQLite",
      type: "sqlite" as const,
      database: ":memory:",
      createdAt: new Date(0),
    };

    async function seededSqlite() {
      const provider = new SQLiteProvider(admittedFileConnection(sqliteConnection));
      await provider.connect();
      await provider.query("CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, total REAL, payload BLOB)");
      // ids 1..200, so text ordering would answer max 99; every third name is NULL.
      for (let id = 1; id <= 200; id++) {
        const name = id % 3 === 0 ? "NULL" : `'n${id % 7}'`;
        await provider.query(`INSERT INTO customers VALUES (${id}, ${name}, ${id * 2.5}, x'DEAD')`);
      }
      return provider;
    }

    test("profiles every column, with numeric min and max and real null counts", async () => {
      const provider = await seededSqlite();
      current = provider;
      const body = { connection: sqliteConnection, tablePath: ["customers"], columns: ["id", "name", "total"] };

      const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
      const data = await parseResponseJSON<{ totalRows: number; columns: Record<string, unknown>[] }>(res);
      await provider.disconnect();

      expect(res.status).toBe(200);
      expect(data.totalRows).toBe(200);
      expect(data.columns).toEqual([
        expect.objectContaining({
          name: "id",
          nullCount: 0,
          nullPercent: 0,
          distinctCount: 200,
          minValue: "1",
          maxValue: "200",
          sampleValues: ["1", "2", "3", "4", "5"],
        }),
        expect.objectContaining({ name: "name", nullCount: 66, nullPercent: 33, distinctCount: 7 }),
        expect.objectContaining({ name: "total", minValue: "2.5", maxValue: "500" }),
      ]);
      for (const column of data.columns) {
        expect(column.error).toBeUndefined();
        expect(column.warnings).toBeUndefined();
      }
    });

    test("writes a binary min and max as hex, not as a serialized Buffer", async () => {
      const provider = await seededSqlite();
      current = provider;
      const body = { connection: sqliteConnection, tablePath: ["customers"], columns: ["payload"] };

      const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
      const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);
      await provider.disconnect();

      expect(data.columns[0]).toMatchObject({ minValue: "\\xdead", maxValue: "\\xdead" });
    });

    // A lowercase reserved word passes the bare-name test, so it went into the statement
    // unquoted and the engine read it as a keyword: `COUNT(order)` is a syntax error (#2245).
    test("profiles a column named after a reserved word", async () => {
      const provider = new SQLiteProvider(admittedFileConnection(sqliteConnection));
      await provider.connect();
      await provider.query('CREATE TABLE orders (id INTEGER PRIMARY KEY, "order" INTEGER, "group" TEXT)');
      await provider.query("INSERT INTO orders VALUES (1, 10, 'a'), (2, NULL, 'b'), (3, 30, NULL)");
      current = provider;
      const body = { connection: sqliteConnection, tablePath: ["orders"], columns: ["order", "group"] };

      const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
      const data = await parseResponseJSON<{ columns: Record<string, unknown>[] }>(res);
      await provider.disconnect();

      expect(res.status).toBe(200);
      expect(data.columns).toEqual([
        expect.objectContaining({
          name: "order",
          nullCount: 1,
          distinctCount: 2,
          minValue: "10",
          maxValue: "30",
          sampleValues: ["10", "NULL", "30"],
        }),
        expect.objectContaining({ name: "group", nullCount: 1, distinctCount: 2, sampleValues: ["a", "b", "NULL"] }),
      ]);
      for (const column of data.columns) {
        expect(column.error).toBeUndefined();
        expect(column.warnings).toBeUndefined();
      }
    });
  });
});

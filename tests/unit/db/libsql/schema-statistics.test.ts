/**
 * The statistics read on a libSQL connection, driven through `readSchemaStatistics` on the harness of
 * tests/helpers/schema-stats-harness.ts; the read's engine-neutral rules are tests/unit/lib/agent/schema-stats.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type AgentSchemaStatistics, readSchemaStatistics } from "@/lib/agent/schema-stats";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { answerSqlite, type Harness, harness, result } from "../../../helpers/schema-stats-harness";

// Plan mode's statistics read through the host core's console execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

async function readOf(h: Harness): Promise<AgentSchemaStatistics> {
  return readSchemaStatistics(h.context);
}

/**
 * libSQL embeds SQLite, so its reading is SQLite's: the probe first, the row estimate from the first field of `stat`,
 * no column statistics. The server refuses `ANALYZE` for every token, so a database without `sqlite_stat1` is the
 * common case and reads as never collected.
 */
describe("readSchemaStatistics: libSQL", () => {
  test("probes for sqlite_stat1 first, and reads it only when it is there", async () => {
    const present = harness("libsql", answerSqlite(true));
    const absent = harness("libsql", answerSqlite(false));

    await readOf(present);

    expect(present.statements()).toHaveLength(2);
    expect(present.statements()[0]).toContain("name = 'sqlite_stat1'");
    expect(await readOf(absent)).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_NEVER_COLLECTED" });
    expect(absent.statements()).toHaveLength(1);
  });

  test("in plan mode, sends the probe and the read under the operations profile, never the read-only one", async () => {
    // libSQL grounds through its provider, and a token that can write cannot open the read-only profile.
    const h = harness("libsql", answerSqlite(true));

    expect((await readOf(h)).kind).toBe("read");
    expect(h.profiles()).toEqual(["agent-operations", "agent-operations"]);
    expect(h.methods()).toEqual(["query", "query"]);
  });

  test("takes the first estimate a table carries, keeps a table with none, and holds no column statistics", async () => {
    const h = harness("libsql", async (sql) =>
      sql.includes("name = 'sqlite_stat1'")
        ? result([{ name: "sqlite_stat1" }])
        : result([
            { table_name: "orders", index_name: "orders_customer_idx", stat: "1000 4" },
            { table_name: "orders", index_name: "orders_total_idx", stat: null },
            { table_name: "notes", index_name: null, stat: null },
            { table_name: "lines", index_name: "lines_idx", stat: null },
            { table_name: "lines", index_name: "lines_order_idx", stat: "40 2" },
          ]),
    );

    const statistics = await readOf(h);

    if (statistics.kind !== "read") throw new Error("expected a reading");
    expect(statistics.byTable.get("orders")).toEqual({ estimatedRows: 1000, columns: [] });
    expect(statistics.byTable.get("notes")).toEqual({ estimatedRows: null, columns: [] });
    expect(statistics.byTable.get("lines")).toEqual({ estimatedRows: 40, columns: [] });
  });
});

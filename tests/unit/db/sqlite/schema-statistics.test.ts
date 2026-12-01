/**
 * SQLite's statistics read: the availability probe it sends before `sqlite_stat1`, the row estimate it reads from the
 * first field of `stat`, and the limit note its packed block names. Each case was a case of the shared statistics tests
 * (tests/unit/lib/agent/schema-stats.test.ts) that used SQLite as its engine; they moved here by title, driven by the
 * same harness (tests/helpers/schema-stats-harness.ts), so SQLite's switch moves this file into its package, or names
 * each title in its case table, and edits no shared test.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type AgentSchemaStatistics, packSchemaStatistics, readSchemaStatistics } from "@/lib/agent/schema-stats";
import type { AgentInventory } from "@/lib/agent/types";
import { QueryError } from "@/lib/db/errors";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { type Harness, harness, result } from "../../../helpers/schema-stats-harness";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const SQLITE_STATISTICS = [
  { table_name: "orders", index_name: "orders_customer_idx", stat: "1000 4" },
  // ANALYZE writes no `sqlite_stat1` row for a table with no index, and the LEFT
  // JOIN in the composed read is what keeps the table listed at all.
  { table_name: "notes", index_name: null, stat: null },
];

/**
 * What a SQLite-dialect server answers the availability probe and the composed statistics read: the probe finds
 * `sqlite_stat1` only `withStatisticsTable`.
 */
function answerSqlite(withStatisticsTable: boolean): (sql: string) => Promise<QueryResult> {
  return async (sql: string) => {
    if (sql.includes("name = 'sqlite_stat1'")) {
      return result(withStatisticsTable ? [{ name: "sqlite_stat1" }] : []);
    }
    return result(SQLITE_STATISTICS);
  };
}

async function readOf(h: Pick<Harness, "context">): Promise<AgentSchemaStatistics> {
  return readSchemaStatistics(h.context);
}

/** An inventory the statistics are packed against, its order the inventory's own. */
const TABLES: AgentInventory = {
  objects: [
    {
      name: "public.orders",
      kind: "table",
      columns: [
        { name: "id", type: "integer", nullable: false, isPrimary: true },
        { name: "status", type: "text", nullable: true, isPrimary: false },
      ],
      indexes: [],
      foreignKeys: [],
    },
  ],
  kinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
};

describe("readSchemaStatistics on SQLite", () => {
  test("probes for sqlite_stat1 first, and only then reads it", async () => {
    const h = harness("sqlite", answerSqlite(true));

    await readOf(h);

    expect(h.statements()).toHaveLength(2);
    expect(h.statements()[0]).toContain("name = 'sqlite_stat1'");
    expect(h.statements()[1]).toContain("sqlite_stat1");
  });

  test("a database that has never been ANALYZEd is reported as having no statistics, not as a failure", async () => {
    const h = harness("sqlite", answerSqlite(false));

    const statistics = await readOf(h);

    expect(statistics).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_NEVER_COLLECTED" });
    // And the read that would have failed to PREPARE was never sent: this is the
    // whole reason the probe is a separate statement.
    expect(h.statements()).toHaveLength(1);
  });

  test("a refused probe is a refusal, not an absence: the two are different facts", async () => {
    const h = harness("sqlite", async () => {
      throw new QueryError("database is locked", "sqlite");
    });

    expect(await readOf(h)).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
  });

  test("a probe whose rows the run no longer holds is not read as an absent statistics table", async () => {
    const h = harness("sqlite", answerSqlite(true));
    const original = h.artifacts.put.bind(h.artifacts);
    h.artifacts.put = ((artifact: Parameters<typeof original>[0], nowMs: number) => {
      original(artifact, nowMs);
      h.artifacts.releaseRun("run-1");
    }) as typeof original;

    expect(await readOf(h)).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_RESULT_UNAVAILABLE" });
  });

  test("takes the row estimate from the first field of stat, and holds no column statistics at all", async () => {
    const statistics = await readOf(harness("sqlite", answerSqlite(true)));

    if (statistics.kind !== "read") throw new Error("expected a reading");
    expect(statistics.byTable.get("orders")).toEqual({ estimatedRows: 1000, columns: [] });
    // The index-less table has a row in the reading and no estimate in it. Listing
    // it is what lets the packing say its size is unknown rather than omit it.
    expect(statistics.byTable.get("notes")).toEqual({ estimatedRows: null, columns: [] });
  });

  test("a stat string that does not begin with a number yields no estimate rather than a wrong one", async () => {
    const h = harness("sqlite", async (sql) =>
      sql.includes("name = 'sqlite_stat1'")
        ? result([{ name: "sqlite_stat1" }])
        : result([{ table_name: "orders", index_name: "i", stat: "unordered" }]),
    );

    const statistics = await readOf(h);

    if (statistics.kind !== "read") throw new Error("expected a reading");
    expect(statistics.byTable.get("orders")?.estimatedRows).toBeNull();
  });
});

describe("readSchemaStatistics on SQLite: the profile it reads under", () => {
  test("sqlite reads its composed catalog under the read-only profile, so its statistics are unchanged", async () => {
    const h = harness("sqlite", answerSqlite(true));

    expect((await readOf(h)).kind).toBe("read");
    expect(h.profiles()).toEqual(Array(2).fill("agent-read-only"));
    expect(h.methods()).toEqual(Array(2).fill("queryReadOnly"));
  });
});

describe("packSchemaStatistics on SQLite", () => {
  test("names the engine's own limits where they are absolute, rather than leaving a gap to be guessed at", async () => {
    const statistics = await readOf(harness("sqlite", answerSqlite(true)));

    const packed = packSchemaStatistics(
      { objects: [{ name: "orders", columns: [], indexes: [], foreignKeys: [] }] },
      statistics,
    );

    expect(packed).toContain("orders: roughly 1000 row(s), estimated");
    expect(packed).toContain("no per-column distinct count or null fraction at all");
  });

  test("SQLite's per-column gap is not mentioned to a reader that gets no column either way", async () => {
    const statistics = await readOf(harness("sqlite", answerSqlite(true)));

    expect(packSchemaStatistics(TABLES, statistics)).toContain("records no per-column distinct count");
    expect(packSchemaStatistics(TABLES, statistics, { detail: "rows" })).not.toContain("per-column");
  });
});

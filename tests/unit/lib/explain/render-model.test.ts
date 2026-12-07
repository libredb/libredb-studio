import { describe, test, expect } from "bun:test";
import { postgresJsonStrategy } from "@/lib/explain/postgres-json";
import { mysqlJsonStrategy } from "@/lib/explain/mysql-json";

const PG_PLAN = [{ Plan: { "Node Type": "Seq Scan" } }];

/** What the costed format draws from `PG_PLAN`: its one step, the array as its raw value, and the costing it reports. */
const PG_DRAWN = {
  root: { label: "Seq Scan", role: "full-scan", children: [] },
  raw: PG_PLAN,
  costing: { executed: false, plannedRows: 0, executionTimeMs: 0, totalRows: 0, totalCost: 0, findings: [] },
};

describe("toPlan", () => {
  test("postgres-json draws a non-empty array as a costed plan", () => {
    expect(postgresJsonStrategy.toPlan(PG_PLAN)).toMatchObject(PG_DRAWN);
  });

  test("postgres-json rejects foreign shapes", () => {
    expect(postgresJsonStrategy.toPlan(null)).toBeNull();
    expect(postgresJsonStrategy.toPlan({})).toBeNull();
    expect(postgresJsonStrategy.toPlan([])).toBeNull();
  });

  // The B4 passthrough is gone (#1389): a MySQL plan is a tree of its own, never the PostgreSQL plan.
  test("mysql-json draws its plan as a tree, with no costing", () => {
    const rows: Record<string, unknown>[] = [{ EXPLAIN: '{"query_block":{"select_id":1}}' }];
    const plan = mysqlJsonStrategy.toPlan(rows);
    expect(plan?.root).not.toBeNull();
    expect(plan?.costing).toBeUndefined();
  });
});

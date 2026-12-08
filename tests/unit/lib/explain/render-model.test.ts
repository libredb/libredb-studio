import { describe, test, expect } from "bun:test";
import { mysqlJsonStrategy } from "@/lib/explain/mysql-json";

describe("toPlan", () => {
  // The B4 passthrough is gone (#1389): a MySQL plan is a tree of its own, never the PostgreSQL plan.
  test("mysql-json draws its plan as a tree, with no costing", () => {
    const rows: Record<string, unknown>[] = [{ EXPLAIN: '{"query_block":{"select_id":1}}' }];
    const plan = mysqlJsonStrategy.toPlan(rows);
    expect(plan?.root).not.toBeNull();
    expect(plan?.costing).toBeUndefined();
  });
});

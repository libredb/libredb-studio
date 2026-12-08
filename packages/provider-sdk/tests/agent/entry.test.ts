/**
 * The agent entry, `@libredb/provider-sdk/agent`: what a provider package's SQL dialect composes agent statements with
 * (docs/providers/CONTRACT.md, clauses M-32 and M-67). Its run-time names are exactly the composed statement building
 * blocks, the catalog rows module (the cell readers and the table index helpers) and the plan reading's two helpers, the
 * package root re-exports each,
 * and `equalsClause` writes its literal with the writer it is handed.
 */
import { describe, expect, test } from "bun:test";
import * as packageRoot from "@libredb/provider-sdk";
import * as agent from "@libredb/provider-sdk/agent";
import type { ColumnSchema } from "@libredb/provider-sdk/calls";

/** A writable column of a capture's table, held to the SDK's column both ways at compile time. */
type WritableColumn = agent.MutableTable["columns"][number];
const columnFromSchema = (column: ColumnSchema): WritableColumn => column;
const schemaFromColumn = (column: WritableColumn): ColumnSchema => column;

describe("the agent entry", () => {
  test("exports the composed statement building blocks, the catalog rows module and the plan reading, each re-exported by the root", () => {
    expect(Object.keys(agent).sort()).toEqual([
      "AGENT_COMPOSED_SQL_DENY_CODES",
      "AgentComposedSqlError",
      "MAX_CATALOG_SELECTOR_LENGTH",
      "assertSelector",
      "attach",
      "emptyTable",
      "equalsClause",
      "markPrimary",
      "numeric",
      "planAccessOf",
      "qualified",
      "reportedPlanNumber",
      "text",
      "truthy",
    ]);
    for (const name of Object.keys(agent)) {
      const same = (packageRoot as Record<string, unknown>)[name] === (agent as Record<string, unknown>)[name];
      expect({ name, same }).toEqual({ name, same: true });
    }
  });

  test("attach changes a known table and drops the row of an unknown one, markPrimary marks the named column, and emptyTable answers a table with no member", () => {
    const orders = agent.emptyTable("orders");
    expect(orders).toEqual({ name: "orders", columns: [], indexes: [], foreignKeys: [] });
    const tables: agent.TableIndex = new Map([["orders", orders]]);
    const column = columnFromSchema({ name: "id", type: "integer", nullable: false, isPrimary: false });
    const other = columnFromSchema({ name: "note", type: "text", nullable: true, isPrimary: false });

    agent.attach(tables, "orders", (table) => {
      table.columns.push(column, other);
    });
    let calledForUnknown = false;
    agent.attach(tables, "missing", () => {
      calledForUnknown = true;
    });
    agent.markPrimary(orders, "id");

    expect(calledForUnknown).toBe(false);
    expect([...tables.keys()]).toEqual(["orders"]);
    expect(orders.columns.map(schemaFromColumn)).toEqual([
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "note", type: "text", nullable: true, isPrimary: false },
    ]);
  });

  test("equalsClause writes the selector's literal with the writer it is handed, and refuses a selector the validation refuses", () => {
    const handed: string[] = [];
    const writer = (value: string): string => {
      handed.push(value);
      return `[${value}]`;
    };

    expect(agent.equalsClause("name", "  orders ", "table", writer)).toBe(" AND name = [orders]");
    expect(handed).toEqual(["orders"]);
    expect(agent.equalsClause("name", undefined, "table", writer)).toBe("");
    expect(() => agent.equalsClause("name", "a\\b", "table", writer)).toThrow(
      expect.objectContaining({ name: "AgentComposedSqlError", reasonCode: "INVALID_SELECTOR" }),
    );
    expect(handed).toEqual(["orders"]);
  });

  test("a refusal's reason code is an own data property, the one Studio reads a package's refusal by", () => {
    const refusal = new agent.AgentComposedSqlError("no such schema", "SELECTOR_UNSUPPORTED_BY_DIALECT");
    const descriptor = Object.getOwnPropertyDescriptor(refusal, "reasonCode");

    expect(descriptor && "value" in descriptor ? descriptor.value : undefined).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
    expect(agent.AGENT_COMPOSED_SQL_DENY_CODES).toContain(refusal.reasonCode);
    expect(Object.isFrozen(agent.AGENT_COMPOSED_SQL_DENY_CODES)).toBe(true);
  });
});

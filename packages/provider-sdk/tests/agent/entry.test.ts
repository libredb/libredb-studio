/**
 * The agent entry, `@libredb/provider-sdk/agent`: what a provider package's SQL dialect composes agent statements with
 * (docs/providers/CONTRACT.md, clauses M-32 and M-67). Its run-time names are exactly the composed statement building
 * blocks and the catalog cell readers, the package root re-exports each, and `equalsClause` writes its literal
 * with the writer it is handed.
 */
import { describe, expect, test } from "bun:test";
import * as packageRoot from "@libredb/provider-sdk";
import * as agent from "@libredb/provider-sdk/agent";

describe("the agent entry", () => {
  test("exports the composed statement building blocks and the four catalog cell readers, each re-exported by the root", () => {
    expect(Object.keys(agent).sort()).toEqual([
      "AGENT_COMPOSED_SQL_DENY_CODES",
      "AgentComposedSqlError",
      "MAX_CATALOG_SELECTOR_LENGTH",
      "assertSelector",
      "equalsClause",
      "numeric",
      "qualified",
      "text",
      "truthy",
    ]);
    for (const name of Object.keys(agent)) {
      const same = (packageRoot as Record<string, unknown>)[name] === (agent as Record<string, unknown>)[name];
      expect({ name, same }).toEqual({ name, same: true });
    }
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

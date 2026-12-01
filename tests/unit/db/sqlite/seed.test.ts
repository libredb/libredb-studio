/**
 * A sqlite seed, as the seed schema reads it: the type is accepted, and the agent credential fields are refused, since
 * SQLite's row grants no agent credential. Each case was SQLite's row of tests/unit/seed/types.test.ts.
 */
import { describe, expect, it } from "bun:test";
import { SeedConnectionSchema } from "@/lib/seed/types";

describe("SeedConnectionSchema", () => {
  it("accepts a sqlite seed", () => {
    const result = SeedConnectionSchema.safeParse({
      id: "test-pg",
      name: "Test PG",
      type: "sqlite",
      host: "localhost",
      port: 5432,
      roles: ["admin"],
    });
    expect(result.success).toBe(true);
  });
});

describe("SeedConnectionSchema: an agent credential", () => {
  const base = (type: string, fields: Record<string, unknown> = {}) => ({
    id: "store",
    name: "Store",
    type,
    host: "db.internal",
    roles: ["admin"],
    ...fields,
  });
  const issues = (type: string, fields: Record<string, unknown> = {}) =>
    (SeedConnectionSchema.safeParse(base(type, fields)).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("refuses either field on a sqlite seed, which takes no agent credential", () => {
    const type = "sqlite";
    expect(issues(type, { agentUser: "agent", agentPassword: crypto.randomUUID() })).toEqual(
      ["agentUser", "agentPassword"].map((field) => [
        field,
        `Seed connection "store": ${field} is refused: a ${type} seed takes no agent credential, so the agent and MCP could not run under one. Remove ${field} from this connection.`,
      ]),
    );
  });
});

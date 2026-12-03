/**
 * Oxia's seed entries read by the seed schema: Oxia's describe moved out of the shared test
 * tests/unit/seed/types.test.ts, with its title, describe path, inputs and assertions kept, and Oxia's row of the
 * shared loop "refuses either field on a %s seed, which takes no agent credential" as a one-row loop under the same
 * describe path, so its printed title is the shared one's, with the `base` and `issues` helpers it reads copied (the
 * shared `base` also spreads the fields a Snowflake seed needs, which add nothing for Oxia). The `${AGENT_SECRET}`
 * value is a variable reference the seed resolves at load, not a credential. The rules over every engine stay in that
 * file: the seed schema's MCP opt-in and read-only checks on the MCP opt-in describe and the loops over every shipped
 * type, and a seed that takes no agent credential on the firestore, snowflake, spark and libredb rows. Oxia's switch
 * ports or retires each title here through its case table.
 */
import { describe, expect, it } from "bun:test";
import { SeedConfigSchema, SeedConnectionSchema } from "@/lib/seed/types";

describe("SeedConnectionSchema: an oxia seed (SB2-10, SB3-5.6)", () => {
  const oxia = { id: "metadata", name: "Metadata", type: "oxia", host: "oxia.internal", port: 6648, roles: ["*"] };

  it("accepts the oxia type", () => {
    expect(SeedConnectionSchema.safeParse(oxia).success).toBe(true);
  });

  it("refuses an oxia seed with mcp: true, with the issue at mcp naming oxia", () => {
    const result = SeedConfigSchema.safeParse({ version: "1", connections: [{ ...oxia, mcp: true }] });
    expect(result.success).toBe(false);
    const issues = result.error?.issues ?? [];
    expect(issues.map((issue) => issue.path)).toEqual([["connections", 0, "mcp"]]);
    expect(issues[0]?.message).toBe(
      "mcp is not offered for oxia: the product does not expose this engine to MCP clients. Remove mcp from this connection.",
    );
  });

  it("accepts readOnly: true on an oxia seed, with no token", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...oxia, readOnly: true, managed: true }],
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

  it.each(["oxia"])("refuses either field on a %s seed, which takes no agent credential", (type) => {
    expect(issues(type, { agentUser: "agent", agentPassword: "${AGENT_SECRET}" })).toEqual(
      ["agentUser", "agentPassword"].map((field) => [
        field,
        `Seed connection "store": ${field} is refused: a ${type} seed takes no agent credential, so the agent and MCP could not run under one. Remove ${field} from this connection.`,
      ]),
    );
  });
});

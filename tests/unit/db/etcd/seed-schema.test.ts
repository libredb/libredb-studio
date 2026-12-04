/**
 * etcd's seed entries opted into MCP, read by the seed schema: etcd's describe moved out of the shared test
 * tests/unit/seed/types.test.ts, with its title, describe path, inputs and assertions kept. The `${ETCD_*}` values are
 * variable references the seed resolves at load, not credentials. The refusal of root names `ETCD_MCP_ROOT_REFUSAL`, a
 * sentence with no value of the entry in it, so these titles also pin the text a load refusal carries for that field
 * (tests/security/seed-agent-credential-leak.test.ts holds that no load refusal carries an agent secret on its other
 * rows). etcd's declaration is the only one that names a seed check, so these titles hold the seed schema's seed check
 * hook on a shipped engine until etcd's switch; the rule over any package's seed check stays in the shared file on its
 * planted `acmeseedcheck` engine. The rules over every engine stay in that file: the MCP opt-in and read-only checks on
 * the loops over every shipped type. etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its
 * case table.
 */
import { describe, expect, it } from "bun:test";
import { ETCD_MCP_ROOT_REFUSAL } from "@/lib/db/providers/keyvalue/etcd/connection-string";
import { SeedConfigSchema } from "@/lib/seed/types";

describe("SeedConfigSchema: an etcd seed opted into MCP", () => {
  const etcd = { id: "cluster", name: "Cluster", type: "etcd", host: "etcd.internal", roles: ["*"] };
  const issuesOf = (connection: Record<string, unknown>) =>
    (SeedConfigSchema.safeParse({ version: "1", connections: [connection] }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("parses one with mcp: true and a user of its own, which the server proves reads only when it opens", () => {
    expect(issuesOf({ ...etcd, user: "agent_reader", password: "${ETCD_READER_PASSWORD}", mcp: true })).toEqual([]);
  });

  it("refuses one with mcp: true that signs in as root, naming the field and why", () => {
    expect(issuesOf({ ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}", mcp: true })).toEqual([
      ["connections.0.user", `Seed connection "cluster": user is refused: ${ETCD_MCP_ROOT_REFUSAL}`],
    ]);
  });

  it("leaves root, and a user written as a reference, to the editor and to the check at open", () => {
    expect(issuesOf({ ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}" })).toEqual([]);
    expect(issuesOf({ ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}", mcp: false })).toEqual([]);
    expect(issuesOf({ ...etcd, user: "${ETCD_USER}", password: "${ETCD_PASSWORD}", mcp: true })).toEqual([]);
  });

  it("parses one that says nothing of mcp", () => {
    expect(SeedConfigSchema.safeParse({ version: "1", connections: [etcd] }).success).toBe(true);
  });

  it("judges the agent user MCP signs in as, so root as the seed's user beside an agent user of its own loads", () => {
    const owner = { ...etcd, user: "root", password: "${ETCD_ROOT_PASSWORD}", mcp: true };
    expect(issuesOf({ ...owner, agentUser: "agent_reader", agentPassword: "${ETCD_AGENT_PASSWORD}" })).toEqual([]);
    // A reference agent user is unknown at load, and the proof refuses root when the connection opens.
    expect(issuesOf({ ...owner, agentUser: "${ETCD_AGENT_USER}", agentPassword: "${ETCD_AGENT_PASSWORD}" })).toEqual(
      [],
    );
  });

  it("judges the seed's user when the agent user is empty, so root as that user is refused at user", () => {
    expect(
      issuesOf({
        ...etcd,
        user: "root",
        password: "${ETCD_ROOT_PASSWORD}",
        mcp: true,
        agentUser: "",
        agentPassword: "",
      }),
    ).toEqual([["connections.0.user", `Seed connection "cluster": user is refused: ${ETCD_MCP_ROOT_REFUSAL}`]]);
  });

  it("refuses root as the agent user, at agentUser", () => {
    expect(
      issuesOf({ ...etcd, user: "owner", mcp: true, agentUser: "root", agentPassword: "${ETCD_AGENT_PASSWORD}" }),
    ).toEqual([
      ["connections.0.agentUser", `Seed connection "cluster": agentUser is refused: ${ETCD_MCP_ROOT_REFUSAL}`],
    ]);
  });
});

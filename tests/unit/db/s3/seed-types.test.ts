/**
 * S3's seed schema: describe "SeedConnectionSchema: an S3 connection is offered to MCP under an agent read key of its
 * own", moved out of the shared test tests/unit/seed/types.test.ts with its titles, inputs and assertions kept, and the
 * S3 half of the title "names S3 alone in the shipped registry, so the shipped seed schema admits an MCP opt-in without
 * one elsewhere" under its describe "refuseMcpWithoutAgentCredential", retitled "names S3 in the shipped registry",
 * whose other half stays in that file as "the shipped seed schema admits an MCP opt-in without an agent credential on
 * an engine its registry does not require one of". The rules over every engine stay in that file on its planted
 * PostgreSQL cases ("refuseInvalidAgentCredential: a dedicated agent user", "refuseMcpWithoutAgentCredential"). S3's
 * switch ports or removes tests/unit/db/s3/ and names each title here in its case table.
 */
import { describe, expect, it } from "bun:test";
import { SeedConnectionSchema } from "@/lib/seed/types";
import { legacyRegisterTable } from "../../../helpers/legacy-register";

const agentCredentialRequired = legacyRegisterTable("agentCredentialRequired");

describe("SeedConnectionSchema: an S3 connection is offered to MCP under an agent read key of its own", () => {
  const objects = {
    id: "objects",
    name: "Objects",
    type: "s3",
    host: "minio.internal",
    port: 9000,
    user: "AKIDCONNECTIONKEY",
    password: "${S3_SECRET}",
    roles: ["*"],
    mcp: true,
  };
  const issues = (fields: Record<string, unknown>) =>
    (SeedConnectionSchema.safeParse({ ...objects, ...fields }).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("fails a seed with mcp: true and no agent key, naming mcp and the type", () => {
    expect(issues({})).toEqual([
      [
        "mcp",
        'Seed connection "objects" sets mcp: true on s3 without a read credential of its own (agentUser and agentPassword): MCP reads this engine only under that credential, whose grants are what bound what it reads. Set agentUser and agentPassword to a read credential, or remove mcp from this connection.',
      ],
    ]);
  });

  it("admits one whose agent key is a key of its own, written as references or literals", () => {
    expect(issues({ agentUser: "AKIDAGENTKEY", agentPassword: "${S3_AGENT_SECRET}" })).toEqual([]);
    expect(issues({ agentUser: "${S3_AGENT_KEY}", agentPassword: "${S3_AGENT_SECRET}" })).toEqual([]);
  });

  it("refuses an agent key ID that names the connection's own key, at agentUser", () => {
    expect(issues({ agentUser: " akidconnectionkey ", agentPassword: "${S3_AGENT_SECRET}" })).toEqual([
      [
        "agentUser",
        'Seed connection "objects": agentUser is refused: it names the connection\'s own user, and the s3 provider takes only an agent user of its own. Name a dedicated agent user.',
      ],
    ]);
  });
});

describe("refuseMcpWithoutAgentCredential", () => {
  it("names S3 in the shipped registry", () => {
    expect(agentCredentialRequired.s3).toBe(true);
  });
});

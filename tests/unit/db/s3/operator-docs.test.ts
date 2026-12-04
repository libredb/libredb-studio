/**
 * What the operator-facing files say about S3: the read-only seed fixture, and an s3 seed, loaded and resolved as the
 * seed loader does.
 */
import { resolveConnectionCredentials } from "@/lib/seed/credential-resolver";
import { SeedConfigSchema } from "@/lib/seed/types";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

describe("the seed fixture and an s3 seed", () => {
  test("the read-only recipe loads as a seed file, read-only and managed, signing from the environment", () => {
    const fixture = "tests/fixtures/seed-connections/s3-read-only-config.yaml";
    const file = parseYaml(read(fixture)) as { connections: Record<string, unknown>[] };
    const parsed = SeedConfigSchema.safeParse(file);
    expect(parsed.success).toBe(true);
    const connections = parsed.data?.connections ?? [];
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      id: "s3-read-only",
      type: "s3",
      managed: true,
      readOnly: true,
      database: "reports",
      region: "us-east-1",
      user: "${S3_ACCESS_KEY_ID}",
      password: "${S3_SECRET_ACCESS_KEY}",
      ssl: { mode: "verify-full" },
    });
    const withMcp = { ...file, connections: [{ ...file.connections[0], mcp: true }] };
    const refused = SeedConfigSchema.safeParse(withMcp);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((issue) => issue.path.at(-1))).toContain("mcp");
  });

  test("a seed written from the s3 rows loads and resolves, and mcp: true on it is refused without an agent key", () => {
    const connection = {
      id: "s3-doc",
      name: "S3 seed",
      type: "s3",
      host: "localhost",
      port: 9000,
      user: "studio-browse",
      password: "${S3_DOC_SECRET}",
      database: "studio-demo",
      region: "${S3_DOC_REGION}",
      allowInsecureAuth: false,
      roles: ["user"],
      managed: true,
      readOnly: true,
    };
    const parsed = SeedConfigSchema.safeParse({ version: "1", connections: [connection] });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    process.env.S3_DOC_SECRET = crypto.randomUUID();
    process.env.S3_DOC_REGION = "eu-central-1";
    try {
      const [loaded] = parsed.data?.connections ?? [];
      const resolved = resolveConnectionCredentials(loaded, []);
      expect(resolved.region).toBe("eu-central-1");
      expect(resolved.database).toBe("studio-demo");
    } finally {
      delete process.env.S3_DOC_SECRET;
      delete process.env.S3_DOC_REGION;
    }
    const refused = SeedConfigSchema.safeParse({ version: "1", connections: [{ ...connection, mcp: true }] });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((issue) => issue.message)).toContain(
      'Seed connection "s3-doc" sets mcp: true on s3 without a read credential of its own (agentUser and agentPassword): MCP reads this engine only under that credential, whose grants are what bound what it reads. Set agentUser and agentPassword to a read credential, or remove mcp from this connection.',
    );
    const agentKey = { agentUser: "studio-agent", agentPassword: "${S3_DOC_AGENT_SECRET}" };
    const opted = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...connection, ...agentKey, mcp: true }],
    });
    expect(opted.success, JSON.stringify(opted.error?.issues)).toBe(true);
  });
});

/**
 * What the operator-facing files say about etcd: the seed schema's refusal of an etcd seed with `mcp: true`.
 */
import { SeedConfigSchema } from "@/lib/seed/types";
import { describe, expect, test } from "bun:test";

describe("the etcd seed schema", () => {
  test("the seed schema refuses an etcd seed with mcp: true", () => {
    const parsed = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        {
          id: "cluster",
          name: "Cluster",
          type: "etcd",
          host: "etcd.internal",
          user: "root",
          password: "${ETCD_ROOT_PASSWORD}",
          roles: ["*"],
          mcp: true,
        },
      ],
    });
    const message = parsed.error?.issues[0]?.message;
    expect(message).toBeDefined();
  });
});

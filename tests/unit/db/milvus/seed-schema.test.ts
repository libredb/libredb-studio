/**
 * Milvus's seed entries read by the seed schema: Milvus's describe moved out of the shared test
 * tests/unit/seed/types.test.ts, with its title, describe path, inputs and assertions kept. The
 * `${MILVUS_READER_PASSWORD}` value is a variable reference the seed resolves at load, not a credential. The rules
 * over every engine stay in that file: the seed schema's MCP opt-in and read-only checks there are held by the oxia
 * seed describe and the loops over every declaring and every exposable engine. Milvus's switch removes
 * tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import { describe, expect, it } from "bun:test";
import { SeedConfigSchema, SeedConnectionSchema } from "@/lib/seed/types";

describe("SeedConnectionSchema: a milvus seed (vector-family spec 5.2)", () => {
  const milvus = { id: "vectors", name: "Vectors", type: "milvus", host: "milvus.internal", roles: ["*"] };

  it("accepts the milvus type", () => {
    expect(SeedConnectionSchema.safeParse(milvus).success).toBe(true);
  });

  it("loads a managed read-only milvus seed with a credential of its own", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        { ...milvus, user: "reader", password: "${MILVUS_READER_PASSWORD}", readOnly: true, managed: true },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("loads a milvus seed with mcp: true, since MCP is offered for Milvus (vector-family E17)", () => {
    expect(SeedConfigSchema.safeParse({ version: "1", connections: [{ ...milvus, mcp: true }] }).success).toBe(true);
  });
});

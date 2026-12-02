/**
 * Qdrant's seed entries read by the seed schema: Qdrant's describe moved out of the shared test
 * tests/unit/seed/types.test.ts, with its title, describe path, inputs and assertions kept. The
 * `${QDRANT_READ_ONLY_KEY}` value is a variable reference the seed resolves at load, not a credential. The rules over
 * every engine stay in that file: the seed schema's MCP opt-in and read-only checks there are held by the oxia seed
 * describe and the loops over every declaring and every exposable engine. Qdrant's switch removes
 * tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import { describe, expect, it } from "bun:test";
import { SeedConfigSchema, SeedConnectionSchema } from "@/lib/seed/types";

describe("SeedConnectionSchema: a qdrant seed", () => {
  const qdrant = { id: "vectors", name: "Vectors", type: "qdrant", host: "qdrant.internal", roles: ["*"] };

  it("accepts the qdrant type, with no user and no database", () => {
    expect(SeedConnectionSchema.safeParse(qdrant).success).toBe(true);
  });

  it("loads a managed read-only qdrant seed holding a key reference", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [{ ...qdrant, password: "${QDRANT_READ_ONLY_KEY}", readOnly: true, managed: true }],
    });
    expect(result.success).toBe(true);
  });

  it("loads a qdrant seed with mcp: true, since MCP is offered for Qdrant (vector-family spec 4.4)", () => {
    expect(SeedConfigSchema.safeParse({ version: "1", connections: [{ ...qdrant, mcp: true }] }).success).toBe(true);
  });
});

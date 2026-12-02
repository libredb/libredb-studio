/**
 * Modbus's own seed facts: the register map describe of the shared test tests/unit/seed/types.test.ts, with its
 * docblock, and its case of tests/unit/seed/connection-filter.test.ts's "filterByRoles: engine-specific fields"
 * describe, moved here with their titles, describe paths, inputs and assertions kept, and that file's `baseConn`
 * copied. The rules over every engine's seed fields stay in those files. Modbus's switch removes tests/unit/db/modbus/
 * whole and names each title here in its case table.
 */
import { describe, expect, it } from "bun:test";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { type SeedConnection, SeedConfigSchema } from "@/lib/seed/types";

/** The register map a parsed or listed connection holds, a field Modbus declares for itself and no core type names. */
const mapOf = (connection: object | undefined): unknown =>
  (connection as Readonly<Record<string, unknown>> | undefined)?.registerMap;

const baseConn: SeedConnection = {
  id: "test",
  name: "Test",
  type: "postgres",
  host: "localhost",
  roles: ["*"],
};

/**
 * The Modbus register map. Zod strips an undeclared key in silence, and a seeded connection without its map has no
 * named point to read, in the console or in agent mode.
 */
describe("SeedConnectionSchema: the Modbus register map", () => {
  const map = JSON.stringify({
    points: [{ name: "tank_level", unit: 1, table: "holding", address: 0, type: "uint16" }],
  });

  it("carries registerMap through validation", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        { id: "plc", name: "PLC", type: "modbus", host: "plc.ornek.net", port: 502, roles: ["*"], registerMap: map },
      ],
    });

    expect(result.success).toBe(true);
    expect(mapOf(result.data?.connections[0])).toBe(map);
  });

  it("refuses registerMap on another engine, where no provider reads it", () => {
    const result = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        { id: "pg", name: "Postgres", type: "postgres", host: "db.ornek.net", roles: ["*"], registerMap: map },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.registerMap"]);
  });
});

describe("filterByRoles: engine-specific fields", () => {
  it("carries a Modbus connection's register map through", () => {
    // Dropped here, a seeded connection would have no map, so every named-point read would be refused for it.
    const map = JSON.stringify({
      points: [{ name: "tank_level", unit: 1, table: "holding", address: 0, type: "uint16" }],
    });
    const [managed] = filterByRoles(
      [{ ...baseConn, type: "modbus", port: 502, registerMap: map } as SeedConnection],
      ["user"],
    );
    const [none] = filterByRoles([{ ...baseConn, type: "modbus", port: 502 }], ["user"]);

    expect(mapOf(managed)).toBe(map);
    expect(mapOf(none)).toBeUndefined();
  });
});

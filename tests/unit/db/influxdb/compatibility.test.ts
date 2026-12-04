/**
 * InfluxDB's and InfluxDB 3's place in the wire-compatibility registry: their case moved out of the shared test
 * tests/unit/db/compatibility.test.ts, under its describe path "wire-compatibility registry", with its title, inputs,
 * assertions and comments kept. The rules over every registry entry and every legacy row stay in that file. The pair's
 * switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { compatibleEnginesFor, isExternalDatabaseType, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { legacyRegisterTable } from "../../../helpers/legacy-register";

const exposable = legacyRegisterTable("exposable");

describe("wire-compatibility registry", () => {
  test("influxdb and influxdb3 ship as external engines that keep the read-only mode and are offered to MCP (InfluxDB spec I2, I8, I13)", () => {
    // Two servers the user already runs, one per query language, served from one provider directory. No relative is
    // recorded: InfluxDB Cloud, Clustered and Enterprise 1.x are claimed nowhere until a gate-4 probe measures one.
    for (const type of ["influxdb", "influxdb3"] as const) {
      expect(SHIPPED_DATABASE_TYPES).toContain(type);
      expect(isExternalDatabaseType(type)).toBe(true);
      expect(compatibleEnginesFor(type)).toEqual([]);
      expect(legacyEngineGrants(type).readOnlyEnforced).toBe(true);
      expect(exposable[type]).toBe(true);
    }
  });
});

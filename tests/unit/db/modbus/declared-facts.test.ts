/**
 * Modbus's own declared facts: its case of the shared test tests/unit/lib/db-ui-config.test.ts ("db-ui-config >
 * getDBConfig") and its case of tests/unit/lib/sql/fence-tags.test.ts ("fenceTagEngine"), moved here with their titles,
 * describe paths, inputs, assertions and comments kept. The rules over every engine's form and fence tags stay in those
 * files. Modbus's switch removes tests/unit/db/modbus/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { getDBConfig } from "@/lib/db-ui-config";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("db-ui-config", () => {
  describe("getDBConfig", () => {
    test("modbus offers Host, Port and the register map, and no credential at all", () => {
      // The real config, not the modal's mirror of it. The modal's own case proves the box is drawn
      // for an engine that declares the field; this proves the engine declares it. Removing it from
      // `connectionFields` turns THIS red, which the mirrored case could not do.
      expect(getDBConfig("modbus").connectionFields).toEqual(["host", "port", "registerMap"]);
      // Modbus TCP defines no authentication, so a credential box would be a control with nothing
      // behind it.
      for (const credential of ["user", "password", "authMethod", "privateKey"]) {
        expect(getDBConfig("modbus").connectionFields).not.toContain(credential);
      }
      // The map is named and explained, because an empty box on an engine with no discovery looks
      // like a broken connection rather than an unnamed device.
      expect(getDBConfig("modbus").fieldLabels?.registerMap).toBe("Register map");
      expect(getDBConfig("modbus").fieldHints?.registerMap).toContain("zero-based PDU address");
      expect(getDBConfig("modbus").fieldPlaceholders?.registerMap).toContain('"table": "holding_register"');
    });
  });
});

describe("fenceTagEngine", () => {
  test("modbusread names modbus, the agent's name for the only read request language Modbus runs", () => {
    expect(fenceTagEngine("modbusread", BUNDLED_FENCE_TAGS)).toBe("modbus");
    expect(isQueryFenceTag("modbusread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("modbus", BUNDLED_FENCE_TAGS)).toBe("modbus");
  });
});

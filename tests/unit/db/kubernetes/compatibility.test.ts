/**
 * Kubernetes' place in the wire-compatibility registry: Kubernetes' case moved out of the shared test
 * tests/unit/db/compatibility.test.ts, under its describe path "wire-compatibility registry", with its title, inputs,
 * assertions and comments kept. The rules over every registry entry and every legacy row stay in that file. Kubernetes'
 * switch ports or removes tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import {
  CONNECTION_FORM_URI_MODE,
  CONNECTION_STRING_ACCEPTED,
  compatibleEnginesFor,
  isExternalDatabaseType,
  SHIPPED_DATABASE_TYPES,
} from "@/lib/db/compatibility";
import { legacyRegisterTable } from "../../../helpers/legacy-register";

const exposable = legacyRegisterTable("exposable");
const readsFileAccessPosture = legacyRegisterTable("readsFileAccessPosture");

describe("wire-compatibility registry", () => {
  test("kubernetes ships as an external engine that keeps the read-only mode, is offered to MCP and has no relatives", () => {
    // A cluster the user already runs, reached over the API server's REST API; no relative is recorded.
    expect(SHIPPED_DATABASE_TYPES).toContain("kubernetes");
    expect(isExternalDatabaseType("kubernetes")).toBe(true);
    expect(compatibleEnginesFor("kubernetes")).toEqual([]);
    expect(legacyEngineGrants("kubernetes").readOnlyEnforced).toBe(true);
    // Offered with every answer machine-redacted.
    expect(exposable.kubernetes).toBe(true);
    expect(readsFileAccessPosture.kubernetes).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.kubernetes).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.kubernetes).toBe(false);
  });
});

/**
 * S3's place in the wire-compatibility registry: S3's case moved out of the shared test tests/unit/db/compatibility.test.ts,
 * under its describe path "wire-compatibility registry", with its title, inputs, assertions and comments kept. The rules
 * over every registry entry and every legacy row stay in that file. S3's switch ports or removes tests/unit/db/s3/ and
 * names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import {
  CONNECTION_FORM_URI_MODE,
  CONNECTION_STRING_ACCEPTED,
  compatibleEnginesFor,
  isExternalDatabaseType,
  SHIPPED_DATABASE_TYPES,
  WIRE_COMPATIBLE_ENGINES,
} from "@/lib/db/compatibility";
import { legacyRegisterTable } from "../../../helpers/legacy-register";

const agentCredentialRequired = legacyRegisterTable("agentCredentialRequired");
const exposable = legacyRegisterTable("exposable");
const statementRead = legacyRegisterTable("statementRead");
const readsFileAccessPosture = legacyRegisterTable("readsFileAccessPosture");

describe("wire-compatibility registry", () => {
  test("s3 ships as an external engine that keeps the read-only mode, is offered to MCP under an agent key alone, and has no relatives", () => {
    // S3-compatible object storage the user already runs, reached over the S3 REST API by a client of this repository's
    // own. MinIO, Silo, Garage and RustFS are the servers the s3 driver itself was verified on, not relatives:
    // counting them would count one product twice.
    expect(SHIPPED_DATABASE_TYPES).toContain("s3");
    expect(isExternalDatabaseType("s3")).toBe(true);
    expect(compatibleEnginesFor("s3")).toEqual([]);
    expect(legacyEngineGrants("s3").readOnlyEnforced).toBe(true);
    expect(exposable.s3).toBe(true);
    expect(statementRead.s3).toBe(true);
    expect(agentCredentialRequired.s3).toBe(true);
    expect(readsFileAccessPosture.s3).toBe(false);
    expect(CONNECTION_FORM_URI_MODE.s3).toBe(false);
    expect(CONNECTION_STRING_ACCEPTED.s3).toBe(false);
    const relatives = WIRE_COMPATIBLE_ENGINES.map((engine) => engine.name);
    for (const server of ["MinIO", "Silo", "Garage", "RustFS"]) expect(relatives).not.toContain(server);
  });
});

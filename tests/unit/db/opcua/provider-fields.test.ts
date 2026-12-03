/**
 * The fields OPC UA's provider is handed: OPC UA's half split out of the shared test
 * tests/unit/lib/db/provider-connection.test.ts, "providerConnection, the connection a provider is built from (FND-2) >
 * a provider is handed the read roots only where its engine's grant holds agent and MCP reads to them", under a title
 * naming OPC UA, its list and roots kept. The shared title keeps the rule over every engine on PostgreSQL's row and a
 * crafted grant of it. OPC UA's switch removes tests/unit/db/opcua/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { providerConnection, providerFields } from "@/lib/db/provider-connection";
import { censusConnection } from "../../../helpers/census-connection";

describe("providerConnection, the connection a provider is built from (FND-2)", () => {
  test("OPC UA's provider is handed its list, element for element, the roots in the place its seed-only row held them", () => {
    // OPC UA's grant states the claim: its list is the one the base handed, element for element, the roots in the
    // place its seed-only row held them.
    expect(providerFields("opcua")).toEqual([
      "host",
      "user",
      "password",
      "securityMode",
      "serverCertificateThumbprint",
      "securityPolicyUri",
      "clientCertificatePath",
      "clientPrivateKeyPath",
      "agentReadRoots",
      "port",
      "id",
      "name",
      "type",
      "queryTimeout",
      "readOnly",
      "managed",
      "seedId",
    ]);
    const roots = ["nsu=urn:plant;s=Line1"];
    const plant = { ...censusConnection("opcua"), agentReadRoots: roots };
    expect(providerConnection(plant).agentReadRoots).toEqual(roots);
  });
});

/**
 * OPC UA's seed fields through the seed filter: the three cases of the describe "filterByRoles: engine-specific fields"
 * that name OPC UA, moved out of the shared test tests/unit/seed/connection-filter.test.ts with their titles, describe
 * path, inputs, assertions and comments kept, and the file-local `baseConn` they read copied. The rules over every
 * engine stay in that file: a field an engine declares with no dialog reaches the server's copy and no other engine's,
 * on a planted package engine ("carries a seed's fields its engine declares with no dialog through to the server's copy,
 * and a seed of another engine carries none"), and a declared field carried to the managed connection, on a planted
 * package engine's SASL mechanism and on a field a crafted legacy record declares (tests/unit/seed/types.test.ts, "a
 * legacy engine's seed keeps a field its engine declares and strips one it does not"). OPC UA's switch removes
 * tests/unit/db/opcua/ whole and names each title here in its case table.
 */
import { describe, expect, it } from "bun:test";
import { filterByRoles } from "@/lib/seed/connection-filter";
import type { SeedConnection } from "@/lib/seed/types";

const baseConn: SeedConnection = {
  id: "test",
  name: "Test",
  type: "postgres",
  host: "localhost",
  roles: ["*"],
};

describe("filterByRoles: engine-specific fields", () => {
  /**
   * THE OTHER HALF OF THE SEED ROUND TRIP, and for OPC UA it is the half that carries a safety
   * property: a pin dropped here leaves a connection that is LISTED as pinned, opens to the right
   * address, and trusts whatever certificate the server presents. The schema half is pinned in
   * `tests/unit/seed/types.test.ts`; this is the hand-written field list, where a field can be
   * validated above and silently not copied.
   */
  it("carries an OPC UA connection's mode, pin and deployment paths through (#1677)", () => {
    const [managed] = filterByRoles(
      [
        {
          ...baseConn,
          type: "opcua",
          host: "opc.tcp://plc.ornek.net:4840/UA/Server",
          securityMode: "SignAndEncrypt",
          serverCertificateThumbprint: "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a",
          securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
          clientCertificatePath: "/run/secrets/opcua/client.der",
          clientPrivateKeyPath: "/run/secrets/opcua/client.pem",
        } as SeedConnection,
      ],
      ["user"],
    );
    const [none] = filterByRoles([{ ...baseConn, type: "opcua", host: "opc.tcp://plc:4840" }], ["user"]);

    // The mode and the pin are fields OPC UA declares for itself, read by name: no core type names either.
    const memberOf = (connection: object, field: string) => (connection as Readonly<Record<string, unknown>>)[field];
    expect(memberOf(managed, "securityMode")).toBe("SignAndEncrypt");
    expect(memberOf(managed, "serverCertificateThumbprint")).toBe(
      "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a",
    );
    expect(memberOf(managed, "securityPolicyUri")).toBe("http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256");
    expect(memberOf(managed, "clientCertificatePath")).toBe("/run/secrets/opcua/client.der");
    expect(memberOf(managed, "clientPrivateKeyPath")).toBe("/run/secrets/opcua/client.pem");
    // And absent stays absent, so the copy is of what the file said rather than of a default.
    expect(memberOf(none, "securityMode")).toBeUndefined();
    expect(memberOf(none, "serverCertificateThumbprint")).toBeUndefined();
  });

  it("carries an OPC UA connection's mode and pin through, and a connection of another engine carries neither", () => {
    // OPC UA declares both for itself, so only a seed of its engine keeps them: no provider of another engine reads them.
    const pin = "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a";
    const fields = { securityMode: "Sign", serverCertificateThumbprint: pin };
    const [managed, other] = filterByRoles(
      [
        { ...baseConn, id: "plant", type: "opcua", host: "opc.tcp://plc:4840", ...fields } as SeedConnection,
        { ...baseConn, id: "other", ...fields } as SeedConnection,
      ],
      ["user"],
    );

    expect(managed).toMatchObject(fields);
    expect(Object.hasOwn(other, "securityMode")).toBe(false);
    expect(Object.hasOwn(other, "serverCertificateThumbprint")).toBe(false);
  });

  it("carries an OPC UA seed's policy and client identity paths through to the server's copy, and a seed of another engine carries none", () => {
    // OPC UA declares the three for itself with no dialog: the server's copy of its seed keeps them, and the managed
    // list withholds them from the browser (src/app/api/connections/managed/route.ts); no provider of another engine
    // reads them. Dropped here, a deployment that mounted a client certificate would dial with a freshly generated one
    // instead, which a server holding a trust list refuses.
    const fields = {
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: "/run/secrets/opcua/client.der",
      clientPrivateKeyPath: "/run/secrets/opcua/client.pem",
    };
    const [managed, other] = filterByRoles(
      [
        { ...baseConn, id: "plant", type: "opcua", host: "opc.tcp://plc:4840", ...fields } as SeedConnection,
        { ...baseConn, id: "other", ...fields } as SeedConnection,
      ],
      ["user"],
    );

    expect(managed).toMatchObject(fields);
    for (const field of Object.keys(fields)) expect([field, Object.hasOwn(other, field)]).toEqual([field, false]);
  });
});

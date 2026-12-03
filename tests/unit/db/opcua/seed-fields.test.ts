/**
 * OPC UA's mode, pin and deployment paths at seed load: the describe "SeedConfigSchema: OPC UA's mode, pin and
 * deployment paths" moved out of the shared test tests/unit/seed/types.test.ts whole, its titles, describe path, inputs,
 * assertions and comments kept. The rules over every engine stay in that file on planted fields: "SeedConfigSchema: a
 * field a legacy engine declares for itself", "SeedConfigSchema: a field a package engine declares for itself" and
 * "SeedConfigSchema: a select field's value and its engine's declared choices", and a declared field refused on another
 * engine's seed in tests/unit/seed/seed-only-fields.test.ts, "a provider package engine's seed-only fields on another
 * engine's seed". OPC UA's switch removes tests/unit/db/opcua/ whole and names each title here in its case table.
 */
import { describe, expect, it } from "bun:test";
import { SeedConfigSchema } from "@/lib/seed/types";

/**
 * OPC UA's five fields (#1677), and the reason this block exists at all.
 *
 * THE PIN IS THE PROVIDER'S WHOLE SAFETY PROPERTY, AND ZOD DROPPED IT IN SILENCE. Measured before
 * the fields were declared: a seed file naming `securityMode: "SignAndEncrypt"` and a thumbprint
 * parsed, validated and reached the provider with NEITHER - an unpinned connection, dialled with
 * the library's default, which trusts a server on first sight and keeps trusting a replacement
 * certificate after the server is rebuilt. An operator who seeded a pinned plant connection was
 * handed the one thing the mode exists to prevent, and nothing anywhere said so.
 *
 * The mode and the pin are fields OPC UA declares for itself, which the core connection schema names no member for, so
 * each case parses a seed file, as the load does.
 */
describe("SeedConfigSchema: OPC UA's mode, pin and deployment paths", () => {
  const opcua = {
    id: "plant",
    name: "Plant",
    type: "opcua",
    host: "opc.tcp://plc.ornek.net:4840/UA/Server",
    ssl: { mode: "disable" },
    roles: ["*"],
  };
  const pin = "B9:43:2E:D1:31:E3:00:92:D2:A0:61:92:84:76:3A:40:3C:33:FC:39:29:54:67:28:86:4B:27:B4:75:C9:52:9A";
  const fileOf = (entry: Record<string, unknown>) => SeedConfigSchema.safeParse({ version: "1", connections: [entry] });
  /** The member `field` of a parsed connection, read by name: the mode and the pin are no core type's members. */
  const memberOf = (connection: object | undefined, field: string): unknown =>
    (connection as Readonly<Record<string, unknown>> | undefined)?.[field];

  it("carries the mode, the pin and the three deployment paths through validation", () => {
    const result = fileOf({
      ...opcua,
      securityMode: "SignAndEncrypt",
      serverCertificateThumbprint: pin,
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: "/run/secrets/opcua/client.der",
      clientPrivateKeyPath: "/run/secrets/opcua/client.pem",
    });

    expect(result.success).toBe(true);
    const connection = result.data?.connections[0];
    expect(memberOf(connection, "securityMode")).toBe("SignAndEncrypt");
    expect(memberOf(connection, "serverCertificateThumbprint")).toBe(pin);
    expect(memberOf(connection, "securityPolicyUri")).toBe("http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256");
    expect(memberOf(connection, "clientCertificatePath")).toBe("/run/secrets/opcua/client.der");
    expect(memberOf(connection, "clientPrivateKeyPath")).toBe("/run/secrets/opcua/client.pem");
  });

  it.each(["None", "Sign", "SignAndEncrypt"])("accepts the mode %s, which is the server's own word", (mode) => {
    const result = fileOf({ ...opcua, securityMode: mode });

    expect(result.success).toBe(true);
    expect(memberOf(result.data?.connections[0], "securityMode")).toBe(mode);
  });

  it.each([
    ["a mode this engine does not have", "verify-full"],
    ["a mode spelled in the wrong case", "signandencrypt"],
    ["an empty mode", ""],
    ["an environment reference, which is resolved for no such field", "${OPCUA_MODE}"],
    ["a mode that is not text", 3],
  ])("rejects %s, naming the field", (_label, mode) => {
    const result = fileOf({ ...opcua, securityMode: mode });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.securityMode"]);
  });

  it.each([
    "securityMode",
    "serverCertificateThumbprint",
    "securityPolicyUri",
    "clientCertificatePath",
    "clientPrivateKeyPath",
  ])("refuses %s on another engine, where no provider reads it", (field) => {
    const result = fileOf({
      id: "pg",
      name: "Postgres",
      type: "postgres",
      host: "db.ornek.net",
      ssl: { mode: "verify-full" },
      roles: ["*"],
      [field]: field === "securityMode" ? "SignAndEncrypt" : "value",
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain(`connections.0.${field}`);
  });
});

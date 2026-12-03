/**
 * OPC UA's seed-only fields at seed load: the two cases of the describe "seed-only fields at load" that name OPC UA,
 * moved out of the shared test tests/unit/seed/seed-only-fields.test.ts with their titles, describe path, inputs and
 * assertions kept, and the sentence they read, OPC UA's declaration's seed-only refusal. The rules over every engine stay
 * in that file on planted package engines, in the describe "a provider package engine's seed-only fields on another
 * engine's seed". OPC UA's switch removes tests/unit/db/opcua/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { seedBase, seedFileIssues } from "../connection-string/fixtures";

const OPCUA_SENTENCE = (field: string) =>
  `${field} is OPC UA only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove ${field} from this connection.`;

describe("seed-only fields at load", () => {
  test("an OPC UA field on postgres is refused at its path", () => {
    // Parsed as a seed file's entry: OPC UA declares its client identity paths for itself, so the core connection schema
    // names them nowhere, and the file's schema of every bundled engine takes them to refuse them with OPC UA's sentence.
    for (const field of ["clientCertificatePath", "clientPrivateKeyPath"]) {
      const issues = seedFileIssues({ ...seedBase("postgres"), [field]: "/c" });
      expect(issues.map(({ path, message }) => ({ path, message }))).toEqual([
        { path: [field], message: OPCUA_SENTENCE(field) },
      ]);
    }
  });

  test("opcua carries all five of its fields with no seed-only issue", () => {
    // Parsed as a seed file's entry: OPC UA declares its mode and pin for itself, so only its file schema reads them.
    const issues = seedFileIssues({
      ...seedBase("opcua"),
      securityMode: "SignAndEncrypt",
      serverCertificateThumbprint: "a".repeat(64),
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
      clientCertificatePath: "/c",
      clientPrivateKeyPath: "/k",
    });
    expect(issues.filter((i) => i.message.includes("OPC UA only"))).toEqual([]);
  });
});

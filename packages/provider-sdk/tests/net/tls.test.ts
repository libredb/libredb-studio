/**
 * The identity half of the TLS options, `tlsIdentityOptions`: the server name sent and the check every certificate
 * meets, for a driver that takes its own trust and client pair and needs only the name added.
 *
 * The certificates are node:tls's own peer-certificate shape, written out by hand: `checkServerIdentity` reads only
 * the subject and the subject alternative names, so no handshake is needed to hold which name is checked.
 */
import { describe, expect, test } from "bun:test";
import type { PeerCertificate } from "node:tls";
import { tlsConnectOptions, tlsIdentityOptions } from "@libredb/provider-sdk/net";

/** A peer certificate as node:tls hands it to `checkServerIdentity`, naming `subjectaltname` only. */
function certificateNaming(subjectaltname: string): PeerCertificate {
  return { subject: { CN: "test-leaf" }, subjectaltname } as unknown as PeerCertificate;
}

/** What a certificate of the tunnel's local forward names, and what the far end's names. */
const LOCAL_FORWARD = certificateNaming("DNS:localhost, IP Address:127.0.0.1");
const FAR_END = certificateNaming("DNS:db.far.test");

describe("tlsIdentityOptions", () => {
  test("tlsIdentityOptions sends a server name for a DNS identity and none for an IP literal", () => {
    expect(tlsIdentityOptions("db.far.test").servername).toBe("db.far.test");
    expect(Object.hasOwn(tlsIdentityOptions("10.0.0.5"), "servername")).toBe(false);
    expect(Object.hasOwn(tlsIdentityOptions("fd00::5"), "servername")).toBe(false);
  });

  test("tlsIdentityOptions checks a certificate against the identity, never against the address dialled", () => {
    const { checkServerIdentity } = tlsIdentityOptions("db.far.test");
    if (checkServerIdentity === undefined) throw new Error("tlsIdentityOptions gave no checkServerIdentity");
    // The socket dials the tunnel's local forward, 127.0.0.1, which the impostor's certificate names.
    expect(checkServerIdentity("127.0.0.1", LOCAL_FORWARD)?.message).toContain("db.far.test");
    expect(checkServerIdentity("127.0.0.1", FAR_END)).toBeUndefined();
  });

  test("tlsConnectOptions carries tlsIdentityOptions' server name and check", () => {
    for (const identity of ["db.far.test", "10.0.0.5"]) {
      const connect = tlsConnectOptions({ rejectUnauthorized: true, identity });
      const named = tlsIdentityOptions(identity);
      expect(connect.servername).toBe(named.servername);
      for (const certificate of [LOCAL_FORWARD, FAR_END]) {
        expect(connect.checkServerIdentity?.("127.0.0.1", certificate)?.message).toBe(
          named.checkServerIdentity?.("127.0.0.1", certificate)?.message,
        );
      }
    }
  });
});

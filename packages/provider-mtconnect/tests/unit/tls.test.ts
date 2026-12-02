/**
 * The TLS the record builds its transport with, from the open's SSL / TLS settings, read off the options the record
 * handed its transport seam: `require` encrypts and verifies nothing, because a self-hosted agent ordinarily presents a
 * self-signed certificate; every `verify-` mode verifies; under an SSH tunnel the certificate is checked against the
 * tunnel's far end, the agent the user named, never the local forward the transport dials; and half a client pair is
 * refused before any transport is built. A real verify-full read against a TLS agent is held by the integration suite.
 */
import { describe, expect, test } from "bun:test";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import { capture } from "../helpers/captures";
import { kindOf, rejection, servedProvider } from "../helpers/served";
import { standIn } from "../helpers/stand-in";

/** The options the record built its transport with for an open of `tls`, and the request it sent. */
async function opened(tls: TlsSettings | undefined, tunnelFarEnd?: { host: string; port: number }) {
  const stand = standIn({ "/current": capture("current") });
  const provider = servedProvider(
    {
      connection: { host: "127.0.0.1", port: 15000 },
      ...(tls === undefined ? {} : { tls }),
      ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    },
    stand.createTransport,
  );
  await provider.connect();
  await provider.disconnect();
  return { options: stand.built[0], url: stand.recorded[0]?.url };
}

describe("the TLS the transport is built with", () => {
  test("require encrypts and verifies nothing, and every verify mode verifies", async () => {
    const plain = await opened(undefined);
    expect(plain.options?.tls).toBeNull();
    expect(plain.url).toBe("http://127.0.0.1:15000/current");
    expect((await opened({ mode: "disable" })).options?.tls).toBeNull();
    const required = await opened({ mode: "require" });
    expect(required.options?.tls).toEqual({ rejectUnauthorized: false, identity: "127.0.0.1" });
    expect(required.url).toBe("https://127.0.0.1:15000/current");
    for (const mode of ["verify-system", "verify-ca", "verify-full"] as const) {
      const ca = `-----BEGIN CERTIFICATE-----\n${crypto.randomUUID()}\n-----END CERTIFICATE-----\n`;
      // oxlint-disable-next-line no-await-in-loop -- each mode opens its own session, one after the other.
      const verified = await opened({ mode, caCert: ca });
      expect({ mode, tls: verified.options?.tls }).toEqual({
        mode,
        tls: { rejectUnauthorized: true, ca: Buffer.from(ca, "utf8"), identity: "127.0.0.1" },
      });
    }
  });

  test("the certificate is checked against the far end under a tunnel", async () => {
    const tunnelled = await opened({ mode: "verify-full" }, { host: "agent.plant.example", port: 5000 });
    // The transport dials the local forward, and checks the certificate against the agent the user named.
    expect(tunnelled.url).toBe("https://127.0.0.1:15000/current");
    expect(tunnelled.options?.tls).toEqual({ rejectUnauthorized: true, identity: "agent.plant.example" });
  });

  test("half a client pair is refused before any request", async () => {
    const stand = standIn({ "/current": capture("current") });
    const provider = servedProvider(
      { tls: { mode: "verify-full", clientCert: `cert ${crypto.randomUUID()}` } },
      stand.createTransport,
    );
    const refused = await rejection(provider.connect());
    expect({ kind: kindOf(refused), message: (refused as Error).message }).toEqual({
      kind: "config",
      message: "Invalid ssl.clientCert and ssl.clientKey: give both or neither",
    });
    expect(stand.built).toEqual([]);
    expect(stand.recorded).toEqual([]);
  });
});

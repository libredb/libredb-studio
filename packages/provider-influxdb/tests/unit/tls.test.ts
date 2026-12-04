/**
 * The TLS the SSL / TLS settings yield, as the route-table client's transport is handed it: Studio's rule for a mode,
 * the name the server's certificate is checked against, the certificates carried as given, and every malformed member
 * refused by name, never read as plaintext or as "do not verify", and never repeated. Each case reads what
 * `buildInfluxConnectionOptions` answers from an open's context, which the transport takes as it is.
 */
import { describe, expect, test } from "bun:test";
import { buildInfluxConnectionOptions, type InfluxType } from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/kinds";

const open = (
  tls: unknown,
  tunnelFarEnd?: { host: string; port: number },
  engine: InfluxType = "influxdb",
): ReturnType<typeof buildInfluxConnectionOptions> =>
  buildInfluxConnectionOptions({
    engine,
    connection: { host: tunnelFarEnd === undefined ? "influx.test" : "127.0.0.1", port: 41_001 },
    ...(tls === undefined ? {} : { tls: tls as never }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    refuseWrites: false,
  });

/** The refusal `run` raised, held to be the config kind and to repeat nothing of `material`. */
function refusedWith(run: () => unknown, material?: string): string {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DatabaseConfigError);
  expect((thrown as DatabaseConfigError).kind).toBe("config");
  const message = (thrown as Error).message;
  if (material !== undefined) expect(message).not.toContain(material);
  return message;
}

describe("the TLS of an SSL mode", () => {
  test("require encrypts and verifies nothing, every verify mode verifies, and the settings' own flag wins", () => {
    for (const engine of ["influxdb", "influxdb3"] as const) {
      const required = open({ mode: "require" }, undefined, engine);
      expect(required.origin.scheme).toBe("https");
      expect(required.tls?.rejectUnauthorized).toBe(false);
      for (const mode of ["verify-system", "verify-ca", "verify-full"]) {
        const verified = open({ mode }, undefined, engine);
        expect(verified.origin.scheme).toBe("https");
        expect(verified.tls?.rejectUnauthorized).toBe(true);
      }
    }
    expect(open({ mode: "verify-full", rejectUnauthorized: false }).tls?.rejectUnauthorized).toBe(false);
    expect(open({ mode: "require", rejectUnauthorized: true }).tls?.rejectUnauthorized).toBe(true);
    expect(open({ mode: "disable" }).tls).toBeNull();
    expect(open(undefined).tls).toBeNull();
  });

  test("settings with no mode verify, as verify-full does, never read as plaintext", () => {
    const options = open({});
    expect(options.origin.scheme).toBe("https");
    expect(options.tls?.rejectUnauthorized).toBe(true);
  });

  test("the certificate is checked against the far end under a tunnel", () => {
    const tunnelled = open({ mode: "verify-full" }, { host: "influx.internal", port: 8443 });
    // The local forward is dialled, and the far end is the identity.
    expect(tunnelled.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 41_001 });
    expect(tunnelled.tls?.identity).toBe("influx.internal");
    expect(open({ mode: "verify-full" }, { host: "[fd00::5]", port: 8443 }).tls?.identity).toBe("fd00::5");
    expect(open({ mode: "verify-full" }).tls?.identity).toBe("influx.test");
  });

  test("the CA and a client pair are carried as the bytes of their text, and a cleared field is left out", () => {
    const [ca, cert, key] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const tls = open({ mode: "verify-ca", caCert: ca, clientCert: cert, clientKey: key }).tls;
    expect(tls?.ca?.toString("utf8")).toBe(ca);
    expect(tls?.cert?.toString("utf8")).toBe(cert);
    expect(tls?.key?.toString("utf8")).toBe(key);
    const cleared = open({ mode: "verify-ca", caCert: "", clientCert: "", clientKey: "" }).tls;
    expect(cleared).toEqual({ rejectUnauthorized: true, identity: "influx.test" });
  });

  test("half a client pair is refused before any request", () => {
    const material = crypto.randomUUID();
    for (const half of [{ clientCert: material }, { clientKey: material }]) {
      expect(refusedWith(() => open({ mode: "verify-full", ...half }), material)).toBe(
        "Invalid ssl.clientCert and ssl.clientKey: give both or neither",
      );
    }
  });

  test("a malformed member is refused by name and never repeated", () => {
    const material = crypto.randomUUID();
    expect(refusedWith(() => open(false))).toBe("Invalid ssl: expected an object");
    expect(refusedWith(() => open([material]), material)).toBe("Invalid ssl: expected an object");
    expect(refusedWith(() => open({ mode: material }), material)).toBe(
      "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full",
    );
    expect(refusedWith(() => open({ mode: "require", rejectUnauthorized: "no" }))).toBe(
      "Invalid ssl.rejectUnauthorized: expected true or false",
    );
    expect(refusedWith(() => open({ mode: "verify-ca", caCert: 7 }))).toBe("Invalid ssl.caCert: expected PEM text");
    expect(refusedWith(() => open({ mode: "verify-ca", clientCert: [material], clientKey: material }), material)).toBe(
      "Invalid ssl.clientCert: expected PEM text",
    );
  });
});

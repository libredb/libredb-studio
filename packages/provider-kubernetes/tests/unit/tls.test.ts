/**
 * The TLS an open's SSL mode yields (`ctx.tls`), as the session's transport is handed it: Studio's rule for a mode,
 * the name the server's certificate is checked against, and a client pair given whole or not at all.
 *
 * The identity is the TLS server name when the connection sets one, else the tunnel's far end when an SSH tunnel
 * carries the connection (`ctx.tunnelFarEnd`), else the host, so it is never the local forward the socket dials. A mode
 * that checks no certificate is the operator's to allow (connection-options.test.ts), never the package's default.
 */
import { describe, expect, test } from "bun:test";
import { readClusterEndpoint } from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/failures";
import { tlsMaterial } from "../../src/tls";
import { kubernetesConnection, openInput } from "../helpers/connection";

describe("the TLS of an SSL mode", () => {
  test("require encrypts and verifies nothing, every verify mode verifies, and disable or no settings is plaintext", () => {
    expect(tlsMaterial({ mode: "require" }, "api.example")?.rejectUnauthorized).toBe(false);
    for (const mode of ["verify-system", "verify-ca", "verify-full"] as const)
      expect(tlsMaterial({ mode }, "api.example")?.rejectUnauthorized).toBe(true);
    // The setting's own `rejectUnauthorized` wins over the mode's default, as Studio's rule reads it.
    expect(tlsMaterial({ mode: "verify-full", rejectUnauthorized: false }, "api.example")?.rejectUnauthorized).toBe(
      false,
    );
    expect(tlsMaterial({ mode: "require", rejectUnauthorized: true }, "api.example")?.rejectUnauthorized).toBe(true);
    expect(tlsMaterial({ mode: "disable" }, "api.example")).toBeNull();
    expect(tlsMaterial(undefined, "api.example")).toBeNull();
  });

  test("the CA and a client pair are handed on as bytes, and a cleared field is no certificate", () => {
    const [ca, cert, key] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const material = tlsMaterial({ mode: "verify-full", caCert: ca, clientCert: cert, clientKey: key }, "api.example");
    expect(material?.ca?.toString("utf8")).toBe(ca);
    expect(material?.cert?.toString("utf8")).toBe(cert);
    expect(material?.key?.toString("utf8")).toBe(key);
    expect(material?.identity).toBe("api.example");
    const cleared = tlsMaterial({ mode: "verify-full", caCert: "", clientCert: "", clientKey: "" }, "api.example");
    expect(cleared).toEqual({ rejectUnauthorized: true, identity: "api.example" });
  });

  test("a mode Studio does not offer is refused, never read as plaintext or as no check", () => {
    let thrown: unknown;
    try {
      tlsMaterial({ mode: "prefer" as never }, "api.example");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as Error).message).toBe(
      "Invalid ssl.mode: expected disable, require, verify-system, verify-ca or verify-full",
    );
  });

  test("half a client pair is refused before any request, never naming the material", () => {
    const material = crypto.randomUUID();
    for (const half of [{ clientCert: material }, { clientKey: material }]) {
      let thrown: unknown;
      try {
        tlsMaterial({ mode: "verify-full", ...half }, "api.example");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DatabaseConfigError);
      expect((thrown as Error).message).toBe("Invalid ssl.clientCert and ssl.clientKey: give both or neither");
      expect((thrown as Error).message).not.toContain(material);
    }
  });
});

describe("the identity a certificate is checked against", () => {
  test("is the far end under a tunnel, never the local forward, and the TLS server name over both", () => {
    const forward = kubernetesConnection({ host: "127.0.0.1", port: 41_001 });
    const tunnelled = readClusterEndpoint(openInput(forward, { tunnelFarEnd: { host: "api.internal", port: 6443 } }));
    expect(tunnelled.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 41_001 });
    expect(tunnelled.tls?.identity).toBe("api.internal");
    expect(tunnelled.tls?.rejectUnauthorized).toBe(true);
    // An IPv6 far end is the identity without its brackets.
    expect(
      readClusterEndpoint(openInput(forward, { tunnelFarEnd: { host: "[fd00::5]", port: 6443 } })).tls?.identity,
    ).toBe("fd00::5");
    const named = kubernetesConnection({ host: "127.0.0.1", port: 41_001, tlsServerName: "kubernetes.default.svc" });
    expect(
      readClusterEndpoint(openInput(named, { tunnelFarEnd: { host: "api.internal", port: 6443 } })).tls?.identity,
    ).toBe("kubernetes.default.svc");
    // With no tunnel and no server name, the host the connection names.
    expect(readClusterEndpoint(openInput(kubernetesConnection())).tls?.identity).toBe("api.example");
  });
});

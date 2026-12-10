/**
 * What an open context says about where to dial and whether to dial it with TLS, and the register map it keeps.
 *
 * The legacy provider read `config.ssl?.enabled`, and Studio's SSL panel has no `enabled`: it has `mode`, and `enabled`
 * belongs to the SSH tunnel. The test was never true, so `mbaps` could not be reached from the dialog while six
 * sentences of the product said otherwise. The package reads the call's `ctx.tls`, whose mode the host has already held
 * to the modes the manifest declares, and these cases measure what it yields without opening anything.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConnectionFieldValues, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { modbusEndpoint, registerMapOf } from "../../src/connection-options";
import { ModbusConfigError as DatabaseConfigError } from "../../src/errors";

/**
 * The panel's PEM texts, made at run time: the package carries each as the bytes of its text and never parses one, so
 * any distinct text holds where each lands, and no key marker is written in the source.
 */
const CA = randomUUID();
const PEM = randomUUID();
const KEY = randomUUID();

const input = (
  connection: Record<string, unknown> = { host: "plant.internal", port: 502 },
  tls?: TlsSettings,
  tunnelFarEnd?: TunnelFarEnd,
) => ({
  connection: connection as ConnectionFieldValues,
  ...(tls === undefined ? {} : { tls }),
  ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
});

describe("the dial target", () => {
  test("host and port as the connection gives them", () => {
    expect(modbusEndpoint(input())).toEqual({ host: "plant.internal", port: 502 });
  });

  test("502 where no port is set, and the local device where no host is", () => {
    const endpoint = modbusEndpoint(input({}));

    expect(endpoint).toEqual({ host: "127.0.0.1", port: 502 });
  });

  test("a field of the wrong type is refused by name before any socket", () => {
    // The dialog writes a string or a number; anything else is a caller's defect, never coerced into an address.
    expect(() => modbusEndpoint(input({ host: 7, port: 502 }))).toThrow(
      new DatabaseConfigError("The connection's host must be a string; nothing was sent."),
    );
    expect(() => modbusEndpoint(input({ host: "plant.internal", port: "502" }))).toThrow(
      new DatabaseConfigError("The connection's port must be a number; nothing was sent."),
    );
    expect(() => registerMapOf({ registerMap: ["volts"] } as unknown as ConnectionFieldValues)).toThrow(
      new DatabaseConfigError("The connection's registerMap must be a string; nothing was sent."),
    );
    // A field the connection holds as null reads as absent, as the dialog writes a cleared box.
    expect(modbusEndpoint(input({ host: null, port: null }))).toEqual({ host: "127.0.0.1", port: 502 });
    expect(registerMapOf({ registerMap: null } as unknown as ConnectionFieldValues)).toBeUndefined();
    expect(registerMapOf({ registerMap: "[]" })).toBe("[]");
  });
});

describe("the SSL / TLS panel reaches the dial", () => {
  test("no panel is a plain mbap dial, and `tls` is absent rather than empty", () => {
    // Absent, not `{}`: the client branches on `endpoint.tls === undefined` to choose between a
    // net and a TLS socket, so an empty object would ask for a handshake with no material.
    expect(modbusEndpoint(input())).not.toHaveProperty("tls");
  });

  test("`disable` is no TLS, not TLS that verifies nothing", () => {
    expect(modbusEndpoint(input(undefined, { mode: "disable" }))).not.toHaveProperty("tls");
  });

  test("a plaintext dial needs no name to check a certificate against, so an empty host is dialled as given", () => {
    expect(modbusEndpoint(input({ host: "", port: 502 }))).toEqual({ host: "", port: 502 });
    expect(modbusEndpoint(input({ host: "", port: 502 }, { mode: "disable" }))).toEqual({ host: "", port: 502 });
  });

  test("a verifying mode asks for a handshake that checks the chain", () => {
    const endpoint = modbusEndpoint(input(undefined, { mode: "verify-full" }));

    expect(endpoint.tls?.rejectUnauthorized).toBe(true);
    // The host the user typed, which is what the certificate is checked against - not the address
    // the lookup returned.
    expect(endpoint.tls?.identity).toBe("plant.internal");
  });

  test("through an SSH tunnel the certificate is checked against the far end, not the local forward the dial reaches", () => {
    // The host writes the tunnel's local end into host and port and hands the device it forwards to as the far end.
    const endpoint = modbusEndpoint(
      input({ host: "127.0.0.1", port: 40502 }, { mode: "verify-full" }, { host: "plant.internal", port: 802 }),
    );

    expect(endpoint.host).toBe("127.0.0.1");
    expect(endpoint.port).toBe(40502);
    expect(endpoint.tls?.identity).toBe("plant.internal");
  });

  test("the trust anchor and the client pair are carried, which is what mbaps roles need", () => {
    // The refusal for exception 01 says a device "refused the certificate's role", so the client
    // pair is the half of the panel that sentence depends on.
    const endpoint = modbusEndpoint(
      input(undefined, { mode: "verify-full", caCert: CA, clientCert: PEM, clientKey: KEY }),
    );

    expect(endpoint.tls?.ca).toEqual(Buffer.from(CA, "utf8"));
    expect(endpoint.tls?.cert).toEqual(Buffer.from(PEM, "utf8"));
    expect(endpoint.tls?.key).toEqual(Buffer.from(KEY, "utf8"));
  });

  test("half a client pair is refused rather than dialled with half of one", () => {
    expect(() => modbusEndpoint(input(undefined, { mode: "verify-full", clientCert: PEM }))).toThrow(
      DatabaseConfigError,
    );
  });

  test("a mode the panel does not define is refused, not read as one that verifies", () => {
    const wrong = { mode: "sometimes" } as unknown as TlsSettings;

    expect(() => modbusEndpoint(input(undefined, wrong))).toThrow(DatabaseConfigError);
  });
});

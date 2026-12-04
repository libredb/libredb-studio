/**
 * The TLS a Prometheus connection's SSL mode yields, and the server it checks the certificate of: the URL's host
 * directly, the SSH tunnel's far end through a tunnel, never the tunnel's local forward that the URL names then.
 *
 * The mapping is read from what `prometheusConnection` answers for an open's context, the legacy provider's
 * `tlsMaterialFor` and its far end rule. The identity cases send through the session's sender (`send.ts`) to local
 * listeners with certificates made at run time (tests/helpers/listeners.ts): the tunnel's local end is a listener on
 * 127.0.0.1 and its far end is the host the context names, `prometheus.far.test`. "Accepted" means the listener
 * received the request after the handshake; "refused" means it did not. Through a tunnel the failure names the host
 * the certificate was checked against; directly it keeps the runtime's code only.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { prometheusConnection } from "../../src/connection-options";
import { toPrometheusFailure } from "../../src/errors";
import { connectionHeaders, createHttpTransport, RESPONSE_BYTE_CAP } from "../../src/http-transport";
import { createRequestSender, type RequestSender } from "../../src/send";
import { RequestFailure } from "../../src/transport-failures";
import { passThroughEgress } from "../helpers/egress";
import {
  closeAll,
  FAR_END_HOST,
  httpsListener,
  type Listener,
  makeCertificates,
  type TransportCertificates,
} from "../helpers/listeners";

/** The TLS `ssl` yields for a connection to prometheus.test, with no tunnel. */
const tlsOf = (ssl: TlsSettings | undefined) =>
  prometheusConnection({
    connection: { host: "prometheus.test", port: 9090 },
    ...(ssl === undefined ? {} : { tls: ssl }),
  }).tls;

describe("tlsMaterialFor", () => {
  test("no TLS panel, and mode disable, mean plaintext", () => {
    expect(tlsOf(undefined)).toBeNull();
    expect(tlsOf({ mode: "disable" })).toBeNull();
    // The control: the first mode that encrypts is material.
    expect(tlsOf({ mode: "require" })).not.toBeNull();
  });

  test("disable ignores whatever material the panel still holds", () => {
    const held = { caCert: "the CA", clientCert: "the cert", clientKey: "the key", rejectUnauthorized: true };
    expect(tlsOf({ mode: "disable", ...held })).toBeNull();
    // The control: the same fields under a mode that encrypts are material.
    expect(tlsOf({ mode: "verify-ca", ...held })).not.toBeNull();
  });

  test.each([
    ["require", false],
    ["verify-system", true],
    ["verify-ca", true],
    ["verify-full", true],
  ] as const)("%s sets rejectUnauthorized to %p", (mode, rejectUnauthorized) => {
    expect(tlsOf({ mode })).toStrictEqual({ rejectUnauthorized, identity: "prometheus.test" });
  });

  test("an explicit rejectUnauthorized wins over the mode, both ways", () => {
    expect(tlsOf({ mode: "verify-full", rejectUnauthorized: false })).toStrictEqual({
      rejectUnauthorized: false,
      identity: "prometheus.test",
    });
    expect(tlsOf({ mode: "require", rejectUnauthorized: true })).toStrictEqual({
      rejectUnauthorized: true,
      identity: "prometheus.test",
    });
  });

  test("the CA, the client certificate and its key are copied under node:https's names", () => {
    const panel = { mode: "verify-ca", caCert: "the CA", clientCert: "the cert", clientKey: "the key" } as const;
    expect(tlsOf(panel)).toStrictEqual({
      rejectUnauthorized: true,
      ca: Buffer.from("the CA"),
      cert: Buffer.from("the cert"),
      key: Buffer.from("the key"),
      identity: "prometheus.test",
    });
  });

  test("an empty field is no material, rather than empty material", () => {
    // A cleared form field arrives as "", which is not a certificate.
    expect(tlsOf({ mode: "verify-ca", caCert: "", clientCert: "", clientKey: "" })).toStrictEqual({
      rejectUnauthorized: true,
      identity: "prometheus.test",
    });
    // The control: the same field with text in it is copied.
    expect(tlsOf({ mode: "verify-ca", caCert: "the CA" })).toStrictEqual({
      rejectUnauthorized: true,
      ca: Buffer.from("the CA"),
      identity: "prometheus.test",
    });
  });

  test("the certificate is checked against the far end under a tunnel, and against the host without one", () => {
    const tunnelled = (farEnd: TunnelFarEnd) =>
      prometheusConnection({
        connection: { host: "127.0.0.1", port: 41_001 },
        tls: { mode: "verify-full" },
        tunnelFarEnd: farEnd,
      });
    // The local forward is dialled, and the far end is the identity.
    expect(tunnelled({ host: "prometheus.internal", port: 9090 }).origin).toEqual({
      scheme: "https",
      host: "127.0.0.1",
      port: 41_001,
    });
    expect(tunnelled({ host: "prometheus.internal", port: 9090 }).tls?.identity).toBe("prometheus.internal");
    expect(tunnelled({ host: "[fd00::5]", port: 9090 }).tls?.identity).toBe("fd00::5");
    expect(tlsOf({ mode: "verify-full" })?.identity).toBe("prometheus.test");
    const direct = prometheusConnection({ connection: { host: "::1", port: 9090 }, tls: { mode: "verify-full" } });
    expect(direct.tls?.identity).toBe("::1");
  });
});

let certificates: TransportCertificates;
/** On 127.0.0.1, presenting the impostor's leaf, which names only the local forward. */
let local: Listener;
/** On 127.0.0.1, presenting the far end's own leaf, which names only prometheus.far.test. */
let far: Listener;
const senders: RequestSender[] = [];

beforeAll(async () => {
  certificates = makeCertificates();
  local = await httpsListener(certificates.local, (_request, response) => response.end("local"));
  far = await httpsListener(certificates.farName, (_request, response) => response.end("far"));
});

afterAll(async () => {
  for (const sender of senders.splice(0)) sender.close();
  await closeAll();
});

/** A verify-full connection trusting the run-time CA, to `listener` on 127.0.0.1, through a tunnel when one is named. */
function senderTo(listener: Listener, tunnelFarEnd?: TunnelFarEnd): RequestSender {
  const options = prometheusConnection({
    connection: { host: "127.0.0.1", port: listener.port },
    tls: { mode: "verify-full", caCert: certificates.ca },
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
  });
  const sender = createRequestSender({
    origin: options.origin,
    tls: options.tls,
    headers: {},
    socketEgress: passThroughEgress(),
    ...(options.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: options.tunnelFarEnd }),
  });
  senders.push(sender);
  return sender;
}

/** What a send to `listener` answered or failed with, and how many requests reached the listener meanwhile. */
async function sendTo(
  listener: Listener,
  tunnelFarEnd?: TunnelFarEnd,
): Promise<{ readonly outcome: unknown; readonly taken: number }> {
  const before = listener.seen.length;
  const outcome = await senderTo(listener, tunnelFarEnd)
    .send({
      method: "GET",
      url: new URL(`https://127.0.0.1:${listener.port}/api/v1/status/buildinfo`),
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_048_576,
    })
    .then(
      (answer) => answer.body,
      (error: unknown) => error,
    );
  return { outcome, taken: listener.seen.length - before };
}

/**
 * The sentence the user reads when a build information read to `listener` fails: the HTTP API reader's failure,
 * mapped by the error table, as the legacy provider's open answered it.
 */
async function openFailureSentence(listener: Listener, tunnelFarEnd?: TunnelFarEnd): Promise<string> {
  const options = prometheusConnection({
    connection: { host: "127.0.0.1", port: listener.port },
    tls: { mode: "verify-full", caCert: certificates.ca },
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
  });
  const sender = createRequestSender({
    origin: options.origin,
    tls: options.tls,
    headers: connectionHeaders(options.credentials),
    socketEgress: passThroughEgress(),
    ...(options.tunnelFarEnd === undefined ? {} : { tunnelFarEnd: options.tunnelFarEnd }),
  });
  senders.push(sender);
  const transport = createHttpTransport({
    send: sender.send,
    endpoint: options.endpoint,
    requestTimeoutMs: 10_000,
    maxResponseBytes: RESPONSE_BYTE_CAP,
  });
  const failure = await transport.buildInfo().then(
    () => new Error("expected the read to fail"),
    (error: unknown) => error,
  );
  return (toPrometheusFailure(failure) as Error).message;
}

const THROUGH_TUNNEL = { host: FAR_END_HOST, port: 9090 } as const;

describe("Prometheus TLS identity, through an SSH tunnel", () => {
  test("prometheus: through an SSH tunnel, verify-full refuses a certificate that names only the tunnel's local address", async () => {
    const { outcome, taken } = await sendTo(local, THROUGH_TUNNEL);

    expect(taken).toBe(0);
    expect(outcome).toBeInstanceOf(RequestFailure);
    expect((outcome as RequestFailure).reason).toBe("tls");
    expect((outcome as RequestFailure).message).toBe(
      `the server's certificate does not name ${FAR_END_HOST}, the host the SSH tunnel forwards to (ERR_TLS_CERT_ALTNAME_INVALID)`,
    );
    // The far end is named in the sentence, so the runtime's code is not carried a second time.
    expect((outcome as RequestFailure).detail).toEqual({});
    // What the user reads, the legacy provider's sentence byte for byte.
    expect(await openFailureSentence(local, THROUGH_TUNNEL)).toBe(
      `The TLS connection to the server failed: the server's certificate does not name ${FAR_END_HOST}, the host the ` +
        "SSH tunnel forwards to (ERR_TLS_CERT_ALTNAME_INVALID). The request was not retried over plain HTTP.",
    );
  });

  test("prometheus: through an SSH tunnel, verify-full accepts a certificate that names the far end, dialled at the tunnel's local end", async () => {
    const before = far.accepted();

    const { outcome, taken } = await sendTo(far, THROUGH_TUNNEL);

    expect(outcome).toBe("far");
    expect(taken).toBe(1);
    expect(far.accepted() - before).toBe(1);
  });
});

describe("Prometheus TLS identity, directly", () => {
  test("prometheus: directly, verify-full still checks the certificate against the URL's host", async () => {
    const toFar = await sendTo(far);

    expect(toFar.taken).toBe(0);
    expect(toFar.outcome).toBeInstanceOf(RequestFailure);
    expect((toFar.outcome as RequestFailure).message).toBe("The TLS connection failed (ERR_TLS_CERT_ALTNAME_INVALID)");
    expect((toFar.outcome as RequestFailure).detail).toEqual({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    expect(await openFailureSentence(far)).toBe(
      "The TLS connection to the server failed (ERR_TLS_CERT_ALTNAME_INVALID). The request was not retried over plain HTTP.",
    );
    const toLocal = await sendTo(local);
    expect(toLocal).toEqual({ outcome: "local", taken: 1 });
  });
});

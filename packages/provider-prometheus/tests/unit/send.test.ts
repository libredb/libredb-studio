/**
 * How a Prometheus request leaves the process (#1085 sections 3.4 and 3.6; #1085 S2, #1085 S5 and #1085 S8): the
 * session's sender (`send.ts`) over the SDK's text transport, which the legacy provider's request.ts held over the
 * runtime's `fetch` and node:https.
 *
 * The tests that send talk to real servers they start on the loopback interface (tests/helpers/listeners.ts): node:http
 * for plaintext and node:https with certificates made at run time for TLS, so every handshake and every verification
 * below is a real one. Every socket dials through a stand-in for the call's egress service that admits every host
 * (tests/helpers/egress.ts). `mock.module()` is not used: it is process-wide in bun.
 *
 * The failure classification is the SDK's: which runtime code is a TLS failure, and the sentence of each failure. The
 * package's part is its failure factory (`transport-failures.ts`), which keeps each failure in the legacy categories
 * with the runtime's code, so its describe hands the factory what the SDK hands it.
 *
 * The codes asserted against real servers (ECONNREFUSED, UNABLE_TO_VERIFY_LEAF_SIGNATURE, ERR_SSL_WRONG_VERSION_NUMBER,
 * ERR_OSSL_PEM_NO_START_LINE, ERR_INVALID_CHAR) are what bun 1.4.4 reports, the runtime this suite runs on; the Node
 * run of the 101 is upgrade-runtimes.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import {
  type HttpOrigin,
  httpOrigin,
  isTlsFailureCode,
  redirectSentence,
  type TlsMaterial,
} from "@libredb/provider-sdk/net";
import { prometheusConnection } from "../../src/connection-options";
import { ConnectionError, DatabaseConfigError } from "../../src/kinds";
import { createRequestSender, type OutboundRequest, type RequestSender } from "../../src/send";
import { prometheusFailures, RequestFailure } from "../../src/transport-failures";
import { passThroughEgress } from "../helpers/egress";
import {
  closeAll,
  eventually,
  type Handler,
  httpListener,
  httpsListener,
  type Listener,
  makeCertificates,
} from "../helpers/listeners";
import { answerWithUpgrade } from "../helpers/upgrade-answer";

const CERTS = makeCertificates();

/**
 * Text a failure must never repeat, made for this run: a header value, a body and the parts of a redirect's target
 * after its origin.
 */
const PLANTED_HEADER = `planted-${randomUUID()}`;
const PLANTED_BODY = `body-${randomUUID()}`;

const senders: RequestSender[] = [];

afterEach(async () => {
  for (const sender of senders.splice(0)) sender.close();
  await closeAll();
});

const refuse = (message: string) => new DatabaseConfigError(message);

/** The origin of `listener`, as the connection's options name it. */
function originOf(listener: Listener, scheme: "http" | "https", host = "127.0.0.1"): HttpOrigin {
  return httpOrigin(scheme, host.includes(":") ? `[${host}]` : host, listener.port, refuse);
}

/** What verify-ca and verify-full hand the transport with the test CA pasted: the test server verifies. */
function verifying(identity: string): TlsMaterial {
  return { rejectUnauthorized: true, ca: Buffer.from(CERTS.ca), identity };
}

/** A sender to `origin`, closed after the test; the egress service admits every host. */
function senderTo(
  origin: HttpOrigin,
  tls: TlsMaterial | null,
  headers: Readonly<Record<string, string>> = {},
): RequestSender {
  const sender = createRequestSender({ origin, tls, headers, socketEgress: passThroughEgress() });
  senders.push(sender);
  return sender;
}

/** The sender a TLS panel yields for a server on 127.0.0.1, through the connection's options as the record reads them. */
function sendFor(listener: Listener, ssl: TlsSettings): RequestSender {
  const options = prometheusConnection({ connection: { host: "127.0.0.1", port: listener.port }, tls: ssl });
  // A mapping that answered plaintext would send no handshake at all, and a TLS verdict below would then pass on the
  // wrong path.
  expect(options.origin.scheme).toBe("https");
  return senderTo(options.origin, options.tls);
}

/** A GET with a live signal and a limit no answer below comes near, varied field by field. */
function outbound(url: string, overrides: Partial<Omit<OutboundRequest, "url">> = {}): OutboundRequest {
  return { method: "GET", url: new URL(url), signal: new AbortController().signal, maxBytes: 1_048_576, ...overrides };
}

/** What a send rejected with; the test fails when it resolved. */
async function rejectionOf(sending: Promise<unknown>): Promise<unknown> {
  const outcome = await sending.then(
    () => ({ resolved: true as const }),
    (error: unknown) => ({ resolved: false as const, error }),
  );
  if (outcome.resolved) throw new Error("the send resolved where it should have failed");
  return outcome.error;
}

/** The RequestFailure a send rejected with; the test fails when it resolved, or rejected with anything else. */
async function failureOf(sending: Promise<unknown>): Promise<RequestFailure> {
  const outcome = await rejectionOf(sending);
  expect(outcome).toBeInstanceOf(RequestFailure);
  return outcome as RequestFailure;
}

/** The redirect refusal a send rejected with: a ConnectionError holding the SDK's sentence. */
async function refusalOf(sending: Promise<unknown>): Promise<ConnectionError> {
  const outcome = await rejectionOf(sending);
  expect(outcome).toBeInstanceOf(ConnectionError);
  return outcome as ConnectionError;
}

/** The origin of a port that was listening a moment ago and no longer is. */
async function refusingPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * Resolves once the server has seen the connection close, and fails the test, saying so, when the connection is still
 * open two seconds after the send settled. The sender's release closes it within milliseconds.
 */
async function closeSeen(closed: Promise<void>): Promise<void> {
  const boundMs = 2000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The connection was still open ${boundMs} ms after the send settled`)),
      boundMs,
    );
  });
  try {
    await Promise.race([closed, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** One of the two ways a request leaves the process: plaintext, or TLS verified against the test CA. */
interface Path {
  readonly name: string;
  readonly scheme: "http" | "https";
  listen(handler: Handler, host?: string): Promise<Listener>;
  sender(listener: Listener, headers?: Readonly<Record<string, string>>, host?: string): RequestSender;
}

// A mutable array: bun's describe.each takes a readonly table only when its rows are tuples.
const PATHS: Path[] = [
  {
    name: "plaintext",
    scheme: "http",
    listen: (handler, host) => httpListener(handler, host),
    sender: (listener, headers, host = "127.0.0.1") => senderTo(originOf(listener, "http", host), null, headers),
  },
  {
    name: "TLS",
    scheme: "https",
    listen: (handler, host) => httpsListener(CERTS.local, handler, host),
    sender: (listener, headers, host = "127.0.0.1") =>
      senderTo(originOf(listener, "https", host), verifying(host), headers),
  },
];

describe.each(PATHS)("$name: a request and its answer", (path) => {
  test("the method, path, query, headers and body arrive unchanged, and the answer comes back whole", async () => {
    const listener = await path.listen((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"status":"success"}');
    });
    // Every byte PromQL gives meaning to, in a form body.
    const form = { query: 'sum(rate(x[5m])) + 1 # a & b % c = "d"', timeout: "5s" };
    const headers = { accept: "application/json", authorization: `Bearer ${randomUUID()}` };

    const answer = await path
      .sender(listener, headers)
      .send(outbound(`${listener.origin}/api/v1/query?limit=500`, { method: "POST", form }));

    expect(answer).toEqual({ status: 200, contentType: "application/json", body: '{"status":"success"}' });
    expect(listener.seen).toHaveLength(1);
    expect(listener.seen[0]).toMatchObject({
      method: "POST",
      url: "/api/v1/query?limit=500",
      body: new URLSearchParams(form).toString(),
    });
    expect(listener.seen[0]?.headers).toMatchObject({
      ...headers,
      "content-type": "application/x-www-form-urlencoded",
    });
  });

  test("a GET sends no body", async () => {
    // The control is the test above, where a body does arrive.
    const listener = await path.listen((_request, response) => response.end("answered"));

    await path.sender(listener).send(outbound(`${listener.origin}/api/v1/status/buildinfo`));

    expect(listener.seen[0]).toMatchObject({ method: "GET", url: "/api/v1/status/buildinfo", body: "" });
  });

  test("an answer with no body is an empty body, and no content type is null", async () => {
    const listener = await path.listen((_request, response) => {
      response.writeHead(204);
      response.end();
    });

    expect(await path.sender(listener).send(outbound(listener.origin))).toEqual({
      status: 204,
      contentType: null,
      body: "",
    });
  });

  test("an error status is an answer to read, not a failure", async () => {
    const listener = await path.listen((_request, response) => {
      response.writeHead(422, { "content-type": "application/json" });
      response.end('{"status":"error","errorType":"execution"}');
    });

    expect(await path.sender(listener).send(outbound(`${listener.origin}/api/v1/query`))).toEqual({
      status: 422,
      contentType: "application/json",
      body: '{"status":"error","errorType":"execution"}',
    });
  });

  test("a character split across two chunks arrives whole", async () => {
    const listener = await path.listen((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      // The two bytes of "é", written apart, so the body arrives as two chunks.
      response.write(Buffer.from([0xc3]));
      setTimeout(() => response.end(Buffer.from([0xa9])), 20);
    });

    expect((await path.sender(listener).send(outbound(listener.origin))).body).toBe("é");
  });

  test("a response that ends early is a network failure, never a short body", async () => {
    const listener = await path.listen((_request, response) => {
      response.writeHead(200, { "content-length": "100" });
      response.write("0123456789");
      setTimeout(() => response.socket?.destroy(), 50);
    });

    const failure = await failureOf(path.sender(listener).send(outbound(listener.origin)));

    expect(failure.reason).toBe("network");
    // The SDK's sentence for an answer cut short, which names no runtime code: the legacy sender named the reset's.
    expect(failure.message).toBe("The server ended the response before it was complete");
    expect(failure.detail).toEqual({});
  });

  test("a 101 that switches protocols is a network failure at once, and the switched connection is closed", async () => {
    let closed: Promise<void> = Promise.resolve();
    const listener = await path.listen((request) => {
      closed = answerWithUpgrade(request.socket, "upgrade");
    });

    // Well past the moment the 101 arrives and inside the test's own timeout, so a request left waiting fails as a
    // deadline rather than as a timed-out test.
    const failure = await failureOf(
      path.sender(listener).send(outbound(listener.origin, { signal: AbortSignal.timeout(3000) })),
    );

    expect(failure.reason).toBe("network");
    expect(failure.message).toBe(
      "The server switched the connection to another protocol, and this transport reads HTTP only, so the response was not read",
    );
    await closeSeen(closed);
  });

  test("a 101 that announces no upgrade is refused the same way, and its connection is closed", async () => {
    // node:http hands this 101 to the response callback, where it would read as an answer of status 101: the sender is
    // built to refuse it.
    let closed: Promise<void> = Promise.resolve();
    const listener = await path.listen((request) => {
      closed = answerWithUpgrade(request.socket, "no-upgrade");
    });

    const failure = await failureOf(
      path.sender(listener).send(outbound(listener.origin, { signal: AbortSignal.timeout(3000) })),
    );

    expect(failure.reason).toBe("network");
    expect(failure.message).toBe(
      "The server switched the connection to another protocol, and this transport reads HTTP only, so the response was not read",
    );
    await closeSeen(closed);
  });

  test("a refused connection is a network failure carrying the runtime's code, and nothing else", async () => {
    const port = await refusingPort();
    const origin = httpOrigin(path.scheme, "127.0.0.1", port, refuse);
    const sender = senderTo(origin, path.scheme === "https" ? verifying("127.0.0.1") : null);

    const failure = await failureOf(sender.send(outbound(`${path.scheme}://127.0.0.1:${port}/api/v1/query`)));

    expect(failure.reason).toBe("network");
    expect(failure.detail).toEqual({ code: "ECONNREFUSED" });
    expect(failure.message).toBe("The request failed before a complete response arrived (ECONNREFUSED)");
  });

  test("a header value the runtime refuses is never quoted, and nothing is sent", async () => {
    const listener = await path.listen((_request, response) => response.end("answered"));
    // The line feed sits inside the value, so the runtime refuses the header rather than trimming it.
    const headers = { authorization: `Bearer ${PLANTED_HEADER}\ncontinued` };

    const failure = await failureOf(path.sender(listener, headers).send(outbound(listener.origin)));

    expect(failure.reason).toBe("network");
    // The control that the header was what the runtime refused: its code for exactly that.
    expect(failure.detail).toEqual({ code: "ERR_INVALID_CHAR" });
    expect(`${failure.message} ${JSON.stringify(failure.detail)}`).not.toContain(PLANTED_HEADER);
    expect(listener.seen).toHaveLength(0);
    // The control for the count: a request with a header the runtime accepts is received.
    await path.sender(listener).send(outbound(listener.origin));
    expect(listener.seen).toHaveLength(1);
  });

  test("closing the sender destroys every socket its transport opened", async () => {
    const listener = await path.listen((_request, response) => response.end("pooled"));
    const sender = path.sender(listener);
    await sender.send(outbound(listener.origin));
    // The control: the transport kept the answered connection for reuse.
    expect(listener.open()).toBe(1);

    sender.close();

    await eventually(() => listener.open() === 0, "the pooled connection to close");
  });
});

describe("failure classification", () => {
  // The SDK reads the runtime's error and hands the factory its kind, its sentence and that error as the cause; Node
  // puts the code on a cause of the error, Bun on the error itself. Each code is first shown to be one the SDK's table
  // classifies as the row says.
  const failures = prometheusFailures(undefined);
  /** A Node failure: a TypeError, with the code on its cause. */
  const nodeFailure = (code: string): TypeError =>
    new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ${code} 10.0.0.1:9090`), { code }) });

  test.each([
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "CERT_HAS_EXPIRED",
    "HOSTNAME_MISMATCH",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "ERR_SSL_WRONG_VERSION_NUMBER",
    "ERR_OSSL_PEM_NO_START_LINE",
    "ERR_BORINGSSL",
  ])("%s is a TLS failure naming the code", (code) => {
    expect(isTlsFailureCode(code)).toBe(true);

    const failure = failures.failure("tls", `The TLS connection failed (${code})`, { cause: nodeFailure(code) });

    expect(failure).toBeInstanceOf(RequestFailure);
    expect((failure as RequestFailure).reason).toBe("tls");
    expect((failure as RequestFailure).detail).toEqual({ code });
    expect(failure.message).toBe(`The TLS connection failed (${code})`);
  });

  test.each(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_SOCKET"])(
    "%s is a network failure naming the code",
    (code) => {
      expect(isTlsFailureCode(code)).toBe(false);

      const failure = failures.failure("network", `The request failed before a complete response arrived (${code})`, {
        cause: nodeFailure(code),
      });

      expect(failure).toBeInstanceOf(RequestFailure);
      expect((failure as RequestFailure).reason).toBe("network");
      expect((failure as RequestFailure).detail).toEqual({ code });
      expect(failure.message).toBe(`The request failed before a complete response arrived (${code})`);
    },
  );

  test("a code on the runtime's error itself is read, as on its cause", () => {
    const bunFailure = Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" });

    const failure = failures.failure(
      "network",
      "The request failed before a complete response arrived (ECONNREFUSED)",
      {
        cause: bunFailure,
      },
    );

    expect((failure as RequestFailure).detail).toEqual({ code: "ECONNREFUSED" });
  });

  test("a failure with no code is a network failure, and the runtime's message is not copied", () => {
    const quoting = new TypeError(`Header 'Authorization' has invalid value: 'Bearer ${PLANTED_HEADER}\ncontinued'`);

    const failure = failures.failure("network", "The request failed before a complete response arrived", {
      cause: quoting,
    });

    expect((failure as RequestFailure).reason).toBe("network");
    expect((failure as RequestFailure).detail).toEqual({});
    expect(failure.message).toBe("The request failed before a complete response arrived");
    // The control: the runtime's own message did carry the value.
    expect(quoting.message).toContain(PLANTED_HEADER);
  });

  test("a rejection that is not an Error is a network failure too", () => {
    const failure = failures.failure("network", "The request failed before a complete response arrived", {
      cause: "a string, not an Error",
    });

    expect((failure as RequestFailure).reason).toBe("network");
    expect((failure as RequestFailure).detail).toEqual({});
  });

  test("an answer under a content-encoding the transport does not read is a protocol failure in the SDK's words", () => {
    const sentence =
      "The server answered with content-encoding gzip, and this transport reads identity only, so the response was not read";

    const failure = failures.failure("encoding", sentence);

    expect((failure as RequestFailure).reason).toBe("protocol");
    expect(failure.message).toBe(sentence);
  });
});

describe.each(PATHS)("$name: an IPv6 literal", (path) => {
  test("reaches [::1], and the server sees an IPv6 client", async () => {
    const listener = await path.listen((_request, response) => response.end("over IPv6"), "::1");

    const answer = await path.sender(listener, {}, "::1").send(outbound(`${listener.origin}/api/v1/status/buildinfo`));

    expect(answer.body).toBe("over IPv6");
    expect(listener.seen[0]?.remoteAddress).toBe("::1");
  });
});

describe("TLS (#1085 S8)", () => {
  /** A TLS server with the test certificate, answering every request with "verified". */
  const verifiedServer = () => httpsListener(CERTS.local, (_request, response) => response.end("verified"));

  test("verify-full with no CA refuses the test CA's server, naming the runtime's code", async () => {
    const listener = await verifiedServer();

    const failure = await failureOf(sendFor(listener, { mode: "verify-full" }).send(outbound(listener.origin)));

    expect(failure.reason).toBe("tls");
    expect(failure.detail).toEqual({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
    expect(failure.message).toBe("The TLS connection failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)");
    expect(listener.seen).toHaveLength(0);
    // The control: the same server, checked against the CA that signed it, answers.
    const trusted = sendFor(listener, { mode: "verify-full", caCert: CERTS.ca });
    expect((await trusted.send(outbound(listener.origin))).body).toBe("verified");
    expect(listener.seen).toHaveLength(1);
  });

  test("require encrypts without verifying, so it reaches the same server with no CA", async () => {
    const listener = await verifiedServer();

    expect((await sendFor(listener, { mode: "require" }).send(outbound(listener.origin))).body).toBe("verified");
  });

  test("verify-ca refuses an unrelated CA and accepts the CA that signed the server", async () => {
    // The refusal is sent first on purpose: a connection verified a moment earlier must not be what answers it.
    const listener = await verifiedServer();

    const failure = await failureOf(
      sendFor(listener, { mode: "verify-ca", caCert: CERTS.rogueCa }).send(outbound(listener.origin)),
    );

    expect(failure.reason).toBe("tls");
    expect(failure.detail).toEqual({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
    expect(listener.seen).toHaveLength(0);
    // The control: the CA that did sign it is accepted.
    const trusted = sendFor(listener, { mode: "verify-ca", caCert: CERTS.ca });
    expect((await trusted.send(outbound(listener.origin))).body).toBe("verified");
    expect(listener.seen).toHaveLength(1);
  });

  test("rejectUnauthorized false overrides a verifying mode", async () => {
    const listener = await verifiedServer();

    const answer = await sendFor(listener, { mode: "verify-full", rejectUnauthorized: false }).send(
      outbound(listener.origin),
    );

    expect(answer.body).toBe("verified");
  });

  test("a client certificate reaches a server that asks for one", async () => {
    const listener = await httpsListener({ ...CERTS.local, clientCa: CERTS.clientCa }, (_request, response) =>
      response.end("client verified"),
    );

    // Without one the server ends the handshake, which a runtime may report as a reset rather than a TLS code, so only
    // the refusal itself is asserted.
    await failureOf(sendFor(listener, { mode: "verify-full", caCert: CERTS.ca }).send(outbound(listener.origin)));
    expect(listener.seen).toHaveLength(0);

    const withCertificate = sendFor(listener, {
      mode: "verify-full",
      caCert: CERTS.ca,
      clientCert: CERTS.client.cert,
      clientKey: CERTS.client.key,
    });
    const answer = await withCertificate.send(outbound(listener.origin));

    expect(answer.body).toBe("client verified");
    expect(listener.seen).toHaveLength(1);
    expect(listener.seen[0]?.authorized).toBe(true);
  });

  test("a TLS request to a plaintext server fails as TLS, and nothing is retried over plain HTTP", async () => {
    const plain = await httpListener((_request, response) => response.end("plaintext"));

    const failure = await failureOf(
      senderTo(originOf(plain, "https"), verifying("127.0.0.1")).send(outbound(`https://127.0.0.1:${plain.port}/`)),
    );

    expect(failure.reason).toBe("tls");
    expect(failure.detail).toEqual({ code: "ERR_SSL_WRONG_VERSION_NUMBER" });
    expect(plain.seen).toHaveLength(0);
    // The control: the same server records a plaintext request when one arrives.
    await senderTo(originOf(plain, "http"), null).send(outbound(plain.origin));
    expect(plain.seen).toHaveLength(1);
  });

  test("the TLS path sends nothing in plaintext: an http URL is refused before any socket", async () => {
    const plain = await httpListener((_request, response) => response.end("plaintext"));
    const sender = senderTo(originOf(plain, "https"), verifying("127.0.0.1"));

    const refusal = await rejectionOf(sender.send(outbound(plain.origin)));

    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toBe(
      "Invalid host: the request URL would not address the configured host, so it was not sent",
    );
    expect(plain.accepted()).toBe(0);
    // The control: the plaintext path reaches the same server.
    await senderTo(originOf(plain, "http"), null).send(outbound(plain.origin));
    expect(plain.seen).toHaveLength(1);
  });

  test("TLS material the runtime cannot read is a TLS failure, and nothing is sent", async () => {
    const listener = await verifiedServer();
    const unreadable: TlsMaterial = {
      ...verifying("127.0.0.1"),
      cert: Buffer.from("not a certificate"),
      key: Buffer.from("not a pem"),
    };

    const failure = await failureOf(senderTo(originOf(listener, "https"), unreadable).send(outbound(listener.origin)));

    expect(failure.reason).toBe("tls");
    expect(failure.detail).toEqual({ code: "ERR_OSSL_PEM_NO_START_LINE" });
    expect(listener.seen).toHaveLength(0);
    // The control: readable material reaches the same server.
    const readable = senderTo(originOf(listener, "https"), verifying("127.0.0.1"));
    expect((await readable.send(outbound(listener.origin))).body).toBe("verified");
  });
});

describe("redirects (#1085 S2)", () => {
  const plainSender = (listener: Listener) => senderTo(originOf(listener, "http"), null);

  test.each([300, 301, 302, 303, 304, 307, 308, 399])("HTTP %d is refused as a redirect", async (status) => {
    const listener = await httpListener((_request, response) => {
      response.writeHead(status, { location: "/moved" });
      response.end();
    });

    const refusal = await refusalOf(plainSender(listener).send(outbound(listener.origin)));

    expect(refusal.message).toBe(
      `The server answered HTTP ${status}, a redirect to ${listener.origin}, and redirects are not followed`,
    );
    // The SDK's own sentence, the one the legacy provider's shared refusal wrote.
    expect(refusal.message).toBe(redirectSentence(status, "/moved", `${listener.origin}/`) as string);
    expect(listener.seen).toHaveLength(1);
  });

  test.each([200, 299, 400, 404])("HTTP %d is an answer, not a redirect", async (status) => {
    // The control for the table above: the same Location header on a status outside 3xx.
    const listener = await httpListener((_request, response) => {
      response.writeHead(status, { location: "/moved" });
      response.end();
    });

    expect((await plainSender(listener).send(outbound(listener.origin))).status).toBe(status);
  });
});

describe.each(PATHS)("$name: redirects (#1085 S2)", (path) => {
  test("a 307 is refused: its target receives nothing, and only the Location origin is named", async () => {
    const target = await path.listen((_request, response) => response.end("followed"));
    const location = `${target.origin}/landed?next=planted-query#planted-fragment`;
    const redirector = await path.listen((_request, response) => {
      response.writeHead(307, { location, "content-type": "text/plain" });
      response.end(PLANTED_BODY);
    });
    const headers = { authorization: `Bearer ${PLANTED_HEADER}` };

    const refusal = await refusalOf(
      path
        .sender(redirector, headers)
        .send(outbound(`${redirector.origin}/api/v1/query`, { method: "POST", form: { query: "up" } })),
    );

    expect(refusal.message).toBe(
      `The server answered HTTP 307, a redirect to ${target.origin}, and redirects are not followed`,
    );
    expect(target.seen).toHaveLength(0);
    // The control: the request did reach the server that redirected it, header and all.
    expect(redirector.seen).toHaveLength(1);
    expect(redirector.seen[0]?.headers.authorization).toBe(`Bearer ${PLANTED_HEADER}`);
    for (const marker of ["/landed", "planted-query", "planted-fragment", PLANTED_HEADER, PLANTED_BODY]) {
      expect(refusal.message).not.toContain(marker);
    }
  });

  test("a redirect with no Location header is refused all the same", async () => {
    const listener = await path.listen((_request, response) => {
      response.writeHead(302);
      response.end();
    });

    const refusal = await refusalOf(path.sender(listener).send(outbound(listener.origin)));

    expect(refusal.message).toBe(
      "The server answered HTTP 302, a redirect with no Location header, and redirects are not followed",
    );
    expect(listener.seen).toHaveLength(1);
  });

  test("a redirect whose body never ends is refused without being read, and its connection let go", async () => {
    const released = Promise.withResolvers<void>();
    const redirector = await path.listen((_request, response) => {
      response.writeHead(302, { location: "/elsewhere" });
      response.write("a redirect body that never ends ");
      response.on("close", () => released.resolve());
    });

    const refusal = await refusalOf(path.sender(redirector).send(outbound(redirector.origin)));

    expect(refusal.message).toBe(
      `The server answered HTTP 302, a redirect to ${redirector.origin}, and redirects are not followed`,
    );
    // The answer never ends: only the sender's release can close it.
    await closeSeen(released.promise);
  });
});

describe.each(PATHS)("$name: the byte limit (#1085 S5)", (path) => {
  test("an answer that keeps streaming is cut off at the limit, and its connection torn down", async () => {
    const released = Promise.withResolvers<void>();
    const listener = await path.listen((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      const chunk = Buffer.alloc(16_384, PLANTED_BODY);
      const timer = setInterval(() => response.write(chunk), 1);
      response.on("close", () => {
        clearInterval(timer);
        released.resolve();
      });
    });

    const failure = await failureOf(
      path.sender(listener).send(outbound(`${listener.origin}/api/v1/query`, { maxBytes: 65_536 })),
    );

    expect(failure.reason).toBe("too_large");
    expect(failure.detail).toEqual({ limitBytes: 65_536 });
    expect(failure.message).toBe(
      "The response exceeded the 65536-byte limit for one response, so it was not read to the end",
    );
    expect(failure.message).not.toContain(PLANTED_BODY);
    // The server never stops writing: only the sender's cut closes it.
    await closeSeen(released.promise);
  });

  test("the limit counts bytes: exactly the limit is read, and one byte more is refused", async () => {
    let body = "é".repeat(512); // 1024 bytes of UTF-8 in 512 characters
    const listener = await path.listen((_request, response) => response.end(body));
    const sender = path.sender(listener);

    expect((await sender.send(outbound(listener.origin, { maxBytes: 1024 }))).body).toBe(body);

    // 513 characters are still far under 1024, but 1025 bytes are not.
    body = `${body}!`;
    const failure = await failureOf(sender.send(outbound(listener.origin, { maxBytes: 1024 })));

    expect(failure.reason).toBe("too_large");
    expect(failure.detail).toEqual({ limitBytes: 1024 });
  });
});

describe.each(PATHS)("$name: cancellation", (path) => {
  test("an already-aborted signal sends nothing", async () => {
    const listener = await path.listen((_request, response) => response.end("answered"));
    const sender = path.sender(listener);
    const controller = new AbortController();
    controller.abort();

    const failure = await failureOf(sender.send(outbound(listener.origin, { signal: controller.signal })));

    expect(failure.reason).toBe("aborted");
    expect(failure.detail).toEqual({});
    expect(listener.accepted()).toBe(0);
    // The control: the same request with a live signal is sent and answered.
    expect((await sender.send(outbound(listener.origin))).body).toBe("answered");
    expect(listener.seen).toHaveLength(1);
  });

  test("an abort while the server holds the answer is a cancellation", async () => {
    const arrived = Promise.withResolvers<void>();
    const listener = await path.listen(() => arrived.resolve());
    const controller = new AbortController();

    const sending = path.sender(listener).send(outbound(listener.origin, { signal: controller.signal }));
    await arrived.promise;
    controller.abort();
    const failure = await failureOf(sending);

    expect(failure.reason).toBe("aborted");
    expect(failure.message).toBe("The request was cancelled");
    expect(listener.seen).toHaveLength(1);
  });

  test("a caller's own abort reason is a cancellation too, whatever it says", async () => {
    const arrived = Promise.withResolvers<void>();
    const listener = await path.listen(() => arrived.resolve());
    const controller = new AbortController();

    const sending = path.sender(listener).send(outbound(listener.origin, { signal: controller.signal }));
    await arrived.promise;
    // Only AbortSignal.timeout's own reason is a deadline, not a reason that talks about time.
    controller.abort(new Error("the timeout the caller chose"));

    expect((await failureOf(sending)).reason).toBe("aborted");
  });

  test("a deadline that fires while the body streams is a deadline, not a cancellation", async () => {
    const listener = await path.listen((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"status":"success","data":');
    });

    const failure = await failureOf(
      path.sender(listener).send(outbound(listener.origin, { signal: AbortSignal.timeout(100) })),
    );

    expect(failure.reason).toBe("deadline");
    expect(failure.detail).toEqual({});
    expect(failure.message).toBe("The request did not finish within its time limit");
  });
});

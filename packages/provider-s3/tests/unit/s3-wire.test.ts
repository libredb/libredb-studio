/**
 * The socket-free S3 transports of tests/helpers/wire.ts: the recorded transport the replay runs the package's client
 * over, the scripted transport of the unit tests, and the harness's signer wrapper; and the capture loader of
 * tests/helpers/fixtures.ts, with the first exchange of every set replayed through the package's own client.
 *
 * Both transports are the SDK's memory byte transport, so every check the wire transport makes before a socket (the
 * origin's lookup, the target grammar, the signer's names and values) is the SDK's own code, not a copy. The recorded
 * transport's signer is called exactly where the byte transport calls it, once per request at send time, and what was
 * signed and sent is compared with the recording before anything is answered; a mismatch fails by name, and nothing is
 * served for a request that differs. No case opens a socket: a spy on node:net counts connects.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ByteTransportOptions, RequestSigner, SigningInput } from "@libredb/provider-sdk/net";
import { createS3Client, s3TransportOptions } from "../../src/client";
import { buildS3ConnectionOptions, s3EndpointText } from "../../src/connection-options";
import { egressLookupSource } from "../../src/egress";
import { toProviderError } from "../../src/errors";
import { probeOperation, probeS3 } from "../../src/monitoring-reads";
import { s3Signer } from "../../src/sigv4";
import { S3_FAILURES } from "../../src/transport-failures";
import { s3Connection, testKeys } from "../helpers/connection";
import { passThroughEgress, throwingEgress } from "../helpers/egress";
import {
  captureFilesOnDisk,
  captureSets,
  loadManifest,
  loadS3Capture,
  parseSetName,
  readDigestTable,
  renderCapturesReadme,
  S3_CAPTURES_ROOT,
  S3_TOKEN_CAPTURES_ARRIVING_BY_RENAME,
  type S3Manifest,
} from "../helpers/fixtures";
import {
  amzDate,
  parseAuthorization,
  recordedBody,
  recordedS3Transport,
  recordingSigner,
  type S3Capture,
  type S3Exchange,
  type S3RecordedAnswer,
  scriptedS3Transport,
} from "../helpers/wire";

let sockets = 0;
const originalConnect = net.Socket.prototype.connect;
beforeAll(() => {
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    sockets++;
    return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
});
afterAll(() => {
  net.Socket.prototype.connect = originalConnect;
  expect(sockets).toBe(0);
});

const DATE = "20261009T141900Z";
const PAYLOAD = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** A signer that signs host, range when sent, and its own two x-amz headers, the shape s3Signer returns. */
function fakeSigner(calls: SigningInput[], extra: Readonly<Record<string, string>> = {}): RequestSigner {
  return {
    headerNames: ["authorization", "x-amz-date", "x-amz-content-sha256", ...Object.keys(extra)],
    sign(input) {
      calls.push(input);
      const signed = ["host", ...("range" in input.headers ? ["range"] : []), "x-amz-content-sha256", "x-amz-date"];
      return {
        "x-amz-date": DATE,
        "x-amz-content-sha256": PAYLOAD,
        ...extra,
        authorization: `AWS4-HMAC-SHA256 Credential=libredb/20261009/us-east-1/s3/aws4_request, SignedHeaders=${signed.join(";")}, Signature=00`,
      };
    },
  };
}

function options(signer?: RequestSigner): ByteTransportOptions {
  return {
    origin: { scheme: "http", host: "127.0.0.1", port: 9010 },
    tls: null,
    maxSockets: 1,
    lookup: egressLookupSource(passThroughEgress()),
    failures: S3_FAILURES,
    headers: {},
    requestHeaderNames: ["range"],
    responseHeaders: { names: ["etag", "date"], prefixes: ["x-amz-meta-"] },
    ...(signer === undefined ? {} : { signer }),
  };
}

const OK: S3RecordedAnswer = {
  status: 200,
  headers: [["date", "Fri, 09 Oct 2026 14:19:00 GMT"]],
  headersTruncated: false,
  contentType: "application/xml",
  contentEncoding: null,
  retryAfter: null,
  truncated: false,
  body: { text: "<ListAllMyBucketsResult/>" },
};

function exchange(path: string, extra: Partial<S3Exchange["request"]> = {}, answer: S3RecordedAnswer = OK): S3Exchange {
  const signed = [
    "host",
    ...(extra.headers?.range === undefined ? [] : ["range"]),
    "x-amz-content-sha256",
    "x-amz-date",
  ];
  return {
    step: "list",
    request: {
      method: "GET",
      path,
      query: "",
      headers: {
        host: "127.0.0.1:9010",
        "accept-encoding": "identity",
        "x-amz-date": DATE,
        "x-amz-content-sha256": PAYLOAD,
        ...extra.headers,
      },
      authorization: {
        scheme: "AWS4-HMAC-SHA256",
        credential: "libredb/20261009/us-east-1/s3/aws4_request",
        signedHeaders: signed,
      },
      ...(extra.method === undefined ? {} : { method: extra.method }),
      ...(extra.query === undefined ? {} : { query: extra.query }),
    },
    answer,
  };
}

function capture(exchanges: S3Exchange[], clockOffsetMs = 0): S3Capture {
  return {
    file: "silo-2026-10-09-x/case.json",
    scenario: "case",
    target: "silo",
    clockOffsetMs,
    exchanges,
    result: null,
  };
}

const signal = new AbortController().signal;
const CALL = { signal, deadline: Date.now() + 60_000 };

describe("recordedS3Transport", () => {
  test("answers each request with the next exchange, calling the signer once per request with what is sent", async () => {
    const calls: SigningInput[] = [];
    const recorded = recordedS3Transport(capture([exchange("/"), exchange("/studio-demo", { query: "list-type=2" })]));
    const transport = recorded.createTransport(options(fakeSigner(calls)));
    const first = await transport.request({
      method: "GET",
      target: { path: "/", query: "" },
      signal,
      maxResponseBytes: 1024,
    });
    const second = await transport.request({
      method: "GET",
      target: { path: "/studio-demo", query: "list-type=2" },
      signal,
      maxResponseBytes: 1024,
    });
    expect(first.status).toBe(200);
    expect(second.bytes.toString("utf8")).toBe("<ListAllMyBucketsResult/>");
    expect(calls.map((input) => [input.method, input.host, input.path, input.query])).toEqual([
      ["GET", "127.0.0.1:9010", "/", ""],
      ["GET", "127.0.0.1:9010", "/studio-demo", "list-type=2"],
    ]);
    expect(recorded.sent.map((request) => request.path)).toEqual(["/", "/studio-demo"]);
    recorded.assertConsumed();
  });

  test("fails by name on a method, path or query that differs from the recording", async () => {
    for (const [request, needle] of [
      [{ method: "HEAD" as const, target: { path: "/", query: "" } }, "method"],
      [{ method: "GET" as const, target: { path: "/other", query: "" } }, "path"],
      [{ method: "GET" as const, target: { path: "/", query: "x=1" } }, "query"],
    ] as const) {
      const recorded = recordedS3Transport(capture([exchange("/")]));
      const transport = recorded.createTransport(options(fakeSigner([])));
      // oxlint-disable-next-line no-await-in-loop -- one case at a time, so a failure names which field differed.
      await expect(transport.request({ ...request, signal, maxResponseBytes: 1024 })).rejects.toThrow(
        `case step list (exchange 1): ${needle} sent`,
      );
    }
  });

  test("a request whose range differs from the recording fails by name before any byte is served", async () => {
    const recorded = recordedS3Transport(
      capture([exchange("/studio-demo/data/one-mib.bin", { headers: { range: "bytes=0-4095" } })]),
    );
    const transport = recorded.createTransport(options(fakeSigner([])));
    await expect(
      transport.request({
        method: "GET",
        target: { path: "/studio-demo/data/one-mib.bin", query: "" },
        headers: { range: "bytes=-8" },
        signal,
        maxResponseBytes: 8192,
      }),
    ).rejects.toThrow('header range sent "bytes=-8", recorded "bytes=0-4095"');
  });

  test("fails by name when the SignedHeaders list or a signed value differs", async () => {
    const changedHost = recordedS3Transport(
      capture([
        {
          ...exchange("/"),
          request: { ...exchange("/").request, headers: { ...exchange("/").request.headers, host: "127.0.0.1:9020" } },
        },
      ]),
    );
    await expect(
      changedHost
        .createTransport(options(fakeSigner([])))
        .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("header host sent");
    const changedHash = recordedS3Transport(
      capture([
        {
          ...exchange("/"),
          request: {
            ...exchange("/").request,
            headers: { ...exchange("/").request.headers, "x-amz-content-sha256": "UNSIGNED-PAYLOAD" },
          },
        },
      ]),
    );
    await expect(
      changedHash
        .createTransport(options(fakeSigner([])))
        .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("header x-amz-content-sha256 sent");
    const base = exchange("/");
    const fewer = recordedS3Transport(
      capture([
        {
          ...base,
          request: { ...base.request, authorization: { ...base.request.authorization!, signedHeaders: ["host"] } },
        },
      ]),
    );
    await expect(
      fewer
        .createTransport(options(fakeSigner([])))
        .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("signedHeaders sent");
  });

  test("an x-amz header that is sent unsigned fails, and a signed request without x-amz-content-sha256 fails", async () => {
    const base = exchange("/");
    const withMeta = recordedS3Transport(
      capture([
        {
          ...base,
          request: { ...base.request, headers: { ...base.request.headers, "x-amz-checksum-mode": "ENABLED" } },
        },
      ]),
    );
    await expect(
      withMeta
        .createTransport(options(fakeSigner([], { "x-amz-checksum-mode": "ENABLED" })))
        .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("x-amz-checksum-mode is sent but not signed");
    const noHash: RequestSigner = {
      headerNames: ["authorization", "x-amz-date"],
      sign: () => ({
        "x-amz-date": DATE,
        authorization:
          "AWS4-HMAC-SHA256 Credential=libredb/20261009/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=00",
      }),
    };
    const recorded = recordedS3Transport(
      capture([
        {
          ...base,
          request: {
            ...base.request,
            headers: { host: "127.0.0.1:9010", "accept-encoding": "identity", "x-amz-date": DATE },
            authorization: { ...base.request.authorization!, signedHeaders: ["host", "x-amz-date"] },
          },
        },
      ]),
    );
    await expect(
      recorded
        .createTransport(options(noHash))
        .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("a signed request carries no x-amz-content-sha256");
  });

  test("assertConsumed fails on a recorded exchange the provider never asked for", () => {
    const recorded = recordedS3Transport(capture([exchange("/")]));
    expect(() => recorded.assertConsumed()).toThrow("case: 1 recorded exchange(s) were not sent, the first GET /");
  });

  test("an unsigned recording refuses a signed request, and a request past the recording fails", async () => {
    const base = exchange("/");
    const unsigned = recordedS3Transport(
      capture([{ ...base, request: { ...base.request, headers: { host: "127.0.0.1:9010" }, authorization: null } }]),
    );
    await expect(
      unsigned
        .createTransport(options(fakeSigner([])))
        .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("authorization sent");
    const empty = recordedS3Transport(capture([]));
    await expect(
      empty
        .createTransport(options())
        .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("case: request 1 has no recorded exchange: GET /");
  });

  test("the replay clock reads the recorded x-amz-date on a signed exchange and the recorded date plus the offset on an unsigned one", async () => {
    const signedOne = exchange("/");
    const unsignedTwo: S3Exchange = {
      ...signedOne,
      request: {
        ...signedOne.request,
        headers: { host: "127.0.0.1:9010", "accept-encoding": "identity" },
        authorization: null,
      },
    };
    const unsignedNoDate: S3Exchange = { ...unsignedTwo, answer: { ...OK, headers: [] } };
    const recorded = recordedS3Transport(capture([signedOne, unsignedTwo, unsignedNoDate], 1_200_000));
    expect(recorded.clock().toISOString()).toBe("2026-10-09T14:19:00.000Z");
    const transport = recorded.createTransport(options());
    const unsignedCapture = recordedS3Transport(capture([unsignedTwo, unsignedNoDate], 1_200_000));
    const unsignedTransport = unsignedCapture.createTransport(options());
    await unsignedTransport.request({
      method: "GET",
      target: { path: "/", query: "" },
      signal,
      maxResponseBytes: 1024,
    });
    expect(unsignedCapture.clock().toISOString()).toBe("2026-10-09T14:39:00.000Z");
    await unsignedTransport.request({
      method: "GET",
      target: { path: "/", query: "" },
      signal,
      maxResponseBytes: 1024,
    });
    expect(unsignedCapture.clock().toISOString()).toBe("2026-10-09T14:39:00.000Z");
    expect(transport).toBeDefined();
    expect(amzDate("20261009T141900Z").toISOString()).toBe("2026-10-09T14:19:00.000Z");
  });

  test("each signed request is signed at its own exchange's recorded x-amz-date, read when the signer runs", async () => {
    const keys = testKeys();
    const signedAt = (path: string, date: string): S3Exchange => {
      const base = exchange(path);
      return {
        ...base,
        request: {
          ...base.request,
          headers: { ...base.request.headers, "x-amz-date": date },
          authorization: {
            ...base.request.authorization!,
            credential: `${keys.accessKeyId}/${date.slice(0, 8)}/us-east-1/s3/aws4_request`,
          },
        },
      };
    };
    const recorded = recordedS3Transport(
      capture([signedAt("/", "20261009T141900Z"), signedAt("/studio-demo", "20261010T080000Z")]),
    );
    const transport = recorded.createTransport(options(s3Signer(keys, "us-east-1", recorded.clock)));
    for (const path of ["/", "/studio-demo"]) {
      // oxlint-disable-next-line no-await-in-loop -- in order: each request consumes the next exchange and its clock.
      await transport.request({ method: "GET", target: { path, query: "" }, signal, maxResponseBytes: 1024 });
    }
    expect(recorded.sent.map((request) => request.headers["x-amz-date"])).toEqual([
      "20261009T141900Z",
      "20261010T080000Z",
    ]);
    recorded.assertConsumed();
  });

  test("a recorded answer whose headers or body were cut is refused by name, never served", async () => {
    for (const cut of [{ truncated: true }, { headersTruncated: true }]) {
      const recorded = recordedS3Transport(capture([exchange("/", {}, { ...OK, ...cut })]));
      // oxlint-disable-next-line no-await-in-loop -- one case at a time, so a failure names which cut.
      await expect(
        recorded
          .createTransport(options(fakeSigner([])))
          .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1024 }),
      ).rejects.toThrow("case step list (exchange 1): the recorded answer was cut, which a replay cannot serve");
    }
  });
});

describe("recordingSigner, the body forms and the authorization reader", () => {
  test("recordingSigner hands each input and the returned headers to its sink and returns them unchanged", () => {
    const calls: SigningInput[] = [];
    const inner = fakeSigner(calls);
    const seen: [SigningInput, Readonly<Record<string, string>>][] = [];
    const wrapped = recordingSigner(inner, (input, headers) => void seen.push([input, headers]));
    const input: SigningInput = {
      method: "GET",
      host: "127.0.0.1:9010",
      path: "/",
      query: "",
      headers: { host: "127.0.0.1:9010" },
      body: "",
    };
    const headers = wrapped.sign(input);
    expect(wrapped.headerNames).toEqual(inner.headerNames);
    expect(seen).toEqual([[input, headers]]);
    expect(headers["x-amz-date"]).toBe(DATE);
  });

  test("a body is text when it is valid UTF-8, base64 otherwise, and empty when it has no byte", () => {
    expect(recordedBody(new TextEncoder().encode("<a/>"))).toEqual({ text: "<a/>" });
    expect(recordedBody(new Uint8Array([0xff, 0x00]))).toEqual({ base64: "/wA=" });
    expect(recordedBody(new Uint8Array())).toEqual({ empty: true });
  });

  test("parseAuthorization keeps the scheme, the credential scope and the SignedHeaders, never the signature", () => {
    const parsed = parseAuthorization(
      "AWS4-HMAC-SHA256 Credential=AK/20261009/garage/s3/aws4_request, SignedHeaders=host;range;x-amz-date, Signature=abc",
    );
    expect(parsed).toEqual({
      scheme: "AWS4-HMAC-SHA256",
      credential: "AK/20261009/garage/s3/aws4_request",
      signedHeaders: ["host", "range", "x-amz-date"],
    });
    expect(JSON.stringify(parsed)).not.toContain("abc");
    expect(() => parseAuthorization("Basic eA==")).toThrow("not a SigV4 authorization");
  });
});

describe("scriptedS3Transport", () => {
  const step = (answer: S3RecordedAnswer | Error, expectRequest?: { path?: string }) =>
    ({
      answer,
      synthetic: true,
      source: "Garage, measured live",
      ...(expectRequest === undefined ? {} : { expect: expectRequest }),
    }) as const;

  test("answers scripted steps in order and rejects with a scripted error", async () => {
    const reset = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    const scripted = scriptedS3Transport([step(OK, { path: "/" }), step(reset)]);
    const transport = scripted.createTransport(options());
    expect(
      (await transport.request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1024 }))
        .status,
    ).toBe(200);
    await expect(
      transport.request({ method: "GET", target: { path: "/b", query: "" }, signal, maxResponseBytes: 1024 }),
    ).rejects.toThrow("socket hang up");
    scripted.assertConsumed();
  });

  test("fails by name on a request the script does not expect, and refuses a step not marked synthetic", async () => {
    const scripted = scriptedS3Transport([step(OK, { path: "/expected" })]);
    await expect(
      scripted
        .createTransport(options())
        .request({ method: "GET", target: { path: "/other", query: "" }, signal, maxResponseBytes: 1 }),
    ).rejects.toThrow("path sent");
    expect(() => scriptedS3Transport([{ answer: OK, synthetic: false as unknown as true, source: "x" }])).toThrow(
      "a scripted step must be marked synthetic",
    );
  });
});

describe("the byte transport's own checks, replayed with no socket", () => {
  const scriptedOk = () =>
    scriptedS3Transport([
      { answer: OK, synthetic: true, source: "the ListAllMyBucketsResult shape of the S3 API reference" },
    ]);

  test("both factories run the byte transport's build checks, so an origin the call's egress service refuses is refused when the transport is built", () => {
    for (const wire of [recordedS3Transport(capture([exchange("/")])), scriptedOk()]) {
      const refusal = new Error("the egress service refuses this address");
      const egress = throwingEgress(refusal);
      const refused = { ...options(fakeSigner([])), lookup: egressLookupSource(egress) };
      expect(() => wire.createTransport(refused)).toThrow(refusal);
      expect(egress.asked).toEqual(["127.0.0.1"]);
      expect(wire.sent).toEqual([]);
    }
  });

  test("both transports refuse a query that is not name=value pairs before the signer is called, as the byte transport does", async () => {
    for (const wire of [
      recordedS3Transport(capture([exchange("/studio-demo", { query: "versions" })])),
      scriptedOk(),
    ]) {
      const calls: SigningInput[] = [];
      // oxlint-disable-next-line no-await-in-loop -- one transport at a time, so a failure names which one.
      await expect(
        wire
          .createTransport(options(fakeSigner(calls)))
          .request({ method: "GET", target: { path: "/studio-demo", query: "versions" }, signal, maxResponseBytes: 1 }),
      ).rejects.toThrow(
        "Invalid request query: expected name=value pairs of unreserved characters and upper-case percent escapes, joined by &",
      );
      expect(calls).toEqual([]);
      expect(wire.sent).toEqual([]);
    }
  });

  test("both transports refuse a signed value past 8192 bytes or outside visible ASCII, naming the header and never the value", async () => {
    for (const value of ["t".repeat(8193), "line\nbreak"]) {
      const signer = fakeSigner([], { "x-amz-security-token": value });
      for (const wire of [recordedS3Transport(capture([exchange("/")])), scriptedOk()]) {
        const failure = wire
          .createTransport(options(signer))
          .request({ method: "GET", target: { path: "/", query: "" }, signal, maxResponseBytes: 1 });
        // oxlint-disable-next-line no-await-in-loop -- one case at a time, so a failure names its value and transport.
        await expect(failure).rejects.toThrow(
          "Invalid signature headers: the value of x-amz-security-token must be visible ASCII or space, at most 8192 bytes",
        );
        // oxlint-disable-next-line no-await-in-loop -- the same rejection, read twice in turn.
        await expect(failure).rejects.not.toThrow(value);
      }
    }
  });
});

describe("the byte transport's target grammar and signer rules, run by both transports", () => {
  const scriptedOk = () =>
    scriptedS3Transport([
      { answer: OK, synthetic: true, source: "the ListAllMyBucketsResult shape of the S3 API reference" },
    ]);
  const refusedBoth = async (target: { path: string; query: string }, sentence: string, signer = fakeSigner([])) => {
    for (const wire of [recordedS3Transport(capture([exchange(target.path, { query: target.query })])), scriptedOk()]) {
      // oxlint-disable-next-line no-await-in-loop -- one transport at a time, so a failure names which one.
      await expect(
        wire.createTransport(options(signer)).request({ method: "GET", target, signal, maxResponseBytes: 1 }),
      ).rejects.toThrow(sentence);
      expect(wire.sent).toEqual([]);
    }
  };

  test("both transports refuse a signer header outside the signer's headerNames with the byte transport's sentence", async () => {
    const unlisted: RequestSigner = {
      headerNames: ["authorization", "x-amz-date", "x-amz-content-sha256"],
      sign: (input) => ({ ...fakeSigner([]).sign(input), "x-amz-security-token": "t" }),
    };
    await refusedBoth(
      { path: "/", query: "" },
      "Invalid signature headers: the signer returned a header this transport does not list",
      unlisted,
    );
  });

  test("both transports refuse a path outside the byte transport's grammar", async () => {
    for (const path of ["relative", "//double", "/a b", "/%2f"]) {
      // oxlint-disable-next-line no-await-in-loop -- one path at a time, so a failure names its path.
      await refusedBoth(
        { path, query: "" },
        "Invalid request path: expected an absolute path of unreserved characters, slashes and upper-case percent escapes",
      );
    }
  });

  test("both transports refuse a target past 16,384 bytes, and pass one of exactly 16,384", async () => {
    await refusedBoth(
      { path: "/b", query: `k=${"v".repeat(16_384 - 4)}` },
      "Invalid request target: the path and query exceed 16384 bytes",
    );
    const at = `k=${"v".repeat(16_384 - 5)}`;
    expect(`/b?${at}`).toHaveLength(16_384);
    const wire = recordedS3Transport(capture([exchange("/b", { query: at })]));
    const answer = await wire
      .createTransport(options(fakeSigner([])))
      .request({ method: "GET", target: { path: "/b", query: at }, signal, maxResponseBytes: 1024 });
    expect(answer.status).toBe(200);
  });
});

describe("the capture loader tests/helpers/fixtures.ts", () => {
  test("a set name splits into target, date and version, the region target before the plain one", () => {
    expect(parseSetName("minio-region-2026-10-12-RELEASE.2025-10-15T17-29-55Z")).toEqual({
      name: "minio-region-2026-10-12-RELEASE.2025-10-15T17-29-55Z",
      target: "minio-region",
      date: "2026-10-12",
      version: "RELEASE.2025-10-15T17-29-55Z",
    });
    expect(parseSetName("garage-2026-10-12-v2.4.1")?.target).toBe("garage");
    expect(parseSetName("aws-2026-10-12-x")).toBeUndefined();
    expect(parseSetName("silo-tls-2026-10-12-x")).toBeUndefined();
  });

  test("the README the harness renders reads back as the same digest table", () => {
    const set = parseSetName("garage-2026-10-12-v2.4.1")!;
    const manifest: S3Manifest = {
      target: "garage",
      commit: "0123456789abcdef0123456789abcdef01234567",
      uncommitted: [],
      image: "dxflrs/garage:v2.4.1@sha256:9c96caa2612d3411acc5b0e6701fb238dbfba33e533a6d7d3d811a4b12d0d020",
      version: "v2.4.1",
      date: "2026-10-12",
      scenarios: [{ name: "A1", ms: 12, exchanges: 2, clockOffsetMs: 0 }],
    };
    const digests = [
      { file: "garage-2026-10-12-v2.4.1/A1.json", sha256: "a".repeat(64) },
      { file: "garage-2026-10-12-v2.4.1/manifest.json", sha256: "b".repeat(64) },
    ];
    const readme = renderCapturesReadme([{ set, manifest }], digests, [
      { name: "A1", shows: "Test Connection, root, no pin" },
    ]);
    expect(readDigestTable(readme)).toEqual(digests);
    expect(readme).toContain("| `garage-2026-10-12-v2.4.1` | `garage` | `v2.4.1` |");
    expect(readme).toContain("| `A1` | Test Connection, root, no pin |");
  });

  test("captures on disk are listed per set, and a capture loads with its own file name", () => {
    const root = mkdtempSync(path.join(tmpdir(), "s3-captures-"));
    mkdirSync(path.join(root, "silo-2026-10-12-RELEASE.2026-09-16T00-00-00Z"));
    const file = "silo-2026-10-12-RELEASE.2026-09-16T00-00-00Z/A1.json";
    const written: S3Capture = { file, scenario: "A1", target: "silo", clockOffsetMs: 0, exchanges: [], result: [] };
    writeFileSync(path.join(root, file), JSON.stringify(written));
    writeFileSync(path.join(root, "silo-2026-10-12-RELEASE.2026-09-16T00-00-00Z/manifest.json"), "{}");
    writeFileSync(path.join(root, "README.md"), "# captures\n");
    expect(captureFilesOnDisk(root)).toEqual([file, "silo-2026-10-12-RELEASE.2026-09-16T00-00-00Z/manifest.json"]);
    expect(captureSets(root).map((set) => set.target)).toEqual(["silo"]);
    expect(loadS3Capture(file, root).scenario).toBe("A1");
    writeFileSync(path.join(root, file), JSON.stringify({ ...written, file: "other/A1.json" }));
    expect(() => loadS3Capture(file, root)).toThrow(`${file} names itself other/A1.json`);
  });

  test("a directory that is not a set is named under the root passed, and a manifest naming another target is refused", () => {
    const root = mkdtempSync(path.join(tmpdir(), "s3-captures-"));
    mkdirSync(path.join(root, "not-a-set"));
    expect(() => captureSets(root)).toThrow(`${path.join(root, "not-a-set")} is not a <target>-<date>-<version> set`);
    const other = mkdtempSync(path.join(tmpdir(), "s3-captures-"));
    const set = "silo-2026-10-12-RELEASE.2026-09-16T00-00-00Z";
    mkdirSync(path.join(other, set));
    writeFileSync(path.join(other, set, "manifest.json"), JSON.stringify({ target: "garage" }));
    expect(() => loadManifest(set, other)).toThrow(`${set}/manifest.json names target garage, not silo`);
    writeFileSync(path.join(other, set, "manifest.json"), JSON.stringify({ target: "silo" }));
    expect(loadManifest(set, other).target).toBe("silo");
  });

  test("the four token captures are not copied: they arrive by rename in stage 2, and the README's digest table names each", () => {
    expect(S3_TOKEN_CAPTURES_ARRIVING_BY_RENAME).toEqual([
      "minio-2026-10-12-RELEASE.2025-10-15T17-29-55Z/console-list-objects-v2-token.json",
      "minio-region-2026-10-12-RELEASE.2025-10-15T17-29-55Z/console-list-objects-v2-token.json",
      "rustfs-2026-10-12-1.0.1/console-list-objects-v2-token.json",
      "silo-2026-10-12-RELEASE.2026-09-16T00-00-00Z/console-list-objects-v2-token.json",
    ]);
    const onDisk = captureFilesOnDisk();
    const listed = readDigestTable(readFileSync(path.join(S3_CAPTURES_ROOT, "README.md"), "utf8")).map(
      (row) => row.file,
    );
    for (const file of S3_TOKEN_CAPTURES_ARRIVING_BY_RENAME) {
      expect(existsSync(path.join(S3_CAPTURES_ROOT, file))).toBe(false);
      expect(onDisk).not.toContain(file);
      expect(listed).toContain(file);
    }
    expect(onDisk).toContain("garage-2026-10-12-v2.4.1/console-list-objects-v2-token.json");
  });
});

describe("the captured exchanges, replayed through the package's client", () => {
  test.each(captureSets().map((set) => set.name))(
    "the first exchange of %s's A1 capture replays through the package's client and signer to the buckets the server listed",
    async (set) => {
      const whole = loadS3Capture(`${set}/A1.json`);
      const [first] = whole.exchanges;
      const recorded = first?.request;
      if (recorded?.authorization === null || recorded === undefined) throw new Error(`${set}/A1.json opens unsigned`);
      const [host, port] = recorded.headers.host.split(":");
      const [accessKeyId, , region] = recorded.authorization.credential.split("/");
      const options = buildS3ConnectionOptions({
        // The secret is never in a capture, which keeps no signature: any secret signs the same recorded values.
        connection: s3Connection({ host, port: Number(port), user: accessKeyId, password: randomUUID(), region }),
        refuseWrites: false,
        executionReadOnly: false,
        statementTimeoutMs: 30_000,
      });
      const wire = recordedS3Transport({ ...whole, exchanges: [first] });
      const client = createS3Client(wire.createTransport(s3TransportOptions(options, passThroughEgress(), wire.clock)));
      const context = {
        region: options.region,
        signs: true,
        clock: wire.clock,
        secretForms: options.secretForms,
        endpointText: s3EndpointText(options),
      };
      const surface = { client, options, fail: (error: unknown) => toProviderError(error, "ListBuckets", context) };
      const body = "text" in first.answer.body ? first.answer.body.text : "";
      expect(await probeS3(surface, CALL)).toEqual({ listedBuckets: body.split("<Bucket>").length - 1 });
      expect(probeOperation(options)).toBe("ListBuckets");
      expect(wire.sent).toHaveLength(1);
      wire.assertConsumed();
    },
  );
});

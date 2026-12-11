/**
 * The S3 record's sessions, through the SDK's `serve` as Studio's host reaches it: the one transport of a session and
 * its options, signing only with typed keys, nothing read from the environment, a failed open that closes its
 * transport, a close during a request, each call's deadline, the object surface and its bucket handoff, the Keys panel,
 * the Source tab, the console run with its registry and the connection's own parse context, server text that holds
 * the credential, the limiter, and the open's probe with its caution and health.
 *
 * A held request is waited for by the signal the fake transport gives when it reaches it (`arrived`), never by a timer;
 * a call that must not have reached the transport is read after the event loop has run every queued step
 * (`drained`), and every refusal is read by a plain await.
 */
// oxlint-disable no-await-in-loop -- the sessions of the process-wide bound connect one at a time, each probe alone.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ByteRequest, ByteTransport, ByteTransportOptions } from "@libredb/provider-sdk/net";
import { parseS3Command } from "../../src/console/commands";
import { S3_SURFACE_DEADLINE_MS } from "../../src/constants";
import { encodeS3Cursor } from "../../src/cursor";
import { S3_RESPONSE_HEADERS } from "../../src/headers";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  QueryCancelledError,
  QueryError,
  TimeoutError,
} from "../../src/kinds";
import { LimiterFullError } from "../../src/limiter";
import { S3_NO_BUCKETS_WARNING } from "../../src/monitoring-reads";
import { joinVirtualKey } from "../../src/names";
import { previewObject, type S3RangeReader } from "../../src/preview";
import { S3_PREVIEW_ADAPTER_SENTENCES } from "../../src/preview-adapter";
import { previewSourceParts } from "../../src/preview-render";
import { s3ProviderImpl } from "../../src/provider";
import { S3_FAILURES, TransportError } from "../../src/transport-failures";
import { testKeys } from "../helpers/connection";
import { passThroughEgress } from "../helpers/egress";
import {
  bucketsXml,
  errorXml,
  type FakeS3Answer,
  type FakeS3Handler,
  type FakeS3Transport,
  fakeS3Transport,
  objectsXml,
  xmlAnswer,
} from "../helpers/fake-transport";
import {
  AGENT_STATEMENTS,
  callContext,
  fakeTransportSeam,
  type Opening,
  openContext,
  ownError,
  READ_ONLY_CONNECTION,
  rejection,
  refusalOf,
  served,
  servedProvider,
} from "../helpers/served";

const BUCKETS: FakeS3Handler = () => xmlAnswer(bucketsXml(["sales"]));
const FIXED = new Date("2026-10-09T13:14:43.000Z");
const KEYS = testKeys();

/** Runs every step the event loop has queued, so a call that was going to reach the transport has reached it. */
const drained = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * A caller's signal that counts the abort listeners a call leaves on it: `live` is how many were added and not yet
 * removed, `added` how many were added at all. Its own methods wrap the signal's, so the record's calls reach it
 * unchanged.
 */
function listenedSignal() {
  const signal = new AbortController().signal;
  const live = new Set<unknown>();
  let added = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  Object.defineProperty(signal, "addEventListener", {
    value: (type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions) => {
      if (type === "abort") {
        added += 1;
        live.add(listener);
      }
      add(type, listener, options);
    },
  });
  Object.defineProperty(signal, "removeEventListener", {
    value: (type: string, listener: EventListenerOrEventListenerObject, options?: EventListenerOptions) => {
      if (type === "abort") live.delete(listener);
      remove(type, listener, options);
    },
  });
  return { signal, live: () => live.size, added: () => added };
}

/** One connection over one fake transport, on the fixed signing clock unless the test hands another. */
function provider(
  handler: FakeS3Handler,
  connection: Readonly<Record<string, unknown>> = {},
  queryTimeout?: number,
  clock: () => Date = () => FIXED,
) {
  const fake = fakeS3Transport(handler);
  const record = served({ openTransport: fakeTransportSeam(fake.createTransport), clock });
  const opening: Opening = { connection, ...(queryTimeout === undefined ? {} : { queryTimeout }) };
  return { s3: servedProvider(opening, record), fake };
}

/** A promise per request count: `arrived(n)` resolves once `n` requests have reached the handler. */
function arrivals() {
  let count = 0;
  const waiting: { readonly at: number; readonly resolve: () => void }[] = [];
  return {
    seen(): void {
      count += 1;
      for (const waiter of waiting.filter((one) => one.at <= count)) {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.resolve();
      }
    },
    arrived(at: number): Promise<void> {
      if (count >= at) return Promise.resolve();
      return new Promise((resolve) => waiting.push({ at, resolve }));
    },
  };
}

/** A connection whose requests after `hold()` wait until the test releases them, one resolver per request. */
function held(connection: Readonly<Record<string, unknown>> = {}, queryTimeout?: number) {
  const waiting: (() => void)[] = [];
  const reached = arrivals();
  let holding = false;
  const made = provider(
    (request) => {
      if (!holding) return BUCKETS(request);
      return new Promise<FakeS3Answer>((resolve) => {
        waiting.push(() => resolve(BUCKETS(request)));
        reached.seen();
      });
    },
    connection,
    queryTimeout,
  );
  const hold = (): void => {
    holding = true;
  };
  return { ...made, waiting, hold, arrived: reached.arrived };
}

describe("the transport of a session", () => {
  test("built once at connect with the session's options and the provider's signer", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    expect(fake.built).toHaveLength(1);
    const { signer, lookup, ...options } = fake.built[0] as ByteTransportOptions;
    expect(options).toEqual({
      origin: { scheme: "http", host: "localhost", port: 9000 },
      tls: null,
      maxSockets: 4,
      headers: {},
      requestHeaderNames: ["range"],
      responseHeaders: S3_RESPONSE_HEADERS,
      failures: S3_FAILURES,
    });
    expect(typeof lookup).toBe("function");
    expect(signer?.headerNames).toEqual(["authorization", "x-amz-date", "x-amz-content-sha256"]);
    expect(fake.exchanges[0]?.signing?.headers["x-amz-date"]).toBe("20261009T131443Z");
  });

  test("a blank key pair passes no signer, so nothing is signed", async () => {
    const { s3, fake } = provider(BUCKETS, { user: "", password: "" });
    await s3.connect();
    expect(fake.built[0]?.signer).toBeUndefined();
    expect(fake.exchanges[0]?.signing).toBeNull();
  });

  test("a second connect closes the first session's transport", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    await s3.connect();
    expect(fake.built).toHaveLength(2);
    expect(fake.closed.count).toBe(1);
    await s3.disconnect();
    expect(fake.closed.count).toBe(2);
    await s3.disconnect();
    expect(fake.closed.count).toBe(2);
  });

  test("a refused connection builds no transport", async () => {
    const { s3, fake } = provider(BUCKETS, { region: "us east" });
    const error = await rejection(s3.connect());
    expect((error as Error).message).toBe(
      "Region must be 1 to 64 letters, digits, hyphens or underscores, such as us-east-1. Nothing was sent.",
    );
    expect(fake.built).toHaveLength(0);
  });

  test("an open with no socket egress service is refused by name before any transport is built", async () => {
    const fake = fakeS3Transport(BUCKETS);
    const s3 = servedProvider(
      { socketEgress: null },
      served({ openTransport: fakeTransportSeam(fake.createTransport) }),
    );
    const error = await rejection(s3.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe(
      "This call carries no socket egress service, so the S3 provider dials nothing: Studio's host passes the service on every call.",
    );
    expect(fake.built).toHaveLength(0);
  });
});

describe("nothing ambient", () => {
  const names = [
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_PROFILE",
    "AWS_REGION",
  ] as const;
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  afterEach(() => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  /** Sets every AWS variable an SDK would read, each to a value generated for this run. */
  function plantEnvironment(): void {
    process.env.AWS_ACCESS_KEY_ID = `AKID${randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`;
    process.env.AWS_SECRET_ACCESS_KEY = randomUUID();
    process.env.AWS_SESSION_TOKEN = randomUUID();
    process.env.AWS_PROFILE = "default";
    process.env.AWS_REGION = "eu-west-1";
  }

  test("environment credentials and region change nothing sent", async () => {
    const send = async () => {
      const { s3, fake } = provider(BUCKETS, { user: "", password: "" });
      await s3.connect();
      return {
        lines: fake.lines(),
        signing: fake.exchanges.map((exchange) => exchange.signing),
        headers: fake.exchanges.map((exchange) => exchange.request.headers),
      };
    };
    const before = await send();
    plantEnvironment();
    expect(await send()).toEqual(before);
  });

  test("environment credentials and region change nothing a signed request sends", async () => {
    const send = async () => {
      const { s3, fake } = provider(BUCKETS);
      await s3.connect();
      return {
        lines: fake.lines(),
        signing: fake.exchanges.map((exchange) => exchange.signing?.headers),
        headers: fake.exchanges.map((exchange) => exchange.request.headers),
      };
    };
    const before = await send();
    expect(before.signing[0]).toEqual({
      authorization: expect.stringContaining(`Credential=${KEYS.accessKeyId}/20261009/us-east-1/s3/aws4_request,`),
      "x-amz-date": "20261009T131443Z",
      "x-amz-content-sha256": expect.any(String),
    });
    plantEnvironment();
    const after = await send();
    expect(after).toEqual(before);
    for (const signed of after.signing) expect(Object.keys(signed ?? {})).not.toContain("x-amz-security-token");
    for (const headers of after.headers) expect(Object.keys(headers ?? {})).not.toContain("x-amz-security-token");
  });
});

describe("deadlines and close", () => {
  test("a tree listing past the query timeout is E1, naming the deadline", async () => {
    let calls = 0;
    const { s3 } = provider(
      (request) => {
        calls += 1;
        return calls === 1 ? BUCKETS(request) : new Promise<never>(() => {});
      },
      {},
      1_000,
    );
    await s3.connect();
    const error = await rejection(s3.listObjects([], "bucket"));
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toBe(
      "The S3 server at http://localhost:9000 did not answer list buckets within 1 second; nothing was retried.",
    );
  });

  test("a close during a tree listing is E3", async () => {
    const reached = arrivals();
    let calls = 0;
    const { s3 } = provider((request) => {
      calls += 1;
      if (calls === 1) return BUCKETS(request);
      reached.seen();
      return new Promise<never>(() => {});
    });
    await s3.connect();
    const pending = rejection(s3.listObjects([], "bucket"));
    await reached.arrived(1);
    await s3.disconnect();
    const error = await pending;
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe("The connection was closed while a request to the S3 server was in flight.");
  });

  test("a call with less than a second left sends nothing and answers the deadline of 0 seconds", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    const tree = s3.record.objects?.tree?.(
      s3.opened().handle,
      { action: "list", container: [], kind: "bucket" },
      {
        ...callContext(999),
      },
    );
    const error = ownError(await rejection(tree));
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toBe(
      "The S3 server at http://localhost:9000 did not answer list buckets within 0 seconds; nothing was retried.",
    );
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000"]);
  });

  test("a caller that goes before the deadline is answered as a cancel, not the deadline or a defect", async () => {
    const reached = arrivals();
    let calls = 0;
    const { s3 } = provider((request) => {
      calls += 1;
      if (calls === 1) return BUCKETS(request);
      reached.seen();
      return new Promise<never>(() => {});
    });
    await s3.connect();
    const going = new AbortController();
    const tree = s3.record.objects?.tree?.(
      s3.opened().handle,
      { action: "list", container: [], kind: "bucket" },
      callContext(60_000, null, going.signal),
    );
    const pending = rejection(tree);
    await reached.arrived(1);
    going.abort(new Error("the caller went"));
    const error = await pending;
    expect(refusalOf(error)).toEqual({ kind: "cancelled", message: "The query was cancelled." });
  });

  test("after a call ends, the caller's signal holds no listener the call added", async () => {
    const caller = listenedSignal();
    const ctx = () => callContext(60_000, passThroughEgress(), caller.signal);
    const fake = fakeS3Transport((request) =>
      request.target.path.startsWith("/missing")
        ? xmlAnswer(errorXml("NoSuchBucket", "The specified bucket does not exist"), 404)
        : BUCKETS(request),
    );
    const record = served({ openTransport: fakeTransportSeam(fake.createTransport), clock: () => FIXED });
    const settled = async (call: Promise<unknown> | undefined): Promise<void> => {
      if (call === undefined) throw new Error("the call is not served");
      await call.then(
        () => undefined,
        () => undefined,
      );
    };
    const live: Record<string, number> = {};
    const editor = await record.open({ ...openContext({}), signal: caller.signal });
    live.open = caller.live();
    await settled(record.health(editor.handle, ctx()));
    live.health = caller.live();
    await settled(record.objects?.tree?.(editor.handle, { action: "list", container: [], kind: "bucket" }, ctx()));
    live.tree = caller.live();
    await settled(record.console.execute(editor.handle, { statement: "aws s3 ls", page: { unlimited: true } }, ctx()));
    live.execute = caller.live();
    const failed = record.console.execute(
      editor.handle,
      { statement: "aws s3 ls s3://missing/", page: { unlimited: true } },
      ctx(),
    );
    await settled(failed);
    live.failedExecute = caller.live();
    const agent = await record.open({ ...openContext({ policy: AGENT_STATEMENTS }), signal: caller.signal });
    await settled(record.objects?.tree?.(agent.handle, { action: "count", container: [] }, ctx()));
    live.agentTree = caller.live();
    const readOnly = { budget: { maxRows: 100, maxBytes: 65_536 } };
    await settled(
      record.console.execute(
        agent.handle,
        { statement: "aws s3api list-buckets", page: { unlimited: true }, readOnly },
        ctx(),
      ),
    );
    live.readOnlyExecute = caller.live();
    expect(await rejection(failed)).toBeDefined();
    expect(live).toEqual({
      open: 0,
      health: 0,
      tree: 0,
      execute: 0,
      failedExecute: 0,
      agentTree: 0,
      readOnlyExecute: 0,
    });
    expect(caller.added()).toBeGreaterThanOrEqual(7);
  });
});

describe("an empty Region", () => {
  test.each([[undefined], [""]])("Region %p signs for us-east-1", async (region) => {
    // An absent field is one the connection does not carry, as the host hands it.
    const { s3, fake } = provider(BUCKETS, region === undefined ? {} : { region });
    await s3.connect();
    expect(fake.exchanges[0]?.signing?.headers.authorization).toContain(
      `Credential=${KEYS.accessKeyId}/20261009/us-east-1/s3/aws4_request,`,
    );
  });

  test("a typed Region signs for that Region", async () => {
    const { s3, fake } = provider(BUCKETS, { region: "garage" });
    await s3.connect();
    expect(fake.exchanges[0]?.signing?.headers.authorization).toContain(
      `Credential=${KEYS.accessKeyId}/20261009/garage/s3/aws4_request,`,
    );
  });
});

describe("the object surface", () => {
  test("no container level, bucket rows from one ListBuckets, describe with no request, a container refused by the host", async () => {
    const { s3, fake } = provider(() => xmlAnswer(bucketsXml(["sales", "archive"])));
    await s3.connect();
    expect(await s3.listContainers()).toEqual([]);
    // The manifest states no container level, so Studio's host refuses a request that names one before the record.
    await rejection(s3.countObjects(["x"]));
    expect(await s3.countObjects([])).toEqual({ bucket: { count: 2 } });
    expect((await s3.listObjects([], "bucket")).map((row) => row.name)).toEqual(["archive", "sales"]);
    await s3.listObjects([], "bucket");
    expect(await s3.describeObject(["sales"], "bucket")).toEqual({
      path: ["sales"],
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    expect(await s3.describeObjects([], "bucket")).toEqual({ details: [] });
    // The open's probe, then one ListBuckets for the count the first listing reuses, then the second listing's own.
    expect(fake.lines()).toEqual(Array(3).fill("GET /?max-buckets=10000"));
  });

  test("a count hands its bucket list to the next bucket listing once, and never after the surface deadline", async () => {
    let now = Date.parse("2026-10-09T10:00:00Z");
    const { s3, fake } = provider(
      () => xmlAnswer(bucketsXml(["sales"])),
      {},
      undefined,
      () => new Date(now),
    );
    await s3.connect();
    const before = fake.exchanges.length;
    await s3.countObjects([]);
    await s3.listObjects([], "bucket");
    expect(fake.exchanges.length - before).toBe(1);
    await s3.listObjects([], "bucket");
    expect(fake.exchanges.length - before).toBe(2);
    await s3.countObjects([]);
    now += S3_SURFACE_DEADLINE_MS + 1;
    await s3.listObjects([], "bucket");
    expect(fake.exchanges.length - before).toBe(4);
    await s3.countObjects([]);
    await s3.disconnect();
    await s3.connect();
    const reconnected = fake.exchanges.length;
    await s3.listObjects([], "bucket");
    expect(fake.exchanges.length - reconnected).toBe(1);
  });

  test("a pinned connection reads its bucket with no request after connect", async () => {
    const { s3, fake } = provider(() => xmlAnswer(objectsXml({})), { database: "sales" });
    await s3.connect();
    expect(await s3.countObjects([])).toEqual({ bucket: { count: 1 } });
    expect(await s3.listObjects([], "bucket")).toEqual([{ path: ["sales"], name: "sales", kind: "bucket" }]);
    expect(fake.exchanges).toHaveLength(1);
  });
});

describe("the Keys panel through the provider", () => {
  test("a walk the package refuses sends nothing", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    const error = await rejection(s3.scanKeysPage({ cursor: "0", count: 10, pattern: "sales" }));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe(
      "A walk of keys only reads one bucket: start the prefix with the bucket name and a slash, or set Bucket on the connection.",
    );
    expect(fake.exchanges).toHaveLength(1);
  });

  test("a cursor written by one provider instance is accepted by another for the same connection", async () => {
    const page = () => xmlAnswer(objectsXml({ keys: ["a.csv"], truncated: true, token: "server-token" }));
    const first = provider(page, { database: "sales" });
    await first.s3.connect();
    const written = await first.s3.scanKeysPage({ cursor: "0", count: 1, pattern: "sales/", level: true });
    expect(written.cursor).toBe(encodeS3Cursor({ bucket: "sales", prefix: "", level: true, token: "server-token" }));
    // Another replica, a restart or an idle eviction: a new instance with no state of the first.
    const second = provider(page, { database: "sales" });
    await second.s3.connect();
    await second.s3.scanKeysPage({ cursor: written.cursor, count: 1, pattern: "sales/", level: true });
    expect(second.fake.lines()[1]).toContain("continuation-token=server-token");
    await first.s3.disconnect();
    await first.s3.connect();
    await first.s3.scanKeysPage({ cursor: written.cursor, count: 1, pattern: "sales/", level: true });
    expect(first.fake.lines().at(-1)).toContain("continuation-token=server-token");
  });
});

describe("the Source tab", () => {
  const CSV = new TextEncoder().encode("id,name\n1,alpha\n2,beta\n3,gamma\n");
  const ETAG = '"e1"';

  /** An object served by byte range, as a server that honours Range answers. */
  function rangedObject(request: ByteRequest): FakeS3Answer {
    if (request.method === "HEAD")
      return {
        status: 200,
        contentType: "text/csv",
        headers: [
          ["content-length", String(CSV.length)],
          ["etag", ETAG],
        ],
      };
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers?.range ?? "");
    if (range === null)
      return {
        status: 200,
        body: CSV,
        headers: [
          ["content-length", String(CSV.length)],
          ["etag", ETAG],
        ],
      };
    const start = range[1] === "" ? CSV.length - Number(range[2]) : Number(range[1]);
    const end = range[1] === "" || range[2] === "" ? CSV.length - 1 : Math.min(Number(range[2]), CSV.length - 1);
    return {
      status: 206,
      body: CSV.subarray(start, end + 1),
      headers: [
        ["content-range", `bytes ${start}-${end}/${CSV.length}`],
        ["etag", ETAG],
      ],
    };
  }

  /** The same object as the preview's reader port, for the expected parts. */
  const servedReader: S3RangeReader = {
    async read(range, maxBytes) {
      const start = range.kind === "first" ? 0 : range.kind === "suffix" ? CSV.length - range.length : range.start;
      const end = range.kind === "span" ? range.end : range.kind === "first" ? range.length : CSV.length;
      return { bytes: CSV.subarray(start, Math.min(end, start + maxBytes)), start, total: CSV.length, etag: ETAG };
    },
  };

  test("an object: the Metadata part, then exactly the parts the preview renders, read with GET ranges only", async () => {
    const { s3, fake } = provider(
      (request) => (request.target.query.includes("list-type=2") ? xmlAnswer(objectsXml({})) : rangedObject(request)),
      { database: "sales" },
    );
    await s3.connect();
    const document = await s3.readObjectSource(["sales/a.csv"], "object");
    const preview = await previewObject({
      head: { bucket: "sales", key: "a.csv", size: CSV.length, etag: ETAG, contentType: "text/csv" },
      reader: servedReader,
      request: {},
      purpose: "source",
      signal: new AbortController().signal,
    });
    expect(document.parts[0]?.id).toBe("metadata");
    expect(document.parts.slice(1)).toEqual(previewSourceParts(preview, { bucket: "sales", key: "a.csv" }));
    const reads = fake.exchanges.slice(2);
    expect(reads.length).toBeGreaterThan(0);
    for (const exchange of reads) {
      expect(exchange.request.method).toBe("GET");
      expect(exchange.request.headers?.range).toMatch(/^bytes=/);
    }
  });

  test("a HEAD with no ETag: one unavailable Preview part, and no GET", async () => {
    const { s3, fake } = provider(
      (request) =>
        request.method === "HEAD" ? { status: 200, headers: [["content-length", "10"]] } : xmlAnswer(objectsXml({})),
      { database: "sales" },
    );
    await s3.connect();
    const document = await s3.readObjectSource(["sales/a.csv"], "object");
    expect(document.parts[1]).toEqual({
      id: "preview",
      label: "Preview",
      unavailable: S3_PREVIEW_ADAPTER_SENTENCES.noHead,
    });
    expect(fake.lines().slice(1)).toEqual(["HEAD /sales/a.csv"]);
  });

  test("a refused preview read is an unavailable Preview part beside the Metadata part", async () => {
    const { s3, fake } = provider(
      (request) => {
        if (request.method === "HEAD") return rangedObject(request);
        if (request.target.query.includes("list-type=2")) return xmlAnswer(objectsXml({}));
        return xmlAnswer(errorXml("AccessDenied", "Access Denied."), 403);
      },
      { database: "sales" },
    );
    await s3.connect();
    const document = await s3.readObjectSource(["sales/a.csv"], "object");
    expect(document.parts[0]?.id).toBe("metadata");
    expect(document.parts[1]).toEqual({
      id: "preview",
      label: "Preview",
      unavailable:
        'This access key may not read object "a.csv" in bucket "sales" (s3:GetObject). The server answers the same way for an object that does not exist, so this does not say that object "a.csv" exists.',
    });
    expect(fake.lines().slice(1)).toEqual(["HEAD /sales/a.csv", "GET /sales/a.csv"]);
  });

  test("a preview read past the query timeout fails the whole document, not the Preview part", async () => {
    const { s3 } = provider(
      (request) => {
        if (request.target.query.includes("list-type=2")) return xmlAnswer(objectsXml({}));
        if (request.method === "HEAD") return rangedObject(request);
        return new Promise<never>(() => {});
      },
      { database: "sales" },
      1_000,
    );
    await s3.connect();
    const error = await rejection(s3.readObjectSource(["sales/a.csv"], "object"));
    expect(error).toBeInstanceOf(TimeoutError);
  });

  test("a bucket: its creation date from the tree's listing", async () => {
    const { s3 } = provider((request) => {
      if (request.target.path === "/") return xmlAnswer(bucketsXml(["sales"]));
      return request.target.query === "location="
        ? xmlAnswer("<LocationConstraint/>")
        : xmlAnswer("<VersioningConfiguration/>");
    });
    await s3.connect();
    await s3.listObjects([], "bucket");
    const document = await s3.readObjectSource(["sales"], "bucket");
    expect(JSON.parse((document.parts[0] as { text: string }).text)).toMatchObject({
      created: "2026-10-09T13:13:17.442Z",
      pinned: false,
    });
  });
});

describe("object names through the Source tab", () => {
  const PINNED = { database: "sales" };

  /** The pinned probe's listing, then a HEAD of `size` bytes, with an ETag only when one is given. */
  function listOrHead(size: number, etag?: string): FakeS3Handler {
    return (request) => {
      if (request.target.query.includes("list-type=2")) return xmlAnswer(objectsXml({}));
      const headers: [string, string][] = [["content-length", String(size)]];
      if (etag !== undefined) headers.push(["etag", etag]);
      return { status: 200, headers };
    };
  }

  test.each([
    ["a b+c%/ü.csv", "HEAD /sales/a%20b%2Bc%25/%C3%BC.csv"],
    ["logs//2026/x.csv", "HEAD /sales/logs//2026/x.csv"],
  ])("the key %p is sent encoded once per segment, slashes kept", async (key, line) => {
    const { s3, fake } = provider(listOrHead(10), PINNED);
    await s3.connect();
    const document = await s3.readObjectSource([joinVirtualKey("sales", key)], "object");
    expect(document.parts[0]?.id).toBe("metadata");
    expect(fake.lines().slice(1)).toEqual([line]);
  });

  test("a zero-byte folder marker opens as an empty object and sends only its HEAD", async () => {
    const etag = '"d41d8cd98f00b204e9800998ecf8427e"';
    const { s3, fake } = provider(listOrHead(0, etag), PINNED);
    await s3.connect();
    const document = await s3.readObjectSource([joinVirtualKey("sales", "logs/")], "object");
    const empty = await previewObject({
      head: { bucket: "sales", key: "logs/", size: 0, etag },
      reader: {
        read: async () => {
          throw new Error("an empty object is never read");
        },
      },
      request: {},
      purpose: "source",
      signal: new AbortController().signal,
    });
    expect(empty).toEqual({ kind: "empty", notices: [] });
    expect(document.parts[0]?.id).toBe("metadata");
    expect(document.parts.slice(1)).toEqual(previewSourceParts(empty, { bucket: "sales", key: "logs/" }));
    expect(fake.lines().slice(1)).toEqual(["HEAD /sales/logs/"]);
  });
});

describe("the console query", () => {
  test("a refused command is the parser's sentence, with no request", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    const text = "aws s3 rm s3://sales/a.csv";
    const parsed = parseS3Command(text, { endpoint: "http://localhost:9000", region: "us-east-1", readOnly: false });
    expect(parsed.ok).toBe(false);
    const error = await rejection(s3.query(text));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(parsed.ok ? "" : parsed.refusal.message);
    expect(fake.exchanges).toHaveLength(1);
  });

  test("a refused command that echoes a control, format or separator character shows each as its \\u escape (A1c)", async () => {
    // Studio's host hands a package's console refusal to the client as it is (scrubbed of the connection's secret
    // only), so the record writes each such character of the parser's sentence as the \u escape of each of its UTF-16
    // code units, as the confirmation reader writes the same sentence; the refusal itself is the parser's.
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    const context = { endpoint: "http://localhost:9000", region: "us-east-1", readOnly: false };
    for (const [text, typed, shown] of [
      ["aws s3 cp\u0007 s3://sales/a .", "cp\u0007", "cp\\u0007"],
      ["aws s3api list-buckets --bogus\u202e", "--bogus\u202e", "--bogus\\u202e"],
      ["aws s3 ls s3://sales --x\u2028y", "--x\u2028y", "--x\\u2028y"],
      ["gsutil\u200b ls", "gsutil\u200b", "gsutil\\u200b"],
      ["aws s3 frob\udb40\udc01", "frob\udb40\udc01", "frob\\udb40\\udc01"],
    ] as const) {
      const parsed = parseS3Command(text, context);
      const sentence = parsed.ok ? "" : parsed.refusal.message;
      expect([text, sentence.includes(typed)]).toEqual([text, true]);
      const error = await rejection(s3.query(text));
      expect(error).toBeInstanceOf(QueryError);
      expect([text, (error as Error).message]).toEqual([text, sentence.replace(typed, shown)]);
    }
    expect(fake.exchanges).toHaveLength(1);
  });

  test("a read command runs through the console part and answers a grid", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    const result = await s3.query("aws s3api list-buckets");
    expect(result.fields).toEqual(["Name", "CreationDate"]);
    expect(result.rows).toEqual([{ Name: "sales", CreationDate: "2026-10-09T13:13:17.442Z" }]);
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000", "GET /?max-buckets=10000"]);
  });

  test("a run past the query timeout is E1", async () => {
    const { s3, hold } = held({}, 1_000);
    await s3.connect();
    hold();
    const error = await rejection(s3.query("aws s3api list-buckets"));
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toContain("within 1 second; nothing was retried.");
    await s3.disconnect();
  });

  test("cancel of a running run, and of an id that names none", async () => {
    const { s3, hold, arrived } = held();
    await s3.connect();
    hold();
    const pending = rejection(s3.query("aws s3api list-buckets", "q-running"));
    await arrived(1);
    expect(await s3.cancelQuery("q-running")).toBe(true);
    const error = await pending;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect((error as Error).message).toBe("The query was cancelled.");
    expect(await s3.cancelQuery("q-none")).toBe(false);
    await s3.disconnect();
  });

  test("cancel of a queued run: it never leaves the queue", async () => {
    const { s3, fake, hold, arrived } = held();
    await s3.connect();
    hold();
    const busy = Array.from({ length: 4 }, () => rejection(s3.listObjects([], "bucket")));
    await arrived(4);
    expect(fake.exchanges).toHaveLength(5);
    const queued = rejection(s3.query("aws s3api list-buckets", "q-queued"));
    await drained();
    expect(await s3.cancelQuery("q-queued")).toBe(true);
    expect(await queued).toBeInstanceOf(QueryCancelledError);
    expect(fake.exchanges).toHaveLength(5);
    await s3.disconnect();
    await Promise.all(busy);
  });
});

describe("the console query parses with the connection's own context", () => {
  const PINNED_REFUSAL =
    "The command names a bucket other than this connection's sales: the Bucket field on the connection decides which bucket Studio reads.";

  test.each(["aws s3 ls s3://other/", "aws s3api list-objects-v2 --bucket other"])(
    "on a connection pinned to sales, %s is refused before any request",
    async (text) => {
      const { s3, fake } = provider(() => xmlAnswer(objectsXml({})), { database: "sales" });
      await s3.connect();
      const sent = fake.exchanges.length;
      const error = await rejection(s3.query(text));
      expect(error).toBeInstanceOf(QueryError);
      expect((error as Error).message).toBe(PINNED_REFUSAL);
      expect(fake.exchanges).toHaveLength(sent);
    },
  );

  test("an --endpoint-url other than the connection's is refused before any request", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    const error = await rejection(s3.query("aws s3 ls --endpoint-url http://elsewhere:9000"));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(
      "--endpoint-url names an address other than this connection's http://localhost:9000: Host and Port on the connection decide where Studio connects.",
    );
    expect(fake.exchanges).toHaveLength(1);
  });

  test("a --region other than the connection's is refused before any request", async () => {
    const { s3, fake } = provider(BUCKETS);
    await s3.connect();
    const error = await rejection(s3.query("aws s3 ls --region eu-west-1"));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(
      "--region names a region other than this connection's us-east-1: the Region field on the connection decides the region every request is signed for.",
    );
    expect(fake.exchanges).toHaveLength(1);
  });

  test("on a read-only connection, a write command's refusal names the read-only mode", async () => {
    const fake = fakeS3Transport(BUCKETS);
    const s3 = servedProvider(
      { policy: READ_ONLY_CONNECTION },
      served({ openTransport: fakeTransportSeam(fake.createTransport) }),
    );
    await s3.connect();
    const error = await rejection(s3.query("aws s3 rm s3://sales/a.csv"));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(
      "rm writes, and this connection is read-only. Studio's S3 support also reads only in this version, so turning the mode off would not run it: run it with the AWS CLI or your server's own tools.",
    );
    expect(fake.exchanges).toHaveLength(1);
  });
});

describe("server text that holds a credential is withheld on the session's failure path", () => {
  const WITHHELD = "(the server's text was withheld because it contained the configured credential)";
  const SECRETS: readonly [string, string][] = [
    ["the secret access key", KEYS.secretAccessKey],
    ["the access key ID", KEYS.accessKeyId],
  ];
  const failing = (secret: string): FakeS3Answer =>
    xmlAnswer(errorXml("Weird", `the server echoed ${secret} back`), 400);

  /** A connection whose requests answer the bucket list until `fail` is called, then the error naming `secret`. */
  function failingAfter(secret: string) {
    let failed = false;
    const made = provider((request) => (failed ? failing(secret) : BUCKETS(request)));
    return {
      ...made,
      fail: (): void => {
        failed = true;
      },
    };
  }

  const expectWithheld = (error: unknown): void => {
    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    expect(message).toContain(WITHHELD);
    for (const [, secret] of SECRETS) expect(message).not.toContain(secret);
  };

  test.each(SECRETS)("connect's probe withholds a message holding %s", async (_name, secret) => {
    const { s3 } = provider(() => failing(secret));
    expectWithheld(await rejection(s3.connect()));
  });

  test.each(SECRETS)("a surface read withholds a message holding %s", async (_name, secret) => {
    const { s3, fail } = failingAfter(secret);
    await s3.connect();
    fail();
    expectWithheld(await rejection(s3.listObjects([], "bucket")));
  });

  test.each(SECRETS)("a console run withholds a message holding %s", async (_name, secret) => {
    const { s3, fail } = failingAfter(secret);
    await s3.connect();
    fail();
    expectWithheld(await rejection(s3.query("aws s3api list-buckets")));
  });
});

describe("the limiter", () => {
  test("at most 4 calls in flight per provider", async () => {
    const { s3, fake, waiting, hold, arrived } = held();
    await s3.connect();
    hold();
    const calls = Array.from({ length: 5 }, () => s3.listObjects([], "bucket"));
    await arrived(4);
    await drained();
    expect(fake.exchanges).toHaveLength(1 + 4);
    waiting.shift()?.();
    await arrived(5);
    expect(fake.exchanges).toHaveLength(1 + 5);
    while (waiting.length > 0) waiting.shift()?.();
    await Promise.all(calls);
  });

  test("at most 16 in flight per process, a queue of 64, and a full queue refuses at once", async () => {
    // One record, as Studio's host builds the implementation once per process: every session shares its table.
    const reached = arrivals();
    const fakes: FakeS3Transport[] = [];
    let holding = false;
    const record = served({
      openTransport: fakeTransportSeam((options): ByteTransport => {
        const fake = fakeS3Transport((request) => {
          if (!holding) return BUCKETS(request);
          reached.seen();
          return new Promise<never>(() => {});
        });
        fakes.push(fake);
        return fake.createTransport(options);
      }),
    });
    const providers = Array.from({ length: 21 }, () => servedProvider({}, record));
    for (const one of providers) await one.connect();
    holding = true;
    const calls = providers.flatMap((one) => Array.from({ length: 4 }, () => one.listObjects([], "bucket")));
    // Settled from the start: a full queue refuses at once, before any later await could observe the rejection.
    const outcomes = Promise.allSettled(calls);
    await reached.arrived(16);
    await drained();
    expect(fakes.reduce((sum, one) => sum + one.exchanges.length - 1, 0)).toBe(16);
    // Each close ends its session's calls before a freed permit admits a waiter of a session already closed.
    await Promise.all(providers.map((one) => one.disconnect()));
    const settled = await outcomes;
    const refused = settled.filter(
      (outcome) => outcome.status === "rejected" && ownError(outcome.reason) instanceof LimiterFullError,
    );
    expect(refused).toHaveLength(4);
  });
});

describe("the connect probe", () => {
  const LIST_BUCKET_RESULT =
    '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>studio-demo</Name><Prefix></Prefix><KeyCount>0</KeyCount><MaxKeys>1</MaxKeys><Delimiter>/</Delimiter><EncodingType>url</EncodingType><IsTruncated>false</IsTruncated></ListBucketResult>';
  const LIST_ALL_MY_BUCKETS_RESULT =
    '<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Owner><ID>studio</ID></Owner><Buckets></Buckets></ListAllMyBucketsResult>';
  const UNSIGNED = { user: "", password: "" };

  test("the pinned probe is one ListObjectsV2 with the three parameters, and a non-S3 body fails it", async () => {
    const good = provider(() => xmlAnswer(LIST_BUCKET_RESULT), { ...UNSIGNED, database: "studio-demo" });
    await good.s3.connect();
    expect(good.fake.exchanges).toHaveLength(1);
    const [sent] = good.fake.exchanges;
    expect(sent?.request.method).toBe("GET");
    expect(sent?.request.target.path).toBe("/studio-demo");
    for (const parameter of ["max-keys=1", "delimiter=%2F", "encoding-type=url"]) {
      expect(sent?.request.target.query.split("&")).toContain(parameter);
    }
    await good.s3.disconnect();
    const html = provider(() => xmlAnswer("<html><body>not S3</body></html>"), {
      ...UNSIGNED,
      database: "studio-demo",
    });
    await rejection(html.s3.connect());
    expect(html.fake.exchanges).toHaveLength(1);
  });

  test("the unpinned probe is one ListBuckets, and another root element fails it", async () => {
    const good = provider(() => xmlAnswer(LIST_ALL_MY_BUCKETS_RESULT), UNSIGNED);
    await good.s3.connect();
    expect(good.fake.exchanges).toHaveLength(1);
    expect(good.fake.exchanges[0]?.request.target.path).toBe("/");
    await good.s3.disconnect();
    const wrongRoot = provider(() => xmlAnswer(LIST_BUCKET_RESULT), UNSIGNED);
    await rejection(wrongRoot.s3.connect());
  });
});

describe("the open's probe, its caution and health", () => {
  const PROBE_LINE = "GET /sales?delimiter=%2F&encoding-type=url&list-type=2&max-keys=1&prefix=";
  const HTML: FakeS3Answer = { status: 200, body: "<html><body>MinIO Console</body></html>", contentType: "text/html" };

  /** An open that fails: its refusal, after the transport it built was closed. */
  async function openFailure(handler: FakeS3Handler, connection: Readonly<Record<string, unknown>> = {}) {
    const { s3, fake } = provider(handler, connection);
    const error = (await rejection(s3.connect())) as Error;
    expect(s3.isConnected()).toBe(false);
    expect(fake.closed.count).toBe(1);
    return { error, fake };
  }

  test("a pinned open sends exactly one ListObjectsV2 with max-keys=1, delimiter=/ and encoding-type=url, and no HeadBucket", async () => {
    const { s3, fake } = provider(() => xmlAnswer(objectsXml({})), { database: "sales" });
    await s3.connect();
    expect(fake.lines()).toEqual([PROBE_LINE]);
  });

  test("an unpinned open sends one ListBuckets", async () => {
    const { s3, fake } = provider(() => xmlAnswer(bucketsXml(["sales"])));
    await s3.connect();
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000"]);
  });

  test("an open whose probe is answered 200 with HTML fails with the not-S3 sentence and closes its transport, pinned or not", async () => {
    const pinned = await openFailure(() => HTML, { database: "sales" });
    expect(pinned.error).toBeInstanceOf(QueryError);
    expect(pinned.error.message).toBe(
      'The endpoint answered list bucket "sales" with something that is not an S3 answer: check that Port is the S3 API port (MinIO and RustFS serve their consoles on another port).',
    );
    const unpinned = await openFailure(() => HTML);
    expect(unpinned.error.message).toBe(
      "The endpoint answered list buckets with something that is not an S3 answer: check that Port is the S3 API port (MinIO and RustFS serve their consoles on another port).",
    );
  });

  test("an open answered a redirect fails with the redirect sentence and closes its transport", async () => {
    const { error } = await openFailure(() => {
      throw new TransportError("redirect", "redirected", {
        redirect: { status: 307, headers: [], headersTruncated: false },
      });
    });
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toStartWith(
      "The endpoint answered list buckets with a redirect (HTTP 307), which Studio does not follow.",
    );
  });

  test("an open whose pinned bucket the server does not have, or may not be listed, names the pin and closes its transport", async () => {
    const missing = await openFailure(
      () => xmlAnswer(errorXml("NoSuchBucket", "The specified bucket does not exist"), 404),
      { database: "slaes" },
    );
    expect(missing.error).toBeInstanceOf(QueryError);
    expect(missing.error.message).toBe('The server has no bucket "slaes".');
    const pinned = await openFailure(() => xmlAnswer(errorXml("AccessDenied", "Access Denied."), 403), {
      database: "sales",
    });
    expect(pinned.error.message).toBe(
      'This access key may not list bucket "sales" (s3:ListBucket). The server answers the same way for a bucket that does not exist, so this does not say that bucket "sales" exists.',
    );
    const unpinned = await openFailure(() => xmlAnswer(errorXml("AccessDenied", "Access Denied."), 403));
    expect(unpinned.error.message).toContain("(s3:ListAllMyBuckets)");
  });

  test("an open refused for its signing region or its secret is worded by the error table and closes its transport", async () => {
    const region = await openFailure(
      () =>
        xmlAnswer(
          errorXml("AuthorizationHeaderMalformed", "Authorization header malformed, unexpected scope", {
            region: "garage-probe",
          }),
          400,
        ),
      { database: "sales" },
    );
    expect(region.error).toBeInstanceOf(DatabaseConfigError);
    expect(region.error.message).toBe(
      "This server expects requests signed for region garage-probe, and this connection signs for us-east-1: set Region to garage-probe.",
    );
    const secret = await openFailure(() => xmlAnswer(errorXml("SignatureDoesNotMatch", "no"), 403));
    expect(secret.error).toBeInstanceOf(AuthenticationError);
  });

  test("an unpinned open that lists no bucket answers the no-buckets caution, and one that lists some or is pinned none", async () => {
    const none = provider(() => xmlAnswer(bucketsXml([])));
    await none.s3.connect();
    expect(none.s3.opened().cautions).toEqual([{ id: "no-buckets" }]);
    expect(S3_NO_BUCKETS_WARNING).toBe(
      "This key lists no bucket. A key limited to one bucket may list none: put that bucket under Bucket.",
    );
    const some = provider(() => xmlAnswer(bucketsXml(["sales"])));
    await some.s3.connect();
    expect(some.s3.opened().cautions).toBeUndefined();
    const pinned = provider(() => xmlAnswer(objectsXml({})), { database: "sales" });
    await pinned.s3.connect();
    expect(pinned.s3.opened().cautions).toBeUndefined();
  });

  test("health runs the probe and answers the honest shape, with no connection count", async () => {
    const { s3, fake } = provider(() => xmlAnswer(bucketsXml(["sales"])));
    await s3.connect();
    const health = await s3.getHealth();
    expect(health).toEqual({ databaseSize: "N/A", cacheHitRatio: "N/A", slowQueries: [], activeSessions: [] });
    expect(Object.hasOwn(health, "activeConnections")).toBe(false);
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000", "GET /?max-buckets=10000"]);
  });

  test("the overview panel runs the probe and answers N/A and 0, as 1.3 did", async () => {
    const { s3, fake } = provider(() => xmlAnswer(bucketsXml(["sales"])));
    await s3.connect();
    expect(await s3.getOverview()).toEqual({
      version: "N/A",
      uptime: "N/A",
      maxConnections: 0,
      databaseSize: "N/A",
      tableCount: 0,
      indexCount: 0,
    });
    expect(fake.lines()).toEqual(["GET /?max-buckets=10000", "GET /?max-buckets=10000"]);
  });

  test("an overview whose probe is refused fails with the probe's sentence, not a quiet overview", async () => {
    let calls = 0;
    const { s3 } = provider((request) => {
      calls += 1;
      return calls === 1 ? BUCKETS(request) : xmlAnswer(errorXml("AccessDenied", "Access Denied."), 403);
    });
    await s3.connect();
    const error = (await rejection(s3.getOverview())) as Error;
    expect(error.message).toContain("(s3:ListAllMyBuckets)");
  });

  test("a panel the manifest does not offer is refused as the SDK refuses it", async () => {
    const error = await rejection(
      s3ProviderImpl().monitoring?.panel?.({} as never, { panel: "storage" }, {} as never) ?? Promise.resolve(),
    );
    expect((error as Error).name).toBe("CallRefusalError");
  });

  test("health's deadline is the health bound, the statement timeout the open kept, or the call's time, whichever is least", async () => {
    const reached = arrivals();
    let calls = 0;
    const hanging: FakeS3Handler = (request) => {
      calls += 1;
      if (calls === 1) return BUCKETS(request);
      reached.seen();
      return new Promise<never>(() => {});
    };
    // No statement timeout kept: the health bound of 5 s, within a call of 60 s.
    const bound = provider(hanging);
    await bound.s3.connect();
    const health = s3HealthTimeout(bound.s3.record, bound.s3.opened().handle, 60_000);
    expect((await health).message).toContain("within 5 seconds");
    // A statement timeout of 2 s kept from the open bounds health below the 5 s bound.
    calls = 0;
    const kept = provider(hanging, {}, 2_000);
    await kept.s3.connect();
    const keptHealth = s3HealthTimeout(kept.s3.record, kept.s3.opened().handle, 60_000);
    expect((await keptHealth).message).toContain("within 2 seconds");
  }, 15_000);

  test.each(["my.bucket", "Logs_2026", "a"])("the pinned bucket %p is probed by its literal name", async (bucket) => {
    const { s3, fake } = provider(() => xmlAnswer(objectsXml({})), { database: bucket });
    await s3.connect();
    expect(fake.lines()).toEqual([`GET /${bucket}?delimiter=%2F&encoding-type=url&list-type=2&max-keys=1&prefix=`]);
    expect(s3.isConnected()).toBe(true);
  });
});

/** Health over `handle` under a call of `deadlineMs`: the failure it answers, as the package's own class. */
async function s3HealthTimeout(
  record: ReturnType<typeof served>,
  handle: Parameters<ReturnType<typeof served>["health"]>[0],
  deadlineMs: number,
): Promise<Error> {
  const error = ownError(await rejection(record.health(handle, callContext(deadlineMs))));
  expect(error).toBeInstanceOf(TimeoutError);
  return error as Error;
}

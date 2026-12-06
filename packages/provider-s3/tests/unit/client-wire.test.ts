/**
 * The client on the wire: a raw `node:net` listener reads the bytes the session's byte transport (`openS3Transport`,
 * over the SDK's `createByteTransport`) writes, on Bun and in a Node child. For every operation of the client the
 * request line is exactly `objectPath` plus `s3Query`; the Host sent is the Host signed; the Authorization signature
 * verifies when recomputed from the received bytes, with the canonical query rebuilt by sorting the received query and
 * found equal to it; `x-amz-date` is read at send time, after a queue wait, so the signer is called once per request
 * when it is sent; an unsigned connection sends no signature at all; an answer past its operation's cap is never
 * read to its end; and a 3xx is refused at its head, its body unread, with its status and its x-amz-bucket-region
 * header carried to the error mapping. Every socket dials through the call's egress service.
 *
 * Each Node child runs under a 256 MB heap and a 60-second kill, so a child that hangs fails by name in seconds.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createS3Client, openS3Transport, type S3Client } from "../../src/client";
import { buildS3ConnectionOptions } from "../../src/connection-options";
import { objectPath, s3Query } from "../../src/encoding";
import { toProviderError } from "../../src/errors";
import { ConnectionError, DatabaseConfigError } from "../../src/kinds";
import { canonicalQueryOf, signatureV4 } from "../../src/sigv4";
import { TransportError } from "../../src/transport-failures";
import { testKeys } from "../helpers/connection";
import { passThroughEgress } from "../helpers/egress";
import { bucketsXml, objectsXml } from "../helpers/fake-transport";
import { howItFailed } from "../helpers/spawn-outcome";

interface Received {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly headers: ReadonlyMap<string, string>;
}

const CREDENTIALS = testKeys();
const received: Received[] = [];
const sockets = new Set<Socket>();
let server: Server;
let port = 0;
/** While set, the listener holds its answer to the request at index `holdAt` of `received` for this long. */
let holdFirstMs = 0;
let holdAt = 0;

function answerFor(request: Received): string {
  const xml = (body: string) =>
    `HTTP/1.1 200 OK\r\nContent-Type: application/xml\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
  if (request.method === "HEAD") return 'HTTP/1.1 200 OK\r\nContent-Length: 3\r\nETag: "abc"\r\n\r\n';
  if (request.path === "/") return xml(bucketsXml(["sales"]));
  // Two buckets answer with a 301 whose body is announced and never sent, so a transport that read it would hang.
  if (request.path === objectPath("moved"))
    return "HTTP/1.1 301 Moved Permanently\r\nx-amz-bucket-region: eu-west-1\r\nContent-Length: 1000000\r\n\r\n<Error>";
  if (request.path === objectPath("redirected"))
    return "HTTP/1.1 301 Moved Permanently\r\nLocation: http://console.example/\r\nContent-Length: 1000000\r\n\r\n<Error>";
  // One key under the prefix sent, so a level page stays inside its level.
  if (request.query.includes("list-type=2"))
    return xml(objectsXml({ keys: [`${new URLSearchParams(request.query).get("prefix") ?? ""}a.csv`] }));
  if (request.query === "location=") return xml("<LocationConstraint/>");
  if (request.query === "versioning=") return xml("<VersioningConfiguration/>");
  if (request.query.includes("versions="))
    return xml("<ListVersionsResult><IsTruncated>false</IsTruncated></ListVersionsResult>");
  // A key named for it answers past the 65,536-byte cap of an object's metadata reads.
  if (request.path.endsWith("/oversized")) return xml(`<Tagging><TagSet/></Tagging>${" ".repeat(70_000)}`);
  if (request.query === "tagging=") return xml("<Tagging><TagSet/></Tagging>");
  return 'HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\nETag: "abc"\r\n\r\nabc';
}

function serve(socket: Socket): void {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    for (let end = buffer.indexOf("\r\n\r\n"); end >= 0; end = buffer.indexOf("\r\n\r\n")) {
      const [line, ...headerLines] = buffer.slice(0, end).split("\r\n");
      buffer = buffer.slice(end + 4);
      const [method, target] = line.split(" ");
      const at = target.indexOf("?");
      const headers = new Map<string, string>();
      for (const header of headerLines) {
        const colon = header.indexOf(":");
        headers.set(header.slice(0, colon).toLowerCase(), header.slice(colon + 1).trim());
      }
      const request = {
        method,
        path: at < 0 ? target : target.slice(0, at),
        query: at < 0 ? "" : target.slice(at + 1),
        headers,
      };
      received.push(request);
      const hold = received.length === holdAt + 1 ? holdFirstMs : 0;
      setTimeout(() => socket.write(answerFor(request)), hold);
    }
  });
}

beforeAll(async () => {
  server = createServer(serve);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
});

afterAll(() => {
  for (const socket of sockets) socket.destroy();
  server.close();
});

/** The session's client over its own transport, with the connection's key pair, or unsigned with a blank one. */
function clientWith(maxSockets: number, signed = true): S3Client {
  const options = buildS3ConnectionOptions({
    connection: {
      host: "127.0.0.1",
      port,
      user: signed ? CREDENTIALS.accessKeyId : "",
      password: signed ? CREDENTIALS.secretAccessKey : "",
    },
    refuseWrites: false,
    executionReadOnly: false,
  });
  return createS3Client(openS3Transport({ ...options, maxSockets }, passThroughEgress(), () => new Date()));
}

const CALL = () => ({ signal: AbortSignal.timeout(10_000), deadline: Date.now() + 10_000 });

/** One header the listener received; a missing one fails the test by name. */
function headerOf(request: Received, name: string): string {
  const value = request.headers.get(name);
  if (value === undefined) throw new Error(`The request carried no ${name} header`);
  return value;
}

/** Recomputes the signature from what the listener received, and checks the Host and query rules. */
function verify(request: Received): void {
  const authorization = headerOf(request, "authorization");
  const match = new RegExp(
    `^AWS4-HMAC-SHA256 Credential=${CREDENTIALS.accessKeyId}/(\\d{8})/us-east-1/s3/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$`,
  ).exec(authorization);
  expect(match).not.toBeNull();
  const [, day, signedList, signature] = match as RegExpExecArray;
  const signed = signedList.split(";");
  expect(signed).toContain("host");
  expect(signed).not.toContain("accept-encoding");
  expect(signed).not.toContain("connection");
  for (const name of request.headers.keys()) if (name.startsWith("x-amz-")) expect(signed).toContain(name);
  expect(request.headers.get("host")).toBe(`127.0.0.1:${port}`);
  expect(headerOf(request, "x-amz-date").slice(0, 8)).toBe(day);
  expect(canonicalQueryOf(request.query)).toBe(request.query);
  const recomputed = signatureV4(
    {
      method: request.method,
      canonicalUri: request.path,
      canonicalQuery: canonicalQueryOf(request.query),
      headers: Object.fromEntries(signed.map((name) => [name, headerOf(request, name)])),
      payloadHash: headerOf(request, "x-amz-content-sha256"),
    },
    CREDENTIALS,
    { region: "us-east-1", service: "s3", amzDate: headerOf(request, "x-amz-date") },
  );
  expect(recomputed.split("Signature=")[1]).toBe(signature);
}

describe("every operation on the wire", () => {
  test.each([
    ["ListBuckets", (c: S3Client) => c.listBuckets(CALL()), "GET", "/", s3Query([["max-buckets", "10000"]])],
    ["HeadBucket", (c: S3Client) => c.headBucket("sales", CALL()), "HEAD", objectPath("sales"), ""],
    [
      "GetBucketLocation",
      (c: S3Client) => c.getBucketLocation("sales", CALL()),
      "GET",
      objectPath("sales"),
      "location=",
    ],
    [
      "GetBucketVersioning",
      (c: S3Client) => c.getBucketVersioning("sales", CALL()),
      "GET",
      objectPath("sales"),
      "versioning=",
    ],
    [
      "ListObjectsV2",
      (c: S3Client) =>
        c.listObjectsV2(
          { bucket: "sales", prefix: "sp/with space+plus/", delimiter: "/", maxKeys: 5, continuationToken: "a/b=c" },
          CALL(),
        ),
      "GET",
      objectPath("sales"),
      s3Query([
        ["list-type", "2"],
        ["prefix", "sp/with space+plus/"],
        ["delimiter", "/"],
        ["max-keys", "5"],
        ["encoding-type", "url"],
        ["continuation-token", "a/b=c"],
      ]),
    ],
    [
      "ListObjectVersions",
      (c: S3Client) => c.listObjectVersions({ bucket: "sales", prefix: "ver/", maxKeys: 10 }, CALL()),
      "GET",
      objectPath("sales"),
      s3Query([
        ["versions", ""],
        ["prefix", "ver/"],
        ["max-keys", "10"],
        ["encoding-type", "url"],
      ]),
    ],
    [
      "HeadObject",
      (c: S3Client) => c.headObject("sales", "keys/plus+sign.txt", CALL()),
      "HEAD",
      "/sales/keys/plus%2Bsign.txt",
      "",
    ],
    [
      "GetObject",
      (c: S3Client) =>
        c.getObjectRange(
          { bucket: "sales", key: "sp/./dot ü.txt", range: { first: 0, last: 2 }, maxBytes: 10, truncateAt: 10 },
          CALL(),
        ),
      "GET",
      "/sales/sp/./dot%20%C3%BC.txt",
      "",
    ],
    [
      "GetObjectTagging",
      (c: S3Client) => c.getObjectTagging("sales", "lit%2Fname.txt", CALL()),
      "GET",
      "/sales/lit%252Fname.txt",
      "tagging=",
    ],
  ])("%s", async (_name, run, method, path, query) => {
    received.length = 0;
    await run(clientWith(4));
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method, path, query });
    verify(received[0]);
  });

  test("a ranged GET signs its range", async () => {
    received.length = 0;
    await clientWith(4).getObjectRange(
      { bucket: "sales", key: "a.csv", range: { first: 0, last: 2 }, maxBytes: 10 },
      CALL(),
    );
    expect(received[0].headers.get("range")).toBe("bytes=0-2");
    expect(received[0].headers.get("authorization")).toContain("SignedHeaders=host;range;");
    verify(received[0]);
  });
});

test("x-amz-date is read when a queued request leaves the queue", async () => {
  received.length = 0;
  holdFirstMs = 1_500;
  try {
    const client = clientWith(1);
    await Promise.all([client.listBuckets(CALL()), client.getBucketLocation("sales", CALL())]);
  } finally {
    holdFirstMs = 0;
  }
  const dates = received.map((request) => headerOf(request, "x-amz-date"));
  expect(dates[1] > dates[0]).toBe(true);
  for (const request of received) verify(request);
});

test("an unsigned connection sends no Authorization and no x-amz-* header", async () => {
  received.length = 0;
  const client = clientWith(4, false);
  await client.listBuckets(CALL());
  await client.getObjectRange({ bucket: "sales", key: "a.csv", range: { first: 0, last: 2 }, maxBytes: 10 }, CALL());
  client.close();
  expect(received).toHaveLength(2);
  for (const request of received) {
    expect(request.headers.has("authorization")).toBe(false);
    expect([...request.headers.keys()].filter((name) => name.startsWith("x-amz-"))).toEqual([]);
    expect(request.headers.get("host")).toBe(`127.0.0.1:${port}`);
  }
  expect(received[1].headers.get("range")).toBe("bytes=0-2");
});

test("an answer past its operation's cap is never read to its end, and is worded with that cap", async () => {
  received.length = 0;
  const client = clientWith(4);
  let thrown: unknown;
  try {
    await client.getObjectTagging("sales", "oversized", CALL());
  } catch (error) {
    thrown = error;
  } finally {
    client.close();
  }
  expect(thrown).toBeInstanceOf(TransportError);
  expect(thrown).toMatchObject({ kind: "too-large" });
  const context = {
    region: "us-east-1",
    signs: true,
    clock: () => new Date(),
    secretForms: [],
    endpointText: `http://127.0.0.1:${port}`,
  };
  expect((toProviderError(thrown, "GetObjectTagging", context) as Error).message).toBe(
    'The server\'s answer to read the tags of object "oversized" passed 64 KiB, the most Studio reads for it, so it was dropped; narrow the prefix.',
  );
});

describe("a 3xx is refused unread, and its region header reaches the wording", () => {
  const context = () => ({
    region: "us-east-1",
    signs: true,
    clock: () => new Date(),
    secretForms: [],
    endpointText: `http://127.0.0.1:${port}`,
  });

  /** What GetBucketLocation on `bucket` throws; its deadline of 3 seconds fails a transport that reads the body. */
  async function refusalOf(bucket: string): Promise<unknown> {
    received.length = 0;
    const client = clientWith(4);
    let thrown: unknown;
    try {
      await client.getBucketLocation(bucket, { signal: AbortSignal.timeout(3_000), deadline: Date.now() + 3_000 });
    } catch (error) {
      thrown = error;
    } finally {
      client.close();
    }
    expect(received).toHaveLength(1);
    expect(thrown).toBeInstanceOf(TransportError);
    expect(thrown).toMatchObject({ kind: "redirect", redirect: { status: 301 } });
    return thrown;
  }

  test("a 301 naming the bucket's region is worded as the Region to set", async () => {
    const worded = toProviderError(await refusalOf("moved"), "GetBucketLocation", context());
    expect(worded).toBeInstanceOf(DatabaseConfigError);
    expect((worded as Error).message).toBe(
      "This bucket is in region eu-west-1, and this connection signs for us-east-1: set Region to eu-west-1.",
    );
  });

  test("a 301 naming no region is worded as a redirect Studio does not follow", async () => {
    const worded = toProviderError(await refusalOf("redirected"), "GetBucketLocation", context());
    expect(worded).toBeInstanceOf(ConnectionError);
    expect((worded as Error).message).toStartWith(
      'The endpoint answered read the location of bucket "redirected" with a redirect (HTTP 301), which Studio does not follow.',
    );
  });
});

// -- the same requests from a Node child ---------------------------------------------------------------------------

/**
 * What the child is handed: the modules it bundles, because Node loads neither the package's TypeScript nor this
 * file.
 */
interface WireDeps {
  readonly buildS3ConnectionOptions: typeof buildS3ConnectionOptions;
  readonly openS3Transport: typeof openS3Transport;
  readonly createS3Client: typeof createS3Client;
  readonly passThroughEgress: typeof passThroughEgress;
}

interface WirePlan {
  readonly port: number;
  readonly credentials: typeof CREDENTIALS;
}

/**
 * Sent by the child, in this order: the nine operations of the table above, the ranged GET, then the queued pair. Its
 * text is bundled into the child, so it reads nothing outside its two arguments.
 */
async function runWire(deps: WireDeps, plan: WirePlan): Promise<{ readonly runtime: string }> {
  const call = () => ({ signal: AbortSignal.timeout(10_000), deadline: Date.now() + 10_000 });
  const options = deps.buildS3ConnectionOptions({
    connection: {
      host: "127.0.0.1",
      port: plan.port,
      user: plan.credentials.accessKeyId,
      password: plan.credentials.secretAccessKey,
    },
    refuseWrites: false,
    executionReadOnly: false,
  });
  const clientWith = (maxSockets: number) =>
    deps.createS3Client(deps.openS3Transport({ ...options, maxSockets }, deps.passThroughEgress(), () => new Date()));
  const client = clientWith(4);
  await client.listBuckets(call());
  await client.headBucket("sales", call());
  await client.getBucketLocation("sales", call());
  await client.getBucketVersioning("sales", call());
  await client.listObjectsV2(
    { bucket: "sales", prefix: "sp/with space+plus/", delimiter: "/", maxKeys: 5, continuationToken: "a/b=c" },
    call(),
  );
  await client.listObjectVersions({ bucket: "sales", prefix: "ver/", maxKeys: 10 }, call());
  await client.headObject("sales", "keys/plus+sign.txt", call());
  await client.getObjectRange(
    { bucket: "sales", key: "sp/./dot ü.txt", range: { first: 0, last: 2 }, maxBytes: 10, truncateAt: 10 },
    call(),
  );
  await client.getObjectTagging("sales", "lit%2Fname.txt", call());
  await client.getObjectRange({ bucket: "sales", key: "a.csv", range: { first: 0, last: 2 }, maxBytes: 10 }, call());
  const queued = clientWith(1);
  await Promise.all([queued.listBuckets(call()), queued.getBucketLocation("sales", call())]);
  client.close();
  queued.close();
  return { runtime: `node ${process.version}` };
}

/** What the listener must receive from `runWire`, request by request, the same targets the Bun table pins. */
const NODE_EXPECTED = [
  { method: "GET", path: "/", query: s3Query([["max-buckets", "10000"]]) },
  { method: "HEAD", path: objectPath("sales"), query: "" },
  { method: "GET", path: objectPath("sales"), query: "location=" },
  { method: "GET", path: objectPath("sales"), query: "versioning=" },
  {
    method: "GET",
    path: objectPath("sales"),
    query: s3Query([
      ["list-type", "2"],
      ["prefix", "sp/with space+plus/"],
      ["delimiter", "/"],
      ["max-keys", "5"],
      ["encoding-type", "url"],
      ["continuation-token", "a/b=c"],
    ]),
  },
  {
    method: "GET",
    path: objectPath("sales"),
    query: s3Query([
      ["versions", ""],
      ["prefix", "ver/"],
      ["max-keys", "10"],
      ["encoding-type", "url"],
    ]),
  },
  { method: "HEAD", path: "/sales/keys/plus%2Bsign.txt", query: "" },
  { method: "GET", path: "/sales/sp/./dot%20%C3%BC.txt", query: "" },
  { method: "GET", path: "/sales/lit%252Fname.txt", query: "tagging=" },
  { method: "GET", path: "/sales/a.csv", query: "" },
  { method: "GET", path: "/", query: s3Query([["max-buckets", "10000"]]) },
  { method: "GET", path: objectPath("sales"), query: "location=" },
];

/** The index in NODE_EXPECTED of the queued pair's first request, which the listener holds. */
const QUEUED_FIRST = 10;

const PACKAGE = join(import.meta.dir, "../..");
const dir = mkdtempSync(join(tmpdir(), "s3-client-wire-"));
const at = (file: string) => join(dir, file);

beforeAll(async () => {
  writeFileSync(
    at("child.ts"),
    [
      'import { readFileSync } from "node:fs";',
      `import { createS3Client, openS3Transport } from ${JSON.stringify(join(PACKAGE, "src/client.ts"))};`,
      `import { buildS3ConnectionOptions } from ${JSON.stringify(join(PACKAGE, "src/connection-options.ts"))};`,
      `import { passThroughEgress } from ${JSON.stringify(join(PACKAGE, "tests/helpers/egress.ts"))};`,
      `const runWire = ${runWire.toString()};`,
      'const plan = JSON.parse(readFileSync(process.argv[2], "utf8"));',
      "const report = await runWire({ buildS3ConnectionOptions, openS3Transport, createS3Client, passThroughEgress }, plan);",
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "process.exit(0);",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({ entrypoints: [at("child.ts")], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
}, 60_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The runtime string a child of `binary` must report: what the Node binary prints. */
function expectedRuntime(binary: string): string {
  const printed = Bun.spawnSync([binary, "--version"], { stdout: "pipe", stderr: "pipe" });
  if (printed.exitCode !== 0) throw new Error(`${binary} --version ${howItFailed(printed)}`);
  return `node ${printed.stdout.toString().trim()}`;
}

/** The Node binaries NODE_TRANSPORT_NODES lists, or the node on PATH; an empty list or no node fails by name. */
function nodeBinaries(): string[] {
  const listed = process.env.NODE_TRANSPORT_NODES;
  if (listed !== undefined) {
    const binaries = listed.split(delimiter).filter((entry) => entry !== "");
    if (binaries.length === 0) throw new Error("NODE_TRANSPORT_NODES is set and lists no Node binary");
    return binaries;
  }
  const onPath = Bun.which("node");
  if (onPath === null) {
    throw new Error(
      "No node on PATH: this file runs the client under Node, the production runtime; install Node 24 or later",
    );
  }
  return [onPath];
}

for (const binary of nodeBinaries()) {
  describe(`the same requests from a Node child, ${binary}`, () => {
    let sent: Received[] = [];
    let runtime = "";

    beforeAll(async () => {
      const from = received.length;
      holdAt = from + QUEUED_FIRST;
      holdFirstMs = 1_500;
      try {
        writeFileSync(at("plan.json"), JSON.stringify({ port, credentials: CREDENTIALS } satisfies WirePlan));
        const child = Bun.spawn([binary, "--max-old-space-size=256", at("child.js"), at("plan.json")], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
          timeout: 60_000,
        });
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        if (exitCode !== 0) throw new Error(`The child ${binary} ${howItFailed(child)}: ${stderr}`);
        const line = stdout.trim().split("\n").at(-1);
        if (line === undefined || line === "") throw new Error(`The child ${binary} printed nothing: ${stderr}`);
        runtime = (JSON.parse(line) as { runtime: string }).runtime;
      } finally {
        holdAt = 0;
        holdFirstMs = 0;
      }
      sent = received.slice(from);
      console.log(`s3 client wire: ${binary} ran as ${runtime}`);
    }, 120_000);

    test("the child ran on the runtime it was asked for", () => {
      expect(runtime).toBe(expectedRuntime(binary));
    });

    test("every request arrived as on Bun, and every signature verifies", () => {
      expect(sent.map(({ method, path, query }) => ({ method, path, query }))).toEqual(NODE_EXPECTED);
      for (const request of sent) verify(request);
    });

    test("the ranged GET signed its range", () => {
      expect(sent[QUEUED_FIRST - 1].headers.get("range")).toBe("bytes=0-2");
      expect(sent[QUEUED_FIRST - 1].headers.get("authorization")).toContain("SignedHeaders=host;range;");
    });

    test("x-amz-date is read when a queued request leaves the queue", () => {
      expect(headerOf(sent[QUEUED_FIRST + 1], "x-amz-date") > headerOf(sent[QUEUED_FIRST], "x-amz-date")).toBe(true);
    });
  });
}

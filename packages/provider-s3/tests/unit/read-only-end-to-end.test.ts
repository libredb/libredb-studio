/**
 * Read-only, whatever the policy says. Through the served record as Studio's host builds it, with no seam, so every
 * request goes through the session's real byte transport and the call's egress service: with the connection's
 * read-only mode off and on, every surface and every console read reaches the server with GET or HEAD only, and every
 * console write is refused with the parser's sentence before any request. On a session an agent profile opened, every
 * agent read reaches it with GET or HEAD only, and the console, the Keys panel and every object source are refused
 * before any request (on the read-only profile Studio's host refuses an execute that is not read-only before the
 * record). The recorder is a loopback listener answering as an S3 server. The one panel the manifest offers, the
 * overview, sends only the probe's GET and is refused on an agent's session, held by provider.test.ts and
 * agent-provider.test.ts.
 */
// oxlint-disable no-await-in-loop -- one command or surface at a time, so every request counted is that one's.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import { parseS3Command } from "../../src/console/commands";
import { QueryError } from "../../src/kinds";
import { bucketsXml, errorXml, objectsXml } from "../helpers/fake-transport";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  EDITOR,
  READ_ONLY_CONNECTION,
  rejection,
  servedProvider,
} from "../helpers/served";

const CSV = "id,name\n1,alpha\n2,beta\n";
const methods: string[] = [];
let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    methods.push(request.method ?? "");
    const url = new URL(request.url ?? "/", "http://listener");
    const query = url.search.slice(1);
    const xml = (body: string, status = 200) => {
      response.writeHead(status, { "content-type": "application/xml", "content-length": Buffer.byteLength(body) });
      response.end(body);
    };
    if (url.pathname === "/") return xml(bucketsXml(["sales"]));
    if (url.pathname === "/sales") {
      if (request.method === "HEAD") {
        response.writeHead(200);
        return response.end();
      }
      if (query.includes("list-type=2"))
        // A folder only on a level listing, as a server answers one: a whole-bucket listing sends no delimiter.
        return xml(
          objectsXml({
            keys: [{ key: "a.csv", size: CSV.length }],
            ...(query.includes("delimiter=") ? { prefixes: ["dir/"] } : {}),
          }),
        );
      if (query === "location=") return xml("<LocationConstraint/>");
      if (query === "versioning=") return xml("<VersioningConfiguration/>");
      if (query.includes("versions="))
        return xml("<ListVersionsResult><IsTruncated>false</IsTruncated></ListVersionsResult>");
    }
    if (url.pathname === "/sales/a.csv") {
      if (query === "tagging=")
        return xml("<Tagging><TagSet><Tag><Key>env</Key><Value>probe</Value></Tag></TagSet></Tagging>");
      const headers = { "content-type": "text/csv", etag: '"e1"', "x-amz-tagging-count": "1" };
      if (request.method === "HEAD") {
        response.writeHead(200, { ...headers, "content-length": CSV.length });
        return response.end();
      }
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
      if (range === null) {
        response.writeHead(200, { ...headers, "content-length": CSV.length });
        return response.end(CSV);
      }
      const start = range[1] === "" ? CSV.length - Number(range[2]) : Number(range[1]);
      const end = range[1] === "" || range[2] === "" ? CSV.length - 1 : Math.min(Number(range[2]), CSV.length - 1);
      response.writeHead(206, {
        ...headers,
        "content-range": `bytes ${start}-${end}/${CSV.length}`,
        "content-length": end - start + 1,
      });
      return response.end(CSV.slice(start, end + 1));
    }
    xml(errorXml("NoSuchKey", "The specified key does not exist."), 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
});

afterAll(() => {
  server.close();
});

/** Every console read the command table admits, plus Studio's own preview. */
const READS = [
  "aws s3api list-buckets",
  "aws s3 ls",
  "aws s3 ls s3://sales/",
  "aws s3api list-objects-v2 --bucket sales",
  "aws s3api head-bucket --bucket sales",
  "aws s3api head-object --bucket sales --key a.csv",
  "aws s3api get-object-tagging --bucket sales --key a.csv",
  "aws s3api get-bucket-location --bucket sales",
  "aws s3api get-bucket-versioning --bucket sales",
  "aws s3api list-object-versions --bucket sales",
  "preview s3://sales/a.csv",
];

/** Write-shaped commands of both services: every one is refused before any request. */
const WRITES = [
  "aws s3 cp ./a.csv s3://sales/a.csv",
  "aws s3 rm s3://sales/a.csv",
  "aws s3 mb s3://new-bucket",
  "aws s3api put-object --bucket sales --key a.csv",
  "aws s3api delete-object --bucket sales --key a.csv",
  "aws s3api create-bucket --bucket new-bucket",
  "aws s3api put-bucket-versioning --bucket sales --versioning-configuration Status=Enabled",
];

/** A connection to the listener under `policy`, with the session's real transport. */
function connection(policy: OpenPolicy) {
  return servedProvider({ policy, connection: { host: "127.0.0.1", port } });
}

describe.each([
  ["the read-only flag off", EDITOR, false],
  ["the connection's read-only flag on", READ_ONLY_CONNECTION, true],
] as const)("with %s", (_name, policy, readOnly) => {
  test("every surface and every console read sends GET or HEAD only; every write is refused before any request", async () => {
    methods.length = 0;
    const provider = connection(policy);
    await provider.connect();
    /** Runs one surface call alone and proves it reached the server. */
    const sends = async (call: () => Promise<unknown>): Promise<void> => {
      const sent = methods.length;
      await call();
      expect(methods.length).toBeGreaterThan(sent);
    };
    // The listing runs before the count: a listing after a count takes the count's bucket list and sends nothing.
    await sends(() => provider.listObjects([], "bucket"));
    await sends(() => provider.countObjects([]));
    await sends(() => provider.scanKeysPage({ cursor: "0", count: 10, level: true }));
    await sends(() => provider.scanKeysPage({ cursor: "0", count: 10, pattern: "sales/", level: true }));
    await sends(() => provider.readObjectSource(["sales"], "bucket"));
    await sends(() => provider.readObjectSource(["sales/a.csv"], "object"));
    await sends(() => provider.getHealth());
    for (const text of READS) {
      await sends(async () => {
        const result = await provider.query(text);
        expect(Array.isArray(result.rows)).toBe(true);
      });
    }
    const context = { endpoint: `http://127.0.0.1:${port}`, region: "us-east-1", readOnly };
    for (const text of WRITES) {
      const parsed = parseS3Command(text, context);
      expect(parsed.ok).toBe(false);
      const sent = methods.length;
      const error = await rejection(provider.query(text));
      expect(error).toBeInstanceOf(QueryError);
      expect((error as Error).message).toBe(parsed.ok ? "" : parsed.refusal.message);
      expect(methods.length).toBe(sent);
    }
    await provider.disconnect();
    expect(methods.length).toBeGreaterThan(0);
    expect(new Set(methods)).toEqual(new Set(["GET", "HEAD"]));
  });
});

describe.each([
  ["the agent read-only profile", AGENT_STATEMENTS],
  ["the agent operations profile", AGENT_METADATA],
] as const)("on a handle opened under %s", (name, policy) => {
  test("every agent read and surface sends GET or HEAD only, and the editor's reads and writes send nothing", async () => {
    methods.length = 0;
    const provider = connection(policy);
    await provider.connect();
    await provider.listObjects([], "bucket");
    await provider.countObjects([]);
    await provider.getHealth();
    if (name === "the agent read-only profile") {
      const budget = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 1_000_000 };
      for (const text of [
        "aws s3api list-buckets",
        "aws s3api head-bucket --bucket sales",
        "aws s3api head-object --bucket sales --key a.csv",
        "aws s3api get-bucket-location --bucket sales",
        "aws s3api get-bucket-versioning --bucket sales",
        "aws s3 ls s3://sales --recursive --summarize",
      ]) {
        const result = await provider.queryReadOnly(text, budget);
        expect(JSON.stringify(result)).not.toContain("a.csv");
      }
    }
    const sent = methods.length;
    for (const text of [...READS, ...WRITES]) await rejection(provider.query(text));
    const surfaces: (() => Promise<unknown>)[] = [
      () => provider.scanKeysPage({ cursor: "0", count: 10, level: true }),
      () => provider.readObjectSource(["sales/a.csv"], "object"),
      () => provider.readObjectSource(["sales"], "bucket"),
    ];
    for (const work of surfaces) {
      const error = await rejection(work());
      expect(error).toBeInstanceOf(QueryError);
    }
    expect(methods.length).toBe(sent);
    await provider.disconnect();
    expect(methods.length).toBeGreaterThan(0);
    expect(methods.filter((method) => method !== "GET" && method !== "HEAD")).toEqual([]);
  });
});

/**
 * The requests of `@libredb/provider-sdk/net`, text and bytes, on the runtimes production runs: in a Bun child, and in
 * one Node child per binary that NODE_TRANSPORT_NODES lists, split on the path delimiter, or else the `node` on PATH,
 * each once with NODE_USE_ENV_PROXY=1 and once without it, so CI's image Node runs the same cases.
 *
 * Every child starts with HTTP_PROXY, HTTPS_PROXY, ALL_PROXY and their lower-case forms naming a recording listener.
 * After its cases each child sends one control request through the global agent: where the runtime's global agent
 * reads the variables (Bun, and Node with NODE_USE_ENV_PROXY=1), the listener must see exactly that request, which
 * proves the variables were live. No request the transport made may reach the listener in any child.
 *
 * Each child runs one bundle that Bun.build({ target: "node" }) makes of the SDK's net source around the text of
 * `runCases`, since Node loads neither TypeScript nor a bun:test file. A child is bounded by a timeout on its spawn,
 * and a Node child by `--max-old-space-size`, so a regression that hangs or grows fails within seconds. Every listener
 * binds 127.0.0.1 and the certificates name other hosts only, which holds alike on Linux, macOS and Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type * as dns from "node:dns";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type * as http from "node:http";
import type { LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { createByteTransport, createTextTransport, endpointUrl, httpOrigin } from "@libredb/provider-sdk/net";
import {
  closeAll,
  httpListener,
  httpsListener,
  jsonAnswer,
  type Listener,
  type ProxyListener,
  proxyListener,
  type RawListener,
  rawListener,
} from "../helpers/net-fixtures";
import { ADDRESS_IDENTITY, makeNetTlsMaterial, NAME_IDENTITY } from "../helpers/tls-material";

interface Deps {
  readonly createByteTransport: typeof createByteTransport;
  readonly createTextTransport: typeof createTextTransport;
  readonly httpOrigin: typeof httpOrigin;
  readonly endpointUrl: typeof endpointUrl;
  readonly http: typeof http;
  readonly dns: typeof dns;
}

interface Plan {
  readonly plain: number;
  readonly text: number;
  readonly bytes: number;
  readonly switching: number;
  readonly byName: number;
  readonly byAddress: number;
  readonly ca: string;
  readonly otherCa: string;
  readonly nameIdentity: string;
  readonly addressIdentity: string;
}

interface Outcome {
  readonly ok: boolean;
  readonly status?: number;
  readonly kind?: string;
  readonly message?: string;
}

interface Report {
  readonly runtime: string;
  readonly plain: readonly Outcome[];
  readonly plainLookups: number;
  readonly refusalSameObject: readonly boolean[];
  readonly resolverFailure: Outcome & { readonly syscall?: string; readonly sameObject: boolean };
  readonly tls: Readonly<Record<string, Outcome>>;
  readonly textPost: Outcome & { readonly headers?: Readonly<Record<string, string | null>> };
  readonly bytes: ByteReport;
  readonly globalAgentCalls: { readonly duringCases: number; readonly withControl: number };
  readonly control: number;
}

/** What the byte transport's cases saw: an answer's status, bytes, cut and headers, or a failure's kind. */
interface ByteOutcome {
  readonly ok: boolean;
  readonly status?: number;
  readonly bytes?: string;
  readonly truncated?: boolean;
  readonly headers?: readonly (readonly [string, string])[];
  readonly kind?: string;
  readonly redirectStatus?: number;
}

interface ByteReport {
  readonly outcomes: Readonly<Record<string, ByteOutcome>>;
  readonly refusalSameObject: boolean;
  readonly signedHosts: readonly string[];
}

/** The cases, run from their text in the child: it names nothing outside itself but `deps`. */
async function runCases(deps: Deps, plan: Plan): Promise<Report> {
  const { createByteTransport, createTextTransport, httpOrigin, endpointUrl, http, dns } = deps;
  const failures = {
    refusal: (message: string) => Object.assign(new Error(message), { kind: "refusal" }),
    failure: (kind: string, message: string) => Object.assign(new Error(message), { kind }),
    unreachable: (endpoint: string) => Object.assign(new Error(`unreachable ${endpoint}`), { kind: "unreachable" }),
  };
  const refusal = failures.refusal;
  const runtime =
    typeof (globalThis as { Bun?: { version: string } }).Bun === "undefined"
      ? `node ${process.version}`
      : `bun ${(globalThis as unknown as { Bun: { version: string } }).Bun.version}`;
  const agent = http.globalAgent as http.Agent & { addRequest(...args: unknown[]): void };
  const original = agent.addRequest;
  let globalCalls = 0;
  agent.addRequest = function (...args: unknown[]) {
    globalCalls += 1;
    return original.apply(this, args);
  };
  const lookups: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the lookup is handed to node:net, whose overloads a case cannot name.
  const loopback: any = (hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    lookups.push(hostname);
    if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  };
  const outcome = async (pending: Promise<{ status: number }>): Promise<Outcome> => {
    try {
      return { ok: true, status: (await pending).status };
    } catch (error) {
      return { ok: false, kind: (error as { kind?: string }).kind, message: (error as Error).message };
    }
  };
  const get = (url: string) => ({
    method: "GET" as const,
    url,
    signal: AbortSignal.timeout(10_000),
    maxResponseBytes: 65_536,
  });

  const plainOrigin = httpOrigin("http", "db.test", plan.plain, refusal);
  const plainTransport = createTextTransport({
    origin: plainOrigin,
    tls: null,
    maxSockets: 2,
    headers: {},
    lookup: () => loopback,
    failures,
  });
  const plain = [
    await outcome(plainTransport.request(get(endpointUrl(plainOrigin, "/first", refusal)))),
    await outcome(plainTransport.request(get(endpointUrl(plainOrigin, "/second", refusal)))),
  ];
  plainTransport.close();
  const plainLookups = lookups.length;

  const refused = new Error("the egress service refused this destination");
  const refusingTransport = createTextTransport({
    origin: plainOrigin,
    tls: null,
    maxSockets: 2,
    headers: {},
    lookup: () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above.
      ((_hostname: string, _options: unknown, callback: (error: Error) => void) => callback(refused)) as any,
    failures,
  });
  const refusalSameObject: boolean[] = [];
  for (const pathname of ["/refused-1", "/refused-2"]) {
    try {
      await refusingTransport.request(get(endpointUrl(plainOrigin, pathname, refusal)));
      refusalSameObject.push(false);
    } catch (error) {
      refusalSameObject.push(error === refused);
    }
  }
  refusingTransport.close();

  // A guarded transport whose guard asks the runtime's own resolver for a name that never resolves (RFC 2606): the
  // resolver's error is told apart by its syscall, so it is a network failure of the caller's factory, not the request's
  // error by reference. The guard refuses any answer, so a resolver that answered anyway would show as a refusal.
  let resolverError: unknown;
  const guardRefusal = new Error("the guard refused this destination");
  const invalidOrigin = httpOrigin("http", "no-such-host.invalid", plan.plain, refusal);
  const guardedTransport = createTextTransport({
    origin: invalidOrigin,
    tls: null,
    maxSockets: 1,
    headers: {},
    lookup: () =>
      ((hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) =>
        dns.lookup(hostname, options, (error) => {
          resolverError = error;
          callback(error ?? guardRefusal);
        })) as unknown as LookupFunction,
    failures,
  });
  let resolverFailure: Report["resolverFailure"];
  try {
    const answer = await guardedTransport.request(get(endpointUrl(invalidOrigin, "/invalid", refusal)));
    resolverFailure = { ok: true, status: answer.status, sameObject: false };
  } catch (error) {
    resolverFailure = {
      ok: false,
      kind: (error as { kind?: string }).kind,
      message: (error as Error).message,
      syscall: (resolverError as { syscall?: string } | null | undefined)?.syscall,
      sameObject: error === resolverError,
    };
  }
  guardedTransport.close();

  const tlsCase = async (port: number, ca: string, identity: string, pathname: string): Promise<Outcome> => {
    // The local forward of a tunnel: the address dialled is 127.0.0.1, which neither certificate names.
    const origin = httpOrigin("https", "127.0.0.1", port, refusal);
    const transport = createTextTransport({
      origin,
      tls: { rejectUnauthorized: true, ca: Buffer.from(ca), identity },
      maxSockets: 1,
      headers: {},
      lookup: () => loopback,
      failures,
    });
    const result = await outcome(transport.request(get(endpointUrl(origin, pathname, refusal))));
    transport.close();
    return result;
  };
  const tls = {
    "a trusted certificate for the stated name": await tlsCase(plan.byName, plan.ca, plan.nameIdentity, "/name"),
    "a certificate the trust does not hold": await tlsCase(plan.byName, plan.otherCa, plan.nameIdentity, "/untrusted"),
    "a certificate for another name": await tlsCase(plan.byName, plan.ca, "other.test", "/other-name"),
    "a trusted certificate for the stated address": await tlsCase(
      plan.byAddress,
      plan.ca,
      plan.addressIdentity,
      "/address",
    ),
  };

  // A text body under its stated content type, answered with a named header repeated in two spellings.
  const textOrigin = httpOrigin("http", "db.test", plan.text, refusal);
  const textTransport = createTextTransport({
    origin: textOrigin,
    tls: null,
    maxSockets: 1,
    headers: {},
    lookup: () => loopback,
    failures,
    responseHeaderNames: ["x-clickhouse-summary", "x-absent"],
  });
  let textPost: Report["textPost"];
  try {
    const answer = await textTransport.request({
      method: "POST",
      url: endpointUrl(textOrigin, "/text", refusal),
      textBody: { contentType: "text/plain; charset=utf-8", text: "SELECT '\u00e7a\u011f'" },
      signal: AbortSignal.timeout(10_000),
      maxResponseBytes: 65_536,
    });
    textPost = { ok: true, status: answer.status, headers: answer.headers };
  } catch (error) {
    textPost = { ok: false, kind: (error as { kind?: string }).kind, message: (error as Error).message };
  }
  textTransport.close();

  // The byte transport: HEAD, a ranged GET, the cap, a cut, a redirect, a 101, a lookup's refusal and the signer's Host.
  const byteOutcome = async (
    pending: Promise<{
      status: number;
      bytes: Buffer;
      truncated: boolean;
      headers: readonly (readonly [string, string])[];
    }>,
  ): Promise<ByteOutcome> => {
    try {
      const answer = await pending;
      return {
        ok: true,
        status: answer.status,
        bytes: answer.bytes.toString("latin1"),
        truncated: answer.truncated,
        headers: answer.headers,
      };
    } catch (error) {
      const detail = (error as { detail?: { redirect?: { status: number } } }).detail;
      return {
        ok: false,
        kind: (error as { kind?: string }).kind,
        ...(detail?.redirect === undefined ? {} : { redirectStatus: detail.redirect.status }),
      };
    }
  };
  const byteFailures = {
    ...failures,
    failure: (kind: string, message: string, detail?: unknown) => Object.assign(new Error(message), { kind, detail }),
  };
  const signedHosts: string[] = [];
  const bytesOrigin = httpOrigin("http", "db.test", plan.bytes, refusal);
  const byteTransport = createByteTransport({
    origin: bytesOrigin,
    tls: null,
    maxSockets: 1,
    headers: {},
    requestHeaderNames: ["range"],
    responseHeaders: { names: ["content-range"] },
    signer: {
      headerNames: ["authorization"],
      sign: (input) => {
        signedHosts.push(input.host);
        return { authorization: "signed" };
      },
    },
    lookup: () => loopback,
    failures: byteFailures,
  });
  const byteGet = (path: string, more: Record<string, unknown> = {}) => ({
    method: "GET" as const,
    target: { path, query: "" },
    signal: AbortSignal.timeout(10_000),
    maxResponseBytes: 8,
    ...more,
  });
  const outcomes: Record<string, ByteOutcome> = {
    head: await byteOutcome(byteTransport.request({ ...byteGet("/head"), method: "HEAD" })),
    range: await byteOutcome(byteTransport.request(byteGet("/range", { headers: { range: "bytes=2-5" } }))),
    big: await byteOutcome(byteTransport.request(byteGet("/big"))),
    cut: await byteOutcome(byteTransport.request(byteGet("/cut", { truncateAt: 4 }))),
    moved: await byteOutcome(byteTransport.request(byteGet("/moved"))),
  };
  byteTransport.close();
  const switchingTransport = createByteTransport({
    origin: httpOrigin("http", "db.test", plan.switching, refusal),
    tls: null,
    maxSockets: 1,
    headers: {},
    lookup: () => loopback,
    failures: byteFailures,
  });
  outcomes.switched = await byteOutcome(switchingTransport.request(byteGet("/switch")));
  switchingTransport.close();
  const refusingBytes = createByteTransport({
    origin: bytesOrigin,
    tls: null,
    maxSockets: 1,
    headers: {},
    lookup: () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above.
      ((_hostname: string, _options: unknown, callback: (error: Error) => void) => callback(refused)) as any,
    failures: byteFailures,
  });
  let byteRefusalSameObject = false;
  try {
    await refusingBytes.request(byteGet("/refused"));
  } catch (error) {
    byteRefusalSameObject = error === refused;
  }
  refusingBytes.close();
  const bytes = { outcomes, refusalSameObject: byteRefusalSameObject, signedHosts };

  const duringCases = globalCalls;
  const control = await new Promise<number>((resolve) => {
    http
      .get({ hostname: "127.0.0.1", port: plan.plain, path: "/control" }, (answer) => {
        answer.resume();
        answer.on("end", () => resolve(answer.statusCode ?? 0));
      })
      .on("error", () => resolve(-1));
  });
  agent.addRequest = original;
  return {
    runtime,
    plain,
    plainLookups,
    refusalSameObject,
    resolverFailure,
    tls,
    textPost,
    bytes,
    globalAgentCalls: { duringCases, withControl: globalCalls },
    control,
  };
}

const NET_SOURCE = join(import.meta.dir, "../../src/net/index.ts");
const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY"];
const CHILD_TIMEOUT_MS = 60_000;
const NODE_HEAP_MIB = 256;

const dir = mkdtempSync(join(tmpdir(), "provider-sdk-net-runtimes-"));
const at = (file: string) => join(dir, file);
let proxy: ProxyListener;
let plain: Listener;
let text: RawListener;
let bytes: Listener;
let switching: RawListener;
let byName: Listener;
let byAddress: Listener;

beforeAll(async () => {
  const material = makeNetTlsMaterial();
  proxy = await proxyListener();
  plain = await httpListener(jsonAnswer(200, "{}"));
  text = await rawListener(() => ({
    bytes: Buffer.from(
      "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n" +
        'X-ClickHouse-Summary: {"read_rows":"1"}\r\nx-clickhouse-summary: {"written_rows":"2"}\r\n\r\nok',
    ),
    end: true,
  }));
  bytes = await httpListener((request, response) => {
    if (request.url === "/moved") {
      response.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
      response.end();
    } else if (request.url === "/range") {
      response.writeHead(206, { "content-range": `${request.headers.range ?? "none"}/10`, "content-length": "4" });
      response.end("cdef");
    } else if (request.url === "/head") {
      response.writeHead(200, { "content-length": "1000" });
      response.end();
    } else {
      response.writeHead(200, { "content-length": "10" });
      response.end("0123456789");
    }
  });
  switching = await rawListener(() => ({
    bytes: Buffer.from("HTTP/1.1 101 Switching Protocols\r\n\r\n"),
    end: false,
  }));
  byName = await httpsListener(material.byName, jsonAnswer(200, "{}"));
  byAddress = await httpsListener(material.byAddress, jsonAnswer(200, "{}"));
  const plan: Plan = {
    plain: plain.port,
    text: text.port,
    bytes: bytes.port,
    switching: switching.port,
    byName: byName.port,
    byAddress: byAddress.port,
    ca: material.ca,
    otherCa: material.otherCa,
    nameIdentity: NAME_IDENTITY,
    addressIdentity: ADDRESS_IDENTITY,
  };
  writeFileSync(at("plan.json"), JSON.stringify(plan));
  writeFileSync(
    at("child.ts"),
    [
      'import dns from "node:dns";',
      'import http from "node:http";',
      'import { readFileSync } from "node:fs";',
      `import { createByteTransport, createTextTransport, endpointUrl, httpOrigin } from ${JSON.stringify(NET_SOURCE)};`,
      `const runCases = ${runCases.toString()};`,
      'const plan = JSON.parse(readFileSync(process.argv[2], "utf8"));',
      "const report = await runCases({ createByteTransport, createTextTransport, endpointUrl, httpOrigin, http, dns }, plan);",
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "process.exit(0);",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({ entrypoints: [at("child.ts")], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
}, 60_000);

afterAll(async () => {
  await closeAll();
  rmSync(dir, { recursive: true, force: true });
});

/** The parent's environment without any proxy variable, then every proxy variable in both cases naming the listener. */
function childEnvironment(useEnvProxy: boolean): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !PROXY_VARIABLES.includes(name.toUpperCase())) environment[name] = value;
  }
  const address = `http://127.0.0.1:${proxy.port}`;
  return {
    ...environment,
    HTTP_PROXY: address,
    HTTPS_PROXY: address,
    ALL_PROXY: address,
    http_proxy: address,
    https_proxy: address,
    all_proxy: address,
    ...(useEnvProxy ? { NODE_USE_ENV_PROXY: "1" } : {}),
  };
}

interface ChildRun {
  readonly report: Report;
  /** Where this child's entries start in the proxy's and each listener's records. */
  readonly from: {
    readonly proxy: number;
    readonly plain: number;
    readonly text: number;
    readonly bytes: number;
    readonly byName: number;
    readonly byAddress: number;
  };
}

async function runChild(binary: string, useEnvProxy: boolean): Promise<ChildRun> {
  const from = {
    proxy: proxy.requests.length,
    plain: plain.seen.length,
    text: text.requests.length,
    bytes: bytes.seen.length,
    byName: byName.seen.length,
    byAddress: byAddress.seen.length,
  };
  const args =
    binary === process.execPath
      ? [binary, at("child.js"), at("plan.json")]
      : [binary, `--max-old-space-size=${NODE_HEAP_MIB}`, at("child.js"), at("plan.json")];
  const child = Bun.spawn(args, {
    cwd: dir,
    env: childEnvironment(useEnvProxy),
    stdout: "pipe",
    stderr: "pipe",
    timeout: CHILD_TIMEOUT_MS,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0 || child.signalCode !== null) {
    throw new Error(`The child ${binary} exited ${exitCode} (signal ${child.signalCode}): ${stderr}`);
  }
  const line = stdout.trim().split("\n").at(-1);
  if (line === undefined || line === "") throw new Error(`The child ${binary} printed nothing: ${stderr}`);
  return { report: JSON.parse(line) as Report, from };
}

/** The runtime string a child of `binary` must report: Bun's own version, or what the Node binary prints. */
function expectedRuntime(binary: string): string {
  if (binary === process.execPath) return `bun ${Bun.version}`;
  const printed = Bun.spawnSync([binary, "--version"], { stdout: "pipe", stderr: "pipe" });
  if (printed.exitCode !== 0) throw new Error(`${binary} --version exited ${printed.exitCode}`);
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
  if (onPath === null)
    throw new Error("No node on PATH: this file runs its cases under Node; install Node 24 or later");
  return [onPath];
}

/** Each child: its label, its binary, and whether its environment sets NODE_USE_ENV_PROXY=1. */
const RUNTIMES: ReadonlyArray<readonly [string, string, boolean]> = [
  ["a Bun child", process.execPath, true],
  ...nodeBinaries().flatMap((binary) => [
    [`a Node child with NODE_USE_ENV_PROXY=1, ${binary}`, binary, true] as const,
    [`a Node child without NODE_USE_ENV_PROXY, ${binary}`, binary, false] as const,
  ]),
];

const OK = { ok: true, status: 200 };
const TLS_FAILURE = /^The TLS connection failed \([A-Z][A-Z0-9_]*\)$/;
const NETWORK_FAILURE = /^The request failed before a complete response arrived \([A-Z][A-Z0-9_]*\)$/;

for (const [label, binary, useEnvProxy] of RUNTIMES) {
  describe(`in ${label}`, () => {
    let run: ChildRun | undefined;
    beforeAll(async () => {
      run = await runChild(binary, useEnvProxy);
    }, CHILD_TIMEOUT_MS + 10_000);

    test("the child ran on the runtime it was asked for", () => {
      expect(run?.report.runtime).toBe(expectedRuntime(binary));
    });

    test("no proxy variable carries a request, in either case, on Bun, on Node and on Node with NODE_USE_ENV_PROXY=1", () => {
      // The global agent reads the variables on Bun and on Node with NODE_USE_ENV_PROXY=1, so there the control must
      // reach the proxy, which proves the variables were live. Where the control goes on Node without the variable is
      // the runtime's own choice and is not asserted; the transport's requests reach their target directly everywhere.
      const live = binary === process.execPath || useEnvProxy;
      const control = `GET http://127.0.0.1:${plain.port}/control HTTP/1.1`;
      const proxied = proxy.requests.slice(run?.from.proxy);
      expect(proxied.filter((line) => line !== control)).toEqual([]);
      if (live) expect(proxied).toEqual([control]);
      expect(run?.report.globalAgentCalls).toEqual({ duringCases: 0, withControl: 1 });
      const reached = plain.seen.slice(run?.from.plain).map(({ url }) => url);
      expect(reached.filter((url) => url !== "/control")).toEqual(["/first", "/second"]);
    });

    test("on each runtime a refusal the lookup calls back with is the request's error by reference, and two requests cost one lookup", () => {
      expect(run?.report.plain).toEqual([OK, OK]);
      expect(run?.report.plainLookups).toBe(1);
      expect(run?.report.refusalSameObject).toEqual([true, true]);
    });

    test("on each runtime the resolver's own failure of a name that never resolves carries syscall getaddrinfo, and is a network failure, not the request's error by reference", () => {
      const failure = run?.report.resolverFailure;
      expect({
        ok: failure?.ok,
        kind: failure?.kind,
        syscall: failure?.syscall,
        sameObject: failure?.sameObject,
      }).toEqual({ ok: false, kind: "network", syscall: "getaddrinfo", sameObject: false });
      expect(failure?.message).toMatch(NETWORK_FAILURE);
    });

    test("on each runtime a text body is sent with its byte length and a named response header, repeated, is answered joined", () => {
      const sent = "SELECT '\u00e7a\u011f'";
      expect(run?.report.textPost).toEqual({
        ok: true,
        status: 200,
        headers: { "x-clickhouse-summary": '{"read_rows":"1"}, {"written_rows":"2"}', "x-absent": null },
      });
      const requests = text.requests.slice(run?.from.text);
      expect(requests.length).toBe(1);
      const lines = requests[0]?.lines.map((line) => line.toLowerCase()) ?? [];
      expect(lines[0]).toBe("post /text http/1.1");
      expect(lines).toContain("content-type: text/plain; charset=utf-8");
      expect(lines).toContain(`content-length: ${Buffer.byteLength(sent, "utf8")}`);
      expect(requests[0]?.body.toString("utf8")).toBe(sent);
    });

    test("the byte transport's cases hold in each runtime: HEAD, a ranged GET, the cap, a cut, a redirect, a 101, a lookup's refusal and the signer's Host", () => {
      const report = run?.report.bytes;
      expect(report?.outcomes).toEqual({
        head: { ok: true, status: 200, bytes: "", truncated: false, headers: [] },
        range: { ok: true, status: 206, bytes: "cdef", truncated: false, headers: [["content-range", "bytes=2-5/10"]] },
        big: { ok: false, kind: "too-large" },
        cut: { ok: true, status: 200, bytes: "0123", truncated: true, headers: [] },
        moved: { ok: false, kind: "redirect", redirectStatus: 302 },
        switched: { ok: false, kind: "network" },
      });
      expect(report?.refusalSameObject).toBe(true);
      // Signed once per request that was sent, each with the Host the listener read.
      const seen = bytes.seen.slice(run?.from.bytes);
      expect(seen.map(({ url }) => url)).toEqual(["/head", "/range", "/big", "/cut", "/moved"]);
      expect(report?.signedHosts).toEqual(seen.map(({ headers }) => headers.host ?? ""));
      expect(seen.every(({ headers }) => headers.authorization === "signed")).toBe(true);
    });

    test("on each runtime a stated verification refuses an untrusted certificate and checks the stated identity, not the address dialled", () => {
      const tls = run?.report.tls ?? {};
      expect(tls["a trusted certificate for the stated name"]).toEqual(OK);
      expect(tls["a trusted certificate for the stated address"]).toEqual(OK);
      for (const name of ["a certificate the trust does not hold", "a certificate for another name"]) {
        expect({ name, ok: tls[name]?.ok, kind: tls[name]?.kind }).toEqual({ name, ok: false, kind: "tls" });
        expect(tls[name]?.message).toMatch(TLS_FAILURE);
      }
      const servername = (listener: Listener, from: number | undefined, url: string) =>
        listener.seen.slice(from).find((entry) => entry.url === url)?.servername;
      expect(servername(byName, run?.from.byName, "/name")).toBe(NAME_IDENTITY);
      expect(servername(byAddress, run?.from.byAddress, "/address")).toBe(false);
    });
  });
}

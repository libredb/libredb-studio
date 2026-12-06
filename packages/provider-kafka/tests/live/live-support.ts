/**
 * What the package's live checks share: their environment, their outcome lines, Studio's HTTP and MCP surface as a
 * black box, the broker's own tools and a counting TCP forwarder.
 *
 * A live check drives a built Studio that serves this package, over HTTP and MCP, against a real broker, so it imports
 * nothing of Studio, of the repository's tests or of its `docker/` directory: only Node built-ins, the package's own
 * manifest and this directory's modules. What it knows of Studio's answers is written here, each next to the Studio
 * symbol that builds it, read in Studio's source when the check was written:
 * - sign-in: `POST /api/auth/login` with `{ email, password }`, answered with the session in the `auth-token` cookie;
 * - the routes: a JSON body naming an inline `connection` or a `connectionId`, answered with JSON; a failure's body is
 *   `{ error, code, statusCode, kind, outcome }` (`databaseErrorBody` in Studio's API error body module), where `kind`
 *   is the error kind of the provider error the package threw;
 * - `POST /api/db/query` answers a package engine's page as `{ rows, fields, rowCount, warnings?, pagination }`
 *   (`packagePageBody`), each row a record keyed by field, each cell as a legacy provider's row of the same data is
 *   written (`packageRows` in Studio's API package rows module): a JSON value arrives as itself, a null as null, a
 *   bigint as its digits, bytes as `{ "type": "Buffer", "data": [...] }` and a non-finite number as its word. Kafka's
 *   read answers its offsets as decimal strings and its timestamps as ISO text, so every cell it answers is plain JSON
 *   and a check compares cells as JSON;
 * - MCP: `POST /api/mcp` with a bearer token, stateless, one JSON-RPC message per request answered as one
 *   event-stream message, its JSON on `data:` lines (`mcpMessage` below).
 *
 * Each check prints `PASS <title>: <detail>` or `FAIL <title>: <verbatim error>`, and the run exits non-zero once any
 * check failed. No value of an environment variable is printed.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";

const MIB = 1024 * 1024;
/** How long one HTTP request to Studio may take before the check fails it. */
const REQUEST_TIMEOUT_MS = 60_000;
/** Studio's session cookie, which its sign-in sets. */
const SESSION_COOKIE = "auth-token";
/** One of the MCP protocol versions Studio's MCP server supports. */
const MCP_PROTOCOL_VERSION = "2025-11-25";

// ============================================================================
// Environment
// ============================================================================

/**
 * The value of each variable `names` lists, read from `env`. A variable that is unset or empty is missing, and a check
 * refuses to start while any is, naming every missing one at once, before it sends any request.
 */
export function requireEnvironment<const Name extends string>(
  names: readonly Name[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<Name, string>> {
  const missing = names.filter((name) => env[name] === undefined || env[name] === "");
  if (missing.length > 0) {
    throw new Error(`This live check needs ${missing.join(", ")} in its environment, and nothing was sent`);
  }
  return Object.fromEntries(names.map((name) => [name, env[name] as string])) as Record<Name, string>;
}

// ============================================================================
// Outcomes
// ============================================================================

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** Throws `message` unless `condition` holds. */
export function must(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** The outcome lines of one run: each check runs, prints its line and is kept; the run goes on either way. */
export class Outcomes {
  private readonly kept: { readonly check: string; readonly ok: boolean; readonly detail: string }[] = [];

  async check(name: string, body: () => Promise<string> | string): Promise<void> {
    try {
      const detail = await body();
      this.kept.push({ check: name, ok: true, detail });
      console.log(`PASS ${name}${detail ? `: ${detail}` : ""}`);
    } catch (error) {
      this.kept.push({ check: name, ok: false, detail: describeError(error) });
      console.log(`FAIL ${name}: ${describeError(error)}`);
    }
  }

  /** Prints the summary and sets a non-zero exit code when any check failed. */
  finish(against: string): void {
    const failed = this.kept.filter((outcome) => !outcome.ok);
    console.log(`\n${this.kept.length - failed.length} of ${this.kept.length} checks passed against ${against}`);
    for (const outcome of failed) console.log(`FAILED ${outcome.check}: ${outcome.detail}`);
    if (failed.length > 0) process.exitCode = 1;
  }
}

// ============================================================================
// Studio over HTTP
// ============================================================================

/** A route's answer: its status and its JSON body. */
export interface RouteAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** A failure body as Studio's routes answer one. */
export interface FailureBody {
  readonly error: string;
  readonly code?: string;
  readonly statusCode?: number;
  readonly kind?: string;
  readonly outcome?: string;
}

/** Studio at `baseUrl`, signed in as one user. */
export class Studio {
  private constructor(
    readonly baseUrl: string,
    private readonly cookie: string,
  ) {}

  /** Signs in with `email` and `password` and keeps the session cookie the sign-in sets. */
  static async signIn(baseUrl: string, email: string, password: string): Promise<Studio> {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.text();
    const cookie = response.headers
      .getSetCookie()
      .map((header) => header.split(";")[0] as string)
      .find((pair) => pair.startsWith(`${SESSION_COOKIE}=`));
    if (response.status !== 200 || cookie === undefined) {
      throw new Error(`the sign-in answered ${response.status} with no ${SESSION_COOKIE} cookie`);
    }
    return new Studio(baseUrl, cookie);
  }

  async get(path: string): Promise<RouteAnswer> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      headers: { cookie: this.cookie },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { status: response.status, body: await jsonOf(`GET ${path}`, response) };
  }

  async post(path: string, body: object): Promise<RouteAnswer> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: this.cookie },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { status: response.status, body: await jsonOf(`POST ${path}`, response) };
  }
}

async function jsonOf(route: string, response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${route} answered ${response.status} with a body that is not JSON: ${text.slice(0, 200)}`);
  }
}

/** The body of an answer that must be a success: a 200, or a failure naming its status and words. */
export function answered<T>(route: string, answer: RouteAnswer): T {
  if (answer.status !== 200) {
    throw new Error(`${route} answered ${answer.status}: ${JSON.stringify(answer.body).slice(0, 400)}`);
  }
  return answer.body as T;
}

/** The body of an answer that must be a failure: any status but 200, with Studio's failure body. */
export function refused(route: string, answer: RouteAnswer): FailureBody & { readonly status: number } {
  const body = answer.body as Partial<FailureBody> | null;
  if (answer.status === 200 || body === null || typeof body.error !== "string") {
    throw new Error(
      `${route} was expected to fail, and answered ${answer.status}: ${JSON.stringify(answer.body).slice(0, 400)}`,
    );
  }
  return { ...(body as FailureBody), status: answer.status };
}

// ============================================================================
// Studio over MCP
// ============================================================================

/**
 * The one JSON-RPC message an MCP answer carries: Studio's stateless MCP server answers each request as one
 * event-stream message, its JSON on `data:` lines. An answer that is not a 200, carries no message, carries two or
 * more, or carries a data line that is not a JSON object is refused by name, with the start of the body.
 */
export function mcpMessage(route: string, status: number, body: string): Record<string, unknown> {
  if (status !== 200) throw new Error(`${route} answered ${status}: ${body.slice(0, 200)}`);
  const data = body
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.startsWith("data:"));
  if (data.length !== 1) {
    throw new Error(`${route} answered ${data.length} messages where one was expected: ${body.slice(0, 200)}`);
  }
  let message: unknown;
  try {
    message = JSON.parse((data[0] as string).slice("data:".length).trim());
  } catch {
    message = undefined;
  }
  if (message === null || typeof message !== "object" || Array.isArray(message)) {
    throw new Error(`${route} answered a data line that is not a JSON object: ${body.slice(0, 200)}`);
  }
  return message as Record<string, unknown>;
}

/** A tool call's result as Studio's MCP server answers it. */
export interface ToolResult {
  readonly isError?: boolean;
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
  readonly structuredContent?: Record<string, unknown>;
}

/** The text of every content part of a tool result, joined. */
export const resultText = (result: ToolResult): string =>
  (result.content ?? []).map((part) => part.text ?? "").join("\n");

/** Studio's MCP endpoint at `baseUrl`, called with one bearer token. */
export class Mcp {
  private nextId = 1;

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  /** One JSON-RPC request, answered with its result, or refused with its JSON-RPC error. */
  async request(method: string, params: object = {}): Promise<Record<string, unknown>> {
    const route = `POST /api/mcp ${method}`;
    const response = await fetch(`${this.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const message = mcpMessage(route, response.status, await response.text());
    if (message.error !== undefined)
      throw new Error(`${route} answered a JSON-RPC error: ${JSON.stringify(message.error)}`);
    return message.result as Record<string, unknown>;
  }

  async callTool(name: string, args: object): Promise<ToolResult> {
    return (await this.request("tools/call", { name, arguments: args })) as ToolResult;
  }
}

// ============================================================================
// The broker's own tools
// ============================================================================

/** Runs a program to its end and answers its standard output; a failure names its exit and its standard error. */
export function sh(command: string, args: readonly string[]): string {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * MIB, stdio: ["ignore", "pipe", "pipe"] });
}

/** One of Apache Kafka's tools inside `container`, against the listener `bootstrap` its tools use. */
export function kafkaTool(container: string, bootstrap: string, name: string, ...args: string[]): string {
  return sh("docker", ["exec", container, `/opt/kafka/bin/${name}`, "--bootstrap-server", bootstrap, ...args]);
}

/** A container's log, standard output and standard error together, whole or since an instant. */
export function dockerLogs(container: string, since?: string): string {
  const args = since === undefined ? ["logs", container] : ["logs", "--since", since, container];
  const answer = spawnSync("docker", args, { encoding: "utf8", maxBuffer: 256 * MIB });
  if (answer.status !== 0) {
    const how = answer.error === undefined ? `exited ${answer.status ?? `on ${answer.signal}`}` : answer.error.message;
    throw new Error(`docker ${args.join(" ")} ${how}: ${answer.stderr}`);
  }
  return `${answer.stdout}${answer.stderr}`;
}

/** The lines of a tool's output, blank lines dropped, sorted. */
export const sortedLines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .sort();

/**
 * The remote ports of the established TCP sockets the process `pid` holds, one entry per socket, read with `ss -tnpH`.
 * `ss` names a socket's process only for the user's own processes, so the server must run as the user running the
 * check.
 */
export function socketPeerPorts(pid: string): number[] {
  const marker = `pid=${pid},`;
  return sh("ss", ["-tnpH", "state", "established"])
    .split("\n")
    .filter((line) => line.includes(marker))
    .map((line) => {
      const peer = line.trim().split(/\s+/)[3] ?? "";
      return Number(peer.slice(peer.lastIndexOf(":") + 1));
    });
}

// ============================================================================
// A counting TCP forwarder
// ============================================================================

/** What a forwarder saw: the connections it accepted, and each Kafka request frame by API key (1 is Fetch). */
export interface ForwarderStats {
  readonly accepts: number;
  readonly requests: Readonly<Record<string, number>>;
}

export interface Forwarder {
  readonly port: number;
  stats(): Promise<ForwarderStats>;
  close(): void;
}

/**
 * A TCP forwarder in a child process, so its sockets are its own: it counts the connections it accepts and each Kafka
 * request frame (a 4-byte size, then the 2-byte API key) the client side sends through it, and prints its counts as one
 * JSON line each time a line reaches its standard input.
 */
const FORWARDER_SOURCE = `
const net = require("node:net");
const counts = { accepts: 0, requests: {} };
const server = net.createServer((client) => {
  counts.accepts += 1;
  const upstream = net.connect(Number(process.env.FWD_TARGET_PORT), process.env.FWD_TARGET_HOST);
  let pending = Buffer.alloc(0);
  client.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 6 && pending.length >= 4 + pending.readInt32BE(0)) {
      const key = pending.readInt16BE(4);
      counts.requests[key] = (counts.requests[key] ?? 0) + 1;
      pending = pending.subarray(4 + pending.readInt32BE(0));
    }
    upstream.write(chunk);
  });
  upstream.on("data", (chunk) => client.write(chunk));
  client.on("close", () => upstream.destroy());
  upstream.on("close", () => client.destroy());
  client.on("error", () => upstream.destroy());
  upstream.on("error", () => client.destroy());
});
server.on("error", (error) => {
  process.stdout.write(JSON.stringify({ error: error.code + ": " + error.message }) + "\\n");
  process.exit(1);
});
server.listen(0, process.env.FWD_LISTEN, () => process.stdout.write(JSON.stringify({ port: server.address().port }) + "\\n"));
process.stdin.on("data", () => process.stdout.write(JSON.stringify(counts) + "\\n"));
`;

/** Starts a forwarder listening on `listen` to `targetHost:targetPort`, answered once it listens. */
export function startForwarder(listen: string, targetHost: string, targetPort: number): Promise<Forwarder> {
  const child = spawn(process.execPath, ["-e", FORWARDER_SOURCE], {
    env: { ...process.env, FWD_LISTEN: listen, FWD_TARGET_HOST: targetHost, FWD_TARGET_PORT: String(targetPort) },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const waiting: ((line: string) => void)[] = [];
  let buffered = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffered += chunk;
    for (let at = buffered.indexOf("\n"); at !== -1; at = buffered.indexOf("\n")) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      waiting.shift()?.(line);
    }
  });
  const nextLine = () => new Promise<string>((resolve) => waiting.push(resolve));
  return nextLine().then((line) => {
    const first = JSON.parse(line) as { port?: number; error?: string };
    if (first.error !== undefined || first.port === undefined) {
      child.kill();
      throw new Error(`the forwarder could not listen on ${listen}: ${first.error ?? line}`);
    }
    return {
      port: first.port,
      stats: () => {
        const answer = nextLine();
        child.stdin.write("\n");
        return answer.then((text) => JSON.parse(text) as ForwarderStats);
      },
      close: () => child.kill(),
    };
  });
}

// ============================================================================
// The served engine
// ============================================================================

/** What a check compares of the served engine with the package's manifest. */
export interface ServedEngineFacts {
  readonly objectKinds: readonly string[];
  readonly monitoring: Readonly<Record<string, string>>;
}

/**
 * The served `kafka` engine's object kinds and monitoring panels as `GET /api/engines` answers them, compared with the
 * manifest's. A legacy-served Kafka is not refused, so the same check runs against a Studio that serves Kafka from its
 * own code, for a comparison; the detail says what was compared.
 */
/**
 * Whether the served panels equal the manifest's: the same members with the same values. The catalog answers them in
 * its own member order, which is not the manifest's, so the order is not compared.
 */
export function samePanels(
  served: Readonly<Record<string, unknown>>,
  manifest: Readonly<Record<string, string>>,
): boolean {
  const servedKeys = Object.keys(served).sort();
  const manifestKeys = Object.keys(manifest).sort();
  return (
    JSON.stringify(servedKeys) === JSON.stringify(manifestKeys) &&
    manifestKeys.every((key) => served[key] === manifest[key])
  );
}

export async function servedEngine(studio: Studio, manifest: ServedEngineFacts): Promise<string> {
  const catalog = answered<{
    engines: {
      id: string;
      client: { objectModel: { objectKinds: { id: string }[] } | null; monitoring: Record<string, unknown> };
    }[];
  }>("GET /api/engines", await studio.get("/api/engines"));
  const engine = catalog.engines.find((entry) => entry.id === "kafka");
  must(
    engine !== undefined,
    `the served catalog holds no kafka engine: ${catalog.engines.map((e) => e.id).join(", ")}`,
  );
  const kinds = (engine.client.objectModel?.objectKinds ?? []).map((kind) => kind.id);
  must(
    JSON.stringify(kinds) === JSON.stringify(manifest.objectKinds),
    `served object kinds [${kinds.join(", ")}], the manifest's [${manifest.objectKinds.join(", ")}]`,
  );
  must(
    samePanels(engine.client.monitoring, manifest.monitoring),
    `served monitoring ${JSON.stringify(engine.client.monitoring)}, the manifest's ${JSON.stringify(manifest.monitoring)}`,
  );
  return `object kinds ${kinds.join(", ")} and panels ${JSON.stringify(manifest.monitoring)} match the manifest`;
}

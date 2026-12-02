/**
 * What the package's live checks share: their environment, their outcome lines, and Studio's HTTP and MCP surface as a
 * black box.
 *
 * A live check drives a built Studio that serves this package, over HTTP and MCP, against a real Milvus server, so it
 * imports nothing of Studio, of the repository's tests or of its `docker/` directory: only Node built-ins, the package's
 * own manifest, and this directory's modules. What it knows of Studio's answers is written here, each next to the Studio
 * symbol that builds it, read in Studio's source when the check was written:
 * - sign-in: `POST /api/auth/login` with `{ email, password }`, answered with the session in the `auth-token` cookie;
 * - the routes: a JSON body naming an inline `connection` or a `connectionId`, answered with JSON; a failure's body is
 *   `{ error, code, statusCode, kind, outcome }` (`databaseErrorBody` in Studio's API error body module), where `kind`
 *   is the error kind of the provider error the package threw;
 * - `POST /api/db/query` answers a package engine's page as `{ rows, fields, rowCount, warnings?, pagination }`
 *   (`packagePageBody`), each row a record keyed by field, each cell as a legacy provider's row of the same data is
 *   written (`packageRows` in Studio's API package rows module): a JSON value arrives as itself, a null as null, a
 *   bigint as its digits, bytes as `{ "type": "Buffer", "data": [...] }` and a non-finite number as its word;
 * - MCP: `POST /api/mcp` with a bearer token, stateless, one JSON-RPC message per request answered as one
 *   event-stream message, its JSON on `data:` lines (`mcpMessage` below).
 *
 * Each check prints `PASS <title>: <detail>` or `FAIL <title>: <verbatim error>`, and the run exits non-zero once any
 * check failed. No credential the run was given is printed: a line that would carry one fails in its place, so a run
 * never needs its arguments echoed to be read.
 *
 * A copy of the Qdrant provider package's tests/live/live-support.ts, with Milvus's words and its search measure:
 * each package keeps its own files.
 */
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

/** The detail of a check whose line would carry a credential the run was given, printed in that line's place. */
const WITHHELD = "its line carried a credential the run was given, and is not printed";

/**
 * The outcome lines of one run: each check runs, prints its line and is kept; the run goes on either way. A line whose
 * name or detail holds one of `credentials` (an empty one is ignored, since every line holds it) is a failure, printed
 * with that sentence instead of its detail: a server that echoes a token back, or a check that names one, is found
 * without the token reaching the terminal.
 */
export class Outcomes {
  private readonly kept: { readonly check: string; readonly ok: boolean; readonly detail: string }[] = [];
  private readonly credentials: readonly string[];

  constructor(credentials: readonly string[] = []) {
    this.credentials = credentials.filter((credential) => credential !== "");
  }

  async check(name: string, body: () => Promise<string> | string): Promise<void> {
    let ok: boolean;
    let detail: string;
    try {
      detail = await body();
      ok = true;
    } catch (error) {
      detail = describeError(error);
      ok = false;
    }
    if (this.credentials.some((credential) => name.includes(credential) || detail.includes(credential))) {
      this.kept.push({ check: name, ok: false, detail: WITHHELD });
      console.log(`FAIL ${name}: ${WITHHELD}`);
      return;
    }
    this.kept.push({ check: name, ok, detail });
    console.log(ok ? `PASS ${name}${detail ? `: ${detail}` : ""}` : `FAIL ${name}: ${detail}`);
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
// Row sets
// ============================================================================

/**
 * The measure a search answers beside a row, which is the server's arithmetic rather than the row: a distance is a
 * 32-bit float the server computes for each search, so two answers of the same entities are compared by their entities
 * and not by the digits of their distances. No seeded collection has a static field named `distance`, which would
 * move the measure to `$distance`.
 */
const SEARCH_MEASURES = /^distance$/;

/**
 * An answer's rows as one comparable text: each row's members sorted, without a search's measures, then the rows
 * sorted. Milvus lists aliases and a search's ties in no defined order, so two answers that hold the same rows read
 * alike whatever their order.
 */
export function rowSetText(rows: readonly Readonly<Record<string, unknown>>[]): string {
  return JSON.stringify(
    rows
      .map((row) =>
        JSON.stringify(
          Object.entries(row)
            .filter(([member]) => !SEARCH_MEASURES.test(member))
            .sort(([a], [b]) => a.localeCompare(b)),
        ),
      )
      .sort(),
  );
}

// ============================================================================
// The served engine
// ============================================================================

/** What a check compares of the served engine with the package's manifest. */
export interface ServedEngineFacts {
  readonly id: string;
  readonly objectKinds: readonly string[];
  readonly monitoring: Readonly<Record<string, string>>;
}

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

/**
 * The served engine's object kinds and monitoring panels as `GET /api/engines` answers them, compared with the
 * manifest's. A legacy-served Milvus is not refused, so the same check runs against a Studio that serves it from its
 * own code, for a comparison; the detail says what was compared.
 */
export async function servedEngine(studio: Studio, manifest: ServedEngineFacts): Promise<string> {
  const catalog = answered<{
    engines: {
      id: string;
      client: { objectModel: { objectKinds: { id: string }[] } | null; monitoring: Record<string, unknown> };
    }[];
  }>("GET /api/engines", await studio.get("/api/engines"));
  const engine = catalog.engines.find((entry) => entry.id === manifest.id);
  must(
    engine !== undefined,
    `the served catalog holds no ${manifest.id} engine: ${catalog.engines.map((e) => e.id).join(", ")}`,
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

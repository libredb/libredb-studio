/**
 * What the package's live check needs: its environment, its outcome lines, and Studio's HTTP surface as a black box.
 *
 * A live check drives a built Studio that serves this package, over HTTP, against a real NETCONF device, so it imports
 * nothing of Studio or of the repository's tests: only Node built-ins, the package's own manifest, and this directory's
 * modules. What it knows of Studio's answers is written here, each next to the Studio symbol that builds it, read in
 * Studio's source when the check was written:
 * - sign-in: `POST /api/auth/login` with `{ email, password }`, answered with the session in the `auth-token` cookie;
 * - the routes: a JSON body naming an inline `connection` or a `connectionId`, answered with JSON; a failure's body is
 *   `{ error, code, statusCode, kind, outcome }` (`databaseErrorBody` in Studio's API error body module), where `kind`
 *   is the error kind of the provider error the package threw;
 * - `POST /api/db/query` answers a package engine's page as `{ rows, fields, rowCount, warnings?, pagination }`
 *   (`packagePageBody`), each row a record keyed by field, each cell as a legacy provider's row of the same data is
 *   written (`packageRows` in Studio's API package rows module).
 *
 * NETCONF is not exposable, so Studio serves it no MCP tool, and this module holds no MCP client.
 *
 * Each check prints `PASS <title>: <detail>` or `FAIL <title>: <verbatim error>`, and the run exits non-zero once any
 * check failed. No credential the run was given is printed: a line that would carry one fails in its place, so a run
 * never needs its arguments echoed to be read.
 */
/** How long one HTTP request to Studio may take before the check fails it. */
const REQUEST_TIMEOUT_MS = 60_000;
/** Studio's session cookie, which its sign-in sets. */
const SESSION_COOKIE = "auth-token";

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

/**
 * Runs `run`, then `close` whatever `run` did. A close that fails after a run that failed is reported beside the run's
 * own failure, in one error naming both, never in its place: a `finally` that throws would hide the first failure,
 * which is the one that says what went wrong. A run that failed alone keeps its own failure, and a close that fails
 * after a run that passed is the failure.
 */
export async function closeAfter(run: () => Promise<void>, close: () => Promise<void>): Promise<void> {
  let failed: { readonly error: unknown } | undefined;
  try {
    await run();
  } catch (error) {
    failed = { error };
  }
  try {
    await close();
  } catch (closeError) {
    if (failed === undefined) throw closeError;
    throw new Error(`${describeError(failed.error)}; and the close after it failed too: ${describeError(closeError)}`, {
      cause: closeError,
    });
  }
  if (failed !== undefined) throw failed.error;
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
 * manifest's. A legacy-served NETCONF is not refused, so the same check runs against a Studio that serves it from its own
 * code, for a comparison; the detail says what was compared.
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

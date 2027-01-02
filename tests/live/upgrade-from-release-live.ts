/**
 * Upgrade rehearsal: a store the released version wrote, read by the candidate (issue #3337, item 3).
 *
 * WHY THIS EXISTS, AND WHY IT CANNOT BE A UNIT TEST. No other test reads a record the released version itself wrote:
 * tests/unit/lib/storage/stored-record-corpus.test.ts seals its own records, and the live PostgreSQL check writes its
 * own version 1 rows. Only a store the released server filled through its own routes shows that every byte it wrote
 * (version 1 envelopes, its field classes, its account rows, its sample files) is read, re-sealed and kept by the
 * candidate.
 *
 * The script starts two servers it owns, one after the other, on the same data directory and port:
 *
 * 1. The released payload (`UPGRADE_BASE_DIR`), started as its launchers start it (with `LIBREDB_BUNDLED_PROVIDERS_DIR`
 *    at its `providers/` where it has one, 2.0.0 and later), which it seeds through that server's own HTTP routes: one
 *    connection for each type id of the released version, each carrying every field the released dialog saves for that
 *    type and every seed-only field, read from the manifests of the payload's bundled packages (named by
 *    `providers/providers.lock.json`), or for a payload without `providers/` from the released source
 *    (`git show <version>:src/lib/db/connection-fields.ts`), with the core secret classes of
 *    `git show <version>:src/lib/storage/secret-fields.ts`; one connection per stored credential kind; one PostgreSQL connection
 *    carrying every field only another engine declares; the copies of the editable seeds (both samples and one entry of
 *    a seed file with roles and mcp); three file connections it creates through the query route; accounts (the
 *    environment admin and user, one the admin created, one with a confirmed TOTP factor, one with a pending enrolment,
 *    one disabled); connections of the second user; one MCP token; the admin's masking rules; one item in each other
 *    collection. It captures what that server answers, then stops it.
 * 2. The candidate payload (`UPGRADE_CANDIDATE_DIR`, with its bundled `providers/`), started on the same directory with
 *    `LIBREDB_BUNDLED_PROVIDERS_DIR` set as every launcher sets it, and checked against the upgrade oracle (issue
 *    #3337): nothing dropped, every connection equal with every secret hashing to the manifest, the admin's masking
 *    rules in force for every user, no unread secret in the log, accounts sign in with their roles and factors, the MCP
 *    token lists tools, file connections and samples answer, and the start that requires version 2 reads it all a third
 *    time. The envelope checks follow what the released version wrote, read from the store's `storage_meta` row
 *    `credential_envelope`: a store that still accepts version 1 (written before 2.0.0) moves from version 1 to version
 *    2 on a save, and its re-sealing start backs up and seals everything; a store that retired version 1 at its
 *    creation (2.0.0 and later) keeps every value version 2, and its re-sealing start reports that version 1 was
 *    retired already and changes nothing.
 *    The data directory's files are compared before and after.
 *
 * Every secret value is minted at run time; the manifest keeps its SHA-256 only, and every line the script prints or
 * writes passes through a redaction of each generated value. It prints one line per case, `ok   <case>` or
 * `FAIL <case>` with the reason, and exits non-zero when any case failed.
 *
 * Environment:
 * - `UPGRADE_BASE_DIR`, `UPGRADE_CANDIDATE_DIR`: the extracted payloads (`--strip-components=1`). The release the
 *   rehearsal upgrades from is the one `UPGRADE_BASE_DIR` holds: the version its `package.json` states names the tag
 *   its source is read from.
 * - `UPGRADE_DATA_DIR`: a directory that does not exist yet or is empty; the file connections go beside it.
 * - `UPGRADE_PORT`: the one port both servers bind on 127.0.0.1, so a token's `LIBREDB_MCP_URL` names both.
 * - `UPGRADE_KEY_SOURCE`: `jwt-secret` (JWT_SECRET in the environment, the admin password from the bootstrap file),
 *   `bootstrap` (neither: the zero-config `auth-bootstrap.json` holds both) or `storage-key` (JWT_SECRET, ADMIN_PASSWORD
 *   and a dedicated STORAGE_ENCRYPTION_KEY).
 * - `STORAGE_PROVIDER`: `sqlite` (the default; the store is `<data dir>/libredb-storage.db`) or `postgres` with
 *   `STORAGE_POSTGRES_URL` (and `STORAGE_POSTGRES_SCHEMA` when used), passed to both servers and read by the script.
 * - `UPGRADE_SOURCE_REPO` (default the working directory): a clone holding the released version's tag, which the
 *   released source is read from.
 * - `UPGRADE_LOG_DIR` (optional): where each server's redacted output is written.
 * - `UPGRADE_YUNOHOST_ENV_FILE` and `UPGRADE_YUNOHOST_PORT` (optional, `jwt-secret` only): after the released server
 *   stops, the data directory is copied to `<data dir>-yunohost`, and at the end the candidate is started there exactly
 *   as the YunoHost unit starts it (`node <payload>/server.js` from the payload directory, with only PATH, HOME and the
 *   assignments of that `conf/env`), and what it serves is reported (leg Y1).
 *
 * It is NOT in `bun run test`: the runner excludes `tests/live/` by name. Run it by hand, under `heavy`:
 *
 *   UPGRADE_BASE_DIR=... UPGRADE_CANDIDATE_DIR=... UPGRADE_DATA_DIR=... UPGRADE_PORT=3310 \
 *     UPGRADE_KEY_SOURCE=jwt-secret heavy timeout 540 bun tests/live/upgrade-from-release-live.ts
 */
import { Database } from "bun:sqlite";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import {
  arrayOf,
  booleanOf,
  buildSeedConnections,
  bundledManifestPaths,
  collectionProblems,
  type EnvelopeState,
  envelopeCounts,
  envelopeWarnings,
  errorMessage,
  flagOf,
  type FieldRows,
  isObject,
  logProblems,
  maskingPolicyProblems,
  nullableStringOf,
  objectOf,
  type ManifestEntry,
  manifestOf,
  PROVIDERS_LOCK,
  parseConnectionFieldRows,
  parseManifestFieldTables,
  parseSecretFieldClasses,
  parseSeedOnlyFields,
  payloadVersion,
  RELEASED_FIELDS_SOURCE,
  RELEASED_SECRETS_SOURCE,
  redact,
  resealAlreadyRetired,
  resealReport,
  type SecretClasses,
  type StoredConnection,
  sealedBeyondManifest,
  secretHashProblems,
  storeEnvelopeState,
  storedConnectionsOf,
  stringOf,
  totpCode,
  treeDiff,
  yunohostEnvironment,
} from "./upgrade-from-release";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} must be set`);
  return value;
}

function payloadDir(name: string, needsProviders: boolean): string {
  const dir = path.resolve(required(name));
  if (!existsSync(path.join(dir, "server.js"))) throw new Error(`${name} holds no server.js`);
  if (needsProviders && !existsSync(path.join(dir, "providers"))) throw new Error(`${name} holds no providers/`);
  return dir;
}

const BASE_DIR = payloadDir("UPGRADE_BASE_DIR", false);
const CANDIDATE_DIR = payloadDir("UPGRADE_CANDIDATE_DIR", true);
/** The released payload's bundled providers directory, which a payload of 2.0.0 and later carries; null before. */
const BASE_PROVIDERS = existsSync(path.join(BASE_DIR, "providers")) ? path.join(BASE_DIR, "providers") : null;
const DATA_DIR = path.resolve(required("UPGRADE_DATA_DIR"));
const FILES_DIR = `${DATA_DIR}-files`;
const SEED_CONFIG_PATH = `${DATA_DIR}-seed-connections.json`;
const PORT = Number(required("UPGRADE_PORT"));
const KEY_SOURCE = required("UPGRADE_KEY_SOURCE");
if (!["jwt-secret", "bootstrap", "storage-key"].includes(KEY_SOURCE)) {
  throw new Error("UPGRADE_KEY_SOURCE must be jwt-secret, bootstrap or storage-key");
}
const STORE_KIND = process.env.STORAGE_PROVIDER ?? "sqlite";
if (STORE_KIND !== "sqlite" && STORE_KIND !== "postgres")
  throw new Error("STORAGE_PROVIDER must be sqlite or postgres");
const STORE_PATH = path.join(DATA_DIR, "libredb-storage.db");
const BASE_REF = payloadVersion(readFileSync(path.join(BASE_DIR, "package.json"), "utf8"));
const SOURCE_REPO = path.resolve(process.env.UPGRADE_SOURCE_REPO ?? process.cwd());
const LOG_DIR = process.env.UPGRADE_LOG_DIR;
const YUNOHOST_ENV_FILE = process.env.UPGRADE_YUNOHOST_ENV_FILE;
const YUNOHOST_PORT = process.env.UPGRADE_YUNOHOST_PORT;
if (YUNOHOST_ENV_FILE !== undefined && KEY_SOURCE !== "jwt-secret") {
  throw new Error("UPGRADE_YUNOHOST_ENV_FILE needs UPGRADE_KEY_SOURCE=jwt-secret: the YunoHost unit sets JWT_SECRET");
}

const READY_DEADLINE_MS = 120_000;
const REQUEST_DEADLINE_MS = 60_000;
const EXIT_DEADLINE_MS = 30_000;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ADMIN_EMAIL = "admin@libredb.org";
const USER_EMAIL = "user@libredb.org";

/** Every generated value, so no printed or written line carries one. */
const generated: string[] = [];
function remember(value: string): string {
  generated.push(value);
  return value;
}
const mint = (): string => remember(`marker-${randomUUID()}`);
const scrub = (text: string): string => redact(text, generated);

let failed = 0;
function report(name: string, problems: readonly string[]): void {
  if (problems.length === 0) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.log(scrub(`FAIL ${name}: ${problems.slice(0, 40).join("; ")}${problems.length > 40 ? "; ..." : ""}`));
}
function note(text: string): void {
  console.log(scrub(`note ${text}`));
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------------------------
// Servers

const JWT_SECRET = KEY_SOURCE === "bootstrap" ? undefined : remember(randomBytes(32).toString("hex"));
const STORAGE_KEY = KEY_SOURCE === "storage-key" ? remember(randomBytes(32).toString("base64")) : undefined;
const ENV_ADMIN_PASSWORD = KEY_SOURCE === "storage-key" ? remember(randomUUID()) : undefined;
const USER_PASSWORD = remember(randomUUID());
const SCRATCH_HOME = process.env.HOME ?? DATA_DIR;
const SCRATCH_TMP = process.env.TMPDIR ?? DATA_DIR;

/** A child's whole environment: exactly these names, nothing inherited. */
type Environment = NodeJS.ProcessEnv;

/** The environment both servers share: nothing from the caller but PATH, HOME, TMPDIR and the store settings. */
function sharedEnvironment(): Environment {
  const store: Record<string, string> =
    STORE_KIND === "sqlite"
      ? { STORAGE_PROVIDER: "sqlite", STORAGE_SQLITE_PATH: STORE_PATH }
      : {
          STORAGE_PROVIDER: "postgres",
          STORAGE_POSTGRES_URL: required("STORAGE_POSTGRES_URL"),
          // The SQLite path still names the data directory, where the bootstrap file and the samples live.
          STORAGE_SQLITE_PATH: STORE_PATH,
          ...(process.env.STORAGE_POSTGRES_SCHEMA
            ? { STORAGE_POSTGRES_SCHEMA: process.env.STORAGE_POSTGRES_SCHEMA }
            : {}),
        };
  return {
    PATH: process.env.PATH ?? "",
    HOME: SCRATCH_HOME,
    TMPDIR: SCRATCH_TMP,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(PORT),
    HOSTNAME: "127.0.0.1",
    ...store,
    SEED_CONFIG_PATH,
    LIBREDB_MCP_ENABLED: "true",
    LIBREDB_MCP_URL: `${ORIGIN}/api/mcp`,
    LIBREDB_MCP_TOKEN_LABEL: "upgrade-rehearsal",
    // The rehearsal signs in more often than a person does; the budgets are not under test.
    RATE_LIMIT_LOGIN_MAX: "1000",
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: "1000",
    RATE_LIMIT_QUERY_MAX: "100000",
    ...(JWT_SECRET ? { JWT_SECRET } : {}),
    ...(STORAGE_KEY ? { STORAGE_ENCRYPTION_KEY: String(STORAGE_KEY) } : {}),
    ...(ENV_ADMIN_PASSWORD ? { ADMIN_PASSWORD: String(ENV_ADMIN_PASSWORD) } : {}),
    USER_PASSWORD,
  };
}

interface Server {
  readonly label: string;
  readonly port: number;
  output(): string;
  hasExited(): boolean;
  stop(): Promise<void>;
}

function start(label: string, dir: string, env: Environment, port = PORT, script = "server.js"): Server {
  // A process group of its own, so the processes the server starts (the SQLite provider's worker) are waited for too.
  const child: ChildProcess = spawn("node", [script], {
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const pid = child.pid;
  if (pid === undefined) throw new Error(`${label}: node did not start, so the server has no process id`);
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  let exited = false;
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => {
      exited = true;
      resolve();
    });
  });
  return {
    label,
    port,
    output: () => output,
    hasExited: () => exited,
    async stop() {
      if (!exited) {
        child.kill("SIGTERM");
        const late = delay(EXIT_DEADLINE_MS).then(() => "late" as const);
        if ((await Promise.race([closed, late])) === "late") {
          child.kill("SIGKILL");
          await closed;
        }
      }
      // A process the server started can outlive it; the data directory is read only once the whole group is gone.
      const group = -pid;
      const since = Date.now();
      while (groupAlive(group) && Date.now() - since < EXIT_DEADLINE_MS) {
        // oxlint-disable-next-line no-await-in-loop -- the group is polled until it is empty.
        await delay(20);
      }
      if (groupAlive(group)) {
        process.kill(group, "SIGKILL");
        note(
          `${label}: a process of the server's group was still running ${EXIT_DEADLINE_MS} ms after it exited, and was killed`,
        );
      } else if (Date.now() - since >= 100)
        note(`${label}: a process of the server's group outlived it by ${Date.now() - since} ms`);
      if (LOG_DIR !== undefined) {
        mkdirSync(LOG_DIR, { recursive: true });
        writeFileSync(path.join(LOG_DIR, `${KEY_SOURCE}-${label}.log`), scrub(output));
      }
    },
  };
}

function groupAlive(group: number): boolean {
  try {
    process.kill(group, 0);
    return true;
  } catch {
    return false;
  }
}

async function ready(server: Server): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < READY_DEADLINE_MS) {
    if (server.hasExited()) throw new Error(`${server.label} exited before it answered GET /health`);
    try {
      // oxlint-disable-next-line no-await-in-loop -- the server is polled until it answers.
      const response = await fetch(`http://127.0.0.1:${server.port}/health`, { signal: AbortSignal.timeout(2000) });
      // oxlint-disable-next-line no-await-in-loop -- the probe's body is read before the next one.
      await response.text();
      if (response.status === 200) return;
    } catch {
      // Not listening yet.
    }
    // oxlint-disable-next-line no-await-in-loop -- the pause between two probes.
    await delay(200);
  }
  throw new Error(`${server.label} did not answer GET /health with 200 within ${READY_DEADLINE_MS} ms`);
}

/** The last lines of a server's output, redacted, for a failure that needs them. */
function tail(server: Server, lines = 30): string {
  return scrub(server.output().split("\n").slice(-lines).join("\n"));
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP

interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Headers;
}

async function call(
  method: string,
  route: string,
  options: { cookie?: string; body?: unknown; headers?: Record<string, string>; port?: number } = {},
): Promise<Answer> {
  const response = await fetch(`http://127.0.0.1:${options.port ?? PORT}${route}`, {
    method,
    redirect: "manual",
    headers: {
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(REQUEST_DEADLINE_MS),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: kept as text.
  }
  return { status: response.status, body, headers: response.headers };
}

function expectStatus(answer: Answer, status: number, what: string): void {
  if (answer.status !== status) {
    throw new Error(
      `${what} answered ${answer.status}, expected ${status}: ${scrub(JSON.stringify(answer.body)).slice(0, 300)}`,
    );
  }
}

interface SignIn {
  readonly status: number;
  readonly body: unknown;
  readonly cookie: string | undefined;
}

async function signIn(email: string, password: string, totp?: string, port = PORT): Promise<SignIn> {
  const answer = await call("POST", "/api/auth/login", {
    body: { email, password, ...(totp === undefined ? {} : { totp }) },
    port,
  });
  const pairs = answer.headers.getSetCookie().map((header) => stringOf(header.split(";")[0], "a Set-Cookie header"));
  const cookie = pairs.length > 0 ? pairs.join("; ") : undefined;
  if (cookie !== undefined) remember(cookie);
  return { status: answer.status, body: answer.body, cookie };
}

async function session(email: string, password: string, totp?: string, port = PORT): Promise<string> {
  const result = await signIn(email, password, totp, port);
  if (result.status !== 200 || result.cookie === undefined) {
    throw new Error(`the sign-in of ${email} answered ${result.status}: ${scrub(JSON.stringify(result.body))}`);
  }
  return result.cookie;
}

async function storage(cookie: string, port = PORT): Promise<Record<string, unknown>> {
  const answer = await call("GET", "/api/storage", { cookie, port });
  expectStatus(answer, 200, "GET /api/storage");
  return objectOf(answer.body, "the answer of GET /api/storage");
}

async function maskingPolicy(cookie: string): Promise<Record<string, unknown>> {
  const answer = await call("GET", "/api/masking-policy", { cookie });
  expectStatus(answer, 200, "GET /api/masking-policy");
  return objectOf(objectOf(answer.body, "the answer of GET /api/masking-policy").policy, "the masking policy");
}

async function put(cookie: string, collection: string, data: unknown): Promise<void> {
  expectStatus(await call("PUT", `/api/storage/${collection}`, { cookie, body: { data } }), 200, `PUT ${collection}`);
}

/** A JSON-RPC result from /api/mcp, read from a JSON body or the first `data:` line of an event stream. */
async function mcpTools(token: string, port = PORT): Promise<{ status: number; tools: number }> {
  const answer = await call("POST", "/api/mcp", {
    port,
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
  });
  let message: unknown = answer.body;
  if (typeof message === "string") {
    const line = message.split("\n").find((each) => each.startsWith("data: "));
    message = line === undefined ? undefined : JSON.parse(line.slice("data: ".length));
  }
  const tools = isObject(message) && isObject(message.result) ? message.result.tools : undefined;
  return { status: answer.status, tools: Array.isArray(tools) ? tools.length : 0 };
}

// ---------------------------------------------------------------------------------------------------------------
// The store, read beside the server

interface StoreRows {
  readonly userStorage: { userId: string; collection: string; data: string }[];
  readonly accounts: {
    email: string;
    passwordHash: string;
    role: string;
    disabled: boolean;
    totpSecret: string | null;
    totpPending: string | null;
  }[];
  /** The storage_meta rows, or null when the table does not exist. */
  readonly meta: Record<string, string> | null;
}

async function readStore(): Promise<StoreRows> {
  if (STORE_KIND === "sqlite") {
    const db = new Database(STORE_PATH, { readonly: true });
    try {
      const hasMeta = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'storage_meta'").get();
      return {
        userStorage: db
          .query<StoreRows["userStorage"][number], []>("SELECT user_id AS userId, collection, data FROM user_storage")
          .all(),
        accounts: db
          .query<Omit<StoreRows["accounts"][number], "disabled"> & { disabled: number }, []>(
            "SELECT email, password_hash AS passwordHash, role, disabled, totp_secret AS totpSecret, totp_pending AS totpPending FROM accounts",
          )
          .all()
          .map(({ disabled, ...row }) => Object.assign(row, { disabled: disabled !== 0 })),
        meta: hasMeta
          ? Object.fromEntries(
              db
                .query<{ key: string; value: string }, []>("SELECT key, value FROM storage_meta")
                .all()
                .map((row) => [row.key, row.value]),
            )
          : null,
      };
    } finally {
      db.close();
    }
  }
  const schema = process.env.STORAGE_POSTGRES_SCHEMA;
  const table = (name: string): string => (schema ? `"${schema}".${name}` : name);
  const client = new Client({ connectionString: required("STORAGE_POSTGRES_URL") });
  await client.connect();
  try {
    const text = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));
    const userStorage = (await client.query(`SELECT user_id, collection, data FROM ${table("user_storage")}`)).rows.map(
      (row) => ({
        userId: stringOf(row.user_id, "user_storage.user_id"),
        collection: stringOf(row.collection, "user_storage.collection"),
        data: text(row.data),
      }),
    );
    const accounts = (
      await client.query(
        `SELECT email, password_hash, role, disabled, totp_secret, totp_pending FROM ${table("accounts")}`,
      )
    ).rows.map((row) => ({
      email: stringOf(row.email, "accounts.email"),
      passwordHash: stringOf(row.password_hash, "accounts.password_hash"),
      role: stringOf(row.role, "accounts.role"),
      disabled: flagOf(row.disabled, "accounts.disabled"),
      totpSecret: nullableStringOf(row.totp_secret, "accounts.totp_secret"),
      totpPending: nullableStringOf(row.totp_pending, "accounts.totp_pending"),
    }));
    const exists = (await client.query("SELECT to_regclass($1) AS name", [table("storage_meta")])).rows[0]?.name;
    const meta = exists
      ? Object.fromEntries(
          (await client.query(`SELECT key, value FROM ${table("storage_meta")}`)).rows.map((row) => [
            stringOf(row.key, "storage_meta.key"),
            stringOf(row.value, "storage_meta.value"),
          ]),
        )
      : null;
    return { userStorage, accounts, meta };
  } finally {
    await client.end();
  }
}

/** One owner's stored connections, as the store holds them. */
function ownerConnections(rows: StoreRows, owner: string): StoredConnection[] {
  const row = rows.userStorage.find((each) => each.userId === owner && each.collection === "connections");
  return row === undefined ? [] : storedConnectionsOf(JSON.parse(row.data), `the stored connections of ${owner}`);
}

/** The version 1 and version 2 envelope counts of one owner's stored connections. */
function ownerEnvelopes(rows: StoreRows, owner: string): { v1: number; v2: number } {
  return envelopeCounts(ownerConnections(rows, owner));
}

/** Each stored connections row as `<owner> <text>`, sorted, so two reads of the store compare as text. */
function connectionRows(rows: StoreRows): string[] {
  return rows.userStorage
    .filter((row) => row.collection === "connections")
    .map((row) => `${row.userId} ${row.data}`)
    .sort();
}

/** The envelope counts of every stored connection and second factor. */
function allEnvelopes(rows: StoreRows): { v1: number; v2: number } {
  return envelopeCounts([
    rows.userStorage.filter((row) => row.collection === "connections").map((row) => JSON.parse(row.data)),
    rows.accounts.map((row) => [row.totpSecret, row.totpPending]),
  ]);
}

/** Path to SHA-256 of every file under `dir`. */
function treeDigests(dir: string): Map<string, string> {
  const digests = new Map<string, string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        digests.set(path.relative(dir, full), createHash("sha256").update(readFileSync(full)).digest("hex"));
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return digests;
}

/** The admin password: from the environment, or the bootstrap file the released server wrote (read into memory only). */
function adminPassword(dataDir: string): string {
  if (ENV_ADMIN_PASSWORD !== undefined) return ENV_ADMIN_PASSWORD;
  const file = objectOf(
    JSON.parse(readFileSync(path.join(dataDir, "auth-bootstrap.json"), "utf8")),
    "auth-bootstrap.json",
  );
  if (file.jwtSecret !== undefined) remember(stringOf(file.jwtSecret, "auth-bootstrap.json jwtSecret"));
  return remember(stringOf(file.adminPassword, "auth-bootstrap.json adminPassword"));
}

function released(file: string): string {
  return execFileSync("git", ["show", `${BASE_REF}:${file}`], { cwd: SOURCE_REPO, encoding: "utf8" });
}

/**
 * The released version's field tables: from the manifests of its payload's bundled packages where it has them (2.0.0
 * and later, whose engines live in provider packages), else from its source; the core secret classes from its source.
 */
function releasedFieldTables(): { fieldRows: FieldRows; seedOnly: FieldRows; secrets: SecretClasses } {
  const core = parseSecretFieldClasses(released(RELEASED_SECRETS_SOURCE));
  if (BASE_PROVIDERS === null) {
    const fieldsSource = released(RELEASED_FIELDS_SOURCE);
    return {
      fieldRows: parseConnectionFieldRows(fieldsSource),
      seedOnly: parseSeedOnlyFields(fieldsSource),
      secrets: core,
    };
  }
  const manifests = bundledManifestPaths(readFileSync(path.join(BASE_PROVIDERS, PROVIDERS_LOCK), "utf8")).map(
    (file): unknown => JSON.parse(readFileSync(path.join(BASE_PROVIDERS, file), "utf8")),
  );
  return parseManifestFieldTables(manifests, core);
}

// ---------------------------------------------------------------------------------------------------------------
// The seed, through the released server's routes

const createdAt = new Date().toISOString();
const ACCOUNTS = {
  created: { email: "created@upgrade.invalid", password: remember(randomUUID()) },
  totp: { email: "totp@upgrade.invalid", password: remember(randomUUID()) },
  pending: { email: "pending@upgrade.invalid", password: remember(randomUUID()) },
  disabled: { email: "disabled@upgrade.invalid", password: remember(randomUUID()) },
} as const;

/** An account's password, read through a call so no line pairs the key with a bare name. */
const passwordOf = (account: { readonly password: string }): string => account.password;

/** A read each file connection answers with known rows, and the statements that write them on the released server. */
const FILE_CONNECTIONS = [
  {
    type: "sqlite",
    file: "upgrade.sqlite",
    writes: ["CREATE TABLE upgrade_probe (id INTEGER, label TEXT)", "INSERT INTO upgrade_probe VALUES (1, 'upgrade')"],
    read: "SELECT id, label FROM upgrade_probe",
  },
  {
    type: "duckdb",
    file: "upgrade.duckdb",
    writes: ["CREATE TABLE upgrade_probe AS SELECT 1 AS id, 'upgrade' AS label"],
    read: "SELECT id, label FROM upgrade_probe",
  },
  { type: "libredb", file: "upgrade.libredb", writes: ["put upgrade:probe upgrade"], read: "get upgrade:probe" },
] as const;

const SAMPLE_READS: Readonly<Record<string, string>> = {
  "seed:sqlite-embedded-sample": "SELECT count(*) AS n FROM employee",
  "seed:libredb-embedded-sample": "prefix config:",
};

/** The masking rules the admin saves on the released server. */
const MASKING_RULES = {
  enabled: true,
  patterns: [
    {
      id: "upgrade-mask",
      name: "upgrade mask",
      columnPatterns: ["^secret_"],
      maskType: "full",
      enabled: true,
      isBuiltin: false,
    },
  ],
  roleSettings: { admin: { canToggle: true, canReveal: true }, user: { canToggle: false, canReveal: false } },
};

interface Baseline {
  readonly admin: Record<string, unknown>;
  readonly user: Record<string, unknown>;
  readonly accounts: unknown;
  readonly manifest: ManifestEntry[];
  readonly adminManifest: number;
  readonly userManifest: number;
  /** Each connection the rehearsal opens, with the rows the released server answered for its read. */
  readonly opens: { id: string; sql: string; rows: string }[];
  readonly mcpToken: string;
  readonly adminCookie: string;
  readonly adminPassword: string;
  readonly totpSecret: string;
}

/** The connection a query route is given for a stored record, as the released client sent an unmanaged one. */
function connectionOf(data: Record<string, unknown>, id: string): StoredConnection {
  const list = storedConnectionsOf(data.connections, "the stored connections");
  const found = list.find((each) => each.id === id);
  if (found === undefined) throw new Error(`no stored connection ${id}`);
  return found;
}

/** The connections of an answer of GET /api/connections/managed. */
function managedConnections(body: unknown): StoredConnection[] {
  return storedConnectionsOf(
    objectOf(body, "the answer of GET /api/connections/managed").connections,
    "the managed connections",
  );
}

/** Each account of an answer of GET /api/admin/accounts, as its email, role and whether it is disabled. */
function accountList(body: unknown, what: string): { id: string; role: string; disabled: boolean }[] {
  return arrayOf(objectOf(body, what).accounts, `${what}'s accounts`).map((each, index) => {
    const account = objectOf(each, `${what}'s accounts[${index}]`);
    return {
      id: stringOf(account.email, `${what}'s accounts[${index}].email`),
      role: stringOf(account.role, `${what}'s accounts[${index}].role`),
      disabled: booleanOf(account.disabled, `${what}'s accounts[${index}].disabled`),
    };
  });
}

async function rowsOf(cookie: string, connection: StoredConnection, sql: string, port = PORT): Promise<string> {
  const answer = await call("POST", "/api/db/query", { cookie, port, body: { connection, sql } });
  expectStatus(answer, 200, `the query of ${connection.id}`);
  return JSON.stringify(objectOf(answer.body, `the query of ${connection.id}`).rows);
}

async function seedReleased(): Promise<Baseline> {
  const tables = releasedFieldTables();
  const { secrets } = tables;
  mkdirSync(FILES_DIR, { recursive: true });
  // One editable seed with roles and mcp, as a deployment's seed file declares it; its password is minted.
  writeFileSync(
    SEED_CONFIG_PATH,
    JSON.stringify({
      version: "1",
      connections: [
        {
          id: "upgrade-editable",
          name: "Editable seed (upgrade)",
          type: "postgres",
          host: "seed.upgrade.invalid",
          port: 5432,
          database: "seed_db",
          user: "seed_user",
          password: mint(),
          roles: ["*"],
          managed: false,
          mcp: true,
        },
      ],
    }),
    { mode: 0o600 },
  );

  const server = start(
    "released",
    BASE_DIR,
    BASE_PROVIDERS === null
      ? sharedEnvironment()
      : { ...sharedEnvironment(), LIBREDB_BUNDLED_PROVIDERS_DIR: BASE_PROVIDERS },
  );
  try {
    await ready(server);
    const password = adminPassword(DATA_DIR);
    const admin = await session(ADMIN_EMAIL, password);

    // The file connections' contents, written through the released query route.
    const files: Record<string, string> = {};
    for (const each of FILE_CONNECTIONS) {
      files[each.type] = path.join(FILES_DIR, each.file);
      // The id of the stored record, so the read below reuses the server's open handle: a LibreDB file has one writer.
      const connection = {
        id: `upgrade-type-${each.type}`,
        name: `upgrade-type-${each.type}`,
        type: each.type,
        database: files[each.type],
        createdAt,
      };
      for (const sql of each.writes) {
        // oxlint-disable-next-line no-await-in-loop -- the statements of one file run in order.
        expectStatus(await call("POST", "/api/db/query", { cookie: admin, body: { connection, sql } }), 200, sql);
      }
    }

    const managed = await call("GET", "/api/connections/managed", { cookie: admin });
    expectStatus(managed, 200, "GET /api/connections/managed");
    // The released client keeps an editable copy of each unmanaged seed in the user's own list.
    const copies = managedConnections(managed.body).filter((each) => each.managed === false);
    const copyIds = copies.map((each) => each.id).sort();
    const expectedCopies = ["seed:libredb-embedded-sample", "seed:sqlite-embedded-sample", "seed:upgrade-editable"];
    if (JSON.stringify(copyIds) !== JSON.stringify(expectedCopies)) {
      throw new Error(`the released server listed the editable seeds ${JSON.stringify(copyIds)}`);
    }

    const seed = buildSeedConnections({
      fieldRows: tables.fieldRows,
      seedOnly: tables.seedOnly,
      secrets,
      mint,
      createdAt,
      files,
    });
    const adminConnections = [...seed.connections, ...copies];
    await put(admin, "connections", adminConnections);
    const settings: Record<string, unknown> = {
      history: [
        {
          id: "upgrade-history",
          connectionId: "upgrade-type-postgres",
          connectionName: "upgrade-type-postgres",
          query: "SELECT 1",
          executionTime: 3,
          status: "success",
          executedAt: createdAt,
          rowCount: 1,
        },
      ],
      saved_queries: [
        {
          id: "upgrade-saved",
          name: "upgrade saved query",
          query: "SELECT 2",
          connectionType: "postgres",
          createdAt,
          updatedAt: createdAt,
          tags: ["upgrade"],
        },
      ],
      schema_snapshots: [
        {
          id: "upgrade-snapshot",
          connectionId: "upgrade-type-postgres",
          connectionName: "upgrade-type-postgres",
          databaseType: "postgres",
          schema: [],
          createdAt,
          label: "before the upgrade",
        },
      ],
      saved_charts: [
        {
          id: "upgrade-chart",
          name: "upgrade chart",
          chartType: "bar",
          xAxis: "a",
          yAxis: ["b"],
          query: "SELECT 1",
          createdAt,
        },
      ],
      active_connection_id: "upgrade-type-postgres",
      audit_log: [
        {
          id: "upgrade-audit",
          timestamp: createdAt,
          type: "query_execution",
          action: "query",
          target: "upgrade-type-postgres",
          user: ADMIN_EMAIL,
          result: "success",
        },
      ],
      threshold_config: [
        { metric: "cacheHitRatio", warning: 91, critical: 81, direction: "below", label: "Cache Hit Ratio" },
      ],
      dismissed_seeds: ["upgrade-dismissed"],
      favorite_connections: ["upgrade-type-postgres", "upgrade-type-mysql"],
      connection_order: adminConnections.map((each) => each.id),
      connection_groups: [
        { id: "upgrade-group", name: "upgrade group", collapsed: false, connectionIds: ["upgrade-type-postgres"] },
      ],
    };
    for (const [collection, data] of Object.entries(settings)) {
      // oxlint-disable-next-line no-await-in-loop -- one collection after another, as the client writes them.
      await put(admin, collection, data);
    }
    // One policy for the deployment, or up to 2.9.0, which has no such route, a collection of the admin.
    if ((await call("GET", "/api/masking-policy", { cookie: admin })).status === 404) {
      await put(admin, "masking_config", MASKING_RULES);
    } else {
      const saved = await call("PUT", "/api/masking-policy", { cookie: admin, body: { policy: MASKING_RULES } });
      expectStatus(saved, 200, "PUT /api/masking-policy");
    }

    // Accounts: created, a confirmed factor, a pending enrolment, a disabled one.
    for (const account of Object.values(ACCOUNTS)) {
      // oxlint-disable-next-line no-await-in-loop -- each account is created before the next.
      const created = await call("POST", "/api/admin/accounts", {
        cookie: admin,
        body: { email: account.email, password: passwordOf(account), role: "user" },
      });
      expectStatus(created, 201, `creating ${account.email}`);
    }
    const totpSession = await session(ACCOUNTS.totp.email, ACCOUNTS.totp.password);
    const begun = await call("POST", "/api/auth/totp", {
      cookie: totpSession,
      body: { action: "begin", password: passwordOf(ACCOUNTS.totp) },
    });
    expectStatus(begun, 200, "the TOTP enrolment");
    const totpSecret = remember(stringOf(objectOf(begun.body, "the TOTP enrolment").secret, "the TOTP secret"));
    remember(stringOf(objectOf(begun.body, "the TOTP enrolment").otpauthUrl, "the TOTP otpauth URL"));
    expectStatus(
      await call("POST", "/api/auth/totp", {
        cookie: totpSession,
        body: { action: "confirm", code: totpCode(totpSecret, Date.now() / 1000) },
      }),
      200,
      "the TOTP confirmation",
    );
    const pendingSession = await session(ACCOUNTS.pending.email, ACCOUNTS.pending.password);
    const pendingBegun = await call("POST", "/api/auth/totp", {
      cookie: pendingSession,
      body: { action: "begin", password: passwordOf(ACCOUNTS.pending) },
    });
    expectStatus(pendingBegun, 200, "the pending TOTP enrolment");
    remember(stringOf(objectOf(pendingBegun.body, "the pending TOTP enrolment").secret, "the pending TOTP secret"));
    remember(
      stringOf(objectOf(pendingBegun.body, "the pending TOTP enrolment").otpauthUrl, "the pending TOTP otpauth URL"),
    );
    expectStatus(
      await call("PATCH", `/api/admin/accounts/${encodeURIComponent(ACCOUNTS.disabled.email)}`, {
        cookie: admin,
        body: { disabled: true },
      }),
      200,
      "disabling an account",
    );

    // The second user's own connections.
    const user = await session(USER_EMAIL, USER_PASSWORD);
    const userConnections: StoredConnection[] = [
      {
        id: "upgrade-user-postgres",
        name: "user postgres",
        type: "postgres",
        host: "user-pg.upgrade.invalid",
        port: 5432,
        user: "user_login",
        password: mint(),
        database: "user_db",
        createdAt,
      },
      {
        id: "upgrade-user-mysql",
        name: "user mysql",
        type: "mysql",
        host: "user-my.upgrade.invalid",
        port: 3306,
        user: "user_login",
        password: mint(),
        database: "user_db",
        createdAt,
        sshTunnel: {
          enabled: true,
          host: "bastion.upgrade.invalid",
          port: 22,
          username: "tunnel",
          authMethod: "password",
          password: mint(),
        },
      },
    ];
    await put(user, "connections", userConnections);

    // One MCP token for the admin, within ten minutes of the sign-in.
    const minted = await call("POST", "/api/mcp/token", { cookie: admin, body: {} });
    expectStatus(minted, 200, "POST /api/mcp/token");
    const mcpToken = remember(stringOf(objectOf(minted.body, "POST /api/mcp/token").token, "the MCP token"));
    const releasedTools = await mcpTools(mcpToken);
    if (releasedTools.status !== 200 || releasedTools.tools === 0) {
      throw new Error(
        `the released server's own token listed ${releasedTools.tools} tool(s), status ${releasedTools.status}`,
      );
    }

    // What the released server answers, captured before it stops.
    // The candidate serves the masking rules as the deployment's policy, which readEqual compares by itself.
    const { masking_config: _maskingRules, ...adminData } = await storage(admin);
    const userData = await storage(user);
    const adminManifest = manifestOf(adminConnections, secrets);
    const userManifest = manifestOf(userConnections, secrets);
    const manifest = [...adminManifest, ...userManifest];
    report("R1 the released server reads back every secret the seed sent", [
      ...secretHashProblems(storedConnectionsOf(adminData.connections, "the admin's connections"), adminManifest),
      ...secretHashProblems(storedConnectionsOf(userData.connections, "the user's connections"), userManifest),
    ]);
    const typeIds = new Set(
      seed.connections.filter((each) => each.id.startsWith("upgrade-type-")).map((each) => each.type),
    );
    note(
      `seeded ${typeIds.size} type ids of ${BASE_REF}, ${adminConnections.length} admin and ${userConnections.length} user connections, ${manifest.length} secret values`,
    );

    const opens: Baseline["opens"] = [];
    for (const each of FILE_CONNECTIONS) {
      const id = `upgrade-type-${each.type}`;
      // oxlint-disable-next-line no-await-in-loop -- one connection after another.
      opens.push({ id, sql: each.read, rows: await rowsOf(admin, connectionOf(adminData, id), each.read) });
    }
    for (const [id, sql] of Object.entries(SAMPLE_READS)) {
      // oxlint-disable-next-line no-await-in-loop -- one connection after another.
      opens.push({ id, sql, rows: await rowsOf(admin, connectionOf(adminData, id), sql) });
    }
    const accounts = await call("GET", "/api/admin/accounts", { cookie: admin });
    expectStatus(accounts, 200, "GET /api/admin/accounts");
    return {
      admin: adminData,
      user: userData,
      accounts: accounts.body,
      manifest,
      adminManifest: adminManifest.length,
      userManifest: userManifest.length,
      opens,
      mcpToken,
      adminCookie: admin,
      adminPassword: password,
      totpSecret,
    };
  } catch (error) {
    throw new Error(`${errorMessage(error)}\n${tail(server)}`, { cause: error });
  } finally {
    await server.stop();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The candidate

function candidateEnvironment(extra: Record<string, string> = {}): Environment {
  return { ...sharedEnvironment(), LIBREDB_BUNDLED_PROVIDERS_DIR: path.join(CANDIDATE_DIR, "providers"), ...extra };
}

/** Reads both owners and checks them against the released capture; answers the admin's data. */
async function readEqual(name: string, baseline: Baseline, server: Server): Promise<Record<string, unknown>> {
  const admin = await session(ADMIN_EMAIL, baseline.adminPassword);
  const user = await session(USER_EMAIL, USER_PASSWORD);
  const adminData = await storage(admin);
  const userData = await storage(user);
  report(`${name}: every collection of both owners keeps its count, ids and fields`, [
    ...collectionProblems(baseline.admin, adminData).map((each) => `admin ${each}`),
    ...collectionProblems(baseline.user, userData).map((each) => `user ${each}`),
  ]);
  const adminPolicy = await maskingPolicy(admin);
  const userPolicy = await maskingPolicy(user);
  report(`${name}: the admin's masking rules are the policy of both owners`, [
    ...maskingPolicyProblems(MASKING_RULES, adminPolicy).map((each) => `admin ${each}`),
    ...maskingPolicyProblems(MASKING_RULES, userPolicy).map((each) => `user ${each}`),
  ]);
  report(`${name}: every secret hashes to the manifest`, [
    ...secretHashProblems(
      [
        ...storedConnectionsOf(adminData.connections, "the admin's connections"),
        ...storedConnectionsOf(userData.connections, "the user's connections"),
      ],
      baseline.manifest,
    ),
  ]);
  report(`${name}: the log names no secret it could not read`, logProblems(server.output()));
  return adminData;
}

async function checkFirstStart(baseline: Baseline, before: StoreRows, state: EnvelopeState): Promise<void> {
  const server = start("candidate-first", CANDIDATE_DIR, candidateEnvironment());
  try {
    await ready(server);
    // Before any save: the store is as the released server left it.
    const untouched = await readStore();
    const was = allEnvelopes(before);
    const now = allEnvelopes(untouched);
    report("E1 before the first save every sealed value is as the released server left it", [
      ...(now.v1 === was.v1 && now.v2 === was.v2
        ? []
        : [`v1 ${was.v1} and v2 ${was.v2} value(s) before, v1 ${now.v1} and v2 ${now.v2} now`]),
    ]);

    // A cookie the released server issued: accepted, or one redirect to the login page.
    const old = await call("GET", "/", { cookie: baseline.adminCookie });
    const oldProblems: string[] = [];
    if (old.status >= 300 && old.status < 400) {
      const location = old.headers.get("location") ?? "";
      const target = new URL(location, ORIGIN);
      if (!target.pathname.startsWith("/login")) oldProblems.push(`redirected to ${target.pathname}`);
      const next = await call("GET", `${target.pathname}${target.search}`, { cookie: baseline.adminCookie });
      if (next.status !== 200) oldProblems.push(`the login page answered ${next.status}`);
      note(`a ${BASE_REF} session cookie is answered with one redirect to ${target.pathname}`);
    } else if (old.status === 200) {
      note(`a ${BASE_REF} session cookie is accepted`);
    } else oldProblems.push(`GET / answered ${old.status}`);
    report(
      "A1 a session cookie the released server issued is accepted or redirected once to the login page",
      oldProblems,
    );

    await readEqual("C1 first read", baseline, server);
    // The store opens at its first request, so the warning is read after one: the line of a store that still accepts
    // version 1, or of one that retired it, logged once and the other never.
    const warnings = envelopeWarnings(server.output());
    const expected =
      state === "v1-accepted" ? { v1Accepted: 1, retiredInStore: 0 } : { v1Accepted: 0, retiredInStore: 1 };
    report(
      `E2 the ${state === "v1-accepted" ? "version 1 accepted" : "version 1 retired"} warning is logged once and the other never`,
      warnings.v1Accepted === expected.v1Accepted && warnings.retiredInStore === expected.retiredInStore
        ? []
        : [`logged ${JSON.stringify(warnings)}, expected ${JSON.stringify(expected)}`],
    );

    // Accounts and roles.
    const admin = await session(ADMIN_EMAIL, baseline.adminPassword);
    const accountProblems: string[] = [];
    const adminList = await call("GET", "/api/admin/accounts", { cookie: admin });
    if (adminList.status !== 200) accountProblems.push(`the admin route answered ${adminList.status} for the admin`);
    else {
      accountProblems.push(
        ...collectionProblems(
          { accounts: accountList(baseline.accounts, "the released server's account list") },
          { accounts: accountList(adminList.body, "the candidate's account list") },
        ),
      );
    }
    for (const [email, password] of [
      [USER_EMAIL, USER_PASSWORD],
      [ACCOUNTS.created.email, ACCOUNTS.created.password],
      [ACCOUNTS.pending.email, ACCOUNTS.pending.password],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one account after another.
      const cookie = await session(email, password);
      // oxlint-disable-next-line no-await-in-loop -- one account after another.
      const denied = await call("GET", "/api/admin/accounts", { cookie });
      if (denied.status !== 403) accountProblems.push(`the admin route answered ${denied.status} for ${email}`);
    }
    report("A2 each password account signs in with its role (admin 200, user 403 on the admin route)", accountProblems);

    const withoutCode = await signIn(ACCOUNTS.totp.email, ACCOUNTS.totp.password);
    const withCode = await signIn(
      ACCOUNTS.totp.email,
      ACCOUNTS.totp.password,
      totpCode(baseline.totpSecret, Date.now() / 1000),
    );
    report("A3 the TOTP account asks for a code and completes with one computed from the seeded secret", [
      ...(withoutCode.status === 401 && isObject(withoutCode.body) && withoutCode.body.mfaRequired === true
        ? []
        : [`without a code: ${withoutCode.status} ${JSON.stringify(withoutCode.body)}`]),
      ...(withCode.status === 200 ? [] : [`with the code: ${withCode.status} ${JSON.stringify(withCode.body)}`]),
    ]);
    const disabled = await signIn(ACCOUNTS.disabled.email, ACCOUNTS.disabled.password);
    report("A4 the disabled account is refused", disabled.status === 401 ? [] : [`answered ${disabled.status}`]);

    const after = await readStore();
    const pendingRow = after.accounts.find((row) => row.email === ACCOUNTS.pending.email);
    report("A5 the pending enrolment is still pending", [
      ...(pendingRow?.totpPending ? [] : ["totp_pending is empty"]),
      ...(pendingRow?.totpSecret ? ["totp_secret is set"] : []),
    ]);
    report("A6 the account rows keep their count and each password hash byte for byte after the sign-ins", [
      ...(after.accounts.length === before.accounts.length
        ? []
        : [`${before.accounts.length} account row(s) before, ${after.accounts.length} after`]),
      ...before.accounts
        .filter((row) => after.accounts.find((each) => each.email === row.email)?.passwordHash !== row.passwordHash)
        .map((row) => `${row.email} password_hash changed`),
    ]);

    const tools = await mcpTools(baseline.mcpToken);
    report(
      "A7 the MCP token minted on the released server lists tools",
      tools.status === 200 && tools.tools > 0 ? [] : [`status ${tools.status}, ${tools.tools} tool(s)`],
    );

    // Connections open.
    const adminData = await storage(admin);
    report(
      "O1 each file connection and both samples answer Test Connection and their known rows",
      await openProblems(baseline),
    );

    const managed = await call("GET", "/api/connections/managed", { cookie: admin });
    const listed = managedConnections(managed.body)
      .map((each) => each.id)
      .sort();
    report(
      "O2 both samples and the editable seed are listed",
      JSON.stringify(listed) ===
        JSON.stringify(["seed:libredb-embedded-sample", "seed:sqlite-embedded-sample", "seed:upgrade-editable"])
        ? []
        : [`listed ${JSON.stringify(listed)}`],
    );
    const engines = await call("GET", "/api/engines", { cookie: admin });
    note(`the engine catalog answered ${engines.status} with ${engineCount(engines.body)} engine(s)`);

    // One save of the unchanged list, then the envelope moved for that owner only.
    await put(admin, "connections", adminData.connections);
    const saved = await readStore();
    const adminEnvelopes = ownerEnvelopes(saved, ADMIN_EMAIL);
    const userEnvelopes = ownerEnvelopes(saved, USER_EMAIL);
    note(
      `after the save: admin v1 ${adminEnvelopes.v1} v2 ${adminEnvelopes.v2} (manifest ${baseline.adminManifest}), user v1 ${userEnvelopes.v1} v2 ${userEnvelopes.v2} (manifest ${baseline.userManifest})`,
    );
    const userBefore = ownerEnvelopes(before, USER_EMAIL);
    report(
      "E3 after one save of the unchanged list every sealed value of that owner is version 2, and the other owner's are as before",
      [
        ...(adminEnvelopes.v1 === 0 ? [] : [`${adminEnvelopes.v1} admin value(s) still version 1`]),
        ...(adminEnvelopes.v2 >= baseline.adminManifest
          ? []
          : [`${adminEnvelopes.v2} admin value(s) version 2, manifest ${baseline.adminManifest}`]),
        ...(userEnvelopes.v1 === userBefore.v1 && userEnvelopes.v2 === userBefore.v2
          ? []
          : [
              `the user saved nothing, and holds v1 ${userEnvelopes.v1} and v2 ${userEnvelopes.v2} value(s), v1 ${userBefore.v1} and v2 ${userBefore.v2} before`,
            ]),
      ],
    );
    await readEqual("C2 read after the save", baseline, server);
  } catch (error) {
    report("the candidate's first start", [`${errorMessage(error)}\n${tail(server)}`]);
  } finally {
    await server.stop();
  }
}

/** Opens each file connection and both samples on the running candidate, as the admin stored them. */
async function openProblems(baseline: Baseline): Promise<string[]> {
  const admin = await session(ADMIN_EMAIL, baseline.adminPassword);
  const adminData = await storage(admin);
  const problems: string[] = [];
  for (const each of baseline.opens) {
    const connection = connectionOf(adminData, each.id);
    // oxlint-disable-next-line no-await-in-loop -- one connection after another.
    const tested = await call("POST", "/api/db/test-connection", { cookie: admin, body: { connection } });
    if (tested.status !== 200 || !(isObject(tested.body) && tested.body.success === true)) {
      problems.push(`${each.id} Test Connection answered ${tested.status} ${JSON.stringify(tested.body)}`);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one connection after another.
    const rows = await rowsOf(admin, connection, each.sql).catch((error: Error) => `error: ${error.message}`);
    if (rows !== each.rows) problems.push(`${each.id} answered ${rows}, the released server ${each.rows}`);
  }
  return problems;
}

function engineCount(body: unknown): number {
  if (Array.isArray(body)) return body.length;
  if (isObject(body)) {
    const engines = body.engines;
    if (Array.isArray(engines)) return engines.length;
    if (isObject(engines)) return Object.keys(engines).length;
  }
  return 0;
}

async function checkReseal(baseline: Baseline, state: EnvelopeState): Promise<void> {
  const before = await readStore();
  const sealed = allEnvelopes(before);
  const factors =
    before.accounts.filter((row) => row.totpSecret).length + before.accounts.filter((row) => row.totpPending).length;
  const server = start("candidate-reseal", CANDIDATE_DIR, candidateEnvironment({ STORAGE_ENCRYPTION_RESEAL: "true" }));
  try {
    await ready(server);
    if (state === "v1-retired") {
      // A store that retired version 1 at its creation: the re-seal finds nothing to do, and says so.
      const after = await readStore();
      report("E4 the re-sealing start on a store that retired version 1 already reports so and changes nothing", [
        ...(resealAlreadyRetired(server.output()) ? [] : ["no line says version 1 was retired already"]),
        ...(resealReport(server.output()) === null ? [] : ["the log reports a re-seal and a backup"]),
        ...(JSON.stringify(connectionRows(after)) === JSON.stringify(connectionRows(before))
          ? []
          : ["a stored connections row changed"]),
        ...(after.meta?.credential_envelope === "v2"
          ? []
          : [`storage_meta credential_envelope is ${after.meta?.credential_envelope}`]),
      ]);
      note("E5 not asked: nothing was re-sealed on a store that retired version 1 at its creation");
      await readEqual("C3 read after the re-sealing start", baseline, server);
      return;
    }
    const reseal = resealReport(server.output());
    if (reseal === null) {
      report("E4 the re-sealing start reports its backup and counts", ["no re-seal line in the log"]);
      return;
    }
    note(
      `re-seal: re-sealed ${reseal.resealed}, kept ${reseal.kept}; the store held ${sealed.v1} v1 and ${sealed.v2} v2 values; the manifest names ${baseline.manifest.length} connection secrets and the accounts ${factors} factors`,
    );
    const after = await readStore();
    const backupProblems: string[] = [];
    if (STORE_KIND === "sqlite") {
      if (!existsSync(reseal.backup)) backupProblems.push(`the backup ${reseal.backup} does not exist`);
      else if ((statSync(reseal.backup).mode & 0o777) !== (statSync(STORE_PATH).mode & 0o777)) {
        backupProblems.push("the backup's permission bits differ from the store's");
      }
    } else note(`the PostgreSQL backup is ${reseal.backup}`);
    report("E4 the re-sealing start backs up the store and seals every value, the second user's included", [
      ...(reseal.resealed + reseal.kept === sealed.v1 + sealed.v2
        ? []
        : [
            `re-sealed ${reseal.resealed} plus kept ${reseal.kept} is not the ${sealed.v1 + sealed.v2} sealed values the store held`,
          ]),
      ...reseal.leftLines,
      ...backupProblems,
      ...(allEnvelopes(after).v1 === 0 ? [] : [`${allEnvelopes(after).v1} value(s) still version 1`]),
      ...(ownerEnvelopes(after, USER_EMAIL).v2 >= baseline.userManifest
        ? []
        : ["the second user's values are not all version 2"]),
      ...(after.meta?.credential_envelope === "v2"
        ? []
        : [`storage_meta credential_envelope is ${after.meta?.credential_envelope}`]),
    ]);
    // A value sealed beyond the manifest is a field the released version kept in the clear and the candidate seals:
    // expected only for the PostgreSQL record that carries fields only other engines declare.
    const extra = sealedBeyondManifest(
      before.userStorage
        .filter((row) => row.collection === "connections")
        .flatMap((row) => storedConnectionsOf(JSON.parse(row.data), `the stored connections of ${row.userId}`)),
      baseline.manifest,
    );
    note(`E5 sealed beyond the manifest: ${extra.length} value(s): ${extra.join(", ") || "none"}`);
    report(
      "E5 the re-sealed and kept values number the manifest's secrets, the stored factors and the other engines' fields the candidate seals",
      [
        ...(reseal.resealed + reseal.kept === baseline.manifest.length + factors + extra.length
          ? []
          : [
              `${reseal.resealed + reseal.kept} values, the manifest ${baseline.manifest.length}, ${factors} factors, ${extra.length} more`,
            ]),
        ...extra
          .filter((place) => !place.startsWith("upgrade-kind-other-engines-fields "))
          .map((place) => `${place} sealed`),
      ],
    );
    await readEqual("C3 read after the re-seal", baseline, server);
  } catch (error) {
    report("the re-sealing start", [`${errorMessage(error)}\n${tail(server)}`]);
  } finally {
    await server.stop();
  }
}

async function checkRequireV2(baseline: Baseline): Promise<void> {
  const server = start(
    "candidate-require-v2",
    CANDIDATE_DIR,
    candidateEnvironment({ STORAGE_ENCRYPTION_REQUIRE_V2: "true" }),
  );
  try {
    await ready(server);
    report("E6 the server starts with STORAGE_ENCRYPTION_REQUIRE_V2=true", []);
    await readEqual("C4 read under STORAGE_ENCRYPTION_REQUIRE_V2", baseline, server);
    const totp = await signIn(
      ACCOUNTS.totp.email,
      ACCOUNTS.totp.password,
      totpCode(baseline.totpSecret, Date.now() / 1000),
    );
    report(
      "A8 the TOTP account completes its sign-in on the re-sealed factor",
      totp.status === 200 ? [] : [`answered ${totp.status}`],
    );
    report("O3 each file connection and both samples answer again after the restarts", await openProblems(baseline));
  } catch (error) {
    report("the start that requires version 2", [`${errorMessage(error)}\n${tail(server)}`]);
  } finally {
    await server.stop();
  }
}

/** Leg Y1: the candidate started exactly as the YunoHost unit starts it, on a copy of the released directory. */
async function checkYunohost(envFile: string, dataDir: string): Promise<void> {
  const port = Number(YUNOHOST_PORT ?? PORT + 3);
  const assigned = yunohostEnvironment(readFileSync(envFile, "utf8"), {
    PORT: String(port),
    DATA_DIR: dataDir,
    JWT_SECRET: String(JWT_SECRET),
  });
  // The unit runs the server in production; a conf/env that says otherwise is not the unit this leg rehearses.
  const nodeEnv = assigned.NODE_ENV;
  if (nodeEnv !== "production") throw new Error(`conf/env sets NODE_ENV to ${nodeEnv}, not production`);
  const environment: Environment = {
    PATH: process.env.PATH ?? "",
    HOME: SCRATCH_HOME,
    ...assigned,
    NODE_ENV: nodeEnv,
  };
  const server = start("yunohost", CANDIDATE_DIR, environment, port, path.join(CANDIDATE_DIR, "server.js"));
  try {
    await ready(server);
    report("Y1 health answers 200", []);
    const admin = await session(ADMIN_EMAIL, adminPassword(dataDir), undefined, port);
    const engines = await call("GET", "/api/engines", { cookie: admin, port });
    const count = engineCount(engines.body);
    note(`Y1 the engine catalog answered ${engines.status} with ${count} engine(s)`);
    report("Y1 the engine catalog is not empty", count > 0 ? [] : [`${count} engine(s)`]);
    const data = await storage(admin, port);
    const unserved = logProblems(server.output()).filter((line) => line.includes("(engine-unserved)"));
    const unservedFields = unserved.join(" ").match(/\(engine-unserved\)/g)?.length ?? 0;
    note(
      `Y1 ${arrayOf(data.connections, "the stored connections").length} stored connection(s) returned; ${unservedFields} field(s) logged as engine-unserved`,
    );
    report(
      "Y1 stored connections read without engine-unserved",
      unserved.length === 0 ? [] : [`${unservedFields} field(s) engine-unserved`],
    );
    const managed = await call("GET", "/api/connections/managed", { cookie: admin, port });
    const listed = managedConnections(managed.body).map((each) => each.id);
    note(`Y1 the managed listing answered ${managed.status} with ${JSON.stringify(listed)}`);
    report(
      "Y1 both samples are listed",
      listed.includes("seed:sqlite-embedded-sample") && listed.includes("seed:libredb-embedded-sample")
        ? []
        : [`listed ${JSON.stringify(listed)}`],
    );
    const providersLine = server
      .output()
      .split("\n")
      .find((line) => line.includes("No bundled providers directory is set"));
    note(
      `Y1 the log ${providersLine === undefined ? "does not say" : "says"} that no bundled providers directory is set`,
    );
  } catch (error) {
    report("Y1 the candidate started as the YunoHost unit starts it", [`${errorMessage(error)}\n${tail(server)}`]);
  } finally {
    await server.stop();
  }
}

// ---------------------------------------------------------------------------------------------------------------

if (existsSync(DATA_DIR) && readdirSync(DATA_DIR).length > 0) throw new Error(`${DATA_DIR} is not empty`);
mkdirSync(DATA_DIR, { recursive: true });
for (const [label, dir] of [
  ["released", BASE_DIR],
  ["candidate", CANDIDATE_DIR],
] as const) {
  note(`${label} payload ${dir} BUILD_ID ${readFileSync(path.join(dir, ".next", "BUILD_ID"), "utf8").trim()}`);
}
note(`key source ${KEY_SOURCE}, store ${STORE_KIND}, port ${PORT}`);

try {
  const baseline = await seedReleased();
  const before = await readStore();
  const treeBefore = treeDigests(DATA_DIR);
  // What the released version wrote decides the envelope checks: a store written before 2.0.0 still accepts version 1
  // and holds version 1 values; one 2.0.0 or later created records version 1 as retired and holds version 2 values.
  const state = storeEnvelopeState(before.meta);
  const written = state === "v1-accepted" ? "v1" : "v2";
  const otherVersion = written === "v1" ? "v2" : "v1";
  note(
    `the released store ${state === "v1-accepted" ? "still accepts version 1" : "retired version 1 at its creation"}`,
  );
  const beyond = (owner: string): string[] => sealedBeyondManifest(ownerConnections(before, owner), baseline.manifest);
  const ownerProblems = (owner: string, label: string, manifest: number): string[] => {
    const count = ownerEnvelopes(before, owner)[written];
    const expected = manifest + beyond(owner).length;
    return count === expected
      ? []
      : [`${label}: ${count} ${written} value(s), the manifest ${manifest} and ${beyond(owner).length} beyond it`];
  };
  report(`E0 the released server sealed every secret it stored as ${written}`, [
    ...(allEnvelopes(before)[otherVersion] === 0
      ? []
      : [`${allEnvelopes(before)[otherVersion]} value(s) ${otherVersion}`]),
    ...ownerProblems(ADMIN_EMAIL, "admin", baseline.adminManifest),
    ...ownerProblems(USER_EMAIL, "user", baseline.userManifest),
    // A value sealed beyond the manifest is a field the released version keeps sealed though the seed's tables do not
    // call it secret: expected only for the PostgreSQL record that carries fields only other engines declare.
    ...[...beyond(ADMIN_EMAIL), ...beyond(USER_EMAIL)]
      .filter((place) => !place.startsWith("upgrade-kind-other-engines-fields "))
      .map((place) => `${place} sealed`),
  ]);
  const yunohostDir = `${DATA_DIR}-yunohost`;
  if (YUNOHOST_ENV_FILE !== undefined) cpSync(DATA_DIR, yunohostDir, { recursive: true, preserveTimestamps: true });

  await checkFirstStart(baseline, before, state);
  await checkReseal(baseline, state);
  await checkRequireV2(baseline);

  const changes = treeDiff(treeBefore, treeDigests(DATA_DIR));
  const kept = ["auth-bootstrap.json", "sample-employees.db", "sample.libredb"].filter((file) => treeBefore.has(file));
  report("D1 the bootstrap file, both sample files and opcua-pki are byte-equal", [
    ...[...changes.changed, ...changes.removed].filter((file) => kept.includes(file) || file.startsWith("opcua-pki")),
    ...(treeBefore.has("sample-employees.db") && treeBefore.has("sample.libredb")
      ? []
      : ["a sample file was never written"]),
  ]);
  note(`D2 files before: ${[...treeBefore.keys()].sort().join(", ")}`);
  note(
    `D2 changed: ${changes.changed.join(", ") || "none"}; added: ${changes.added.join(", ") || "none"}; removed: ${changes.removed.join(", ") || "none"}`,
  );

  if (YUNOHOST_ENV_FILE !== undefined) await checkYunohost(YUNOHOST_ENV_FILE, yunohostDir);
} catch (error) {
  report("the rehearsal", [errorMessage(error)]);
}
process.exit(failed === 0 ? 0 : 1);

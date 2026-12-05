/**
 * Snowflake's record over scripted transports: the open's order and its two statements, the cautions Test
 * Connection's check answers, the runs in flight on every exit, the close's cancels, the result mapping and the
 * surface reads. No socket and no real timer: the transports are the scripted ones and every deadline is a test
 * deadline, fired by the test.
 *
 * Ported by title from the legacy provider test (tests/unit/db/snowflake/provider.test.ts at fd6431523), each over the
 * implementation through `legacyView` in place of the provider class, and over the served record where Studio's host
 * checks the request first. The titles about the class's own state (a second connect() on one instance, a call on an
 * unconnected instance) are gone with the class: Studio's host opens one session per open and calls nothing on a
 * session it has not opened. The titles about the capabilities, the labels and the object kinds are the manifest's
 * (manifest.test.ts), the grammar titles the grammar's (grammar.test.ts), and the title that read core's required
 * secret rule against the open is core's, which reads the manifest's field rules.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { KeyObject } from "node:crypto";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import { SNOWFLAKE_FIELD_SENTENCES } from "../../src/account-host";
import { SNOWFLAKE_TOKEN_SENTENCES } from "../../src/auth";
import { SNOWFLAKE_ERROR_SENTENCES } from "../../src/errors";
import { SNOWFLAKE_INTROSPECT_SENTENCES } from "../../src/introspect";
import { SNOWFLAKE_MONITORING_SENTENCES } from "../../src/monitoring";
import { SNOWFLAKE_PROVIDER_SENTENCES, type SnowflakeSession, snowflakeProviderImpl } from "../../src/provider";
import { SNOWFLAKE_ROWS_SENTENCES } from "../../src/rows";
import { SNOWFLAKE_QUERY_TAGS, SNOWFLAKE_ROLE_CHECK_SQL, SNOWFLAKE_STATEMENT_SENTENCES } from "../../src/statements";
import { failureAnswer, handleAnswer, resultAnswer } from "../helpers/answers";
import { KEY_TEST_PASSPHRASE, pbes2Pbkdf2Pem, pkcs8Pem, rsaKey } from "../helpers/keys";
import {
  deferredAnswer,
  fakeClock,
  type RecordedRequest,
  type ScriptedAnswer,
  scriptedTransports,
  testDeps,
} from "../helpers/scripted-transports";
import { kindOf, type LegacyView, legacyView, served } from "../helpers/served";
import { CANCEL, roleAnswer, STATUS, SUBMIT, tick } from "../helpers/statements";

const KEY = rsaKey();
const PEM = pkcs8Pem(KEY);
const HOST = "myorg-myacct.snowflakecomputing.com";
const HANG: ScriptedAnswer = { hang: true };
const CONFIRMED: ScriptedAnswer = { status: 200, json: { code: "000604", message: "SQL execution canceled" } };
const WAREHOUSE_COLUMNS = ["name", "state", "size", "auto_resume"].map((name) => ({ name, type: "text" }));

const warehouses = (...rows: (string | null)[][]): ScriptedAnswer => resultAnswer({ columns: WAREHOUSE_COLUMNS, rows });
const RUNNING = warehouses(["STUDIO_WH", "STARTED", "X-Small", "true"]);
/** The role check answered with the configured role and no secondary roles. */
const ROLE_OK = roleAnswer("STUDIO_RO");
/** An unsigned JWT in a key-pair JWT's shape: its `iss` names the key's fingerprint. */
const KEY_PAIR_JWT = [{ alg: "RS256" }, { iss: "MYORG-MYACCT.STUDIO_SVC.SHA256:abc=", sub: "MYORG-MYACCT.STUDIO_SVC" }]
  .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
  .concat("c2ln")
  .join(".");

/** The connection's fields, as the dialog writes them; an override of `undefined` leaves the field out. */
function connection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    host: "myorg-myacct",
    user: "studio_svc",
    role: "STUDIO_RO",
    warehouse: "STUDIO_WH",
    authMethod: "keypair",
    privateKey: PEM,
    ...overrides,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

interface Built {
  readonly view: LegacyView;
  readonly record: ProviderImpl<unknown>;
  readonly transports: ReturnType<typeof scriptedTransports>;
  readonly deps: ReturnType<typeof testDeps>;
  readonly clock: ReturnType<typeof fakeClock>;
}

const built: Built[] = [];

interface BuildOptions {
  /** Through the served record, as Studio's host calls it; absent, the implementation itself. */
  readonly served?: boolean;
  readonly statementTimeoutMs?: number;
}

function build(overrides: Record<string, unknown> = {}, options: BuildOptions = {}): Built {
  const transports = scriptedTransports();
  const clock = fakeClock();
  const deps = testDeps(transports, clock);
  const impl = snowflakeProviderImpl(deps) as ProviderImpl<unknown>;
  const record = options.served === true ? served(impl) : impl;
  const view = legacyView(record, {
    connection: connection(overrides),
    ...(options.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: options.statementTimeoutMs }),
  });
  const entry = { view, record, transports, deps, clock };
  built.push(entry);
  return entry;
}

/**
 * A session opened over the connect answer given (a running warehouse by default) and the role check's answer (the
 * configured role by default), its requests cleared.
 */
async function connected(
  overrides: Record<string, unknown> = {},
  answer: ScriptedAnswer = RUNNING,
  check: ScriptedAnswer = ROLE_OK,
  options: BuildOptions = {},
): Promise<Built> {
  const entry = build(overrides, options);
  entry.transports.answer(SUBMIT, answer, check);
  await entry.view.connect();
  entry.transports.requests.splice(0);
  return entry;
}

/** The runs the open session counts, read from its own statements. */
const runsInFlight = (entry: Built): number => (entry.view.handle() as SnowflakeSession).statements.runsInFlight();

/** Fires every deadline asked for, again and again, until `promise` settles. */
async function settle(entry: Built, promise: Promise<unknown>): Promise<void> {
  let settled = false;
  const done = promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let round = 0; round < 50; round += 1) {
    if (settled) break;
    entry.deps.deadlines.requested.forEach((_, index) => entry.deps.deadlines.fire(index));
    // oxlint-disable-next-line no-await-in-loop -- each round lets the runs react before the next fire.
    await tick();
  }
  await done;
}

afterEach(async () => {
  // Every session ends its runs before the next test.
  for (const entry of built.splice(0)) {
    // oxlint-disable-next-line no-await-in-loop -- each session releases its permits before the next.
    await settle(entry, entry.view.disconnect());
  }
});

const bodyOf = (request: RecordedRequest): Record<string, unknown> => JSON.parse(request.body ?? "{}");
const submits = (entry: Built): RecordedRequest[] =>
  entry.transports.requests.filter((r) => r.method === "POST" && new URL(r.url).pathname === "/api/v2/statements");
const cancels = (entry: Built): RecordedRequest[] => entry.transports.requests.filter((r) => r.url.endsWith("/cancel"));

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** The outcome of a call that is left running, so the test can act while it is in flight. */
function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

let handles = 0;
const nextHandle = (): string => `019c06a4-0000-df4f-0000-${String((handles += 1)).padStart(12, "0")}`;

describe("the open validates the configuration before any socket", () => {
  const cases: readonly (readonly [string, Record<string, unknown>, string])[] = [
    ["an empty account", { host: "" }, SNOWFLAKE_FIELD_SENTENCES.accountEmpty],
    ["no account", { host: undefined }, SNOWFLAKE_FIELD_SENTENCES.accountEmpty],
    [
      "a refused account form",
      { host: "jdbc:snowflake://myorg-myacct.snowflakecomputing.com" },
      SNOWFLAKE_FIELD_SENTENCES.accountFormat,
    ],
    ["an empty user", { user: "  " }, SNOWFLAKE_FIELD_SENTENCES.userEmpty],
    ["an unknown sign-in method", { authMethod: "password" }, SNOWFLAKE_FIELD_SENTENCES.method],
    ["no key under keypair", { privateKey: "" }, SNOWFLAKE_FIELD_SENTENCES.keyEmpty],
    ["no token under pat", { authMethod: "pat", password: "" }, SNOWFLAKE_FIELD_SENTENCES.tokenEmpty],
    ["a key of only whitespace", { privateKey: "   " }, SNOWFLAKE_FIELD_SENTENCES.keyEmpty],
    [
      "a key under an absent method that is absent",
      { authMethod: undefined, privateKey: undefined },
      SNOWFLAKE_FIELD_SENTENCES.keyEmpty,
    ],
    ["a token of only whitespace", { authMethod: "pat", password: " \n" }, SNOWFLAKE_FIELD_SENTENCES.tokenEmpty],
    ["an absent token", { authMethod: "pat", password: undefined }, SNOWFLAKE_FIELD_SENTENCES.tokenEmpty],
    [
      "a key-pair JWT as the token",
      { authMethod: "pat", password: KEY_PAIR_JWT },
      SNOWFLAKE_TOKEN_SENTENCES.keyPairJwt,
    ],
    ["a token past the bound", { authMethod: "pat", password: "a".repeat(100_000) }, SNOWFLAKE_TOKEN_SENTENCES.tooLong],
    ["a non-Latin-1 token", { authMethod: "pat", password: "abcé中" }, SNOWFLAKE_TOKEN_SENTENCES.badCharacters],
    ["an empty role", { role: "" }, SNOWFLAKE_FIELD_SENTENCES.roleEmpty],
    ["no role", { role: undefined }, SNOWFLAKE_FIELD_SENTENCES.roleEmpty],
  ];
  for (const [label, overrides, sentence] of cases) {
    test(`${label} is refused with its sentence, nothing sent and no lane built`, async () => {
      const entry = build(overrides);
      const error = await caught(entry.view.connect());
      expect(kindOf(error)).toBe("config");
      expect((error as Error).message).toBe(sentence);
      expect(entry.transports.requests).toHaveLength(0);
      expect(entry.transports.lanesBuilt()).toBe(0);
      expect(entry.view.isConnected()).toBe(false);
    });
  }

  test("the user is checked before the method, and the method before the role", async () => {
    const entry = build({ user: "", authMethod: "nope", role: "" });
    expect(((await caught(entry.view.connect())) as Error).message).toBe(SNOWFLAKE_FIELD_SENTENCES.userEmpty);
    const second = build({ authMethod: "nope", role: "" });
    expect(((await caught(second.view.connect())) as Error).message).toBe(SNOWFLAKE_FIELD_SENTENCES.method);
  });

  test("an unreadable key is refused before any socket", async () => {
    const entry = build({ privateKey: "not a key" });
    expect(kindOf(await caught(entry.view.connect()))).toBe("config");
    expect(entry.transports.requests).toHaveLength(0);
  });

  test("an open handed no egress service is refused by name before any transport is built", async () => {
    const transports = scriptedTransports();
    const view = legacyView(snowflakeProviderImpl(testDeps(transports, fakeClock())) as ProviderImpl<unknown>, {
      connection: connection(),
      socketEgress: null,
    });
    const error = await caught(view.connect());
    expect(kindOf(error)).toBe("config");
    expect((error as Error).message).toBe(SNOWFLAKE_PROVIDER_SENTENCES.noEgress);
    expect(transports.lanesBuilt()).toBe(0);
  });
});

describe("the open sends the connect statement, then the role check", () => {
  test("a configured Warehouse is read by name, tagged connect, under the surface timeout", async () => {
    const entry = build();
    entry.transports.answer(SUBMIT, RUNNING, ROLE_OK);
    await entry.view.connect();
    expect(entry.view.isConnected()).toBe(true);
    expect(entry.transports.requests).toHaveLength(2);
    const body = bodyOf(entry.transports.requests[0]);
    expect(body.statement).toBe("SHOW WAREHOUSES LIKE 'STUDIO_WH'");
    expect(body.timeout).toBe(30);
    expect(body.role).toBe("STUDIO_RO");
    expect(body.warehouse).toBe("STUDIO_WH");
    expect((body.parameters as Record<string, unknown>).query_tag).toBe(SNOWFLAKE_QUERY_TAGS.connect);
    expect(new URL(entry.transports.requests[0].url).host).toBe(HOST);
    expect(entry.transports.textOptions[0].tls).toEqual({ rejectUnauthorized: true, identity: HOST });
    expect(entry.transports.requests[0].headers["x-snowflake-authorization-token-type"]).toBe("KEYPAIR_JWT");
    // The connect statement's own deadline, the surface timeout plus the grace.
    expect(entry.deps.deadlines.requested).toContain(35_000);
    const check = bodyOf(entry.transports.requests[1]);
    expect(check.statement).toBe(SNOWFLAKE_ROLE_CHECK_SQL);
    expect(check.timeout).toBe(30);
    expect(check.role).toBe("STUDIO_RO");
    expect(check.warehouse).toBe("STUDIO_WH");
    expect((check.parameters as Record<string, unknown>).query_tag).toBe(SNOWFLAKE_QUERY_TAGS.roleCheck);
  });

  test("a quote and a backslash in Warehouse are escaped", async () => {
    const entry = build({ warehouse: "a'b\\c" });
    entry.transports.answer(SUBMIT, warehouses(), ROLE_OK);
    await entry.view.connect();
    expect(bodyOf(entry.transports.requests[0]).statement).toBe("SHOW WAREHOUSES LIKE 'a''b\\\\c'");
  });

  test("an empty Warehouse sends SHOW DATABASES LIMIT 1, then the check, neither with a warehouse field", async () => {
    const entry = build({ warehouse: "" });
    entry.transports.answer(
      SUBMIT,
      resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [["SALES"]] }),
      ROLE_OK,
    );
    await entry.view.connect();
    expect(entry.view.isConnected()).toBe(true);
    const bodies = entry.transports.requests.map(bodyOf);
    expect(bodies.map((body) => body.statement)).toEqual(["SHOW DATABASES LIMIT 1", SNOWFLAKE_ROLE_CHECK_SQL]);
    for (const body of bodies) expect(body).not.toHaveProperty("warehouse");
  });

  test("another role answered fails the open as an authentication failure and closes the session", async () => {
    const entry = build({ role: "studio_ro" });
    entry.transports.answer(SUBMIT, RUNNING, roleAnswer("STUDIO_RW"));
    const error = await caught(entry.view.connect());
    expect(kindOf(error)).toBe("authentication");
    expect((error as Error).message).toBe(SNOWFLAKE_ERROR_SENTENCES.roleMismatch("STUDIO_RW", "studio_ro"));
    expect(entry.view.isConnected()).toBe(false);
    expect(entry.transports.closedLanes).toContain(0);
  });

  test("an abort of the open while the role check runs ends the open cancelled and closes its session", async () => {
    const entry = build();
    const check = deferredAnswer();
    entry.transports.answer(SUBMIT, RUNNING, check.answer);
    entry.transports.answer(CANCEL, CONFIRMED);
    const caller = new AbortController();
    const outcome = outcomeOf(entry.view.connect(caller.signal));
    await entry.transports.received(2);
    caller.abort();
    check.resolve(ROLE_OK);
    const error = await outcome;
    expect(kindOf(error)).toBe("cancelled");
    expect(entry.view.isConnected()).toBe(false);
    expect(entry.transports.byteCloses()).toBe(1);
  });

  test("a programmatic access token is its own bearer", async () => {
    const entry = build({ authMethod: "pat", password: "pat-value", privateKey: undefined });
    entry.transports.answer(SUBMIT, RUNNING, roleAnswer("STUDIO_RO", undefined, "STUDIO_SVC"));
    await entry.view.connect();
    const [request] = entry.transports.requests;
    expect(request.headers["x-snowflake-authorization-token-type"]).toBe("PROGRAMMATIC_ACCESS_TOKEN");
    expect(request.headers.authorization).toBe("Bearer pat-value");
  });

  test("a token with line breaks around it and a Bearer prefix is sent bare (SF-015)", async () => {
    const entry = build({ authMethod: "pat", password: "\r\nBearer pat-value\r\n", privateKey: undefined });
    entry.transports.answer(SUBMIT, RUNNING, roleAnswer("STUDIO_RO", undefined, "STUDIO_SVC"));
    await entry.view.connect();
    for (const request of entry.transports.requests) expect(request.headers.authorization).toBe("Bearer pat-value");
  });

  test("a token that signs in as another user than User fails the open, naming both (SF-005)", async () => {
    const entry = build({ authMethod: "pat", password: "pat-value", privateKey: undefined, user: "someone_else" });
    entry.transports.answer(SUBMIT, RUNNING, roleAnswer("STUDIO_RO", undefined, "STUDIO_PAT"));
    const error = await caught(entry.view.connect());
    expect(kindOf(error)).toBe("authentication");
    expect((error as Error).message).toBe(SNOWFLAKE_ERROR_SENTENCES.tokenUserMismatch("STUDIO_PAT", "someone_else"));
    expect(entry.view.isConnected()).toBe(false);
  });

  test("a refused key pair is an authentication failure carrying the statement that registers the key", async () => {
    const entry = build();
    entry.transports.answer(
      SUBMIT,
      failureAnswer(401, "390144", "JWT token is invalid. [0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b]"),
    );
    const error = await caught(entry.view.connect());
    expect(kindOf(error)).toBe("authentication");
    const cause = (error as { readonly cause?: { readonly fixStatement?: string } }).cause;
    expect(cause?.fixStatement).toStartWith("ALTER USER <name> ADD KEY PAIR libredb_studio_");
    expect(entry.view.isConnected()).toBe(false);
    expect(entry.transports.closedLanes).toContain(0);
  });
});

describe("the open reads the names without the whitespace around them (SF-012)", () => {
  const claimsOf = (request: RecordedRequest): Record<string, unknown> => {
    const token = String(request.headers.authorization).replace(/^Bearer /, "");
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  };

  test("a padded User, Role, Warehouse, Database and Schema are sent unpadded, in the JWT and every body", async () => {
    const entry = build({
      user: "studio_svc ",
      role: " STUDIO_RO ",
      warehouse: " STUDIO_WH",
      database: " SALES ",
      schema: "PUBLIC\t",
    });
    entry.transports.answer(SUBMIT, RUNNING, ROLE_OK);
    await entry.view.connect();
    expect(entry.view.isConnected()).toBe(true);
    expect(claimsOf(entry.transports.requests[0]).sub).toBe("MYORG-MYACCT.STUDIO_SVC");
    const bodies = entry.transports.requests.map(bodyOf);
    expect(bodies[0].statement).toBe("SHOW WAREHOUSES LIKE 'STUDIO_WH'");
    for (const body of bodies) {
      expect([body.role, body.warehouse, body.database, body.schema]).toEqual([
        "STUDIO_RO",
        "STUDIO_WH",
        "SALES",
        "PUBLIC",
      ]);
    }
  });

  test("a quoted Role keeps the spaces inside its quotes", async () => {
    const entry = build({ role: ' "Studio RO " ' });
    entry.transports.answer(SUBMIT, RUNNING, roleAnswer("Studio RO "));
    await entry.view.connect();
    expect(bodyOf(entry.transports.requests[0]).role).toBe("Studio RO ");
  });

  test("a passphrase with a line break at its end opens the key; a space in it is the passphrase's own", async () => {
    const pem = pbes2Pbkdf2Pem(KEY, KEY_TEST_PASSPHRASE, 2_048);
    const entry = await connected({ privateKey: pem, privateKeyPassphrase: `${KEY_TEST_PASSPHRASE}\r\n` });
    expect(entry.view.isConnected()).toBe(true);
    const padded = build({ privateKey: pem, privateKeyPassphrase: `${KEY_TEST_PASSPHRASE} ` });
    const error = await caught(padded.view.connect());
    expect((error as Error).message).toBe("The passphrase does not open this key. Nothing was sent.");
  });

  test("the tree marks the configured database and schema when they were typed padded", async () => {
    const entry = await connected({ database: "SALES ", schema: " PUBLIC" });
    const names = (...rows: string[]) =>
      resultAnswer({ columns: [{ name: "name", type: "text" }], rows: rows.map((name) => [name]) });
    entry.transports.answer(SUBMIT, names("SALES"), names("PUBLIC"));
    expect((await entry.view.listContainers()).map((c) => c.isSessionDefault)).toEqual([true]);
    expect((await entry.view.listContainers(["SALES"])).map((c) => c.isSessionDefault)).toEqual([true]);
  });

  test("health reads the warehouse unpadded too", async () => {
    const entry = await connected({ warehouse: "STUDIO_WH " });
    entry.transports.answer(SUBMIT, RUNNING);
    await entry.view.getHealth();
    expect(bodyOf(entry.transports.requests[0]).statement).toBe("SHOW WAREHOUSES LIKE 'STUDIO_WH'");
  });
});

describe("an open that gets no answer (SF-018)", () => {
  for (const [label, answers] of [
    ["the connect statement", [HANG]],
    ["the role check", [RUNNING, HANG]],
  ] as const) {
    test(`${label} past its bound fails the open as a connection failure naming the host and the wait`, async () => {
      // Test Connection's 10 s statement timeout, so the surface timeout is 10 s and its deadline 15 s.
      const entry = build({}, { statementTimeoutMs: 10_000 });
      entry.transports.answer(SUBMIT, ...answers);
      const outcome = caught(entry.view.connect());
      await settle(entry, outcome);
      const error = await outcome;
      expect(kindOf(error)).toBe("connection");
      expect((error as Error).message).toBe(SNOWFLAKE_ERROR_SENTENCES.connectDeadline(HOST, 15));
      expect((error as Error).message).not.toContain("Query Timeout");
      expect(entry.deps.deadlines.requested).toContain(15_000);
      expect(entry.view.isConnected()).toBe(false);
    });
  }

  test("a statement after the open keeps the query-timeout sentence", async () => {
    const entry = await connected({}, RUNNING, ROLE_OK, { statementTimeoutMs: 10_000 });
    entry.transports.answer(SUBMIT, HANG);
    const outcome = caught(entry.view.query("SELECT 1"));
    await settle(entry, outcome);
    expect(((await outcome) as Error).message).toBe(SNOWFLAKE_ERROR_SENTENCES.deadline(10));
  });
});

describe("Test Connection's check answers the open's cautions, and sends nothing", () => {
  test("an answer holding A_B and AXB for A_B reads A_B only", async () => {
    const entry = await connected(
      { warehouse: "A_B" },
      warehouses(["AXB", "SUSPENDED", "X-Small", "false"], ["A_B", "STARTED", "X-Small", "true"]),
    );
    expect(await entry.view.connectWarnings()).toEqual([]);
    expect(entry.transports.requests).toHaveLength(0);
  });

  test("an answer holding only AXB is no row", async () => {
    const entry = await connected({ warehouse: "A_B" }, warehouses(["AXB", "STARTED", "X-Small", "true"]));
    expect(await entry.view.connectWarnings()).toEqual([
      { text: SNOWFLAKE_INTROSPECT_SENTENCES.noWarehouseRow("A_B", "STUDIO_RO") },
    ]);
    expect((await entry.view.connectWarnings())[0].text).toBe(
      "Snowflake shows no warehouse named A_B to role STUDIO_RO. Check the name, and that the role has USAGE on it.",
    );
    expect(entry.transports.requests).toHaveLength(0);
  });

  test("a suspended warehouse that does not resume", async () => {
    const entry = await connected({}, warehouses(["STUDIO_WH", "SUSPENDED", "X-Small", "false"]));
    expect((await entry.view.connectWarnings()).map((w) => w.text)).toEqual([
      "Warehouse STUDIO_WH is suspended and does not resume on its own, so queries fail until someone resumes it.",
    ]);
  });

  test("an empty Warehouse", async () => {
    const entry = await connected(
      { warehouse: "" },
      resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [] }),
    );
    expect((await entry.view.connectWarnings()).map((w) => w.text)).toEqual([
      "Warehouse is empty, so queries use the user's default warehouse and fail if the user has none. Browsing works without one.",
    ]);
  });

  test("active secondary roles add their caution after the warehouse's", async () => {
    const entry = await connected(
      {},
      warehouses(["STUDIO_WH", "SUSPENDED", "X-Small", "false"]),
      roleAnswer("STUDIO_RO", '{"roles":"ANALYST,LOADER","value":""}'),
    );
    expect((await entry.view.connectWarnings()).map((w) => w.text)).toEqual([
      SNOWFLAKE_INTROSPECT_SENTENCES.notResuming("STUDIO_WH"),
      SNOWFLAKE_STATEMENT_SENTENCES.secondaryRoles("ANALYST,LOADER", "STUDIO_RO"),
    ]);
  });

  test("a warehouse the SHOW lists but the role check answers NULL for is cautioned once (SF-019), each named by its code", async () => {
    // SHOW WAREHOUSES lists a warehouse the role holds MONITOR on, while only USAGE lets it be the current one.
    const entry = await connected(
      { warehouse: "studio_wh", database: "D_NODB" },
      warehouses(["STUDIO_WH", "STARTED", "X-Small", "true"]),
      roleAnswer("STUDIO_RO", undefined, undefined, { database: null, schema: null, warehouse: null }),
    );
    expect(await entry.view.connectWarnings()).toEqual([
      {
        text: SNOWFLAKE_STATEMENT_SENTENCES.unresolvedDatabase("D_NODB", "STUDIO_RO"),
        id: "snowflake-unresolved-database",
      },
      {
        text: SNOWFLAKE_STATEMENT_SENTENCES.unresolvedWarehouse("studio_wh", "STUDIO_RO"),
        id: "snowflake-unresolved-warehouse",
      },
    ]);
  });

  test("a warehouse the SHOW already cautioned on is not cautioned again by the role check", async () => {
    const entry = await connected(
      { warehouse: "D_NOWH" },
      warehouses(),
      roleAnswer("STUDIO_RO", undefined, undefined, { warehouse: null }),
    );
    expect((await entry.view.connectWarnings()).map((w) => w.text)).toEqual([
      SNOWFLAKE_INTROSPECT_SENTENCES.noWarehouseRow("D_NOWH", "STUDIO_RO"),
    ]);
  });

  test("none for a running warehouse", async () => {
    const entry = await connected();
    expect(await entry.view.connectWarnings()).toEqual([]);
  });

  test("the served record answers the check through the SDK's testing kit, as Studio's host reads it", async () => {
    const entry = await connected({ warehouse: "A_B" }, warehouses(), ROLE_OK, { served: true });
    expect(await entry.view.connectWarnings()).toEqual([
      { text: SNOWFLAKE_INTROSPECT_SENTENCES.noWarehouseRow("A_B", "STUDIO_RO") },
    ]);
    expect(entry.transports.requests).toHaveLength(0);
  });
});

describe("health", () => {
  test("sends one statement, tagged health", async () => {
    const entry = await connected();
    entry.transports.answer(SUBMIT, RUNNING);
    const health = await entry.view.getHealth();
    expect(entry.transports.requests).toHaveLength(1);
    const body = bodyOf(entry.transports.requests[0]);
    expect(body.statement).toBe("SHOW WAREHOUSES LIKE 'STUDIO_WH'");
    expect((body.parameters as Record<string, unknown>).query_tag).toBe(SNOWFLAKE_QUERY_TAGS.health);
    expect(health).toEqual({ databaseSize: "N/A", cacheHitRatio: "N/A", slowQueries: [], activeSessions: [] });
  });
});

describe("the session keeps no copy of the key or the passphrase", () => {
  /** Every string reachable from `value` through own properties, skipping KeyObjects. */
  function strings(value: unknown, seen: Set<unknown> = new Set()): string[] {
    if (typeof value === "string") return [value];
    if (typeof value !== "object" || value === null || value instanceof KeyObject || seen.has(value)) return [];
    seen.add(value);
    const children: unknown[] =
      value instanceof Map ? [...value.keys(), ...value.values()] : value instanceof Set ? [...value] : [];
    for (const name of Object.getOwnPropertyNames(value)) {
      children.push((value as Record<string, unknown>)[name]);
    }
    return children.flatMap((child) => strings(child, seen));
  }

  test("after the open, nothing the session holds carries the PEM body or the passphrase", async () => {
    const pem = pbes2Pbkdf2Pem(KEY, KEY_TEST_PASSPHRASE, 2_048);
    const entry = await connected({ privateKey: pem, privateKeyPassphrase: KEY_TEST_PASSPHRASE });
    const lines = pem.split("\n").filter((line) => line !== "" && !line.startsWith("-----"));
    const body = lines.join("");
    const found = strings(entry.view.handle());
    expect(found.length).toBeGreaterThan(0);
    for (const text of found) {
      expect(text.includes(body)).toBe(false);
      expect(text.includes(lines[0])).toBe(false);
      expect(text.includes(KEY_TEST_PASSPHRASE)).toBe(false);
    }
  });
});

describe("the runs in flight on every exit", () => {
  test("a failed open builds a session and leaves none", async () => {
    const entry = build();
    entry.transports.answer(SUBMIT, failureAnswer(403, "390001", "forbidden"));
    expect(kindOf(await caught(entry.view.connect()))).toBe("authentication");
    expect(entry.view.isConnected()).toBe(false);
    expect(entry.transports.byteCloses()).toBe(1);
  });

  for (const runId of ["q-1", undefined]) {
    const label = runId === undefined ? "without a run id" : "with a run id";
    const run = (entry: Built) => outcomeOf(entry.view.query("SHOW TABLES", undefined, runId));

    test(`success, ${label}`, async () => {
      const entry = await connected();
      const status = deferredAnswer();
      entry.transports.answer(SUBMIT, handleAnswer());
      entry.transports.answer(STATUS, status.answer);
      const outcome = run(entry);
      await entry.transports.received(2);
      expect(runsInFlight(entry)).toBe(1);
      status.resolve(resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [["T"]] }));
      expect(await outcome).toMatchObject({ rows: [{ name: "T" }] });
      expect(runsInFlight(entry)).toBe(0);
    });

    test(`a failed statement, ${label}`, async () => {
      const entry = await connected();
      const status = deferredAnswer();
      entry.transports.answer(SUBMIT, handleAnswer());
      entry.transports.answer(STATUS, status.answer);
      const outcome = run(entry);
      await entry.transports.received(2);
      expect(runsInFlight(entry)).toBe(1);
      status.resolve(failureAnswer(422, "000904", "invalid identifier"));
      expect(kindOf(await outcome)).toBe("query");
      expect(runsInFlight(entry)).toBe(0);
    });

    test(`the deadline, ${label}`, async () => {
      const entry = await connected();
      entry.transports.answer(SUBMIT, handleAnswer());
      entry.transports.answer(STATUS, HANG);
      entry.transports.answer(CANCEL, CONFIRMED);
      const outcome = run(entry);
      await entry.transports.received(2);
      expect(runsInFlight(entry)).toBe(1);
      entry.deps.deadlines.fire(entry.deps.deadlines.requested.lastIndexOf(65_000));
      const error = await outcome;
      expect(kindOf(error)).toBe("query");
      expect((error as Error).message).toContain("within the connection's query timeout of 60 s");
      expect(cancels(entry)).toHaveLength(1);
      expect(runsInFlight(entry)).toBe(0);
    });

    test(`the close during the poll, ${label}`, async () => {
      const entry = await connected();
      entry.transports.answer(SUBMIT, handleAnswer());
      entry.transports.answer(STATUS, HANG);
      entry.transports.answer(CANCEL, CONFIRMED);
      const outcome = run(entry);
      await entry.transports.received(2);
      const session = entry.view.handle() as SnowflakeSession;
      expect(session.statements.runsInFlight()).toBe(1);
      await entry.view.disconnect();
      expect(kindOf(await outcome)).toBe("cancelled");
      expect(cancels(entry)).toHaveLength(1);
      expect(session.statements.runsInFlight()).toBe(0);
    });
  }

  test("a user cancel", async () => {
    const entry = await connected();
    entry.transports.answer(SUBMIT, handleAnswer());
    entry.transports.answer(STATUS, HANG);
    entry.transports.answer(CANCEL, CONFIRMED);
    const outcome = outcomeOf(entry.view.query("SHOW TABLES", undefined, "q-1"));
    await entry.transports.received(2);
    expect(runsInFlight(entry)).toBe(1);
    expect(await entry.view.cancelQuery("q-1")).toBe(true);
    expect(kindOf(await outcome)).toBe("cancelled");
    expect(runsInFlight(entry)).toBe(0);
  });

  test("an abort during the submit, with a run id: its cancel follows the submit's answer", async () => {
    const entry = await connected();
    const submit = deferredAnswer();
    entry.transports.answer(SUBMIT, submit.answer);
    entry.transports.answer(CANCEL, CONFIRMED);
    const outcome = outcomeOf(entry.view.query("SHOW TABLES", undefined, "q-1"));
    await entry.transports.received(1);
    const cancelling = entry.view.cancelQuery("q-1");
    await tick();
    expect(runsInFlight(entry)).toBe(1);
    submit.resolve(handleAnswer());
    expect(await cancelling).toBe(true);
    expect(kindOf(await outcome)).toBe("cancelled");
    expect(cancels(entry)).toHaveLength(1);
    expect(runsInFlight(entry)).toBe(0);
  });

  test("an abort during the submit, without one: a submit answered after the close began sends one cancel", async () => {
    const entry = await connected();
    const submit = deferredAnswer();
    entry.transports.answer(SUBMIT, submit.answer);
    entry.transports.answer(CANCEL, CONFIRMED);
    const outcome = outcomeOf(entry.view.query("SHOW TABLES"));
    await entry.transports.received(1);
    const session = entry.view.handle() as SnowflakeSession;
    const disconnecting = entry.view.disconnect();
    await tick();
    expect(session.statements.runsInFlight()).toBe(1);
    submit.resolve(handleAnswer());
    await disconnecting;
    expect(kindOf(await outcome)).toBe("cancelled");
    expect(cancels(entry)).toHaveLength(1);
    expect(session.statements.runsInFlight()).toBe(0);
  });

  test("a pending monitoring read counts until it ends, and the close during it sends one cancel", async () => {
    const entry = await connected();
    entry.transports.answer(SUBMIT, RUNNING, handleAnswer());
    entry.transports.answer(STATUS, HANG);
    entry.transports.answer(CANCEL, CONFIRMED);
    const outcome = outcomeOf(entry.view.getSlowQueries());
    await entry.transports.received(3);
    expect(bodyOf(submits(entry)[1]).statement).toContain("INFORMATION_SCHEMA");
    const session = entry.view.handle() as SnowflakeSession;
    expect(session.statements.runsInFlight()).toBe(1);
    await entry.view.disconnect();
    expect(kindOf(await outcome)).toBe("cancelled");
    expect(cancels(entry)).toHaveLength(1);
    expect(session.statements.runsInFlight()).toBe(0);
  });

  test("the open's own statement is cancelled when the open is aborted during its poll", async () => {
    const entry = build();
    entry.transports.answer(SUBMIT, handleAnswer());
    entry.transports.answer(STATUS, HANG);
    entry.transports.answer(CANCEL, CONFIRMED);
    const caller = new AbortController();
    const outcome = outcomeOf(entry.view.connect(caller.signal));
    await entry.transports.received(2);
    caller.abort();
    expect(kindOf(await outcome)).toBe("cancelled");
    expect(cancels(entry)).toHaveLength(1);
    expect(entry.view.isConnected()).toBe(false);
  });
});

describe("the close", () => {
  test("two runs in flight get two cancels, sent in parallel, each under its own 5 s", async () => {
    const entry = await connected();
    entry.transports.answer(SUBMIT, handleAnswer(nextHandle()), handleAnswer(nextHandle()));
    entry.transports.answer(STATUS, HANG, HANG);
    const answers = [deferredAnswer(), deferredAnswer()];
    entry.transports.answer(CANCEL, ...answers.map((answer) => answer.answer));
    const outcomes = [
      outcomeOf(entry.view.query("SHOW TABLES", undefined, "q-1")),
      outcomeOf(entry.view.query("SHOW VIEWS")),
    ];
    await entry.transports.received(4);
    const before = entry.deps.deadlines.requested.length;
    const disconnecting = entry.view.disconnect();
    await entry.transports.received(6);
    expect(cancels(entry)).toHaveLength(2);
    expect(entry.deps.deadlines.requested.slice(before)).toEqual([5_000, 5_000]);
    for (const answer of answers) answer.resolve(CONFIRMED);
    await disconnecting;
    for (const outcome of outcomes) {
      // oxlint-disable-next-line no-await-in-loop -- both runs have ended; each outcome is read in turn.
      expect(kindOf(await outcome)).toBe("cancelled");
    }
    expect(entry.view.isConnected()).toBe(false);
  });

  test("eight runs with hanging cancels end the close once their deadlines fire", async () => {
    const entry = await connected();
    const session = entry.view.handle() as SnowflakeSession;
    // Four runs hold the session's four permits and have handles; four more wait for a permit and have none.
    entry.transports.answer(SUBMIT, ...Array.from({ length: 4 }, () => handleAnswer(nextHandle())));
    entry.transports.answer(STATUS, HANG, HANG, HANG, HANG);
    entry.transports.answer(CANCEL, HANG, HANG, HANG, HANG);
    const outcomes = [
      outcomeOf(entry.view.query("SHOW TABLES", undefined, "q-1")),
      outcomeOf(entry.view.query("SHOW TABLES")),
      outcomeOf(entry.view.listContainers()),
      outcomeOf(entry.view.query("SHOW TABLES", undefined, "q-2")),
      outcomeOf(entry.view.query("SHOW TABLES", undefined, "q-3")),
      outcomeOf(entry.view.query("SHOW TABLES")),
      outcomeOf(entry.view.listContainers(["SALES"])),
      outcomeOf(entry.view.query("SHOW TABLES", undefined, "q-4")),
    ];
    await entry.transports.received(8);
    await tick();
    expect(submits(entry)).toHaveLength(4);
    const before = entry.deps.deadlines.requested.length;
    let ended = false;
    const disconnecting = entry.view.disconnect().then(() => {
      ended = true;
    });
    await entry.transports.received(12);
    await tick();
    expect(ended).toBe(false);
    for (let index = before; index < entry.deps.deadlines.requested.length; index += 1) {
      entry.deps.deadlines.fire(index);
    }
    await disconnecting;
    expect(cancels(entry)).toHaveLength(4);
    for (const outcome of outcomes) {
      // oxlint-disable-next-line no-await-in-loop -- every run has ended; each outcome is read in turn.
      expect(kindOf(await outcome)).toBe("cancelled");
    }
    expect(session.statements.runsInFlight()).toBe(0);
  });

  test("the sessions of one implementation share its engine table, so a ninth run past eight waits for a permit", async () => {
    // Each session holds at most four runs, the implementation eight across all of them.
    const transports = scriptedTransports();
    const clock = fakeClock();
    const deps = testDeps(transports, clock);
    const impl = snowflakeProviderImpl(deps) as ProviderImpl<unknown>;
    const views = [0, 1, 2].map(() => legacyView(impl, { connection: connection() }));
    const entries = views.map((view) => ({ view, record: impl, transports, deps, clock }));
    built.push(...entries);
    transports.answer(SUBMIT, RUNNING, ROLE_OK, RUNNING, ROLE_OK, RUNNING, ROLE_OK);
    for (const view of views) {
      // oxlint-disable-next-line no-await-in-loop -- one open at a time keeps the scripted answers in order.
      await view.connect();
    }
    transports.requests.splice(0);
    transports.answer(SUBMIT, ...Array.from({ length: 8 }, () => handleAnswer(nextHandle())));
    transports.answer(STATUS, ...Array.from({ length: 8 }, () => HANG));
    transports.answer(CANCEL, ...Array.from({ length: 9 }, () => CONFIRMED));
    const outcomes = [
      ...[0, 1, 2, 3].map(() => outcomeOf(views[0].query("SHOW TABLES"))),
      ...[0, 1, 2, 3].map(() => outcomeOf(views[1].query("SHOW TABLES"))),
      outcomeOf(views[2].query("SHOW TABLES")),
    ];
    await transports.received(16);
    await tick();
    expect(transports.requests.filter((r) => r.method === "POST" && !r.url.endsWith("/cancel"))).toHaveLength(8);
    expect((views[2].handle() as SnowflakeSession).statements.runsInFlight()).toBe(1);
    // The waiting session closes first, so its run never takes a permit the others free; every cancel is confirmed,
    // so each close ends without a deadline fired.
    for (const view of [...views].reverse()) {
      // oxlint-disable-next-line no-await-in-loop -- each session ends its runs in turn.
      await view.disconnect();
    }
    for (const outcome of outcomes) {
      // oxlint-disable-next-line no-await-in-loop -- every run has ended; each outcome is read in turn.
      expect(kindOf(await outcome)).toBe("cancelled");
    }
  });
});

describe("console execute", () => {
  test("bound parameters are refused and nothing is sent", async () => {
    const entry = await connected();
    const error = await caught(entry.view.query("SELECT ?", [1]));
    expect(kindOf(error)).toBe("query");
    expect((error as Error).message).toBe(SNOWFLAKE_PROVIDER_SENTENCES.params);
    expect((error as Error).message).toBe(
      "Snowflake's SQL API takes no bound parameters from Studio; write the value in the statement.",
    );
    expect(entry.transports.requests).toHaveLength(0);
  });

  test("a no-warehouse refusal names the Warehouse the connection set (SF-016)", async () => {
    const entry = await connected({ warehouse: " d_nowh " }, warehouses());
    entry.transports.answer(
      SUBMIT,
      failureAnswer(422, "000606", "No active warehouse selected in the current session."),
    );
    const error = await caught(entry.view.query("SELECT 1"));
    expect(kindOf(error)).toBe("query");
    expect((error as Error).message).toBe(SNOWFLAKE_ERROR_SENTENCES.warehouseUnusable("d_nowh", "STUDIO_RO"));
  });

  test("with Warehouse empty, the refusal still asks for one", async () => {
    const entry = await connected({ warehouse: "  " }, warehouses());
    entry.transports.answer(SUBMIT, failureAnswer(422, "391920", "Unable to run the command."));
    expect(((await caught(entry.view.query("SELECT 1"))) as Error).message).toBe(SNOWFLAKE_ERROR_SENTENCES.noWarehouse);
  });

  test("a result maps to the grid's shape, the statement sent alone", async () => {
    const entry = await connected();
    entry.transports.answer(
      SUBMIT,
      resultAnswer({ columns: [{ name: "N", type: "fixed", precision: 38, scale: 0 }], rows: [["1"], ["2"]] }),
    );
    const result = await entry.view.query("SELECT 1");
    expect(submits(entry).map((r) => bodyOf(r).statement)).toEqual(["SELECT 1"]);
    expect(result.fields).toEqual(["N"]);
    expect(result.rows).toEqual([{ N: 1 }, { N: 2 }]);
    expect(result.rowCount).toBe(2);
    expect(result.columnTypes).toEqual({ N: "NUMBER(38,0)" });
    expect(result).not.toHaveProperty("warnings");
    expect(result).not.toHaveProperty("boundApplied");
    expect(typeof result.executionTime).toBe("number");
  });

  test("a cut result answers the provider's own bound applied, and the cut warning", async () => {
    const entry = await connected();
    entry.transports.answer(
      SUBMIT,
      resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [["T"]], code: "391908" }),
    );
    const result = await entry.view.query("SHOW TABLES");
    expect(result.boundApplied).toBe(true);
    expect(result.warnings?.map((w) => w.message)).toContain(SNOWFLAKE_ROWS_SENTENCES.snowflakeCut);
  });

  test("the cancel of an unknown run id answers false and sends nothing", async () => {
    const entry = await connected();
    expect(await entry.view.cancelQuery("q-9")).toBe(false);
    expect(entry.transports.requests).toHaveLength(0);
  });

  test("the served record runs a statement and answers its rows through the SDK's testing kit", async () => {
    const entry = await connected({}, RUNNING, ROLE_OK, { served: true });
    entry.transports.answer(
      SUBMIT,
      resultAnswer({ columns: [{ name: "N", type: "fixed", precision: 38, scale: 0 }], rows: [["1"]] }),
    );
    const result = await entry.view.query("SELECT 1", undefined, "q-1");
    expect(result.rows).toEqual([{ N: 1 }]);
    expect(result.columnTypes).toEqual({ N: "NUMBER(38,0)" });
  });

  test("the served record refuses bound parameters before the package is called, since it honours none", async () => {
    const entry = await connected({}, RUNNING, ROLE_OK, { served: true });
    await caught(entry.view.query("SELECT ?", [1]));
    expect(entry.transports.requests).toHaveLength(0);
  });
});

describe("the object surface", () => {
  test("listContainers reads databases, then schemas, and nothing below a schema", async () => {
    const entry = await connected({ database: "SALES", schema: "PUBLIC" });
    entry.transports.answer(
      SUBMIT,
      resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [["SALES"], ["OTHER"]] }),
      resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [["PUBLIC"]] }),
    );
    expect(await entry.view.listContainers()).toEqual([
      { path: ["SALES"], name: "SALES", level: 0, isSessionDefault: true },
      { path: ["OTHER"], name: "OTHER", level: 0, isSessionDefault: false },
    ]);
    expect(await entry.view.listContainers(["SALES"])).toEqual([
      { path: ["SALES", "PUBLIC"], name: "PUBLIC", level: 1, isSessionDefault: true },
    ]);
    expect(await entry.view.listContainers(["SALES", "PUBLIC"])).toEqual([]);
    expect(submits(entry).map((r) => (bodyOf(r).parameters as Record<string, unknown>).query_tag)).toEqual([
      SNOWFLAKE_QUERY_TAGS.tree,
      SNOWFLAKE_QUERY_TAGS.tree,
    ]);
  });

  test("the configured schema is marked only in the configured database, so the agent walk keeps it", async () => {
    const entry = await connected({ database: "sales", schema: "public" });
    const names = (...rows: string[]) =>
      resultAnswer({ columns: [{ name: "name", type: "text" }], rows: rows.map((name) => [name]) });
    entry.transports.answer(SUBMIT, names("PUBLIC", "RAW"), names("PUBLIC", "STAGING"));
    expect(await entry.view.listContainers(["OTHER"])).toEqual([
      { path: ["OTHER", "PUBLIC"], name: "PUBLIC", level: 1, isSessionDefault: false },
      { path: ["OTHER", "RAW"], name: "RAW", level: 1, isSessionDefault: false },
    ]);
    expect(await entry.view.listContainers(["SALES"])).toEqual([
      { path: ["SALES", "PUBLIC"], name: "PUBLIC", level: 1, isSessionDefault: true },
      { path: ["SALES", "STAGING"], name: "STAGING", level: 1, isSessionDefault: false },
    ]);
  });

  test("with no configured database, no schema is marked", async () => {
    const entry = await connected({ schema: "PUBLIC" });
    entry.transports.answer(SUBMIT, resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [["PUBLIC"]] }));
    expect(await entry.view.listContainers(["SALES"])).toEqual([
      { path: ["SALES", "PUBLIC"], name: "PUBLIC", level: 1, isSessionDefault: false },
    ]);
  });

  test("an object path of the wrong shape is refused by the package before anything is sent", async () => {
    const entry = await connected();
    const error = await caught(entry.view.describeObject(["SALES", "T"], "table"));
    expect(kindOf(error)).toBe("query");
    expect((error as Error).message).toBe(SNOWFLAKE_PROVIDER_SENTENCES.objectPath("table", ["SALES", "T"]));
    expect((error as Error).message).toBe(
      'A Snowflake "table" path is [database, schema, name], received ["SALES","T"]',
    );
    expect(kindOf(await caught(entry.view.readObjectSource(["SALES", "T"], "view")))).toBe("query");
    expect(entry.transports.requests).toHaveLength(0);
  });

  test("a container of the wrong shape and an unknown kind are refused by the host before the package is called", async () => {
    const entry = await connected({}, RUNNING, ROLE_OK, { served: true });
    await caught(entry.view.countObjects(["SALES"]));
    await caught(entry.view.describeObject(["SALES", "PUBLIC", "T"], "nope"));
    expect(entry.transports.requests).toHaveLength(0);
  });

  test("describeObjects shares one schema column read for 10 s, then reads it again", async () => {
    const entry = await connected();
    const tables = () => resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [["T"]] });
    const columns = () =>
      resultAnswer({
        columns: ["table_name", "column_name", "data_type", "null?"].map((name) => ({ name, type: "text" })),
        rows: [["T", "ID", '{"type":"FIXED","precision":38,"scale":0,"nullable":false}', "NOT_NULL"]],
      });
    entry.transports.answer(SUBMIT, tables(), columns(), tables(), tables(), columns());
    await entry.view.describeObjects(["SALES", "PUBLIC"], "table");
    entry.clock.advance(9_999);
    await entry.view.describeObjects(["SALES", "PUBLIC"], "table");
    entry.clock.advance(1);
    await entry.view.describeObjects(["SALES", "PUBLIC"], "table");
    const columnReads = submits(entry).filter((r) => String(bodyOf(r).statement).startsWith("SHOW COLUMNS"));
    expect(columnReads).toHaveLength(2);
  });

  test("a view's source is its stored text, read by SHOW VIEWS and tagged source", async () => {
    const entry = await connected();
    entry.transports.answer(
      SUBMIT,
      resultAnswer({
        columns: ["name", "text", "is_secure"].map((name) => ({ name, type: "text" })),
        rows: [["V", "create view V as select 1", "false"]],
      }),
    );
    const document = await entry.view.readObjectSource(["SALES", "PUBLIC", "V"], "view");
    expect(document.parts[0]).toMatchObject({ text: "create view V as select 1", origin: "stored", language: "sql" });
    const body = bodyOf(submits(entry)[0]);
    expect(body.statement).toBe(`SHOW VIEWS LIKE 'V' IN SCHEMA "SALES"."PUBLIC"`);
    expect((body.parameters as Record<string, unknown>).query_tag).toBe(SNOWFLAKE_QUERY_TAGS.source);
  });

  test("the index panel reads the indexes of the schema the request names, and says so when there are none", async () => {
    const entry = await connected({ database: "SALES" });
    entry.transports.answer(SUBMIT, resultAnswer({ columns: [{ name: "name", type: "text" }], rows: [] }));
    const error = await caught(entry.view.getIndexStats({ schema: "PUBLIC" }));
    expect(kindOf(error)).toBe("query");
    expect((error as Error).message).toBe(SNOWFLAKE_MONITORING_SENTENCES.noIndexes);
    const body = bodyOf(submits(entry)[0]);
    expect(body.statement).toBe('SHOW INDEXES IN SCHEMA "SALES"."PUBLIC"');
    expect((body.parameters as Record<string, unknown>).query_tag).toBe(SNOWFLAKE_QUERY_TAGS.monitoring);
  });
});

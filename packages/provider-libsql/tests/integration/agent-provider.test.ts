/**
 * libSQL's agent read-only profile through the record Studio's host serves, ported by title from the "LibSQLProvider
 * agent read-only profile" describe of Studio's legacy suite (tests/integration/db/libsql-provider.test.ts at the parent
 * of the move).
 *
 * The boundary is the token (`agent-boundary.ts`): a session opened under the read-only policy to be sent statements
 * proves at open that the token's claims are read-only and that the server refuses three writes sent with it, and its
 * every statement then goes alone in one request under that token, as console execute's read-only execute, its answer
 * held to the budget. The servers below are fake libSQL servers on a loopback listener: one that refuses a read-only
 * token's write for the whole request with 403 as sqld does (measured on sqld 0.24.33), and one that refuses it in-band
 * with code BLOCKED as Turso Cloud does (measured). Every token is built at run time and signs nothing.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { libsqlProviderImpl } from "../../src/provider";
import {
  type Cell,
  failure,
  type HranaServer,
  http,
  int,
  result,
  startHranaServer,
  text,
} from "../helpers/hrana-server";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  type Opening,
  opened,
  openContext,
  refusalOf,
  rejection,
} from "../helpers/served";

const BUDGET = { maxRows: 10, maxBytes: 4_096 };
const NAME = '"libredb_agent_probe_[0-9a-f]{32}"';
const PROBES = [
  new RegExp(`^DROP TABLE IF EXISTS ${NAME}$`),
  new RegExp(`^DELETE FROM ${NAME} WHERE 0$`),
  new RegExp(`^INSERT INTO ${NAME} SELECT 1 WHERE 0$`),
];

/** A token shaped like a JWT, built at run time so no literal token sits in the source; the signature is not one. */
function fakeToken(claims: unknown): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "EdDSA", typ: "JWT" })}.${part(claims)}.${randomUUID()}`;
}

const tokens = { readOnly: fakeToken({ a: "ro" }) };

/** The body sqld answers a read-only token's write with, for the whole request (measured on sqld 0.24.33). */
const FORBIDDEN = JSON.stringify({
  error: "Authorization forbidden: Current session doesn't not have Write permission to namespace default",
});

const WRITE = /^\s*(DROP|INSERT|DELETE|UPDATE|CREATE)\b/i;

/** What the fixture answers a read with. */
function readAnswer(sql: string): Cell {
  if (/FROM sqlite_master WHERE type = 'table'/.test(sql)) {
    return result([["name", "TEXT"]], [[text("probe_customers")], [text("probe_orders")]]);
  }
  return result([["1", null]], [[int(1)]]);
}

/** sqld with a read-only token: a request carrying a write is answered 403 as a whole. */
const sqldReadOnly = (sql: string) => (WRITE.test(sql) ? http(403, FORBIDDEN) : readAnswer(sql));

/** A server that checks no token: it runs every statement. */
const unchecked = (sql: string) => readAnswer(sql);

/** Turso Cloud with a token: every request 200, and a write refused in its own step with `message`, code BLOCKED. */
const tursoShaped = (message: string) => (sql: string) =>
  WRITE.test(sql) ? failure(message, "BLOCKED") : readAnswer(sql);

let server: HranaServer;

beforeAll(async () => {
  server = await startHranaServer(sqldReadOnly);
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.answer = sqldReadOnly;
  server.received.length = 0;
});

function agentOpening(overrides: Opening = {}): Opening {
  return { policy: AGENT_STATEMENTS, ...overrides, connection: { password: tokens.readOnly, ...overrides.connection } };
}

function sentStatements(): string[] {
  return server.statements().map((statement) => statement.sql);
}

/** A read-only execute of `statement` on `handle`. */
function readOnly(
  provider: Awaited<ReturnType<typeof opened>>["provider"],
  handle: Awaited<ReturnType<typeof opened>>["handle"],
  statement: string,
  budget: { maxRows: number; maxBytes: number } = BUDGET,
  deadlineMs?: number,
) {
  return provider.console.execute(
    handle,
    { statement, page: { limit: budget.maxRows, offset: 0 }, readOnly: { budget } },
    callContext(deadlineMs),
  );
}

describe("LibSQLProvider agent read-only profile", () => {
  test("opens under the profile when every probe is refused for the token, after the connect probe", async () => {
    await opened(server.port, agentOpening());

    const sent = sentStatements();
    expect(sent).toHaveLength(4);
    expect(sent[0]).toBe("SELECT 1");
    PROBES.forEach((probe, index) => expect(sent[index + 1]).toMatch(probe));
  });

  test("refuses a server that lets a read-only token write, and stays closed", async () => {
    // No 403 anywhere: the fixture runs the probe as it runs every statement, as a server that checks no token does.
    server.answer = unchecked;

    const refused = await rejection(libsqlProviderImpl().open(openContext(server.port, agentOpening())));

    expect(refusalOf(refused).kind).toBe("execution-profile");
    expect((refused as Error & { cause?: { reasonCode?: string } }).cause?.reasonCode).toBe(
      "PROFILE_SERVER_UNENFORCED",
    );
    expect(refusalOf(refused).message).toContain("so the server does not hold the token to them");
  });

  test("refuses a user name and password, and a connection with no token, before sending anything", async () => {
    for (const connection of [{ user: "admin", password: randomUUID() }, { password: undefined }]) {
      server.received.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- each credential's refusal before the next is opened.
      const refused = await rejection(opened(server.port, agentOpening({ connection })));

      expect(refusalOf(refused).kind).toBe("execution-profile");
      expect(server.received).toEqual([]);
    }
  });

  test("a connection string's token is the agent's credential, its user ignored as on every URL", async () => {
    await opened(
      server.port,
      agentOpening({
        connection: {
          host: undefined,
          port: undefined,
          user: "ignored",
          password: undefined,
          connectionString: `libsql://127.0.0.1:${server.port}?authToken=${tokens.readOnly}`,
        },
        tls: { mode: "disable" },
      }),
    );

    expect(server.received.every((one) => one.authorization === `Bearer ${tokens.readOnly}`)).toBe(true);
  });

  test("refuses a token that can write as one, before sending anything with it", async () => {
    for (const password of [fakeToken({ a: "rw" }), fakeToken({ iat: 1 }), randomUUID()]) {
      server.received.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- each token's refusal before the next is opened.
      const refused = await rejection(
        libsqlProviderImpl().open(openContext(server.port, agentOpening({ connection: { password } }))),
      );

      expect((refused as Error & { cause?: { reasonCode?: string } }).cause?.reasonCode).toBe(
        "PROFILE_PRIVILEGES_TOO_BROAD",
      );
      expect(refusalOf(refused).message).toBe(
        'The libSQL token is not a read-only token (a JWT whose claims carry "a": "ro"), so it can write, and the agent read-only profile is refused: use a read-only token',
      );
      expect(server.received).toEqual([]);
    }
  });

  test("refuses a read-only token that carries another claim, before sending anything with it", async () => {
    for (const password of [fakeToken({ a: "ro", p: { rw: { ns: ["default"] } } }), fakeToken({ a: "ro", perm: [] })]) {
      server.received.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- each token's refusal before the next is opened.
      const refused = await rejection(
        libsqlProviderImpl().open(openContext(server.port, agentOpening({ connection: { password } }))),
      );

      expect((refused as Error & { cause?: { reasonCode?: string } }).cause?.reasonCode).toBe(
        "PROFILE_PRIVILEGES_TOO_BROAD",
      );
      expect(refusalOf(refused).message).toContain("so it can write, and the agent read-only profile is refused");
      expect(server.received).toEqual([]);
    }
  });

  test("opens on a Turso Cloud shaped server that refuses every probe in-band for the token", async () => {
    server.answer = tursoShaped(
      "Operation was blocked: SQL write operations are forbidden (current session doesn't have write permission)",
    );
    const { provider, handle } = await opened(
      server.port,
      agentOpening({ connection: { password: fakeToken({ a: "ro", iat: 1, id: "x", kid: "x", rid: "x" }) } }),
    );

    expect((await readOnly(provider, handle, "SELECT 1")).results[0]?.rowCount).toBe(1);
    const refused = refusalOf(await rejection(readOnly(provider, handle, "DELETE FROM probe_orders")));
    expect(refused.kind).toBe("query");
    expect(refused.message).toContain(
      "SQL write operations are forbidden (current session doesn't have write permission)",
    );
  });

  test("refuses Turso's answer for a database whose writes are blocked, which a token that can write gets", async () => {
    server.answer = tursoShaped(
      "Operation was blocked: SQL write operations are forbidden (writes are blocked, do you need to upgrade your plan?)",
    );

    const refused = await rejection(libsqlProviderImpl().open(openContext(server.port, agentOpening())));

    expect((refused as Error & { cause?: { reasonCode?: string } }).cause?.reasonCode).toBe(
      "PROFILE_UNSUPPORTED_TARGET",
    );
  });

  test("refuses a 403 whose body is not the server's authorization refusal", async () => {
    server.answer = (sql) => (WRITE.test(sql) ? http(403, "<html>403 Forbidden</html>") : readAnswer(sql));

    const refused = await rejection(libsqlProviderImpl().open(openContext(server.port, agentOpening())));

    expect((refused as Error & { cause?: { reasonCode?: string } }).cause?.reasonCode).toBe(
      "PROFILE_UNSUPPORTED_TARGET",
    );
  });

  test("an editor session opens unproven, and the host never sends it a read-only execute", async () => {
    const { provider, handle } = await opened(server.port, agentOpening({ policy: EDITOR }));
    expect(sentStatements()).toEqual(["SELECT 1"]);
    server.received.length = 0;

    // The host's check (the SDK's checkReadOnlyRequest) refuses a read-only execute to a session not opened for one,
    // before the package is called.
    await rejection(readOnly(provider, handle, "SELECT 1"));
    expect(server.received).toEqual([]);
  });

  test("the operations profile sends no statement of the model's, so it opens unproven and is sent no execute", async () => {
    const { provider, handle } = await opened(
      server.port,
      agentOpening({ policy: AGENT_METADATA, connection: { user: "admin", password: randomUUID() } }),
    );
    expect(sentStatements()).toEqual(["SELECT 1"]);
    server.received.length = 0;

    await rejection(readOnly(provider, handle, "SELECT 1"));
    expect(server.received).toEqual([]);
  });

  test("sends the statement alone, in one request, and answers its rows", async () => {
    const { provider, handle } = await opened(server.port, agentOpening());
    server.received.length = 0;

    const answer = await readOnly(provider, handle, "SELECT name FROM sqlite_master WHERE type = 'table'");

    expect(answer.results[0]?.rowCount).toBe(2);
    expect(server.received).toHaveLength(1);
    const requests = (JSON.parse(server.received[0]?.body ?? "{}") as { requests: { type: string }[] }).requests;
    expect(requests.map((request) => request.type)).toEqual(["execute", "close"]);
  });

  test("falls back to the measured time when the engine reports under a millisecond, and omits no declared type", async () => {
    // The engine measured 0.02 ms, which rounds to no time at all; the server takes 25 ms to answer, which the call
    // measures instead.
    server.answer = (sql) =>
      WRITE.test(sql)
        ? http(403, FORBIDDEN)
        : result(
            [
              ["id", "INTEGER"],
              ["note", null],
            ],
            [[int(1), text("a")]],
            { query_duration_ms: 0.02 },
          );
    const { provider, handle } = await opened(server.port, agentOpening());
    server.delayMs = 25;
    try {
      const answer = await readOnly(provider, handle, "SELECT id, note FROM t");

      expect(answer.executionTimeMs).toBeGreaterThanOrEqual(20);
      expect(answer.results[0]?.columns).toEqual([{ name: "id", type: "INTEGER" }, { name: "note" }]);
    } finally {
      server.delayMs = 0;
    }
  });

  test("a write the server refuses for the token is a statement refusal carrying the server's words", async () => {
    const { provider, handle } = await opened(server.port, agentOpening());

    const refused = refusalOf(await rejection(readOnly(provider, handle, "DELETE FROM probe_orders")));

    expect(refused.kind).toBe("query");
    expect(refused.message).toContain("Authorization forbidden");
  });

  test("refuses the estimate-plan session mode before sending anything", async () => {
    const impl = libsqlProviderImpl();
    const { handle } = await impl.open(openContext(server.port, agentOpening()));
    server.received.length = 0;

    const refused = await rejection(
      impl.console.execute(
        handle,
        { statement: "SELECT 1", page: { limit: 10, offset: 0 }, readOnly: { budget: BUDGET, mode: "estimate-plan" } },
        callContext(),
      ),
    );

    expect(refusalOf(refused).message).toBe(
      "libSQL composes its estimating plan as a statement, so the estimate-plan session mode is refused",
    );
    expect(server.received).toEqual([]);
  });

  test("refuses a result past the row budget and one past the byte budget", async () => {
    const { provider, handle } = await opened(server.port, agentOpening());
    const statement = "SELECT name FROM sqlite_master WHERE type = 'table'";

    expect(refusalOf(await rejection(readOnly(provider, handle, statement, { ...BUDGET, maxRows: 1 })))).toEqual({
      kind: "row-budget-refusal",
      message: "Read-only execution exceeded the row budget: 2 rows > 1 allowed",
    });
    const overBytes = refusalOf(await rejection(readOnly(provider, handle, statement, { ...BUDGET, maxBytes: 10 })));
    expect(overBytes.kind).toBe("byte-budget-refusal");
    expect(overBytes.message).toStartWith("Read-only execution exceeded the byte budget");
  });

  test("stops reading an answer past the wire cap and refuses it as over the byte budget", async () => {
    const { provider, handle } = await opened(server.port, agentOpening());
    // An answer far past the cap that is not JSON: only the cap can turn it into a byte-budget refusal.
    server.answer = () => http(200, "x".repeat(4 * 1024 * 1024));

    const refused = refusalOf(await rejection(readOnly(provider, handle, "SELECT big", { ...BUDGET, maxBytes: 1 })));

    expect(refused.kind).toBe("byte-budget-refusal");
    // Six bytes for the budget and the 1 MiB envelope: the cap the answer passed.
    expect(refused.message).toBe(
      `Read-only execution exceeded the byte budget: ${6 + 1024 * 1024} bytes > 1 allowed; the server's answer passed that many bytes and was not read further`,
    );
  });

  test("refuses a statement its deadline ended as over the time budget", async () => {
    const { provider, handle } = await opened(server.port, agentOpening());
    server.hang = (sql) => sql === "SELECT slow";

    try {
      const refused = refusalOf(await rejection(readOnly(provider, handle, "SELECT slow", BUDGET, 200)));

      expect(refused.kind).toBe("time-budget-refusal");
      expect(refused.message).toMatch(/^Read-only execution exceeded the time budget: no answer within \d+ms$/);
    } finally {
      server.hang = () => false;
    }
  });

  test("an unreachable server is still a connection failure", async () => {
    const gone = await startHranaServer(sqldReadOnly);
    const { provider, handle } = await opened(gone.port, agentOpening());
    await gone.close();

    expect(refusalOf(await rejection(readOnly(provider, handle, "SELECT 1"))).kind).toBe("connection");
  });
});

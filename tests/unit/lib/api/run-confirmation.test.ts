import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  CONFIRMATION_FIELD_MESSAGE,
  PLAN_BY_REQUEST_REFUSAL,
  CONFIRMATION_REQUIRED_MESSAGE,
  CONFIRMATION_TYPED_MESSAGE,
  gateHttpRun,
  gateRun,
  type RunGateRequest,
} from "@/lib/api/run-confirmation";
import { ASK_AS_RESULT, isRunConfirmationResult } from "@/lib/api/run-confirmation-result";
import {
  forgetUsedRunConfirmations,
  runConfirmationIssuerForProcess,
  runConfirmationIssuerForSession,
  verifyRunConfirmation,
} from "@/lib/api/run-confirmation-token";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { INVALID_RUN_CONFIRMATION_SETTING } from "@/lib/config/run-confirmation";
import {
  type ConfirmationVerdict,
  confirmationVerdict,
  TYPED_NAME_MISSING_REFUSAL,
} from "@/lib/editor/statement-analysis";
import { logger } from "@/lib/logger";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { readingOfEngine } from "@/lib/sql/dangerous-query";
import {
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import { servingCommittedPackagesWithFunctions } from "../../../helpers/committed-package-catalog";

// LibreDB, the connection type of the cases here, is served by its committed provider package since its legacy
// record left (#3182), its confirmation reader bound through the package's function table: the file installs the
// catalog serving it.
const fileCatalog = await servingCommittedPackagesWithFunctions("provider-libredb");
beforeAll(() => installServerCatalog(fileCatalog));
afterAll(forgetServerCatalog);
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { DatabaseConnection } from "@/lib/types";
import { parseGrantRegister, type RegisterGrants } from "@/lib/grant-register";
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { randomUUID } from "node:crypto";
import {
  ACME_LANGUAGE_DATA,
  admittedFor,
  admittedManifest,
  declaredLanguageSha256,
  type EditableEngine,
  packageRow,
  withStatementLanguageData,
} from "../../../helpers/package-catalog";
import { standInRecord } from "../../../helpers/stand-in-record";
import { STAND_IN_TYPE, standInEntry } from "../../../helpers/stand-in-vocabulary";

const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);
const clock = () => NOW;

const orders: DatabaseConnection = {
  id: "gate-1",
  name: "Orders",
  type: "libredb",
  host: "db.internal",
  port: 5432,
  database: "orders",
  createdAt: new Date(0),
};

/** A run request on `orders`, changed by `overrides`, with the served record of its connection's engine. */
function request(overrides: Partial<RunGateRequest> = {}): RunGateRequest {
  const changed = {
    route: "query",
    issuer: runConfirmationIssuerForSession({ username: "alice", role: "user", iat: 1_700_000_000 }),
    connection: orders,
    catalog: undefined,
    sql: "DELETE FROM t",
    params: undefined,
    confirmation: undefined,
    explain: false,
    ...overrides,
  } as const;
  return { ...changed, engine: overrides.engine ?? servedEngineRecord(changed.connection.type) };
}

/**
 * The record the server catalog composes for a package serving engine `id`, its minimal manifest changed by `edit`:
 * against Studio's register, which holds no row for it, where `grants` is absent; otherwise against a register holding
 * its row granting `grants`, `grammarSha256` the digest of the grammar it declares, or null where it states no SQL
 * text, and `languageSha256` the digest of the statement language data it declares, or null where it declares none,
 * unless `grants` names another, every other member at its restrictive value.
 */
function packageEngine(
  id: string,
  edit: (engine: EditableEngine) => void = () => undefined,
  grants?: Partial<RegisterGrants>,
): EngineRecord {
  const manifest = admittedManifest(id, edit);
  const pkg = admittedFor(`${id}-package`, manifest);
  const { sqlText } = manifest.engines[0] as { sqlText?: { grammar: unknown } };
  const register =
    grants === undefined
      ? STUDIO_GRANT_REGISTER
      : parseGrantRegister(
          [
            packageRow(pkg, id, {
              grammarSha256: sqlText === undefined ? null : grammarSha256(sqlText.grammar),
              languageSha256: manifest.engines[0]?.statementLanguageData ? declaredLanguageSha256(manifest) : null,
              ...grants,
            }),
          ],
          [],
        );
  const engine = composeServerCatalog([pkg], [], register).engines.get(id);
  if (engine === undefined) throw new Error(`the composed catalog holds no record of ${id}`);
  return engine;
}

/** The token of a 428 answer, read off its body. */
function tokenOf(decision: Awaited<ReturnType<typeof gateRun>>): string {
  if (decision.kind !== "answer") throw new Error("expected an answer");
  return (decision.body.confirmation as { token: string }).token;
}

describe("control 3.47: the run confirmation gate (FND-5)", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  let warn: ReturnType<typeof spyOn>;
  let error: ReturnType<typeof spyOn>;

  beforeEach(() => {
    delete process.env.LIBREDB_RUN_CONFIRMATION;
    forgetUsedRunConfirmations();
    warn = spyOn(logger, "warn").mockImplementation(() => {});
    error = spyOn(logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
  });

  test("an absent field in advisory runs and is marked unconfirmed", async () => {
    expect(await gateRun(request(), clock)).toEqual({ kind: "run", unconfirmed: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([
      "A statement that needs a confirmation ran without one",
      { route: "api/db/query", type: "libredb", user: "alice" },
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("DELETE");
  });

  test("the advisory warning names the issuer's user and the route's log label", async () => {
    const issuer = runConfirmationIssuerForProcess("vscode-extension");
    expect(await gateRun(request({ route: "vscode/query/run", issuer }), clock)).toEqual({
      kind: "run",
      unconfirmed: true,
    });
    expect(await gateRun(request({ route: "multi-query" }), clock)).toEqual({ kind: "run", unconfirmed: true });
    expect(warn.mock.calls).toEqual([
      [
        "A statement that needs a confirmation ran without one",
        { route: "vscode/query/run", type: "libredb", user: "vscode-extension" },
      ],
      [
        "A statement that needs a confirmation ran without one",
        { route: "api/db/multi-query", type: "libredb", user: "alice" },
      ],
    ]);
  });

  test("a read with no token runs for a session with no issue time", async () => {
    const issuer = runConfirmationIssuerForSession({ username: "alice", role: "user" });
    const decisions = await Promise.all(
      [undefined, "ask"].map((confirmation) => gateRun(request({ issuer, sql: "SELECT 1", confirmation }), clock)),
    );
    expect(decisions).toEqual([
      { kind: "run", unconfirmed: false },
      { kind: "run", unconfirmed: false },
    ]);
  });

  test("a read runs in either mode, unmarked and unlogged, with or without the field", async () => {
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      for (const confirmation of [undefined, "ask"]) {
        expect(await gateRun(request({ sql: "SELECT 1", confirmation }), clock)).toEqual({
          kind: "run",
          unconfirmed: false,
        });
      }
    }
    expect(warn).not.toHaveBeenCalled();
  });

  test("ask answers 428 in advisory", async () => {
    const decision = await gateRun(request({ confirmation: "ask" }), clock);
    expect(decision).toEqual({
      kind: "answer",
      status: 428,
      body: {
        error: CONFIRMATION_REQUIRED_MESSAGE,
        code: ApiErrorCode.CONFIRMATION_REQUIRED,
        confirmation: {
          token: expect.any(String),
          expiresAt: new Date(NOW + 300_000).toISOString(),
          unreadable: false,
          typedConfirmation: null,
          classificationFailed: false,
        },
      },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test("absent answers 428 in required", async () => {
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    const decision = await gateRun(request(), clock);
    expect(decision).toMatchObject({ kind: "answer", status: 428, body: { code: "CONFIRMATION_REQUIRED" } });
  });

  test("the 428's token runs the request once, and the verifier accepts it for that request", async () => {
    const asked = request({ confirmation: "ask" });
    const token = tokenOf(await gateRun(asked, clock));
    const confirmed = request({ confirmation: { token } });
    expect(await gateRun(confirmed, clock)).toEqual({ kind: "run", unconfirmed: false });
    expect(await gateRun(confirmed, clock)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: "this confirmation has already been used", code: ApiErrorCode.CONFIRMATION_INVALID },
    });
    // The verifier itself, outside the gate, binds the same request.
    forgetUsedRunConfirmations();
    expect(
      await verifyRunConfirmation(
        token,
        {
          issuer: asked.issuer,
          connection: asked.connection,
          fingerprintFields: [],
          catalog: asked.catalog,
          route: asked.route,
          statement: asked.sql,
          params: asked.params,
          verdict: { decision: "confirm", unreadable: false, typedConfirmation: null, classificationFailed: false },
        },
        clock,
      ),
    ).toEqual({ valid: true });
  });

  test("a present token is verified in both modes, even for a statement that needs none", async () => {
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      expect(await gateRun(request({ sql: "SELECT 1", confirmation: { token: crypto.randomUUID() } }), clock)).toEqual({
        kind: "answer",
        status: 400,
        body: { error: "this confirmation could not be verified", code: ApiErrorCode.CONFIRMATION_INVALID },
      });
    }
  });

  test("a refused reading runs unconfirmed in advisory without the field, and is refused when asked or required", async () => {
    const engine = standInRecord({
      read: () => undefined,
      typedConfirmation: () => ({ type: "connection-name", targets: ["every key"] }),
    });
    const nameless = { ...orders, type: STAND_IN_TYPE, name: "" };
    const refused = { kind: "answer" as const, status: 400, body: { error: TYPED_NAME_MISSING_REFUSAL } };
    // The stand-in's record is composed in the published catalog, whose composition warns about a package's engine
    // (an explain format Studio offers no plan for); the count below is the gate's warning alone.
    warn.mockClear();
    expect(await gateRun(request({ engine, connection: nameless, sql: "wipe" }), clock)).toEqual({
      kind: "run",
      unconfirmed: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await gateRun(request({ engine, connection: nameless, sql: "wipe", confirmation: "ask" }), clock)).toEqual(
      refused,
    );
    expect(
      await gateRun(request({ engine, connection: nameless, sql: "wipe", confirmation: { token: "x" } }), clock),
    ).toEqual(refused);
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    expect(await gateRun(request({ engine, connection: nameless, sql: "wipe" }), clock)).toEqual(refused);
  });

  test("the row's typed confirmation rides on the 428", async () => {
    const engine = standInRecord({
      read: () => undefined,
      typedConfirmation: () => ({ type: "connection-name", targets: ["every key"] }),
    });
    const decision = await gateRun(
      request({ engine, connection: { ...orders, type: STAND_IN_TYPE }, sql: "wipe", confirmation: "ask" }),
      clock,
    );
    expect(decision).toMatchObject({
      status: 428,
      body: {
        confirmation: { typedConfirmation: { type: "connection-name", expected: "Orders", targets: ["every key"] } },
      },
    });
  });

  test("a reader that throws asks, marked classificationFailed, and logs no text", async () => {
    const secret = crypto.randomUUID();
    const engine = standInRecord({
      read: () => {
        throw new RangeError(`the reader choked on ${secret}`);
      },
    });
    const connection = { ...orders, type: STAND_IN_TYPE };
    const decision = await gateRun(request({ engine, connection, sql: secret, confirmation: "ask" }), clock);
    expect(decision).toMatchObject({
      status: 428,
      body: { confirmation: { classificationFailed: true, unreadable: false, typedConfirmation: null } },
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toEqual([
      "The confirmation gate could not read a statement, so it asks for a confirmation",
      undefined,
      { route: "api/db/query", type: STAND_IN_TYPE, errorName: "RangeError" },
    ]);
    expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
    // Its token confirms the failed reading, and the resend runs.
    const token = tokenOf(decision);
    expect(await gateRun(request({ engine, connection, sql: secret, confirmation: { token } }), clock)).toEqual({
      kind: "run",
      unconfirmed: false,
    });
  });

  test("an explain request is not classified", async () => {
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    for (const confirmation of [undefined, "ask"]) {
      expect(await gateRun(request({ explain: "built", confirmation }), clock)).toEqual({
        kind: "run",
        unconfirmed: false,
      });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  test("a plan asked by request is classified, and a statement the gate would confirm or refuse is refused with no token, in every mode", async () => {
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      for (const confirmation of [undefined, "ask"]) {
        expect(await gateRun(request({ explain: "by-request", sql: "SELECT 1", confirmation }), clock)).toEqual({
          kind: "run",
          unconfirmed: false,
        });
        for (const connection of [orders, { ...orders, environment: "production" as const }]) {
          expect(
            await gateRun(request({ explain: "by-request", sql: "DELETE FROM t", connection, confirmation }), clock),
          ).toEqual({ kind: "answer", status: 400, body: { error: PLAN_BY_REQUEST_REFUSAL } });
        }
      }
    }
    expect(PLAN_BY_REQUEST_REFUSAL).toBe(
      "This engine plans a statement Studio sends it, so Studio asks it for a plan only of a statement its run gate runs without asking for a confirmation, and this statement is not one: nothing was sent.",
    );
  });

  test.each([
    "Ask",
    "",
    true,
    null,
    1,
    [],
    {},
    { token: 1 },
    { token: "" },
    { typed: "b" },
    { token: "a", typed: 1 },
    { token: "a", typed: null },
    { token: "a", typed: "b", extra: "c" },
  ])("a malformed confirmation field is refused (%p)", async (confirmation) => {
    expect(await gateRun(request({ confirmation }), clock)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: CONFIRMATION_FIELD_MESSAGE },
    });
  });

  test("a malformed field is refused on an explain request too", async () => {
    expect(await gateRun(request({ explain: "built", confirmation: 1 }), clock)).toMatchObject({ status: 400 });
  });

  test("an unreadable mode setting is refused by name, never read as advisory", async () => {
    process.env.LIBREDB_RUN_CONFIRMATION = "strict";
    await expect(gateRun(request(), clock)).rejects.toThrow(INVALID_RUN_CONFIRMATION_SETTING);
  });
});

describe("control 3.47: the production escalation and the typed check (6c)", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  let warn: ReturnType<typeof spyOn>;
  let error: ReturnType<typeof spyOn>;
  let name: string;
  let production: DatabaseConnection;

  const NOT_ASKED = "this statement asks for no typed confirmation";
  const MISMATCH = "the typed confirmation does not match what this statement asks to be typed";
  const ANOTHER_READING = "this confirmation was issued for another reading of the statement";
  const invalid = (reason: string) => ({
    kind: "answer" as const,
    status: 400,
    body: { error: reason, code: ApiErrorCode.CONFIRMATION_INVALID },
  });
  const RUNS = { kind: "run" as const, unconfirmed: false };

  beforeEach(() => {
    delete process.env.LIBREDB_RUN_CONFIRMATION;
    forgetUsedRunConfirmations();
    warn = spyOn(logger, "warn").mockImplementation(() => {});
    error = spyOn(logger, "error").mockImplementation(() => {});
    name = crypto.randomUUID();
    production = { ...orders, name, environment: "production" };
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
  });

  test("the typed 428's sentence names the token and typed", () => {
    expect(CONFIRMATION_TYPED_MESSAGE).toBe(
      "This statement needs a typed confirmation before it runs: send the same request again with the confirmation token in this answer and, as typed, the value its typedConfirmation expects.",
    );
  });

  test("a write on production answers 428 naming the name, to absent or ask in either mode", async () => {
    const asked = {
      kind: "answer" as const,
      status: 428,
      body: {
        error: CONFIRMATION_TYPED_MESSAGE,
        code: ApiErrorCode.CONFIRMATION_REQUIRED,
        confirmation: {
          token: expect.any(String),
          expiresAt: new Date(NOW + 300_000).toISOString(),
          unreadable: false,
          typedConfirmation: { type: "connection-name" as const, expected: name, targets: [] },
          classificationFailed: false,
        },
      },
    };
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      // oxlint-disable-next-line no-await-in-loop -- each mode is set in the environment before its run.
      expect(await gateRun(request({ connection: production }), clock)).toEqual(asked);
      // oxlint-disable-next-line no-await-in-loop -- each mode is set in the environment before its run.
      expect(await gateRun(request({ connection: production, confirmation: "ask" }), clock)).toEqual(asked);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  test("advisory spares no write on production that sends no field, and still spares one off production", async () => {
    expect(await gateRun(request({ connection: production }), clock)).toMatchObject({ kind: "answer", status: 428 });
    expect(warn).not.toHaveBeenCalled();
    const staging = { ...production, environment: "staging" as const };
    expect(await gateRun(request({ connection: staging }), clock)).toEqual({ kind: "run", unconfirmed: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("a token without typed on production answers 428 with a new token, and the sent one is not spent", async () => {
    const token = tokenOf(await gateRun(request({ connection: production, confirmation: "ask" }), clock));
    const again = await gateRun(request({ connection: production, confirmation: { token } }), clock);
    expect(again).toMatchObject({
      kind: "answer",
      status: 428,
      body: {
        error: CONFIRMATION_TYPED_MESSAGE,
        confirmation: { typedConfirmation: { type: "connection-name", expected: name, targets: [] } },
      },
    });
    expect(tokenOf(again)).not.toBe(token);
    expect(await gateRun(request({ connection: production, confirmation: { token, typed: name } }), clock)).toEqual(
      RUNS,
    );
  });

  test("another typed value is refused, and the token is not spent", async () => {
    const token = tokenOf(await gateRun(request({ connection: production, confirmation: "ask" }), clock));
    for (const typed of [crypto.randomUUID(), name.toUpperCase(), ` ${name}`, ""]) {
      // oxlint-disable-next-line no-await-in-loop -- one token, refused value after value, must stay unspent.
      expect(await gateRun(request({ connection: production, confirmation: { token, typed } }), clock)).toEqual(
        invalid(MISMATCH),
      );
    }
    expect(await gateRun(request({ connection: production, confirmation: { token, typed: name } }), clock)).toEqual(
      RUNS,
    );
  });

  test("the name with its token runs once, then the token is used", async () => {
    const token = tokenOf(await gateRun(request({ connection: production, confirmation: "ask" }), clock));
    const confirmed = request({ connection: production, confirmation: { token, typed: name } });
    expect(await gateRun(confirmed, clock)).toEqual(RUNS);
    expect(await gateRun(confirmed, clock)).toEqual(invalid("this confirmation has already been used"));
  });

  test("a read on production runs with no field and with ask", async () => {
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      for (const confirmation of [undefined, "ask"]) {
        // oxlint-disable-next-line no-await-in-loop -- each mode is set in the environment before its run.
        expect(await gateRun(request({ connection: production, sql: "SELECT 1", confirmation }), clock)).toEqual(RUNS);
      }
    }
    expect(warn).not.toHaveBeenCalled();
  });

  test("a token minted off production is another reading once the connection is production, and the reverse", async () => {
    const development = { ...production, environment: "development" as const };
    const offProduction = tokenOf(await gateRun(request({ connection: development, confirmation: "ask" }), clock));
    expect(
      await gateRun(request({ connection: production, confirmation: { token: offProduction, typed: name } }), clock),
    ).toEqual(invalid(ANOTHER_READING));
    const onProduction = tokenOf(await gateRun(request({ connection: production, confirmation: "ask" }), clock));
    expect(
      await gateRun(request({ connection: development, confirmation: { token: onProduction, typed: name } }), clock),
    ).toEqual(invalid(NOT_ASKED));
  });

  test("after a rename, the old name does not match and the new one is another reading", async () => {
    const token = tokenOf(await gateRun(request({ connection: production, confirmation: "ask" }), clock));
    const renamed = { ...production, name: crypto.randomUUID() };
    expect(await gateRun(request({ connection: renamed, confirmation: { token, typed: name } }), clock)).toEqual(
      invalid(MISMATCH),
    );
    expect(
      await gateRun(request({ connection: renamed, confirmation: { token, typed: renamed.name } }), clock),
    ).toEqual(invalid(ANOTHER_READING));
  });

  test("a row's own typed ask is checked too, on any environment", async () => {
    const lease = crypto.randomUUID();
    const sql = `wipe-lease ${lease}`;
    const engine = standInRecord({
      operations: new Set(["wipe"]),
      read: (text) => (text.startsWith("wipe") ? ["wipe"] : []),
      typedConfirmation: (text) => (text === sql ? { type: "text", text: lease } : undefined),
    });
    const connection = { ...orders, type: STAND_IN_TYPE, environment: "development" as const };
    const asked = await gateRun(request({ engine, connection, sql, confirmation: "ask" }), clock);
    expect(asked).toMatchObject({
      status: 428,
      body: {
        error: CONFIRMATION_TYPED_MESSAGE,
        confirmation: { typedConfirmation: { type: "text", expected: lease } },
      },
    });
    const token = tokenOf(asked);
    expect(await gateRun(request({ engine, connection, sql, confirmation: { token } }), clock)).toMatchObject({
      status: 428,
    });
    expect(await gateRun(request({ engine, connection, sql, confirmation: { token, typed: lease } }), clock)).toEqual(
      RUNS,
    );
  });

  test("typed on a statement that asks none is refused, in both modes", async () => {
    const asked = tokenOf(await gateRun(request({ confirmation: "ask" }), clock));
    for (const mode of ["advisory", "required"]) {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      // oxlint-disable-next-line no-await-in-loop -- each mode is set in the environment before its run.
      expect(await gateRun(request({ confirmation: { token: asked, typed: "x" } }), clock)).toEqual(invalid(NOT_ASKED));
      expect(
        // oxlint-disable-next-line no-await-in-loop -- each mode is set in the environment before its run.
        await gateRun(request({ sql: "SELECT 1", confirmation: { token: crypto.randomUUID(), typed: "x" } }), clock),
      ).toEqual(invalid(NOT_ASKED));
    }
    // Not spent by the refusal.
    expect(await gateRun(request({ confirmation: { token: asked } }), clock)).toEqual(RUNS);
  });

  test("a reader that throws on production asks for the name, and a nameless production connection is refused", async () => {
    const engine = standInRecord({
      read: () => {
        throw new RangeError("the reader choked");
      },
    });
    const connection = { ...production, type: STAND_IN_TYPE };
    expect(await gateRun(request({ engine, connection, sql: "wipe", confirmation: "ask" }), clock)).toMatchObject({
      status: 428,
      body: {
        error: CONFIRMATION_TYPED_MESSAGE,
        confirmation: {
          classificationFailed: true,
          unreadable: false,
          typedConfirmation: { type: "connection-name", expected: name, targets: [] },
        },
      },
    });
    expect(
      await gateRun(
        request({ engine, connection: { ...connection, name: "" }, sql: "wipe", confirmation: "ask" }),
        clock,
      ),
    ).toEqual({ kind: "answer", status: 400, body: { error: TYPED_NAME_MISSING_REFUSAL } });
    expect(error).toHaveBeenCalledTimes(2);
  });

  test("a write on a nameless production connection is refused when asked and, in advisory, when no field is sent", async () => {
    const refused = { kind: "answer" as const, status: 400, body: { error: TYPED_NAME_MISSING_REFUSAL } };
    expect(await gateRun(request({ connection: { ...production, name: "" }, confirmation: "ask" }), clock)).toEqual(
      refused,
    );
    expect(await gateRun(request({ connection: { ...production, name: "" } }), clock)).toEqual(refused);
    expect(warn).not.toHaveBeenCalled();
  });
});

/* oxlint-disable no-await-in-loop -- each gate call runs after the one before, so a token is spent in its order. */
describe("control 3.47: the gate on an engine a provider package serves", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  let warn: ReturnType<typeof spyOn>;
  let error: ReturnType<typeof spyOn>;

  beforeEach(() => {
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    forgetUsedRunConfirmations();
    warn = spyOn(logger, "warn").mockImplementation(() => {});
    error = spyOn(logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
  });

  /** A connection of the package's engine, its type an id Studio does not ship. */
  const kv = {
    id: "pkg-gate",
    name: "Keys",
    type: "acmegate",
    host: "kv.internal",
    createdAt: new Date(0),
  } as unknown as EngineConnection;

  /**
   * The server catalog's record of the package's engine, its minimal manifest changed by `edit`, its register row
   * reviewing the grammar it declares and granting `grants`, every other claim at its restrictive value.
   */
  const declared = (edit: (engine: EditableEngine) => void = () => undefined, grants: Partial<RegisterGrants> = {}) =>
    packageEngine("acmegate", edit, grants);

  function packageRequest(overrides: Partial<RunGateRequest> = {}): RunGateRequest {
    return request({ connection: kv, engine: declared(), ...overrides });
  }

  test("a package engine no register row reviews asks about every statement, a read included, and a production connection asks its name", async () => {
    const unreviewed = [
      packageEngine("acmegate"),
      packageEngine("acmegate", undefined, { grammarSha256: grammarSha256({ planted: randomUUID() }) }),
      packageEngine("acmegate", undefined, { grammarSha256: null }),
    ];
    for (const engine of unreviewed) {
      expect(engine.grants.reviewedGrammar).toBe(false);
      // A read and a run that never closes ask as a write does, and none is reported unreadable: nothing is read.
      for (const sql of ["SELECT 1", "SELECT 'never closed", "DELETE FROM t"]) {
        expect([sql, await gateRun(packageRequest({ engine, sql }), clock)]).toMatchObject([
          sql,
          {
            kind: "answer",
            status: 428,
            body: { confirmation: { unreadable: false, typedConfirmation: null, classificationFailed: false } },
          },
        ]);
      }
      const production = { ...kv, environment: "production" } as EngineConnection;
      expect(
        await gateRun(packageRequest({ engine, connection: production, sql: "SELECT 1", confirmation: "ask" }), clock),
      ).toMatchObject({
        status: 428,
        body: {
          error: CONFIRMATION_TYPED_MESSAGE,
          confirmation: { typedConfirmation: { type: "connection-name", expected: "Keys", targets: [] } },
        },
      });
      expect(
        await gateRun(packageRequest({ engine, connection: { ...production, name: "" }, sql: "SELECT 1" }), clock),
      ).toEqual({ kind: "answer", status: 400, body: { error: TYPED_NAME_MISSING_REFUSAL } });
    }
  });

  test("a package run is classified under the declared grammar its register row reviewed: a read runs, a write asks, a production connection asks its name", async () => {
    for (const sql of ["SELECT 1", "-- a note\nSELECT id FROM t"]) {
      expect(await gateRun(packageRequest({ sql }), clock)).toEqual({ kind: "run", unconfirmed: false });
    }
    // A write, a write in a later statement of the split, and text the declared grammar cannot close each ask.
    for (const [sql, unreadable] of [
      ["DELETE FROM t", false],
      ["SELECT 1; DROP TABLE x", false],
      ["SELECT 'never closed", true],
    ] as const) {
      const asked = await gateRun(packageRequest({ sql }), clock);
      expect(asked).toMatchObject({
        kind: "answer",
        status: 428,
        body: {
          error: CONFIRMATION_REQUIRED_MESSAGE,
          code: ApiErrorCode.CONFIRMATION_REQUIRED,
          confirmation: { unreadable, typedConfirmation: null, classificationFailed: false },
        },
      });
      // The token binds the package's connection by its fields, and runs the request it was issued for once.
      const retry = packageRequest({ sql, confirmation: { token: tokenOf(asked) } });
      expect(await gateRun(retry, clock)).toEqual({ kind: "run", unconfirmed: false });
      expect(await gateRun(retry, clock)).toMatchObject({ kind: "answer", status: 400 });
    }

    const production = { ...kv, environment: "production" } as EngineConnection;
    expect(
      await gateRun(packageRequest({ connection: production, sql: "DELETE FROM t", confirmation: "ask" }), clock),
    ).toMatchObject({
      status: 428,
      body: {
        error: CONFIRMATION_TYPED_MESSAGE,
        confirmation: { typedConfirmation: { type: "connection-name", expected: "Keys", targets: [] } },
      },
    });
    expect(
      await gateRun(packageRequest({ connection: { ...production, name: "" }, sql: "DELETE FROM t" }), clock),
    ).toEqual({ kind: "answer", status: 400, body: { error: TYPED_NAME_MISSING_REFUSAL } });
    // A read still runs on production.
    expect(await gateRun(packageRequest({ connection: production, sql: "SELECT 1" }), clock)).toEqual({
      kind: "run",
      unconfirmed: false,
    });
  });

  test("a package's loosening claims are counted only as its register row grants them for the grammar it reviewed: a granted text-not-SQL claim and exempt form spare, ungranted ones still ask", async () => {
    const form = ["ALTER", "SESSION", "SET"];
    /**
     * The declaration claims its text is not SQL and exempts ALTER SESSION SET, and states the statement language data
     * its row reviews, without which no package row grants text-not-SQL.
     */
    const loose = (declaration: EditableEngine) => {
      withStatementLanguageData(declaration);
      const sqlText = declaration.sqlText as { readsSqlText: boolean; grammar: { confirmExemptForms: string[][] } };
      sqlText.readsSqlText = false;
      sqlText.grammar.confirmExemptForms = [form];
    };
    const both = { readsSqlText: false, confirmExemptForms: [form] };
    const granted = declared(loose, both);
    expect(granted.statementGrammar?.confirmExemptForms).toEqual([form]);
    expect(granted.grants).toMatchObject({ reviewedGrammar: true, readsSqlText: false, confirmExemptForms: [form] });
    // Both claims granted: the form runs, and the text is neither checked for an unreadable run nor split.
    const spared = ["ALTER SESSION SET search_path = x", "SELECT 'never closed", "SELECT 1; DROP TABLE x"];
    for (const sql of [...spared, "SELECT 1"]) {
      expect([sql, await gateRun(packageRequest({ engine: granted, sql }), clock)]).toEqual([
        sql,
        { kind: "run", unconfirmed: false },
      ]);
    }
    expect(await gateRun(packageRequest({ engine: granted, sql: "DELETE FROM t" }), clock)).toMatchObject({
      kind: "answer",
      status: 428,
    });
    // A claim the row does not grant, and a claim only the row lists, is read at its restrictive value.
    for (const engine of [declared(loose), declared(withStatementLanguageData, both)]) {
      for (const sql of [...spared, "DELETE FROM t"]) {
        expect([sql, await gateRun(packageRequest({ engine, sql }), clock)]).toMatchObject([
          sql,
          { kind: "answer", status: 428 },
        ]);
      }
    }
  });

  test("a package engine with no SQL text whose register row grants its language's claims under the language digest runs a read with no confirmation, and asks with the row's digest one byte off", async () => {
    /**
     * The declaration states no SQL text and the confirmation data of a request language whose reader names no
     * operation and is the gate's whole answer, analysed for safety and bounded by no text size.
     */
    const data: NonNullable<StatementLanguageData> = {
      ...ACME_LANGUAGE_DATA,
      name: "acmeread",
      confirmation: { ...ACME_LANGUAGE_DATA.confirmation, safetyAnalysis: true, maxTextBytes: null },
    };
    const requestShaped = (declaration: EditableEngine) => {
      withStatementLanguageData(declaration, data);
      const members = declaration as Record<string, unknown>;
      delete members.sqlText;
      delete members.sqlWriting;
      delete members.migrationDdl;
    };
    const both = { readsSqlText: false, decidesAlone: true };
    const granted = packageEngine("acmegate", requestShaped, both);
    expect(granted.statementGrammar).toBeNull();
    expect(granted.grants).toMatchObject({ reviewedGrammar: false, readsSqlText: false, decidesAlone: true });
    for (const sql of ['{"read": "topics"}', '{"read": "partitions", "topic": "delete"}']) {
      expect([sql, await gateRun(packageRequest({ engine: granted, sql }), clock)]).toEqual([
        sql,
        { kind: "run", unconfirmed: false },
      ]);
    }

    // The row's language digest one byte off, and a row granting neither claim: the gate asks about every statement.
    const reviewed = declaredLanguageSha256(admittedManifest("acmegate", requestShaped));
    const changed = `${reviewed.slice(0, -1)}${reviewed.endsWith("0") ? "1" : "0"}`;
    for (const engine of [
      packageEngine("acmegate", requestShaped, { ...both, languageSha256: changed }),
      packageEngine("acmegate", requestShaped, {}),
    ]) {
      expect(engine.grants).toMatchObject({ reviewedGrammar: false, readsSqlText: true, decidesAlone: false });
      expect(await gateRun(packageRequest({ engine, sql: '{"read": "topics"}' }), clock)).toMatchObject({
        kind: "answer",
        status: 428,
        body: { confirmation: { unreadable: false, typedConfirmation: null, classificationFailed: false } },
      });
    }
  });

  test("a package's explain claim is read as declared where its register row reviewed a grammar declaring that ANALYZE executes, as the legacy gate read it", async () => {
    // The row reviews the grammar by its digest, which covers `explainExecutesWithAnalyze`, so a reviewed true is read
    // as declared, as the legacy records read PostgreSQL's: a plain EXPLAIN of a write only plans and runs without
    // asking, and an analyzed write still asks.
    const executesUnderAnalyze = declared((declaration) => {
      const sqlText = declaration.sqlText as { grammar: { explainExecutesWithAnalyze: boolean } };
      sqlText.grammar.explainExecutesWithAnalyze = true;
    });
    expect([executesUnderAnalyze.grants.reviewedGrammar, executesUnderAnalyze.explainReading]).toEqual([
      true,
      "declared",
    ]);
    for (const sql of [
      "EXPLAIN ANALYZE DELETE FROM t",
      "EXPLAIN (ANALYZE) DELETE FROM t",
      "EXPLAIN ANALYZE WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
    ]) {
      expect([sql, await gateRun(packageRequest({ engine: executesUnderAnalyze, sql }), clock)]).toMatchObject([
        sql,
        { kind: "answer", status: 428 },
      ]);
    }
    for (const sql of [
      "EXPLAIN UPDATE t SET x = 1",
      "EXPLAIN (ANALYZE false) UPDATE t SET x = 1",
      "EXPLAIN ANALYZE SELECT 1",
      "EXPLAIN DELETE FROM t",
    ]) {
      expect([sql, await gateRun(packageRequest({ engine: executesUnderAnalyze, sql }), clock)]).toEqual([
        sql,
        { kind: "run", unconfirmed: false },
      ]);
    }
    const plansOnly = declared((declaration) => {
      const sqlText = declaration.sqlText as { grammar: { explainExecutesWithAnalyze: boolean } };
      sqlText.grammar.explainExecutesWithAnalyze = false;
    });
    // A reviewed false is still read both ways: an engine whose EXPLAIN ANALYZE does run the statement and that
    // declares false (DuckDB deletes the rows of `EXPLAIN ANALYZE DELETE`) would otherwise run it unconfirmed.
    expect([plansOnly.grants.reviewedGrammar, plansOnly.explainReading]).toEqual([true, "either"]);
    for (const sql of ["EXPLAIN ANALYZE DELETE FROM t", "EXPLAIN UPDATE t SET x = 1"]) {
      expect([sql, await gateRun(packageRequest({ engine: plansOnly, sql }), clock)]).toMatchObject([
        sql,
        { kind: "answer", status: 428 },
      ]);
    }
    expect(await gateRun(packageRequest({ engine: plansOnly, sql: "EXPLAIN ANALYZE SELECT 1" }), clock)).toEqual({
      kind: "run",
      unconfirmed: false,
    });
  });

  test("the committed packages' explain claims: an analyzed write asks on DuckDB and MySQL, and a planned write runs on PostgreSQL", async () => {
    const catalog = await servingCommittedPackagesWithFunctions(
      "provider-duckdb",
      "provider-mysql",
      "provider-postgres",
    );
    const recordOf = (id: string) => {
      const record = catalog.engines.get(id);
      if (record === undefined) throw new Error(`the catalog serves no ${id}`);
      return record;
    };
    const run = (id: string, sql: string) =>
      gateRun(request({ connection: { ...orders, type: id } as DatabaseConnection, engine: recordOf(id), sql }), clock);
    for (const id of ["duckdb", "mysql"]) {
      // Each leaves the claim out or states it false, both read as false.
      expect([id, recordOf(id).statementGrammar?.explainExecutesWithAnalyze === true]).toEqual([id, false]);
      expect([id, recordOf(id).grants.reviewedGrammar, recordOf(id).explainReading]).toEqual([id, true, "either"]);
      expect([id, await run(id, "EXPLAIN ANALYZE DELETE FROM t")]).toMatchObject([id, { kind: "answer", status: 428 }]);
      expect([id, await run(id, "EXPLAIN SELECT 1")]).toEqual([id, { kind: "run", unconfirmed: false }]);
    }
    expect([recordOf("postgres").grants.reviewedGrammar, recordOf("postgres").explainReading]).toEqual([
      true,
      "declared",
    ]);
    expect(await run("postgres", "EXPLAIN ANALYZE DELETE FROM t")).toMatchObject({ kind: "answer", status: 428 });
    for (const sql of ["EXPLAIN UPDATE t SET x = 1", "EXPLAIN (ANALYZE false) UPDATE t SET x = 1"]) {
      expect([sql, await run("postgres", sql)]).toEqual([sql, { kind: "run", unconfirmed: false }]);
    }
  });

  test("a package whose grammar no register row reviewed has its explain claim read both ways", () => {
    for (const engine of [
      packageEngine("acmegate"),
      packageEngine("acmegate", undefined, { grammarSha256: grammarSha256({ planted: randomUUID() }) }),
    ]) {
      expect([engine.grants.reviewedGrammar, engine.explainReading]).toEqual([false, "either"]);
    }
  });

  test("a package reader that throws asks, marked classificationFailed, and logs the engine, never the statement", async () => {
    const broken = { ...declared().statementGrammar, script: undefined } as unknown as SqlGrammar;
    const engine = { ...declared(), statementGrammar: broken };
    const asked = await gateRun(packageRequest({ engine, sql: "SELECT secret_value" }), clock);
    expect(asked).toMatchObject({ status: 428, body: { confirmation: { classificationFailed: true } } });
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls[0])).not.toContain("secret_value");
    expect(error.mock.calls[0]?.[2]).toMatchObject({ route: "api/db/query", type: "acmegate" });
  });
});
/* oxlint-enable no-await-in-loop */

describe("control 3.47: one gate for every engine, reading the record's confirmation reader", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  let error: ReturnType<typeof spyOn>;

  beforeEach(() => {
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    forgetUsedRunConfirmations();
    error = spyOn(logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    error.mockRestore();
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
  });

  /** A connection of `type` named `Gate`, off production. */
  const connectionOf = (type: string) =>
    ({ id: `gate-${type}`, name: "Gate", type, host: "gate.internal", createdAt: new Date(0) }) as EngineConnection;

  /** What the gate does with a verdict, under the required mode and a request that asks. */
  const outcomeOf = (verdict: () => ConfirmationVerdict): string => {
    try {
      const { decision } = verdict();
      return decision === "run" ? "run" : decision === "confirm" ? "428" : "400";
    } catch {
      return "428";
    }
  };

  /** What the gate answered, read the same way. */
  const outcome = (decision: Awaited<ReturnType<typeof gateRun>>): string =>
    decision.kind === "run" ? "run" : String(decision.status);

  test("gateRun reads the record's confirmation reader: a package engine's reads its declared grammar and the statement language row its package binds, with the claims its record grants", async () => {
    // Its register row reviews the grammar it declares and grants neither loosening claim.
    const loose = packageEngine(
      "acmegate",
      (engine) => {
        const sqlText = engine.sqlText as { readsSqlText: boolean; grammar: { confirmExemptForms: string[][] } };
        sqlText.readsSqlText = false;
        sqlText.grammar.confirmExemptForms = [["ALTER", "SESSION", "SET"]];
      },
      {},
    );
    // The same grammar on a row that grants its exempt form.
    const exempt = packageEngine(
      "acmeexempt",
      (engine) => {
        const sqlText = engine.sqlText as { grammar: { confirmExemptForms: string[][] } };
        sqlText.grammar.confirmExemptForms = [["ALTER", "SESSION", "SET"]];
      },
      { confirmExemptForms: [["ALTER", "SESSION", "SET"]] },
    );
    const run = (engine: EngineRecord, sql: string) =>
      gateRun(request({ connection: connectionOf(engine.id), engine, sql, confirmation: "ask" }), clock).then(outcome);

    // A record's statement language row reads its statements: the stand-in's record, handed a row that cannot read
    // FLUSHALL, asks about it, and the same record with no row runs it.
    const unread = standInRecord({ read: (text) => (text.trim().toUpperCase() === "FLUSHALL" ? undefined : []) });
    expect(await run(unread, "FLUSHALL")).toBe("428");
    expect(await run(Object.freeze({ ...unread, statementLanguageRow: null }), "FLUSHALL")).toBe("run");
    // A package's engine is read under the grammar its declaration states, a granted exempt form is counted, and neither
    // ungranted claim is.
    expect(await run(exempt, "ALTER SESSION SET QUERY_TAG = 'x'")).toBe("run");
    expect(await run(loose, "ALTER SESSION SET QUERY_TAG = 'x'")).toBe("428");
    expect(await run(loose, "SELECT 1")).toBe("run");
    expect(await run(loose, "FLUSHALL")).toBe("run");

    // Every statement of the table, on every record, answers what that record's reader answers.
    const statements = [
      "SELECT 1",
      "DELETE FROM t",
      "SELECT 1; DROP TABLE x",
      "SELECT 'never closed",
      "FLUSHALL",
      "ALTER SESSION SET QUERY_TAG = 'x'",
    ];
    // LibreDB, the last engine with a legacy record, is served by its provider package since #3182, so every record
    // here is a package's, and the legacy record's half of the case (its verdict read as the reading of its type) left
    // with the legacy path (PP398).
    const served = servedEngineRecord("libredb");
    expect(served.source.package).not.toBeNull();
    expect(served.statementLanguageRow).not.toBeNull();
    for (const engine of [served, loose, exempt, packageEngine("acmeplain")]) {
      for (const sql of statements) {
        const { name, environment } = connectionOf(engine.id);
        // A package's record reads as its own members, its explain claim under either value: LibreDB's row is the one
        // its package's function table binds, read on the server only, so a text its reader refuses is refused before
        // any verdict; neither planted package declares statement language data, so its row is none.
        const row = engine.statementLanguageRow;
        const refusedOnServer = row?.refusesOnServer === true && row.refuse?.(sql) !== undefined;
        const expected = refusedOnServer
          ? "400"
          : outcomeOf(() =>
              confirmationVerdict(
                sql,
                {
                  engine: engine.id,
                  row: engine.statementLanguageRow,
                  grammar: engine.statementGrammar,
                  grants: engine.grants,
                  explainReading: "either",
                },
                name,
                environment,
              ),
            );
        // oxlint-disable-next-line no-await-in-loop -- each gate call runs after the one before.
        expect([engine.id, sql, await run(engine, sql)]).toEqual([engine.id, sql, expected]);
      }
    }
    expect(error).not.toHaveBeenCalled();
  });

  test("the gate reads the record's statement language row and never the connection's type, for the embedded store's package and a planted package alike", async () => {
    const run = (engine: EngineRecord, type: string, sql: string) =>
      gateRun(request({ connection: connectionOf(type), engine, sql, confirmation: "ask" }), clock).then(outcome);
    const reads = (engine: ClientEngine, sql: string) =>
      outcomeOf(() => confirmationVerdict(sql, readingOfEngine(engine), "Orders"));

    // The embedded store's record handed a row that names every statement's operation asks about a read, which its
    // own record, the row its package binds, runs. (The reading of the type libredb in the browser was the legacy
    // record's; the browser holds no package code, so it asks about every text since #3182, PP398.)
    const naming: EngineRecord = Object.freeze({
      ...servedEngineRecord("libredb"),
      statementLanguageRow: Object.freeze({
        operations: Object.freeze(new Set(["select"])),
        read: () => ["select"],
        decidesAlone: false,
      }),
    });
    expect(await run(servedEngineRecord("libredb"), "libredb", "SELECT 1")).toBe("run");
    expect(await run(naming, "libredb", "SELECT 1")).toBe("428");

    // LibreDB's verdict on a connection of its own type, read by its served record.
    const libredbVerdict = await run(servedEngineRecord("libredb"), "libredb", "FLUSHALL");
    // The stand-in's entry whose part names its package's own reader, which the browser does not hold, asks about every
    // text in the browser, while the stand-in's record with no row runs FLUSHALL.
    const rowless: EngineRecord = Object.freeze({ ...standInRecord({}), statementLanguageRow: null });
    expect(reads(standInEntry({ reader: "package-function", function: "confirmationReader" }), "FLUSHALL")).toBe("428");
    expect(await run(rowless, STAND_IN_TYPE, "FLUSHALL")).toBe("run");

    // A package's record whose register row reviewed its grammar runs FLUSHALL with no row, and asks about it handed
    // a planted row that does not decide alone, which the type of its connection never names.
    const reviewed = packageEngine("acmegate", undefined, {});
    expect(await run(reviewed, "acmegate", "FLUSHALL")).toBe("run");
    const planted = Object.freeze({
      operations: Object.freeze(new Set(["flushall"])),
      read: (text: string) => [text.trim().split(/\s+/)[0].toLowerCase()],
      decidesAlone: false,
    });
    const handed: EngineRecord = Object.freeze({ ...reviewed, statementLanguageRow: planted });
    expect(await run(handed, "acmegate", "FLUSHALL")).toBe("428");
    expect(await run(handed, "acmegate", "GET k")).toBe("run");

    // A connection of the stand-in's type read with LibreDB's record answers LibreDB's record's verdict.
    expect(await run(servedEngineRecord("libredb"), STAND_IN_TYPE, "FLUSHALL")).toBe(libredbVerdict);
    expect(await run(servedEngineRecord("libredb"), STAND_IN_TYPE, "FLUSHALL")).toBe("run");
    expect(error).not.toHaveBeenCalled();
  });
});

describe("control 3.47: the run routes' gate: an ask answered as a result", () => {
  const original = process.env.LIBREDB_RUN_CONFIRMATION;
  let warn: ReturnType<typeof spyOn>;
  let error: ReturnType<typeof spyOn>;

  beforeEach(() => {
    delete process.env.LIBREDB_RUN_CONFIRMATION;
    forgetUsedRunConfirmations();
    warn = spyOn(logger, "warn").mockImplementation(() => {});
    error = spyOn(logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    if (original === undefined) delete process.env.LIBREDB_RUN_CONFIRMATION;
    else process.env.LIBREDB_RUN_CONFIRMATION = original;
  });

  /** The token of the result `gateHttpRun` answers to "ask-as-result". */
  function resultTokenOf(decision: Awaited<ReturnType<typeof gateHttpRun>>): string {
    if (decision.kind !== "answer" || !("outcome" in decision.body)) throw new Error("expected the result");
    return decision.body.confirmation.token;
  }

  test("the value is the one the routes accept", () => {
    expect(ASK_AS_RESULT).toBe("ask-as-result");
  });

  test("a confirmation result is read only with its outcome and a token to send back", () => {
    const offer = { token: "t", typedConfirmation: null };
    expect(isRunConfirmationResult({ outcome: "confirmation-required", message: "m", confirmation: offer })).toBe(true);
    for (const body of [
      { outcome: "confirmation-required", message: "m", confirmation: { token: null } },
      { outcome: "confirmation-required", message: "m" },
      { outcome: "confirmation-required", message: "m", confirmation: null },
      { rows: [] },
      null,
      "confirmation-required",
    ]) {
      expect(isRunConfirmationResult(body)).toBe(false);
    }
  });

  test.each(["advisory", "required"])(
    "in %s, a write sent asking as a result is answered 200 with the offer and nothing runs",
    async (mode) => {
      process.env.LIBREDB_RUN_CONFIRMATION = mode;
      expect(await gateHttpRun(request({ confirmation: ASK_AS_RESULT }), clock)).toEqual({
        kind: "answer",
        status: 200,
        body: {
          outcome: "confirmation-required",
          message: CONFIRMATION_REQUIRED_MESSAGE,
          confirmation: {
            token: expect.any(String),
            expiresAt: new Date(NOW + 300_000).toISOString(),
            unreadable: false,
            typedConfirmation: null,
            classificationFailed: false,
          },
        },
      });
      expect(warn).not.toHaveBeenCalled();
    },
  );

  test("the result's token runs the request once; a reused, a wrong and an expired token are still refused", async () => {
    const token = resultTokenOf(await gateHttpRun(request({ confirmation: ASK_AS_RESULT }), clock));
    const confirmed = request({ confirmation: { token } });
    expect(await gateHttpRun(confirmed, clock)).toEqual({ kind: "run", unconfirmed: false });
    expect(await gateHttpRun(confirmed, clock)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: "this confirmation has already been used", code: ApiErrorCode.CONFIRMATION_INVALID },
    });
    expect(await gateHttpRun(request({ confirmation: { token: crypto.randomUUID() } }), clock)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: "this confirmation could not be verified", code: ApiErrorCode.CONFIRMATION_INVALID },
    });
    const late = resultTokenOf(await gateHttpRun(request({ confirmation: ASK_AS_RESULT }), clock));
    expect(await gateHttpRun(request({ confirmation: { token: late } }), () => NOW + 301_000)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: "this confirmation has expired", code: ApiErrorCode.CONFIRMATION_INVALID },
    });
    // Another statement is not confirmed by the token the result carried.
    const other = resultTokenOf(await gateHttpRun(request({ confirmation: ASK_AS_RESULT }), clock));
    expect(await gateHttpRun(request({ sql: "DELETE FROM u", confirmation: { token: other } }), clock)).toMatchObject({
      kind: "answer",
      status: 400,
      body: { code: ApiErrorCode.CONFIRMATION_INVALID },
    });
  });

  test("a production write's typed ask rides on the result", async () => {
    const name = crypto.randomUUID();
    const production = { ...orders, name, environment: "production" as const };
    const decision = await gateHttpRun(request({ connection: production, confirmation: ASK_AS_RESULT }), clock);
    expect(decision).toMatchObject({
      kind: "answer",
      status: 200,
      body: {
        outcome: "confirmation-required",
        message: CONFIRMATION_TYPED_MESSAGE,
        confirmation: { typedConfirmation: { type: "connection-name", expected: name, targets: [] } },
      },
    });
    const token = resultTokenOf(decision);
    expect(await gateHttpRun(request({ connection: production, confirmation: { token, typed: name } }), clock)).toEqual(
      { kind: "run", unconfirmed: false },
    );
  });

  test("a read asking as a result runs, and a refusal is the gate's 400", async () => {
    expect(await gateHttpRun(request({ sql: "SELECT 1", confirmation: ASK_AS_RESULT }), clock)).toEqual({
      kind: "run",
      unconfirmed: false,
    });
    const nameless = { ...orders, name: "", environment: "production" as const };
    expect(await gateHttpRun(request({ connection: nameless, confirmation: ASK_AS_RESULT }), clock)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: TYPED_NAME_MISSING_REFUSAL },
    });
  });

  test("every other field keeps the gate's own answer: ask and a missing field in required are 428", async () => {
    expect(await gateHttpRun(request({ confirmation: "ask" }), clock)).toMatchObject({
      kind: "answer",
      status: 428,
      body: { error: CONFIRMATION_REQUIRED_MESSAGE, code: ApiErrorCode.CONFIRMATION_REQUIRED },
    });
    expect(await gateHttpRun(request(), clock)).toEqual({ kind: "run", unconfirmed: true });
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    expect(await gateHttpRun(request(), clock)).toMatchObject({
      kind: "answer",
      status: 428,
      body: { code: ApiErrorCode.CONFIRMATION_REQUIRED },
    });
    expect(await gateHttpRun(request({ confirmation: { token: "x", extra: 1 } }), clock)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: CONFIRMATION_FIELD_MESSAGE },
    });
  });

  test("gateRun, the VS Code child's gate, refuses the value as a malformed field", async () => {
    expect(await gateRun(request({ route: "vscode/query/run", confirmation: ASK_AS_RESULT }), clock)).toEqual({
      kind: "answer",
      status: 400,
      body: { error: CONFIRMATION_FIELD_MESSAGE },
    });
  });
});

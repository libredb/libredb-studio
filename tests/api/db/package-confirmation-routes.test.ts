/**
 * A statement language's confirmation reader that is its package's own, read through the real routes: `POST
 * /api/db/query`, `POST /api/db/transaction` (its `query` action) and `POST /api/db/statement/analyze` on an engine an
 * admitted provider package serves, whose language data names the `package-function` reader and whose register row
 * reviews its grammar and that data. A statement the reader names an operation of is asked about by the run routes
 * (428) and by the analysis (`confirm`) with the same members; a statement it refuses is answered 400
 * `STATEMENT_REFUSED` with its sentence by both run routes, in advisory mode with no confirmation field off production
 * among them, and `refuse` with the same sentence by the analysis; and nothing is opened, executed or recorded for
 * either.
 *
 * The package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each of its functions calls the hook a case sets, its confirmation reader
 * among them, so a case reads every open and execute. Only `@/lib/auth` is mocked, and the query events sink's
 * recording is replaced to capture what a route hands it. Paths are built with `path.join` by the fixture, and no file
 * mode, link, line ending or timer is relied on.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import type { QueryEventInput } from "@/lib/query-events/types";
import { parseResponseJSON } from "../../helpers/mock-next";
import { admittedManifest, declaredLanguageSha256 } from "../../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import {
  DROP_CONFIRMATION,
  namingConfirmationReader,
  PLANTED_CONFIRMATION_FUNCTION,
  PLANTED_CONFIRMATION_LANGUAGE,
} from "../../helpers/planted-confirmation-readers";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const caller = { role: "admin", username: "admin", iat: 1_700_000_000 };
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => caller),
  readSession: mock(async () => ({ kind: "authenticated", session: caller })),
}));

/* The query events the routes record, captured in place of the sink's recording; governance is off in this file. */
const recordedEvents: QueryEventInput[] = [];
const realSink = { ...(await import("@/lib/query-events/sink")) };
mock.module("@/lib/query-events/sink", () => ({
  ...realSink,
  recordQueryEvent: (input: QueryEventInput) => {
    recordedEvents.push(input);
  },
}));

const query = await import("@/app/api/db/query/route");
const transaction = await import("@/app/api/db/transaction/route");
const analyze = await import("@/app/api/db/statement/analyze/route");
const factory = await import("@/lib/db/factory");

/** The refusal sentence the planted reader answers for a text of more than one line, generated at run time. */
const SENTENCE = `Send one statement per run (${randomUUID()}).`;

/** The planted package: a language naming `drop`, deciding alone, its reader the package's own. */
const READER: SessionPackage = {
  name: "acme-confirm-routes",
  engine: "acmeconfirmroutes",
  edit: (engine) => namingConfirmationReader(engine, DROP_CONFIRMATION),
};

/** Every call the package's hooks received, by name. */
const called: string[] = [];

/** The planted reader: a text of more than one line is refused, one starting with `drop` names `drop`. */
function confirmationReader(text: string): ConfirmationReading {
  if (text.includes("\n")) return { kind: "refusal", sentence: SENTENCE };
  return { kind: "operations", operations: text.startsWith("drop") ? ["drop"] : [] };
}

const providers = scratchDirectory("studio-package-confirmation-routes-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  const record = (name: string) => () => {
    called.push(name);
    return Promise.reject(new Error(`a route called ${name}`));
  };
  setHooks(READER.engine, {
    open: record("open"),
    close: record("close"),
    health: record("health"),
    execute: record("execute"),
    [PLANTED_CONFIRMATION_FUNCTION]: (...args: unknown[]) => {
      called.push(PLANTED_CONFIRMATION_FUNCTION);
      return confirmationReader(args[0] as string);
    },
  });
  await admitSessionPackages(providers, [READER], {
    [READER.engine]: {
      grammarSha256: declaredGrammarSha256(READER),
      statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
      languageSha256: declaredLanguageSha256(admittedManifest(READER.engine, READER.edit)),
      decidesAlone: true,
      readsSqlText: false,
    },
  });
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});
beforeEach(() => {
  delete process.env.LIBREDB_RUN_CONFIRMATION;
  called.length = 0;
  recordedEvents.length = 0;
});

/** A connection of the planted engine with its own id and a generated secret. */
function connection(): Record<string, unknown> {
  return { id: `conn-${randomUUID()}`, name: "Keys", type: READER.engine, host: "kv.local", password: randomUUID() };
}

/** The status and body `handler` answers for `body` posted to `url`. */
async function post(
  handler: { POST: (request: never) => Promise<Response> },
  url: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const response = await handler.POST(
    new Request(`http://localhost:3000${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

/** What each run route and the analysis answer for `sql`, sent with `confirmation`. */
async function answers(sql: string, confirmation?: unknown) {
  const field = confirmation === undefined ? {} : { confirmation };
  return {
    query: await post(query, "/api/db/query", { connection: connection(), sql, ...field }),
    transaction: await post(transaction, "/api/db/transaction", {
      connection: connection(),
      action: "query",
      sql,
      ...field,
    }),
    analysis: await post(analyze, "/api/db/statement/analyze", {
      connection: connection(),
      text: sql,
      selection: { start: 0, end: sql.length },
      cursor: 0,
    }),
  };
}

describe("control 3.47: a package language's confirmation reader through the run and analysis routes", () => {
  test("a statement the reader names an operation of is asked about by both run routes and the analysis, with the same members, and nothing is opened", async () => {
    const { query: queried, transaction: transacted, analysis } = await answers("drop items", "ask");
    for (const answer of [queried, transacted]) {
      expect(answer.status).toBe(428);
      expect(answer.body.code).toBe(ApiErrorCode.CONFIRMATION_REQUIRED);
      expect(answer.body.confirmation).toMatchObject({ unreadable: false, typedConfirmation: null });
    }
    expect(analysis).toEqual({
      status: 200,
      body: {
        decision: "confirm",
        statement: "drop items",
        range: { start: 0, end: 10 },
        route: "query",
        unreadable: false,
        typedConfirmation: null,
      },
    });
    expect(called.filter((name) => name !== PLANTED_CONFIRMATION_FUNCTION)).toEqual([]);
    expect(called.length).toBeGreaterThan(0);
    expect(recordedEvents).toEqual([]);
  });

  test("a statement the reader refuses is refused 400 with its sentence on both run routes and by the analysis, and nothing is opened, executed or recorded", async () => {
    // Advisory mode with no confirmation field off production, the mode that spares an ask, and the other two fields.
    for (const confirmation of [undefined, "ask"]) {
      const { query: queried, transaction: transacted, analysis } = await answers("read a\nread b", confirmation);
      for (const answer of [queried, transacted]) {
        expect({ confirmation, answer }).toEqual({
          confirmation,
          answer: { status: 400, body: { error: SENTENCE, code: ApiErrorCode.STATEMENT_REFUSED } },
        });
      }
      expect(analysis).toEqual({
        status: 200,
        body: {
          decision: "refuse",
          statement: "read a\nread b",
          range: { start: 0, end: 13 },
          refusal: SENTENCE,
        },
      });
    }
    process.env.LIBREDB_RUN_CONFIRMATION = "required";
    const required = await answers("read a\nread b", "ask");
    expect([required.query.status, required.transaction.status]).toEqual([400, 400]);
    expect(called.filter((name) => name !== PLANTED_CONFIRMATION_FUNCTION)).toEqual([]);
    expect(recordedEvents).toEqual([]);
  });
});

/**
 * A provider package's error kind carries none of the connection's credential to a client.
 *
 * A package raises a kind by throwing the value `providerError` of `@libredb/provider-sdk/errors` returns, and core
 * answers it as the Studio class of that kind (`packageFailureAnswer` in src/lib/api/package-errors.ts). Every string
 * the package chose travels with it: its message, its `name`, the engine code and the SQLSTATE of its record, and a key
 * of a forged record. Each passes core's scrub of the connection on every path a kind travels: the query route's
 * answer, the multi-query route's answer beside a warning, Test Connection's open answer and its degraded success, the
 * open and the listing of a typed connection's names, and a read-only statement's refusal with the MCP failure record
 * built from it. Each case runs on an engine whose register row grants its own words through the scrub and on one whose
 * row grants none.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), and opened by the real factory and the real host core; only `@/lib/auth`
 * is mocked. Every password is generated at run time, and absence is read with the scrub's own predicate
 * (`holdsSecretForm`) over every form `secretForms` derives, so no encoding of the password escapes the check.
 * Nothing awaits a timer.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomInt, randomUUID } from "node:crypto";
import { providerError } from "@libredb/provider-sdk/errors";
import { packageStatementFailure } from "@/lib/api/package-errors";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { errorKind, errorOutcome } from "@/lib/db/error-record";
import { connectionTextScrub, errorRecord, PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { holdsSecretForm, secretForms } from "@/lib/db/utils/server-text";
import { logger } from "@/lib/logger";
import { studioFailure } from "@/lib/mcp/output";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { parseResponseJSON } from "../helpers/mock-next";
import type { EditableEngine } from "../helpers/package-catalog";
import { admitSessionPackages, setHooks } from "../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { SCHEMA_MODEL } from "../helpers/server-level-package";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin", iat: 1_700_000_000 })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin", iat: 1_700_000_000 },
  })),
}));

const ROUTES = {
  query: await import("@/app/api/db/query/route"),
  "multi-query": await import("@/app/api/db/multi-query/route"),
  "test-connection": await import("@/app/api/db/test-connection/route"),
  "connection-containers": await import("@/app/api/db/connection-containers/route"),
};
const { clearProviderCache } = await import("@/lib/db/factory");

/** An engine whose register row grants no words, and one whose row grants its words through core's scrub. */
const CODE_ONLY = "acmekindcode";
const GRANTED = "acmekindwords";
const providers = scratchDirectory("studio-kind-scrub-");
let engines: Map<string, EngineRecord>;

/** The calls both packages offer, and an object tree whose top names the values of the `database` field. */
const OFFERED = ["console.endScope", "objects.tree"];
function listsDatabases(engine: EditableEngine): void {
  engine.objects = structuredClone(SCHEMA_MODEL) as never;
  engine.connection.dialog = { ...(engine.connection.dialog as Record<string, unknown>), containerField: "database" };
}

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  engines = await admitSessionPackages(
    providers,
    [
      { name: "acme-kind-code", engine: CODE_ONLY, offered: OFFERED, edit: listsDatabases },
      { name: "acme-kind-words", engine: GRANTED, offered: OFFERED, edit: listsDatabases },
    ],
    { [GRANTED]: { ownWords: "scrubbed" } },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
});
beforeEach(() => {
  delete process.env.LIBREDB_RUN_CONFIRMATION;
});

const HEALTH = { databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] };

/** Hooks of `engine`'s package that open, answer its health, end a scope and close; `hooks` replaces any of them. */
function hooksFor(engine: string, hooks: Record<string, (...args: unknown[]) => unknown> = {}): void {
  setHooks(engine, {
    open: () => Promise.resolve({ handle: { session: randomUUID() } }),
    close: () => Promise.resolve(),
    health: () => Promise.resolve(HEALTH),
    execute: () => Promise.reject(new Error("no execute was planned")),
    endScope: () => Promise.resolve({ openTransaction: "none" }),
    ...hooks,
  });
}

/** A result source answering one row. */
function oneRow() {
  let done = false;
  return {
    columns: [{ name: "key" }],
    next: () => {
      const rows = done ? [] : [["alpha"]];
      done = true;
      return Promise.resolve({ rows, done: true });
    },
    close: () => Promise.resolve(),
  };
}

/** A password of five generated upper-case letters and digits holding a digit, so it reads as a SQLSTATE. */
function sqlStatePassword(): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const rest = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");
  return `${randomInt(10)}${rest}`;
}

/** A connection of `engine` whose password is `password`. */
function connectionOf(
  engine: string,
  password: string,
): { id: string; name: string; type: string; host: string; password: string } {
  return { id: `conn-${randomUUID()}`, name: "Kinds", type: engine, host: "kinds.local", password };
}

/** `error` with its `name` set to `name`: a key the package chose, which a renderer reads. */
function named(error: Error, name: string): Error {
  error.name = name;
  return error;
}

/** Whether `value`, written as JSON, holds any form of `password` the scrub derives. */
function holdsPassword(value: unknown, password: string): boolean {
  return holdsSecretForm(JSON.stringify(value), secretForms([password]));
}

/** The status and body `route` answers for `body`. */
async function post(
  route: keyof typeof ROUTES,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const response = await ROUTES[route].POST(
    new Request(`http://localhost:3000/api/db/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

/** The message a code-only engine's client gets for a package's failure of `call` raising a kind of code `code`. */
const sentence = (call: string, code: string) =>
  `The provider package's ${call} failed (${code}); the server's log holds its words.`;

describe("control 3.43: every word a package's error kind carries to a client passes core's scrub", () => {
  test("every word a package's error kind carries to a client, a key or name it chose included, passes core's scrub on route answers, refusals and warnings", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [CODE_ONLY, GRANTED]) {
        const granted = engine === GRANTED;

        // The query route: an execute raising the query kind, its message, name and engine code the password, and
        // its SQLSTATE the password where the password reads as one.
        for (const password of [randomUUID(), sqlStatePassword()]) {
          const sqlState = /^(?=[A-Z]*\d)[0-9A-Z]{5}$/.test(password) ? { sqlState: password } : {};
          hooksFor(engine, {
            execute: () =>
              Promise.reject(
                named(
                  providerError("query", {
                    message: `no such key, as ${password} said`,
                    engineCode: password,
                    ...sqlState,
                  }),
                  password,
                ),
              ),
          });
          const failed = await post("query", { connection: connectionOf(engine, password), sql: "SELECT 1" });
          expect([engine, failed.status, failed.body.code, failed.body.kind, failed.body.error]).toEqual([
            engine,
            400,
            "QUERY_ERROR",
            "query",
            granted ? PROVIDER_TEXT_WITHHELD : sentence("execute", "QUERY_ERROR"),
          ]);
          expect(Object.hasOwn(failed.body, "sqlState")).toBe(false);
          expect(holdsPassword(failed.body, password)).toBe(false);
        }

        // A forged brand whose record holds a member the SDK does not define, its key the password: internal, and the
        // key reaches no answer.
        const forgedPassword = randomUUID();
        const forged = new Error("a forged record");
        Object.defineProperty(forged, Symbol.for("libredb.provider-error"), {
          value: Object.freeze({ kind: "query", [forgedPassword]: true }),
        });
        hooksFor(engine, { execute: () => Promise.reject(forged) });
        const internal = await post("query", { connection: connectionOf(engine, forgedPassword), sql: "SELECT 1" });
        expect([engine, internal.status, internal.body.code]).toEqual([engine, 500, "INTERNAL_ERROR"]);
        expect(holdsPassword(internal.body, forgedPassword)).toBe(false);

        // The multi-query route: a unit's warning holding the password beside the next unit's kinded failure.
        const scriptPassword = randomUUID();
        let units = 0;
        hooksFor(engine, {
          execute: () => {
            units += 1;
            if (units === 1) {
              return Promise.resolve({
                results: [oneRow()],
                warnings: [{ message: `deprecated, as ${scriptPassword} said`, code: scriptPassword }],
                executionTimeMs: 1,
                pageApplied: false,
              });
            }
            return Promise.reject(
              providerError("byte-budget-refusal", {
                message: `too large for ${scriptPassword}`,
                engineCode: scriptPassword,
              }),
            );
          },
        });
        const script = await post("multi-query", {
          connection: connectionOf(engine, scriptPassword),
          sql: "SELECT 1; SELECT 2",
        });
        expect([engine, script.status, script.body.hasError]).toEqual([engine, 200, true]);
        expect(holdsPassword(script.body, scriptPassword)).toBe(false);

        // Test Connection: an open raising the authentication kind answers its class, not-sent, and a health read
        // raising the timeout kind answers the degraded success; neither holds the password.
        const openPassword = randomUUID();
        hooksFor(engine, {
          open: () =>
            Promise.reject(
              named(
                providerError("authentication", { message: `denied ${openPassword}`, engineCode: openPassword }),
                openPassword,
              ),
            ),
        });
        const open = await post("test-connection", { connection: connectionOf(engine, openPassword) });
        expect([engine, open.status, open.body.code, open.body.outcome, open.body.error]).toEqual([
          engine,
          401,
          "AUTH_ERROR",
          "not-sent",
          granted ? PROVIDER_TEXT_WITHHELD : sentence("open", "AUTH_ERROR"),
        ]);
        expect(holdsPassword(open.body, openPassword)).toBe(false);

        const healthPassword = randomUUID();
        hooksFor(engine, {
          health: () =>
            Promise.reject(
              providerError("timeout", { message: `slow for ${healthPassword}`, engineCode: healthPassword }),
            ),
        });
        const health = await post("test-connection", { connection: connectionOf(engine, healthPassword) });
        expect([engine, health.status, health.body.degraded]).toEqual([engine, 200, true]);
        expect(health.body.message).toBe(
          `Connected, but this server answered no health data: ${granted ? PROVIDER_TEXT_WITHHELD : sentence("health", "TIMEOUT_ERROR")}`,
        );
        expect(holdsPassword(health.body, healthPassword)).toBe(false);

        // The names of a typed connection: an open, and a listing on an open session, raising the permission kind.
        for (const [hook, call] of [
          ["open", "open"],
          ["tree", "tree read"],
        ] as const) {
          const listPassword = randomUUID();
          hooksFor(engine, {
            [hook]: () =>
              Promise.reject(
                named(
                  providerError("permission", { message: `denied ${listPassword}`, engineCode: listPassword }),
                  listPassword,
                ),
              ),
          });
          const listed = await post("connection-containers", { connection: connectionOf(engine, listPassword) });
          expect([engine, call, listed.status, listed.body.kind, listed.body.error]).toEqual([
            engine,
            call,
            403,
            "permission",
            granted ? PROVIDER_TEXT_WITHHELD : sentence(call, listed.body.code as string),
          ]);
          expect(holdsPassword(listed.body, listPassword)).toBe(false);
        }

        // A read-only statement's refusal before send: the answer's message and the MCP failure record built from it.
        const refusalPassword = randomUUID();
        const connection = connectionOf(engine, refusalPassword);
        const scrub = connectionTextScrub({ ...connection, createdAt: new Date(0) }, undefined, "any");
        const record = engines.get(engine) as EngineRecord;
        const answer = packageStatementFailure(
          record,
          named(
            providerError("refused-before-send", {
              message: `refused for ${refusalPassword}`,
              engineCode: refusalPassword,
            }),
            refusalPassword,
          ),
          scrub,
          "api/mcp",
        );
        expect([engine, errorKind(answer), errorOutcome(answer)]).toEqual([engine, "refused-before-send", "not-sent"]);
        expect(holdsPassword((answer as Error).message, refusalPassword)).toBe(false);
        expect(holdsPassword(errorRecord(scrub, answer), refusalPassword)).toBe(false);
        expect(holdsPassword(studioFailure(answer, scrub), refusalPassword)).toBe(false);
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });
});

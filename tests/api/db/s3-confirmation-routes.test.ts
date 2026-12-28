/**
 * Real bundled S3 confirmation reader through `POST /api/db/query`, `POST /api/db/transaction` (`query` action), and
 * `POST /api/db/statement/analyze` (#3939): verifies that restricted, legacy, and read-only connections are refused
 * immediately with `STATEMENT_REFUSED` and no confirmation offer, while writable connections keep their existing
 * typed `connection-name` confirmation, and that cache reuse never crosses connection settings on the same id.
 *
 * Kept separate from `tests/api/db/package-confirmation-routes.test.ts`, which `tests/unit/write-confirmation-set.test.ts`
 * uses as its planted-only vacuity control. Only `@/lib/auth` and query-event recording are mocked; no network call runs.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import type { QueryEventInput } from "@/lib/query-events/types";
import { servingCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";
import { parseResponseJSON } from "../../helpers/mock-next";

const caller = { role: "admin", username: "admin", iat: 1_700_000_000 };
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => caller),
  readSession: mock(async () => ({ kind: "authenticated", session: caller })),
}));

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

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  installServerCatalog(await servingCommittedPackagesWithFunctions("provider-s3"));
});

afterAll(async () => {
  await factory.clearProviderCache();
  forgetServerCatalog();
});

beforeEach(() => {
  delete process.env.LIBREDB_RUN_CONFIRMATION;
  recordedEvents.length = 0;
});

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

describe("real bundled S3 connection-aware confirmation routes (#3939)", () => {
  test("run and analyze routes agree for restricted, writable, read-only, and legacy S3 connections", async () => {
    const secret = randomUUID();
    const command = "aws s3 rm s3://bucket/key";
    const conn = (writes?: string, readOnly?: boolean): Record<string, unknown> => ({
      id: "conn-s3-route",
      name: "Archive",
      type: "s3",
      host: "s3.us-east-1.amazonaws.com",
      user: "AKIAEXAMPLE",
      password: secret,
      ...(writes === undefined ? {} : { writes }),
      ...(readOnly === undefined ? {} : { readOnly }),
    });
    const check = async (connection: Record<string, unknown>) => ({
      query: await post(query, "/api/db/query", { connection, sql: command, confirmation: "ask" }),
      transaction: await post(transaction, "/api/db/transaction", {
        connection,
        action: "query",
        sql: command,
        confirmation: "ask",
      }),
      analyze: await post(analyze, "/api/db/statement/analyze", {
        connection,
        text: command,
        selection: { start: 0, end: command.length },
        cursor: 0,
      }),
    });

    const restricted = await check(conn("refuse"));
    expect(restricted.query.status).toBe(400);
    expect(restricted.query.body.code).toBe(ApiErrorCode.STATEMENT_REFUSED);
    expect(restricted.query.body.confirmation).toBeUndefined();
    expect(restricted.query.body.error).toStartWith("rm writes, and ");
    expect(restricted.transaction).toEqual(restricted.query);
    expect(restricted.analyze).toEqual({
      status: 200,
      body: {
        decision: "refuse",
        statement: command,
        range: { start: 0, end: command.length },
        refusal: restricted.query.body.error,
      },
    });
    expect(JSON.stringify(restricted)).not.toContain(secret);

    // Studio's editor sends `confirmation: "ask-as-result"`: a refusal stays 400 STATEMENT_REFUSED, never 200 offer.
    const askAsResultRefused = await post(query, "/api/db/query", {
      connection: conn("refuse"),
      sql: command,
      confirmation: "ask-as-result",
    });
    expect(askAsResultRefused).toEqual(restricted.query);

    // A read command on a restricted connection still analyzes as `run` without opening S3.
    const readCommand = "aws s3 ls s3://bucket/";
    expect(
      await post(analyze, "/api/db/statement/analyze", {
        connection: conn("refuse"),
        text: readCommand,
        selection: { start: 0, end: readCommand.length },
        cursor: 0,
      }),
    ).toEqual({
      status: 200,
      body: {
        decision: "run",
        statement: readCommand,
        range: { start: 0, end: readCommand.length },
        route: "query",
      },
    });

    const writable = await check(conn("allow"));
    expect(writable.query.status).toBe(428);
    expect(writable.query.body.code).toBe(ApiErrorCode.CONFIRMATION_REQUIRED);
    expect(writable.transaction.status).toBe(428);
    expect(writable.analyze).toEqual({
      status: 200,
      body: {
        decision: "confirm",
        statement: command,
        range: { start: 0, end: command.length },
        route: "query",
        unreadable: false,
        typedConfirmation: {
          type: "connection-name",
          expected: "Archive",
          targets: ['object "key" in bucket "bucket": deleted for good unless the bucket keeps versions'],
        },
      },
    });

    // Editing back to restricted on the same connection id refuses again.
    const restrictedAgain = await check(conn("refuse"));
    expect(restrictedAgain.query).toEqual(restricted.query);
    expect(restrictedAgain.analyze).toEqual(restricted.analyze);

    // Explicit readOnly: true with writes: "allow" refuses on all three routes.
    const readOnly = await check(conn("allow", true));
    expect(readOnly.query.status).toBe(400);
    expect(readOnly.query.body.code).toBe(ApiErrorCode.STATEMENT_REFUSED);
    expect(readOnly.query.body.error).toContain("read-only");
    expect(readOnly.query.body.error).not.toContain("seed");
    expect(readOnly.transaction).toEqual(readOnly.query);
    expect(readOnly.analyze.body).toEqual({
      decision: "refuse",
      statement: command,
      range: { start: 0, end: command.length },
      refusal: readOnly.query.body.error,
    });

    // Older connection without a writes field refuses on all three routes with the same sentence.
    const legacy = await check(conn());
    expect(legacy.query).toEqual(restricted.query);
    expect(legacy.transaction).toEqual(restricted.query);
    expect(legacy.analyze).toEqual(restricted.analyze);

    // Each refused write leaves a query event on the query route: restricted, `ask-as-result`, restricted again,
    // read-only and legacy. The writable run was asked about and leaves none.
    expect(
      recordedEvents.map(({ source, status, errorCode, statement }) => [source, status, errorCode, statement]),
    ).toEqual(Array.from({ length: 5 }, () => ["editor", "refused", ApiErrorCode.STATEMENT_REFUSED, command]));
    expect(JSON.stringify(recordedEvents)).not.toContain(secret);
  });
});

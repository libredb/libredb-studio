/**
 * RabbitMQ's own Test Connection case: its title of the shared test tests/api/db/test-connection-field-rules.test.ts,
 * moved here under its describe path, with its inputs and assertions kept and the route harness it reaches copied (the
 * session, seed resolution and factory stand-ins, `routeAnswer`, `roundTripped` and the host core install). The
 * dialog's sentence is read from RabbitMQ's served form rules (`getDBConfig`), the form the shared file's export stood
 * for. The rule over every engine's field rules (the route answers the dialog's sentence before the tunnel and the
 * build) stays held in that file, by its corpus test. RabbitMQ's switch ports or removes tests/unit/db/rabbitmq/ whole
 * and names each title here in its case table.
 *
 * The session and seed resolution are stood in for (a pass-through answering the server catalog's record of the type),
 * and so is the factory: its tunnel scope and its one-shot open count their calls and answer a mock provider, so
 * nothing is dialled. The rules, the form table, the engine records and the route are real.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { getDBConfig } from "@/lib/db-ui-config";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { fieldRuleBase } from "../../../helpers/field-rule-corpus";
import { createMockProvider } from "../../../helpers/mock-provider";
import { createMockRequest, parseResponseJSON } from "../../../helpers/mock-next";

const mockGetSession = mock(async () => ({ role: "admin", username: "admin" }));

// The spread form, not a hand-written stub: only the session readers are replaced (backlog D85).
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => ({ kind: "authenticated", session: await mockGetSession() })),
}));

mock.module("@/lib/seed/resolve-connection", () => {
  class SeedConnectionError extends Error {
    constructor(
      message: string,
      public statusCode: number,
    ) {
      super(message);
    }
  }
  return {
    resolveServedConnection: mock(async (body: { connection: { type: string } }) => ({
      connection: body.connection,
      engine: servedEngineRecord(body.connection.type),
    })),
    SeedConnectionError,
  };
});

/** The connections the tunnel scope was entered with, one per call. */
let tunnelled: unknown[] = [];
/** The connections a provider was built from, one per call. */
let built: unknown[] = [];
const provider = createMockProvider();

mock.module("@/lib/db/factory", () => ({
  withEngineOneShotTunnel: async (
    connection: DatabaseConnection,
    _engine: unknown,
    _scrub: unknown,
    run: (effective: DatabaseConnection) => Promise<unknown>,
  ) => {
    tunnelled.push(connection);
    return await run(connection);
  },
  findOpenSingleWriterProvider: () => null,
  isSingleWriterFileOpen: () => false,
  getOrCreateProvider: mock(async () => provider),
  removeProvider: mock(async () => {}),
  clearProviderCache: mock(async () => {}),
  getProviderCacheStats: mock(() => ({ size: 0, connections: [] })),
  // Test Connection opens every engine through it; a legacy record's open answers its provider built.
  openEngineOnce: async (connection: DatabaseConnection) => {
    built.push(connection);
    return { form: "provider", provider };
  },
}));

const { POST } = await import("@/app/api/db/test-connection/route");

// Test Connection reads health through the process's host core (src/lib/provider-host/instance.ts), so this file
// composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The route's status and body for `connection`, posted as the dialog posts it. */
async function routeAnswer(connection: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const request = createMockRequest("/api/db/test-connection", { method: "POST", body: { connection } });
  const response = await POST(request as never);
  return { status: response.status, body: (await parseResponseJSON(response)) as Record<string, unknown> };
}

/** The connection the route receives: the same body after its JSON round trip, which the dialog's answer reads too. */
const roundTripped = (connection: DatabaseConnection): DatabaseConnection =>
  JSON.parse(JSON.stringify(connection)) as DatabaseConnection;

beforeEach(() => {
  tunnelled = [];
  built = [];
});

describe("POST /api/db/test-connection and the connection dialog's field rules", () => {
  test("a Path prefix the RabbitMQ provider refuses by its exact shape is answered with the dialog's sentence on Test Connection", async () => {
    const sentence = getDBConfig("rabbitmq").fieldRules?.apiPath?.format?.sentence;
    expect(sentence).toBeString();
    const paths = [
      "a b",
      "UPPER_case!",
      "../x",
      "/api",
      "%41",
      "-x-",
      "0",
      "70000",
      "a".repeat(300),
      "x\u0001y",
      "a.b",
      "é",
      "`",
      "  ",
      "x,,y",
      "a/b/",
    ];
    const answers: unknown[] = [];
    for (const apiPath of paths) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time, so the counts are this connection's.
      const { status, body } = await routeAnswer(roundTripped({ ...fieldRuleBase("rabbitmq"), apiPath }));
      answers.push({ apiPath, status, error: body.error, outcome: body.outcome });
    }
    expect(answers).toEqual(paths.map((apiPath) => ({ apiPath, status: 400, error: sentence, outcome: "not-sent" })));
    expect(tunnelled).toEqual([]);
    expect(built).toEqual([]);
  });
});

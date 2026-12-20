/**
 * `POST /api/db/test-connection` (the dialog's Test button) on a connection whose SSH tunnel is on, through the real
 * factory (FND-2 slice 5).
 *
 * `tests/api/db/test-connection.test.ts` stands in for the whole factory, so it cannot see which tunnel core dials.
 * This file keeps the real factory and stands in for the SSH tunnel module alone, so `createSSHTunnel`'s call count is
 * the bastion dial an end user's Test click causes.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { craftedCatalog } from "../../helpers/package-catalog";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177): core decides its tunnel from the package's record before
// any dial, as it decides a legacy engine's.
const fileCatalog = () => servingCommittedPackages("provider-postgres");
beforeAll(() => installServerCatalog(fileCatalog()));
afterAll(forgetServerCatalog);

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

const mockCreateSSHTunnel = mock(async (_id: string, _ssh: unknown, remoteHost: string, remotePort: number) => ({
  localHost: "127.0.0.1",
  localPort: 54321,
  remoteHost,
  remotePort,
  close: mock(async () => {}),
}));

mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: mockCreateSSHTunnel,
  closeSSHTunnel: mock(async () => {}),
  releaseUnopenedTunnel: mock(async () => {}),
  tunnelProviderOpened: mock(() => {}),
  getTunnelInfo: mock(() => undefined),
}));

const { POST } = await import("@/app/api/db/test-connection/route");

describe("control 3.46: POST /api/db/test-connection with an SSH tunnel core refuses (FND-2 slice 5)", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockCreateSSHTunnel.mockClear();
  });

  afterEach(() => {
    clearRateLimitState();
  });

  test("a connection whose engine's record refuses the tunnel is refused before any tunnel is dialled", async () => {
    // A crafted record of postgres whose tunnel grant is refused by a sentence generated at run time.
    const sentence = `acme tunnel refusal ${randomUUID()}`;
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: {
        connection: {
          id: "refused-tunnelled",
          name: "Orders",
          type: "postgres",
          host: "db.internal",
          port: 5432,
          sshTunnel: {
            enabled: true,
            host: "bastion.example.com",
            port: 22,
            username: "jump",
            authMethod: "password",
            password: crypto.randomUUID(),
          },
        },
      },
    });

    const res = await withCatalogInPlaceOf(
      fileCatalog,
      craftedCatalog({ postgres: { sshTunnel: sentence } }, {}, fileCatalog()),
      () => POST(req as never),
    );
    const body = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(body.code).toBe("CONFIG_ERROR");
    expect(body.error).toBe(sentence);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
  });

  test("a connection whose tunnel's far end the egress policy refuses is refused before any tunnel is dialled", async () => {
    const req = createMockRequest("/api/db/test-connection", {
      method: "POST",
      body: {
        connection: {
          id: "far-end-tunnelled",
          name: "Orders",
          type: "postgres",
          host: "169.254.169.254",
          port: 5432,
          sshTunnel: {
            enabled: true,
            host: "bastion.example.com",
            port: 22,
            username: "jump",
            authMethod: "password",
            password: crypto.randomUUID(),
          },
        },
      },
    });

    const res = await POST(req as never);
    const body = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(res.status).toBe(400);
    expect(body.code).toBe("CONFIG_ERROR");
    expect(body.error).toBe(
      "Invalid host: this connection never reaches a link-local address or AWS's IPv6 instance metadata address, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says",
    );
  });
});

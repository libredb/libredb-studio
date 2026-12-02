/**
 * RabbitMQ's own route order cases: the describe "the inventory and search routes over RabbitMQ's management API" of
 * the shared test tests/api/db-objects.test.ts, moved here with its titles, describe path, inputs, assertions and
 * comments kept, and the part of that file's harness the two titles reach copied: the session and seed resolution
 * stand-ins, the factory's metadata and editor sessions answering the file's provider, the host core install, the two
 * route imports and the `connection` fixture. The rules over every engine's inventory and search (the routes list the
 * requested kinds and walk each container's pages) stay held in that file, on its mock providers. RabbitMQ's switch
 * ports or removes tests/unit/db/rabbitmq/ whole and names each title here in its case table.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseProvider } from "@/lib/db/types";
import { RabbitMQProvider } from "@/lib/db/providers/stream/rabbitmq/index";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { ALLOWS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { createMockRequest } from "../../../helpers/mock-next";
import { createMockProvider } from "../../../helpers/mock-provider";
import { rabbitmqConnection } from "../../../helpers/rabbitmq-connection";
import {
  answerBroker,
  createManagementStub,
  manualDeadlines,
  segment,
} from "../../../helpers/rabbitmq-management-stub";

let activeProvider: DatabaseProvider = createMockProvider();

const mockGetSession = mock(async () => ({ role: "admin", username: "admin" }) as unknown);
mock.module("@/lib/auth", () => ({
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
  signJWT: mock(async () => "mock-token"),
  verifyJWT: mock(async () => null),
  login: mock(async () => {}),
  logout: mock(async () => {}),
}));

class SeedConnectionError extends Error {
  constructor(
    message: string,
    public statusCode: number,
  ) {
    super(message);
    this.name = "SeedConnectionError";
  }
}

/** The served resolve: an inline connection as given, with the record of its type's engine as the catalog holds it. */
mock.module("@/lib/seed/resolve-connection", () => ({
  resolveServedConnection: mock(async (body: Record<string, unknown>) => {
    const connection = body.connection as { type?: unknown };
    return { connection, engine: servedEngineRecord(connection.type) };
  }),
  SeedConnectionError,
}));

/*
 * The tree routes open the record's metadata session through the factory (`getOrCreateMetadataSession`), and the
 * source route the record's editor session (`getOrCreateEditorSession`): each entry here holds the file's provider. The
 * real factory is held before its module is mocked, so nothing here reads the mock through its own namespace.
 */
const realFactory = { ...(await import("@/lib/db/factory")) };
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  getOrCreateMetadataSession: async (_connection: unknown, engine: unknown) => ({
    opened: { form: "provider", provider: activeProvider },
    engine,
  }),
  getOrCreateEditorSession: async (_connection: unknown, engine: unknown) => ({
    opened: { form: "provider", provider: activeProvider },
    engine,
  }),
}));

// The tree routes read the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const searchRoute = await import("@/app/api/db/objects/search/route");
const inventoryRoute = await import("@/app/api/db/objects/inventory/route");

const connection = { id: "test-1", name: "Test DB", type: "postgres", host: "localhost", database: "testdb" };

beforeEach(() => {
  clearRateLimitState();
  activeProvider = createMockProvider();
});

// ============================================================================
// RabbitMQ over a recorded management API: the routes' own GET order (#1656, R-S14)
// ============================================================================

// The provider-management test drives the shared walk the two routes run, and this pins the order the route handlers
// themselves issue, so a change inside either route that reorders or adds a listing fails here. The factory's
// sessions hand the routes a real provider built on the recording management API.
describe("the inventory and search routes over RabbitMQ's management API", () => {
  const STREAMS = (vhost: string) =>
    `GET /api/queues/${segment(vhost)}?columns=name,type,state&disable_stats=true&page=1&page_size=500&sort=type&sort_reverse=true`;
  const QUEUES = (vhost: string) =>
    `GET /api/queues/${segment(vhost)}?columns=name,type,state,messages,messages_ready,messages_unacknowledged&disable_stats=true&enable_queue_totals=true&page=1&page_size=500&sort=name`;
  const EXCHANGES = (vhost: string) =>
    `GET /api/exchanges/${segment(vhost)}?columns=name,type,durable,auto_delete,internal&page=1&page_size=500&sort=name`;

  async function rabbitmq() {
    const stub = createManagementStub();
    answerBroker(stub, {
      vhosts: {
        "/": { streams: ["st-orders"], queues: [["orders", "classic"]], exchanges: ["ex-topic"] },
        billing: { streams: ["st-audit"], queues: [["ledger", "quorum"]] },
      },
    });
    const provider = new RabbitMQProvider(
      rabbitmqConnection(),
      { queryTimeout: 60_000 },
      { egress: ALLOWS_PRIVATE_HOSTS },
      { managementTransport: stub.factory, deadlineSignal: manualDeadlines().factory },
    );
    await provider.connect();
    const mark = stub.requests.length;
    return { provider, since: () => stub.keys().slice(mark) };
  }

  test("the connection select's inventory: the virtual hosts, then one Streams page per virtual host", async () => {
    const { provider, since } = await rabbitmq();
    activeProvider = provider;
    const response = await inventoryRoute.POST(
      createMockRequest("/api/db/objects/inventory", {
        method: "POST",
        body: { connection, kinds: ["stream"], includeColumns: true },
      }) as never,
    );
    expect(response.status).toBe(200);
    expect(since()).toEqual(["GET /api/vhosts", STREAMS("/"), STREAMS("billing")]);
  });

  test("the tree search: the virtual hosts, then the three pages per virtual host", async () => {
    const { provider, since } = await rabbitmq();
    activeProvider = provider;
    const response = await searchRoute.POST(
      createMockRequest("/api/db/objects/search", { method: "POST", body: { connection, term: "orders" } }) as never,
    );
    expect(response.status).toBe(200);
    expect(since()).toEqual([
      "GET /api/vhosts",
      STREAMS("/"),
      QUEUES("/"),
      EXCHANGES("/"),
      STREAMS("billing"),
      QUEUES("billing"),
      EXCHANGES("billing"),
    ]);
  });
});

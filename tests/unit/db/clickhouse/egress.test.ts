/**
 * ClickHouse's legacy provider and the egress decision it is handed: ClickHouse's cases moved out of the shared tests
 * tests/security/provider-egress-decision.test.ts (the composed fetch path through the real factory) and
 * tests/unit/db/http/egress-policy-providers.test.ts (its row of the handed decision table, as a one-row loop, and its
 * own three cases), each with its title, describe path, inputs and assertions kept, and `countingServer`,
 * `connectionTo` and the caller's context copied. The rules over every guarded engine stay in those files: the factory
 * hands core's decision to every guarded provider, and a provider handed a blocking decision refuses on its fetch path.
 * Every listener here is on 127.0.0.1, the same step on every platform. ClickHouse's switch removes
 * tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { BLOCKED_HOST, EGRESS_DECISION_MISSING } from "@/lib/db/http/egress-policy";
import { ClickHouseProvider } from "@/lib/db/providers/sql/clickhouse";
import type { DatabaseConnection, ProviderBuildContext, ProviderExecutionContext } from "@/lib/db/types";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

afterEach(() => {
  setEgressFlag(original);
});

describe("a guarded provider is built with the egress decision core took (FND-2 slice 2b)", () => {
  /**
   * An execution context that carries an allowing `egress`, as plain JavaScript or a value typed through a variable can
   * pass it: the type has no such field, so only the excess-property check of a literal would catch it.
   */
  const callerContext = { readOnly: false, egress: ALLOWS_PRIVATE_HOSTS } as ProviderExecutionContext;

  test("a ClickHouse connection to localhost built with a caller's allowing egress is refused, with DB_HTTP_BLOCK_PRIVATE_HOSTS true, and sends nothing", async () => {
    setEgressFlag("true");
    let hits = 0;
    const server = createServer((_request, response) => {
      hits += 1;
      response.end("unexpected request");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const connection: DatabaseConnection = {
        id: "egress-census-clickhouse-caller",
        name: "egress census clickhouse caller",
        type: "clickhouse",
        host: "localhost",
        port: (server.address() as AddressInfo).port,
        createdAt: new Date(),
      };
      const failure = await createDatabaseProvider(connection, {}, callerContext)
        .then((provider) => provider.connect())
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(BLOCKED_HOST);
      expect(hits).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  test("a ClickHouse connection built by createDatabaseProvider with DB_HTTP_BLOCK_PRIVATE_HOSTS true is refused at 127.0.0.1 and sends nothing", async () => {
    setEgressFlag("true");
    let hits = 0;
    const server = createServer((_request, response) => {
      hits += 1;
      response.end("unexpected request");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const connection: DatabaseConnection = {
        id: "egress-census-clickhouse",
        name: "egress census clickhouse",
        type: "clickhouse",
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        createdAt: new Date(),
      };
      const failure = await createDatabaseProvider(connection)
        .then((provider) => provider.connect())
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(BLOCKED_HOST);
      expect(hits).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});

/**
 * ClickHouse's row of the providers whose fetch path takes the egress decision as an argument (FND-2 slice 2b): handed
 * a blocking decision while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset, so a refusal shows the handed decision decided, not
 * the variable. `localhost` is a name, which `httpOrigin` lets through whatever the decision, so the refusal comes
 * from the guarded fetch's lookup.
 */
const handedDecision = [["ClickHouse", "clickhouse", ClickHouseProvider]] as const;

/** A local HTTP server that counts the requests it receives; `close` stops it. */
async function countingServer(): Promise<{ port: number; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.end("unexpected request");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    hits: () => hits,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function connectionTo(
  type: DatabaseConnection["type"],
  host: string,
  port: number,
  secure = false,
): DatabaseConnection {
  return {
    id: `blocked-${type}`,
    name: `Blocked ${type}`,
    type,
    host,
    port,
    user: "tester",
    database: "test",
    createdAt: new Date(),
    ...(secure ? { ssl: { mode: "require" as const } } : {}),
  };
}

for (const [name, type, Provider] of handedDecision) {
  for (const secure of [false, true]) {
    test(`${name} ${secure ? "TLS" : "plain HTTP"} keeps DNS policy refusals as configuration errors`, async () => {
      setEgressFlag(undefined);
      const server = await countingServer();
      try {
        const context: ProviderBuildContext = { egress: BLOCKS_PRIVATE_HOSTS };
        const failure = await Promise.resolve()
          .then(() => new Provider(connectionTo(type, "localhost", server.port, secure), {}, context).connect())
          .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(DatabaseConfigError);
        expect((failure as Error).message).toContain("blocked by DB_HTTP_BLOCK_PRIVATE_HOSTS");
        expect(server.hits()).toBe(0);
      } finally {
        await server.close();
      }
    });
  }
}

test("ClickHouse refuses the literal 127.0.0.1 with the decision it was handed while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset", async () => {
  setEgressFlag(undefined);
  const server = await countingServer();
  try {
    const provider = new ClickHouseProvider(
      connectionTo("clickhouse", "127.0.0.1", server.port),
      {},
      { egress: BLOCKS_PRIVATE_HOSTS },
    );
    const failure = await provider.connect().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(BLOCKED_HOST);
    expect(server.hits()).toBe(0);
  } finally {
    await server.close();
  }
});

test("ClickHouse handed an allowing decision reaches a local server at 127.0.0.1 while DB_HTTP_BLOCK_PRIVATE_HOSTS is true", async () => {
  setEgressFlag("true");
  const server = await countingServer();
  try {
    const provider = new ClickHouseProvider(
      connectionTo("clickhouse", "127.0.0.1", server.port),
      {},
      { egress: ALLOWS_PRIVATE_HOSTS },
    );
    await provider.connect().then(
      () => null,
      (error: unknown) => error,
    );
    expect(server.hits()).toBe(1);
  } finally {
    await server.close();
  }
});

test("ClickHouse built without an egress decision refuses to connect by name and sends nothing", async () => {
  setEgressFlag(undefined);
  const server = await countingServer();
  try {
    const provider = new ClickHouseProvider(connectionTo("clickhouse", "localhost", server.port));
    const failure = await provider.connect().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(EGRESS_DECISION_MISSING);
    expect(server.hits()).toBe(0);
  } finally {
    await server.close();
  }
});

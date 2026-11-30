/**
 * libSQL takes the egress decision it was handed (FND-2 slice 2b): handed a blocking decision while
 * DB_HTTP_BLOCK_PRIVATE_HOSTS is unset, it refuses a server at the name `localhost` with a configuration error and sends
 * nothing, so the refusal shows the handed decision decided, not the variable. `localhost` is a name, which `httpOrigin`
 * lets through whatever the decision, so the refusal comes from the guarded fetch's lookup.
 *
 * The same claim over the other engines whose fetch path takes the decision is
 * tests/unit/db/http/egress-policy-providers.test.ts.
 */
import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { LibSQLProvider } from "@/lib/db/providers/sql/libsql";
import { LibSQLHranaTransport } from "@/lib/db/providers/sql/libsql/hrana-transport";
import type { DatabaseConnection, ProviderBuildContext } from "@/lib/db/types";
import { BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const flag = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const original = process.env[flag];

afterEach(() => {
  setEgressFlag(original);
});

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

function connectionTo(host: string, port: number, secure: boolean): DatabaseConnection {
  return {
    id: "blocked-libsql",
    name: "Blocked libsql",
    type: "libsql",
    host,
    port,
    user: "tester",
    database: "test",
    createdAt: new Date(),
    ...(secure ? { ssl: { mode: "require" as const } } : {}),
  };
}

for (const secure of [false, true]) {
  test(`${secure ? "TLS" : "plain HTTP"} keeps DNS policy refusals as configuration errors`, async () => {
    setEgressFlag(undefined);
    const server = await countingServer();
    try {
      const context: ProviderBuildContext = { egress: BLOCKS_PRIVATE_HOSTS };
      const failure = await Promise.resolve()
        .then(() => new LibSQLProvider(connectionTo("localhost", server.port, secure), {}, context).connect())
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toContain("blocked by DB_HTTP_BLOCK_PRIVATE_HOSTS");
      expect(server.hits()).toBe(0);
    } finally {
      await server.close();
    }
  });
}

test("version discovery also reports a DNS policy refusal", async () => {
  const transport = new LibSQLHranaTransport(
    {
      id: "blocked-version",
      name: "Blocked version",
      type: "libsql",
      host: "localhost",
      port: 1,
      createdAt: new Date(),
    },
    BLOCKS_PRIVATE_HOSTS,
  );
  await expect(transport.serverVersion()).rejects.toThrow(DatabaseConfigError);
});

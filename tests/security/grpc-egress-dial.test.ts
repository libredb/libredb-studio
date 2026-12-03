/**
 * The legacy gRPC engines dial under Studio's egress rule: core's binding of the SDK's gRPC channel
 * (src/lib/db/grpc/channel.ts) gives every channel core's socket rule under the process's decision as its lookup
 * source, so with DB_HTTP_BLOCK_PRIVATE_HOSTS on, a connection to a private address, by literal or by a name that
 * resolves there, is refused before any socket reaches it, with the refusal the HTTP engines answer, outcome not-sent;
 * a link-local address is refused whatever the flag; and an Oxia leader the server lists is checked the same way
 * before its channel dials.
 *
 * Each engine is built by `createDatabaseProvider`, as the routes, the agent and MCP build it, and connected to a
 * planted listener on 127.0.0.1 that counts the sockets reaching it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type AddressInfo, createServer, type Server as TcpServer } from "node:net";
import {
  Server,
  ServerCredentials,
  type ServerUnaryCall,
  type ServerWritableStream,
  type ServiceDefinition,
  type sendUnaryData,
} from "@grpc/grpc-js";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { BLOCKED_HOST, LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import { allowlistedServices } from "@/lib/db/providers/keyvalue/oxia/grpc-client";
import type { DatabaseConnection } from "@/lib/db/types";
import { isDatabaseType } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";
import { censusConnection } from "../helpers/census-connection";
import { setEgressFlag } from "../helpers/egress-flag";
import { GRPC_SEAM_HOLDINGS } from "../helpers/grpc-seam-holdings";
import { oxiaConnection } from "../helpers/oxia-connection";

/**
 * The legacy engines whose connections dial through core's gRPC binding: the rows of the gRPC seam holdings
 * (tests/helpers/grpc-seam-holdings.ts) that name a source file importing the binding src/lib/db/grpc/, a list
 * tests/unit/db/grpc/seam-guard.test.ts holds exactly against the real tree, so an engine that leaves the binding
 * leaves the rows below with no edit here. A row named by no bundled type id throws by name.
 */
const GRPC_ENGINES: readonly DatabaseType[] = Object.entries(GRPC_SEAM_HOLDINGS)
  .filter(([, holding]) => holding.transportImporters.length > 0)
  .map(([engine]) => {
    if (!isDatabaseType(engine)) throw new Error(`the gRPC seam holdings row "${engine}" names no bundled engine`);
    return engine;
  });

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

afterEach(() => {
  setEgressFlag(original);
});

/** A listener on 127.0.0.1 that counts every socket and ends it at once. */
async function counting(): Promise<{ readonly port: number; accepted(): number; close(): Promise<void> }> {
  let accepted = 0;
  const listener: TcpServer = createServer((socket) => {
    accepted++;
    socket.on("error", () => undefined);
    socket.destroy();
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return {
    port: (listener.address() as AddressInfo).port,
    accepted: () => accepted,
    close: () => new Promise<void>((resolve) => listener.close(() => resolve())),
  };
}

/** What connecting `connection` rejects with; a connect that resolves fails the test. */
async function connectFailure(connection: DatabaseConnection): Promise<unknown> {
  try {
    const provider = await createDatabaseProvider(connection);
    try {
      await provider.connect();
    } finally {
      await provider.disconnect().catch(() => undefined);
    }
  } catch (error) {
    return error;
  }
  throw new Error("The connection opened, though this test expects it refused");
}

/** The engine's census connection at `host` and `port`, with no credential, so no plaintext-credential rule refuses it. */
const connectionTo = (type: DatabaseType, host: string, port: number): DatabaseConnection => ({
  ...censusConnection(type),
  host,
  port,
  user: undefined,
  password: undefined,
});

describe("a legacy gRPC engine dials under the egress rule", () => {
  test("the legacy gRPC engines are a population read from the seam holdings, so the rows below run", () => {
    expect(GRPC_ENGINES.length).toBeGreaterThan(0);
  });

  test.each(GRPC_ENGINES)(
    "a legacy gRPC engine's dial to a private address is refused under the private-host flag: %s",
    async (type) => {
      setEgressFlag("true");
      const listener = await counting();
      try {
        for (const host of ["127.0.0.1", "localhost"]) {
          // oxlint-disable-next-line no-await-in-loop -- one connection at a time, each counted on the one listener.
          const failure = await connectFailure(connectionTo(type, host, listener.port));
          expect({ host, failure }).toEqual({ host, failure: expect.any(DatabaseConfigError) });
          expect({
            host,
            message: (failure as Error).message,
            outcome: (failure as DatabaseConfigError).outcome,
          }).toEqual({
            host,
            message: BLOCKED_HOST,
            outcome: "not-sent",
          });
        }
        expect(listener.accepted()).toBe(0);
      } finally {
        await listener.close();
      }
    },
    20_000,
  );

  test.each(GRPC_ENGINES)(
    "with the flag off the same connection reaches the listener: %s",
    async (type) => {
      setEgressFlag("false");
      const listener = await counting();
      try {
        await connectFailure(connectionTo(type, "localhost", listener.port));
        expect(listener.accepted()).toBeGreaterThan(0);
      } finally {
        await listener.close();
      }
    },
    20_000,
  );

  test.each(GRPC_ENGINES)(
    "a link-local address is refused whatever the flag: %s",
    async (type) => {
      setEgressFlag("false");
      const failure = await connectFailure(connectionTo(type, "169.254.169.254", 2379));
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect({ message: (failure as Error).message, outcome: (failure as DatabaseConfigError).outcome }).toEqual({
        message: LINK_LOCAL_HOST,
        outcome: "not-sent",
      });
    },
    20_000,
  );

  test("an Oxia leader listed at a blocked address is refused before any socket", async () => {
    setEgressFlag("false");
    const leader = "169.254.169.254:6648";
    const server = new Server();
    const services = allowlistedServices();
    const ended = (call: ServerWritableStream<object, object>) => call.end();
    server.addService(services.client as ServiceDefinition, {
      // One namespace whose only shard is led by the listed leader; the stream stays open, as a server's does.
      GetShardAssignments: (call: ServerWritableStream<object, object>) => {
        call.write({
          namespaces: {
            default: {
              assignments: [
                { shard: "0", leader, int32_hash_range: { min_hash_inclusive: 0, max_hash_inclusive: 0xffffffff } },
              ],
              shard_key_router: "XXHASH3",
            },
          },
        });
      },
      Read: ended,
      List: ended,
      RangeScan: ended,
    });
    server.addService(services.health as ServiceDefinition, {
      Check: (_call: ServerUnaryCall<object, object>, callback: sendUnaryData<object>) =>
        callback(null, { status: "SERVING" }),
    });
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (error, bound) =>
        error ? reject(error) : resolve(bound),
      ),
    );
    try {
      // The namespace "default", the one the planted shard map names, and the leader listed under Data servers.
      const provider = await createDatabaseProvider(
        oxiaConnection({ host: "127.0.0.1", port, dataServers: leader } as Partial<DatabaseConnection>),
      );
      let failure: unknown;
      try {
        await provider.connect();
        await provider.query("get /a");
      } catch (error) {
        failure = error;
      } finally {
        await provider.disconnect().catch(() => undefined);
      }
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect({ message: (failure as Error).message, outcome: (failure as DatabaseConfigError).outcome }).toEqual({
        message: LINK_LOCAL_HOST,
        outcome: "not-sent",
      });
    } finally {
      server.forceShutdown();
    }
  }, 20_000);
});

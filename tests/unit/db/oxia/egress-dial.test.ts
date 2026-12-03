/**
 * Oxia's leader dial under Studio's egress rule: the case "an Oxia leader listed at a blocked address is refused before
 * any socket" moved out of the shared test tests/security/grpc-egress-dial.test.ts, with its title, describe path,
 * inputs and assertions kept, and `setEgressFlag` with that file's `afterEach` restore copied. A planted Oxia server on
 * 127.0.0.1 lists a shard leader at a link-local address, and the leader's channel is refused before any socket, with
 * the refusal the HTTP engines answer, outcome not-sent. The rule over every legacy gRPC engine's dial stays in that
 * file, on its rows over the gRPC seam holdings. Oxia's switch ports or retires the title here through its case table.
 */
import { afterEach, describe, expect, test } from "bun:test";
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
import { LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import { allowlistedServices } from "@/lib/db/providers/keyvalue/oxia/grpc-client";
import type { DatabaseConnection } from "@/lib/db/types";
import { setEgressFlag } from "../../../helpers/egress-flag";
import { oxiaConnection } from "../../../helpers/oxia-connection";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

afterEach(() => {
  setEgressFlag(original);
});

describe("a legacy gRPC engine dials under the egress rule", () => {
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

/**
 * One open of a session's connection through the package's door (src/wire.ts) and the real ioredis from the
 * workspace install, for the TLS identity tests: the open's context becomes the package's options, the driver is
 * handed the session's ioredis options, and the connect runs once.
 *
 * Every listener the tests dial closes a connection once the client sends application data, so an open that reaches a
 * server fails; one that does not fail is a fault of the test. The answer is the reason the open failed: the first
 * `error` event the driver emitted while connecting, which is the one that names it (a refused certificate's "Host:"
 * sentence), or the connect's own rejection when it emitted none. The client is disconnected either way, so no
 * reconnect outlives the call.
 */
import type { RedisConnectionInput } from "../../src/connection-options";
import { buildRedisConnectionOptions, ioredisDriver, redisDriverOptions } from "../../src/wire";

/** Opens a session's connection from `input` once, and answers the error the open failed with. */
export async function failedDial(input: RedisConnectionInput): Promise<Error> {
  const options = buildRedisConnectionOptions(input);
  const client = ioredisDriver(redisDriverOptions(options, options.database));
  let firstError: Error | undefined;
  client.on("error", (error: Error) => {
    firstError ??= error;
  });
  try {
    await client.connect();
  } catch (error) {
    return firstError ?? (error as Error);
  } finally {
    client.disconnect();
  }
  throw new Error("expected the open to fail: every listener closes the connection after the handshake");
}

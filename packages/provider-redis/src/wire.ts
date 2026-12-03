/**
 * The driver's side of the package's lazy boundary, the one module the record reaches it by: the record imports this
 * module by one literal relative `import("./wire")` when a session opens, so the package's entry holds the record, the
 * manifest and the function table, and the client, the connection reader and the patched ioredis load on the first
 * open (build-steps.mjs, `refuseEntryClosure` and `requireDriverChunk`).
 *
 * This is the only module that value-imports ioredis, and it hands the constructor to the client as its driver
 * (`ioredisDriver`); no other module of the package value-imports client.ts or connection-options.ts.
 */
import Redis from "ioredis";
import type { RedisDriver } from "./client";

export { redisDriverOptions } from "./client";
export { buildRedisConnectionOptions } from "./connection-options";

/** ioredis's own constructor, the driver every connection of the package is made by. */
export const ioredisDriver: RedisDriver = (options) => new Redis(options);

/**
 * The driver's side of the package's lazy boundary, the one module the record reaches it by: the record imports this
 * module by one literal relative `import("./wire")` when a call needs a connection, so the package's entry holds the
 * record, the manifest and the function table, and the client, the connection reader, the session, the object and
 * monitoring reads, the object edit, the agent's reads and the patched ioredis load on the first open (build-steps.mjs,
 * `refuseEntryClosure` and `requireDriverChunk`).
 *
 * This is the only module that value-imports ioredis, and it hands the constructor to the client as its driver
 * (`ioredisDriver`). The modules that value-import client.ts or connection-options.ts (the session, the object and
 * monitoring reads, the object edit, the agent's reads) are reached by the record through this module alone.
 */
import Redis from "ioredis";
import type { RedisDriver } from "./client";

export { proveRedisSession, runRedisAgentRead } from "./agent-read";
export { redisDriverOptions } from "./client";
export { buildRedisConnectionOptions } from "./connection-options";
export { readRedisHealth, readRedisPanel, runRedisMaintenance } from "./monitoring";
export { redisObjectEdit } from "./object-edit";
export { readRedisObjectSource, redisKeyScanPage, redisTree } from "./objects";
export { closeRedisSession, endRedisScope, executeRedis, openRedisSession } from "./session";

/** ioredis's own constructor, the driver every connection of the package is made by. */
export const ioredisDriver: RedisDriver = (options) => new Redis(options);

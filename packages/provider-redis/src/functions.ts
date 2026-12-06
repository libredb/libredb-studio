/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Redis's one
 * engine exports its command redaction reader (`redaction.ts`) under `redactionReader`, the name its
 * `sqlText.redaction.reader` and its granted redaction state, and rediscli's two readers under the names its statement
 * language data states: the confirmation reader (`confirmation.ts`) under `redisConfirmation`, and the agent request
 * reader (`language.ts`) under `redisAgentRequest`; and the dialect's request functions (`generators.ts`), the tree
 * click under `redisTableQuery` and Generate Command under `redisSelectQuery`; and its container discovery function
 * (`discovery.ts`) under `discoveredConnection`, the name its `discovery.connection` states. The SDK refuses a table
 * holding a name the manifest states at no slot. Studio's host calls a function of the table on its server, never
 * through the record.
 */
import { redisConfirmation } from "./confirmation";
import { discoveredConnection } from "./discovery";
import { redisSelectQuery, redisTableQuery } from "./generators";
import { readRedisAgentRequest } from "./language";
import { redactRedisCommand } from "./redaction";

export const REDIS_FUNCTIONS = Object.freeze({
  redis: Object.freeze({
    redactionReader: redactRedisCommand,
    redisConfirmation,
    redisAgentRequest: readRedisAgentRequest,
    redisTableQuery,
    redisSelectQuery,
    discoveredConnection,
  }),
});

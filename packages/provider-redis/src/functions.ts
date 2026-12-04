/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Redis's one
 * engine exports its command redaction reader (`redaction.ts`) under `redactionReader`, the name its
 * `sqlText.redaction.reader` and its granted redaction state. rediscli's confirmation reader (`confirmation.ts`) joins
 * the table with the statement language data that names it at its slot: the SDK refuses a table holding a name the
 * manifest states at no slot. Studio's host calls a function of the table on its server, never through the record.
 */
import { redactRedisCommand } from "./redaction";

export const REDIS_FUNCTIONS = Object.freeze({
  redis: Object.freeze({
    redactionReader: redactRedisCommand,
  }),
});

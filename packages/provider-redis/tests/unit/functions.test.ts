/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Studio's host
 * calls a function of the table on its server, never through the record. Redis's engine exports its command redaction
 * reader under the name the manifest's `sqlText.redaction.reader` states, which its granted redaction names too, and
 * rediscli's confirmation reader, which the statement language data names once the package states rediscli as data.
 */
import { describe, expect, test } from "bun:test";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { redisConfirmation } from "../../src/confirmation";
import { REDIS_FUNCTIONS } from "../../src/functions";
import { redactRedisCommand } from "../../src/redaction";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

describe("the function table", () => {
  test("the function table exports the redaction reader at the name the manifest states, and the confirmation reader", () => {
    if (engine === undefined) throw new Error("The manifest declares no engine.");
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([{ slot: "/sqlText/redaction/reader", name: "redactionReader" }]);
    expect(engine.grants?.grants.redaction).toEqual({ kind: "command", reader: "redactionReader" });
    expect(Object.keys(REDIS_FUNCTIONS)).toEqual(["redis"]);
    expect(Object.keys(REDIS_FUNCTIONS.redis).sort()).toEqual(["redactionReader", "redisConfirmation"]);
    expect(REDIS_FUNCTIONS.redis.redactionReader).toBe(redactRedisCommand);
    expect(REDIS_FUNCTIONS.redis.redisConfirmation).toBe(redisConfirmation);
    expect(Object.isFrozen(REDIS_FUNCTIONS) && Object.isFrozen(REDIS_FUNCTIONS.redis)).toBe(true);
  });
});

/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Studio's host
 * calls a function of the table on its server, never through the record. Redis's engine exports its command redaction
 * reader under the name the manifest's `sqlText.redaction.reader` states, which its granted redaction names too, and
 * rediscli's confirmation reader and agent request reader under the names its statement language data states, and the
 * dialect's request functions under the names its `editor.dialect.requestFunctions` states. The SDK refuses a table
 * holding a name the manifest states at no slot, so each name joins the table with its slot.
 */
import { describe, expect, test } from "bun:test";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { redisConfirmation } from "../../src/confirmation";
import { REDIS_FUNCTIONS } from "../../src/functions";
import { redisSelectQuery, redisTableQuery } from "../../src/generators";
import record from "../../src/index";
import { readRedisAgentRequest } from "../../src/language";
import { redactRedisCommand } from "../../src/redaction";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

describe("the function table", () => {
  test("the function table exports each reader at the name the manifest states, and no name it does not state", () => {
    if (engine === undefined) throw new Error("The manifest declares no engine.");
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect([...names].sort((a, b) => a.slot.localeCompare(b.slot))).toEqual([
      { slot: "/discovery/connection", name: "discoveredConnection" },
      { slot: "/editor/dialect/requestFunctions/select", name: "redisSelectQuery" },
      { slot: "/editor/dialect/requestFunctions/table", name: "redisTableQuery" },
      { slot: "/sqlText/redaction/reader", name: "redactionReader" },
      { slot: "/statementLanguageData/agent/request/reader", name: "redisAgentRequest" },
      { slot: "/statementLanguageData/confirmation/function", name: "redisConfirmation" },
    ]);
    expect(engine.grants?.grants.redaction).toEqual({ kind: "command", reader: "redactionReader" });
    expect(Object.keys(REDIS_FUNCTIONS)).toEqual(["redis"]);
    expect(Object.keys(REDIS_FUNCTIONS.redis).sort()).toEqual(names.map(({ name }) => name).sort());
    expect(REDIS_FUNCTIONS.redis.redactionReader).toBe(redactRedisCommand);
    expect(REDIS_FUNCTIONS.redis.redisConfirmation).toBe(redisConfirmation);
    expect(REDIS_FUNCTIONS.redis.redisAgentRequest).toBe(readRedisAgentRequest);
    expect(REDIS_FUNCTIONS.redis.redisTableQuery).toBe(redisTableQuery);
    expect(REDIS_FUNCTIONS.redis.redisSelectQuery).toBe(redisSelectQuery);
    expect(Object.isFrozen(REDIS_FUNCTIONS) && Object.isFrozen(REDIS_FUNCTIONS.redis)).toBe(true);
  });

  test("the SDK defines the package's record over the manifest, the implementation and this table", () => {
    expect(record.manifest).toEqual(manifestJson);
    expect(record.functions).toEqual(REDIS_FUNCTIONS);
    expect(Object.keys(record.impl).sort()).toEqual([
      "close",
      "console",
      "health",
      "maintenance",
      "monitoring",
      "objects",
      "open",
    ]);
  });
});

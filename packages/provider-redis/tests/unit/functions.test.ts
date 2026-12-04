/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Studio's host
 * calls a function of the table on its server, never through the record. Redis's engine exports its command redaction
 * reader under the name the manifest's `sqlText.redaction.reader` states, which its granted redaction names too.
 * rediscli's confirmation reader (`confirmation.ts`) joins the table with the statement language data that names it
 * (round F): the SDK refuses a table holding a name the manifest states at no slot, so the record could not be defined.
 */
import { describe, expect, test } from "bun:test";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { REDIS_FUNCTIONS } from "../../src/functions";
import record from "../../src/index";
import { redactRedisCommand } from "../../src/redaction";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

describe("the function table", () => {
  test("the function table exports the redaction reader at the name the manifest states, and no name it does not state", () => {
    if (engine === undefined) throw new Error("The manifest declares no engine.");
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([{ slot: "/sqlText/redaction/reader", name: "redactionReader" }]);
    expect(engine.grants?.grants.redaction).toEqual({ kind: "command", reader: "redactionReader" });
    expect(Object.keys(REDIS_FUNCTIONS)).toEqual(["redis"]);
    expect(Object.keys(REDIS_FUNCTIONS.redis)).toEqual(["redactionReader"]);
    expect(REDIS_FUNCTIONS.redis.redactionReader).toBe(redactRedisCommand);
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

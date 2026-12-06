/**
 * The package's function table, by engine id and then by the name the manifest states at a function slot: Studio's
 * host calls a function of the table on its server, never through the record. Apache Spark's engine exports its paste
 * reader under the name its `connection.connectionString.paste.reader` states and its export's typed literal under
 * the name its `sqlWriting.export.typedLiteral` states, and the SDK refuses a table holding a name the manifest states
 * at no slot.
 */
import { describe, expect, test } from "bun:test";
import { defineProvider, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { SPARK_FUNCTIONS } from "../../src/functions";
import { pasteReader } from "../../src/paste";
import { sparkLiteral } from "../../src/sql-writing";
import { sparkProviderImpl } from "../../src/provider";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

describe("the function table", () => {
  test("the function table exports the paste reader and the export's typed literal at the names the manifest states, and the record takes them", () => {
    if (engine === undefined) throw new Error("The manifest declares no engine.");
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect([...names]).toEqual([
      { slot: "/connection/connectionString/paste/reader", name: "pasteReader" },
      { slot: "/sqlWriting/export/typedLiteral", name: "sparkLiteral" },
    ]);
    expect(SPARK_FUNCTIONS.spark.pasteReader).toBe(pasteReader);
    expect(SPARK_FUNCTIONS.spark.sparkLiteral).toBe(sparkLiteral);
    expect(Object.isFrozen(SPARK_FUNCTIONS) && Object.isFrozen(SPARK_FUNCTIONS.spark)).toBe(true);
    const record = defineProvider(manifestJson, sparkProviderImpl(), SPARK_FUNCTIONS);
    expect(record.functions?.spark?.pasteReader).toBeDefined();
    expect(record.functions?.spark?.sparkLiteral).toBe(sparkLiteral);
  });
});

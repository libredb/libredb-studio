/**
 * The package's function table, by engine id and then by the name the manifest states at a function slot: Studio's
 * host calls a function of the table on its server, never through the record. Databend's engine exports its paste
 * reader under the name its `connection.connectionString.paste.reader` states, its export's typed literal under the
 * name its `sqlWriting.export.typedLiteral` states, and its plan's statement function and renderer under the names its
 * `editor.plan.statement` and `editor.plan.render` state, and the SDK refuses a table holding a name the manifest
 * states at no slot.
 */
import { describe, expect, test } from "bun:test";
import { defineProvider, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { DATABEND_FUNCTIONS } from "../../src/functions";
import { pasteReader } from "../../src/paste";
import { planStatement, renderPlan } from "../../src/plan";
import { databendLiteral } from "../../src/sql-writing";
import { databendProviderImpl } from "../../src/provider";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

describe("the function table", () => {
  test("the function table exports the paste reader, the export's typed literal and the plan's two functions at the names the manifest states, and the record takes them", () => {
    if (engine === undefined) throw new Error("The manifest declares no engine.");
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect([...names]).toEqual([
      { slot: "/connection/connectionString/paste/reader", name: "pasteReader" },
      { slot: "/sqlWriting/export/typedLiteral", name: "databendLiteral" },
      { slot: "/editor/plan/statement", name: "planStatement" },
      { slot: "/editor/plan/render", name: "renderPlan" },
    ]);
    expect(DATABEND_FUNCTIONS.databend.pasteReader).toBe(pasteReader);
    expect(DATABEND_FUNCTIONS.databend.databendLiteral).toBe(databendLiteral);
    expect(DATABEND_FUNCTIONS.databend.planStatement).toBe(planStatement);
    expect(DATABEND_FUNCTIONS.databend.renderPlan).toBe(renderPlan);
    expect(Object.isFrozen(DATABEND_FUNCTIONS) && Object.isFrozen(DATABEND_FUNCTIONS.databend)).toBe(true);
    const record = defineProvider(manifestJson, databendProviderImpl(), DATABEND_FUNCTIONS);
    expect(record.functions?.databend?.pasteReader).toBeDefined();
    expect(record.functions?.databend?.databendLiteral).toBe(databendLiteral);
    expect(record.functions?.databend?.planStatement).toBe(planStatement);
    expect(record.functions?.databend?.renderPlan).toBe(renderPlan);
  });
});

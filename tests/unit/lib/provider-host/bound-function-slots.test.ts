/**
 * The function table slots Studio binds (`BOUND_FUNCTION_SLOTS`): a name an engine states at a bound slot is admitted
 * to the table, and a name at any other slot of the table is answered as unbound, the pointer admission refuses.
 */
import { describe, expect, test } from "bun:test";
import { FUNCTION_ANSWER_FORMS, FUNCTION_TABLE_SLOTS, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { BOUND_FUNCTION_SLOTS, unboundFunctionPointers } from "@/lib/provider-host/bound-function-slots";

/** An engine stating a name at the capture builder, at the row mapper and at each slot Studio still refuses. */
function statingEngine(): unknown {
  return {
    agent: {
      overlay: {
        dialect: {
          catalogRead: {
            compose: { columns: "columns", relations: "relations", indexes: "indexes", statistics: "statistics" },
            retry: { matches: "retryMatches", rewrite: "retryRewrite" },
            mapRows: "mapRows",
          },
          catalogCapture: { kinds: ["columns"], build: "captureBuild", kindWords: [] },
        },
        grounding: "grounding",
      },
    },
  };
}

describe("the bound function slots", () => {
  test("a capture builder and a row mapper are bound slots, and a retry and a grounding derivation are still refused", () => {
    const { names, unread } = readFunctionSlots(statingEngine());
    expect(unread).toEqual([]);
    expect(unboundFunctionPointers(names)).toEqual([
      "/agent/overlay/dialect/catalogRead/retry/matches",
      "/agent/overlay/dialect/catalogRead/retry/rewrite",
      "/agent/overlay/grounding",
    ]);
    // Every bound slot is one of the table's, in its order, and one whose answer form the SDK states.
    const tableSlots: readonly string[] = FUNCTION_TABLE_SLOTS;
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toEqual(tableSlots.filter((slot) => bound.includes(slot)));
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
    expect(bound).toContain("/agent/overlay/dialect/catalogCapture/build");
    expect(bound).toContain("/agent/overlay/dialect/catalogRead/mapRows");
  });

  test("a request reader is a bound slot", () => {
    const reader = "/statementLanguageData/agent/request/reader";
    const { names, unread } = readFunctionSlots({
      agent: { overlay: null },
      statementLanguageData: { agent: { request: { reader: "readRequest" } } },
    });
    expect(unread).toEqual([]);
    expect(names).toEqual([{ slot: reader, name: "readRequest" }]);
    expect(unboundFunctionPointers(names)).toEqual([]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound.at(-9)).toBe(reader);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("a dialect's request functions are bound slots", () => {
    const stated = readFunctionSlots({
      agent: { overlay: null },
      editor: { dialect: { requestFunctions: { table: "treeClickRequest", select: "generateQueryRequest" } } },
    });
    expect(stated.names.map(({ slot }) => slot)).toEqual([
      "/editor/dialect/requestFunctions/table",
      "/editor/dialect/requestFunctions/select",
    ]);
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect(BOUND_FUNCTION_SLOTS.slice(-8, -6)).toEqual([
      "/editor/dialect/requestFunctions/table",
      "/editor/dialect/requestFunctions/select",
    ]);
  });

  test("a seed check is a bound slot", () => {
    const seedCheck = "/connection/connectionString/seedCheck";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      connection: { connectionString: { accepted: false, seedCheck: "acmeSeedCheck" } },
    });
    expect(stated).toEqual({ names: [{ slot: seedCheck, name: "acmeSeedCheck" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-6), FUNCTION_TABLE_SLOTS.at(-6)]).toEqual([seedCheck, seedCheck]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("a command redaction reader's slot is bound", () => {
    const reader = "/sqlText/redaction/reader";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      sqlText: { readsSqlText: true, redaction: { kind: "command", reader: "redactionReader" } },
    });
    expect(stated).toEqual({ names: [{ slot: reader, name: "redactionReader" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-5), FUNCTION_TABLE_SLOTS.at(-5)]).toEqual([reader, reader]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("a confirmation reader's slot is bound", () => {
    const reader = "/statementLanguageData/confirmation/function";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      statementLanguageData: {
        confirmation: { reader: "package-function", function: "confirmationReader" },
        agent: null,
      },
    });
    expect(stated).toEqual({ names: [{ slot: reader, name: "confirmationReader" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-4), FUNCTION_TABLE_SLOTS.at(-4)]).toEqual([reader, reader]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("a connection import's reader is a bound slot, the one before the row action slot", () => {
    const importer = "/connection/import/importer";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      connection: { import: { label: "Import an Acme profile", importer: "acmeImporter" } },
    });
    expect(stated).toEqual({ names: [{ slot: importer, name: "acmeImporter" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-3), FUNCTION_TABLE_SLOTS.at(-3)]).toEqual([importer, importer]);
  });

  test("Studio binds the row action slot, the one before the card check, and the dialect request writer calls it", () => {
    const rowAction = "/editor/dialect/requestFunctions/rowAction";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      editor: {
        dialect: {
          requestFunctions: {
            table: "treeClickRequest",
            select: "generateQueryRequest",
            rowAction: "rowActionRequest",
          },
        },
      },
    });
    expect(stated.unread).toEqual([]);
    expect(stated.names.at(-1)).toEqual({ slot: rowAction, name: "rowActionRequest" });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-2), FUNCTION_TABLE_SLOTS.at(-2)]).toEqual([rowAction, rowAction]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(19);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("the recommendation card check is bound, the last slot of both lists", () => {
    const check = "/statementLanguageData/agent/card/check";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      statementLanguageData: {
        confirmation: { reader: "names-no-operation" },
        agent: { card: { check: "checkCard" } },
      },
    });
    expect(stated).toEqual({ names: [{ slot: check, name: "checkCard" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-1), FUNCTION_TABLE_SLOTS.at(-1)]).toEqual([check, check]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(19);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });
});

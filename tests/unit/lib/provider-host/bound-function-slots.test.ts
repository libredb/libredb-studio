/**
 * The function table slots Studio binds (`BOUND_FUNCTION_SLOTS`): a name an engine states at a bound slot is admitted
 * to the table, and a name at any other slot of the table is answered as unbound, the pointer admission refuses.
 */
import { describe, expect, test } from "bun:test";
import { FUNCTION_ANSWER_FORMS, FUNCTION_TABLE_SLOTS, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { BOUND_FUNCTION_SLOTS, unboundFunctionPointers } from "@/lib/provider-host/bound-function-slots";

/** An engine stating a name at the capture builder, at the row mapper, at the retry and at the grounding derivation. */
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
  test("a capture builder, a row mapper and a catalog read's retry are bound slots, and a grounding derivation is still refused", () => {
    const { names, unread } = readFunctionSlots(statingEngine());
    expect(unread).toEqual([]);
    expect(unboundFunctionPointers(names)).toEqual(["/agent/overlay/grounding"]);
    // Every bound slot is one of the table's, in its order, and one whose answer form the SDK states.
    const tableSlots: readonly string[] = FUNCTION_TABLE_SLOTS;
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toEqual(tableSlots.filter((slot) => bound.includes(slot)));
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
    expect(bound).toContain("/agent/overlay/dialect/catalogCapture/build");
    expect(bound).toContain("/agent/overlay/dialect/catalogRead/mapRows");
    // The retry's two slots follow the schema fold, as the table orders them.
    expect(bound.slice(4, 7)).toEqual([
      "/agent/overlay/dialect/catalogRead/declaredSchema",
      "/agent/overlay/dialect/catalogRead/retry/matches",
      "/agent/overlay/dialect/catalogRead/retry/rewrite",
    ]);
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
    expect(bound.at(-25)).toBe(reader);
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
    expect(BOUND_FUNCTION_SLOTS.slice(-24, -22)).toEqual([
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
    expect([BOUND_FUNCTION_SLOTS.at(-22), FUNCTION_TABLE_SLOTS.at(-22)]).toEqual([seedCheck, seedCheck]);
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
    expect([BOUND_FUNCTION_SLOTS.at(-21), FUNCTION_TABLE_SLOTS.at(-21)]).toEqual([reader, reader]);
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
    expect([BOUND_FUNCTION_SLOTS.at(-20), FUNCTION_TABLE_SLOTS.at(-20)]).toEqual([reader, reader]);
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
    expect([BOUND_FUNCTION_SLOTS.at(-19), FUNCTION_TABLE_SLOTS.at(-19)]).toEqual([importer, importer]);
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
    expect([BOUND_FUNCTION_SLOTS.at(-18), FUNCTION_TABLE_SLOTS.at(-18)]).toEqual([rowAction, rowAction]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(37);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("the recommendation card check is bound, the one before the paste reader", () => {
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
    expect([BOUND_FUNCTION_SLOTS.at(-17), FUNCTION_TABLE_SLOTS.at(-17)]).toEqual([check, check]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(37);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("a connection string's paste reader is bound, the one before the count request function", () => {
    const reader = "/connection/connectionString/paste/reader";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      connection: {
        connectionString: {
          accepted: true,
          seedCheck: null,
          paste: { reader: "readPaste", catchAll: false, formats: ["acme://"], claims: ["acme://"] },
        },
      },
    });
    expect(stated).toEqual({ names: [{ slot: reader, name: "readPaste" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-16), FUNCTION_TABLE_SLOTS.at(-16)]).toEqual([reader, reader]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(37);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("a dialect's count request function is bound, the one before an SQL engine's request functions", () => {
    const count = "/editor/dialect/requestFunctions/count";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      editor: {
        dialect: {
          requestFunctions: { table: "treeClickRequest", select: "generateQueryRequest", count: "countRequest" },
        },
      },
    });
    expect(stated.unread).toEqual([]);
    expect(stated.names.at(-1)).toEqual({ slot: count, name: "countRequest" });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-15), FUNCTION_TABLE_SLOTS.at(-15)]).toEqual([count, count]);
    expect(FUNCTION_ANSWER_FORMS[count]).toBe("request");
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("an SQL engine's request functions are bound, the two before the SQL writing functions a package names", () => {
    const table = "/sqlStatements/requestFunctions/table";
    const select = "/sqlStatements/requestFunctions/select";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      sqlStatements: { requestFunctions: { table: "sqlTreeClick", select: "sqlGenerateQuery" } },
    });
    expect(stated).toEqual({
      names: [
        { slot: table, name: "sqlTreeClick" },
        { slot: select, name: "sqlGenerateQuery" },
      ],
      unread: [],
    });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect(BOUND_FUNCTION_SLOTS.slice(-14, -12)).toEqual([table, select]);
    expect(FUNCTION_TABLE_SLOTS.slice(-14, -12)).toEqual([table, select]);
    expect([FUNCTION_ANSWER_FORMS[table], FUNCTION_ANSWER_FORMS[select]]).toEqual(["request", "request"]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("the SQL writing and migration functions a package names of its own are bound, the nine slots before the last three of both lists", () => {
    const slots: readonly string[] = [
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/export/declareFromSample",
      "/sqlWriting/inlineEdit/boundEdit",
      "/migrationDdl/columnDef",
      "/migrationDdl/dropIndex",
      "/migrationDdl/dropForeignKey",
      "/migrationDdl/addColumn",
      "/migrationDdl/dropColumn",
      "/migrationDdl/modifyColumn",
    ];
    const stated = readFunctionSlots({
      agent: { overlay: null },
      sqlWriting: {
        inlineEdit: { boundEdit: "acmeBoundEdit" },
        export: { typedLiteral: "acmeLiteral", declareFromSample: "acmeDeclare" },
      },
      migrationDdl: {
        tableDdl: "written",
        columnDef: "acmeColumnDef",
        dropIndex: "acmeDropIndex",
        dropForeignKey: "acmeDropForeignKey",
        addColumn: "acmeAddColumn",
        dropColumn: "acmeDropColumn",
        modifyColumn: "acmeModifyColumn",
      },
    });
    expect(stated.unread).toEqual([]);
    expect(stated.names.map(({ slot }): string => slot)).toEqual([...slots]);
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    const boundSlots: readonly string[] = BOUND_FUNCTION_SLOTS;
    const tableSlots: readonly string[] = FUNCTION_TABLE_SLOTS;
    expect(boundSlots.slice(-12, -3)).toEqual([...slots]);
    expect(tableSlots.slice(-12, -3)).toEqual([...slots]);
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("the create table key clause a package names of its own is bound, the slot before the container discovery's in both lists", () => {
    const clause = "/sqlWriting/export/createTableKey/clause";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      sqlWriting: { export: { createTableKey: { note: "-- One key.\n", clause: "acmeKeyClause" } } },
    });
    expect(stated).toEqual({ names: [{ slot: clause, name: "acmeKeyClause" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-3), FUNCTION_TABLE_SLOTS.at(-3)]).toEqual([clause, clause]);
    expect(FUNCTION_ANSWER_FORMS[clause]).toBe("ddl-fragment");
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(37);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("the function a container discovery names is bound, the slot before the inventory check's in both lists", () => {
    const connection = "/discovery/connection";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      discovery: { variants: [], envKeys: ["ACME_PASSWORD"], connection: "acmeDiscovered" },
    });
    expect(stated).toEqual({ names: [{ slot: connection, name: "acmeDiscovered" }], unread: [] });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-2), FUNCTION_TABLE_SLOTS.at(-2)]).toEqual([connection, connection]);
    expect(FUNCTION_ANSWER_FORMS[connection]).toBe("discovered-connection");
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(37);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });

  test("a statement language's inventory check is bound, the last slot of both lists", () => {
    const check = "/statementLanguageData/agent/request/inventoryCheck";
    const stated = readFunctionSlots({
      agent: { overlay: null },
      statementLanguageData: { agent: { request: { reader: "readRequest", inventoryCheck: "checkInventory" } } },
    });
    expect(stated).toEqual({
      names: [
        { slot: "/statementLanguageData/agent/request/reader", name: "readRequest" },
        { slot: check, name: "checkInventory" },
      ],
      unread: [],
    });
    expect(unboundFunctionPointers(stated.names)).toEqual([]);
    expect([BOUND_FUNCTION_SLOTS.at(-1), FUNCTION_TABLE_SLOTS.at(-1)]).toEqual([check, check]);
    expect(FUNCTION_ANSWER_FORMS[check]).toBe("inventory-check");
    const bound: readonly string[] = BOUND_FUNCTION_SLOTS;
    expect(bound).toHaveLength(37);
    expect([...bound].sort()).toEqual(Object.keys(FUNCTION_ANSWER_FORMS).sort());
  });
});

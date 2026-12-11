/**
 * The function table's slots and the check of a function's answer:
 * `readFunctionSlots` reads the names an engine states at the table's slots by their descriptors, and
 * `checkFunctionAnswer` holds what a function Studio calls answered to its slot's form and bound, answering Studio's own
 * copy of a container. Each case builds its answers in memory; no function of an answer is called.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  ANSWER_LIST_MAX,
  type AnsweredFunctionSlot,
  CAPTURE_NAME_MAX_CHARACTERS,
  CAPTURE_TEXT_MAX_CHARACTERS,
  CARD_CHECK_REFUSALS_MAX,
  checkFunctionAnswer,
  COMPOSED_STATEMENT_MAX_BYTES,
  CONFIRMATION_REFUSAL_MAX_CHARACTERS,
  CONFIRMATION_TARGET_MAX_CHARACTERS,
  CONFIRMATION_TARGETS_MAX,
  CONFIRMATION_TEXT_MAX_BYTES,
  CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
  CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS,
  CONNECTION_IMPORT_ENTRIES_MAX,
  CONNECTION_IMPORT_FIELDS_MAX,
  CONNECTION_IMPORT_NAME_MAX_CHARACTERS,
  CONNECTION_IMPORT_NOTICES_MAX,
  CONNECTION_IMPORT_REFUSALS_MAX,
  CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS,
  CONNECTION_IMPORT_TEXT_MAX_BYTES,
  CONNECTION_IMPORT_VALUE_MAX_CHARACTERS,
  CONNECTION_PASTE_FIELDS_MAX,
  CONNECTION_PASTE_SENTENCE_MAX_CHARACTERS,
  CONNECTION_PASTE_SENTENCES_MAX,
  CONNECTION_PASTE_TEXT_MAX_BYTES,
  CONNECTION_PASTE_VALUE_MAX_CHARACTERS,
  type ColumnSchema,
  DISCOVERED_FIELDS_MAX,
  DISCOVERED_VALUE_MAX_CHARACTERS,
  type DiscoveredConnection,
  type DiscoveredConnectionFunction,
  type DiscoveredContainer,
  type DiscoveredResource,
  DIALECT_REQUEST_MAX_BYTES,
  type DialectRequestFunction,
  type DialectRequestScope,
  dialectRequestArguments,
  dialectRowActionArguments,
  type DialectRowActionFunction,
  TEST_DATA_ROWS_MAX,
  type TestDataRequestFunction,
  testDataRequestArguments,
  ESTIMATE_NAME_MAX_CHARACTERS,
  FUNCTION_ANSWER_FORMS,
  FUNCTION_TABLE_SLOTS,
  INVENTORY_CHECK_NAME_MAX_CHARACTERS,
  INVENTORY_CHECK_NAMES_MAX,
  INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS,
  type InventoryCheckAnswer,
  type InventoryCheckFunction,
  type InventoryCheckInventory,
  KEPT_STATEMENT_MAX_BYTES,
  type ObjectReadRange,
  PLAN_DECLINE_MAX_CHARACTERS,
  PLAN_DEPTH_MAX,
  PLAN_DETAIL_MAX_CHARACTERS,
  PLAN_FINDINGS_MAX,
  PLAN_INSIGHTS_MAX,
  PLAN_LABEL_MAX_CHARACTERS,
  PLAN_PROCESSED_MAX_CHARACTERS,
  PLAN_RAW_MAX_BYTES,
  PLAN_STATEMENT_SLACK_BYTES,
  PLAN_STEPS_MAX,
  type PlanRenderFunction,
  type PlanStatementFunction,
  type PlanSummaryFunction,
  REQUEST_IDENTITY_MAX_CHARACTERS,
  readFunctionSlots,
  type ResourceConnection,
  type ResourceConnectionFunction,
  SEED_REFUSAL_SENTENCE_MAX_CHARACTERS,
  SEED_REFUSALS_MAX,
  SHAPE_TEST_MAX_BYTES,
  SQL_DDL_TEXT_MAX_BYTES,
  SQL_DDL_STATEMENTS_MAX,
  SQL_DECLARED_TYPE_MAX_CHARACTERS,
  SQL_LITERAL_MAX_BYTES,
  SQL_UNWRITABLE_MAX_CHARACTERS,
} from "@libredb/provider-sdk/calls";
import type { AgentPlanSummary } from "@libredb/provider-sdk/agent";
import { DEFAULT_SQL_GRAMMAR, PACKAGE_MIGRATION_DDL_SLOTS, PACKAGE_SQL_WRITING_SLOTS } from "@libredb/provider-sdk/sql";

const COLUMNS = "/agent/overlay/dialect/catalogRead/compose/columns";
const SCHEMA = "/agent/overlay/dialect/catalogRead/declaredSchema";
const EMAIL = "/agent/overlay/dialect/profileComposition/shapeTests/email";
const BUILD = "/agent/overlay/dialect/statistics/build";
const CAPTURE = "/agent/overlay/dialect/catalogCapture/build";
const READER = "/statementLanguageData/agent/request/reader";
const TREE_CLICK = "/editor/dialect/requestFunctions/table";
const GENERATE_QUERY = "/editor/dialect/requestFunctions/select";
const SEED_CHECK = "/connection/connectionString/seedCheck";
const REDACTION_READER = "/sqlText/redaction/reader";
const CONFIRMATION_READER = "/statementLanguageData/confirmation/function";
const CONNECTION_IMPORTER = "/connection/import/importer";
const ROW_ACTION = "/editor/dialect/requestFunctions/rowAction";
const CARD_CHECK = "/statementLanguageData/agent/card/check";
const COUNT_REQUEST = "/editor/dialect/requestFunctions/count";
const SQL_TREE_CLICK = "/sqlStatements/requestFunctions/table";
const SQL_GENERATE_QUERY = "/sqlStatements/requestFunctions/select";
const MAP_ROWS = "/agent/overlay/dialect/catalogRead/mapRows";
const RETRY_MATCHES = "/agent/overlay/dialect/catalogRead/retry/matches";
const RETRY_REWRITE = "/agent/overlay/dialect/catalogRead/retry/rewrite";
const PASTE_READER = "/connection/connectionString/paste/reader";
const TYPED_LITERAL = "/sqlWriting/export/typedLiteral";
const DECLARE_FROM_SAMPLE = "/sqlWriting/export/declareFromSample";
const BOUND_EDIT = "/sqlWriting/inlineEdit/boundEdit";
const COLUMN_DEF = "/migrationDdl/columnDef";
const DROP_INDEX = "/migrationDdl/dropIndex";
const DROP_FOREIGN_KEY = "/migrationDdl/dropForeignKey";
const ADD_COLUMN = "/migrationDdl/addColumn";
const DROP_COLUMN = "/migrationDdl/dropColumn";
const MODIFY_COLUMN = "/migrationDdl/modifyColumn";
const CREATE_TABLE_KEY_CLAUSE = "/sqlWriting/export/createTableKey/clause";
const DISCOVERED_CONNECTION = "/discovery/connection";
const INVENTORY_CHECK = "/statementLanguageData/agent/request/inventoryCheck";
const RESOURCE_CONNECTION = "/resourceDiscovery/connection";
const PLAN_STATEMENT = "/editor/plan/statement";
const PLAN_RENDER = "/editor/plan/render";
const PLAN_SUMMARY = "/agent/overlay/dialect/planReading/summarise";
const INSERT_REQUEST = "/editor/dialect/requestFunctions/insert";

/** Rows of two kinds, three rows in all, as Studio hands a capture builder. */
function captureRows(): Map<string, readonly Record<string, unknown>[]> {
  return new Map<string, readonly Record<string, unknown>[]>([
    ["columns", [{ t: "a" }, { t: "b" }]],
    ["indexes", [{ t: "a" }]],
  ]);
}

/** A table of the capture's form, named `name`. */
function capturedTable(name: string): Record<string, unknown> {
  return { name, columns: [], indexes: [], foreignKeys: [] };
}

/** What `checkFunctionAnswer` answered for `answer` at `slot`, as `read` or the refusal. */
function verdict(slot: AnsweredFunctionSlot, answer: unknown, handed: readonly unknown[] = []): string {
  const check = checkFunctionAnswer(slot, answer, handed);
  return check.kind === "read" ? "read" : check.refusal;
}

describe("readFunctionSlots", () => {
  test("reads the names an engine states at the table's forty-two slots in their order, once at each slot", () => {
    expect(FUNCTION_TABLE_SLOTS).toHaveLength(42);
    expect(FUNCTION_TABLE_SLOTS.slice(-30)).toEqual([
      READER,
      TREE_CLICK,
      GENERATE_QUERY,
      SEED_CHECK,
      REDACTION_READER,
      CONFIRMATION_READER,
      CONNECTION_IMPORTER,
      ROW_ACTION,
      CARD_CHECK,
      PASTE_READER,
      COUNT_REQUEST,
      SQL_TREE_CLICK,
      SQL_GENERATE_QUERY,
      TYPED_LITERAL,
      DECLARE_FROM_SAMPLE,
      BOUND_EDIT,
      COLUMN_DEF,
      DROP_INDEX,
      DROP_FOREIGN_KEY,
      ADD_COLUMN,
      DROP_COLUMN,
      MODIFY_COLUMN,
      CREATE_TABLE_KEY_CLAUSE,
      DISCOVERED_CONNECTION,
      INVENTORY_CHECK,
      RESOURCE_CONNECTION,
      PLAN_STATEMENT,
      PLAN_RENDER,
      PLAN_SUMMARY,
      INSERT_REQUEST,
    ]);
    const engine = {
      agent: {
        overlay: {
          dialect: {
            catalogRead: {
              compose: { columns: "catalog", relations: "catalog", indexes: "indexes", statistics: "stats" },
              declaredSchema: null,
              mapRows: "mapRows",
            },
            profileComposition: null,
            statistics: { build: "build" },
            catalogCapture: null,
            planReading: { summarise: "summarisePlan" },
          },
        },
      },
      statementLanguageData: {
        confirmation: { reader: "package-function", function: "readConfirmation" },
        agent: {
          request: { reader: "readRequest", inventoryCheck: "checkInventory" },
          card: { check: "checkCard" },
        },
      },
      editor: {
        dialect: {
          name: "acme",
          requestFunctions: {
            table: "treeClick",
            select: "generateQuery",
            rowAction: "rowActionRequest",
            count: "countRequest",
            insert: "insertRequest",
          },
        },
        plan: { statement: "planStatement", render: "renderPlan", background: true },
      },
      connection: {
        connectionString: {
          accepted: false,
          seedCheck: "checkSeed",
          paste: { reader: "readPaste", formats: ["acme://"], claims: ["acme://"] },
        },
        import: { label: "Import a profile", importer: "importProfile" },
      },
      sqlText: { readsSqlText: true, redaction: { kind: "command", reader: "redactionReader" } },
      sqlStatements: { requestFunctions: { table: "sqlTreeClick", select: "sqlGenerateQuery" } },
      sqlWriting: {
        escapeLiteral: "literalStandard",
        inlineEdit: { boundEdit: "acmeBoundEdit" },
        export: {
          binaryLiteral: "binaryStandardHex",
          declareFromSample: "acmeDeclare",
          typedLiteral: "acmeLiteral",
          createTableKey: { note: "-- One key.\n", clause: "acmeKeyClause" },
        },
      },
      migrationDdl: {
        tableDdl: "written",
        columnDef: "acmeColumnDef",
        dropIndex: "acmeDropIndex",
        dropForeignKey: "acmeDropForeignKey",
        addColumn: "acmeAddColumn",
        dropColumn: "acmeDropColumn",
        modifyColumn: "acmeModifyColumn",
        dropTable: "dropTableStandard",
      },
      discovery: { variants: [], envKeys: ["ACME_PASSWORD"], connection: "acmeDiscovered" },
      resourceDiscovery: { connection: "acmeResource", kinds: [] },
    };

    expect(readFunctionSlots(engine)).toEqual({
      names: [
        { slot: COLUMNS, name: "catalog" },
        { slot: "/agent/overlay/dialect/catalogRead/compose/relations", name: "catalog" },
        { slot: "/agent/overlay/dialect/catalogRead/compose/indexes", name: "indexes" },
        { slot: "/agent/overlay/dialect/catalogRead/compose/statistics", name: "stats" },
        { slot: "/agent/overlay/dialect/catalogRead/mapRows", name: "mapRows" },
        { slot: BUILD, name: "build" },
        { slot: READER, name: "readRequest" },
        { slot: TREE_CLICK, name: "treeClick" },
        { slot: GENERATE_QUERY, name: "generateQuery" },
        { slot: SEED_CHECK, name: "checkSeed" },
        { slot: REDACTION_READER, name: "redactionReader" },
        { slot: CONFIRMATION_READER, name: "readConfirmation" },
        { slot: CONNECTION_IMPORTER, name: "importProfile" },
        { slot: ROW_ACTION, name: "rowActionRequest" },
        { slot: CARD_CHECK, name: "checkCard" },
        { slot: PASTE_READER, name: "readPaste" },
        { slot: COUNT_REQUEST, name: "countRequest" },
        { slot: SQL_TREE_CLICK, name: "sqlTreeClick" },
        { slot: SQL_GENERATE_QUERY, name: "sqlGenerateQuery" },
        { slot: TYPED_LITERAL, name: "acmeLiteral" },
        { slot: DECLARE_FROM_SAMPLE, name: "acmeDeclare" },
        { slot: BOUND_EDIT, name: "acmeBoundEdit" },
        { slot: COLUMN_DEF, name: "acmeColumnDef" },
        { slot: DROP_INDEX, name: "acmeDropIndex" },
        { slot: DROP_FOREIGN_KEY, name: "acmeDropForeignKey" },
        { slot: ADD_COLUMN, name: "acmeAddColumn" },
        { slot: DROP_COLUMN, name: "acmeDropColumn" },
        { slot: MODIFY_COLUMN, name: "acmeModifyColumn" },
        { slot: CREATE_TABLE_KEY_CLAUSE, name: "acmeKeyClause" },
        { slot: DISCOVERED_CONNECTION, name: "acmeDiscovered" },
        { slot: INVENTORY_CHECK, name: "checkInventory" },
        { slot: RESOURCE_CONNECTION, name: "acmeResource" },
        { slot: PLAN_STATEMENT, name: "planStatement" },
        { slot: PLAN_RENDER, name: "renderPlan" },
        { slot: PLAN_SUMMARY, name: "summarisePlan" },
        { slot: INSERT_REQUEST, name: "insertRequest" },
      ],
      unread: [],
    });
    expect(readFunctionSlots({ agent: { statementLanguage: null, overlay: null } })).toEqual({ names: [], unread: [] });
    // Data, its agent part or its form's reader that is null or absent states no reader.
    for (const statementLanguageData of [
      null,
      { agent: null },
      { agent: { request: {} } },
      { agent: { request: { reader: null } } },
      { agent: { request: {}, card: {} } },
      { agent: { request: {}, card: null } },
      { confirmation: { reader: "names-no-operation" }, agent: null },
    ]) {
      expect(readFunctionSlots({ agent: { overlay: null }, statementLanguageData })).toEqual({ names: [], unread: [] });
    }
    // A dialect of null, or one stating no request functions, states no name at the editor's slots.
    for (const editor of [{ dialect: null }, { dialect: { name: "acme", generators: null } }]) {
      expect(readFunctionSlots({ agent: { overlay: null }, editor })).toEqual({ names: [], unread: [] });
    }
    // A connection string offer of null, one whose seed check is null and one that leaves the seed check out (#3252)
    // state no seed check; a connection that leaves its import out states no importer.
    for (const connection of [
      { connectionString: null },
      { connectionString: { seedCheck: null } },
      { connectionString: { accepted: false } },
      {},
    ]) {
      expect(readFunctionSlots({ agent: { overlay: null }, connection })).toEqual({ names: [], unread: [] });
    }
    // SQL text of null, or a `sql` or `none` redaction, which has no reader, states no command redaction reader.
    for (const sqlText of [null, { redaction: { kind: "sql", nameQuote: '"' } }, { redaction: { kind: "none" } }]) {
      expect(readFunctionSlots({ agent: { overlay: null }, sqlText })).toEqual({ names: [], unread: [] });
    }
  });

  test("an engine that takes the standard SQL writing states no function name at an SQL writing slot, and nothing of it is unread", () => {
    expect(readFunctionSlots({ sqlWriting: "standard" })).toEqual({ names: [], unread: [] });
    // Beside a written migration, which names its own functions at its slots, the word adds no name and no unread entry.
    expect(
      readFunctionSlots({ sqlWriting: "standard", migrationDdl: { tableDdl: "written", dropIndex: "acmeDropIndex" } }),
    ).toEqual({ names: [{ slot: DROP_INDEX, name: "acmeDropIndex" }], unread: [] });
    // Any other text is no form of the SQL writing, and is reported unread.
    expect(readFunctionSlots({ sqlWriting: "shared" })).toEqual({
      names: [],
      unread: [{ kind: "unreadable", pointer: "/sqlWriting" }],
    });
  });

  test("an accessor is reported once and its getter never called, and a value of another type is reported unread", () => {
    let calls = 0;
    const dialect = { catalogRead: "catalogRead", statistics: { build: 5 } };
    Object.defineProperty(dialect, "profileComposition", {
      enumerable: true,
      get() {
        calls += 1;
        return null;
      },
    });

    expect(readFunctionSlots({ agent: { overlay: { dialect } } })).toEqual({
      names: [],
      unread: [
        { kind: "unreadable", pointer: "/agent/overlay/dialect/catalogRead" },
        { kind: "accessor", pointer: "/agent/overlay/dialect/profileComposition" },
        { kind: "unreadable", pointer: BUILD },
      ],
    });
    expect(calls).toBe(0);
  });

  test("a name at a slot that also admits shared names is a table name only where no shared name matches, and a table name equal to a shared name is refused", () => {
    const own = `acme${randomUUID().replaceAll("-", "")}`;
    // A shared name at its own slot, a declined change, a column statement's data and a restatement name no function.
    const shared = {
      sqlWriting: {
        inlineEdit: { boundEdit: null },
        export: { typedLiteral: null },
      },
      migrationDdl: {
        tableDdl: "written",
        columnDef: { ownClauseDefaultKinds: [] },
        dropIndex: "dropIndexBare",
        dropForeignKey: "dropForeignKeyStandard",
        addColumn: { decline: "-- Acme: Cannot add a column." },
        dropColumn: "dropColumnStandard",
        modifyColumn: { restate: { words: "MODIFY" } },
      },
    };
    expect(readFunctionSlots(shared)).toEqual({ names: [], unread: [] });
    // A name that is no shared name at its slot is the package's own, read at its slot.
    const named = {
      migrationDdl: {
        tableDdl: "written",
        columnDef: "columnDefStandard",
        dropIndex: own,
        modifyColumn: "dropTableBare",
      },
    };
    expect(readFunctionSlots(named)).toEqual({
      names: [
        { slot: DROP_INDEX, name: own },
        { slot: MODIFY_COLUMN, name: "dropTableBare" },
      ],
      unread: [],
    });
    // A refused migration states none of the column slots, and a value of another type is reported unread.
    expect(readFunctionSlots({ migrationDdl: { tableDdl: "refused" } })).toEqual({ names: [], unread: [] });
    expect(readFunctionSlots({ migrationDdl: { tableDdl: "written", addColumn: 7 } })).toEqual({
      names: [],
      unread: [{ kind: "unreadable", pointer: ADD_COLUMN }],
    });
    // The table name equal to another slot's shared name, `dropTableBare` at modifyColumn above, is the manifest
    // validator's to refuse (`function-name-shared`), since the reader answers what the engine states.
    expect(PACKAGE_SQL_WRITING_SLOTS).toEqual([
      "typedLiteral",
      "declareFromSample",
      "boundEdit",
      "createTableKeyClause",
    ]);
    expect(PACKAGE_MIGRATION_DDL_SLOTS).toEqual([
      "columnDef",
      "dropIndex",
      "dropForeignKey",
      "addColumn",
      "dropColumn",
      "modifyColumn",
    ]);
  });
});

describe("checkFunctionAnswer", () => {
  test("a request reading answers admitted with an identity or a refusal code, and nothing else", () => {
    expect(FUNCTION_ANSWER_FORMS[READER]).toBe("request-reading");
    const admitted = { admitted: true, identity: "get:sysName" };
    const read = checkFunctionAnswer(READER, admitted, ["get sysName"]);
    expect(read).toEqual({ kind: "read", answer: { admitted: true, identity: "get:sysName" } });
    if (read.kind !== "read") throw new Error("the admitted reading was refused");
    expect(read.answer).not.toBe(admitted);
    expect(Object.isFrozen(read.answer)).toBe(true);
    const refused = checkFunctionAnswer(
      READER,
      Object.assign(Object.create(null), { admitted: false, refusal: "not-a-get" }),
      [],
    );
    expect(refused).toEqual({ kind: "read", answer: { admitted: false, refusal: "not-a-get" } });
    if (refused.kind === "read") expect(Object.isFrozen(refused.answer)).toBe(true);

    let calls = 0;
    const getter = { admitted: true };
    Object.defineProperty(getter, "identity", {
      enumerable: true,
      get() {
        calls += 1;
        return "get:sysName";
      },
    });
    class Reading {
      readonly admitted = true;
      readonly identity = "get:sysName";
    }
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve(admitted), "thenable"],
      ["an extra own key", { ...admitted, note: "x" }, "wrong-form"],
      ["admitted not a boolean", { admitted: "true", identity: "x" }, "wrong-form"],
      ["an identity beside a refusal", { admitted: false, refusal: "not-a-get", identity: "x" }, "wrong-form"],
      ["a refusal beside an identity", { admitted: true, identity: "x", refusal: "not-a-get" }, "wrong-form"],
      ["an admitted reading with no identity", { admitted: true }, "wrong-form"],
      ["a refused reading with no refusal", { admitted: false }, "wrong-form"],
      ["a getter", getter, "wrong-form"],
      ["a class instance", new Reading(), "wrong-form"],
      ["a text", "get:sysName", "wrong-form"],
      ["null", null, "wrong-form"],
      ["an identity that is no text", { admitted: true, identity: 5 }, "wrong-form"],
      ["a refusal not of the code form", { admitted: false, refusal: "Not A Get" }, "wrong-form"],
      ["a refusal past 32 characters", { admitted: false, refusal: "r".repeat(33) }, "wrong-form"],
      ["a refusal that is no text", { admitted: false, refusal: 1 }, "wrong-form"],
    ];
    for (const [name, answer, refusal] of cases) {
      expect({ name, verdict: verdict(READER, answer, []) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
  });

  test("a card check's answer is accepted or a bounded list of refusals by code and field", () => {
    expect(FUNCTION_ANSWER_FORMS[CARD_CHECK]).toBe("card-check");
    expect(CARD_CHECK_REFUSALS_MAX).toBe(16);
    const accepted = { accepted: true };
    const read = checkFunctionAnswer(CARD_CHECK, accepted, []);
    expect(read).toEqual({ kind: "read", answer: { accepted: true } });
    if (read.kind !== "read") throw new Error("the accepted check was refused");
    expect(read.answer).not.toBe(accepted);
    expect(Object.isFrozen(read.answer)).toBe(true);
    const refusals = [{ code: "not-a-size", field: "current.limits.low" }, { code: "too-big" }];
    const refused = checkFunctionAnswer(CARD_CHECK, { accepted: false, refusals }, []);
    expect(refused).toEqual({ kind: "read", answer: { accepted: false, refusals } });
    if (refused.kind !== "read" || refused.answer.accepted) throw new Error("the refusing check was not read");
    expect(refused.answer.refusals).not.toBe(refusals);
    expect(Object.isFrozen(refused.answer)).toBe(true);
    expect(Object.isFrozen(refused.answer.refusals)).toBe(true);
    expect(refused.answer.refusals.every((refusal) => Object.isFrozen(refusal))).toBe(true);
    const most = Array.from({ length: CARD_CHECK_REFUSALS_MAX }, () => ({ code: "not-a-size" }));
    expect(verdict(CARD_CHECK, { accepted: false, refusals: most })).toBe("read");

    let calls = 0;
    const getter = { accepted: false };
    Object.defineProperty(getter, "refusals", {
      enumerable: true,
      get() {
        calls += 1;
        return [{ code: "not-a-size" }];
      },
    });
    const codeGetter = {};
    Object.defineProperty(codeGetter, "code", {
      enumerable: true,
      get() {
        calls += 1;
        return "not-a-size";
      },
    });
    const holed: unknown[] = [];
    holed[1] = { code: "x" };
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve(accepted), "thenable"],
      ["accepted no boolean", { accepted: "true" }, "wrong-form"],
      ["accepted with refusals", { accepted: true, refusals: [{ code: "not-a-size" }] }, "wrong-form"],
      ["refused with none", { accepted: false, refusals: [] }, "wrong-form"],
      ["refused with no list", { accepted: false }, "wrong-form"],
      ["an extra own key", { accepted: true, note: "x" }, "wrong-form"],
      ["a refusal that is no record", { accepted: false, refusals: ["not-a-size"] }, "wrong-form"],
      ["a refusal with an extra key", { accepted: false, refusals: [{ code: "not-a-size", why: "x" }] }, "wrong-form"],
      ["a code outside its form", { accepted: false, refusals: [{ code: "Not A Size" }] }, "wrong-form"],
      ["a code past 32 characters", { accepted: false, refusals: [{ code: "c".repeat(33) }] }, "wrong-form"],
      ["a field outside its form", { accepted: false, refusals: [{ code: "x", field: "a.b.c.d" }] }, "wrong-form"],
      ["a field that is no text", { accepted: false, refusals: [{ code: "x", field: 1 }] }, "wrong-form"],
      ["a list behind a getter", getter, "wrong-form"],
      ["a code behind a getter", { accepted: false, refusals: [codeGetter] }, "wrong-form"],
      ["a hole", { accepted: false, refusals: holed }, "wrong-form"],
      ["a text", "accepted", "wrong-form"],
      ["null", null, "wrong-form"],
      ["seventeen refusals", { accepted: false, refusals: [...most, { code: "x" }] }, "over-bound"],
    ];
    for (const [name, answer, refusal] of cases) {
      expect({ name, verdict: verdict(CARD_CHECK, answer) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
  });

  test("a request reading's identity is a text of 1 to 65,536 code units", () => {
    expect(REQUEST_IDENTITY_MAX_CHARACTERS).toBe(65_536);
    const reading = (identity: string) => verdict(READER, { admitted: true, identity });
    expect(reading("x".repeat(REQUEST_IDENTITY_MAX_CHARACTERS))).toBe("read");
    expect(reading("x".repeat(REQUEST_IDENTITY_MAX_CHARACTERS + 1))).toBe("over-bound");
    expect(reading("")).toBe("empty");
    // Counted in UTF-16 code units, so a character outside the basic plane counts two.
    expect(reading("\u{1F600}".repeat(REQUEST_IDENTITY_MAX_CHARACTERS / 2))).toBe("read");
    expect(reading(`\u{1F600}${"x".repeat(REQUEST_IDENTITY_MAX_CHARACTERS - 1)}`)).toBe("over-bound");
  });

  test("a text slot's answer is held to its form and bound, a promise refused whatever the slot", () => {
    const rows: [AnsweredFunctionSlot, number, boolean][] = [
      [COLUMNS, COMPOSED_STATEMENT_MAX_BYTES, false],
      [EMAIL, SHAPE_TEST_MAX_BYTES, false],
      [SCHEMA, 128, true],
    ];
    for (const [slot, bound, characters] of rows) {
      const promise = Promise.resolve("SELECT 1");
      expect({
        slot,
        within: verdict(slot, "x".repeat(bound)),
        past: verdict(slot, "x".repeat(bound + 1)),
        empty: verdict(slot, ""),
        number: verdict(slot, 42),
        object: verdict(slot, { toString: () => "SELECT 1" }),
        promise: verdict(slot, promise),
      }).toEqual({
        slot,
        within: "read",
        past: "over-bound",
        empty: "empty",
        number: "wrong-form",
        object: "wrong-form",
        promise: "thenable",
      });
      // A byte bound counts UTF-8 bytes, a character bound characters: two bytes each, half the bound in characters.
      expect({ slot, wide: verdict(slot, "é".repeat(bound / 2 + 1)) }).toEqual({
        slot,
        wide: characters ? "read" : "over-bound",
      });
    }
    const read = checkFunctionAnswer(COLUMNS, "SELECT 1", []);
    expect(read).toEqual({ kind: "read", answer: "SELECT 1" });
  });

  test("a request answer is a text of 1 to 2,097,152 bytes with no control character but a line feed, or null", () => {
    expect(DIALECT_REQUEST_MAX_BYTES).toBe(2_097_152);
    for (const slot of [
      TREE_CLICK,
      GENERATE_QUERY,
      ROW_ACTION,
      COUNT_REQUEST,
      SQL_TREE_CLICK,
      SQL_GENERATE_QUERY,
      INSERT_REQUEST,
    ] as const) {
      expect(FUNCTION_ANSWER_FORMS[slot]).toBe("request");
      const within = {
        one: verdict(slot, "x"),
        bound: verdict(slot, "x".repeat(2_097_152)),
        lineFeed: verdict(slot, '{\n  "read": ["coil"]\n}'),
        decline: verdict(slot, null),
      };
      expect(within).toEqual({ one: "read", bound: "read", lineFeed: "read", decline: "read" });
      expect(checkFunctionAnswer(slot, null, [["coil"]])).toEqual({ kind: "read", answer: null });
      expect(checkFunctionAnswer(slot, "walk coil", [["coil"]])).toEqual({ kind: "read", answer: "walk coil" });
      // The bound counts UTF-8 bytes: two bytes each, so a text under the bound in units is over it in bytes.
      const wide = "\u00e9".repeat(DIALECT_REQUEST_MAX_BYTES / 2 + 1);
      expect(wide.length).toBeLessThan(DIALECT_REQUEST_MAX_BYTES);
      expect({
        past: verdict(slot, "x".repeat(2_097_153)),
        wide: verdict(slot, wide),
        empty: verdict(slot, ""),
        number: verdict(slot, 42),
        record: verdict(slot, { text: "walk coil" }),
        promise: verdict(slot, Promise.resolve("walk coil")),
      }).toEqual({
        past: "over-bound",
        wide: "over-bound",
        empty: "empty",
        number: "wrong-form",
        record: "wrong-form",
        promise: "thenable",
      });
      for (const code of [0x00, 0x09, 0x0d, 0x1f, 0x7f, 0x85, 0x9f]) {
        expect({ code, verdict: verdict(slot, `walk ${String.fromCharCode(code)}coil`) }).toEqual({
          code,
          verdict: "control-character",
        });
      }
    }
  });

  test("a request answer holding a format character (category Cf) or a line or paragraph separator is refused", () => {
    for (const slot of [
      TREE_CLICK,
      GENERATE_QUERY,
      ROW_ACTION,
      COUNT_REQUEST,
      SQL_TREE_CLICK,
      SQL_GENERATE_QUERY,
      INSERT_REQUEST,
    ] as const) {
      const cases: [string, string][] = [
        ["soft hyphen", "\u00ad"],
        ["zero width space", "\u200b"],
        ["right-to-left override", "\u202e"],
        ["left-to-right isolate", "\u2066"],
        ["byte order mark", "\ufeff"],
        ["line separator", "\u2028"],
        ["paragraph separator", "\u2029"],
      ];
      for (const [name, character] of cases) {
        expect({ slot, name, verdict: verdict(slot, `walk ${character}coil`) }).toEqual({
          slot,
          name,
          verdict: "format-character",
        });
      }
      // A line feed is a request's own line break, so it is still read; so is a letter outside ASCII.
      expect(verdict(slot, "walk\ncoil")).toBe("read");
      expect(verdict(slot, "walk caf\u00e9")).toBe("read");
    }
  });

  test("a typed literal answers a literal, null for the generic writer, or a one-line sentence of what it cannot write", () => {
    const marker = randomUUID();
    expect(checkFunctionAnswer(TYPED_LITERAL, `'${marker}'`, [])).toEqual({ kind: "read", answer: `'${marker}'` });
    // A literal is data: a line break, a tab or a format character inside a quoted literal is the cell's own.
    expect(verdict(TYPED_LITERAL, "'a\tb\r\nc\u200bd'")).toBe("read");
    expect(checkFunctionAnswer(TYPED_LITERAL, null, [])).toEqual({ kind: "read", answer: null });
    const unwritable = checkFunctionAnswer(TYPED_LITERAL, { unwritable: `a value ${marker}` }, []);
    expect(unwritable).toEqual({ kind: "read", answer: { unwritable: `a value ${marker}` } });
    expect(unwritable.kind === "read" && Object.isFrozen(unwritable.answer)).toBe(true);
    expect(verdict(TYPED_LITERAL, "")).toBe("empty");
    expect(verdict(TYPED_LITERAL, "x".repeat(SQL_LITERAL_MAX_BYTES))).toBe("read");
    expect(verdict(TYPED_LITERAL, "x".repeat(SQL_LITERAL_MAX_BYTES + 1))).toBe("over-bound");
    expect(verdict(TYPED_LITERAL, undefined)).toBe("wrong-form");
    expect(verdict(TYPED_LITERAL, 7)).toBe("wrong-form");
    expect(verdict(TYPED_LITERAL, { unwritable: "a", extra: 1 })).toBe("wrong-form");
    expect(verdict(TYPED_LITERAL, { unwritable: "" })).toBe("empty");
    expect(verdict(TYPED_LITERAL, { unwritable: "x".repeat(SQL_UNWRITABLE_MAX_CHARACTERS + 1) })).toBe("over-bound");
    expect(verdict(TYPED_LITERAL, { unwritable: "a\nb" })).toBe("control-character");
    expect(verdict(TYPED_LITERAL, { unwritable: "a\u202eb" })).toBe("format-character");
    let calls = 0;
    const getter = {};
    Object.defineProperty(getter, "unwritable", {
      enumerable: true,
      get() {
        calls += 1;
        return "a";
      },
    });
    expect(verdict(TYPED_LITERAL, getter)).toBe("wrong-form");
    expect(calls).toBe(0);
  });

  test("a type read from a sample answers one line of a declared type, or null to leave the declared type", () => {
    expect(checkFunctionAnswer(DECLARE_FROM_SAMPLE, "VARIANT", [])).toEqual({ kind: "read", answer: "VARIANT" });
    expect(checkFunctionAnswer(DECLARE_FROM_SAMPLE, null, [])).toEqual({ kind: "read", answer: null });
    expect(verdict(DECLARE_FROM_SAMPLE, "x".repeat(SQL_DECLARED_TYPE_MAX_CHARACTERS))).toBe("read");
    expect(verdict(DECLARE_FROM_SAMPLE, "x".repeat(SQL_DECLARED_TYPE_MAX_CHARACTERS + 1))).toBe("over-bound");
    expect(verdict(DECLARE_FROM_SAMPLE, "")).toBe("empty");
    expect(verdict(DECLARE_FROM_SAMPLE, "INT\n);")).toBe("control-character");
    expect(verdict(DECLARE_FROM_SAMPLE, "INT\u2028")).toBe("format-character");
    expect(verdict(DECLARE_FROM_SAMPLE, undefined)).toBe("wrong-form");
  });

  test("a bound edit, a column definition, a create table key clause and a migration statement answer a text of the request form, and a column change a list of one or more", () => {
    expect(FUNCTION_ANSWER_FORMS[CREATE_TABLE_KEY_CLAUSE]).toBe("ddl-fragment");
    for (const slot of [
      BOUND_EDIT,
      COLUMN_DEF,
      CREATE_TABLE_KEY_CLAUSE,
      DROP_INDEX,
      DROP_FOREIGN_KEY,
      ADD_COLUMN,
      DROP_COLUMN,
    ] as const) {
      expect({ slot, read: verdict(slot, "ALTER TABLE t\nDROP x;") }).toEqual({ slot, read: "read" });
      expect({ slot, long: verdict(slot, "x".repeat(SQL_DDL_TEXT_MAX_BYTES)) }).toEqual({ slot, long: "read" });
      expect({ slot, over: verdict(slot, "x".repeat(SQL_DDL_TEXT_MAX_BYTES + 1)) }).toEqual({
        slot,
        over: "over-bound",
      });
      expect({ slot, cr: verdict(slot, "a\rb") }).toEqual({ slot, cr: "control-character" });
      expect({ slot, cf: verdict(slot, "a\u2066b") }).toEqual({ slot, cf: "format-character" });
      expect({ slot, empty: verdict(slot, "") }).toEqual({ slot, empty: "empty" });
    }
    // Only a bound edit may answer null, which binds the text unchanged.
    expect(checkFunctionAnswer(BOUND_EDIT, null, [])).toEqual({ kind: "read", answer: null });
    expect(verdict(COLUMN_DEF, null)).toBe("wrong-form");
    expect(verdict(CREATE_TABLE_KEY_CLAUSE, null)).toBe("wrong-form");
    expect(verdict(DROP_INDEX, null)).toBe("wrong-form");
    const change = checkFunctionAnswer(MODIFY_COLUMN, ["ALTER TABLE t MODIFY a INT;", "UPDATE t SET a = 0;"], []);
    expect(change).toEqual({ kind: "read", answer: ["ALTER TABLE t MODIFY a INT;", "UPDATE t SET a = 0;"] });
    expect(change.kind === "read" && Object.isFrozen(change.answer)).toBe(true);
    expect(verdict(MODIFY_COLUMN, [])).toBe("wrong-form");
    expect(verdict(MODIFY_COLUMN, "ALTER TABLE t MODIFY a INT;")).toBe("wrong-form");
    expect(
      verdict(
        MODIFY_COLUMN,
        Array.from({ length: SQL_DDL_STATEMENTS_MAX }, () => "x"),
      ),
    ).toBe("read");
    expect(
      verdict(
        MODIFY_COLUMN,
        Array.from({ length: SQL_DDL_STATEMENTS_MAX + 1 }, () => "x"),
      ),
    ).toBe("over-bound");
    expect(verdict(MODIFY_COLUMN, ["a", ""])).toBe("empty");
    expect(verdict(MODIFY_COLUMN, ["a", "b\u0000"])).toBe("control-character");
    const holed: unknown[] = ["a"];
    holed[2] = "b";
    expect(verdict(MODIFY_COLUMN, holed)).toBe("wrong-form");
  });

  test("a seed check's answer is a bounded list of a field and a one-line sentence", () => {
    expect(FUNCTION_ANSWER_FORMS[SEED_CHECK]).toBe("seed-refusals");
    expect([SEED_REFUSALS_MAX, SEED_REFUSAL_SENTENCE_MAX_CHARACTERS]).toEqual([64, 2_000]);
    const refusal = (field: string, sentence: string) => ({ field, sentence });
    const seed = (answer: unknown) => verdict(SEED_CHECK, answer, [{ fields: {}, unjudged: [], nonBlankSecrets: [] }]);

    // The empty list admits the entry; a list is read as Studio's own frozen copy of frozen records.
    expect(checkFunctionAnswer(SEED_CHECK, [], [])).toEqual({ kind: "read", answer: [] });
    const one = [refusal("agentReadRoots", "List at most 32 read roots.")];
    const read = checkFunctionAnswer(SEED_CHECK, one, []);
    expect(read).toEqual({ kind: "read", answer: one });
    if (read.kind !== "read") throw new Error("the seed check's answer was refused");
    expect(read.answer).not.toBe(one);
    expect(read.answer[0]).not.toBe(one[0]);
    expect([Object.isFrozen(read.answer), Object.isFrozen(read.answer[0])]).toEqual([true, true]);
    const most = Array.from({ length: SEED_REFUSALS_MAX }, (_, index) => refusal(`field${index}`, "Refused."));
    expect(seed(most)).toBe("read");
    expect(seed([...most, refusal("host", "Refused.")])).toBe("over-bound");
    expect(seed(Promise.resolve([]))).toBe("thenable");

    // A list of another kind, an item of another form, a getter or a field name of another form is of another form.
    class Refusals extends Array<unknown> {}
    const holed: unknown[] = [refusal("host", "Refused.")];
    holed.length = 2;
    const accessorIndex: unknown[] = [];
    let getterCalls = 0;
    Object.defineProperty(accessorIndex, "0", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return refusal("host", "Refused.");
      },
    });
    const accessorSentence = { field: "host" };
    Object.defineProperty(accessorSentence, "sentence", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "Refused.";
      },
    });
    const wrongForms: [string, unknown][] = [
      ["null", null],
      ["a record", { field: "host", sentence: "Refused." }],
      ["a set", new Set([refusal("host", "Refused.")])],
      ["an array subclass", Refusals.from([refusal("host", "Refused.")])],
      ["a hole", holed],
      ["an accessor index", accessorIndex],
      ["a text item", ["host"]],
      ["an item with a third key", [{ ...refusal("host", "Refused."), code: "x" }]],
      ["an item without a sentence", [{ field: "host" }]],
      ["a getter sentence", [accessorSentence]],
      ["a sentence that is no text", [refusal("host", 42 as unknown as string)]],
      ["a field with an upper-case start", [refusal("Host", "Refused.")]],
      ["a field with a hyphen", [refusal("read-roots", "Refused.")]],
      ["an empty field", [refusal("", "Refused.")]],
      ["a field past 64 characters", [refusal(`f${"x".repeat(64)}`, "Refused.")]],
    ];
    for (const [name, answer] of wrongForms) {
      expect({ name, verdict: seed(answer) }).toEqual({ name, verdict: "wrong-form" });
    }
    expect(getterCalls).toBe(0);
    expect(seed([refusal(`f${"x".repeat(63)}`, "Refused.")])).toBe("read");

    // A sentence is 1 to 2,000 UTF-16 code units on one line, with no control and no format character.
    const sentence = (text: string) => seed([refusal("host", text)]);
    expect(sentence("x".repeat(SEED_REFUSAL_SENTENCE_MAX_CHARACTERS))).toBe("read");
    expect(sentence("x".repeat(SEED_REFUSAL_SENTENCE_MAX_CHARACTERS + 1))).toBe("over-bound");
    expect(sentence("")).toBe("empty");
    expect(sentence("Enter the caf\u00e9's host.")).toBe("read");
    for (const [name, character] of [
      ["line feed", "\n"],
      ["tab", "\t"],
      ["null", "\u0000"],
      ["carriage return", "\r"],
      ["delete", "\u007f"],
      ["next line", "\u0085"],
    ]) {
      expect({ name, verdict: sentence(`Refused${character}here.`) }).toEqual({ name, verdict: "control-character" });
    }
    for (const [name, character] of [
      ["right-to-left override", "\u202e"],
      ["zero width space", "\u200b"],
      ["line separator", "\u2028"],
      ["paragraph separator", "\u2029"],
    ]) {
      expect({ name, verdict: sentence(`Refused${character}here.`) }).toEqual({ name, verdict: "format-character" });
    }
  });

  test("a command redaction reader's answer is a text of 1 to 65,536 UTF-8 bytes", () => {
    expect(FUNCTION_ANSWER_FORMS[REDACTION_READER]).toBe("kept-statement");
    expect(KEPT_STATEMENT_MAX_BYTES).toBe(65_536);
    const kept = (answer: unknown) => verdict(REDACTION_READER, answer, ["GET ?"]);

    expect(checkFunctionAnswer(REDACTION_READER, "GET ?", ["GET k"])).toEqual({ kind: "read", answer: "GET ?" });
    expect(kept("x")).toBe("read");
    expect(kept("x".repeat(KEPT_STATEMENT_MAX_BYTES))).toBe("read");
    expect(kept("x".repeat(KEPT_STATEMENT_MAX_BYTES + 1))).toBe("over-bound");
    // The bound is in UTF-8 bytes: U+00E9 is two bytes, so half the bound in characters is the bound in bytes, and a
    // text whose UTF-16 length is under the bound is over it one byte past it.
    expect(kept("\u00e9".repeat(KEPT_STATEMENT_MAX_BYTES / 2))).toBe("read");
    expect(kept(`${"\u00e9".repeat(KEPT_STATEMENT_MAX_BYTES / 2)}x`)).toBe("over-bound");
    expect(kept("")).toBe("empty");
    expect(kept(Promise.resolve("GET ?"))).toBe("thenable");

    let getterCalls = 0;
    const getter = {};
    Object.defineProperty(getter, "length", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return 1;
      },
    });
    const wrongForms: [string, unknown][] = [
      ["a number", 42],
      ["null", null],
      ["undefined", undefined],
      ["a record", { statement: "GET ?" }],
      ["a list", ["GET ?"]],
      ["a String object", new String("GET ?")],
      ["a getter-bearing object", getter],
    ];
    for (const [name, answer] of wrongForms) {
      expect({ name, verdict: kept(answer) }).toEqual({ name, verdict: "wrong-form" });
    }
    expect(getterCalls).toBe(0);
  });

  test("a confirmation reading is operations of declared form, unreadable, or a bounded refusal sentence", () => {
    expect(FUNCTION_ANSWER_FORMS[CONFIRMATION_READER]).toBe("confirmation-reading");
    expect([
      CONFIRMATION_TEXT_MAX_BYTES,
      CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
      CONFIRMATION_TARGETS_MAX,
      CONFIRMATION_TARGET_MAX_CHARACTERS,
      CONFIRMATION_REFUSAL_MAX_CHARACTERS,
    ]).toEqual([1_048_576, 65_536, 256, 4_096, 2_000]);
    const reading = (answer: unknown) => verdict(CONFIRMATION_READER, answer, ["del k"]);
    const operations = (names: unknown, typed?: unknown) =>
      reading(
        typed === undefined
          ? { kind: "operations", operations: names }
          : { kind: "operations", operations: names, typed },
      );

    // Each of the three readings is answered as Studio's own frozen copy.
    for (const answer of [
      { kind: "operations", operations: [] },
      { kind: "operations", operations: ["del", "lease revoke"] },
      { kind: "operations", operations: ["del"], typed: { type: "text", text: "k" } },
      { kind: "operations", operations: ["del"], typed: { type: "connection-name", targets: ["every key"] } },
      { kind: "operations", operations: ["del"], typed: { type: "connection-name", targets: [] } },
      Object.assign(Object.create(null), { kind: "unreadable" }),
      { kind: "refusal", sentence: "Send one command per statement." },
    ]) {
      const read = checkFunctionAnswer(CONFIRMATION_READER, answer, ["del k"]);
      expect(read).toEqual({ kind: "read", answer: { ...answer } });
      if (read.kind !== "read") throw new Error("the reading was refused");
      expect(read.answer).not.toBe(answer);
      expect(Object.isFrozen(read.answer)).toBe(true);
      if (read.answer.kind === "operations") {
        expect(Object.isFrozen(read.answer.operations)).toBe(true);
        if (read.answer.typed !== undefined) expect(Object.isFrozen(read.answer.typed)).toBe(true);
        if (read.answer.typed?.type === "connection-name")
          expect(Object.isFrozen(read.answer.typed.targets)).toBe(true);
      }
    }

    // Operations: a plain list of at most 256 names of the schema's operation name form, no name twice.
    const most = Array.from({ length: 256 }, (_, index) => `op${index}`);
    expect(operations(most)).toBe("read");
    expect(operations([...most, "op256"])).toBe("over-bound");
    expect(operations(["a".repeat(64)])).toBe("read");
    expect(operations(["a".repeat(65)])).toBe("over-bound");
    expect(operations([""])).toBe("empty");
    for (const [name, names] of [
      ["a repeated name", ["del", "del"]],
      ["a name off the form", ["del!"]],
      ["two spaces between words", ["lease  revoke"]],
      ["a leading digit", ["1del"]],
      ["a name that is no text", [1]],
      ["a text", "del"],
      ["a set", new Set(["del"])],
    ] as const) {
      expect({ name, verdict: operations(names) }).toEqual({ name, verdict: "wrong-form" });
    }

    // A typed ask stands only beside a named operation, and each of its texts is bounded in code units.
    expect(operations([], { type: "text", text: "k" })).toBe("wrong-form");
    expect(operations(["del"], { type: "text", text: "k".repeat(CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS) })).toBe(
      "read",
    );
    expect(operations(["del"], { type: "text", text: "k".repeat(CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS + 1) })).toBe(
      "over-bound",
    );
    expect(operations(["del"], { type: "text", text: "" })).toBe("empty");
    // The person types the text exactly, so no character rule reads it.
    expect(operations(["del"], { type: "text", text: "a\tb\u202ec" })).toBe("read");
    const targets = (list: unknown) => operations(["del"], { type: "connection-name", targets: list });
    expect(targets(Array.from({ length: CONFIRMATION_TARGETS_MAX }, () => "k"))).toBe("read");
    expect(targets(Array.from({ length: CONFIRMATION_TARGETS_MAX + 1 }, () => "k"))).toBe("over-bound");
    expect(targets(["k".repeat(CONFIRMATION_TARGET_MAX_CHARACTERS)])).toBe("read");
    expect(targets(["k".repeat(CONFIRMATION_TARGET_MAX_CHARACTERS + 1)])).toBe("over-bound");
    expect(targets([""])).toBe("empty");
    for (const [name, typed] of [
      ["no type", { text: "k" }],
      ["an unknown type", { type: "name", text: "k" }],
      ["a text ask with targets", { type: "text", text: "k", targets: [] }],
      ["a name ask with a text", { type: "connection-name", targets: [], text: "k" }],
      ["a text that is no text", { type: "text", text: 1 }],
      ["targets that are no list", { type: "connection-name", targets: "k" }],
      ["a target that is no text", { type: "connection-name", targets: [1] }],
      ["undefined", undefined],
      ["a text", "k"],
    ] as const) {
      const answer = { kind: "operations", operations: ["del"], typed };
      expect({ name, verdict: reading(answer) }).toEqual({ name, verdict: "wrong-form" });
    }

    // A refusal's sentence is 1 to 2,000 code units on one line, with no control and no format character.
    const sentence = (text: unknown) => reading({ kind: "refusal", sentence: text });
    expect(sentence("x".repeat(CONFIRMATION_REFUSAL_MAX_CHARACTERS))).toBe("read");
    expect(sentence("x".repeat(CONFIRMATION_REFUSAL_MAX_CHARACTERS + 1))).toBe("over-bound");
    expect(sentence("")).toBe("empty");
    expect(sentence(1)).toBe("wrong-form");
    expect(sentence("Refused\nhere.")).toBe("control-character");
    expect(sentence("Refused\u202ehere.")).toBe("format-character");
    expect(sentence("Refused\u2028here.")).toBe("format-character");

    // Any other value, key or member of another kind is of another form, and a getter is never called.
    let getterCalls = 0;
    const getterOperations = { kind: "operations" };
    Object.defineProperty(getterOperations, "operations", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return [];
      },
    });
    const getterKind = {};
    Object.defineProperty(getterKind, "kind", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "unreadable";
      },
    });
    class Reading {
      readonly kind = "unreadable";
    }
    for (const [name, answer] of [
      ["a number", 42],
      ["null", null],
      ["undefined", undefined],
      ["a list", [{ kind: "unreadable" }]],
      ["a String object", new String("unreadable")],
      ["a class instance", new Reading()],
      ["an unknown kind", { kind: "asks" }],
      ["no kind", { operations: [] }],
      ["an extra key", { kind: "unreadable", note: "x" }],
      ["an operations reading with no operations", { kind: "operations" }],
      ["a refusal with no sentence", { kind: "refusal" }],
      ["a refusal beside operations", { kind: "refusal", sentence: "No.", operations: [] }],
      ["a getter member", getterOperations],
      ["a getter kind", getterKind],
    ] as const) {
      expect({ name, verdict: reading(answer) }).toEqual({ name, verdict: "wrong-form" });
    }
    expect(getterCalls).toBe(0);
    expect(reading(Promise.resolve({ kind: "unreadable" }))).toBe("thenable");
  });

  test("a paste reader answers unclaimed, the fields it read with notices and cautions, or a refusal, each held to its form and bound", () => {
    expect(FUNCTION_ANSWER_FORMS[PASTE_READER]).toBe("paste-reading");
    expect([
      CONNECTION_PASTE_TEXT_MAX_BYTES,
      CONNECTION_PASTE_FIELDS_MAX,
      CONNECTION_PASTE_VALUE_MAX_CHARACTERS,
      CONNECTION_PASTE_SENTENCES_MAX,
      CONNECTION_PASTE_SENTENCE_MAX_CHARACTERS,
    ]).toEqual([16_384, 32, 16_384, 8, 2_000]);
    const marker = randomUUID();
    const read = (change: Record<string, unknown> = {}): Record<string, unknown> => ({
      outcome: "read",
      fields: { host: "db.example.test", port: "5432", password: marker, sslMode: "verify-full" },
      notices: ["The application name was applied."],
      cautions: [],
      ...change,
    });
    const pasted = (value: unknown) => verdict(PASTE_READER, value, ["text"]);

    // Each outcome of the form is read as Studio's own frozen copy equal to it.
    for (const value of [
      { outcome: "unclaimed" },
      read(),
      read({ fields: {}, notices: [], cautions: ["The sslmode prefer was not applied."] }),
      { outcome: "refused", sentence: "Paste the URL without the token.", discardPaste: true },
      { outcome: "refused", sentence: "This form is not read.", discardPaste: false },
    ]) {
      const checked = checkFunctionAnswer(PASTE_READER, value, ["text"]);
      expect(checked).toEqual({ kind: "read", answer: value as never });
      if (checked.kind !== "read") throw new Error("the paste reading was refused");
      expect(checked.answer).not.toBe(value);
      expect(Object.isFrozen(checked.answer)).toBe(true);
      if (checked.answer.outcome === "read") {
        expect([
          Object.isFrozen(checked.answer.fields),
          Object.isFrozen(checked.answer.notices),
          Object.isFrozen(checked.answer.cautions),
        ]).toEqual([true, true, true]);
      }
    }
    expect(pasted(Promise.resolve({ outcome: "unclaimed" }))).toBe("thenable");

    // A value of another form is refused, and a getter is never called.
    let getterCalls = 0;
    const withGetter = Object.defineProperty({ fields: {}, notices: [], cautions: [] }, "outcome", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "read";
      },
    });
    for (const [name, value] of [
      ["null", null],
      ["a text", "unclaimed"],
      ["no outcome", { fields: {} }],
      ["an unknown outcome", { outcome: "failed" }],
      ["unclaimed with an extra key", { outcome: "unclaimed", note: "x" }],
      ["read with no cautions", { outcome: "read", fields: {}, notices: [] }],
      ["read with an extra key", read({ name: "x" })],
      ["fields that are a list", read({ fields: ["host"] })],
      ["a field key off the name form", read({ fields: { "read-roots": "x" } })],
      ["a field value that is no text", read({ fields: { port: 5432 } })],
      ["a TLS mode the schema does not list", read({ fields: { sslMode: "prefer" } })],
      ["a notice that is no text", read({ notices: [5] })],
      ["a refusal with no discardPaste", { outcome: "refused", sentence: "No." }],
      ["a discardPaste that is no boolean", { outcome: "refused", sentence: "No.", discardPaste: "yes" }],
      ["a getter outcome", withGetter],
    ] as const) {
      expect({ name, verdict: pasted(value) }).toEqual({ name, verdict: "wrong-form" });
    }
    expect(getterCalls).toBe(0);

    // A sentence holding a line break, a format character or nothing is refused by kind.
    expect(pasted(read({ notices: ["one\ntwo"] }))).toBe("control-character");
    expect(pasted(read({ cautions: ["one\u202etwo"] }))).toBe("format-character");
    expect(pasted({ outcome: "refused", sentence: "", discardPaste: false })).toBe("empty");

    // Past each bound is over-bound.
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`field${index}`, "x"]));
    for (const [name, value] of [
      ["33 fields", read({ fields: many })],
      ["a value past 16,384 code units", read({ fields: { password: "x".repeat(16_385) } })],
      ["9 notices", read({ notices: Array.from({ length: 9 }, () => "A notice.") })],
      ["9 cautions", read({ cautions: Array.from({ length: 9 }, () => "A caution.") })],
      ["a sentence past 2,000 code units", { outcome: "refused", sentence: "x".repeat(2_001), discardPaste: false }],
    ] as const) {
      expect({ name, verdict: pasted(value) }).toEqual({ name, verdict: "over-bound" });
    }
  });

  test("the import slot's answer is checked", () => {
    expect(FUNCTION_ANSWER_FORMS[CONNECTION_IMPORTER]).toBe("connection-import");
    expect([
      CONNECTION_IMPORT_TEXT_MAX_BYTES,
      CONNECTION_IMPORT_ENTRIES_MAX,
      CONNECTION_IMPORT_REFUSALS_MAX,
      CONNECTION_IMPORT_NOTICES_MAX,
      CONNECTION_IMPORT_FIELDS_MAX,
      CONNECTION_IMPORT_NAME_MAX_CHARACTERS,
      CONNECTION_IMPORT_VALUE_MAX_CHARACTERS,
      CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS,
      CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS,
    ]).toEqual([1_048_576, 1_024, 1_024, 16, 32, 512, 262_144, 2_000, 4_194_304]);
    const marker = randomUUID();
    const entry = (change: Record<string, unknown> = {}): Record<string, unknown> => ({
      name: "staging",
      fields: { host: "db.example.test", port: "5432", password: marker },
      notices: ["The proxy setting was not imported."],
      ...change,
    });
    const answer = (entries: unknown, refusals: unknown = []) => ({ entries, refusals });
    const imported = (value: unknown) => verdict(CONNECTION_IMPORTER, value, ["text"]);

    // A well-formed answer is read as Studio's own frozen copy equal to it, its SSL settings among them.
    const withSsl = entry({ ssl: { mode: "verify-full", caCert: "-----BEGIN CERTIFICATE-----\nAA\n" } });
    for (const value of [
      answer([]),
      answer([entry()], ["The entry prod names no server, so it was not imported."]),
      answer([withSsl, entry({ name: "second", fields: {}, notices: [] })]),
      answer([entry({ ssl: {} })]),
      Object.assign(Object.create(null), { entries: [], refusals: [] }),
    ]) {
      const read = checkFunctionAnswer(CONNECTION_IMPORTER, value, ["text"]);
      expect(read).toEqual({ kind: "read", answer: { ...value } });
      if (read.kind !== "read") throw new Error("the import's answer was refused");
      expect(read.answer).not.toBe(value);
      expect([Object.isFrozen(read.answer), Object.isFrozen(read.answer.entries)]).toEqual([true, true]);
      expect(Object.isFrozen(read.answer.refusals)).toBe(true);
      for (const [index, copy] of read.answer.entries.entries()) {
        expect(copy).not.toBe((value.entries as unknown[])[index]);
        expect([Object.isFrozen(copy), Object.isFrozen(copy.fields), Object.isFrozen(copy.notices)]).toEqual([
          true,
          true,
          true,
        ]);
        if (copy.ssl !== undefined) expect(Object.isFrozen(copy.ssl)).toBe(true);
      }
    }
    // Every TLS mode of the schema is a mode an entry may name.
    for (const mode of ["disable", "require", "verify-system", "verify-ca", "verify-full"]) {
      expect({ mode, verdict: imported(answer([entry({ ssl: { mode } })])) }).toEqual({ mode, verdict: "read" });
    }
    expect(imported(Promise.resolve(answer([])))).toBe("thenable");

    // A value of another form, a getter among them, is refused, and the getter is never called.
    let getterCalls = 0;
    const getter = (record: Record<string, unknown>, key: string, value: unknown) => {
      Object.defineProperty(record, key, {
        enumerable: true,
        get() {
          getterCalls += 1;
          return value;
        },
      });
      return record;
    };
    class Entries extends Array<unknown> {}
    const holed: unknown[] = [entry()];
    holed.length = 2;
    const accessorIndex = getter([] as unknown as Record<string, unknown>, "0", entry());
    const wrongForms: [string, unknown][] = [
      ["null", null],
      ["a list", [entry()]],
      ["a text", "staging"],
      ["no refusals", { entries: [] }],
      ["an extra key", { entries: [], refusals: [], note: "x" }],
      ["a getter entries", getter({ refusals: [] }, "entries", [])],
      ["entries of a list subclass", answer(Entries.from([entry()]))],
      ["a hole", answer(holed)],
      ["an accessor index", answer(accessorIndex)],
      ["an entry that is a text", answer(["staging"])],
      ["an entry with an extra key", answer([entry({ contexts: [] })])],
      ["an entry with no notices", answer([{ name: "staging", fields: {} }])],
      ["an entry with a getter name", answer([getter({ fields: {}, notices: [] }, "name", "staging")])],
      ["a name that is no text", answer([entry({ name: 5 })])],
      ["fields that are a list", answer([entry({ fields: ["host"] })])],
      ["a field key outside the name form", answer([entry({ fields: { "read-roots": "x" } })])],
      ["a field key with an upper-case start", answer([entry({ fields: { Host: "x" } })])],
      ["a field value that is no text", answer([entry({ fields: { port: 5432 } })])],
      ["a getter field value", answer([entry({ fields: getter({}, "host", "x") })])],
      ["an ssl that is a text", answer([entry({ ssl: "verify-full" })])],
      ["an ssl key outside the four", answer([entry({ ssl: { mode: "require", rejectUnauthorized: "x" } })])],
      ["an ssl mode outside the schema's modes", answer([entry({ ssl: { mode: "prefer" } })])],
      ["an ssl value that is no text", answer([entry({ ssl: { caCert: 5 } })])],
      ["notices of a set", answer([entry({ notices: new Set(["x"]) })])],
      ["a notice that is no text", answer([entry({ notices: [5] })])],
      ["a refusal that is no text", answer([], [5])],
      ["refusals that are a text", answer([], "Refused.")],
    ];
    for (const [name, value] of wrongForms) {
      expect({ name, verdict: imported(value) }).toEqual({ name, verdict: "wrong-form" });
    }
    expect(getterCalls).toBe(0);

    // Each bound holds at its edge and refuses one past it.
    const many = (count: number, item: (index: number) => unknown) => Array.from({ length: count }, (_, i) => item(i));
    const fieldsOf = (count: number) =>
      Object.fromEntries(many(count, (i) => [`field${i}`, "x"]) as [string, string][]);
    const atEdge: [string, unknown, unknown][] = [
      [
        "entries",
        answer(many(CONNECTION_IMPORT_ENTRIES_MAX, () => entry())),
        answer(many(CONNECTION_IMPORT_ENTRIES_MAX + 1, () => entry())),
      ],
      [
        "refusals",
        answer(
          [],
          many(CONNECTION_IMPORT_REFUSALS_MAX, () => "Refused."),
        ),
        answer(
          [],
          many(CONNECTION_IMPORT_REFUSALS_MAX + 1, () => "Refused."),
        ),
      ],
      [
        "notices",
        answer([entry({ notices: many(CONNECTION_IMPORT_NOTICES_MAX, () => "Noted.") })]),
        answer([entry({ notices: many(CONNECTION_IMPORT_NOTICES_MAX + 1, () => "Noted.") })]),
      ],
      [
        "fields",
        answer([entry({ fields: fieldsOf(CONNECTION_IMPORT_FIELDS_MAX) })]),
        answer([entry({ fields: fieldsOf(CONNECTION_IMPORT_FIELDS_MAX + 1) })]),
      ],
      [
        "a name",
        answer([entry({ name: "n".repeat(CONNECTION_IMPORT_NAME_MAX_CHARACTERS) })]),
        answer([entry({ name: "n".repeat(CONNECTION_IMPORT_NAME_MAX_CHARACTERS + 1) })]),
      ],
      [
        "a field value",
        answer([entry({ fields: { host: "v".repeat(CONNECTION_IMPORT_VALUE_MAX_CHARACTERS) } })]),
        answer([entry({ fields: { host: "v".repeat(CONNECTION_IMPORT_VALUE_MAX_CHARACTERS + 1) } })]),
      ],
      [
        "an ssl value",
        answer([entry({ ssl: { caCert: "v".repeat(CONNECTION_IMPORT_VALUE_MAX_CHARACTERS) } })]),
        answer([entry({ ssl: { caCert: "v".repeat(CONNECTION_IMPORT_VALUE_MAX_CHARACTERS + 1) } })]),
      ],
      [
        "a notice",
        answer([entry({ notices: ["s".repeat(CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS)] })]),
        answer([entry({ notices: ["s".repeat(CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS + 1)] })]),
      ],
      [
        "a refusal",
        answer([], ["s".repeat(CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS)]),
        answer([], ["s".repeat(CONNECTION_IMPORT_SENTENCE_MAX_CHARACTERS + 1)]),
      ],
    ];
    for (const [name, edge, past] of atEdge) {
      expect({ name, edge: imported(edge), past: imported(past) }).toEqual({ name, edge: "read", past: "over-bound" });
    }
    // The answer as a whole is bounded: sixteen entries of a value at its own bound are the whole answer's bound in
    // values, and the name, the field keys and the notice of each are past it.
    const value = "v".repeat(CONNECTION_IMPORT_VALUE_MAX_CHARACTERS);
    const whole = many(CONNECTION_IMPORT_ANSWER_MAX_CHARACTERS / CONNECTION_IMPORT_VALUE_MAX_CHARACTERS, () => ({
      name: "n",
      fields: { host: value },
      notices: [],
    }));
    expect(imported(answer(whole))).toBe("over-bound");
    const fitting = [
      { name: "n", fields: { host: value.slice(whole.length * ("n".length + "host".length)) }, notices: [] },
      ...whole.slice(1),
    ];
    expect(imported(answer(fitting))).toBe("read");

    // An empty name or sentence is refused as empty; an empty field value is read, since a form holds empty fields.
    expect(imported(answer([entry({ name: "" })]))).toBe("empty");
    expect(imported(answer([entry({ notices: [""] })]))).toBe("empty");
    expect(imported(answer([], [""]))).toBe("empty");
    expect(imported(answer([entry({ fields: { host: "" }, ssl: { caCert: "" } })]))).toBe("read");

    // A name, a notice and a refusal are one line, with no control and no format character; a value may hold any.
    for (const [kind, character] of [
      ["control-character", "\n"],
      ["control-character", "\t"],
      ["control-character", "\u0000"],
      ["control-character", "\u001b"],
      ["control-character", "\u0085"],
      ["format-character", "\u202e"],
      ["format-character", "\u200b"],
      ["format-character", "\u2028"],
      ["format-character", "\u2029"],
    ] as const) {
      const text = `Read${character}here`;
      expect({
        kind,
        name: imported(answer([entry({ name: text })])),
        notice: imported(answer([entry({ notices: [text] })])),
        refusal: imported(answer([], [text])),
        value: imported(answer([entry({ fields: { host: text }, ssl: { caCert: text } })])),
      }).toEqual({ kind, name: kind, notice: kind, refusal: kind, value: "read" });
    }

    // No refusal carries a value of the answer: every check answers one of its fixed words.
    const refusals = new Set(
      [...wrongForms.map(([, form]) => form), ...atEdge.map(([, , past]) => past), answer([entry({ name: "" })])].map(
        imported,
      ),
    );
    expect([...refusals].sort()).toEqual(["empty", "over-bound", "wrong-form"]);
    for (const word of refusals) expect(word).not.toContain(marker);
  });

  test("a statistics builder's answer is copied into Studio's own map of frozen plain objects, held to the rows it was handed", () => {
    const rows = [{ t: "a" }, { t: "b" }, { t: "c" }];
    const answer = new Map([
      ["main.a", { estimatedRows: 10, columns: [{ column: "id", distinct: -1, nullFraction: 0 }], extra: "dropped" }],
      ["main.b", { estimatedRows: null, columns: [] }],
    ]);
    const check = checkFunctionAnswer(BUILD, answer, [rows]);

    expect(check.kind).toBe("read");
    if (check.kind !== "read") return;
    expect(check.answer).not.toBe(answer);
    expect([...check.answer]).toEqual([
      ["main.a", { estimatedRows: 10, columns: [{ column: "id", distinct: -1, nullFraction: 0 }] }],
      ["main.b", { estimatedRows: null, columns: [] }],
    ]);
    const first = check.answer.get("main.a");
    expect([Object.isFrozen(first), Object.isFrozen(first?.columns), Object.isFrozen(first?.columns[0])]).toEqual([
      true,
      true,
      true,
    ]);
    // The package's own objects are left as they were.
    expect(Object.isFrozen(answer.get("main.a"))).toBe(false);
  });

  test("a statistics builder's answer that is no Map, is past its bound or holds a member of another form is refused", () => {
    const rows = [{}, {}];
    const estimate = { estimatedRows: 1, columns: [] };
    class Estimates extends Map<string, unknown> {}
    let calls = 0;
    const accessor = Object.defineProperty({ columns: [] }, "estimatedRows", {
      enumerable: true,
      get() {
        calls += 1;
        return 1;
      },
    });
    const cases: [string, unknown, string][] = [
      ["a plain object", { "main.a": estimate }, "wrong-form"],
      ["a subclass of Map", new Estimates([["main.a", estimate]]), "wrong-form"],
      [
        "more tables than rows",
        new Map([
          ["a", estimate],
          ["b", estimate],
          ["c", estimate],
        ]),
        "over-bound",
      ],
      [
        "more column estimates than rows",
        new Map([
          ["a", { estimatedRows: 1, columns: [0, 1, 2].map(() => ({ column: "c", distinct: 1, nullFraction: 0 })) }],
        ]),
        "over-bound",
      ],
      ["a non-finite row estimate", new Map([["a", { estimatedRows: Number.NaN, columns: [] }]]), "wrong-form"],
      [
        "an infinite distinct count",
        new Map([
          ["a", { estimatedRows: 1, columns: [{ column: "c", distinct: Number.POSITIVE_INFINITY, nullFraction: 0 }] }],
        ]),
        "wrong-form",
      ],
      [
        "a table name past its bound",
        new Map([["t".repeat(ESTIMATE_NAME_MAX_CHARACTERS + 1), estimate]]),
        "wrong-form",
      ],
      ["a key that is no text", new Map([[1, estimate]]), "wrong-form"],
      ["a value that is no record", new Map([["a", [1, []]]]), "wrong-form"],
      ["columns that are no list", new Map([["a", { estimatedRows: 1, columns: {} }]]), "wrong-form"],
      ["a row estimate behind a getter", new Map([["a", accessor]]), "wrong-form"],
      ["a promise", Promise.resolve(new Map()), "thenable"],
    ];
    for (const [name, answer, refusal] of cases) {
      expect({ name, verdict: verdict(BUILD, answer, [rows]) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
    expect(Object.keys(FUNCTION_ANSWER_FORMS)).toHaveLength(42);
  });

  test("a capture builder's answer is held to its form: tables by name, each with columns, indexes and foreign keys, within the bounds", () => {
    const column = {
      name: "id",
      type: "integer",
      baseType: "integer",
      declaredType: "INTEGER",
      nullable: false,
      isPrimary: true,
      defaultValue: "1",
      defaultExpression: undefined,
      provenance: "sampled",
      projectable: true,
      extra: "dropped",
    };
    const orders = {
      name: "main.orders",
      kind: "table",
      columns: [
        column,
        { name: "note", type: "t".repeat(CAPTURE_TEXT_MAX_CHARACTERS), nullable: true, isPrimary: false },
      ],
      indexes: [{ name: "orders_pk", columns: ["id", "lower(note)"], unique: true, extra: 1 }],
      foreignKeys: [{ columnName: "id", referencedTable: "main.items", referencedColumn: "order_id" }],
      extra: "dropped",
    };
    const answer = new Map<string, unknown>([
      ["main.orders", orders],
      ["main.items", { ...capturedTable("main.items"), kind: undefined }],
    ]);
    const check = checkFunctionAnswer(CAPTURE, answer, [captureRows(), () => undefined]);

    expect(check.kind).toBe("read");
    if (check.kind !== "read") return;
    expect(check.answer).not.toBe(answer);
    expect([...check.answer]).toEqual([
      [
        "main.orders",
        {
          name: "main.orders",
          kind: "table",
          columns: [
            {
              name: "id",
              type: "integer",
              baseType: "integer",
              declaredType: "INTEGER",
              nullable: false,
              isPrimary: true,
              defaultValue: "1",
              provenance: "sampled",
              projectable: true,
            },
            { name: "note", type: "t".repeat(CAPTURE_TEXT_MAX_CHARACTERS), nullable: true, isPrimary: false },
          ],
          indexes: [{ name: "orders_pk", columns: ["id", "lower(note)"], unique: true }],
          foreignKeys: [{ columnName: "id", referencedTable: "main.items", referencedColumn: "order_id" }],
        },
      ],
      ["main.items", { name: "main.items", columns: [], indexes: [], foreignKeys: [] }],
    ]);
    const read = check.answer.get("main.orders");
    // A member present as undefined is read as absent, so the copy carries no such member.
    expect(Object.hasOwn(check.answer.get("main.items") ?? {}, "kind")).toBe(false);
    expect(Object.hasOwn(read?.columns[0] ?? {}, "defaultExpression")).toBe(false);
    expect(
      [
        read,
        read?.columns,
        read?.columns[0],
        read?.indexes,
        read?.indexes[0],
        read?.indexes[0]?.columns,
        read?.foreignKeys,
        read?.foreignKeys[0],
      ].map((value) => Object.isFrozen(value)),
    ).toEqual([true, true, true, true, true, true, true, true]);
    // The package's own objects are left as they were.
    expect(Object.isFrozen(orders)).toBe(false);
    // A statistics read's estimates are keyed by the names a capture's tables carry, so the two name bounds are one.
    expect(CAPTURE_NAME_MAX_CHARACTERS).toBe(ESTIMATE_NAME_MAX_CHARACTERS);
  });

  test("a capture builder's answer that is no Map, is past a bound, holds a getter or holds a member of another form is refused, and its getter is never called", () => {
    let calls = 0;
    const getter = <T>(value: T) => ({
      enumerable: true,
      get() {
        calls += 1;
        return value;
      },
    });
    const column = { name: "id", type: "integer", nullable: false, isPrimary: false };
    const withColumns = (columns: unknown): Map<string, unknown> =>
      new Map([["a", { ...capturedTable("a"), columns }]]);
    const withIndexes = (indexes: unknown): Map<string, unknown> =>
      new Map([["a", { ...capturedTable("a"), indexes }]]);
    class Tables extends Map<string, unknown> {}
    const ownSize = new Map([["a", capturedTable("a")]]);
    Object.defineProperty(ownSize, "size", { value: 0 });
    const holed: unknown[] = [];
    holed.length = 1;
    const overColumns: unknown[] = [];
    overColumns.length = ANSWER_LIST_MAX.columns + 1;
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve(new Map()), "thenable"],
      ["a plain object", { a: capturedTable("a") }, "wrong-form"],
      ["a subclass of Map", new Tables([["a", capturedTable("a")]]), "wrong-form"],
      ["a Map with an own size", ownSize, "wrong-form"],
      [
        "more tables than rows handed",
        new Map(["a", "b", "c", "d"].map((name) => [name, capturedTable(name)])),
        "over-bound",
      ],
      ["a key that is no text", new Map([[1, capturedTable("1")]]), "wrong-form"],
      [
        "a key past the name bound",
        new Map([
          ["t".repeat(CAPTURE_NAME_MAX_CHARACTERS + 1), capturedTable("t".repeat(CAPTURE_NAME_MAX_CHARACTERS + 1))],
        ]),
        "over-bound",
      ],
      ["a table that is no plain record", new Map([["a", ["a", [], [], []]]]), "wrong-form"],
      ["a name that differs from its key", new Map([["a", capturedTable("b")]]), "wrong-form"],
      ["a kind that is no text", new Map([["a", { ...capturedTable("a"), kind: 1 }]]), "wrong-form"],
      [
        "a getter at name",
        new Map([["a", Object.defineProperty({ columns: [], indexes: [], foreignKeys: [] }, "name", getter("a"))]]),
        "wrong-form",
      ],
      [
        "a getter at columns",
        new Map([["a", Object.defineProperty({ name: "a", indexes: [], foreignKeys: [] }, "columns", getter([]))]]),
        "wrong-form",
      ],
      [
        "a getter inside a column",
        withColumns([Object.defineProperty({ ...column }, "type", getter("integer"))]),
        "wrong-form",
      ],
      ["a column missing nullable", withColumns([{ name: "id", type: "integer", isPrimary: false }]), "wrong-form"],
      [
        "a column type past the text bound",
        withColumns([{ ...column, type: "t".repeat(CAPTURE_TEXT_MAX_CHARACTERS + 1) }]),
        "over-bound",
      ],
      [
        "a column name past the name bound",
        withColumns([{ ...column, name: "c".repeat(CAPTURE_NAME_MAX_CHARACTERS + 1) }]),
        "over-bound",
      ],
      ["a provenance of another word", withColumns([{ ...column, provenance: "guessed" }]), "wrong-form"],
      ["columns that are no list", withColumns({}), "wrong-form"],
      ["a list with a hole", withColumns(holed), "wrong-form"],
      ["a list past its bound", withColumns(overColumns), "over-bound"],
      ["an index column that is no text", withIndexes([{ name: "i", columns: [1], unique: false }]), "wrong-form"],
      ["an index whose unique is no boolean", withIndexes([{ name: "i", columns: [], unique: "yes" }]), "wrong-form"],
      [
        "a foreign key missing its referenced column",
        new Map([["a", { ...capturedTable("a"), foreignKeys: [{ columnName: "id", referencedTable: "b" }] }]]),
        "wrong-form",
      ],
    ];
    for (const [name, answer, refusal] of cases) {
      expect({ name, verdict: verdict(CAPTURE, answer, [captureRows(), () => undefined]) }).toEqual({
        name,
        verdict: refusal,
      });
    }
    expect(calls).toBe(0);
  });

  test("a row mapper's answer is read as fields and rows, frozen", () => {
    const handed = [{ TABLE_NAME: "orders" }, { TABLE_NAME: "lines" }];
    const answer = {
      fields: ["table_name", "position", "nullable", "comment"],
      rows: [
        { table_name: "orders", position: 1, nullable: true, comment: null },
        { table_name: "lines", position: 2.5 },
      ],
      extra: "dropped",
    };
    const check = checkFunctionAnswer(MAP_ROWS, answer, ["columns", handed]);

    expect(check.kind).toBe("read");
    if (check.kind !== "read") return;
    expect(check.answer).not.toBe(answer);
    expect(check.answer).toEqual({
      fields: ["table_name", "position", "nullable", "comment"],
      rows: [
        { table_name: "orders", position: 1, nullable: true, comment: null },
        { table_name: "lines", position: 2.5 },
      ],
    });
    expect([
      Object.isFrozen(check.answer),
      Object.isFrozen(check.answer.fields),
      Object.isFrozen(check.answer.rows),
      Object.isFrozen(check.answer.rows[0]),
    ]).toEqual([true, true, true, true]);
    expect(check.answer.rows[0]).not.toBe(answer.rows[0]);
    // The package's own objects are left as they were.
    expect(Object.isFrozen(answer.rows[0])).toBe(false);
    expect(FUNCTION_ANSWER_FORMS[MAP_ROWS]).toBe("catalog-rows");
  });

  test("a row mapper answering more rows than it was handed, a cell that is no scalar or a key outside its fields is refused", () => {
    const handed = [{ TABLE_NAME: "orders" }];
    let calls = 0;
    const getter = Object.defineProperty({}, "a", {
      enumerable: true,
      get() {
        calls += 1;
        return "x";
      },
    });
    const overFields: unknown[] = [];
    overFields.length = ANSWER_LIST_MAX.columns + 1;
    const rows = (...list: unknown[]) => ({ fields: ["a"], rows: list });
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve({ fields: [], rows: [] }), "thenable"],
      ["a list", [["a"], []], "wrong-form"],
      ["more rows than handed", rows({ a: "x" }, { a: "y" }), "over-bound"],
      ["fields past their bound", { fields: overFields, rows: [] }, "over-bound"],
      ["fields that are no list", { fields: "a", rows: [] }, "wrong-form"],
      ["a field that is no text", { fields: [1], rows: [] }, "wrong-form"],
      ["an empty field", { fields: [""], rows: [] }, "wrong-form"],
      ["a field named twice", { fields: ["a", "a"], rows: [] }, "wrong-form"],
      ["rows that are no list", { fields: ["a"], rows: {} }, "wrong-form"],
      ["a row that is no plain record", rows(["x"]), "wrong-form"],
      ["a key outside its fields", rows({ b: "x" }), "wrong-form"],
      ["a cell that is a record", rows({ a: { nested: true } }), "wrong-form"],
      ["a cell that is a bigint", rows({ a: BigInt(1) }), "wrong-form"],
      ["a cell that is no finite number", rows({ a: Number.NaN }), "wrong-form"],
      ["a cell that is undefined", rows({ a: undefined }), "wrong-form"],
      ["a cell behind a getter", rows(getter), "wrong-form"],
    ];
    for (const [name, answer, refusal] of cases) {
      expect({ name, verdict: verdict(MAP_ROWS, answer, ["columns", handed]) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
  });
});

describe("dialectRequestArguments", () => {
  test("a dialect request function receives the object's columns, deep-frozen", () => {
    const path = ["db", "items"];
    const rows: ColumnSchema[] = [
      {
        name: "embedding",
        type: "Vector(3, cosine, hnsw)",
        baseType: "vector",
        declaredType: "vector",
        nullable: true,
        isPrimary: false,
        defaultValue: "none",
        defaultExpression: "none()",
        provenance: "sampled",
        projectable: false,
      },
      { name: "title", type: "text", nullable: false, isPrimary: true },
    ];
    const handed = dialectRequestArguments(path, rows, { namesKey: false, readOnly: false });
    expect(handed).toEqual([
      path,
      [
        { name: "embedding", type: "Vector(3, cosine, hnsw)" },
        { name: "title", type: "text" },
      ],
      { namesKey: false, readOnly: false },
    ]);
    const [handedPath, columns] = handed;
    expect(handedPath).not.toBe(path);
    expect(columns).not.toBe(rows);
    expect(columns.map((column) => Object.keys(column))).toEqual([
      ["name", "type"],
      ["name", "type"],
    ]);
    expect(columns.every((column, index) => column !== rows[index])).toBe(true);
    expect([handed, handedPath, columns, ...columns].every((value) => Object.isFrozen(value))).toBe(true);

    // A planted function reads what it was handed; a write into any level throws in strict mode.
    const seen: { path?: readonly string[]; columns?: readonly unknown[] } = {};
    const select: DialectRequestFunction = (objectPath, objectColumns) => {
      seen.path = objectPath;
      seen.columns = objectColumns;
      return [objectPath.at(-1), ...objectColumns.map(({ name, type }) => `${name} ${type}`)].join("\n");
    };
    expect(select(...handed)).toBe("items\nembedding Vector(3, cosine, hnsw)\ntitle text");
    expect(() => (seen.path as string[]).push("x")).toThrow(TypeError);
    expect(() => (seen.columns as unknown[]).push({})).toThrow(TypeError);
    expect(() => {
      (columns[0] as { name: string }).name = "other";
    }).toThrow(TypeError);

    // The caller's rows are untouched, and an empty list is handed as a frozen empty list.
    expect(Object.keys(rows[0])).toHaveLength(10);
    const none = dialectRequestArguments(path, [], { namesKey: false, readOnly: false });
    expect(none).toEqual([path, [], { namesKey: false, readOnly: false }]);
    expect(Object.isFrozen(none[1])).toBe(true);
  });

  test("the scope is built from namesKey, readRanges and readOnly alone, whatever else the caller's record holds", () => {
    const path = ["0", "cache:*"];
    const seen: DialectRequestScope[] = [];
    // A key named like the group the tree draws reads the key where the path names one, and scans the group otherwise.
    const table: DialectRequestFunction = (objectPath, _columns, scope) => {
      seen.push(scope);
      return scope.namesKey ? `GET ${objectPath.at(-1)}` : `SCAN 0 MATCH ${objectPath.at(-1)}`;
    };
    // A member the SDK does not name never reaches the function.
    const caller = { namesKey: true, readOnly: true, kind: "table" } as DialectRequestScope;
    const key = dialectRequestArguments(path, [], caller);
    const group = dialectRequestArguments(path, [], { namesKey: false, readRanges: [], readOnly: false });
    expect([table(...key), table(...group)]).toEqual(["GET cache:*", "SCAN 0 MATCH cache:*"]);
    expect(seen).toEqual([
      { namesKey: true, readOnly: true },
      { namesKey: false, readRanges: [], readOnly: false },
    ]);
    expect(seen.map((scope) => Object.keys(scope))).toEqual([
      ["namesKey", "readOnly"],
      ["namesKey", "readRanges", "readOnly"],
    ]);
    expect(seen[0]).not.toBe(caller);
    expect(seen.every((scope) => Object.isFrozen(scope))).toBe(true);
    expect(() => {
      (seen[0] as { namesKey: boolean }).namesKey = false;
    }).toThrow(TypeError);

    // A function written with two parameters is still a request function, and reads what it always read.
    const twoParameters: DialectRequestFunction = (objectPath) => `walk ${objectPath.join("/")}`;
    expect(twoParameters(...key)).toBe("walk 0/cache:*");
  });

  test("a request function is told how many documents a column profile samples, and nothing where no profile asks", () => {
    const sampled = dialectRequestArguments(["0"], [], { namesKey: false, readOnly: false, sampleSize: 1000 });
    expect(sampled[2]).toEqual({ namesKey: false, readOnly: false, sampleSize: 1000 });
    expect(Object.isFrozen(sampled[2])).toBe(true);
    expect(Object.keys(dialectRequestArguments(["0"], [])[2])).toEqual(["namesKey", "readOnly"]);
  });

  test("a request function is handed the readable pieces the caller states, each a frozen record of its arm's members alone, and none where it states none", () => {
    const path = ["0", "app/"];
    const seen: DialectRequestScope[] = [];
    // A planted function reads the first readable piece, the whole object where every piece is readable, and nothing
    // where no piece is.
    const table: DialectRequestFunction = (objectPath, _columns, scope) => {
      seen.push(scope);
      if (scope.readRanges === undefined) return `READ ${objectPath.at(-1)}`;
      const [first] = scope.readRanges;
      if (first === undefined) return null;
      return "key" in first ? `GET ${first.key}` : "prefix" in first ? `SCAN ${first.prefix}` : `RANGE ${first.start}`;
    };
    const prefix = `app/${randomUUID()}/`;
    const start = `app/${randomUUID()}`;
    const end = `app/${randomUUID()}`;
    // The caller's pieces carry a member no arm names; it never reaches the function.
    const stated = [
      { prefix, note: "kept back" },
      { start, end, key: undefined },
    ] as unknown as ObjectReadRange[];
    const pieces = dialectRequestArguments(path, [], { namesKey: false, readRanges: stated, readOnly: false });
    const empty = dialectRequestArguments(path, [], { namesKey: false, readRanges: [], readOnly: false });
    const whole = dialectRequestArguments(path, [], { namesKey: false, readOnly: false });
    expect([table(...pieces), table(...empty), table(...whole)]).toEqual([`SCAN ${prefix}`, null, "READ app/"]);

    const [handed, none, absent] = seen;
    expect(handed.readRanges).toEqual([{ prefix }, { start, end }]);
    expect(handed.readRanges?.map((piece) => Object.keys(piece))).toEqual([["prefix"], ["start", "end"]]);
    expect(handed.readRanges).not.toBe(stated);
    expect([handed, handed.readRanges, ...(handed.readRanges ?? [])].every((value) => Object.isFrozen(value))).toBe(
      true,
    );
    expect(none.readRanges).toEqual([]);
    expect(Object.isFrozen(none.readRanges)).toBe(true);
    expect(Object.hasOwn(absent, "readRanges")).toBe(false);
    // The caller's own list and pieces are untouched.
    expect(Object.keys(stated[0])).toEqual(["prefix", "note"]);
  });

  test("a piece that is no key, prefix or range is refused before any function is called", () => {
    let calls = 0;
    const table: DialectRequestFunction = () => {
      calls += 1;
      return null;
    };
    const text = randomUUID();
    for (const piece of [{}, { key: 1 }, { prefix: null }, { start: text }, { end: text }, { start: text, end: 2 }]) {
      expect(() =>
        table(
          ...dialectRequestArguments(["0", text], [], {
            namesKey: false,
            readRanges: [piece as unknown as ObjectReadRange],
            readOnly: false,
          }),
        ),
      ).toThrow(TypeError);
    }
    expect(calls).toBe(0);
  });

  test("a caller that leaves the scope out is handed a tree click's scope on a connection that is not read-only", () => {
    const [, , scope] = dialectRequestArguments(["0", "items"], []);
    expect(scope).toEqual({ namesKey: false, readOnly: false });
    expect(Object.keys(scope)).toEqual(["namesKey", "readOnly"]);
    expect(Object.isFrozen(scope)).toBe(true);
  });
});

describe("a catalog read's retry", () => {
  test("a retry's match answers a boolean and its rewrite a composed statement, held as a catalog composer's answer is", () => {
    expect([FUNCTION_ANSWER_FORMS[RETRY_MATCHES], FUNCTION_ANSWER_FORMS[RETRY_REWRITE]]).toEqual([
      "match",
      "statement",
    ]);
    expect([verdict(RETRY_MATCHES, true), verdict(RETRY_MATCHES, false)]).toEqual(["read", "read"]);
    const matchCases: [string, unknown, string][] = [
      ["a text", "true", "wrong-form"],
      ["a number", 1, "wrong-form"],
      ["null", null, "wrong-form"],
      ["a boxed boolean", Object(true), "wrong-form"],
      ["a promise", Promise.resolve(true), "thenable"],
    ];
    for (const [name, answer, refusal] of matchCases) {
      expect({ name, verdict: verdict(RETRY_MATCHES, answer) }).toEqual({ name, verdict: refusal });
    }
    const rewritten = "SELECT name FROM acme_columns";
    const check = checkFunctionAnswer(RETRY_REWRITE, rewritten, [rewritten]);
    expect(check).toEqual({ kind: "read", answer: rewritten });
    const rewriteCases: [string, unknown, string][] = [
      ["an empty text", "", "empty"],
      ["a text past the composed statement bound", "x".repeat(COMPOSED_STATEMENT_MAX_BYTES + 1), "over-bound"],
      ["null", null, "wrong-form"],
      ["a promise", Promise.resolve(rewritten), "thenable"],
    ];
    for (const [name, answer, refusal] of rewriteCases) {
      expect({ name, verdict: verdict(RETRY_REWRITE, answer) }).toEqual({ name, verdict: refusal });
    }
  });
});

describe("dialectRowActionArguments", () => {
  test("a dialect's row action function is handed a frozen copy of the path, the action's id and a scope of the kind and the read-only mode alone", () => {
    const path = ["shelf", "widget-1"];
    const caller = { kind: "widgets", readOnly: true, namesKey: true, columns: ["x"] };
    const handed = dialectRowActionArguments(path, "inspect", caller);
    expect(handed).toEqual([["shelf", "widget-1"], "inspect", { kind: "widgets", readOnly: true }]);
    const [handedPath, actionId, scope] = handed;
    expect(Object.isFrozen(handed)).toBe(true);
    expect(Object.isFrozen(handedPath)).toBe(true);
    expect(Object.isFrozen(scope)).toBe(true);
    expect(Object.keys(scope)).toEqual(["kind", "readOnly"]);
    expect(actionId).toBe("inspect");
    // A copy: the caller's own path and record are neither handed nor changed.
    expect(handedPath).not.toBe(path);
    expect(scope).not.toBe(caller);
    path.push("moved");
    expect(handedPath).toEqual(["shelf", "widget-1"]);
    // The form a package types its row action function with reads the three arguments as handed.
    const write: DialectRowActionFunction = (objectPath, id, { kind, readOnly }) =>
      `${id} ${objectPath.at(-1)} ${kind} ${readOnly}`;
    expect(write(...handed)).toBe("inspect widget-1 widgets true");
  });
});

describe("testDataRequestArguments", () => {
  test("Generate Test Data's function is handed a frozen copy of the path, the columns, a scope of the rows, the unique columns and the read-only mode alone, and Studio's value writer as it is", () => {
    const path = ["shop", "users"];
    const columns = [{ name: "email", type: "string", nullable: true }];
    const unique = ["email"];
    const caller = { rows: 3, unique, readOnly: true, namesKey: true };
    const value = (column: string, name: string, type: string, row: number) => `${column}|${name}|${type}|${row}`;
    const handed = testDataRequestArguments(path, columns, caller, value);
    expect(handed).toEqual([
      ["shop", "users"],
      [{ name: "email", type: "string" }],
      { rows: 3, unique: ["email"], readOnly: true },
      value,
    ]);
    const [handedPath, handedColumns, scope, writer] = handed;
    for (const frozen of [handed, handedPath, handedColumns, handedColumns[0], scope, scope.unique]) {
      expect(Object.isFrozen(frozen)).toBe(true);
    }
    expect(Object.keys(scope)).toEqual(["rows", "unique", "readOnly"]);
    expect(writer).toBe(value);
    // A copy: the caller's own lists are neither handed nor changed.
    path.push("moved");
    unique.push("name");
    expect(handedPath).toEqual(["shop", "users"]);
    expect(scope.unique).toEqual(["email"]);
    // The form a package types its function with reads the four arguments as handed.
    const write: TestDataRequestFunction = (objectPath, cols, { rows }, valueOf) =>
      Array.from({ length: rows }, (_, row) => valueOf(cols[0]?.name ?? "", "leaf", "string", row)).join(",") +
      ` ${objectPath.at(-1)}`;
    expect(write(...handed)).toBe("email|leaf|string|0,email|leaf|string|1,email|leaf|string|2 users");
    // The answer is a request, held to the request form whatever the four arguments.
    expect(FUNCTION_ANSWER_FORMS["/editor/dialect/requestFunctions/insert"]).toBe("request");
    expect(checkFunctionAnswer("/editor/dialect/requestFunctions/insert", "{}", handed)).toEqual({
      kind: "read",
      answer: "{}",
    });
  });

  test("the row count is an integer from 1 to the dialog's largest offer, refused otherwise before anything is handed", () => {
    expect(TEST_DATA_ROWS_MAX).toBe(100);
    const value = () => "x";
    for (const rows of [0, TEST_DATA_ROWS_MAX + 1, 2.5, Number.NaN]) {
      expect(() => testDataRequestArguments(["c"], [], { rows, unique: [], readOnly: false }, value)).toThrow(
        `A Generate Test Data request is handed 1 to ${TEST_DATA_ROWS_MAX} rows, a whole number.`,
      );
    }
    expect(
      testDataRequestArguments(["c"], [], { rows: TEST_DATA_ROWS_MAX, unique: [], readOnly: false }, value)[2].rows,
    ).toBe(TEST_DATA_ROWS_MAX);
  });
});

describe("a discovered connection answer", () => {
  const connection = (fields: Record<string, unknown>): Record<string, unknown> => ({ kind: "connection", fields });
  const container: DiscoveredContainer = Object.freeze({
    variant: "Acme",
    matchedBy: "image",
    env: Object.freeze({ ACME_PASSWORD: randomUUID() }),
    commandPasswordVariable: null,
  });
  const discovered = (answer: unknown) => verdict(DISCOVERED_CONNECTION, answer, [container]);

  test("a discovery function answers the connection fields, a missing key, or that the container is none of its engine's, each read as Studio's frozen copy", () => {
    expect(FUNCTION_ANSWER_FORMS[DISCOVERED_CONNECTION]).toBe("discovered-connection");
    expect([DISCOVERED_FIELDS_MAX, DISCOVERED_VALUE_MAX_CHARACTERS]).toEqual([8, 1_024]);
    const marker = randomUUID();
    const answers: DiscoveredConnection[] = [
      { kind: "connection", fields: { user: "acme", password: marker, database: "acme" } },
      { kind: "connection", fields: { database: "0" } },
      { kind: "missing", key: "ACME_PASSWORD" },
      { kind: "missing", key: "DFLY_requirepass" },
      { kind: "not-matched" },
    ];
    for (const answer of answers) {
      const checked = checkFunctionAnswer(DISCOVERED_CONNECTION, answer, [container]);
      expect(checked).toEqual({ kind: "read", answer });
      if (checked.kind !== "read") throw new Error("the discovered connection was refused");
      expect(checked.answer).not.toBe(answer);
      expect(Object.isFrozen(checked.answer)).toBe(true);
      if (checked.answer.kind === "connection") {
        expect(checked.answer.fields).not.toBe((answer as { fields: unknown }).fields);
        expect(Object.isFrozen(checked.answer.fields)).toBe(true);
      }
    }
    expect(discovered(Promise.resolve({ kind: "not-matched" }))).toBe("thenable");
    // The form a package types its function with reads the container as handed.
    const read: DiscoveredConnectionFunction = ({ env, matchedBy }) =>
      env.ACME_PASSWORD === undefined
        ? { kind: "missing", key: "ACME_PASSWORD" }
        : { kind: "connection", fields: { password: env.ACME_PASSWORD, user: matchedBy } };
    expect(discovered(read(container))).toBe("read");
  });

  test("a reserved or unnamed field, a value past its bound, a getter or an extra member is refused, and no refusal carries a value", () => {
    let getterCalls = 0;
    const withGetter = Object.defineProperty({ fields: { user: "acme" } }, "kind", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "connection";
      },
    });
    const getterField = Object.defineProperty({}, "password", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "x";
      },
    });
    const marker = randomUUID();
    for (const [name, answer] of [
      ["null", null],
      ["a text", "not-matched"],
      ["no kind", { fields: { user: "acme" } }],
      ["an unknown kind", { kind: "skipped" }],
      ["not-matched with an extra member", { kind: "not-matched", reason: marker }],
      ["missing with an extra member", { kind: "missing", key: "ACME_PASSWORD", value: marker }],
      ["a missing key off the env key form", { kind: "missing", key: "acme-password" }],
      ["a missing key that is no text", { kind: "missing", key: 5 }],
      ["a connection with an extra member", { ...connection({ user: "acme" }), label: "x" }],
      ["fields that are a list", connection(["user"] as never)],
      ["no field", connection({})],
      ["the host, which discovery fills", connection({ host: marker })],
      ["the port, which the manifest states", connection({ port: "5432" })],
      ["a connection string", connection({ connectionString: marker })],
      ["a field name off the name form", connection({ "read-roots": marker })],
      ["a value that is no text", connection({ user: 5432 })],
      ["a field behind a getter", { kind: "connection", fields: getterField }],
      ["a getter kind", withGetter],
    ] as const) {
      expect({ name, verdict: discovered(answer) }).toEqual({ name, verdict: "wrong-form" });
    }
    expect(getterCalls).toBe(0);
    expect(discovered(connection({ password: "" }))).toBe("empty");
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`field${index}`, "x"]));
    expect(discovered(connection(many))).toBe("over-bound");
    expect(discovered(connection({ password: "x".repeat(1_025) }))).toBe("over-bound");
    expect(discovered(connection({ password: "x".repeat(1_024) }))).toBe("read");
    const refused = checkFunctionAnswer(DISCOVERED_CONNECTION, connection({ host: marker }), [container]);
    expect(JSON.stringify(refused)).not.toContain(marker);
  });
});

describe("a resource discovery's connection answer", () => {
  const appUser = "app";
  const connection = (
    fields: Record<string, unknown>,
    more: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    kind: "connection",
    fields,
    ...more,
  });
  const resource: DiscoveredResource = Object.freeze({
    kind: "widget",
    namespace: "team-a",
    name: "orders",
    user: "app",
    values: Object.freeze({ db: "main", roles: Object.freeze(["main", "reports"]), tls: true }),
    supplied: false,
    secret: Object.freeze({ username: appUser, password: randomUUID() }),
    service: "orders-svc.team-a.svc",
    clusterDomain: "cluster.local",
  });
  const resourced = (answer: unknown) => verdict(RESOURCE_CONNECTION, answer, [resource]);

  test("the resource discovery's slot answers a connection, a missing key or a declared refusal, and refuses any other form", () => {
    expect(FUNCTION_ANSWER_FORMS[RESOURCE_CONNECTION]).toBe("resource-connection");
    const marker = randomUUID();
    const answers: ResourceConnection[] = [
      { kind: "connection", fields: { user: appUser, password: marker, database: "main" } },
      { kind: "connection", fields: { user: "app" }, port: 1 },
      { kind: "connection", fields: { user: "app" }, port: 65_535, member: "orders-0" },
      { kind: "connection", fields: { user: "app" }, member: "a" },
      // A pod name is an object name; whether the host built on it is a DNS name is Studio's to read, by its own rule.
      { kind: "connection", fields: { user: "app" }, member: "orders-0.orders" },
      { kind: "connection", fields: { user: "app" }, member: "m".repeat(253) },
      { kind: "missing", key: "password" },
      { kind: "missing", key: "tls.crt" },
      { kind: "refused", id: "no-host" },
    ];
    for (const answer of answers) {
      const checked = checkFunctionAnswer(RESOURCE_CONNECTION, answer, [resource]);
      expect(checked).toEqual({ kind: "read", answer });
      if (checked.kind !== "read") throw new Error("the resource connection was refused");
      expect(checked.answer).not.toBe(answer);
      expect(Object.isFrozen(checked.answer)).toBe(true);
      if (checked.answer.kind === "connection") {
        expect(checked.answer.fields).not.toBe((answer as { fields: unknown }).fields);
        expect(Object.isFrozen(checked.answer.fields)).toBe(true);
      }
    }
    expect(resourced(Promise.resolve({ kind: "missing", key: "password" }))).toBe("thenable");
    // The form a package types its function with reads the resource as handed.
    const read: ResourceConnectionFunction = ({ secret, values, user }) =>
      secret.password === undefined
        ? { kind: "missing", key: "password" }
        : user === null
          ? { kind: "refused", id: "user" }
          : { kind: "connection", fields: { user, password: secret.password, database: String(values.db) } };
    expect(resourced(read(resource))).toBe("read");

    let getterCalls = 0;
    const getter = (record: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> =>
      Object.defineProperty(record, key, {
        enumerable: true,
        get() {
          getterCalls += 1;
          return value;
        },
      });
    for (const [name, answer] of [
      ["null", null],
      ["a text", "connection"],
      ["no kind", { fields: { user: "app" } }],
      ["a container discovery's kind", { kind: "not-matched" }],
      ["missing with an extra member", { kind: "missing", key: "password", value: marker }],
      ["a missing key off the Secret key form", { kind: "missing", key: "pass/word" }],
      ["an empty missing key", { kind: "missing", key: "" }],
      ["a missing key past 253 characters", { kind: "missing", key: "k".repeat(254) }],
      ["a missing key that is no text", { kind: "missing", key: 5 }],
      ["refused with an extra member", { kind: "refused", id: "host", sentence: marker }],
      ["a refusal id off the id form", { kind: "refused", id: "No-Host" }],
      ["a refusal id past 32 characters", { kind: "refused", id: "h".repeat(33) }],
      ["a refusal id that is no text", { kind: "refused", id: 1 }],
      ["a connection with an extra member", connection({ user: "app" }, { label: "x" })],
      ["fields that are a list", connection(["user"] as never)],
      ["no field", connection({})],
      ["the host, which Studio writes from the Service", connection({ host: marker })],
      ["the port as a field", connection({ port: "5432" })],
      ["a connection string", connection({ connectionString: marker })],
      ["a field name off the name form", connection({ "read-roots": marker })],
      ["a value that is no text", connection({ user: 1 })],
      ["a port of 0", connection({ user: "app" }, { port: 0 })],
      ["a port past 65535", connection({ user: "app" }, { port: 65_536 })],
      ["a port that is no integer", connection({ user: "app" }, { port: 1.5 })],
      ["a port written as text", connection({ user: "app" }, { port: "5432" })],
      ["a port stated as null", connection({ user: "app" }, { port: null })],
      ["a port stated as undefined", connection({ user: "app" }, { port: undefined })],
      ["a member with an upper-case letter", connection({ user: "app" }, { member: "Orders-0" })],
      ["a member that starts with a hyphen", connection({ user: "app" }, { member: "-orders" })],
      ["a member past 253 characters", connection({ user: "app" }, { member: "m".repeat(254) })],
      ["an empty member", connection({ user: "app" }, { member: "" })],
      ["a member with an empty label", connection({ user: "app" }, { member: "orders-0..orders" })],
      ["a member that ends with a dot", connection({ user: "app" }, { member: "orders-0." })],
      ["a member that is no text", connection({ user: "app" }, { member: 0 })],
      ["a port behind a getter", getter(connection({ user: "app" }), "port", 1)],
      ["a member behind a getter", getter(connection({ user: "app" }), "member", "orders-0")],
      ["a field behind a getter", connection(getter({}, "password", marker))],
      ["a kind behind a getter", getter({ fields: { user: "app" } }, "kind", "connection")],
    ] as const) {
      expect({ name, verdict: resourced(answer) }).toEqual({ name, verdict: "wrong-form" });
    }
    expect(getterCalls).toBe(0);
    expect(resourced(connection({ password: "" }))).toBe("empty");
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`field${index}`, "x"]));
    expect(resourced(connection(many))).toBe("over-bound");
    expect(resourced(connection({ password: "x".repeat(1_025) }))).toBe("over-bound");
    expect(resourced(connection({ password: "x".repeat(1_024) }))).toBe("read");
    const refused = checkFunctionAnswer(RESOURCE_CONNECTION, connection({ host: marker }), [resource]);
    expect(JSON.stringify(refused)).not.toContain(marker);
  });
});

describe("an inventory check's answer", () => {
  const inventory: InventoryCheckInventory = Object.freeze({
    complete: true,
    objects: Object.freeze([
      Object.freeze({
        name: "orders",
        path: Object.freeze(["orders"]),
        kind: "collection",
        columns: Object.freeze([]),
      }),
    ]),
  });
  const checked = (answer: unknown) => verdict(INVENTORY_CHECK, answer, ["{}", inventory]);

  test("an inventory check's answer is held to its form and bounds, and Studio reads its own frozen copy", () => {
    expect(FUNCTION_ANSWER_FORMS[INVENTORY_CHECK]).toBe("inventory-check");
    expect([
      INVENTORY_CHECK_NAMES_MAX,
      INVENTORY_CHECK_NAME_MAX_CHARACTERS,
      INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS,
    ]).toEqual([256, 512, 4_096]);
    const answers: InventoryCheckAnswer[] = [
      { kind: "unread" },
      { kind: "checked", notListed: [], problem: null },
      {
        kind: "checked",
        notListed: ["orderz", "Orders"],
        problem: 'No collection "orderz" is listed. Nothing was sent.',
      },
      { kind: "checked", notListed: [], problem: "The comparison reads a text field as a number." },
    ];
    for (const answer of answers) {
      const read = checkFunctionAnswer(INVENTORY_CHECK, answer, ["{}", inventory]);
      expect(read).toEqual({ kind: "read", answer });
      if (read.kind !== "read") throw new Error("the inventory check was refused");
      expect(read.answer).not.toBe(answer);
      expect(Object.isFrozen(read.answer)).toBe(true);
      if (read.answer.kind === "checked") {
        expect(read.answer.notListed).not.toBe((answer as { notListed: unknown }).notListed);
        expect(Object.isFrozen(read.answer.notListed)).toBe(true);
      }
    }
    const most = Array.from({ length: INVENTORY_CHECK_NAMES_MAX }, (_, index) => `c${index}`);
    expect(checked({ kind: "checked", notListed: most, problem: null })).toBe("read");
    const longest = "n".repeat(INVENTORY_CHECK_NAME_MAX_CHARACTERS);
    expect(checked({ kind: "checked", notListed: [longest], problem: null })).toBe("read");
    const longestProblem = "p".repeat(INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS);
    expect(checked({ kind: "checked", notListed: [], problem: longestProblem })).toBe("read");
    // The form a package types its function with reads the text and the inventory as handed.
    const check: InventoryCheckFunction = (text, { complete, objects }) =>
      text.includes("orderz") && complete && !objects.some(({ name }) => name === "orderz")
        ? { kind: "checked", notListed: ["orderz"], problem: "No collection is named so. Nothing was sent." }
        : { kind: "unread" };
    expect(checked(check('{"collection": "orderz"}', inventory))).toBe("read");
  });

  test("a name not listed is data: one holding a format or control character, a separator or a lone surrogate is read as written, while the problem keeps the strict rule", () => {
    // A zero width non-joiner is ordinary in Persian names and a zero width joiner in emoji sequences; a catalog
    // capture admits a table name of any character, so a name the inventory could list is one a check may name.
    const names = [
      "orders\u200carchive",
      "team\u200dname",
      "orders\u202e",
      "orders\u0007",
      "orders\nlines",
      "orders\u2028",
      "orders\u0000",
      "orders\ud800",
    ];
    for (const name of names) {
      const read = checkFunctionAnswer(INVENTORY_CHECK, { kind: "checked", notListed: [name], problem: null }, [
        "{}",
        inventory,
      ]);
      expect({ name, read }).toEqual({
        name,
        read: { kind: "read", answer: { kind: "checked", notListed: [name], problem: null } },
      });
    }
    for (const name of names.slice(0, -1)) {
      expect(checked({ kind: "checked", notListed: [], problem: `Not listed: ${name}` })).not.toBe("read");
    }
  });

  test("an inventory check answering outside its form, past a bound or holding an invisible character is refused, its getter never called, and no refusal carries a value", () => {
    let calls = 0;
    const getterKind = Object.defineProperty({}, "kind", {
      enumerable: true,
      get() {
        calls += 1;
        return "unread";
      },
    });
    const getterList = Object.defineProperty({ kind: "checked", problem: null }, "notListed", {
      enumerable: true,
      get() {
        calls += 1;
        return [];
      },
    });
    const getterName: unknown[] = [];
    Object.defineProperty(getterName, "0", {
      enumerable: true,
      get() {
        calls += 1;
        return "orders";
      },
    });
    const holed: unknown[] = [];
    holed[1] = "orders";
    const marker = randomUUID();
    const answer = (notListed: unknown, problem: unknown = null) => ({ kind: "checked", notListed, problem });
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve({ kind: "unread" }), "thenable"],
      ["null", null, "wrong-form"],
      ["a text", "unread", "wrong-form"],
      ["no kind", { notListed: [], problem: null }, "wrong-form"],
      ["an unknown kind", { kind: "refused" }, "wrong-form"],
      ["unread with an extra member", { kind: "unread", notListed: [marker] }, "wrong-form"],
      ["checked lacking its problem", { kind: "checked", notListed: [] }, "wrong-form"],
      ["checked lacking its names", { kind: "checked", problem: null }, "wrong-form"],
      ["checked with an extra member", { ...answer([]), note: marker }, "wrong-form"],
      ["names that are no list", answer({ 0: marker }), "wrong-form"],
      ["a name that is no text", answer([5]), "wrong-form"],
      ["a hole", answer(holed), "wrong-form"],
      ["a problem that is no text", answer([], 5), "wrong-form"],
      ["a kind behind a getter", getterKind, "wrong-form"],
      ["names behind a getter", getterList, "wrong-form"],
      ["a name behind a getter", answer(getterName), "wrong-form"],
      ["an empty name", answer([""]), "empty"],
      ["an empty problem", answer([], ""), "empty"],
      [
        "names past their bound",
        answer(Array.from({ length: INVENTORY_CHECK_NAMES_MAX + 1 }, () => "x")),
        "over-bound",
      ],
      ["a name past its bound", answer(["n".repeat(INVENTORY_CHECK_NAME_MAX_CHARACTERS + 1)]), "over-bound"],
      ["a problem past its bound", answer([], "p".repeat(INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS + 1)), "over-bound"],
      ["a problem holding a bell", answer([], `Not listed.\u0007${marker}`), "control-character"],
      ["a problem holding a line feed", answer([], `Not listed.\n${marker}`), "control-character"],
      ["a problem holding a paragraph separator", answer([], "Not listed.\u2029" + marker), "format-character"],
      ["a problem holding a right-to-left override", answer([], "Not listed.\u202e" + marker), "format-character"],
      ["a problem holding a zero width space", answer([], "Not\u200blisted " + marker), "format-character"],
    ];
    for (const [name, value, refusal] of cases) {
      expect({ name, verdict: checked(value) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
    for (const [, value] of cases) {
      expect(JSON.stringify(checkFunctionAnswer(INVENTORY_CHECK, value, ["{}", inventory]))).not.toContain(marker);
    }
  });
});

describe("a plan statement's answer", () => {
  const STATEMENT = "SELECT 1";
  const handed = (statement = STATEMENT, grammar = DEFAULT_SQL_GRAMMAR): readonly unknown[] => [
    "acme-plan",
    statement,
    "estimate",
    grammar,
  ];
  const checked = (answer: unknown, args: readonly unknown[] = handed()) => verdict(PLAN_STATEMENT, answer, args);

  test("a plan statement answer is a statement or a decline", () => {
    expect(FUNCTION_ANSWER_FORMS[PLAN_STATEMENT]).toBe("plan-statement");
    expect([PLAN_STATEMENT_SLACK_BYTES, PLAN_DECLINE_MAX_CHARACTERS]).toEqual([256, 2_000]);
    // The form a package types its function with is handed the format, the statement, the mode and the grammar.
    const build: PlanStatementFunction = (format, statement, mode, grammar) =>
      format === "acme-plan" && mode === "estimate" && grammar.hash === DEFAULT_SQL_GRAMMAR.hash
        ? { statement: `EXPLAIN ${statement}` }
        : { declined: null };
    for (const answer of [
      build("acme-plan", STATEMENT, "estimate", DEFAULT_SQL_GRAMMAR),
      { declined: null },
      { declined: "A plan is asked of a SELECT alone." },
      { declined: "d".repeat(PLAN_DECLINE_MAX_CHARACTERS) },
    ]) {
      const read = checkFunctionAnswer(PLAN_STATEMENT, answer, handed());
      expect(read).toEqual({ kind: "read", answer });
      if (read.kind !== "read") throw new Error("the plan statement was refused");
      expect(read.answer).not.toBe(answer);
      expect(Object.isFrozen(read.answer)).toBe(true);
    }
    let calls = 0;
    const getter = Object.defineProperty({}, "statement", {
      enumerable: true,
      get() {
        calls += 1;
        return "EXPLAIN SELECT 1";
      },
    });
    const marker = randomUUID();
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve({ declined: null }), "thenable"],
      ["null", null, "wrong-form"],
      ["a bare text", "EXPLAIN SELECT 1", "wrong-form"],
      ["an empty record", {}, "wrong-form"],
      ["a statement beside a decline", { statement: "EXPLAIN SELECT 1", declined: null }, "wrong-form"],
      ["a statement beside another member", { statement: "EXPLAIN SELECT 1", note: marker }, "wrong-form"],
      ["a statement that is no text", { statement: 5 }, "wrong-form"],
      ["a decline that is no text", { declined: 5 }, "wrong-form"],
      ["a decline left undefined", { declined: undefined }, "wrong-form"],
      ["a statement behind a getter", getter, "wrong-form"],
      ["an empty statement", { statement: "" }, "empty"],
      ["an empty decline sentence", { declined: "" }, "empty"],
      ["a decline past its bound", { declined: "d".repeat(PLAN_DECLINE_MAX_CHARACTERS + 1) }, "over-bound"],
    ];
    for (const [name, value, refusal] of cases) {
      expect({ name, verdict: checked(value) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
    for (const [, value] of cases) {
      expect(JSON.stringify(checkFunctionAnswer(PLAN_STATEMENT, value, handed()))).not.toContain(marker);
    }
  });

  test("a built statement that is two statements, leads with another word or adds 257 bytes is refused", () => {
    expect(checked({ statement: "EXPLAIN SELECT 1; SELECT 2" })).toBe("wrong-form");
    expect(checked({ statement: "SELECT 1" })).toBe("wrong-form");
    expect(checked({ statement: "ANALYZE SELECT 1" })).toBe("wrong-form");
    expect(checked({ statement: "-- the plan\nEXPLAIN SELECT 1" })).toBe("read");
    // The bound is the submitted statement's UTF-8 bytes plus the slack, read from Studio's own arguments.
    const prefix = `EXPLAIN ${STATEMENT}`;
    const padding = PLAN_STATEMENT_SLACK_BYTES - "EXPLAIN ".length;
    expect(checked({ statement: `${prefix}${" ".repeat(padding)}` })).toBe("read");
    expect(checked({ statement: `${prefix}${" ".repeat(padding + 1)}` })).toBe("over-bound");
    const wide = "SELECT '\u00e9\u00e9'";
    expect(checked({ statement: `EXPLAIN ${wide}${" ".repeat(padding)}` }, handed(wide))).toBe("read");
    expect(checked({ statement: `EXPLAIN ${wide}${" ".repeat(padding + 1)}` }, handed(wide))).toBe("over-bound");
    // The count and the keyword are read under the grammar Studio handed: a hash run is a comment under one grammar and
    // code under another, so the same text is one statement or two.
    const hashed = "EXPLAIN SELECT 1 # ; SELECT 2";
    expect(checked({ statement: hashed }, handed(STATEMENT, { ...DEFAULT_SQL_GRAMMAR, hash: "comment" }))).toBe("read");
    expect(checked({ statement: hashed }, handed(STATEMENT, { ...DEFAULT_SQL_GRAMMAR, hash: "code" }))).toBe(
      "wrong-form",
    );
  });

  test("a decline sentence holding a control character is refused", () => {
    expect(checked({ declined: "No plan.\u0007" })).toBe("control-character");
    expect(checked({ declined: "No plan.\nAsk again." })).toBe("control-character");
    expect(checked({ declined: "No plan.\u202e" })).toBe("format-character");
    expect(checked({ declined: "No\u200bplan." })).toBe("format-character");
    expect(checked({ declined: "No plan.\u2028" })).toBe("format-character");
  });
});

describe("a plan's answer", () => {
  const ROWS = [{ id: 2, parent: 0, detail: "SCAN orders" }];
  const checked = (answer: unknown) => verdict(PLAN_RENDER, answer, ["acme-plan", ROWS]);
  const step = (label: string, children: unknown[] = []): Record<string, unknown> => ({ label, children });
  const COSTING = {
    executed: true,
    plannedRows: 10,
    executionTimeMs: 1.5,
    totalRows: 9,
    totalCost: 12.25,
    findings: [{ severity: "warning", title: "A full scan", description: "The table is read end to end." }],
    insights: [{ label: "Rows", value: "9", status: "good" }],
  };

  /** A chain of `depth` steps, each the one child of the step above it. */
  function chain(depth: number): Record<string, unknown> {
    let node = step(`step ${depth}`);
    for (let level = depth - 1; level >= 1; level -= 1) node = step(`step ${level}`, [node]);
    return node;
  }

  test("a plan answer is held to its form and its bounds", () => {
    expect(FUNCTION_ANSWER_FORMS[PLAN_RENDER]).toBe("plan");
    expect([
      PLAN_STEPS_MAX,
      PLAN_DEPTH_MAX,
      PLAN_LABEL_MAX_CHARACTERS,
      PLAN_DETAIL_MAX_CHARACTERS,
      PLAN_RAW_MAX_BYTES,
      PLAN_FINDINGS_MAX,
      PLAN_INSIGHTS_MAX,
      PLAN_PROCESSED_MAX_CHARACTERS,
    ]).toEqual([20_000, 256, 65_536, 65_536, 4_194_304, 256, 16, 64]);

    // The form a package types its renderer with is handed the format and the rows.
    const render: PlanRenderFunction = (format, rows) =>
      format === "acme-plan"
        ? {
            root: { label: "Query Plan", children: rows.map((row) => ({ label: String(row.detail), children: [] })) },
            raw: rows,
          }
        : null;
    const full = {
      root: {
        label: "Seq Scan",
        target: "orders",
        detail: "cost=0..1",
        role: "full-scan",
        metrics: { estRows: 10, estCost: 1.5, actualRows: 9, actualTimeMs: 0.25 },
        filter: "(total > 10)",
        index: "orders_pk",
        cacheHits: 4,
        diskReads: 0,
        children: [step("Sort")],
      },
      raw: { plan: [{ "Node Type": "Seq Scan", Plans: [] }], nested: { flag: true, none: null, text: "\u00e9" } },
      costing: COSTING,
      processed: "1.2 MB",
    };
    for (const answer of [
      null,
      render("acme-plan", ROWS),
      full,
      { root: null, raw: null, costing: COSTING },
      { root: chain(PLAN_DEPTH_MAX), raw: "a text plan" },
      {
        root: step(
          "root",
          Array.from({ length: PLAN_STEPS_MAX - 1 }, () => step("leaf")),
        ),
        raw: [],
      },
      { root: step("x".repeat(PLAN_LABEL_MAX_CHARACTERS)), raw: "r".repeat(PLAN_RAW_MAX_BYTES - 2) },
    ]) {
      const read = checkFunctionAnswer(PLAN_RENDER, answer, ["acme-plan", ROWS]);
      expect(read.kind).toBe("read");
      if (read.kind !== "read") throw new Error("the plan was refused");
      expect(read.answer).toEqual(answer as never);
    }

    // The answer read is Studio's own frozen copy, through every step, record and list it holds.
    const read = checkFunctionAnswer(PLAN_RENDER, full, ["acme-plan", ROWS]);
    if (read.kind !== "read" || read.answer === null) throw new Error("the plan was refused");
    const unfrozen: string[] = [];
    const shared: string[] = [];
    const theirs = new Set<unknown>();
    const collect = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      theirs.add(value);
      for (const item of Object.values(value)) collect(item);
    };
    collect(full);
    const walk = (value: unknown, at: string): void => {
      if (typeof value !== "object" || value === null) return;
      if (!Object.isFrozen(value)) unfrozen.push(at);
      if (theirs.has(value)) shared.push(at);
      for (const [key, item] of Object.entries(value)) walk(item, `${at}/${key}`);
    };
    walk(read.answer, "");
    expect({ unfrozen, shared }).toEqual({ unfrozen: [], shared: [] });

    // An optional member left undefined is read as absent.
    const undefinedRead: unknown = checkFunctionAnswer(
      PLAN_RENDER,
      { root: { ...step("a"), detail: undefined }, raw: null },
      [],
    );
    expect(undefinedRead).toEqual({ kind: "read", answer: { root: step("a"), raw: null } });
  });

  test("a step's label as long as a detail may be is read, and one code unit more is refused as over-bound", () => {
    const widest = { root: step("x".repeat(PLAN_DETAIL_MAX_CHARACTERS)), raw: null };
    expect(checked(widest)).toBe("read");
    expect(checked({ root: step("x".repeat(PLAN_DETAIL_MAX_CHARACTERS + 1)), raw: null })).toBe("over-bound");
  });

  test("a plan answer outside its form or past a bound is refused, its getter never called, and no refusal carries a value", () => {
    let calls = 0;
    const getter = (key: string, value: unknown): object =>
      Object.defineProperty(key === "label" ? { children: [] } : { label: "a", children: [] }, key, {
        enumerable: true,
        get() {
          calls += 1;
          return value;
        },
      });
    const marker = randomUUID();
    const cyclic = step("loop");
    (cyclic.children as unknown[]).push(cyclic);
    const holed: unknown[] = [];
    holed[1] = step("b");
    const rawCycle: Record<string, unknown> = { marker };
    rawCycle.self = rawCycle;
    const plan = (root: unknown, extra: Record<string, unknown> = {}) => ({ root, raw: null, ...extra });
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve(null), "thenable"],
      ["a text", "Query Plan", "wrong-form"],
      ["a list", [step("a")], "wrong-form"],
      ["no raw", { root: step("a") }, "wrong-form"],
      ["no root", { raw: null }, "wrong-form"],
      ["an unknown member", plan(step("a"), { note: marker }), "wrong-form"],
      ["a null root without costing", plan(null), "wrong-form"],
      ["a root that is no step", plan("Query Plan"), "wrong-form"],
      ["a step without children", plan({ label: "a" }), "wrong-form"],
      ["a step without a label", plan({ children: [] }), "wrong-form"],
      ["a step with an unknown member", plan({ ...step("a"), cost: 1 }), "wrong-form"],
      ["a label that is no text", plan(step(5 as never)), "wrong-form"],
      ["children that are no list", plan({ label: "a", children: { 0: step("b") } }), "wrong-form"],
      ["a hole among the children", plan({ label: "a", children: holed }), "wrong-form"],
      ["an unknown role", plan({ ...step("a"), role: "teleport" }), "wrong-form"],
      ["a metric that is not finite", plan({ ...step("a"), metrics: { estRows: Number.NaN } }), "wrong-form"],
      ["an infinite metric", plan({ ...step("a"), metrics: { estCost: Number.POSITIVE_INFINITY } }), "wrong-form"],
      ["an unknown metric", plan({ ...step("a"), metrics: { loops: 1 } }), "wrong-form"],
      ["cache hits that are no number", plan({ ...step("a"), cacheHits: "4" }), "wrong-form"],
      ["a label behind a getter", plan(getter("label", "a")), "wrong-form"],
      ["children behind a getter", plan(getter("children", [])), "wrong-form"],
      ["a detail behind a getter", plan(getter("detail", marker)), "wrong-form"],
      ["a raw value that is undefined", { root: step("a"), raw: undefined }, "wrong-form"],
      ["a raw value that is a function", plan(step("a"), { raw: () => marker }), "wrong-form"],
      ["a raw value that is a Map", plan(step("a"), { raw: new Map([[marker, 1]]) }), "wrong-form"],
      ["a raw value that is a date", plan(step("a"), { raw: new Date(0) }), "wrong-form"],
      ["a raw number that is not finite", plan(step("a"), { raw: [Number.NaN] }), "wrong-form"],
      ["a raw member behind a getter", plan(step("a"), { raw: getter("detail", marker) }), "wrong-form"],
      ["costing that lacks a member", plan(null, { costing: { ...COSTING, totalCost: undefined } }), "wrong-form"],
      [
        "a finding of an unknown severity",
        plan(null, { costing: { ...COSTING, findings: [{ severity: "fatal", title: "t", description: "d" }] } }),
        "wrong-form",
      ],
      [
        "an insight of an unknown status",
        plan(null, { costing: { ...COSTING, insights: [{ label: "l", value: "v", status: "fine" }] } }),
        "wrong-form",
      ],
      ["processed that is no text", plan(step("a"), { processed: 5 }), "wrong-form"],
      ["an empty processed amount", plan(step("a"), { processed: "" }), "empty"],
      ["a plan past its depth bound", plan(chain(PLAN_DEPTH_MAX + 1)), "over-bound"],
      [
        "a plan past its step bound",
        plan(
          step(
            "root",
            Array.from({ length: PLAN_STEPS_MAX }, () => step("leaf")),
          ),
        ),
        "over-bound",
      ],
      ["a plan whose step is its own child", plan(cyclic), "over-bound"],
      ["a label past its bound", plan(step("x".repeat(PLAN_LABEL_MAX_CHARACTERS + 1))), "over-bound"],
      [
        "a target past its bound",
        plan({ ...step("a"), target: "t".repeat(PLAN_LABEL_MAX_CHARACTERS + 1) }),
        "over-bound",
      ],
      [
        "an index past its bound",
        plan({ ...step("a"), index: "i".repeat(PLAN_LABEL_MAX_CHARACTERS + 1) }),
        "over-bound",
      ],
      [
        "a detail past its bound",
        plan({ ...step("a"), detail: "d".repeat(PLAN_DETAIL_MAX_CHARACTERS + 1) }),
        "over-bound",
      ],
      [
        "a filter past its bound",
        plan({ ...step("a"), filter: "f".repeat(PLAN_DETAIL_MAX_CHARACTERS + 1) }),
        "over-bound",
      ],
      ["a raw value past its byte bound", plan(step("a"), { raw: "r".repeat(PLAN_RAW_MAX_BYTES - 1) }), "over-bound"],
      ["a raw value that holds itself", plan(step("a"), { raw: rawCycle }), "over-bound"],
      [
        "findings past their bound",
        plan(null, {
          costing: { ...COSTING, findings: Array.from({ length: PLAN_FINDINGS_MAX + 1 }, () => COSTING.findings[0]) },
        }),
        "over-bound",
      ],
      [
        "insights past their bound",
        plan(null, {
          costing: { ...COSTING, insights: Array.from({ length: PLAN_INSIGHTS_MAX + 1 }, () => COSTING.insights[0]) },
        }),
        "over-bound",
      ],
      [
        "a finding's description past its bound",
        plan(null, {
          costing: {
            ...COSTING,
            findings: [{ severity: "info", title: "t", description: "d".repeat(PLAN_DETAIL_MAX_CHARACTERS + 1) }],
          },
        }),
        "over-bound",
      ],
      [
        "a processed amount past its bound",
        plan(step("a"), { processed: "p".repeat(PLAN_PROCESSED_MAX_CHARACTERS + 1) }),
        "over-bound",
      ],
    ];
    for (const [name, value, refusal] of cases) {
      expect({ name, verdict: checked(value) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
    for (const [, value] of cases) {
      expect(JSON.stringify(checkFunctionAnswer(PLAN_RENDER, value, []))).not.toContain(marker);
    }
  });
});

describe("a plan summary's answer", () => {
  const checked = (answer: unknown) => verdict(PLAN_SUMMARY, answer, [[]]);

  test("a plan summary is held to its form", () => {
    expect(FUNCTION_ANSWER_FORMS[PLAN_SUMMARY]).toBe("plan-summary");
    // The form a package types its reading with is handed the rows.
    const summarise: PlanSummaryFunction = (rows) =>
      rows.length === 0 ? { access: "unknown" } : { access: "full-scan", uninterpretedStep: true };
    const answers: AgentPlanSummary[] = [
      summarise([]),
      summarise([{ detail: "SCAN orders" }]),
      { access: "index", estimatedRows: 10, estimatedCost: 1.5 },
      { access: "mixed" },
    ];
    for (const answer of answers) {
      const read = checkFunctionAnswer(PLAN_SUMMARY, answer, [[]]);
      expect(read).toEqual({ kind: "read", answer });
      if (read.kind !== "read") throw new Error("the plan summary was refused");
      expect(read.answer).not.toBe(answer);
      expect(Object.isFrozen(read.answer)).toBe(true);
    }
    let calls = 0;
    const getter = Object.defineProperty({}, "access", {
      enumerable: true,
      get() {
        calls += 1;
        return "index";
      },
    });
    const marker = randomUUID();
    const cases: [string, unknown, string][] = [
      ["a promise", Promise.resolve({ access: "index" }), "thenable"],
      ["null", null, "wrong-form"],
      ["a text", "index", "wrong-form"],
      ["no access", {}, "wrong-form"],
      ["an unknown access", { access: "partial" }, "wrong-form"],
      ["an unknown member", { access: "index", note: marker }, "wrong-form"],
      ["an estimate that is not finite", { access: "index", estimatedRows: Number.NaN }, "wrong-form"],
      ["an estimate that is a text", { access: "index", estimatedCost: "1" }, "wrong-form"],
      ["a flag that is no boolean", { access: "index", uninterpretedStep: "yes" }, "wrong-form"],
      ["access behind a getter", getter, "wrong-form"],
    ];
    for (const [name, value, refusal] of cases) {
      expect({ name, verdict: checked(value) }).toEqual({ name, verdict: refusal });
    }
    expect(calls).toBe(0);
    for (const [, value] of cases) {
      expect(JSON.stringify(checkFunctionAnswer(PLAN_SUMMARY, value, [[]]))).not.toContain(marker);
    }
  });
});

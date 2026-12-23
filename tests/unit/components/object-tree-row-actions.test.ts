import { randomUUID } from "node:crypto";
import { describe, test, expect } from "bun:test";
import { rowActions, type TreeRowActionHandlers } from "@/components/object-tree/row-actions";
import type { TreeRowModel } from "@/components/object-tree/flatten";
import type { DatabaseObject, DialectOffers, ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { Wrench } from "lucide-react";
import { SYNTHETIC_ENTITY_CAPABILITIES } from "../../fixtures/maintenance-entity-operations";
import { TEST_CREATE_TABLE_SPEC } from "../../helpers/mock-provider";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { servedPackage } from "@/lib/db/server-catalog";
import { composeObjectModel, type ObjectKind, type ObjectModel } from "@libredb/provider-sdk/manifest";
import {
  PLANTED_CAPABILITY_ENGINES,
  plantedCapabilitiesCatalog,
  plantedRecord,
} from "../../helpers/package-engine-capabilities";

/**
 * What one object row may be offered, and why (U22, #789).
 *
 * Every gate here is a DECLARATION: the kind's `role`, the kind's `acceptsRowWrites`, the
 * engine-wide `supportsTestDataGeneration`, and what `maintenanceControl` answers for a single
 * entity. None of them is the kind id and none is the database type id, which is what the
 * old flat menu could not avoid and what `tests/unit/lib/no-engine-branches.test.ts` forbids one level up.
 */

// The declaration fields these gates read, `Pick`-bound so renaming a field in
// `ProviderCapabilities` fails this file rather than leaving the fixtures describing nothing.
type Model = Partial<
  Pick<
    ProviderCapabilities,
    | "queryLanguage"
    | "queryDialect"
    | "objectKinds"
    | "supportsInlineRowEdit"
    | "supportsTestDataGeneration"
    | "createTable"
    | "supportsMaintenance"
    | "maintenanceOperations"
    | "maintenanceOperationSpecs"
    | "tablesAreDerivedGroupings"
    | "keyScan"
    | "rowActions"
  >
>;

function capabilitiesOf(model: Model): ProviderCapabilities {
  return { queryLanguage: "sql", ...model } as ProviderCapabilities;
}

/**
 * The dialect row the engine these capabilities describe states in its catalog entry: `GENERATING_ROW` for
 * `GENERATING_DIALECT`, or none where they name no dialect. Studio bundles no dialect row, so any other dialect is a
 * fixture defect, refused by name; the planted dialect engine's cases hand `rowActions` its own row.
 */
function rowOf(capabilities: ProviderCapabilities): DialectOffers | null {
  const dialect = capabilities.queryDialect;
  if (dialect === undefined) return null;
  if (dialect === GENERATING_DIALECT) return GENERATING_ROW;
  throw new Error(`the fixture names the dialect ${dialect}, which no fixture row states`);
}

const table = { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true } as const;
const view = { id: "view", role: "relation", label: "View", labelPlural: "Views" } as const;
const routine = { id: "function", role: "routine", label: "Function", labelPlural: "Functions" } as const;

/** PostgreSQL-shaped: tables take row writes, the grid edits rows, both operations per table. */
const postgres = capabilitiesOf({
  objectKinds: [table, view, routine],
  supportsInlineRowEdit: true,
  supportsTestDataGeneration: true,
  createTable: TEST_CREATE_TABLE_SPEC,
  supportsMaintenance: true,
  maintenanceOperations: ["vacuum", "analyze"],
});

/** A dialect name generated at run time, so no dialect row of Studio's holds it. */
const PLANTED_DIALECT = `x${randomUUID().replaceAll("-", "").slice(0, 24)}` as never;

/**
 * A planted JSON engine in the dialect `PLANTED_DIALECT`: an object kind with columns and a JSON source that takes no row
 * writes, no grid row edit, no test data and no maintenance. Its dialect row is `PLANTED_TEMPLATED_ROW`.
 */
const plantedDialect = capabilitiesOf({
  queryLanguage: "json",
  queryDialect: PLANTED_DIALECT,
  objectKinds: [
    {
      id: "acmeobject",
      role: "relation",
      label: "Object",
      labelPlural: "Objects",
      hasColumns: true,
      hasSource: true,
      sourceLanguage: "json",
    },
  ],
  supportsInlineRowEdit: false,
  supportsTestDataGeneration: false,
  supportsMaintenance: false,
  maintenanceOperations: [],
  tablesAreDerivedGroupings: false,
});

/**
 * The planted engine's dialect row: request templates write its tree click and Generate Query, and it withholds column
 * profiling, code generation and the count, while offering SQL export.
 */
const PLANTED_TEMPLATED_ROW: DialectOffers = {
  offersColumnProfiling: false,
  offersCodeGeneration: false,
  offersCountQuery: false,
  offersSqlExport: true,
  generators: {
    table: { objectMember: "acmename", members: [{ name: "acmefrom", value: "latest" }] },
    select: { objectMember: "acmename", members: [{ name: "acmefrom", value: "earliest" }] },
  },
};

/**
 * A dialect of a planted JSON engine's own whose row offers the code generator and SQL export and withholds profiling
 * and the count, with no request templates: LibreDB's row, the last bundled one, until its move into its provider
 * package (#3182).
 */
const GENERATING_DIALECT = `x${randomUUID().replaceAll("-", "").slice(0, 24)}` as never;

/** `GENERATING_DIALECT`'s row. */
const GENERATING_ROW: DialectOffers = {
  offersColumnProfiling: false,
  offersCodeGeneration: true,
  offersCountQuery: false,
  offersSqlExport: true,
  generators: null,
};

/** Everything the shell can offer, so a missing action is the DECLARATION and not the shell. */
function allHandlers(record: string[] = []): TreeRowActionHandlers {
  return {
    onGenerateSelect: () => record.push("generate-select"),
    onProfileObject: () => record.push("profile"),
    onGenerateCode: () => record.push("generate-code"),
    onGenerateTestData: () => record.push("generate-test-data"),
    onOpenMaintenance: () => record.push("maintenance"),
    onCreateObject: () => record.push("create"),
    onViewSource: () => record.push("view-source"),
    onBrowseKeys: () => record.push("browse-keys"),
    onRowAction: (_object, actionId) => record.push(`row-action:${actionId}`),
  };
}

const orders: DatabaseObject = { path: ["app", "orders"], name: "orders", kind: "table" };

function objectRow(kindId: string): TreeRowModel {
  return {
    id: `app/x/${kindId}`,
    kind: "object",
    label: "x",
    depth: 2,
    setSize: 1,
    posInSet: 1,
    path: ["app", "x"],
    kindId,
  };
}

/**
 * A column row, as `flattenTree` builds one: no kind id, and a path that names the COLUMN.
 *
 * Built here with the id prefix the walk uses rather than an invented one, because the guard
 * being pinned is about the row's ADDRESSING and a row that addressed itself like an object
 * would be a different subject.
 */
function columnRow(): TreeRowModel {
  return {
    id: "column%3Aapp/x/table/order_id",
    kind: "column",
    label: "order_id",
    depth: 3,
    setSize: 1,
    posInSet: 1,
    path: ["app", "x", "order_id"],
    column: { name: "order_id", type: "integer", nullable: false, isPrimary: false },
  };
}

function folderRow(kindId: string): TreeRowModel {
  return {
    id: `app/${kindId}`,
    kind: "folder",
    label: "Folder",
    depth: 1,
    setSize: 1,
    posInSet: 1,
    expanded: false,
    path: ["app"],
    kindId,
  };
}

const containerRow: TreeRowModel = {
  id: "app",
  kind: "container",
  label: "app",
  depth: 0,
  setSize: 1,
  posInSet: 1,
  expanded: false,
  path: ["app"],
};

function idsFor(
  row: TreeRowModel,
  capabilities: ProviderCapabilities,
  handlers: TreeRowActionHandlers = allHandlers(),
  object: DatabaseObject | undefined = orders,
  labels?: ProviderLabels,
): string[] {
  return rowActions({ row, object, capabilities, dialect: rowOf(capabilities), labels, handlers }).map(
    (action) => action.id,
  );
}

describe("asking the agent about a row (#3892)", () => {
  const asked: unknown[] = [];
  const onAskAgent: TreeRowActionHandlers["onAskAgent"] = (object, objectKind) => asked.push([object.path, objectKind]);
  const actionsOf = (kindId: string, handlers: TreeRowActionHandlers) =>
    rowActions({ row: objectRow(kindId), object: orders, capabilities: postgres, dialect: rowOf(postgres), handlers });

  test("is the last item of a relation's menu, in the engine's own word for it", () => {
    const item = actionsOf("table", { ...allHandlers(), onAskAgent }).at(-1)!;
    expect([item.id, item.label]).toEqual(["ask-agent", "Ask about this table"]);
    item.run();
    expect(asked).toEqual([[["app", "orders"], "table"]]);
    expect(actionsOf("view", { onAskAgent }).map(({ label }) => label)).toEqual(["Ask about this view"]);
  });

  test("is not offered under a word that the server would refuse in Studio's sentence", () => {
    const labelled = (label: string) =>
      rowActions({
        row: objectRow("table"),
        object: orders,
        capabilities: capabilitiesOf({ objectKinds: [{ ...table, label }] }),
        dialect: null,
        handlers: { onAskAgent },
      }).map((action) => action.label);
    expect(labelled("External Table")).toEqual(["Ask about this external table"]);
    expect(labelled("Table/View")).toEqual([]);
  });

  test("is not offered for what holds no rows, and not by a shell without an agent", () => {
    expect(actionsOf("function", { onAskAgent })).toEqual([]);
    expect(actionsOf("table", allHandlers()).some(({ id }) => id === "ask-agent")).toBe(false);
  });
});

describe("rowActions on an object row", () => {
  test("offers a count query only for a supported relation with a handler", () => {
    const record: DatabaseObject[] = [];
    const handlers = { onGenerateCount: (object: DatabaseObject) => record.push(object) };
    const actions = rowActions({
      row: objectRow("table"),
      object: orders,
      capabilities: postgres,
      dialect: rowOf(postgres),
      handlers,
    });
    expect(actions.map((action) => action.id)).toEqual(["generate-count"]);
    actions[0].run();
    expect(record).toEqual([orders]);
    expect(idsFor(objectRow("table"), postgres, {})).not.toContain("generate-count");
    expect(idsFor(objectRow("function"), postgres, handlers)).not.toContain("generate-count");
    expect(idsFor(folderRow("table"), postgres, handlers)).not.toContain("generate-count");
    for (const capabilities of [
      { ...postgres, tablesAreDerivedGroupings: true },
      { ...postgres, queryDialect: GENERATING_DIALECT },
      { ...postgres, queryLanguage: "promql" as const },
      { ...postgres, queryLanguage: "influxql" as const },
    ]) {
      expect(idsFor(objectRow("table"), capabilities, handlers)).not.toContain("generate-count");
    }
    // A row stating request templates has no count grammar: a template writes a read and counts none.
    const templated = rowActions({
      row: objectRow("table"),
      object: orders,
      capabilities: { ...postgres, queryDialect: PLANTED_DIALECT },
      dialect: PLANTED_TEMPLATED_ROW,
      handlers,
    });
    expect(templated.map((action) => action.id)).not.toContain("generate-count");
    expect(idsFor(objectRow("view"), postgres, handlers)).toEqual(["generate-count"]);
  });
  test("a relation is offered every action the engine and the shell allow", () => {
    expect(idsFor(objectRow("table"), postgres)).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "generate-test-data",
      "maintenance-analyze",
      "maintenance-vacuum",
    ]);
  });

  test("a routine is offered nothing, because none of these actions addresses one", () => {
    // The gate is `role`, never the kind id: the same declaration that keeps a click on a
    // function from running `SELECT * FROM order_total(integer)`.
    expect(idsFor(objectRow("function"), postgres, allHandlers(), { ...orders, kind: "function" })).toEqual([]);
  });

  test("a relation that declares no row writes is offered everything but the row writer", () => {
    expect(idsFor(objectRow("view"), postgres, allHandlers(), { ...orders, kind: "view" })).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "maintenance-analyze",
      "maintenance-vacuum",
    ]);
  });

  test("the engine-wide test-data flag is the other half of the gate, and is not implied by the kind", () => {
    // `kindAcceptsRowWrites` answers for the kind only, and `offersTestDataGeneration` conjoins
    // it with the engine's own declaration, so each half is pinned on its own.
    const noGenerator = capabilitiesOf({ objectKinds: [table], supportsTestDataGeneration: false });
    expect(idsFor(objectRow("table"), noGenerator)).not.toContain("generate-test-data");

    const noRowWrites = capabilitiesOf({
      objectKinds: [{ ...table, acceptsRowWrites: false }],
      supportsTestDataGeneration: true,
    });
    expect(idsFor(objectRow("table"), noRowWrites)).not.toContain("generate-test-data");

    const both = capabilitiesOf({ objectKinds: [table], supportsTestDataGeneration: true });
    expect(idsFor(objectRow("table"), both)).toContain("generate-test-data");
  });

  test("the results grid's row-edit flag no longer decides Generate Test Data, in either direction", () => {
    // A document engine's shape: it declares the generator, and the grid has no
    // `UPDATE ... SET` to emit (#1468).
    const documentCaps = capabilitiesOf({
      queryLanguage: "json",
      objectKinds: [table],
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: true,
    });
    expect(idsFor(objectRow("table"), documentCaps)).toContain("generate-test-data");

    // A writer whose grid edits rows but which does not declare the generator is not offered it.
    const gridOnly = capabilitiesOf({ objectKinds: [table], supportsInlineRowEdit: true });
    expect(idsFor(objectRow("table"), gridOnly)).not.toContain("generate-test-data");
  });

  test("an action the shell did not hand over is not offered", () => {
    // The embedded workspace is this case: it mounts no maintenance page and no create-table
    // modal, so it passes neither handler and the two items are simply absent.
    const embedded: TreeRowActionHandlers = {
      onGenerateSelect: () => {},
      onProfileObject: () => {},
      onGenerateCode: () => {},
      onGenerateTestData: () => {},
    };
    expect(idsFor(objectRow("table"), postgres, embedded)).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "generate-test-data",
    ]);
  });

  test("an object the cache has not got is offered nothing, rather than an action with no target", () => {
    // `rowActions` directly, because a default parameter would fill an explicit `undefined`
    // back in and the case would never be reached.
    const actions = rowActions({
      row: objectRow("table"),
      capabilities: postgres,
      dialect: rowOf(postgres),
      handlers: allHandlers(),
    });
    expect(actions).toEqual([]);
  });

  test("a kind the provider never declared is offered nothing", () => {
    expect(idsFor(objectRow("package"), postgres, allHandlers(), { ...orders, kind: "package" })).toEqual([]);
  });
});

describe("rowActions and maintenance", () => {
  test("an engine with no maintenance offers no maintenance item", () => {
    const none = capabilitiesOf({ objectKinds: [table], supportsTestDataGeneration: true });
    expect(idsFor(objectRow("table"), none)).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "generate-test-data",
    ]);
  });

  test("an operation the engine cannot run against one table is withheld", () => {
    // SQLite's VACUUM takes no target, so the page this item deep-links to renders no
    // per-table control for it (#496). `maintenanceControl` is the one reader of that fact.
    const sqlite = capabilitiesOf({
      objectKinds: [table],
      supportsMaintenance: true,
      maintenanceOperations: ["vacuum", "analyze"],
      maintenanceOperationSpecs: {
        vacuum: { global: true, perEntity: false, label: "Vacuum Database" },
        analyze: { global: true, perEntity: true, label: "Analyze Table" },
      },
    });
    expect(idsFor(objectRow("table"), sqlite)).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "maintenance-analyze",
    ]);

    // The other slot, so that BOTH read the placement rather than one reading it and the
    // other being right by accident: an engine whose analyze is whole-database only
    // withholds that item and keeps the one it can target.
    const analyzeIsGlobalOnly = capabilitiesOf({
      objectKinds: [table],
      supportsMaintenance: true,
      maintenanceOperations: ["vacuum", "analyze"],
      maintenanceOperationSpecs: {
        vacuum: { global: true, perEntity: true, label: "Vacuum Table" },
        analyze: { global: true, perEntity: false, label: "Analyze Database" },
      },
    });
    expect(idsFor(objectRow("table"), analyzeIsGlobalOnly)).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "maintenance-vacuum",
    ]);
  });

  test("the vacuum slot follows the engine's own redirect and carries its wording", () => {
    // Four providers point the vacuum wording at an operation that is not a vacuum. MySQL is
    // one: the slot is OPTIMIZE, and following the literal `vacuum` would drop the item from
    // an engine that does have a per-table operation.
    const mysql = capabilitiesOf({
      objectKinds: [table],
      supportsMaintenance: true,
      maintenanceOperations: ["analyze", "optimize"],
      maintenanceOperationSpecs: {
        analyze: { global: false, perEntity: true, label: "Analyze Table" },
        optimize: { global: false, perEntity: true, label: "Optimize Table" },
      },
    });
    const labels = { vacuumActionOperation: "optimize" } as ProviderLabels;
    const actions = rowActions({
      row: objectRow("table"),
      object: orders,
      capabilities: mysql,
      dialect: rowOf(mysql),
      labels,
      handlers: allHandlers(),
    });
    expect(actions.map((action) => action.label)).toContain("Optimize Table");
    // The control: without the redirect the literal `vacuum` is not declared at all here.
    expect(idsFor(objectRow("table"), mysql)).not.toContain("maintenance-vacuum");
  });

  test("a read-only connection is offered no maintenance item, and keeps every other one (#1418)", () => {
    // Its provider refuses every maintenance operation, and each of these items only opens the page that would
    // send one: an item that leads to a refusal is worse than no item.
    const declared = capabilitiesOf({ objectKinds: [table, view, routine], ...SYNTHETIC_ENTITY_CAPABILITIES });
    for (const capabilities of [postgres, declared]) {
      const ids = (readOnly: boolean) =>
        rowActions({
          row: objectRow("table"),
          object: orders,
          capabilities,
          dialect: rowOf(capabilities),
          handlers: allHandlers(),
          readOnly,
        }).map((action) => action.id);
      const maintenance = ids(false).filter((id) => id.startsWith("maintenance-"));
      expect(maintenance.length).toBeGreaterThan(0);
      expect(ids(true)).toEqual(ids(false).filter((id) => !id.startsWith("maintenance-")));
    }
  });

  test("an operation that names its kinds is offered on those kinds' rows only (#786)", () => {
    // Db2-shaped: RUNSTATS and REORG run on a table and refuse a view, which is a relation too.
    const db2 = capabilitiesOf({
      objectKinds: [table, view],
      supportsMaintenance: true,
      maintenanceOperations: ["analyze", "optimize"],
      maintenanceOperationSpecs: {
        analyze: { global: false, perEntity: true, label: "Run Statistics", kinds: ["table"] },
        optimize: { global: false, perEntity: true, label: "Reorganize Table", kinds: ["table"] },
      },
    });
    const labels = { vacuumActionOperation: "optimize" } as ProviderLabels;
    const ids = (kindId: string) =>
      rowActions({
        row: objectRow(kindId),
        object: orders,
        capabilities: db2,
        dialect: rowOf(db2),
        labels,
        handlers: allHandlers(),
      }).map((action) => action.id);

    expect(ids("table")).toEqual(expect.arrayContaining(["maintenance-analyze", "maintenance-vacuum"]));
    expect(ids("view")).not.toContain("maintenance-analyze");
    expect(ids("view")).not.toContain("maintenance-vacuum");
  });
});

describe("rowActions on a folder row", () => {
  test("the folder of a kind whose objects hold writable rows offers creating one", () => {
    const actions = rowActions({
      row: folderRow("table"),
      capabilities: postgres,
      dialect: rowOf(postgres),
      handlers: allHandlers(),
    });
    expect(actions.map((action) => action.id)).toEqual(["create"]);
    expect(actions[0].label).toBe("Create Table");
  });

  test("the folder of a relation that takes no row writes offers nothing", () => {
    // `CreateTableModal` writes `CREATE TABLE`. A views folder is a relation folder, and an
    // item there would open a modal that cannot produce a view.
    expect(idsFor(folderRow("view"), postgres)).toEqual([]);
  });

  test("a folder does not inherit the object actions", () => {
    expect(idsFor(folderRow("table"), postgres)).not.toContain("profile");
  });

  test("a kind that takes row writes but is not a relation offers nothing either", () => {
    // Both halves are needed and neither implies the other. A kind whose objects are
    // defined by text or JSON can still accept row writes - a ClickHouse dictionary is
    // declared that way - and `CreateTableModal` writes `CREATE TABLE`, which does not
    // make one.
    const dictionaries = capabilitiesOf({
      objectKinds: [
        { id: "dictionary", role: "config", label: "Dictionary", labelPlural: "Dictionaries", acceptsRowWrites: true },
      ],
    });
    expect(idsFor(folderRow("dictionary"), dictionaries)).toEqual([]);
  });

  test("the engine-wide row-edit flag does NOT gate creating a table", () => {
    // A different question again: `supportsInlineRowEdit` is the results grid's editor, and
    // three engines that declare it false still create tables.
    const noGridEdit = capabilitiesOf({
      objectKinds: [table],
      supportsInlineRowEdit: false,
      createTable: TEST_CREATE_TABLE_SPEC,
    });
    expect(idsFor(folderRow("table"), noGridEdit)).toEqual(["create"]);
  });

  test("an engine that declares no createTable offers nothing, even on a writable kind", () => {
    // `acceptsRowWrites` says the rows of a table can be written; it says nothing about
    // whether the engine declares a grammar for `CreateTableModal`. Db2 is the case that found
    // this: its tables take row writes and it declares no `createTable`, and the folder menu
    // offered a modal that wrote PostgreSQL DDL.
    const noCreate = capabilitiesOf({ objectKinds: [table], supportsInlineRowEdit: true });
    expect(idsFor(folderRow("table"), noCreate)).toEqual([]);
  });
});

describe("rowActions on a container row", () => {
  test("a container is offered nothing", () => {
    expect(idsFor(containerRow, postgres)).toEqual([]);
  });
});

describe("rowActions on a column row", () => {
  test("a column row is offered nothing", () => {
    // The object is handed in DELIBERATELY: a resolved parent is exactly the state the refusal
    // has to survive, and passing `undefined` here would pin nothing.
    expect(idsFor(columnRow(), postgres, allHandlers(), orders)).toEqual([]);
  });

  test("a constraint row is offered nothing either (#1778)", () => {
    const row: TreeRowModel = {
      id: "constraint%3Aapp/x/table/ex",
      kind: "constraint",
      label: "ex",
      depth: 3,
      setSize: 1,
      posInSet: 1,
      path: ["app", "x", "ex"],
      constraint: { name: "ex", definition: "EXCLUDE USING gist (a WITH =)" },
    };
    expect(idsFor({ ...row, kindId: "table" }, postgres, allHandlers(), orders)).toEqual([]);
  });

  test("and still nothing where the row carries its parent's kind id", () => {
    // This is what the first line of `rowActions` is FOR, and it is the one case that can fail
    // without it. The row above misses by CONSTRUCTION, because `flattenTree` gives a column row
    // no kind id and the lookup below needs one; that is a property of how a column row is built
    // today, not a statement about this function. So the fixture here is a column row that does
    // carry one, which no walk produces and which a later change to how a column row addresses
    // itself would produce. Without the refusal it resolves the parent's kind and offers
    // "Vacuum Table" on `order_id`, with the table's status and row count drawn beside it.
    expect(idsFor({ ...columnRow(), kindId: "table" }, postgres, allHandlers(), orders)).toEqual([]);
  });

  test("the control: the rows that DO get a menu still get the same one", () => {
    // The new first line is a refusal for one row kind and must not be a refusal for any
    // other, which a bare "a column gets nothing" cannot say on its own.
    expect(idsFor(objectRow("table"), postgres)).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "generate-test-data",
      "maintenance-analyze",
      "maintenance-vacuum",
    ]);
    expect(idsFor(folderRow("table"), postgres)).toEqual(["create"]);
  });
});

describe("running an action", () => {
  test("each action hands its handler the object the row was built from", () => {
    const record: string[] = [];
    const actions = rowActions({
      row: objectRow("table"),
      object: orders,
      capabilities: postgres,
      dialect: rowOf(postgres),
      handlers: allHandlers(record),
    });
    for (const action of actions) action.run();
    expect(record).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "generate-test-data",
      "maintenance",
      "maintenance",
    ]);
  });

  test("the object itself is passed, not its label and not its path", () => {
    const seen: DatabaseObject[] = [];
    const actions = rowActions({
      row: objectRow("table"),
      object: orders,
      capabilities: postgres,
      dialect: rowOf(postgres),
      handlers: { onProfileObject: (object) => seen.push(object) },
    });
    actions[0].run();
    expect(seen).toEqual([orders]);
  });

  test("creating an object is handed the folder's container, so the table lands there (#1391)", () => {
    const seen: (readonly string[])[] = [];
    const actions = rowActions({
      row: { ...folderRow("table"), path: ["e2e_other"] },
      capabilities: postgres,
      dialect: rowOf(postgres),
      handlers: { onCreateObject: (container) => seen.push(container) },
    });
    actions[0].run();
    expect(seen).toEqual([["e2e_other"]]);
  });
});

/**
 * The one gate here that is engine-wide rather than per kind (#789 Task 20).
 *
 * A `keyspace` row of an engine whose relation rows are key-space prefixes is a prefix grouping
 * this server derived from a bounded SCAN, so it is a relation - `SCAN 0 MATCH user:* COUNT 50` addresses exactly the keys it
 * summarises - while having no object a profiler could compute statistics over. The flat
 * menu withheld Profile on that flag and nothing carried it into the object model.
 */
describe("a kind whose rows are derived groupings", () => {
  const keyspace = { id: "keyspace", role: "relation", label: "Key Pattern", labelPlural: "Key Patterns" } as const;
  const groupings = capabilitiesOf({ objectKinds: [keyspace], tablesAreDerivedGroupings: true });
  /** The same declaration WITHOUT the flag: the control that makes the assertion non-vacuous. */
  const ordinary = capabilitiesOf({ objectKinds: [keyspace] });
  const grouping: DatabaseObject = { path: ["0", "user:*"], name: "user:*", kind: "keyspace" };

  const idsFor = (capabilities: ProviderCapabilities): readonly string[] =>
    rowActions({
      row: { ...objectRow("keyspace"), path: ["0", "user:*"] },
      object: grouping,
      capabilities,
      dialect: rowOf(capabilities),
      handlers: allHandlers(),
    }).map((action) => action.id);

  test("is not offered Profile, because the row names no object to profile", () => {
    expect(idsFor(groupings)).not.toContain("profile");
  });

  test("keeps Generate Query, which the flat menu also kept: a pattern IS scannable", () => {
    expect(idsFor(groupings)).toEqual(["generate-select", "generate-code"]);
  });

  test("the same kind without the flag IS offered Profile", () => {
    expect(idsFor(ordinary)).toContain("profile");
  });
});

/**
 * The column profiler opt-out: an SQL engine whose profile scans would bill a warehouse per click declares
 * `supportsColumnProfiling: false`, and the profile entry goes; the same declaration without the field keeps it.
 */
describe("an SQL engine declaring supportsColumnProfiling false", () => {
  const declined = { ...postgres, supportsColumnProfiling: false } as ProviderCapabilities;

  test("is not offered Profile", () => {
    expect(idsFor(objectRow("table"), declined)).not.toContain("profile");
  });

  test("the same declaration without the field IS offered Profile", () => {
    expect(idsFor(objectRow("table"), postgres)).toContain("profile");
  });
});

/**
 * Browse Keys, the ONE action that opens another READING of the row rather than acting on it.
 *
 * TWO declarations and no kind id, which is what makes this a gate rather than a special case:
 * `keyScan` says the engine has a key space AND that the shell mounts a panel for it, and
 * `tablesAreDerivedGroupings` says the relation rows are prefixes a server summarised rather than
 * objects anybody named. Either fact alone is not enough, and every direction is pinned below.
 */
describe("Browse Keys is gated on the walk and on the rows being key patterns", () => {
  const keyspace = { id: "keyspace", role: "relation", label: "Key Pattern", labelPlural: "Key Patterns" } as const;
  const walk = { defaultCount: 500, maxCount: 1000 } as const;
  /** An engine whose relation rows are key-space prefixes: it walks a key space, and its rows ARE its prefixes. */
  const walking = capabilitiesOf({ objectKinds: [keyspace], tablesAreDerivedGroupings: true, keyScan: walk });
  const grouping: DatabaseObject = { path: ["0", "user:*"], name: "user:*", kind: "keyspace" };
  const groupingRow: TreeRowModel = { ...objectRow("keyspace"), path: ["0", "user:*"] };

  const idsFor = (
    capabilities: ProviderCapabilities,
    object: DatabaseObject = grouping,
    handlers: TreeRowActionHandlers = allHandlers(),
    row: TreeRowModel = groupingRow,
  ): readonly string[] =>
    rowActions({ row, object, capabilities, dialect: rowOf(capabilities), handlers }).map((action) => action.id);

  test("is offered on a key pattern of an engine that declares the walk", () => {
    expect(idsFor(walking)).toEqual(["generate-select", "generate-code", "browse-keys"]);
  });

  test("is withheld from the same rows when the engine declares no key-space walk", () => {
    // LibreDB-shaped: relation rows that are derived groupings, and no panel to show them in. The
    // item would name a destination that does not exist.
    const noWalk = capabilitiesOf({ objectKinds: [keyspace], tablesAreDerivedGroupings: true });
    expect(idsFor(noWalk)).not.toContain("browse-keys");
  });

  test("is withheld from ordinary objects even on an engine that DOES declare the walk", () => {
    // A table name is not a `MATCH` pattern: `orders` would be handed to the panel as a glob that
    // matches one key nobody meant.
    //
    // The row has to be the kind the declaration actually names. This case used to pass
    // `objectRow("keyspace")` against a declaration of `table`, so the kind lookup missed, no
    // action was ever considered, and the empty list was true for a reason that had nothing to
    // do with the gate. Resolving the row is what leaves `tablesAreDerivedGroupings` as the only
    // thing standing between a table row and Browse Keys.
    const tables = capabilitiesOf({ objectKinds: [table], keyScan: walk });
    // Asserted whole rather than with `not.toContain`, so a gate that stopped asking whether the
    // rows are derived groupings would offer a fourth item here and fail on it: a `not.toContain`
    // on an empty list is the vacuous shape this case used to have.
    expect(
      idsFor(tables, { path: ["app", "orders"], name: "orders", kind: "table" }, allHandlers(), objectRow("table")),
    ).toEqual(["generate-select", "profile", "generate-code"]);
  });

  test("is withheld from a routine row, because a routine is not a prefix", () => {
    const functions = capabilitiesOf({
      objectKinds: [keyspace, routine],
      tablesAreDerivedGroupings: true,
      keyScan: walk,
    });
    expect(
      idsFor(functions, { path: ["0", "lib"], name: "lib", kind: "function" }, allHandlers(), objectRow("function")),
    ).not.toContain("browse-keys");
  });

  test("is withheld when the shell passes no handler, which is how a shell says it cannot", () => {
    expect(idsFor(walking, grouping, {})).toEqual([]);
  });

  test("hands the handler the object the row was built from, so the pattern is the row's own name", () => {
    const seen: DatabaseObject[] = [];
    const actions = rowActions({
      row: groupingRow,
      object: grouping,
      capabilities: walking,
      dialect: rowOf(walking),
      handlers: { onBrowseKeys: (target) => seen.push(target) },
    });

    expect(actions.map((action) => action.id)).toEqual(["browse-keys"]);
    expect(actions[0].label).toBe("Browse Keys");
    actions[0].run();
    // The name VERBATIM, `*` and all: a key grouping already carries its glob, and a caller that
    // appended another would address a different set of keys.
    expect(seen).toEqual([grouping]);
    expect(seen[0].name).toBe("user:*");
  });

  /**
   * The second reason (Keys panel levels, spec 3.7): an engine that lists its key space one level at a
   * time may name the kind whose rows are the key space's first segment, a bucket, and Browse Keys is
   * offered on those rows. Still two declarations and no kind id written here: `keyScan` and its
   * `levels.rootKind`.
   */
  const bucket = { id: "bucket", role: "config", label: "Bucket", labelPlural: "Buckets" } as const;
  const objectKind = { id: "object", role: "config", label: "Object", labelPlural: "Objects" } as const;
  const levelWalk = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "none",
    levels: { rootKind: "bucket" },
  } as const;
  const store = capabilitiesOf({ objectKinds: [bucket, objectKind], keyScan: levelWalk });
  const sales: DatabaseObject = { path: ["sales"], name: "sales", kind: "bucket" };

  test("is offered on a row of the declared root kind, and on a row of no other kind", () => {
    expect(idsFor(store, sales, allHandlers(), objectRow("bucket"))).toEqual(["browse-keys"]);
    expect(
      idsFor(store, { path: ["sales"], name: "sales", kind: "object" }, allHandlers(), objectRow("object")),
    ).toEqual([]);
  });

  test("is withheld from a root-kind row when the shell passes no handler", () => {
    expect(idsFor(store, sales, {}, objectRow("bucket"))).toEqual([]);
  });

  test("is offered once on a key pattern grouping row, as today", () => {
    expect(idsFor(walking).filter((id) => id === "browse-keys")).toHaveLength(1);
  });

  test("a package engine's root kind rows offer Browse Keys", () => {
    /** A kind of the planted package model, stating the members a kind must, then `members`. */
    const kindOf = (id: string, members: Partial<ObjectKind> = {}): ObjectKind => ({
      id,
      role: "config",
      label: id,
      labelPlural: `${id}s`,
      enumeratedBy: null,
      machineNames: null,
      ...members,
    });
    /**
     * The capabilities provider-meta answers a planted package engine whose model states no container level, a kind
     * `shelf` the object tree lists, a kind `crate` only the key browser enumerates, and a prefix level walk under `/`
     * whose levels are `levels`, composed from the planted record and read after the JSON round trip.
     */
    const packaged = (levels: NonNullable<ObjectModel["keyScan"]>["levels"]): ProviderCapabilities => {
      const record = plantedRecord(plantedCapabilitiesCatalog(), PLANTED_CAPABILITY_ENGINES.plain);
      const model: ObjectModel = {
        containerLevels: [],
        containerPathShapes: "exact",
        containerNameSpelling: null,
        objectKinds: [kindOf("shelf"), kindOf("crate", { enumeratedBy: "key-browser" })],
        containersNameKinds: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
        keyScan: {
          defaultCount: 500,
          maxCount: 1000,
          separator: "/",
          cursor: "opaque",
          pattern: "prefix",
          totalScope: "none",
          levels,
        },
      };
      const composed = recordCapabilities(record, composeObjectModel(model), servedPackage(record).session);
      return JSON.parse(JSON.stringify(composed)) as ProviderCapabilities;
    };
    const name = randomUUID();
    const shelf: DatabaseObject = { path: [name], name, kind: "shelf" };
    const crate: DatabaseObject = { path: [name], name, kind: "crate" };

    const rooted = packaged({ rootKind: "shelf" });
    expect(idsFor(rooted, shelf, allHandlers(), objectRow("shelf"))).toEqual(["browse-keys"]);
    expect(idsFor(rooted, crate, allHandlers(), objectRow("crate"))).toEqual([]);
    // A walk that states levels as true names no root kind, so its rows are offered nothing, as today.
    expect(idsFor(packaged(true), shelf, allHandlers(), objectRow("shelf"))).toEqual([]);
  });

  test("is offered once when a relation kind of a grouping engine is also named as the root kind", () => {
    const planted = capabilitiesOf({
      objectKinds: [keyspace],
      tablesAreDerivedGroupings: true,
      keyScan: { ...walk, levels: { rootKind: "keyspace" } },
    });

    expect(idsFor(planted).filter((id) => id === "browse-keys")).toHaveLength(1);
  });
});

/**
 * View Source, the FIRST action whose gate is not `role === "relation"` (#789 Phase 2).
 *
 * Every other action in this file addresses ROWS, so every other gate asks the role. This one
 * addresses the definition TEXT, which is a different fact about a kind and is declared as one:
 * `hasSource` on the kind spec, read through `kindHasSource`. There is deliberately NO role
 * conjunction, and the consequence is the point rather than a side effect: a routine, a trigger,
 * a `group` kind and a `config` kind have had no row menu at all until now, so this is the item
 * that gives those rows their first one.
 *
 * The two facts are ORTHOGONAL and both directions are pinned below, because a conjunction with
 * the role would pass the routine case and fail nothing else in this file:
 *
 * - a routine that declares source is offered it, and it is the only item on that row;
 * - a relation that declares source keeps every row action it had AND gains this one, last;
 * - a relation that declares none is offered its row actions and not this one;
 * - a routine that declares none is offered nothing at all, exactly as before.
 */
describe("View Source is gated on the kind's declared source, and on nothing else", () => {
  const sourceTable = { ...table, hasSource: true, sourceLanguage: "sql" } as const;
  const sourceRoutine = { ...routine, hasSource: true, sourceLanguage: "sql" } as const;
  /** A trigger: `role: "attached"`, a kind whose rows the tree has always drawn menu-less. */
  const sourceTrigger = {
    id: "trigger",
    role: "attached",
    label: "Trigger",
    labelPlural: "Triggers",
    attachedTo: "table",
    hasSource: true,
    sourceLanguage: "sql",
  } as const;
  /** Declares nothing, and is the control for every assertion that a kind WITH source gains one. */
  const sequence = { id: "sequence", role: "group", label: "Sequence", labelPlural: "Sequences" } as const;

  const withSourceKinds = capabilitiesOf({
    objectKinds: [sourceTable, view, sourceRoutine, sourceTrigger, sequence],
    supportsInlineRowEdit: true,
    supportsTestDataGeneration: true,
  });

  const objectOf = (kindId: string): DatabaseObject => ({ path: ["app", "x"], name: "x", kind: kindId });

  test("offers View Source on a ROUTINE row, which has never had a menu at all", () => {
    expect(idsFor(objectRow("function"), withSourceKinds, allHandlers(), objectOf("function"))).toEqual([
      "view-source",
    ]);
  });

  test("offers it on an ATTACHED row too, so the gate is not a second spelling of one role", () => {
    expect(idsFor(objectRow("trigger"), withSourceKinds, allHandlers(), objectOf("trigger"))).toEqual(["view-source"]);
  });

  test("offers View Source on a relation row WITHOUT reordering anything that was there", () => {
    // LAST in the sequence. The order is asserted whole rather than with `toContain`, because
    // the reason this item is pushed last is that no existing row's menu may be reordered.
    expect(idsFor(objectRow("table"), withSourceKinds, allHandlers(), objectOf("table"))).toEqual([
      "generate-select",
      "profile",
      "generate-code",
      "generate-test-data",
      "view-source",
    ]);
  });

  test("withholds it for a kind that declares no source, whatever its role", () => {
    // A relation that declares none keeps its row actions and gains nothing, and a `group`
    // kind that declares none is still offered nothing at all.
    expect(idsFor(objectRow("view"), withSourceKinds, allHandlers(), objectOf("view"))).toEqual([
      "generate-select",
      "profile",
      "generate-code",
    ]);
    expect(idsFor(objectRow("sequence"), withSourceKinds, allHandlers(), objectOf("sequence"))).toEqual([]);
  });

  test("withholds it when the shell passes no handler, which is how a shell says it cannot", () => {
    expect(idsFor(objectRow("function"), withSourceKinds, {}, objectOf("function"))).toEqual([]);
  });

  test("hands the handler the object the row was built from, and reads its own label", () => {
    const seen: DatabaseObject[] = [];
    const object = objectOf("function");
    const actions = rowActions({
      row: objectRow("function"),
      object,
      capabilities: withSourceKinds,
      dialect: rowOf(withSourceKinds),
      handlers: { onViewSource: (target) => seen.push(target) },
    });
    expect(actions.map((action) => action.label)).toEqual(["View Source"]);
    actions[0].run();
    expect(seen).toEqual([object]);
  });

  test("a folder of a source-bearing kind is still offered nothing, because a folder has no source", () => {
    expect(
      rowActions({
        row: folderRow("function"),
        capabilities: withSourceKinds,
        dialect: rowOf(withSourceKinds),
        handlers: allHandlers(),
      }),
    ).toEqual([]);
  });
});

/**
 * The two actions whose DESTINATION speaks only some query languages (#1085).
 *
 * `POST /api/db/profile` writes SQL aggregates and nothing else, and the code generator maps
 * columns onto table and document models. A PromQL metric is a relation, and a click on it selects its series, while neither destination has anything
 * to say about it, so both items also ask the language gates in `src/lib/db/types.ts`, the
 * two the mobile menu asks too. Every negative below is paired with the same declaration in a
 * language the destination does speak, so an empty answer cannot come from a fixture that
 * lost its kind or its handlers.
 */
describe("the actions whose destination speaks only some query languages", () => {
  const metric = { id: "metric", role: "relation", label: "Metric", labelPlural: "Metrics", hasColumns: true } as const;
  const up: DatabaseObject = { path: ["up"], name: "up", kind: "metric" };
  const metricRow: TreeRowModel = { ...objectRow("metric"), path: ["up"] };

  test("a PromQL metric is offered neither Profile nor Generate Code, and keeps Generate Query", () => {
    const promql = capabilitiesOf({ queryLanguage: "promql", objectKinds: [metric] });
    expect(idsFor(metricRow, promql, allHandlers(), up)).toEqual(["generate-select"]);
  });

  test("an InfluxQL measurement is offered neither Profile nor Generate Code, and keeps Generate Query (InfluxDB spec 6.7)", () => {
    const measurement = { ...metric, id: "measurement", label: "Measurement", labelPlural: "Measurements" } as const;
    const cpu: DatabaseObject = { path: ["telegraf", "cpu"], name: "cpu", kind: "measurement" };
    const row: TreeRowModel = { ...objectRow("measurement"), path: ["telegraf", "cpu"] };
    const influxql = capabilitiesOf({ queryLanguage: "influxql", objectKinds: [measurement] });
    expect(idsFor(row, influxql, allHandlers(), cpu)).toEqual(["generate-select"]);
    // The control: the same declaration in SQL is offered both.
    const sql = capabilitiesOf({ queryLanguage: "sql", objectKinds: [measurement] });
    expect(idsFor(row, sql, allHandlers(), cpu)).toEqual(["generate-select", "profile", "generate-code"]);
  });

  test("the control: the same declaration in SQL is offered both", () => {
    const sql = capabilitiesOf({ queryLanguage: "sql", objectKinds: [metric] });
    expect(idsFor(metricRow, sql, allHandlers(), up)).toEqual(["generate-select", "profile", "generate-code"]);
  });

  test("JSON in a dialect of its own is not profiled, and still generates code", () => {
    // A JSON dialect of its own WITHOUT `tablesAreDerivedGroupings`, so the language gate is the only one
    // here that can withhold Profile.
    const ownDialect = capabilitiesOf({
      queryLanguage: "json",
      queryDialect: GENERATING_DIALECT,
      objectKinds: [table],
    });
    expect(idsFor(objectRow("table"), ownDialect)).toEqual(["generate-select", "generate-code"]);
  });

  test("the control: JSON with no dialect generates code, and is not profiled, since the route writes SQL alone", () => {
    const documentCaps = capabilitiesOf({ queryLanguage: "json", objectKinds: [table] });
    expect(idsFor(objectRow("table"), documentCaps)).toEqual(["generate-select", "generate-code"]);
    expect(idsFor(objectRow("table"), capabilitiesOf({ objectKinds: [table] }))).toContain("profile");
  });

  test("an object of a JSON engine whose dialect row withholds profiling, code and count is offered Generate Query and View Source, and nothing that profiles, models, counts or writes its rows", () => {
    // The row's offers withhold what the profile route, the generated models and a count would write for a request, and
    // the object kind takes no row writes.
    const object: DatabaseObject = { path: ["orders"], name: "orders", kind: "acmeobject" };
    const plantedRow: TreeRowModel = { ...objectRow("acmeobject"), path: ["orders"] };
    const handlers: TreeRowActionHandlers = { ...allHandlers(), onGenerateCount: () => {} };
    const idsOf = (capabilities: ProviderCapabilities, dialect: DialectOffers | null): string[] =>
      rowActions({ row: plantedRow, object, capabilities, dialect, handlers }).map((action) => action.id);

    expect(idsOf(plantedDialect, PLANTED_TEMPLATED_ROW)).toEqual(["generate-select", "view-source"]);
    // The control, in the one field under test: the same declaration with the dialect removed is
    // JSON with no dialect, which is counted and generates code, so those refusals above are the
    // dialect row's. Profile and Generate Test Data stay withheld there: the route writes SQL alone, and the object
    // kind declares no row writes.
    expect(idsOf({ ...plantedDialect, queryDialect: undefined }, null)).toEqual([
      "generate-select",
      "generate-count",
      "generate-code",
      "view-source",
    ]);
  });

  test("a key-prefix group of a derived grouping in a dialect of its own is offered Generate Query and Browse Keys, and nothing that profiles, models, counts or writes its rows", () => {
    // A planted key-value engine in `PLANTED_DIALECT`: its row withholds profiling, the code generator and the count,
    // and states no request templates, so each refusal is the row's own answer; a group's rows are derived groupings,
    // which withhold Profile and the count again; no kind takes row writes, so Generate Test Data, the one caller of
    // TestDataGenerator, is never offered; the walk is declared, so Browse Keys is; and its one maintenance operation is
    // global, never per group.
    const prefixGroup = capabilitiesOf({
      queryLanguage: "json",
      queryDialect: PLANTED_DIALECT,
      objectKinds: [
        { id: "prefix", role: "relation", label: "Key Prefix", labelPlural: "Key Prefixes", hasColumns: true },
      ],
      supportsInlineRowEdit: false,
      supportsTestDataGeneration: false,
      supportsMaintenance: true,
      maintenanceOperations: ["compact"],
      maintenanceOperationSpecs: { compact: { label: "Compact", perEntity: false, global: true } },
      tablesAreDerivedGroupings: true,
      keyScan: {
        defaultCount: 500,
        maxCount: 1000,
        separator: "/",
        cursor: "opaque",
        pattern: "prefix",
        totalScope: "walk",
      },
    });
    const prefixGroupRow: DialectOffers = {
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: true,
      generators: null,
    };
    const group: DatabaseObject = { path: ["/app/config/*"], name: "/app/config/*", kind: "prefix" };
    const groupRow: TreeRowModel = { ...objectRow("prefix"), path: ["/app/config/*"] };
    const handlers: TreeRowActionHandlers = { ...allHandlers(), onGenerateCount: () => {} };
    const idsOf = (capabilities: ProviderCapabilities, dialect: DialectOffers | null): string[] =>
      rowActions({ row: groupRow, object: group, capabilities, dialect, handlers }).map((action) => action.id);

    expect(idsOf(prefixGroup, prefixGroupRow)).toEqual(["generate-select", "browse-keys"]);
    // The control, in the one field under test: with the dialect and its row removed, the declaration is JSON with no
    // dialect, which generates code, so that refusal is the row's. Profile and the count stay withheld there, by the
    // derived grouping alone.
    expect(idsOf({ ...prefixGroup, queryDialect: undefined }, null)).toEqual([
      "generate-select",
      "generate-code",
      "browse-keys",
    ]);
  });
});

describe("rowActions and declared per-row operations (spec 3.11)", () => {
  const declared = capabilitiesOf({ objectKinds: [table, view, routine], ...SYNTHETIC_ENTITY_CAPABILITIES });
  const maintenanceIds = (ids: string[]) => ids.filter((id) => id.startsWith("maintenance-"));

  test("a relation row offers each declared operation after the provider's own, in declaration order", () => {
    expect(maintenanceIds(idsFor(objectRow("table"), declared))).toEqual([
      "maintenance-analyze",
      "maintenance-disarm",
      "maintenance-compact",
    ]);
  });

  test("each item carries the spec's label and a generic icon, and opens the maintenance page on the row's object", () => {
    const opened: DatabaseObject[] = [];
    const actions = rowActions({
      row: objectRow("table"),
      object: orders,
      capabilities: declared,
      dialect: rowOf(declared),
      handlers: { onOpenMaintenance: (object) => opened.push(object) },
    });
    const declaredItems = actions.filter((action) => ["maintenance-disarm", "maintenance-compact"].includes(action.id));

    expect(declaredItems.map((action) => action.label)).toEqual(["Release Object", "Load Object"]);
    expect(declaredItems.map((action) => action.icon)).toEqual([Wrench, Wrench]);
    for (const action of declaredItems) action.run();
    expect(opened).toEqual([orders, orders]);
  });

  test("a shell with no maintenance page, a routine row and a column row offer none of them", () => {
    expect(maintenanceIds(idsFor(objectRow("table"), declared, { onGenerateSelect: () => {} }))).toEqual([]);
    expect(maintenanceIds(idsFor(objectRow("function"), declared))).toEqual([]);
    expect(idsFor(columnRow(), declared)).toEqual([]);
  });

  test("a declared operation that names its kinds is a row item on those kinds only, as the provider's own are (#786)", () => {
    const kinded = capabilitiesOf({
      objectKinds: [table, view, routine],
      ...SYNTHETIC_ENTITY_CAPABILITIES,
      maintenanceOperationSpecs: {
        ...SYNTHETIC_ENTITY_CAPABILITIES.maintenanceOperationSpecs,
        compact: { ...SYNTHETIC_ENTITY_CAPABILITIES.maintenanceOperationSpecs.compact, kinds: ["table"] },
      },
    });

    expect(maintenanceIds(idsFor(objectRow("table"), kinded))).toEqual([
      "maintenance-analyze",
      "maintenance-disarm",
      "maintenance-compact",
    ]);
    expect(maintenanceIds(idsFor(objectRow("view"), kinded))).toEqual(["maintenance-analyze", "maintenance-disarm"]);
  });

  test("a whole-database operation outside MaintenanceType is not a row item", () => {
    expect(idsFor(objectRow("table"), declared)).not.toContain("maintenance-defragment");
  });
});

/**
 * Declared row actions (`ProviderCapabilities.rowActions`): Describe and Logs on the kinds a provider
 * names, gated by that declaration alone, the way Browse Keys reads `keyScan.levels.rootKind`.
 */
describe("rowActions: declared row actions", () => {
  const pod = { id: "pods", role: "config", label: "Pod", labelPlural: "Pods", hasSource: true } as const;
  const node = { id: "nodes", role: "config", label: "Node", labelPlural: "Nodes", hasSource: true } as const;
  const crd = {
    id: "custom-resources",
    role: "config",
    label: "Resource Type",
    labelPlural: "Custom Resources",
  } as const;
  const cluster = capabilitiesOf({
    queryLanguage: "json",
    objectKinds: [pod, node, crd],
    rowActions: [
      { id: "describe", label: "Describe", kinds: ["pods", "nodes"] },
      { id: "logs", label: "Logs", kinds: ["pods"] },
      { id: "list", label: "List", kinds: ["custom-resources"] },
    ],
  });
  const webPod: DatabaseObject = { path: ["shop", "pod/web-1"], name: "pod/web-1", kind: "pods" };

  test("each kind offers the actions that name it, last and in declaration order", () => {
    expect(idsFor(objectRow("pods"), cluster, allHandlers(), webPod)).toEqual([
      "view-source",
      "row-action:describe",
      "row-action:logs",
    ]);
    expect(idsFor(objectRow("nodes"), cluster, allHandlers(), webPod)).toEqual(["view-source", "row-action:describe"]);
    expect(idsFor(objectRow("custom-resources"), cluster, allHandlers(), webPod)).toEqual(["row-action:list"]);
  });

  test("an item carries the declared label and hands the shell the object and the action id", () => {
    const ran: [DatabaseObject, string][] = [];
    const actions = rowActions({
      row: objectRow("pods"),
      object: webPod,
      capabilities: cluster,
      dialect: rowOf(cluster),
      handlers: { onRowAction: (object, actionId) => ran.push([object, actionId]) },
    });
    expect(actions.map((action) => action.label)).toEqual(["Describe", "Logs"]);
    for (const action of actions) action.run();
    expect(ran).toEqual([
      [webPod, "describe"],
      [webPod, "logs"],
    ]);
  });

  test("a shell that cannot run a tab is offered none, and neither is a folder, a group or a container row", () => {
    expect(idsFor(objectRow("pods"), cluster, { onViewSource: () => {} }, webPod)).toEqual(["view-source"]);
    expect(idsFor(folderRow("pods"), cluster)).toEqual([]);
    expect(
      idsFor({ ...containerRow, id: "group%3Ashop/workloads", kind: "group", label: "Workloads" }, cluster),
    ).toEqual([]);
    expect(idsFor(containerRow, cluster)).toEqual([]);
  });

  test("an engine that declares no row actions offers none, whatever the shell can do", () => {
    expect(idsFor(objectRow("table"), postgres).filter((id) => id.startsWith("row-action:"))).toEqual([]);
  });
});

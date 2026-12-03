/**
 * etcd's row menu case: describe "the actions whose destination speaks only some query languages" > "an etcd key-prefix
 * group is offered Generate Command and Browse Keys, and nothing that profiles, models, counts or writes its rows
 * (#1089)", moved out of the shared test tests/unit/components/object-tree-row-actions.test.ts with its title, describe
 * path, inputs and assertions kept, and with that file's `rowOf`, `allHandlers`, `objectRow` and `idsFor` copied as it
 * writes them. The rule stays in that file on a planted engine of the same shape: "a key-prefix group of a derived
 * grouping in a dialect of its own is offered Generate Query and Browse Keys, and nothing that profiles, models, counts
 * or writes its rows". etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { describe, test, expect } from "bun:test";
import { rowActions, type TreeRowActionHandlers } from "@/components/object-tree/row-actions";
import type { TreeRowModel } from "@/components/object-tree/flatten";
import { EtcdProvider } from "@/lib/db/providers/keyvalue/etcd/index";
import type { DatabaseObject, DialectOffers, ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";

/**
 * The dialect row the engine these capabilities describe states in its catalog entry: Studio's bundled row of the
 * dialect they name, or none. Every fixture handed here describes a bundled engine, whose entry states exactly that
 * row.
 */
function rowOf(capabilities: ProviderCapabilities): DialectOffers | null {
  const dialect = capabilities.queryDialect;
  if (dialect === undefined) return null;
  if (!Object.hasOwn(QUERY_DIALECTS, dialect)) {
    throw new Error(`the fixture names the dialect ${dialect}, which no bundled engine's row states`);
  }
  return QUERY_DIALECTS[dialect as keyof typeof QUERY_DIALECTS];
}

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

describe("the actions whose destination speaks only some query languages", () => {
  test("an etcd key-prefix group is offered Generate Command and Browse Keys, and nothing that profiles, models, counts or writes its rows (#1089)", () => {
    // The provider's own declaration (#1089, section 6.2): its text is an etcdctl command, which the profile
    // route builds no statement in; a group's columns are a get row's fixed shape, which no model is written
    // over; a declared dialect and a derived grouping each withhold the count; no etcd kind takes row writes,
    // so Generate Test Data, the one caller of TestDataGenerator, is never offered; and its three maintenance
    // operations are global, never per group.
    const etcd = new EtcdProvider({
      id: "etcd-row-actions",
      name: "etcd",
      type: "etcd",
      host: "127.0.0.1",
      port: 2379,
      createdAt: new Date(0),
    }).getCapabilities();
    const group: DatabaseObject = { path: ["/app/config/*"], name: "/app/config/*", kind: "prefix" };
    const groupRow: TreeRowModel = { ...objectRow("prefix"), path: ["/app/config/*"] };
    const handlers: TreeRowActionHandlers = { ...allHandlers(), onGenerateCount: () => {} };

    expect(idsFor(groupRow, etcd, handlers, group)).toEqual(["generate-select", "browse-keys"]);
    // The control, in the one field under test: with the dialect removed, the declaration is MongoDB's JSON,
    // which generates code, so that refusal is the dialect's. Profile and the count stay withheld there, by
    // the derived grouping alone.
    expect(idsFor(groupRow, { ...etcd, queryDialect: undefined }, handlers, group)).toEqual([
      "generate-select",
      "generate-code",
      "browse-keys",
    ]);
  });
});

import { describe, expect, test } from "bun:test";
import { relationNotes } from "@/lib/agent/context/relation-notes";
import { tableNames } from "@/lib/agent/context/tables";
import type { AgentContextSnapshot, AgentInventoryObject } from "@/lib/agent/types";
import { smallSchema, snapshotOf } from "../../../../helpers/schema-ranking";

const NOUN = { singular: "collection", plural: "collections" };
const notesOf = (snapshot: AgentContextSnapshot, engineDeclares?: boolean): readonly string[] =>
  relationNotes(snapshot, tableNames(snapshot), NOUN, engineDeclares);

const lines = (...keys: NonNullable<AgentInventoryObject["foreignKeys"]>): AgentInventoryObject => ({
  name: "public.lines",
  kind: "table",
  columns: [],
  indexes: [],
  foreignKeys: keys,
});

describe("what the lines of a schema cannot say about its foreign keys", () => {
  test("keys whose tables are known need no note", () => {
    expect(notesOf(smallSchema("users; id bigint pk", "orders; user_id bigint > users.id"))).toEqual([]);
  });

  test("an engine that declares none is said to declare none, in its own noun", () => {
    const [note, ...rest] = notesOf(smallSchema("users; id bigint pk"), false);
    expect(note).toStartWith(
      "This engine does not declare foreign keys, so none is shown. What relates these collections",
    );
    expect(rest).toEqual([]);
  });

  test("a list with no key in it is not a schema without keys", () => {
    for (const engineDeclares of [true, undefined]) {
      const [note, ...rest] = notesOf(smallSchema("users; id bigint pk"), engineDeclares);
      expect(note).toStartWith("No foreign key was read, and that is not the same as there being none");
      expect(rest).toEqual([]);
    }
  });

  test("a refused key read is left to the note of that read", () => {
    const refused = {
      ...smallSchema("users; id bigint pk"),
      unreadCatalogParts: [{ part: "foreign-keys", reason: "x" }],
    };
    expect(notesOf(refused as AgentContextSnapshot, true)).toEqual([]);
  });

  test("keys to a table the inventory does not hold are counted", () => {
    const one = smallSchema("orders; user_id bigint > people.id");
    expect(notesOf(one)).toEqual(["1 foreign key in this inventory refers to a collection that it does not hold."]);
    const two = smallSchema("orders; user_id bigint > people.id; shop_id bigint > shops.id");
    expect(notesOf(two)).toEqual(["2 foreign keys in this inventory refer to a collection that it does not hold."]);
  });

  test("a key to a name that two tables have is counted, not guessed", () => {
    const table = (name: string): AgentInventoryObject => ({ name, kind: "table", columns: [], indexes: [] });
    const twice = snapshotOf([
      table("north.users"),
      table("south.users"),
      lines({ columnName: "user_id", referencedTable: "users", referencedColumn: "id" }),
    ]);
    expect(notesOf(twice)).toEqual([
      "1 foreign key in this inventory refers to a name that more than one collection has, and this run cannot say which one is meant.",
    ]);
  });

  test("a key of several columns that arrived with every pair is said not to be paired", () => {
    const orders: AgentInventoryObject = { name: "public.orders", kind: "table", columns: [], indexes: [] };
    const key = (columnName: string, referencedColumn: string) => ({
      columnName,
      referencedTable: "public.orders",
      referencedColumn,
    });
    const crossed = snapshotOf([orders, lines(key("a", "x"), key("a", "y"), key("b", "x"), key("b", "y"))]);
    expect(notesOf(crossed)).toEqual([
      "Where one column refers to several columns of the same collection, the key has several columns and this inventory cannot pair them: do not state which column joins which.",
    ]);
    expect(notesOf(snapshotOf([orders, lines(key("a", "x"), key("b", "y"))]))).toEqual([]);
    // Read twice, the same pair is still one pair.
    expect(notesOf(snapshotOf([orders, lines(key("a", "x"), key("a", "x"))]))).toEqual([]);
  });
});

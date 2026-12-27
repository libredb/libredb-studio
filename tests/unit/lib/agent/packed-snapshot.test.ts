/** The objects of a snapshot as a run's record keeps them: one text that gives back exactly what went in. */
import { describe, expect, test } from "bun:test";
import { packSnapshot, unpackSnapshot } from "@/lib/agent/packed-snapshot";
import { AgentStateError } from "@/lib/agent/state-guard";
import type { AgentContextSnapshot, AgentInventoryObject } from "@/lib/agent/types";

const column = (name: string) => ({ name, type: "integer", nullable: false, isPrimary: false });

const snapshotOf = (objects: readonly AgentInventoryObject[]): AgentContextSnapshot => ({
  objects,
  kinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
  truncated: { limit: 3, reason: "inventory limit reached" },
  leftOut: { containers: [{ kinds: [{ label: "Table", labelPlural: "Tables", count: 9, held: 6 }] }] },
  unreadParts: [{ read: "count", reason: "permission denied" }],
  defaultContainer: ["public"],
  connectionId: "conn-1",
  fingerprint: "ctx_1",
  capturedAtMs: 7,
  readVia: "provider-inventory",
});

/** Names a line or a JSON text could break on, the last one no valid UTF-8. */
const NAMES = ["two\nlines", 'a "quoted" name', "emoji \u{1F600}", "lone \uD83D surrogate", "\u2028", ""];

describe("a packed snapshot", () => {
  test("gives back every field of every object, whatever a name holds", async () => {
    const snapshot = snapshotOf([
      ...NAMES.map((name) => ({ name, columns: [column(name)], indexes: [] })),
      {
        name: "crm.orders",
        label: "orders",
        path: ["crm", "orders"],
        kind: "table",
        columns: [{ ...column("id"), isPrimary: true, defaultValue: "0" }],
        indexes: [{ name: "orders_pkey", unique: true, columns: ["id"] }],
        foreignKeys: [{ columnName: "id", referencedTable: "crm.items", referencedColumn: "id" }],
        rowCount: 12,
        size: "8 kB",
      },
      { name: "keys:*", columns: [], indexes: { unavailable: "not read" }, partlyReadable: true },
      { name: "crm.ledger", kind: "table", columns: [], indexes: [], columnsUnread: true },
    ]);

    const packed = await packSnapshot(snapshot);

    const { objects, ...reading } = snapshot;
    expect(packed).toEqual({ ...reading, objects: { count: objects.length, deflated: expect.any(String) } });
    // Strictly, so an absent field does not come back as an undefined one.
    const read = await unpackSnapshot(packed);
    expect(read).toStrictEqual(snapshot);
    expect(JSON.stringify(read)).toBe(JSON.stringify(snapshot));
  });

  test("holds none, and more than one slice", async () => {
    for (const count of [0, 1, 100, 101, 250]) {
      const objects = Array.from({ length: count }, (_, at) => ({ name: `t${at}`, columns: [], indexes: [] }));
      const packed = await packSnapshot(snapshotOf(objects));
      expect(packed.objects.count).toBe(count);
      expect((await unpackSnapshot(packed)).objects).toStrictEqual(objects);
    }
  });

  test("reads back an object whose line arrives in many pieces", async () => {
    const objects = ["a", "\u6ce8".repeat(300_000), "b"].map((name) => ({ name, columns: [], indexes: [] }));
    expect((await unpackSnapshot(await packSnapshot(snapshotOf(objects)))).objects).toStrictEqual(objects);
  });

  test("is refused where an object holds what no record may, by the path of the value", async () => {
    const objects = Array.from({ length: 150 }, (_, at) => ({ name: `t${at}`, columns: [], indexes: [] }));
    const holding = [...objects, { name: "t150", columns: [{ ...column("id"), rows: [] }], indexes: [] }];

    const refused = await packSnapshot(snapshotOf(holding)).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(AgentStateError);
    expect(refused).toMatchObject({ reasonCode: "RAW_RESULT_SET", path: "snapshot.objects[150].columns[0].rows" });
  });

  test("is under a tenth of the plain text of a wide schema", async () => {
    const types = ["integer", "nvarchar(255)", "datetime2", "decimal(18,2)", "bit"];
    const objects = Array.from({ length: 1_000 }, (_, table) => ({
      name: `erp.table_${table}`,
      path: ["erp", `table_${table}`],
      kind: "table",
      columns: Array.from({ length: 60 }, (_column, at) => ({
        ...column(`${["customer", "order", "invoice", "stock"][(table + at) % 4]}_field_${at}`),
        type: types[(table * at) % types.length],
      })),
      indexes: [{ name: `table_${table}_pkey`, unique: true, columns: ["customer_field_0"] }],
      foreignKeys: [],
    }));
    const snapshot = snapshotOf(objects);

    const packed = await packSnapshot(snapshot);

    expect(JSON.stringify(packed).length).toBeLessThan(JSON.stringify(snapshot).length / 10);
  });

  test("throws where its text was damaged", async () => {
    const objects = Array.from({ length: 50 }, (_, at) => ({ name: `t${at}`, columns: [], indexes: [] }));
    const packed = await packSnapshot(snapshotOf(objects));
    const { deflated } = packed.objects;
    for (const damaged of [deflated.slice(0, deflated.length / 2), "", `AAAA${deflated.slice(4)}`]) {
      const read = unpackSnapshot({ ...packed, objects: { count: 50, deflated: damaged } });
      expect(await read.then(() => "read").catch(() => "refused")).toBe("refused");
    }
    await expect(unpackSnapshot({ ...packed, objects: { count: 51, deflated } })).rejects.toThrow(
      "the packed schema holds 50 whole objects and names 51",
    );
  });
});

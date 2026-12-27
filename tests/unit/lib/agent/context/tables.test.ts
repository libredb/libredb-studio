import { describe, expect, test } from "bun:test";
import { tokenWeight } from "@/lib/agent/context/estimate";
import { shortType, tableLines } from "@/lib/agent/context/table-line";
import { tableNames } from "@/lib/agent/context/tables";
import type { AgentInventory, AgentInventoryObject } from "@/lib/agent/types";

const table = (path: readonly string[] | string, more: Partial<AgentInventoryObject> = {}): AgentInventoryObject => ({
  name: typeof path === "string" ? path : path.join("."),
  ...(typeof path === "string" ? {} : { path }),
  columns: [],
  indexes: [],
  ...more,
});

const shown = (inventory: AgentInventory) => inventory.objects.map((object) => tableNames(inventory).shown(object));

describe("how a table is called", () => {
  test("without its container where one container holds every table", () => {
    const inventory = { objects: [table("public.orders"), table("public.Order Details")] };
    expect(shown(inventory)).toEqual(["orders", '"Order Details"']);
    expect(tableNames(inventory).home).toBe("public");
  });

  test("whole where several do and none is known to be the session's", () => {
    const inventory = { objects: [table("public.orders"), table("sales.Order Details")] };
    expect(shown(inventory)).toEqual(["public.orders", 'sales."Order Details"']);
    expect(tableNames(inventory).home).toBeUndefined();
  });

  test("without the session's own container, and with any other", () => {
    const inventory = {
      objects: [table(["shop", "sales", "orders"]), table(["shop", "archive", "orders"])],
      defaultContainer: ["shop", "sales"],
    };
    expect(shown(inventory)).toEqual(["orders", "shop.archive.orders"]);
    expect(tableNames(inventory).home).toBe("shop.sales");
  });

  test("whole where the question covers one container only, because the session can be in another one", () => {
    const inventory = { objects: [table("erp.invoice")], onlyIn: [["erp"]] };
    expect(shown(inventory)).toEqual(["erp.invoice"]);
    expect(tableNames(inventory).home).toBeUndefined();
    expect(tableNames({ ...inventory, defaultContainer: ["erp"] }).home).toBe("erp");
  });

  test("no container is named where the engine has none, or where nothing sits in the session's own", () => {
    expect(tableNames({ objects: [table(["orders"])], defaultContainer: [] }).home).toBeUndefined();
    expect(tableNames({ objects: [table("sales.orders")], defaultContainer: ["public"] }).home).toBeUndefined();
  });

  test("as the engine spells it where its spelling is not the dotted path", () => {
    const object = table(["dbo", "Order Details"], { name: "dbo.[Order Details]" });
    const inventory = { objects: [object], defaultContainer: ["dbo"] };
    expect(shown(inventory)).toEqual(["dbo.[Order Details]"]);
    expect(tableNames(inventory).resolve("dbo.[Order Details]")).toEqual({ kind: "resolved", object });
  });
});

describe("which table a name means", () => {
  const own = table(["public", "orders"]);
  const other = table(["sales", "orders"]);
  const details = table(["sales", "order details"]);
  const inventory = { objects: [own, other, details], defaultContainer: ["public"] };
  const names = tableNames(inventory);

  test("every name as it is shown is found again", () => {
    for (const object of inventory.objects) {
      expect(names.resolve(names.shown(object))).toEqual({ kind: "resolved", object });
    }
  });

  test("a foreign key is read from the container of the table that declares it, by its path where it has one", () => {
    const key = { columnName: "order_id", referencedTable: "orders", referencedColumn: "id" };
    expect(names.target(details, key)).toBe(other);
    expect(names.target(details, { ...key, referencedPath: ["public", "orders"] })).toBe(own);
    expect(names.target(details, { ...key, referencedTable: "gone" })).toBeUndefined();
  });

  test("a foreign key that spells its table as the engine does is found by that spelling", () => {
    const spelled = table(["dbo", "Order Details"], { name: "dbo.[Order Details]" });
    const lines = table(["dbo", "lines"]);
    const found = tableNames({ objects: [spelled, lines] }).target(lines, {
      columnName: "order_id",
      referencedTable: "dbo.[Order Details]",
      referencedColumn: "id",
    });
    expect(found).toBe(spelled);
  });
});

describe("shortType", () => {
  test.each([
    ["character varying(255)", "varchar"],
    ["CHARACTER VARYING", "varchar"],
    ["character(2)", "char"],
    ["timestamp with time zone", "timestamptz"],
    ["timestamp(6) without time zone", "timestamp"],
    ["time with time zone", "timetz"],
    ["double precision", "float8"],
    ["bigint[]", "int8[]"],
    ["bigint unsigned", "int8 unsigned"],
    ["integer", "int"],
    ["numeric(18, 2)", "numeric"],
    ["numeric(18,2)", "numeric"],
    ["characteristic", "characteristic"],
    ["LowCardinality(String)", "LowCardinality(String)"],
    ["enum('a','b')", "enum('a','b')"],
    ["", ""],
  ])("%p is %p", (type, short) => {
    expect(shortType(type)).toBe(short);
  });
});

describe("a line", () => {
  const lines = (object: AgentInventoryObject) => {
    const inventory = { objects: [object] };
    return tableLines(inventory, tableNames(inventory));
  };
  const values = `enum(${Array.from({ length: 60 }, (_, at) => `'value ${at}'`).join(",")})`;
  const object = table(["orders"], {
    columns: [
      { name: "state", type: values, nullable: true, isPrimary: false },
      { name: "note", type: "", nullable: true, isPrimary: false },
    ],
  });

  test("cuts a very long type, and gives it whole beside the indexes", () => {
    const short = lines(object).whole(object, { types: true, indexes: false });
    expect(short).toBe(`orders(state ${values.slice(0, 80)}..., note)`);
    expect(lines(object).whole(object, { types: true, indexes: true })).toBe(
      `orders(state ${values}, note); no indexes`,
    );
  });

  test("that does not fit is passed over, and a smaller one after it still gets its place", () => {
    const large = Array.from({ length: 5 }, (_, at) => table([`large_${"x".repeat(60)}${at}`]));
    const small = table(["small"]);
    const inventory = { objects: [...large, small] };
    const all = tableLines(inventory, tableNames(inventory));
    const form = { types: true, indexes: false };
    // Room for four large lines and a small one.
    const weight = 4 * (tokenWeight(all.whole(large[0], form)) + 4) + tokenWeight(all.whole(small, form)) + 4;
    expect(all.fill(inventory.objects, form, new Set(), weight).described).toEqual([...large.slice(0, 4), small]);
  });

  test("shortened keeps the columns the question names before the leading ones", () => {
    const wide = table(["wide"], {
      columns: ["alpha", "bravo", "delta", "gamma", "sigma"].map((name) => ({
        name,
        type: "int",
        nullable: true,
        isPrimary: name === "gamma",
      })),
    });
    const form = { types: false, indexes: false };
    const weight = tokenWeight("wide(alpha, gamma, sigma, and 5 more columns)");
    expect(lines(wide).shortened(wide, form, new Set(["sigma"]), weight)).toBe(
      "wide(alpha, gamma, sigma, and 2 more columns)",
    );
  });

  test("shortened by one column says so in the singular, and by none says nothing", () => {
    const form = { types: false, indexes: false };
    expect(lines(object).shortened(object, form, new Set(["note"]), 160)).toBe("orders(note, and 1 more column)");
    expect(lines(object).shortened(object, form, new Set(), 10_000)).toBe("orders(state, note)");
  });
});

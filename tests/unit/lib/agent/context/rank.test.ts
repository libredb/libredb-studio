import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { weightWithin } from "@/lib/agent/context/estimate";
import { questionWords, rankTables, splitWords, type RankedQuestion } from "@/lib/agent/context/rank";
import { tableLines } from "@/lib/agent/context/table-line";
import { tableNames } from "@/lib/agent/context/tables";
import type { AgentContextSnapshot } from "@/lib/agent/types";
import { platformTimeoutMs } from "../../../../helpers/platform-timeout";
import { rankingQuestions, rankingSchema, smallSchema } from "../../../../helpers/schema-ranking";

// Ranking 1,173 tables takes up to a second here for one test, and CI's runner needs four times that.
setDefaultTimeout(platformTimeoutMs(40_000));

const LINE_FORM = { types: true, indexes: false };

const order = (snapshot: AgentContextSnapshot, question: RankedQuestion | string, forced?: readonly string[]) => {
  const ranked = rankTables(snapshot, typeof question === "string" ? { text: question } : question, forced);
  return ranked.tables.map((table) => table.name.replace("public.", ""));
};

/** The questions whose every needed table has a line when the lines may take `tokens`. */
function answered(name: "gitlab" | "ofbiz", language: string, tokens: number): readonly string[] {
  const schema = rankingSchema(name);
  const lines = tableLines(schema, tableNames(schema));
  return rankingQuestions(name)
    .filter((entry) => entry.language === language)
    .filter((entry) => {
      const question = { text: entry.question };
      const words = new Set(questionWords(question).keys());
      const filled = lines.fill(rankTables(schema, question).tables, LINE_FORM, words, weightWithin(tokens));
      const shown = new Set(filled.described.map((table) => table.name));
      return entry.tables.every((either) => either.some((table) => shown.has(`public.${table}`)));
    })
    .map((entry) => entry.id);
}

describe("splitWords", () => {
  test.each([
    ["merge_requests", ["merge", "request"]],
    ["OrderItem", ["order", "item"]],
    ["ORDER-ITEM", ["order", "item"]],
    ["HTTPServerLog", ["http", "server", "log"]],
    ["the URLs of x509 keys", ["the", "url", "of", "509", "key"]],
    ["IDs", ["id"]],
    ["tag_ids", ["tag", "id"]],
    ["bus", ["bus"]],
    ["issue'su", ["issue", "su"]],
    ["Proje üyelerini", ["proje", "uyelerini"]],
    ["İŞLER ısı", ["isler", "isi"]],
    ["Straßen Łódź Ørsted Đuro", ["strassen", "lodz", "orsted", "duro"]],
    ["", []],
  ])("%p", (text, words) => {
    expect(splitWords(text)).toEqual(words);
  });

  test.each([
    ["categories", "category"],
    ["issues", "issue"],
    ["releases", "release"],
    ["addresses", "address"],
    ["statuses", "status"],
    ["branches", "branch"],
    ["boxes", "box"],
    ["caches", "cache"],
    ["movies", "movie"],
    ["cookies", "cookie"],
    ["ties", "tie"],
  ])("%s and %s are one word", (many, one) => {
    expect(splitWords(many)).toEqual(splitWords(one));
  });

  test("scripts written without spaces are pairs of characters, and a single one stays", () => {
    expect(splitWords("商品の在庫")).toEqual(["商品", "品の", "の在", "在庫"]);
    expect(splitWords("サーバー")).toEqual(["サー", "ーハ", "ハー"]);
    expect(splitWords("주문 내역")).toEqual(["주문", "내역"]);
    expect(splitWords("人")).toEqual(["人"]);
    expect(splitWords("issue数")).toEqual(["issue", "数"]);
  });

  test("another script without Latin letters is split at its spaces", () => {
    expect(splitWords("Какие заказы")).toEqual(["какие", "заказы"]);
  });
});

describe("the questions about GitLab's schema, which the weights were chosen on", () => {
  test("at the 3,277 tokens a window of 32K leaves for lines", () => {
    expect(answered("gitlab", "English", 3_277).length).toBeGreaterThanOrEqual(11);
    expect(answered("gitlab", "Turkish", 3_277).length).toBeGreaterThanOrEqual(5);
  });

  test("at the 13,400 tokens a window of 100K leaves for lines", () => {
    expect(answered("gitlab", "English", 13_400)).toHaveLength(12);
    expect(answered("gitlab", "Turkish", 13_400).length).toBeGreaterThanOrEqual(7);
  });
});

/** What was measured the first time the ranking ran on this schema. The weights are not changed to raise it. */
describe("the questions about Apache OFBiz's schema, which no weight was chosen on", () => {
  test("English", () => {
    expect(answered("ofbiz", "English", 3_277).length).toBeGreaterThanOrEqual(7);
    expect(answered("ofbiz", "English", 13_400).length).toBeGreaterThanOrEqual(8);
  });

  test("Japanese finds the central tables only, because no name of the schema is Japanese", () => {
    expect(answered("ofbiz", "Japanese", 13_400).length).toBeGreaterThanOrEqual(3);
  });
});

describe("rankTables", () => {
  const shop = smallSchema(
    "customers; id int pk; name text",
    "orders; id int pk; customer_id int > customers.id; placed_at date",
    "order_items; order_id int pk > orders.id; product_id int pk > products.id; quantity int",
    "products; id int pk; title text",
    "warehouses; id int pk; city text",
  );

  test("a word in the name counts more than one in a column", () => {
    const schema = smallSchema(
      "audits; id int; invoice text",
      "invoices; id int; total int",
      "zones; id int; code int",
    );
    expect(order(schema, "invoice totals per month")).toEqual(["invoices", "audits", "zones"]);
  });

  test("tables whose columns were not read do not make the others look wide", () => {
    const { objects, ...schema } = smallSchema(
      "audits; id int; invoice text; amount int; region text",
      "ledgers; id int; code int; city text; note text",
      ...Array.from({ length: 40 }, (_, at) => `zones_${at}`),
    );
    const unread = objects.map((table) =>
      table.columns.length > 0 ? table : { ...table, columnsUnread: true as const },
    );
    // Three words in its columns outweigh one in a name, as they do where the two tables stand alone.
    for (const held of [objects.slice(0, 2), unread]) {
      const ranked = order({ ...schema, objects: held }, "invoice amount by region and ledger");
      expect(ranked.slice(0, 2)).toEqual(["audits", "ledgers"]);
    }
  });

  test("a table that joins two good ones comes before one that no word and no key leads to", () => {
    const ranked = order(shop, "Which customer bought which product?");
    expect(ranked.indexOf("orders")).toBeLessThan(ranked.indexOf("warehouses"));
    expect(ranked.at(-1)).toBe("warehouses");
  });

  test("a table named exactly in the question comes first, with or without its container and in any case", () => {
    expect(order(shop, "What does ORDER_ITEMS hold for products?")[0]).toBe("order_items");
    expect(order(shop, "public.warehouses beside products and orders").slice(0, 3).toSorted()).toEqual([
      "orders",
      "products",
      "warehouses",
    ]);
  });

  test("the tables of earlier statements come next, and a name nothing resolves to is passed over", () => {
    expect(order(shop, "And only from products?", ["warehouses", "gone"]).slice(0, 2)).toEqual([
      "products",
      "warehouses",
    ]);
  });

  test("a table in an attached statement, or attached itself, counts as named in the question", () => {
    const attached = (texts: readonly string[], tables: readonly string[]) =>
      rankTables(shop, { text: "Why is this slow?", attached: { texts, tables } }, ["products"]);
    const statement = attached(["select city from public.warehouses where id = 1"], []);
    expect(statement.tables[0]?.name).toBe("public.warehouses");
    expect([...statement.matched].map(({ name }) => name)).toEqual(["public.warehouses"]);
    expect(attached([], ["public.order_items"]).tables[0]?.name).toBe("public.order_items");
    // The words of a statement are not words of the question: "city" matches nothing by itself.
    expect(attached(["select city"], ["gone"]).matched.size).toBe(0);
  });

  test("the words of the previous question count half", () => {
    expect(questionWords({ text: "only the open orders", previous: "orders of each customer" })).toEqual(
      new Map([
        ["order", 1],
        ["customer", 0.5],
        ["only", 1],
        ["open", 1],
      ]),
    );
    const schema = smallSchema("cats; id int", "dogs; id int", "owls; id int");
    expect(order(schema, { text: "a dog", previous: "every cat" })).toEqual(["dogs", "cats", "owls"]);
  });

  test("the words of a search are all used, those of a question are not", () => {
    expect([...questionWords({ text: "total number" }).keys()]).toEqual([]);
    expect([...questionWords({ text: "total number", search: true }).keys()]).toEqual(["total", "number"]);
  });

  test("without a match the tables most others refer to come first, then the names in order", () => {
    const ranked = rankTables(shop, { text: "depo" });
    expect(ranked.matched.size).toBe(0);
    expect(ranked.tables.map((table) => table.name.replace("public.", ""))).toEqual([
      "customers",
      "orders",
      "products",
      "order_items",
      "warehouses",
    ]);
  });

  test("a key of several columns is one reference, two keys to one table are two", () => {
    const schema = smallSchema(
      "a; id int; part int",
      "b; id int",
      "c; a_id int > a.id; a_part int > a.part",
      "d; first int > b.id; second int > b.id",
    );
    expect(order(schema, "x")[0]).toBe("b");
  });

  test("a key of two columns that a reading pairs every way is one reference, and two such keys are two", () => {
    const every = "> z.id > z.part";
    const tables = ["z; id int; part int", "b; id int", "d; one int > b.id"];
    const one = smallSchema(...tables, `c; p int ${every}; q int ${every}`);
    expect(order(one, "x").slice(0, 2)).toEqual(["b", "z"]);
    const two = smallSchema(...tables, `c; p int ${every}; q int ${every}; r int ${every}; s int ${every}`);
    expect(order(two, "x").slice(0, 2)).toEqual(["z", "b"]);
  });

  test("a table that refers to itself gains nothing by it", () => {
    const schema = smallSchema("b; id int; parent int > b.id; other int > b.id", "a; id int");
    expect(order(schema, "x")).toEqual(["a", "b"]);
  });

  test("the order does not depend on the order the tables were read in", () => {
    const schema = rankingSchema("ofbiz");
    const reversed = { ...schema, objects: schema.objects.toReversed() };
    expect(order(reversed, "Which invoices are overdue?")).toEqual(order(schema, "Which invoices are overdue?"));
  });

  test("two objects of one name have one order, by their kind and then by their address", () => {
    const base = smallSchema("users; id int").objects[0];
    const objects = [
      { ...base, name: "a.b", path: ["a", "b"] },
      { ...base, name: "a.b", path: ["a.b"] },
      { ...base, name: "a.b", path: ["a", "b"], kind: "function" },
    ];
    const orderOf = (list: typeof objects) =>
      rankTables({ objects: list }, { text: "x" }).tables.map((table) => objects.indexOf(table as (typeof objects)[0]));
    expect(orderOf(objects)).toEqual(orderOf(objects.toReversed()));
    expect(orderOf(objects)[0]).toBe(2);
  });

  test("whether any table is referred to is said", () => {
    expect(rankTables(shop, { text: "x" }).anyReference).toBe(true);
    expect(rankTables(smallSchema("a; id int; up int > a.id; gone int > z.id"), { text: "x" }).anyReference).toBe(
      false,
    );
  });

  test("names of a script without spaces are found by a question in it", () => {
    const schema = smallSchema("商品; 番号 int; 名称 text", "注文明細; 商品番号 int; 数量 int", "倉庫; 番号 int");
    expect(order(schema, "先月の注文はいくつですか？")[0]).toBe("注文明細");
    expect(rankTables(schema, { text: "倉庫ごとの数" }).tables[0].name).toBe("public.倉庫");
  });
});

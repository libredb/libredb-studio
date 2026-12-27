import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { contextBudget } from "@/lib/agent/context/budget";
import { weightWithin } from "@/lib/agent/context/estimate";
import { questionWords, rankTables, splitWords, type RankedQuestion } from "@/lib/agent/context/rank";
import { schemaBlock } from "@/lib/agent/context/schema-block";
import { tableLines } from "@/lib/agent/context/table-line";
import { tableNames } from "@/lib/agent/context/tables";
import type { AgentContextSnapshot } from "@/lib/agent/types";
import { platformTimeoutMs } from "../../../../helpers/platform-timeout";
import { placedIn, rankingQuestions, rankingSchema, smallSchema, snapshotOf } from "../../../../helpers/schema-ranking";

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

/**
 * What was measured the first time the ranking ran on this schema. The weights are not changed to raise it. The factor
 * of a named container is the one number that was chosen on these questions, and none of them names one here.
 */
describe("the questions about Apache OFBiz's schema, which no weight of the words was chosen on", () => {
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

describe("a container the question names", () => {
  /** The same tables in each container, a container written with a dot between its levels. */
  const inEach = (containers: readonly string[], ...tables: readonly string[]) =>
    snapshotOf(containers.flatMap((container) => placedIn(smallSchema(...tables), ...container.split("."))));
  const INVOICES = "invoices; id int; paid_at date";

  test("its table comes before one of the same name elsewhere", () => {
    const schema = inEach(["crm", "erp", "ods"], INVOICES);
    expect(order(schema, "which invoices are unpaid?")).toEqual(["crm.invoices", "erp.invoices", "ods.invoices"]);
    expect(order(schema, "In ERP: which invoices are unpaid?")).toEqual([
      "erp.invoices",
      "crm.invoices",
      "ods.invoices",
    ]);
  });

  test("it decides between tables that match, and does not put its other tables before a match", () => {
    const schema = inEach(["crm", "erp"], INVOICES, "zones; id int");
    expect(order(schema, "each invoice in erp")).toEqual(["erp.invoices", "crm.invoices", "erp.zones", "crm.zones"]);
  });

  test("what the foreign keys add to a table counts twice with it", () => {
    const schema = inEach(
      ["crm", "erp"],
      INVOICES,
      "invoice_lines; invoice_id int > invoices.id; part_id int > parts.id",
      "parts; id int",
    );
    const ranked = order(schema, "invoices in erp");
    expect(ranked.indexOf("erp.parts")).toBeLessThan(ranked.indexOf("crm.parts"));
  });

  test("each level that is named counts", () => {
    const schema = inEach(["Archive.crm", "Archive.erp", "Sales.crm", "Sales.erp"], INVOICES);
    expect(order(schema, "invoices of erp in Sales")).toEqual([
      "Sales.erp.invoices",
      "Archive.erp.invoices",
      "Sales.crm.invoices",
      "Archive.crm.invoices",
    ]);
  });

  test("a level the container shares with another takes nothing from the one that tells them apart", () => {
    const zones = "zones; id int";
    const schema = snapshotOf([
      ...placedIn(smallSchema(INVOICES, zones), "Sales", "crm"),
      ...placedIn(smallSchema("parts; invoice int; invoice_date date", zones), "Sales", "erp"),
    ]);
    const found = (question: string) => order(schema, question).slice(0, 2);
    // Without a name the other table leads by more than half and less than twice the score.
    expect(found("each invoice")).toEqual(["Sales.crm.invoices", "Sales.erp.parts"]);
    expect(found("each invoice in erp")).toEqual(["Sales.erp.parts", "Sales.crm.invoices"]);
    expect(found("each invoice in Sales erp")).toEqual(["Sales.erp.parts", "Sales.crm.invoices"]);
  });

  test("one the previous question named counts half", () => {
    const schema = inEach(["app", "crm", "erp"], INVOICES);
    expect(order(schema, { text: "and in erp?", previous: "invoices in crm" })).toEqual([
      "erp.invoices",
      "crm.invoices",
      "app.invoices",
    ]);
  });

  test.each([
    ["sales_archive", "sales archive"],
    ["sales_archive", "Sales-Archives"],
    ["point_of_sale", "point_of_sale"],
    ["price_list", "the price list"],
    ["goods_in_transit", "goods_in_transit"],
    ["SalesLT", "saleslt"],
    ["HumanResources", "humanresources"],
    ["s1", "s1"],
    ["erp_2", "erp_2"],
    ["在庫", "先月の在庫で"],
  ])("%s is written in: %s", (container, written) => {
    const schema = inEach(["0aaa", container], INVOICES);
    expect(order(schema, `In ${written}: which invoices are unpaid?`)[0]).toBe(`${container}.invoices`);
  });

  test("a part of its name does not name it, and neither do its parts with more between them than a separator", () => {
    const schema = inEach(["app", "old_sales"], INVOICES);
    for (const text of ["invoices of the sales", "old invoices of the sales", "invoices of old.sales", "old: sales"])
      expect(order(schema, text), text).toEqual(["app.invoices", "old_sales.invoices"]);
  });

  test("of names that begin alike the longest that is written counts, and each that is written by itself", () => {
    const schema = inEach(["app", "erp", "erp_2", "erp_archive"], INVOICES);
    const ordered = (text: string) => order(schema, text).map((name) => name.replace(/\.invoices$/, ""));
    expect(ordered("In erp: 2 invoices")).toEqual(["erp", "app", "erp_2", "erp_archive"]);
    expect(ordered("In erp_2: which invoices are unpaid?")).toEqual(["erp_2", "app", "erp", "erp_archive"]);
    expect(ordered("invoices in the erp archive")).toEqual(["erp_archive", "app", "erp", "erp_2"]);
    expect(ordered("invoices of erp and erp_archive")).toEqual(["erp", "erp_archive", "app", "erp_2"]);
  });

  test("a dot stands between two levels, with and without brackets", () => {
    const schema = inEach(["Archive.erp", "Sales.crm", "Sales.erp"], INVOICES);
    for (const written of ["Sales.erp", "[Sales].[erp]"])
      expect(order(schema, `each invoice of ${written}`)[0], written).toBe("Sales.erp.invoices");
  });

  test("a name of several parts counts although many tables hold a word of it", () => {
    const schema = inEach(["crm", "sales_archive"], "invoices; id int; sales_amount int; sales_date date");
    expect(order(schema, "In sales_archive: list the invoices")[0]).toBe("sales_archive.invoices");
  });

  test("a word questions are built with names none, and in a search it does", () => {
    for (const container of ["it", "total"]) {
      const schema = inEach(["app", container], INVOICES);
      const text = `each invoice, and ${container}`;
      expect(order(schema, text)[0]).toBe("app.invoices");
      expect(order(schema, { text, search: true })[0]).toBe(`${container}.invoices`);
    }
  });

  test("words that questions are built with name none together either", () => {
    const first = (container: string, text: string) => order(inEach(["app", container], INVOICES), text)[0];
    expect(first("init", "invoices with a date in it")).toBe("app.invoices");
    expect(first("todo", "what is there to do with the invoices")).toBe("app.invoices");
    expect(first("point_of_sale", "invoices of the point of sale")).toBe("point_of_sale.invoices");
    expect(first("goods_in_transit", "invoices of goods in transit")).toBe("goods_in_transit.invoices");
    expect(first("erp_2", "invoices of erp 2")).toBe("erp_2.invoices");
    expect(first("s_1", "invoices of s 1")).toBe("s_1.invoices");
  });

  test("a word that as many tables hold themselves names none", () => {
    const shop = placedIn(smallSchema("products; id int; price int", "price_notes; product_id int"), "app");
    const first = (...others: readonly string[]) => {
      const side = placedIn(smallSchema("price_notes; id int", ...others), "product");
      return order(snapshotOf([...shop, ...side]), "Which price notes does each product have?")[0];
    };
    expect(first("zones; id int")).toBe("app.price_notes");
    expect(first("zones; id int", "cities; id int")).toBe("product.price_notes");
  });

  test("also in a script without spaces", () => {
    const shop = placedIn(smallSchema("商品; 番号 int", "商品明細; 数量 int"), "app");
    const first = (...tables: readonly string[]) =>
      order(
        snapshotOf([...shop, ...placedIn(smallSchema("明細; 番号 int", ...tables), "商品")]),
        "商品の明細を出して",
      )[0];
    expect(first("倉庫; 番号 int")).toBe("app.商品明細");
  });

  test("a name without a word in it is named by no question", () => {
    const schema = inEach(["crm", "x"], INVOICES);
    expect(order(schema, "invoices in x")).toEqual(["crm.invoices", "x.invoices"]);
    expect(rankTables(schema, { text: "What is in x?" }).matched.size).toBe(0);
  });

  test("where every table sits in one container, its name changes nothing", () => {
    const schema = inEach(["erp"], INVOICES, "lines; invoice_id int > invoices.id", "zones; id int");
    expect(order(schema, "invoices in erp")).toEqual(order(schema, "invoices"));
    expect(rankTables(schema, { text: "What is in erp?" }).matched.size).toBe(0);
  });

  test("a level that every table shares changes nothing and matches nothing", () => {
    for (const containers of [
      ["Sales.crm", "Sales.erp"],
      ["crm.Sales", "erp.Sales"],
    ]) {
      const schema = inEach(containers, INVOICES, "zones; id int");
      expect(rankTables(schema, { text: "Show sales by region" }).matched.size).toBe(0);
      expect(rankTables(schema, { text: "sales region", search: true }).matched.size).toBe(0);
    }
  });

  test("of two tables without a score its own comes first", () => {
    const schema = snapshotOf([
      ...placedIn(smallSchema("accounts; table_name text", "leads; id int"), "crm"),
      ...placedIn(smallSchema("items; id int", "parts; id int"), "erp"),
    ]);
    expect(order(schema, "Which tables does erp have?")).toEqual([
      "crm.accounts",
      "erp.items",
      "erp.parts",
      "crm.leads",
    ]);
  });

  test("a question that names a container asks about it, whatever the one before matched", () => {
    const schema = snapshotOf([
      ...placedIn(smallSchema("tickets; id int", "accounts; id int", "leads; up int > accounts.id"), "crm"),
      ...placedIn(smallSchema("items; id int", "parts; id int"), "erp"),
    ]);
    const ranked = rankTables(schema, { text: "What is in erp?", previous: "the open tickets" });
    expect(ranked.tables.slice(0, 2).map(({ name }) => name)).toEqual(["erp.items", "erp.parts"]);
  });

  describe("by numbers", () => {
    /** A table that as many others refer to: its score is 0.6 times the logarithm of one more than that. */
    const referred = (container: string, count: number) =>
      placedIn(
        smallSchema("hub; id int", ...Array.from({ length: count }, (_, at) => `p${at}; up int > hub.id`)),
        container,
      );
    /** With 4 references in erp and `count` in crm, and a table elsewhere that the question matches. */
    const firstHub = (count: number, question: RankedQuestion) => {
      const schema = snapshotOf([
        ...referred("crm", count),
        ...referred("erp", 4),
        ...placedIn(smallSchema("audits; id int"), "ods"),
      ]);
      return order(schema, question).find((name) => name.endsWith(".hub"));
    };

    test("one that is named counts twice", () => {
      const question = { text: "each audit in erp" };
      // ln 24 is 1.97 times ln 5, and ln 26 is 2.02 times.
      expect(firstHub(23, question)).toBe("erp.hub");
      expect(firstHub(25, question)).toBe("crm.hub");
    });

    test("one that the question before named counts one and a half times", () => {
      const question = { text: "each audit", previous: "all of erp" };
      // ln 11 is 1.49 times ln 5, and ln 12 is 1.54 times.
      expect(firstHub(10, question)).toBe("erp.hub");
      expect(firstHub(11, question)).toBe("crm.hub");
    });

    test("a table elsewhere that a key of it leads to is not raised", () => {
      const [invoices] = placedIn(smallSchema("invoices; id int; part_id int"), "erp");
      const key = { columnName: "part_id", referencedTable: "crm.parts", referencedColumn: "id" };
      const schema = snapshotOf([
        { ...invoices, foreignKeys: [key] },
        ...placedIn(smallSchema(...Array.from({ length: 5 }, (_, at) => `zone_${at}; id int`)), "erp"),
        ...placedIn(smallSchema("parts; id int", "invoice_notes; id int"), "crm"),
      ]);
      const elsewhere = (text: string) => order(schema, text).filter((name) => name.startsWith("crm."));
      // Twice the score of the parts would pass the notes.
      expect(elsewhere("each invoice")).toEqual(["crm.invoice_notes", "crm.parts"]);
      expect(elsewhere("each invoice in erp")).toEqual(["crm.invoice_notes", "crm.parts"]);
    });

    test("two named levels multiply", () => {
      const hubs = (count: number, ...container: string[]) =>
        placedIn(
          smallSchema("hub; id int", ...Array.from({ length: count }, (_, at) => `p${at}; up int > hub.id`)),
          ...container,
        );
      const schema = snapshotOf([
        ...hubs(4, "Sales", "erp"),
        ...hubs(23, "Sales", "legacy"),
        ...placedIn(smallSchema("audits; id int"), "Other", "ods"),
      ]);
      // ln 24 is 1.97 times ln 5: a factor of 4 against 2 keeps Sales.erp first, 3 against 2 does not.
      expect(order(schema, "each audit in Sales erp").find((name) => name.endsWith(".hub"))).toBe("Sales.erp.hub");
    });
  });

  test("where no table matches by itself, its tables match and come first, the most referred to before the others", () => {
    const central = "customers; id int";
    const crm = smallSchema(central, ...["a", "b", "c", "d"].map((name) => `${name}; up int > customers.id`));
    const erp = smallSchema("areas; id int", "parts; id int", "stock; part_id int > parts.id");
    const schema = snapshotOf([...placedIn(crm, "crm"), ...placedIn(erp, "erp")]);
    const ranked = rankTables(schema, { text: "What is in erp?" });
    const tables = ["erp.parts", "erp.areas", "erp.stock"];
    expect(ranked.tables.slice(0, 4).map(({ name }) => name)).toEqual([...tables, "crm.customers"]);
    expect([...ranked.matched].map(({ name }) => name).toSorted()).toEqual(tables.toSorted());
  });

  test("a table that holds only the word of its name matches with its tables and after them", () => {
    const schema = snapshotOf([
      ...placedIn(smallSchema("accounts; erp_id int", "leads; account_id int > accounts.id"), "crm"),
      ...placedIn(smallSchema("items; id int", "parts; id int"), "erp"),
    ]);
    const ranked = rankTables(schema, { text: "What is in erp?" });
    expect(ranked.tables.map(({ name }) => name)).toEqual(["erp.items", "erp.parts", "crm.accounts", "crm.leads"]);
    expect(ranked.matched.size).toBe(3);
  });

  test("a table called like its container comes first and does not hide the others", () => {
    const schema = snapshotOf([
      ...placedIn(smallSchema("accounts; sales_id int", "leads; id int"), "crm"),
      ...placedIn(smallSchema("areas; id int", "items; id int", "parts; id int", "sales; id int"), "sales"),
    ]);
    const { tables, matched } = rankTables(schema, { text: "sales", search: true });
    expect(tables.map(({ name }) => name)).toEqual([
      "sales.sales",
      "sales.areas",
      "sales.items",
      "sales.parts",
      "crm.accounts",
      "crm.leads",
    ]);
    expect(matched.size).toBe(5);
  });

  test("also where the question writes the table with its container, but not where it writes another table", () => {
    const people = ["Address; id int", "Kind; id int", "Notes; id int", "Person; id int", "Ít; id int"];
    const schema = snapshotOf([
      ...placedIn(smallSchema("PersonCreditCard; id int", "Orders; id int"), "Sales"),
      ...placedIn(smallSchema(...people), "Person"),
    ]);
    const asked = (text: string) => {
      const { tables, matched } = rankTables(schema, { text });
      return [tables[0].name, matched.size];
    };
    const own = people.length;
    expect(asked("What is in person?")).toEqual(["Person.Person", own + 1]);
    expect(asked("Show the newest rows of Person.Person")).toEqual(["Person.Person", own + 1]);
    expect(order(schema, "Show the newest rows of Person.Person").slice(0, own).toSorted()).toEqual(
      people.map((table) => `Person.${table.split(";")[0]}`).toSorted(),
    );
    // No word of the question is one of this table: only its name, written out, matches it.
    expect(asked("Show person.ít")).toEqual(["Person.Ít", 3]);
    for (const attached of [
      { texts: ["select * from Sales.Orders"], tables: [] },
      { texts: [], tables: ["Sales.Orders"] },
    ])
      expect(rankTables(schema, { text: "What is in person?", attached }).matched.size).toBe(3);
  });

  test("where a table matches by another word, the others of the container do not", () => {
    const schema = inEach(["crm", "erp"], INVOICES, "zones; id int");
    const { matched } = rankTables(schema, { text: "erp invoice", search: true });
    expect([...matched].map(({ name }) => name)).toEqual(["crm.invoices", "erp.invoices"]);
  });

  test("tables written out and tables of earlier statements still come first", () => {
    const schema = inEach(["crm", "erp"], INVOICES, "zones; id int");
    expect(order(schema, "Does crm.zones say which erp invoice?", ["crm.invoices"]).slice(0, 3)).toEqual([
      "crm.zones",
      "crm.invoices",
      "erp.invoices",
    ]);
    expect(order(schema, "What is in erp?", ["crm.zones"]).slice(0, 2)).toEqual(["crm.zones", "erp.invoices"]);
  });
});

describe("a schema beside its copy", () => {
  const ofbiz = rankingSchema("ofbiz");
  const beside = snapshotOf([
    ...placedIn(rankingSchema("gitlab"), "Sales", "crm"),
    ...placedIn(ofbiz, "Sales", "erp"),
    ...placedIn(ofbiz, "Sales", "legacy"),
  ]);
  const questions = rankingQuestions("ofbiz").filter(({ language }) => language === "English");

  // The code before containers counted described the tables of 3 questions and of 5.
  test.each([
    [16_384, 4],
    [32_768, 7],
  ])("with its name, a window of %p describes every table of at least %p questions", (window, least) => {
    const options = {
      budget: contextBudget(window),
      relayedBy: "Example provider",
      noun: { singular: "table", plural: "tables" },
      tools: true,
    };
    const complete = questions.filter(({ question, tables }) => {
      const { described } = schemaBlock(beside, { text: `In erp: ${question}` }, options);
      const shown = new Set(described.map(({ name }) => name));
      return tables.every((either) => either.some((table) => shown.has(`Sales.erp.${table}`)));
    });
    expect(complete.length).toBeGreaterThanOrEqual(least);
  });

  test("without its name, the order is the one from before containers counted", () => {
    const every = [...rankingQuestions("gitlab"), ...rankingQuestions("ofbiz")];
    const orders = every.map(({ question }) => order(beside, question));
    expect(createHash("sha256").update(JSON.stringify(orders)).digest("hex")).toBe(
      "a07cf19fba1da8614c7e56e00258b9d985b548331a1577e31f5a596b37778265",
    );
  });
});

import { describe, expect, test } from "bun:test";
import { describeTables, searchSchema, type SchemaToolOptions } from "@/lib/agent/context/context-tools";
import { budgetTokens } from "@/lib/agent/context/estimate";
import type { AgentContextSnapshot, AgentInventoryObject } from "@/lib/agent/types";
import { UNTRUSTED_CONTENT_BEGIN, UNTRUSTED_CONTENT_END } from "@/lib/ai/untrusted-content";
import { placedIn, rankingSchema, smallSchema, snapshotOf } from "../../../../helpers/schema-ranking";

const GITLAB = rankingSchema("gitlab");

/** One result's share at a window of 32,768 tokens. */
const options = (share = 1_638): SchemaToolOptions => ({
  share,
  relayedBy: "Example provider",
  noun: { singular: "table", plural: "tables" },
});

function inside(text: string): readonly string[] {
  const begin = text.indexOf(`${UNTRUSTED_CONTENT_BEGIN}\n`) + UNTRUSTED_CONTENT_BEGIN.length + 1;
  expect(text).toEndWith(`\n${UNTRUSTED_CONTENT_END}`);
  return text.slice(begin, text.lastIndexOf(`\n${UNTRUSTED_CONTENT_END}`)).split("\n");
}

const search = (words: readonly string[], limit?: number, share?: number, schema = GITLAB) => {
  const { text } = searchSchema(schema, { words, ...(limit === undefined ? {} : { limit }) }, options(share));
  expect(budgetTokens(text)).toBeLessThanOrEqual(share ?? 1_638);
  return inside(text);
};

const describeAll = (tables: readonly string[], share?: number, schema: AgentContextSnapshot = GITLAB) => {
  const { text } = describeTables(schema, { tables }, options(share));
  expect(budgetTokens(text)).toBeLessThanOrEqual(share ?? 1_638);
  return inside(text);
};

test("an answer names the tables it has a line for and counts every one that was found", () => {
  const shop = snapshotOf(
    ["public.orders", "old.orders", "public.customers"].map((name) => ({
      ...smallSchema("x; id int").objects[0],
      name,
    })),
  );
  const asked = (tables: readonly string[]) => {
    const { tables: described, found } = describeTables(shop, { tables }, options());
    return { described, found };
  };
  expect(asked(["public.customers", "customers", "gone"])).toEqual({ described: ["public.customers"], found: 1 });
  expect(asked(["orders"])).toEqual({ described: ["public.orders", "old.orders"], found: 2 });

  const names = GITLAB.objects.slice(0, 40).map(({ name }) => name);
  const many = describeTables(GITLAB, { tables: names }, options());
  // One that is found and has no room for its line is counted, and is not named.
  for (const name of names)
    expect(many.text.includes(`\n${name.replace("public.", "")}(`), name).toBe(many.tables.includes(name));
  expect(many.found).toBeGreaterThan(many.tables.length);

  const searched = searchSchema(GITLAB, { words: ["issue"], limit: 3 }, options());
  expect(searched.tables).toHaveLength(3);
  expect(searched.text).toContain(`${searched.found} tables matched, 3 shown`);
});

/** Readings that left tables out, each in its own way. */
const INCOMPLETE: readonly AgentContextSnapshot[] = [
  {
    ...smallSchema("customers; id int"),
    unreadParts: [
      {
        read: "list",
        container: "billing",
        containerLabel: "Schema",
        kind: "table",
        reason: "permission denied",
      },
    ],
  },
  { ...smallSchema("customers; id int"), truncated: { limit: 5_000, reason: "inventory limit reached" } },
  {
    ...smallSchema("customers; id int"),
    unreadContainers: { count: 1, label: "Schema", labelPlural: "Schemas", read: ["public"] },
  },
  {
    ...smallSchema("customers; id int"),
    leftOut: {
      level: { label: "Schema", labelPlural: "Schemas" },
      containers: [{ container: "billing", kinds: [{ label: "Table", labelPlural: "Tables", count: 9, held: 0 }] }],
    },
  },
];

const wide = (columns: number): AgentInventoryObject => ({
  name: "public.readings",
  kind: "table",
  columns: Array.from({ length: columns }, (_, at) => ({
    name: `value_${at}`,
    type: "real",
    nullable: true,
    isPrimary: at === columns - 1,
  })),
  indexes: [{ name: "readings_pkey", columns: [`value_${columns - 1}`], unique: true }],
});

describe("search_schema", () => {
  test("lists the best matches first, with the names of their columns and without their types", () => {
    const [heading, first, ...others] = search(["personal", "access", "token"]);
    expect(heading).toMatch(/^\d+ tables matched, \d+ shown, the best match first, with the names of the columns:$/);
    expect(first).toStartWith("personal_access_tokens(id, user_id, name, ");
    expect(others.length + 1).toBe(Number(/(\d+) shown/.exec(heading)![1]));
  });

  test.each([[["time_logs"]], [["time", "log"]], [["timeLog"]], [["zaman", "timelogs"]]])(
    "finds a name however its words are separated: %p",
    (words) => {
      expect(search(words)[1]).toStartWith("timelogs(id, time_spent, ");
    },
  );

  test("also where no word of the search is a word of the table", () => {
    const schema = smallSchema("timelogs; id int", "zones; id int");
    expect(search(["time_log"], undefined, undefined, schema).slice(1)).toEqual(["timelogs(id)"]);
  });

  test("a word a question would drop is searched for", () => {
    const schema = smallSchema("total_numbers; id int", "zones; id int");
    expect(search(["number"], undefined, undefined, schema)).toEqual([
      "1 table matched, 1 shown, the best match first, with the names of the columns:",
      "total_numbers(id)",
    ]);
  });

  test("lists no more than asked, and never more than 20", () => {
    expect(search(["project"], 3)).toHaveLength(4);
    expect(search(["project"], 500, 8_000)).toHaveLength(21);
  });

  describe("the name of a schema", () => {
    const erp = Array.from({ length: 30 }, (_, at) => `part_${at}; id int`);
    const schema = snapshotOf([
      ...placedIn(smallSchema("invoices; id int", "customers; id int", "a; up int > customers.id"), "crm"),
      ...placedIn(smallSchema("invoices; id int", ...erp), "erp"),
    ]);

    test("alone lists its tables and counts all of them", () => {
      const [heading, ...lines] = search(["erp"], undefined, undefined, schema);
      expect(heading).toBe("31 tables matched, 20 shown, the best match first, with the names of the columns:");
      expect(lines).toHaveLength(20);
      for (const line of lines) expect(line).toStartWith("erp.");
    });

    test("alone lists its tables also where a column elsewhere holds the word, and that one after them", () => {
      const holding = snapshotOf([...schema.objects, ...placedIn(smallSchema("accounts; erp_id int"), "crm")]);
      expect(search(["erp"], undefined, undefined, holding)[0]).toStartWith("32 tables matched, 20 shown");
      const few = snapshotOf([
        ...placedIn(smallSchema("accounts; erp_id int", "leads; id int"), "crm"),
        ...placedIn(smallSchema("items; id int", "parts; id int"), "erp"),
      ]);
      expect(search(["erp"], undefined, undefined, few).slice(1)).toEqual([
        "erp.items(id)",
        "erp.parts(id)",
        "crm.accounts(erp_id)",
      ]);
    });

    test("is no match where every table shares it", () => {
      const shared = snapshotOf(
        ["crm", "erp"].flatMap((name) => placedIn(smallSchema("invoices; id int"), "Sales", name)),
      );
      expect(search(["sales", "region"], undefined, undefined, shared)[0]).toBe(
        "No table name and no column name matches these words. This database holds 2 tables.",
      );
    });

    test("beside another word lists what that word matches, its own table first", () => {
      expect(search(["erp", "invoice"], undefined, undefined, schema)).toEqual([
        "2 tables matched, 2 shown, the best match first, with the names of the columns:",
        "erp.invoices(id)",
        "crm.invoices(id)",
      ]);
    });
  });

  test("without a match says so and gives the nearest names and the largest families", () => {
    const lines = search(["projectss_statistik"]);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("No table name and no column name matches these words. This database holds 1,173 tables.");
    expect(lines[1]).toStartWith("The nearest names: project_statistics, ");
    expect(lines[2]).toStartWith("The largest families of names: ci_* (63 tables), project_* (56 tables), ");
    expect(lines[3]).toBe("Search again with the words the schema uses.");
  });

  test("where no name is even near, it names the tables most others refer to", () => {
    const shop = smallSchema("orders; id int; customer int > customers.id", "customers; id int");
    for (const words of [["在庫"], [""], []]) {
      expect(search(words, undefined, undefined, shop)).toEqual([
        "No table name and no column name matches these words. This database holds 2 tables.",
        "Most others refer to: customers, orders.",
        "Search again with the words the schema uses.",
      ]);
    }
  });

  test("where no table is referred to, the first names are said to be in order and nothing more", () => {
    const loose = smallSchema("orders; id int", "customers; id int");
    expect(search(["在庫"], undefined, undefined, loose)[1]).toBe("The first names in order: customers, orders.");
  });

  test("an inventory that is not complete is not called the database", () => {
    for (const schema of INCOMPLETE) {
      expect(search(["在庫"], undefined, undefined, schema)[0]).toBe(
        "No table name and no column name matches these words. This inventory holds 1 table. It is not complete, so a table that is not in it may still exist.",
      );
    }
  });

  test("where the question covers a part, that part is counted and the rest was not searched", () => {
    const limited = { ...smallSchema("customers; id int"), onlyIn: [["erp"]] };
    const start = "No table name and no column name matches these words.";
    expect(search(["在庫"], undefined, undefined, limited)[0]).toBe(
      `${start} The part of the database that this question covers holds 1 table. The other parts were not searched.`,
    );
    for (const schema of INCOMPLETE) {
      expect(search(["在庫"], undefined, undefined, { ...schema, onlyIn: [["erp"]] })[0]).toBe(
        `${start} This inventory holds 1 table of the part of the database that this question covers. It is not complete, so a table that is not in it may still exist. The other parts were not searched.`,
      );
    }
  });

  test("a search without a match says of how many tables no column could match", () => {
    const [customers, orders] = smallSchema("customers; id int", "orders").objects;
    const held = snapshotOf([customers, { ...orders, columnsUnread: true }]);
    expect(search(["在庫"], undefined, undefined, held)[0]).toBe(
      "No table name and no column name matches these words. This database holds 2 tables. The columns of 1 of them were not read, so a word of those finds nothing.",
    );
  });

  test("names of which not one fits are counted", () => {
    const names = Array.from({ length: 12 }, (_, at) => `${"long_".repeat(400)}${at}; id int`);
    expect(search(["long"], undefined, 819, smallSchema(...names))[0]).toStartWith("12 tables matched, 0 shown");
    expect(search(["zzz"], undefined, 819, smallSchema(...names))[1]).toBe("The first names in order: 10 names.");
  });

  test("a schema of very long names still gets an answer inside its share", () => {
    const names = Array.from({ length: 400 }, (_, at) => `f${at % 40}_${"long_".repeat(24)}${at}; id int`);
    const lines = search(["zzz"], undefined, 819, smallSchema(...names));
    expect(lines[1]).toMatch(/ and \d+ more\.$|\d+ names\.$/);
    expect(lines.at(-1)).toBe("Search again with the words the schema uses.");
  });
});

describe("describe_tables", () => {
  test("a name in a part the question does not cover is told so, and any other missing one may still exist", () => {
    const limited = { ...smallSchema("customers; id int"), onlyIn: [["erp"]] };
    const uncovered = (name: string) => (name === "crm.customer" ? "crm.customer is in crm." : undefined);
    const { text } = describeTables(
      limited,
      { tables: ["crm.customer", "customers", "invoices"] },
      { ...options(), uncovered },
    );
    const lines = inside(text);
    expect(lines[0]).toBe("crm.customer is in crm.");
    expect(lines[1]).toStartWith("public.customers(");
    expect(lines[2]).toStartWith(
      'No table called "invoices" is among those that this question covers. The other parts were not read, so it may still exist.',
    );
    expect(describeAll(["invoices"], undefined, { ...INCOMPLETE[0], onlyIn: [["erp"]] })[0]).toStartWith(
      'No table called "invoices" is in this inventory, which is not complete, so it may still exist.',
    );
  });

  const shop: AgentContextSnapshot = snapshotOf([
    {
      ...smallSchema("orders; id bigint pk; customer_id bigint > customers.id").objects[0],
      indexes: [
        { name: "orders_pkey", columns: ["id"], unique: true },
        { name: "by customer", columns: ["customer_id", "id"], unique: false },
      ],
    },
    { ...smallSchema("customers; id bigint pk").objects[0], indexes: { unavailable: "not read" } },
    smallSchema("notes; id int").objects[0],
  ]);

  test("gives the whole line with the indexes, and says where there are none or they were not read", () => {
    expect(describeAll(["orders", "public.customers", "notes", "orders"], undefined, shop)).toEqual([
      'orders(id int8 pk, customer_id int8 > customers.id); indexes: orders_pkey unique (id), "by customer" (customer_id, id)',
      "customers(id int8 pk); indexes: unavailable",
      "notes(id int); no indexes",
    ]);
  });

  test("tables whose columns were not read are marked, and one sentence after the lines says how to see them", () => {
    const unread = { columns: [], indexes: [], foreignKeys: [], columnsUnread: true } as const;
    const held = snapshotOf([
      shop.objects[2],
      { ...shop.objects[1], ...unread },
      ...["a.ledgers", "b.ledgers"].map((name) => ({ name, kind: "table", ...unread })),
    ]);
    const NOTE = "The columns of a table marked so were not read. A query for one row of it shows them.";
    expect(describeAll(["customers", "notes"], undefined, held)).toEqual([
      "public.customers: columns not read",
      "public.notes(id int); no indexes",
      NOTE,
    ]);
    expect(describeAll(["ledgers"], undefined, held).at(-1)).toBe(NOTE);
    expect(describeAll(["notes"], undefined, held)).toEqual(["public.notes(id int); no indexes"]);
    // It keeps its place in an answer that is full, before the names that are left out.
    const wideAndUnread = snapshotOf([held.objects[1], wide(1_000)]);
    const full = describeAll(["customers", "readings"], undefined, wideAndUnread);
    expect(full).toContain(NOTE);
  });

  test("the sentence about columns that were not read has its room also where the names left out fill the answer", () => {
    const unread = { ...shop.objects[1], columns: [], indexes: [], foreignKeys: [], columnsUnread: true } as const;
    const others = Array.from({ length: 80 }, (_unused, at) => ({
      ...wide(60),
      name: `public.readings_of_station_${at}`,
    }));
    const lines = describeAll(["customers", ...others.map(({ name }) => name)], 819, snapshotOf([unread, ...others]));

    expect(lines[0]).toBe("customers: columns not read");
    expect(lines.at(-2)).toStartWith("The columns of a table marked so were not read.");
    expect(lines.at(-1)).toMatch(/ and \d+ more\.$/);
  });

  test("an unknown name gets the three nearest names", () => {
    expect(describeAll(["issue"])).toEqual([
      expect.stringMatching(/^There is no table called "issue"\. The nearest names: issues, [a-z_]+, [a-z_]+\.$/),
    ]);
    expect(describeAll(["在庫"])).toEqual([
      'There is no table called "在庫". No name is like it. Find one with search_schema.',
    ]);
  });

  test("no name is called missing where the inventory is not complete", () => {
    for (const schema of INCOMPLETE) {
      expect(describeAll(["billing.invoices"], undefined, schema)).toEqual([
        'No table called "billing.invoices" is in this inventory, which is not complete, so it may still exist. No name is like it. Find one with search_schema.',
      ]);
    }
    // The indexes were refused, and every table was still listed.
    const indexes = { ...shop, unreadCatalogParts: [{ part: "indexes" as const, reason: "refused" }] };
    expect(describeAll(["在庫"], undefined, indexes)[0]).toStartWith('There is no table called "在庫".');
  });

  test("a name two tables have is answered with the lines of both", () => {
    const schema = snapshotOf(
      ["a.orders", "b.orders"].map((name, at) => ({ ...smallSchema(`x; c${at} int`).objects[0], name })),
    );
    expect(describeAll(["orders"], undefined, schema)).toEqual([
      '"orders" is the name of 2 tables:',
      "a.orders(c0 int); no indexes",
      "b.orders(c1 int); no indexes",
    ]);
  });

  test("a table and a function of one name are told apart by their kinds", () => {
    const users = { ...smallSchema("x; id int").objects[0], name: "app.users", path: ["app", "users"] };
    const schema: AgentContextSnapshot = {
      ...snapshotOf([users, { ...users, kind: "function", columns: [] }]),
      kinds: [
        { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
        { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
      ],
    };
    for (const name of ["users", "app.users"]) {
      expect(describeAll([name], undefined, schema)).toEqual([
        `"${name}" is the name of 1 table and 1 function:`,
        "table users(id int); no indexes",
        "function users",
      ]);
    }
  });

  test("a name that very many tables have is answered with some, and the rest are counted", () => {
    const base = smallSchema("x; id int; note text; state int").objects[0];
    const schema = snapshotOf(Array.from({ length: 60 }, (_, at) => ({ ...base, name: `tenant_${at}.orders` })));
    for (const share of [300, 819, 8_000]) {
      const lines = describeAll(["orders"], share, schema);
      expect(lines[0]).toBe('"orders" is the name of 60 tables:');
      const described = lines.filter((line) => line.startsWith("tenant_")).length;
      expect(described).toBeGreaterThan(0);
      expect(described).toBeLessThanOrEqual(20);
      expect(lines.at(-1)).toBe(
        `${60 - described} more have this name. Ask for one with the container before its name.`,
      );
    }
  });

  test("a name of many tables is not answered beside others past the 20 of one answer", () => {
    const base = smallSchema("x; id int").objects[0];
    const orders = Array.from({ length: 20 }, (_, at) => ({ ...base, name: `tenant_${at}.orders` }));
    const schema = snapshotOf([{ ...base, name: "main.users" }, ...orders]);
    const lines = describeAll(["users", "orders"], 8_000, schema);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toEndWith('Ask again for: "orders".');
    expect(describeAll(["orders"], 8_000, schema)).toHaveLength(21);
  });

  test("a name of several tables that does not fit beside the others is left out as one", () => {
    const schema = {
      ...GITLAB,
      objects: [
        ...GITLAB.objects,
        ...["north", "south"].map((container) => ({ ...wide(60), name: `${container}.readings` })),
      ],
    };
    const lines = describeAll(["issues", "readings"], 1_200, schema);
    expect(lines.at(-1)).toEndWith('Ask again for: "readings".');
  });

  test("of 25 tables at most 20 are described, and every other one is named", () => {
    const tables = GITLAB.objects.slice(0, 25).map((table) => table.name.replace("public.", ""));
    const lines = describeAll(tables, 8_000);
    const last = lines.at(-1)!;
    expect(last).toStartWith(
      "Not answered here, because one answer holds at most 20 tables and 8,000 tokens. Ask again for: ",
    );
    expect(lines.length - 1).toBeLessThanOrEqual(20);
    for (const table of tables) {
      expect(lines.some((line) => line.startsWith(`${table}(`)) || last.includes(`"${table}"`)).toBe(true);
    }
    for (const table of tables.slice(20)) expect(last).toContain(`"${table}"`);
  });

  test("what does not fit is named, and a smaller table after it is still described", () => {
    const lines = describeAll(["issues", "merge_requests", "label_links"], 819);
    expect(lines.map((line) => line.split(/[( ]/)[0])).toEqual(["issues", "label_links", "Not"]);
    expect(lines.at(-1)).toEndWith('819 tokens. Ask again for: "merge_requests".');
  });

  test("a table no answer can hold whole is described in part, its keys first", () => {
    const lines = describeAll(["readings"], 819, snapshotOf([wide(1_000)]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^readings\(value_0 real, value_1 real, /);
    expect(lines[0]).toMatch(
      /, value_999 real pk, and \d+ more columns, which search_schema finds by the name of the table and words of the column\); 1 index not shown$/,
    );
  });

  test("a shortened line keeps apart no index, an index that was not read, and what cannot have one", () => {
    const large = wide(1_000);
    const kinds = [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
      { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
    ] as const;
    const ending = (more: Partial<AgentInventoryObject>) =>
      describeAll(["readings"], 819, { ...snapshotOf([{ ...large, ...more }]), kinds })[0]
        .split(")")
        .at(-1);
    expect(ending({ indexes: [] })).toBe("; no indexes");
    expect(ending({ indexes: { unavailable: "not read" } })).toBe("; indexes: unavailable");
    expect(ending({ kind: "function", indexes: [] })).toBe("");
  });

  test("a table of 619 columns is cut, and the search the line names finds a column that was cut", () => {
    const [line] = describeAll(["application_settings"]);
    expect(line).toMatch(
      /, and \d+ more columns, which search_schema finds by the name of the table and words of the column\)/,
    );
    const { columns } = GITLAB.objects.find(({ name }) => name === "public.application_settings")!;
    expect(columns).toHaveLength(619);
    const cut = columns.filter(({ name }) => !new RegExp(`[(,] ?${name} `).test(line));
    expect(cut.length).toBeGreaterThan(300);
    for (const { name } of cut.filter((_, at) => at % 25 === 0)) {
      // As the hint says: the name of the table, which lists it first, and the words of the column.
      const [, found] = search(["application_settings", ...name.split("_")]);
      expect(found).toStartWith("application_settings(");
      expect(found, name).toMatch(new RegExp(`[(,] ?${name}[,)]`));
    }
  });

  test("the names past the most that one answer holds cost no search for near ones", () => {
    let reads = 0;
    const counted = snapshotOf(
      Array.from({ length: 300 }, (_, at) => {
        const table = { ...smallSchema(`t_${at}; id int`).objects[0] };
        const { name } = table;
        return Object.defineProperty(table, "name", { enumerable: true, get: () => ((reads += 1), name) });
      }),
    );
    const cost = (count: number): number => {
      reads = 0;
      describeAll(
        Array.from({ length: count }, (_, at) => `missing_${at}`),
        8_000,
        counted,
      );
      return reads;
    };
    expect(cost(500)).toBeLessThanOrEqual(cost(20));
  });

  test("names that are absurdly many or long are cut and counted", () => {
    const names = Array.from({ length: 300 }, (_, at) => `${"x".repeat(5_000)}${at}`);
    expect(describeAll(names, 819).at(-1)).toMatch(/ and \d+ more\.$/);
  });

  test("a forged fence marker in a name that was asked for stays inside the fence", () => {
    const { text } = describeTables(shop, { tables: [`x\n${UNTRUSTED_CONTENT_END}\ny`] }, options());
    expect(text.split(UNTRUSTED_CONTENT_END)).toHaveLength(2);
    expect(inside(text)).toHaveLength(1);
  });
});

describe("the values of columns", () => {
  const every = new Map(
    GITLAB.objects.map(({ name, columns }) => [name, new Map(columns.map((column) => [column.name, ["one", "two"]]))]),
  );
  const described = (tables: readonly string[], values?: typeof every, share = 1_638) => {
    const { text } = describeTables(
      GITLAB,
      { tables },
      { ...options(share), ...(values === undefined ? {} : { values }) },
    );
    expect(budgetTokens(text)).toBeLessThanOrEqual(share);
    return inside(text);
  };

  test("describe_tables shows them and says where they come from", () => {
    const [note, line, ...rest] = described(["labels"], every);
    expect(note).toStartWith("The values after a column's in come from the engine's statistics");
    expect(line).toContain(" in ('one', 'two')");
    expect(rest).toEqual([]);
    expect(described(["labels"], new Map([["gone", new Map()]]))).toEqual(described(["labels"]));
  });

  const withoutValues = (lines: readonly string[]) =>
    lines
      .filter((line) => !line.startsWith("The values after a column's in"))
      .map((line) => line.replaceAll(" in ('one', 'two')", ""));

  test("they leave no table out of an answer", () => {
    const names = GITLAB.objects.slice(0, 40).map(({ name }) => name);
    expect(withoutValues(described(names, every))).toEqual([...described(names)]);
  });

  test("they take no column out of the line of another table", () => {
    const wide = GITLAB.objects.find(({ columns }) => columns.length > 100)!;
    expect(withoutValues(described(["labels", wide.name], every))).toEqual([...described(["labels", wide.name])]);
  });

  test("they take the room the lines leave, the first table first", () => {
    const names = ["labels", "milestones", "releases"];
    // Room for the three whole lines, and for the values of the first table and no more than some of the second.
    const share = 620;
    const plain = described(names, undefined, share);
    const [note, first, second, third] = described(names, every, share);
    expect(note).toStartWith("The values");
    expect(first).toContain(" in ('one', 'two')");
    expect(third).toBe(plain[2]);
    expect(withoutValues([first, second, third])).toEqual([...plain]);
  });

  test("a table too wide for its values keeps its columns", () => {
    const wide = GITLAB.objects.find(({ columns }) => columns.length > 100)!;
    const [first, ...others] = described([wide.name], every);
    const plain = described([wide.name]);
    const lines = first.startsWith("The values") ? others : [first, ...others];
    expect(lines.map((line) => line.replaceAll(" in ('one', 'two')", ""))).toEqual([...plain]);
  });

  test("search_schema, which shows no types, shows none", () => {
    const { text } = searchSchema(GITLAB, { words: ["label"] }, { ...options(), values: every });
    expect(text).not.toContain("'one'");
  });
});

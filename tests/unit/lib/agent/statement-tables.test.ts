import { describe, expect, test } from "bun:test";
import { readStatementNames, readStatementTables } from "@/lib/agent/statement-tables";

describe("the tables a statement names are read from its own code", () => {
  test("a join names both of its tables", () => {
    expect(readStatementTables("SELECT * FROM public.film f JOIN actor a ON a.id = f.actor_id")).toEqual([
      "public.film",
      "actor",
    ]);
  });

  test("a comma-separated FROM list names every table in it", () => {
    expect(readStatementTables("SELECT * FROM film f, actor AS a, category")).toEqual(["film", "actor", "category"]);
  });

  /*
    A quoted alias is not a word, so the alias step walked off it and never reached the
    comma: the list ended at the first table and every later name escaped the
    unknown-table finding entirely. An invented table hidden behind a quoted alias is
    precisely what this validation exists to catch (#396 review).
  */
  test("a quoted alias does not end the list that follows it", () => {
    expect(readStatementTables('SELECT * FROM film AS "f", payments')).toEqual(["film", "payments"]);
    expect(readStatementTables('SELECT * FROM film "f", payments')).toEqual(["film", "payments"]);
  });

  /*
    `replace` with a string pattern rewrites ONE occurrence, so a name with two doubled
    delimiters came back still holding one and never matched the inventory, a real
    table reported as unknown (#396 review).
  */
  test("every doubled delimiter in a quoted name is one literal character", () => {
    expect(readStatementTables('SELECT * FROM "a""b""c"')).toEqual(['a"b"c']);
  });

  test("a name a statement merely mentions in a literal or a comment is not a table it reads", () => {
    expect(readStatementTables("SELECT 'FROM ghosts' AS note -- FROM spectres\nFROM film")).toEqual(["film"]);
  });

  test("a subquery in the FROM position names no table of its own", () => {
    expect(readStatementTables("SELECT * FROM (SELECT id FROM film) t")).toEqual(["film"]);
  });

  test("a table-valued function is not a table", () => {
    expect(readStatementTables("SELECT * FROM generate_series(1, 10)")).toEqual([]);
  });

  test("a FROM that separates the arguments of a function is no clause, so what follows it is no table", () => {
    const orders = (column: string) => readStatementTables(`SELECT ${column} FROM sales.orders o`);

    expect(orders("EXTRACT(YEAR FROM o.placed_at)")).toEqual(["sales.orders"]);
    expect(orders("EXTRACT(EPOCH FROM (o.paid_at - o.placed_at)) / 86400")).toEqual(["sales.orders"]);
    expect(orders("TRIM(BOTH ' ' FROM o.note)")).toEqual(["sales.orders"]);
    expect(orders("TRIM(' ' FROM o.note)")).toEqual(["sales.orders"]);
    expect(orders("trim(FROM o.note)")).toEqual(["sales.orders"]);
    expect(orders("SUBSTRING(o.order_no FROM o.start FOR 3)")).toEqual(["sales.orders"]);
    expect(orders("OVERLAY(o.order_no PLACING 'x' FROM o.start)")).toEqual(["sales.orders"]);
    expect(orders("EXTRACT /* the year */ (YEAR FROM -- of the order\n o.placed_at)")).toEqual(["sales.orders"]);
  });

  test("a query inside such a function, beside it or in any other parentheses still names its tables", () => {
    expect(readStatementTables("SELECT EXTRACT(YEAR FROM (SELECT MAX(day) FROM film)) FROM actor")).toEqual([
      "film",
      "actor",
    ]);
    expect(readStatementTables("SELECT (SELECT 1 FROM film), EXTRACT(YEAR FROM a.day) FROM actor a")).toEqual([
      "film",
      "actor",
    ]);
    expect(readStatementTables("SELECT EXTRACT(YEAR FROM a.day), (SELECT 1 FROM film) FROM actor a")).toEqual([
      "film",
      "actor",
    ]);
    // A column can have the name of such a function.
    expect(readStatementTables("SELECT trim, (SELECT 1 FROM film) FROM actor")).toEqual(["film", "actor"]);
    expect(
      readStatementTables("SELECT EXISTS (SELECT 1 FROM film), COALESCE((SELECT MAX(id) FROM actor), 0) FROM category"),
    ).toEqual(["film", "actor", "category"]);
    expect(readStatementTables("SELECT * FROM (/* newest */ FROM film)")).toEqual(["film"]);
    expect(readStatementTables("SELECT * FROM (FROM film UNION ALL FROM actor)")).toEqual(["film", "actor"]);
    expect(readStatementTables("SELECT * FROM (WITH one AS (SELECT 1) FROM film)")).toEqual(["film"]);
    expect(readStatementTables("WITH gone AS (DELETE FROM film RETURNING id) SELECT * FROM gone")).toEqual(["film"]);
    expect(
      readStatementTables(
        "WITH named AS (UPDATE film f SET title = a.name FROM actor a WHERE a.id = f.actor_id RETURNING f.id) SELECT * FROM named",
      ),
    ).toEqual(["film", "actor"]);
  });

  test("IS DISTINCT FROM compares two values, and the second is no table", () => {
    expect(
      readStatementTables(
        "SELECT * FROM film f JOIN actor a ON a.id IS NOT DISTINCT FROM f.actor_id WHERE f.title IS DISTINCT FROM f.old_title",
      ),
    ).toEqual(["film", "actor"]);
    expect(readStatementTables("SELECT DISTINCT title FROM film")).toEqual(["film"]);
    // The DISTINCT of a set operation compares nothing.
    expect(readStatementTables("FROM film UNION DISTINCT FROM actor")).toEqual(["film", "actor"]);
  });

  test("a CTE is defined by the statement, so it is not one of the tables it names", () => {
    expect(readStatementTables("WITH recent AS (SELECT id FROM film) SELECT * FROM recent")).toEqual(["film"]);
  });

  test("a CTE declaring its columns is still recognised as defined by the statement", () => {
    expect(readStatementTables("WITH recent (id) AS (SELECT id FROM film) SELECT * FROM recent")).toEqual(["film"]);
  });

  test("a quoted name is read as the name it quotes", () => {
    expect(readStatementTables('SELECT * FROM "public"."odd name"')).toEqual(["public.odd name"]);
  });

  test("a write names the table it writes to", () => {
    expect(readStatementTables("INSERT INTO film (title) VALUES ('x')")).toEqual(["film"]);
    expect(readStatementTables("UPDATE film SET title = 'x'")).toEqual(["film"]);
    expect(readStatementTables("DROP TABLE film")).toEqual(["film"]);
  });

  test("the same table named twice is reported once", () => {
    expect(readStatementTables("SELECT * FROM film JOIN film ON true")).toEqual(["film"]);
  });

  test("a keyword that is not a name ends the reading rather than becoming one", () => {
    expect(readStatementTables("SELECT 1 FROM")).toEqual([]);
  });
});

/** Each statement with the tables it names, so a failure shows the statement. */
function expectTables(cases: readonly (readonly [sql: string, tables: readonly string[]])[]) {
  expect(cases.map(([sql]) => [sql, readStatementTables(sql)])).toEqual(cases.map(([sql, tables]) => [sql, tables]));
}

describe("every table of a FROM clause is read", () => {
  test("a word that stands before a table is stepped over", () => {
    expectTables([
      ["SELECT * FROM ONLY film", ["film"]],
      ["SELECT * FROM ONLY hr.employee e, hr.dept", ["hr.employee", "hr.dept"]],
      ["SELECT * FROM ONLY (hr.employee), hr.dept", ["hr.employee", "hr.dept"]],
      ["UPDATE ONLY film SET title = 'x'", ["film"]],
      ["TRUNCATE TABLE ONLY film", ["film"]],
      ["SELECT * FROM hr.a JOIN ONLY hr.b ON true", ["hr.a", "hr.b"]],
      ["SELECT * FROM hr.a, LATERAL (SELECT 1 FROM hr.b) x, hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM hr.a, LATERAL unnest_all(a.id) x, hr.c", ["hr.a", "hr.c"]],
    ]);
  });

  test("STRAIGHT_JOIN is a join in a FROM clause and an option of the query before one", () => {
    expectTables([
      ["SELECT * FROM a STRAIGHT_JOIN hr.employee", ["a", "hr.employee"]],
      ["SELECT STRAIGHT_JOIN a, b FROM t", ["t"]],
      ["SELECT DISTINCT STRAIGHT_JOIN a, b FROM t", ["t"]],
      ["SELECT * FROM t UNION SELECT STRAIGHT_JOIN a, b FROM u", ["t", "u"]],
    ]);
  });

  test("a function takes the place of a table and does not end the list", () => {
    expectTables([
      ["SELECT * FROM generate_series(1, 3) g, hr.employee", ["hr.employee"]],
      ["SELECT * FROM hr.fn(1, a) WITH ORDINALITY AS g (id, n), hr.employee", ["hr.employee"]],
      ["SELECT * FROM hr.a JOIN hr.fn(b, c) f ON true, hr.d", ["hr.a", "hr.d"]],
      ["SELECT * FROM t, TABLE(f(1)) g, u", ["t", "u"]],
      ["SELECT * FROM t, UNNEST(t.ids, t.names) g, u", ["t", "u"]],
      ["SELECT * FROM dual, unnest, hr.a", ["hr.a"]],
    ]);
  });

  test("what stands behind a table does not end the list", () => {
    expectTables([
      ["SELECT * FROM hr.employee WITH (NOLOCK), hr.dept", ["hr.employee", "hr.dept"]],
      ["SELECT * FROM hr.employee PARTITION (p0, p1) e, hr.dept", ["hr.employee", "hr.dept"]],
      ["SELECT * FROM hr.employee TABLESAMPLE SYSTEM (10), hr.dept", ["hr.employee", "hr.dept"]],
      ["SELECT * FROM hr.employee e (id, name), hr.dept", ["hr.employee", "hr.dept"]],
      ["SELECT * FROM hr.employee USE INDEX (i1, i2), hr.dept", ["hr.employee", "hr.dept"]],
      ["SELECT * FROM hr.employee [e], hr.dept", ["hr.employee", "hr.dept"]],
      ["SELECT * FROM hr.sale PIVOT (SUM(x) FOR y IN (1, 2)) p, hr.dept", ["hr.sale", "hr.dept"]],
    ]);
  });

  test("a table in parentheses and a join in parentheses are read", () => {
    expectTables([
      ["SELECT * FROM (hr.employee), hr.dept", ["hr.employee", "hr.dept"]],
      [
        "SELECT * FROM (hr.employee e JOIN hr.dept d ON d.id = e.dept_id) JOIN x ON true",
        ["hr.employee", "hr.dept", "x"],
      ],
      [
        "SELECT * FROM hr.a JOIN (hr.b JOIN (hr.c, hr.d) ON true) ON true, hr.e",
        ["hr.a", "hr.b", "hr.c", "hr.d", "hr.e"],
      ],
      ["SELECT * FROM ((hr.a))", ["hr.a"]],
    ]);
  });

  test("a list goes on after a join and its condition", () => {
    expectTables([
      ["SELECT * FROM hr.a JOIN hr.b ON b.id = a.id, hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM hr.a JOIN hr.b USING (id, name), hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM hr.a JOIN hr.b ON b.id IS NOT DISTINCT FROM a.id, hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM hr.a JOIN hr.b ON b.format = a.limit AND b.id = 1, hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM hr.a JOIN hr.b ON b . /* its */ start = a.id, hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["UPDATE hr.a JOIN hr.b ON true, hr.c SET x = 1, y = 2", ["hr.a", "hr.b", "hr.c"]],
      ["UPDATE hr.a SET x = 1 FROM hr.b, hr.c WHERE true", ["hr.a", "hr.b", "hr.c"]],
    ]);
  });

  test("APPLY names a table or a function as a join does", () => {
    expectTables([
      ["SELECT * FROM hr.a CROSS APPLY hr.fn(a.id) f, hr.dept", ["hr.a", "hr.dept"]],
      ["SELECT * FROM hr.a OUTER APPLY (SELECT 1 FROM hr.dept) d", ["hr.a", "hr.dept"]],
      ["SELECT * FROM hr.a CROSS APPLY hr.b", ["hr.a", "hr.b"]],
      ["SELECT * FROM hr.a OUTER APPLY hr.b", ["hr.a", "hr.b"]],
      ["SELECT apply amount FROM hr.a", ["hr.a"]],
    ]);
  });

  test("a value takes the place of a table, and the list goes on behind it", () => {
    expectTables([
      ["SELECT * FROM 'file.csv' f, hr.dept", ["hr.dept"]],
      ["SELECT * FROM @rows r, hr.dept", ["hr.dept"]],
      ["SELECT * FROM $1 r, hr.dept", ["hr.dept"]],
      ["SELECT * FROM :rows r, hr.dept", ["hr.dept"]],
      ["SELECT * FROM 1 r, hr.dept", ["hr.dept"]],
    ]);
  });

  test("subqueries, unions and conditions are read each at their own depth", () => {
    expectTables([
      ["SELECT * FROM hr.a, (SELECT x, y FROM hr.b WHERE x IN (1, 2)) s, hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM ((SELECT 1 FROM hr.a) UNION (SELECT 2 FROM hr.b)) s, hr.c", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM hr.a WHERE EXISTS (SELECT 1 FROM hr.b, hr.c) ORDER BY x, y", ["hr.a", "hr.b", "hr.c"]],
      ["SELECT * FROM (FROM hr.a, hr.b UNION ALL FROM hr.c) s, hr.d", ["hr.a", "hr.b", "hr.c", "hr.d"]],
      ["SELECT * FROM (TABLE hr.a) s, hr.b", ["hr.a", "hr.b"]],
      ["SELECT * FROM (TABLE(f(1)) g, hr.a) s, hr.b", ["hr.a", "hr.b"]],
      [
        "SELECT * FROM (WITH one AS (SELECT 1), two AS (SELECT 2 FROM hr.a) SELECT * FROM two) s, hr.b",
        ["hr.a", "hr.b"],
      ],
      ["SELECT 1. FROM hr.a", ["hr.a"]],
      ["SELECT 1.FROM hr.a", ["hr.a"]],
      ["SELECT 1 FROM hr.a; SELECT x, y FROM hr.b", ["hr.a", "hr.b"]],
    ]);
  });

  test("a word that begins a clause elsewhere is a name where a table is expected, and an alias before a comma", () => {
    expectTables([
      ["SELECT * FROM settings s, format f", ["settings", "format"]],
      ["SELECT * FROM window, option", ["window", "option"]],
      ["SELECT * FROM (hr.a JOIN show s ON true, film)", ["hr.a", "show", "film"]],
      ['SELECT * FROM orders AS "limit", users', ["orders", "users"]],
      ["SELECT * FROM orders AS start, users", ["orders", "users"]],
      ["SELECT * FROM orders format, users", ["orders", "users"]],
      ['SELECT * FROM "join", [select], `where`', ["join", "select", "where"]],
    ]);
  });
});

describe("a name is read in its parts", () => {
  test("each part is what the statement wrote, without its quotes", () => {
    const cases: readonly (readonly [name: string, parts: readonly string[]])[] = [
      ["film", ["film"]],
      ["hr.Employee", ["hr", "Employee"]],
      ["shop.hr.employee", ["shop", "hr", "employee"]],
      ["linked.shop.hr.employee", ["linked", "shop", "hr", "employee"]],
      ['"my.schema"."t"', ["my.schema", "t"]],
      ["`my schema`.`t`", ["my schema", "t"]],
      ["[my.schema].[t]", ["my.schema", "t"]],
      ['"a""b"."c""d"', ['a"b', 'c"d']],
      ["hr /* the schema */ . -- and its table\n employee", ["hr", "employee"]],
      ["Sales..invoice", ["Sales", "", "invoice"]],
      ["linked...invoice", ["linked", "", "", "invoice"]],
      ["film.", ["film"]],
      ["film..", ["film"]],
      ["hr.order", ["hr", "order"]],
    ];
    expect(cases.map(([name]) => [name, readStatementNames(`SELECT * FROM ${name}`)])).toEqual(
      cases.map(([name, parts]) => [name, [parts]]),
    );
  });

  test("readStatementTables answers the same names with their parts joined", () => {
    const sql = 'SELECT * FROM Sales..invoice, "my.schema"."t"';
    expect(readStatementNames(sql)).toEqual([
      ["Sales", "", "invoice"],
      ["my.schema", "t"],
    ]);
    expect(readStatementTables(sql)).toEqual(["Sales..invoice", "my.schema.t"]);
  });

  test("a name is answered once, whatever its case, and a dot inside a part makes another name", () => {
    expect(readStatementNames('SELECT * FROM hr.Film, HR.film, "hr.film"')).toEqual([["hr", "Film"], ["hr.film"]]);
  });
});

describe("a name that is no table is not read as one", () => {
  test("the clauses after FROM hold no tables", () => {
    const clauses = [
      "WHERE a, b",
      "PREWHERE a, b",
      "GROUP a, b",
      "HAVING a, b",
      "ORDER a, b",
      "BY a, b",
      "LIMIT a, b",
      "OFFSET a, b",
      "FETCH a, b",
      "FOR a, b",
      "WINDOW a, b",
      "QUALIFY a, b",
      "UNION a, b",
      "INTERSECT a, b",
      "EXCEPT a, b",
      "MINUS a, b",
      "CONNECT a, b",
      "START a, b",
      "SELECT a, b",
      "SET a, b",
      "RETURNING a, b",
      "SETTINGS a, b",
      "FORMAT a, b",
      "OPTION a, b",
      "OUTPUT a, b",
      "VALUES a, b",
      "CLUSTER BY a, b",
      "INTO @a, b",
      "UPDATE @a, b",
      "ARRAY JOIN a, b",
      "LEFT ARRAY JOIN a, b",
      "LATERAL VIEW explode(m) t AS k, v",
      "|> EXTEND a, b",
      "; a, b",
    ];
    expectTables(clauses.map((clause) => [`SELECT * FROM film f ${clause}`, ["film"]]));
    expectTables(clauses.map((clause) => [`SELECT * FROM film f ${clause} JOIN actor ON true`, ["film", "actor"]]));
  });

  test("an operator behind a name makes it a value, whatever clause holds it", () => {
    const operators = ["=", "<", ">", "!=", "+", "-", "*", "/", "%", "||", "&", "^", "~", "::", "[1] +"];
    expectTables(operators.map((operator) => [`SELECT * FROM film ANYTHING x = 1, b${operator} 2`, ["film"]]));
    expectTables([
      ["SELECT * FROM film f SETTINGS a = 1, b = 2", ["film"]],
      ["FROM film |> SELECT a, b", ["film"]],
      // Some clients end a statement with a slash on a line of its own, and nothing is divided there.
      ["SELECT * FROM film\n/\n", ["film"]],
    ]);
  });

  test("arguments, value lists and column lists hold no tables", () => {
    expectTables([
      ["SELECT f(a, b), (c, d) FROM film WHERE (a, b) IN ((1, 2), (c, d))", ["film"]],
      ["INSERT INTO film (a, b) VALUES (c, d), (e, f)", ["film"]],
      ["SELECT * FROM (VALUES (1, true), (2, false)) v (id, ok), hr.b", ["hr.b"]],
      ["SELECT * FROM VALUES (a, b), (c, d)", []],
      ["SELECT EXTRACT(YEAR FROM d), x FROM film", ["film"]],
      ["SELECT a IS DISTINCT FROM x, y FROM film", ["film"]],
      ["SELECT NTH_VALUE(a, 2) FROM FIRST OVER (ORDER BY b), c FROM film", ["film"]],
      ["SELECT NTH_VALUE(a, 2) FROM LAST IGNORE NULLS OVER w, c FROM film", ["film"]],
      ["SELECT * FROM first, last", ["first", "last"]],
      ["SELECT * FROM first f, last l", ["first", "last"]],
    ]);
    const queries = ["PIVOT film ON a, b", "UNPIVOT film ON a, b", "DESCRIBE film", "SHOW tables", "SUMMARIZE film"];
    expectTables(queries.map((query) => [`SELECT * FROM (${query}) q, actor`, ["actor"]]));
  });

  test("a hint that is for a join joins nothing", () => {
    expectTables([["SELECT * FROM film USE INDEX FOR JOIN (i1, i2) WHERE true", ["film"]]]);
  });

  test("a clause that follows no readable table is still a clause", () => {
    expectTables([
      ["SELECT * FROM #recent r\nWHERE a = 1", []],
      ["SELECT * FROM #recent r\nJOIN hr.dept d ON true", ["hr.dept"]],
      ["SELECT * FROM #recent r\nLEFT JOIN hr.dept d ON true", ["hr.dept"]],
    ]);
    const words =
      "WHERE GROUP HAVING ORDER UNION INTERSECT EXCEPT LIMIT FOR SET ON OUTER INNER LEFT RIGHT FULL CROSS NATURAL".split(
        " ",
      );
    expectTables(words.map((word) => [`SELECT * FROM #recent r\n${word} x`, []]));
  });

  test("only a name of one part is taken away by a definition of the statement", () => {
    expectTables([
      ["WITH recent AS (SELECT 1 FROM hr.a) SELECT * FROM hr.recent, recent", ["hr.a", "hr.recent"]],
      ['WITH "a""b" AS (SELECT 1) SELECT * FROM "a""b", film', ["film"]],
      ['WITH recent AS (SELECT 1) SELECT * FROM "hr.recent"', ["hr.recent"]],
      ['WITH "hr.recent" AS (SELECT 1) SELECT * FROM hr.recent, "hr.recent"', ["hr.recent"]],
      ["CREATE VIEW film.newest AS (SELECT 1 FROM film, newest)", ["film", "newest"]],
    ]);
  });
});

describe("a word beside a keyword is no table", () => {
  test("UPDATE writes nothing where it says how rows are locked or what a key does", () => {
    expectTables([
      ["SELECT * FROM film FOR UPDATE SKIP LOCKED", ["film"]],
      ["SELECT * FROM film f FOR UPDATE OF f", ["film"]],
      ["SELECT * FROM film FOR UPDATE NOWAIT", ["film"]],
      ["SELECT * FROM film FOR UPDATE WAIT 5", ["film"]],
      ["SELECT * FROM film FOR NO KEY UPDATE SKIP LOCKED", ["film"]],
      ["INSERT INTO film VALUES (1) ON DUPLICATE KEY UPDATE x = 1", ["film"]],
      ["CREATE TABLE film (a int REFERENCES actor ON UPDATE CASCADE)", ["film"]],
      ["CREATE TRIGGER t AFTER UPDATE ON film", []],
      ["CREATE TRIGGER t AFTER UPDATE OF title ON film", []],
      ["UPDATE film SET x = 1", ["film"]],
      ["CREATE PUBLICATION p FOR TABLE film", ["film"]],
    ]);
  });

  test("IF EXISTS and IF NOT EXISTS stand between the keyword and its table", () => {
    expectTables([
      ["CREATE TABLE IF NOT EXISTS film (id int)", ["film"]],
      ["DROP TABLE IF EXISTS hr.film", ["hr.film"]],
      ["DROP TABLE if /* it */ exists film", ["film"]],
      ["UPDATE if SET x = 1", ["if"]],
      ["INSERT INTO if (a) VALUES (1)", ["if"]],
      ["SELECT * FROM if", ["if"]],
    ]);
  });

  test("ROWS FROM and FINAL TABLE stand before parentheses and are no tables themselves", () => {
    expectTables([
      ["SELECT * FROM ROWS FROM (f(1), g(2)) AS x, hr.dept", ["hr.dept"]],
      ["SELECT * FROM FINAL TABLE (INSERT INTO film VALUES (1))", ["film"]],
      ["SELECT * FROM OLD TABLE (UPDATE film SET x = 1) o, hr.dept", ["film", "hr.dept"]],
      ["SELECT * FROM NEW TABLE (INSERT INTO film VALUES (1))", ["film"]],
      ["SELECT * FROM rows, final f", ["rows", "final"]],
      ["SELECT * FROM old JOIN new ON true", ["old", "new"]],
      ["SHOW COLUMNS FROM rows FROM shop", ["rows", "shop"]],
    ]);
  });
});

describe("a hint, a column and a comment hold no table", () => {
  test("nothing between the parentheses of OPTION is a table", () => {
    const from = "SELECT * FROM dbo.a JOIN dbo.b ON a.id = b.id OPTION";
    const hints = [
      "(HASH JOIN, LOOP JOIN)",
      "(MERGE JOIN, RECOMPILE)",
      "(LOOP JOIN, MAXDOP 1)",
      "(TABLE HINT (a, INDEX (ix)))",
      "(OPTIMIZE FOR (@x = 1), TABLE HINT (a, FORCESEEK (ix (id)), TABLE b))",
    ];
    expectTables(hints.map((hint) => [`${from} ${hint}`, ["dbo.a", "dbo.b"]]));
  });

  test("USING without parentheses names columns behind a join, and tables behind DELETE FROM", () => {
    expectTables([
      ["SELECT * FROM hits ANY LEFT JOIN users USING user_id, date", ["hits", "users"]],
      ["SELECT * FROM hits JOIN visits USING CounterID, EventDate JOIN film USING a, b", ["hits", "visits", "film"]],
      ["DELETE FROM a USING b, c", ["a", "c"]],
      ["SELECT 1 FROM a JOIN b USING x; DELETE FROM c USING d, e", ["a", "b", "c", "e"]],
    ]);
  });

  test("a statement word right behind a parenthesis is no table", () => {
    expectTables([
      ["SELECT column_name FROM (DESCRIBE 'data.parquet')", []],
      ['SELECT * FROM (SUMMARIZE "Order Lines")', []],
      ['SELECT * FROM (TABLE "public"."film") f', ["public.film"]],
      ["SELECT * FROM (EXPLAIN SELECT * FROM t) e", ["t"]],
      [
        "INSERT INTO dbo.Archive SELECT * FROM (DELETE FROM dbo.Live OUTPUT deleted.*) AS d",
        ["dbo.Archive", "dbo.Live"],
      ],
      ["SELECT * FROM (INSERT INTO film VALUES (1) RETURNING id) f, actor", ["film", "actor"]],
      ["SELECT * FROM (UPDATE film SET x = 1 RETURNING id) f, actor", ["film", "actor"]],
      ["SELECT * FROM (MERGE INTO film USING actor ON true WHEN MATCHED THEN DELETE) f", ["film"]],
      ["SELECT * FROM merge, users", ["merge", "users"]],
      ["SELECT * FROM (merge), (show, users)", ["merge", "show", "users"]],
      ["SELECT * FROM (merge.film)", ["merge.film"]],
    ]);
  });

  test("two slashes in a FROM clause begin a comment", () => {
    expectTables([
      ["SELECT id FROM orders // open ones\nWHERE id > 0", ["orders"]],
      ["SELECT * FROM orders // open, unpaid\nWHERE id > 0", ["orders"]],
      ["SELECT * FROM orders o // open, unpaid\n, users // all, of them", ["orders", "users"]],
      ["SELECT * FROM // open, unpaid\norders", ["orders"]],
      ["SELECT a // b FROM orders", ["orders"]],
      ["DROP TABLE orders // open, unpaid", ["orders"]],
    ]);
  });

  test("the word behind a dot is read for a function and for a FROM that stands apart", () => {
    expectTables([
      ["SELECT pg_catalog.substring(name FROM start_at FOR 3) FROM sales.orders", ["sales.orders"]],
      ["SELECT pg_catalog.extract(year FROM o.placed_at) FROM sales.orders o", ["sales.orders"]],
      ["SELECT u. FROM users u", ["users"]],
      ["SELECT ... FROM shop.customers WHERE 1=1", ["shop.customers"]],
      ["SELECT t.from, t.to FROM film t", ["film"]],
      ["SELECT * FROM a JOIN b ON a.id = b.array JOIN c ON true", ["a", "b", "c"]],
    ]);
  });
});

describe("the forms a drafted statement often has", () => {
  test("a definition may say whether it is materialized", () => {
    expectTables([
      ["WITH totals AS MATERIALIZED (SELECT 1 FROM film) SELECT * FROM totals", ["film"]],
      ["WITH totals (n) AS NOT MATERIALIZED (SELECT 1 FROM film) SELECT * FROM totals", ["film"]],
      ["SELECT 1 AS materialized FROM materialized", ["materialized"]],
    ]);
  });

  test("an update of an alias names the table that has it", () => {
    expectTables([
      [
        "UPDATE e SET e.salary = 1 FROM dbo.Employees e JOIN dbo.Dept d ON d.id = e.dept_id",
        ["dbo.Employees", "dbo.Dept"],
      ],
      ["UPDATE E SET x = 1 FROM dbo.Employees AS [e] WHERE true", ["dbo.Employees"]],
      ["UPDATE e SET x = 1 FROM dbo.Employees WITH (NOLOCK) e", ["dbo.Employees"]],
      ["UPDATE e SET x = 1 FROM (dbo.Employees e JOIN dbo.Dept d ON true)", ["dbo.Employees", "dbo.Dept"]],
      ["UPDATE t SET x = 1 FROM (SELECT 1 FROM film) t", ["film"]],
      ["UPDATE film SET x = 1 FROM film_text t", ["film", "film_text"]],
      ["UPDATE hr.e SET x = 1 FROM film e", ["hr.e", "film"]],
      ["UPDATE e SET x = 1 FROM film E", ["film"]],
      ["INSERT INTO film SELECT * FROM actor film", ["film", "actor"]],
      ["UPDATE film SET x = 1 FROM (SELECT 1 FROM actor film) t", ["film", "actor"]],
      ["UPDATE film SET x = (SELECT 1 FROM actor film)", ["film", "actor"]],
      ["UPDATE film SET x = 1; SELECT * FROM actor film", ["film", "actor"]],
      ["SELECT * FROM actor film UPDATE film SET x = 1", ["actor", "film"]],
    ]);
  });

  test("a column called table is no keyword", () => {
    expectTables([
      ["SELECT table AS t FROM system.parts", ["system.parts"]],
      ["SELECT table, sum(rows) FROM system.parts GROUP BY table LIMIT 5", ["system.parts"]],
      ["SELECT DISTINCT table name FROM system.parts", ["system.parts"]],
      ["SELECT 1 FROM system.parts ORDER BY table DESC", ["system.parts"]],
      ["SELECT 1 FROM system.parts WHERE table = 'x' AND (table LIKE 'x' OR table IS NULL)", ["system.parts"]],
      ["SELECT 1 FROM system.parts p JOIN film f ON table IN ('x')", ["system.parts", "film"]],
      ["FROM film JOIN actor ON table IN ('x')", ["film", "actor"]],
      ["SELECT COUNT(DISTINCT table name) FROM film", ["film"]],
      ["UPDATE film SET x = 1 WHERE table IS NULL", ["film"]],
      ["CREATE TABLE film (id int, table text)", ["film"]],
      ["CREATE TABLE film (table text)", ["film"]],
      ["ALTER TABLE film PARTITION BY table SETTINGS a = 1", ["film"]],
    ]);
  });

  test("TABLE names a table as a query of its own and in a statement about one", () => {
    const statements = [
      "TABLE film",
      "(TABLE film)",
      "SELECT * FROM (TABLE film ORDER BY id) f",
      "SELECT 1 UNION ALL TABLE film",
      "SELECT 1 EXCEPT TABLE film",
      "SELECT 1 WHERE 1 IN (TABLE film)",
      "SELECT 1, (TABLE film) AS x",
      "SELECT 1, COALESCE(x, ((TABLE film)))",
      "SELECT 1; TABLE film",
      "SELECT 1\nDROP TABLE film",
      "SELECT 1\nCREATE TABLE film (id int)",
      "SELECT 1\nALTER TABLE film ADD x int",
      "SELECT 1\nTRUNCATE TABLE film",
      "CREATE TABLE film (id int)",
      "CREATE OR REPLACE TABLE film (id int)",
      "CREATE TEMPORARY TABLE film (id int)",
      "ALTER TABLE film ADD x int",
      "DROP TABLE film",
      "TRUNCATE TABLE film",
      "LOCK TABLE film IN SHARE MODE",
      "COMMENT ON TABLE film IS 'x'",
      "GRANT ALL ON TABLE film TO x",
      "GRANT SELECT ON TABLE film TO x",
      "CREATE PUBLICATION p FOR TABLE film",
      "WITH one AS (SELECT 1) TABLE film",
    ];
    expectTables(statements.map((sql) => [sql, ["film"]]));
  });

  test("a word between a write and its table is stepped over, and is a name where no table follows", () => {
    expectTables([
      ["UPDATE OR IGNORE film SET x = 1", ["film"]],
      ["UPDATE OR INSERT INTO film (id) VALUES (1)", ["film"]],
      ["UPDATE IGNORE film SET x = 1", ["film"]],
      ["UPDATE LOW_PRIORITY IGNORE `film` SET x = 1", ["film"]],
      ["UPDATE TOP (5) film SET x = 1", ["film"]],
      ["UPDATE TOP (5) PERCENT film SET x = 1", ["film"]],
      ["UPDATE TOP (ABS(5)) film SET x = 1", []],
      ["UPDATE STATISTICS film", ["film"]],
      ["UPDATE ignore SET x = 1", ["ignore"]],
      ["UPDATE ignore AS i SET x = 1", ["ignore"]],
      ["UPDATE top SET x = 1", ["top"]],
      ["INSERT INTO TABLE film SELECT 1", ["film"]],
      ["INSERT OVERWRITE TABLE film SELECT 1", ["film"]],
      ["SELECT * INTO TEMP TABLE t2 FROM film", ["t2", "film"]],
      ["SELECT * INTO TEMPORARY t2 FROM film", ["t2", "film"]],
      ["SELECT * INTO UNLOGGED TABLE t2 FROM film", ["t2", "film"]],
      ["INSERT INTO temp (a) VALUES (1)", ["temp"]],
      ["ALTER TABLE statistics ADD x int", ["statistics"]],
      ["SELECT * FROM film INTO OUTFILE '/x'", ["film"]],
      ["SELECT * FROM film INTO DUMPFILE '/x'", ["film"]],
      ["INSERT INTO FUNCTION file('x') SELECT * FROM film", ["film"]],
      ["SELECT * FROM film WITH RS USE AND KEEP UPDATE LOCKS", ["film"]],
    ]);
  });
});

test("a statement of 200,000 characters is read in linear time", () => {
  const statements = [
    `SELECT * FROM ${Array.from({ length: 12_000 }, (_, index) => `hr.table_${index} t`).join(", ")}`,
    `SELECT * FROM ${"(".repeat(100_000)}film${")".repeat(100_000)}`,
    `SELECT ${"(".repeat(100_000)}1${")".repeat(100_000)} FROM film`,
    `SELECT * FROM film${" ".repeat(200_000)}, actor`,
    `SELECT * FROM film${".".repeat(200_000)}`,
    `SELECT * FROM film${".".repeat(1_000_000)}b`,
    `SELECT * FROM film f WHERE ${"a.b = 'x' AND ".repeat(14_000)} true`,
    `SELECT * FROM film ${"/* x */ FORMAT ".repeat(13_000)}`,
  ];
  const began = performance.now();
  const counts = statements.map((sql) => readStatementTables(sql).length);
  const elapsed = performance.now() - began;

  expect(counts).toEqual([12_000, 1, 1, 2, 1, 1, 1, 1]);
  // Milliseconds on any machine; reading each part again for the next one takes minutes.
  expect(elapsed).toBeLessThan(3_000);
});

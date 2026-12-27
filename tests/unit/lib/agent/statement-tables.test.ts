import { describe, expect, test } from "bun:test";
import { readStatementTables } from "@/lib/agent/statement-tables";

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
    comma — the list ended at the first table and every later name escaped the
    unknown-table finding entirely. An invented table hidden behind a quoted alias is
    precisely what this validation exists to catch (#396 review).
  */
  test("a quoted alias does not end the list that follows it", () => {
    expect(readStatementTables('SELECT * FROM film AS "f", payments')).toEqual(["film", "payments"]);
    expect(readStatementTables('SELECT * FROM film "f", payments')).toEqual(["film", "payments"]);
  });

  /*
    `replace` with a string pattern rewrites ONE occurrence, so a name with two doubled
    delimiters came back still holding one and never matched the inventory — a real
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
    expect(readStatementTables("SELECT * FROM ONLY film")).toEqual([]);
    expect(readStatementTables("SELECT 1 FROM")).toEqual([]);
  });
});

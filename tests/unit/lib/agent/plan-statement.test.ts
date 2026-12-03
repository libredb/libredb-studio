import { describe, expect, test } from "bun:test";
import {
  isPlanRefusal,
  PLAN_NO_STATEMENT_MARKER,
  type PlanDraftConnection,
  readPlanStatement,
} from "@/lib/agent/plan-draft";
import { readStatementTables, validatePlanStatement } from "@/lib/agent/plan-statement";
import { languageServer } from "@/lib/agent/languages/server";
import type { AgentInventory } from "@/lib/agent/types";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { BUNDLED_FENCE_TAGS, bundledDraftConnection } from "../../../helpers/bundled-fence-tags";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { codeStatementLanguageRow } from "@/lib/db/destructive-commands";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseType } from "@/lib/types";

/**
 * An engine other than etcd whose statements are a code language of Studio's and whose record holds a statement
 * grammar, read at run time so the etcd fence case is held by whichever such engine ships, throwing when none is left.
 */
function otherCodeEngine(): DatabaseType {
  const found = SHIPPED_DATABASE_TYPES.find(
    (type) =>
      type !== "etcd" && codeStatementLanguageRow(type) !== null && servedEngineRecord(type).statementGrammar !== null,
  );
  if (found === undefined)
    throw new Error("no shipped engine but etcd speaks a code language under a statement grammar");
  return found;
}

/**
 * The statement a plan run drafted, made a fact rather than a parse (the plan-mode
 * SQL-generator design of 2026-08-15, work item 5).
 *
 * Three properties are what this module is for, and each is asserted rather than
 * assumed:
 *
 *  1. **The fence is read by CommonMark's rule, not by "find some backticks".** A
 *     one-line ```` ```sql SELECT 1``` ```` is NOT an opener, because a backtick may
 *     not appear in an info string — the rule `src/components/rich-text.tsx` adopted
 *     in #389 after such a line swallowed the whole rest of a plan into one block.
 *     The two readers have to agree: the browser renders what this records.
 *  2. **The refusal is an outcome, not a failure.** `NO STATEMENT:` is a convention
 *     in the output rather than a tool, which is what lets a toolless mode have two
 *     mechanically distinguishable legitimate endings.
 *  3. **Nothing here claims a statement will RUN.** The inventory records what
 *     exists, not what the user's role may select from, and the shared statement
 *     guard's own docblock says a `null` violation is not a safety claim. So the
 *     tests below pin what the validation reports and, deliberately, what it does
 *     not: an unknown table is recorded, a write is marked, and neither is blocked.
 */

/**
 * A PostgreSQL capture, spelled the way `context-snapshot.ts` spells one: the kinds the
 * engine declared, and one entry per object listed under them. `film_ratings` is a view,
 * which a PostgreSQL inventory really does carry beside its tables.
 */
const INVENTORY: AgentInventory = {
  objects: [
    { name: "public.film", kind: "table", columns: [], indexes: [] },
    { name: "public.actor", kind: "table", columns: [], indexes: [] },
    { name: "public.film_ratings", kind: "view", columns: [], indexes: [] },
  ],
  kinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  ],
};

/**
 * A DUCKDB capture, and the engine matters here rather than being a second flavour of the
 * same fixture.
 *
 * DuckDB is one of the three engines an agent run executes on, it declares a `macro` kind
 * with `role: "routine"`, and `duckdb/objects.ts` lists macros by their bare
 * `function_name` from `duckdb_functions()`. So a macro's inventory entry is
 * `main.order_total` and NOT PostgreSQL's overload form `order_total(integer)` - which is
 * exactly why this fixture is spelled DuckDB's way. A check written against the
 * PostgreSQL spelling passes whether it filters or not, because no bare name a statement
 * could write ever matches a name carrying an argument list.
 */
const DUCKDB_INVENTORY: AgentInventory = {
  objects: [
    { name: "main.orders", kind: "table", columns: [], indexes: [] },
    { name: "main.order_total", kind: "macro", columns: [], indexes: [] },
  ],
  kinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "macro", role: "routine", label: "Macro", labelPlural: "Macros" },
  ],
};

/** SQLite's inventory carries bare names, which is why matching cannot be strict. */
const SQLITE_INVENTORY: AgentInventory = { objects: [{ name: "film", columns: [], indexes: [] }] };

describe("the drafted statement is read out of the closing prose", () => {
  test("a fenced block tagged with the engine is the statement", () => {
    const draft = readPlanStatement(
      [
        "Here is what I would run.",
        "",
        "```postgres",
        "SELECT title FROM film;",
        "```",
        "",
        "It reads one table.",
      ].join("\n"),
      BUNDLED_FENCE_TAGS,
    );

    expect(draft).toEqual({ kind: "statement", sql: "SELECT title FROM film;", tag: "postgres" });
  });

  test("an untagged fence still carries a statement", () => {
    const draft = readPlanStatement(["```", "SELECT 1", "```"].join("\n"), BUNDLED_FENCE_TAGS);

    expect(draft).toEqual({ kind: "statement", sql: "SELECT 1", tag: undefined });
  });

  test("prose with no fence at all drafts nothing", () => {
    expect(
      readPlanStatement("I would start by inspecting the indexes on the orders table.", BUNDLED_FENCE_TAGS),
    ).toEqual({
      kind: "absent",
    });
  });

  test("an empty fence drafts nothing, rather than an empty statement", () => {
    expect(readPlanStatement(["```sql", "   ", "```"].join("\n"), BUNDLED_FENCE_TAGS)).toEqual({ kind: "absent" });
  });

  /*
    The #389 defect, in this reader. `\`\`\`sql SELECT 1\`\`\`` carries a backtick in
    its info string, so CommonMark does not open a block there — and that rule is the
    only thing standing between one malformed line and a reader that swallows every
    line after it as SQL. It stays the prose it renders as, and the run drafted
    nothing.
  */
  test("a whole fence written on one line is not an opener, and swallows nothing", () => {
    expect(readPlanStatement("```sql SELECT 1```\nand then check the plan.", BUNDLED_FENCE_TAGS)).toEqual({
      kind: "absent",
    });
  });

  /*
    The contract asks for ONE statement. When a run writes more blocks anyway, the
    first is the deliverable and the rest are illustration: nothing here can tell
    which of several a user meant, and #389's per-block control in the rail still
    offers every one of them by hand.
  */
  test("the first fenced block is the deliverable when a run writes several", () => {
    const draft = readPlanStatement(
      ["```sql", "SELECT title FROM film;", "```", "compare that with", "```sql", "SELECT 1;", "```"].join("\n"),
      BUNDLED_FENCE_TAGS,
    );

    expect(draft).toEqual({ kind: "statement", sql: "SELECT title FROM film;", tag: "sql" });
  });

  /*
    The tag dimension of the agreement this reader claims with `renderProse`, and the
    half that was missing until 2026-08-15: the two agreed about where a fence STARTS
    and not about which block is a statement. The rail offers the editor only a block
    whose tag names a query language, so a run that opens with an illustration and
    writes its SQL below had the illustration recorded as its deliverable — shown in
    the statement card, and, because the guard reads prose as `NO_STATEMENT`, marked
    there as SQL that may change data.

    Both readers now ask `isQueryFenceTag` the same question.
  */
  test("an illustration the model tagged as something else is not the deliverable", () => {
    const draft = readPlanStatement(
      [
        "The shape of the answer:",
        "```text",
        "title | rentals",
        "```",
        "and the statement that produces it:",
        "```postgres",
        "SELECT title FROM film;",
        "```",
      ].join("\n"),
      BUNDLED_FENCE_TAGS,
    );

    expect(draft).toEqual({ kind: "statement", sql: "SELECT title FROM film;", tag: "postgres" });
  });

  /*
    Fail-closed, the same posture the rail takes: the model said what the block is,
    and recording a shell script as this run's SQL deliverable would be the server
    contradicting it. The run then has no statement, which the verdict reads as the
    shortfall it is rather than as a success.
  */
  test("a run whose only block is not a query language drafted no statement", () => {
    expect(readPlanStatement(["```bash", "pg_dump dvdrental", "```"].join("\n"), BUNDLED_FENCE_TAGS)).toEqual({
      kind: "absent",
    });
  });

  /*
    A run cut off at its turn limit or its deadline ends mid-block, and the statement
    it had written by then is the half the user came for. `renderProse` makes the same
    call for the same reason, and the two readers agreeing is what keeps the rail from
    showing a block the ledger does not record.
  */
  test("a fence the run never closed still carries what it holds", () => {
    expect(readPlanStatement(["```sql", "SELECT title", "FROM film"].join("\n"), BUNDLED_FENCE_TAGS)).toEqual({
      kind: "statement",
      sql: "SELECT title\nFROM film",
      tag: "sql",
    });
  });

  test("the refusal marker is an outcome of its own, and carries what it says is missing", () => {
    const draft = readPlanStatement(
      [`${PLAN_NO_STATEMENT_MARKER} the inventory has no table of payments.`, "Which table records them?"].join("\n"),
      BUNDLED_FENCE_TAGS,
    );

    expect(draft).toEqual({ kind: "refusal", detail: "the inventory has no table of payments." });
  });

  /*
    This test previously asserted the opposite — that a bare marker "is still a
    refusal" — and that is worth recording rather than quietly replacing. The
    convention exists so a run that cannot draft says WHAT it lacks and asks for it;
    a token with nothing after it says neither, and accepting it let the emptiest
    output a model can produce satisfy the one check built to stop a run being scored
    as answered when it answered nothing (#396 review).
  */
  test("a refusal marker with nothing after it is not a refusal", () => {
    expect(readPlanStatement("NO STATEMENT:", BUNDLED_FENCE_TAGS)).toEqual({ kind: "absent" });
    expect(readPlanStatement("NO STATEMENT:   ", BUNDLED_FENCE_TAGS)).toEqual({ kind: "absent" });
  });

  test("a bare marker does not suppress a statement written beside it", () => {
    // The precedence rule is refusal-beats-block, and a bare marker is not a refusal,
    // so the block is still this run's deliverable rather than being lost to a token.
    const draft = readPlanStatement(["NO STATEMENT:", "", "```sql", "SELECT 1;", "```"].join("\n"), BUNDLED_FENCE_TAGS);

    expect(draft).toEqual({ kind: "statement", sql: "SELECT 1;", tag: "sql" });
  });

  test("the bar is substance and not a question mark", () => {
    // A refusal phrased as an imperative request is a proper refusal; requiring "?"
    // would fail it for its grammar.
    const draft = readPlanStatement("NO STATEMENT: tell me which column records the rental price.", BUNDLED_FENCE_TAGS);

    expect(draft).toEqual({ kind: "refusal", detail: "tell me which column records the rental price." });
  });

  /*
    The fence tag is the model saying which engine it wrote for. A block tagged for a
    DIFFERENT engine than the connection is not this run's deliverable: the recorder
    stamps the event with the connection's own dialect, so taking it would file the
    model's MySQL as PostgreSQL and report the run as answered (#396 review).
  */
  test("a block tagged for another engine is not this run's deliverable", () => {
    const text = ["```mysql", "SELECT 1;", "```"].join("\n");

    expect(readPlanStatement(text, BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres"))).toEqual({
      kind: "absent",
    });
    expect(readPlanStatement(text, BUNDLED_FENCE_TAGS, bundledDraftConnection("mysql"))).toEqual({
      kind: "statement",
      sql: "SELECT 1;",
      tag: "mysql",
    });
  });

  test("an alias that names the connection's engine is this run's deliverable", () => {
    const draft = readPlanStatement(
      ["```postgresql", "SELECT 1;", "```"].join("\n"),
      BUNDLED_FENCE_TAGS,
      bundledDraftConnection("postgres"),
    );

    expect(draft).toEqual({ kind: "statement", sql: "SELECT 1;", tag: "postgresql" });
  });

  test("a generic or absent tag names no engine, so it contradicts none", () => {
    for (const fence of ["```sql", "```"]) {
      const draft = readPlanStatement(
        [fence, "SELECT 1;", "```"].join("\n"),
        BUNDLED_FENCE_TAGS,
        bundledDraftConnection("postgres"),
      );
      expect(draft.kind).toBe("statement");
    }
  });

  test("a conflicting block does not hide the run's real one", () => {
    const draft = readPlanStatement(
      ["```mysql", "SELECT 1;", "```", "", "```postgres", "SELECT 2;", "```"].join("\n"),
      BUNDLED_FENCE_TAGS,
      bundledDraftConnection("postgres"),
    );

    expect(draft).toEqual({ kind: "statement", sql: "SELECT 2;", tag: "postgres" });
  });

  /*
    #1085. `promql` is a language tag, and it still names one engine: every PromQL server this
    product reaches, VictoriaMetrics included, connects through the `prometheus` type-id. So a
    PromQL block on any other connection is the `mysql` case above, and a monitoring question
    invites exactly that shape: the exporter metric first, then the SQL that answers the question.
    Read as naming no engine, the PromQL was filed as this run's PostgreSQL statement.
  */
  test("a PromQL block is not the deliverable of a run on another engine", () => {
    const promql = ["```promql", "pg_replication_lag_seconds > 30", "```"].join("\n");
    const sql = ["```postgres", "SELECT client_addr, replay_lag FROM pg_stat_replication;", "```"].join("\n");

    expect(readPlanStatement(promql, BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres"))).toEqual({
      kind: "absent",
    });
    expect(
      readPlanStatement([promql, "", sql].join("\n"), BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres")),
    ).toEqual({
      kind: "statement",
      sql: "SELECT client_addr, replay_lag FROM pg_stat_replication;",
      tag: "postgres",
    });
  });

  test("a PromQL block is still the deliverable of a Prometheus run", () => {
    const expression = "sum by (job) (rate(prometheus_http_requests_total[5m]))";
    const promql = ["```promql", expression, "```"].join("\n");

    expect(readPlanStatement(promql, BUNDLED_FENCE_TAGS, bundledDraftConnection("prometheus"))).toEqual({
      kind: "statement",
      sql: expression,
      tag: "promql",
    });
    // With no connection to contradict, a named engine rejects nothing, the rule every tag follows.
    expect(readPlanStatement(promql, BUNDLED_FENCE_TAGS)).toEqual({
      kind: "statement",
      sql: expression,
      tag: "promql",
    });
  });

  /*
    Neo4j spec 6.4. `cypher` is a language tag, and it still names one engine while `neo4j` is the only
    type-id that runs Cypher: the `promql` case. Read as naming no engine, a Cypher block on a PostgreSQL
    run was filed as that run's statement.
  */
  test("a Cypher block is the deliverable of a Neo4j run, and of no other engine's", () => {
    const statement = "MATCH (n:Person) RETURN n";
    const cypher = ["```cypher", statement, "```"].join("\n");

    expect(readPlanStatement(cypher, BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres"))).toEqual({
      kind: "absent",
    });
    expect(readPlanStatement(cypher, BUNDLED_FENCE_TAGS, bundledDraftConnection("neo4j"))).toEqual({
      kind: "statement",
      sql: statement,
      tag: "cypher",
    });
  });

  /*
    InfluxDB spec 6.5. `influxql` is a language tag that names one engine, `influxdb` (the `promql` rule): its
    block is the deliverable of an InfluxDB run and of no other engine's, and an InfluxDB 3 run, whose language
    is DataFusion SQL, is another engine.
  */
  test("an InfluxQL block is the deliverable of an InfluxDB run, and of no other engine's", () => {
    const statement = 'SELECT * FROM "home".."cpu" WHERE time > now() - 1h';
    const influxql = ["```influxql", statement, "```"].join("\n");
    const influxdb = ["```influxdb", statement, "```"].join("\n");

    expect(readPlanStatement(influxql, BUNDLED_FENCE_TAGS, bundledDraftConnection("postgres"))).toEqual({
      kind: "absent",
    });
    expect(readPlanStatement(influxql, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb3"))).toEqual({
      kind: "absent",
    });
    expect(readPlanStatement(influxql, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb"))).toEqual({
      kind: "statement",
      sql: statement,
      tag: "influxql",
    });
    expect(readPlanStatement(influxdb, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb"))).toEqual({
      kind: "statement",
      sql: statement,
      tag: "influxdb",
    });
    expect(readPlanStatement(influxdb, BUNDLED_FENCE_TAGS, bundledDraftConnection("influxdb3"))).toEqual({
      kind: "absent",
    });
  });

  /*
    #1089. An etcd run fences its command as ```etcd, the connection's type-id, and that block is its
    deliverable; the shell tags a model might write instead name no engine (fence-tags.ts).
  */
  test("a command fenced as etcd is the deliverable of an etcd run, and of no other engine's", () => {
    const command = "get /app/config/ --prefix --limit=50";
    const etcd = ["```etcd", command, "```"].join("\n");

    expect(readPlanStatement(etcd, BUNDLED_FENCE_TAGS, bundledDraftConnection("etcd"))).toEqual({
      kind: "statement",
      sql: command,
      tag: "etcd",
    });
    expect(readPlanStatement(etcd, BUNDLED_FENCE_TAGS, bundledDraftConnection(otherCodeEngine()))).toEqual({
      kind: "absent",
    });
  });

  /*
    A run that refused and also pasted an illustrative block has not drafted a
    deliverable, and offering that block to the editor as the answer would be exactly
    the mislabelling this event exists to prevent.
  */
  test("a refusal outside a fence beats a block written beside it", () => {
    const draft = readPlanStatement(
      ["NO STATEMENT: no table records payments.", "", "```sql", "SELECT 1;", "```"].join("\n"),
      BUNDLED_FENCE_TAGS,
    );

    expect(draft).toEqual({ kind: "refusal", detail: "no table records payments." });
  });

  /*
    Inside a fence nothing is prose — the rule `renderProse` follows line for line —
    so a statement that merely CONTAINS the marker text is a statement, not a refusal.
  */
  test("the marker inside a fence is part of the statement, not a refusal", () => {
    const draft = readPlanStatement(
      ["```sql", "SELECT 'NO STATEMENT: none' AS note", "```"].join("\n"),
      BUNDLED_FENCE_TAGS,
    );

    expect(draft).toEqual({ kind: "statement", sql: "SELECT 'NO STATEMENT: none' AS note", tag: "sql" });
  });

  /*
    Measured, and it is our defect rather than the models'. `no-statement` blocks four cells
    and four of the losing runs across THREE models, `qwen3:4b` among them, end with exactly
    this:

        NO STATEMENT:
        The provided schema inventory includes the complete answer to the question, so a
        runnable SQL query is not needed. The question that would allow writing such a
        statement is: "..."

    The marker line ends where it ends and the explanation starts on the next line. Every one
    of those runs did what plan mode asks — refused, said what was missing, asked the one
    question — and every one was scored as having said nothing, because this reader looked
    only at the remainder of the marker's OWN line and found it empty.

    The #396 rule the empty check exists for is untouched: a marker with nothing after it
    ANYWHERE is still `absent`, because the convention exists so the run says what it lacks
    and a token that says nothing is not the ending the mode is for. What changes is where
    "after it" is allowed to be.
  */
  test("a refusal whose reason begins on the next line is still a refusal", () => {
    expect(readPlanStatement("NO STATEMENT:\nThe inventory has no table of payments.", BUNDLED_FENCE_TAGS)).toEqual({
      kind: "refusal",
      detail: "The inventory has no table of payments.",
    });
    // Trailing space after the marker, and a blank line before the reason: both measured.
    expect(readPlanStatement("NO STATEMENT: \n\nThe inventory has no table of payments.", BUNDLED_FENCE_TAGS)).toEqual({
      kind: "refusal",
      detail: "The inventory has no table of payments.",
    });
  });

  test("a marker with nothing after it anywhere is still not a refusal", () => {
    expect(readPlanStatement("NO STATEMENT:", BUNDLED_FENCE_TAGS)).toEqual({ kind: "absent" });
    expect(readPlanStatement("NO STATEMENT:\n\n   \n", BUNDLED_FENCE_TAGS)).toEqual({ kind: "absent" });
  });

  test("only the first refusal line is read, so a run repeating itself says one thing", () => {
    expect(readPlanStatement("NO STATEMENT: first.\nNO STATEMENT: second.", BUNDLED_FENCE_TAGS)).toEqual({
      kind: "refusal",
      detail: "first.",
    });
  });

  /*
    The timeline and the goal verifier ask only whether a run refused, and a refusal is read from the lines outside
    every fence, so it never depends on which engine a fence tag names. Each closing of this file's refusal cases,
    and each shape around them, is asked of both readers, under the bundled catalog's fence tags, a planted
    catalog's and none.
  */
  test("isPlanRefusal is readPlanStatement's refusal under every catalog's fence tags", () => {
    const planted = new Map([
      ["acmefence", "acmefence"],
      ["acmefenceql", "acmefence"],
    ]);
    const closings = [
      "NO STATEMENT: tell me which column records the rental price.",
      "NO STATEMENT:\nThe inventory has no table of payments.",
      "NO STATEMENT: \n\nThe inventory has no table of payments.",
      "NO STATEMENT:",
      "NO STATEMENT:\n\n   \n",
      "NO STATEMENT: first.\nNO STATEMENT: second.",
      ["NO STATEMENT:", "", "```sql", "SELECT 1;", "```"].join("\n"),
      ["NO STATEMENT: no table records payments.", "", "```sql", "SELECT 1;", "```"].join("\n"),
      ["```sql", "SELECT 'NO STATEMENT: none' AS note", "```"].join("\n"),
      ["```text", "NO STATEMENT: an illustration", "```", "NO STATEMENT: the real one."].join("\n"),
      ["```mysql", "SELECT 1;", "```", "", "NO STATEMENT: written after a block."].join("\n"),
      ["```sql", "NO STATEMENT: inside a fence never closed"].join("\n"),
      "SELECT 1;\nThis query returns one row.",
      "I would start by inspecting the indexes on the orders table.",
      "",
    ];
    for (const closing of closings) {
      for (const tags of [BUNDLED_FENCE_TAGS, planted, new Map<string, string>()]) {
        expect({ closing, refused: isPlanRefusal(closing) }).toEqual({
          closing,
          refused: readPlanStatement(closing, tags).kind === "refusal",
        });
      }
    }
    expect(closings.filter((closing) => isPlanRefusal(closing)).length).toBe(7);
  });
});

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

describe("a drafted statement is validated before anything offers it", () => {
  test("a read of tables the inventory holds is read-only with nothing unknown", () => {
    expect(validatePlanStatement("SELECT title FROM film JOIN actor ON true", INVENTORY, "sql")).toEqual({
      readOnly: true,
      guardApplicable: true,
      identifiers: { kind: "checked", unknownTables: [] },
    });
  });

  test("a table the inventory does not hold is recorded, and the statement is not dropped", () => {
    const validation = validatePlanStatement("SELECT * FROM film JOIN payments ON true", INVENTORY, "sql");

    expect(validation.readOnly).toBe(true);
    expect(validation.identifiers).toEqual({ kind: "checked", unknownTables: ["payments"] });
  });

  /*
    The engines qualify their inventories differently — PostgreSQL records
    `public.film`, SQLite records `film` — so a strict comparison would report every
    SQLite statement's tables as unknown. The leniency is stated where it is spent:
    a name matching a same-named table in another schema is accepted here.
  */
  test("a bare name matches the qualified inventory entry it names, and the other way round", () => {
    expect(validatePlanStatement("SELECT * FROM film", INVENTORY, "sql").identifiers).toEqual({
      kind: "checked",
      unknownTables: [],
    });
    expect(validatePlanStatement("SELECT * FROM main.film", SQLITE_INVENTORY, "sql").identifiers).toEqual({
      kind: "checked",
      unknownTables: [],
    });
  });

  /*
    The inventory a run reasons over is no longer a list of tables (#789): a PostgreSQL
    capture carries the schema's views, sequences and functions under the kind the engine
    declared for each. Only what a statement can NAME may answer this check, and the gate
    is the declared ROLE.

    `readStatementTables` already drops `FROM order_total(1)`, because a name followed by an
    open parenthesis in a table position is a function call, so what reaches here is a bare
    `FROM order_total` - which DuckDB cannot resolve to that macro at all.
    Affirming it as inventoried is the #414 class in one sentence: the run is told the
    object it named exists, in the words the model will read as "this will run".
  */
  test("a name the inventory holds only as a MACRO is reported, because a bare name cannot address one", () => {
    const validation = validatePlanStatement("SELECT * FROM order_total", DUCKDB_INVENTORY, "sql");

    expect(validation.identifiers).toEqual({ kind: "checked", unknownTables: ["order_total"] });
  });

  test("the table beside it in the same DuckDB inventory is still found, so the filter narrows and does not empty", () => {
    expect(validatePlanStatement("SELECT * FROM orders", DUCKDB_INVENTORY, "sql").identifiers).toEqual({
      kind: "checked",
      unknownTables: [],
    });
  });

  test("a VIEW is not reported, because its declared role is relation and a statement may select from it", () => {
    expect(validatePlanStatement("SELECT * FROM film_ratings", INVENTORY, "sql").identifiers).toEqual({
      kind: "checked",
      unknownTables: [],
    });
  });

  test("an inventory recorded before kinds existed still answers for every entry it holds", () => {
    // The transitional case, and it is the reason absence is KEPT: a ledger written before
    // #789 declares no kinds, and reporting every table in it as unknown would be a false
    // alarm on every resumed run.
    expect(validatePlanStatement("SELECT * FROM film", SQLITE_INVENTORY, "sql").identifiers).toEqual({
      kind: "checked",
      unknownTables: [],
    });
  });

  /*
    A run with no inventory validated NOTHING, and says so. Reporting an empty
    unknown-table list here would claim every table checked out against an inventory
    that was never read — the precision this repository keeps being caught claiming.
  */
  test("an ungrounded run reports no identifier check rather than an empty one", () => {
    expect(validatePlanStatement("SELECT * FROM anything", null, "sql").identifiers).toEqual({ kind: "no-inventory" });
  });

  /*
    The owner's decision: a write is MARKED, never blocked. The classification is the
    shared guard in `src/lib/db/operations/statement-guard.ts` and not a second SQL
    reader — two wordings of one rule is how #350 happened — so the violation it
    reports travels with the mark.
  */
  test("a write is marked with the guard's own reason, and still recorded", () => {
    expect(validatePlanStatement("DELETE FROM film", INVENTORY, "sql")).toEqual({
      readOnly: false,
      guardApplicable: true,
      guardViolation: "NON_READ_STATEMENT",
      identifiers: { kind: "checked", unknownTables: [] },
    });
  });

  test("a read carrying a writing CTE is marked too, since its head says nothing about what it does", () => {
    const validation = validatePlanStatement(
      "WITH gone AS (DELETE FROM film RETURNING id) SELECT * FROM gone",
      null,
      "sql",
    );

    expect(validation.readOnly).toBe(false);
    expect(validation.guardViolation).toBe("SIDE_EFFECT_KEYWORD");
  });

  test("two statements are not read-only either, and the guard says which objection it had", () => {
    expect(validatePlanStatement("SELECT 1; SELECT 2", null, "sql").guardViolation).toBe("MULTIPLE_STATEMENTS");
  });
});

/*
  #414. Grounding reached the engines that speak no SQL, and both halves of this
  validation were wrong on them at once — which was invisible until then, because
  nothing recorded a plan statement on an engine outside PostgreSQL and SQLite.

  The guard reads every string as SQL: `db.orders.aggregate([...])` leads with the word
  `DB`, `INFO memory` with `INFO`, `SCAN 0 MATCH ...` with `SCAN`, and none of those is
  in its read allowlist, so a correct, purely-reading MongoDB or another command
  language's draft came back `NON_READ_STATEMENT` every time, and structurally so: no command of either engine can
  ever lead with SELECT, VALUES, TABLE or EXPLAIN. The identifier half is wrong in the
  opposite direction: `readStatementTables` finds no table keyword in any of them, so it
  answers `[]`, which `checked` renders as "every table it names is in the inventory".
*/
describe("an engine whose statements are not SQL is not judged by a SQL reader (#414)", () => {
  const AGGREGATION = 'db.orders.aggregate([{ $group: { _id: "$customerId", n: { $sum: 1 } } }])';

  test("the guard declines to judge rather than reporting an objection it did not have", () => {
    const validation = validatePlanStatement(AGGREGATION, INVENTORY, "json");

    expect(validation.guardApplicable).toBe(false);
    // `false` and not `true`: a guard that read nothing has established nothing, and
    // `true` here would be it vouching for text it never examined.
    expect(validation.readOnly).toBe(false);
    // And no reason code, because there was no objection — only a reader that does
    // not speak this language.
    expect(validation.guardViolation).toBeUndefined();
  });

  test("the identifier check declines too, even though this run HAS an inventory", () => {
    // The distinction `not-applicable` draws that `no-inventory` cannot: there is an
    // inventory here, and what is missing is a reader that can find a name in this
    // engine's language.
    expect(validatePlanStatement(AGGREGATION, INVENTORY, "json").identifiers).toEqual({ kind: "not-applicable" });
    expect(validatePlanStatement(AGGREGATION, null, "json").identifiers).toEqual({ kind: "not-applicable" });
  });

  test("the same text on a SQL engine IS judged, so the language is what decides and not the text", () => {
    const validation = validatePlanStatement(AGGREGATION, INVENTORY, "sql");

    expect(validation.guardApplicable).toBe(true);
    expect(validation.readOnly).toBe(false);
    expect(validation.guardViolation).toBe("NON_READ_STATEMENT");
  });

  test("a PromQL draft is declined the same way: the reader speaks SQL and nothing else (#1085)", () => {
    const PROMQL = "sum by (job) (rate(prometheus_http_requests_total[5m]))";

    expect(validatePlanStatement(PROMQL, INVENTORY, "promql")).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(validatePlanStatement(PROMQL, null, "promql").identifiers).toEqual({ kind: "not-applicable" });
    // The control: the same text on a SQL engine is judged, and the guard objects to it.
    expect(validatePlanStatement(PROMQL, INVENTORY, "sql").guardViolation).toBe("NON_READ_STATEMENT");
  });

  test("a Cypher draft is declined the same way: the reader speaks SQL and nothing else (Neo4j spec 6.5)", () => {
    // Correct as a fall-through: `language !== "sql"` declines every language the guard cannot read.
    const CYPHER = "MATCH (n:`Person`) RETURN n LIMIT 100";

    expect(validatePlanStatement(CYPHER, INVENTORY, "cypher")).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(validatePlanStatement(CYPHER, null, "cypher").identifiers).toEqual({ kind: "not-applicable" });
  });

  test("an InfluxQL draft is declined the same way: the reader speaks SQL and nothing else (InfluxDB spec 6.5)", () => {
    // Correct as a fall-through (`plan-statement.ts`, `language !== "sql"`): the draft meets the InfluxQL read
    // policy when the user runs it. A regex holding `\/` is the text the SQL guard would misread.
    const INFLUXQL = 'SELECT mean("temp") FROM "home".."cpu" WHERE "room" =~ /kitchen\\/a/ AND time > now() - 1h';

    expect(validatePlanStatement(INFLUXQL, INVENTORY, "influxql")).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(validatePlanStatement(INFLUXQL, null, "influxql").identifiers).toEqual({ kind: "not-applicable" });
  });

  test("a Kafka read request is declined the same way: it is JSON, and the reader speaks SQL (#1088)", () => {
    // Kafka declares `queryLanguage: "json"`, and its dialect never reaches this guard: the language
    // alone answers not-applicable, which is correct for a read request as it is for MongoDB's JSON.
    const REQUEST = '{"topic": "orders", "partition": 0, "from": {"offset": "120"}, "limit": 50}';

    expect(validatePlanStatement(REQUEST, INVENTORY, "json")).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(validatePlanStatement(REQUEST, null, "json").identifiers).toEqual({ kind: "not-applicable" });
    // The control: the same text on a SQL engine is judged, and the guard objects to it. It finds no
    // operative keyword in a JSON object, so its objection is that there is no statement at all.
    expect(validatePlanStatement(REQUEST, INVENTORY, "sql")).toMatchObject({
      guardApplicable: true,
      guardViolation: "NO_STATEMENT",
    });
  });

  test("an etcd command is declined the same way: it is no SQL, and the reader speaks SQL (#1089)", () => {
    // etcd declares `queryLanguage: "json"`, so the language alone answers not-applicable, whatever the
    // command's words: a key named like a SQL verb is read by nothing here.
    const COMMAND = "get /delete/from/users --prefix --limit=50";

    expect(validatePlanStatement(COMMAND, INVENTORY, "json")).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(validatePlanStatement(COMMAND, null, "json").identifiers).toEqual({ kind: "not-applicable" });
    // The control: the same text on a SQL engine is judged.
    expect(validatePlanStatement(COMMAND, INVENTORY, "sql").guardApplicable).toBe(true);
  });
});

/**
 * The engine the unfenced cases are read on: a planted SQL package engine (tests/helpers/planted-sql-engine.ts) whose
 * record reviews the grammar it declares, its fence tags its catalog's, and its id the line a model writes above an
 * unfenced statement.
 */
const PLANTED_SQL = plantedSqlEngine();
const PLANTED_FENCE_TAGS = clientFenceTags(PLANTED_SQL.catalog);
const plantedConnection: PlanDraftConnection = (() => {
  const grammar = PLANTED_SQL.record.statementGrammar;
  if (grammar === null) throw new Error("the planted engine's record reads statements under no grammar");
  return { engine: PLANTED_SQL.record.id, grammar };
})();

describe("a statement the model wrote without a fence", () => {
  /*
    Measured, and the two shapes it comes in have to be told apart.

    One model was asked for a plan and produced this, verbatim:

        sqlite
        SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' …

        The statement retrieves the names of the tables in the database. …

    It had understood the contract well enough to write the engine tag on its own line
    and the statement under it. It simply left out the backticks, and the run was scored
    `no-statement` — the plan-mode bar — for a formatting slip around a real statement.

    Another produced the other shape on the same objective:

        sqlite
        <sqlite>
        The tables are: current_dept_emp, department, dept_emp, …
        </sqlite>

    That is prose, and it must NOT be read as a statement. `plan-statement-drafted` is
    recorded whenever this reader returns one and the validation result rides along
    rather than gating it, so a reader that accepted this would score the run answered
    while the user looked at a sentence. The whole value of loosening the fence rule
    depends on it staying closed to that.

    So an unfenced candidate is accepted only when the text plainly opens a statement —
    a line beginning with a query verb. That admits the first and rejects the second,
    and the guard and identifier checks still judge what it admits.
  */
  const ENGINE_THEN_SQL = [
    plantedConnection.engine,
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';",
    "",
    "The statement retrieves the names of the tables in the database.",
  ].join("\n");

  const ENGINE_THEN_PROSE = [
    plantedConnection.engine,
    `<${plantedConnection.engine}>`,
    "The tables are: department, employee, salary.",
    `</${plantedConnection.engine}>`,
  ].join("\n");

  test("an unfenced statement is read, because the slip is the backticks and not the SQL", () => {
    const draft = readPlanStatement(ENGINE_THEN_SQL, PLANTED_FENCE_TAGS, plantedConnection);

    expect(draft.kind).toBe("statement");
    if (draft.kind !== "statement") throw new Error("expected a statement");
    expect(draft.sql).toStartWith("SELECT table_name");
    // The prose that followed it is not part of the statement.
    expect(draft.sql).not.toContain("The statement retrieves");
  });

  test("prose is still not a statement, however the model wrapped it", () => {
    expect(readPlanStatement(ENGINE_THEN_PROSE, PLANTED_FENCE_TAGS, plantedConnection).kind).toBe("absent");
  });

  test("a fenced block still wins, so nothing about the normal path changes", () => {
    const both = ["Here is my plan.", "```sql", "SELECT 1;", "```", "SELECT 2;"].join("\n");

    const draft = readPlanStatement(both, PLANTED_FENCE_TAGS, plantedConnection);

    if (draft.kind !== "statement") throw new Error("expected a statement");
    expect(draft.sql).toBe("SELECT 1;");
  });

  test("a refusal still wins over an unfenced statement, for the reason it wins over a fenced one", () => {
    // A run that declined and then illustrated has not produced a deliverable.
    const text = [`${PLAN_NO_STATEMENT_MARKER} Tell me which column records the price.`, "SELECT 1;"].join("\n");

    expect(readPlanStatement(text, PLANTED_FENCE_TAGS, plantedConnection).kind).toBe("refusal");
  });
});

describe("an unfenced statement ends where the SQL ends, not where the prose leaves a gap", () => {
  /*
    The gap the blank-line rule left, and it is not a formatting nicety: `plan-statement-drafted`
    is recorded whenever this reader returns a statement, with validation riding along rather
    than gating it, and `verifyPlanningGoal` treats that event as the run having ANSWERED. So a
    reader that hands back prose glued to a statement scores the run answered while the user is
    handed something no engine will run.

    `unfencedStatement` guarded the START — a sentence about a select is not a select — and
    nothing guarded the END. A model that writes its statement and explains it on the very next
    line, which is the shape these models are asked for, walks straight through: the opener is a
    real SELECT and the explanation is not a blank line.

    Cut with the SQL splitter this repository already has, which knows where a statement ends
    because it tracks strings, comments and dollar-quoting. Whitespace does not.
  */
  test("prose on the line after the statement is not carried into the SQL", () => {
    const draft = readPlanStatement("SELECT 1;\nThis query returns one row.", PLANTED_FENCE_TAGS, plantedConnection);

    if (draft.kind !== "statement") throw new Error("expected a statement");
    expect(draft.sql).toBe("SELECT 1;");
  });

  test("a statement that spans lines is still read whole", () => {
    // The case the unfenced reader exists for: no fence, and the SQL wraps. Cutting at the
    // first newline would break it, which is why the fix is the splitter and not a line rule.
    const wrapped = "SELECT name\nFROM film\nWHERE rating = 'PG';\nThat is the list.";

    const draft = readPlanStatement(wrapped, PLANTED_FENCE_TAGS, plantedConnection);

    if (draft.kind !== "statement") throw new Error("expected a statement");
    expect(draft.sql).toBe("SELECT name\nFROM film\nWHERE rating = 'PG';");
  });

  test("a semicolon inside a string does not end the statement early", () => {
    // What a whitespace rule and a naive split both get wrong, and the splitter does not.
    const quoted = "SELECT 'a;b' AS pair;\nThe literal contains a semicolon.";

    const draft = readPlanStatement(quoted, PLANTED_FENCE_TAGS, plantedConnection);

    if (draft.kind !== "statement") throw new Error("expected a statement");
    expect(draft.sql).toBe("SELECT 'a;b' AS pair;");
  });

  test("two statements on one line cost the first its terminator, and that is the whole cost", () => {
    // No line to cut at, so the splitter's own text is the only answer left. Pinned because the
    // implementation comment promises exactly this and a promise nothing checks is a wish.
    const draft = readPlanStatement("SELECT 1; SELECT 2;", PLANTED_FENCE_TAGS, plantedConnection);

    if (draft.kind !== "statement") throw new Error("expected a statement");
    expect(draft.sql).toBe("SELECT 1");
  });

  test("an unterminated statement still falls back to the blank line", () => {
    /*
      Deliberately unchanged, and recorded rather than fixed. With no terminator the splitter has
      nothing to cut on and returns the whole text, so the blank line is the only signal left —
      which means prose on the next line still gets through when the model omits the semicolon.
      Narrower than the case above and not demonstrated on a real run, so it is pinned as it
      behaves rather than guessed at.
    */
    const draft = readPlanStatement(
      "SELECT 1\nstill part of it\n\nProse after the gap.",
      PLANTED_FENCE_TAGS,
      plantedConnection,
    );

    if (draft.kind !== "statement") throw new Error("expected a statement");
    expect(draft.sql).toBe("SELECT 1\nstill part of it");
  });
});

/*
  A MongoDB draft IS readable for its names, because it is one JSON command whose collections sit in known keys. Three
  of ten live plan drafts on 2026-10-17 named `"collection": "shop.orders"`, which the editor reads as a collection
  that does not exist and answers with no rows, under a card that said the names were "not checked".
*/
describe("a MongoDB draft's collections are checked against the inventory by their own names", () => {
  const MONGO_DRAFT_IDENTIFIERS = languageServer("mongo").planDraftIdentifiers;
  const MONGO_INVENTORY: AgentInventory = {
    objects: [
      { name: "shop.orders", path: ["shop", "orders"], kind: "collection", columns: [], indexes: [] },
      { name: "shop.customers", path: ["shop", "customers"], kind: "collection", columns: [], indexes: [] },
    ],
    kinds: [{ id: "collection", role: "relation", label: "Collection", labelPlural: "Collections" }],
  };

  test("a qualified spelling and an invented name are unknown, the bare names are not, and the guard still declines", () => {
    const draft = JSON.stringify({
      collection: "shop.orders",
      operation: "aggregate",
      pipeline: [{ $lookup: { from: "customers" } }, { $unionWith: "invoices" }],
    });
    expect(validatePlanStatement(draft, MONGO_INVENTORY, "json", MONGO_DRAFT_IDENTIFIERS)).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "checked", unknownTables: ["shop.orders", "invoices"] },
    });
    expect(
      validatePlanStatement(
        '{"collection": "orders", "operation": "count"}',
        MONGO_INVENTORY,
        "json",
        MONGO_DRAFT_IDENTIFIERS,
      ).identifiers,
    ).toEqual({ kind: "checked", unknownTables: [] });
  });

  test("with no inventory nothing is checked, and a draft that is not JSON is one no reader here can open", () => {
    expect(
      validatePlanStatement('{"collection": "orders"}', null, "json", MONGO_DRAFT_IDENTIFIERS).identifiers,
    ).toEqual({
      kind: "no-inventory",
    });
    expect(
      validatePlanStatement("db.orders.find({})", MONGO_INVENTORY, "json", MONGO_DRAFT_IDENTIFIERS).identifiers,
    ).toEqual({
      kind: "not-applicable",
    });
  });
});

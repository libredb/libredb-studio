/**
 * The record as Studio's host reaches it: every call the manifest offers, served through the SDK's `serve` over the
 * package's own implementation, and answered by the session over a fake `pg` (tests/helpers/served.ts).
 *
 * What the legacy provider answered for each call, ported: the open's probes and their refinement, the agent role check,
 * execute with its parameters and the server's notices, the cancel of a run, the end of a scope that left a transaction
 * open, the transaction facet, the agent's read-only execute, the tree, the source, the routine edit's plan, current
 * read and apply, the health, the panels and pool statistics, maintenance, and the Test Connection check over the
 * startup notices.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { EditApplyRequest, EditPlanAnswer } from "@libredb/provider-sdk/calls";
import {
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  fake,
  implementation,
  openContext,
  opened,
  rejection,
  refusalOf,
  resetFake,
  resultsOf,
  served,
  serverError,
  statementsSent,
} from "../helpers/served";

beforeEach(resetFake);
afterEach(resetFake);

const ROUTINE_PATH = ["app", "order_total(integer)"];
const DEFINITION =
  "CREATE OR REPLACE FUNCTION app.order_total(integer)\n RETURNS integer\n LANGUAGE sql\nAS $function$SELECT $1$function$\n";
/** The revision the server answers for DEFINITION: its md5, the basis the plan names. */
const definitionMd5 = createHash("md5").update(DEFINITION).digest("hex");

/** A routine's source row as `SOURCE_ROUTINE_SQL` answers it on a server whose role owns the routine. */
function routineRow(definition = DEFINITION) {
  return {
    rows: [
      {
        definition,
        revision: definitionMd5,
        owner: "studio",
        may_replace: true,
        search_path: '"$user", public',
        check_function_bodies: "on",
      },
    ],
  };
}

describe("the open", () => {
  test("an editor's open answers the engine user, the explain grammar and the maintenance placements the probes measured, and withdraws nothing", async () => {
    const { answer } = await opened(EDITOR);

    expect(answer.engineUser).toBe("studio");
    expect(answer.refine).toEqual({
      explain: "postgres-json",
      maintenance: [
        { operation: "vacuum", perEntity: true, global: true },
        { operation: "analyze", perEntity: true, global: true },
        { operation: "reindex", perEntity: true, global: true },
      ],
    });
  });

  test("a server that refuses VACUUM and REINDEX is offered neither, and its whole-database ANALYZE goes with VACUUM", async () => {
    // CockroachDB v26.3.2's answers, measured 2026-10-04 (#1387): 42601 for VACUUM and both REINDEX forms.
    fake.grammarRefused.add("VACUUM ANALYZE");
    fake.grammarRefused.add('VACUUM ANALYZE public."libredb_maintenance_probe"');
    fake.grammarRefused.add('REINDEX TABLE public."libredb_maintenance_probe"');
    fake.grammarRefused.add('REINDEX DATABASE "app"');

    const { answer } = await opened(EDITOR);

    expect(answer.refine?.maintenance).toEqual([
      { operation: "vacuum", perEntity: false, global: false },
      { operation: "analyze", perEntity: true, global: false },
      { operation: "reindex", perEntity: false, global: false },
    ]);
  });

  test("a server that cannot run the routine edit's guard has the object edit withdrawn", async () => {
    fake.routineGuard = false;

    const { answer } = await opened(EDITOR);

    expect(answer.refine?.calls).toEqual({ objects: { edit: "not-offered" } });
  });

  test("the agent's statement session refuses a privileged role as an execution profile refusal with its deny code", async () => {
    fake.principal = { ...fake.principal, is_superuser: true };

    const refused = refusalOf(await rejection(served().open(openContext(AGENT_STATEMENTS))));

    expect(refused.kind).toBe("execution-profile");
    expect(refused.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(refused.message).toContain("(is_superuser)");
  });

  test("the agent's statement session opens on a least-privilege role and sends no editor probe", async () => {
    const { answer } = await opened(AGENT_STATEMENTS);

    expect(answer.refine).toBeUndefined();
    expect(fake.sent.some((sent) => sent.sql.startsWith("DO $probe$"))).toBe(false);
  });

  test("an open with no egress service is refused before any pool is built", async () => {
    const ctx = openContext(EDITOR, {}, { socketEgress: undefined });

    const refused = refusalOf(await rejection(served().open(ctx)));

    expect(refused.kind).toBe("config");
    expect(fake.pools).toHaveLength(0);
  });
});

describe("console execute", () => {
  test("a statement runs with its parameters and answers its rows, its row count and its declared types", async () => {
    fake.answer = (sql) =>
      sql === "SELECT id, name FROM app.customers WHERE id = $1"
        ? {
            rows: [{ id: 7, name: "Ada" }],
            fields: [
              { name: "id", dataTypeID: 23 },
              { name: "name", dataTypeID: 25 },
            ],
          }
        : { rows: [] };
    const { provider, handle } = await opened();

    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT id, name FROM app.customers WHERE id = $1", params: [7], page: { unlimited: true } },
      callContext(),
    );

    const [result] = await resultsOf(answer);
    expect(result?.rows).toEqual([{ id: 7, name: "Ada" }]);
    expect(result?.rowCount).toBe(1);
    expect(result?.columns).toEqual([
      { name: "id", type: "integer" },
      { name: "name", type: "text" },
    ]);
    expect(answer.pageApplied).toBe(false);
    expect(statementsSent().map((sent) => [sent.sql, sent.params])).toEqual([
      ["SELECT id, name FROM app.customers WHERE id = $1", [7]],
    ]);
  });

  test("the notices the server sent while a statement ran are its warnings, with their code and severity", async () => {
    const { provider, handle } = await opened();
    fake.statementNotices = [{ message: 'table "t" does not exist, skipping', code: "00000", severity: "NOTICE" }];

    const answer = await provider.console.execute(
      handle,
      { statement: "DROP TABLE IF EXISTS t", page: { unlimited: true } },
      callContext(),
    );

    expect(answer.warnings).toEqual([
      { message: 'table "t" does not exist, skipping', code: "00000", severity: "NOTICE" },
    ]);
  });

  test("the statement is sent as written, since Studio writes the page, and a non-zero offset is refused before it is sent", async () => {
    const { provider, handle } = await opened();

    const first = await provider.console.execute(
      handle,
      { statement: "SELECT 1 AS one LIMIT 51 OFFSET 0", page: { limit: 50, offset: 0 } },
      callContext(),
    );
    const refused = await rejection(
      provider.console.execute(
        handle,
        { statement: "SELECT 1 AS one", page: { limit: 50, offset: 50 } },
        callContext(),
      ),
    );

    expect(first.pageApplied).toBe(false);
    expect(refused).toBeInstanceOf(Error);
    expect(statementsSent().map((sent) => sent.sql)).toEqual(["SELECT 1 AS one LIMIT 51 OFFSET 0"]);
  });

  test("a statement's failure is a query refusal carrying the server's sentence", async () => {
    fake.answer = () => ({ fails: serverError('relation "nope" does not exist', "42P01") });
    const { provider, handle } = await opened();

    const refused = refusalOf(
      await rejection(
        provider.console.execute(handle, { statement: "SELECT * FROM nope", page: { unlimited: true } }, callContext()),
      ),
    );

    expect(refused.kind).toBe("query");
    expect(refused.message).toContain('relation "nope" does not exist');
  });

  test("cancel stops the run its id names and answers true, and an id that names no run answers false", async () => {
    fake.answer = (sql) => (sql === "SELECT pg_sleep(30)" ? "hold" : { rows: [] });
    const { provider, handle } = await opened();

    const running = rejection(
      provider.console.execute(
        handle,
        { statement: "SELECT pg_sleep(30)", runId: "run-1", page: { unlimited: true } },
        callContext(),
      ),
    );
    await fake.held;
    const answer = await provider.console.cancel?.(handle, { runId: "run-1" }, callContext());
    const other = await provider.console.cancel?.(handle, { runId: "run-2" }, callContext());

    expect(answer).toEqual({ cancelled: true });
    expect(other).toEqual({ cancelled: false });
    expect(refusalOf(await running)).toMatchObject({ kind: "cancelled", message: "Query was cancelled" });
  });

  test("the end of a scope rolls back the transaction a statement of that scope left open, once", async () => {
    const { provider, handle } = await opened();
    await provider.console.execute(
      handle,
      { statement: "BEGIN", scope: "call-1", page: { unlimited: true } },
      callContext(),
    );

    const first = await provider.console.endScope?.(handle, { scope: "call-1" }, callContext());
    const again = await provider.console.endScope?.(handle, { scope: "call-1" }, callContext());
    const unrelated = await provider.console.endScope?.(handle, { scope: "call-2" }, callContext());

    expect(first).toEqual({ openTransaction: "rolled-back" });
    expect(again).toEqual({ openTransaction: "none" });
    expect(unrelated).toEqual({ openTransaction: "none" });
    expect(fake.sent.filter((sent) => sent.sql === "ROLLBACK").length).toBeGreaterThan(0);
  });
});

describe("console transaction", () => {
  test("begin, a statement inside it, and commit, each answering the session state", async () => {
    const { provider, handle } = await opened();

    const begun = await provider.console.transaction?.(handle, { action: "begin" }, callContext());
    const inside = await provider.console.execute(
      handle,
      { statement: "UPDATE app.customers SET name = 'Ada'", transaction: true, page: { unlimited: true } },
      callContext(),
    );
    const state = await provider.console.transaction?.(handle, { action: "state" }, callContext());
    const committed = await provider.console.transaction?.(handle, { action: "commit" }, callContext());

    expect(begun).toEqual({ sessionState: "in-transaction" });
    expect(inside.sessionState).toBe("in-transaction");
    expect(state).toEqual({ sessionState: "in-transaction" });
    expect(committed).toEqual({ sessionState: "not-in-transaction" });
    const onTransaction = fake.sent.filter((sent) =>
      ["BEGIN", "UPDATE app.customers SET name = 'Ada'", "COMMIT"].includes(sent.sql),
    );
    expect(new Set(onTransaction.map((sent) => sent.client)).size).toBe(1);
  });

  test("a rollback ends the transaction, and a commit with none open is refused", async () => {
    const { provider, handle } = await opened();
    await provider.console.transaction?.(handle, { action: "begin" }, callContext());

    const rolledBack = await provider.console.transaction?.(handle, { action: "rollback" }, callContext());
    const refused = refusalOf(
      await rejection(provider.console.transaction?.(handle, { action: "commit" }, callContext())),
    );

    expect(rolledBack).toEqual({ sessionState: "not-in-transaction" });
    expect(refused.message).toContain("No active transaction");
  });

  test("close rolls back a transaction still open and ends the pool", async () => {
    const { provider, handle } = await opened();
    await provider.console.transaction?.(handle, { action: "begin" }, callContext());

    await provider.close(handle, callContext());

    expect(fake.sent.at(-1)?.sql).toBe("ROLLBACK");
    expect(fake.pools.every((pool) => pool.ended)).toBe(true);
  });
});

describe("the agent's read-only execute", () => {
  test("a read runs inside BEGIN READ ONLY under the deadline's timeout, is rolled back, and answers within its budget", async () => {
    fake.answer = (sql) => (sql === "SELECT id FROM app.orders" ? { rows: [{ id: 1 }, { id: 2 }] } : { rows: [] });
    const { provider, handle } = await opened(AGENT_STATEMENTS);

    const answer = await provider.console.execute(
      handle,
      {
        statement: "SELECT id FROM app.orders",
        page: { unlimited: true },
        readOnly: { budget: { maxRows: 10, maxBytes: 1_000 } },
      },
      callContext(),
    );

    const [result] = await resultsOf(answer);
    expect(result?.rows).toEqual([{ id: 1 }, { id: 2 }]);
    const sent = fake.sent.map((one) => one.sql);
    const begin = sent.indexOf("BEGIN READ ONLY");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(sent[begin + 1]).toMatch(/^SET LOCAL statement_timeout = \d+$/);
    expect(sent.slice(begin + 2)).toEqual(["SELECT id FROM app.orders", "ROLLBACK", "DISCARD ALL"]);
  });

  test("a read whose call's deadline passed after the host admitted it is refused as a time budget refusal before it is sent", async () => {
    // The host refuses a call whose deadline has passed before it reaches the package, so this is the implementation
    // itself, met by a deadline that passes between the host's check and the read.
    const impl = implementation();
    const { handle } = await impl.open(openContext(AGENT_STATEMENTS));
    const sentBefore = fake.sent.length;
    const ctx = { ...callContext(), deadline: Date.now() - 1 };

    const refused = refusalOf(
      await rejection(
        impl.console.execute(
          handle,
          {
            statement: "SELECT id FROM app.orders",
            page: { unlimited: true },
            readOnly: { budget: { maxRows: 2, maxBytes: 1_000 } },
          },
          ctx,
        ),
      ),
    );

    expect(refused.kind).toBe("time-budget-refusal");
    expect(fake.sent.length).toBe(sentBefore);
  });

  test("a read past its row budget is refused as a row budget refusal, never cut", async () => {
    fake.answer = () => ({ rows: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const { provider, handle } = await opened(AGENT_STATEMENTS);

    const refused = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          {
            statement: "SELECT id FROM app.orders",
            page: { unlimited: true },
            readOnly: { budget: { maxRows: 2, maxBytes: 1_000 } },
          },
          callContext(),
        ),
      ),
    );

    expect(refused.kind).toBe("row-budget-refusal");
  });
});

describe("the tree", () => {
  test("the containers are the schemas, the session's own marked, and a table lists under its schema", async () => {
    fake.answer = (sql) => {
      if (sql.includes("AS is_session_default")) {
        return {
          rows: [
            { name: "app", is_session_default: 0 },
            { name: "public", is_session_default: 1 },
          ],
        };
      }
      if (sql.includes("c.relkind") && sql.includes("row_count")) {
        return { rows: [{ name: "orders", row_count: 3, size_bytes: 8192 }] };
      }
      return { rows: [] };
    };
    const { provider, handle } = await opened();

    const containers = await provider.objects?.tree?.(handle, { action: "containers" }, callContext());
    const listed = await provider.objects?.tree?.(
      handle,
      { action: "list", container: ["app"], kind: "table" },
      callContext(),
    );

    expect(containers).toEqual({
      containers: [
        { path: ["app"], name: "app", level: 0, isSessionDefault: false },
        { path: ["public"], name: "public", level: 0, isSessionDefault: true },
      ],
    });
    expect(listed).toMatchObject({ objects: [{ path: ["app", "orders"], name: "orders", kind: "table" }] });
  });

  test("a routine has no columns, indexes or foreign keys, answered without a round trip", async () => {
    const { provider, handle } = await opened();
    const before = fake.sent.length;

    const detail = await provider.objects?.tree?.(
      handle,
      { action: "describe", path: ROUTINE_PATH, kind: "function" },
      callContext(),
    );

    expect(detail).toEqual({ detail: { path: ROUTINE_PATH, columns: [], indexes: [], foreignKeys: [] } });
    expect(fake.sent.length).toBe(before);
  });
});

describe("the source and the routine edit", () => {
  test("a function's source is its definition, regenerated, with the edit offered to its owner", async () => {
    fake.answer = (sql) => (sql.includes("pg_get_functiondef(p.oid) AS definition") ? routineRow() : { rows: [] });
    const { provider, handle } = await opened();

    const document = await provider.objects?.source?.(handle, { path: ROUTINE_PATH, kind: "function" }, callContext());

    expect(document?.parts).toEqual([
      {
        id: "definition",
        label: "Definition",
        text: DEFINITION,
        language: "pgsql",
        form: "complete",
        origin: "regenerated",
        edit: { offered: true },
      },
    ]);
  });

  test("an edit plans a guarded atomic batch whose user segment is the reader's text, reads the same pre-image as current, and applies it", async () => {
    const edited = DEFINITION.replace("SELECT $1", "SELECT $1 + 1");
    fake.answer = (sql) => {
      if (sql.includes("pg_get_functiondef(p.oid) AS definition")) return routineRow();
      if (sql.startsWith("SET LOCAL search_path")) return [{ rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }];
      return { rows: [] };
    };
    fake.grammarRefused.clear();
    const { provider, handle } = await opened();

    const plan = (await provider.objects?.edit?.(
      handle,
      { action: "plan", path: ROUTINE_PATH, kind: "function", partId: "definition", text: edited },
      callContext(),
    )) as EditPlanAnswer;
    if (!plan.built) throw new Error(`the plan was refused: ${plan.refusal.sentence}`);
    const current = await provider.objects?.edit?.(
      handle,
      { action: "current", path: ROUTINE_PATH, kind: "function", partId: "definition" },
      callContext(),
    );
    const apply: EditApplyRequest = {
      action: "apply",
      path: ROUTINE_PATH,
      kind: "function",
      partId: "definition",
      strategy: plan.strategy,
      unit: plan.unit,
      session: plan.session,
      revision: plan.revision,
      consequences: plan.consequences,
    };
    const applied = await provider.objects?.edit?.(handle, apply, callContext());

    expect(plan.strategy).toBe("guarded-atomic-batch");
    expect(plan.preimage).toEqual({ text: DEFINITION, language: "pgsql" });
    expect(plan.revision).toEqual({
      check: "guarded",
      token: definitionMd5,
      basis: "md5(pg_get_functiondef(oid))",
      scope: "server",
    });
    expect(current).toEqual({ current: { text: DEFINITION, language: "pgsql" } });
    expect(applied).toMatchObject({ outcome: "applied", revision: { check: "guarded" } });
    if (plan.unit.medium !== "statement") throw new Error("the plan's unit is no statement");
    const [step] = plan.unit.steps;
    expect(fake.sent.filter((sent) => sent.sql === step.text)).toHaveLength(1);
  });

  test("an edit whose text is the server's definition is refused as a definition refusal, with nothing built", async () => {
    fake.answer = (sql) => (sql.includes("pg_get_functiondef(p.oid) AS definition") ? routineRow() : { rows: [] });
    const { provider, handle } = await opened();

    const plan = await provider.objects?.edit?.(
      handle,
      { action: "plan", path: ROUTINE_PATH, kind: "function", partId: "definition", text: DEFINITION },
      callContext(),
    );

    expect(plan).toEqual({
      built: false,
      refusal: {
        refusal: "definition",
        sentence: "this text is identical to the definition on the server",
        at: { within: "none" },
      },
    });
  });

  test("an apply the guard refuses because the definition moved is a conflict carrying the server's text now", async () => {
    const moved = DEFINITION.replace("SELECT $1", "SELECT $1 * 2");
    let reads = 0;
    fake.answer = (sql) => {
      if (sql.includes("pg_get_functiondef(p.oid) AS definition")) {
        reads += 1;
        // The plan's read, then the apply's re-read once the guard refused.
        return routineRow(reads > 1 ? moved : DEFINITION);
      }
      if (sql.startsWith("SET LOCAL search_path")) {
        return { fails: serverError("libredb: this definition changed since it was read", "LB001") };
      }
      return { rows: [] };
    };
    const { provider, handle } = await opened();
    const plan = (await provider.objects?.edit?.(
      handle,
      {
        action: "plan",
        path: ROUTINE_PATH,
        kind: "function",
        partId: "definition",
        text: DEFINITION.replace("SELECT $1", "SELECT $1 + 1"),
      },
      callContext(),
    )) as EditPlanAnswer;
    if (!plan.built) throw new Error("the plan was refused");

    const applied = await provider.objects?.edit?.(
      handle,
      {
        action: "apply",
        path: ROUTINE_PATH,
        kind: "function",
        partId: "definition",
        strategy: plan.strategy,
        unit: plan.unit,
        session: plan.session,
        revision: plan.revision,
        consequences: plan.consequences,
      },
      callContext(),
    );

    expect(applied).toEqual({
      outcome: "conflict",
      conflict: "object-changed",
      current: { text: moved, language: "pgsql" },
    });
  });
});

describe("health, monitoring and maintenance", () => {
  test("health answers the connections and the size the server counted, and its empty statistics", async () => {
    fake.answer = (sql) => {
      if (sql === "SELECT count(*) FROM pg_stat_activity") return { rows: [{ count: "3" }] };
      if (sql === "SELECT pg_size_pretty(pg_database_size($1))") return { rows: [{ pg_size_pretty: "8 MB" }] };
      if (sql.includes("to_regclass('pg_stat_statements')")) return { rows: [{ present: true }] };
      return { rows: [] };
    };
    const { provider, handle } = await opened();

    const health = await provider.health(handle, callContext());

    expect(health).toMatchObject({ activeConnections: 3, databaseSize: "8 MB", slowQueries: [], activeSessions: [] });
  });

  test("health on a server with no statistics catalog leaves the connection count out rather than answering one", async () => {
    // Materialize's and RisingWave's answer: every statistics read refused (#38680), so the count is not measured.
    fake.answer = (sql) =>
      sql.includes("pg_stat") || sql.includes("pg_size_pretty")
        ? { fails: serverError('relation "pg_stat_activity" does not exist', "42P01") }
        : { rows: [] };
    const { provider, handle } = await opened();

    const health = await provider.health(handle, callContext());

    expect(health).not.toHaveProperty("activeConnections");
    expect(health.databaseSize).toBe("N/A");
  });

  test("each of the seven panels answers in its own member on a server that answers its version and no statistics", async () => {
    fake.answer = (sql) =>
      sql.includes("version()")
        ? { rows: [{ version: "PostgreSQL 18.4 (Debian 18.4-1.pgdg13+1) on x86_64-pc-linux-gnu, compiled by gcc" }] }
        : { rows: [] };
    const { provider, handle } = await opened();
    const panels = [
      "overview",
      "performance",
      "slowQueries",
      "activeSessions",
      "tables",
      "indexes",
      "storage",
    ] as const;

    const answers = [];
    for (const panel of panels) {
      const request = panel === "slowQueries" || panel === "activeSessions" ? { panel, limit: 10 } : { panel };
      // oxlint-disable-next-line no-await-in-loop -- one panel at a time, as the dashboard asks for them in order.
      answers.push(await provider.monitoring?.panel?.(handle, request as never, callContext()));
    }

    expect(answers.map((answer) => Object.keys(answer ?? {}))).toEqual(panels.map((panel) => [panel]));
  });

  // A session over a local socket has no client address, and one that waits on nothing no wait event: the engine
  // answers each NULL. The panel answered such a member as `undefined`, which does not cross to Studio as it was
  // handed, so the transport refused the whole answer.
  test("the active sessions panel leaves out what the engine answered NULL, so the answer crosses as it is", async () => {
    fake.answer = (sql) =>
      sql.includes("wait_event_type") && sql.includes("clock_timestamp()")
        ? {
            rows: [
              {
                pid: 101,
                user: "app",
                database: "postgres",
                application_name: null,
                client_addr: null,
                state: "active",
                query: "SELECT 1",
                query_start: null,
                wait_event_type: null,
                wait_event: null,
                blocked: false,
                duration: "N/A",
                duration_ms: "0",
              },
            ],
          }
        : { rows: [] };
    const { provider, handle } = await opened();

    const answer = await provider.monitoring?.panel?.(
      handle,
      { panel: "activeSessions", limit: 10 } as never,
      callContext(),
    );

    expect(answer).toEqual({
      activeSessions: [
        {
          pid: 101,
          user: "app",
          database: "postgres",
          state: "active",
          activity: "active",
          query: "SELECT 1",
          duration: "N/A",
          durationMs: 0,
          blocked: false,
        },
      ],
    } as never);
  });

  test("pool statistics count the pool's clients and name its configured ceiling", async () => {
    const { provider, handle } = await opened();

    const stats = await provider.monitoring?.poolStats?.(handle, callContext());

    expect(stats).toEqual({ total: 1, idle: 1, active: 0, waiting: 0, max: 10 });
  });

  test("a vacuum of one table runs VACUUM ANALYZE on its quoted name and reports success", async () => {
    const { provider, handle } = await opened();

    const answer = await provider.maintenance?.run?.(
      handle,
      { operation: "vacuum", target: "orders", container: "app" },
      callContext(),
    );

    expect(answer).toMatchObject({ success: true });
    expect(statementsSent().map((sent) => sent.sql)).toContain('VACUUM ANALYZE "app"."orders"');
  });
});

describe("the Test Connection check", () => {
  test("a server's caution while the session opened is answered as a caution, its greeting left out", async () => {
    const database = `nosuchdb_${randomUUID().slice(0, 8)}`;
    fake.startupNotices = [
      { message: "greeting", code: "00000", severity: "NOTICE" },
      { message: `session database "${database}" does not exist`, code: "MZ004", severity: "WARNING" },
    ];
    const { provider, handle } = await opened();

    const answer = await provider.testConnection?.check?.(handle, callContext());

    expect(answer).toEqual({ cautions: [{ text: `session database "${database}" does not exist` }] });
  });

  test("a caution's line break is written escaped, since a caution holds no control character", async () => {
    fake.startupNotices = [{ message: "first line\nsecond line", code: "01000", severity: "WARNING" }];
    const { provider, handle } = await opened();

    const answer = await provider.testConnection?.check?.(handle, callContext());

    expect(answer).toEqual({ cautions: [{ text: "first line\\u000asecond line" }] });
  });

  test("past sixteen cautions the rest are counted in one last caution, and a caution past its bound is cut and marked", async () => {
    fake.startupNotices = [
      { message: "x".repeat(5_000), code: "01000", severity: "WARNING" },
      ...Array.from({ length: 19 }, (_, index) => ({
        message: `caution ${index}`,
        code: "01000",
        severity: "WARNING",
      })),
    ];
    const { provider, handle } = await opened();

    const answer = await provider.testConnection?.check?.(handle, callContext());

    const texts = answer?.cautions.map((caution) => caution.text) ?? [];
    expect(texts).toHaveLength(16);
    expect(texts[0]).toBe(`${"x".repeat(4_093)}...`);
    expect(texts[14]).toBe("caution 13");
    expect(texts[15]).toBe("5 more notices not shown");
  });

  test("a server that cautioned nothing answers no caution", async () => {
    const { provider, handle } = await opened();

    expect(await provider.testConnection?.check?.(handle, callContext())).toEqual({ cautions: [] });
  });
});

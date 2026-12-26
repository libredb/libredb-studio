/**
 * The two requests a confirmed migration is applied by, and how each answer is read: whether nothing was run, whether
 * Studio cannot know, or what the server says became of each statement.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { MigrationPlan } from "@/lib/schema-diff/apply-migration";
import { applySchemaMigrationRequest } from "@/lib/schema-diff/apply-migration-request";
import type { DatabaseConnection } from "@/lib/types";

const CONNECTION: DatabaseConnection = {
  id: "c1",
  name: "Shop",
  type: "mssql",
  host: "db.local",
  database: "master",
  createdAt: new Date(0),
};
const PLAN: MigrationPlan = {
  sql: "DROP TABLE a;",
  units: ["DROP TABLE a"],
  unit: "batch",
  statementCount: 1,
  places: [
    { label: "Databases", names: ["shop", "archive"] },
    { label: "Schema", names: ["dbo"] },
  ],
  transactional: true,
  wrapperNotSent: false,
};
const ASKED = { outcome: "confirmation-required", confirmation: { token: "t1", expiresAt: 1, statements: [] } };
const RESULT = { status: "applied", appliedStatements: [0], message: "Migration applied successfully." };

let answers: (() => Response | Promise<Response>)[] = [];
let sent: Record<string, unknown>[] = [];
const realFetch = globalThis.fetch;

const json = (status: number, body: unknown) => () => Response.json(body, { status });

beforeEach(() => {
  answers = [];
  sent = [];
  globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return (answers.shift() as () => Response)();
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const apply = (plan: MigrationPlan = PLAN, typedConfirmation?: string) =>
  applySchemaMigrationRequest({ connection: CONNECTION, plan, typedConfirmation });

describe("applySchemaMigrationRequest", () => {
  test("asks, then sends the same migration with the token and what was typed, naming the containers it changes", async () => {
    answers = [json(200, ASKED), json(200, RESULT)];
    expect(await apply(PLAN, "Shop")).toEqual({ kind: "result", result: RESULT as never });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ sql: "DROP TABLE a;", container: "shop, archive", confirmation: "ask-as-result" });
    expect(sent[1]).toEqual({ ...sent[0], confirmation: { token: "t1", typed: "Shop" } });
    expect("catalog" in sent[0]).toBe(false);
  });

  test("a server-level connection's database is sent, and a migration that names no place sends no container", async () => {
    answers = [json(200, ASKED), json(200, RESULT)];
    await apply({ ...PLAN, places: [], catalog: "analytics" });
    expect(sent[1]).toMatchObject({ catalog: "analytics", confirmation: { token: "t1" } });
    expect("container" in sent[1]).toBe(false);
  });

  test("nothing was run where the first request fails, whatever it answers", async () => {
    const lost = () => Promise.reject(new Error("Failed to fetch"));
    const page = () => new Response("<html>Bad gateway</html>", { status: 502 });
    const cases: [() => Response | Promise<Response>, string][] = [
      [lost, "Failed to fetch"],
      [page, "Studio's server answered 502 without saying why."],
      [json(403, { error: "This connection is in read-only mode." }), "This connection is in read-only mode."],
      [json(500, { error: "The audit log is unavailable." }), "The audit log is unavailable."],
      [json(200, {}), "Studio's server answered 200 without saying why."],
    ];
    for (const [answer, message] of cases) {
      answers = [answer];
      expect(await apply()).toEqual({ kind: "refused", message });
    }
    expect(sent).toHaveLength(cases.length);
  });

  test("nothing was run where the confirmed request is refused, or fails before the migration starts", async () => {
    for (const refusal of [
      json(409, { error: "This connection has an open transaction." }),
      json(503, { error: "connect ECONNREFUSED", outcome: "not-sent" }),
      json(500, { error: "The audit log is unavailable.", outcome: "not-sent" }),
    ]) {
      answers = [json(200, ASKED), refusal];
      expect((await apply()).kind).toBe("refused");
    }
  });

  test("a confirmed request that is lost, or fails without saying that nothing was sent, may have been applied", async () => {
    for (const answer of [
      () => Promise.reject(new Error("Failed to fetch")),
      () => new Response("<html>Gateway timeout</html>", { status: 504 }),
      json(500, { error: "Internal error" }),
      json(400, { error: "The session ended.", outcome: "unknown" }),
      json(200, { something: "else" }),
    ]) {
      answers = [json(200, ASKED), answer];
      expect((await apply()).kind).toBe("unknown");
    }
  });
});

test("a server that ignores dry-run mode never receives an Apply token", async () => {
  answers = [json(200, ASKED)];
  const result = await applySchemaMigrationRequest({ connection: CONNECTION, plan: { ...PLAN, dryRun: true } });
  expect(result.kind).toBe("refused");
  expect(sent).toHaveLength(1);
});

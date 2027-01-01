import "../setup-dom";

/**
 * The shell's half of Apply Migration: one run per connection, kept while the panel is off screen, and what its end
 * asks of the shell. How an answer is read is tests/unit/schema-diff/apply-migration-request.test.ts.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup } from "@testing-library/react";
import { useStudioMigration } from "@/hooks/use-studio-migration";
import type { DatabaseConnection } from "@/lib/types";
import { mockPostgresConnection, mockSecondPostgresConnection } from "../fixtures/connections";
import { migrationPlan, migrationResult } from "../fixtures/migrations";
import { renderHookWithEngineCatalog } from "../helpers/engine-catalog";

const ASKED = {
  outcome: "confirmation-required",
  strategy: "transactional",
  confirmation: { token: "t1", expiresAt: 1, statements: [] },
};

/** What a request that asks for the confirmation is answered. */
let asked: () => Response = () => Response.json(ASKED);
/** The confirmed requests on their way, each answered when the test says so. */
let waiting: ((status: number, body: unknown) => Promise<void>)[] = [];
let sent: Record<string, unknown>[] = [];
const onSchemaChanged = mock((_connection: DatabaseConnection) => {});
const onTransactionLeftOpen = mock(() => {});
const realFetch = globalThis.fetch;

beforeEach(() => {
  asked = () => Response.json(ASKED);
  waiting = [];
  sent = [];
  onSchemaChanged.mockClear();
  onTransactionLeftOpen.mockClear();
  globalThis.fetch = mock((_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    if (body.confirmation === "ask-as-result") return Promise.resolve(asked());
    return new Promise<Response>((resolve) => {
      waiting.push(async (status, answer) => {
        await act(async () => resolve(Response.json(answer, { status })));
      });
    });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

interface Open {
  connection: DatabaseConnection | null;
  activeCatalog?: string;
}

function open(initialProps: Open) {
  return renderHookWithEngineCatalog(
    ({ connection, activeCatalog }: Open) =>
      useStudioMigration({ connection, activeCatalog, onSchemaChanged, onTransactionLeftOpen }),
    { initialProps },
  );
}

/** Applies on the open connection and waits until the confirmed request is out. */
async function applied(view: ReturnType<typeof open>, plan = migrationPlan(), typed?: string) {
  await act(async () => view.result.current.apply(plan, typed));
}

describe("useStudioMigration", () => {
  test("shows the run while it is out and how it ended, then drops it on Dismiss", async () => {
    const view = open({ connection: mockPostgresConnection });
    expect(view.result.current).toMatchObject({ run: null, changes: 0 });

    const plan = migrationPlan();
    await applied(view, plan, "Shop");
    expect(view.result.current.run).toEqual({ plan, outcome: null });
    expect(sent[1].confirmation).toEqual({ token: "t1", typed: "Shop" });
    expect(onSchemaChanged).not.toHaveBeenCalled();

    const result = migrationResult();
    await waiting[0](200, result);
    expect(view.result.current).toMatchObject({ run: { plan, outcome: { kind: "result", result } }, changes: 1 });
    expect(onSchemaChanged.mock.calls).toEqual([[mockPostgresConnection]]);

    act(() => view.result.current.dismiss());
    expect(view.result.current).toMatchObject({ run: null, changes: 1 });
  });

  test("a second press in the same moment sends nothing, and the next one after the end does", async () => {
    const view = open({ connection: mockPostgresConnection });
    await act(async () => {
      view.result.current.apply(migrationPlan());
      view.result.current.apply(migrationPlan());
    });
    expect(waiting).toHaveLength(1);
    await waiting[0](200, migrationResult());
    await applied(view);
    expect(waiting).toHaveLength(2);
  });

  test("a migration that was refused leaves what was read of the database standing", async () => {
    const view = open({ connection: mockPostgresConnection });
    await applied(view);
    await waiting[0](409, { error: "This connection has an open transaction." });
    expect(view.result.current).toMatchObject({ run: { outcome: { kind: "refused" } }, changes: 0 });
    expect(onSchemaChanged).not.toHaveBeenCalled();
  });

  test("each connection keeps its own, and its end is there when the person comes back to it", async () => {
    const view = open({ connection: mockPostgresConnection });
    await applied(view);
    view.rerender({ connection: mockSecondPostgresConnection });
    expect(view.result.current.run).toBeNull();

    await waiting[0](200, migrationResult());
    // The schema that changed is the first connection's, whichever is open by then.
    expect(onSchemaChanged.mock.calls).toEqual([[mockPostgresConnection]]);
    expect(view.result.current).toMatchObject({ run: null, changes: 0 });

    view.rerender({ connection: { ...mockPostgresConnection, name: "Renamed" } });
    expect(view.result.current).toMatchObject({ run: { outcome: { kind: "result" } }, changes: 1 });
    // Pointed at another server, it is another connection.
    view.rerender({ connection: { ...mockPostgresConnection, host: "elsewhere.local" } });
    expect(view.result.current.run).toBeNull();
  });

  test("a transaction left open is reported only where the person still has that database open", async () => {
    const leftOpen = migrationResult({ status: "rollback_failed" });
    const view = open({ connection: mockPostgresConnection, activeCatalog: "analytics" });
    const plan = migrationPlan({ catalog: "analytics" });

    await applied(view, plan);
    view.rerender({ connection: mockSecondPostgresConnection, activeCatalog: "analytics" });
    await waiting[0](200, leftOpen);
    view.rerender({ connection: mockPostgresConnection, activeCatalog: "analytics" });
    await applied(view, plan);
    view.rerender({ connection: mockPostgresConnection, activeCatalog: "postgres" });
    await waiting[1](200, leftOpen);
    expect(onTransactionLeftOpen).not.toHaveBeenCalled();

    view.rerender({ connection: mockPostgresConnection, activeCatalog: "analytics" });
    await applied(view, plan);
    await waiting[2](200, leftOpen);
    expect(onTransactionLeftOpen).toHaveBeenCalledTimes(1);
  });

  test("asking answers the plan as the server runs it, and runs nothing", async () => {
    const view = open({ connection: mockPostgresConnection });
    asked = () => Response.json({ ...ASKED, strategy: "sequential" });
    const plan = migrationPlan({ transactional: true, wrapperNotSent: false });
    const answers = await act(() => Promise.all([view.result.current.ask(plan), view.result.current.ask(plan)]));
    // The second press came while the first was out, and asked nothing.
    expect(answers).toEqual([{ ...plan, transactional: false, wrapperNotSent: true }, null]);
    expect(sent).toHaveLength(1);
    expect(view.result.current.run).toBeNull();
    expect(waiting).toHaveLength(0);
  });

  test("where the server refuses to be asked, the refusal is how the migration ended", async () => {
    const view = open({ connection: mockPostgresConnection });
    asked = () =>
      Response.json({ error: "A dry run needs a migration that runs in one transaction." }, { status: 409 });
    const plan = migrationPlan({ dryRun: true });
    expect(await act(() => view.result.current.ask(plan))).toBeNull();
    const message = "A dry run needs a migration that runs in one transaction.";
    expect(view.result.current).toMatchObject({ run: { plan, outcome: { kind: "refused", message } }, changes: 0 });
  });

  test("a dry run that was rolled back leaves what was read of the database standing", async () => {
    const view = open({ connection: mockPostgresConnection });
    await applied(view, migrationPlan({ dryRun: true }));
    expect(sent.map(({ mode }) => mode)).toEqual(["dry-run", "dry-run"]);
    await waiting[0](200, migrationResult({ status: "dry_run_passed", schemaRefreshRecommended: false }));
    expect(view.result.current).toMatchObject({ run: { outcome: { kind: "result" } }, changes: 0 });
    expect(onSchemaChanged).not.toHaveBeenCalled();
  });

  test("with no connection open there is nothing to apply to or to dismiss", async () => {
    const view = open({ connection: null });
    await applied(view);
    expect(await view.result.current.ask(migrationPlan())).toBeNull();
    act(() => view.result.current.dismiss());
    expect(sent).toHaveLength(0);
    expect(view.result.current).toMatchObject({ run: null, changes: 0 });
  });
});

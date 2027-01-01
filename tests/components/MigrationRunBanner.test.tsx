import "../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { MigrationRunBanner } from "@/components/MigrationRunBanner";
import type { MigrationOutcome } from "@/lib/schema-diff/apply-migration";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";
import { migrationPlan, migrationResult } from "../fixtures/migrations";

afterEach(cleanup);

function show(outcome: MigrationOutcome | null, plan = migrationPlan()) {
  const onDismiss = mock(() => {});
  return { ...render(<MigrationRunBanner run={{ plan, outcome }} onDismiss={onDismiss} />), onDismiss };
}
const showResult = (overrides: Partial<MigrationExecutionResult>, plan = migrationPlan()) =>
  show({ kind: "result", result: migrationResult(overrides) }, plan);

describe("MigrationRunBanner", () => {
  test("while the migration runs it says so, and where, with nothing to dismiss", () => {
    const view = show(null);
    expect(view.getByRole("status").textContent).toBe("Applying the migration...");
    expect(view.getByText("Database: appdb, Schema: public")).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
  });

  test("an applied migration says so, with the id its audit events carry, until it is dismissed", () => {
    const view = showResult({});
    expect(view.getByRole("status").textContent).toBe("Migration applied successfully.");
    expect(view.getByText("Ref: corr-1")).toBeTruthy();
    expect(view.queryByTestId("schema-diff-migration-applied")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
    expect(view.onDismiss).toHaveBeenCalledTimes(1);
  });

  test("a failure names the statement, what the database said, and each statement that stays applied", () => {
    const view = showResult(
      {
        status: "partial_failure",
        strategy: "sequential",
        appliedStatements: [0],
        failedStatement: { index: 1, sql: "DROP TABLE b", error: 'table "b" does not exist' },
        message: "Migration failed at statement 2. Earlier statements (1) remain applied.",
      },
      migrationPlan({
        transactional: false,
        units: ["-- Create new tables\n-- (1)\nCREATE TABLE a (\n  id int\n)", "DROP TABLE b"],
      }),
    );
    expect(view.getByRole("status").textContent).toContain("Earlier statements (1) remain applied.");
    const failure = view.getByTestId("schema-diff-migration-failure").textContent;
    expect(failure).toContain("2. DROP TABLE b");
    expect(failure).toContain('table "b" does not exist');
    const applied = view.getByTestId("schema-diff-migration-applied");
    expect(applied.textContent).toBe("Applied before it stopped (1 of 2):1. CREATE TABLE a ( id int )");
    expect(applied.querySelector("[title]")?.getAttribute("title")).toContain("-- Create new tables");
  });

  test("a statement whose end is not known is named as one that failed is", () => {
    const view = showResult({
      status: "interrupted",
      appliedStatements: [],
      unansweredStatements: [{ index: 0, sql: "CREATE TABLE a (id int)", error: "Connection terminated" }],
      message: "Studio lost the connection.",
    });
    expect(view.getByTestId("schema-diff-migration-failure").textContent).toBe(
      "1. CREATE TABLE a (id int)Connection terminated",
    );
  });

  test("a failure of no statement gives its reason once", () => {
    const view = showResult({
      status: "interrupted",
      appliedStatements: [],
      error: "COMMIT was not answered",
      rollback: { attempted: true, outcome: "unknown", error: "COMMIT was not answered" },
    });
    expect(view.getAllByText("COMMIT was not answered")).toHaveLength(1);
  });

  test("a transaction Studio could not roll back says who ends it, and where", () => {
    const view = showResult({
      status: "rollback_failed",
      appliedStatements: [],
      failedStatement: { index: 1, sql: "DROP TABLE b", error: "no such table" },
      rollback: { attempted: true, outcome: "failed", error: "connection is busy" },
    });
    expect(view.getByText("End the open transaction with ROLLBACK, above the editor, before you go on.")).toBeTruthy();
    expect(view.getByText("connection is busy")).toBeTruthy();
  });

  test("a refused migration and one whose answer was lost are told apart", () => {
    const refused = show({ kind: "refused", message: "This connection has an open transaction." });
    expect(refused.getByRole("status").textContent).toBe("The migration was not applied: nothing was run.");
    expect(refused.getByText("This connection has an open transaction.")).toBeTruthy();
    cleanup();
    const unknown = show({ kind: "unknown", message: "Failed to fetch" });
    expect(unknown.getByRole("status").textContent).toContain("does not know whether the migration was applied");
    expect(unknown.getByText("Failed to fetch")).toBeTruthy();
  });

  test("a dry run lists what became of each statement and how long it took", () => {
    const plan = migrationPlan({ dryRun: true, units: ["CREATE TABLE a (id int)", "DROP TABLE b", "DROP TABLE c"] });
    const passed = showResult(
      {
        status: "dry_run_passed",
        appliedStatements: [],
        rolledBackStatements: [0, 1, 2],
        statementDurationsMs: [4, 0, 12],
        rollback: { attempted: true, outcome: "confirmed" },
        message: "The migration ran to its end, and its transaction was rolled back.",
      },
      plan,
    );
    expect(passed.getByRole("status").textContent).toBe(
      "Dry run: The migration ran to its end, and its transaction was rolled back.",
    );
    expect(passed.getByTestId("schema-diff-migration-result").className).toContain("text-hue-emerald");
    const report = (view: typeof passed) =>
      within(view.getByTestId("schema-diff-migration-report"))
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    expect(report(passed)).toEqual([
      "1. CREATE TABLE a (id int)Ran, 4 ms",
      "2. DROP TABLE bRan, 0 ms",
      "3. DROP TABLE cRan, 12 ms",
    ]);
    cleanup();

    const second = { index: 1, sql: "DROP TABLE b", error: "no such table" };
    const stopped = { appliedStatements: [], notExecutedStatements: [2], statementDurationsMs: [4, 7] };
    const failed = showResult({ ...stopped, status: "rolled_back", failedStatement: second }, plan);
    expect(report(failed).slice(1)).toEqual(["2. DROP TABLE bFailed, 7 ms", "3. DROP TABLE cNot run"]);
    expect(failed.getByTestId("schema-diff-migration-failure").textContent).toContain("no such table");
    cleanup();

    // A defect of Studio's own leaves a statement without an answer and without a time.
    const lost = { ...stopped, statementDurationsMs: [4], unansweredStatements: [second] };
    expect(report(showResult({ ...lost, status: "interrupted" }, plan))[1]).toBe("2. DROP TABLE bNo answer");
  });

  test("a dry run says that it is one while it runs, where it did not start, and where its answer was lost", () => {
    const plan = migrationPlan({ dryRun: true });
    const outcomes: [MigrationOutcome | null, string][] = [
      [null, "Dry run..."],
      [{ kind: "refused", message: "no" }, "The dry run did not start: nothing was run."],
      [
        { kind: "unknown", message: "lost" },
        "Studio does not know whether the dry run was rolled back. Check the refreshed schema.",
      ],
    ];
    for (const [outcome, text] of outcomes) {
      const view = show(outcome, plan);
      expect(view.getByRole("status").textContent).toBe(text);
      expect(view.queryByTestId("schema-diff-migration-report")).toBeNull();
      cleanup();
    }
  });

  test("a migration that names no place says none", () => {
    expect(show(null, migrationPlan({ places: [] })).container.textContent).toBe("Applying the migration...");
  });
});

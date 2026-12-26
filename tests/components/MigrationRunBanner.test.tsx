import "../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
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

  test("a migration that names no place says none", () => {
    expect(show(null, migrationPlan({ places: [] })).container.textContent).toBe("Applying the migration...");
  });
});

describe("Dry Run results", () => {
  const plan = migrationPlan({ dryRun: true });
  test("refusal and lost response have distinct recovery messages", () => {
    const refused = show({ kind: "refused", message: "Busy" }, plan);
    expect(refused.getByRole("status").textContent).toContain("Nothing ran");
    refused.unmount();
    const lost = show({ kind: "unknown", message: "Disconnected" }, plan);
    expect(lost.getByRole("status").textContent).toContain("Rollback unconfirmed");
  });
  test("an unresolved batch is distinct from one never sent", () => {
    const view = showResult(
      {
        status: "interrupted",
        unit: "batch",
        message: "Stopped.",
        timedOut: true,
        rollback: { attempted: false, outcome: "unknown" },
        appliedStatements: [],
        dryRun: [
          { index: 0, status: "unknown", durationMs: 47 },
          { index: 1, status: "not-run" },
        ],
      },
      plan,
    );
    expect(view.getByRole("status").textContent).toContain("timed out");
    expect(view.getByRole("status").textContent).toContain("Rollback unconfirmed");
    expect(view.getByText("Batches")).toBeTruthy();
    expect(view.getByText("Unknown · 47 ms")).toBeTruthy();
    expect(view.getByText("Not run")).toBeTruthy();
  });
});

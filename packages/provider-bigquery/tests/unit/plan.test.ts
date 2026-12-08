/**
 * BigQuery's plan renderer (src/plan.ts), the one function its manifest names under `editor.plan`, held to what
 * Studio's own `bigquery-dryrun` explain strategy drew before the move.
 *
 * BigQuery has no EXPLAIN statement: its plan is asked by request, the editor's statement sent with the execute request
 * field `plan` as a dry-run job, which answers one row of the bytes it would process (src/provider.ts). The two plan
 * cases of Studio's golden of that strategy (tests/fixtures/explain/goldens/bigquery-dryrun.json at the parent of the
 * move) are written out below, each in the one row the dry run answers; its statement half holds no function's
 * answers, since no statement is built, so the golden is not copied.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, PLAN_PROCESSED_MAX_CHARACTERS } from "@libredb/provider-sdk/calls";
import type { Plan } from "@libredb/provider-sdk/plan";
import { renderPlan } from "../../src/plan";

const FORMAT = "bigquery-dryrun";

/** `rows` as their JSON text reads, frozen, each row too, as Studio hands them. */
function frozen(rows: readonly unknown[]): readonly Record<string, unknown>[] {
  return Object.freeze(
    (JSON.parse(JSON.stringify(rows)) as Record<string, unknown>[]).map((row) => Object.freeze(row)),
  );
}

/** The dry run's one row, as the package's execute answers it: the bytes as a number and in words. */
function dryRunRow(bytes: number, words: string): Record<string, unknown> {
  return { bytes_processed: bytes, bytes_processed_human: words };
}

describe("the plan renderer", () => {
  test("the dry run's row is drawn as one step that says what would be processed, and the plan states the amount", () => {
    // The golden's drawn case, Studio's strategy test "is planned by request, its statement the editor's own, and
    // renders the byte estimate": the step's label and detail and the plan's processed amount as it drew them.
    const handed = frozen([dryRunRow(1073741824, "1 GB")]);
    const plan: Plan | null = renderPlan(FORMAT, handed);
    expect(plan).toEqual({
      root: { label: "Dry run: 1 GB would be processed", detail: "1,073,741,824 bytes", children: [] },
      raw: { bytes_processed: 1073741824, bytes_processed_human: "1 GB" },
      processed: "1 GB",
    });
    expect(plan?.root?.label).toBe("Dry run: 1 GB would be processed");
  });

  test("rows that are no dry run row draw no plan", () => {
    // The golden's carried case, a value that is no dry run row, in the one row Studio hands.
    expect(renderPlan(FORMAT, frozen([{ nope: 1 }]))).toBeNull();
    expect(renderPlan(FORMAT, frozen([{ bytes_processed: "1073741824", bytes_processed_human: "1 GB" }]))).toBeNull();
    expect(renderPlan(FORMAT, frozen([{ bytes_processed: 1073741824 }]))).toBeNull();
    expect(renderPlan(FORMAT, frozen([]))).toBeNull();
  });

  test("every drawn plan is read by the SDK's check of its slot, and an amount past its bound or empty is refused", () => {
    const read = (words: string) => {
      const handed = frozen([dryRunRow(1, words)]);
      return checkFunctionAnswer("/editor/plan/render", renderPlan(FORMAT, handed), [FORMAT, handed]);
    };
    const golden = read("1 GB");
    expect(golden.kind).toBe("read");
    if (golden.kind === "read") expect(golden.answer).toEqual(renderPlan(FORMAT, frozen([dryRunRow(1, "1 GB")])));
    expect(PLAN_PROCESSED_MAX_CHARACTERS).toBe(64);
    expect(read("B".repeat(64)).kind).toBe("read");
    expect(read("B".repeat(65))).toMatchObject({ kind: "refused", refusal: "over-bound" });
    expect(read("")).toMatchObject({ kind: "refused", refusal: "empty" });
  });

  test("throws for a format the package does not declare", () => {
    expect(() => renderPlan("another-format", [])).toThrow(
      new TypeError("BigQuery's plan functions read the explain format bigquery-dryrun, not another-format"),
    );
  });
});

import { describe, expect, test } from "bun:test";
import { bigqueryDryRunStrategy } from "@/lib/explain/bigquery-dryrun";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";

/** The grammar handed to a strategy that reads none: the SDK's default, the reading such a strategy keeps. */
const HANDED_GRAMMAR = DEFAULT_SQL_GRAMMAR;

describe("bigquery dry-run explain", () => {
  test("is planned by request, its statement the editor's own, and renders the byte estimate", () => {
    expect(bigqueryDryRunStrategy.planByRequest).toBe(true);
    for (const mode of ["estimate", "analyze"] as const) {
      expect(bigqueryDryRunStrategy.buildSql("UPDATE t SET a = 1", mode, HANDED_GRAMMAR)).toBe("UPDATE t SET a = 1");
    }
    const raw = bigqueryDryRunStrategy.extractPlan({
      rows: [{ bytes_processed: 1073741824, bytes_processed_human: "1 GB" }],
    });
    const model = bigqueryDryRunStrategy.toRenderModel(raw);
    expect(model?.kind === "tree" && model.root.label).toBe("Dry run: 1 GB would be processed");
    expect(bigqueryDryRunStrategy.toRenderModel({ nope: 1 })).toBeNull();
  });
});

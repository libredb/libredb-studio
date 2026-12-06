import { describe, expect, test } from "bun:test";
import type { EditableEngine } from "../../../helpers/package-catalog";

/**
 * The restated-EXPLAIN strip follows the engine overlays, and the composer keeps no prefix list of its own.
 *
 * One planted package engine declares a prefix no shipped engine uses, beside a second planted engine that declares the
 * plant's own. A composer that spelled the prefixes itself would not strip it, so the case below fails against a
 * hard-coded strip. The overlay changed here was a legacy one (PostgreSQL's, then DuckDB's) until both moved into
 * their provider packages (#3177); no legacy SQL overlay is left, and a package engine's dialect is read the same way.
 */

const TEST_ONLY_PREFIX = "EXPLAIN PLAN FOR";

const { composeEstimatingExplain } = await import("@/lib/agent/composed-sql");
const { withCatalog } = await import("../../../helpers/package-catalog");
const { plantedSqlOverlay } = await import("../../../helpers/planted-sql-overlay");

/** Writes `prefix` over the planted engine's declared estimating prefix. */
const declaringPrefix =
  (prefix: string) =>
  (engine: EditableEngine): void => {
    const dialect = (engine.agent as { overlay: { dialect: Record<string, unknown> } }).overlay.dialect;
    dialect.planEstimate = { kind: "prefix", prefix };
  };

describe("the restated estimating prefix strip is derived from the overlays", () => {
  test("a prefix an overlay declares is stripped on every engine, though no shipped engine declares it", async () => {
    const declaring = plantedSqlOverlay({ edit: declaringPrefix(TEST_ONLY_PREFIX) });
    const other = plantedSqlOverlay();
    const both = { ...declaring.catalog, engines: new Map([...declaring.catalog.engines, ...other.catalog.engines]) };
    await withCatalog(both, () => {
      expect(composeEstimatingExplain(declaring.id, `${TEST_ONLY_PREFIX} SELECT 1`).sql).toBe(
        `${TEST_ONLY_PREFIX} SELECT 1`,
      );
      expect(composeEstimatingExplain(other.id, `${TEST_ONLY_PREFIX} SELECT 1`)).toEqual(
        composeEstimatingExplain(other.id, "SELECT 1"),
      );
    });
  });
});

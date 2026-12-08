import { describe, expect, test } from "bun:test";
import { agentPlanReading, summarisePlan } from "@/lib/agent/plan-summary";
import { EXPLAIN_FORMATS } from "@/lib/explain";
import { recordExplainSupport } from "@/lib/db/client-capabilities";
import {
  plantedPlanFormat,
  withCatalog,
  withExplainFormat,
  withPlan,
  withPlanByRequest,
} from "../../../helpers/package-catalog";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";

/**
 * The engine-neutral reading of an ESTIMATING plan (#330 T3).
 *
 * Two rules shape every case below, and both are about honesty rather than
 * convenience:
 *
 *  - **No engine text crosses into the summary.** A plan's own words carry table
 *    and index names, which are written by whoever can write to the database and
 *    are untrusted exactly like a row value. The summary is therefore structural —
 *    how the engine reaches the rows, and what it estimates — and the statement the
 *    model wrote is what names the objects, because the model already knows it.
 *  - **Nothing is invented for an engine that does not report it.** A plan that
 *    carries no cost and no row estimate is summarised with none (SQLite's, read by
 *    its package's own function). A zero would read as "free" and a guess would read
 *    as a measurement.
 */

describe("the reading a run weighs", () => {
  const answer = { access: "index", estimatedRows: 7 } as const;

  test("a connection that states no explain format has no reading", async () => {
    const planted = plantedSqlOverlay({ planReading: { summarise: () => answer } });
    await withCatalog(planted.catalog, () => {
      expect(agentPlanReading(planted.id, undefined)).toBe("unverified");
      expect(summarisePlan(agentPlanReading(planted.id, undefined), [{ step: 1 }])).toEqual({ access: "unknown" });
    });
    expect(planted.calls).toEqual([]);
  });

  test("a format the registry holds is read by the engine's overlay reading, as any declared format is", async () => {
    // The registry holds a format's statement and drawing until its package serves them, never the agent's reading:
    // that is the engine's overlay's alone. The execute honours `plan` beside `readOnly`, so the record is offered the
    // held format whether the registry asks its plan by statement or by request.
    const [held] = EXPLAIN_FORMATS;
    if (held === undefined) throw new Error("the registry holds no format");
    const planted = plantedSqlOverlay({
      planReading: { summarise: () => answer, costed: true },
      edit: withExplainFormat(held),
      honours: ["readOnly", "plan"],
    });
    expect(recordExplainSupport(planted.record).explainFormat).toBe(held);
    await withCatalog(planted.catalog, () => {
      const reading = agentPlanReading(planted.id, held);
      if (reading === "unverified") throw new Error("the planted overlay states a plan reading");
      expect(reading.costed).toBe(true);
      expect(summarisePlan(reading, [{ step: 1 }])).toEqual(answer);
    });
    expect(planted.calls.map(({ name }) => name)).toEqual(["planSummarise"]);
  });

  test("a connection that states the engine's declared format is read by the overlay's reading", async () => {
    const format = plantedPlanFormat();
    const planted = plantedSqlOverlay({ planReading: { summarise: () => answer }, edit: withPlan(format) });
    expect(recordExplainSupport(planted.record).explainFormat).toBe(format);
    await withCatalog(planted.catalog, () => {
      const reading = agentPlanReading(planted.id, format);
      if (reading === "unverified") throw new Error("the planted overlay states a plan reading");
      expect(reading.costed).toBe(false);
      expect(summarisePlan(reading, [{ step: 1 }])).toEqual(answer);
    });
    expect(planted.calls.map(({ name }) => name)).toEqual(["planSummarise"]);
  });

  test("an engine whose overlay declares no reading is unverified on its declared format", async () => {
    // Reading a plan by another engine's rule would be a claim about a plan nobody has looked at.
    const format = plantedPlanFormat();
    const unread = plantedSqlOverlay({ edit: withPlan(format) });
    expect(recordExplainSupport(unread.record).explainFormat).toBe(format);
    await withCatalog(unread.catalog, () => {
      expect(agentPlanReading(unread.id, format)).toBe("unverified");
      expect(summarisePlan(agentPlanReading(unread.id, format), [{ step: 1 }])).toEqual({ access: "unknown" });
    });
  });

  test("a connection that states an alternative of the engine's declared format has no reading", async () => {
    // The overlay's reading is written against the declared format's plan; a session states an alternative only where
    // its server refused that format, so the alternative's plan is one the reading was never verified against.
    const format = plantedPlanFormat();
    const alternative = plantedPlanFormat();
    const planted = plantedSqlOverlay({
      planReading: { summarise: () => answer, costed: true },
      edit: (engine) => {
        withPlan(format)(engine);
        (engine.editor as Record<string, unknown>).explainFormatAlternatives = [alternative];
      },
    });
    expect(recordExplainSupport(planted.record).explainFormat).toBe(format);
    await withCatalog(planted.catalog, () => {
      expect(agentPlanReading(planted.id, alternative)).toBe("unverified");
      expect(summarisePlan(agentPlanReading(planted.id, alternative), [{ step: 1 }])).toEqual({ access: "unknown" });
      // The declared format is still read by the overlay's reading.
      expect(agentPlanReading(planted.id, format)).not.toBe("unverified");
    });
    expect(planted.calls).toEqual([]);
  });

  test("a record that withholds its plan has no reading on any format", async () => {
    // A format planned by request on an execute that does not honour `plan`: the record states the format and is
    // withheld its plan.
    const format = plantedPlanFormat();
    const planted = plantedSqlOverlay({ planReading: { summarise: () => answer }, edit: withPlanByRequest(format) });
    expect(planted.record.client.editor.explainFormat).toBe(format);
    expect(recordExplainSupport(planted.record)).toEqual({ supportsExplain: false });
    await withCatalog(planted.catalog, () => {
      expect(agentPlanReading(planted.id, format)).toBe("unverified");
      expect(agentPlanReading(planted.id, plantedPlanFormat())).toBe("unverified");
    });
    expect(planted.calls).toEqual([]);
  });
});

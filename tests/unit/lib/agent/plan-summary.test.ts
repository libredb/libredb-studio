import { describe, expect, test } from "bun:test";
import { agentPlanReading, summarisePlan } from "@/lib/agent/plan-summary";
import { getExplainStrategy } from "@/lib/explain";
import { recordExplainSupport } from "@/lib/db/client-capabilities";
import { plantedPlanFormat, withCatalog, withPlan, withPlanByRequest } from "../../../helpers/package-catalog";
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

const pgPlan = (node: Record<string, unknown>) => [{ "QUERY PLAN": [{ Plan: node }] }];

/**
 * An engine id no catalog serves. A format the registry holds is read by its strategy's reading and never by the
 * engine's record, so the cases of a held format resolve their reading under it.
 */
const UNSERVED_ENGINE = "an-engine-no-catalog-serves";

/** The summary of `rows` by the reading a run on `format` weighs (`agentPlanReading`). */
function summarised(format: string | undefined, rows: readonly Record<string, unknown>[]) {
  return summarisePlan(agentPlanReading(UNSERVED_ENGINE, format), rows);
}

/** The reading the strategy Studio holds for `format` carries. */
function heldReading(format: string) {
  const reading = getExplainStrategy(format)?.agentReading;
  if (reading === undefined) throw new Error(`Studio holds no reading for ${format}`);
  return reading;
}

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

  test("a format the registry holds is read by its strategy's reading", async () => {
    const planted = plantedSqlOverlay({ planReading: { summarise: () => answer } });
    await withCatalog(planted.catalog, () => {
      expect(agentPlanReading(planted.id, "postgres-json")).toBe(heldReading("postgres-json"));
      // A held format whose strategy carries no reading is unverified, whatever the engine's overlay states.
      expect(agentPlanReading(planted.id, "mysql-json")).toBe("unverified");
    });
    // The engine's record is not read for a held format.
    expect(agentPlanReading(UNSERVED_ENGINE, "postgres-json")).toBe(heldReading("postgres-json"));
    expect(planted.calls).toEqual([]);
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

describe("PostgreSQL estimating plans", () => {
  test("a sequential scan is read as a full scan, with the engine's own estimates", () => {
    const summary = summarised(
      "postgres-json",
      pgPlan({ "Node Type": "Seq Scan", "Total Cost": 210.5, "Plan Rows": 1000 }),
    );

    expect(summary).toEqual({ access: "full-scan", estimatedRows: 1000, estimatedCost: 210.5 });
  });

  test("an index scan is read as an index access", () => {
    const summary = summarised(
      "postgres-json",
      pgPlan({ "Node Type": "Index Scan", "Total Cost": 8.3, "Plan Rows": 3 }),
    );

    expect(summary.access).toBe("index");
    expect(summary.estimatedRows).toBe(3);
  });

  test("an index-only scan and a bitmap index scan are index access too", () => {
    for (const nodeType of ["Index Only Scan", "Bitmap Index Scan"]) {
      expect(summarised("postgres-json", pgPlan({ "Node Type": nodeType })).access, nodeType).toBe("index");
    }
  });

  test("a plan that scans one relation and indexes another is mixed", () => {
    const summary = summarised(
      "postgres-json",
      pgPlan({
        "Node Type": "Hash Join",
        "Total Cost": 300,
        "Plan Rows": 50,
        Plans: [{ "Node Type": "Seq Scan" }, { "Node Type": "Index Scan" }],
      }),
    );

    expect(summary.access).toBe("mixed");
    // The ROOT's estimates, which are the whole plan's, not a child's.
    expect(summary.estimatedCost).toBe(300);
  });

  test("a plan whose nodes say nothing about access is unknown, not guessed", () => {
    expect(summarised("postgres-json", pgPlan({ "Node Type": "Result" })).access).toBe("unknown");
  });

  test("a shape that is not a plan at all yields an unknown summary rather than throwing", () => {
    // The extractor is an unchecked cast upstream, so this layer has to survive
    // anything the engine or a driver produced.
    for (const rows of [[], [{ "QUERY PLAN": [] }], [{ "QUERY PLAN": "not a plan" }], [{ other: 1 }]]) {
      expect(summarised("postgres-json", rows).access).toBe("unknown");
    }
  });

  test("a missing estimate is absent, never zero", () => {
    const summary = summarised("postgres-json", pgPlan({ "Node Type": "Seq Scan" }));

    expect(summary.estimatedRows).toBeUndefined();
    expect(summary.estimatedCost).toBeUndefined();
  });

  test("PostgreSQL sets no uninterpreted step signal: its cost is weighed and its engine preempts", () => {
    // Deliberate, and argued in `auto-execute.ts` rather than assumed here. A PG plan
    // is full of nodes this reading does not tally, `Sort`, `Hash Join`, `Aggregate`,
    // none of which is a relation access, and flagging them would close the gate on
    // every plan the engine can produce while removing no hazard the numeric `Total
    // Cost` ceiling and the engine's own statement timeout do not already bound.
    const summary = summarised(
      "postgres-json",
      pgPlan({ "Node Type": "Sort", "Total Cost": 12, Plans: [{ "Node Type": "Index Scan" }] }),
    );

    expect(summary.access).toBe("index");
    expect(summary.uninterpretedStep).toBeUndefined();
  });
});

describe("an engine with no verified reading", () => {
  test("is unknown rather than read by a rule nobody checked against it", () => {
    // Phase 1 is PostgreSQL and SQLite, whose reading its package now serves. A third
    // engine's plan grammar has not been verified, and reading it with either of these
    // rules would be a claim about a plan nobody has looked at.
    expect(summarised("mysql-json", [{ anything: 1 }])).toEqual({ access: "unknown" });
    expect(summarised(undefined, [{ anything: 1 }])).toEqual({ access: "unknown" });
  });
});

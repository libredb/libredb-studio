import { describe, expect, test } from "bun:test";
import {
  AGENT_PLANNING_VERIFIER,
  AGENT_WORKFLOW_GOALS,
  type AgentGoalVerifierId,
  verifyRunGoal,
} from "@/lib/agent/goal-verifier";
import type {
  AgentArtifactReference,
  AgentEvidenceReference,
  AgentRunEvent,
  AgentRunMode,
  AgentRunRecord,
  AgentRunWorkflowType,
} from "@/lib/agent/types";
import type { AgentDeclaredLanguageId } from "@/lib/agent/agent-manifest";
import { composeDeclaredClientPack } from "@/lib/agent/languages/declared-client";
import { BUNDLED_CLIENT_PACKS } from "../../../helpers/bundled-agent-registry";
import { acmereadText } from "../../../helpers/declared-agent-language";

/**
 * The goal verifier (#330 T1): the thing that can see a run which finished
 * without answering.
 *
 * Every case below is a LEDGER, because that is what the criterion is about. Nine
 * live runs on 2026-08-12 (#341) ended with green unit tests, 100% line coverage
 * and a rail that rendered, and not one of them produced a report — the code ran
 * correctly, and nothing in the record said the run had said nothing. `stopReason`
 * (#338) closed half of it: it separates "the model composed a report" from "the
 * model stopped". What it cannot see is a run that composed a report and still
 * answered nothing, which is the second fixture group here.
 */

const CORRELATION = {
  full: "4f2c9a10-0000-4000-8000-000000000001",
  empty: "4f2c9a10-0000-4000-8000-000000000002",
  alsoEmpty: "4f2c9a10-0000-4000-8000-000000000003",
  /** A plan this run asked the engine for, under `sql.explain.estimate`. */
  plan: "4f2c9a10-0000-4000-8000-000000000004",
} as const;

const SNAPSHOT_FINGERPRINT = "ctx_2f0a";

function artifact(correlationId: string, rowCount: number): AgentArtifactReference {
  return {
    correlationId,
    runId: "arun_1",
    operationId: "sql.query.read",
    summary: { rowCount, columnNames: ["department", "headcount"], elapsedMs: 7 },
  };
}

const contextCaptured: AgentRunEvent = {
  kind: "context-captured",
  atMs: 10,
  fingerprint: SNAPSHOT_FINGERPRINT,
  tableCount: 8,
};

function completed(correlationId: string, rowCount: number): AgentRunEvent {
  return {
    kind: "tool-completed",
    atMs: 20,
    stepId: `step_${correlationId}`,
    artifact: artifact(correlationId, rowCount),
  };
}

function reportCiting(
  ...references: readonly { source: "artifact" | "context-snapshot"; id: string }[]
): AgentRunEvent {
  return {
    kind: "report-composed",
    atMs: 30,
    claims: [
      {
        claim: "Engineering has the most employees, at 41.",
        evidence: references.map((reference) =>
          reference.source === "artifact"
            ? ({ source: "artifact", correlationId: reference.id } as const)
            : ({ source: "context-snapshot", fingerprint: reference.id } as const),
        ) as [
          { source: "artifact"; correlationId: string } | { source: "context-snapshot"; fingerprint: string },
          ...({ source: "artifact"; correlationId: string } | { source: "context-snapshot"; fingerprint: string })[],
        ],
      },
    ],
  };
}

const closing: AgentRunEvent = { kind: "closing-statement", atMs: 40, text: "I would start with the orders table." };

/**
 * The three endings a plan run can have, since the deliverable became a statement
 * (the plan-mode SQL-generator design of 2026-08-15).
 *
 * `lecture` is the defect itself, kept verbatim in shape: prose that would read
 * identically against any database in the world, which every field on the ledger
 * called an answer until the `no-statement` shortfall existed.
 */
const closingWithStatement: AgentRunEvent = {
  kind: "closing-statement",
  atMs: 40,
  text: "```postgres\nSELECT title FROM film\n```\n\nRead from `film` because it holds the titles.",
};

const statementDrafted: AgentRunEvent = {
  kind: "plan-statement-drafted",
  atMs: 41,
  sql: "SELECT title FROM film",
  dialect: "postgres",
  readOnly: true,
  identifiers: { kind: "checked", unknownTables: [] },
};

const closingRefusing: AgentRunEvent = {
  kind: "closing-statement",
  atMs: 40,
  text: "NO STATEMENT: the inventory holds no rental history.\n\nWhich table records rentals?",
};

const lecture: AgentRunEvent = {
  kind: "closing-statement",
  atMs: 40,
  text: [
    "1. Start by listing the tables in the database.",
    "2. Inspect the columns of the ones that look relevant.",
    "3. Check the foreign keys to understand how they join.",
    "4. Then write a query that answers the question.",
  ].join("\n"),
};

function run(
  mode: AgentRunMode,
  status: AgentRunRecord["status"],
  events: readonly AgentRunEvent[],
  workflowType: AgentRunWorkflowType = "investigation",
): Pick<AgentRunRecord, "mode" | "workflowType" | "status" | "events"> {
  return { mode, workflowType, status, events };
}

const ARTIFACT = (id: string) => ({ source: "artifact" as const, id });
const SNAPSHOT = { source: "context-snapshot" as const, id: SNAPSHOT_FINGERPRINT };

describe("an agent run answers when it composed a report backed by something it read", () => {
  test("a report citing an artifact that returned rows is answered", () => {
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [
        contextCaptured,
        completed(CORRELATION.full, 8),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-investigation.1", unmet: [] });
  });

  test("a report citing only the schema snapshot is answered, because some questions are answerable from the schema", () => {
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [contextCaptured, reportCiting(SNAPSHOT)]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.outcome).toBe("answered");
    expect(verdict.unmet).toEqual([]);
  });

  test("one empty result among the citations does not make the report empty", () => {
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [
        contextCaptured,
        completed(CORRELATION.empty, 0),
        completed(CORRELATION.full, 8),
        reportCiting(ARTIFACT(CORRELATION.empty), ARTIFACT(CORRELATION.full)),
      ]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.outcome).toBe("answered");
  });

  test("a citation the ledger cannot resolve is not counted as empty, because emptiness was never established", () => {
    // `composeReportTool` refuses an invented correlation id, so this shape cannot
    // come out of the run loop. It can come out of a hand-written or older ledger,
    // and guessing "empty" about a result nobody has seen would be the verifier
    // inventing evidence of its own.
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [contextCaptured, reportCiting(ARTIFACT("never-read"))]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.outcome).toBe("answered");
  });
});

describe("an agent run that finished without answering says so", () => {
  test("a run that stopped without composing a report is unanswered", () => {
    // #341 F2, exactly: the run inspected the schema, ran its reads, and finished
    // `succeeded` with the answer nowhere.
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [contextCaptured, completed(CORRELATION.full, 8), closing]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["no-report"] });
  });

  test("a run whose report rests entirely on empty results is unanswered", () => {
    // The defect no field in this codebase can currently see: status `succeeded`,
    // `stopReason: report-composed`, citations that all verify — and `0 rows`
    // presented as the answer.
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [
        contextCaptured,
        completed(CORRELATION.empty, 0),
        completed(CORRELATION.alsoEmpty, 0),
        reportCiting(ARTIFACT(CORRELATION.empty), ARTIFACT(CORRELATION.alsoEmpty)),
      ]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["empty-evidence"] });
  });

  test("a run that ran out of turns without reporting is unanswered", () => {
    const verdict = verifyRunGoal(
      run("agent", "failed", [contextCaptured, completed(CORRELATION.full, 8)]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.outcome).toBe("unanswered");
    expect(verdict.unmet).toEqual(["no-report"]);
  });

  test("a cancelled run is unanswered because it was stopped, not because it failed to report", () => {
    // A user's stop is not a defect of the run, and reporting it as one would make
    // every cancellation look like a model that would not answer.
    const verdict = verifyRunGoal(
      run("agent", "cancelled", [contextCaptured, completed(CORRELATION.full, 8)]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["cancelled"] });
  });

  test("a cancellation that arrived after the report still counts as answered", () => {
    const verdict = verifyRunGoal(
      run("agent", "cancelled", [
        contextCaptured,
        completed(CORRELATION.full, 8),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.outcome).toBe("answered");
  });

  test("a report with no claims at all is unanswered", () => {
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [contextCaptured, { kind: "report-composed", atMs: 30, claims: [] }]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.unmet).toEqual(["no-report"]);
  });
});

describe("a planning run is judged by what planning mode can produce", () => {
  test("a plan run that drafted a statement is an answer", () => {
    // Planning is toolless by contract, so it can never cite evidence. Judging it
    // by the investigation rule would fail every planning run that did its job.
    // What it CAN produce, since the 2026-08-15 design, is the statement itself.
    const verdict = verifyRunGoal(
      run("planning", "succeeded", [closingWithStatement, statementDrafted]),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-planning.1", unmet: [] });
  });

  test("an explicit NO STATEMENT: refusal is an answer too", () => {
    // The mode's second legitimate ending: the inventory does not support the
    // question, and saying so is the honest outcome rather than a failure.
    const verdict = verifyRunGoal(run("planning", "succeeded", [closingRefusing]), BUNDLED_CLIENT_PACKS);

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-planning.1", unmet: [] });
  });

  test("a four-paragraph lecture with neither outcome is unanswered, however long it is", () => {
    // The defect this rule exists for: a live run on 2026-08-15 answered a question
    // about a real database with a generic inspection plan and scored `answered`,
    // because prose of any length passed.
    const verdict = verifyRunGoal(run("planning", "succeeded", [lecture]), BUNDLED_CLIENT_PACKS);

    expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-planning.1", unmet: ["no-statement"] });
  });

  test("a lecture and a mute run are not conflated", () => {
    // Two different facts about a run, and the sentences a reader gets differ: one
    // said nothing at all, the other said a great deal and delivered nothing.
    expect(verifyRunGoal(run("planning", "succeeded", [lecture]), BUNDLED_CLIENT_PACKS).unmet).toEqual([
      "no-statement",
    ]);
    expect(verifyRunGoal(run("planning", "succeeded", []), BUNDLED_CLIENT_PACKS).unmet).toEqual(["no-plan"]);
  });

  test("an operations plan keeps the prose rule, because it has no statement contract", () => {
    // The operations variant's `planDeliverable` is prose: the workflow reads no schema and
    // composes no SQL, so requiring a statement of it would fail every run that did
    // exactly what the workflow is for.
    const verdict = verifyRunGoal(run("planning", "succeeded", [lecture], "operations"), BUNDLED_CLIENT_PACKS);

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-planning.1", unmet: [] });
  });

  test("a plan whose variant's deliverable is prose keeps the prose rule, whatever its workflow", () => {
    // A planted language whose investigation plan is prose (`planDeliverable` in its pack): an engine with no query
    // console to run a drafted request in asks for prose in its plan-mode prompt, and the verdict must not then fail
    // it for drafting no statement.
    const text = acmereadText();
    const packs = {
      ...BUNDLED_CLIENT_PACKS,
      acmeread: composeDeclaredClientPack({
        ...text,
        investigation: { ...text.investigation, planDeliverable: "prose" },
      }),
    };
    const prose = {
      ...run("planning", "succeeded", [lecture]),
      statementLanguage: "acmeread" as AgentDeclaredLanguageId,
    };

    expect(verifyRunGoal(prose, packs)).toEqual({
      outcome: "answered",
      verifier: "agent-planning.1",
      unmet: [],
    });
    expect(verifyRunGoal({ ...prose, events: [] }, packs).unmet).toEqual(["no-plan"]);
  });

  test("a cancelled plan run that got as far as prose still reports the cancellation", () => {
    // A user's stop is not a defect of the run, so it is substituted for the missing
    // statement rather than reported as one.
    expect(verifyRunGoal(run("planning", "cancelled", [lecture]), BUNDLED_CLIENT_PACKS).unmet).toEqual(["cancelled"]);
  });

  test("a planning run that said nothing is unanswered", () => {
    // #341 F1: the mute planning run, whose entire ledger was three events.
    const verdict = verifyRunGoal(run("planning", "succeeded", []), BUNDLED_CLIENT_PACKS);

    expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-planning.1", unmet: ["no-plan"] });
  });

  test("a cancelled planning run reports the cancellation rather than a missing plan", () => {
    const verdict = verifyRunGoal(run("planning", "cancelled", []), BUNDLED_CLIENT_PACKS);

    expect(verdict.unmet).toEqual(["cancelled"]);
  });
});

describe("a query-optimization run is judged by its own artifact as well as the baseline", () => {
  const planComparison: AgentRunEvent = {
    kind: "plan-comparison",
    atMs: 25,
    before: { correlationId: CORRELATION.full, sql: "SELECT * FROM orders", summary: { access: "full-scan" } },
    after: { correlationId: CORRELATION.empty, sql: "SELECT id FROM orders", summary: { access: "index" } },
  };

  test("a cited report AND a plan comparison is an answer", () => {
    const verdict = verifyRunGoal(
      run(
        "agent",
        "succeeded",
        [contextCaptured, completed(CORRELATION.full, 8), planComparison, reportCiting(ARTIFACT(CORRELATION.full))],
        "query-optimization",
      ),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-query-optimization.3", unmet: [] });
  });

  test("THE GATE: a perfect report with no plan comparison does not answer this workflow's question", () => {
    // #330 T3's gate, stated as it is written: the goal verifier fails the run when
    // its own artifact is absent. This ledger would be a clean `answered` for an
    // investigation — it is the workflow that makes it not one.
    const events = [contextCaptured, completed(CORRELATION.full, 8), reportCiting(ARTIFACT(CORRELATION.full))];

    expect(verifyRunGoal(run("agent", "succeeded", events, "investigation"), BUNDLED_CLIENT_PACKS).outcome).toBe(
      "answered",
    );
    expect(verifyRunGoal(run("agent", "succeeded", events, "query-optimization"), BUNDLED_CLIENT_PACKS)).toEqual({
      outcome: "unanswered",
      verifier: "agent-query-optimization.3",
      unmet: ["no-plan-comparison"],
    });
  });

  test("the baseline dominates: a run that never reported is told THAT, not that it skipped a comparison", () => {
    // Naming the smaller of two problems would send a reader after the wrong one.
    const verdict = verifyRunGoal(
      run("agent", "succeeded", [contextCaptured, completed(CORRELATION.full, 8)], "query-optimization"),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.unmet).toEqual(["no-report"]);
  });

  test("a comparison does not rescue a report that rests entirely on empty results", () => {
    const verdict = verifyRunGoal(
      run(
        "agent",
        "succeeded",
        [contextCaptured, completed(CORRELATION.empty, 0), planComparison, reportCiting(ARTIFACT(CORRELATION.empty))],
        "query-optimization",
      ),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.unmet).toEqual(["empty-evidence"]);
  });

  test("an investigation is not held to the optimization bar", () => {
    const verdict = verifyRunGoal(
      run(
        "agent",
        "succeeded",
        [contextCaptured, completed(CORRELATION.full, 8), reportCiting(ARTIFACT(CORRELATION.full))],
        "investigation",
      ),
      BUNDLED_CLIENT_PACKS,
    );

    expect(verdict.outcome).toBe("answered");
  });

  /**
   * #356 finding 1: the live run that did everything right and was told it had not
   * answered. It diagnosed the scan, recommended the index that addresses it, and
   * could not compare plans because the "after" plan needs the index to exist —
   * which a read-only run cannot create. It tried, and was refused as it should be.
   */
  describe("an index answers on the plan it diagnosed, because its second plan cannot exist", () => {
    const planRead: AgentRunEvent = {
      kind: "tool-completed",
      atMs: 20,
      stepId: "step_plan",
      artifact: {
        correlationId: CORRELATION.plan,
        runId: "arun_1",
        operationId: "sql.explain.estimate",
        summary: { rowCount: 3, columnNames: ["detail"], elapsedMs: 4 },
      },
    };

    const recommends = (
      change: "index" | "rewrite",
      ...references: readonly { source: "artifact" | "context-snapshot"; id: string }[]
    ): AgentRunEvent => ({
      kind: "recommendation",
      atMs: 28,
      change,
      statement: change === "index" ? "CREATE INDEX salary_amount ON salary (amount)" : "SELECT emp_no FROM salary",
      rationale: "The engine scans salary whole to satisfy the filter.",
      evidence: references.map((reference) =>
        reference.source === "artifact"
          ? ({ source: "artifact", correlationId: reference.id } as const)
          : ({ source: "context-snapshot", fingerprint: reference.id } as const),
      ) as [AgentEvidenceReference, ...AgentEvidenceReference[]],
    });

    const optimization = (events: readonly AgentRunEvent[]) =>
      verifyRunGoal(run("agent", "succeeded", events, "query-optimization"), BUNDLED_CLIENT_PACKS);

    test("a cited report and an index recommendation citing the plan is an answer", () => {
      const verdict = optimization([
        contextCaptured,
        planRead,
        completed(CORRELATION.full, 8),
        recommends("index", ARTIFACT(CORRELATION.plan)),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      expect(verdict).toEqual({ outcome: "answered", verifier: "agent-query-optimization.3", unmet: [] });
    });

    test("a document index citing a MongoDB plan answers on the same arm", () => {
      // The index arm counts an index in any language: the document-index card is MongoDB's, and its plan is
      // recorded under `mongo.plan.estimate`, which counts as a plan wherever a plan does.
      const mongoPlan: AgentRunEvent = {
        ...planRead,
        artifact: { ...planRead.artifact, operationId: "mongo.plan.estimate" },
      } as AgentRunEvent;
      const documentIndex = (correlationId: string): AgentRunEvent => ({
        kind: "recommendation",
        atMs: 28,
        change: "document-index",
        collection: "salary",
        database: "app",
        keys: { amount: 1 },
        evidence: [{ source: "artifact", correlationId }],
      });

      expect(
        optimization([
          contextCaptured,
          mongoPlan,
          completed(CORRELATION.full, 8),
          documentIndex(CORRELATION.plan),
          reportCiting(ARTIFACT(CORRELATION.full)),
        ]),
      ).toEqual({ outcome: "answered", verifier: "agent-query-optimization.3", unmet: [] });
      // And it is held to the plan as the statement card is: citing a read grounds nothing.
      expect(
        optimization([
          contextCaptured,
          mongoPlan,
          completed(CORRELATION.full, 8),
          documentIndex(CORRELATION.full),
          reportCiting(ARTIFACT(CORRELATION.full)),
        ]).unmet,
      ).toEqual(["no-plan-evidence"]);
    });

    test("an index citing a read rather than a plan is not grounded in what the engine does", () => {
      // The plan is on the ledger; this recommendation does not rest on it. Naming
      // the plan is what ties this index to that access path.
      const verdict = optimization([
        contextCaptured,
        planRead,
        completed(CORRELATION.full, 8),
        recommends("index", ARTIFACT(CORRELATION.full)),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      expect(verdict.unmet).toEqual(["no-plan-evidence"]);
    });

    test("an index citing only the schema snapshot is an index proposed from the shape of the table", () => {
      const verdict = optimization([
        contextCaptured,
        completed(CORRELATION.full, 8),
        recommends("index", SNAPSHOT),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      expect(verdict.unmet).toEqual(["no-plan-evidence"]);
    });

    test("a rewrite is still held to the comparison, because both of ITS plans are readable", () => {
      const verdict = optimization([
        contextCaptured,
        planRead,
        completed(CORRELATION.full, 8),
        recommends("rewrite", ARTIFACT(CORRELATION.plan)),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      expect(verdict.unmet).toEqual(["no-plan-comparison"]);
    });

    test("a resources recommendation citing the plan is not counted as an index recommendation", () => {
      const resources: AgentRunEvent = {
        kind: "recommendation",
        atMs: 28,
        change: "resources",
        namespace: "shop",
        ownerKind: "Deployment",
        ownerName: "web",
        container: "web",
        current: { requests: { cpu: "500m" }, limits: {} },
        proposed: { requests: { cpu: "150m" }, limits: {} },
        rationale: "The container uses a third of its request.",
        evidence: [{ source: "artifact", correlationId: CORRELATION.plan }],
      };
      const without = optimization([
        contextCaptured,
        planRead,
        completed(CORRELATION.full, 8),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      const verdict = optimization([
        contextCaptured,
        planRead,
        completed(CORRELATION.full, 8),
        resources,
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      expect(verdict.outcome).not.toBe("answered");
      expect(verdict).toEqual(without);
    });

    test("one grounded index among several answers, and the rest do not have to be", () => {
      const verdict = optimization([
        contextCaptured,
        planRead,
        completed(CORRELATION.full, 8),
        recommends("index", SNAPSHOT),
        recommends("index", ARTIFACT(CORRELATION.plan)),
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      expect(verdict.outcome).toBe("answered");
    });

    test("a comparison still answers on its own, with no recommendation at all", () => {
      const verdict = optimization([
        contextCaptured,
        completed(CORRELATION.full, 8),
        planComparison,
        reportCiting(ARTIFACT(CORRELATION.full)),
      ]);

      expect(verdict.outcome).toBe("answered");
    });

    /**
     * B45: the run that recommended the right index and was told it had not answered.
     *
     * Driven live on 2026-08-17. A plan arrives in one column and the engine reports no
     * row count for it, so the artifact's summary records `rowCount: 0` while the plan
     * itself is complete — and a report citing that plan rested, by the baseline's
     * arithmetic, entirely on empty results. Every Optimize run in that drive ended
     * *"Run did not answer"*, over a correct `CREATE INDEX`.
     */
    describe("a plan's row count is not evidence of emptiness", () => {
      /** The same plan, as the live engine reported it: complete, and counted as no rows. */
      const planReadCountedEmpty: AgentRunEvent = {
        kind: "tool-completed",
        atMs: 20,
        stepId: "step_plan",
        artifact: {
          correlationId: CORRELATION.plan,
          runId: "arun_1",
          operationId: "sql.explain.estimate",
          summary: { rowCount: 0, columnNames: ["QUERY PLAN"], elapsedMs: 4 },
        },
      };

      test("a report resting on a plan alone answers, whatever row count the plan carries", () => {
        const verdict = optimization([
          contextCaptured,
          planReadCountedEmpty,
          recommends("index", ARTIFACT(CORRELATION.plan)),
          reportCiting(ARTIFACT(CORRELATION.plan)),
        ]);

        expect(verdict).toEqual({ outcome: "answered", verifier: "agent-query-optimization.3", unmet: [] });
      });

      test("the exemption is the plan's alone: a report resting on an empty READ is still empty", () => {
        // The control. Zero rows from a bounded read IS the answer that read gave, and
        // nothing here widens what counts as evidence — only which artifact's row count
        // is meaningful.
        const verdict = optimization([
          contextCaptured,
          planReadCountedEmpty,
          completed(CORRELATION.empty, 0),
          recommends("index", ARTIFACT(CORRELATION.plan)),
          reportCiting(ARTIFACT(CORRELATION.empty)),
        ]);

        expect(verdict.unmet).toEqual(["empty-evidence"]);
      });

      /*
        B45 again, from the other side: the exemption rescues a plan-ONLY report and discards the
        plan everywhere else.

        `restsOnlyOnEmptyResults` skips an exempt artifact instead of counting it, so a cited plan is
        neither empty nor full — it leaves the census entirely. Where the plan is the only citation
        that works, because the census is then empty and an empty census is not an emptiness
        finding. Where the report cites a plan AND a read that came back empty, the one piece of
        evidence that was not empty is the one removed, and the empty read decides alone.

        Measured 2026-10-19 on `bonsai-2:4b` query-optimization, the cell at 4/5 and the model at
        29/30: four of five runs ended `report-composed` with `empty-evidence` inside 44-65 seconds,
        and the first of them cited two artifacts — a read of zero rows and a
        `sql.explain.estimate` carrying FIVE. Without the exemption that report would have passed
        the census on arithmetic alone. With it, the five were thrown away.

        So a cited exempt artifact settles the census rather than leaving it: a report resting on a
        plan rests on something, which is the exemption's own stated reason for existing. The
        control above is untouched and still asserts `empty-evidence` — it cites the read ALONE, so
        no exempt reference is in its claims at all.
      */
      test("a report citing the plan BESIDE an empty read does not rest on nothing", () => {
        const verdict = optimization([
          contextCaptured,
          planReadCountedEmpty,
          completed(CORRELATION.empty, 0),
          recommends("index", ARTIFACT(CORRELATION.plan)),
          reportCiting(ARTIFACT(CORRELATION.empty), ARTIFACT(CORRELATION.plan)),
        ]);

        expect(verdict.unmet).toEqual([]);
        expect(verdict.outcome).toBe("answered");
      });

      test("and the live shape: a plan the engine DID count, beside an empty read", () => {
        // The ledger as `bonsai-2:4b` wrote it. A plan with five rows beside a read with none is
        // not a report resting on nothing under any reading of the rule, and it was scored as one.
        const planWithRows: AgentRunEvent = {
          kind: "tool-completed",
          atMs: 20,
          stepId: "step_plan",
          artifact: {
            correlationId: CORRELATION.plan,
            runId: "arun_1",
            operationId: "sql.explain.estimate",
            summary: { rowCount: 5, columnNames: ["QUERY PLAN"], elapsedMs: 4 },
          },
        };

        const verdict = optimization([
          contextCaptured,
          planWithRows,
          completed(CORRELATION.empty, 0),
          recommends("index", ARTIFACT(CORRELATION.plan)),
          reportCiting(ARTIFACT(CORRELATION.empty), ARTIFACT(CORRELATION.plan)),
        ]);

        expect(verdict.unmet).toEqual([]);
      });

      test("a plan read and nothing reported is still a run that answered nothing", () => {
        // The second control: the exemption must not turn a missing report into an
        // answer. `no-report` dominates, as it does everywhere else.
        expect(optimization([contextCaptured, planReadCountedEmpty]).unmet).toEqual(["no-report"]);
      });

      test("citing a plan is not by itself the workflow's artifact", () => {
        // And the third: passing the baseline is not passing the bar. A report on a
        // plan with no comparison and no recommendation still owes the template's own
        // artifact, so the exemption cannot answer this workflow's question for it.
        const verdict = optimization([contextCaptured, planReadCountedEmpty, reportCiting(ARTIFACT(CORRELATION.plan))]);

        expect(verdict.unmet).toEqual(["no-plan-comparison"]);
      });

      test("an investigation citing the same plan is still judged by the unexempted baseline", () => {
        // The exemption is the optimization rule's, and `agent-investigation.1` means
        // what it meant. The same shape is reachable there — every workflow is offered
        // `inspect_plan` — and widening that id's rule is a separate decision.
        const verdict = verifyRunGoal(
          run(
            "agent",
            "succeeded",
            [contextCaptured, planReadCountedEmpty, reportCiting(ARTIFACT(CORRELATION.plan))],
            "investigation",
          ),
          BUNDLED_CLIENT_PACKS,
        );

        expect(verdict).toEqual({
          outcome: "unanswered",
          verifier: "agent-investigation.1",
          unmet: ["empty-evidence"],
        });
      });
    });
  });

  test("each template is held to its OWN bar, and not to the other's", () => {
    // The same ledger, judged three ways: the artifact a workflow requires is the
    // only thing separating these verdicts.
    const events = [contextCaptured, completed(CORRELATION.full, 8), reportCiting(ARTIFACT(CORRELATION.full))];

    expect(verifyRunGoal(run("agent", "succeeded", events, "query-optimization"), BUNDLED_CLIENT_PACKS).unmet).toEqual([
      "no-plan-comparison",
    ]);
    expect(verifyRunGoal(run("agent", "succeeded", events, "database-assessment"), BUNDLED_CLIENT_PACKS).unmet).toEqual(
      ["no-table-profile"],
    );
  });
});

describe("an operations run answers on what the ENGINE said about itself", () => {
  const READING = "4f2c9a10-0000-4000-8000-000000000005";

  /** A curated reading this run took, settled under its own operation id. */
  function reading(correlationId: string, rowCount: number): AgentRunEvent {
    return {
      kind: "tool-completed",
      atMs: 20,
      stepId: `step_${correlationId}`,
      artifact: {
        correlationId,
        runId: "arun_1",
        operationId: "db.operations.read",
        summary: { rowCount, columnNames: ["pid", "state", "query"], elapsedMs: 4 },
      },
    };
  }

  const readingAttempted: AgentRunEvent = {
    kind: "tool-invoked",
    atMs: 15,
    stepId: "step_sessions",
    tool: "inspect_operations",
    operationId: "db.operations.read",
  };

  const operations = (events: readonly AgentRunEvent[]) =>
    verifyRunGoal(run("agent", "succeeded", events, "operations"), BUNDLED_CLIENT_PACKS);

  test("a report citing a reading this run took is answered", () => {
    const verdict = operations([readingAttempted, reading(READING, 6), reportCiting(ARTIFACT(READING))]);

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-operations.2", unmet: [] });
  });

  /*
    The arm #411 made necessary, and the reason its id moved with it.

    The rule the model is told is "your report must cite at least one reading you took",
    and until this workflow was grounded that was enforced at composition and could not
    fail: a reading was the only citable thing an operations run could produce. Then it
    gained a schema inventory, `composeReportTool` accepts a `context-snapshot` citation,
    and the run is HANDED that citation form as the preface to its own inventory — so a
    report about locks resting on the list of table names alone scored `answered` on a run
    that read nothing about the engine. Both directions are asserted, because an arm that
    only ever fires would fail every accurate run of the workflow.
  */
  test("a report resting only on the schema inventory has not answered", () => {
    const verdict = operations([contextCaptured, reportCiting(SNAPSHOT)]);

    expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-operations.2", unmet: ["no-reading"] });
  });

  test("a reading TAKEN and not cited is not enough either: the report has to rest on it", () => {
    // The distinction the arm is drawn on. A run that read the engine and then reported
    // off the inventory has not answered from what the engine said, and counting
    // `tool-invoked` events would have called it answered.
    const verdict = operations([readingAttempted, reading(READING, 6), contextCaptured, reportCiting(SNAPSHOT)]);

    expect(verdict.unmet).toEqual(["no-reading"]);
  });

  test("one cited reading is enough, beside as many inventory citations as the report likes", () => {
    expect(AGENT_WORKFLOW_GOALS.operations.verifier).toBe("agent-operations.2");
    expect(operations([contextCaptured, reading(READING, 6), reportCiting(SNAPSHOT, ARTIFACT(READING))]).unmet).toEqual(
      [],
    );
  });

  test("an EMPTY reading is an answer, not an absence of evidence — the #356 arm", () => {
    // The producibility rule in this workflow's own terms. "No session is blocked"
    // and "the engine reports no slow queries" are what a healthy server says, and
    // they arrive as zero rows. The investigation baseline would call that
    // `empty-evidence` and mark the run unanswered for reporting the truth, which is
    // why this template deliberately does not compose on it.
    const verdict = operations([
      readingAttempted,
      reading(CORRELATION.empty, 0),
      reportCiting(ARTIFACT(CORRELATION.empty)),
    ]);

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-operations.2", unmet: [] });
    // And the same ledger judged as an investigation IS empty-evidence, which is what
    // makes the exception a decision rather than an accident.
    expect(
      verifyRunGoal(
        run("agent", "succeeded", [reading(CORRELATION.empty, 0), reportCiting(ARTIFACT(CORRELATION.empty))]),
        BUNDLED_CLIENT_PACKS,
      ).unmet,
    ).toEqual(["empty-evidence"]);
  });

  test("a run that composed nothing is told THAT, not that it cited no reading", () => {
    expect(operations([readingAttempted, reading(READING, 6), closing]).unmet).toEqual(["no-report"]);
  });

  test("a cancelled run without a report reports the cancellation instead", () => {
    expect(
      verifyRunGoal(run("agent", "cancelled", [readingAttempted], "operations"), BUNDLED_CLIENT_PACKS).unmet,
    ).toEqual(["cancelled"]);
  });
});

describe("a data-analysis run answers when it also produced something to show", () => {
  const ANSWER = "4f2c9a10-0000-4000-8000-000000000006";

  const answerComposed: AgentRunEvent = {
    kind: "answer-composed",
    atMs: 25,
    sql: "SELECT region, sum(net_total) AS net_total FROM orders GROUP BY region",
    artifact: artifact(ANSWER, 4),
    presentation: { kind: "table" },
    handover: "none",
  };

  const analysis = (events: readonly AgentRunEvent[]) =>
    verifyRunGoal(run("agent", "succeeded", events, "data-analysis"), BUNDLED_CLIENT_PACKS);

  test("the baseline plus an answer is answered", () => {
    const verdict = analysis([contextCaptured, completed(ANSWER, 4), answerComposed, reportCiting(ARTIFACT(ANSWER))]);

    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-data-analysis.1", unmet: [] });
  });

  test("a report with no answer to show falls short on the template's own artifact", () => {
    const verdict = analysis([contextCaptured, completed(ANSWER, 4), reportCiting(ARTIFACT(ANSWER))]);

    expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-data-analysis.1", unmet: ["no-answer"] });
  });

  test("the baseline dominates, so a run that composed nothing is told THAT", () => {
    // Composition, not replacement: naming the smaller of two problems is the
    // mistake composing avoids. A run that never reported has not become a run that
    // merely skipped an answer.
    expect(analysis([contextCaptured, completed(ANSWER, 4), closing]).unmet).toEqual(["no-report"]);
    expect(
      analysis([contextCaptured, completed(CORRELATION.empty, 0), reportCiting(ARTIFACT(CORRELATION.empty))]).unmet,
    ).toEqual(["empty-evidence"]);
  });

  test("presenting a table is worth exactly what presenting a chart is", () => {
    // §3.4: a one-row result, a single number and a result with no numeric column
    // are complete answers. A rule that only accepted a chart would be #356 again —
    // stated in terms of an artifact only some of the valid answers can produce.
    const chart: AgentRunEvent = {
      ...answerComposed,
      presentation: {
        kind: "chart",
        spec: { type: "bar", x: "region", y: ["net_total"], caption: "Net total by region." },
      },
    };

    expect(analysis([contextCaptured, completed(ANSWER, 4), chart, reportCiting(ARTIFACT(ANSWER))]).outcome).toBe(
      "answered",
    );
  });

  /**
   * The link between the two halves of an analytical answer (#373 review).
   *
   * The baseline asks for a cited report and the template asks for a presented
   * result, and until this arm nothing tied them together: a run could present
   * artifact A while every claim cited artifact B and still score `answered` —
   * unrelated prose beside a chart, which is exactly the shape of run this verifier
   * exists to see.
   */
  describe("the report has to be about the result the run presented", () => {
    const OTHER = "4f2c9a10-0000-4000-8000-000000000007";

    test("a report citing some other result the run read is not an answer to the presentation", () => {
      const verdict = analysis([
        contextCaptured,
        completed(ANSWER, 4),
        completed(OTHER, 3),
        answerComposed,
        reportCiting(ARTIFACT(OTHER)),
      ]);

      expect(verdict).toEqual({ outcome: "unanswered", verifier: "agent-data-analysis.1", unmet: ["answer-uncited"] });
    });

    test("one claim among several is enough: the rule is a link, not a restriction on the report", () => {
      // A report says more than what the chart shows, and it should. What is required
      // is that SOMETHING in it rests on the result being presented, which is what the
      // model can produce in the order the tools are called: it holds the answer's
      // correlation id, having just passed it to present_answer.
      const verdict = analysis([
        contextCaptured,
        completed(ANSWER, 4),
        completed(OTHER, 3),
        answerComposed,
        reportCiting(ARTIFACT(OTHER), ARTIFACT(ANSWER)),
      ]);

      expect(verdict).toEqual({ outcome: "answered", verifier: "agent-data-analysis.1", unmet: [] });
    });

    test("a claim resting on the schema snapshot alone does not link the report to the answer", () => {
      expect(analysis([contextCaptured, completed(ANSWER, 4), answerComposed, reportCiting(SNAPSHOT)]).unmet).toEqual([
        "answer-uncited",
      ]);
    });

    test("the missing answer dominates the missing link, so the larger problem is the one named", () => {
      // Composition again: a run with no presentation at all is told THAT rather than
      // told its report failed to cite a presentation it never made.
      expect(analysis([contextCaptured, completed(ANSWER, 4), reportCiting(SNAPSHOT)]).unmet).toEqual(["no-answer"]);
    });
  });

  test("a run answering purely from the schema snapshot is unanswered, deliberately", () => {
    // The rule's stated blind spot, asserted so that it is a decision on the record
    // rather than an accident nobody measured: an analysis that read no data is not
    // an analysis, and the remedy for a schema question is the `investigation`
    // workflow rather than a wider notion of evidence.
    const schemaOnly = [contextCaptured, reportCiting(SNAPSHOT)];

    expect(analysis(schemaOnly).unmet).toEqual(["no-answer"]);
    expect(verifyRunGoal(run("agent", "succeeded", schemaOnly), BUNDLED_CLIENT_PACKS).unmet).toEqual([]);
  });

  test("a cancelled run without a report reports the cancellation instead", () => {
    expect(
      verifyRunGoal(run("agent", "cancelled", [contextCaptured], "data-analysis"), BUNDLED_CLIENT_PACKS).unmet,
    ).toEqual(["cancelled"]);
  });
});

describe("agent-query-optimization-kubectl.1", () => {
  const verify = (events: AgentRunEvent[]) =>
    verifyRunGoal(
      {
        mode: "agent",
        workflowType: "query-optimization",
        status: "succeeded",
        events,
        statementLanguage: "kubectl",
        verifier: "agent-query-optimization-kubectl.1",
      },
      BUNDLED_CLIENT_PACKS,
    );

  const USAGE = "4f2c9a10-0000-4000-8000-0000000000a1";
  const READ = "4f2c9a10-0000-4000-8000-0000000000a2";

  /** A usage reading this run took, with the settled step a reading writes beside it. */
  function usageRead(correlationId: string, rowCount: number): AgentRunEvent[] {
    const reference: AgentArtifactReference = {
      correlationId,
      runId: "arun_1",
      operationId: "cluster.usage.read",
      summary: { rowCount, columnNames: ["container", "cpuMillicores"], elapsedMs: 4 },
    };
    return [
      { kind: "tool-completed", atMs: 20, stepId: `step_${correlationId}`, artifact: reference },
      { kind: "usage-read", atMs: 21, artifact: reference, namespace: "shop" },
    ];
  }

  function resources(...evidence: [AgentEvidenceReference, ...AgentEvidenceReference[]]): AgentRunEvent {
    return {
      kind: "recommendation",
      atMs: 25,
      change: "resources",
      namespace: "shop",
      ownerKind: "Deployment",
      ownerName: "web",
      container: "api",
      current: { requests: { cpu: "500m", memory: "256Mi" }, limits: { cpu: "1", memory: "512Mi" } },
      proposed: { requests: { cpu: "150m", memory: "128Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
      rationale: "The container uses a third of what it requests.",
      evidence,
    };
  }

  test("a resources recommendation citing a usage reading answers", () => {
    const verdict = verify([
      contextCaptured,
      ...usageRead(USAGE, 3),
      resources({ source: "artifact", correlationId: USAGE }),
      reportCiting(ARTIFACT(USAGE)),
    ]);
    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-query-optimization-kubectl.1", unmet: [] });
  });

  test("a report citing a usage reading and recommending nothing answers: nothing to change is an answer (A10)", () => {
    const verdict = verify([contextCaptured, ...usageRead(USAGE, 3), reportCiting(ARTIFACT(USAGE))]);
    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-query-optimization-kubectl.1", unmet: [] });
  });

  test("an EMPTY usage reading cited still counts as meaningful", () => {
    // A namespace with nothing running is an answer, so the baseline's emptiness census skips the reading.
    const verdict = verify([contextCaptured, ...usageRead(USAGE, 0), reportCiting(ARTIFACT(USAGE))]);
    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-query-optimization-kubectl.1", unmet: [] });
  });

  test("no usage reading is no-usage-reading", () => {
    const verdict = verify([contextCaptured, completed(READ, 4), reportCiting(ARTIFACT(READ))]);
    expect(verdict).toEqual({
      outcome: "unanswered",
      verifier: "agent-query-optimization-kubectl.1",
      unmet: ["no-usage-reading"],
    });
  });

  test("a recommendation citing something else is no-usage-evidence", () => {
    const verdict = verify([
      contextCaptured,
      completed(READ, 4),
      ...usageRead(USAGE, 3),
      resources({ source: "artifact", correlationId: READ }),
      // The report citing the reading does not rescue a recommendation that rests on something else.
      reportCiting(ARTIFACT(USAGE)),
    ]);
    expect(verdict).toEqual({
      outcome: "unanswered",
      verifier: "agent-query-optimization-kubectl.1",
      unmet: ["no-usage-evidence"],
    });
  });

  test("a report recommending nothing and citing no usage reading is no-usage-evidence", () => {
    const verdict = verify([contextCaptured, completed(READ, 4), ...usageRead(USAGE, 3), reportCiting(ARTIFACT(READ))]);
    expect(verdict.unmet).toEqual(["no-usage-evidence"]);
  });

  test("metrics unavailable as the only reading is no-usage-metrics, unanswered", () => {
    const verdict = verify([
      contextCaptured,
      { kind: "usage-unavailable", atMs: 20, namespace: "shop" },
      completed(READ, 4),
      reportCiting(ARTIFACT(READ)),
    ]);
    expect(verdict).toEqual({
      outcome: "unanswered",
      verifier: "agent-query-optimization-kubectl.1",
      unmet: ["no-usage-metrics"],
    });
  });

  test("no report is no-report, as every rule says first", () => {
    expect(verify([contextCaptured, ...usageRead(USAGE, 3)]).unmet).toEqual(["no-report"]);
    expect(verify([contextCaptured, { kind: "usage-unavailable", atMs: 20, namespace: "shop" }]).unmet).toEqual([
      "no-report",
    ]);
  });

  test("a kubectl optimization reopened from its ledger is judged by the kubectl rule, persisted or not", () => {
    // Review Focus 3: the SQL investigation case cannot tell the two dispatches apart, because both name the same
    // verifier. Here the language alone, read back from a ledger, must select the resource-efficiency rule.
    const ledger = {
      mode: "agent",
      workflowType: "query-optimization",
      status: "succeeded",
      events: [contextCaptured, ...usageRead(USAGE, 3), reportCiting(ARTIFACT(USAGE))],
      statementLanguage: "kubectl",
    } as const;
    expect(verifyRunGoal(ledger, BUNDLED_CLIENT_PACKS)).toEqual({
      outcome: "answered",
      verifier: "agent-query-optimization-kubectl.1",
      unmet: [],
    });
    expect(
      verifyRunGoal({ ...ledger, verifier: "agent-query-optimization-kubectl.1" }, BUNDLED_CLIENT_PACKS).verifier,
    ).toBe("agent-query-optimization-kubectl.1");
  });
});

describe("agent-database-assessment-kubectl.1", () => {
  const verify = (events: AgentRunEvent[]) =>
    verifyRunGoal(
      {
        mode: "agent",
        workflowType: "database-assessment",
        status: "succeeded",
        events,
        statementLanguage: "kubectl",
        verifier: "agent-database-assessment-kubectl.1",
      },
      BUNDLED_CLIENT_PACKS,
    );

  const PROFILE = "4f2c9a10-0000-4000-8000-0000000000b1";
  const READ = "4f2c9a10-0000-4000-8000-0000000000b2";

  /** A workload profile this run took, with the settled step a profile writes beside it. */
  function profiled(correlationId: string, rowCount: number): AgentRunEvent[] {
    const reference: AgentArtifactReference = {
      correlationId,
      runId: "arun_1",
      operationId: "cluster.workloads.read",
      summary: { rowCount, columnNames: ["kind", "name"], elapsedMs: 4 },
    };
    return [
      { kind: "tool-completed", atMs: 20, stepId: `step_${correlationId}`, artifact: reference },
      { kind: "workloads-profiled", atMs: 21, artifact: reference, namespace: "shop" },
    ];
  }

  test("a report citing a workload profile answers", () => {
    const verdict = verify([contextCaptured, ...profiled(PROFILE, 4), reportCiting(ARTIFACT(PROFILE))]);
    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-database-assessment-kubectl.1", unmet: [] });
  });

  test("an EMPTY profile cited answers: an empty namespace is an answer", () => {
    const verdict = verify([contextCaptured, ...profiled(PROFILE, 0), reportCiting(ARTIFACT(PROFILE))]);
    expect(verdict).toEqual({ outcome: "answered", verifier: "agent-database-assessment-kubectl.1", unmet: [] });
  });

  test("a report from reads alone, with no profile, is no-workload-profile", () => {
    const verdict = verify([contextCaptured, completed(READ, 4), reportCiting(ARTIFACT(READ))]);
    expect(verdict).toEqual({
      outcome: "unanswered",
      verifier: "agent-database-assessment-kubectl.1",
      unmet: ["no-workload-profile"],
    });
  });

  test("no report is no-report, as every rule says first", () => {
    expect(verify([contextCaptured, ...profiled(PROFILE, 4)]).unmet).toEqual(["no-report"]);
  });

  test("a kubectl assessment reopened from its ledger is judged by the kubectl rule, persisted or not", () => {
    const ledger = {
      mode: "agent",
      workflowType: "database-assessment",
      status: "succeeded",
      events: [contextCaptured, completed(READ, 4), reportCiting(ARTIFACT(READ))],
      statementLanguage: "kubectl",
    } as const;
    expect(verifyRunGoal(ledger, BUNDLED_CLIENT_PACKS)).toEqual({
      outcome: "unanswered",
      verifier: "agent-database-assessment-kubectl.1",
      unmet: ["no-workload-profile"],
    });
  });
});

describe("the verifier registry", () => {
  test("names one rule per workflow type, so a new workflow cannot inherit another one's bar", () => {
    expect(Object.keys(AGENT_WORKFLOW_GOALS).sort()).toEqual([
      "data-analysis",
      "database-assessment",
      "investigation",
      "operations",
      "query-optimization",
    ]);
  });

  test("every workflow identifies the rule that judged it, so a reader knows what the verdict measured", () => {
    for (const [workflowType, goal] of Object.entries(AGENT_WORKFLOW_GOALS)) {
      expect(
        verifyRunGoal(run("agent", "succeeded", [], workflowType as AgentRunWorkflowType), BUNDLED_CLIENT_PACKS)
          .verifier,
      ).toBe(goal.verifier);
    }
  });

  test("the id and the rule are ONE entry, so a verdict cannot name a bar that was not applied", () => {
    // Found by review on #343: as two separate records, changing an id without
    // changing its rule typechecked. A versioned id whose meaning can drift silently
    // is worse than no id at all.
    for (const goal of Object.values(AGENT_WORKFLOW_GOALS)) {
      expect(typeof goal.verifier).toBe("string");
      expect(typeof goal.verify).toBe("function");
    }
  });

  test("a persisted verifier id is the rule applied, and an unknown one is an error", () => {
    const run = { mode: "agent", workflowType: "investigation", status: "succeeded", events: [] } as const;
    expect(verifyRunGoal({ ...run, verifier: "agent-investigation.1" }, BUNDLED_CLIENT_PACKS).verifier).toBe(
      "agent-investigation.1",
    );
    expect(() => verifyRunGoal({ ...run, verifier: "agent-query-optimization.1" }, BUNDLED_CLIENT_PACKS)).toThrow(
      "no rule for verifier agent-query-optimization.1",
    );
  });

  test("a verifier id naming a built-in object property is an error, not an inherited rule", () => {
    const run = { mode: "agent", workflowType: "investigation", status: "succeeded", events: [] } as const;
    for (const id of ["toString", "constructor", "__proto__"]) {
      let caught: unknown;
      try {
        verifyRunGoal({ ...run, verifier: id as AgentGoalVerifierId }, BUNDLED_CLIENT_PACKS);
      } catch (error) {
        caught = error;
      }
      expect(caught, id).toBeInstanceOf(Error);
      expect((caught as Error).name, id).toBe("AgentGoalVerifierError");
      expect((caught as Error).message, id).toBe(`no rule for verifier ${id}`);
    }
  });

  test("a run with no persisted verifier is judged by its language's variant, and an absent language reads as sql", () => {
    const run = { mode: "agent", workflowType: "operations", status: "succeeded", events: [] } as const;
    expect(verifyRunGoal({ ...run, statementLanguage: "kubectl" }, BUNDLED_CLIENT_PACKS).verifier).toBe(
      "agent-operations.2",
    );
    expect(verifyRunGoal(run, BUNDLED_CLIENT_PACKS).verifier).toBe("agent-operations.2");
  });

  test("planning is judged by its own rule whatever the run is FOR", () => {
    // Mode decides before the workflow does, for the same reason it does in
    // `selectAgentTools`: a toolless run can never be held to a bar that requires
    // evidence, so a workflow type must not be a way to impose one on it.
    // Each workflow is given the ending ITS deliverable asks for — a statement
    // everywhere but `operations`, whose plan deliverable is prose by decision — so
    // this asserts which RULE judged the run rather than re-asserting the bar.
    for (const workflowType of Object.keys(AGENT_WORKFLOW_GOALS) as AgentRunWorkflowType[]) {
      const events =
        workflowType === "operations" ? [lecture] : ([closingWithStatement, statementDrafted] as AgentRunEvent[]);
      const verdict = verifyRunGoal(run("planning", "succeeded", events, workflowType), BUNDLED_CLIENT_PACKS);
      expect(verdict, workflowType).toEqual({ outcome: "answered", verifier: AGENT_PLANNING_VERIFIER, unmet: [] });
    }
  });

  test("the baseline is the same for all three today, and every workflow must still meet it", () => {
    // Composing claims that rest on something the run read is what EVERY workflow
    // has to do; the templates add to it rather than replacing it (#330 T3).
    for (const workflowType of Object.keys(AGENT_WORKFLOW_GOALS) as AgentRunWorkflowType[]) {
      expect(
        verifyRunGoal(run("agent", "succeeded", [contextCaptured, closing], workflowType), BUNDLED_CLIENT_PACKS).unmet,
      ).toEqual(["no-report"]);
    }
  });
});

describe("agent-query-optimization-mongo.1", () => {
  const verify = (events: AgentRunEvent[], status: "succeeded" | "cancelled" = "succeeded") =>
    verifyRunGoal(
      {
        mode: "agent",
        workflowType: "query-optimization",
        status,
        events,
        statementLanguage: "mongo",
        verifier: "agent-query-optimization-mongo.1",
      },
      BUNDLED_CLIENT_PACKS,
    );

  const PLAN = "4f2c9a10-0000-4000-8000-0000000000b1";
  const READ = "4f2c9a10-0000-4000-8000-0000000000b2";

  /** A plan this run read: an artifact under MongoDB's estimating operation, with no row count to measure. */
  const planRead: AgentRunEvent = {
    kind: "tool-completed",
    atMs: 20,
    stepId: "step_plan",
    artifact: {
      correlationId: PLAN,
      runId: "arun_1",
      operationId: "mongo.plan.estimate",
      summary: { rowCount: 0, columnNames: ["plan"], elapsedMs: 3 },
    },
  };

  const documentIndex = (correlationId: string): AgentRunEvent => ({
    kind: "recommendation",
    atMs: 25,
    change: "document-index",
    collection: "orders",
    keys: { customerId: 1 },
    evidence: [{ source: "artifact", correlationId }],
  });

  test("is the verifier the MongoDB optimization variant is opened under", () => {
    const verdict = verifyRunGoal(
      {
        mode: "agent",
        workflowType: "query-optimization",
        status: "succeeded",
        events: [contextCaptured, planRead, reportCiting(ARTIFACT(PLAN))],
        statementLanguage: "mongo",
      },
      BUNDLED_CLIENT_PACKS,
    );
    expect(verdict.verifier).toBe("agent-query-optimization-mongo.1");
  });

  test("an index recommendation citing a plan of this run answers", () => {
    expect(verify([contextCaptured, planRead, documentIndex(PLAN), reportCiting(ARTIFACT(PLAN))])).toEqual({
      outcome: "answered",
      verifier: "agent-query-optimization-mongo.1",
      unmet: [],
    });
  });

  test("an index recommendation citing no plan is no-plan-evidence, whatever the report cites", () => {
    expect(
      verify([contextCaptured, planRead, completed(READ, 3), documentIndex(READ), reportCiting(ARTIFACT(PLAN))]).unmet,
    ).toEqual(["no-plan-evidence"]);
  });

  test("a report citing a plan and recommending nothing answers: a plan that already uses an index needs no change", () => {
    // The plan's zero rows measure nothing, so citing it alone is not empty evidence.
    expect(verify([contextCaptured, planRead, reportCiting(ARTIFACT(PLAN))]).outcome).toBe("answered");
  });

  test("a report citing no plan, with no index recommended, is no-plan-cited", () => {
    expect(verify([contextCaptured, planRead, completed(READ, 3), reportCiting(ARTIFACT(READ))]).unmet).toEqual([
      "no-plan-cited",
    ]);
    expect(verify([contextCaptured, completed(READ, 3), reportCiting(SNAPSHOT)]).unmet).toEqual(["no-plan-cited"]);
  });

  test("the investigation baseline comes first", () => {
    expect(verify([contextCaptured, planRead]).unmet).toEqual(["no-report"]);
    expect(verify([contextCaptured, planRead], "cancelled").unmet).toEqual(["cancelled"]);
    expect(verify([contextCaptured, completed(READ, 0), reportCiting(ARTIFACT(READ))]).unmet).toEqual([
      "empty-evidence",
    ]);
  });
});

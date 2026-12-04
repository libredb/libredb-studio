import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { type AgentGoalVerifierId, hasGoalRule, verifyRunGoal } from "@/lib/agent/goal-verifier";
import { declaredAgentLanguages } from "@/lib/agent/languages/declared-client";
import { composeDeclaredReadings } from "@/lib/agent/languages/declared-readings";
import { composeDeclaredGoalRules } from "@/lib/agent/languages/declared-verifiers";
import { servedClientPacks } from "@/lib/agent/languages/server";
import type {
  AgentArtifactReference,
  AgentDeclaredEvidenceKind,
  AgentRunEvent,
  AgentRunStatus,
  AgentRunWorkflowType,
} from "@/lib/agent/types";
import { AgentLanguageCompositionOrderError } from "@/lib/db/operations/served-language-data";
import { beginServerCatalogBoot, forgetServerCatalog } from "@/lib/db/server-catalog";
import { acmereadCardData, acmereadGauge, acmereadReading } from "../../../helpers/declared-agent-language";
import { mcpPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { withCatalog, withEngineRecord } from "../../../helpers/package-catalog";

/**
 * The goal rule a provider package's curated reading states (`goal` of the reading), composed by Studio from the
 * installed catalog (src/lib/agent/languages/declared-verifiers.ts) and resolved by `hasGoalRule` and `verifyRunGoal`
 * after the core's and the module languages' rules: the held bar (the investigation baseline with the reading's
 * artifacts counted though empty, then a reading held) and the cited bar (the same, then a report claim citing a
 * reading), each read off the run's `declared-evidence` events alone, and judged case by case as kubectl's two rules
 * judge, the cited rule's recommendation card half excepted.
 *
 * The planted language `acmeread` (tests/helpers/declared-agent-language.ts) states two readings on a package engine:
 * `sample`, under the held bar in the database assessment workflow, and `gauge`, under the cited bar in the query
 * optimization workflow, with the recommendation card the gauge's workflow is offered.
 */

const LANGUAGE = "acmeread";
const ENGINE = "acmeverdicts";
const HELD = `agent-database-assessment-${LANGUAGE}.1` as AgentGoalVerifierId;
const CITED = `agent-query-optimization-${LANGUAGE}.1` as AgentGoalVerifierId;
const SAMPLED = "widgets-sampled" as AgentDeclaredEvidenceKind;
const OFFLINE = "sampler-offline" as AgentDeclaredEvidenceKind;
const GAUGED = "widgets-gauged" as AgentDeclaredEvidenceKind;

/**
 * `acmeread`'s data with both readings, `sample` and `gauge`, and the card; the gauge may be refused as offline, which
 * writes an event, so both bars have the arm kubectl's cited rule has.
 */
function bothReadings(): NonNullable<StatementLanguageData> {
  const data = acmereadCardData(LANGUAGE, "run_acmeverdicts_read");
  const agent = data.agent as NonNullable<typeof data.agent>;
  const gauge = acmereadGauge(LANGUAGE);
  const offline = {
    code: "GAUGE_OFFLINE",
    text: "This server runs no gauge, so nothing could be gauged.",
    headline: "This server runs no gauge",
    event: {
      kind: "gauge-offline",
      timeline: { headline: "No gauge", detail: ["No gauge answers in ", { fill: "space" }, "."] },
      priorProgress: ["No gauge answers in space ", { fill: "space" }, "."],
    },
  };
  const unavailable = { id: "no-widget-gauger", sentence: "This server runs no gauge." };
  const refused = {
    ...gauge,
    refusals: [offline],
    goal: { ...gauge.goal, shortfalls: { ...gauge.goal.shortfalls, unavailable } },
  };
  return { ...data, agent: { ...agent, readings: [acmereadReading(LANGUAGE), refused] } };
}

const CATALOG = mcpPackageLanguageCatalog({ id: ENGINE, data: bothReadings() });

function artifact(operationId: string, rowCount: number): AgentArtifactReference {
  return {
    correlationId: `corr-${randomUUID()}`,
    runId: "run-verdicts",
    operationId,
    summary: { rowCount, columnNames: ["c"], elapsedMs: 1 },
  };
}

/** A settled step and the declared evidence a reading of it wrote, where `event` names one. */
function reading(
  event: AgentDeclaredEvidenceKind | null,
  rows: number,
): {
  readonly reference: AgentArtifactReference;
  readonly events: readonly AgentRunEvent[];
} {
  const reference = artifact(`${LANGUAGE}.sample.read`, rows);
  const completed: AgentRunEvent = { kind: "tool-completed", atMs: 1, stepId: randomUUID(), artifact: reference };
  return {
    reference,
    events:
      event === null
        ? [completed]
        : [completed, { kind: "declared-evidence", atMs: 2, event, artifact: reference, values: { space: "w1" } }],
  };
}

/** A statement read of `rows` rows. */
function statementRead(rows: number): { readonly reference: AgentArtifactReference; readonly event: AgentRunEvent } {
  const reference = artifact(`${LANGUAGE}.query.read`, rows);
  return { reference, event: { kind: "tool-completed", atMs: 1, stepId: randomUUID(), artifact: reference } };
}

const report = (...cited: AgentArtifactReference[]): AgentRunEvent => ({
  kind: "report-composed",
  atMs: 9,
  claims: [
    {
      claim: "The widgets are healthy.",
      evidence: cited.map((reference) => ({ source: "artifact" as const, correlationId: reference.correlationId })) as [
        { source: "artifact"; correlationId: string },
      ],
    },
  ],
});

function unmet(
  verifier: AgentGoalVerifierId,
  workflowType: AgentRunWorkflowType,
  events: readonly AgentRunEvent[],
  statementLanguage = LANGUAGE,
  status: AgentRunStatus = "succeeded",
) {
  const verdict = verifyRunGoal(
    { mode: "agent", workflowType, status, events, statementLanguage: statementLanguage as never, verifier },
    servedClientPacks(),
  );
  return verdict.unmet as readonly string[];
}

const held = (events: readonly AgentRunEvent[]) => unmet(HELD, "database-assessment", events);
const cited = (events: readonly AgentRunEvent[]) => unmet(CITED, "query-optimization", events);

describe("the goal rule a provider package's curated reading states", () => {
  test("the held bar answers a run that holds the reading, its artifacts counted though empty", async () => {
    await withCatalog(CATALOG, () => {
      expect(hasGoalRule(HELD)).toBe(true);
      expect(held([])).toEqual(["no-report"]);
      expect(unmet(HELD, "database-assessment", [], LANGUAGE, "cancelled")).toEqual(["cancelled"]);
      // An empty reading is an answer: cited alone, it is not the baseline's empty evidence.
      const empty = reading(SAMPLED, 0);
      expect(held([...empty.events, report(empty.reference)])).toEqual([]);
      // An empty statement read cited alone still is.
      const nothing = statementRead(0);
      expect(held([...reading(SAMPLED, 4).events, nothing.event, report(nothing.reference)])).toEqual([
        "empty-evidence",
      ]);
      // A reading held, and a report resting on a statement read.
      const read = statementRead(3);
      expect(held([...reading(SAMPLED, 4).events, read.event, report(read.reference)])).toEqual([]);
    });
  });

  test("the held bar names the none shortfall, or the unavailable one where a refusal's event is recorded", async () => {
    await withCatalog(CATALOG, () => {
      const read = statementRead(3);
      expect(held([read.event, report(read.reference)])).toEqual(["no-widget-sample"]);
      const offline: AgentRunEvent = { kind: "declared-evidence", atMs: 3, event: OFFLINE, values: { space: "w1" } };
      expect(held([offline, read.event, report(read.reference)])).toEqual(["no-widget-sampler"]);
      // A settled step under the reading's operation that wrote no declared evidence is no reading.
      const bare = reading(null, 5);
      expect(held([...bare.events, report(bare.reference)])).toEqual(["no-widget-sample"]);
      // Another reading's evidence is not this one's.
      const gauge = reading(GAUGED, 5);
      expect(held([...gauge.events, report(gauge.reference)])).toEqual(["no-widget-sample"]);
    });
  });

  test("the cited bar answers only a report claim citing a reading of the run", async () => {
    await withCatalog(CATALOG, () => {
      expect(hasGoalRule(CITED)).toBe(true);
      const gauge = reading(GAUGED, 2);
      expect(cited([...gauge.events, report(gauge.reference)])).toEqual([]);
      const read = statementRead(3);
      expect(cited([...gauge.events, read.event, report(read.reference)])).toEqual(["no-gauge-cited"]);
      expect(cited([read.event, report(read.reference)])).toEqual(["no-widget-gauge"]);
      expect(cited([])).toEqual(["no-report"]);
      // An empty gauge is an answer too, and citing it answers.
      const empty = reading(GAUGED, 0);
      expect(cited([...empty.events, report(empty.reference)])).toEqual([]);
    });
  });

  test("each declared rule gives kubectl's verdict case by case under a neutral language, the card half excepted", async () => {
    /*
      Each case is written once as a run of kubectl's readings and once as the same run of the planted readings: a
      workload profile is a sample (the held bar), a usage reading a gauge (the cited bar), and a run with no
      metrics-server is a sampler that is offline. kubectl's shortfalls map onto the planted ones by meaning.
    */
    type Step = "reading" | "empty-reading" | "unavailable" | "statement" | "cite-reading" | "cite-statement";
    const cases: readonly (readonly [string, readonly Step[]])[] = [
      ["nothing", []],
      ["a reading and no report", ["reading"]],
      ["an empty reading cited", ["empty-reading", "cite-reading"]],
      ["a reading cited", ["reading", "cite-reading"]],
      ["a reading held and a statement cited", ["reading", "statement", "cite-statement"]],
      ["a statement cited and no reading", ["statement", "cite-statement"]],
      ["the engine could not answer, and a statement cited", ["unavailable", "statement", "cite-statement"]],
    ];
    const kubectl = {
      held: { evidence: "workloads-profiled", unavailable: null, verifier: "agent-database-assessment-kubectl.1" },
      cited: {
        evidence: "usage-read",
        unavailable: "usage-unavailable",
        verifier: "agent-query-optimization-kubectl.1",
      },
    } as const;
    const declared = {
      held: { evidence: SAMPLED, unavailable: OFFLINE, verifier: HELD },
      cited: { evidence: GAUGED, unavailable: "gauge-offline", verifier: CITED },
    } as const;
    const MEANING: Readonly<Record<string, string>> = {
      "no-workload-profile": "none",
      "no-usage-reading": "none",
      "no-usage-evidence": "uncited",
      "no-usage-metrics": "unavailable",
      "no-widget-sample": "none",
      "no-widget-gauge": "none",
      "no-gauge-cited": "uncited",
      "no-widget-sampler": "unavailable",
      "no-widget-gauger": "unavailable",
    };
    const run = (bar: "held" | "cited", side: "kubectl" | "declared", steps: readonly Step[]) => {
      const spec = side === "kubectl" ? kubectl[bar] : declared[bar];
      const events: AgentRunEvent[] = [];
      const readings: AgentArtifactReference[] = [];
      const statements: AgentArtifactReference[] = [];
      for (const step of steps) {
        if (step === "reading" || step === "empty-reading") {
          const reference = artifact("reading", step === "reading" ? 4 : 0);
          readings.push(reference);
          events.push({ kind: "tool-completed", atMs: 1, stepId: randomUUID(), artifact: reference });
          events.push(
            side === "kubectl"
              ? ({ kind: spec.evidence, atMs: 2, artifact: reference, namespace: "shop" } as AgentRunEvent)
              : {
                  kind: "declared-evidence",
                  atMs: 2,
                  event: spec.evidence as AgentDeclaredEvidenceKind,
                  artifact: reference,
                  values: { space: "shop" },
                },
          );
        } else if (step === "unavailable") {
          // Only a rule whose reading can be refused by the engine has this case on both sides.
          if (spec.unavailable === null) continue;
          events.push(
            side === "kubectl"
              ? ({ kind: spec.unavailable, atMs: 3, namespace: "shop" } as AgentRunEvent)
              : {
                  kind: "declared-evidence",
                  atMs: 3,
                  event: spec.unavailable as AgentDeclaredEvidenceKind,
                  values: { space: "shop" },
                },
          );
        } else if (step === "statement") {
          const read = statementRead(3);
          statements.push(read.reference);
          events.push(read.event);
        } else {
          events.push(report(...(step === "cite-reading" ? readings : statements)));
        }
      }
      const workflow = bar === "held" ? "database-assessment" : "query-optimization";
      const found = unmet(
        spec.verifier as AgentGoalVerifierId,
        workflow,
        events,
        side === "kubectl" ? "kubectl" : LANGUAGE,
      );
      return found?.map((shortfall) => MEANING[shortfall] ?? shortfall);
    };
    await withCatalog(CATALOG, () => {
      for (const bar of ["held", "cited"] as const) {
        for (const [name, steps] of cases) {
          // The unavailable case is the same run on both sides only where both rules have that arm.
          if (
            steps.includes("unavailable") &&
            (kubectl[bar].unavailable === null) !== (declared[bar].unavailable === null)
          )
            continue;
          expect(run(bar, "declared", steps), `${bar}: ${name}`).toEqual(run(bar, "kubectl", steps));
        }
      }
    });
  });

  test("a core verifier resolves without reading the installed catalog", () => {
    beginServerCatalogBoot();
    try {
      // While boot is composing the catalog, a read of it is a named composition-order error: the core's and the
      // module languages' rules are read first, so their ids never reach it.
      expect(hasGoalRule("agent-investigation.1")).toBe(true);
      expect(hasGoalRule("agent-database-assessment-kubectl.1")).toBe(true);
      expect(() => hasGoalRule(HELD)).toThrow(AgentLanguageCompositionOrderError);
    } finally {
      forgetServerCatalog();
    }
  });

  test("a declared verifier equal to a core or module rule's id is refused by name", () => {
    for (const verifier of ["agent-investigation.1", "agent-database-assessment-kubectl.1"]) {
      const data = bothReadings();
      const agent = data.agent as NonNullable<typeof data.agent>;
      const [sample] = agent.readings as NonNullable<typeof agent.readings>;
      const crafted = { ...sample, goal: { ...sample.goal, verifier } } as typeof sample;
      const languages = declaredAgentLanguages([{ ...data, agent: { ...agent, readings: [crafted] } }], []);
      const readings = composeDeclaredReadings(languages, () => true);
      expect(() => composeDeclaredGoalRules(readings, hasGoalRule)).toThrow(
        `The curated reading "sample" of the statement language "${LANGUAGE}" names the goal rule "${verifier}", which is a rule of LibreDB Studio's own: a declared rule never takes the place of one.`,
      );
    }
  });

  test("a reading stated by a language no provider package serves is refused by name", async () => {
    const unpackaged = withEngineRecord(CATALOG, ENGINE, (engine) => ({
      ...engine,
      source: { ...engine.source, package: null },
    }));
    await withCatalog(unpackaged, () => {
      expect(() => hasGoalRule(HELD)).toThrow(
        `The statement language "${LANGUAGE}" states curated readings, and no provider package serves its engine: a curated reading is read through its package's call.`,
      );
    });
  });
});

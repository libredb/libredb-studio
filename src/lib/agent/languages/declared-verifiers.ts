/**
 * The goal rules provider packages' curated readings state (`goal` of a reading), composed by Studio from the installed
 * catalog's readings (`servedDeclaredReadings` in `./declared-readings.ts`), one per reading, keyed by its verifier.
 * `hasGoalRule` and `goalOf` in `goal-verifier.ts` read them after the core's and the module languages' rules
 * (`servedDeclaredGoalRule`, through the shared entry `./verifiers.ts`), so a core or module id never reads the
 * catalog.
 *
 * A package states a bar, never code: Studio's two bars are written here, each read off the run's `declared-evidence`
 * events of the reading alone (a settled step under the reading's operation that wrote no such event is no reading):
 *  - `held`: the investigation baseline (`verifyInvestigationGoal`) with the reading's artifacts counted though empty,
 *    since an empty reading is an answer; then at least one reading held, else the `unavailable` shortfall where the
 *    reading states one and an event of one of its refusals is recorded, and the `none` shortfall otherwise;
 *  - `cited`: the same, then, where the run recorded a recommendation of the card the language states for the reading
 *    (its `cardChange`), one of them citing a reading of the run, and otherwise at least one report claim citing one,
 *    else the `uncited` shortfall: a recorded card is the run's answer, and a run that finds nothing to change may
 *    still answer by its report.
 * Both are the first command-line language's rules restated over a reading's declared spellings.
 *
 * Server only: it reads the installed server catalog through `./declared-readings.ts`, and loads no server facet.
 */
import { composedClaims, verifyInvestigationGoal } from "../goal-claims";
import type { AgentGoalShortfall, VerifiableAgentRun } from "../goal-verifier";
import type { AgentEvidenceReference, AgentRunEvent } from "../types";
import { type DeclaredReading, servedDeclaredReadings } from "./declared-readings";
import type { AgentGoalRule } from "./pack";

/** The artifacts of the readings of `declared` the run holds, by the id a citation names. */
function readingArtifacts(declared: DeclaredReading, events: readonly AgentRunEvent[]): ReadonlySet<string> {
  return new Set(
    events.flatMap((event) =>
      event.kind === "declared-evidence" && event.event === declared.evidence && event.artifact !== undefined
        ? [event.artifact.correlationId]
        : [],
    ),
  );
}

/** The rule `declared` states: its bar over its own readings and its own shortfalls. */
function declaredGoalRule(declared: DeclaredReading): AgentGoalRule {
  const { reading, shortfalls, refusalEvents } = declared;
  return (run: VerifiableAgentRun): readonly AgentGoalShortfall[] => {
    const readings = readingArtifacts(declared, run.events);
    const baseline = verifyInvestigationGoal(run, readings);
    if (baseline.length > 0) return baseline;
    if (readings.size === 0) {
      const refused = run.events.some(
        (event) => event.kind === "declared-evidence" && event.artifact === undefined && refusalEvents.has(event.event),
      );
      return [refused && shortfalls.unavailable !== undefined ? shortfalls.unavailable : shortfalls.none];
    }
    if (reading.goal.bar === "held") return [];
    const cites = (evidence: readonly AgentEvidenceReference[]) =>
      evidence.some((reference) => reference.source === "artifact" && readings.has(reference.correlationId));
    const cards =
      declared.cardChange === undefined
        ? []
        : run.events.flatMap((event) =>
            event.kind === "recommendation" && event.change === declared.cardChange ? [event] : [],
          );
    const cited =
      cards.length > 0
        ? cards.some((event) => cites(event.evidence))
        : composedClaims(run.events).some((claim) => cites(claim.evidence));
    if (cited) return [];
    if (shortfalls.uncited === undefined) {
      throw new Error(
        `The curated reading ${JSON.stringify(reading.id)} of the statement language ${JSON.stringify(declared.language)} states the cited bar and no uncited shortfall, which its validated data always states.`,
      );
    }
    return [shortfalls.uncited];
  };
}

/**
 * The rules `readings` state, by verifier.
 *
 * @throws {Error} Naming the reading and its language, where its verifier is one `isStudioRule` answers is a rule of
 *   Studio's own: a declared rule never takes the place of one, so this is a host defect, never a precedence.
 */
export function composeDeclaredGoalRules(
  readings: readonly DeclaredReading[],
  isStudioRule: (verifier: string) => boolean,
): ReadonlyMap<string, AgentGoalRule> {
  const rules = new Map<string, AgentGoalRule>();
  for (const declared of readings) {
    if (isStudioRule(declared.verifier)) {
      throw new Error(
        `The curated reading ${JSON.stringify(declared.reading.id)} of the statement language ${JSON.stringify(declared.language)} names the goal rule ${JSON.stringify(declared.verifier)}, which is a rule of LibreDB Studio's own: a declared rule never takes the place of one.`,
      );
    }
    rules.set(declared.verifier, declaredGoalRule(declared));
  }
  return rules;
}

/** Each composition of the served rules, by the served readings it was composed from. */
const SERVED = new WeakMap<readonly DeclaredReading[], ReadonlyMap<string, AgentGoalRule>>();

/**
 * The rule a curated reading of the installed catalog states under `verifier`, or undefined, the rules composed once
 * per installed catalog. `isStudioRule` answers Studio's own ids, which `goal-verifier.ts` reads first, and is one
 * function for the life of the process.
 *
 * @throws {Error} The errors of `servedDeclaredReadings` and of `composeDeclaredGoalRules`.
 */
export function servedDeclaredGoalRule(
  verifier: string,
  isStudioRule: (verifier: string) => boolean,
): AgentGoalRule | undefined {
  const readings = servedDeclaredReadings();
  let rules = SERVED.get(readings);
  if (rules === undefined) {
    rules = composeDeclaredGoalRules(readings, isStudioRule);
    SERVED.set(readings, rules);
  }
  return rules.get(verifier);
}

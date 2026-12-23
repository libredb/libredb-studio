/**
 * Whether a run met the goal its mode was opened for (#330 T1, epic #325).
 *
 * This module exists because of a measurement, not a design preference. On
 * 2026-08-12 nine consecutive runs against a real model produced zero reports
 * (#341), and every gate this repository owns was green while they did: the unit
 * suites passed, line coverage was 100%, and the rail rendered a timeline for each
 * one. Nothing was broken. The code ran correctly, and no requirement said a run
 * has to ANSWER, so nothing looked.
 *
 * `stopReason` (#338) closed half of the gap: it tells a reader whether the loop
 * ended because the model composed a report or because it stopped talking. The
 * half it cannot reach is a run that DID compose a report and still answered
 * nothing — a report resting entirely on empty result sets carries a valid
 * `report-composed` entry, verified citations and `stopReason: report-composed`,
 * and is indistinguishable from a good run in every field this ledger has.
 *
 * Three properties are deliberate:
 *
 *  - **It is a pure fold over the ledger.** No clock, no model, no database. The
 *    same events verify to the same verdict in a test, in an eval and on a server,
 *    which is what lets an eval assert against a ledger rather than against prose.
 *  - **The rule is chosen by the run's own mode**, from a total record, so a new
 *    mode cannot silently inherit another mode's bar. Planning is toolless by
 *    contract and can never cite evidence; judging it by the investigation rule
 *    would fail every planning run that did exactly what the mode is for. M3's
 *    workflow types extend this registry rather than widening one predicate.
 *  - **Nothing here is persisted, and that is a decision rather than an omission.**
 *    Writing a verdict into the ledger meant spending the terminal-status vocabulary,
 *    which was the owner's call rather than the implementer's. It was ratified on
 *    2026-08-13 (#347) in the shape this module was built for: a field beside the
 *    status, not a fourth status word. So the verdict is computed and reported here
 *    and RECORDED at one call site - `finalize` in `src/lib/agent/run-service.ts`,
 *    which writes `goalVerdict` onto the `run-finished` event, and only for a run that
 *    left `queued`: a run that never entered the loop is not judged.
 *
 * The honest limit: `empty-evidence` is mechanical, and it has to be. Whether a
 * model "stated uncertainty" about an empty result is a judgement about prose, and
 * a verifier that read the model's own words to decide whether the model answered
 * would be grading the answer with the answer. What is checked instead is what the
 * claims RESTED on, which is a fact about the run.
 */

import type { AgentReadingWorkflow } from "@libredb/provider-sdk/manifest";
import { planDeliverableOf } from "./agent-manifest";
import { type AgentClientPacks, MODULE_CLIENT_PACKS } from "./languages/client";
import { mergeDisjoint } from "./disjoint-merge";
import { composedClaims, planArtifacts, recommendsIndex, verifyInvestigationGoal } from "./goal-claims";
import { goalRuleOf } from "./goal-rule-of-run";
import type { AgentFamilyVerifierIds, AgentGoalRule, AgentPackShortfall } from "./languages/pack";
import { LANGUAGE_GOAL_RULES, servedDeclaredGoalRule } from "./languages/verifiers";
import { isPlanRefusal } from "./plan-draft";
import type { AgentRunMode, AgentRunRecord } from "./types";

declare const declaredVerifier: unique symbol;

/**
 * The id of a goal rule a provider package's curated reading states (`goal.verifier` of the reading),
 * `agent-<workflow>-<language>.<version>`, branded so a bare string is not one. Only `composeDeclaredReadings` in
 * `languages/declared-readings.ts` brands one, from the installed catalog; `hasGoalRule` and `goalOf` resolve it after
 * the core's and the module languages' ids.
 */
export type AgentDeclaredVerifierId = string & { readonly [declaredVerifier]: true };

declare const declaredShortfall: unique symbol;

/**
 * A shortfall a provider package's curated reading states for its goal rule (`goal.shortfalls` of the reading), stored
 * in a run's verdict by its id, branded so a bare string is not one: read back by the run's language, and said in
 * Studio's own sentence where no words for it are at hand.
 */
export type AgentDeclaredShortfall = string & { readonly [declaredShortfall]: true };

/**
 * Which rule judged a run. Versioned in the value, like the execution policy: a
 * verdict read months later has to say which bar it was measured against, and a
 * rule that changes its mind is a new id rather than the same one meaning
 * something else.
 */
export type AgentGoalVerifierId =
  | "agent-planning.1"
  /** #3890: a question that may only suggest is answered when its run ended in words, with a statement or without. */
  | "agent-planning.2"
  | "agent-investigation.1"
  /**
   * #3889: the run ended with text of its own, and the server attached what it read. How many reads there were is a fact
   * beside the verdict and no condition of it, because "What is in this database?" is answered from the schema.
   * `.1` keeps its rule and its filed report, for the runs opened under it and for the languages that still name it.
   */
  | "agent-investigation.2"
  /**
   * Retired by #356 and kept in the union anyway: verdicts recorded under it are on
   * ledgers that outlive the rule, and this is the type a reader of one holds. What
   * a versioned id must never do is mean something else later, so `.1` still means
   * what it meant — a run judged to need a before/after comparison whatever it
   * recommended. Listed in `RETIRED_GOAL_VERIFIERS`.
   */
  | "agent-query-optimization.1"
  /**
   * Released, and kept for the reason `.1` is kept: it shipped on `main`, real runs
   * were measured against it, and a reader of one of those ledgers holds this type.
   * `.2` still means what it meant — the two-arm rule, with a plan judged by the
   * baseline's emptiness census like any other artifact. Listed in `RETIRED_GOAL_VERIFIERS`.
   */
  | "agent-query-optimization.2"
  /**
   * B45: the same two arms, with a plan exempt from the emptiness census.
   *
   * A new id rather than a tightening under `.2`, by the test this file states for
   * `agent-data-analysis.1`: `.2` is on `main`, so somewhere there is a verdict recorded
   * under it, and the rule it names has changed its mind — a run scored `unanswered` by
   * `.2` can be `answered` by this one. Two runs' verdicts sharing one id under two
   * different rules is exactly what a versioned id exists to prevent.
   */
  | "agent-query-optimization.3"
  | "agent-database-assessment.1"
  /**
   * Kept for the reason `agent-query-optimization.1` is kept: it shipped on `main` and
   * real runs were measured against it, so a reader of one of those ledgers holds this
   * type and `.1` still means what it meant — a composed report, with no arm asking
   * what the report rested on, because at the time nothing else was citable. Listed in
   * `RETIRED_GOAL_VERIFIERS`.
   */
  | "agent-operations.1"
  /** #411: the same rule plus the reading arm, once the inventory became citable. */
  | "agent-operations.2"
  /**
   * Tightened under its own id rather than bumped to `.2`, and the reasoning is the
   * reasoning that keeps `agent-query-optimization.1` above (#373 review).
   *
   * An id is versioned because a verdict outlives the rule that produced it: somewhere
   * there is a ledger recorded under `.1`, and a reader of it holds this type. That is
   * a fact about `agent-query-optimization.1` — it shipped on `main` and real runs were
   * measured against it — and it is not yet a fact about this one. `.1` has never left
   * the unmerged branch that introduces it: no release carries it, no fixture records a
   * verdict under it, and the only ledgers naming it are the ones the tests in this
   * same change construct. So there is no reader to protect, and minting `.2` would put
   * a dead id in this union to stand for a rule nothing was ever judged by — which
   * makes the union say less, not more. The moment this reaches `main`, the rule is
   * frozen and the next change to it is `.2`.
   */
  | "agent-data-analysis.1"
  /** Every module family's own verifiers, one row per family in `AgentFamilyVerifierIds`. */
  | AgentFamilyVerifierIds[keyof AgentFamilyVerifierIds]
  /** A rule a provider package's curated reading states, resolved from the installed catalog. */
  | AgentDeclaredVerifierId;

/**
 * What a run was required to produce and did not. Deliberately a closed union of
 * FACTS about the ledger, never a sentence: the rail and the eval harness render
 * their own words, and a reason a machine cannot group is a reason nothing can
 * count.
 */
export type AgentGoalShortfall =
  /** An agent run finished without composing a report with claims in it. */
  | "no-report"
  /** Every result the report cited returned zero rows, so `0 rows` IS the answer. */
  | "empty-evidence"
  /** A planning run left no prose at all — the mute run of #341 F1. */
  | "no-plan"
  /**
   * A planning run talked, and produced neither a statement nor a refusal.
   *
   * The mode's own artifact, and the reason this shortfall exists is a measurement.
   * A live run on 2026-08-15 was asked what the popular films were, against a
   * connection holding the `dvdrental` sample database, and answered with
   * a four-step generic investigation plan that would have read identically against
   * any database in the world. Every field on this ledger called it answered, because
   * the only thing planning was asked for was non-empty prose — so the mode's central
   * defect was invisible to the one component built to see runs that finish without
   * answering.
   *
   * Deliberately NOT folded into `no-plan`. A run that said nothing and a run that
   * said a great deal and delivered nothing are different facts about a drive, they
   * have different causes, and the sentence a reader is owed differs: only the second
   * one is a model that answered the wrong question well.
   *
   * The two endings that satisfy it are the two the mode is FOR — a drafted statement,
   * or an explicit `NO STATEMENT:` refusal naming what the inventory lacks — so this
   * cannot fail a run that did its job, including the one that honestly could not.
   * `operations` planning is exempt at the rule rather than here: its deliverable is
   * prose by decision, and it has no statement contract to fall short of.
   */
  | "no-statement"
  /**
   * A query-optimization run never compared two plans, and recommended no index
   * either.
   *
   * The template's own artifact. A run that recommends a rewrite without having
   * looked at what the engine does differently has recommended it on the strength
   * of its own opinion, and that is precisely what this workflow exists not to do.
   */
  | "no-plan-comparison"
  /**
   * A query-optimization run recommended an index and cited no plan it had read.
   *
   * The index arm of the same requirement (#356). What the comparison establishes
   * for a rewrite — that the recommendation rests on what the engine actually does
   * — the diagnosed plan establishes for an index, and this is a run that produced
   * neither.
   */
  | "no-plan-evidence"
  /**
   * A query-optimization run that cannot compare plans recommended no index, and its report cites no plan it read.
   *
   * A legacy document engine rule's own shortfall, which no rule of Studio's states now,
   * kept so a stored run that rule judged reads as it was judged. Kept apart from `no-plan-comparison`,
   * which names an artifact this run could never produce: what it can produce is a plan, cited either by an index
   * recommendation or by a finding that nothing needs to change.
   */
  | "no-plan-cited"
  /**
   * A database-assessment run never profiled a table.
   *
   * The template's own artifact. An assessment composed from the schema alone is a
   * description of the shape of the database, not of the state of its data — which
   * is what the workflow is for.
   */
  | "no-table-profile"
  /**
   * An operations run reported, and every claim in it rested on the schema inventory
   * rather than on anything the engine said about itself.
   *
   * The template's own artifact, and it exists because #411 made it reachable: the run
   * gained a citable inventory, so "cite a reading" stopped being enforced by
   * composition alone. A report about locks or slow queries that cites only the list of
   * table names has answered from what a database like this one usually looks like,
   * which is the one thing this workflow's rules forbid in those very words.
   *
   * Not folded into `empty-evidence`. That shortfall is about a reading that came back
   * with nothing, which here is an ANSWER; this one is about no reading at all.
   */
  | "no-reading"
  /**
   * A data-analysis run reported its findings and produced nothing to show for them.
   *
   * The template's own artifact. A report is what a run SAYS; an `answer-composed`
   * event is which result it is saying it about, and how that result should be put in
   * front of the user. A run that composed the first and not the second answered a
   * question about the data with prose alone.
   *
   * Also a run that ends in text and ended without one (#3889): it too has no answer to show.
   */
  | "no-answer"
  /**
   * A data-analysis run presented one result and reported about another.
   *
   * The link between the template's two halves. The baseline establishes that the
   * claims rest on something the run read, and `no-answer` establishes that a result
   * was nominated as the answer; neither says they are the SAME result. A run that
   * charts artifact A while every claim cites artifact B has produced unrelated prose
   * beside a picture, and every field this ledger holds would have called it answered.
   */
  | "answer-uncited"
  /** A shortfall only one language's verifiers report, which its pack declares (`AgentPackShortfall`). */
  | AgentPackShortfall
  /** A shortfall a provider package's curated reading states for its goal rule (`AgentDeclaredShortfall`). */
  | AgentDeclaredShortfall
  /**
   * The run was stopped before it could conclude. Substituted for the missing
   * output rather than reported alongside it: a user's stop is not a defect of the
   * run, and counting it as one would make every cancellation read as a model that
   * would not answer.
   */
  | "cancelled";

export interface AgentGoalVerdict {
  readonly outcome: "answered" | "unanswered";
  readonly verifier: AgentGoalVerifierId;
  /** Empty exactly when the outcome is `answered`. */
  readonly unmet: readonly AgentGoalShortfall[];
}

/** The rule for the mode that has no tools and therefore no evidence to cite. */
export const AGENT_PLANNING_VERIFIER: AgentGoalVerifierId = "agent-planning.1";

/** The rule for a question asked with the permission `suggest-only`, which a plan opened by mode and workflow is not. */
const AGENT_SUGGESTION_VERIFIER: AgentGoalVerifierId = "agent-planning.2";

/**
 * A rule and the id that names it, which are two halves of ONE decision.
 *
 * Every workflow but query optimization names `agent-investigation.1`, and that is a
 * claim rather than a placeholder: composing claims that rest on something the run
 * actually read is the BASELINE every workflow has to meet, whatever else it is
 * asked for. A template ADDS to it. Naming an id before its rule exists would make a
 * verdict say it was measured against a bar that was not yet being applied, which is
 * the one thing a versioned id must never do.
 */
export interface AgentWorkflowGoal {
  readonly verifier: AgentGoalVerifierId;
  readonly verify: (run: VerifiableAgentRun) => readonly AgentGoalShortfall[];
}

/** Everything the verdict is a function of, and nothing else. */
export type VerifiableAgentRun = Pick<
  AgentRunRecord,
  "mode" | "permission" | "workflowType" | "status" | "events" | "statementLanguage" | "verifier"
>;

/**
 * The plan bar: the run spoke, and what it said was its deliverable rather than a
 * lecture about how one would find it.
 *
 * **Two bars in one rule, because plan mode has two deliverables.** Every workflow but
 * `operations` is asked for a statement (each variant's `planDeliverable` in `agent-manifest.ts`),
 * except a variant whose own deliverable is prose, such as a message broker's investigation, and
 * `operations` is asked for prose: it composes no SQL, so holding it to a
 * statement would fail every run that did exactly what the workflow is for. (It reads a
 * schema since #411, and since the Operate-statement fix its rules welcome a fenced
 * reading where the engine expresses one as a statement — but WELCOME is not REQUIRED,
 * and that distinction is the whole of what this exemption still rests on. Which
 * engines can express one is not the load-bearing part and should not be guessed at:
 * a key-value engine's Operate plan was observed writing `INFO memory` and `CLIENT LIST` into a
 * block tagged with that engine's id, which that engine's editor runs, so "no SQL engine, therefore
 * no statement" is an inference this file should not make. What stays true whatever
 * the engine is that a run which produced no block may have answered its objective
 * perfectly, and a bar demanding one would fail it.) That exemption is read off the workflow type here rather than duplicated as a
 * second rule, so the two halves of one decision cannot drift.
 *
 * **Speaking is checked first, and its shortfall dominates**, the way the composed
 * templates put the baseline first: telling a mute run that it drafted no statement
 * would name the smaller of two problems, and `no-plan` and `no-statement` are kept
 * apart precisely so a reader can tell a run that said nothing from a run that said
 * plenty.
 *
 * **Both legitimate endings satisfy it.** A `plan-statement-drafted` entry is the
 * server's own reading of the closing prose (work item 5), and an explicit
 * `NO STATEMENT:` refusal is the honest ending when the inventory does not support the
 * question — a run on an engine this server cannot ground has no other correct output,
 * and failing it would push the model toward inventing table names to pass.
 *
 * The refusal is read with `isPlanRefusal`, the refusal half of the scan the extractor
 * `readPlanStatement` reads, rather than by searching the text for the marker, so this
 * agrees with the extractor about what a refusal IS (a marker
 * inside a fenced block is a statement's own text, not a refusal), and the verdict
 * stays a pure fold over the ledger: that reader touches no clock, model or database.
 */
function verifyPlanningGoal(run: VerifiableAgentRun, packs: AgentClientPacks): readonly AgentGoalShortfall[] {
  const closing = run.events.flatMap((event) =>
    event.kind === "closing-statement" && event.text.length > 0 ? [event.text] : [],
  );
  if (closing.length === 0) return run.status === "cancelled" ? ["cancelled"] : ["no-plan"];
  // The deliverable the plan-mode prompt asked for (`planDeliverableOf`, the same reading `systemPrompt` makes), so a
  // variant whose plan is prose is never failed for drafting no statement.
  if (planDeliverableOf(run.statementLanguage, run.workflowType, packs).kind === "prose") return [];
  if (run.events.some((event) => event.kind === "plan-statement-drafted")) return [];
  if (closing.some((text) => isPlanRefusal(text))) return [];
  return run.status === "cancelled" ? ["cancelled"] : ["no-statement"];
}

/**
 * `agent-planning.2`: the run ended by itself and said something. What it holds is not asked, because "What is in this
 * database?" is answered from the schema and needs no statement.
 */
function verifySuggestionGoal(run: VerifiableAgentRun): readonly AgentGoalShortfall[] {
  if (run.status === "cancelled") return ["cancelled"];
  const said = run.events.some((event) => event.kind === "closing-statement" && event.text.trim() !== "");
  return run.status === "succeeded" && said ? [] : ["no-plan"];
}

/**
 * The optimization bar: everything an investigation must meet, and then evidence
 * that the change it proposes rests on what the engine actually does.
 *
 * Composed rather than replaced. A run that answered nothing has not become
 * acceptable by comparing two plans, so the baseline is checked first and its
 * shortfall dominates — reporting a missing comparison about a run that never
 * composed a report at all would name the smaller of two problems.
 *
 * **Two arms, because the two changes this workflow can propose are not equally
 * checkable (#356).** A rewrite's "after" plan is readable without changing
 * anything, so a rewrite is still held to the comparison. An index's is not: the
 * second plan requires the index to EXIST, and the run is read-only by contract —
 * a live run on 2026-08-12 diagnosed the scan, recommended the right index, tried
 * `CREATE INDEX ...; SELECT ...`, was refused as it should be, and was then told by
 * this rule that it had not answered. The requirement was never wrong; it was
 * stated in terms of the one artifact only one of the two answers can produce.
 *
 * So an index answers on the plan it DIAGNOSED, cited by the recommendation itself.
 * Not merely "a plan is somewhere on the ledger": the citation is what ties this
 * recommendation to that plan, and without it the run is proposing an index beside
 * a plan rather than because of one.
 *
 * **A plan is exempt from the baseline's emptiness census, and this is the #356 lesson
 * for a third time (B45).** A plan is a DESCRIPTION of a statement, arriving in one
 * column, and the driver reports no row count for it: the artifact is complete and its
 * `rowCount: 0` measures nothing. Driven live on 2026-08-17, every Optimize run in the
 * drive ended `empty-evidence` — including one that compared real costs, recommended
 * the right index and offered it to the editor — because the plan was the only thing
 * those reports had to cite. The argument the `operations` rule makes below is this
 * argument: emptiness is a property of how the artifact is RETURNED, and holding a
 * reading to a rule that does not describe it marks a right answer wrong.
 *
 * The exemption is this rule's and stops here. `agent-investigation.1` and the two
 * verifiers composing on it are untouched — every workflow is offered `inspect_plan`,
 * so the same shape is reachable for them, and widening an id's meaning for a case
 * nobody has measured there is not this fix. It also exempts one artifact KIND and
 * nothing else: an empty bounded read cited by an optimization report still ends the
 * run `empty-evidence`, because zero rows from a read is the answer that read gave.
 */
function verifyQueryOptimizationGoal(run: VerifiableAgentRun): readonly AgentGoalShortfall[] {
  const plans = planArtifacts(run.events);
  const baseline = verifyInvestigationGoal(run, plans);
  if (baseline.length > 0) return baseline;
  if (run.events.some((event) => event.kind === "plan-comparison")) return [];

  const indexes = run.events.filter(recommendsIndex);
  if (indexes.length === 0) return ["no-plan-comparison"];

  const grounded = indexes.some((event) =>
    event.evidence.some((reference) => reference.source === "artifact" && plans.has(reference.correlationId)),
  );
  return grounded ? [] : ["no-plan-evidence"];
}

/**
 * The assessment bar: the investigation baseline, and then a table actually
 * profiled.
 *
 * Composed the same way the optimization rule is, and the baseline dominates for
 * the same reason. An assessment written from the schema alone describes the SHAPE
 * of a database; this workflow is about the STATE of its data, and only a profile
 * establishes that.
 */
function verifyDatabaseAssessmentGoal(run: VerifiableAgentRun): readonly AgentGoalShortfall[] {
  const baseline = verifyInvestigationGoal(run);
  if (baseline.length > 0) return baseline;
  return run.events.some((event) => event.kind === "table-profiled") ? [] : ["no-table-profile"];
}

/**
 * The analysis bar: the investigation baseline, and then an answer to show for it.
 *
 * Composed the same way the optimization and assessment rules are, and the baseline
 * dominates for the same reason: a run that answered nothing has not become
 * acceptable by presenting a result, so telling it that it skipped an answer would
 * name the smaller of two problems.
 *
 * **Both presentations satisfy it, and that is the #356 check applied rather than
 * repeated.** Every valid answer this workflow can give produces the event: a chart
 * of an aggregate, a table for a one-row or non-numeric result, a single number as a
 * one-row table, and a two-window comparison are all one artifact presented one way.
 * An earlier draft of the design made the editor hand-over what PRODUCED the answer,
 * which would have scored a run `unanswered` for having that control switched off —
 * the exact shape of #356, and the reason the design changed before any of this was
 * written.
 *
 * **The stated blind spot.** A run that answers purely from the schema snapshot —
 * "which table holds sales?" — cites the snapshot, passes the baseline, has no
 * artifact to present, and is scored `unanswered`. That is deliberate rather than
 * overlooked: this workflow's objective is a question about the DATA, and an analysis
 * that read none is not an analysis. It is a judgement and not a proof, so it is
 * written here the way `empty-evidence`'s mechanical limit is written at the top of
 * this file. If live users routinely ask schema questions of this workflow, the
 * remedy is to route them to `investigation` — not to widen what counts as evidence
 * here, because every such widening is a step back toward the escape hatch.
 *
 * **Three arms, because two of them were not enough (#373 review).** A cited report and
 * a presented result are two facts about a run, and nothing tied them together: a run
 * could chart artifact A while every claim cited artifact B and score `answered` —
 * unrelated prose beside a picture, which is precisely the state no field on this
 * ledger could see. So at least one claim must cite the artifact the run PRESENTED.
 *
 * Checked against both halves of the rule this repository has been burned by twice,
 * before it was written:
 *
 *  - **Producible (#356).** The model holds the answer's correlation id at the moment
 *    it needs it: it passed that id to `present_answer` itself, one turn before
 *    `compose_report`, and the tool answers by naming it back. The artifact is a
 *    `tool-completed` result of this run, so `composeReportTool` accepts a citation of
 *    it — the tools are called in the one order that makes this satisfiable, and the
 *    workflow's rules ask for exactly that order. No valid answer is excluded: whatever
 *    the presentation, whatever the hand-over, and whether the answer is a chart, a
 *    table, one row or one number, the claim about it can cite it.
 *  - **Told (#350).** Stated in every language's `data-analysis` rules (`workflowToolRules()`
 *    in `languages/server.ts`), in
 *    `present_answer`'s own description, and again in what that tool says back when it
 *    records the answer — where it can name the very id to cite.
 *
 * It asks for ONE claim, not for every claim: a report says more than the chart shows
 * and should. What it may not do is rest entirely on something else.
 */
function verifyDataAnalysisGoal(run: VerifiableAgentRun): readonly AgentGoalShortfall[] {
  const baseline = verifyInvestigationGoal(run);
  if (baseline.length > 0) return baseline;
  // Every answer this run presented, though a run may present only one
  // (`ANSWER_ALREADY_RECORDED`): read as a fold over the ledger rather than as a
  // lookup of the entry a reader happened to pick, like `composedClaims` in `goal-claims.ts`.
  const answered = run.events.flatMap((event) =>
    event.kind === "answer-composed" ? [event.artifact.correlationId] : [],
  );
  if (answered.length === 0) return ["no-answer"];
  const linked = composedClaims(run.events).some((claim) =>
    claim.evidence.some((reference) => reference.source === "artifact" && answered.includes(reference.correlationId)),
  );
  return linked ? [] : ["answer-uncited"];
}

/**
 * Workflow type → the rule an agent run of it is judged by, AND the id that names
 * that rule — ONE entry, so the two cannot drift.
 *
 * These were two records until review pointed out that the lockstep this file
 * claimed was enforced by nothing: changing a workflow's id without changing its
 * rule typechecked, and the verdict would then say it had been measured against a
 * bar nobody applied. A versioned id whose meaning can change silently is worse
 * than no id at all, so the two halves are one value.
 */
/**
 * The operations bar: a cited report resting on what the engine said about ITSELF.
 *
 * **The one template that does NOT compose on the investigation baseline, and the
 * exception is the whole #356 lesson applied rather than repeated.** The baseline
 * ends a run `empty-evidence` when every result it cited returned zero rows, and for
 * a bounded read that is right — `0 rows` means the question found nothing. For an
 * operational reading it is precisely backwards. "No session is blocked", "the engine
 * reports no slow queries", "no index is unused" are ANSWERS, and they are the
 * answers a healthy database gives. Holding this workflow to the baseline would mark
 * every run against a healthy server unanswered, which is the same error as demanding
 * an artifact only some valid answers can produce.
 *
 * **"The report cites a reading" IS an arm here, and it became one in #411.** It was
 * not, and the argument for leaving it out was sound while it held: `composeReportTool`
 * refuses any claim whose evidence does not name something this run produced, and the
 * only citable things an operations run could produce were `db.operations.read`
 * artifacts — it is offered no other tool that settles a step, and it captured no schema
 * snapshot to cite. A composed report therefore already WAS a report citing a reading,
 * enforced at composition rather than judged afterwards, and writing the arm anyway
 * would have bought its own line coverage from a hand-built ledger no run can produce.
 *
 * #411 removed the second half of that argument: the run now captures an inventory,
 * `composeReportTool` accepts `{"source":"context-snapshot"}`, and the run is handed the
 * citation form for it as the preface to its own inventory. So a report resting on the
 * inventory alone composed, verified and scored `answered` without a single reading
 * behind it — on the workflow whose entire subject is what the engine says about itself,
 * and against a bar the model is told in `OPERATIONS_TOOL_RULE` in those very words. The
 * arm is no longer dead, so the objection to writing it has expired and the arm is
 * written. `agent-operations` moved to `.2` with it: the rule the id names changed
 * meaning, and two runs' verdicts sharing one id under two different rules is exactly
 * what a versioned id exists to prevent.
 *
 * An ARTIFACT citation is what satisfies it, not a count of `tool-invoked` events. A run
 * that took readings and then reported off the inventory has still not rested its report
 * on what the engine said — and the emptiness exemption above is untouched, because an
 * empty reading is an artifact this run produced and citing it passes here.
 *
 * The other two shortfalls are written out rather than borrowed from the baseline, so
 * that a later change to its emptiness rule cannot silently arrive through a call this
 * function no longer makes.
 */
function verifyOperationsGoal(run: VerifiableAgentRun): readonly AgentGoalShortfall[] {
  const claims = composedClaims(run.events);
  if (claims.length === 0) return run.status === "cancelled" ? ["cancelled"] : ["no-report"];
  const citesReading = claims.some((claim) => claim.evidence.some((reference) => reference.source === "artifact"));
  return citesReading ? [] : ["no-reading"];
}

/**
 * `agent-investigation.2`: the run succeeded and its ending holds the text it answered with. The loop writes that text
 * only for a turn that called no tool.
 */
function verifyTextAnswerGoal(run: VerifiableAgentRun): readonly AgentGoalShortfall[] {
  if (run.status === "cancelled") return ["cancelled"];
  const ending = run.events.findLast((event) => event.kind === "run-finished");
  const text = ending?.kind === "run-finished" ? (ending.answerText ?? "") : "";
  return run.status === "succeeded" && text.trim() !== "" ? [] : ["no-answer"];
}

/** The rules every language shares; each language's own are `LANGUAGE_GOAL_RULES` in `languages/verifiers.ts`. */
const CORE_GOAL_RULES: Readonly<Partial<Record<AgentGoalVerifierId, AgentGoalRule>>> = Object.freeze({
  "agent-investigation.1": (run: VerifiableAgentRun) => verifyInvestigationGoal(run),
  "agent-investigation.2": verifyTextAnswerGoal,
  "agent-query-optimization.3": verifyQueryOptimizationGoal,
  "agent-database-assessment.1": verifyDatabaseAssessmentGoal,
  "agent-operations.2": verifyOperationsGoal,
  "agent-data-analysis.1": verifyDataAnalysisGoal,
});

/**
 * Verifier id → the rule it names, for every id of Studio's own a run can still be judged under; a rule a provider
 * package's curated reading states is resolved after these (`ruleOf`).
 *
 * Keyed by id rather than by workflow because a run persists the id it was opened
 * under, and a resumed drive must apply THAT rule. Partial on purpose: a retired id
 * stays in the union for the ledgers that carry it, but no new verdict is ever
 * measured against it, so it has no entry here and asking for one is an error.
 * Each retired id is in `RETIRED_GOAL_VERIFIERS`. An id a run header can carry is
 * never removed from here: a changed rule takes a new id instead.
 */
const AGENT_GOAL_RULES: Readonly<Partial<Record<AgentGoalVerifierId, AgentGoalRule>>> = mergeDisjoint(
  [CORE_GOAL_RULES, LANGUAGE_GOAL_RULES],
  "AGENT_GOAL_RULES",
);

/**
 * The verifier ids Studio has retired: their rules are gone and no run is judged by them again. Verdicts recorded under
 * them stay on old ledgers (`run-finished.goalVerdict.verifier`), which nothing interprets; a run header naming one is
 * refused when its ledger is read, as retired (`runHeaderRefusal` in `run-ledger-ids.ts`).
 *
 * All three were retired before a header could carry a verifier, so no header ever named one. A verifier a header can
 * carry is never retired: its rule stays in `AGENT_GOAL_RULES`, and a changed rule takes a new id, so a run opened under
 * one keeps that rule to its end. The census in `tests/unit/lib/agent/run-ledger-ids.test.ts` holds both.
 */
export const RETIRED_GOAL_VERIFIERS: ReadonlySet<AgentGoalVerifierId> = new Set<AgentGoalVerifierId>([
  "agent-query-optimization.1",
  "agent-query-optimization.2",
  "agent-operations.1",
]);

/** Whether `value` names a rule of Studio's own: the core's or a module language's. */
const isStudioGoalRule = (value: string): boolean => Object.hasOwn(AGENT_GOAL_RULES, value);

/**
 * The rule `verifier` names: Studio's own first, then a rule a provider package's curated reading states, read from
 * the installed catalog (`servedDeclaredGoalRule` in `languages/declared-verifiers.ts`), so a core or module id never
 * reads the catalog. `Object.hasOwn`, for the reason `goalOf` gives: a prototype key is not a rule.
 *
 * @throws {Error} The installed catalog's named errors, for an id that is not Studio's while boot composes the catalog
 *   or after a boot that ended by an error, and a declared rule's composition errors.
 */
function ruleOf(verifier: string): AgentGoalRule | undefined {
  if (isStudioGoalRule(verifier)) return AGENT_GOAL_RULES[verifier as AgentGoalVerifierId];
  return servedDeclaredGoalRule(verifier, isStudioGoalRule);
}

/**
 * Whether `goalOf` judges a run by `value`: a rule of Studio's own, or one a curated reading of the installed catalog
 * states (`ruleOf`).
 */
export function hasGoalRule(value: string): value is AgentGoalVerifierId {
  return ruleOf(value) !== undefined;
}

/** The workflows a curated reading may state, total over the SDK's `AgentReadingWorkflow["type"]`. */
const READING_WORKFLOWS: Readonly<Record<AgentReadingWorkflow["type"], true>> = Object.freeze({
  "query-optimization": true,
  "database-assessment": true,
});

/**
 * Whether `verifier` has the form a curated reading of `language`'s `workflow` states its goal rule in,
 * `agent-<workflow>-<language>.<version>` (the SDK's `agent-reading-verifier-misnamed` rule), on a workflow a reading
 * may state and a language declared as data: a module language states no rule as data, and an absent language reads
 * as SQL's. A form check alone; whether a rule resolves it is `hasGoalRule`'s.
 */
export function namesDeclaredGoalRule(verifier: string, language: string | undefined, workflow: string): boolean {
  if (language === undefined || Object.hasOwn(MODULE_CLIENT_PACKS, language)) return false;
  if (!Object.hasOwn(READING_WORKFLOWS, workflow)) return false;
  const prefix = `agent-${workflow}-${language}.`;
  return verifier.startsWith(prefix) && /^[1-9][0-9]{0,3}$/.test(verifier.slice(prefix.length));
}

/**
 * The goal rule an agent-mode run's header names where no rule resolves it and it has the declared form for the run's
 * own language and workflow (`namesDeclaredGoalRule`): a rule the run's provider package stated when the run was
 * opened and its language no longer states. Such a run is read, as the header check reads it (`runHeaderRefusal` in
 * `run-ledger-ids.ts`), and judged by no rule: its verdict is withheld, which the caller says in Studio's sentence, so
 * a package update never makes a stored run unavailable. `null` for every other run, which `verifyRunGoal` judges.
 */
export function withheldGoalRule(
  run: Pick<VerifiableAgentRun, "mode" | "statementLanguage" | "workflowType" | "verifier">,
): AgentGoalVerifierId | null {
  const { mode, verifier, statementLanguage, workflowType } = run;
  if (mode !== "agent" || verifier === undefined || hasGoalRule(verifier)) return null;
  return namesDeclaredGoalRule(verifier, statementLanguage, workflowType) ? verifier : null;
}

/**
 * A verifier id with no rule: a retired id, a ledger this build never wrote, or a rule its provider package no longer
 * states, which a caller asks `withheldGoalRule` for first.
 */
class AgentGoalVerifierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentGoalVerifierError";
    Object.setPrototypeOf(this, AgentGoalVerifierError.prototype);
  }
}

/**
 * The id and the rule as ONE value, read from the one record, so a verdict cannot name a bar it did not apply.
 *
 * `Object.hasOwn` rather than an undefined check: the id comes from a ledger, and an id such as `toString`
 * would otherwise find the inherited method and hand back a verdict measured against no rule at all.
 */
function goalOf(verifier: AgentGoalVerifierId): AgentWorkflowGoal {
  const verify = ruleOf(verifier);
  if (verify === undefined) throw new AgentGoalVerifierError(`no rule for verifier ${verifier}`);
  return { verifier, verify };
}

/**
 * The goal this run is judged against. Mode decides first and the workflow cannot
 * override it, for the same reason it cannot in `selectAgentTools`: planning has no
 * tools whatever it is for, so it can never be held to a bar requiring evidence.
 *
 * An agent-mode run is judged by the verifier it persisted at open, and one that persisted
 * none by the rule its absence means (`UNWRITTEN_GOAL_RULES`).
 */
function goalFor(run: VerifiableAgentRun, packs: AgentClientPacks): AgentWorkflowGoal {
  if (run.mode === "planning" && run.permission === "suggest-only") {
    return { verifier: AGENT_SUGGESTION_VERIFIER, verify: verifySuggestionGoal };
  }
  if (run.mode === "planning") {
    return { verifier: AGENT_PLANNING_VERIFIER, verify: (planned) => verifyPlanningGoal(planned, packs) };
  }
  return goalOf(goalRuleOf(run));
}

/**
 * Did this run meet the goal its mode was opened for?
 *
 * Answerable from the ledger alone, which is the point: a user reads the ledger, a
 * resumed process reads the ledger, and an eval asserts against the ledger. A
 * verdict derived from anything else would be a claim about a run that the run's
 * own record could not support.
 *
 * The run's language facts (a plan's deliverable) are read from
 * `packs`, the registry of client facets its caller hands: the server's composed from the
 * installed catalog (`servedClientPacks` in `languages/server.ts`), which this module does
 * not import, since verifying a goal loads no server facet. A rule a provider package's curated
 * reading states is read from the installed catalog's readings (`languages/declared-verifiers.ts`),
 * which load no server facet either.
 *
 * A run whose rule is withheld (`withheldGoalRule`) is judged by no rule, and a caller asks that
 * first: asked here, its verifier is refused by name as every id with no rule is.
 */
export function verifyRunGoal(run: VerifiableAgentRun, packs: AgentClientPacks): AgentGoalVerdict {
  // One lookup, so the id in the verdict is by construction the id of the rule that
  // produced it.
  const goal = goalFor(run, packs);
  const unmet = goal.verify(run);
  return { outcome: unmet.length === 0 ? "answered" : "unanswered", verifier: goal.verifier, unmet };
}

/**
 * The one check of the ids a run header persists that this build resolves against its own vocabulary (FND-1): the
 * statement language the run is written in, the workflow it was opened for, the goal rule it is judged by, and the
 * engine of the connection it was opened on. A header
 * naming one this build does not hold, or holds only as retired, is refused by name when its ledger is read
 * (`AgentRunUnavailableError` in `run-store.ts`), so no record this build folds carries an id it cannot resolve; the
 * one exception is a goal rule a provider package stated and no longer states, read with its verdict withheld (below).
 *
 * What each id is resolved by decides what is checked:
 *  - the language, in every mode, because the planning deliverable and the agent variant are both read from it;
 *  - the workflow, in every mode, because the planning deliverable is read from it; an agent-mode run also reads its
 *    variant, the workflow on the run's language, for its tools, objective and verifier, so that pair must exist,
 *    except for a run whose goal rule is withdrawn (below): a reading's workflow has its variant on a declared language
 *    only while a curated reading states it, so a package that drops the reading drops the variant with its rule, and
 *    such a run is read, as one whose rule alone is gone; a drive reads the variant through `requiredVariant`, which
 *    throws for it;
 *  - the verifier, in agent mode only, because a plan is judged by the planning rule whatever its header names
 *    (`goalFor` in `goal-verifier.ts`); a rule of Studio's own, or one a provider package's curated reading states,
 *    resolved from the installed catalog while its language states it (`hasGoalRule`). A verifier no rule resolves in
 *    the form a curated reading of the run's own declared language and workflow names its rule
 *    (`namesDeclaredGoalRule`) is a rule its package stated and no longer states: the run is read, with its goal
 *    verdict withheld (`withheldGoalRule`), so a package update never makes a stored run unavailable; a verifier in any
 *    other form is refused;
 *  - the engine, in every mode, because tool selection and the curated readings are read from Studio's grant of its
 *    agent readings, its engine record's `grants.agentReadings`; an agent-mode operations run also needs the engine to
 *    offer agent mode at least one reading, since its reading tool would otherwise have nothing to offer, so that pair
 *    is refused the way a workflow with no variant on its language is.
 *
 * An engine is live while the installed server catalog serves its record, a provider package's
 * (`serverEngine`); with nothing installed no engine is live. One the catalog no longer serves, a
 * package removed since the run started or a package refused at boot, is refused by name as unknown: its run stays in
 * its ledger as it was, history, and this build opens no new step of it. One that is on this server and not in use is
 * refused saying so, before the header's other ids, because a language its package declares leaves with it and would
 * name a cause the owner cannot act on. No engine is retired.
 *
 * A statement language is live while the installed server catalog composes it (`servedClientPacks` in
 * `languages/server.ts`): a module language always, a language declared as data while a served record's grant names
 * its data, and with nothing installed the module languages alone. One the catalog no longer composes, its package
 * removed or its row no longer granting it under its data's digest, is refused by name as unknown, its run kept as
 * history; Studio's own retired languages are refused as retired. The variant of an agent-mode run's workflow is read
 * from the same registry.
 *
 * An absent id keeps its meaning: an absent language reads as `sql`, an absent workflow as
 * `DEFAULT_AGENT_WORKFLOW_TYPE`, an absent verifier as the variant's, which the variant check makes resolvable, and an
 * absent engine as a run recorded before the field, offered the six curated readings it was opened with.
 *
 * Server-side: the verifier set is read from the goal rules, which are server modules, and from the installed catalog.
 */
import { servedEngineRecord, serverEngine } from "@/lib/db/server-catalog";
import { quoteTypeId } from "@/lib/db/type-id";
import { type AgentStatementLanguageId, agentVariant } from "./agent-manifest";
import { hasGoalRule, namesDeclaredGoalRule, RETIRED_GOAL_VERIFIERS } from "./goal-verifier";
import { RETIRED_STATEMENT_LANGUAGES, statementFamilyOf } from "./languages/client";
import { servedClientPacks } from "./languages/server";
import { AGENT_WORKFLOW_PRESENTS_ANSWER, type AgentRunWorkflowType, DEFAULT_AGENT_WORKFLOW_TYPE } from "./types";

export type AgentRunHeaderField = "statementLanguage" | "workflowType" | "verifier" | "engine";

/** Why a run header cannot be read by this build: which field, whether its id is unknown or retired, and the sentence. */
export interface AgentRunHeaderRefusal {
  readonly field: AgentRunHeaderField;
  /**
   * `unknown` also covers an agent-mode `workflowType` this build holds whose variant is missing on the run's language,
   * or an agent-mode `operations` run on an engine that offers agent mode no reading: `id` is then a workflow this build
   * has, and the language or engine that makes the pair unresolvable is carried in `named` and in the sentence, not in
   * `field`, `reason` or `id`. A log line that gives only the field and the reason is
   * resolved by reading the ledger's header, which names both.
   */
  readonly reason: "unknown" | "retired" | "not-in-use";
  /** The id as the header holds it, unquoted. */
  readonly id: string;
  /**
   * What is refused, as a noun phrase with every id quoted by `quoteTypeId`: `the statement language "cobol"`, or, for a
   * workflow this build holds but not on the run's language, `the workflow "data-analysis" in the statement language
   * "acmecli"`, or on the run's engine, `the workflow "operations" on the engine "acme"`. The store's error message names the refusal by it.
   */
  readonly named: string;
  /** What the run's owner is told. */
  readonly sentence: string;
}

/** The header fields `runHeaderRefusal` reads. `mode` is required because it decides which ids are resolved. */
export interface AgentRunHeaderIds {
  readonly mode: string;
  readonly statementLanguage?: string;
  readonly workflowType?: string;
  readonly verifier?: string;
  readonly engine?: string;
}

/**
 * The ids a header is checked against. A parameter, as `workflowAvailability` takes its tables, so the retired-language
 * refusal, which no shipped id produces yet, can be pinned.
 */
export interface AgentRunHeaderVocabulary {
  readonly isLanguage: (id: string) => boolean;
  readonly retiredLanguages: ReadonlySet<string>;
  readonly isWorkflow: (id: string) => boolean;
  /** Whether an agent-mode run of `workflow` on `language` has a variant; asked only of a live language and workflow. */
  readonly hasVariant: (language: string | undefined, workflow: string) => boolean;
  readonly isVerifier: (id: string) => boolean;
  /**
   * Whether `verifier` has the form a curated reading of `language`'s `workflow` names its goal rule in; asked only of
   * a verifier `isVerifier` does not hold, on a live language and workflow, by the workflow check when the pair has no
   * variant and by the verifier check.
   */
  readonly namesDeclaredRule: (verifier: string, language: string | undefined, workflow: string) => boolean;
  readonly retiredVerifiers: ReadonlySet<string>;
  /** Whether the installed server catalog serves the engine's record, a provider package's. */
  readonly isEngine: (id: string) => boolean;
  /** Whether the engine is on this server and not in use. */
  readonly isUnused: (id: string) => boolean;
  /**
   * Whether the engine offers agent mode at least one curated reading; asked only of an id `isEngine` holds. Read from
   * the engine record's `grants.agentReadings`, which the lookup cannot refuse for an id `isEngine` holds.
   */
  readonly hasReading: (engine: string) => boolean;
}

/**
 * This build's vocabulary, its languages, their variants and the goal rules curated readings state read from the
 * installed catalog when it is asked.
 */
export const RUN_HEADER_VOCABULARY: AgentRunHeaderVocabulary = Object.freeze({
  isLanguage: (id: string) => Object.hasOwn(servedClientPacks(), id),
  retiredLanguages: RETIRED_STATEMENT_LANGUAGES,
  // `Object.hasOwn`, for the reason `agentVariant` gives: a workflow such as `toString` is read from a ledger, and the
  // inherited method is not a workflow.
  isWorkflow: (id: string) => Object.hasOwn(AGENT_WORKFLOW_PRESENTS_ANSWER, id),
  hasVariant: (language: string | undefined, workflow: string) =>
    agentVariant(
      language as AgentStatementLanguageId | undefined,
      workflow as AgentRunWorkflowType,
      servedClientPacks(),
    ) !== undefined,
  isVerifier: hasGoalRule,
  namesDeclaredRule: namesDeclaredGoalRule,
  retiredVerifiers: RETIRED_GOAL_VERIFIERS,
  isEngine: (id: string) => serverEngine(id).kind === "served",
  isUnused: (id: string) => serverEngine(id).kind === "not-in-use",
  hasReading: (engine: string) => servedEngineRecord(engine).grants.agentReadings.length > 0,
});

/** The noun each field is named by in the store's error, which the server's log shows. */
const FIELD_NOUN: Readonly<Record<AgentRunHeaderField, string>> = Object.freeze({
  statementLanguage: "statement language",
  workflowType: "workflow",
  verifier: "goal rule",
  engine: "engine",
});

/** How the sentence its owner reads begins, in the words of the agent's panel. */
const SUBJECT: Readonly<Record<AgentRunHeaderField, string>> = Object.freeze({
  statementLanguage: "This answer was written in the query language",
  workflowType: "This question is of the kind",
  verifier: "This answer is checked by the rule",
  engine: "This answer was read from the engine",
});

/** How this build holds a refused id, after "which this LibreDB Studio". */
export const RUN_HEADER_REASON_VERB: Readonly<Record<AgentRunHeaderRefusal["reason"], string>> = Object.freeze({
  unknown: "does not have",
  retired: "has retired",
  "not-in-use": "does not have in use",
});

const KEPT = "It is kept as it was, and this LibreDB Studio does not open, continue or stop it.";

/** The language or the engine that makes a workflow unresolvable, for the log and for the sentence. */
type Pairing = { readonly named: string; readonly said: string };

const ON_ITS_OWN: Pairing = { named: "", said: "" };

/**
 * The refusal of `id`. `held` is the clause after the named id; by default it says how this build holds the id, and a
 * refusal whose id this build does hold passes the clause that says what is missing instead.
 */
function refusal(
  field: AgentRunHeaderField,
  reason: AgentRunHeaderRefusal["reason"],
  id: string,
  pairing: Pairing = ON_ITS_OWN,
  held = `which this LibreDB Studio ${RUN_HEADER_REASON_VERB[reason]}`,
): AgentRunHeaderRefusal {
  const quoted = quoteTypeId(id);
  return {
    field,
    reason,
    id,
    named: `the ${FIELD_NOUN[field]} ${quoted}${pairing.named}`,
    sentence: `${SUBJECT[field]} ${quoted}${pairing.said}, ${held}. ${KEPT}`,
  };
}

function refusalOf(
  field: AgentRunHeaderField,
  id: string | undefined,
  isLive: (id: string) => boolean,
  retired: ReadonlySet<string>,
): AgentRunHeaderRefusal | null {
  if (id === undefined || isLive(id)) return null;
  return refusal(field, retired.has(id) ? "retired" : "unknown", id);
}

function workflowRefusal(
  header: AgentRunHeaderIds,
  vocabulary: AgentRunHeaderVocabulary,
): AgentRunHeaderRefusal | null {
  const workflow = header.workflowType ?? DEFAULT_AGENT_WORKFLOW_TYPE;
  if (!vocabulary.isWorkflow(workflow)) return refusal("workflowType", "unknown", workflow);
  if (header.mode === "planning" || vocabulary.hasVariant(header.statementLanguage, workflow)) return null;
  // A reading's variant goes with its rule when a package drops the reading, so a run whose rule is withdrawn is read.
  if (namesWithdrawnRule(header, vocabulary)) return null;
  const language = quoteTypeId(statementFamilyOf(header.statementLanguage as AgentStatementLanguageId | undefined));
  return refusal("workflowType", "unknown", workflow, {
    named: ` in the statement language ${language}`,
    said: ` in the query language ${language}`,
  });
}

/**
 * Whether `header`'s verifier is a withdrawn rule: one no rule resolves, in the form the run's own declared language and
 * workflow name a curated reading's rule in (`namesDeclaredRule`), which its package stated and no longer states.
 */
function namesWithdrawnRule(header: AgentRunHeaderIds, vocabulary: AgentRunHeaderVocabulary): boolean {
  const { verifier } = header;
  if (verifier === undefined || vocabulary.isVerifier(verifier)) return false;
  return vocabulary.namesDeclaredRule(
    verifier,
    header.statementLanguage,
    header.workflowType ?? DEFAULT_AGENT_WORKFLOW_TYPE,
  );
}

/**
 * The refusal of a verifier no rule resolves, or `null`: also for a withdrawn rule (`namesWithdrawnRule`), which the run
 * is read without.
 */
function verifierRefusal(
  header: AgentRunHeaderIds,
  vocabulary: AgentRunHeaderVocabulary,
): AgentRunHeaderRefusal | null {
  const { verifier } = header;
  if (verifier === undefined || vocabulary.isVerifier(verifier) || namesWithdrawnRule(header, vocabulary)) return null;
  return refusal("verifier", vocabulary.retiredVerifiers.has(verifier) ? "retired" : "unknown", verifier);
}

/**
 * The refusal of an engine the installed catalog serves no record of, or of an agent-mode operations run on an engine
 * that offers agent mode no curated reading, or `null`.
 */
function engineRefusal(header: AgentRunHeaderIds, vocabulary: AgentRunHeaderVocabulary): AgentRunHeaderRefusal | null {
  const { engine } = header;
  if (engine === undefined) return null;
  if (!vocabulary.isEngine(engine)) return refusal("engine", "unknown", engine);
  const workflow = header.workflowType ?? DEFAULT_AGENT_WORKFLOW_TYPE;
  if (header.mode === "planning" || workflow !== "operations" || vocabulary.hasReading(engine)) return null;
  // This build has the operations workflow on other engines, so the sentence names what this engine lacks rather than
  // saying the build does not have the workflow.
  const on = ` on the engine ${quoteTypeId(engine)}`;
  return refusal(
    "workflowType",
    "unknown",
    workflow,
    { named: on, said: on },
    "and this LibreDB Studio has no reading of that engine for the agent",
  );
}

/**
 * Why `header` cannot be read by this build, or `null` when it can. An engine that is not in use is asked about before
 * everything else. Of the rest the language is checked first, then the workflow,
 * then the verifier, then the engine, so a header that names two refused ids is named by the first, the variant is
 * asked for only with a language this build holds, and the readings only of an engine this build holds. An id is looked up exactly: no trimming, no case folding.
 */
export function runHeaderRefusal(
  header: AgentRunHeaderIds,
  vocabulary: AgentRunHeaderVocabulary = RUN_HEADER_VOCABULARY,
): AgentRunHeaderRefusal | null {
  const { engine } = header;
  if (engine !== undefined && vocabulary.isUnused(engine)) return refusal("engine", "not-in-use", engine);
  return (
    refusalOf("statementLanguage", header.statementLanguage, vocabulary.isLanguage, vocabulary.retiredLanguages) ??
    workflowRefusal(header, vocabulary) ??
    (header.mode === "planning" ? null : verifierRefusal(header, vocabulary)) ??
    engineRefusal(header, vocabulary)
  );
}

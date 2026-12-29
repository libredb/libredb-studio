/**
 * One question of a conversation as the panel draws it (#3891): what `fold-turn.ts` makes of a run's recorded entries,
 * and what `copy.ts` says about it. Types only.
 */
import type { AgentInventoryNoun } from "@/lib/agent/inventory-noun";
import type { AgentQuestionState } from "@/lib/agent/run-state";
import type {
  AgentChartSpec,
  AgentContextUse,
  AgentInventory,
  AgentInventoryLeftOut,
  AgentLeftOutCount,
  AgentLeftOutKind,
  AgentModelError,
  AgentPermission,
  AgentRunFailureReason,
  AgentRunStopReason,
  AgentSuggestedQuery,
} from "@/lib/agent/types";
import type { ContainerChoice } from "./chosen-containers";

/** What a result came from: a query of the model's, or a reading Studio composed for it. */
export type AgentTurnResultKind = "query" | "plan" | "values" | "activity" | "reading" | "schema";

/** One stored result. Its rows are read from the run that stored it. */
export interface AgentTurnResult {
  readonly runId: string;
  readonly correlationId: string;
  /** What its rows are asked for again by, null where the run did not number its results. */
  readonly resultId: string | null;
  readonly kind: AgentTurnResultKind;
  /** Exactly as it was sent; null for a reading that sent no statement of the model's. */
  readonly statement: string | null;
  readonly rowCount: number;
  readonly columns: readonly string[];
  readonly elapsedMs: number;
  /** How the answer said to draw it, where it said so. */
  readonly chart: AgentChartSpec | null;
}

/** What a query does to the data, as the server's own classifier recorded it. */
export type AgentQueryEffect = AgentSuggestedQuery["effect"];

/** A query the model wrote and nobody ran. */
export interface AgentTurnQuery {
  readonly statement: string;
  readonly effect: AgentQueryEffect;
  /** Why the model proposed it, in the model's words, where it is not already the turn's text. */
  readonly reason: string | null;
  /** The sentence of the engine's own check, where that check refused the query. */
  readonly refusal: string | null;
  /** Whether it can go into a tab. A change a provider package describes in its own words cannot. */
  readonly opens: boolean;
  readonly facts: readonly AgentTurnFact[];
}

/** Something the server knows that the model's text does not say. None of these is ever folded. */
export type AgentTurnFact =
  | { readonly kind: "no-query" }
  /** The open result belongs to a question before this one, which sent a query of its own or none. */
  | { readonly kind: "earlier-rows"; readonly queried: boolean }
  /** Queries were sent and the database refused every one. */
  | { readonly kind: "query-failed"; readonly count: number }
  | { readonly kind: "row-limit"; readonly rowCount: number }
  | { readonly kind: "part-read"; readonly shown: number; readonly rowCount: number }
  | { readonly kind: "unknown-result" }
  | { readonly kind: "reply-cut" }
  | { readonly kind: "schema-incomplete"; readonly part: string }
  /**
   * The database is larger than one reading holds, or its reading took too long, or both. `levels` are those a question
   * can be limited by, the outer one first and none where it cannot be, and `onlyIn` is what this one was limited to,
   * which then is what did not fit.
   */
  | {
      readonly kind: "schema-left-out";
      readonly leftOut: AgentInventoryLeftOut;
      readonly noun: AgentInventoryNoun;
      readonly levels: readonly Pick<AgentLeftOutCount, "label" | "labelPlural">[];
      readonly onlyIn?: AgentInventory["onlyIn"];
    }
  /**
   * The reading was refused for its size, so the model got no schema. `levels` and `onlyIn` as above.
   */
  | {
      readonly kind: "schema-too-large";
      readonly levels: readonly Pick<AgentLeftOutCount, "label" | "labelPlural">[];
      readonly onlyIn?: AgentInventory["onlyIn"];
    }
  | { readonly kind: "names-compared" }
  | { readonly kind: "not-checked" }
  | { readonly kind: "not-run" }
  /** Names a suggested query uses that the question did not cover. */
  | { readonly kind: "outside-names"; readonly names: readonly string[] }
  /** `inPart` where the names were compared with an inventory that does not hold every name. */
  | { readonly kind: "unknown-names"; readonly names: readonly string[]; readonly inPart?: true };

/** One line of the fold under an answer. */
export type AgentTurnStep =
  | { readonly kind: "schema"; readonly objectCount: number }
  /** `container` is null on an engine that has none. */
  | { readonly kind: "schema-left-out"; readonly container: string | null; readonly kinds: readonly AgentLeftOutKind[] }
  | {
      readonly kind: "schema-read-in-part";
      readonly container: string | null;
      readonly held: AgentLeftOutKind & { readonly count: number };
    }
  /** What stands in no line of its own. `named` is whether a line before this one names something. */
  | { readonly kind: "schema-left-out-more"; readonly counts: readonly AgentLeftOutCount[]; readonly named: boolean }
  /** Containers that were read in part and have no line of their own. */
  | { readonly kind: "schema-more-in-part"; readonly count: AgentLeftOutCount }
  | { readonly kind: "schema-columns-left-out"; readonly objectCount: number }
  | { readonly kind: "schema-reading-ended"; readonly afterMs: number }
  | { readonly kind: "schema-unread" }
  | { readonly kind: "column-values-unread" }
  | { readonly kind: "schema-part-unread"; readonly part: string; readonly reason: string }
  | {
      readonly kind: "read";
      readonly of: AgentTurnResultKind;
      readonly table: string | null;
      /** What the engine's own words call this reading, where they state it. */
      readonly words: string | null;
      readonly outcome: "working" | "unfinished" | "done" | "failed" | "not-sent" | "refused";
      readonly statement: string | null;
      /** Present exactly on a step that is done. */
      readonly result: AgentTurnResult | null;
      readonly elapsedMs: number | null;
      /** What the database, the check or the engine's words said of the step, shown as a quotation. */
      readonly message: string | null;
    }
  /** What was recorded in words of its own: a reading of a provider package, a change no package describes any more. */
  | { readonly kind: "noted"; readonly headline: string; readonly detail: string }
  | { readonly kind: "plans-compared"; readonly statement: string }
  /** Tables the model looked up in the schema this question read. `total` is null where that schema was not counted. */
  | { readonly kind: "looked-up"; readonly tables: number; readonly total: number | null }
  /** Text the model wrote before it called a tool. */
  | { readonly kind: "text"; readonly text: string };

/** What a question that is being answered is doing now. */
export type AgentWorkingStep =
  | {
      readonly kind:
        "window" | "schema" | "query" | "plan" | "activity" | "retrying" | "shortening" | "answer" | "waiting";
    }
  | { readonly kind: "looking-up" | "values"; readonly table: string | null };

/** The endings of a run that are no answer and no failure of the server. */
export type EndedWithoutAnswer = Exclude<
  AgentRunStopReason,
  "report-composed" | "answered-in-text" | "model-stopped" | "cancelled"
>;

/** What can go wrong between the panel and Studio's server, with no run that could record it. */
type SendingFailureCause =
  | "agent-off"
  | "refused"
  | "studio-unreachable"
  | "asked-too-often"
  | "another-question"
  | "not-saved"
  | "model-cannot-stream"
  | "stop-refused"
  | "answer-lost"
  | "conversation-gone"
  | "conversation-not-read"
  | "conversation-of-another-version"
  | "containers-not-listed";

/**
 * Why there is no answer, or none that is whole. The recorded reasons, the limits a run can reach, and what the browser
 * learns without a run: stored settings Studio does not know, a question that is too long to send, a model that cannot
 * call tools, a session that ended.
 */
export type AgentFailureCause =
  | Exclude<AgentRunFailureReason, "model-unavailable">
  | EndedWithoutAnswer
  | "model-not-set-up"
  | "settings-unknown"
  | "model-unreachable"
  | "question-too-long"
  | "model-cannot-read"
  | "session-ended"
  | "no-answer"
  | "unexplained"
  | SendingFailureCause;

export interface AgentTurnFailure {
  readonly cause: AgentFailureCause;
  /** The tokens of a request that did not fit, and of the window, where the ending recorded them. */
  readonly tokens: { readonly requested: number; readonly limit: number } | null;
  /** Studio's own sentence where the server already wrote one, about a window for example. */
  readonly sentence: string | null;
  /** The provider package's words about a refused connection, quoted and never mixed into Studio's. */
  readonly packageSentence: string | null;
  /** What the model's server said. The server sends it to an administrator only. */
  readonly modelError: AgentModelError | null;
}

export interface AgentTurnModel {
  readonly id: string;
  /** What the question's last request took of the window, null where the run did not record it. */
  readonly used: AgentContextUse | null;
}

export interface AgentTurn {
  readonly runId: string;
  readonly question: string;
  /** Where each thing the person attached comes from: "Query 1, lines 4 to 9". */
  readonly attachments: readonly string[];
  /** The schemas or databases it was limited to, null where it was not. */
  readonly containers: ContainerChoice;
  readonly permission: AgentPermission | null;
  readonly state: AgentQuestionState;
  /** The answer in the model's words, also while it is written. */
  readonly text: string | null;
  /** The result that is open under the text. It can be one of an earlier question. */
  readonly opened: AgentTurnResult | null;
  /** The queries nobody ran, each a card of its own. */
  readonly queries: readonly AgentTurnQuery[];
  readonly facts: readonly AgentTurnFact[];
  readonly steps: readonly AgentTurnStep[];
  /** Null once the question has ended. */
  readonly working: AgentWorkingStep | null;
  readonly failure: AgentTurnFailure | null;
  /** How many queries ran, and the tables they name; null where nothing can read the tables of a query. */
  readonly queryCount: number;
  readonly tables: readonly string[] | null;
  /** From the question to its end, null while it is answered and where no end was recorded. */
  readonly durationMs: number | null;
  /** When the newest entry was recorded. */
  readonly lastNewsAtMs: number;
  readonly model: AgentTurnModel | null;
  /** The model was sent older messages of this question shorter than they are on the screen. */
  readonly earlierShortened: boolean;
  /** What this engine calls its tables. */
  readonly noun: AgentInventoryNoun;
}

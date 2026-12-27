/**
 * Every sentence of the agent's panel (#3891), so that one word is changed in one place and no component writes its own.
 * What is said of a question that was not answered is in `failure-copy.ts`.
 *
 * Two sentences stay where the server writes them too: a window's (`windowSentence`, `windowRangeSentence`). What a model,
 * a database or a provider package said is never written here: the components show it as a quotation.
 */
import { AGENT_MAX_ATTACHMENTS } from "@/lib/agent/attachments";
import type { AgentContainerCounts } from "@/lib/agent/container-lists";
import type { AgentInventoryNoun } from "@/lib/agent/inventory-noun";
import { nameForPrompt } from "@/lib/ai/untrusted-content";
import { waitedSeconds } from "@/lib/db/errors";
import { type ModelWindow, windowSentence } from "@/lib/agent/context/window/model-window";
import { isHeldInPart, leavesNamesOut, leftOutCounts } from "@/lib/agent/inventory-objects";
import type { AgentInventoryLeftOut, AgentLeftOutCount, AgentLeftOutKind, AgentPermission } from "@/lib/agent/types";
import { PERMISSIONS } from "./permission-labels";
import { isFailedQuery } from "./turn-steps";
import type {
  AgentQueryEffect,
  AgentTurn,
  AgentTurnFact,
  AgentTurnModel,
  AgentTurnResultKind,
  AgentTurnStep,
  AgentWorkingStep,
} from "./turn-types";

export const figure = (value: number): string => value.toLocaleString("en-US");

const counted = (value: number, singular: string, plural = `${singular}s`): string =>
  `${figure(value)} ${value === 1 ? singular : plural}`;

const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** At most three names, and how many more there are. */
const shortList = (names: readonly string[]): string =>
  names.length <= 4 ? listed(names) : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;

/** Tenths of a second under ten, whole seconds from there. */
function seconds(ms: number): string {
  if (ms < 50) return "under 0.1 s";
  return ms < 9_950 ? `${(ms / 1_000).toFixed(1)} s` : `${figure(Math.round(ms / 1_000))} s`;
}

const after = (text: string, ms: number | null): string => (ms === null ? text : `${text}, ${seconds(ms)}`);

export const BUTTONS = Object.freeze({
  copy: "Copy",
  copyAnswer: "Copy answer",
  show: "Show",
  showChart: "Show chart",
  query: "Query",
  openInNewTab: "Open in new tab",
  correct: "Correct this answer",
  stop: "Stop",
  send: "Send",
  history: "History",
  new: "New",
  back: "Back",
  latest: "Latest",
  startNew: "Start new",
  closePanel: "Close the agent",
  showOlder: "Show older",
  readAgain: "Read the rows again",
  done: "Done",
});

/** Names for somebody who does not see the panel, and what its box and its status say to them. */
export const NAMES = Object.freeze({
  panel: "Agent",
  conversation: "Conversation",
  permission: "What the agent may do",
  containers: "What the agent is asked about",
  attached: "Attached to your question",
  enterSends: "Enter sends. Shift and Enter add a line.",
  buttonSends: "The Send button sends.",
  answerStopped: "The answer was stopped",
});

/** Before the place in the name of the button that draws a plus. */
export const ATTACH = "Attach";
export const removeAttachment = (name: string): string => `Remove ${name}`;

export const FIRST_OPEN = "Ask for data, or for help with a query.";
export const WAITING_TO_SEND = "Send when this answer is done, or stop it.";
export const CORRECT_PLACEHOLDER = "Say what is wrong, for example: only this year";
export const WORKING = "Working";

export const boxPlaceholder = (connection: string, hasTurns: boolean): string =>
  hasTurns ? "Ask a follow-up" : `Ask about ${connection}`;

export const SUGGESTIONS = Object.freeze({
  contents: "What is in this database?",
  newest: (table: string): string => `Show the newest rows in ${table}`,
  health: "Is anything wrong with this server?",
});

/** The name of a menu while a question is answered: that one keeps what it was asked with. */
export const lockedWhileAnswered = (name: string): string => `${name}. You can change it when this answer is done.`;
export const permissionLocked = (permission: AgentPermission): string =>
  lockedWhileAnswered(PERMISSIONS[permission].name);

export function sendName(permission: AgentPermission): string {
  const { name } = PERMISSIONS[permission];
  return `Send, ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
}

export const readsUnavailable = (connection: string): string => `Reads are not available on ${connection}.`;
export const WRITES_AND_YOU_RUN = "The agent can write a query and you run it.";

const SENT: Readonly<Record<AgentPermission, string>> = {
  "read-data": "your questions, table and column names, and the rows it reads",
  "suggest-only": "your questions, table and column names",
  "server-activity": "your questions, and what the server reports about itself",
};

const SENT_WITH_COLUMN_VALUES =
  "your questions, table and column names, the values of columns that hold few different ones, and the rows it reads";

/**
 * What leaves for the model, said before the first question. `window` is null while nobody has read it, and
 * `sendsColumnValues` counts only for a question that may read data.
 */
export function dataNotice(
  model: string,
  permission: AgentPermission,
  window: ModelWindow | null,
  sendsColumnValues: boolean,
): string {
  const what = permission === "read-data" && sendsColumnValues ? SENT_WITH_COLUMN_VALUES : SENT[permission];
  const sent = `Sent to ${model}: ${what}.`;
  if (permission !== "read-data" || window === null) return sent;
  return window.basis === "served" && window.setting === undefined
    ? `${sent} Its window is ${figure(window.total)} tokens, read from the model server.`
    : `${sent} ${windowSentence(window)}`;
}

const WORKING_LINES: Readonly<Record<Exclude<AgentWorkingStep["kind"], "looking-up" | "values">, string>> = {
  window: "Loading the model to read its window.",
  schema: "Reading the schema.",
  query: "Running a query.",
  plan: "Reading the query plan.",
  activity: "Reading the server's activity.",
  retrying: "The query failed, trying again.",
  shortening: "Shortening earlier messages.",
  answer: "Writing the answer.",
  waiting: "Waiting for the model.",
};

export function workingLine(step: AgentWorkingStep): string {
  if (step.kind === "looking-up") return step.table === null ? "Looking up names." : `Looking up ${step.table}.`;
  if (step.kind === "values") return `Checking the values${step.table === null ? "" : ` in ${step.table}`}.`;
  return WORKING_LINES[step.kind];
}

/** What a step of each kind is called: while it works, once it is done, and as the subject of what went wrong. */
const READS: Readonly<Record<AgentTurnResultKind, { doing: string; done: string; name: string }>> = {
  query: { doing: "Running a query", done: "Ran a query", name: "A query" },
  plan: { doing: "Reading a query plan", done: "Read a query plan", name: "A query plan" },
  values: { doing: "Checking the values", done: "Checked the values", name: "A check of the values" },
  activity: {
    doing: "Reading the server's activity",
    done: "Read the server's activity",
    name: "A reading of the server's activity",
  },
  reading: { doing: "Reading the server", done: "Read the server", name: "A reading of the server" },
  schema: { doing: "Reading the schema", done: "Read the schema", name: "A reading of the schema" },
};

type ReadStep = Extract<AgentTurnStep, { kind: "read" }>;

function readLine({ of, table, words, outcome, result, elapsedMs }: ReadStep): string {
  const { doing, done, name } = READS[of];
  switch (outcome) {
    case "working":
      return doing;
    case "unfinished":
      return `${name} did not finish`;
    case "failed":
      return after(`${name} failed`, elapsedMs);
    case "not-sent":
      return `${name} was not sent`;
    case "refused":
      return `Studio did not allow ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
    case "done": {
      const what = words ?? (table === null ? done : `${done} in ${table}`);
      return after(of === "query" && result !== null ? `${what}, ${counted(result.rowCount, "row")}` : what, elapsedMs);
    }
  }
}

/** One line of the opened summary. */
export function stepLine(step: AgentTurnStep, noun: AgentInventoryNoun): string {
  switch (step.kind) {
    case "schema":
      return `Read the names of ${counted(step.objectCount, noun.singular, noun.plural)}`;
    case "schema-left-out":
      return `Did not read ${step.container === null ? "" : `${nameTheModelWrote(step.container)}: `}${step.kinds.map(kindCount).join(", ")}`;
    case "schema-read-in-part":
      return `Read ${figure(step.held.held)} of ${step.held.atLeast === true ? "" : "the "}${kindCount(step.held)}${step.container === null ? "" : ` of ${nameTheModelWrote(step.container)}`}`;
    case "schema-left-out-more":
      return `Did not read ${listed(step.counts.map((count) => levelCount(count, step.named)))}`;
    case "schema-more-in-part":
      return `Read ${levelCount(step.count, true)} in part`;
    case "schema-columns-left-out":
      return `Did not read the columns of ${counted(step.objectCount, noun.singular, noun.plural)}`;
    case "schema-reading-ended":
      return `The reading ended after ${waitedSeconds(step.afterMs)}`;
    case "schema-unread":
      return "The schema could not be read";
    case "column-values-unread":
      return "The values of columns could not be read, so the model worked without them";
    case "schema-part-unread":
      return `Could not read ${step.part}`;
    case "read":
      return readLine(step);
    case "noted":
      return step.headline;
    case "plans-compared":
      return "Compared two estimated query plans";
    case "looked-up":
      return step.total === null
        ? `Looked up ${counted(step.tables, noun.singular, noun.plural)}`
        : `Looked up ${figure(step.tables)} of ${counted(step.total, noun.singular, noun.plural)}`;
    case "text":
      return "Said before it went on";
  }
}

/** How full the model's window was. A window nobody stated is not named, and an estimate is called one. */
export function modelLine({ id, used }: AgentTurnModel): string {
  if (used === null) return `Model: ${id}`;
  const { usedTokens, windowTokens, measured } = used;
  const share = `${figure(usedTokens)}${windowTokens === undefined ? "" : ` of ${figure(windowTokens)}`} tokens`;
  return measured ? `Model: ${id}, used ${share}` : `Model: ${id}, used about ${share}, by Studio's estimate`;
}

/** The name of a step's Show, which many steps of one fold have. */
export const showName = (line: string): string => `${BUTTONS.show}: ${line}`;

export const EARLIER_ROWS =
  "The model has the earlier questions, answers and queries, and may have rows of their results.";
export const EARLIER_NOT_SENT = "Earlier questions are not sent to the model on this server.";
export const EARLIER_OTHER_DATABASE =
  "The connection reads another database now, so the model did not get the earlier questions.";
export const EARLIER_UNREAD = "The earlier questions could not be read, so the model did not get them.";
export const EARLIER_SHORTENED = "Earlier messages were shortened for the model. You still see all.";

type Summarised = Pick<AgentTurn, "state" | "steps" | "queryCount" | "tables" | "durationMs" | "noun">;

/** The one line under an answer. Only what was recorded as read is counted. */
export function summaryLine({ state, steps, queryCount, tables, durationMs, noun }: Summarised): string {
  const queries = counted(queryCount, "query", "queries");
  if (state === "stopped") {
    return `${queryCount === 0 ? "Stopped" : `Stopped after ${queries}`}. Nothing was changed.`;
  }
  if (queryCount > 0) {
    const on = tables === null || tables.length === 0 ? "" : ` on ${shortList(tables)}`;
    return after(`Ran ${queries}${on}`, durationMs);
  }
  const failed = steps.filter(isFailedQuery).length;
  if (failed > 0) return after(`${counted(failed, "query", "queries")} failed`, durationMs);
  const other = steps.find((step): step is ReadStep => step.kind === "read" && step.outcome === "done");
  if (other !== undefined) return after(READS[other.of].done, durationMs);
  return steps.some((step) => step.kind === "schema")
    ? after(`Read ${noun.singular} and column names`, durationMs)
    : after("Nothing was read", durationMs);
}

export const answerReady = (rows: number | null): string =>
  rows === null ? "Answer ready" : `Answer ready, ${counted(rows, "row")}`;

export function rowCount(shown: number, total: number): string {
  if (total === 0) return "The query ran and found no rows.";
  return shown < total ? `${figure(shown)} of ${figure(total)} rows shown` : counted(total, "row");
}

export const showAllRows = (total: number): string => `Show all ${counted(total, "row")}`;

export const showAllColumns = (total: number): string => `Show all ${counted(total, "column")}`;

/** The columns a narrow card leaves out, by name, so that nobody takes the ones it shows for all. */
export const moreColumns = (names: readonly string[]): string =>
  `${counted(names.length, "more column")}: ${names.length > 4 ? shortList(names) : names.join(", ")}`;

/** What a card of rows is called to somebody who does not see its frame. */
export const RESULT_NAME = "Result";
export const ROWS_NOT_HELD = "The rows are no longer held.";
export const READING_ROWS = "Reading the rows.";
export const ROWS_UNREADABLE = "The rows could not be read.";

export const readAgainAt = (time: string): string => `Read again at ${time}. They may differ from the answer above.`;

/** Over the rows in the bottom panel: whose they are, and whether they are still those of the answer. */
export const gridBar = (question: string, readAgain: boolean): string =>
  readAgain
    ? `Rows read again for "${question}". Read-only.`
    : `Rows from the agent's answer to "${question}". Read-only.`;

export const QUERY_HEADINGS: Readonly<Record<AgentQueryEffect, string>> = {
  read: "Query",
  change: "Changes data. Not run.",
  unknown: "May change data. Not run.",
};

export const changeBody = (connection: string): string =>
  `The agent cannot run this. Open it in a new tab, check it, and run it there on ${connection}.`;

/** The accessible name of "Open in new tab", which says what the heading says to somebody who reads the button alone. */
export const OPEN_NAMES: Readonly<Record<AgentQueryEffect, string>> = {
  read: BUTTONS.openInNewTab,
  change: `${BUTTONS.openInNewTab}. This query changes data.`,
  unknown: `${BUTTONS.openInNewTab}. This query may change data.`,
};

export const REFUSED_BY_ENGINE_CHECK = "The check of this database refuses the query:";

/** A name the model wrote or the database holds, which can hold a comma, a whole sentence or a character nobody sees. */
export const nameTheModelWrote = (name: string): string =>
  nameForPrompt(name).replace(/\p{Cf}/gu, (hidden) => `\\u{${hidden.codePointAt(0)?.toString(16)}}`);

/** "5,200 tables", in the engine's own word for them. */
const kindCount = ({ count, atLeast, label, labelPlural }: AgentLeftOutKind): string =>
  count === undefined
    ? `${labelPlural.toLowerCase()} that were not counted`
    : `${atLeast === true ? "at least " : ""}${counted(count, label.toLowerCase(), labelPlural.toLowerCase())}`;

const levelCount = ({ count, label, labelPlural }: AgentLeftOutCount, more: boolean): string =>
  counted(count, `${more ? "more " : ""}${label.toLowerCase()}`, `${more ? "more " : ""}${labelPlural.toLowerCase()}`);

type LimitedTo = readonly (readonly string[])[];

const didNotFit = (onlyIn: LimitedTo | undefined): string =>
  `${onlyIn === undefined ? "This database" : "What this question covers"} did not fit into one reading, so the model did not get`;

/**
 * What a person can do about it, in the engine's own word. A question that covers one schema alone cannot cover fewer,
 * and an engine without a level has nothing to choose.
 */
function chooseUnderTheBox(level: LevelWords | undefined, onlyIn: LimitedTo | undefined, coversMore: boolean): string {
  if (level === undefined || (onlyIn !== undefined && !coversMore)) return "";
  const noun = level.labelPlural.toLowerCase();
  return ` Choose ${onlyIn === undefined ? `the ${noun} you need` : `fewer ${noun}`} under the question box.`;
}

/**
 * Whether a limited question covers more than one schema, as far as its reading tells: more than one was chosen, or
 * what was left out lies in the chosen one and is not it.
 */
function coversMoreThanOne(onlyIn: LimitedTo, { containers, notReached = [] }: AgentInventoryLeftOut): boolean {
  if (onlyIn.length > 1) return true;
  const chosen = onlyIn[0].join(".");
  const count = notReached.reduce((sum, level) => sum + level.count, containers.length);
  return count > 1 || containers.some(({ container }) => container !== chosen);
}

/**
 * What the model did not get of a database: at most three names, how many more there are, and the columns. One sentence
 * for a database that is too large and one whose reading took too long, because one reading can be both.
 */
function leftOutSentence({
  leftOut,
  noun,
  onlyIn: chosen,
}: Extract<AgentTurnFact, { kind: "schema-left-out" }>): string {
  const { containers, level, columnsOf } = leftOut;
  const start = didNotFit(chosen);
  if (level === undefined && leavesNamesOut(leftOut)) return `${start} all of it.`;
  const names = containers
    .slice(0, 3)
    .flatMap(({ container, kinds }) =>
      container === undefined ? [] : `${isHeldInPart({ kinds }) ? "part of " : ""}${nameTheModelWrote(container)}`,
    );
  const isNamed = names.length > 0;
  const { whole, inPart } = leftOutCounts(leftOut, 3);
  const isSame = ({ label }: AgentLeftOutCount): boolean => isNamed && label === level?.label;
  return `${start} ${listed([
    ...names,
    ...whole.filter(isSame).map(({ count }) => `${figure(count)} more`),
    ...(inPart === undefined ? [] : [`part of ${figure(inPart.count)} more`]),
    ...whole.filter((count) => !isSame(count)).map((count) => levelCount(count, isNamed)),
    ...(columnsOf === undefined ? [] : [`the columns of ${counted(columnsOf, noun.singular, noun.plural)}`]),
  ])}.${chooseUnderTheBox(level, chosen, chosen !== undefined && coversMoreThanOne(chosen, leftOut))}`;
}

/** Of a schema that was too large to be read at all. All of an upper one, as a database, covers what it holds. */
function tooLargeSentence({ levels, onlyIn: chosen }: Extract<AgentTurnFact, { kind: "schema-too-large" }>): string {
  const coversMore = chosen !== undefined && (chosen.length > 1 || chosen[0].length < levels.length);
  return `${didNotFit(chosen)} its schema.${chooseUnderTheBox(levels.at(-1), chosen, coversMore)}`;
}

/** A level of an engine's containers in its own words: "Schema", "Schemas". */
interface LevelWords {
  readonly label: string;
  readonly labelPlural: string;
}

/** At most three names, and how many more there are. */
export const threeNames = (names: readonly string[]): string =>
  `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${figure(names.length - 3)} more` : ""}`;
export const wholeOf = (name: string): string => `all of ${name}`;
export const onlyIn = (names: string, above: string): string => `${names} in ${above}`;

/** What stands under a question that was limited. */
export const onlyThese = (names: string): string => `Only ${names}`;
/** Of an attached object the question does not cover, and the button that lets it cover the schema it is in. */
export const outsideTheChoice = (name: string, container: string): string =>
  `${name} is in ${container}, which your question does not cover.`;
export const alsoCover = (container: string): string => `Add ${container}`;

/** What a question that is not limited covers. */
export const everythingOf = ({ labelPlural }: LevelWords, reads: "all" | "default"): string =>
  reads === "all" ? `All ${labelPlural.toLowerCase()}` : `Default ${labelPlural.toLowerCase()} only`;
export const choiceOf = ({ label, labelPlural }: LevelWords, count: number, names: string): string =>
  `${count === 1 ? label : labelPlural}: ${names}`;

/** The texts of the dialog that schemas are chosen in, in the engine's own words for its levels, outermost first. */
export interface ChooserWords {
  readonly title: string;
  readonly about: string;
  readonly search: string;
  readonly isDefault: string;
  readonly notFound: string;
  readonly noMatch: string;
  /** Of the list at a level: that it is being read, that it could not be, and that nothing is in it. */
  readonly reading: (level: number) => string;
  readonly failed: (level: number) => string;
  readonly empty: (level: number) => string;
  /** The name of the button that shows what is in `name`. */
  readonly below: (name: string) => string;
  readonly holds: (count: number) => string;
  readonly chosen: (count: number) => string;
  readonly shown: (drawn: number, total: number) => string;
  readonly full: (most: number) => string;
  readonly lookIn: (count: number) => string;
  readonly lookingIn: (count: number) => string;
  readonly unreadable: (count: number) => string;
}

export function chooserWords(levels: readonly LevelWords[]): ChooserWords {
  const words = levels.map(({ label, labelPlural }) => [label.toLowerCase(), labelPlural.toLowerCase()] as const);
  const [upper, upperPlural] = words[0];
  const [deepest, deepestPlural] = words[words.length - 1];
  return {
    title: `${levels[levels.length - 1].labelPlural} to ask about`,
    about:
      "From the next question on, the agent is given only the tables of what you choose. What it may read at all is decided by the database.",
    search: `Search ${listed(words.map(([, plural]) => plural))}`,
    isDefault: "default",
    notFound: "not found",
    noMatch: "No name here has this text.",
    reading: (level) => `Reading the ${words[level][1]}.`,
    failed: (level) => `The ${words[level][1]} could not be listed.`,
    empty: (level) => `The agent sees no ${words[level][1]} here.`,
    below: (name) => `${levels[levels.length - 1].labelPlural} in ${name}`,
    holds: (count) => counted(count, deepest, deepestPlural),
    chosen: (count) => `${figure(count)} chosen`,
    shown: (drawn, total) => `${figure(drawn)} of ${figure(total)} are shown. Search to find the others.`,
    full: (most) => `You can choose at most ${figure(most)}.`,
    lookIn: (count) => `Look in ${counted(count, `more ${upper}`, `more ${upperPlural}`)}`,
    lookingIn: (count) => `Looking in ${counted(count, `more ${upper}`, `more ${upperPlural}`)}.`,
    unreadable: (count) => `${counted(count, upper, upperPlural)} could not be read.`,
  };
}

/** "1,000 tables, 40 views", null where nothing of it was counted. An empty one says so in its first kind. */
export function containerHolds(counts: AgentContainerCounts): string | null {
  if ("failure" in counts) return null;
  const known = counts.kinds.filter(({ count }) => count !== undefined);
  const some = known.filter(({ count }) => count !== 0);
  return known.length === 0 ? null : (some.length === 0 ? known.slice(0, 1) : some).map(kindCount).join(", ");
}

/** The line that says why some rows have no number, or none where each has one. `refused` ended the counting. */
export function uncounted(
  counts: readonly AgentContainerCounts[],
  refused: { readonly sentence: string | null } | null,
): readonly string[] {
  const without = counts.filter((each) => containerHolds(each) === null);
  if (without.length === 0 && refused === null) return [];
  const failure = without.flatMap((each) => ("failure" in each ? [each.failure] : [])).at(0);
  const reason = failure ?? refused?.sentence ?? null;
  return [reason === null ? "Some were not counted." : `Some were not counted: ${reason}`];
}

export const replaced = (tab: string): string => `Replaced in ${tab}. Undo brings the old text back.`;
export const alreadyThere = (tab: string): string => `${tab} already has this text.`;
export const changedSince = (tab: string): string =>
  `${tab} has changed since you asked, so nothing was replaced. Open the query in a new tab instead.`;

export const NOTHING_ATTACHED = "Nothing was attached";
export const TOO_MANY_ATTACHED = `A question can carry ${AGENT_MAX_ATTACHMENTS} things. Remove one to attach another.`;

export const REPLY_CUT = "The answer was cut at the model's limit.";

export function factSentence(fact: AgentTurnFact): string {
  switch (fact.kind) {
    case "no-query":
      return "No query was run for this answer.";
    case "earlier-rows":
      return `These rows are from an earlier question.${fact.queried ? "" : " No new query was run."}`;
    case "query-failed":
      return `${fact.count === 1 ? "The query" : `All ${figure(fact.count)} queries`} failed, so this answer read no rows.`;
    case "row-limit":
      return `${counted(fact.rowCount, "row")} is the most the agent reads at once. There may be more.`;
    case "part-read":
      return `The model read ${figure(fact.shown)} of these ${counted(fact.rowCount, "row")}.`;
    case "unknown-result":
      return "The answer names a result that this conversation does not have.";
    case "reply-cut":
      return REPLY_CUT;
    case "schema-incomplete":
      return `Studio could not read ${fact.part} of this database.`;
    case "schema-left-out":
      return leftOutSentence(fact);
    case "schema-too-large":
      return tooLargeSentence(fact);
    case "names-compared":
      return "Not run. Names were compared with the schema.";
    case "not-checked":
      return "Not run. Studio cannot check this query.";
    case "not-run":
      return "Not run.";
    case "outside-names":
      return `It names ${shortList(fact.names.map(nameTheModelWrote))}, which this question did not cover.`;
    case "unknown-names":
      return `${fact.inPart === true ? "Not in the part of the schema that was read" : "Not found in your schema"}: ${fact.names.map(nameTheModelWrote).join(", ")}.`;
  }
}

export const RECONNECTING = "The connection to Studio was cut, trying again.";
export const READING_CONVERSATION = "Reading the conversation.";

/** Why there is no database to ask about. */
export const NO_CONNECTION = "Choose a connection to ask about it.";
export const notOnServer = (connection: string): string =>
  `The server does not have ${connection} as it is in this browser, so the agent cannot open it. It works on the connections that the server lists itself.`;
export const serverSettingsUnread = (connection: string): string =>
  `The server could not read its own connections, so the agent cannot open one. Nothing is wrong with ${connection}. The server log has the cause.`;
/** Stands in a sentence for a connection whose name nobody knows any more. */
export const ITS_CONNECTION = "the connection";
export const GOES_TO_UNREAD = "Your next question still goes to this conversation.";
export const PERSON_UNREAD = "Studio could not read who is signed in, so nothing can be sent. Reload the page.";
export const CONNECTION_GONE =
  "The connection of this conversation is no longer here. You can only read the conversation.";

export const WINDOW_UNREADABLE = "The context window could not be read.";
export const READING_WINDOW = "Reading the window again.";

/** The day of a conversation, as "Continues the conversation of" and the headings of the list say it. */
export function dayName(atMs: number, nowMs: number): string {
  const day = new Date(atMs);
  const now = new Date(nowMs);
  if (day.toDateString() === now.toDateString()) return HISTORY.today;
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day.toDateString() === before.toDateString()) return HISTORY.yesterday;
  const year = day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const };
  return day.toLocaleDateString("en-US", { month: "long", day: "numeric", ...year });
}

/** Where the model is asked, for an administrator. */
export const askedAt = (model: string, address: string): string => `Studio asks ${model} at ${address}.`;

export const HISTORY = Object.freeze({
  title: "Conversations",
  find: "Find",
  today: "Today",
  yesterday: "Yesterday",
  working: WORKING,
  failed: "Failed",
  empty: "No conversations yet.",
  emptyHere: "No conversations about this database yet.",
  others: "Other databases",
  older: "Older conversations are not listed.",
  connectionGone: "connection no longer here",
  gone: "This conversation is no longer on this server.",
  noMatch: "No question here has these words.",
  reading: "Reading the conversations.",
  unread: "The conversations could not be read.",
});

/** What stands under a conversation in the list. `about` is null where the heading says which database it is. */
export const conversationLine = (about: string | null, questions: number, time: string): string =>
  `${about === null ? "" : `${about}, `}${counted(questions, "question")}, ${time}`;

export const continuesDay = (day: string): string =>
  `Continues the conversation of ${day === HISTORY.yesterday ? "yesterday" : day}.`;
/** A connection, and which of its databases where it reaches a whole server. */
export const placeName = (connection: string, database: string | undefined): string =>
  database === undefined ? connection : `${connection}, database ${database}`;
export const aboutClosed = (place: string): string => `This conversation is about ${place}, which is not open.`;
export const namesNoDatabase = (connection: string, open?: string): string =>
  `This conversation names no database. ${BUTTONS.new} starts one about ${placeName(connection, open)}.`;
/** Why a conversation about another database than the open one, `open`, is not opened. */
export const transactionOpenOn = (open: string): string =>
  `A transaction is open on ${open}. Commit or roll it back, then open this conversation.`;
export const rowsNotAppliedOn = (open: string): string =>
  `Rows you changed on ${open} are not applied yet. Apply or discard them, then open this conversation.`;

export const withAttachments = (places: readonly string[]): string => `with ${listed(places)}`;

/**
 * What the agent's panel asks the server and what it takes from the answers (#3891): a conversation, the list of them,
 * a question, its entries while it is answered, and Stop. A refusal comes back as the failure the panel shows.
 */
import { AGENT_MAX_ATTACHED_CHARACTERS, type AgentAttachment } from "@/lib/agent/attachments";
import { AGENT_MAX_OBJECTIVE_LENGTH } from "@/lib/agent/execution-policy";
import type { AgentColumnValuesRequest } from "@/lib/agent/column-values-request";
import type { AgentContainerCounts, AgentContainerListing } from "@/lib/agent/container-lists";
import type { AgentConversationItem, AgentConversationTurn, AgentConversationView } from "@/lib/agent/conversations";
import type { AgentPermission } from "@/lib/agent/types";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { appFetch } from "@/lib/config/base-path";
import { isRecord } from "@/lib/is-record";
import type { ContainerChoice } from "./chosen-containers";
import { describeFailure, refusedWithStatus } from "./failure-copy";
import { parseLedgerLine } from "./timeline";
import type { AgentFailureCause, AgentTurnFailure } from "./turn-types";
import { isNoteLine, type TurnEntry } from "./turn-notes";

/** The database a conversation is about: a connection the server opens, and the one of its databases where it has many. */
export interface ConversationPlace {
  readonly connectionId: string;
  readonly catalog?: string;
}

export const samePlace = (one: ConversationPlace | null, other: ConversationPlace | null): boolean =>
  one?.connectionId === other?.connectionId && one?.catalog === other?.catalog;

/** Whether `after` is `before` with its database named, which a connection that reaches a whole server learns later. */
export const nowNamed = (before: ConversationPlace | null, after: ConversationPlace | null): boolean =>
  before !== null && before.catalog === undefined && before.connectionId === after?.connectionId;

export type Answer<Value> = { readonly value: Value } | { readonly refusal: AgentTurnFailure };

export const failureOfCause = (cause: AgentFailureCause, sentence: string | null = null): AgentTurnFailure => ({
  cause,
  tokens: null,
  sentence,
  packageSentence: null,
  modelError: null,
});

/** The characters of an attachment that the server holds against its bound (`lib/agent/attachment-request.ts`). */
const attachedCharacters = (attachment: AgentAttachment): number => {
  switch (attachment.kind) {
    case "editor-text":
      return attachment.text.length;
    case "query-error":
      return attachment.statement.length + attachment.message.length;
    case "result":
      return attachment.statement.length;
    case "object":
      return 0;
  }
};

export const isTooLong = (question: string, attachments: readonly AgentAttachment[]): boolean =>
  question.length > AGENT_MAX_OBJECTIVE_LENGTH ||
  attachments.some((attachment) => attachedCharacters(attachment) > AGENT_MAX_ATTACHED_CHARACTERS);

const MODEL_REFUSED = 422;

/**
 * The refusals that say the same of every request, whatever it asked for. Each keeps its own words: the conversation is
 * not gone, and pressing Stop again does not help.
 */
const OF_EVERY_REQUEST: ReadonlySet<AgentFailureCause> = new Set(["session-ended", "agent-off", "model-not-set-up"]);

const isOfEveryRequest = ({ cause }: AgentTurnFailure): boolean => OF_EVERY_REQUEST.has(cause);

/** What a refusal says where no answer stands, or null where the server gave no reason. */
export const sentenceOf = (refusal: AgentTurnFailure): string | null =>
  isOfEveryRequest(refusal) ? describeFailure(refusal, { connection: "", model: "" }).sentence : refusal.sentence;

/** What a refusal says. A code this build does not know is not interpreted: the server's own sentence is shown. */
function refusalOf(status: number, body: unknown): AgentTurnFailure {
  const { code, error, refused, disproved, workingRunId } = isRecord(body) ? body : {};
  const sentence = typeof error === "string" && error.trim() !== "" ? error : null;
  if (status === 401 && code === ApiErrorCode.AUTH_REQUIRED) return failureOfCause("session-ended");
  if (status === 404 && code === ApiErrorCode.AGENT_OFF) return failureOfCause("agent-off");
  if (status === 404 && code === ApiErrorCode.LLM_UNCONFIGURED) return failureOfCause("model-not-set-up");
  if (status === 413) return failureOfCause("question-too-long");
  if (status === 409 && typeof workingRunId === "string") return failureOfCause("another-question");
  if (status === 429 && code === ApiErrorCode.RATE_LIMITED) return failureOfCause("asked-too-often", sentence);
  if (status === 429) return failureOfCause("model-rate-limited");
  if (status === MODEL_REFUSED) {
    const streams = !(Array.isArray(disproved) && disproved.includes("streaming"));
    return failureOfCause(streams ? "model-cannot-read" : "model-cannot-stream");
  }
  if (refused === "engine-unsupported" || refused === "read-roots-required") return failureOfCause(refused);
  if (refused === "containers-not-listed") return failureOfCause(refused, sentence);
  return failureOfCause("refused", sentence ?? refusedWithStatus(status));
}

export interface Refused {
  readonly refusal: AgentTurnFailure;
  /** Null for a request that never arrived. */
  readonly status: number | null;
}

/** Asks the server and reads its JSON. A request that never arrives is a refusal too; an aborted one is thrown. */
export async function answered(path: string, init: RequestInit = {}): Promise<{ readonly value: unknown } | Refused> {
  let response: Response;
  try {
    response = await appFetch(path, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    return { refusal: failureOfCause("studio-unreachable"), status: null };
  }
  const { status } = response;
  const body: unknown = await response.json().catch(() => null);
  return response.ok ? { value: body } : { refusal: refusalOf(status, body), status };
}

const isServedTurn = (value: unknown): value is AgentConversationTurn =>
  isRecord(value) &&
  typeof value.runId === "string" &&
  typeof value.question === "string" &&
  typeof value.askedAtMs === "number" &&
  Array.isArray(value.attachments) &&
  Array.isArray(value.events);

const isServedConversation = (value: unknown): value is AgentConversationView =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.connectionId === "string" &&
  Array.isArray(value.turns) &&
  value.turns.length > 0 &&
  value.turns.every(isServedTurn);

export async function readConversation(id: string, signal?: AbortSignal): Promise<Answer<AgentConversationView>> {
  const answer = await answered(`/api/agent/conversations/${encodeURIComponent(id)}`, { signal });
  if ("refusal" in answer) {
    if (isOfEveryRequest(answer.refusal)) return answer;
    if (answer.status === 404) return { refusal: failureOfCause("conversation-gone") };
    const cause = answer.status === 409 ? "conversation-of-another-version" : "conversation-not-read";
    return { refusal: failureOfCause(cause, answer.refusal.sentence) };
  }
  return isServedConversation(answer.value)
    ? { value: answer.value }
    : { refusal: failureOfCause("conversation-not-read") };
}

const isConversationItem = (value: unknown): value is AgentConversationItem =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.connectionId === "string" &&
  (value.catalog === undefined || typeof value.catalog === "string") &&
  typeof value.question === "string" &&
  typeof value.questionCount === "number" &&
  typeof value.updatedAtMs === "number" &&
  typeof value.state === "string";

export interface ConversationPage {
  readonly conversations: readonly AgentConversationItem[];
  readonly nextCursor: string | null;
}

/** Which conversations are listed: all of them, or those about `place`, or those about every other database. */
export type WantedConversations = "all" | { readonly place: ConversationPlace; readonly others: boolean };

/** One page of the person's conversations. An item of another shape is left out and the rest stay. */
export async function listConversations(
  wanted: WantedConversations,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<Answer<ConversationPage>> {
  const query = new URLSearchParams({
    ...(wanted === "all" ? {} : { ...wanted.place, ...(wanted.others ? { others: "true" } : {}) }),
    ...(cursor === null ? {} : { cursor }),
  });
  const answer = await answered(`/api/agent/conversations${query.size === 0 ? "" : `?${query}`}`, { signal });
  if ("refusal" in answer) return answer;
  const { conversations, nextCursor } = isRecord(answer.value) ? answer.value : {};
  return {
    value: {
      conversations: Array.isArray(conversations) ? conversations.filter(isConversationItem) : [],
      nextCursor: typeof nextCursor === "string" ? nextCursor : null,
    },
  };
}

export interface AskedQuestion {
  readonly question: string;
  readonly permission: AgentPermission;
  readonly attachments: readonly AgentAttachment[];
}

/** A question with what it is limited to, which the store knows for every way of asking. */
export interface SentQuestion extends AskedQuestion {
  readonly containers: ContainerChoice;
}

/**
 * Sends a question and answers with the id of its run. Without `conversationId` it starts a conversation. Only a
 * question that may read data asks for `columnValues`.
 */
export async function askQuestion(
  { question, permission, attachments, containers }: SentQuestion,
  place: ConversationPlace,
  conversationId: string | null,
  columnValues: AgentColumnValuesRequest | null,
): Promise<Answer<string>> {
  const answer = await answered("/api/agent/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      permission,
      objective: question,
      ...(attachments.length === 0 ? {} : { attachments }),
      ...(containers === null ? {} : { containers }),
      ...place,
      ...(conversationId === null ? {} : { conversationId }),
      ...(permission === "read-data" && columnValues !== null ? { columnValues } : {}),
    }),
  });
  if ("refusal" in answer) {
    // A connection that is gone is a 404 too, so the conversation itself says which of the two it is.
    const read = answer.status === 404 && conversationId !== null ? await readConversation(conversationId) : answer;
    return "refusal" in read && read.refusal.cause === "conversation-gone" ? { refusal: read.refusal } : answer;
  }
  const runId = isRecord(answer.value) ? answer.value.runId : undefined;
  return typeof runId === "string" ? { value: runId } : { refusal: failureOfCause("internal") };
}

/** Asks one of the two routes of the lists about `place`, and answers the list it holds under `name`. */
async function listOf<Item>(
  path: string,
  name: string,
  body: ConversationPlace & Record<string, unknown>,
  signal: AbortSignal,
): Promise<Answer<readonly Item[]>> {
  const answer = await answered(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if ("refusal" in answer) return answer;
  const list = isRecord(answer.value) ? answer.value[name] : undefined;
  return Array.isArray(list) ? { value: list as Item[] } : { refusal: failureOfCause("internal") };
}

/** What a question on `place` can be limited to: below each of `parents`, or the top level for null. */
export const listContainers = (
  place: ConversationPlace,
  parents: readonly (readonly string[])[] | null,
  signal: AbortSignal,
): Promise<Answer<readonly AgentContainerListing[]>> =>
  listOf("/api/agent/containers", "listings", { ...place, ...(parents === null ? {} : { parents }) }, signal);

/** How many tables and views each of `containers` holds. */
export const countContainers = (
  place: ConversationPlace,
  containers: readonly (readonly string[])[],
  signal: AbortSignal,
): Promise<Answer<readonly AgentContainerCounts[]>> =>
  listOf("/api/agent/containers/counts", "counts", { ...place, containers }, signal);

/** Asks for the answer to stop, and says why that was refused, or null. */
export async function askToStop(runId: string): Promise<AgentTurnFailure | null> {
  const answer = await answered(`/api/agent/runs/${encodeURIComponent(runId)}`, { method: "DELETE" });
  if ("value" in answer) return null;
  return isOfEveryRequest(answer.refusal) ? answer.refusal : failureOfCause("stop-refused");
}

function parseLine(line: string): TurnEntry | null {
  const entry = parseLedgerLine(line);
  if (entry !== null) return entry;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (isNoteLine(parsed)) return parsed as TurnEntry;
  if (typeof parsed.turn !== "number") return null;
  if (parsed.kind === "answer-text" && typeof parsed.text === "string") return parsed as TurnEntry;
  return parsed.kind === "answer-text-end" ? (parsed as TurnEntry) : null;
}

/** The entries of a run as they arrive, from its first one. A line nobody can read costs only itself. */
export async function* entriesOf(runId: string, signal: AbortSignal): AsyncGenerator<readonly TurnEntry[]> {
  const response = await appFetch(`/api/agent/runs/${encodeURIComponent(runId)}/stream`, { signal });
  if (!response.ok || response.body === null) throw new Error(`the entries were answered ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const parsed = (lines: readonly string[]) => lines.map(parseLine).filter((entry) => entry !== null);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    yield parsed(lines);
  }
  // The last line need not end with a newline.
  yield parsed([pending + decoder.decode()]);
}

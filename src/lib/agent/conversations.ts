/**
 * A person's conversations, put together from the history index and the ledgers of their runs (#3890).
 *
 * There is no conversation record: a conversation is its runs, and its id is the id of the first one. The index names
 * them and each run's own ledger says what happened, so a finished question is listed from the index alone and only a
 * question without an end has its ledger read.
 */
import type { AgentAttachment } from "./attachments";
import type { AgentHistoryQuery, AgentIndexedQuestion } from "./history";
import { conversationDatabase, latestAtMs } from "./history";
import { lastResultNumber, numberedEvents } from "./result-ids";
import { answerTextOf } from "./run-answer";
import { type AgentQuestionStanding, isWorking, stateOfEnding, stateOfRun } from "./run-state";
import { type AgentRunLedgerView, type AgentRunStore, AgentRunUnavailableError } from "./run-store";
import type { AgentChosenContainers, AgentPermission, AgentRunEvent, AgentRunNote, AgentRunRecord } from "./types";

/** One conversation of the list. `state` is that of its last question. */
export interface AgentConversationItem extends AgentQuestionStanding {
  readonly id: string;
  readonly connectionId: string;
  /** Its database where the connection reaches a whole server, absent where only an earlier Studio recorded it. */
  readonly catalog?: string;
  /** The first question, which is the conversation's title. */
  readonly question: string;
  readonly questionCount: number;
  readonly updatedAtMs: number;
}

export interface AgentConversationPage {
  readonly conversations: readonly AgentConversationItem[];
  readonly nextCursor: string | null;
}

/** One question of a conversation and everything the run recorded for it. */
export interface AgentConversationTurn extends AgentQuestionStanding {
  readonly runId: string;
  readonly question: string;
  /** What the person attached to it. Empty also where this Studio cannot read the run. */
  readonly attachments: readonly AgentAttachment[];
  /** The containers the question was limited to. Absent where it was not limited, and where the run cannot be read. */
  readonly containers?: AgentChosenContainers["containers"];
  /** Null where the question was opened by mode and workflow, or by a Studio whose run this one cannot read. */
  readonly permission: AgentPermission | null;
  readonly askedAtMs: number;
  /** The run's entries, a capture's objects counted and not listed. */
  readonly events: readonly AgentRunEvent[];
  /** What the person was told of the work beside those entries, placed among them by its time (`AgentRunNote`). */
  readonly notes: readonly AgentRunNote[];
  /** The answer in words, null where the run wrote none. */
  readonly answerText: string | null;
  /**
   * How many earlier questions the model did not get in full: some shortened, older ones counted in one line. Absent
   * where it got all of them, and where the run has not ended or recorded nothing about it.
   */
  readonly earlierShortened?: number;
}

export interface AgentConversationView {
  readonly id: string;
  readonly connectionId: string;
  readonly catalog?: string;
  /** The permission the last question was asked with. */
  readonly permission: AgentPermission | null;
  readonly turns: readonly AgentConversationTurn[];
}

/** What a further question of a conversation is held to, and what it continues. */
export interface AgentConversationHead {
  readonly connectionId: string;
  readonly catalog?: string;
  /** The question that is still being answered. */
  readonly workingRunId: string | null;
  /** The last question's run, however it ended. Null where this Studio cannot read it. */
  readonly last: AgentRunRecord | null;
}

/** A run of the index as its ledger tells it: read, held by a Studio that has its vocabulary, or not there. */
type LedgerReading =
  | { readonly kind: "read"; readonly view: AgentRunLedgerView }
  | { readonly kind: "unavailable"; readonly sentence: string }
  | { readonly kind: "none" };

/**
 * The run's ledger, held to the actor its header names: the index is a list of pointers, and the ledger is what says
 * whose run it is.
 */
async function readRun(store: AgentRunStore, sessionId: string, runId: string): Promise<LedgerReading> {
  try {
    const view = await store.readCounted(runId);
    return view === null || view.record.actor.sessionId !== sessionId ? { kind: "none" } : { kind: "read", view };
  } catch (error) {
    if (!(error instanceof AgentRunUnavailableError)) throw error;
    return error.actor.sessionId === sessionId
      ? { kind: "unavailable", sentence: error.refusal.sentence }
      : { kind: "none" };
  }
}

/** Where an indexed question stands, null where it was indexed and its run was never opened. */
async function standingOf(
  store: AgentRunStore,
  sessionId: string,
  question: AgentIndexedQuestion,
  nowMs: number,
): Promise<AgentQuestionStanding | null> {
  if (question.status !== null) return { state: stateOfEnding(question.status, question.answered) };
  const run = await readRun(store, sessionId, question.runId);
  if (run.kind === "none") return null;
  return run.kind === "read" ? stateOfRun(run.view, nowMs) : { state: "failed", stateReason: run.sentence };
}

/** One page of the actor's conversations, newest first. */
export async function listConversationStates(
  store: AgentRunStore,
  sessionId: string,
  options: AgentHistoryQuery,
  nowMs: number,
): Promise<AgentConversationPage> {
  const page = await store.listIndexedConversations(sessionId, options);
  const conversations: AgentConversationItem[] = [];
  for (const conversation of page.conversations) {
    const questions: { readonly question: AgentIndexedQuestion; readonly standing: AgentQuestionStanding }[] = [];
    for (const question of conversation.steps) {
      const standing = await standingOf(store, sessionId, question, nowMs);
      if (standing !== null) questions.push({ question, standing });
    }
    const [first] = questions;
    const last = questions.at(-1);
    if (first === undefined || last === undefined) continue;
    conversations.push({
      id: conversation.threadId,
      ...conversationDatabase(conversation),
      ...last.standing,
      question: first.question.objective,
      questionCount: questions.length,
      updatedAtMs: latestAtMs(conversation),
    });
  }
  return { conversations, nextCursor: page.nextCursor };
}

/** How many earlier questions the run's last request did not hold in full, as its ending recorded it. */
function earlierShortenedOf(events: readonly AgentRunEvent[]): number | undefined {
  const ending = events.findLast((event) => event.kind === "run-finished");
  return ending?.kind === "run-finished" ? ending.contextUse?.earlierShortened : undefined;
}

/**
 * One conversation of the actor's with its turns, oldest first. Null where the actor has none of that id: the id of
 * another person's conversation and an id nobody has are the same answer, because only the actor's own index is read.
 */
export async function readConversation(
  store: AgentRunStore,
  sessionId: string,
  conversationId: string,
  nowMs: number,
): Promise<AgentConversationView | null> {
  const indexed = await store.indexedConversation(sessionId, conversationId);
  if (indexed === null) return null;

  const turns: AgentConversationTurn[] = [];
  let about: Pick<AgentConversationView, "connectionId" | "catalog"> | null = null;
  // The highest result number up to and including each run, so a run is numbered after the one its header continues,
  // as `AgentRunService` numbers it, without reading that one again.
  const highest = new Map<string, number>();
  for (const { runId, objective, createdAtMs, connectionId } of indexed.steps) {
    const run = await readRun(store, sessionId, runId);
    if (run.kind === "none") continue;
    if (run.kind === "unavailable") {
      about ??= conversationDatabase(indexed);
      turns.push({
        runId,
        question: objective,
        attachments: [],
        permission: null,
        askedAtMs: createdAtMs,
        state: "failed",
        stateReason: run.sentence,
        events: [],
        notes: [],
        answerText: null,
      });
      continue;
    }
    const { record } = run.view;
    const before = highest.get(record.thread.steps.at(-1)?.runId ?? "") ?? 0;
    const events = numberedEvents(record.events, before);
    highest.set(runId, lastResultNumber(events) ?? before);
    const earlierShortened = earlierShortenedOf(events);
    about ??= { connectionId, ...(record.catalog === undefined ? {} : { catalog: record.catalog }) };
    turns.push({
      runId,
      question: record.objective,
      attachments: record.attachments ?? [],
      ...(record.chosen === undefined ? {} : { containers: record.chosen.containers }),
      permission: record.permission ?? null,
      askedAtMs: record.createdAtMs,
      ...stateOfRun(run.view, nowMs),
      events,
      // oxlint-disable-next-line no-await-in-loop -- one run at a time, so a long conversation is never in memory whole.
      notes: await store.readNotes(runId),
      answerText: answerTextOf(events),
      ...(earlierShortened === undefined ? {} : { earlierShortened }),
    });
  }
  const last = turns.at(-1);
  return about === null || last === undefined
    ? null
    : { id: conversationId, ...about, permission: last.permission, turns };
}

/**
 * Where the next question of a conversation of the actor's stands. Null as `readConversation` answers null, and for its
 * reason. Read from the last question back, and only as far as an answer needs: a finished question can neither be
 * working nor change what a later one says.
 */
export async function readConversationHead(
  store: AgentRunStore,
  sessionId: string,
  conversationId: string,
  nowMs: number,
): Promise<AgentConversationHead | null> {
  const indexed = await store.indexedConversation(sessionId, conversationId);
  if (indexed === null) return null;

  /** Undefined until a question with a run is met, null where this Studio cannot read that run. */
  let last: AgentRunRecord | null | undefined;
  /** The nearest question to the end that can be read, which says what database the conversation is about. */
  let about: AgentRunRecord | null = null;
  let workingRunId: string | null = null;
  let connectionId = "";
  for (const question of indexed.steps.toReversed()) {
    if (question.status !== null && about !== null) continue;
    const run = await readRun(store, sessionId, question.runId);
    if (run.kind === "none") continue;
    connectionId = question.connectionId;
    const record = run.kind === "read" ? run.view.record : null;
    if (last === undefined) last = record;
    about ??= record;
    if (run.kind === "read" && isWorking(run.view, nowMs)) workingRunId ??= question.runId;
  }
  if (last === undefined) return null;
  // Where this Studio can read none of the runs, the index still says what they were asked on.
  const catalog = about === null ? conversationDatabase(indexed).catalog : about.catalog;
  return {
    connectionId,
    ...(catalog === undefined ? {} : { catalog }),
    workingRunId,
    last,
  };
}

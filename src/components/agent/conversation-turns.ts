/** The questions of the open conversation as the store holds them, and as the panel is shown them (#3891). */
import type { AgentConversationTurn } from "@/lib/agent/conversations";
import type { AgentAttachment } from "@/lib/agent/attachments";
import type { AgentTurn, AgentTurnFailure } from "./turn-types";
import type { ConversationPlace, SentQuestion } from "./conversation-wire";
import { foldTurn, type TurnReading } from "./fold-turn";
import { servedEntries, type TurnEntry } from "./turn-notes";

/**
 * What the model was given of the questions before this one. `unknown` is a question that was read again, because the
 * server's conversation does not say it yet, and then nothing is said.
 */
export type EarlierQuestions = "none" | "sent" | "not-sent" | "repointed" | "unread" | "unknown";

export interface ShownTurn {
  readonly turn: AgentTurn;
  readonly earlier: EarlierQuestions;
  /** What the question carried, for asking it again. */
  readonly attached: readonly AgentAttachment[];
  /** On this browser's clock: when the question was asked, and when something of it arrived last. */
  readonly startedAtMs: number;
  readonly newsAtMs: number;
  /** The answer ended while the page was open, so its end is news. */
  readonly endedHere: boolean;
}

export interface ConversationShown {
  /** Null while the conversation has no question yet. */
  readonly id: string | null;
  /** What the conversation is about. It differs from the open connection for one that History opened. */
  readonly place: ConversationPlace | null;
  readonly opening: boolean;
  readonly turns: readonly ShownTurn[];
  /** A question is on its way and has no run yet. */
  readonly sending: boolean;
  /** Stop was asked for and the answer has not ended. */
  readonly stopping: boolean;
  /** The entries stopped arriving and are being asked for again. */
  readonly reconnecting: boolean;
  /** Why the last thing the person did was not done. */
  readonly trouble: AgentTurnFailure | null;
}

export const NOTHING_SHOWN: ConversationShown = Object.freeze({
  id: null,
  place: null,
  opening: false,
  turns: [],
  sending: false,
  stopping: false,
  reconnecting: false,
  trouble: null,
});

/** How many events a list of entries holds, and how many lines beside them, which are the notes and the answer's text. */
function measure(entries: readonly TurnEntry[]): { readonly events: number; readonly beside: number } {
  const events = entries.filter(({ kind }) => kind === "event").length;
  return { events, beside: entries.length - events };
}

function earlierIn(entries: readonly TurnEntry[]): EarlierQuestions | null {
  const header = entries.find((entry) => entry.kind === "run-opened");
  if (header?.kind !== "run-opened") return null;
  switch (header.thread?.declined) {
    case "disabled":
      return "not-sent";
    case "repointed":
      return "repointed";
    case "error":
    case "unavailable":
      return "unread";
    case undefined:
      return (header.thread?.steps.length ?? 0) > 0 ? "sent" : "none";
  }
}

/** One question, whose entries grow while it is answered. */
export class HeldTurn {
  readonly startedAtMs: number;
  private readonly source: AgentConversationTurn;
  private readonly first: boolean;
  /** The entries that are shown, and those of the stream that is being read, which begins at the run's first one. */
  private known: readonly TurnEntry[];
  private arriving: TurnEntry[] = [];
  private newsAtMs: number;
  private workedHere = false;
  private shown: ShownTurn | null = null;

  constructor(served: AgentConversationTurn, first: boolean, nowMs: number) {
    this.source = served;
    this.first = first;
    this.known = servedEntries(served);
    // The server's clock can be ahead of this one, and a question has not been asked in the future.
    this.startedAtMs = Math.min(served.askedAtMs, nowMs);
    this.newsAtMs = nowMs;
  }

  get runId(): string {
    return this.source.runId;
  }

  /** A new reading of the run's entries begins, from the first one. What is shown stays until it has come as far. */
  restart(): void {
    this.arriving = [];
  }

  /** Takes what arrived. Answers whether it is more than was known. */
  take(entries: readonly TurnEntry[], nowMs: number): boolean {
    if (entries.length === 0) return false;
    this.arriving.push(...entries);
    const [known, arrived] = [measure(this.known), measure(this.arriving)];
    if (arrived.events < known.events || arrived.beside < known.beside) return false;
    if (arrived.events === known.events && arrived.beside === known.beside) return false;
    this.known = [...this.arriving];
    this.newsAtMs = nowMs;
    this.shown = null;
    return true;
  }

  show(reading: TurnReading): ShownTurn {
    if (this.shown !== null) return this.shown;
    const turn = foldTurn({ ...this.source, entries: this.known }, reading);
    if (turn.state === "working") this.workedHere = true;
    this.shown = {
      turn,
      earlier: this.first ? "none" : (earlierIn(this.known) ?? "unknown"),
      attached: this.source.attachments,
      startedAtMs: this.startedAtMs,
      newsAtMs: this.newsAtMs,
      endedHere: turn.state !== "working" && this.workedHere,
    };
    return this.shown;
  }

  /** The same question as the server tells it now. What arrived meanwhile stays where it is more. */
  reread(served: AgentConversationTurn, first: boolean, nowMs: number): HeldTurn {
    const next = new HeldTurn(served, first, nowMs);
    next.workedHere = this.workedHere;
    next.newsAtMs = this.newsAtMs;
    if (served.state === "working" && measure(this.known).events >= served.events.length) next.known = this.known;
    return next;
  }
}

/** A question the server just took, which has nothing recorded yet. */
export const askedTurn = (
  { question, attachments, permission, containers }: SentQuestion,
  runId: string,
  first: boolean,
  askedAtMs: number,
): HeldTurn =>
  new HeldTurn(
    {
      ...(containers === null ? {} : { containers }),
      runId,
      question,
      attachments,
      permission,
      askedAtMs,
      state: "working",
      events: [],
      notes: [],
      answerText: null,
    },
    first,
    askedAtMs,
  );

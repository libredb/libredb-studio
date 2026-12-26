/**
 * The open conversation: its questions, the one being answered, and what the person can do with them (#3891).
 *
 * The server's record is the conversation. This store reads it, follows the entries of a question that is being
 * answered, and keeps nothing the server does not have but the question that is not sent yet. It is no React state,
 * because the shell holds it above the panel and the sheet: text arrives four times a second, only the panel draws it.
 */
import type { AgentConversationView } from "@/lib/agent/conversations";
import { AGENT_MAX_ATTACHMENTS, type AgentAttachment } from "@/lib/agent/attachments";
import type { AgentColumnValuesRequest } from "@/lib/agent/column-values-request";
import type { AgentPermission } from "@/lib/agent/types";
import { isOwnConnectionId } from "@/lib/own-connections/vocabulary";
import type { StorageFlushResult } from "@/hooks/use-storage-sync";
import {
  ChosenPermissions,
  type Draft,
  draftKey,
  Drafts,
  EMPTY_DRAFT,
  Listeners,
  rememberConversation,
  rememberedConversation,
} from "./conversation-memory";
import { askedTurn, type ConversationShown, HeldTurn, NOTHING_SHOWN } from "./conversation-turns";
import {
  type AskedQuestion,
  askQuestion,
  askToStop,
  type ConversationPlace,
  entriesOf,
  failureOfCause,
  isTooLong,
  nowNamed,
  readConversation,
  samePlace,
} from "./conversation-wire";
import type { TurnReading } from "./fold-turn";
import type { AgentTurnFailure } from "./turn-types";
import { isSameSource } from "./turn-attachments";

/** What the shell tells the conversation. */
export interface ConversationSettings {
  /** Who is signed in, null until that is known: then nothing is remembered. */
  readonly person: string | null;
  /** The database a new question is about, null while there is none that the server can open. */
  readonly place: ConversationPlace | null;
  /** Sends this browser's pending changes to the server, which opens its own copy of a person's connection. */
  readonly saveOwnConnections: () => Promise<StorageFlushResult>;
  /** What a question on `place` asks for of the values of columns, null for none. Read as each question is sent. */
  readonly columnValues: () => AgentColumnValuesRequest | null;
  readonly readingOf: (connectionId: string) => TurnReading;
}

/** How often in a row the entries are asked for again without a new one before the panel says that they are lost. */
const FRUITLESS_READINGS_MAX = 3;

export class ConversationStore {
  private shown: ConversationShown = NOTHING_SHOWN;
  private turns: HeldTurn[] = [];
  /** The conversation the next question goes on with. It is none after the server no longer has the one shown. */
  private continues: string | null = null;
  /** Ends the reading and the following of the conversation on the screen. */
  private visit = new AbortController();
  /** The latest following of a question, with the visit it belongs to, or null once nothing brings its entries. */
  private following: { readonly visit: AbortSignal } | null = null;
  private mounted = false;
  private readonly listeners = new Listeners();
  private readonly drafts = new Drafts();
  private readonly permissions = new ChosenPermissions();

  constructor(
    private settings: ConversationSettings,
    private readonly pauseMs = 1_000,
  ) {}

  readonly subscribe = this.listeners.subscribe;

  readonly snapshot = (): ConversationShown => this.shown;

  /** The panel's shell is on the page. Answers what ends it. */
  readonly mount = (): (() => void) => {
    this.mounted = true;
    this.openRemembered();
    return () => {
      this.mounted = false;
      this.visit.abort();
    };
  };

  /** Takes what the shell says now, and moves to another database's conversation where it is another one. */
  use(settings: ConversationSettings): void {
    const before = this.settings;
    this.settings = settings;
    if (!this.mounted) return;
    const moved = !samePlace(before.place, settings.place);
    const nowKnown = moved ? nowNamed(before.place, settings.place) : before.person !== settings.person;
    if (nowKnown && this.shown.id === null && !this.shown.sending) this.keepingWhatIsTyped(() => this.openRemembered());
    else if (moved) this.openRemembered();
    if (before.person !== settings.person) this.drafts.tell();
  }

  /** What is typed while it is not known yet which conversation is open goes with the one that opens. */
  private keepingWhatIsTyped(open: () => void): void {
    const typed = this.draft();
    this.writeDraft(EMPTY_DRAFT);
    open();
    this.writeDraft(typed.text === "" && typed.attachments.length === 0 ? this.draft() : typed);
  }

  private change(next: Partial<ConversationShown>): void {
    this.shown = { ...this.shown, ...next };
    this.listeners.tell();
    this.drafts.tell();
  }

  /** Leaves what is on the screen, and answers the signal of what comes next. */
  private leave(next: Partial<ConversationShown>): AbortSignal {
    this.visit.abort();
    this.visit = new AbortController();
    this.turns = [];
    this.continues = null;
    this.change({ ...NOTHING_SHOWN, place: this.settings.place, ...next });
    return this.visit.signal;
  }

  private openRemembered(): void {
    const { person, place } = this.settings;
    const id = place === null ? null : rememberedConversation(person, place);
    const signal = this.leave({ id, opening: id !== null });
    if (id !== null) void this.readOpen(id, signal);
  }

  /** Reads the conversation of this id into the screen it already has. */
  private async readOpen(id: string, signal: AbortSignal): Promise<void> {
    const answer = await readConversation(id, signal).catch(() => null);
    if (signal.aborted || answer === null) return;
    if ("refusal" in answer) {
      this.notRead(answer.refusal);
      return;
    }
    this.take(answer.value);
  }

  private notRead(trouble: AgentTurnFailure): void {
    if (trouble.cause !== "conversation-gone") {
      // A new conversation starts only when the person asks for one, so the next question still goes to this one.
      this.continues = this.shown.id;
      this.change({ opening: false, trouble });
      return;
    }
    this.continues = null;
    if (this.shown.place !== null) rememberConversation(this.settings.person, this.shown.place, null);
    // Its answers stay on the screen where there are some; the next question takes their place.
    this.keepingWhatIsTyped(() => this.change({ id: null, opening: false, trouble }));
  }

  /** Shows what the server has of the conversation, and follows the question that is being answered. */
  private take(served: AgentConversationView, trouble: AgentTurnFailure | null = null): void {
    const { id, connectionId, catalog } = served;
    const nowMs = Date.now();
    this.turns = served.turns.map((turn, index) => {
      const held = this.turns.find(({ runId }) => runId === turn.runId);
      return held === undefined ? new HeldTurn(turn, index === 0, nowMs) : held.reread(turn, index === 0, nowMs);
    });
    this.continues = id;
    const place = catalog === undefined ? { connectionId } : { connectionId, catalog };
    if (samePlace(place, this.settings.place)) rememberConversation(this.settings.person, place, id);
    this.draw({ id, place, opening: false, trouble });
    this.turns.forEach((turn, index) => {
      if (this.shown.turns[index].turn.state === "working") void this.follow(turn.runId, this.visit.signal);
    });
  }

  /** Folds the questions again, each only where something of it arrived. */
  private draw(next: Partial<ConversationShown> = {}): void {
    const place = next.place ?? this.shown.place;
    const reading = place === null ? {} : this.settings.readingOf(place.connectionId);
    const turns = this.turns.map((turn) => turn.show(reading));
    const works = turns.at(-1)?.turn.state === "working";
    this.change({ turns, ...(works ? {} : { stopping: false, reconnecting: false }), ...next });
  }

  private works(runId: string): boolean {
    return this.shown.turns.some(({ turn }) => turn.runId === runId && turn.state === "working");
  }

  /**
   * Follows a question to its end. Where the entries stop before that, the conversation is read again, which is how an
   * answer that ended meanwhile arrives, and followed again while the question is still being answered.
   */
  private async follow(runId: string, signal: AbortSignal): Promise<void> {
    // An object of its own, since the stream of an earlier question of the same visit may end after this one began.
    const following = { visit: signal };
    this.following = following;
    await this.followToItsEnd(runId, signal);
    if (this.following === following) this.following = null;
  }

  private async followToItsEnd(runId: string, signal: AbortSignal): Promise<void> {
    let fruitless = 0;
    while (fruitless < FRUITLESS_READINGS_MAX) {
      if (await this.readEntries(runId, signal)) fruitless = 0;
      if (signal.aborted || !this.works(runId)) return;
      fruitless += 1;
      this.change({ reconnecting: true });
      await new Promise((resolve) => setTimeout(resolve, this.pauseMs * (fruitless - 1)));
      if (signal.aborted) return;
      const answer = await readConversation(this.shown.id ?? runId, signal).catch(() => null);
      if (signal.aborted || answer === null) return;
      if ("refusal" in answer) {
        if (answer.refusal.cause === "conversation-not-read") continue;
        this.change({ reconnecting: false, trouble: answer.refusal });
        return;
      }
      const index = answer.value.turns.findIndex((turn) => turn.runId === runId);
      const served = answer.value.turns[index];
      if (served === undefined) break;
      this.turns = this.turns.map((turn) =>
        turn.runId === runId ? turn.reread(served, index === 0, Date.now()) : turn,
      );
      this.draw();
      if (!this.works(runId)) return;
    }
    this.change({ reconnecting: false, trouble: failureOfCause("answer-lost") });
  }

  /** Reads the entries until they stop, and answers whether one of them was new. */
  private async readEntries(runId: string, signal: AbortSignal): Promise<boolean> {
    let news = false;
    const held = () => this.turns.find((turn) => turn.runId === runId);
    held()?.restart();
    try {
      for await (const arrived of entriesOf(runId, signal)) {
        if (signal.aborted) return news;
        if (held()?.take(arrived, Date.now()) !== true) continue;
        news = true;
        this.draw({ reconnecting: false });
      }
    } catch {
      // Cut: `follow` reads the conversation again and says so on the screen.
    }
    return news;
  }

  /** Sends a question, and answers whether the server took it. A refused one stays in the box. */
  async send(asked: AskedQuestion): Promise<boolean> {
    const { place, person, columnValues } = this.settings;
    const question = asked.question.trim();
    if (person === null || place === null || question === "" || this.isBusy() || !samePlace(place, this.shown.place))
      return false;
    if (isTooLong(question, asked.attachments)) return this.refuse(failureOfCause("question-too-long"));
    const conversationId = this.continues;
    // The box belongs to the conversation on the screen, also where that one could not be read.
    const key = draftKey(this.shown.id, place);
    const { signal } = this.visit;
    this.change({ sending: true, trouble: null });
    if (isOwnConnectionId(place.connectionId)) {
      const saved = await this.settings.saveOwnConnections();
      if (!saved.ok) return this.refuse(failureOfCause("not-saved", saved.error), signal);
    }
    const answer = await askQuestion({ ...asked, question }, place, conversationId, columnValues());
    if ("refusal" in answer) return this.refused(answer.refusal, conversationId, signal);

    const runId = answer.value;
    const id = conversationId ?? runId;
    // A page that was left meanwhile, by a sign-out too, writes nothing for the next person.
    if (!this.mounted) return true;
    const typed = this.drafts.read(person, key);
    this.drafts.write(person, key, EMPTY_DRAFT);
    // What was typed or attached while the question was on its way belongs to the next one.
    const attachments = typed.attachments.filter((attachment) => !asked.attachments.includes(attachment));
    if (typed.text.trim() !== question) this.drafts.write(person, draftKey(id, place), { ...typed, attachments });
    else if (attachments.length > 0) this.drafts.write(person, draftKey(id, place), { ...EMPTY_DRAFT, attachments });
    // The question belongs to the database it was asked on, also where the shell shows another one by now.
    rememberConversation(person, place, id);
    if (signal.aborted) return true;

    const nowMs = Date.now();
    if (conversationId === null) this.turns = [];
    const unread = conversationId !== null && this.turns.length === 0;
    this.turns.push(askedTurn({ ...asked, question }, runId, conversationId === null, nowMs));
    this.continues = id;
    this.draw({ id, place, sending: false });
    if (unread) void this.bringEarlier(id, runId, signal);
    else void this.follow(runId, signal);
    return true;
  }

  /** Reads what a conversation that could not be read holds beside its new question, whose answer is followed. */
  private async bringEarlier(id: string, runId: string, signal: AbortSignal): Promise<void> {
    const answer = await readConversation(id, signal).catch(() => null);
    if (signal.aborted || answer === null) return;
    if ("value" in answer) {
      this.take(answer.value);
      return;
    }
    this.change({ trouble: answer.refusal });
    await this.follow(runId, signal);
  }

  private isBusy(): boolean {
    return this.shown.sending || this.shown.opening || this.shown.turns.at(-1)?.turn.state === "working";
  }

  /** Says why the question was not sent, unless the person has gone to another conversation. */
  private refuse(trouble: AgentTurnFailure, signal = this.visit.signal): false {
    if (!signal.aborted) this.change({ sending: false, trouble });
    return false;
  }

  private async refused(refusal: AgentTurnFailure, conversationId: string | null, signal: AbortSignal): Promise<false> {
    if (signal.aborted) return false;
    if (refusal.cause === "another-question" && conversationId !== null) {
      // Another tab or browser asked it. Reading the conversation shows that question and follows its answer.
      const answer = await readConversation(conversationId, signal).catch(() => null);
      if (signal.aborted) return false;
      if (answer !== null && "value" in answer) this.take(answer.value, refusal);
      return this.refuse(refusal);
    }
    if (refusal.cause === "conversation-gone") this.notRead(refusal);
    return this.refuse(refusal);
  }

  /**
   * Asks the question that works to stop, once. Then the conversation is read again: the entries may have stopped
   * arriving before, and nothing else would show how the answer ended (`readStopped`).
   */
  async stop(): Promise<void> {
    const last = this.shown.turns.at(-1)?.turn;
    if (last?.state !== "working" || this.shown.stopping) return;
    const { signal } = this.visit;
    this.change({ stopping: true, trouble: null });
    const trouble = await askToStop(last.runId);
    if (signal.aborted) return;
    if (trouble !== null) this.change({ stopping: false, trouble });
    else if (this.works(last.runId)) void this.readStopped(last.runId, signal);
  }

  /**
   * Reads the conversation of a question that was asked to stop. The entries go on arriving meanwhile, so the end is
   * shown also where the server tells no conversation now: it does not while a setting of the model is not known.
   */
  private async readStopped(runId: string, signal: AbortSignal): Promise<void> {
    const answer = await readConversation(this.shown.id ?? runId, signal).catch(() => null);
    if (signal.aborted || answer === null || !this.works(runId)) return;
    if ("refusal" in answer) {
      const isArriving = this.following?.visit === signal;
      if (!isArriving || answer.refusal.cause !== "conversation-not-read") this.notRead(answer.refusal);
      return;
    }
    this.visit.abort();
    this.visit = new AbortController();
    this.change({ reconnecting: false });
    this.take(answer.value);
  }

  /** An empty conversation on the open database. The one that was open stays in History. */
  readonly startNew = (): void => {
    if (this.shown.sending) return;
    const { person, place } = this.settings;
    if (place !== null) rememberConversation(person, place, null);
    this.leave({});
  };

  /** Shows a conversation of the History, and answers why it cannot be shown, or null. The one shown stays until then. */
  async open(id: string, signal: AbortSignal): Promise<AgentTurnFailure | null> {
    const answer = await readConversation(id, signal);
    if ("refusal" in answer) return answer.refusal;
    this.leave({});
    this.take(answer.value);
    return null;
  }

  /** Opens this conversation again when its database is the open one, which the shell is about to make it. */
  readonly keepForItsPlace = (): void => {
    const { id, place } = this.shown;
    if (id !== null && place !== null) rememberConversation(this.settings.person, place, id);
  };

  /** Reads the conversation again, after it could not be read or its entries stopped arriving. */
  readonly readAgain = (): void => {
    const { id } = this.shown;
    if (id === null) return;
    this.visit.abort();
    this.visit = new AbortController();
    this.change({ opening: this.turns.length === 0, reconnecting: false, trouble: null });
    void this.readOpen(id, this.visit.signal);
  };

  readonly subscribeToDraft = this.drafts.subscribe;

  readonly draft = (): Draft => {
    const place = this.shown.place ?? this.settings.place;
    return place === null ? EMPTY_DRAFT : this.drafts.read(this.settings.person, draftKey(this.shown.id, place));
  };

  readonly writeDraft = (next: Partial<Draft>): void => {
    const place = this.shown.place ?? this.settings.place;
    if (place === null) return;
    this.drafts.write(this.settings.person, draftKey(this.shown.id, place), { ...this.draft(), ...next });
  };

  /** Whether it is known who asks. Before that neither their conversation nor what they allow is, so nothing is sent. */
  readonly knowsPerson = (): boolean => this.settings.person !== null;

  /** What the person lets the agent do on the open connection, null while they have not chosen. */
  readonly permission = (): AgentPermission | null => {
    const { person, place } = this.settings;
    return place === null ? null : this.permissions.read(person, place.connectionId);
  };

  readonly choose = (permission: AgentPermission): void => {
    const { person, place } = this.settings;
    if (place === null) return;
    this.permissions.write(person, place.connectionId, permission);
    this.drafts.tell();
  };

  /** Puts a question into the box, unless the person has written another one there. */
  readonly offer = (question: Partial<Draft>): void => {
    const { text, attachments } = this.draft();
    if (text.trim() === "" && attachments.length === 0) this.writeDraft(question);
  };

  /**
   * Attaches something to the next question on the open database, and answers whether there was room for it. The text of
   * one tab is attached once, as it is now.
   */
  readonly attach = (attachment: AgentAttachment): boolean => {
    this.openHere();
    const others = this.draft().attachments.filter((held) => !isSameSource(held, attachment));
    if (others.length >= AGENT_MAX_ATTACHMENTS) return false;
    this.writeDraft({ attachments: [...others, attachment] });
    return true;
  };

  /** Leaves a conversation about another database for the one of the open database. */
  readonly openHere = (): void => {
    const { place } = this.settings;
    if (!samePlace(this.shown.place ?? place, place)) this.openRemembered();
  };
}

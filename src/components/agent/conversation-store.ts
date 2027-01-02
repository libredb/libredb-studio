/**
 * The open conversation: its questions, the one being answered, and what the person can do with them (#3891).
 *
 * The server's record is the conversation. This store reads it, follows the entries of a question that is being
 * answered, and keeps nothing the server does not have but the question that is not sent yet. It is no React state,
 * because the shell holds it above the panel and the sheet: text arrives four times a second, only the panel draws it.
 */
import type { AgentConversationView } from "@/lib/agent/conversations";
import { AGENT_MAX_ATTACHMENTS, type AgentAttachment } from "@/lib/agent/attachments";
import type { AgentContainerCounts, AgentContainerListing } from "@/lib/agent/container-lists";
import type { AgentColumnValuesRequest } from "@/lib/agent/column-values-request";
import type { AgentPermission } from "@/lib/agent/types";
import { isOwnConnectionId, storedIdOf } from "@/lib/own-connections/vocabulary";
import { AGENT_CONTAINERS_KEY_PREFIX } from "@/lib/storage/local-storage";
import type { StorageFlushResult } from "@/hooks/use-storage-sync";
import type { ContainerChoice } from "./chosen-containers";
import {
  ChosenContainers,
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
  type Answer,
  type AskedQuestion,
  askQuestion,
  askToStop,
  type ConversationPlace,
  countContainers,
  entriesOf,
  failureOfCause,
  isTooLong,
  listContainers,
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
  /** The database that is open beside the panel, null while there is none that the server knows. */
  readonly place: ConversationPlace | null;
  /** Whether something can be asked there. */
  readonly asks: boolean;
  /**
   * Sends this browser's pending changes to the server, which opens its own copy of the connection with this stored id,
   * and answers the error when that one was not stored.
   */
  readonly saveOwnConnections: (connectionId: string) => Promise<StorageFlushResult>;
  /** What a question on `place` asks for of the values of columns, null for none. Read as each question is sent. */
  readonly columnValues: () => AgentColumnValuesRequest | null;
  /** How many levels of schemas or databases a question on `place` can be limited by, 0 where by none. */
  readonly containerLevels: number;
  readonly readingOf: (connectionId: string) => TurnReading;
}

/** How often in a row the entries are asked for again without a new one before the panel says that they are lost. */
const FRUITLESS_READINGS_MAX = 3;

/** The database a conversation the server told is about. */
const placeOf = ({ connectionId, catalog }: AgentConversationView): ConversationPlace =>
  catalog === undefined ? { connectionId } : { connectionId, catalog };

export class ConversationStore {
  private shown: ConversationShown = NOTHING_SHOWN;
  private turns: HeldTurn[] = [];
  /** The conversation the next question goes on with. It is none after the server no longer has the one shown. */
  private continues: string | null = null;
  /** Ends the reading and the following of the conversation on the screen. */
  private visit = new AbortController();
  /** The latest following of a question, with the visit it belongs to, or null once nothing brings its entries. */
  private following: { readonly visit: AbortSignal } | null = null;
  /** The conversation on the screen was chosen in History, so its database may only be about to open. */
  private picked = false;
  private mounted = false;
  private readonly listeners = new Listeners();
  private readonly drafts = new Drafts();
  private readonly permissions = new ChosenPermissions();
  private readonly chosen = new ChosenContainers();

  constructor(
    private settings: ConversationSettings,
    private readonly pauseMs = 1_000,
  ) {}

  readonly subscribe = this.listeners.subscribe;

  readonly snapshot = (): ConversationShown => this.shown;

  /** The panel's shell is on the page. Answers what ends it. */
  readonly mount = (): (() => void) => {
    this.mounted = true;
    window.addEventListener("storage", this.onOtherTab);
    this.openRemembered();
    return () => {
      this.mounted = false;
      window.removeEventListener("storage", this.onOtherTab);
      this.visit.abort();
    };
  };

  /** Another tab changed the choice, or cleared the store, and a question sends what stands there now. */
  private readonly onOtherTab = ({ key }: StorageEvent): void => {
    if (key === null || key.startsWith(AGENT_CONTAINERS_KEY_PREFIX)) this.drafts.tell();
  };

  /** Takes what the shell says now, and moves to another database's conversation where it is another one. */
  use(settings: ConversationSettings): void {
    const before = this.settings;
    this.settings = settings;
    if (!this.mounted) return;
    const moved = !samePlace(before.place, settings.place);
    if (moved && this.isArriving(before.place)) {
      this.rememberShown();
      this.drafts.tell();
      return;
    }
    const nowKnown = moved ? nowNamed(before.place, settings.place) : before.person !== settings.person;
    if (nowKnown && this.shown.id === null && !this.shown.sending) this.keepingWhatIsTyped(() => this.openRemembered());
    else if (moved) this.openRemembered();
    if (before.person !== settings.person) this.drafts.tell();
  }

  /**
   * Whether the change of the open database from `before` is the one that brings the database of the conversation picked
   * in History. A connection that reaches a whole server names its database a moment after it opened, and may name
   * another one: the conversation is then there to be read, until the next database is opened.
   */
  private isArriving(before: ConversationPlace | null): boolean {
    const { place } = this.settings;
    const about = this.shown.place;
    if (!this.picked || place === null || about?.connectionId !== place.connectionId) return false;
    return samePlace(about, place) || before?.connectionId !== place.connectionId || nowNamed(before, place);
  }

  /** The conversation on the screen is the one that opens with its database, once that is the open one. */
  private rememberShown(): void {
    const { person, place } = this.settings;
    if (place !== null && samePlace(this.shown.place, place)) rememberConversation(person, place, this.shown.id);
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
    this.picked = false;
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
    const { id } = served;
    const nowMs = Date.now();
    this.turns = served.turns.map((turn, index) => {
      const held = this.turns.find(({ runId }) => runId === turn.runId);
      return held === undefined ? new HeldTurn(turn, index === 0, nowMs) : held.reread(turn, index === 0, nowMs);
    });
    this.continues = id;
    const place = placeOf(served);
    this.draw({ id, place, opening: false, trouble });
    this.rememberShown();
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
    const { place, asks, person, columnValues } = this.settings;
    const question = asked.question.trim();
    if (person === null || place === null || !asks || question === "") return false;
    if (this.isBusy() || !samePlace(place, this.shown.place)) return false;
    if (isTooLong(question, asked.attachments)) return this.refuse(failureOfCause("question-too-long"));
    const conversationId = this.continues;
    // The box belongs to the conversation on the screen, also where that one could not be read.
    const key = draftKey(this.shown.id, place);
    const { signal } = this.visit;
    // The server's activity has no schemas.
    const containers = asked.permission === "server-activity" ? null : this.containers();
    const sent = { ...asked, question, containers };
    this.change({ sending: true, trouble: null });
    const unsaved = await this.saveFirst(place);
    if (unsaved !== null) return this.refuse(unsaved, signal);
    const answer = await askQuestion(sent, place, conversationId, columnValues());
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
    this.turns.push(askedTurn(sent, runId, conversationId === null, nowMs));
    this.continues = id;
    this.draw({ id, place, sending: false });
    if (unread) void this.bringEarlier(id, runId, signal);
    else void this.follow(runId, signal);
    return true;
  }

  /** Saves a person's own connection, which the server opens from its own copy, or answers why it could not. */
  private async saveFirst(place: ConversationPlace): Promise<AgentTurnFailure | null> {
    if (!isOwnConnectionId(place.connectionId)) return null;
    const saved = await this.settings.saveOwnConnections(storedIdOf(place.connectionId));
    return saved.ok ? null : failureOfCause("not-saved", saved.error);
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

  /**
   * Shows a conversation of the History, and answers why it cannot be shown, or null. The one shown stays until then.
   * Where it is about another database than the open one, `openPlace` opens that, or answers why the open one has to
   * stay. A reading that was given up is thrown.
   */
  async open(
    id: string,
    openPlace: (place: ConversationPlace) => string | null,
    signal: AbortSignal,
  ): Promise<AgentTurnFailure | null> {
    const answer = await readConversation(id, signal);
    signal.throwIfAborted();
    if ("refusal" in answer) return answer.refusal;
    const place = placeOf(answer.value);
    const refusal = samePlace(place, this.settings.place) ? null : openPlace(place);
    if (refusal !== null) return failureOfCause("refused", refusal);
    this.leave({});
    this.picked = true;
    this.take(answer.value);
    return null;
  }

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

  /** What the questions on the open database are limited to, null for no limit. */
  readonly containers = (): ContainerChoice => {
    const { person, place, containerLevels } = this.settings;
    if (place === null) return null;
    const choice = this.chosen.read(person, place);
    // Another engine may stand behind the connection since the choice was made.
    return choice?.every(({ length }) => length <= containerLevels) ? choice : null;
  };

  readonly chooseContainers = (choice: ContainerChoice): void => {
    const { person, place } = this.settings;
    if (place === null) return;
    this.chosen.write(person, place, choice);
    // The refusal was about the choice before this one.
    if (this.shown.trouble?.cause === "containers-not-listed") this.change({ trouble: null });
    else this.drafts.tell();
  };

  /** What a question on the open database can be limited to: below each of `parents`, or the top level for null. */
  readonly listContainers = (
    parents: readonly (readonly string[])[] | null,
    signal: AbortSignal,
  ): Promise<Answer<readonly AgentContainerListing[]>> =>
    this.readHere((place) => listContainers(place, parents, signal), signal);

  readonly countContainers = (
    containers: readonly (readonly string[])[],
    signal: AbortSignal,
  ): Promise<Answer<readonly AgentContainerCounts[]>> =>
    this.readHere((place) => countContainers(place, containers, signal), signal);

  private async readHere<Value>(
    read: (place: ConversationPlace) => Promise<Answer<Value>>,
    signal: AbortSignal,
  ): Promise<Answer<Value>> {
    const { place } = this.settings;
    if (place === null) throw new Error("no database is open whose schemas could be listed");
    const unsaved = await this.saveFirst(place);
    signal.throwIfAborted();
    return unsaved === null ? read(place) : { refusal: unsaved };
  }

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

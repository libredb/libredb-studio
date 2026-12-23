/**
 * What the agent's panel sees and does of the editor beside it (#3892): what it would attach now, whether an answer can
 * take the place of what a question carried, and that one edit.
 *
 * It is no React state, because it changes with every keystroke and every move of the caret: only the button that says
 * something else then is drawn again.
 */
import {
  attachEditorText,
  type Attaching,
  editorTextPlace,
  isAttached,
  type SelectedText,
  type TabText,
} from "@/lib/agent/attach";
import type { AgentAttachment } from "@/lib/agent/attachments";
import { type AnswerLanguage, type Replacement, replacementOf } from "@/lib/agent/replacement";
import { tabTextHash } from "@/lib/agent/text-hash";
import type { TextRange } from "@/lib/editor/text-range";

export interface EditorTabs {
  /** The open query tabs of the open database, with their texts as they are now. */
  readonly tabs: readonly TabText[];
  /** The one in front, null where that is no query tab. */
  readonly front: TabText | null;
  /** What the open connection's engine says of its queries, null while there is none. */
  readonly language: AnswerLanguage | null;
}

/** The mounted editor and the shell around it. */
export interface EditorHands {
  readonly selection: () => SelectedText | null;
  /** The text the editor holds, empty before it is there. */
  readonly value: () => string;
  readonly replaceRange: (range: TextRange, text: string) => void;
  readonly bringToFront: (tabId: string) => void;
  /** Told how a press on "Replace" ended, with the name of the tab. */
  readonly onReplaced: (outcome: ReplaceOutcome, tab: string) => void;
}

/** `same` is an answer that has the very text of the tab. */
export type ReplaceOutcome = "replaced" | "same" | "changed";

interface Judged {
  readonly tab: TabText;
  readonly language: AnswerLanguage;
  readonly replacement: Replacement | null;
}

const isOfEditor = ({ kind }: AgentAttachment): boolean => kind === "editor-text" || kind === "query-error";

export class EditorDesk {
  private now: EditorTabs = { tabs: [], front: null, language: null };
  private readonly hands: EditorHands;
  private readonly listeners = new Set<() => void>();
  /**
   * What was said last of each question's attachments and of each answer to it, since "Ask again" leaves two answers to
   * one list. The same question gets the same object as long as nothing it was judged by has changed: React compares the
   * objects, and draws without end where each asking gives a new one.
   */
  private readonly judged = new WeakMap<readonly AgentAttachment[], Map<string, Judged>>();
  /** The edit that waits until its tab is in the editor. */
  private waiting: { readonly replacement: Replacement; readonly textHash: string } | null = null;

  constructor(hands: EditorHands) {
    this.hands = hands;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Takes the tabs as they are now. */
  use(now: EditorTabs): void {
    this.now = now;
    this.keepWaitingInFront();
    this.changed();
  }

  /** The editor is there, or its selection has moved. */
  readonly changed = (): void => {
    this.write();
    for (const listener of this.listeners) listener();
  };

  /** The place of what `attach` would add to `attached`, null where there is nothing to attach or it is there already. */
  readonly offered = (attached: readonly AgentAttachment[]): string | null => {
    const { front } = this.now;
    if (front === null) return null;
    const selection = this.hands.selection();
    return isAttached(front, selection, attached) ? null : editorTextPlace(front, selection);
  };

  readonly attach = (): Attaching => {
    const { front } = this.now;
    return front === null ? null : attachEditorText(front, this.hands.selection());
  };

  /** The whole text of the tab in front, whatever is selected in it. */
  readonly attachTab = (): Attaching => {
    const { front } = this.now;
    return front === null ? null : attachEditorText(front, null);
  };

  /** The edit that `answer` offers for what its question carried, as the tabs are now. */
  readonly replacement = (attached: readonly AgentAttachment[], answer: string): Replacement | null => {
    const { tabs, language } = this.now;
    const tab = tabs.find(({ id }) => attached.some((one) => isOfEditor(one) && "tab" in one && one.tab.id === id));
    if (tab === undefined || language === null) return null;
    const answers = this.judged.get(attached) ?? new Map<string, Judged>();
    const last = answers.get(answer);
    if (last?.language === language && last.tab.text === tab.text && last.tab.name === tab.name) {
      return last.replacement;
    }
    const replacement = replacementOf(attached, answer, [tab], language);
    this.judged.set(attached, answers.set(answer, { tab, language, replacement }));
    return replacement;
  };

  /** Writes the edit the button was drawn for, after its tab is in front, or says why it was not written. */
  readonly replace = (replacement: Replacement, attached: readonly AgentAttachment[], answer: string): void => {
    const tab = this.now.tabs.find(({ id }) => id === replacement.tab.id);
    const current = this.replacement(attached, answer);
    if (tab === undefined || current === null) {
      this.hands.onReplaced("changed", replacement.tab.name);
      return;
    }
    this.waiting = { replacement: current, textHash: tabTextHash(tab.text) };
    this.hands.bringToFront(tab.id);
    // The shell can refuse to change the tab.
    this.keepWaitingInFront();
    this.write();
  };

  /** Forgets the edit whose tab is not in front: the person went on to another one before the editor was there. */
  private keepWaitingInFront(): void {
    if (this.waiting?.replacement.tab.id !== this.now.front?.id) this.waiting = null;
  }

  private write(): void {
    if (this.waiting === null) return;
    const { replacement, textHash } = this.waiting;
    // The editor moves its caret as it takes the text of a tab, before the page says that the tab is in front.
    if (this.now.front?.id !== replacement.tab.id) return;
    const before = this.hands.value();
    // The editor is still loading, and says when it is there.
    if (before === "") return;
    this.waiting = null;
    // The text is compared once more with what the editor really holds, not with what the page was told of it.
    if (tabTextHash(before) !== textHash) {
      this.hands.onReplaced("changed", replacement.tab.name);
      return;
    }
    this.hands.replaceRange(replacement.range, replacement.text);
    this.hands.onReplaced(this.hands.value() === before ? "same" : "replaced", replacement.tab.name);
  }
}

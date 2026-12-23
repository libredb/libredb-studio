/**
 * The text of the model's turns while it is written, on a stream of the run beside its ledger (#3890).
 *
 * It is not a ledger event: the ledger says what happened, and a drive reasons from it. This stream only lets a person
 * read an answer as it comes, also after a reload. Every turn's text goes on it, because nobody can know at its first
 * word whether a turn is the answer; a turn that was not is ended with `final: false`.
 *
 * The text is scrubbed of the connection's secrets as every provider text is. A secret can fall on the border of two
 * batches, so as many characters as the longest secret has are held back until the turn ends, and the whole text of
 * the turn is looked at before each batch.
 */
import { type ProviderTextScrub, PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { holdsSecretForm, secretFreeLength } from "@/lib/db/utils/server-text";

export const AGENT_ANSWER_TEXT_STREAM_PREFIX = "agent-text-";

/** One line of the stream. `turn` counts the turns of the run that wrote text, over all its drives. */
export type AgentAnswerTextEntry =
  | { readonly kind: "answer-text"; readonly turn: number; readonly text: string }
  | { readonly kind: "answer-text-end"; readonly turn: number; readonly final: false };

/** A batch is written at this many characters, or this long after its first one, whichever comes first. */
const BATCH_CHARACTERS = 400;
const BATCH_MS = 250;

export class AnswerTextWriter {
  private readonly write: (entry: AgentAnswerTextEntry) => Promise<void>;
  private readonly scrub: ProviderTextScrub;
  private turn: number;
  /** The turn's text as the model wrote it, and how much of it has been handed to the store. */
  private raw = "";
  private released = 0;
  private withheld = false;
  /** Whether the stream holds text of the current turn that nothing has ended. */
  private open = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The writes of the turn, one after the other. Rejected from the first that failed. */
  private writes: Promise<void> = Promise.resolve();

  constructor(options: {
    readonly write: (entry: AgentAnswerTextEntry) => Promise<void>;
    readonly scrub: ProviderTextScrub;
    /** The highest turn an earlier drive of the run wrote, 0 where none did. */
    readonly lastTurn: number;
  }) {
    this.write = options.write;
    this.scrub = options.scrub;
    this.turn = options.lastTurn;
  }

  /**
   * Writes the text of one turn while `take` runs it. When this settles every character is stored, also where the turn
   * failed, and a turn that called a tool is ended as not the answer. A store that fails fails the turn.
   */
  async during<Turn extends { readonly toolCalls: readonly unknown[] }>(
    take: (onText: (delta: string) => void) => Promise<Turn>,
  ): Promise<Turn> {
    this.turn += 1;
    this.raw = "";
    this.released = 0;
    this.withheld = false;
    this.open = false;
    let turn: Turn;
    try {
      turn = await take((delta) => this.add(delta));
    } finally {
      this.release(this.raw.length);
      await this.writes;
    }
    if (turn.toolCalls.length > 0) await this.notTheAnswer();
    return turn;
  }

  /** Says that the last turn's text was not the answer. Nothing is written where it had none, or where it was said. */
  async notTheAnswer(): Promise<void> {
    if (!this.open) return;
    this.open = false;
    await this.write({ kind: "answer-text-end", turn: this.turn, final: false });
  }

  private add(delta: string): void {
    this.raw += delta;
    // The whole text of the turn is read again only once a batch can be full, not for every word of a long answer.
    if (this.raw.length - this.released >= BATCH_CHARACTERS) {
      const safe = secretFreeLength(this.raw, this.scrub.forms);
      if (safe - this.released >= BATCH_CHARACTERS) return this.release(safe);
    }
    this.timer ??= setTimeout(() => this.release(secretFreeLength(this.raw, this.scrub.forms)), BATCH_MS);
  }

  /** Hands the turn's text up to `end` to the store, or the scrub's sentence once the turn's text holds a secret. */
  private release(end: number): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.withheld || end <= this.released) return;
    this.withheld = holdsSecretForm(this.raw, this.scrub.forms);
    const text = this.withheld ? PROVIDER_TEXT_WITHHELD : this.raw.slice(this.released, end);
    this.released = end;
    this.open = true;
    const { turn } = this;
    this.writes = this.writes.then(() => this.write({ kind: "answer-text", turn, text }));
    // `during` awaits the writes when the turn ends. Until then a failed one must not count as unhandled.
    this.writes.catch(() => {});
  }
}

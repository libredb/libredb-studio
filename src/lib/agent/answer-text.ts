/**
 * The text of the model's turns while it is written, on a stream of the run beside its ledger (#3890).
 *
 * It is not a ledger event: the ledger says what happened, and a drive reasons from it. This stream only lets a person
 * read an answer as it comes, also after a reload. Every turn's text goes on it, because nobody can know at its first
 * word whether a turn is the answer; a turn that was not is ended with `final: false`.
 *
 * The text is scrubbed of the connection's secrets as every provider text is. A secret can fall on the border of two
 * batches, so an end that can be the beginning of one is held back until more of the text says that it is not, or the
 * turn ends (`secretFreeLength`), and the whole text of the turn is looked at before each batch. A turn that did not
 * end by itself can have been cut inside a secret, so what is held back of it is never written. The ledger records what
 * `during` gives it (`said`), so the two cannot differ.
 *
 * The notes on the work (`AgentRunNote`) are lines of the same stream.
 */
import {
  PROVIDER_TEXT_WITHHELD,
  type ProviderTextScrub,
  scrubProviderText,
  secretFreeLength,
} from "@/lib/db/operations/provider-text";
import type { AgentRunNote } from "./types";

export const AGENT_ANSWER_TEXT_STREAM_PREFIX = "agent-text-";

/** A line of the text itself. `turn` counts the turns of the run that wrote text, over all its drives. */
export type AgentAnswerTextEntry =
  | { readonly kind: "answer-text"; readonly turn: number; readonly text: string }
  | { readonly kind: "answer-text-end"; readonly turn: number; readonly final: false };

/** One line of the stream. A later release may add a kind; a reader leaves out what it does not know. */
export type AgentTextStreamLine = AgentAnswerTextEntry | AgentRunNote;

export function isAnswerText(line: AgentTextStreamLine): line is AgentAnswerTextEntry {
  return line.kind === "answer-text" || line.kind === "answer-text-end";
}

/** The endings that are the model's own. After every other one, and after none, the text may lack its end. */
const OWN_ENDINGS: ReadonlySet<string | null> = new Set(["stop", "tool-calls"]);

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
   * Writes the text of one turn while `take` runs it, and answers the turn with its text as it may be shown and recorded
   * (`said`). When this settles all of that is stored, also where the turn failed, and a turn that called a tool is ended
   * as not the answer. A store that fails fails the turn.
   */
  async during<Turn extends { readonly toolCalls: readonly unknown[]; readonly finishReason: string | null }>(
    take: (onText: (delta: string) => void) => Promise<Turn>,
  ): Promise<Turn & { readonly said: string }> {
    this.turn += 1;
    this.raw = "";
    this.released = 0;
    this.withheld = false;
    this.open = false;
    let turn: Turn;
    let whole = false;
    try {
      turn = await take((delta) => this.add(delta));
      whole = OWN_ENDINGS.has(turn.finishReason);
    } finally {
      this.release(whole ? this.raw.length : secretFreeLength(this.scrub, this.raw));
      await this.writes;
    }
    if (turn.toolCalls.length > 0) await this.notTheAnswer();
    return { ...turn, said: this.withheld ? PROVIDER_TEXT_WITHHELD : this.raw.slice(0, this.released) };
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
      const safe = secretFreeLength(this.scrub, this.raw);
      if (safe - this.released >= BATCH_CHARACTERS) return this.release(safe);
    }
    this.timer ??= setTimeout(() => this.release(secretFreeLength(this.scrub, this.raw)), BATCH_MS);
  }

  /** Hands the turn's text up to `end` to the store, or the scrub's sentence once the turn's text holds a secret. */
  private release(end: number): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.withheld || end <= this.released) return;
    const scrubbed = scrubProviderText(this.scrub, this.raw);
    this.withheld = scrubbed !== this.raw;
    const text = this.withheld ? scrubbed : this.raw.slice(this.released, end);
    this.released = end;
    this.open = true;
    const { turn } = this;
    this.writes = this.writes.then(() => this.write({ kind: "answer-text", turn, text }));
    // `during` awaits the writes when the turn ends. Until then a failed one must not count as unhandled.
    this.writes.catch(() => {});
  }
}

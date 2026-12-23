/**
 * The earlier questions of a conversation, held to their share of a request (#3888).
 *
 * The newest question stands in full while it fits, the ones before it too, and from the first one that does not, each
 * is its question, the beginning of its answer and the names of its results. What does not fit that way is counted in
 * one line. Nothing is left out without a word, and the same turns and share give the same messages.
 */
import type { ModelMessage } from "ai";
import { oneLineForPrompt } from "@/lib/ai/untrusted-content";
import { withMargin } from "./estimate";

/** An earlier question of the conversation, as it is sent. */
export interface ClosedTurn {
  /** What the person asked. */
  readonly question: string;
  /** All of it: the question, the reads its answer rests on, and the answer. */
  readonly messages: readonly ModelMessage[];
  /** The question, the beginning of the answer, and the names of the results. */
  readonly short: readonly ModelMessage[];
}

export interface FittedConversation {
  readonly messages: readonly ModelMessage[];
  /** How many of the questions are not sent in full. */
  readonly shortened: number;
}

/** The first words by which the line about older questions names one. */
const FIRST_WORDS_CHARACTERS = 60;

/** The beginning of a text, with a mark where it goes on. A character is never split. */
export function beginningOf(text: string, max: number): string {
  const characters = [...text];
  return characters.length <= max ? text : `${characters.slice(0, max).join("").trimEnd()}...`;
}

/** The one line for `older`, with the first words of the latest of them as far as they fit. */
function olderLine(older: readonly ClosedTurn[], fits: (line: ModelMessage) => boolean): ModelMessage {
  const said =
    older.length === 1 ? "1 earlier question is not shown" : `${older.length} earlier questions are not shown`;
  const line = (named: number): ModelMessage => {
    if (named === 0) return { role: "user", content: `${said}.` };
    const words = older
      .slice(-named)
      .map(({ question }) => `"${oneLineForPrompt(beginningOf(question, FIRST_WORDS_CHARACTERS))}"`);
    const lead = named === older.length ? ":" : ". The latest of them:";
    return { role: "user", content: `${said}${lead} ${words.join("; ")}` };
  };
  let named = 0;
  while (named < older.length && fits(line(named + 1))) named += 1;
  return line(named);
}

/** `turns`, oldest first, within `share` tokens. `estimate` is the plain estimate of messages. */
export function fitConversation(
  turns: readonly ClosedTurn[],
  share: number,
  estimate: (messages: readonly ModelMessage[]) => number,
): FittedConversation {
  let taken = 0;
  let inFull = true;
  const shown: (readonly ModelMessage[])[] = [];
  let older = turns.length;
  let whole = 0;
  for (; older > 0; older -= 1) {
    const { messages, short } = turns[older - 1];
    // Room is kept for the line about the questions before this one, so that adding it never passes the share.
    const beside = older === 1 ? 0 : estimate([olderLine(turns.slice(0, older - 1), () => false)]);
    const fits = (form: readonly ModelMessage[]): boolean => withMargin(taken + estimate(form) + beside) <= share;
    inFull = inFull && fits(messages);
    if (!inFull && !fits(short)) break;
    const form = inFull ? messages : short;
    taken += estimate(form);
    if (inFull) whole += 1;
    shown.unshift(form);
  }
  const line =
    older === 0 ? [] : [olderLine(turns.slice(0, older), (next) => withMargin(taken + estimate([next])) <= share)];
  return { messages: [...line, ...shown.flat()], shortened: turns.length - whole };
}

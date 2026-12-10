/**
 * The one rule for a sentence of the package that echoes a word a command typed: the console parser's refusal, which
 * names the word it refused (`not-s3`, `not-a-command`, `unknown-flag`), wherever it leaves the package.
 *
 * Studio shows such a sentence as one line of text. A confirmation reader's sentence holding a control, format or
 * separator character is refused by Studio's check of the function's answer, and a console refusal holding one reaches
 * the client as it is: a bidi override reorders the sentence around it, a line separator breaks it and a zero-width
 * character hides in it. So each such character of the sentence is written as the \u escape of each of its UTF-16 code
 * units, which names what was typed without drawing it. Nothing else of the sentence changes.
 */

/** A character a sentence shown as one line must not hold: a control, a format or a separator character. */
const UNSHOWN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** `sentence` with each character `UNSHOWN` matches written as the \u escape of each of its UTF-16 code units. */
export function shownSentence(sentence: string): string {
  return sentence.replace(UNSHOWN, (character) =>
    Array.from(
      { length: character.length },
      (_, at) => `\\u${character.charCodeAt(at).toString(16).padStart(4, "0")}`,
    ).join(""),
  );
}

/**
 * Whether what a model's server says of a request repeats what the request held (#3891).
 *
 * Some servers write the refused input into their error. The person's words, an attachment and the rows a tool read are
 * in it, and none of them may reach a run's record or the log from there. The instructions are Studio's own.
 */
import type { ModelMessage } from "ai";

/** So many characters in a row are no accident. */
const REPEATED_CHARACTERS = 24;

type Part = Exclude<ModelMessage["content"], string>[number];

function textOf(part: Part): string {
  switch (part.type) {
    case "text":
    case "reasoning":
      return part.text;
    case "tool-call":
      return JSON.stringify(part.input);
    case "tool-result":
      if (!("value" in part.output)) return "";
      return typeof part.output.value === "string" ? part.output.value : JSON.stringify(part.output.value);
    default:
      return "";
  }
}

const textsOf = ({ content }: ModelMessage): readonly string[] =>
  typeof content === "string" ? [content] : content.map((part) => textOf(part));

/** A text as it reads whatever was escaped or quoted on its way, at any level. */
const unescaped = (text: string): string =>
  text
    .replace(/\\+u([0-9a-f]{4})/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
    .replace(/\\+[nrt]/g, " ")
    .replace(/[\\"']/g, "")
    .replace(/\s+/g, " ");

function* runsOf(text: string): Generator<string> {
  for (let at = 0; at + REPEATED_CHARACTERS <= text.length; at += 1) yield text.slice(at, at + REPEATED_CHARACTERS);
}

function shareARun(said: string, sent: readonly string[]): boolean {
  const runs = new Set(runsOf(said));
  if (runs.size === 0) return false;
  return sent.some((text) => {
    for (const run of runsOf(text)) if (runs.has(run)) return true;
    return false;
  });
}

export function repeatsSentText(said: string, sent: readonly ModelMessage[]): boolean {
  const texts = sent.filter(({ role }) => role !== "system").flatMap((message) => textsOf(message));
  return (
    shareARun(said, texts) ||
    shareARun(
      unescaped(said),
      texts.map((text) => unescaped(text)),
    )
  );
}

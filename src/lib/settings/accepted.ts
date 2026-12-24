/**
 * What the page takes as a new value of a setting, and the sentence for what it does not take.
 *
 * It is stricter than the setting's reader, which stays as tolerant towards the environment as it is: a text saved here
 * is one every reader of this version reads the same way. An accepted text is accepted unchanged, and no sentence repeats
 * what was typed, since that can be a key in the wrong field.
 */
import { isLinkLocalLiteral } from "@/lib/db/http/egress-policy";
import { httpAddress, withoutTrailingSlashes } from "@/lib/llm/model-defaults";
import type { NumberControl } from "./answer";
import { controlOf, type EditableSettingName } from "./definitions";
import { SETTING_TEXT_MAX } from "./document";

export { SETTING_TEXT_MAX };

export type Accepted = { readonly text: string } | { readonly problem: string };

/**
 * Characters a person does not see, or that turn the direction of the text round them, so that a text reads as another
 * one. A file name may hold some of them (src/lib/api/object-download.ts), such as the joiner inside an emoji.
 */
const UNSEEN_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/** A key goes into a header of a request, which holds no other character. */
const VISIBLE_ASCII = /^[\x21-\x7E]+$/;

const TOO_LONG: Accepted = { problem: `A value is at most ${SETTING_TEXT_MAX} characters long.` };

const UNITS: Readonly<Record<NumberControl["unit"], string>> = {
  bytes: "bytes",
  tokens: "tokens",
  ms: "milliseconds",
  s: "seconds",
  requests: "requests",
  attempts: "attempts",
};

/**
 * What to type instead of `number`, which is NaN for a text that is none: the range where it has an upper bound, what its
 * 0 does, or else the smallest number, and why a number is out of the range where the control says so.
 */
function whatToType({ min, max, zero, unit, reason }: NumberControl, number: number): string {
  const range = max === null ? "" : ` from ${min} to ${max}`;
  const smallest = max === null ? `, ${min} or more` : "";
  const rule = `Type a whole number of ${UNITS[unit]}${range}${zero === null ? smallest : `, or 0: ${zero}`}.`;
  if (Number.isNaN(number)) return rule;
  const why = number < min ? reason?.below : reason?.above;
  return why === undefined ? rule : `${rule} ${why}`;
}

/** A whole number in the range of `control`, or its 0, written without leading zeros. */
function acceptedNumber(control: NumberControl, typed: string): Accepted {
  const { min, max, zero } = control;
  const number = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
  const inRange = number >= min && number <= (max ?? Number.MAX_SAFE_INTEGER);
  if (inRange || (number === 0 && zero !== null)) return { text: String(number) };
  return { problem: whatToType(control, number) };
}

function acceptedChoice(values: readonly string[], typed: string): Accepted {
  const text = typed.toLowerCase();
  return values.includes(text) ? { text } : { problem: `Choose one of: ${values.join(", ")}.` };
}

/**
 * The address of the model as it is called, so that the page shows where Studio really goes. A name is not looked up,
 * so only an address written as a number is known to be link-local.
 */
function acceptedAddress(typed: string): Accepted {
  const url = httpAddress(typed);
  if (url === null) {
    return /^https?:\/\//i.test(typed)
      ? { problem: "Studio cannot read this address. Check the host and the port." }
      : { problem: "Type an address that begins with http:// or https://." };
  }
  if (url.username !== "" || url.password !== "") {
    return { problem: "An address cannot hold a user name or a password. A key goes into the key field." };
  }
  if (url.search !== "" || url.hash !== "") return { problem: "An address cannot hold a query or a fragment." };
  if (isLinkLocalLiteral(url.hostname)) {
    return { problem: "Studio does not send questions to a link-local address." };
  }
  // Takes a `?` or a `#` with nothing behind it out of the text.
  url.search = "";
  url.hash = "";
  const text = withoutTrailingSlashes(url.href);
  if (text.length > SETTING_TEXT_MAX) {
    return { problem: `This address is longer than ${SETTING_TEXT_MAX} characters once it is written out in full.` };
  }
  return { text };
}

const MODEL_NAME_MAX = 256;

/** A part of a model's name that is only dots, also written as `%2e`: in the path of a request it names another path. */
const DOTS = /^(?:\.|%2e)+$/i;

/** The name of a model. Every version of the settings holds it again, so it is shorter than other texts may be. */
function acceptedModelName(typed: string): Accepted {
  if (typed.length > MODEL_NAME_MAX) return { problem: `This name is longer than ${MODEL_NAME_MAX} characters.` };
  // An address can hold a password, and the name of a model is shown.
  if (typed.includes("://")) return { problem: "Type the name of a model, not an address." };
  // A path also ends at a `?` and a `#`.
  if (typed.split(/[/\\?#]/).some((part) => DOTS.test(part))) {
    return { problem: "A model's name has no part that is only dots." };
  }
  return { text: typed };
}

/** `text` as it is stored, the space around it left out, or what is wrong with it. */
export function acceptedText(name: EditableSettingName, text: string): Accepted {
  const typed = text.trim();
  if (typed === "") return { problem: "Type a value, or use the default." };
  if (typed.length > SETTING_TEXT_MAX) return TOO_LONG;
  const control = controlOf(name);
  // The sentence for a key covers them, and nobody types a key.
  if (control.kind !== "secret" && UNSEEN_CHARACTER.test(typed)) {
    return { problem: "This text holds a character that cannot be seen. Type it instead of pasting it." };
  }
  switch (control.kind) {
    case "number":
      return acceptedNumber(control, typed);
    case "choice":
      return acceptedChoice(control.values, typed);
    case "switch":
      // The two texts every reader of a switch takes, whatever other spellings it knows.
      return typed === "true" || typed === "false" ? { text: typed } : { problem: "Choose true or false." };
    case "address":
      return acceptedAddress(typed);
    case "secret":
      return VISIBLE_ASCII.test(typed)
        ? { text: typed }
        : {
            problem: "A key has no spaces and no special letters. Paste only the key itself, without the word Bearer.",
          };
    case "text":
      return acceptedModelName(typed);
  }
}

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
import { controlOf, type StoredSettingName } from "./definitions";
import { SETTING_TEXT_MAX } from "./document";

export { SETTING_TEXT_MAX };

export type Accepted = { readonly text: string } | { readonly problem: string };

const CONTROL_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** A key goes into a header of a request, which holds no other character. */
const VISIBLE_ASCII = /^[\x21-\x7E]+$/;

const TOO_LONG: Accepted = { problem: `A value is at most ${SETTING_TEXT_MAX} characters long.` };

/** What to type for a number: what its 0 does, or the smallest number where 0 is none. */
function whatToType({ min, zero, unit }: NumberControl): string {
  return `Type a whole number of ${unit}, ${zero === null ? `${min} or more` : `or 0: ${zero}`}.`;
}

/** A whole number in the range of `control`, or its 0, written without leading zeros. */
function acceptedNumber(control: NumberControl, typed: string): Accepted {
  const { min, max, zero } = control;
  const number = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
  const inRange = number >= min && number <= (max ?? Number.MAX_SAFE_INTEGER);
  if (inRange || (number === 0 && zero !== null)) return { text: String(number) };
  return { problem: whatToType(control) };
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

/** `text` as it is stored, the space around it left out, or what is wrong with it. */
export function acceptedText(name: StoredSettingName, text: string): Accepted {
  const typed = text.trim();
  if (typed === "") return { problem: "Type a value, or use the default." };
  if (typed.length > SETTING_TEXT_MAX) return TOO_LONG;
  if (CONTROL_CHARACTER.test(typed)) {
    return { problem: "A value cannot hold a line break or another control character." };
  }
  const control = controlOf(name);
  switch (control.kind) {
    case "number":
      return acceptedNumber(control, typed);
    case "choice":
      return acceptedChoice(control.values, typed);
    case "address":
      return acceptedAddress(typed);
    case "secret":
      return VISIBLE_ASCII.test(typed)
        ? { text: typed }
        : {
            problem: "A key has no spaces and no special letters. Paste only the key itself, without the word Bearer.",
          };
    case "text":
      return { text: typed };
  }
}

/**
 * The secret forms a server's own text is matched against before Studio puts it into an error, a warning, a log line
 * or an audit row.
 *
 * `secretForms` computes a secret's forms once, and `holdsSecretForm` finds any of them in a text, for core's scrub of
 * provider text (src/lib/db/operations/provider-text.ts), which replaces a text that holds any form whole by one fixed
 * sentence, never masked in part, because a partial mask still shows the secret's length and its neighbours. A hostile
 * endpoint that holds the secret can still return it transformed in a way no list catches.
 *
 * Server only, and it names no engine.
 */

import { withoutDroppedControls } from "@/lib/logged-text";

/** A JSON string escape: `\uXXXX` or a backslash before one of `"\/bfnrt`. */
const JSON_ESCAPE = /\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g;
const CONTROL_ESCAPES: Readonly<Record<string, string>> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
/** How many levels of JSON string escapes a text is read through: JSON nested in JSON adds one level per encoding. */
const MAX_ESCAPE_LEVELS = 8;

/**
 * A value shaped as a JSON Web Token: three base64url segments, the signature segment possibly empty, and the
 * header and claims each a JSON object, whose base64url starts `eyJ` (the encoding of `{"`). Any dotted value,
 * such as a password `my.company.com`, would otherwise add pieces as short as `com`, which nearly every server
 * text holds.
 */
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*$/;

/**
 * The base64 of a secret behind a prefix of `offset` bytes, without the characters the prefix touches: the first 2
 * for a one-byte prefix, the first 3 for a two-byte prefix.
 */
function base64AtOffset(secret: string, offset: 1 | 2): string {
  return Buffer.concat([Buffer.alloc(offset), Buffer.from(secret, "utf8")])
    .toString("base64")
    .replace(/=+$/, "")
    .slice(offset === 1 ? 2 : 3);
}

/**
 * Each non-empty secret, its base64 at each of the three byte offsets, its `encodeURIComponent` form, and each
 * dot-separated segment of a value shaped as a JWT.
 *
 * Every base64 form is written without its `=` padding, so it is found in a padded and an unpadded text alike.
 * Base64 encodes three bytes in four characters, so the base64 of a value that ends with the secret holds one of the
 * three forms whatever the length of what precedes the secret, as in an HTTP Basic header's `user:secret` or an ApiKey
 * header's `id:secret`.
 * An offset form leaves out the characters a preceding byte touches, and those also carry the top bits of the
 * secret's first byte, so it also matches a value whose first character differs from the secret's only in those bits.
 * No form is shorter than the secret itself for a secret of two or more characters.
 */
export function secretForms(secrets: readonly string[]): readonly string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret === "") continue;
    forms.add(secret);
    forms.add(Buffer.from(secret, "utf8").toString("base64").replace(/=+$/, ""));
    forms.add(base64AtOffset(secret, 1));
    forms.add(base64AtOffset(secret, 2));
    forms.add(encodeURIComponent(secret));
    if (JWT_SHAPE.test(secret)) {
      for (const segment of secret.split(".")) if (segment !== "") forms.add(segment);
    }
  }
  return [...forms];
}

/** A text with one level of JSON string escapes undone. */
function unescapedOnce(text: string): string {
  return text.replace(JSON_ESCAPE, (_match, hex: string | undefined, char: string) =>
    hex === undefined ? (CONTROL_ESCAPES[char] ?? char) : String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/**
 * Every reading of a text the forms are matched against, each computed once and only when the one before it held no
 * form: the text as written first, then the same text without the control characters the logger drops, when it
 * differs; then each level of JSON string escapes undone from that text without those characters, read the same two
 * ways, until nothing changes or `MAX_ESCAPE_LEVELS` levels are undone.
 * Each level is undone from the text without those characters, so a control character between a backslash and the
 * character it escapes, as in a text encoded as UTF-16LE and read one byte per character, does not keep the escape
 * from being undone.
 */
function* readings(raw: string): Generator<string> {
  let current = raw;
  for (let level = 0; ; level++) {
    yield current;
    const logged = withoutDroppedControls(current);
    if (logged !== current) yield logged;
    if (level === MAX_ESCAPE_LEVELS) return;
    const next = unescapedOnce(logged);
    if (next === logged) return;
    current = next;
  }
}

/**
 * Whether any non-empty form occurs in a text, matched case-sensitively, in the text as written or in any of its
 * readings: through JSON string escapes, nested up to `MAX_ESCAPE_LEVELS` levels, and without the control characters
 * the logger drops (`withoutDroppedControls`), so a form written with JSON string escapes, or with such a character
 * between its characters, is found. A tab, a line feed or a carriage return is read as written, as the logger keeps
 * it. The one predicate core's scrub of provider text (src/lib/db/operations/provider-text.ts) applies.
 */
export function holdsSecretForm(raw: string, forms: readonly string[]): boolean {
  const present = forms.filter((form) => form !== "");
  if (present.length === 0) return false;
  for (const reading of readings(raw)) if (present.some((form) => reading.includes(form))) return true;
  return false;
}

/** An escape and what may belong to it at any level, or a control character the logger drops: what may read as less. */
const MAY_READ_SHORTER = /\\[\\"/0-9A-Za-z\x00-\x1f]*|[\x00-\x08\x0b\x0c\x0e-\x1f]+/g;

/**
 * How many characters of a text that is still being written can be shown: no form that a later character completes
 * begins before that length. As many characters as the longest form has are held back, counting only those every
 * reading keeps as they are, because a form written with escapes or control characters takes more of them.
 */
export function secretFreeLength(raw: string, forms: readonly string[]): number {
  const longest = forms.reduce((length, form) => Math.max(length, form.length), 0);
  const kept = raw.replace(MAY_READ_SHORTER, (match) => "\0".repeat(match.length));
  let length = raw.length;
  for (let counted = 0; counted < longest && length > 0; length -= 1) if (kept[length - 1] !== "\0") counted += 1;
  return length;
}

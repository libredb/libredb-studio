/**
 * What may be shown of a variable's text and of a sentence about it, asked by Admin, Settings (./screen.ts) and by the
 * copy into the store (./from-environment.ts), whose result the page shows too.
 */
import { type SettingName, SETTINGS } from "./definitions";

/** How a user name, a password or a key stands in an address, also in one no parser takes. */
const CREDENTIAL_SHAPES = [
  // Before an `@`: after a scheme or a colon, after `//`, or alone in front of a host with a port or a path.
  /:[^]*@/,
  /\/\/[^]*@/,
  /@[^/@\s,]+:\d/,
  /(?:^|[\s,;])[^/@\s,;]+@[^/@\s,;]+\//,
  // Behind a `?` or a `#`.
  /:\/\/[^]*[?#]/,
  /\S[?#]/,
];

/**
 * Whether the value a variable gives a setting that is no secret may leave the server. It errs towards hiding, and it
 * cannot see a key inside a path, a `key=value` text or a key before a bare host, which look like any other path, text
 * or email address.
 */
export function mayBeShown(value: string): boolean {
  return !CREDENTIAL_SHAPES.some((shape) => shape.test(value));
}

/**
 * The sentence of a reader as it may leave the server, for a row, a state or whatever else says it: without a value that
 * is not shown. A reader quotes the value it refuses, and can quote that of another setting than the one it names. So its
 * sentence is left out where it names a setting with a hidden value, and where it holds the text of one. `about` is the
 * setting it is about, for a sentence that does not name it.
 */
export function shownSentence(sentence: string, about?: SettingName): string {
  // Whole names, since the name of one setting can begin another's.
  const named = new Set<string | undefined>([about, ...(sentence.match(/\w+/g) ?? [])]);
  const text = sentence.toLowerCase();
  const hidden = SETTINGS.find(({ name }) => {
    const value = process.env[name] ?? "";
    return !mayBeShown(value) && (named.has(name) || text.includes(value.trim().toLowerCase()));
  });
  return hidden === undefined
    ? sentence
    : `Studio cannot use the value of ${hidden.name}, and does not show it, because it may hold a password or a key.`;
}

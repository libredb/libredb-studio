/**
 * The request readers of the planted reader languages (tests/helpers/declared-agent-language.ts, `acmereadReaderData`
 * and `acmetextData`), as a package's function table would export them: pure and total functions of the request text
 * alone, which never throw and answer one request one way.
 *
 * - `readAcmeRequest` reads `acmeread`'s JSON object requests: it refuses a request it cannot read as one object as
 *   `unreadable`, and one whose `topic` is `withheld` as `withheld-topic`; it admits any other with the JSON text of its
 *   keys in the form's key order, `read`, `topic` and `limit`, as its identity, so a default is never written out.
 * - `readAcmeText` reads `get <name>`, a name of a lower-case letter and then letters or digits, and admits it with the
 *   identity `get:<name>`; it refuses any other text as `not-a-get`.
 *
 * `counting` wraps a reader so a case reads every call's `this` and arguments, and how many calls were made.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";

/** The keys of `acmeread`'s form, in its order. */
const ACMEREAD_KEYS = ["read", "topic", "limit"] as const;

/** `acmeread`'s request reader. */
export function readAcmeRequest(text: string): RequestReading {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { admitted: false, refusal: "unreadable" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { admitted: false, refusal: "unreadable" };
  }
  const request = value as Record<string, unknown>;
  if (request.topic === "withheld") return { admitted: false, refusal: "withheld-topic" };
  const entries = ACMEREAD_KEYS.filter((key) => Object.hasOwn(request, key)).map((key) => [key, request[key]]);
  return { admitted: true, identity: JSON.stringify(Object.fromEntries(entries)) };
}

/** The text language's request reader. */
export function readAcmeText(text: string): RequestReading {
  const read = /^get ([a-z][a-z0-9]*)$/.exec(text);
  return read === null ? { admitted: false, refusal: "not-a-get" } : { admitted: true, identity: `get:${read[1]}` };
}

/** One call a counting reader received. */
export interface CountedCall {
  readonly self: unknown;
  readonly args: readonly unknown[];
}

/** A reader that records each call and answers what `reader` answers. */
export interface CountingReader {
  readonly reader: (...args: never[]) => unknown;
  readonly calls: CountedCall[];
}

/** `reader` wrapped to record each call's `this` and arguments. */
export function counting(reader: (...args: never[]) => unknown): CountingReader {
  const calls: CountedCall[] = [];
  return {
    calls,
    reader: function counted(this: unknown, ...args: never[]): unknown {
      calls.push({ self: this, args });
      return reader(...args);
    },
  };
}

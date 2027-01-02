import { quoteOneLine } from "@/lib/one-line-quote";
import type { ConnectionRefusalReason } from "./types";

/**
 * What a person reads of a connection the store did not take (`RefusedConnection` in ./types.ts): its name and its
 * engine, or the paths of the values that cannot be used, and never a value.
 */

/** The longest name, engine id or field path a sentence shows; a longer one is cut and ends with "...". */
const MAX_SHOWN_LENGTH = 60;

/** `text` cut and quoted on one line. */
function quoted(text: string): string {
  return quoteOneLine(text.length <= MAX_SHOWN_LENGTH ? text : `${text.slice(0, MAX_SHOWN_LENGTH - 3)}...`);
}

/** `value` as `quoted` shows it, or null when it is not text or holds nothing to show. */
function shown(value: unknown): string | null {
  return typeof value !== "string" || value.trim() === "" ? null : quoted(value);
}

/** `text` cut and on one line, without quotes: an engine id or a field path may be a name the client chose. */
export function shownText(text: string): string {
  return quoted(text).slice(1, -1);
}

/** The field paths `paths` as a sentence lists them, each as `shownText` shows it. */
export function shownPaths(paths: readonly string[]): string {
  return paths.map(shownText).join(", ");
}

/**
 * The sentence of `connection`, refused for `reason` at `paths`. `stored` says whether the store holds an earlier
 * version of it, which the browser then takes at its next load.
 */
export function refusedConnectionSentence(
  connection: { readonly name?: unknown; readonly type?: unknown },
  reason: ConnectionRefusalReason,
  paths: readonly string[],
  stored: boolean,
): string {
  const start = `${shown(connection.name) ?? "A connection with no name"} was not ${stored ? "changed" : "stored"} on the server: `;
  if (reason === "engine-unserved") {
    const engine = shown(connection.type)?.slice(1, -1);
    const why = engine === undefined ? "does not know its engine" : `does not serve its engine ${engine}`;
    return stored
      ? `${start}this server ${why}. The server keeps the version it has, and this browser takes that one when the page is loaded again.`
      : `${start}this server ${why}. It stays in this browser and is sent again each time Studio opens, so it is stored once the server serves that engine.`;
  }
  const values = `its saved values cannot be used (${shownPaths(paths)}).`;
  return stored
    ? `${start}${values} The server keeps the version it has. Edit the connection and enter them again, or load the page again to take the server's version.`
    : `${start}${values} Edit the connection and enter them again.`;
}

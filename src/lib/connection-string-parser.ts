import type { PasteReading } from "@libredb/provider-sdk/calls";
import { bareHostUrl, type ServedPasteRow } from "@/lib/db/connection-string";
import type { ParsedConnection } from "@/lib/db/connection-string/types";

/**
 * What a pasted connection string parses to. Declared in the connection string registry's types, beside the rows that
 * produce it, and re-exported here so the form, the extension and the tests keep one import.
 */
export type { ParsedConnection } from "@/lib/db/connection-string/types";

/**
 * The text every row's `claims` and `parse` read: the paste trimmed, with its scheme lower-cased.
 *
 * URI schemes ignore case (RFC 3986 6.2.2.1; #1916); every character after `://` keeps its case.
 * The JDBC wrapper is read with its inner scheme too, while text that is not a URI - a shell
 * export, an ADO.NET password with `://` inside - is returned exactly as typed.
 */
export function pasteText(input: string): string {
  const trimmed = input.trim();
  const schemeEnd = trimmed.indexOf("://");
  if (schemeEnd === -1) return trimmed;
  const prefix = trimmed.slice(0, schemeEnd);
  if (!/^(?:jdbc:)?[a-z][a-z0-9+.-]*$/i.test(prefix)) return trimmed;
  return prefix.toLowerCase() + trimmed.slice(schemeEnd);
}

/**
 * What Studio's server answered for a paste a provider package's reader read (POST /api/connections/paste, and the VS
 * Code extension's backend child, both through `readServedPaste` in src/lib/api/connection-paste.ts): the reader's
 * reading, the failure of its code, or, from the route, a refusal of the request in Studio's own sentence.
 */
export type ServerPasteAnswer = PasteReading | { readonly outcome: "failed" } | { readonly error: string };

/** The sentence the dialog shows for a paste whose provider package's reader failed. */
const PASTE_READ_FAILED = "The pasted connection string could not be read.";

/** The refusal of a pasted text over the 16 KiB a paste reader is handed, in the dialog and on the server. */
export const CONNECTION_PASTE_TEXT_TOO_LARGE = "The pasted text is larger than 16 KiB, the most Studio reads.";

/** The server's refusal of a paste for an engine whose paste no provider package's reader reads on the server. */
export const NO_SERVER_PASTE = "This engine has no paste that is read on the server.";

/** The server's refusal of a paste none of the engine's declared claims claims. */
export const PASTE_NOT_CLAIMED = "The pasted text is none this engine's paste reads.";

/** The members of `ParsedConnection` a reading's field of the same name fills; every other field is in `fields`. */
const PARSED_MEMBERS = ["host", "port", "user", "password", "database", "connectionString", "warehouse"] as const;

/**
 * `answer`, what Studio's server answered for engine `type`'s paste, as the dialog reads a parsed paste, or null for an
 * unclaimed reading, which hands the text on to the next row: a read reading's fields as the members of their name, its
 * `sslMode` as the TLS mode and every other field in `fields`, its notices joined as the notice and its cautions as
 * they are; a refusal as the refusal, `discardPaste` where it asks for it; a failure as `PASTE_READ_FAILED`; and a
 * refusal of the request as its sentence. Any other shape reads as a failure.
 */
function parsedFromServerAnswer(type: string, answer: ServerPasteAnswer): ParsedConnection | null {
  if ("error" in answer) return { type, refusal: answer.error };
  if (answer.outcome === "unclaimed") return null;
  if (answer.outcome === "refused") {
    return {
      type,
      refusal: answer.sentence,
      ...(answer.discardPaste ? { discardPaste: true as const } : {}),
    };
  }
  if (answer.outcome !== "read") return { type, refusal: PASTE_READ_FAILED };
  const parsed: ParsedConnection = { type };
  const fields: Record<string, string> = {};
  for (const [field, value] of Object.entries(answer.fields)) {
    if (field === "sslMode") parsed.sslMode = value as NonNullable<ParsedConnection["sslMode"]>;
    else if ((PARSED_MEMBERS as readonly string[]).includes(field))
      parsed[field as (typeof PARSED_MEMBERS)[number]] = value;
    else fields[field] = value;
  }
  if (Object.keys(fields).length > 0) parsed.fields = fields;
  if (answer.notices.length > 0) parsed.notice = answer.notices.join(" ");
  if (answer.cautions.length > 0) parsed.cautions = answer.cautions;
  return parsed;
}

/** A reader of a claimed text on Studio's server, synchronous where it runs in the same process. */
export type ServerPasteReader = (type: string, text: string) => ServerPasteAnswer;

/**
 * The rows of `rows` that claim `input`, in their order, each with the text it is offered: the paste as `pasteText`
 * reads it. A bare host name starts with no prefix a claim can name, so where no row claims it, it is offered as its
 * URL (`bareHostUrl`) to the rows whose package's reader answers on the server for its own hosts alone, every catch-all left
 * out: the reader says whether the host is one of its engine's, and a host that is none of theirs is read by no row.
 */
function pasteClaimants(
  input: string,
  rows: readonly ServedPasteRow[],
): readonly { readonly row: ServedPasteRow; readonly text: string }[] {
  const text = pasteText(input);
  if (!text) return [];
  const claimed = rows.filter(({ paste }) => paste.claims(text));
  const url = claimed.length > 0 ? null : bareHostUrl(text);
  if (url === null) return claimed.map((row) => ({ row, text }));
  return rows
    .filter(({ reads, paste }) => reads === "server" && !paste.catchAll && paste.claims(url))
    .map((row) => ({ row, text: url }));
}

/**
 * Parse `input`, a pasted connection string, over `rows`, the paste rows of the catalog a surface serves
 * (`servedPasteRows` in src/lib/db/connection-string), into its components, or null when no row reads it.
 *
 * Each engine that reads a paste declares the texts it claims and how it reads them, a URL form Studio's reader reads,
 * or a reader its provider package exports, which runs on Studio's server; this
 * function names no engine. It offers the text to the rows in their order: the first row that claims it and reads in
 * the browser parses it, which may be a refusal naming what to paste instead, and a row that reads on the server hands
 * it to `readOnServer`, whose unclaimed answer hands it on to the next row that claims it (`parsedFromServerAnswer`).
 * A bare host name is offered as `pasteClaimants` states.
 *
 * @throws {Error} Naming the engine, where a row that reads on the server claims the text and no `readOnServer` was
 * handed: the caller reads in the browser alone, so it must not reach such a row (the dialog sends such a text with
 * `readPaste` instead).
 */
export function parsePaste(
  input: string,
  rows: readonly ServedPasteRow[],
  readOnServer?: ServerPasteReader,
): ParsedConnection | null {
  for (const { row, text } of pasteClaimants(input, rows)) {
    if (row.reads === "browser") return row.paste.parse(text);
    if (readOnServer === undefined) {
      throw new Error(`${row.type} reads its paste on Studio's server, and no server reader was handed to read it`);
    }
    const parsed = parsedFromServerAnswer(row.type, readOnServer(row.type, text));
    if (parsed !== null) return parsed;
  }
  return null;
}

/**
 * What `parsePaste` answers, where a row that reads on the server is asked by `readOnServer`, a request to Studio's
 * server the dialog awaits: the same walk, in the same order, each server row asked at most once.
 */
export async function readPaste(
  input: string,
  rows: readonly ServedPasteRow[],
  readOnServer: (type: string, text: string) => Promise<ServerPasteAnswer>,
): Promise<ParsedConnection | null> {
  for (const { row, text } of pasteClaimants(input, rows)) {
    if (row.reads === "browser") return row.paste.parse(text);
    // oxlint-disable-next-line no-await-in-loop -- each row is asked only once the row before it answered unclaimed.
    const parsed = parsedFromServerAnswer(row.type, await readOnServer(row.type, text));
    if (parsed !== null) return parsed;
  }
  return null;
}

/**
 * The first row of `rows` that claims `input`, as `parsePaste` and `readPaste` walk them, or undefined where none does:
 * the dialog reads a text whose first claimant reads in the browser at once, and sends one whose first claimant reads on
 * the server.
 */
export function firstPasteClaimant(input: string, rows: readonly ServedPasteRow[]): ServedPasteRow | undefined {
  return pasteClaimants(input, rows)[0]?.row;
}

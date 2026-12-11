/**
 * A pasted connection string read on Studio's side by the paste reader an engine's provider package exports
 * (`connection.connectionString.paste.reader`): the one reading of such a paste, for the authenticated route the
 * connection dialog posts a claimed text to (src/app/api/connections/paste/route.ts) and for the VS Code extension's
 * backend child (vscode-extension/src/backend/handlers.ts, `parsePastedConnection`), so the two hold the text to the
 * same bound and claims and withhold the same sentences.
 *
 * Server only: it reaches the package's code through the host (`readPackagePaste`) and core's one scrub of provider text
 * (`connectionTextScrub`). It stores nothing, opens no provider, records no query event and logs nothing of the text.
 */
import { CONNECTION_PASTE_TEXT_MAX_BYTES, type PasteReading } from "@libredb/provider-sdk/calls";
import {
  CONNECTION_PASTE_TEXT_TOO_LARGE,
  NO_SERVER_PASTE,
  PASTE_NOT_CLAIMED,
  pasteText,
} from "@/lib/connection-string-parser";
import { composeStringEntry } from "@/lib/db/connection-compose";
import { claimsText } from "@/lib/db/connection-string";
import { connectionTextScrub, scrubProviderText } from "@/lib/db/operations/provider-text";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { readPackagePaste } from "@/lib/provider-host/package-functions";
import type { SecretFieldRecord } from "@/lib/storage/secret-fields";

/** What a paste read here answers: a reading, the failure of the package's code, or a refusal before it was called. */
export type ServedPasteRead =
  | { readonly kind: "answered"; readonly answer: PasteReading | { readonly outcome: "failed" } }
  | { readonly kind: "refused"; readonly status: 400 | 413; readonly sentence: string };

/** A refusal of the paste with `status` and Studio's `sentence`, before any package code runs. */
function refused(status: 400 | 413, sentence: string): ServedPasteRead {
  return { kind: "refused", status, sentence };
}

/** The UTF-8 length of `text`, or more than `max` without encoding it where its UTF-16 length already is. */
function utf8Bytes(text: string, max: number): number {
  // Every UTF-16 code unit encodes to at least one byte, so a longer text is over the bound unread.
  if (text.length > max) return text.length;
  return Buffer.byteLength(text, "utf8");
}

/**
 * `reading` with every notice and caution that holds a form of a secret-class value its own fields fill passed through
 * core's scrub (`scrubProviderText`), the value masked or the sentence withheld: a sentence the package wrote never carries the password it read back
 * to a screen, while the field itself is answered, since the person pasted it to fill the form. The secret-class values
 * are read by the central walk over the fields as a connection of the engine holds them (`connectionTextScrub`), a
 * field the engine declares for itself at the class Studio grants it.
 */
function withheldSentences(engine: EngineRecord, reading: PasteReading): PasteReading {
  if (reading.outcome !== "read") return reading;
  // The TLS mode is no connection field. The walk reads only the members a connection's secret-class fields name; an
  // identity and a date complete the record's shape and hold no value of the paste.
  const fields = Object.entries(reading.fields).filter(([field]) => field !== "sslMode");
  const record = { ...Object.fromEntries(fields), id: "", name: "", type: engine.id, createdAt: new Date(0) };
  const scrub = connectionTextScrub(record as unknown as SecretFieldRecord, undefined, "any");
  return Object.freeze({
    ...reading,
    notices: Object.freeze(reading.notices.map((sentence) => scrubProviderText(scrub, sentence))),
    cautions: Object.freeze(reading.cautions.map((sentence) => scrubProviderText(scrub, sentence))),
  });
}

/**
 * Reads `input`, a pasted text for `engine`, with the paste reader its provider package exports, in this order, so each
 * refusal reads no more than it must:
 * 1. an engine a package serves whose paste names a reader with its claims, else 400 `NO_SERVER_PASTE`;
 * 2. the text within `CONNECTION_PASTE_TEXT_MAX_BYTES` UTF-8 bytes, else 413 `CONNECTION_PASTE_TEXT_TOO_LARGE`;
 * 3. the text trimmed, with its scheme lower-cased (`pasteText`), claimed by one of the declared claims
 *    (`claimsText`), else 400 `PASTE_NOT_CLAIMED`, so the package is never handed a text its declaration does not claim;
 * 4. the reader (`readPackagePaste`), handed that text: its reading with a sentence quoting a secret field withheld
 *    (`withheldSentences`), or `{ outcome: "failed" }` for every failure of its code, logged there by engine, slot and
 *    kind.
 */
export function readServedPaste(engine: EngineRecord, input: string): ServedPasteRead {
  const declaration = engine.source.package.manifest.engines.find((candidate) => candidate.id === engine.id);
  const paste = declaration === undefined ? null : composeStringEntry(declaration.connection.connectionString).paste;
  if (paste === null || paste.reader === null || paste.claims === undefined) {
    return refused(400, NO_SERVER_PASTE);
  }
  if (utf8Bytes(input, CONNECTION_PASTE_TEXT_MAX_BYTES) > CONNECTION_PASTE_TEXT_MAX_BYTES) {
    return refused(413, CONNECTION_PASTE_TEXT_TOO_LARGE);
  }
  const text = pasteText(input);
  if (!claimsText(paste.claims, text)) return refused(400, PASTE_NOT_CLAIMED);
  const read = readPackagePaste(engine, text);
  if (read.kind === "failed") return { kind: "answered", answer: Object.freeze({ outcome: "failed" }) };
  return { kind: "answered", answer: withheldSentences(engine, read.reading) };
}

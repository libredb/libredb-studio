import type { ContentStated } from "@libredb/provider-sdk/calls";
import { formatBytes } from "@libredb/provider-sdk/values";
import { ApiErrorCode } from "@/lib/api/error-codes";
import type { ObjectContent } from "@/lib/api/object-content";
import { ObjectRouteError } from "@/lib/api/object-route";
import { QueryCancelledError } from "@/lib/db/errors";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { readSetting, type SettingSource } from "@/lib/settings/values";

/*
 * ONE OBJECT AS A FILE.
 *
 * The content route (`POST /api/db/objects/content`) hands an object's stored bytes to the browser through this module:
 * the bounds a download is held to, the name its file takes, and the response its bytes are read into.
 *
 * WHAT IT MAY COST. Three bounds:
 * - an object larger than `OBJECT_DOWNLOAD_MAX_BYTES` (`downloadMaxBytes`), 2 GiB unless the operator sets it, is
 *   refused before its first byte, and 0 turns downloads off;
 * - a third download of one account at once is refused (`takeDownloadSlot`), since a download's ranges run on the
 *   session the person's own browsing runs on. The count is this process's, as the rate limiter's is (./rate-limit);
 * - the body reads a range (`CONTENT_CHUNK_MAX_BYTES`) once the browser took the one before, so a slow browser holds
 *   one range in memory and never the file. The download runs until its last bytes were taken, which is until the
 *   system took them to send, and one whose browser takes next to nothing for `STALLED_DOWNLOAD_MS` is
 *   stopped, so none keeps its place and its session, and goes unrecorded, for as long as somebody holds a connection
 *   open. The connection itself closes only once the browser took the piece it was handed, or left.
 *
 * WHAT IT PROMISES. A file is one revision's bytes, whole, or it is not a file. The first range is read before the
 * response is answered, so a refusal the engine makes only when the bytes are asked for is an error the page can show.
 * After that the status is sent, and the one honest way left to say that a file is not whole is to break the response
 * off: a failure, and an object that was replaced half way, end the body in an error and never in a normal end. That
 * error is the same sentence whatever happened: the framework writes it to the server's log as it is, with its cause,
 * and what a package said reaches a log only through Studio's scrub, which `ended` leads to.
 *
 * WHAT THE READER CHECKS. Over HTTP/1.1 and HTTP/2 a broken body is an error for whoever reads it. Over HTTP/1.0, which
 * nginx speaks to an upstream unless told otherwise, a body has no end mark but the closed connection, so a broken one
 * looks whole. The framework sends no Content-Length a route handler states, so the size goes out in a header of its
 * own, `OBJECT_SIZE_HEADER`, and a client keeps the file only where it received that many bytes.
 */

/** The most bytes one download holds where the operator sets no `OBJECT_DOWNLOAD_MAX_BYTES`: 2 GiB. */
export const OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES = 2_147_483_648;

/** The response header that states how many bytes the whole file has, for the client to hold what it received to. */
const OBJECT_SIZE_HEADER = "X-LibreDB-Object-Size";

/** How many downloads one account runs at once on this server. */
export const DOWNLOADS_PER_ACCOUNT = 2;

/** The most UTF-8 bytes of a file name: what the common file systems hold, and a header every proxy passes on. */
const FILE_NAME_MAX_BYTES = 255;

/**
 * The most bytes handed to the browser at once. A range is handed over in pieces, since the framework asks for more only
 * once the last bytes went out: a slow connection that moves shows it piece by piece, and one that stopped holds a piece
 * in memory and not a range. The system takes several pieces at once to send, so what counts as moving is about a
 * mebibyte in `STALLED_DOWNLOAD_MS` on a common connection.
 */
const PIECE_BYTES = 256 * 1024;

/** How long the system may take to accept the next piece before its download is stopped. */
export const STALLED_DOWNLOAD_MS = 5 * 60 * 1000;

/** The name of a file whose object states none that a file could take. */
const UNNAMED_FILE = "download";

const DOWNLOADS_OFF = "Downloads are turned off on this server: its administrator set OBJECT_DOWNLOAD_MAX_BYTES to 0.";

const OBJECT_REPLACED =
  "The object was replaced or deleted while it was being read, so Studio stopped: the rest would come from another version. Download it again.";

const STALLED = `The download was stopped: the browser took next to nothing of it for ${STALLED_DOWNLOAD_MS / 60_000} minutes.`;

const BROKEN_OFF = "The download broke off before its end.";

/**
 * The most bytes one download holds, `OBJECT_DOWNLOAD_MAX_BYTES` as a whole number of bytes; 0 where downloads are off.
 *
 * @throws {ObjectRouteError} 503 `SETTINGS_UNKNOWN`, when a limit is stored and cannot be told.
 * @throws {Error} When it is set to anything else, since a bound nobody can read must not be guessed at.
 */
export function downloadMaxBytes(source: SettingSource = readSetting): number {
  const reading = source("OBJECT_DOWNLOAD_MAX_BYTES");
  if (reading.from === "default") return OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES;
  if (reading.from === "unknown") {
    throw new ObjectRouteError(
      unknownSettingSentence("OBJECT_DOWNLOAD_MAX_BYTES", reading.reason),
      503,
      ApiErrorCode.SETTINGS_UNKNOWN,
    );
  }
  const raw = reading.text;
  const bytes = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(bytes)) {
    throw new Error(
      `OBJECT_DOWNLOAD_MAX_BYTES must be a whole number of bytes, or 0 to turn downloads off, got ${JSON.stringify(raw)}`,
    );
  }
  return bytes;
}

/** Refuses a download where the operator turned downloads off, 403. */
export function requireDownloadsOn(maxBytes: number): void {
  if (maxBytes === 0) throw new ObjectRouteError(DOWNLOADS_OFF, 403, ApiErrorCode.OBJECT_DOWNLOAD_REFUSED);
}

/** The downloads running now by account; an account with none has no entry, so the map is bounded by what runs. */
const running = new Map<string, number>();

/**
 * Takes one of `account`'s downloads, and answers the function that gives it back.
 *
 * @throws {ObjectRouteError} 429, when the account already runs `DOWNLOADS_PER_ACCOUNT`.
 */
export function takeDownloadSlot(account: string): () => void {
  const taken = running.get(account) ?? 0;
  if (taken >= DOWNLOADS_PER_ACCOUNT) {
    throw new ObjectRouteError(
      `${DOWNLOADS_PER_ACCOUNT} downloads of this account are running, which is as many as Studio runs at once. Try again when one has ended.`,
      429,
      ApiErrorCode.OBJECT_DOWNLOAD_REFUSED,
    );
  }
  running.set(account, taken + 1);
  return () => {
    const left = (running.get(account) ?? 0) - 1;
    if (left > 0) running.set(account, left);
    else running.delete(account);
  };
}

/** The refusal of an object of `size` bytes past `maxBytes`, 413, with both as numbers beside the sentence. */
function overLimit(size: number, maxBytes: number): ObjectRouteError {
  const told = (bytes: number) => `${formatBytes(bytes)} (${bytes.toLocaleString("en-US")} bytes)`;
  return new ObjectRouteError(
    `The object holds ${told(size)}, and this server hands over at most ${told(maxBytes)}. Its administrator can raise OBJECT_DOWNLOAD_MAX_BYTES.`,
    413,
    ApiErrorCode.OBJECT_DOWNLOAD_REFUSED,
    { size, limit: maxBytes },
  );
}

/**
 * Characters no file name carries: control characters, line and paragraph separators, and the marks that turn the
 * direction of the text round them, with which `gpj.exe` can be shown as `exe.jpg`.
 */
const UNNAMEABLE_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** `text` cut to at most `maxBytes` UTF-8 bytes, between two characters. */
function cutToBytes(text: string, maxBytes: number): string {
  let kept = "";
  let bytes = 0;
  for (const character of text) {
    bytes += Buffer.byteLength(character);
    if (bytes > maxBytes) break;
    kept += character;
  }
  return kept;
}

/**
 * `name`, the file name a provider stated, as a file on the person's computer may be called: a lone surrogate read as
 * the replacement character, `UNNAMEABLE_CHARACTERS` left out, each path separator an underscore, so no name reaches out
 * of the folder it is saved in, and at most `FILE_NAME_MAX_BYTES`, cut before its extension. A name nothing is left of,
 * and one that names a folder, is `UNNAMED_FILE`.
 */
export function downloadFileName(name: string): string {
  const cleaned = name.toWellFormed().replace(UNNAMEABLE_CHARACTERS, "").replace(/[/\\]/g, "_").trim();
  if (cleaned === "" || cleaned === "." || cleaned === "..") return UNNAMED_FILE;
  if (Buffer.byteLength(cleaned) <= FILE_NAME_MAX_BYTES) return cleaned;
  const extension = /.\.([^.\s]{1,16})$/u.exec(cleaned);
  const ending = extension === null ? "" : `.${extension[1]}`;
  const stem = ending === "" ? cleaned : cleaned.slice(0, -ending.length);
  return `${cutToBytes(stem, FILE_NAME_MAX_BYTES - Buffer.byteLength(ending))}${ending}`;
}

/**
 * The `Content-Disposition` of a file named `name`, a name `downloadFileName` answered: an attachment, so no browser
 * renders it in Studio's origin, with the name in RFC 5987's UTF-8 form, and in ASCII for a reader that knows no other,
 * each character a quoted string could not hold as an underscore.
 */
export function attachmentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["%\\]/gu, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** A download whose response is ready to be answered, and how its body ended. */
export interface ObjectDownload {
  readonly response: Response;
  /**
   * Resolves once the last bytes were taken; rejects with what ended it before: the failure the body was broken off
   * for, or `QueryCancelledError` once the browser left or took next to nothing for `STALLED_DOWNLOAD_MS`.
   */
  readonly ended: Promise<void>;
}

/** The range of `stated` at `offset`, refused by name where the object no longer holds that revision. */
async function rangeAt(
  content: ObjectContent,
  stated: ContentStated,
  offset: number,
  caller: AbortSignal,
): Promise<Uint8Array> {
  const range = await content.read(stated, offset, caller);
  if ("changed" in range) throw new ObjectRouteError(OBJECT_REPLACED, 409, ApiErrorCode.OBJECT_CHANGED);
  return range.bytes;
}

/**
 * The download of `stated`, what a stat of `content` answered: refused past `maxBytes`, its first range read, and the
 * response its body is read into, one range for each the browser takes. `caller` is the request's signal; it leaving,
 * and the browser closing the response, end the range that runs.
 */
export async function startDownload(
  content: ObjectContent,
  stated: ContentStated,
  maxBytes: number,
  caller: AbortSignal,
): Promise<ObjectDownload> {
  const { size } = stated;
  if (size > maxBytes) throw overLimit(size, maxBytes);
  const first = size === 0 ? undefined : await rangeAt(content, stated, 0, caller);

  const closed = new AbortController();
  const left = AbortSignal.any([caller, closed.signal]);
  const ended = Promise.withResolvers<void>();
  // The browser can leave between two ranges, when no call runs that would tell.
  const stopped = () => ended.reject(new QueryCancelledError("The download was stopped."));
  if (left.aborted) stopped();
  else left.addEventListener("abort", stopped, { once: true });

  let offset = 0;
  let held = first;
  let stall: ReturnType<typeof setTimeout> | undefined;
  const standsFrom = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (left.aborted) return;
    stall = setTimeout(() => {
      ended.reject(new QueryCancelledError(STALLED));
      controller.error(new Error(BROKEN_OFF));
    }, STALLED_DOWNLOAD_MS);
  };
  const moves = (): void => clearTimeout(stall);
  const over = (): void => {
    moves();
    held = undefined;
  };
  ended.promise.then(over, over);
  const body = new ReadableStream<Uint8Array>(
    {
      start: standsFrom,
      async pull(controller) {
        moves();
        try {
          left.throwIfAborted();
          if (offset === size) {
            // Asked for more than the last range, the browser has taken that one.
            controller.close();
            ended.resolve();
            return;
          }
          const range = held ?? (await rangeAt(content, stated, offset, left));
          const piece = new Uint8Array(range.subarray(0, PIECE_BYTES));
          held = piece.byteLength < range.byteLength ? range.subarray(piece.byteLength) : undefined;
          offset += piece.byteLength;
          controller.enqueue(piece);
          standsFrom(controller);
        } catch (error) {
          ended.reject(error);
          controller.error(new Error(BROKEN_OFF));
        }
      },
      cancel(reason) {
        closed.abort(reason);
      },
    },
    // Nothing is read ahead of the browser: a range is read when it is taken.
    { highWaterMark: 0 },
  );
  const response = new Response(body, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": attachmentDisposition(downloadFileName(stated.fileName)),
      // Never the object's own type: Studio's origin must not serve a page somebody stored.
      "Content-Type": "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      [OBJECT_SIZE_HEADER]: String(size),
    },
  });
  return { response, ended: ended.promise };
}

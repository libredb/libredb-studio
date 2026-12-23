/**
 * A file put under an object's name from the browser (#3874), as the requests of the upload route
 * (src/app/api/db/objects/upload/route.ts): a look at what is there, then the file whole, or begun, sent in parts and
 * finished.
 *
 * WHO ANSWERED DECIDES WHAT IS TOLD. An error Studio answers says that nothing was written. A request that ends in
 * anything else, a proxy's page, a JSON of another shape, a broken connection or the reader's own Cancel, may have been
 * carried out all the same, so a write that ends so is `unconfirmed` and never an error, and no write is sent a second
 * time from here. The one exception is a 429 of the rate limit, which the server answers before it reads what was asked:
 * that one is waited out.
 *
 * ONE PART IS IN MEMORY AT A TIME, read before it is sent, so a file that changed on disk is told from a network that
 * failed: the browser reports both as the same failed request.
 */
import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import { ApiErrorCode } from "@/lib/api/error-codes";
import type { UploadBeginning, UploadLook, UploadWritten } from "@/lib/api/object-upload-wire";
import { appFetch } from "@/lib/config/base-path";
import type { DatabaseConnection } from "@/lib/types";

/** The object a file is put under, by its address and its kind. */
export interface UploadableObject {
  readonly path: readonly string[];
  readonly kind: string;
}

/** A write's leave: the token of the look it follows, and the connection's name where an object is replaced. */
export interface UploadConsent {
  readonly token: string;
  readonly confirmation?: string;
}

/** The request was refused or never sent, in one sentence, and nothing was written by it. */
export class UploadRefusal extends Error {
  override readonly name = "UploadRefusal";
}

/** The file on this computer is not the one that was chosen any more. */
export class UploadFileUnreadable extends Error {
  override readonly name = "UploadFileUnreadable";
}

const FILE_UNREADABLE =
  "The browser can no longer read this file: it was changed, moved or deleted since you chose it. Choose it again.";

/** What is told of an upload the reader stopped before it could be stored. */
export const UPLOAD_STOPPED = "You stopped the upload, and nothing was stored.";

const NO_ANSWER = "No answer of Studio's arrived.";
const NOT_STUDIOS = "The answer was not Studio's.";
const TOO_LARGE_FOR_A_PROXY =
  "A server in front of Studio refused the request as too large (HTTP 413). Its administrator must let requests of 10 MB through.";
const MAY_BE_STORED = "No answer of Studio's arrived, so the file may be stored all the same.";
const STOPPED_ON_THE_WAY = "You stopped this while the file was on its way, so it may be stored all the same.";
const MAY_BE_OPEN =
  "No answer of Studio's arrived. Your file is not stored, but an unfinished upload may be left on the server.";
const PARTS_MAY_BE_LEFT = "The parts that were sent may still be on the server.";

/** How long a rate limit's answer that states no time is waited out. */
const WAIT_SECONDS = 5;

/** A proxy's answers to a request it gave up on. Studio's own name their code. */
const GIVEN_UP: ReadonlySet<number> = new Set([408, 499]);

type RequestFields = { readonly action: string } & Readonly<Record<string, unknown>>;

interface RequestOptions {
  readonly bytes?: ArrayBuffer;
  readonly signal?: AbortSignal;
  /** The signal ends the wait before the request and never the request, whose answer names what has to be ended. */
  readonly uncut?: true;
}

type JsonObject = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null;
const isText = (value: unknown) => typeof value === "string";
const isNumber = (value: unknown) => typeof value === "number";

/*
 * What Studio answers each action (src/lib/api/object-upload-wire.ts), told from any other JSON: a proxy or a captive
 * portal answers 200 too.
 */
const isLook = ({ refused, token, there, maxBytes, partBytes }: JsonObject) =>
  isText(refused) ||
  (isText(token) &&
    isNumber(maxBytes) &&
    isNumber(partBytes) &&
    (there === null || (isObject(there) && isNumber(there.size) && isText(there.replaced))));
const isNotDone = ({ changed, unconfirmed }: JsonObject) => changed === true || isText(unconfirmed);
const isBeginning = (body: JsonObject) => isText(body.token) || isNotDone(body);
const isWritten = (body: JsonObject) =>
  (isNumber(body.size) && Array.isArray(body.notices) && body.notices.every(isText)) || isNotDone(body);
const isReceipt = ({ receipt }: JsonObject) => isText(receipt);
const isAborted = ({ aborted }: JsonObject) => aborted === true;

/** The request of `fields`, with `bytes` of the file beside them where there are some. */
function requestOf(connection: DatabaseConnection, fields: RequestFields, bytes?: ArrayBuffer): RequestInit {
  const json = JSON.stringify({ ...buildConnectionPayload(connection), ...fields });
  if (bytes === undefined) return { method: "POST", headers: { "Content-Type": "application/json" }, body: json };
  const body = new FormData();
  body.set("request", json);
  body.set("bytes", new Blob([bytes]));
  return { method: "POST", body };
}

const UPLOAD_ROUTE = "/api/db/objects/upload";

/** Resolves after `seconds`, or rejects once the reader stops the upload, whose request was not taken yet. */
async function waited(seconds: number, signal: AbortSignal | undefined): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, seconds * 1000);
  const stop = () => reject(new UploadRefusal(UPLOAD_STOPPED));
  if (signal?.aborted === true) stop();
  signal?.addEventListener("abort", stop);
  try {
    await promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** The response to one request, whoever gave it. */
async function sent(init: RequestInit): Promise<Response> {
  try {
    return await appFetch(UPLOAD_ROUTE, init);
  } catch (error) {
    if (init.signal?.aborted === true) throw error;
    // The browsers word a connection that broke each in its own way, "Failed to fetch" among them.
    throw new Error(NO_ANSWER, { cause: error });
  }
}

/**
 * Studio's answer to one request, which `isAnswer` tells from another's.
 *
 * @throws {UploadRefusal} Where Studio refused it, or a proxy did before Studio saw it.
 * @throws {Error} Where the answer is not Studio's, or none arrived.
 */
async function ask<Answer>(
  connection: DatabaseConnection,
  fields: RequestFields,
  isAnswer: (body: JsonObject) => boolean,
  { bytes, signal, uncut }: RequestOptions = {},
): Promise<Answer> {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- the next try is sent only once the one before was refused.
    const response = await sent({ ...requestOf(connection, fields, bytes), signal: uncut ? undefined : signal });
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const read: unknown = await response.json().catch(() => undefined);
    const body = isObject(read) ? read : {};
    if (response.ok) {
      if (isAnswer(body)) return body as Answer;
      throw new Error(NOT_STUDIOS);
    }
    // Every 5xx of Studio's names its code, and a proxy's JSON does not name one of them.
    const refusal = response.status < 500 && !GIVEN_UP.has(response.status);
    if (!isText(body.error) || !(refusal || isText(body.code))) {
      if (response.status === 413) throw new UploadRefusal(TOO_LARGE_FOR_A_PROXY);
      throw new Error(`The request failed with HTTP ${response.status}.`);
    }
    if (body.code !== ApiErrorCode.RATE_LIMITED) throw new UploadRefusal(String(body.error));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await waited(Number(response.headers.get("Retry-After")) || WAIT_SECONDS, signal);
  }
}

/** `write`'s answer, or `unconfirmed` in the sentence of `told` where it ended with no answer of Studio's. */
async function confirmed<Answer>(
  write: Promise<Answer>,
  told: () => string,
): Promise<Answer | { readonly unconfirmed: string }> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof UploadRefusal) throw error;
    return { unconfirmed: told() };
  }
}

/** The bytes of `file` from `start` up to `end`. */
async function bytesOf(file: File, start: number, end: number): Promise<ArrayBuffer> {
  try {
    return await file.slice(start, end).arrayBuffer();
  } catch (error) {
    throw new UploadFileUnreadable(FILE_UNREADABLE, { cause: error });
  }
}

/** What a file put under `object`'s name would replace, or why the name takes none. */
export async function lookAt(
  connection: DatabaseConnection,
  { path, kind }: UploadableObject,
  signal: AbortSignal,
): Promise<UploadLook> {
  return await ask(connection, { action: "look", path, kind }, isLook, { signal });
}

/** Puts `file`, of one part at most, under the name its consent was given for. */
export async function putWhole(
  connection: DatabaseConnection,
  file: File,
  consent: UploadConsent,
  signal: AbortSignal,
): Promise<UploadWritten> {
  const bytes = await bytesOf(file, 0, file.size);
  signal.throwIfAborted();
  const fields = { action: "whole", ...consent, size: file.size, mediaType: file.type };
  return await confirmed(ask<UploadWritten>(connection, fields, isWritten, { bytes, signal }), () =>
    signal.aborted ? STOPPED_ON_THE_WAY : MAY_BE_STORED,
  );
}

/** An upload in parts, from its begin on. */
export interface BegunUpload {
  /**
   * Sends the parts that were not answered yet, and tells `onSent` how many bytes were. It rejects with what stopped it
   * and may then be called again: a part sent twice is the same part.
   */
  readonly send: (signal: AbortSignal, onSent: (bytes: number) => void) => Promise<void>;
  /** Makes the object from its parts, after `changed` with the consent given for what a new look answered. */
  readonly finish: (again?: UploadConsent) => Promise<UploadWritten>;
  /** Gives it up, and answers a sentence where its parts may be left. */
  readonly abort: () => Promise<string | undefined>;
  /** Gives it up while the page goes away, with nobody left to read the answer. */
  readonly leave: () => void;
}

/**
 * Begins putting `file`, larger than the `partBytes` of one part, under the name its consent was given for.
 *
 * It answers also where the reader stops it on its way: the upload may be on the server by then, only this answer names
 * it, and whoever asked for it gives it up.
 */
export async function beginUpload(
  connection: DatabaseConnection,
  { file, partBytes }: { readonly file: File; readonly partBytes: number },
  consent: UploadConsent,
  signal: AbortSignal,
): Promise<BegunUpload | Exclude<UploadBeginning, { readonly token: string }>> {
  signal.throwIfAborted();
  const fields = { action: "begin", ...consent, size: file.size, mediaType: file.type };
  const asked = ask<UploadBeginning>(connection, fields, isBeginning, { signal, uncut: true });
  const begun = await confirmed(asked, () => MAY_BE_OPEN);
  return "token" in begun ? begunUpload(connection, { file, partBytes, token: begun.token }) : begun;
}

function begunUpload(
  connection: DatabaseConnection,
  { file, partBytes, token }: { readonly file: File; readonly partBytes: number; readonly token: string },
): BegunUpload {
  const receipts: string[] = [];
  const given = { action: "abort", token };
  return {
    send: async (signal, onSent) => {
      for (let start = receipts.length * partBytes; start < file.size; start += partBytes) {
        const end = Math.min(start + partBytes, file.size);
        // oxlint-disable-next-line no-await-in-loop -- one part is in memory at a time.
        const bytes = await bytesOf(file, start, end);
        signal.throwIfAborted();
        const part = { action: "part", token, number: receipts.length + 1 };
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const { receipt } = await ask<{ readonly receipt: string }>(connection, part, isReceipt, {
          bytes,
          signal,
        });
        receipts.push(receipt);
        onSent(end);
      }
    },
    finish: async (again) => {
      const looked = again === undefined ? {} : { look: again.token, confirmation: again.confirmation };
      const fields = { action: "finish", token, receipts, ...looked };
      return await confirmed(ask<UploadWritten>(connection, fields, isWritten), () => MAY_BE_STORED);
    },
    abort: async () => {
      try {
        await ask(connection, given, isAborted);
        return undefined;
      } catch (error) {
        return error instanceof UploadRefusal ? `${PARTS_MAY_BE_LEFT} ${error.message}` : PARTS_MAY_BE_LEFT;
      }
    },
    leave: () => {
      void appFetch(UPLOAD_ROUTE, { ...requestOf(connection, given), keepalive: true }).catch(() => undefined);
    },
  };
}

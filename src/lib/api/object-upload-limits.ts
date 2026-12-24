import { UPLOAD_PART_BYTES } from "@libredb/provider-sdk/calls";
import { formatBytes } from "@libredb/provider-sdk/values";
import type { NextRequest } from "next/server";
import { readBoundedBytes } from "@/lib/api/bounded-json";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { ObjectRouteError, readObjectRouteBody } from "@/lib/api/object-route";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { readSetting, type SettingSource } from "@/lib/settings/values";

/*
 * WHAT AN UPLOAD MAY COST, AND HOW ITS BYTES ARRIVE.
 *
 * The upload route (`POST /api/db/objects/upload`) holds a file to these bounds:
 * - one larger than `OBJECT_UPLOAD_MAX_BYTES` (`uploadMaxBytes`), 2 GiB unless the operator sets it, or than its kind
 *   takes, is refused before its first byte, and 0 turns uploads off;
 * - a request carries one part at most (`readUploadBody`), so Studio holds one part of a file in memory and never the
 *   file;
 * - a fifth request of one account that carries bytes is refused while four run (`holdUploadBody`), before the route reads
 *   its body, since nothing in a body can be trusted to say whose upload it belongs to. It bounds what the route, the
 *   package and the store do at once, and not what arrives: the framework has read a body whole before any route runs;
 * - a third upload of one account at once is refused (`takeUploadPlace`), since an upload's calls run on the session the
 *   person's own browsing runs on. Both counts are this process's, as the rate limiter's is (./rate-limit).
 *
 * An upload in parts is many requests, and Studio keeps nothing of it but its place in that count. A browser that went
 * away without giving it up would hold the place for good, so one no request named for `UPLOAD_IDLE_MS` is free again. An
 * upload that lost its place that way, or by a restart, takes one again with its next part, and gives it back where that
 * part fails: one that arrives after its upload was given up is of an upload nobody ends again.
 */

/** The most bytes one uploaded file holds where the operator sets no `OBJECT_UPLOAD_MAX_BYTES`: 2 GiB. */
export const OBJECT_UPLOAD_DEFAULT_MAX_BYTES = 2_147_483_648;

/** How many uploads one account runs at once on this server. */
const UPLOADS_PER_ACCOUNT = 2;

/** How long an upload keeps its place with no request naming it: longer than a slow connection takes over one part. */
export const UPLOAD_IDLE_MS = 10 * 60 * 1000;

/**
 * The most bytes of one request's body: a part, and a mebibyte for the fields beside it. The framework cuts a body at
 * 10 MiB without a word (`readObjectRouteBody` in ./object-route), so the bound is under that and a longer body is refused
 * by name.
 */
export const UPLOAD_BODY_BYTE_LIMIT = UPLOAD_PART_BYTES + 1024 * 1024;

const UPLOADS_OFF = "Uploads are turned off on this server: its administrator set OBJECT_UPLOAD_MAX_BYTES to 0.";

/**
 * The most bytes one uploaded file holds, `OBJECT_UPLOAD_MAX_BYTES` as a whole number of bytes; 0 where uploads are off.
 *
 * @throws {ObjectRouteError} 503 `SETTINGS_UNKNOWN`, when a limit is stored and cannot be told.
 * @throws {Error} When it is set to anything else, since a bound nobody can read must not be guessed at.
 */
export function uploadMaxBytes(source: SettingSource = readSetting): number {
  const reading = source("OBJECT_UPLOAD_MAX_BYTES");
  if (reading.from === "default") return OBJECT_UPLOAD_DEFAULT_MAX_BYTES;
  if (reading.from === "unknown") {
    throw new ObjectRouteError(
      unknownSettingSentence("OBJECT_UPLOAD_MAX_BYTES", reading.reason),
      503,
      ApiErrorCode.SETTINGS_UNKNOWN,
    );
  }
  const raw = reading.text;
  const bytes = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(bytes)) {
    throw new Error(
      `OBJECT_UPLOAD_MAX_BYTES must be a whole number of bytes, or 0 to turn uploads off, got ${JSON.stringify(raw)}`,
    );
  }
  return bytes;
}

/** Refuses an upload where the operator turned uploads off, 403. */
export function requireUploadsOn(maxBytes: number): void {
  if (maxBytes === 0) throw new ObjectRouteError(UPLOADS_OFF, 403, ApiErrorCode.OBJECT_UPLOAD_REFUSED);
}

/** Whose bound an upload's size is held to, and what the refusal says of it after the number. */
const SIZE_BOUNDS = Object.freeze({
  server: { taker: "this server", more: " Its administrator can raise OBJECT_UPLOAD_MAX_BYTES." },
  kind: { taker: "an object of this kind", more: "" },
});

/**
 * Refuses a file of `size` bytes past `maxBytes`, the server's bound or that of the object's kind, 413, with both as
 * numbers beside the sentence.
 */
export function requireUploadSize(size: number, maxBytes: number, bound: keyof typeof SIZE_BOUNDS): void {
  if (size <= maxBytes) return;
  const { taker, more } = SIZE_BOUNDS[bound];
  const told = (bytes: number) => `${formatBytes(bytes)} (${bytes.toLocaleString("en-US")} bytes)`;
  throw new ObjectRouteError(
    `The file holds ${told(size)}, and ${taker} takes at most ${told(maxBytes)}.${more}`,
    413,
    ApiErrorCode.OBJECT_UPLOAD_REFUSED,
    { size, limit: maxBytes },
  );
}

/** One upload's place among its account's. */
interface Place {
  /** The requests of the upload running now; an upload with one is never idle. */
  requests: number;
  /** When the last of them ended. */
  lastSeen: number;
  /** Whether one of them succeeded: the upload was begun under this place, or a part of it was received. */
  goesOn: boolean;
}

/** The uploads running now by account and by Studio's id of each. An account with none has no entry. */
const running = new Map<string, Map<string, Place>>();

/** Frees the place of every upload that has been idle for `UPLOAD_IDLE_MS` at `now`. */
function freeIdlePlaces(now: number): void {
  for (const [account, places] of running) {
    for (const [id, place] of places) {
      if (place.requests === 0 && now - place.lastSeen >= UPLOAD_IDLE_MS) places.delete(id);
    }
    if (places.size === 0) running.delete(account);
  }
}

/** One request's hold on its upload's place. */
export interface UploadPlace {
  /** The request ended and the upload goes on: the place is kept for the next one. */
  keep(): void;
  /** The request failed: the place is kept where another request of the upload succeeded under it, or still runs. */
  failed(): void;
  /** The upload ended: the place is free. */
  free(): void;
}

/**
 * Holds the place of upload `id` among `account`'s for one request, taking one where the upload has none.
 *
 * @throws {ObjectRouteError} 429, when the upload has none and the account already runs `UPLOADS_PER_ACCOUNT`.
 */
export function takeUploadPlace(account: string, id: string, clock: () => number = Date.now): UploadPlace {
  freeIdlePlaces(clock());
  const places = running.get(account) ?? new Map<string, Place>();
  const place = places.get(id) ?? { requests: 0, lastSeen: clock(), goesOn: false };
  if (!places.has(id) && places.size >= UPLOADS_PER_ACCOUNT) {
    throw new ObjectRouteError(
      `${UPLOADS_PER_ACCOUNT} uploads of this account are running, which is as many as Studio runs at once. Try again when one has ended.`,
      429,
      ApiErrorCode.OBJECT_UPLOAD_REFUSED,
    );
  }
  places.set(id, place);
  running.set(account, places);
  place.requests += 1;
  const free = () => freeUploadPlace(account, id);
  const ended = () => {
    place.requests -= 1;
    place.lastSeen = clock();
    if (place.requests === 0 && !place.goesOn) free();
  };
  return {
    keep: () => {
      place.goesOn = true;
      ended();
    },
    failed: ended,
    free,
  };
}

/** Frees the place of upload `id` among `account`'s, where it has one. */
export function freeUploadPlace(account: string, id: string): void {
  const places = running.get(account);
  places?.delete(id);
  if (places?.size === 0) running.delete(account);
}

/** The requests with bytes one account runs at once: a part of each of its uploads, and one of each sent again beside it. */
const BODIES_PER_ACCOUNT = 2 * UPLOADS_PER_ACCOUNT;

/** The requests with bytes running now by account. An account with none has no entry. */
const bodies = new Map<string, number>();

/**
 * Counts one request of `account` that carries bytes, until the function it answers is called.
 *
 * @throws {ObjectRouteError} 429, when the account already runs `BODIES_PER_ACCOUNT`.
 */
export function holdUploadBody(account: string): () => void {
  const running = bodies.get(account) ?? 0;
  if (running >= BODIES_PER_ACCOUNT) {
    throw new ObjectRouteError(
      `${BODIES_PER_ACCOUNT} requests of this account are carrying files, which is as many as Studio takes at once. Try again when one has ended.`,
      429,
      ApiErrorCode.OBJECT_UPLOAD_REFUSED,
    );
  }
  bodies.set(account, running + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (bodies.get(account) ?? 0) - 1;
    if (left > 0) bodies.set(account, left);
    else bodies.delete(account);
  };
}

/** Whether the request carries bytes of a file beside its fields. */
export function carriesBytes(req: NextRequest): boolean {
  return /^multipart\/form-data\b/i.test(req.headers.get("content-type") ?? "");
}

/** The field of a multipart body that holds the request's other fields as JSON, and the one that holds the file's bytes. */
const REQUEST_FIELD = "request";
const BYTES_FIELD = "bytes";

const MULTIPART_SHAPE = `this request body is not a multipart form of a "${REQUEST_FIELD}" field holding a JSON object and a "${BYTES_FIELD}" file`;

/**
 * The fields of an upload request's body: a JSON object, or, where the request carries bytes of the file, a multipart
 * form of that object and the bytes, which are answered as the field `bytes`. A body over `UPLOAD_BODY_BYTE_LIMIT` is
 * refused with 413, counted as it is read.
 */
export async function readUploadBody(req: NextRequest): Promise<Record<string, unknown>> {
  if (!carriesBytes(req)) return await readObjectRouteBody(req, UPLOAD_BODY_BYTE_LIMIT);
  const read = await readBoundedBytes(req, UPLOAD_BODY_BYTE_LIMIT);
  if (!read.ok) {
    if (read.reason === "empty") throw new ObjectRouteError("this request carried no body", 400);
    throw new ObjectRouteError(`this request body is larger than ${UPLOAD_BODY_BYTE_LIMIT} bytes`, 413);
  }
  let fields: unknown;
  let bytes: unknown;
  try {
    const form = await new Response(read.bytes, {
      headers: { "content-type": req.headers.get("content-type") ?? "" },
    }).formData();
    fields = JSON.parse(String(form.get(REQUEST_FIELD)));
    bytes = form.get(BYTES_FIELD);
  } catch {
    throw new ObjectRouteError(MULTIPART_SHAPE, 400);
  }
  if (typeof fields !== "object" || fields === null || Array.isArray(fields) || !(bytes instanceof Blob)) {
    throw new ObjectRouteError(MULTIPART_SHAPE, 400);
  }
  return { ...fields, [BYTES_FIELD]: new Uint8Array(await bytes.arrayBuffer()) };
}

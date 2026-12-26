/**
 * What an upload may cost (src/lib/api/object-upload-limits.ts): the operator's bound on a file and the bound of its kind,
 * two uploads per account whose places are held from the begin to the end across requests and freed when nobody names them
 * any more, and a body of one part at most, counted as it is read and answered as its fields beside the bytes.
 *
 * Time is a clock the case moves; no assertion follows a timer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { UPLOAD_PART_BYTES } from "@libredb/provider-sdk/calls";
import { NextRequest } from "next/server";
import {
  freeUploadPlace,
  holdUploadBody,
  OBJECT_UPLOAD_DEFAULT_MAX_BYTES,
  readUploadBody,
  requireUploadSize,
  requireUploadsOn,
  takeUploadPlace,
  UPLOAD_BODY_BYTE_LIMIT,
  UPLOAD_IDLE_MS,
  uploadMaxBytes,
} from "@/lib/api/object-upload-limits";
import { ObjectRouteError } from "@/lib/api/object-route";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { useStoredSettings } from "../../../helpers/stored-settings";

const LIMIT = "OBJECT_UPLOAD_MAX_BYTES";
afterEach(() => {
  delete process.env[LIMIT];
});

/** What `run` threw as an `ObjectRouteError`; a run that does not throw one fails the case. */
async function refusal(run: () => unknown): Promise<ObjectRouteError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ObjectRouteError) return error;
    throw error;
  }
  throw new Error("A refusal was expected.");
}

describe("the size of an uploaded file", () => {
  test("is bounded by the operator's variable, 2 GiB where it is not set, and a value that is no whole number is an error", () => {
    expect(uploadMaxBytes()).toBe(OBJECT_UPLOAD_DEFAULT_MAX_BYTES);
    for (const [raw, bytes] of [
      ["", OBJECT_UPLOAD_DEFAULT_MAX_BYTES],
      [" 1048576 ", 1_048_576],
      ["0", 0],
    ] as const) {
      process.env[LIMIT] = raw;
      expect(uploadMaxBytes()).toBe(bytes);
    }
    for (const raw of ["1GB", "-1", "1.5", "9007199254740993"]) {
      process.env[LIMIT] = raw;
      expect(() => uploadMaxBytes()).toThrow(`OBJECT_UPLOAD_MAX_BYTES must be a whole number of bytes`);
    }
  });

  test("is bounded by the stored limit where the environment sets none, 0 included", () => {
    const remove = useStoredSettings({ OBJECT_UPLOAD_MAX_BYTES: "7" });
    try {
      expect(uploadMaxBytes()).toBe(7);
      process.env[LIMIT] = "5";
      expect(uploadMaxBytes()).toBe(5);
    } finally {
      remove();
    }
    expect(uploadMaxBytes(() => ({ from: "store", text: "0" }))).toBe(0);
  });

  test("has no bound to be held to while the stored limit is not known, 503, unless the environment sets it", async () => {
    for (const reason of ["unread", "refused", "invalid"] as const) {
      expect(await refusal(() => uploadMaxBytes(() => ({ from: "unknown", reason })))).toMatchObject({
        status: 503,
        message: unknownSettingSentence(LIMIT, reason),
      });
    }
    const remove = useStoredSettings("unread");
    try {
      process.env[LIMIT] = "5";
      expect(uploadMaxBytes()).toBe(5);
    } finally {
      remove();
    }
  });

  test("is refused past the server's bound or its kind's, naming whose it is, and altogether where uploads are off", async () => {
    requireUploadsOn(1);
    requireUploadSize(1024, 1024, "server");
    expect(await refusal(() => requireUploadsOn(0))).toMatchObject({
      status: 403,
      code: "OBJECT_UPLOAD_REFUSED",
      message: "Uploads are turned off on this server: its administrator set OBJECT_UPLOAD_MAX_BYTES to 0.",
    });
    expect(await refusal(() => requireUploadSize(2048, 1024, "server"))).toMatchObject({
      status: 413,
      code: "OBJECT_UPLOAD_REFUSED",
      fields: { size: 2048, limit: 1024 },
      message:
        "The file holds 2 KB (2,048 bytes), and this server takes at most 1 KB (1,024 bytes). Its administrator can raise OBJECT_UPLOAD_MAX_BYTES.",
    });
    expect((await refusal(() => requireUploadSize(2048, 1024, "kind"))).message).toBe(
      "The file holds 2 KB (2,048 bytes), and an object of this kind takes at most 1 KB (1,024 bytes).",
    );
  });
});

describe("the uploads of one account", () => {
  test("are two at once, held from one request to the next, another account's apart, and one that ended makes room", async () => {
    const account = randomUUID();
    takeUploadPlace(account, "a").keep();
    const second = takeUploadPlace(account, "b");
    // The upload that has a place goes on, however many run.
    takeUploadPlace(account, "a").keep();
    const refused = await refusal(() => takeUploadPlace(account, "c"));
    expect(refused).toMatchObject({ status: 429, code: "OBJECT_UPLOAD_REFUSED" });
    takeUploadPlace(randomUUID(), "c").free();

    second.free();
    takeUploadPlace(account, "c").free();
    freeUploadPlace(account, "a");
    // Freeing one that has no place is nothing: an abort may follow a restart.
    freeUploadPlace(account, "a");
    takeUploadPlace(account, "d").free();
  });

  test("get back a place a failed request took for itself, and keep one that was there before it", async () => {
    const account = randomUUID();
    takeUploadPlace(account, "goes on").keep();
    takeUploadPlace(account, "goes on").failed();
    // A part that arrives after its upload was given up: nothing names that upload again.
    takeUploadPlace(account, "over").failed();
    const other = takeUploadPlace(account, "other");
    expect((await refusal(() => takeUploadPlace(account, "third"))).status).toBe(429);

    // Two requests of one upload overlap: the place is held until the last of them has ended, and then for the upload
    // only where one of the two was received, whichever took the place and whichever ended first.
    other.free();
    for (const [first, second, held] of [
      ["failed", "failed", false],
      ["failed", "keep", true],
      ["keep", "failed", true],
    ] as const) {
      for (const turned of [false, true]) {
        const pair = [takeUploadPlace(account, "two parts"), takeUploadPlace(account, "two parts")];
        const [one, two] = turned ? pair.toReversed() : pair;
        one?.[first]();
        expect((await refusal(() => takeUploadPlace(account, "third"))).status).toBe(429);
        two?.[second]();
        if (held) expect((await refusal(() => takeUploadPlace(account, "third"))).status).toBe(429);
        else takeUploadPlace(account, "third").free();
        freeUploadPlace(account, "two parts");
      }
    }
    freeUploadPlace(account, "goes on");
  });

  test("lose a place nobody named for ten minutes, and never one whose request still runs", async () => {
    const account = randomUUID();
    let now = 1_000_000;
    const clock = () => now;
    takeUploadPlace(account, "left", clock).keep();
    const running = takeUploadPlace(account, "slow", clock);
    now += UPLOAD_IDLE_MS - 1;
    expect((await refusal(() => takeUploadPlace(account, "new", clock))).status).toBe(429);
    now += 1;
    const taken = takeUploadPlace(account, "new", clock);
    // The place that was left is gone, so its next part waits for room as any other; the running one is not.
    expect((await refusal(() => takeUploadPlace(account, "left", clock))).status).toBe(429);
    takeUploadPlace(account, "slow", clock).keep();
    running.free();
    taken.free();
  });
});

describe("the requests of one account that carry bytes", () => {
  test("are four at once, another account's apart, and one that ended makes room once", async () => {
    const account = randomUUID();
    const held = Array.from({ length: 4 }, () => holdUploadBody(account));
    expect(await refusal(() => holdUploadBody(account))).toMatchObject({
      status: 429,
      code: "OBJECT_UPLOAD_REFUSED",
      message:
        "4 requests of this account are carrying files, which is as many as Studio takes at once. Try again when one has ended.",
    });
    holdUploadBody(randomUUID())();
    held[0]?.();
    held[0]?.();
    held[0] = holdUploadBody(account);
    expect((await refusal(() => holdUploadBody(account))).status).toBe(429);
    for (const release of held) release();
  });
});

/** A request to the upload route with `body`, whose content type the platform writes for a form. */
function request(body: BodyInit, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost/api/db/objects/upload", {
    method: "POST",
    body,
    headers,
    duplex: "half",
  } as ConstructorParameters<typeof NextRequest>[1]);
}

/** A multipart form of `fields` as the request's fields, and `bytes` as the file where there are some. */
function form(fields: unknown, bytes?: Uint8Array<ArrayBuffer>): FormData {
  const body = new FormData();
  body.set("request", typeof fields === "string" ? fields : JSON.stringify(fields));
  if (bytes !== undefined) body.set("bytes", new Blob([bytes]));
  return body;
}

describe("an upload request's body", () => {
  test("is its JSON object, with the file's bytes as they were sent beside it where it carries some", async () => {
    const json = { "content-type": "application/json" };
    expect(await readUploadBody(request(JSON.stringify({ action: "look" }), json))).toEqual({ action: "look" });

    const part = new Uint8Array(randomBytes(UPLOAD_PART_BYTES));
    const read = await readUploadBody(request(form({ action: "part", number: 1 }, part)));
    expect(read).toMatchObject({ action: "part", number: 1 });
    expect(Buffer.compare(read.bytes as Uint8Array, part)).toBe(0);
    // An empty file is a file.
    expect(await readUploadBody(request(form({ action: "whole" }, new Uint8Array())))).toEqual({
      action: "whole",
      bytes: new Uint8Array(),
    });
  });

  test("past the bound is refused by name and never cut, also where it does not say how long it is", async () => {
    // The framework cuts a body at 10 MiB without a word (next.config.ts sets no other bound).
    expect(UPLOAD_BODY_BYTE_LIMIT).toBeLessThan(10 * 1024 * 1024);
    const over = new Uint8Array(UPLOAD_BODY_BYTE_LIMIT);
    const declared = await refusal(() => readUploadBody(request(form({}, over))));
    expect(declared).toMatchObject({
      status: 413,
      message: `this request body is larger than ${UPLOAD_BODY_BYTE_LIMIT} bytes`,
    });
    const undeclared = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new Uint8Array(1024 * 1024)),
    });
    const type = { "content-type": "multipart/form-data; boundary=x" };
    expect((await refusal(() => readUploadBody(request(undeclared, type)))).status).toBe(413);
  });

  test("of any other shape is refused with 400, saying the shape", async () => {
    const shape =
      'this request body is not a multipart form of a "request" field holding a JSON object and a "bytes" file';
    const type = { "content-type": "multipart/form-data; boundary=x" };
    const bodies: [string, NextRequest][] = [
      [shape, request("not a form", type)],
      [shape, request(form("{not json", new Uint8Array(1)))],
      [shape, request(form([1], new Uint8Array(1)))],
      [shape, request(form({ action: "whole" }))],
      ["this request carried no body", request("", type)],
      ["this request body is not valid JSON", request("{", { "content-type": "application/json" })],
    ];
    for (const [message, req] of bodies) {
      // oxlint-disable-next-line no-await-in-loop -- one body at a time, so each refusal is its own case's.
      expect(await refusal(() => readUploadBody(req))).toMatchObject({ status: 400, message });
    }
  });
});

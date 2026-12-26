/**
 * One object as a file (src/lib/api/object-download.ts): the operator's limit, an account's downloads at once, the name
 * and the headers a file takes, and the body read one range for each the browser takes. A file is whole or it is broken
 * off: no way a download ends early ends its body normally.
 *
 * `ObjectContent` is planted here, so a case drives the ranges itself; the route's own test runs the same module over the
 * real facade and host core (tests/api/db/objects-content-package-engine.test.ts). The one timer is driven by hand.
 */
import { afterEach, describe, expect, jest, test } from "bun:test";
import type { ContentReadAnswer, ContentStated } from "@libredb/provider-sdk/calls";
import { ApiErrorCode } from "@/lib/api/error-codes";
import type { ObjectContent } from "@/lib/api/object-content";
import {
  attachmentDisposition,
  DOWNLOADS_PER_ACCOUNT,
  downloadFileName,
  downloadMaxBytes,
  OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES,
  requireDownloadsOn,
  STALLED_DOWNLOAD_MS,
  startDownload,
  takeDownloadSlot,
} from "@/lib/api/object-download";
import { ObjectRouteError } from "@/lib/api/object-route";
import { QueryCancelledError, QueryError } from "@/lib/db/errors";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { useStoredSettings } from "../../../helpers/stored-settings";

const set = process.env.OBJECT_DOWNLOAD_MAX_BYTES;
afterEach(() => {
  if (set === undefined) delete process.env.OBJECT_DOWNLOAD_MAX_BYTES;
  else process.env.OBJECT_DOWNLOAD_MAX_BYTES = set;
});

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
}

const LIMIT = 1_000;
const waiting = (): AbortSignal => new AbortController().signal;
const statedOf = (size: number, fileName = "a.bin"): ContentStated => ({
  size,
  revision: "r1",
  fileName,
  mediaType: "text/html",
});

/**
 * The content of an object of `bytes`, handed over in ranges of `chunk`, each range `answer` replaces its own; the
 * offsets asked for are recorded with the signal of each.
 */
function contentOf(
  bytes: Uint8Array,
  chunk: number,
  answer: (offset: number, caller: AbortSignal) => Promise<ContentReadAnswer> | undefined = () => undefined,
) {
  const asked: { readonly offset: number; readonly caller: AbortSignal }[] = [];
  const content: ObjectContent = {
    stat: async () => statedOf(bytes.byteLength),
    read: async (_stated, offset, caller) => {
      asked.push({ offset, caller });
      return (await answer(offset, caller)) ?? { bytes: bytes.slice(offset, offset + chunk) };
    },
    hold: () => () => {},
  };
  return { content, asked, offsets: () => asked.map(({ offset }) => offset) };
}

/** The most bytes handed to the browser at once. */
const PIECE = 256 * 1024;

const TEN = Uint8Array.from({ length: 10 }, (_, index) => index);

describe("the operator's limit", () => {
  test("is 2 GiB where nothing sets it, and the whole number of bytes that does, 0 included", () => {
    delete process.env.OBJECT_DOWNLOAD_MAX_BYTES;
    expect(downloadMaxBytes()).toBe(OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES);
    expect(OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES).toBe(2 * 1024 ** 3);
    for (const [raw, bytes] of [
      ["", OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES],
      ["  ", OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES],
      ["0", 0],
      [" 52428800 ", 52_428_800],
    ] as const) {
      process.env.OBJECT_DOWNLOAD_MAX_BYTES = raw;
      expect(downloadMaxBytes()).toBe(bytes);
    }
  });

  test("refuses a value nobody can read by name, rather than guessing at a bound", () => {
    for (const raw of ["-1", "10MiB", "1e9", "1.5", "0x10", "9007199254740993"]) {
      process.env.OBJECT_DOWNLOAD_MAX_BYTES = raw;
      expect(() => downloadMaxBytes()).toThrow(
        `OBJECT_DOWNLOAD_MAX_BYTES must be a whole number of bytes, or 0 to turn downloads off, got ${JSON.stringify(raw)}`,
      );
    }
  });

  test("is the stored one where the environment sets none, 0 included", () => {
    delete process.env.OBJECT_DOWNLOAD_MAX_BYTES;
    const remove = useStoredSettings({ OBJECT_DOWNLOAD_MAX_BYTES: "7" });
    try {
      expect(downloadMaxBytes()).toBe(7);
      process.env.OBJECT_DOWNLOAD_MAX_BYTES = "5";
      expect(downloadMaxBytes()).toBe(5);
    } finally {
      remove();
    }
    expect(downloadMaxBytes(() => ({ from: "store", text: "0" }))).toBe(0);
  });

  test("is refused while the stored one is not known, 503, unless the environment sets it", async () => {
    delete process.env.OBJECT_DOWNLOAD_MAX_BYTES;
    for (const reason of ["unread", "refused", "invalid"] as const) {
      const unknown = await failure(() => downloadMaxBytes(() => ({ from: "unknown", reason })));
      expect(unknown).toBeInstanceOf(ObjectRouteError);
      expect(unknown).toMatchObject({
        status: 503,
        message: unknownSettingSentence("OBJECT_DOWNLOAD_MAX_BYTES", reason),
      });
    }
    const remove = useStoredSettings("unread");
    try {
      process.env.OBJECT_DOWNLOAD_MAX_BYTES = "5";
      expect(downloadMaxBytes()).toBe(5);
    } finally {
      remove();
    }
  });

  test("at 0 refuses every download, 403, and at any other lets it start", async () => {
    const refused = await failure(() => requireDownloadsOn(0));
    expect(refused).toBeInstanceOf(ObjectRouteError);
    expect(refused).toMatchObject({ status: 403, code: ApiErrorCode.OBJECT_DOWNLOAD_REFUSED });
    expect(() => requireDownloadsOn(1)).not.toThrow();
  });
});

describe("an account's downloads at once", () => {
  test("are as many as Studio runs, the next refused 429 until one ends, another account's among none of them", async () => {
    const taken = Array.from({ length: DOWNLOADS_PER_ACCOUNT }, () => takeDownloadSlot("a"));
    const refused = await failure(() => takeDownloadSlot("a"));
    expect(refused).toMatchObject({ status: 429, code: ApiErrorCode.OBJECT_DOWNLOAD_REFUSED });
    const other = takeDownloadSlot("b");
    taken[0]?.();
    const again = takeDownloadSlot("a");
    expect(await failure(() => takeDownloadSlot("a"))).toBeInstanceOf(ObjectRouteError);
    for (const giveBack of [taken[1], again, other]) giveBack?.();
    // Every slot is back: the account runs its whole number again.
    const fresh = Array.from({ length: DOWNLOADS_PER_ACCOUNT }, () => takeDownloadSlot("a"));
    for (const giveBack of fresh) giveBack();
  });
});

describe("the name of a file", () => {
  test("keeps a name a file can take, whatever its script", () => {
    for (const name of ["report.csv", "a b+c.txt", "résumé.pdf", "データ.parquet", ".env", "a'b\"c%20.txt"]) {
      expect(downloadFileName(name)).toBe(name);
    }
  });

  test("reaches out of no folder and shows no other ending than its own", () => {
    expect(downloadFileName("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(downloadFileName("a\\b.txt")).toBe("a_b.txt");
    for (const mark of "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069") {
      expect(downloadFileName(`invoice${mark}gpj.exe`)).toBe("invoicegpj.exe");
    }
    expect(downloadFileName("a\r\nSet-Cookie: x\u0000\u2028.txt")).toBe("aSet-Cookie: x.txt");
    expect(downloadFileName("\ud800.txt")).toBe("\ufffd.txt");
  });

  test("is a plain word where nothing a file could be called is left", () => {
    for (const name of ["", "  ", ".", "..", "\u0000\u200e", " .. "]) expect(downloadFileName(name)).toBe("download");
  });

  test("is cut to what a file system holds, before its ending and between two characters", () => {
    const cut = downloadFileName(`${"é".repeat(200)}.parquet`);
    expect(cut.endsWith("é.parquet")).toBe(true);
    expect(Buffer.byteLength(cut)).toBe(254);
    expect(downloadFileName(`${"a".repeat(247)}.parquet`)).toHaveLength(255);
    expect(Buffer.byteLength(downloadFileName("x".repeat(300)))).toBe(255);
    // An ending longer than an extension is part of the name, and so is a name that is nothing but one.
    expect(downloadFileName(`${"a".repeat(260)}.${"b".repeat(17)}`)).toBe("a".repeat(255));
    expect(downloadFileName(`.${"b".repeat(300)}`)).toBe(`.${"b".repeat(254)}`);
  });

  test("is stated twice in the header, whole in UTF-8 and as ASCII nothing breaks out of", () => {
    expect(attachmentDisposition("report.csv")).toBe(
      "attachment; filename=\"report.csv\"; filename*=UTF-8''report.csv",
    );
    expect(attachmentDisposition(`é"%\\'()*.txt`)).toBe(
      "attachment; filename=\"____'()*.txt\"; filename*=UTF-8''%C3%A9%22%25%5C%27%28%29%2A.txt",
    );
    // A character of two code units is one underscore.
    expect(attachmentDisposition("😀.txt")).toBe("attachment; filename=\"_.txt\"; filename*=UTF-8''%F0%9F%98%80.txt");
  });
});

describe("the body of a file", () => {
  test("is read one range for each the browser takes, the first before the response is answered", async () => {
    const fx = contentOf(TEN, 4);
    const { response, ended } = await startDownload(fx.content, statedOf(10), LIMIT, waiting());
    expect(fx.offsets()).toEqual([0]);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect(await reader.read()).toEqual({ done: false, value: TEN.slice(0, 4) });
    expect(fx.offsets()).toEqual([0]);
    expect(await reader.read()).toEqual({ done: false, value: TEN.slice(4, 8) });
    expect(fx.offsets()).toEqual([0, 4]);
    expect(await reader.read()).toEqual({ done: false, value: TEN.slice(8) });
    // The last range was handed over and nobody has taken it yet, so the file has not ended.
    let over = false;
    void ended.then(() => (over = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(over).toBe(false);
    expect((await reader.read()).done).toBe(true);
    await ended;
    expect(fx.offsets()).toEqual([0, 4, 8]);
  });

  test("ends as cancelled when the browser leaves with the last range not taken, a file of one range among them", async () => {
    const { response, ended } = await startDownload(contentOf(TEN, 10).content, statedOf(10), LIMIT, waiting());
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    expect((await reader.read()).value).toEqual(TEN);
    const why = failure(() => ended);
    await reader.cancel();
    expect(await why).toBeInstanceOf(QueryCancelledError);
  });

  test("is handed over in pieces, so a slow browser that goes on taking them is never stopped", async () => {
    // A Buffer, whose own slice() would be a view of the whole range.
    const bytes = Buffer.from(new Uint8Array(2 * PIECE + 5).map((_, index) => index % 251));
    const fx = contentOf(bytes, bytes.byteLength);
    jest.useFakeTimers();
    try {
      const { response, ended } = await startDownload(fx.content, statedOf(bytes.byteLength), 2 ** 30, waiting());
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      const taken: Uint8Array[] = [];
      for (;;) {
        jest.advanceTimersByTime(STALLED_DOWNLOAD_MS - 1);
        const { done, value } = await reader.read();
        if (done) break;
        taken.push(value);
      }
      await ended;
      expect(taken.map(({ byteLength }) => byteLength)).toEqual([PIECE, PIECE, 5]);
      expect(Buffer.concat(taken).equals(bytes)).toBe(true);
      // A piece still waiting for its reader holds itself in memory, not the range it came from.
      expect(taken.map(({ buffer }) => buffer.byteLength)).toEqual([PIECE, PIECE, 5]);
      expect(fx.offsets()).toEqual([0]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("is stopped as cancelled once the browser took nothing for a while, counted from the range before", async () => {
    jest.useFakeTimers();
    try {
      const { response, ended } = await startDownload(contentOf(TEN, 4).content, statedOf(10), LIMIT, waiting());
      const why = failure(() => ended);
      let over = false;
      void why.then(() => (over = true));
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      jest.advanceTimersByTime(STALLED_DOWNLOAD_MS - 1);
      await reader.read();
      jest.advanceTimersByTime(STALLED_DOWNLOAD_MS - 1);
      await reader.read();
      expect(over).toBe(false);
      jest.advanceTimersByTime(STALLED_DOWNLOAD_MS);
      expect(await why).toMatchObject({
        name: "QueryCancelledError",
        message: "The download was stopped: the browser took next to nothing of it for 5 minutes.",
      });
      expect(await failure(() => reader.read())).toEqual(new Error("The download broke off before its end."));
    } finally {
      jest.useRealTimers();
    }
  });

  test("ends in no normal end where the browser left between two pieces of the last range", async () => {
    const bytes = new Uint8Array(PIECE + 5);
    const caller = new AbortController();
    const fx = contentOf(bytes, bytes.byteLength);
    const { response, ended } = await startDownload(fx.content, statedOf(bytes.byteLength), 2 ** 30, caller.signal);
    const why = failure(() => ended);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    caller.abort();
    expect(await failure(() => reader.read())).toEqual(new Error("The download broke off before its end."));
    expect(await why).toBeInstanceOf(QueryCancelledError);
    expect(fx.offsets()).toEqual([0]);
  });

  test("lets go of the range it held once it was stopped, though its response is still open", async () => {
    jest.useFakeTimers();
    try {
      const ranges: WeakRef<ArrayBufferLike>[] = [];
      const start = async () => {
        const fx = contentOf(new Uint8Array(0), 0, async () => {
          const bytes = new Uint8Array(2 * PIECE);
          ranges.push(new WeakRef(bytes.buffer));
          return { bytes };
        });
        const { response, ended } = await startDownload(fx.content, statedOf(4 * PIECE), 2 ** 30, waiting());
        const reader = (response.body as ReadableStream<Uint8Array>).getReader();
        await reader.read();
        return { reader, why: failure(() => ended) };
      };
      // Several, since a collector may keep one alive for a while.
      const open = await Promise.all(Array.from({ length: 8 }, start));
      jest.advanceTimersByTime(STALLED_DOWNLOAD_MS);
      for (const { why } of open) await why;
      Bun.gc(true);
      expect(ranges).toHaveLength(8);
      expect(ranges.filter((range) => range.deref() !== undefined).length).toBeLessThan(4);
      expect(open).toHaveLength(8);
    } finally {
      jest.useRealTimers();
    }
  });

  test("is stopped too where the browser never took the first range", async () => {
    jest.useFakeTimers();
    try {
      const { ended } = await startDownload(contentOf(TEN, 4).content, statedOf(10), LIMIT, waiting());
      const why = failure(() => ended);
      jest.advanceTimersByTime(STALLED_DOWNLOAD_MS);
      expect(await why).toBeInstanceOf(QueryCancelledError);
    } finally {
      jest.useRealTimers();
    }
  });

  test("leaves no timer behind, whichever way it ended", async () => {
    jest.useFakeTimers();
    try {
      const whole = await startDownload(contentOf(TEN, 4).content, statedOf(10), LIMIT, waiting());
      await whole.response.arrayBuffer();
      await whole.ended;
      const caller = new AbortController();
      const left = await startDownload(contentOf(TEN, 4).content, statedOf(10), LIMIT, caller.signal);
      const why = failure(() => left.ended);
      caller.abort();
      await why;
      // A range that answered all the same after the browser left starts none either.
      const late = new AbortController();
      const answered = contentOf(TEN, 4, async (offset) => {
        if (offset > 0) late.abort();
        return { bytes: TEN.slice(offset, offset + 4) };
      });
      const gone = await startDownload(answered.content, statedOf(10), LIMIT, late.signal);
      const reader = (gone.response.body as ReadableStream<Uint8Array>).getReader();
      const reason = failure(() => gone.ended);
      await reader.read();
      await reader.read();
      await reason;
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("states its size, a plain type and an attachment, never the object's own type", async () => {
    const { response, ended } = await startDownload(
      contentOf(TEN, 10).content,
      statedOf(10, "a/b.html"),
      10,
      waiting(),
    );
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": "no-store",
      "content-disposition": "attachment; filename=\"a_b.html\"; filename*=UTF-8''a_b.html",
      "content-type": "application/octet-stream",
      "x-content-type-options": "nosniff",
      "x-libredb-object-size": "10",
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(TEN);
    await ended;
  });

  test("of an empty object ends at once and asks for no range", async () => {
    const fx = contentOf(new Uint8Array(), 4);
    const { response, ended } = await startDownload(fx.content, statedOf(0), LIMIT, waiting());
    expect(response.headers.get("x-libredb-object-size")).toBe("0");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
    await ended;
    expect(fx.offsets()).toEqual([]);
  });

  test("past the limit is refused before any range, with both sizes; at the limit it is handed over", async () => {
    const fx = contentOf(TEN, 10);
    const refused = await failure(() => startDownload(fx.content, statedOf(1_048_577), 1_048_576, waiting()));
    expect(refused).toMatchObject({
      status: 413,
      code: ApiErrorCode.OBJECT_DOWNLOAD_REFUSED,
      fields: { size: 1_048_577, limit: 1_048_576 },
    });
    expect((refused as Error).message).toContain("(1,048,577 bytes)");
    expect((refused as Error).message).toContain("(1,048,576 bytes)");
    expect(fx.offsets()).toEqual([]);
    const whole = await startDownload(fx.content, statedOf(10), 10, waiting());
    await whole.response.arrayBuffer();
    await whole.ended;
  });

  test("whose first range fails or finds the object replaced has no response at all", async () => {
    const thrown = new QueryError("denied");
    expect(
      await failure(() =>
        startDownload(contentOf(TEN, 4, () => Promise.reject(thrown)).content, statedOf(10), LIMIT, waiting()),
      ),
    ).toBe(thrown);
    expect(
      await failure(() =>
        startDownload(contentOf(TEN, 4, async () => ({ changed: true })).content, statedOf(10), LIMIT, waiting()),
      ),
    ).toMatchObject({ status: 409, code: ApiErrorCode.OBJECT_CHANGED });
  });

  test("whose later range fails or finds the object replaced is broken off, never ended, and only Studio is told why", async () => {
    const thrown = new QueryError("reset");
    const failed = await startDownload(
      contentOf(TEN, 4, (offset) => (offset === 0 ? undefined : Promise.reject(thrown))).content,
      statedOf(10),
      LIMIT,
      waiting(),
    );
    const [body, end] = await Promise.all([failure(() => failed.response.arrayBuffer()), failure(() => failed.ended)]);
    // The framework logs what the body ended with, past core's scrub, so it holds nothing the package said.
    expect(body).toEqual(new Error("The download broke off before its end."));
    expect((body as Error).cause).toBeUndefined();
    expect(end).toBe(thrown);

    const replaced = await startDownload(
      contentOf(TEN, 4, (offset) => (offset === 0 ? undefined : Promise.resolve({ changed: true }))).content,
      statedOf(10),
      LIMIT,
      waiting(),
    );
    const [cut, why] = await Promise.all([
      failure(() => replaced.response.arrayBuffer()),
      failure(() => replaced.ended),
    ]);
    expect(cut).toEqual(body);
    expect(why).toMatchObject({ status: 409, code: ApiErrorCode.OBJECT_CHANGED });
  });

  test("ends as cancelled when the browser leaves, by the request or the response, and the running range is told", async () => {
    // The request: a range is in the air when it leaves.
    const caller = new AbortController();
    const reached = Promise.withResolvers<AbortSignal>();
    const running = contentOf(TEN, 4, (offset, signal) => {
      if (offset === 0) return undefined;
      reached.resolve(signal);
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new QueryCancelledError("left")), { once: true });
      });
    });
    const first = await startDownload(running.content, statedOf(10), LIMIT, caller.signal);
    const reading = failure(() => first.response.arrayBuffer());
    const signal = await reached.promise;
    const end = failure(() => first.ended);
    caller.abort();
    expect(signal.aborted).toBe(true);
    expect(await end).toBeInstanceOf(QueryCancelledError);
    expect(await reading).toBeInstanceOf(Error);

    // The response, between two ranges, when no call runs that would tell.
    const idle = contentOf(TEN, 4);
    const second = await startDownload(idle.content, statedOf(10), LIMIT, waiting());
    const ended = failure(() => second.ended);
    await second.response.body?.cancel();
    expect(await ended).toBeInstanceOf(QueryCancelledError);
    expect(idle.offsets()).toEqual([0]);
  });

  test("ends as cancelled when the browser left while the first range was read", async () => {
    const caller = new AbortController();
    const fx = contentOf(TEN, 4, async () => {
      caller.abort();
      return { bytes: TEN.slice(0, 4) };
    });
    const { ended } = await startDownload(fx.content, statedOf(10), LIMIT, caller.signal);
    expect(await failure(() => ended)).toBeInstanceOf(QueryCancelledError);
  });
});

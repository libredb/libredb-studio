import "../../setup-dom";

import { UPLOAD_PART_BYTES } from "@libredb/provider-sdk/calls";
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  beginUpload,
  type BegunUpload,
  lookAt,
  putWhole,
  UploadFileUnreadable,
  UploadRefusal,
} from "@/components/object-upload/upload-requests";
import { type ObjectRouteError, objectRouteErrorBody } from "@/lib/api/object-route";
import { uploadMaxBytes } from "@/lib/api/object-upload-limits";
import type { DatabaseConnection } from "@/lib/types";
import { unknownSettingSentence } from "@/lib/settings/unknown";

/** The requests of an upload (#3874): what is sent for a file, and what each way to end is told as. */

const CONNECTION: DatabaseConnection = {
  id: "store-1",
  name: "Object store",
  type: "acmestore" as string,
  host: "127.0.0.1",
  port: 9000,
  createdAt: new Date(0),
};
const OBJECT = { path: ["reports/q4.csv"], kind: "object" };
const CONSENT = { token: "look-1", confirmation: "Object store" };

type Sent = Record<string, unknown> & { action: string };
interface Request {
  readonly fields: Sent;
  readonly bytes: Uint8Array | undefined;
  readonly init: RequestInit;
}
let requests: Request[];
/** What the server answers a request with, or what the request ends in. */
let answer: (request: Request, turn: number) => Response | Promise<Response>;

const realFetch = globalThis.fetch;
beforeEach(() => {
  requests = [];
  answer = ({ fields }) => {
    if (fields.action === "begin") return Response.json({ token: "upload-1" });
    if (fields.action === "part") return Response.json({ receipt: `r${String(fields.number)}` });
    if (fields.action === "abort") return Response.json({ aborted: true });
    return Response.json({ size: 5, notices: [] });
  };
  globalThis.fetch = (async (url: string | URL, init: RequestInit = {}) => {
    expect(String(url)).toEndWith("/api/db/objects/upload");
    const form = init.body instanceof FormData ? init.body : undefined;
    const bytes = form === undefined ? undefined : new Uint8Array(await (form.get("bytes") as Blob).arrayBuffer());
    const request = { fields: JSON.parse(String(form?.get("request") ?? init.body)) as Sent, bytes, init };
    requests.push(request);
    init.signal?.throwIfAborted();
    return await answer(request, requests.length);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
});

const live = () => new AbortController().signal;
const fileOf = (size: number, type = "text/csv") =>
  new File([new Uint8Array(size).map((_, at) => (at * 31) >> 8)], "q4.csv", { type });
const failure = async (run: Promise<unknown>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("it did not fail");
};
const begun = async (file: File): Promise<BegunUpload> => {
  const upload = await beginUpload(CONNECTION, { file, partBytes: UPLOAD_PART_BYTES }, CONSENT, live());
  if (!("send" in upload)) throw new Error("the upload was not begun");
  return upload;
};
const html = (status: number) => new Response("<html>", { status, headers: { "Content-Type": "text/html" } });

describe("a look and a whole file", () => {
  test("a look names the object, and its answer is the server's", async () => {
    answer = () => Response.json({ refused: "The connection takes no writes." });
    expect(await lookAt(CONNECTION, OBJECT, live())).toEqual({ refused: "The connection takes no writes." });
    expect(requests[0]?.fields).toMatchObject({ action: "look", ...OBJECT, connection: { id: "store-1" } });
    expect(requests[0]?.bytes).toBeUndefined();
  });

  test("a file goes up as it is, with the token and the name typed for it", async () => {
    const file = fileOf(5);
    expect(await putWhole(CONNECTION, file, CONSENT, live())).toEqual({ size: 5, notices: [] });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.fields).toMatchObject({ action: "whole", ...CONSENT, size: 5, mediaType: "text/csv" });
    expect(requests[0]?.bytes).toEqual(new Uint8Array(await file.arrayBuffer()));
  });

  test("an empty file is sent as an empty file", async () => {
    await putWhole(CONNECTION, fileOf(0), CONSENT, live());
    expect([requests[0]?.fields.size, requests[0]?.bytes?.length]).toEqual([0, 0]);
  });

  test("Studio's refusal is an error in its own words", async () => {
    for (const body of [
      { status: 400, json: { error: "Type the connection's name." } },
      { status: 503, json: { error: "The server is away.", code: "CONNECTION_ERROR" } },
    ]) {
      answer = () => Response.json(body.json, { status: body.status });
      const error = await failure(putWhole(CONNECTION, fileOf(5), CONSENT, live()));
      expect(error).toBeInstanceOf(UploadRefusal);
      expect(error.message).toBe(body.json.error);
    }
  });

  test("a limit the server cannot tell is told in the server's words, and nothing was written", async () => {
    const upload = await begun(fileOf(UPLOAD_PART_BYTES + 1));
    // The route's own answer, since the client takes a 5xx without a code for a proxy's.
    const refusal = (await failure(
      (async () => uploadMaxBytes(() => ({ from: "unknown", reason: "unread" })))(),
    )) as ObjectRouteError;
    answer = () => Response.json(objectRouteErrorBody(refusal), { status: refusal.status });
    for (const asked of [
      () => lookAt(CONNECTION, OBJECT, live()),
      () => putWhole(CONNECTION, fileOf(5), CONSENT, live()),
      () => upload.finish(),
    ]) {
      const error = await failure(asked());
      expect(error).toBeInstanceOf(UploadRefusal);
      expect(error.message).toBe(unknownSettingSentence("OBJECT_UPLOAD_MAX_BYTES", "unread"));
    }
  });

  test("anything else that ends a write is told as a file that may be stored, and it is sent once", async () => {
    const endings: [string, typeof answer][] = [
      ["a proxy's page", () => html(502)],
      ["a proxy's JSON", () => Response.json({ error: "upstream timed out" }, { status: 504 })],
      ["a proxy's JSON of a request that took too long", () => Response.json({ error: "x" }, { status: 408 })],
      ["a proxy's JSON of a browser it took for gone", () => Response.json({ error: "x" }, { status: 499 })],
      ["another JSON", () => Response.json({ status: "ok" })],
      ["a written file with no notices", () => Response.json({ size: 5 })],
      ["no value", () => Response.json(null)],
      ["a sign-in page", () => html(200)],
      ["an answer cut short", () => new Response('{"size":')],
      ["no answer", () => Promise.reject(new TypeError("Failed to fetch"))],
    ];
    for (const [, ending] of endings) {
      requests = [];
      answer = ending;
      expect(await putWhole(CONNECTION, fileOf(5), CONSENT, live())).toEqual({
        unconfirmed: "No answer of Studio's arrived, so the file may be stored all the same.",
      });
      expect(requests).toHaveLength(1);
    }
  });

  test("a look that got no answer is an error in Studio's words, not the browser's", async () => {
    answer = () => Promise.reject(new TypeError("Failed to fetch"));
    expect((await failure(lookAt(CONNECTION, OBJECT, live()))).message).toBe("No answer of Studio's arrived.");
  });

  test("a proxy that takes no body of that size is named as one, and nothing was written", async () => {
    answer = () => html(413);
    const error = await failure(putWhole(CONNECTION, fileOf(5), CONSENT, live()));
    expect(error).toBeInstanceOf(UploadRefusal);
    expect(error.message).toBe(
      "A server in front of Studio refused the request as too large (HTTP 413). Its administrator must let requests of 10 MB through.",
    );
    // Studio's own 413 keeps its words.
    answer = () => Response.json({ error: "The file has 3 GB." }, { status: 413 });
    expect((await failure(putWhole(CONNECTION, fileOf(5), CONSENT, live()))).message).toBe("The file has 3 GB.");
  });

  test("stopped while it is on its way, it may be stored; stopped before, nothing was sent", async () => {
    const stop = new AbortController();
    answer = ({ init }) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error));
        stop.abort();
      });
    expect(await putWhole(CONNECTION, fileOf(5), CONSENT, stop.signal)).toEqual({
      unconfirmed: "You stopped this while the file was on its way, so it may be stored all the same.",
    });
    requests = [];
    expect((await failure(putWhole(CONNECTION, fileOf(5), CONSENT, stop.signal))).name).toBe("AbortError");
    expect(requests).toEqual([]);
  });

  test("a file that changed on disk is told as that, and nothing is sent", async () => {
    const file = fileOf(5);
    file.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException("gone", "NotReadableError")) }) as never;
    expect(await failure(putWhole(CONNECTION, file, CONSENT, live()))).toBeInstanceOf(UploadFileUnreadable);
    expect(requests).toEqual([]);
  });

  test("a rate limit is waited out, as long as it says", async () => {
    const waits: number[] = [];
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms: number) => {
      waits.push(ms);
      queueMicrotask(run);
      return 0;
    }) as unknown as typeof setTimeout);
    try {
      const limited = (headers: Record<string, string>) =>
        Response.json({ error: "Too many requests.", code: "RATE_LIMITED" }, { status: 429, headers });
      answer = (_request, turn) =>
        turn === 1
          ? limited({ "Retry-After": "17" })
          : turn === 2
            ? limited({})
            : Response.json({ size: 5, notices: [] });
      expect(await putWhole(CONNECTION, fileOf(5), CONSENT, live())).toEqual({ size: 5, notices: [] });
      expect(waits).toEqual([17_000, 5_000]);
      expect(requests).toHaveLength(3);
      // Another 429 is a refusal: two uploads of the account run already.
      answer = () => Response.json({ error: "Two run.", code: "OBJECT_UPLOAD_REFUSED" }, { status: 429 });
      expect((await failure(putWhole(CONNECTION, fileOf(5), CONSENT, live()))).message).toBe("Two run.");
    } finally {
      timer.mockRestore();
    }
  });

  test("a stop ends the wait for a rate limit", async () => {
    const stop = new AbortController();
    answer = () => {
      queueMicrotask(() => stop.abort());
      return Response.json({ error: "x", code: "RATE_LIMITED" }, { status: 429, headers: { "Retry-After": "3600" } });
    };
    const error = await failure(putWhole(CONNECTION, fileOf(5), CONSENT, stop.signal));
    // The rate limit refused the only request that was sent, so this one is known not to have been carried out.
    expect(error).toBeInstanceOf(UploadRefusal);
    expect(error.message).toBe("You stopped the upload, and nothing was stored.");
    expect(requests).toHaveLength(1);
  });
});

describe("a file in parts", () => {
  const SIZE = 2 * UPLOAD_PART_BYTES + 7;

  test("is begun, sent part by part in order, each once, and finished with what the parts answered", async () => {
    const file = fileOf(SIZE);
    const upload = await begun(file);
    const sent: number[] = [];
    await upload.send(live(), (bytes) => sent.push(bytes));
    expect(sent).toEqual([UPLOAD_PART_BYTES, 2 * UPLOAD_PART_BYTES, SIZE]);
    await upload.finish();
    expect(requests.map(({ fields: { action, number } }) => [action, number])).toEqual([
      ["begin", undefined],
      ["part", 1],
      ["part", 2],
      ["part", 3],
      ["finish", undefined],
    ]);
    expect(requests[0]?.fields).toMatchObject({ ...CONSENT, size: SIZE, mediaType: "text/csv" });
    const whole = Buffer.concat(requests.slice(1, 4).map(({ bytes }) => bytes as Uint8Array));
    expect(Buffer.compare(whole, Buffer.from(await file.arrayBuffer()))).toBe(0);
    expect(requests[4]?.fields).toMatchObject({ token: "upload-1", receipts: ["r1", "r2", "r3"] });
    expect(requests[4]?.fields).not.toHaveProperty("look");
  });

  test("goes on from the part that failed", async () => {
    const normal = answer;
    answer = (request, turn) => (turn === 3 ? html(502) : normal(request, turn));
    const upload = await begun(fileOf(SIZE));
    const sent: number[] = [];
    expect((await failure(upload.send(live(), (bytes) => sent.push(bytes)))).message).toBe(
      "The request failed with HTTP 502.",
    );
    expect(sent).toEqual([UPLOAD_PART_BYTES]);
    await upload.send(live(), (bytes) => sent.push(bytes));
    expect(sent).toEqual([UPLOAD_PART_BYTES, 2 * UPLOAD_PART_BYTES, SIZE]);
    expect(requests.map(({ fields }) => fields.number)).toEqual([undefined, 1, 2, 2, 3]);
  });

  test("is finished again with a new look and the name typed for it", async () => {
    const upload = await begun(fileOf(SIZE));
    answer = () => Response.json({ changed: true });
    expect(await upload.finish()).toEqual({ changed: true });
    await upload.finish({ token: "look-2", confirmation: "Object store" });
    expect(requests.at(-1)?.fields).toMatchObject({
      action: "finish",
      token: "upload-1",
      look: "look-2",
      confirmation: "Object store",
    });
    answer = () => html(504);
    expect(await upload.finish()).toEqual({
      unconfirmed: "No answer of Studio's arrived, so the file may be stored all the same.",
    });
  });

  test("a begin that is not begun says so, and one the reader stopped is still answered", async () => {
    answer = () => Response.json({ changed: true });
    expect(
      await beginUpload(CONNECTION, { file: fileOf(SIZE), partBytes: UPLOAD_PART_BYTES }, CONSENT, live()),
    ).toEqual({ changed: true });
    answer = () => html(502);
    expect(
      await beginUpload(CONNECTION, { file: fileOf(SIZE), partBytes: UPLOAD_PART_BYTES }, CONSENT, live()),
    ).toEqual({
      unconfirmed:
        "No answer of Studio's arrived. Your file is not stored, but an unfinished upload may be left on the server.",
    });
    // The upload is on the server by now, and only this answer names it: whoever stopped it has to give it up.
    const stop = new AbortController();
    const begin = () =>
      beginUpload(CONNECTION, { file: fileOf(SIZE), partBytes: UPLOAD_PART_BYTES }, CONSENT, stop.signal);
    answer = ({ init }) => {
      stop.abort();
      expect(init.signal ?? undefined).toBeUndefined();
      return Response.json({ token: "upload-1" });
    };
    expect(await begin()).toHaveProperty("abort");
    // Stopped before it, nothing is sent.
    requests = [];
    expect((await failure(begin())).name).toBe("AbortError");
    expect(requests).toEqual([]);
  });

  test("an answer that is not Studio's begins nothing, receives no part and gives nothing up", async () => {
    const upload = await begun(fileOf(SIZE));
    for (const other of [{ status: "ok" }, null, { token: 1, receipt: 1, aborted: "yes" }]) {
      answer = () => Response.json(other);
      const begin = beginUpload(CONNECTION, { file: fileOf(SIZE), partBytes: UPLOAD_PART_BYTES }, CONSENT, live());
      expect(await begin).toEqual({
        unconfirmed:
          "No answer of Studio's arrived. Your file is not stored, but an unfinished upload may be left on the server.",
      });
      const sent: number[] = [];
      const error = await failure(upload.send(live(), (bytes) => sent.push(bytes)));
      expect([error.message, sent]).toEqual(["The answer was not Studio's.", []]);
      expect(await upload.abort()).toBe("The parts that were sent may still be on the server.");
    }
  });

  test("a stop ends the wait of a begin for a rate limit", async () => {
    const stop = new AbortController();
    answer = () => {
      queueMicrotask(() => stop.abort());
      return Response.json({ error: "x", code: "RATE_LIMITED" }, { status: 429, headers: { "Retry-After": "3600" } });
    };
    const file = fileOf(SIZE);
    const error = await failure(beginUpload(CONNECTION, { file, partBytes: UPLOAD_PART_BYTES }, CONSENT, stop.signal));
    expect(error.message).toBe("You stopped the upload, and nothing was stored.");
    expect(requests).toHaveLength(1);
  });

  test("is given up with one request, and an abort that failed says what may be left", async () => {
    const upload = await begun(fileOf(SIZE));
    expect(await upload.abort()).toBeUndefined();
    expect(requests.at(-1)?.fields).toMatchObject({ action: "abort", token: "upload-1" });
    answer = () => Response.json({ error: "The server refused it." }, { status: 400 });
    expect(await upload.abort()).toBe("The parts that were sent may still be on the server. The server refused it.");
    answer = () => html(502);
    expect(await upload.abort()).toBe("The parts that were sent may still be on the server.");
    // The page goes away: the request outlives it, and nothing is left to throw.
    answer = () => Promise.reject(new TypeError("gone"));
    upload.leave();
    await Promise.resolve();
    expect(requests.at(-1)?.fields).toMatchObject({ action: "abort", token: "upload-1" });
    expect(requests.at(-1)?.init.keepalive).toBe(true);
  });
});

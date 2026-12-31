import { afterEach, describe, expect, test } from "bun:test";
import { readObjectFile } from "@/lib/export/object-file";
import type { DatabaseConnection } from "@/lib/types";

/** One object read as a file (#3855): the request, the progress, and every way the file can fail to be whole. */

const CONNECTION: DatabaseConnection = {
  id: "store-1",
  name: "Object store",
  type: "acmestore" as string,
  host: "127.0.0.1",
  port: 9000,
  createdAt: new Date(0),
};
const OBJECT = { path: ["reports/q4.csv"], kind: "object" };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const headers = (
  size: string | null,
  disposition: string | null = "attachment; filename=\"q4.csv\"; filename*=UTF-8''q4.csv",
) => ({
  ...(disposition === null ? {} : { "Content-Disposition": disposition }),
  ...(size === null ? {} : { "X-LibreDB-Object-Size": size }),
});

/** What the route answers next, and the request it was asked with. */
function answer(response: () => Response | Promise<Response>) {
  const asked: { url: string; body: Record<string, unknown>; signal: AbortSignal | null | undefined }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    asked.push({ url: String(url), body: JSON.parse(String(init?.body)), signal: init?.signal });
    return response();
  }) as typeof fetch;
  return asked;
}

/** A body of `chunks` that then ends, or breaks off where `broken`. */
const bodyOf = (chunks: readonly Uint8Array[], broken = false): ReadableStream<Uint8Array> => {
  let next = 0;
  return new ReadableStream({
    pull(controller) {
      const chunk = chunks[next];
      next += 1;
      if (chunk !== undefined) controller.enqueue(chunk);
      else if (broken) controller.error(new TypeError("network error"));
      else controller.close();
    },
  });
};

const read = (onProgress: (received: number, size: number) => void = () => {}, signal = new AbortController().signal) =>
  readObjectFile(CONNECTION, OBJECT, { signal, onProgress });

const failure = async (run: Promise<unknown>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("it did not fail");
};

describe("an object read as a file", () => {
  test("asks the content route for the download and hands over the bytes, the name and each step", async () => {
    const parts = [new Uint8Array([0, 255, 128]), new Uint8Array([10, 13])];
    const asked = answer(() => new Response(bodyOf(parts), { headers: headers("5") }));
    const steps: [number, number][] = [];
    const signal = new AbortController().signal;
    const { blob, fileName } = await read((...step) => steps.push(step), signal);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([0, 255, 128, 10, 13]));
    expect(fileName).toBe("q4.csv");
    expect(steps).toEqual([
      [3, 5],
      [5, 5],
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toEndWith("/api/db/objects/content");
    expect(asked[0]?.body).toMatchObject({ path: ["reports/q4.csv"], kind: "object", action: "download" });
    expect(asked[0]?.body.connection).toMatchObject({ id: "store-1" });
    expect(asked[0]?.signal).toBe(signal);
  });

  test("a file of many pieces keeps their order over the bytes the page holds at once", async () => {
    const bytes = new Uint8Array(20 * 1024 * 1024).map((_, i) => (i * 31) >> 8);
    const chunks: Uint8Array[] = [];
    for (let at = 0; at < bytes.length; at += 700_001) chunks.push(bytes.slice(at, at + 700_001));
    answer(() => new Response(bodyOf(chunks), { headers: headers(String(bytes.length)) }));
    const { blob } = await read();
    expect(Bun.hash(await blob.arrayBuffer())).toBe(Bun.hash(bytes));
  });

  test("an empty object is an empty file", async () => {
    answer(() => new Response(bodyOf([]), { headers: headers("0") }));
    expect((await read()).blob.size).toBe(0);
  });

  test("the name is the encoded one, not its ASCII stand-in", async () => {
    const disposition = "attachment; filename=\"r_sum_ _.csv\"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%C4%9F.csv";
    answer(() => new Response(bodyOf([]), { headers: headers("0", disposition) }));
    expect((await read()).fileName).toBe("r\u00e9sum\u00e9 \u011f.csv");
  });

  test("a refusal is the route's own sentence, and one without a sentence names its status", async () => {
    answer(() =>
      Response.json({ error: "The object holds 3.0 GB, and this server hands over at most 2.0 GB." }, { status: 413 }),
    );
    expect((await failure(read())).message).toBe("The object holds 3.0 GB, and this server hands over at most 2.0 GB.");
    answer(() => new Response("<html>", { status: 502 }));
    expect((await failure(read())).message).toBe("The request failed with HTTP 502");
  });

  test("a response that breaks off is an error that says how much arrived", async () => {
    answer(() => new Response(bodyOf([new Uint8Array(1024)], true), { headers: headers("4096") }));
    const error = await failure(read());
    expect(error.message).toBe("1 KB of 4 KB arrived, and then the connection broke off.");
    expect((error.cause as Error).message).toBe("network error");
  });

  // Over HTTP/1.0 a response that broke off ends as a whole one does.
  test("a response that ends short, or holds more than the size stated, is no file", async () => {
    for (const [size, stated] of [
      ["4096", "4 KB"],
      ["512", "512 B"],
    ] as const) {
      answer(() => new Response(bodyOf([new Uint8Array(1024)]), { headers: headers(size) }));
      expect((await failure(read())).message).toBe(`1 KB arrived, and the server had stated ${stated}.`);
    }
  });

  test("a response that states no size or no name is refused, never guessed at", async () => {
    for (const size of [null, "", "1e3", "-1"]) {
      answer(() => new Response(bodyOf([]), { headers: headers(size) }));
      expect((await failure(read())).message).toStartWith("The server did not state the size of this object");
    }
    answer(() => new Response(bodyOf([]), { headers: headers("0", null) }));
    expect((await failure(read())).message).toStartWith("The server named no file");
    answer(() => new Response(null, { headers: headers("0") }));
    expect((await failure(read())).message).toStartWith("The server answered with no file");
  });

  test("a stop half way is the stop itself, not a broken download", async () => {
    const stop = new AbortController();
    answer(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(8));
              stop.signal.addEventListener("abort", () => controller.error(stop.signal.reason));
            },
          }),
          { headers: headers("16") },
        ),
    );
    const error = await failure(read(() => stop.abort(), stop.signal));
    expect(error.name).toBe("AbortError");
  });
});

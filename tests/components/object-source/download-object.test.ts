import "../../setup-dom";
import { mockToastDismiss, mockToastError, mockToastLoading, mockToastSuccess } from "../../helpers/mock-sonner";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { downloadObject } from "@/components/object-source/download-object";
import type { DatabaseConnection } from "@/lib/types";

/** What the reader sees of a download (#3855): progress with Cancel, then the file or a sentence, and never both. */

const CONNECTION: DatabaseConnection = {
  id: "store-1",
  name: "Object store",
  type: "acmestore" as string,
  host: "127.0.0.1",
  port: 9000,
  createdAt: new Date(0),
};
const OBJECT = { path: ["reports/q4.csv"], kind: "object", name: "reports/q4.csv" };
const HEADERS = { "Content-Disposition": "attachment; filename=\"q4.csv\"; filename*=UTF-8''q4.csv" };

const realFetch = globalThis.fetch;
const { createObjectURL, revokeObjectURL } = URL;
const realClick = HTMLAnchorElement.prototype.click;
let saved: { name: string; blob: Blob | undefined }[] = [];

beforeEach(() => {
  saved = [];
  let last: Blob | undefined;
  URL.createObjectURL = (blob: Blob) => {
    last = blob;
    return "blob:test/1";
  };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: last });
  };
  for (const each of [mockToastDismiss, mockToastError, mockToastLoading, mockToastSuccess]) each.mockClear();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  HTMLAnchorElement.prototype.click = realClick;
});

const answer = (response: (signal: AbortSignal) => Response): void => {
  globalThis.fetch = (async (_url: string | URL, init?: RequestInit) =>
    response(init?.signal as AbortSignal)) as typeof fetch;
};
/** `pieces` pieces of `size` bytes in all. */
const inPieces = (size: number, pieces: number): Response => {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === pieces) return controller.close();
      sent += 1;
      controller.enqueue(new Uint8Array(size / pieces));
    },
  });
  return new Response(body, { headers: { ...HEADERS, "X-LibreDB-Object-Size": String(size) } });
};
/** The options of the toast the reader sees now. */
const shown = () =>
  mockToastLoading.mock.calls.at(-1)?.[1] as {
    id?: string;
    description?: ReactElement<{ children: string; "aria-live": string }>;
    duration: number;
    cancel: { label: string; onClick: () => void };
  };

describe("a download the reader started", () => {
  test("shows how much has arrived, saves the file under its own name and says so", async () => {
    answer(() => inPieces(4096, 4));
    await downloadObject(CONNECTION, OBJECT);
    const told = ({ id, description }: ReturnType<typeof shown>) => [id, description?.props.children];
    const calls = mockToastLoading.mock.calls as unknown as [string, ReturnType<typeof shown>][];
    expect(calls.map(([title, options]) => [title, ...told(options)])).toEqual([
      ["Downloading reports/q4.csv", undefined, undefined],
      ["Downloading reports/q4.csv", "loading-toast", "1 KB of 4 KB"],
      ["Downloading reports/q4.csv", "loading-toast", "2 KB of 4 KB"],
      ["Downloading reports/q4.csv", "loading-toast", "3 KB of 4 KB"],
      ["Downloading reports/q4.csv", "loading-toast", "4 KB of 4 KB"],
    ]);
    // It stays until the download ended, with its way out on it at every step.
    for (const [, options] of mockToastLoading.mock.calls) {
      expect(options).toMatchObject({ duration: Number.POSITIVE_INFINITY, cancel: { label: "Cancel" } });
    }
    expect(saved.map(({ name, blob }) => [name, blob?.size])).toEqual([["q4.csv", 4096]]);
    expect(mockToastSuccess.mock.calls as unknown[]).toEqual([["Downloaded q4.csv"]]);
    expect(mockToastDismiss.mock.calls).toEqual([["loading-toast"]]);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("changes the toast once per whole percent, however many pieces arrive", async () => {
    answer(() => inPieces(100_000, 5_000));
    await downloadObject(CONNECTION, OBJECT);
    expect(mockToastLoading.mock.calls.length).toBeLessThanOrEqual(102);
    expect(shown().description?.props).toEqual({
      children: "97.66 KB of 97.66 KB",
      // The toaster is a live region, and a screen reader would read out every one of them.
      "aria-live": "off",
    });
  });

  test("a failure is a message with the reason that stays until it is closed, and no file", async () => {
    answer(() => Response.json({ error: "The server has no object." }, { status: 409 }));
    await downloadObject(CONNECTION, OBJECT);
    expect(mockToastError.mock.calls as unknown[]).toEqual([
      [
        "reports/q4.csv was not downloaded",
        { description: "The server has no object.", duration: Number.POSITIVE_INFINITY, closeButton: true },
      ],
    ]);
    expect(saved).toEqual([]);
    expect(mockToastDismiss.mock.calls).toEqual([["loading-toast"]]);
  });

  test("Cancel stops the request and leaves no file and no message, and the next download runs", async () => {
    const signals: AbortSignal[] = [];
    answer((signal) => {
      signals.push(signal);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1024));
          signal.addEventListener("abort", () => controller.error(signal.reason));
        },
      });
      return new Response(body, { headers: { ...HEADERS, "X-LibreDB-Object-Size": "4096" } });
    });
    const run = downloadObject(CONNECTION, OBJECT);
    while (shown().description === undefined) await Promise.resolve();
    shown().cancel.onClick();
    await run;
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect([saved.length, mockToastError.mock.calls.length, mockToastSuccess.mock.calls.length]).toEqual([0, 0, 0]);
    expect(mockToastDismiss.mock.calls).toEqual([["loading-toast"]]);

    answer(() => inPieces(4, 1));
    await downloadObject(CONNECTION, OBJECT);
    expect(saved.map(({ name }) => name)).toEqual(["q4.csv"]);
  });

  test("Cancel after the last byte still saves nothing", async () => {
    answer(() => inPieces(4, 1));
    const run = downloadObject(CONNECTION, OBJECT);
    while (shown().description === undefined) await Promise.resolve();
    shown().cancel.onClick();
    await run;
    expect(saved).toEqual([]);
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });
});

/**
 * One stored object read into the browser as a file (#3855), through the content route's `download`.
 *
 * What arrives is moved into Blobs piece by piece, which the browser keeps outside the page's own memory, and the file is
 * those Blobs in a row. A form post would need no Blob, but an error answer to one replaces the page, and the CSP forbids
 * a hidden frame.
 *
 * A FILE IS WHOLE OR IT IS AN ERROR. The route breaks the response off where the object is replaced half way, and over
 * HTTP/1.0 that looks like a normal end (src/lib/api/object-download.ts), so what arrived is held to the size the route
 * states.
 */
import { formatBytes } from "@libredb/provider-sdk/values";
import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import { appFetch } from "@/lib/config/base-path";
import type { DatabaseConnection } from "@/lib/types";

/** The object a download reads, by its address and its kind. */
export interface DownloadableObject {
  readonly path: readonly string[];
  readonly kind: string;
}

export interface ObjectFile {
  readonly blob: Blob;
  readonly fileName: string;
}

export interface ObjectFileOptions {
  readonly signal: AbortSignal;
  /** Called as bytes arrive, with how many there are so far and how many the whole file has. */
  readonly onProgress: (received: number, size: number) => void;
}

/** How many bytes the page itself holds before they go into a Blob. */
const PIECE_BYTES = 8 * 1024 * 1024;

/** The file's name from the route's `Content-Disposition`, whose `filename*` is percent-encoded UTF-8. */
function fileNameOf(headers: Headers): string {
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(headers.get("Content-Disposition") ?? "")?.[1];
  if (encoded === undefined) throw new Error("The server named no file for this object.");
  return decodeURIComponent(encoded);
}

/** The whole file's size as the route states it. */
function sizeOf(headers: Headers): number {
  const stated = headers.get("X-LibreDB-Object-Size") ?? "";
  if (!/^\d+$/.test(stated)) {
    throw new Error(
      "The server did not state the size of this object, so Studio cannot tell whether the file is whole.",
    );
  }
  return Number(stated);
}

/**
 * The bytes of `object` and the name of their file.
 *
 * @throws The route's own sentence where it refuses, the signal's reason where the caller stopped it, and an error that
 *   says how much arrived where the response ended before the whole file did.
 */
export async function readObjectFile(
  connection: DatabaseConnection,
  { path, kind }: DownloadableObject,
  { signal, onProgress }: ObjectFileOptions,
): Promise<ObjectFile> {
  const response = await appFetch("/api/db/objects/content", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...buildConnectionPayload(connection), path, kind, action: "download" }),
    signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `The request failed with HTTP ${response.status}`);
  }
  const fileName = fileNameOf(response.headers);
  const size = sizeOf(response.headers);
  let received = 0;
  if (response.body === null) throw new Error("The server answered with no file.");
  const reader = response.body.getReader();
  const pieces: Blob[] = [];
  let held: Uint8Array<ArrayBuffer>[] = [];
  let heldBytes = 0;
  const letGo = (): void => {
    pieces.push(new Blob(held));
    held = [];
    heldBytes = 0;
  };
  try {
    for (let step = await reader.read(); !step.done; step = await reader.read()) {
      held.push(step.value);
      heldBytes += step.value.byteLength;
      received += step.value.byteLength;
      if (heldBytes >= PIECE_BYTES) letGo();
      onProgress(received, size);
    }
  } catch (error) {
    // The browser's own words for a broken response, "network error", say neither what happened nor what to do.
    if (signal.aborted) throw error;
    const arrived = `${formatBytes(received)} of ${formatBytes(size)}`;
    throw new Error(`${arrived} arrived, and then the connection broke off.`, { cause: error });
  }
  if (received !== size) {
    throw new Error(`${formatBytes(received)} arrived, and the server had stated ${formatBytes(size)}.`);
  }
  letGo();
  return { blob: new Blob(pieces), fileName };
}

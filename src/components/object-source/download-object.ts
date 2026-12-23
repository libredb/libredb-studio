/**
 * Download, as the reader sees it (#3855): a toast with how much has arrived and Cancel, then the file, or a sentence.
 *
 * A toast rather than a state of the pane or the row that started it, because a download outlives both: the reader may
 * switch tabs, or open the object tree over the Keys panel, while a large file arrives.
 */
import { formatBytes } from "@libredb/provider-sdk/values";
import { createElement } from "react";
import { toast } from "sonner";
import { downloadBlob } from "@/lib/export/download";
import { type DownloadableObject, readObjectFile } from "@/lib/export/object-file";
import type { DatabaseConnection } from "@/lib/types";

/** Reads `object` and saves it as a file. It never throws: whatever ends the download is said in a toast. */
export async function downloadObject(
  connection: DatabaseConnection,
  object: DownloadableObject & { readonly name: string },
): Promise<void> {
  const stop = new AbortController();
  const waiting = `Downloading ${object.name}`;
  const cancel = { label: "Cancel", onClick: () => stop.abort() };
  const id = toast.loading(waiting, { duration: Number.POSITIVE_INFINITY, cancel });
  let shown = -1;
  try {
    const { blob, fileName } = await readObjectFile(connection, object, {
      signal: stop.signal,
      onProgress: (received, size) => {
        // One change per whole percent: a large file arrives in tens of thousands of pieces.
        const percent = Math.floor((received / size) * 100);
        if (percent === shown || stop.signal.aborted) return;
        shown = percent;
        toast.loading(waiting, {
          id,
          duration: Number.POSITIVE_INFINITY,
          cancel,
          // The toaster is a live region, and a screen reader would read out every percent.
          description: createElement(
            "span",
            { "aria-live": "off" },
            `${formatBytes(received)} of ${formatBytes(size)}`,
          ),
        });
      },
    });
    // Cancel may come after the last byte, and then it still means no file.
    if (stop.signal.aborted) return;
    downloadBlob(blob, fileName);
    toast.success(`Downloaded ${fileName}`);
  } catch (error) {
    if (stop.signal.aborted) return;
    // It stays until it is closed: the reader may have turned to something else while a large file arrived.
    toast.error(`${object.name} was not downloaded`, {
      description: error instanceof Error ? error.message : String(error),
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
  } finally {
    toast.dismiss(id);
  }
}

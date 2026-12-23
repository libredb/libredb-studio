"use client";

/**
 * An object that is an image, drawn as one (#3856): the first tab of its page, Studio's own and no part of the
 * definition the engine answered.
 *
 * WHAT IS DRAWN IS STUDIO'S CHOICE. The type comes from a closed list and never from the object's own words, and the
 * bytes go into an `<img>`, where an image runs no script and loads nothing, an SVG among them.
 *
 * THE BYTES GET NO ADDRESS ON STUDIO'S ORIGIN. They are the image's own address, a `data:` one, which the
 * Content-Security-Policy allows already (`img-src`, src/lib/security/headers.ts). A Blob URL belongs to the page that
 * made it: opened in a tab of its own, an SVG there runs its script as the signed-in person, which this policy does not
 * stop. A `data:` address belongs to nobody.
 *
 * THE BYTES ARE READ WHEN THE TAB IS OPENED, not when the page is: each read is a download, with its record and its
 * place among the account's downloads (src/app/api/db/objects/content/route.ts). The page itself asks only what the
 * object is.
 */
import { formatBytes } from "@libredb/provider-sdk/values";
import { Download, FileWarning, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { type DownloadableObject, readObjectFile, statObjectFile } from "@/lib/export/object-file";
import type { DatabaseConnection } from "@/lib/types";

const IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml",
]);

/** The largest object drawn. A larger one is offered as a file. */
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** What shows through a transparent image: squares of two greys, so neither a black nor a white drawing is lost. */
const BEHIND = { background: "repeating-conic-gradient(#808080 0 25%, #a8a8a8 0 50%) 0 0 / 16px 16px" };

/** An object the page draws: one of `IMAGE_TYPES`, and how many bytes it has, where the last answer about it says. */
export interface ObjectImageFacts {
  readonly type: string;
  readonly size?: number;
}

/** The image type `mediaType` names, its parameters left off, or undefined for anything Studio does not draw. */
function imageTypeOf(mediaType: string | null): string | undefined {
  const type = mediaType?.split(";", 1)[0].trim().toLowerCase();
  return type !== undefined && IMAGE_TYPES.has(type) ? type : undefined;
}

/** One reading of a page: whose object it shows, and which of its readings this is. */
export interface PageReading {
  readonly of: string;
  readonly at: string;
}

/**
 * What the image at `object` is, or undefined where the object is none, or none is known of.
 *
 * Each `reading` of the page asks once, and undefined asks nothing. Until it is answered, the object is what it was
 * before, also where the reader comes back to it from another object's page. Where it fails, the object keeps its type and loses its size, so a
 * reader on the Image tab stays there and the image's own read tells them why. An object whose facts were never read has
 * no tab: its Download says why in the server's own sentence.
 */
export function useObjectImage(
  connection: DatabaseConnection | null,
  object: DownloadableObject,
  reading: PageReading | undefined,
): ObjectImageFacts | undefined {
  const [known, setKnown] = useState<ReadonlyMap<string, ObjectImageFacts | undefined>>(new Map());
  const { of, at } = reading ?? {};
  const ask = useStableCallback(async (signal: AbortSignal): Promise<ObjectImageFacts | undefined> => {
    if (connection === null) return undefined;
    const facts = await statObjectFile(connection, object, signal);
    if ("unavailable" in facts) return undefined;
    const type = imageTypeOf(facts.mediaType);
    return type === undefined ? undefined : { type, size: facts.size };
  });
  useEffect(() => {
    if (of === undefined) return;
    const leave = new AbortController();
    ask(leave.signal).then(
      (image) => {
        if (!leave.signal.aborted) setKnown((before) => new Map(before).set(of, image));
      },
      () => {
        if (leave.signal.aborted) return;
        setKnown((before) => {
          const type = before.get(of)?.type;
          return type === undefined ? before : new Map(before).set(of, { type });
        });
      },
    );
    return () => leave.abort();
  }, [ask, of, at]);
  return of === undefined ? undefined : known.get(of);
}

/** The address of the image of `type` that `bytes` are: the bytes themselves. */
async function addressOf(bytes: Blob, type: string): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error ?? new Error("The browser could not read the image it was sent."));
  reader.readAsDataURL(bytes.slice(0, bytes.size, type));
  return await promise;
}

type Shown =
  | { readonly state: "reading" }
  | { readonly state: "large"; readonly size: number }
  | { readonly state: "read"; readonly src: string; readonly type: string; readonly size: number }
  /** The bytes did not arrive, so the reader may ask again. */
  | { readonly state: "unread"; readonly sentence: string }
  /** The bytes arrived and are no image of their type. */
  | { readonly state: "undrawable"; readonly sentence: string };

export interface ObjectImageProps {
  readonly connection: DatabaseConnection;
  readonly object: DownloadableObject;
  readonly image: ObjectImageFacts;
  /** The object's name, which is what the image is called for a reader who does not see it. */
  readonly name: string;
  readonly onDownload: () => void;
}

/** One image. Mount it under a `key` that names the reading it belongs to. */
export function ObjectImage({ connection, object, image: { type, size: asked }, name, onDownload }: ObjectImageProps) {
  const [shown, setShown] = useState<Shown>({ state: "reading" });
  const [pixels, setPixels] = useState("");
  const [attempt, setAttempt] = useState(0);
  const tooLarge = asked !== undefined && asked > IMAGE_MAX_BYTES;
  const view: Shown = tooLarge ? { state: "large", size: asked } : shown;
  const read = useStableCallback(async (leave: AbortController) => {
    const { blob } = await readObjectFile(connection, object, {
      signal: leave.signal,
      onProgress: (_received, size) => {
        // The object may be a larger one than the page was told of.
        if (size <= IMAGE_MAX_BYTES) return;
        if (!leave.signal.aborted) setShown({ state: "large", size });
        leave.abort();
      },
    });
    return { src: await addressOf(blob, type), size: blob.size };
  });
  useEffect(() => {
    if (tooLarge) return;
    const leave = new AbortController();
    read(leave).then(
      (file) => {
        if (!leave.signal.aborted) setShown({ state: "read", type, ...file });
      },
      (error: unknown) => {
        if (leave.signal.aborted) return;
        setShown({ state: "unread", sentence: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => leave.abort();
  }, [attempt, read, tooLarge, type]);

  if (view.state === "large") {
    return (
      <div className="flex-1 px-3 py-8 text-center text-muted-foreground" data-testid="object-image-large">
        <p className="mx-auto max-w-xl text-xs">
          This image has {formatBytes(view.size)}, and Studio draws images of at most {formatBytes(IMAGE_MAX_BYTES)}.
        </p>
        <Button type="button" size="sm" variant="outline" className="mt-3 h-7 px-3 text-xs" onClick={onDownload}>
          <Download aria-hidden="true" className="mr-1 h-3 w-3" />
          Download
        </Button>
      </div>
    );
  }
  if (view.state === "unread" || view.state === "undrawable") {
    return (
      <div className="flex-1 px-3 py-8 text-center text-muted-foreground" data-testid="object-image-failed">
        <FileWarning aria-hidden="true" strokeWidth={1.5} className="mx-auto mb-2 h-8 w-8 opacity-50" />
        <p className="mx-auto max-w-xl break-words text-xs text-warning">{view.sentence}</p>
        {view.state === "unread" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-3 h-7 px-3 text-xs"
            onClick={() => {
              setShown({ state: "reading" });
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        )}
      </div>
    );
  }
  if (view.state === "reading") {
    return (
      <output className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
        <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
        Reading the image...
      </output>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="object-image">
      <p className="px-3 py-1.5 text-[11px] text-muted-foreground" data-testid="object-image-facts">
        {view.type}, {formatBytes(view.size)}
        {pixels}
      </p>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-3">
        {/* The bytes are in the page already, so there is nothing for the image optimizer to fetch. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={view.src}
          alt={name}
          className="max-h-full max-w-full object-contain"
          style={BEHIND}
          onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) =>
            // An SVG scales, and the browser makes a size up for one that names none.
            setPixels(view.type === "image/svg+xml" ? "" : `, ${width} x ${height} pixels`)
          }
          onError={() =>
            setShown({
              state: "undrawable",
              sentence: `The browser cannot draw this object as ${view.type}: it is damaged, or it is something else than its name or its type says. Download it to look at what it holds.`,
            })
          }
        />
      </div>
    </div>
  );
}

import "../../setup-dom";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";

mock.module("@monaco-editor/react", () => ({
  default: ({ value }: { value?: string }) => <textarea data-testid="source-editor" readOnly value={value ?? ""} />,
  DiffEditor: () => null,
}));

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { formatBytes } from "@libredb/provider-sdk/values";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import React from "react";
import { ObjectSourceView, type ObjectSourcePatch } from "@/components/object-source";
import type { ObjectSourceDocument } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";

/** An object that is an image, drawn as one on its own page (#3856), and everything that is not drawn. */

const CONNECTION: DatabaseConnection = {
  id: "store-1",
  name: "Object store",
  type: "acmestore" as string,
  host: "127.0.0.1",
  port: 9000,
  createdAt: new Date(0),
};
const MIB = 1024 * 1024;
const part = (id: string, label: string) =>
  ({ id, label, text: `${id} of the object`, language: "plaintext", form: "complete", origin: "regenerated" }) as const;
const documentOf = (key: string): ObjectSourceDocument => ({
  path: [key],
  kind: "object",
  parts: [part("preview", "Preview"), part("metadata", "Metadata")],
});

type Facts = { size: number; mediaType: string | null } | { unavailable: string };
let facts: Facts | "fails";
let bytes: () => Response;
let asked: { action: string; path: string[]; signal: AbortSignal }[];
/** How many addresses on Studio's own origin the page made. */
let blobUrls: number;

const file = (body: string | Uint8Array<ArrayBuffer>): Response =>
  new Response(body, {
    headers: {
      "Content-Disposition": "attachment; filename=\"a\"; filename*=UTF-8''a",
      "X-LibreDB-Object-Size": String(body.length),
    },
  });

/** The DOM's own reader takes only its own Blob, and the page's Blobs here are Bun's. */
class BlobReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  async readAsDataURL(blob: Blob) {
    this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`;
    this.onload?.();
  }
}

const realFetch = globalThis.fetch;
const RealFileReader = globalThis.FileReader;
const { createObjectURL } = URL;
/** The address of an image of `type` whose bytes are `body`. */
const addressOf = (type: string, body = "bytes"): string => `data:${type};base64,${btoa(body)}`;
const sourceOf = (image: HTMLElement): string | null => image.getAttribute("src");

beforeEach(() => {
  facts = { size: 5, mediaType: "image/png" };
  bytes = () => file("bytes");
  asked = [];
  blobUrls = 0;
  globalThis.FileReader = BlobReader as unknown as typeof FileReader;
  globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
    const { action, path } = JSON.parse(String(init?.body)) as { action: string; path: string[] };
    asked.push({ action, path, signal: init?.signal as AbortSignal });
    if (action === "download") return bytes();
    return facts === "fails" ? Response.json({ error: "No answer." }, { status: 502 }) : Response.json(facts);
  }) as typeof fetch;
  URL.createObjectURL = () => {
    blobUrls += 1;
    return "blob:test";
  };
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  globalThis.FileReader = RealFileReader;
  URL.createObjectURL = createObjectURL;
  saves.mockClear();
});

const saves = mock(() => {});

/** The shell: it keeps what the page hands back, `name` is the object whose tab is open, read at `readAt`. */
function Shell({
  name = "logo.png",
  readAt = 1,
  ...props
}: {
  name?: string;
  readAt?: number;
  held?: boolean;
  content?: boolean;
}) {
  const [state, setState] = React.useState<ObjectSourcePatch>({});
  const onChange = React.useCallback((patch: ObjectSourcePatch) => setState((before) => ({ ...before, ...patch })), []);
  return (
    <ObjectSourceView
      {...state}
      connection={CONNECTION}
      path={[name]}
      kind="object"
      kindLabel="Object"
      displayName={name}
      document={documentOf(name)}
      refreshToken={0}
      readAtToken={0}
      readAt={readAt}
      readHeld={props.held}
      onDownload={props.content === false ? undefined : saves}
      onChange={onChange}
    />
  );
}

const tabs = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
const actions = () => asked.map(({ action }) => action);
const settled = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};
async function openImage(name?: string) {
  const view = render(<Shell name={name} />);
  fireEvent.click(await screen.findByRole("tab", { name: "Image" }));
  return view;
}

describe("the Image tab", () => {
  test("comes first, leaves the tab on screen as it is, and reads no bytes until it is opened", async () => {
    render(<Shell />);
    expect(tabs()).toEqual(["Preview", "Metadata"]);
    await screen.findByRole("tab", { name: "Image" });
    expect(tabs()).toEqual(["Image", "Preview", "Metadata"]);
    expect(screen.getByRole("tab", { name: "Preview" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("source-editor").textContent).toBe("preview of the object");
    expect(actions()).toEqual(["stat"]);
  });

  // An address on Studio's origin, opened in a tab of its own, would run a script in an SVG as the signed-in person.
  test.each(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/svg+xml"])(
    "draws %s from its bytes alone, with no address on Studio's origin",
    async (type) => {
      facts = { size: 5, mediaType: `${type.toUpperCase()}; charset=binary` };
      await openImage();
      const image = await screen.findByRole("img", { name: "logo.png" });
      expect(sourceOf(image)).toBe(addressOf(type));
      expect(blobUrls).toBe(0);
      Object.defineProperties(image, { naturalWidth: { value: 640 }, naturalHeight: { value: 480 } });
      fireEvent.load(image);
      // An SVG scales, and one that names no size is given one by the browser.
      const pixels = type === "image/svg+xml" ? "" : ", 640 x 480 pixels";
      expect(screen.getByTestId("object-image-facts").textContent).toBe(`${type}, 5 B${pixels}`);
      expect(screen.queryByTestId("source-editor")).toBeNull();
      expect(actions()).toEqual(["stat", "download"]);
    },
  );

  test("the arrow keys, Home and End go through it as through the parts", async () => {
    render(<Shell />);
    await screen.findByRole("tab", { name: "Image" });
    const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
    const selected = () => screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true");
    screen.getByRole("tab", { name: "Preview" }).focus();
    for (const [key, name] of [
      ["ArrowLeft", "Image"],
      ["ArrowLeft", "Metadata"],
      ["ArrowRight", "Image"],
      ["End", "Metadata"],
      ["Home", "Image"],
      ["ArrowRight", "Preview"],
    ] as const) {
      press(key);
      expect([selected()?.textContent, document.activeElement?.textContent]).toEqual([name, name]);
    }
  });

  test("coming back to it reads it again", async () => {
    await openImage();
    await screen.findByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "Metadata" }));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByTestId("source-editor").textContent).toBe("metadata of the object");
    bytes = () => file("other");
    fireEvent.click(screen.getByRole("tab", { name: "Image" }));
    expect(sourceOf(await screen.findByRole("img"))).toBe(addressOf("image/png", "other"));
  });

  test("reading the page again keeps the reader on it and shows what the object is now", async () => {
    const { rerender } = await openImage();
    await screen.findByRole("img");
    facts = { size: 5, mediaType: "image/webp" };
    bytes = () => file("newer!");
    rerender(<Shell readAt={2} />);
    expect(screen.getByRole("tab", { name: "Image" }).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(sourceOf(screen.getByRole("img"))).toBe(addressOf("image/webp", "newer!")));
    expect(screen.getByTestId("object-image-facts").textContent).toStartWith("image/webp, 6 B");

    facts = { size: 5, mediaType: "text/plain" };
    rerender(<Shell readAt={3} />);
    await waitFor(() => expect(tabs()).toEqual(["Preview", "Metadata"]));
  });

  test("reading the page again where the server refuses tells the reader why, on the tab they are on", async () => {
    const { rerender } = await openImage();
    await screen.findByRole("img");
    facts = "fails";
    bytes = () => Response.json({ error: "No answer." }, { status: 502 });
    rerender(<Shell readAt={2} />);
    await waitFor(() => expect(screen.getByTestId("object-image-failed").textContent).toContain("No answer."));
    expect(tabs()).toEqual(["Image", "Preview", "Metadata"]);

    facts = { size: 5, mediaType: "image/png" };
    bytes = () => file("bytes");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(sourceOf(await screen.findByRole("img"))).toBe(addressOf("image/png"));
  });

  test("an object that was too large is not called that once the server no longer says what it is", async () => {
    facts = { size: 11 * MIB, mediaType: "image/png" };
    const { rerender } = await openImage();
    await screen.findByTestId("object-image-large");
    facts = "fails";
    rerender(<Shell readAt={2} />);
    expect(sourceOf(await screen.findByRole("img"))).toBe(addressOf("image/png"));

    bytes = () => Response.json({ error: "No answer." }, { status: 502 });
    rerender(<Shell readAt={3} />);
    await waitFor(() => expect(screen.getByTestId("object-image-failed").textContent).toContain("No answer."));
  });

  test("coming back to an object the server no longer answers for keeps its tab, which tells the reader why", async () => {
    const { rerender } = await openImage("a.png");
    await screen.findByRole("img", { name: "a.png" });
    rerender(<Shell name="b.png" />);
    await screen.findByRole("img", { name: "b.png" });
    facts = "fails";
    bytes = () => Response.json({ error: "No answer." }, { status: 502 });
    rerender(<Shell name="a.png" />);
    await waitFor(() => expect(screen.getByTestId("object-image-failed").textContent).toContain("No answer."));
    expect(tabs()).toEqual(["Image", "Preview", "Metadata"]);
    // What is known of the other object stands.
    rerender(<Shell name="b.png" />);
    await settled();
    expect(tabs()).toEqual(["Image", "Preview", "Metadata"]);
  });

  test("an answer to an older reading of the page changes nothing once it was read again", async () => {
    const answers: ((response: Response) => void)[] = [];
    globalThis.fetch = (async () =>
      new Promise<Response>((resolve) => answers.push(resolve))) as unknown as typeof fetch;
    const { rerender } = render(<Shell readAt={1} />);
    await settled();
    rerender(<Shell readAt={2} />);
    await settled();
    answers[1]?.(Response.json({ size: 5, mediaType: "image/png" }));
    await screen.findByRole("tab", { name: "Image" });
    answers[0]?.(Response.json({ size: 5, mediaType: "text/plain" }));
    await settled();
    expect(tabs()).toEqual(["Image", "Preview", "Metadata"]);
  });

  test("leaving it while the bytes arrive stops the read, and nothing is made of what comes after", async () => {
    let answer: (response: Response) => void = () => {};
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const { action, path } = JSON.parse(String(init?.body)) as { action: string; path: string[] };
      asked.push({ action, path, signal: init?.signal as AbortSignal });
      return action === "stat" ? Response.json(facts) : new Promise<Response>((resolve) => (answer = resolve));
    }) as typeof fetch;
    const { unmount } = await openImage();
    expect(screen.getByText("Reading the image...")).toBeTruthy();
    unmount();
    expect(asked[1]?.signal.aborted).toBe(true);
    answer(file("bytes"));
    await settled();
    expect(screen.queryByRole("img")).toBeNull();
  });

  test("an object that is not the image it says it is gets a sentence and no broken picture", async () => {
    await openImage();
    fireEvent.error(await screen.findByRole("img"));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByTestId("object-image-failed").textContent).toBe(
      "The browser cannot draw this object as image/png: it is damaged, or it is something else than its name or its type says. Download it to look at what it holds.",
    );
    // Its bytes were read, and the same bytes would be drawn no better.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("a read that is refused is told in the server's own sentence", async () => {
    bytes = () => Response.json({ error: "Downloads are off on this server." }, { status: 403 });
    await openImage();
    await waitFor(() =>
      expect(screen.getByTestId("object-image-failed").textContent).toBe("Downloads are off on this server.Try again"),
    );
  });

  test("an image of 10 MiB is drawn, and a larger one is offered as a file with nothing read", async () => {
    facts = { size: 10 * MIB, mediaType: "image/png" };
    bytes = () => file(new Uint8Array(10 * MIB));
    await openImage();
    expect((await screen.findByTestId("object-image-facts")).textContent).toStartWith("image/png, 10 MB");
    cleanup();
    asked = [];
    facts = { size: 10 * MIB + 1, mediaType: "image/png" };
    await openImage();
    expect(screen.getByTestId("object-image-large").textContent).toContain("Studio draws images of at most 10 MB.");
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(saves).toHaveBeenCalledTimes(1);
    expect(actions()).toEqual(["stat"]);
  });

  test("an object replaced by a larger one since the page asked is let go of, and told by the size it has now", async () => {
    bytes = () => file(new Uint8Array(10 * MIB + 1));
    await openImage();
    const large = await screen.findByTestId("object-image-large");
    expect(large.textContent).toContain(`This image has ${formatBytes(10 * MIB + 1)}`);
    expect(asked[1]?.signal.aborted).toBe(true);
    await settled();
    expect(screen.queryByRole("img")).toBeNull();
  });

  test("another object's late answer changes nothing on this one's page", async () => {
    const answers = new Map<string, (response: Response) => void>();
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const { path } = JSON.parse(String(init?.body)) as { path: string[] };
      return new Promise<Response>((resolve) => answers.set(path[0], resolve));
    }) as typeof fetch;
    const { rerender } = render(<Shell name="a.png" />);
    await settled();
    rerender(<Shell name="b.png" />);
    await settled();
    answers.get("b.png")?.(Response.json({ size: 5, mediaType: "image/png" }));
    await screen.findByRole("tab", { name: "Image" });
    answers.get("a.png")?.(Response.json({ size: 5, mediaType: "text/plain" }));
    await settled();
    expect(tabs()).toEqual(["Image", "Preview", "Metadata"]);
  });

  test("another object's page starts again: its own facts, its own image", async () => {
    const { rerender } = await openImage("a.png");
    await screen.findByRole("img", { name: "a.png" });
    facts = { size: 5, mediaType: "text/plain" };
    rerender(<Shell name="b.txt" />);
    expect(screen.queryByRole("img")).toBeNull();
    await settled();
    expect(tabs()).toEqual(["Preview", "Metadata"]);
    expect(asked.map(({ action, path }) => `${action} ${path[0]}`)).toEqual([
      "stat a.png",
      "download a.png",
      "stat b.txt",
    ]);
  });
});

describe("a page with no Image tab", () => {
  test.each<[string, Facts | "fails"]>([
    ["an object of another type", { size: 5, mediaType: "text/html" }],
    ["a type that only begins as an image's", { size: 5, mediaType: "image/x-icon" }],
    ["an object of no known type", { size: 5, mediaType: null }],
    ["an object whose bytes are not handed over", { unavailable: "It is archived." }],
    ["an object whose facts cannot be read", "fails"],
  ])("%s", async (_, answer) => {
    facts = answer;
    render(<Shell />);
    await settled();
    expect(actions()).toEqual(["stat"]);
    expect(tabs()).toEqual(["Preview", "Metadata"]);
  });

  test("a kind with no content, and a page that may send nothing yet, ask nothing", async () => {
    render(<Shell content={false} />);
    await settled();
    cleanup();
    render(<Shell held />);
    await settled();
    expect(asked).toEqual([]);
  });
});

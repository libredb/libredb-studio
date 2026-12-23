import "../../setup-dom";

import { UPLOAD_PART_BYTES } from "@libredb/provider-sdk/calls";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ObjectUploadDialog, type ObjectUploadRequest } from "@/components/object-upload";
import type { DatabaseConnection } from "@/lib/types";

/** The upload dialog (#3874), from the file to its end: what is asked, what is sent for each answer, and what is told. */

const CONNECTION: DatabaseConnection = {
  id: "store-1",
  name: "Object store",
  type: "acmestore" as string,
  host: "127.0.0.1",
  port: 9000,
  createdAt: new Date(0),
};
const MB = 1024 * 1024;

type Sent = Record<string, unknown> & { action: string };
type Answer = object | Response | Error | Promise<object>;
let sent: Sent[];
/** What the server answers each action with, in turn; its last answer is given again. */
let answers: Record<string, Answer[]>;
let written: string[];
let closed: number;

const actions = () => sent.map(({ action, number }) => (number === undefined ? action : `${action} ${String(number)}`));
const nothingThere = (token = "look-1") => ({ token, there: null, maxBytes: 100 * MB, partBytes: UPLOAD_PART_BYTES });
const somethingThere = (token = "look-1", size = 2048) => ({
  ...nothingThere(token),
  there: { size, replaced: "The bucket keeps no versions, so it is gone for good." },
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  sent = [];
  written = [];
  closed = 0;
  answers = {
    look: [nothingThere()],
    whole: [{ size: 5, notices: [] }],
    begin: [{ token: "upload-1" }],
    part: [{ receipt: "r" }],
    finish: [{ size: 20 * MB, notices: [] }],
    abort: [{ aborted: true }],
  };
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
    const body = init.body instanceof FormData ? String(init.body.get("request")) : String(init.body);
    const request = JSON.parse(body) as Sent;
    sent.push(request);
    init.signal?.throwIfAborted();
    const turns = answers[request.action] as Answer[];
    const answer = turns.length > 1 ? (turns.shift() as Answer) : (turns[0] as Answer);
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer.clone();
    const { promise: stopped, reject } = Promise.withResolvers<never>();
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error));
    return Response.json(await Promise.race([answer, stopped]));
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const never = () => new Promise<object>(() => undefined);
const fileOf = (size: number, name = "q4.csv", type = "text/csv") => new File([new Uint8Array(size)], name, { type });
function open(target: ObjectUploadRequest["target"] = { folder: "sales/2026/" }, connection = CONNECTION) {
  const request = { connection, kind: "object", target, onWritten: (name: string) => written.push(name) };
  return render(<ObjectUploadDialog request={request} onClose={() => (closed += 1)} />);
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = (name: string) => act(async () => void fireEvent.click(button(name)));
const choose = (file: File) =>
  fireEvent.change(screen.getByTestId("object-upload-file"), { target: { files: [file] } });
const nameField = () => screen.getByLabelText<HTMLInputElement>("Full name");
const says = async (text: string | RegExp) => void (await screen.findByText(text));
const upload = async (size: number) => {
  choose(fileOf(size));
  await press("Upload");
};
const type = (text: string) =>
  fireEvent.change(screen.getByLabelText(/^Type .* to confirm$/), { target: { value: text } });
const LARGE = 2 * UPLOAD_PART_BYTES + 5;

describe("the file and its name", () => {
  test("the name is the folder and the file's own, and can be changed; Upload waits for both", async () => {
    open();
    expect(button("Upload").disabled).toBe(true);
    choose(fileOf(1536));
    expect(nameField().value).toBe("sales/2026/q4.csv");
    await says("q4.csv, 1.5 KB, text/csv");
    // Another file takes the first one's name, in the folder the reader has gone to meanwhile.
    fireEvent.change(nameField(), { target: { value: "sales/2027/q4.csv" } });
    choose(fileOf(10, "q1.csv", ""));
    expect(nameField().value).toBe("sales/2027/q1.csv");
    await says("q1.csv, 10 B");
    // A name of the reader's own stays.
    fireEvent.change(nameField(), { target: { value: "sales/first" } });
    choose(fileOf(5));
    expect(nameField().value).toBe("sales/first");
    fireEvent.change(nameField(), { target: { value: "" } });
    expect(button("Upload").disabled).toBe(true);
  });

  test("a file dropped on the button is chosen", () => {
    open();
    const file = fileOf(5, "dropped.txt");
    fireEvent.drop(screen.getByTestId("object-upload-choose"), { dataTransfer: { files: [file] } });
    expect(nameField().value).toBe("sales/2026/dropped.txt");
  });

  test("an object that is replaced keeps its name, and its path is asked for", async () => {
    open({ path: ["sales", "2026/q3.csv"] });
    choose(fileOf(5));
    expect([nameField().value, nameField().readOnly]).toEqual(["sales.2026/q3.csv", true]);
    await press("Upload");
    expect(sent[0]).toMatchObject({ action: "look", path: ["sales", "2026/q3.csv"], kind: "object" });
  });
});

describe("a small file", () => {
  test("a name with nothing under it takes one press, and the end says what is stored", async () => {
    answers.whole = [{ size: 5, notices: ["It was stored with no type."] }];
    open();
    await upload(5);
    await says("Stored, 5 B.");
    await says("It was stored with no type.");
    expect(actions()).toEqual(["look", "whole"]);
    expect(sent[0]).toMatchObject({ path: ["sales/2026/q4.csv"] });
    expect(sent[1]).toMatchObject({ token: "look-1", size: 5 });
    expect(sent[1]).not.toHaveProperty("confirmation");
    expect(written).toEqual(["sales/2026/q4.csv"]);
    await press("Close");
    expect(closed).toBe(1);
  });

  test("an object that is there is shown, and is replaced only once the connection's name is typed", async () => {
    answers.look = [somethingThere()];
    open();
    await upload(5);
    await says("An object of 2 KB is there. The bucket keeps no versions, so it is gone for good.");
    expect(actions()).toEqual(["look"]);
    type("object store");
    expect(button("Replace").disabled).toBe(true);
    // Enter submits the form even while its button is disabled.
    await act(async () => void fireEvent.submit(button("Replace").closest("form") as HTMLFormElement));
    expect(actions()).toEqual(["look"]);
    type("Object store");
    await press("Replace");
    await says("Stored, 5 B.");
    expect(sent[1]).toMatchObject({ action: "whole", token: "look-1", confirmation: "Object store" });
  });

  test("a connection with no name can replace nothing, and says why", async () => {
    answers.look = [somethingThere()];
    open(undefined, { ...CONNECTION, name: "" });
    await upload(5);
    await says(/^Replacing an object asks for the connection's name to be typed, but this connection has no name/);
    expect(button("Replace").disabled).toBe(true);
    expect(screen.queryByLabelText(/to confirm$/)).toBeNull();
  });

  test("what came there after the look is shown, and asks for a new yes", async () => {
    answers.look = [nothingThere(), somethingThere("look-2", 7), nothingThere("look-3")];
    answers.whole = [{ changed: true }, { changed: true }, { size: 5, notices: [] }];
    open();
    await upload(5);
    await says("Something else was written under this name meanwhile, so your file was not stored.");
    await says(/^An object of 7 B is there\./);
    type("Object store");
    await press("Replace");
    // Gone again: one press, but a press.
    await says("Nothing is there now.");
    expect(actions()).toEqual(["look", "whole", "look", "whole", "look"]);
    expect(sent[3]).toMatchObject({ token: "look-2", confirmation: "Object store" });
    expect(written).toEqual([]);
    await press("Upload");
    await says("Stored, 5 B.");
    expect(sent[5]).toMatchObject({ action: "whole", token: "look-3" });
  });

  test("a name that takes no file, a file over the limit and a refusal are told beside the file, which can be sent again", async () => {
    const refusal = Response.json({ error: "The server refused the write." }, { status: 400 });
    answers.look = [
      { refused: "This connection takes no writes." },
      { ...nothingThere(), maxBytes: 4 },
      nothingThere(),
    ];
    answers.whole = [refusal, { size: 5, notices: [] }];
    open();
    await upload(5);
    await says("This connection takes no writes.");
    await press("Upload");
    await says("This file has 5 B, and at most 4 B can be uploaded here.");
    expect(actions()).toEqual(["look", "look"]);
    await press("Upload");
    await says("The server refused the write.");
    expect(written).toEqual([]);
    await press("Upload");
    await says("Stored, 5 B.");
  });

  test("an unknown end says that the file may be stored, and what is there each time the reader looks", async () => {
    // The write may still run while the first look is answered, so that one settles nothing.
    answers.look = [nothingThere(), nothingThere("look-2"), somethingThere("look-3", 5)];
    answers.whole = [new TypeError("Failed to fetch")];
    open();
    await upload(5);
    await says("No answer of Studio's arrived, so the file may be stored all the same.");
    expect(actions()).toEqual(["look", "whole"]);
    await press("Look at what is there");
    await says("Nothing is there yet.");
    await press("Look at what is there");
    await says("An object of 5 B is there, and your file has 5 B.");
    expect(screen.queryByText("Nothing is there yet.")).toBeNull();
    expect(actions()).toEqual(["look", "whole", "look", "look"]);
    // The place that asked is told each time, so what it lists is as new as what is said here.
    expect(written).toEqual(["sales/2026/q4.csv", "sales/2026/q4.csv", "sales/2026/q4.csv"]);
    await press("Close");
    expect(closed).toBe(1);
  });

  test("one look into an unknown end runs at a time, and says that it does in place of what the last one found", async () => {
    const slow = Promise.withResolvers<object>();
    answers.look = [nothingThere(), nothingThere("look-2"), slow.promise, somethingThere("look-4", 5)];
    answers.whole = [new TypeError("Failed to fetch")];
    open();
    await upload(5);
    await press("Look at what is there");
    await says("Nothing is there yet.");
    const look = button("Look at what is there");
    look.focus();
    await press("Look at what is there");
    await says("Looking at what is there.");
    expect(screen.queryByText("Nothing is there yet.")).toBeNull();
    // The button keeps the focus it was pressed with, and takes no second press.
    expect([look.getAttribute("aria-disabled"), document.activeElement === look]).toEqual(["true", true]);
    await press("Look at what is there");
    expect(actions()).toEqual(["look", "whole", "look", "look"]);
    await act(async () => slow.resolve(nothingThere("look-3")));
    await says("Nothing is there yet.");
    expect(screen.queryByText("Looking at what is there.")).toBeNull();
    await press("Look at what is there");
    await says("An object of 5 B is there, and your file has 5 B.");
  });

  test("a look answered after the dialog has gone tells nobody", async () => {
    const slow = Promise.withResolvers<object>();
    answers.look = [nothingThere(), slow.promise];
    answers.whole = [new TypeError("Failed to fetch")];
    const view = open();
    await upload(5);
    const answering = globalThis.fetch;
    let look: AbortSignal | null | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      look = init.signal;
      return await answering(url, init);
    }) as unknown as typeof fetch;
    await press("Look at what is there");
    expect(look?.aborted).toBe(false);
    view.unmount();
    expect(look?.aborted).toBe(true);
    await act(async () => slow.resolve(somethingThere("look-2", 5)));
    expect(written).toEqual(["sales/2026/q4.csv"]);
  });

  test("a look into an unknown end that is not answered says why", async () => {
    answers.look = [nothingThere(), new TypeError("Failed to fetch"), { refused: "The name takes no file." }];
    answers.whole = [{ unconfirmed: "The server's answer was cut off." }];
    open();
    await upload(5);
    await says("The server's answer was cut off.");
    await press("Look at what is there");
    await says("Studio could not look. No answer of Studio's arrived.");
    await press("Look at what is there");
    await says("Studio could not look. The name takes no file.");
  });

  test("Cancel while it is on its way says that it may be stored, and claims nothing of what is there", async () => {
    answers.look = [somethingThere()];
    answers.whole = [never()];
    open();
    await upload(5);
    type("Object store");
    await press("Replace");
    await press("Cancel");
    await says("You stopped this while the file was on its way, so it may be stored all the same.");
    expect(actions()).toEqual(["look", "whole"]);
    expect(screen.queryByText(/^(Nothing|An object of .*) is there/)).toBeNull();
  });

  test("an answer that is not Studio's is never a stored file, a failed one or the end of the page", async () => {
    for (const other of [{ status: "ok" }, { size: 5 }, Response.json(null), Response.json("ok")]) {
      answers.whole = [other];
      const view = open();
      await upload(5);
      await says("No answer of Studio's arrived, so the file may be stored all the same.");
      view.unmount();
    }
    for (const other of [{ status: "ok" }, { token: "look-1", there: {}, maxBytes: 9, partBytes: 9 }]) {
      answers.look = [other];
      const view = open();
      await upload(5);
      await says("The answer was not Studio's.");
      view.unmount();
    }
  });

  test("Cancel at the look or at the question sends nothing", async () => {
    answers.look = [never(), somethingThere()];
    open();
    await upload(5);
    await says("Looking at what is there.");
    await press("Cancel");
    await says("You stopped the upload, and nothing was stored.");
    await press("Upload");
    await says(/^An object of 2 KB is there\./);
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    await says("You stopped the upload, and nothing was stored.");
    expect(actions()).toEqual(["look", "look"]);
    expect(closed).toBe(0);
  });
});

describe("a large file", () => {
  test("goes up in parts with its progress, and is finished", async () => {
    const second = Promise.withResolvers<object>();
    answers.part = [{ receipt: "r1" }, second.promise, { receipt: "r3" }];
    open();
    await upload(LARGE);
    await says("8 MB of 16 MB sent.");
    // The dialog has no way out but Cancel while it runs, and its file and name stand.
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    // A click beside the dialog, which the dialog's own layer takes only from the next task on.
    const task = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
    await task();
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    fireEvent.click(document.body);
    await task();
    expect(closed).toBe(0);
    expect(nameField().readOnly).toBe(true);
    expect(screen.queryByTestId("object-upload-choose")).toBeNull();
    await act(async () => second.resolve({ receipt: "r2" }));
    await says("Stored, 20 MB.");
    expect(actions()).toEqual(["look", "begin", "part 1", "part 2", "part 3", "finish"]);
    expect(sent[5]).toMatchObject({ receipts: ["r1", "r2", "r3"] });
    expect(written).toEqual(["sales/2026/q4.csv"]);
  });

  test("a file of exactly one part goes up whole", async () => {
    open();
    await upload(UPLOAD_PART_BYTES);
    await says("Stored, 5 B.");
    expect(actions()).toEqual(["look", "whole"]);
  });

  test("a finish that runs has no button: it is not taken back, and its end is not known yet", async () => {
    const finish = Promise.withResolvers<object>();
    answers.finish = [finish.promise];
    open();
    await upload(LARGE);
    await says("Every part is sent. The server is putting the file together.");
    expect(screen.queryAllByRole("button")).toEqual([]);
    await act(async () => finish.resolve({ size: LARGE, notices: [] }));
    await says(/^Stored, /);
  });

  test("Cancel while it is begun waits for the upload's name and gives it up", async () => {
    const begin = Promise.withResolvers<object>();
    answers.begin = [begin.promise];
    open();
    await upload(LARGE);
    await press("Cancel");
    await says("Stopping the upload. Closing this does not interrupt that.");
    expect(actions()).toEqual(["look", "begin"]);
    await act(async () => begin.resolve({ token: "upload-1" }));
    await says("You stopped the upload, and nothing was stored.");
    expect(actions()).toEqual(["look", "begin", "abort"]);
    expect(sent[2]).toMatchObject({ token: "upload-1" });
  });

  test("a stop can be left while it runs, and the upload is given up all the same", async () => {
    const begin = Promise.withResolvers<object>();
    answers.begin = [begin.promise];
    const view = open();
    await upload(LARGE);
    await press("Cancel");
    await says("Stopping the upload. Closing this does not interrupt that.");
    await press("Close");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(closed).toBe(2);
    view.unmount();
    await act(async () => begin.resolve({ token: "upload-1" }));
    await waitFor(() => expect(actions()).toEqual(["look", "begin", "abort"]));
    const event = new Event("beforeunload", { cancelable: true });
    await waitFor(() => {
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
    expect(written).toEqual([]);
  });

  test("a finish whose end is not known says that the parts may be left, and gives nothing up", async () => {
    const looks = "It may be stored. Look at the object before you send it again.";
    for (const lost of [new TypeError("Failed to fetch"), { unconfirmed: looks }]) {
      answers.finish = [lost];
      const view = open();
      await upload(LARGE);
      await says(
        /(may be stored all the same|before you send it again)\. If the file is not stored, its parts may still be on the server\.$/,
      );
      expect(actions()).not.toContain("abort");
      view.unmount();
    }
  });

  test("a part that did not arrive is sent again when it is asked for", async () => {
    answers.part = [{ receipt: "r1" }, new TypeError("Failed to fetch"), { receipt: "r2" }];
    open();
    await upload(LARGE);
    await says("The next part did not arrive. No answer of Studio's arrived.");
    await says("8 MB of 16 MB sent.");
    await press("Send it again");
    await says("Stored, 20 MB.");
    expect(actions()).toEqual(["look", "begin", "part 1", "part 2", "part 2", "part 3", "finish"]);
  });

  test("Cancel gives the parts up, and says so where they may be left", async () => {
    answers.part = [{ receipt: "r1" }, never()];
    answers.abort = [{ aborted: true }, Response.json({ error: "The server refused it." }, { status: 400 })];
    open();
    await upload(LARGE);
    await says("8 MB of 16 MB sent.");
    await press("Cancel");
    await says("You stopped the upload, and nothing was stored.");
    expect(actions()).toEqual(["look", "begin", "part 1", "part 2", "abort"]);
    answers.part = [never()];
    await press("Upload");
    await says("0 B of 16 MB sent.");
    await press("Cancel");
    await says(
      "You stopped the upload, and nothing was stored. The parts that were sent may still be on the server. The server refused it.",
    );
    expect(written).toEqual([]);
  });

  test("a file that changed on disk ends the upload and gives it up", async () => {
    open();
    const file = fileOf(LARGE);
    const slice = file.slice.bind(file);
    file.slice = (start, end) =>
      start === 0 ? slice(start, end) : ({ arrayBuffer: () => Promise.reject(new DOMException("changed")) } as never);
    choose(file);
    await press("Upload");
    await says(/^The browser can no longer read this file: it was changed, moved or deleted since you chose it/);
    expect(actions()).toEqual(["look", "begin", "part 1", "abort"]);
  });

  test("what came there while it was on its way asks for a new yes, and the parts are kept", async () => {
    answers.look = [nothingThere(), somethingThere("look-2")];
    answers.finish = [{ changed: true }, { size: 20 * MB, notices: [] }];
    open();
    await upload(LARGE);
    await says("Something else was written under this name meanwhile, so your file was not stored.");
    type("Object store");
    await press("Replace");
    await says("Stored, 20 MB.");
    expect(actions()).toEqual(["look", "begin", "part 1", "part 2", "part 3", "finish", "look", "finish"]);
    expect(sent.at(-1)).toMatchObject({ look: "look-2", confirmation: "Object store" });
  });

  test("a no to that question, a refused finish and a refused look give the parts up", async () => {
    const refusal = Response.json({ error: "The server refused it." }, { status: 400 });
    answers.look = [nothingThere(), somethingThere("look-2")];
    answers.finish = [{ changed: true }];
    const first = open();
    await upload(LARGE);
    await says(/^An object of 2 KB is there\./);
    await press("Cancel");
    await says("You stopped the upload, and nothing was stored.");
    expect(actions().at(-1)).toBe("abort");
    first.unmount();

    for (const [look, finish] of [
      [nothingThere(), refusal],
      [{ refused: "The server refused it." }, { changed: true }],
    ]) {
      sent = [];
      answers.look = [nothingThere(), look as Answer];
      answers.finish = [finish as Answer];
      const view = open();
      await upload(LARGE);
      await says("The server refused it.");
      expect(actions().at(-1)).toBe("abort");
      view.unmount();
    }
    expect(written).toEqual([]);
  });

  test("an upload whose beginning is not known is told beside the file", async () => {
    answers.begin = [new Response("<html>", { status: 502 })];
    open();
    await upload(LARGE);
    await says(
      "No answer of Studio's arrived. Your file is not stored, but an unfinished upload may be left on the server.",
    );
    expect(actions()).toEqual(["look", "begin"]);
  });
});

describe("leaving", () => {
  test("focus goes back to where the reader was", async () => {
    const asked = document.body.appendChild(document.createElement("button"));
    asked.focus();
    const view = open();
    await waitFor(() => expect(document.activeElement).not.toBe(asked));
    view.unmount();
    await waitFor(() => expect(document.activeElement).toBe(asked));
    asked.remove();
  });

  test("the page warns before it closes while an upload runs, and gives it up when it goes", async () => {
    answers.part = [never()];
    open();
    const warned = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(warned()).toBe(false);
    await upload(LARGE);
    await says("0 B of 16 MB sent.");
    expect(warned()).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(actions()).toEqual(["look", "begin", "part 1", "abort"]);
    await press("Cancel");
    await says("You stopped the upload, and nothing was stored.");
    sent = [];
    expect(warned()).toBe(false);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toEqual([]);
  });

  test("a dialog that goes away gives its upload up", async () => {
    answers.part = [never()];
    const view = open();
    await upload(LARGE);
    await says("0 B of 16 MB sent.");
    view.unmount();
    await waitFor(() => expect(actions()).toEqual(["look", "begin", "part 1", "abort"]));
  });
});

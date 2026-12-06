import "../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { CONNECTION_IMPORT_ACTION_ID, ConnectionImportPanel } from "@/components/ConnectionImportPanel";
import {
  CONNECTION_IMPORT_TEXT_TOO_LARGE,
  type ConnectionImportDeclaration,
  type ConnectionImportResult,
  type ImportedContext,
  type ServerImportReader,
  type ServerImportReading,
} from "@/lib/connection-import";

/**
 * The connection dialog's import panel, handed a stub reader in place of the post to the server (`readOnServer`): what
 * is kept of the pasted text, what is drawn for each reading, and that nothing a failed send carries reaches the page or
 * the console.
 */

const MARKER = "panel-marker-91c2";
const STAGING: ImportedContext = { name: "staging", fields: { host: "db.example", password: MARKER }, notices: [] };
const LOCAL: ImportedContext = { name: "local", fields: { host: "127.0.0.1" }, notices: [] };

/** Every console method a careless panel could print through, recorded instead of printed. */
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;
const printed: unknown[][] = [];
const originals = new Map<string, (...args: unknown[]) => void>();
beforeEach(() => {
  for (const method of CONSOLE_METHODS) {
    originals.set(method, console[method]);
    console[method] = (...args: unknown[]) => {
      printed.push(args);
    };
  }
});
afterEach(() => {
  cleanup();
  for (const method of CONSOLE_METHODS) console[method] = originals.get(method) as (...args: unknown[]) => void;
  printed.length = 0;
});

/** A declaration of an import read on the server, and a reader that answers `reading` and records each text. */
function serverImport(reading: ServerImportReading | ((text: string) => Promise<ServerImportReading>)) {
  const value: ConnectionImportDeclaration = { label: "Import Acme profile", runs: "server" };
  const reader = mock<ServerImportReader>(async (text) => (typeof reading === "function" ? reading(text) : reading));
  return { value, reader };
}

/** A reading of `result`, as the server answers a text it read. */
function reads(result: ConnectionImportResult): ServerImportReading {
  return { kind: "read", result };
}

async function openPanel() {
  await act(async () => {
    fireEvent.click(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID));
  });
}

function paste(text: string) {
  fireEvent.change(screen.getByTestId("connection-import-text"), { target: { value: text } });
}

async function readText() {
  await act(async () => {
    fireEvent.click(screen.getByTestId("connection-import-read"));
  });
}

describe("ConnectionImportPanel", () => {
  test("the paste box asks the browser for no spelling check, autocomplete or correction", async () => {
    const { value, reader } = serverImport(reads({ contexts: [], refusals: [] }));
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    const box = screen.getByTestId("connection-import-text");
    expect([
      box.getAttribute("spellcheck"),
      box.getAttribute("autocomplete"),
      box.getAttribute("autocorrect"),
      box.getAttribute("autocapitalize"),
    ]).toEqual(["false", "off", "off", "off"]);
  });

  test("Read waits for text, and for the reading already sent", async () => {
    let answer: (reading: ServerImportReading) => void = () => {};
    const { value, reader } = serverImport(() => new Promise<ServerImportReading>((resolve) => (answer = resolve)));
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    paste("   ");
    expect((screen.getByTestId("connection-import-read") as HTMLButtonElement).disabled).toBe(true);
    paste("text");
    await readText();
    paste("more");
    expect((screen.getByTestId("connection-import-read") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => answer(reads({ contexts: [], refusals: [] })));
    expect((screen.getByTestId("connection-import-read") as HTMLButtonElement).disabled).toBe(false);
  });

  test("choosing an entry fills the form from it and closes the import, keeping nothing", async () => {
    const onApply = mock((_context: ImportedContext) => true);
    const { value, reader } = serverImport(reads({ contexts: [STAGING, LOCAL], refusals: [] }));
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={onApply} />);
    await openPanel();
    paste("text");
    await readText();
    fireEvent.click(screen.getAllByTestId("connection-import-context")[1]);
    expect(onApply.mock.calls).toEqual([[LOCAL]]);
    expect(screen.queryByTestId("connection-import-text")).toBeNull();
    await openPanel();
    expect(screen.queryByTestId("connection-import-context")).toBeNull();
  });

  test("a text with no entry and no refusal says so", async () => {
    const { value, reader } = serverImport(reads({ contexts: [], refusals: [] }));
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    paste("text");
    await readText();
    expect(screen.getByTestId("connection-import-empty").textContent).toBe("No entry was found in the text.");
  });

  test("a send that rejects shows a fixed sentence, and its error reaches neither the page nor the console", async () => {
    const { value, reader } = serverImport(async (text) => {
      throw new Error(`could not send ${text}`);
    });
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    paste(`token: ${MARKER}`);
    await readText();
    expect(screen.getByTestId("connection-import-error").textContent).toBe(
      "The import could not read the text, so nothing was filled.",
    );
    expect(document.body.textContent).not.toContain(MARKER);
    expect(JSON.stringify(printed.map((args) => args.map(String)))).not.toContain(MARKER);
  });

  test.each([
    ["no refusals", { contexts: [] }],
    ["no contexts", { refusals: [] }],
    ["refusals that are not sentences", { contexts: [STAGING], refusals: [1] }],
    ["contexts that are not a list", { contexts: MARKER, refusals: [] }],
    ["nothing at all", undefined],
  ])("a reading that carries a result with %s shows a fixed sentence and lists nothing", async (_label, returned) => {
    const { value, reader } = serverImport(reads(returned as unknown as ConnectionImportResult));
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    paste("text");
    await readText();
    expect(screen.getByTestId("connection-import-error").textContent).toBe(
      "The import could not read the text, so nothing was filled.",
    );
    expect(screen.queryByTestId("connection-import-context")).toBeNull();
    expect(screen.queryByTestId("connection-import-refusals")).toBeNull();
    expect(document.body.textContent).not.toContain(MARKER);
  });

  test("a read that succeeds after a failed one takes the sentence away", async () => {
    const { value, reader } = serverImport(async (text) =>
      text === "first" ? { kind: "failed" } : reads({ contexts: [STAGING], refusals: [] }),
    );
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    paste("first");
    await readText();
    expect(screen.getByTestId("connection-import-error")).not.toBeNull();
    paste("second");
    await readText();
    expect(screen.queryByTestId("connection-import-error")).toBeNull();
    expect(screen.getAllByTestId("connection-import-context")).toHaveLength(1);
  });
});

/** The sentence an import read on the server draws under the paste box before anything is sent. */
const DISCLOSURE =
  "Read sends this text to this LibreDB Studio server, which reads it with the engine's provider package and keeps none of it.";

describe("ConnectionImportPanel: an import read on the server", () => {
  test("the action is drawn with its label, opening it says the text is sent, and no parser is loaded", async () => {
    const { value, reader } = serverImport({ kind: "read", result: { contexts: [], refusals: [] } });
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID).textContent).toBe("Import Acme profile");
    expect(screen.queryByTestId("connection-import-disclosure")).toBeNull();
    await openPanel();
    expect(screen.getByTestId("connection-import-disclosure").textContent).toBe(DISCLOSURE);
    expect((screen.getByTestId("connection-import-read") as HTMLButtonElement).disabled).toBe(true);
    paste("text");
    expect((screen.getByTestId("connection-import-read") as HTMLButtonElement).disabled).toBe(false);
    expect(reader).not.toHaveBeenCalled();
  });

  test("Read sends the text once, empties the box, and lists the entries and refusals the server answered", async () => {
    const onApply = mock<(context: ImportedContext) => boolean>(() => true);
    const { value, reader } = serverImport({
      kind: "read",
      result: { contexts: [STAGING, LOCAL], refusals: ["One entry was not read."] },
    });
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={onApply} />);
    await openPanel();
    paste(`pasted ${MARKER}`);
    await act(async () => {
      fireEvent.click(screen.getByTestId("connection-import-read"));
    });
    expect(reader.mock.calls).toEqual([[`pasted ${MARKER}`]]);
    expect((screen.getByTestId("connection-import-text") as HTMLTextAreaElement).value).toBe("");
    expect(screen.getAllByTestId("connection-import-context").map((button) => button.textContent)).toEqual([
      "Fill the form from staging",
      "Fill the form from local",
    ]);
    expect(screen.getByTestId("connection-import-refusals").textContent).toBe("One entry was not read.");
    expect(document.body.textContent).not.toContain(MARKER);
    fireEvent.click(screen.getAllByTestId("connection-import-context")[0]);
    expect(onApply.mock.calls).toEqual([[STAGING]]);
    expect(screen.queryByTestId("connection-import-text")).toBeNull();
  });

  test("an entry the form refuses keeps the entries listed", async () => {
    const onApply = mock<(context: ImportedContext) => boolean>(() => false);
    const { value, reader } = serverImport({ kind: "read", result: { contexts: [STAGING, LOCAL], refusals: [] } });
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={onApply} />);
    await openPanel();
    paste("text");
    await act(async () => {
      fireEvent.click(screen.getByTestId("connection-import-read"));
    });
    fireEvent.click(screen.getAllByTestId("connection-import-context")[0]);
    expect(screen.getAllByTestId("connection-import-context")).toHaveLength(2);
  });

  test.each([
    [
      "a failed reading draws the fixed sentence",
      { kind: "failed" },
      "The import could not read the text, so nothing was filled.",
    ],
    [
      "a refused reading draws the server's own sentence",
      { kind: "refused", sentence: "Too many requests. Try again in 60 seconds." },
      "Too many requests. Try again in 60 seconds.",
    ],
  ] as const)("%s", async (_name, reading, sentence) => {
    const { value, reader } = serverImport(reading);
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    paste(`token: ${MARKER}`);
    await act(async () => {
      fireEvent.click(screen.getByTestId("connection-import-read"));
    });
    expect(screen.getByTestId("connection-import-error").textContent).toBe(sentence);
    expect(screen.queryByTestId("connection-import-context")).toBeNull();
    expect(document.body.textContent).not.toContain(MARKER);
  });

  test("a text over 1 MiB is refused in the browser, and nothing is sent", async () => {
    const { value, reader } = serverImport({ kind: "read", result: { contexts: [STAGING], refusals: [] } });
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    // Two UTF-8 bytes per character: 524,289 characters are one byte past 1 MiB.
    paste("\u00e9".repeat(524_289));
    await act(async () => {
      fireEvent.click(screen.getByTestId("connection-import-read"));
    });
    expect(reader).not.toHaveBeenCalled();
    expect(screen.getByTestId("connection-import-error").textContent).toBe(CONNECTION_IMPORT_TEXT_TOO_LARGE);
    expect((screen.getByTestId("connection-import-text") as HTMLTextAreaElement).value).toBe("");
  });

  test("closing the import drops the entries, and a reading that arrives after it closed is dropped too", async () => {
    let answer: (reading: ServerImportReading) => void = () => {};
    const pending = new Promise<ServerImportReading>((resolve) => (answer = resolve));
    const { value, reader } = serverImport(() => pending);
    render(<ConnectionImportPanel declaration={value} readOnServer={reader} onApply={() => true} />);
    await openPanel();
    paste("text");
    await act(async () => {
      fireEvent.click(screen.getByTestId("connection-import-read"));
    });
    await openPanel();
    await act(async () => answer({ kind: "read", result: { contexts: [STAGING], refusals: [] } }));
    await openPanel();
    expect(reader).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("connection-import-context")).toBeNull();
  });
});

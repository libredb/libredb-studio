/**
 * The published embedded workspace and the providers entry together, for an engine whose provider package reads its own
 * confirmation: the host's `onStatementVerdict` is the one line that calls the providers entry's `readStatementVerdict`
 * over the planted package's server catalog, so a statement the reader refuses is refused in the results pane before any
 * dialog and before the host's run, one it asks about opens the real safety dialog with its typed field, and one it names
 * no operation of runs with no dialog. A host that passes no verdict keeps one click on every statement.
 *
 * The engine is planted (tests/helpers/planted-confirmation-readers.ts), no engine id of Studio's; the refusal sentence
 * is generated at run time. The query editor double writes the case's text through `onContentChange`, and the run is the
 * toolbar's RUN button. No timer is awaited before a promise a later timer settles.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import { randomUUID } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { confirmationCatalog } from "../../helpers/planted-confirmation-readers";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";

setupMonacoMock();
setupFramerMotionMock();

/** The text the editor double writes on its next click. */
let nextText = "";

// The editor and the panel library are replaced as embedded-unavailable-connection.test.tsx replaces them: Monaco and
// `react-resizable-panels` are hostile to happy-dom. Everything between the published props and the dialog is real.
mock.module("@/components/QueryEditor", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require("react");
  return {
    QueryEditor: (props: { onContentChange?: (value: string) => void }) =>
      React.createElement(
        "button",
        { "data-testid": "query-editor", onClick: () => props.onContentChange?.(nextText) },
        "editor",
      ),
  };
});

mock.module("@/components/ui/resizable", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require("react");
  return {
    ResizablePanelGroup: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizablePanel: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizableHandle: () => React.createElement("div", null),
  };
});

/** The refusal sentence the planted reader answers for a text of more than one line, generated at run time. */
const SENTENCE = `Send one statement per run (${randomUUID()}).`;

/** A text the reader refuses, one it names `drop` of and asks `items` typed, and one it names no operation of. */
const REFUSED = "get a\nget b";
const ASKED = "drop items";
const ADMITTED = "get items";

/** Every text the planted reader was handed. */
const read: string[] = [];

/** The planted reader: a text of more than one line is refused, one starting with `drop` names `drop` and asks it typed. */
function confirmationReader(text: string): ConfirmationReading {
  read.push(text);
  if (text.includes("\n")) return { kind: "refusal", sentence: SENTENCE };
  if (!text.startsWith("drop")) return { kind: "operations", operations: [] };
  return { kind: "operations", operations: ["drop"], typed: { type: "text", text: text.slice("drop ".length) } };
}

const ENGINE = "acmeworkspacechrome";
const planted = confirmationCatalog(ENGINE, confirmationReader);

// The library's build carries the planted package's engine beside the engines of the packages the distribution lists;
// StudioWorkspace and the providers entry are imported after the mock and dynamically, for the reason
// embedded-object-tree.test.tsx gives.
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), planted.entry]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
const { readStatementVerdict } = await import("@/exports/providers");
import type { DatabaseConnection, StatementVerdict } from "@/exports/types";
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/exports/workspace";
import { withCatalog } from "../../helpers/package-catalog";

const CONNECTION: WorkspaceConnection = { id: "host-conn-1", name: "Acme", type: ENGINE };

/** A host that answers every object read with nothing. */
const reader: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

/** The host's server's connection of `id`, under the name its workspace lists. */
const connectionOf = (id: string): DatabaseConnection =>
  ({ id, name: CONNECTION.name, type: ENGINE, createdAt: new Date(0) }) as unknown as DatabaseConnection;

const realFetch = globalThis.fetch;
let requested: string[] = [];

beforeEach(() => {
  read.length = 0;
  requested = [];
  globalThis.fetch = mock(async (url: string | URL) => {
    requested.push(new URL(String(url), "http://localhost:3000").pathname);
    return Response.json({ error: "no route here" }, { status: 404 });
  }) as never;
});

// The embedded shell reads, asks and runs through its host: a request to a route would be a defect.
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  expect(requested).toEqual([]);
});

function workspace(
  ran: [string, string][],
  onStatementVerdict?: (connectionId: string, statement: string) => Promise<StatementVerdict>,
) {
  return (
    <StudioWorkspace
      connections={[CONNECTION]}
      onQueryExecute={async (connectionId: string, sql: string) => {
        ran.push([connectionId, sql]);
        return { rows: [{ key: "items" }], fields: ["key"], rowCount: 1, executionTime: 1 };
      }}
      onStatementVerdict={onStatementVerdict}
      onSchemaFetch={async () => []}
      onObjectsFetch={reader}
    />
  );
}

/** Writes `text` into the active tab through the editor double and presses RUN. */
function run(text: string): void {
  nextText = text;
  fireEvent.click(screen.getByTestId("query-editor"));
  fireEvent.click(screen.getByRole("button", { name: /RUN/ }));
}

/** The dialog's confirm control; the planted language asks for no risk analysis, so it reads "Execute Query". */
function proceedButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: /Execute Query/ }) as HTMLButtonElement;
}

describe("the embedded workspace and the providers entry together", () => {
  test("the embedded workspace and the providers entry refuse, ask and run a planted package's statements end to end", async () => {
    await withCatalog(planted.server, async () => {
      const asked: [string, string][] = [];
      // The host's whole part: its browser forwards the id and the statement to its server, whose one line is this.
      const onStatementVerdict = (id: string, statement: string) => {
        asked.push([id, statement]);
        return readStatementVerdict(connectionOf(id), statement);
      };
      const ran: [string, string][] = [];
      render(workspace(ran, onStatementVerdict));
      await screen.findByTestId("query-editor");

      // Refused: the reader's sentence in the results pane, no dialog, no host run.
      run(REFUSED);
      await waitFor(() => expect(document.body.textContent).toContain(SENTENCE));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(ran).toEqual([]);

      // Asked: the dialog with the typed field, its confirm control disabled until the expected text is typed.
      run(ASKED);
      const field = await screen.findByLabelText(/Type\s*items\s*to confirm/);
      expect(proceedButton().disabled).toBe(true);
      fireEvent.change(field, { target: { value: "item" } });
      expect(proceedButton().disabled).toBe(true);
      fireEvent.change(field, { target: { value: "items" } });
      await waitFor(() => expect(proceedButton().disabled).toBe(false));
      expect(ran).toEqual([]);
      fireEvent.click(proceedButton());
      await waitFor(() => expect(ran).toEqual([[CONNECTION.id, ASKED]]));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      // Admitted: one host run, no dialog.
      run(ADMITTED);
      await waitFor(() =>
        expect(ran).toEqual([
          [CONNECTION.id, ASKED],
          [CONNECTION.id, ADMITTED],
        ]),
      );
      expect(screen.queryByRole("alertdialog")).toBeNull();

      // Asked once per Run, never on Proceed, each text read by the package's reader once.
      expect(asked).toEqual([
        [CONNECTION.id, REFUSED],
        [CONNECTION.id, ASKED],
        [CONNECTION.id, ADMITTED],
      ]);
      expect(read).toEqual([REFUSED, ASKED, ADMITTED]);
    });
  });

  test("a host that passes no verdict is asked one click about a statement the reader would run unasked", async () => {
    const ran: [string, string][] = [];
    render(workspace(ran));
    await screen.findByTestId("query-editor");

    run(ADMITTED);
    await waitFor(() => expect(proceedButton().disabled).toBe(false));
    expect(screen.queryByLabelText(/to confirm/)).toBeNull();
    expect(ran).toEqual([]);
    fireEvent.click(proceedButton());
    await waitFor(() => expect(ran).toEqual([[CONNECTION.id, ADMITTED]]));
    // The browser holds no package code, so the reader is never asked.
    expect(read).toEqual([]);
  });
});

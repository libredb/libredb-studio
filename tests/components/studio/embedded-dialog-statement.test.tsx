/**
 * The published embedded workspace's dialogs that run a statement for the user: the Import dialog's statement reaches
 * the host's `onQueryExecute`, and a run the host fails keeps the dialog open with the host's own words and the mapping
 * the user made, as the standalone shell's import does. Both dialogs stay open when a run is refused with a sentence
 * or fails (#3316), so the Test Data dialog says why inside itself too. Their statements run only on the connection
 * each dialog was opened on: where the host's list closed it meanwhile and the shell fell back to another one, nothing
 * runs and the reason is said in both dialogs and on the tab.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts with its SQL writing rows), no engine id of Studio's, and
 * the host's failure sentence is generated at run time. The query editor and the panel library are replaced as
 * embedded-unavailable-connection.test.tsx replaces them; everything between the published props and the dialog is
 * real. The results pane draws a `role="alert"` of its own, so the dialog's alert is read inside the dialog. Every wait
 * is on a signal the page or the host gives, never on a timer.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine, withPlantedSqlWriting } from "../../helpers/planted-sql-engine";

setupMonacoMock();
setupFramerMotionMock();

mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return { QueryEditor: () => React.createElement("div", { "data-testid": "query-editor" }) };
});
mock.module("@/components/ui/resizable", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    ResizablePanelGroup: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizablePanel: ({ children }: Record<string, unknown>) => React.createElement("div", null, children),
    ResizableHandle: () => React.createElement("div", null),
  };
});

/** The planted engine with its SQL writing rows, served by the library's package list beside the published ones. */
const PLANTED = plantedSqlEngine({ edit: withPlantedSqlWriting });
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
const { DIALOG_ELSEWHERE_SENTENCE } = await import("@/workspace/hooks/use-query-adapter");
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/exports/workspace";
import type { WorkspaceQueryResult } from "@/workspace/types";
import type { DetailedObject } from "@/lib/db/detailed-object";

/** The planted capabilities with the object tree and test data on, and one table kind that takes row writes. */
const CAPABILITIES = {
  ...PLANTED.capabilities,
  supportsTestDataGeneration: true,
  supportsObjectTree: true,
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true }],
} as unknown as typeof PLANTED.capabilities;

const FIRST: WorkspaceConnection = { id: "p1", name: "DB One", type: PLANTED.engine.id, capabilities: CAPABILITIES };
/** A second connection of the same type, the one the shell falls back to when the host's list drops `FIRST`. */
const SECOND: WorkspaceConnection = { id: "p2", name: "DB Two", type: PLANTED.engine.id, capabilities: CAPABILITIES };

/** The one table every connection answers, at the same path. */
const USERS = {
  name: "users",
  kind: "table",
  path: ["app", "users"],
  columns: [
    { name: "id", type: "integer", nullable: false, isPrimary: true },
    { name: "name", type: "text", nullable: true, isPrimary: false },
  ],
  indexes: [],
} as unknown as DetailedObject;

const reader: WorkspaceObjectReader = {
  listContainers: async () => [{ path: ["app"], level: 0, name: "app", isSessionDefault: true }],
  countObjects: async () => ({ table: { count: 1 } }),
  listObjects: async () => [{ path: ["app", "users"], name: "users", kind: "table" }],
};

type HostRun = (id: string, sql: string) => Promise<WorkspaceQueryResult>;

/**
 * The workspace over `connections`, the host's run `onQueryExecute`, and every connection id whose schema was read. The
 * read of `SECOND` answers once `second` has.
 */
function workspace(
  connections: WorkspaceConnection[],
  onQueryExecute: HostRun,
  schemaReads: string[],
  second: Promise<void> = Promise.resolve(),
) {
  return (
    <StudioWorkspace
      connections={connections}
      onQueryExecute={onQueryExecute}
      onSchemaFetch={async (id) => {
        schemaReads.push(id);
        if (id === SECOND.id) await second;
        return [USERS];
      }}
      onObjectsFetch={reader}
    />
  );
}

/** Hands the dialog's file input `content` through a FileReader double that answers at once. */
function upload(content: string, filename: string) {
  const original = globalThis.FileReader;
  globalThis.FileReader = class {
    onload = null as ((event: { target: { result: string } }) => void) | null;
    readAsText() {
      this.onload?.({ target: { result: content } });
    }
  } as unknown as typeof FileReader;
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([content], filename, { type: "text/csv" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
  globalThis.FileReader = original;
}

/** Opens Import from the toolbar, maps a one-row file onto the listed table and stops at Review SQL. */
async function importToReview() {
  fireEvent.click(await screen.findByRole("button", { name: /IMPORT/ }));
  const dialog = await screen.findByRole("dialog");
  act(() => upload("id,name\n1,Ada", "data.csv"));
  fireEvent.click(within(dialog).getByText("Configure Import"));
  const select = within(dialog).getByLabelText("Select Table") as HTMLSelectElement;
  fireEvent.change(select, { target: { value: select.options[1].value } });
  const chosen = select.value;
  fireEvent.click(within(dialog).getByText("Review SQL"));
  return { dialog, chosen };
}

/** Opens the Tables folder of the tree and the users row's Generate Test Data, and waits for its Execute. */
async function testDataFromTheTree() {
  await userEvent.click(await screen.findByRole("treeitem", { name: /Tables/ }));
  fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /users/ }));
  fireEvent.click(within(screen.getByRole("menu")).getByText("Generate Test Data"));
  return screen.findByText("Execute");
}

/** The open dialog's button that runs its statement, by the words on it. */
function runButton(name: string) {
  return within(screen.getByRole("dialog")).getByRole("button", { name }) as HTMLButtonElement;
}

/**
 * Drops `FIRST` from the host's list while a dialog is open and lets the shell read `SECOND`, which it falls back to.
 * Until that read answers, the dialog knows no table and holds no statement, so its run is off.
 */
async function dropFirst(rerender: (ui: ReactElement) => void, run: HostRun, schemaReads: string[], name: string) {
  const second = Promise.withResolvers<void>();
  rerender(workspace([SECOND], run, schemaReads, second.promise));
  await waitFor(() => expect(schemaReads).toEqual([FIRST.id, SECOND.id]));
  expect(runButton(name).disabled).toBe(true);
  second.resolve();
  await waitFor(() => expect(runButton(name).disabled).toBe(false));
}

/** A host that records every run and answers each with an empty result. */
function answeringHost() {
  const calls: [string, string][] = [];
  const run = async (id: string, sql: string): Promise<WorkspaceQueryResult> => {
    calls.push([id, sql]);
    return { rows: [], fields: [], rowCount: 0, executionTime: 1 };
  };
  return { calls, run };
}

afterEach(() => cleanup());

describe("a statement an embedded dialog runs for the user", () => {
  test("an import the host fails stays open with the host's own words", async () => {
    const message = `The host refused the rows (${randomUUID()}).`;
    const calls: [string, string][] = [];
    const run = async (id: string, sql: string): Promise<WorkspaceQueryResult> => {
      calls.push([id, sql]);
      throw new Error(message);
    };
    const schemaReads: string[] = [];
    render(workspace([FIRST], run, schemaReads));
    await waitFor(() => expect(schemaReads).toEqual([FIRST.id]));
    const { dialog, chosen } = await importToReview();

    await act(async () => {
      fireEvent.click(within(dialog).getByText("Execute Import"));
    });
    await waitFor(() => expect(calls).toHaveLength(1));

    expect(calls[0][0]).toBe(FIRST.id);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect((await within(dialog).findByRole("alert")).textContent).toContain(message);
    // Back on the mapping, the table the user chose is still chosen.
    fireEvent.click(within(dialog).getByText("Back"));
    expect((within(dialog).getByLabelText("Select Table") as HTMLSelectElement).value).toBe(chosen);
  });

  test("an import left open while the host drops its connection runs nothing on the connection the shell falls back to, and says why in the dialog", async () => {
    const { calls, run } = answeringHost();
    const schemaReads: string[] = [];
    const { rerender } = render(workspace([FIRST, SECOND], run, schemaReads));
    await waitFor(() => expect(schemaReads).toEqual([FIRST.id]));
    const { dialog } = await importToReview();
    await dropFirst(rerender, run, schemaReads, "Execute Import");

    await act(async () => {
      fireEvent.click(runButton("Execute Import"));
    });

    expect((await within(dialog).findByRole("alert")).textContent).toContain(DIALOG_ELSEWHERE_SENTENCE);
    expect(calls).toEqual([]);
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  test("a test data statement left open while the host drops its connection runs nothing on the connection the shell falls back to, keeps its dialog open with the sentence, and says why on the tab", async () => {
    const { calls, run } = answeringHost();
    const schemaReads: string[] = [];
    const { rerender } = render(workspace([FIRST, SECOND], run, schemaReads));
    await waitFor(() => expect(schemaReads).toEqual([FIRST.id]));
    await testDataFromTheTree();
    await dropFirst(rerender, run, schemaReads, "Execute");

    await act(async () => {
      fireEvent.click(runButton("Execute"));
    });

    const dialog = screen.getByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(DIALOG_ELSEWHERE_SENTENCE);
    // The tab the dialog was opened over says why as well, as a refused statement is drawn there.
    expect(screen.getAllByText(DIALOG_ELSEWHERE_SENTENCE)).toHaveLength(2);
    expect(calls).toEqual([]);
  });

  test("an import runs on the connection its dialog was opened on and closes", async () => {
    const { calls, run } = answeringHost();
    const schemaReads: string[] = [];
    render(workspace([FIRST, SECOND], run, schemaReads));
    await waitFor(() => expect(schemaReads).toEqual([FIRST.id]));
    const { dialog } = await importToReview();

    await act(async () => {
      fireEvent.click(within(dialog).getByText("Execute Import"));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(calls).toEqual([[FIRST.id, expect.stringContaining("INSERT INTO")]]);
  });

  test("a test data statement runs on the connection its dialog was opened on", async () => {
    const { calls, run } = answeringHost();
    const schemaReads: string[] = [];
    render(workspace([FIRST, SECOND], run, schemaReads));
    await waitFor(() => expect(schemaReads).toEqual([FIRST.id]));
    await testDataFromTheTree();

    await act(async () => {
      fireEvent.click(screen.getByText("Execute"));
    });
    await waitFor(() => expect(calls).toHaveLength(1));

    expect(calls).toEqual([[FIRST.id, expect.stringContaining("INSERT INTO")]]);
  });

  test("a test data statement the host lands closes the dialog", async () => {
    const { calls, run } = answeringHost();
    const schemaReads: string[] = [];
    render(workspace([FIRST, SECOND], run, schemaReads));
    await waitFor(() => expect(schemaReads).toEqual([FIRST.id]));
    await testDataFromTheTree();

    await act(async () => {
      fireEvent.click(screen.getByText("Execute"));
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toEqual([[FIRST.id, expect.stringContaining("INSERT INTO")]]);
  });

  test("a test data statement the host fails keeps its dialog open with the host's own words", async () => {
    const message = `The host refused the rows (${randomUUID()}).`;
    const calls: [string, string][] = [];
    const run = async (id: string, sql: string): Promise<WorkspaceQueryResult> => {
      calls.push([id, sql]);
      throw new Error(message);
    };
    const schemaReads: string[] = [];
    render(workspace([FIRST, SECOND], run, schemaReads));
    await waitFor(() => expect(schemaReads).toEqual([FIRST.id]));
    await testDataFromTheTree();

    await act(async () => {
      fireEvent.click(screen.getByText("Execute"));
    });

    const dialog = screen.getByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(message);
    expect(calls).toEqual([[FIRST.id, expect.stringContaining("INSERT INTO")]]);
  });
});

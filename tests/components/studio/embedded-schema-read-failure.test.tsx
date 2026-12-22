/**
 * The published embedded workspace states a rejected `onSchemaFetch` (#3749) where standalone Studio states a failed
 * catalog read: the ER diagram draws the rejection's own message, with Try again, and the shell states it on a line
 * above the tabs at every width, with Try again and the message bounded, rather than an empty schema that reads the same
 * as a database with no objects. The Docs tab, the data profiler, the two generators and the Import dialog's table list say it
 * too, and the editor is handed no objects. A read the reader has moved on from states nothing, and a later read of the current
 * connection that answers withdraws the message.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts); no engine id of Studio's is named. The query editor and
 * the panel library are replaced as embedded-schema-diff.test.tsx replaces them, the editor recording the schema it is
 * handed; everything between the published props and the diagram is real. No case answers a relation, so the diagram
 * never reaches its canvas. Every wait is on a signal the page or the host gives, never on a timer.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import type { ComponentProps } from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine, withPlantedSqlWriting } from "../../helpers/planted-sql-engine";

setupMonacoMock();
setupFramerMotionMock();

/** The `schemaContext` the editor completes object names from, as its last render was handed it. */
let editorSchemaContext: string | undefined;
mock.module("@/components/QueryEditor", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  return {
    QueryEditor: ({ schemaContext }: { schemaContext?: string }) => {
      editorSchemaContext = schemaContext;
      return React.createElement("div", { "data-testid": "query-editor" });
    },
  };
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

const PLANTED = plantedSqlEngine({ edit: withPlantedSqlWriting });
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/exports/workspace";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderCapabilities } from "@/lib/db/types";

// The host declares an object tree, which is what offers the diagram (`offersSchemaDiagram`): the planted declaration
// withholds one with `supportsObjectTree: false`, so the host's copy leaves that member out.
const capabilities: ProviderCapabilities = { ...PLANTED.capabilities };
delete capabilities.supportsObjectTree;
const FIRST: WorkspaceConnection = { id: "p1", name: "DB One", type: PLANTED.engine.id, capabilities };
const SECOND: WorkspaceConnection = { id: "p2", name: "DB Two", type: PLANTED.engine.id, capabilities };

const reader: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

/** A connection whose tree lists one table and whose engine offers both generators and an import, and its reader. */
const LISTED: WorkspaceConnection = {
  id: "p3",
  name: "DB Three",
  type: PLANTED.engine.id,
  capabilities: {
    ...capabilities,
    supportsTestDataGeneration: true,
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true }],
  },
};
const listedReader: WorkspaceObjectReader = {
  listContainers: async () => [{ path: ["app"], level: 0, name: "app", isSessionDefault: true }],
  countObjects: async () => ({ table: { count: 1 } }),
  listObjects: async () => [{ path: ["app", "users"], name: "users", kind: "table" }],
};

/** The table `listedReader` lists, as a schema read answers it. */
const USERS: DetailedObject = {
  name: "users",
  kind: "table",
  path: ["app", "users"],
  columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
  indexes: [],
};

const MESSAGE = "permission denied for the catalog of DB One";

/** One schema read the host has not answered yet, which the case settles when it chooses. */
interface PendingRead {
  readonly id: string;
  readonly answer: (objects: DetailedObject[]) => void;
  readonly reject: (reason: unknown) => void;
}

/** A host whose every `onSchemaFetch` waits in `reads` until the case settles it. */
function pendingHost() {
  const reads: PendingRead[] = [];
  const onSchemaFetch = (id: string) =>
    new Promise<readonly DetailedObject[]>((answer, reject) => {
      reads.push({ id, answer, reject });
    });
  return { reads, onSchemaFetch };
}

async function renderWorkspace(
  onSchemaFetch: (id: string) => Promise<readonly DetailedObject[]>,
  props: Partial<ComponentProps<typeof StudioWorkspace>> = {},
) {
  await act(async () => {
    render(
      <StudioWorkspace
        connections={[FIRST, SECOND]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={onSchemaFetch}
        onObjectsFetch={reader}
        {...props}
      />,
    );
  });
}

/** Opens the ER diagram from the sidebar and waits for its code-split chunk to draw. */
async function openDiagram() {
  await act(async () => {
    fireEvent.click(screen.getByTitle("Show ERD Diagram"));
  });
  await screen.findByRole("button", { name: "Close schema diagram" });
}

/** The sidebar's row of the connection named `name`. */
function connectionRow(name: string): HTMLElement {
  const label = screen.getByText(name, { selector: "span[title]" });
  const row = label.closest('[role="button"]');
  if (!(row instanceof HTMLElement)) throw new Error(`the sidebar shows no row for ${name}`);
  return row;
}

/** Settles `read` inside `act`, so every state write it makes is flushed before the case reads the page. */
async function settle(read: PendingRead | undefined, outcome: { answer: DetailedObject[] } | { reject: unknown }) {
  if (read === undefined) throw new Error("the host was asked for no such read");
  await act(async () => {
    if ("answer" in outcome) read.answer(outcome.answer);
    else read.reject(outcome.reject);
  });
}

/** Below the mobile breakpoint, through `window.matchMedia` as `StudioWorkspace.test.tsx` drives it. */
const originalMatchMedia = window.matchMedia;
function setViewportMobile(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

/** The shell's line about a rejected schema read, or null where none is drawn. */
function schemaErrorLine(): HTMLElement | null {
  return screen.queryByTestId("workspace-schema-error");
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  editorSchemaContext = undefined;
  window.matchMedia = originalMatchMedia;
});

describe("a rejected onSchemaFetch in the embedded workspace (#3749)", () => {
  test("the diagram states the rejection's own message, not an empty schema", async () => {
    await renderWorkspace(async () => {
      throw new Error(MESSAGE);
    });
    await openDiagram();

    const failed = await screen.findByTestId("diagram-read-failed");
    expect(failed.textContent).toContain("The objects could not be read");
    expect(failed.textContent).toContain(MESSAGE);
    expect(screen.queryByText("Generating ERD Diagram...")).toBeNull();
    expect(screen.queryByTestId("diagram-empty")).toBeNull();
  });

  test("a rejection that is not an Error is stated as standalone Studio states it", async () => {
    await renderWorkspace(() => Promise.reject("a host string"));
    await openDiagram();

    const failed = await screen.findByTestId("diagram-read-failed");
    expect(failed.textContent).toContain("Unknown error");
    expect(failed.textContent).not.toContain("a host string");
  });

  test("a read that rejects after the reader moved to another connection states nothing for that one", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch);
    expect(reads.map((read) => read.id)).toEqual(["p1"]);

    await act(async () => {
      fireEvent.click(connectionRow(SECOND.name));
    });
    expect(reads.map((read) => read.id)).toEqual(["p1", "p2"]);
    await settle(reads[1], { answer: [] });
    await settle(reads[0], { reject: new Error(MESSAGE) });
    await openDiagram();

    expect(screen.queryByTestId("diagram-read-failed")).toBeNull();
    expect(screen.queryByText(MESSAGE)).toBeNull();
    expect(screen.getByTestId("diagram-empty").textContent).toContain("No objects to draw");
  });

  test("Try again reads the connection again, and the answer withdraws the message", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch);
    await settle(reads[0], { reject: new Error(MESSAGE) });
    await openDiagram();
    expect(screen.getByTestId("diagram-read-failed").textContent).toContain(MESSAGE);

    await act(async () => {
      fireEvent.click(within(screen.getByTestId("diagram-read-failed")).getByRole("button", { name: "Try again" }));
    });
    expect(reads.map((read) => read.id)).toEqual(["p1", "p1"]);
    // The read is in flight: the message is withdrawn as it starts, and the diagram waits for the answer.
    expect(screen.queryByTestId("diagram-read-failed")).toBeNull();
    expect(screen.getByText("Generating ERD Diagram...")).toBeTruthy();

    await settle(reads[1], { answer: [] });
    expect(screen.queryByTestId("diagram-read-failed")).toBeNull();
    expect(screen.queryByText(MESSAGE)).toBeNull();
    expect(screen.getByTestId("diagram-empty").textContent).toContain("No objects to draw");
  });
});

describe("the shell's line about a rejected onSchemaFetch (#3749)", () => {
  test("states the rejection's message without the diagram being opened", async () => {
    await renderWorkspace(async () => {
      throw new Error(MESSAGE);
    });

    const line = await screen.findByTestId("workspace-schema-error");
    expect(line.textContent).toContain("The schema could not be read");
    expect(line.textContent).toContain(MESSAGE);
    expect(screen.queryByRole("button", { name: "Close schema diagram" })).toBeNull();
  });

  test("states it below the mobile breakpoint, where no sidebar and no diagram are drawn", async () => {
    setViewportMobile(true);
    await renderWorkspace(async () => {
      throw new Error(MESSAGE);
    });

    const line = await screen.findByTestId("workspace-schema-error");
    expect(line.textContent).toContain(MESSAGE);
    expect(screen.queryByTitle("Show ERD Diagram")).toBeNull();
  });

  test("goes as the next read of the connection starts, and a read that answers leaves it gone", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch);
    await settle(reads[0], { reject: new Error(MESSAGE) });
    expect(schemaErrorLine()?.textContent).toContain(MESSAGE);

    await openDiagram();
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("diagram-read-failed")).getByRole("button", { name: "Try again" }));
    });
    expect(reads.map((read) => read.id)).toEqual(["p1", "p1"]);
    expect(schemaErrorLine()).toBeNull();

    await settle(reads[1], { answer: [] });
    expect(schemaErrorLine()).toBeNull();
  });

  test("goes when another connection is chosen, and is never drawn for a connection whose read did not reject", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch);
    await settle(reads[0], { reject: new Error(MESSAGE) });
    expect(schemaErrorLine()?.textContent).toContain(MESSAGE);

    await act(async () => {
      fireEvent.click(connectionRow(SECOND.name));
    });
    expect(schemaErrorLine()).toBeNull();
    await settle(reads[1], { answer: [] });
    expect(schemaErrorLine()).toBeNull();

    // A read of the first connection that rejects after the reader moved on states nothing about the second.
    await act(async () => {
      fireEvent.click(connectionRow(FIRST.name));
    });
    await act(async () => {
      fireEvent.click(connectionRow(SECOND.name));
    });
    expect(reads.map((read) => read.id)).toEqual(["p1", "p2", "p1", "p2"]);
    await settle(reads[2], { reject: new Error(MESSAGE) });
    await settle(reads[3], { answer: [] });
    expect(schemaErrorLine()).toBeNull();
  });
});

describe("Try again on the shell's line (#3765)", () => {
  /** Rejects the read at mount, clicks the line's Try again, and answers the read it asks for. */
  async function retryFromTheLine(props: Partial<ComponentProps<typeof StudioWorkspace>> = {}) {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch, props);
    await settle(reads[0], { reject: new Error(MESSAGE) });
    expect(screen.queryByTitle("Show ERD Diagram")).toBeNull();

    await act(async () => {
      fireEvent.click(within(screen.getByTestId("workspace-schema-error")).getByRole("button", { name: "Try again" }));
    });
    expect(reads.map((read) => read.id)).toEqual(["p1", "p1"]);
    await settle(reads[1], { answer: [] });
    expect(schemaErrorLine()).toBeNull();
  }

  test("reads the connection again below the mobile breakpoint, where nothing else can", async () => {
    setViewportMobile(true);
    await retryFromTheLine();
  });

  test("reads the connection again where the host withholds the diagram", async () => {
    await retryFromTheLine({ features: { schemaDiagram: false } });
  });

  test("a read that rejects again states the new message", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch);
    await settle(reads[0], { reject: new Error(MESSAGE) });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await settle(reads[1], { reject: new Error("still refused") });
    expect(schemaErrorLine()?.textContent).toContain("still refused");
    expect(schemaErrorLine()?.textContent).not.toContain(MESSAGE);
  });

  test("the line bounds a long message with the whole of it in the title, and so does the diagram", async () => {
    const long = `<html>${"gateway error ".repeat(600)}</html>`;
    await renderWorkspace(async () => {
      throw new Error(long);
    });
    const bounded = within(screen.getByTestId("workspace-schema-error")).getByTitle(long);
    expect(bounded.textContent).toBe(long);
    expect(bounded.className.split(" ")).toContain("line-clamp-6");
    // `block` would override the clamp's own display, and the message would grow again.
    expect(bounded.className.split(" ")).not.toContain("block");

    await openDiagram();
    const drawn = within(screen.getByTestId("diagram-read-failed")).getByTitle(long);
    expect(drawn.className.split(" ")).toContain("line-clamp-6");
  });
});

describe("the surfaces the schema feeds say a rejected onSchemaFetch themselves (#3749)", () => {
  const rejecting = async () => {
    throw new Error(MESSAGE);
  };
  const listed = { connections: [LISTED], onObjectsFetch: listedReader };

  /** Clicks the shell line's Try again and answers the read it asks for with the one table. */
  async function retryAndAnswer(reads: PendingRead[]) {
    const asked = reads.length;
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("workspace-schema-error")).getByRole("button", { name: "Try again" }));
    });
    expect(reads.length).toBe(asked + 1);
    await settle(reads[asked], { answer: [USERS] });
  }

  /** The names of the objects the editor completes from. */
  function editorObjectNames(): string[] {
    if (editorSchemaContext === undefined) throw new Error("the editor was handed no schema context");
    return (JSON.parse(editorSchemaContext) as DetailedObject[]).map((object) => object.name);
  }

  /** Hands the Import dialog's file input `content` through a FileReader double that answers at once. */
  function uploadCsv(content: string) {
    const original = globalThis.FileReader;
    globalThis.FileReader = class {
      onload = null as ((event: { target: { result: string } }) => void) | null;
      readAsText() {
        this.onload?.({ target: { result: content } });
      }
    } as unknown as typeof FileReader;
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", {
      value: [new File([content], "data.csv", { type: "text/csv" })],
      configurable: true,
    });
    fireEvent.change(input);
    globalThis.FileReader = original;
  }

  /** `element` states the failure and its message, the message bounded with the whole of it in the title. */
  function expectStated(element: HTMLElement) {
    expect(element.textContent).toContain("The schema could not be read");
    expect(within(element).getByTitle(MESSAGE).className).toContain("line-clamp-6");
  }

  /** Opens the tree's Tables folder, which lists its one table. */
  async function openTables() {
    await act(async () => {
      fireEvent.click(await screen.findByRole("treeitem", { name: /Tables/ }));
    });
  }

  /** Clicks `item` in the row menu of the tree's one table. */
  async function clickRowItem(item: string) {
    fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /users/ }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: item }));
    });
  }

  test("the Docs tab, in place of an empty reference and its count", async () => {
    await renderWorkspace(rejecting);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Docs" }));
    });
    expectStated(await screen.findByTestId("docs-schema-error"));
    expect(screen.queryByText("Table Reference")).toBeNull();
  });

  test("the Docs tab withdraws it and draws the reference once a retry answers", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch, listed);
    await settle(reads[0], { reject: new Error(MESSAGE) });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Docs" }));
    });
    expectStated(await screen.findByTestId("docs-schema-error"));

    await retryAndAnswer(reads);
    expect(screen.queryByTestId("docs-schema-error")).toBeNull();
    expect(screen.getByText("Table Reference")).toBeTruthy();
    expect(screen.getByText("1 table")).toBeTruthy();
  });

  test("the Import dialog, under the table list it leaves empty", async () => {
    await renderWorkspace(rejecting, listed);
    fireEvent.click(await screen.findByRole("button", { name: /IMPORT/ }));
    const dialog = await screen.findByRole("dialog");
    act(() => uploadCsv("id\n1"));
    fireEvent.click(within(dialog).getByText("Configure Import"));

    expectStated(within(dialog).getByTestId("import-schema-error"));
    expect((within(dialog).getByLabelText("Select Table") as HTMLSelectElement).options.length).toBe(1);
  });

  test("the editor is handed no objects to complete once a read rejects, and has them again once a retry answers", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch, { connections: [LISTED, SECOND], onObjectsFetch: listedReader });
    await settle(reads[0], { answer: [USERS] });
    expect(editorObjectNames()).toEqual(["users"]);

    // Away and back before the second connection's read ends, so the first one's objects are still held when its own
    // second read rejects.
    await act(async () => {
      fireEvent.click(connectionRow(SECOND.name));
    });
    await act(async () => {
      fireEvent.click(connectionRow(LISTED.name));
    });
    expect(reads.map((read) => read.id)).toEqual(["p3", "p2", "p3"]);
    expect(editorObjectNames()).toEqual(["users"]);
    await settle(reads[2], { reject: new Error(MESSAGE) });
    expect(editorObjectNames()).toEqual([]);

    await retryAndAnswer(reads);
    expect(editorObjectNames()).toEqual(["users"]);
  });

  test("Generate Code, in place of the code", async () => {
    await renderWorkspace(rejecting, listed);
    await openTables();
    await clickRowItem("Generate Code");
    expectStated(await screen.findByTestId("code-generator-schema-error"));
    expect(screen.queryByText("// No schema available")).toBeNull();
  });

  test("Generate Code draws the code once a retry answers", async () => {
    const { reads, onSchemaFetch } = pendingHost();
    await renderWorkspace(onSchemaFetch, listed);
    await settle(reads[0], { reject: new Error(MESSAGE) });
    await openTables();
    await clickRowItem("Generate Code");
    // The dialog covers the line, so the reader closes it to try again.
    expectStated(await screen.findByTestId("code-generator-schema-error"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Code Generator")).toBeNull();

    await retryAndAnswer(reads);
    await clickRowItem("Generate Code");
    expect(await screen.findByTestId("code-generator-copy")).toBeTruthy();
    expect(screen.queryByTestId("code-generator-schema-error")).toBeNull();
    expect(screen.getByText(/id: number/)).toBeTruthy();
  });

  test("Generate Test Data, in place of the statement", async () => {
    await renderWorkspace(rejecting, listed);
    await openTables();
    await clickRowItem("Generate Test Data");
    expectStated(await screen.findByTestId("test-data-schema-error"));
  });

  test("the data profiler, in place of the profile, which the host is not asked for", async () => {
    const readObjectProfile = mock(async () => {
      throw new Error("the host was asked for a profile");
    });
    await renderWorkspace(rejecting, { ...listed, onObjectsFetch: { ...listedReader, readObjectProfile } });
    await openTables();
    await clickRowItem("Profile Table");
    expectStated(await screen.findByTestId("data-profiler-schema-error"));
    expect(screen.queryByText(/not in the connection's schema reading/)).toBeNull();
    expect(readObjectProfile).not.toHaveBeenCalled();
  });
});

/**
 * The published embedded workspace's Saved tab lists the host's saved queries (#3742): with `onLoadSavedQueries` it
 * lists what the host answers and reads it again after a save through `onSaveQuery`, and it offers no import or delete,
 * which would write the browser's store, a store the host never reads. Only a host that passes neither save prop gets
 * the browser's store, as before; a host that saves and lists nothing is told so rather than shown that store.
 *
 * The engine is planted (tests/helpers/planted-sql-engine.ts), no engine id of Studio's. The query editor and the panel
 * library are replaced as embedded-dialog-statement.test.tsx replaces them; everything between the published props and
 * the Saved tab is real. Every wait is on a signal the page or the host gives, never on a timer.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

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

const PLANTED = plantedSqlEngine();
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), PLANTED.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
const {
  HOST_LIST_FAILED_SENTENCE,
  HOST_LIST_MALFORMED_SENTENCE,
  HOST_LIST_READING_SENTENCE,
  HOST_LISTS_NO_SAVED_QUERIES_SENTENCE,
} = await import("@/components/SavedQueries");
import type { SavedQueryInput, StudioWorkspaceProps, WorkspaceConnection } from "@/exports/workspace";
import type { SavedQuery } from "@/lib/types";
import { storage } from "@/lib/storage";

const CONNECTION: WorkspaceConnection = {
  id: "p1",
  name: "DB One",
  type: PLANTED.engine.id,
  capabilities: PLANTED.capabilities,
};

/** A saved query of the planted engine named `name`, as a host's list holds it. */
function savedQuery(id: string, name: string): SavedQuery {
  return {
    id,
    name,
    query: `SELECT '${name}'`,
    connectionType: PLANTED.engine.id,
    createdAt: new Date("2026-01-15T10:00:00Z"),
    updatedAt: new Date("2026-01-15T10:00:00Z"),
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** The workspace over the one planted connection, with the host's save props as given. */
async function renderWorkspace(saveProps: Pick<StudioWorkspaceProps, "onSaveQuery" | "onLoadSavedQueries">) {
  await act(async () => {
    render(
      <StudioWorkspace
        connections={[CONNECTION]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={async () => []}
        onObjectsFetch={{
          listContainers: async () => [],
          countObjects: async () => ({}),
          listObjects: async () => [],
        }}
        {...saveProps}
      />,
    );
  });
  await screen.findByText("Connected");
}

/** Opens the bottom panel's Saved tab and answers the panel. */
async function openSaved(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: /^Saved$/ }));
  const heading = await screen.findByText("Saved Queries");
  const panel = heading.closest("div.h-full");
  if (!(panel instanceof HTMLElement)) throw new Error("the Saved tab draws no panel");
  return panel;
}

/** A host that keeps its saved queries in a list, records each read and each save, and answers the list. */
function listingHost(initial: SavedQuery[]) {
  const held = [...initial];
  const reads: number[] = [];
  const saves: SavedQueryInput[] = [];
  return {
    reads,
    saves,
    onLoadSavedQueries: async () => {
      reads.push(held.length);
      return [...held];
    },
    onSaveQuery: async (input: SavedQueryInput) => {
      saves.push(input);
      held.push({ ...savedQuery(`h${held.length + 1}`, input.name), query: input.query });
    },
  };
}

/** A promise and the two hands that settle it, for a host read the test answers when it chooses. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Saves the editor's query under `name` through the query toolbar's Save Query dialog. */
async function saveThroughDialog(name: string) {
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: name } });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Save Query" }));
  });
}

/**
 * A promise that is not an instance of the native one, as a lazy query builder answers: it runs `run` only when it is
 * awaited. The published type admits it, since it implements `Promise`.
 */
class QueryPromise<T> implements Promise<T> {
  readonly [Symbol.toStringTag] = "QueryPromise";
  constructor(private readonly run: () => Promise<T>) {}
  then<A = T, B = never>(
    ok?: ((value: T) => A | PromiseLike<A>) | null,
    fail?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.run().then(ok, fail);
  }
  catch<B = never>(fail?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<T | B> {
    return this.then(undefined, fail);
  }
  finally(done?: (() => void) | null): Promise<T> {
    return this.run().finally(done);
  }
}

/** A host read that answers what the published type does not allow, as a host's untyped code can. */
function untypedRead(read: () => unknown): StudioWorkspaceProps["onLoadSavedQueries"] {
  return read as StudioWorkspaceProps["onLoadSavedQueries"];
}

describe("the embedded workspace's Saved tab", () => {
  test("lists the host's saved queries and reads them again after a save through onSaveQuery", async () => {
    const host = listingHost([savedQuery("h1", "Host query")]);
    await renderWorkspace({ onSaveQuery: host.onSaveQuery, onLoadSavedQueries: host.onLoadSavedQueries });

    const panel = await openSaved();
    await within(panel).findByText("Host query");
    expect(host.reads).toEqual([1]);

    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Saved here" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save Query" }));
    });

    await within(panel).findByText("Saved here");
    expect(host.saves.map((save) => save.name)).toEqual(["Saved here"]);
    expect(host.reads).toEqual([1, 2]);
    expect(within(panel).getByText("Host query")).toBeDefined();
  });

  test("offers no import and no delete over the host's list, which would write the browser's store", async () => {
    const host = listingHost([savedQuery("h1", "Host query")]);
    await renderWorkspace({ onLoadSavedQueries: host.onLoadSavedQueries });

    const panel = await openSaved();
    await within(panel).findByText("Host query");

    expect(within(panel).queryByRole("button", { name: /Import JSON/ })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Delete Host query" })).toBeNull();
    // Export all writes what is listed, the host's queries, into a file the user keeps.
    expect(within(panel).getByRole("button", { name: "Export all saved queries as JSON" })).toBeDefined();
  });

  test("lists none of the browser's store for a host that saves and lists nothing, and says why", async () => {
    storage.saveQuery(savedQuery("b1", "Browser query"));
    const host = listingHost([]);
    await renderWorkspace({ onSaveQuery: host.onSaveQuery });

    const panel = await openSaved();

    const sentence = await within(panel).findByText(HOST_LISTS_NO_SAVED_QUERIES_SENTENCE);
    expect(within(panel).queryByText("Browser query")).toBeNull();
    expect(within(panel).queryByRole("button", { name: /Import JSON/ })).toBeNull();
    // The only explanation of the empty tab is drawn at full strength, not in the faint empty-list placeholder.
    expect(sentence.closest(".opacity-20")).toBeNull();
    expect(within(panel).queryByText("No saved queries found")).toBeNull();
  });

  test("draws the host's failure to list its saved queries in the panel", async () => {
    await renderWorkspace({
      onLoadSavedQueries: async () => {
        throw new Error("The host's list is unreachable.");
      },
    });

    const panel = await openSaved();

    await within(panel).findByText(/The host's list is unreachable\./);
    expect(within(panel).queryByText("No saved queries found")).toBeNull();
  });

  test("draws its own sentence for a failure that carries no message", async () => {
    await renderWorkspace({ onLoadSavedQueries: () => Promise.reject("unreachable") });

    const panel = await openSaved();

    await within(panel).findByText(HOST_LIST_FAILED_SENTENCE);
  });

  test("control: a host that passes neither save prop gets the browser's store, with import and delete", async () => {
    storage.saveQuery(savedQuery("b1", "Browser query"));
    await renderWorkspace({});

    const panel = await openSaved();

    await within(panel).findByText("Browser query");
    expect(within(panel).getByRole("button", { name: /Import JSON/ })).toBeDefined();
    expect(within(panel).getByRole("button", { name: "Delete Browser query" })).toBeDefined();
  });

  test("asks the host nothing again when it re-renders with fresh callbacks", async () => {
    const host = listingHost([savedQuery("h1", "Host query")]);
    const props = (load: () => Promise<SavedQuery[]>) => (
      <StudioWorkspace
        connections={[CONNECTION]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={async () => []}
        onObjectsFetch={{ listContainers: async () => [], countObjects: async () => ({}), listObjects: async () => [] }}
        onLoadSavedQueries={load}
      />
    );
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(props(() => host.onLoadSavedQueries()));
    });
    const panel = await openSaved();
    await within(panel).findByText("Host query");

    await act(async () => {
      view?.rerender(props(() => host.onLoadSavedQueries()));
    });
    await act(async () => {});

    await waitFor(() => expect(host.reads).toEqual([1]));
  });

  test("keeps the later read's list when an earlier read answers after it", async () => {
    const first = deferred<SavedQuery[]>();
    const second = deferred<SavedQuery[]>();
    const answers = [first, second];
    let reads = 0;
    await renderWorkspace({ onSaveQuery: async () => {}, onLoadSavedQueries: () => answers[reads++].promise });
    const panel = await openSaved();
    await waitFor(() => expect(reads).toBe(1));

    await saveThroughDialog("Second");
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => {
      second.resolve([savedQuery("h1", "First"), savedQuery("h2", "Second")]);
    });
    await within(panel).findByText("Second");
    await act(async () => {
      first.resolve([savedQuery("h1", "First")]);
    });

    expect(within(panel).getByText("Second")).toBeDefined();
    expect(within(panel).getByText("First")).toBeDefined();
  });

  test("keeps the later read's list when an earlier read fails after it", async () => {
    const first = deferred<SavedQuery[]>();
    const second = deferred<SavedQuery[]>();
    const answers = [first, second];
    let reads = 0;
    await renderWorkspace({ onSaveQuery: async () => {}, onLoadSavedQueries: () => answers[reads++].promise });
    const panel = await openSaved();
    await waitFor(() => expect(reads).toBe(1));

    await saveThroughDialog("Second");
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => {
      second.resolve([savedQuery("h1", "Second")]);
    });
    await within(panel).findByText("Second");
    await act(async () => {
      first.reject(new Error("The first read failed late."));
    });

    expect(within(panel).getByText("Second")).toBeDefined();
    expect(within(panel).queryByRole("alert")).toBeNull();
    expect(within(panel).queryByText("The first read failed late.")).toBeNull();
  });

  test("lists the host's answer and drops the failure sentence once a read after a failed one answers", async () => {
    let reads = 0;
    await renderWorkspace({
      onSaveQuery: async () => {},
      onLoadSavedQueries: async () => {
        reads += 1;
        if (reads === 1) throw new Error("The host's list is down.");
        return [savedQuery("h1", "Back again")];
      },
    });
    const panel = await openSaved();
    await within(panel).findByText("The host's list is down.");

    await saveThroughDialog("Any");

    await within(panel).findByText("Back again");
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  test("draws a failed read after a listed one with its sentence and none of the earlier rows", async () => {
    let reads = 0;
    await renderWorkspace({
      onSaveQuery: async () => {},
      onLoadSavedQueries: async () => {
        reads += 1;
        if (reads === 2) throw new Error("The host's list went down.");
        return [savedQuery("h1", "Earlier")];
      },
    });
    const panel = await openSaved();
    await within(panel).findByText("Earlier");

    await saveThroughDialog("Any");

    await within(panel).findByText("The host's list went down.");
    expect(within(panel).queryByText("Earlier")).toBeNull();
  });

  test("keeps the browser's store out of a host that saves and lists nothing after a save", async () => {
    storage.saveQuery(savedQuery("b1", "Browser query"));
    const host = listingHost([]);
    await renderWorkspace({ onSaveQuery: host.onSaveQuery });
    const panel = await openSaved();
    await within(panel).findByText(HOST_LISTS_NO_SAVED_QUERIES_SENTENCE);

    await saveThroughDialog("Saved here");

    expect(host.saves.map((save) => save.name)).toEqual(["Saved here"]);
    expect(within(panel).queryByText("Browser query")).toBeNull();
    expect(within(panel).getByText(HOST_LISTS_NO_SAVED_QUERIES_SENTENCE)).toBeDefined();
  });

  test("draws the save-only sentence once the host stops passing onLoadSavedQueries while a read is pending", async () => {
    const read = deferred<SavedQuery[]>();
    const workspace = (saveProps: Pick<StudioWorkspaceProps, "onSaveQuery" | "onLoadSavedQueries">) => (
      <StudioWorkspace
        connections={[CONNECTION]}
        onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
        onSchemaFetch={async () => []}
        onObjectsFetch={{ listContainers: async () => [], countObjects: async () => ({}), listObjects: async () => [] }}
        {...saveProps}
      />
    );
    const onSaveQuery = async () => {};
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(workspace({ onSaveQuery, onLoadSavedQueries: () => read.promise }));
    });
    const panel = await openSaved();
    await within(panel).findByText(HOST_LIST_READING_SENTENCE);

    await act(async () => {
      view?.rerender(workspace({ onSaveQuery }));
    });

    await screen.findByText(HOST_LISTS_NO_SAVED_QUERIES_SENTENCE);
    expect(screen.queryByText(HOST_LIST_READING_SENTENCE)).toBeNull();
  });

  test("says no list is empty while the host's first read is pending", async () => {
    const read = deferred<SavedQuery[]>();
    await renderWorkspace({ onLoadSavedQueries: () => read.promise });
    const panel = await openSaved();

    await within(panel).findByText(HOST_LIST_READING_SENTENCE);
    expect(within(panel).queryByText("No saved queries found")).toBeNull();

    await act(async () => {
      read.resolve([]);
    });
    await within(panel).findByText("No saved queries found");
    expect(within(panel).queryByText(HOST_LIST_READING_SENTENCE)).toBeNull();
  });

  test("lists an answer whose dates are ISO text, as a host answers from JSON", async () => {
    const entry = { ...savedQuery("h1", "From JSON"), createdAt: "2026-01-15T10:00:00Z", updatedAt: "2026-01-16" };
    await renderWorkspace({ onLoadSavedQueries: untypedRead(async () => [entry]) });
    const panel = await openSaved();

    await within(panel).findByText("From JSON");
    expect(within(panel).getByText("Jan 16, 2026")).toBeDefined();
  });

  test("lists an answer that is a promise but not the native one's instance", async () => {
    await renderWorkspace({
      onLoadSavedQueries: () => new QueryPromise(async () => [savedQuery("h1", "From a query builder")]),
    });
    const panel = await openSaved();

    await within(panel).findByText("From a query builder");
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  test.each([
    ["null tags and description", { tags: null, description: null }],
    ["text tags and a text description", { tags: ["daily"], description: "Counts the day." }],
  ])("lists an answer whose entry has %s", async (_form, fields) => {
    const entry = { ...savedQuery("h1", "Optional fields"), ...fields };
    await renderWorkspace({ onLoadSavedQueries: untypedRead(async () => [entry]) });
    const panel = await openSaved();

    await within(panel).findByText("Optional fields");
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  const malformed = (fields: Record<string, unknown>) => [{ ...savedQuery("h1", "Malformed"), ...fields }];
  test.each([
    [
      "throws instead of rejecting",
      () =>
        untypedRead(() => {
          throw new Error("Thrown, not rejected.");
        }),
      "Thrown, not rejected.",
    ],
    [
      "throws a value that is not an Error",
      () =>
        untypedRead(() => {
          throw "thrown";
        }),
      HOST_LIST_FAILED_SENTENCE,
    ],
    [
      "answers without a promise",
      () => untypedRead(() => []),
      `${HOST_LIST_MALFORMED_SENTENCE} its answer is not a promise.`,
    ],
    [
      "answers no list",
      () => untypedRead(async () => ({ queries: [] })),
      `${HOST_LIST_MALFORMED_SENTENCE} its answer is not a list.`,
    ],
    [
      "answers an entry that is no object",
      () => untypedRead(async () => [null]),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 is not an object.`,
    ],
    [
      "answers an entry that is text",
      () => untypedRead(async () => ["Malformed"]),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 is not an object.`,
    ],
    [
      "answers a malformed entry after a sound one",
      () => untypedRead(async () => [savedQuery("h0", "Fine"), ...malformed({ name: undefined })]),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 2 has no text name.`,
    ],
    [
      "answers an entry with no id",
      () => untypedRead(async () => malformed({ id: 7 })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has no text id.`,
    ],
    [
      "answers an entry with no name",
      () => untypedRead(async () => malformed({ name: undefined })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has no text name.`,
    ],
    [
      "answers an entry with no query",
      () => untypedRead(async () => malformed({ query: null })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has no text query.`,
    ],
    [
      "answers an entry with no creation date",
      () => untypedRead(async () => malformed({ createdAt: undefined })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has no createdAt that is a Date or date text.`,
    ],
    [
      "answers an entry whose date does not parse",
      () => untypedRead(async () => malformed({ updatedAt: "yesterday" })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has no updatedAt that is a Date or date text.`,
    ],
    [
      "answers an entry whose date is a number",
      () => untypedRead(async () => malformed({ updatedAt: 0 })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has no updatedAt that is a Date or date text.`,
    ],
    [
      "answers an entry whose tags are text",
      () => untypedRead(async () => malformed({ tags: "daily" })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has tags that are not a list of text.`,
    ],
    [
      "answers an entry whose tags are a number",
      () => untypedRead(async () => malformed({ tags: 3 })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has tags that are not a list of text.`,
    ],
    [
      "answers an entry whose tags hold an object",
      () => untypedRead(async () => malformed({ tags: ["daily", { name: "weekly" }] })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has tags that are not a list of text.`,
    ],
    [
      "answers an entry whose description is an object",
      () => untypedRead(async () => malformed({ description: { text: "Counts" } })),
      `${HOST_LIST_MALFORMED_SENTENCE} entry 1 has a description that is not text.`,
    ],
  ])("draws a host read that %s as a failed read in the tab", async (_form, read, sentence) => {
    await renderWorkspace({ onLoadSavedQueries: read() });
    const panel = await openSaved();

    expect((await within(panel).findByRole("alert")).textContent).toBe(sentence);
    expect(within(panel).queryByText("Malformed")).toBeNull();
    expect(screen.queryByTestId("render-error")).toBeNull();
  });
});

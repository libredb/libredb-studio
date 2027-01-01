import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { SavedQuery } from "@/lib/types";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id-sentences";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, withNotInUse } from "../helpers/engine-not-in-use";
import { mockToastDefault, mockToastError, mockToastSuccess } from "../helpers/mock-sonner";
import { PLANTED_REFUSAL_CODE, plantedClientCatalog } from "../helpers/planted-client-catalog";

const mockSavedQueries: SavedQuery[] = [
  {
    id: "q1",
    name: "Active Users",
    description: "Get active users",
    query: "SELECT * FROM users WHERE active = true",
    connectionType: "postgres",
    tags: ["report"],
    createdAt: new Date("2026-01-15T10:00:00Z"),
    updatedAt: new Date("2026-01-15T10:00:00Z"),
  },
];

const mockGetSavedQueries = mock(() => [...mockSavedQueries]);
const mockDeleteSavedQuery = mock(() => {});
const mockImportSavedQueries = mock((_queries: SavedQuery[]) => ({ imported: 1, collisions: [] as string[] }));
const mockDownloadText = mock((_text: string, _type: string, _name: string) => {});
mock.module("@/lib/export/download", () => ({ downloadText: mockDownloadText }));

mock.module("@/lib/storage", () => ({
  storage: {
    getSavedQueries: mockGetSavedQueries,
    deleteSavedQuery: mockDeleteSavedQuery,
    importSavedQueries: mockImportSavedQueries,
  },
}));

mock.module("date-fns", () => ({
  format: (d: unknown) => {
    if (d instanceof Date) return d.toISOString().split("T")[0];
    return String(d).split("T")[0];
  },
}));

import { SavedQueries } from "@/components/SavedQueries";

describe("SavedQueries", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockImportSavedQueries.mockClear();
    mockImportSavedQueries.mockImplementation(() => ({ imported: 1, collisions: [] }));
    mockDownloadText.mockClear();
    mockToastDefault.mockClear();
    mockToastError.mockClear();
    mockToastSuccess.mockClear();
    mockGetSavedQueries.mockClear();
    mockDeleteSavedQuery.mockClear();
    mockGetSavedQueries.mockImplementation(() => [...mockSavedQueries]);
  });

  function importFile(input: HTMLElement, text: string) {
    const file = new File([text], "saved_queries.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: async () => text });
    fireEvent.change(input, { target: { files: [file] } });
  }

  test("exports the complete library as JSON even while search and connection filters hide it", () => {
    const library = [...mockSavedQueries, { ...mockSavedQueries[0], id: "mysql", connectionType: "mysql" as const }];
    mockGetSavedQueries.mockReturnValue(library);
    const onSelectQuery = mock(() => {});
    const view = render(<SavedQueries onSelectQuery={onSelectQuery} connectionType="postgres" />);
    fireEvent.change(view.getByPlaceholderText("Search saved queries..."), { target: { value: "missing" } });
    fireEvent.click(view.getByRole("button", { name: "Export all saved queries as JSON" }));
    expect(mockDownloadText).toHaveBeenCalledWith(
      JSON.stringify(library, null, 2),
      "application/json",
      expect.stringMatching(/^saved_queries_\d+\.json$/),
    );
    expect(onSelectQuery).not.toHaveBeenCalled();
  });

  test("imports valid saved queries, reloads the library and retains search without executing", async () => {
    const imported = { ...mockSavedQueries[0], id: "new", name: "Imported Query", query: "SELECT '你好';" };
    const onSelectQuery = mock(() => {});
    const view = render(<SavedQueries onSelectQuery={onSelectQuery} />);
    const search = view.getByPlaceholderText("Search saved queries...") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "Imported" } });
    mockGetSavedQueries.mockReturnValue([...mockSavedQueries, imported]);
    const input = view.getByLabelText("Import saved queries JSON") as HTMLInputElement;
    const setInputValue = mock((_value: string) => {});
    Object.defineProperty(input, "value", { configurable: true, set: setInputValue });
    importFile(input, JSON.stringify([imported]));
    await waitFor(() => expect(mockImportSavedQueries).toHaveBeenCalledWith([imported]));
    expect(view.getByRole("button", { name: "Imported Query" }) !== null).toBe(true);
    expect(mockToastSuccess).toHaveBeenCalledWith("Saved queries import finished", { description: "Added 1." });
    expect(search.value).toBe("Imported");
    expect(setInputValue).toHaveBeenCalledWith("");
    expect(onSelectQuery).not.toHaveBeenCalled();
  });

  test("reports colliding IDs instead of announcing an unconditional success", async () => {
    mockImportSavedQueries.mockReturnValue({ imported: 1, collisions: ["q1", "duplicate"] });
    const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
    importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify(mockSavedQueries));
    await waitFor(() =>
      expect(mockToastDefault).toHaveBeenCalledWith("Import finished with ID conflicts", {
        description: "Added 1; skipped duplicate IDs: q1, duplicate.",
      }),
    );
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });

  test.each(["{", JSON.stringify({ queries: [] }), JSON.stringify([{ ...mockSavedQueries[0], updatedAt: "invalid" }])])(
    "rejects an invalid import without writing any queries",
    async (text) => {
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
      importFile(view.getByLabelText("Import saved queries JSON"), text);
      await waitFor(() => expect(mockToastError).toHaveBeenCalled());
      expect(mockImportSavedQueries).not.toHaveBeenCalled();
      expect((view.getByRole("button", { name: "Import JSON" }) as HTMLButtonElement).disabled).toBe(false);
    },
  );

  describe("importing a backup that holds an entry whose type names no provider (FND-1)", () => {
    const known = { ...mockSavedQueries[0], id: "known", name: "Known report" };
    const acme = { ...mockSavedQueries[0], id: "acme", name: "Acme report", connectionType: "acmefoo" };
    const acmeLine = `Acme report: ${unknownTypeSentence("acmefoo")}`;

    // The outcome is drawn in the Saved panel itself, so it is seen in the npm StudioWorkspace too, which mounts no
    // toaster.
    test("imports the rest of a backup and names each entry whose type names no provider, in the panel", async () => {
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
      importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([known, acme]));
      await waitFor(() => expect(mockImportSavedQueries).toHaveBeenCalledWith([known]));
      expect(view.getByRole("status").textContent).toContain(`Added 1. Not imported: ${acmeLine}`);
      expect(mockToastDefault).not.toHaveBeenCalled();
      expect(mockToastSuccess).not.toHaveBeenCalled();
      expect(mockToastError).not.toHaveBeenCalled();

      fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
      expect(view.queryByRole("status")).toBeNull();
    });

    test("names the refused entries beside the duplicate IDs", async () => {
      mockImportSavedQueries.mockReturnValue({ imported: 1, collisions: ["q1"] });
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
      importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([known, acme]));
      await waitFor(() =>
        expect(view.getByRole("status").textContent).toContain(
          `Added 1; skipped duplicate IDs: q1. Not imported: ${acmeLine}`,
        ),
      );
    });

    test("a backup whose every entry is refused imports nothing and says so", async () => {
      mockImportSavedQueries.mockReturnValue({ imported: 0, collisions: [] });
      const zeta = { ...acme, id: "zeta", name: "Zeta report", connectionType: "zeta" };
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
      importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([acme, zeta]));
      await waitFor(() => expect(mockImportSavedQueries).toHaveBeenCalledWith([]));
      expect(view.getByRole("status").textContent).toContain(
        `Added 0. Not imported: ${acmeLine} Zeta report: ${unknownTypeSentence("zeta")}`,
      );
    });

    test("an entry that has no connection type, or one that is not text, is left out by itself with its reason", async () => {
      const untyped: Record<string, unknown> = { ...acme, id: "untyped", name: "Untyped report" };
      Reflect.deleteProperty(untyped, "connectionType");
      const malformed = { ...acme, id: "malformed", name: "Malformed report", connectionType: 5 };
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
      importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([known, untyped, malformed]));
      await waitFor(() => expect(mockImportSavedQueries).toHaveBeenCalledWith([known]));
      expect(view.getByRole("status").textContent).toContain(
        `Added 1. Not imported: Untyped report: ${ABSENT_TYPE_SENTENCE} Malformed report: ${MALFORMED_TYPE_SENTENCE}`,
      );
      expect(mockToastError).not.toHaveBeenCalled();
    });

    test("the next import replaces the outcome, and one that refuses nothing leaves none in the panel", async () => {
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
      importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([known, acme]));
      await waitFor(() => expect(view.getByRole("status")).toBeTruthy());

      importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([known]));
      await waitFor(() => expect(mockToastSuccess).toHaveBeenCalled());
      expect(view.queryByRole("status")).toBeNull();
    });
  });

  describe("a saved query whose connection type names no provider (FND-1)", () => {
    const pg = mockSavedQueries[0];
    const acme = {
      ...pg,
      id: "acme",
      name: "Acme query",
      query: "FIND acme",
      connectionType: "acmefoo",
    } as unknown as SavedQuery;
    const untypedFields: Record<string, unknown> = { ...pg, id: "untyped", name: "Untyped query" };
    Reflect.deleteProperty(untypedFields, "connectionType");
    const untyped = untypedFields as unknown as SavedQuery;
    const malformed = {
      ...pg,
      id: "malformed",
      name: "Malformed query",
      connectionType: { id: "postgres" },
    } as unknown as SavedQuery;
    const library = [pg, acme, untyped, malformed];

    test("lists a saved query whose type names no provider as Unavailable, with the reason, and offers no way to load or edit it", () => {
      mockGetSavedQueries.mockReturnValue(library);
      const onSelectQuery = mock(() => {});
      const view = render(<SavedQueries onSelectQuery={onSelectQuery} />);

      for (const sentence of [unknownTypeSentence("acmefoo"), ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE]) {
        const marker = view.getByTitle(sentence);
        expect(marker.textContent).toBe(`Unavailable: ${sentence}`);
        expect(marker.querySelector(".sr-only")?.textContent).toBe(`: ${sentence}`);
      }
      expect(view.queryByText("acmefoo")).toBeNull();
      expect(view.getByText("Acme query").closest("button")).toBeNull();
      expect(view.queryByRole("button", { name: "Acme query" })).toBeNull();
      expect(view.queryByRole("button", { name: "Edit Acme query" })).toBeNull();
      expect(view.queryByRole("button", { name: "Edit Untyped query" })).toBeNull();
      expect(view.queryByRole("button", { name: "Edit Malformed query" })).toBeNull();
      expect(view.getByRole("button", { name: "Delete Acme query" })).toBeTruthy();
      expect(view.getByText("FIND acme")).toBeTruthy();

      fireEvent.click(view.getByText("Acme query"));
      expect(onSelectQuery).not.toHaveBeenCalled();
    });

    test("it can still be deleted", () => {
      mockGetSavedQueries.mockReturnValue(library);
      const originalConfirm = globalThis.confirm;
      globalThis.confirm = mock(() => true) as unknown as typeof confirm;
      try {
        const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
        fireEvent.click(view.getByRole("button", { name: "Delete Acme query" }));
        expect(mockDeleteSavedQuery).toHaveBeenCalledWith("acme");
      } finally {
        globalThis.confirm = originalConfirm;
      }
    });

    test("a saved query of a type id still loads from its name and from Edit", () => {
      mockGetSavedQueries.mockReturnValue(library);
      const onSelectQuery = mock<(query: string) => void>(() => {});
      const view = render(<SavedQueries onSelectQuery={onSelectQuery} />);
      fireEvent.click(view.getByRole("button", { name: "Active Users" }));
      fireEvent.click(view.getByRole("button", { name: "Edit Active Users" }));
      expect(onSelectQuery.mock.calls).toEqual([[pg.query], [pg.query]]);
    });

    test("Export all keeps it as stored", () => {
      mockGetSavedQueries.mockReturnValue(library);
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
      fireEvent.click(view.getByRole("button", { name: "Export all saved queries as JSON" }));
      expect(mockDownloadText).toHaveBeenCalledWith(
        JSON.stringify(library, null, 2),
        "application/json",
        expect.stringMatching(/^saved_queries_\d+\.json$/),
      );
    });

    test("a connection of another type does not list it", () => {
      mockGetSavedQueries.mockReturnValue(library);
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} connectionType="postgres" />);
      expect(view.getByText("Active Users")).toBeTruthy();
      expect(view.queryByText("Acme query")).toBeNull();
      expect(view.queryByText("Untyped query")).toBeNull();
      expect(view.queryByText("Malformed query")).toBeNull();
    });
  });

  describe("a saved query of a served package engine, or of an engine only refused packages name", () => {
    const planted = plantedClientCatalog(["acmeview"], ["acmeviewgone"]);
    const sentence = unavailableTypeSentence("acmeviewgone", [PLANTED_REFUSAL_CODE]);
    const served = {
      ...mockSavedQueries[0],
      id: "served",
      name: "Served query",
      query: "FIND served",
      connectionType: "acmeview",
    } as unknown as SavedQuery;
    const gone = {
      ...mockSavedQueries[0],
      id: "gone",
      name: "Gone query",
      query: "FIND gone",
      connectionType: "acmeviewgone",
    } as unknown as SavedQuery;

    test("a saved query of a served package engine opens, and one of an engine only refused packages name is listed with the server's sentence and no control that loads it", () => {
      mockGetSavedQueries.mockReturnValue([served, gone]);
      const onSelectQuery = mock<(query: string) => void>(() => {});
      const view = render(<SavedQueries onSelectQuery={onSelectQuery} />, { catalog: planted.client });

      fireEvent.click(view.getByRole("button", { name: "Served query" }));
      fireEvent.click(view.getByRole("button", { name: "Edit Served query" }));
      expect(onSelectQuery.mock.calls).toEqual([["FIND served"], ["FIND served"]]);

      const marker = view.getByTitle(sentence);
      expect(marker.textContent).toBe(`Unavailable: ${sentence}`);
      for (const refused of planted.refused) {
        expect(view.container.innerHTML).not.toContain(refused.name);
        expect(view.container.innerHTML).not.toContain(refused.version);
      }
      expect(view.queryByRole("button", { name: "Gone query" })).toBeNull();
      expect(view.queryByRole("button", { name: "Edit Gone query" })).toBeNull();
      expect(view.getByRole("button", { name: "Delete Gone query" })).toBeTruthy();
      fireEvent.click(view.getByText("Gone query"));
      expect(onSelectQuery).toHaveBeenCalledTimes(2);
    });

    test("an import names an entry of an engine only refused packages name with the server's sentence", async () => {
      const view = render(<SavedQueries onSelectQuery={mock(() => {})} />, { catalog: planted.client });
      importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([served, gone]));
      await waitFor(() => expect(mockImportSavedQueries).toHaveBeenCalledWith([served]));
      expect(view.getByRole("status").textContent).toContain(`Added 1. Not imported: Gone query: ${sentence}`);
      for (const refused of planted.refused) expect(view.container.innerHTML).not.toContain(refused.name);
      expect(mockToastError).not.toHaveBeenCalled();
    });
  });

  test("a saved query of an engine not in use is marked so, with no control that loads it, and an import leaves one out by name", async () => {
    const idle = {
      ...mockSavedQueries[0],
      id: "idle",
      name: "Topics",
      connectionType: IDLE.id,
    } as unknown as SavedQuery;
    mockGetSavedQueries.mockReturnValue([idle]);
    const view = render(<SavedQueries onSelectQuery={mock(() => {})} />, {
      catalog: withNotInUse(plantedClientCatalog([]).client),
    });

    expect(view.getByTitle(IDLE_SENTENCE).textContent).toBe(`Not in use: ${IDLE_SENTENCE}`);
    expect(view.queryByRole("button", { name: "Topics" })).toBeNull();
    expect(view.queryByRole("button", { name: "Edit Topics" })).toBeNull();
    expect(view.getByRole("button", { name: "Delete Topics" })).toBeTruthy();

    importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify([idle]));
    await waitFor(() =>
      expect(view.getByRole("status").textContent).toContain(`Not imported: Topics: ${IDLE_SENTENCE}`),
    );
  });

  test("opens the file picker, handles cancellation and disables export for an empty library", () => {
    mockGetSavedQueries.mockReturnValue([]);
    const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
    const input = view.getByLabelText("Import saved queries JSON") as HTMLInputElement;
    input.click = mock(() => {});
    fireEvent.click(view.getByRole("button", { name: "Import JSON" }));
    expect(input.click).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { files: [] } });
    expect(mockImportSavedQueries).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
    expect((view.getByRole("button", { name: "Export all saved queries as JSON" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("keeps the import control disabled until the file read settles and reports read failures", async () => {
    const view = render(<SavedQueries onSelectQuery={mock(() => {})} />);
    let rejectRead!: (error: Error) => void;
    const file = new File([], "queries.json");
    Object.defineProperty(file, "text", {
      value: () =>
        new Promise<string>((_resolve, reject) => {
          rejectRead = reject;
        }),
    });
    fireEvent.change(view.getByLabelText("Import saved queries JSON"), { target: { files: [file] } });
    const button = view.getByRole("button", { name: "Import JSON" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    rejectRead(new Error("Unreadable file"));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(mockImportSavedQueries).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(
      "Could not import saved queries. Check the JSON file and available browser storage.",
    );
  });

  test("reports a storage failure without success or executing a query", async () => {
    mockImportSavedQueries.mockImplementation(() => {
      throw new Error("Storage full");
    });
    const onSelectQuery = mock(() => {});
    const view = render(<SavedQueries onSelectQuery={onSelectQuery} />);
    importFile(view.getByLabelText("Import saved queries JSON"), JSON.stringify(mockSavedQueries));
    await waitFor(() => expect(mockToastError).toHaveBeenCalled());
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(onSelectQuery).not.toHaveBeenCalled();
  });

  test("renders saved query items", () => {
    const { queryByText } = render(<SavedQueries onSelectQuery={mock(() => {})} />);
    expect(queryByText("Active Users")).not.toBeNull();
    expect(queryByText("Get active users")).not.toBeNull();
  });

  // ── A11y semantics (#100) ─────────────────────────────────────────────────

  test("query card is loaded via a button named after the query", () => {
    const onSelectQuery = mock(() => {});
    const { getByRole } = render(<SavedQueries onSelectQuery={onSelectQuery} />);
    fireEvent.click(getByRole("button", { name: "Active Users" }));
    expect(onSelectQuery).toHaveBeenCalledTimes(1);
    expect(onSelectQuery).toHaveBeenCalledWith("SELECT * FROM users WHERE active = true");
  });

  test("edit button loads the query for editing", () => {
    const onSelectQuery = mock(() => {});
    const { getByRole } = render(<SavedQueries onSelectQuery={onSelectQuery} />);
    fireEvent.click(getByRole("button", { name: "Edit Active Users" }));
    expect(onSelectQuery).toHaveBeenCalledTimes(1);
    expect(onSelectQuery).toHaveBeenCalledWith("SELECT * FROM users WHERE active = true");
  });

  test("card actions are revealed on keyboard focus and non-hover devices", () => {
    const { getByRole } = render(<SavedQueries onSelectQuery={mock(() => {})} />);
    const actions = getByRole("button", { name: "Delete Active Users" }).parentElement!;
    expect(actions.className).toContain("focus-within:opacity-100");
    expect(actions.className).toContain("[@media(hover:none)]:opacity-100");
  });

  test("delete button removes query after confirm", () => {
    const originalConfirm = globalThis.confirm;
    globalThis.confirm = mock(() => true) as unknown as typeof confirm;
    try {
      const onSelectQuery = mock(() => {});
      const { getByRole, queryByText } = render(<SavedQueries onSelectQuery={onSelectQuery} />);
      expect(queryByText("Active Users")).not.toBeNull();

      // After deletion, storage returns an empty list
      mockGetSavedQueries.mockImplementation(() => []);

      fireEvent.click(getByRole("button", { name: "Delete Active Users" }));

      expect(mockDeleteSavedQuery).toHaveBeenCalledTimes(1);
      expect(mockDeleteSavedQuery).toHaveBeenCalledWith("q1");
      // stopPropagation keeps the card onClick from firing
      expect(onSelectQuery).not.toHaveBeenCalled();
      expect(queryByText("Active Users")).toBeNull();
      expect(queryByText("No saved queries found")).not.toBeNull();
    } finally {
      globalThis.confirm = originalConfirm;
    }
  });

  test("delete cancelled by confirm keeps query", () => {
    const originalConfirm = globalThis.confirm;
    globalThis.confirm = mock(() => false) as unknown as typeof confirm;
    try {
      const { getByRole, queryByText } = render(<SavedQueries onSelectQuery={mock(() => {})} />);

      fireEvent.click(getByRole("button", { name: "Delete Active Users" }));

      expect(mockDeleteSavedQuery).not.toHaveBeenCalled();
      expect(queryByText("Active Users")).not.toBeNull();
    } finally {
      globalThis.confirm = originalConfirm;
    }
  });

  test("shows empty state when no queries match", () => {
    mockGetSavedQueries.mockImplementation(() => []);
    const { queryByText } = render(<SavedQueries onSelectQuery={mock(() => {})} />);
    expect(queryByText("No saved queries found")).not.toBeNull();
  });

  // ── refreshTrigger change reloads saved queries ────────────────────

  test("refreshTrigger change reloads saved queries from storage", () => {
    const { queryByText, rerender } = render(<SavedQueries onSelectQuery={mock(() => {})} refreshTrigger={0} />);
    expect(queryByText("Active Users")).not.toBeNull();

    mockGetSavedQueries.mockClear();
    mockGetSavedQueries.mockImplementation(() => [
      ...mockSavedQueries,
      {
        id: "q2",
        name: "Churned Users",
        description: "Get churned users",
        query: "SELECT * FROM users WHERE active = false",
        connectionType: "postgres",
        tags: ["report"],
        createdAt: new Date("2026-01-16T10:00:00Z"),
        updatedAt: new Date("2026-01-16T10:00:00Z"),
      },
    ]);

    rerender(<SavedQueries onSelectQuery={mock(() => {})} refreshTrigger={1} />);

    expect(mockGetSavedQueries).toHaveBeenCalled();
    expect(queryByText("Churned Users")).not.toBeNull();
  });

  // A refresh must not behave like a `key` re-mount: the search the user is typing
  // while a save lands has to survive it.
  test("a refresh keeps the search the user typed", () => {
    const { getByPlaceholderText, rerender } = render(
      <SavedQueries onSelectQuery={mock(() => {})} refreshTrigger={0} />,
    );
    const input = getByPlaceholderText("Search saved queries...") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Active" } });
    expect(input.value).toBe("Active");

    rerender(<SavedQueries onSelectQuery={mock(() => {})} refreshTrigger={1} />);

    expect((getByPlaceholderText("Search saved queries...") as HTMLInputElement).value).toBe("Active");
  });
});

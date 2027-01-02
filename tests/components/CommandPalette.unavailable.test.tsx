import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { mock } from "bun:test";

// cmdk is replaced by plain elements, as tests/components/CommandPalette.test.tsx replaces it. `@/lib/db-ui-config` is
// NOT mocked here (FND-1): the palette's icon lookup has to meet a type no provider has for real.
mock.module("cmdk", () => {
  // oxlint-disable-next-line typescript/no-require-imports
  const React = require("react");
  const Command = React.forwardRef(({ children, ...props }: Record<string, unknown>, ref: React.Ref<HTMLElement>) =>
    React.createElement("div", { ...props, ref, "data-testid": "command" }, children),
  );
  Command.displayName = "Command";

  const CommandInput = React.forwardRef((props: Record<string, unknown>, ref: React.Ref<HTMLElement>) =>
    React.createElement("input", { ...props, ref, "data-testid": "command-input" }),
  );
  CommandInput.displayName = "CommandInput";
  Command.Input = CommandInput;

  const CommandList = ({ children, ...props }: Record<string, unknown>) =>
    React.createElement("div", { ...props, "data-testid": "command-list" }, children);
  CommandList.displayName = "CommandList";
  Command.List = CommandList;

  const CommandEmpty = ({ children }: Record<string, unknown>) =>
    React.createElement("div", { "data-testid": "command-empty" }, children);
  CommandEmpty.displayName = "CommandEmpty";
  Command.Empty = CommandEmpty;

  const CommandGroup = ({ children, heading, ...props }: Record<string, unknown>) =>
    React.createElement(
      "div",
      { ...props, "data-testid": `command-group-${heading}` },
      React.createElement("div", null, heading),
      children,
    );
  CommandGroup.displayName = "CommandGroup";
  Command.Group = CommandGroup;

  const CommandItem = ({ children, onSelect, ...props }: Record<string, unknown>) =>
    React.createElement(
      "div",
      { ...props, onClick: onSelect, role: "option", "data-testid": "command-item" },
      children,
    );
  CommandItem.displayName = "CommandItem";
  Command.Item = CommandItem;

  const CommandSeparator = () => null;
  CommandSeparator.displayName = "CommandSeparator";
  Command.Separator = CommandSeparator;

  return { Command };
});

// Mock storage

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CommandPalette } from "@/components/CommandPalette";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id-sentences";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import { PACKAGE_ENGINE_ICON } from "@/lib/engine-presentation";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, IDLE_TITLE, withNotInUse } from "../helpers/engine-not-in-use";
import { mockToastError } from "../helpers/mock-sonner";
import { PLANTED_REFUSAL_CODE, plantedClientCatalog } from "../helpers/planted-client-catalog";

const postgres: DatabaseConnection = {
  id: "pg-1",
  name: "Orders",
  type: "postgres",
  host: "localhost",
  port: 5432,
  createdAt: new Date("2026-11-20T10:00:00.000Z"),
};
const unknown = { ...postgres, id: "u-1", name: "Acme Store", type: "acmefoo" } as unknown as DatabaseConnection;

function renderPalette(
  onSelectConnection = mock<(conn: DatabaseConnection) => void>(() => {}),
  onLoadSavedQuery = mock<(query: string) => void>(() => {}),
  listed: { connections: DatabaseConnection[]; active: DatabaseConnection; catalog?: ClientCatalog } = {
    connections: [postgres, unknown],
    active: postgres,
  },
) {
  const noop = () => {};
  const view = render(
    <CommandPalette
      connections={listed.connections}
      activeConnection={listed.active}
      schema={[]}
      onSelectConnection={onSelectConnection}
      onTableClick={noop}
      onExecuteQuery={noop}
      onLoadSavedQuery={onLoadSavedQuery}
      onLoadHistoryQuery={noop}
      onNavigateHealth={noop}
      onNavigateMonitoring={noop}
      onShowDiagram={noop}
      onFormatQuery={noop}
      onSaveQuery={noop}
      onShowShortcuts={noop}
      onLogout={noop}
    />,
    { catalog: listed.catalog },
  );
  fireEvent.keyDown(document, { key: "k", code: "KeyK", metaKey: true });
  return { ...view, onSelectConnection, onLoadSavedQuery };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("the command palette and a connection whose type names no provider (FND-1)", () => {
  test("lists it as Unavailable, with the reason, beside the active one", () => {
    const { getByTestId } = renderPalette();
    const group = within(getByTestId("command-group-Connections"));

    expect(group.getByText("Orders")).toBeTruthy();
    expect(group.getByText("Active")).toBeTruthy();
    expect(group.getByText("Acme Store")).toBeTruthy();
    expect(group.getByTitle(unknownTypeSentence("acmefoo")).textContent).toBe(
      `Unavailable: ${unknownTypeSentence("acmefoo")}`,
    );
  });

  test("selecting it hands it to onSelectConnection, which decides", async () => {
    const { getByText, onSelectConnection } = renderPalette();

    fireEvent.click(getByText("Acme Store"));

    await waitFor(() => expect(onSelectConnection).toHaveBeenCalledWith(unknown));
  });
});

describe("the command palette and a saved query whose type names no provider (FND-1)", () => {
  const savedQuery = (id: string, name: unknown, query: string, connectionType: unknown) => ({
    id,
    name,
    query,
    connectionType,
    createdAt: "2026-11-21T10:00:00.000Z",
    updatedAt: "2026-11-21T10:00:00.000Z",
  });
  const acme = savedQuery("acme", "Acme query", "FIND acme", "acmefoo");
  const pg = savedQuery("pg", "Orders report", "SELECT 1", "postgres");

  function storeSavedQueries(records: readonly Record<string, unknown>[]) {
    localStorage.setItem("libredb_saved_queries", JSON.stringify(records));
  }

  beforeEach(() => {
    mockToastError.mockClear();
  });

  test("lists a saved query whose type names no provider as Unavailable, with the reason", () => {
    storeSavedQueries([acme, pg]);
    const { getByTestId } = renderPalette();
    const group = within(getByTestId("command-group-Saved Queries"));

    expect(group.getByText("Acme query")).toBeTruthy();
    expect(group.getByTitle(unknownTypeSentence("acmefoo")).textContent).toBe(
      `Unavailable: ${unknownTypeSentence("acmefoo")}`,
    );
    expect(group.queryByText("FIND acme")).toBeNull();
    expect(group.getByText("SELECT 1")).toBeTruthy();
  });

  test("a pick of it is refused by name and loads nothing", async () => {
    storeSavedQueries([acme, pg]);
    const { getByText, onLoadSavedQuery } = renderPalette();

    fireEvent.click(getByText("Acme query"));

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("Saved query unavailable", {
        description: `Acme query: ${unknownTypeSentence("acmefoo")}`,
      }),
    );
    expect(onLoadSavedQuery).not.toHaveBeenCalled();
  });

  test("a saved query with no type, a type that is not text, or no name is refused in its own words", async () => {
    const untyped = savedQuery("untyped", "Untyped query", "FIND untyped", undefined);
    const malformed = savedQuery("malformed", "Malformed query", "FIND malformed", { id: "postgres" });
    const nameless = savedQuery("nameless", "", "FIND nameless", "acmefoo");
    const unnamed = savedQuery("unnamed", undefined, "FIND unnamed", "acmefoo");
    storeSavedQueries([untyped, malformed, nameless, unnamed]);
    const { getByTestId, onLoadSavedQuery } = renderPalette();
    const savedGroup = () => within(getByTestId("command-group-Saved Queries"));

    expect(savedGroup().getByTitle(ABSENT_TYPE_SENTENCE).textContent).toBe(`Unavailable: ${ABSENT_TYPE_SENTENCE}`);
    expect(savedGroup().getByTitle(MALFORMED_TYPE_SENTENCE).textContent).toBe(
      `Unavailable: ${MALFORMED_TYPE_SENTENCE}`,
    );
    // A pick closes the palette, so it is opened again before each one.
    for (let index = 0; index < 4; index++) {
      if (index > 0) fireEvent.keyDown(document, { key: "k", code: "KeyK", metaKey: true });
      fireEvent.click(savedGroup().getAllByRole("option")[index]);
      // oxlint-disable-next-line no-await-in-loop -- a pick closes the palette, so each one lands before the next reopens it.
      await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(index + 1));
    }

    const descriptions = [
      `Untyped query: ${ABSENT_TYPE_SENTENCE}`,
      `Malformed query: ${MALFORMED_TYPE_SENTENCE}`,
      `This saved query: ${unknownTypeSentence("acmefoo")}`,
      `This saved query: ${unknownTypeSentence("acmefoo")}`,
    ];
    descriptions.forEach((description, index) =>
      expect(mockToastError).toHaveBeenNthCalledWith(index + 1, "Saved query unavailable", { description }),
    );
    expect(onLoadSavedQuery).not.toHaveBeenCalled();
  });

  test("a saved query of a type id still loads", async () => {
    storeSavedQueries([acme, pg]);
    const { getByText, onLoadSavedQuery } = renderPalette();

    fireEvent.click(getByText("Orders report"));

    await waitFor(() => expect(onLoadSavedQuery).toHaveBeenCalledWith("SELECT 1"));
    expect(mockToastError).not.toHaveBeenCalled();
  });
});

describe("the command palette and a served package engine", () => {
  const planted = plantedClientCatalog(["acmeview"], ["acmeviewgone"]);
  const acmeview = {
    ...postgres,
    id: "acme-1",
    name: `Acme ${randomUUID()}`,
    type: "acmeview",
  } as unknown as DatabaseConnection;

  beforeEach(() => {
    mockToastError.mockClear();
  });

  test("a planted package engine's active connection renders the palette: its neutral icon, Active, no Unavailable, and a pick selects it", async () => {
    const { getByTestId, onSelectConnection } = renderPalette(undefined, undefined, {
      connections: [postgres, acmeview],
      active: acmeview,
      catalog: planted.client,
    });
    const group = within(getByTestId("command-group-Connections"));
    const item = group.getByText(acmeview.name).closest('[role="option"]') as HTMLElement;

    expect(within(item).getByText("Active")).toBeTruthy();
    expect(within(item).queryByText("Unavailable")).toBeNull();
    expect(item.querySelector("svg")?.outerHTML).toBe(
      renderToStaticMarkup(createElement(PACKAGE_ENGINE_ICON, { className: "w-3.5 h-3.5" })),
    );

    fireEvent.click(group.getByText(acmeview.name));

    await waitFor(() => expect(onSelectConnection).toHaveBeenCalledWith(acmeview));
  });

  test("a saved query of a served package engine loads, and one of an engine only refused packages name is marked and refused with the server's sentence", async () => {
    const sentence = unavailableTypeSentence("acmeviewgone", [PLANTED_REFUSAL_CODE]);
    localStorage.setItem(
      "libredb_saved_queries",
      JSON.stringify([
        {
          id: "served",
          name: "Served query",
          query: "FIND served",
          connectionType: "acmeview",
          createdAt: "2026-11-21T10:00:00.000Z",
          updatedAt: "2026-11-21T10:00:00.000Z",
        },
        {
          id: "gone",
          name: "Gone query",
          query: "FIND gone",
          connectionType: "acmeviewgone",
          createdAt: "2026-11-21T10:00:00.000Z",
          updatedAt: "2026-11-21T10:00:00.000Z",
        },
      ]),
    );
    const { getByTestId, onLoadSavedQuery } = renderPalette(undefined, undefined, {
      connections: [acmeview],
      active: acmeview,
      catalog: planted.client,
    });
    const savedGroup = () => within(getByTestId("command-group-Saved Queries"));

    expect(savedGroup().getByText("FIND served")).toBeTruthy();
    expect(savedGroup().getByTitle(sentence).textContent).toBe(`Unavailable: ${sentence}`);
    for (const refused of planted.refused) expect(document.body.innerHTML).not.toContain(refused.name);

    fireEvent.click(savedGroup().getByText("Served query"));
    await waitFor(() => expect(onLoadSavedQuery).toHaveBeenCalledWith("FIND served"));

    fireEvent.keyDown(document, { key: "k", code: "KeyK", metaKey: true });
    fireEvent.click(savedGroup().getByText("Gone query"));
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("Saved query unavailable", {
        description: `Gone query: ${sentence}`,
      }),
    );
    expect(onLoadSavedQuery).toHaveBeenCalledTimes(1);
  });
});

test("the command palette marks a connection and a saved query of an engine not in use, and refuses the query by name", async () => {
  mockToastError.mockClear();
  localStorage.setItem(
    "libredb_saved_queries",
    JSON.stringify([
      {
        id: "idle",
        name: "Topics",
        query: "FIND topics",
        connectionType: IDLE.id,
        createdAt: "2026-11-21T10:00:00.000Z",
        updatedAt: "2026-11-21T10:00:00.000Z",
      },
    ]),
  );
  const active = { ...postgres, type: "acmeview" } as unknown as DatabaseConnection;
  const idle = { ...postgres, id: "i-1", name: "Events", type: IDLE.id } as unknown as DatabaseConnection;
  const { getByTestId, getByText, onLoadSavedQuery } = renderPalette(undefined, undefined, {
    connections: [active, idle],
    active,
    catalog: withNotInUse(plantedClientCatalog(["acmeview"]).client),
  });

  for (const heading of ["Connections", "Saved Queries"]) {
    const group = within(getByTestId(`command-group-${heading}`));
    expect(group.getByTitle(IDLE_SENTENCE).textContent).toBe(`Not in use: ${IDLE_SENTENCE}`);
  }
  fireEvent.click(getByText("Topics"));
  await waitFor(() =>
    expect(mockToastError).toHaveBeenCalledWith(IDLE_TITLE, { description: `Topics: ${IDLE_SENTENCE}` }),
  );
  expect(onLoadSavedQuery).not.toHaveBeenCalled();
});

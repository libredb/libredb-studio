/**
 * The embedded workspace asks its host for the requests of an engine whose provider package writes its own
 * (src/workspace/StudioWorkspace.tsx, `writeServerRequest` and `writeServerRowAction`): a tree click runs, Generate
 * Query writes, and a row action the host's capabilities declare runs, the text the host's `writeObjectRequest`
 * answered; a host that declares none is offered no Generate Query and told why, and a tree click or a row action is
 * refused in the same line; a refused request is drawn in the shell's own line, since the embedded shell mounts no
 * toaster; an answer that arrives while an object apply is in flight opens nothing. The last cases are the library
 * channel end to end: the host's method is the one line that calls the providers entry's `writeObjectRequest` over the
 * planted package's server catalog.
 *
 * The engine is planted (tests/helpers/planted-editor-engine.ts), no engine id of Studio's; every text is generated at
 * run time. No timer is awaited before a promise a later timer settles: each host answer is a promise the case settles.
 */
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { DialectRowActionScope } from "@libredb/provider-sdk/calls";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupFramerMotionMock } from "../../helpers/mock-monaco";

setupFramerMotionMock();

/*
 * The editor double surfaces nothing but a textarea and the diff editor the apply preview mounts, as
 * embedded-source.test.tsx's does: the Source pane is mounted for the case that holds an apply in flight, and a double
 * that lacks `DiffEditor` fails the whole file at load.
 */
mock.module("@monaco-editor/react", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require("react");
  return {
    default: function MockEditor(props: { value?: string }) {
      return React.createElement("textarea", {
        "data-testid": "source-editor",
        value: props.value ?? "",
        onChange: () => {},
      });
    },
    loader: { init: () => Promise.resolve(), config: () => {}, __getMonacoInstance: () => null },
    DiffEditor: function MockDiffEditor() {
      return React.createElement("div", { "data-testid": "mock-monaco-diff-editor" });
    },
  };
});

// The query editor and the panel library are replaced for the reasons embedded-object-tree.test.tsx gives; the
// editor double shows the active tab's text, so a case reads what Generate Query wrote.
mock.module("@/components/QueryEditor", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require("react");
  return {
    QueryEditor: (props: { value?: string }) =>
      React.createElement("div", { "data-testid": "query-editor" }, props.value ?? ""),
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

import type {
  DatabaseConnection,
  DetailedObject,
  ObjectEditBuild,
  ObjectEditOutcome,
  ObjectEditPlan,
  ObjectRequestInput,
  ObjectSourceDocument,
  ProviderCapabilities,
} from "@/exports/types";
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/exports/workspace";
import { SERVER_REQUEST_UNAVAILABLE_SENTENCE } from "@/hooks/use-tab-manager";
import {
  PACKAGE_REQUEST_DECLINED_SENTENCE,
  UNDECLARED_ROW_ACTION_SENTENCE,
} from "@/lib/provider-host/dialect-requests";
import { withCatalog } from "../../helpers/package-catalog";
import { publishedLibraryPackageEngines } from "../../helpers/planted-client-catalog";
import {
  PLANTED_EDITOR_ENGINE_ID,
  PLANTED_ROW_ACTION_MODEL,
  plantedEditorEngine,
} from "../../helpers/planted-editor-engine";

/**
 * The functions the planted package's dialect row names, delegating to what a case sets, so the one planted engine the
 * library's catalog carries for the whole file writes what each case asks.
 */
const requestFunctions: {
  table: (path: readonly string[]) => unknown;
  select: (path: readonly string[]) => unknown;
  rowAction: (path: readonly string[], actionId: string, scope: DialectRowActionScope) => unknown;
  insert: () => unknown;
} = {
  table: () => null,
  select: () => null,
  rowAction: () => null,
  insert: () => null,
};
// The engine's statement language is granted and decides alone (`grantedLanguage`), so the shell's confirmation gate
// runs a tree click's text rather than asking about it, as it asks about every statement of an ungranted language. Its
// object model declares the row actions `inspect` and `trace` on the kind `widgets`, which its package writes.
const planted = plantedEditorEngine({
  grantedLanguage: true,
  model: PLANTED_ROW_ACTION_MODEL,
  requests: {
    table: (path: readonly string[]) => requestFunctions.table(path),
    select: (path: readonly string[]) => requestFunctions.select(path),
    rowAction: (path: readonly string[], actionId: string, scope: DialectRowActionScope) =>
      requestFunctions.rowAction(path, actionId, scope),
    insert: () => requestFunctions.insert(),
  },
});

// The connection's engine is a planted package engine whose dialect row names request functions, carried in
// `LIBRARY_CATALOG` as the library's build carries a bundled package's engines, beside the engines of the packages the
// distribution lists (PostgreSQL's, whose requests are written in the browser); StudioWorkspace is imported after the
// mock and dynamically, for the reason embedded-object-tree.test.tsx gives.
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze([...publishedLibraryPackageEngines(), planted.engine]),
}));
const { StudioWorkspace } = await import("@/exports/workspace");
const { writeObjectRequest } = await import("@/exports/providers");

/** A request of the planted engine's json query language, naming `collection` and carrying `marker`. */
function readRequest(collection: string, marker: string): string {
  return JSON.stringify({ database: "app", collection, operation: "find", filter: { marker } });
}

/** A tree click's or Generate Query's input, as a host is handed it. */
type ColumnRequestInput = Extract<ObjectRequestInput, { form: "table" | "select" | "count" }>;

/** A relation kind and a routine kind with source, declared by the host as its connection's capabilities. */
const capabilities = {
  queryLanguage: "json",
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "function", role: "routine", label: "Function", labelPlural: "Functions", hasSource: true },
  ],
} as unknown as ProviderCapabilities;

/**
 * The capabilities above with the planted model's kind `widgets` and its two row actions, `inspect` from the row menu
 * and `trace`, which a row's activation runs, as a host declares them for a connection of the planted engine.
 */
const rowActionCapabilities = {
  ...capabilities,
  objectKinds: [
    ...(capabilities.objectKinds ?? []),
    { id: "widgets", role: "config", label: "Widget", labelPlural: "Widgets" },
  ],
  rowActions: [
    { id: "inspect", label: "Inspect", kinds: ["widgets"] },
    { id: "trace", label: "Trace", kinds: ["widgets"], activates: true },
  ],
} as unknown as ProviderCapabilities;

const TABLE = { path: ["app", "orders"], name: "orders", kind: "table" };
const ROUTINE = { path: ["app", "order_total"], name: "order_total", kind: "function" };
const WIDGET = { path: ["app", "gear"], name: "gear", kind: "widgets" };

/**
 * One host connection, of the planted engine unless a case names another type; a type other than the planted engine's
 * is declared with the SQL query language, since the planted json language would write its requests as json. A case
 * that runs row actions declares `rowActionCapabilities`.
 */
function hostConnection(
  id = "host-conn-1",
  type: string = PLANTED_EDITOR_ENGINE_ID,
  stated: ProviderCapabilities = capabilities,
): WorkspaceConnection {
  const declared =
    type === PLANTED_EDITOR_ENGINE_ID ? stated : ({ ...stated, queryLanguage: "sql" } as ProviderCapabilities);
  return { id, name: `Adopter ${id}`, type: type as never, capabilities: declared };
}

/** The tree half of a host: one container, one table and one routine, and no request writer. */
function treeReader(): WorkspaceObjectReader {
  return {
    listContainers: async () => [{ path: ["app"], level: 0, name: "app", isSessionDefault: true }],
    countObjects: async () => ({ table: { count: 1 }, function: { count: 1 } }),
    listObjects: async (_id, _container, kind) => (kind === "table" ? [TABLE] : [ROUTINE]),
  };
}

/** `reader` with one widget beside its table and routine, for a host that declares `rowActionCapabilities`. */
function withWidget(reader: WorkspaceObjectReader): WorkspaceObjectReader {
  return {
    ...reader,
    countObjects: async () => ({ table: { count: 1 }, function: { count: 1 }, widgets: { count: 1 } }),
    listObjects: async (_id, _container, kind) =>
      kind === "table" ? [TABLE] : kind === "widgets" ? [WIDGET] : [ROUTINE],
  };
}

/**
 * A host whose request writer is `write`, recording each request it was asked: a row action's input as its four
 * members, and any other as its form, path and columns.
 */
function writingReader(write: (input: ObjectRequestInput) => Promise<string>) {
  const asked: [string, ObjectRequestInput][] = [];
  const reader: WorkspaceObjectReader = {
    ...treeReader(),
    writeObjectRequest: (connectionId, input) => {
      asked.push([
        connectionId,
        input.form === "rowAction"
          ? { form: input.form, path: [...input.path], action: input.action, kind: input.kind }
          : input.form === "insert"
            ? { ...input, path: [...input.path], columns: [...input.columns], unique: [...input.unique] }
            : { form: input.form, path: [...input.path], columns: [...input.columns] },
      ]);
      return write(input);
    },
  };
  return { reader, asked };
}

/** A promise a case settles itself, and its two settlers. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const realFetch = globalThis.fetch;
let requested: string[] = [];

beforeEach(() => {
  localStorage.clear();
  requested = [];
  globalThis.fetch = mock(async (url: string | URL) => {
    requested.push(new URL(String(url), "http://localhost:3000").pathname);
    return Response.json({ error: "no route here" }, { status: 404 });
  }) as never;
});

// The embedded shell reads and writes through its host: a request to a route would be a defect.
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  expect(requested).toEqual([]);
});

type Ran = [string, string, unknown][];

function workspace(
  reader: WorkspaceObjectReader,
  ran: Ran,
  connections = [hostConnection()],
  schema: readonly DetailedObject[] = [],
) {
  return (
    <StudioWorkspace
      connections={connections}
      onQueryExecute={async (connectionId: string, query: string, options?: unknown) => {
        ran.push([connectionId, query, options]);
        return { rows: [], fields: [], rowCount: 0, executionTime: 1 };
      }}
      onSchemaFetch={async () => schema}
      onObjectsFetch={reader}
    />
  );
}

function row(name: RegExp): HTMLElement {
  return screen.getByRole("treeitem", { name });
}

/** Opens the Tables folder of the session default container. */
async function openTables(): Promise<void> {
  await waitFor(() => expect(screen.getByText("Tables")).toBeTruthy());
  await userEvent.click(screen.getByText("Tables"));
  await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
}

function tabNames(): string[] {
  return [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent ?? "");
}

function generateQueryItem(): HTMLElement {
  fireEvent.contextMenu(row(/orders/));
  return within(screen.getByRole("menu")).getByRole("menuitem", { name: "Generate Query" });
}

function requestRefusal(): string | null {
  return screen.queryByTestId("workspace-request-refusal")?.textContent ?? null;
}

/** Opens the Widgets folder of the session default container. */
async function openWidgets(): Promise<void> {
  await waitFor(() => expect(screen.getByText("Widgets")).toBeTruthy());
  await userEvent.click(screen.getByText("Widgets"));
  await waitFor(() => expect(screen.getByText("gear")).toBeTruthy());
}

/** The widget row's menu item `name`. */
function rowActionItem(name: string): HTMLElement {
  fireEvent.contextMenu(row(/gear/));
  return within(screen.getByRole("menu")).getByRole("menuitem", { name });
}

describe("the embedded workspace asks its host for a package engine's requests", () => {
  test("Generate Test Data on such an engine asks the host for the whole request with the rows and the unique columns, and shows it as written", async () => {
    const text = `insert ${randomUUID()}`;
    const { reader, asked } = writingReader(async () => text);
    const ran: Ran = [];
    const ordersSchema: DetailedObject = {
      name: "orders",
      kind: "table",
      path: ["app", "orders"],
      indexes: [],
      columns: [{ name: "ref", type: "string", nullable: false, isPrimary: true }],
    };
    // The host declares the engine's test data offer and a table kind that accepts row writes, which the row menu asks.
    const offering = {
      ...capabilities,
      supportsTestDataGeneration: true,
      objectKinds: [
        { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
        { id: "function", role: "routine", label: "Function", labelPlural: "Functions", hasSource: true },
      ],
    } as unknown as ProviderCapabilities;
    render(workspace(reader, ran, [hostConnection("host-conn-1", PLANTED_EDITOR_ENGINE_ID, offering)], [ordersSchema]));
    await openTables();

    fireEvent.contextMenu(row(/orders/));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Generate Test Data" }));

    await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
    expect(asked).toEqual([
      [
        "host-conn-1",
        {
          form: "insert",
          path: ["app", "orders"],
          columns: [{ name: "ref", type: "string" }],
          rows: 10,
          unique: ["ref"],
        },
      ],
    ]);
    expect(ran).toEqual([]);
  });

  test("a tree click on an engine whose package writes its requests opens and runs the text the host answered", async () => {
    const text = readRequest("orders", randomUUID());
    const { reader, asked } = writingReader(async () => text);
    const ran: Ran = [];
    render(workspace(reader, ran));
    await openTables();

    fireEvent.click(screen.getByText("orders"));

    await waitFor(() => expect(ran).toHaveLength(1), { timeout: 3000 });
    expect(asked).toEqual([["host-conn-1", { form: "table", path: ["app", "orders"], columns: [] }]]);
    expect(ran[0]).toEqual(["host-conn-1", text, { limit: 50 }]);
    expect(tabNames()).toContain("orders");
  });

  test("Generate Query on such an engine writes the text the host answered and runs nothing", async () => {
    const text = `read ${randomUUID()}`;
    const { reader, asked } = writingReader(async () => text);
    const ran: Ran = [];
    render(workspace(reader, ran));
    await openTables();

    const item = generateQueryItem();
    expect(item.getAttribute("aria-disabled")).toBeNull();
    await userEvent.click(item);

    await waitFor(() => expect(tabNames()).toContain("Query: orders"));
    expect(screen.getByTestId("query-editor").textContent).toBe(text);
    expect(asked).toEqual([["host-conn-1", { form: "select", path: ["app", "orders"], columns: [] }]]);
    expect(ran).toEqual([]);
  });

  test("the workspace hands its host the columns the tree holds", async () => {
    const marker = randomUUID();
    const inputs: ColumnRequestInput[] = [];
    const { reader } = writingReader(async (input) => {
      if (input.form === "rowAction" || input.form === "insert")
        throw new Error("the host was asked no column request");
      inputs.push(input);
      return `read ${marker}`;
    });
    // The host's schema holds the table's columns, each with more members than a request reads.
    const orders: DetailedObject = {
      name: "orders",
      kind: "table",
      path: ["app", "orders"],
      columns: [
        { name: `v${marker}`, type: "Vector(3)", nullable: true, isPrimary: false, provenance: "sampled" },
        { name: "id", type: "text", nullable: false, isPrimary: true },
      ],
      indexes: [],
    };
    const ran: Ran = [];
    render(workspace(reader, ran, [hostConnection()], [orders]));
    await openTables();

    await userEvent.click(generateQueryItem());
    await waitFor(() => expect(tabNames()).toContain("Query: orders"));
    expect(inputs).toEqual([
      {
        form: "select",
        path: ["app", "orders"],
        columns: [
          { name: `v${marker}`, type: "Vector(3)" },
          { name: "id", type: "text" },
        ],
      },
    ]);
    const [input] = inputs;
    expect(input?.columns.map((column) => Object.keys(column))).toEqual([
      ["name", "type"],
      ["name", "type"],
    ]);
    expect([input, input?.columns, ...(input?.columns ?? [])].every((value) => Object.isFrozen(value))).toBe(true);
    expect(ran).toEqual([]);
  });

  test("the embedded shell forwards a tree object's readable pieces to the host's writer", async () => {
    const marker = randomUUID();
    const inputs: ColumnRequestInput[] = [];
    const { reader } = writingReader(async (input) => {
      if (input.form === "rowAction" || input.form === "insert")
        throw new Error("the host was asked no column request");
      inputs.push(input);
      return `read ${marker}`;
    });
    // The host's schema lists the table's readable pieces.
    const readRanges = [{ prefix: `${marker}/a/` }, { start: `${marker}/b`, end: `${marker}/c` }];
    const orders: DetailedObject = {
      name: "orders",
      kind: "table",
      path: ["app", "orders"],
      columns: [],
      indexes: [],
      readRanges,
    };
    const ran: Ran = [];
    render(workspace(reader, ran, [hostConnection()], [orders]));
    await openTables();

    await userEvent.click(generateQueryItem());
    await waitFor(() => expect(tabNames()).toContain("Query: orders"));
    expect(inputs).toEqual([{ form: "select", path: ["app", "orders"], columns: [], readRanges }]);
    const [input] = inputs;
    expect([input?.readRanges, ...(input?.readRanges ?? [])].every((value) => Object.isFrozen(value))).toBe(true);
    expect(Object.hasOwn(input ?? {}, "readOnly")).toBe(false);
  });

  test("a host that declares no request writer is offered no Generate Query, and a tree click says why", async () => {
    const ran: Ran = [];
    render(workspace(treeReader(), ran));
    await openTables();

    const item = generateQueryItem();
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("title")).toBe(SERVER_REQUEST_UNAVAILABLE_SENTENCE);
    fireEvent.keyDown(item, { key: "Escape" });

    fireEvent.click(screen.getByText("orders"));
    await waitFor(() => expect(requestRefusal()).toContain(SERVER_REQUEST_UNAVAILABLE_SENTENCE));
    expect(tabNames()).toEqual(["Query 1"]);
    expect(ran).toEqual([]);

    await userEvent.click(
      within(screen.getByTestId("workspace-request-refusal")).getByRole("button", { name: "Dismiss" }),
    );
    expect(requestRefusal()).toBeNull();
  });

  test("an engine written in the browser never asks the host", async () => {
    const write = mock(async () => "never");
    const { reader } = writingReader(write);
    const ran: Ran = [];
    render(workspace(reader, ran, [hostConnection("host-conn-1", "postgres")]));
    await openTables();

    fireEvent.click(screen.getByText("orders"));
    await waitFor(() => expect(ran).toHaveLength(1), { timeout: 3000 });
    expect(ran[0][1]).toBe("SELECT * FROM app.orders;");

    await userEvent.click(generateQueryItem());
    await waitFor(() => expect(tabNames()).toContain("Query: orders"));
    expect(write).not.toHaveBeenCalled();
    expect(requestRefusal()).toBeNull();
  });

  test("a request the host refuses is drawn in its sentence and opens nothing", async () => {
    const sentence = `refused ${randomUUID()}`;
    const answers = [deferred<string>(), deferred<string>()];
    let call = 0;
    const { reader, asked } = writingReader(() => (answers[call++] as { promise: Promise<string> }).promise);
    const ran: Ran = [];
    render(workspace(reader, ran));
    await openTables();

    // A second click while the first is pending asks nothing more.
    fireEvent.click(screen.getByText("orders"));
    fireEvent.click(screen.getByText("orders"));
    expect(asked).toHaveLength(1);
    await act(async () => {
      answers[0]?.reject(new Error(sentence));
      await answers[0]?.promise.catch(() => undefined);
    });
    await waitFor(() => expect(requestRefusal()).toContain(sentence));
    expect(tabNames()).toEqual(["Query 1"]);

    // A rejection that is not an Error is drawn as the seam's own sentence, and the next request cleared the last one.
    fireEvent.click(screen.getByText("orders"));
    expect(requestRefusal()).toBeNull();
    await act(async () => {
      answers[1]?.reject("not an error");
      await answers[1]?.promise.catch(() => undefined);
    });
    await waitFor(() => expect(requestRefusal()).toContain("This host's request writer failed without a sentence."));
    expect(tabNames()).toEqual(["Query 1"]);
    expect(ran).toEqual([]);
  });

  test("a refusal that settles after the host's list switched the open connection draws nothing and opens nothing", async () => {
    const answer = deferred<string>();
    const { reader, asked } = writingReader(() => answer.promise);
    const ran: Ran = [];
    const { rerender } = render(workspace(reader, ran, [hostConnection("host-conn-1"), hostConnection("host-conn-2")]));
    await openTables();

    fireEvent.click(screen.getByText("orders"));
    expect(asked).toHaveLength(1);
    rerender(workspace(reader, ran, [hostConnection("host-conn-2")]));
    await act(async () => {
      answer.reject(new Error(`refused ${randomUUID()}`));
      await answer.promise.catch(() => undefined);
    });
    expect(requestRefusal()).toBeNull();
    expect(tabNames()).toEqual(["Query 1"]);
    expect(ran).toEqual([]);
  });
});

describe("the embedded workspace asks its host for a package engine's row actions", () => {
  const ROW_ACTION_CONNECTION = [hostConnection("host-conn-1", PLANTED_EDITOR_ENGINE_ID, rowActionCapabilities)];

  test("a package engine's row action from the tree menu opens and runs the text its host wrote", async () => {
    const text = readRequest("gear", randomUUID());
    const { reader, asked } = writingReader(async () => text);
    const ran: Ran = [];
    render(workspace(withWidget(reader), ran, ROW_ACTION_CONNECTION));
    await openWidgets();

    await userEvent.click(rowActionItem("Inspect"));

    await waitFor(() => expect(ran).toHaveLength(1), { timeout: 3000 });
    expect(asked).toEqual([
      ["host-conn-1", { form: "rowAction", path: ["app", "gear"], action: "inspect", kind: "widgets" }],
    ]);
    expect(ran[0]).toEqual(["host-conn-1", text, { limit: 50 }]);
    expect(tabNames()).toContain("Inspect: gear");
    expect(requestRefusal()).toBeNull();
  });

  test("a row activation asks its host for the row action its kind activates and opens the written request", async () => {
    const text = readRequest("gear", randomUUID());
    const { reader, asked } = writingReader(async () => text);
    const ran: Ran = [];
    render(workspace(withWidget(reader), ran, ROW_ACTION_CONNECTION));
    await openWidgets();

    fireEvent.click(screen.getByText("gear"));

    await waitFor(() => expect(ran).toHaveLength(1), { timeout: 3000 });
    expect(asked).toEqual([
      ["host-conn-1", { form: "rowAction", path: ["app", "gear"], action: "trace", kind: "widgets" }],
    ]);
    expect(ran[0]).toEqual(["host-conn-1", text, { limit: 50 }]);
    expect(tabNames()).toContain("Trace: gear");
  });

  test("a host that declares no request writer refuses a package engine's row action in the workspace's own line", async () => {
    const ran: Ran = [];
    render(workspace(withWidget(treeReader()), ran, ROW_ACTION_CONNECTION));
    await openWidgets();

    await userEvent.click(rowActionItem("Inspect"));
    await waitFor(() => expect(requestRefusal()).toContain(SERVER_REQUEST_UNAVAILABLE_SENTENCE));
    expect(tabNames()).toEqual(["Query 1"]);
    await userEvent.click(
      within(screen.getByTestId("workspace-request-refusal")).getByRole("button", { name: "Dismiss" }),
    );
    expect(requestRefusal()).toBeNull();

    // The row's activation runs a row action too, and is refused in the same line.
    fireEvent.click(screen.getByText("gear"));
    await waitFor(() => expect(requestRefusal()).toContain(SERVER_REQUEST_UNAVAILABLE_SENTENCE));
    expect(tabNames()).toEqual(["Query 1"]);
    expect(ran).toEqual([]);
  });

  test("a row action its host refuses is drawn in its sentence and opens nothing", async () => {
    const sentence = `refused ${randomUUID()}`;
    const answer = deferred<string>();
    const { reader, asked } = writingReader(() => answer.promise);
    const ran: Ran = [];
    render(workspace(withWidget(reader), ran, ROW_ACTION_CONNECTION));
    await openWidgets();

    await userEvent.click(rowActionItem("Inspect"));
    expect(asked).toHaveLength(1);
    await act(async () => {
      answer.reject(new Error(sentence));
      await answer.promise.catch(() => undefined);
    });
    await waitFor(() => expect(requestRefusal()).toContain(sentence));
    expect(tabNames()).toEqual(["Query 1"]);
    expect(ran).toEqual([]);
  });
});

describe("the embedded workspace while an object apply is in flight", () => {
  const DEFINITION = "walk order_total";
  const DOCUMENT = {
    path: ROUTINE.path,
    kind: "function",
    parts: [
      {
        id: "definition",
        label: "Function",
        text: DEFINITION,
        language: "json",
        form: "complete",
        origin: "stored",
        edit: { offered: true },
      },
    ],
  } as unknown as ObjectSourceDocument;
  const PLAN = {
    planVersion: 1,
    planId: "host-plan-1",
    issuedAt: "2026-12-02T00:00:00.000Z",
    connectionFingerprint: "host-fingerprint",
    type: PLANTED_EDITOR_ENGINE_ID,
    path: [...ROUTINE.path],
    kind: "function",
    partId: "definition",
    strategy: "guarded-atomic-batch",
    unit: {
      medium: "statement",
      steps: [{ text: DEFINITION, language: "json", segments: [{ from: "user", start: 0, end: DEFINITION.length }] }],
    },
    session: [],
    revision: { check: "compared", token: "t1", basis: "host", scope: "connection" },
    consequences: [],
  } as unknown as ObjectEditPlan;

  async function click(testId: string): Promise<void> {
    await act(async () => {
      (screen.getByTestId(testId) as HTMLElement).click();
      await Promise.resolve();
    });
  }

  test("a request answered while an apply is in flight opens no tab", async () => {
    const request = deferred<string>();
    const apply = deferred<ObjectEditOutcome>();
    const { reader, asked } = writingReader(() => request.promise);
    const host: WorkspaceObjectReader = {
      ...reader,
      readObjectSource: async () => DOCUMENT,
      objectEditor: {
        build: async () =>
          ({ built: true, plan: PLAN, preimage: { text: DEFINITION, language: "json" } }) as ObjectEditBuild,
        apply: () => apply.promise,
      },
    };
    const ran: Ran = [];
    render(workspace(host, ran));
    await openTables();

    // The tree click's request is pending when the apply begins.
    fireEvent.click(screen.getByText("orders"));
    expect(asked).toHaveLength(1);

    await userEvent.click(screen.getByText("Functions"));
    await waitFor(() => expect(screen.getByText("order_total")).toBeTruthy());
    fireEvent.contextMenu(row(/order_total/));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "View Source" }));
    await waitFor(() => expect(screen.getByTestId("object-source-edit")).toBeTruthy());
    await click("object-source-edit");
    await waitFor(() => expect(screen.getByTestId("object-source-preview")).toBeTruthy());
    await click("object-source-preview");
    await waitFor(() => expect(screen.getByTestId("object-source-apply-confirm")).toBeTruthy());
    await click("object-source-apply-confirm");
    await waitFor(() =>
      expect(screen.getByTestId("object-source-apply-dialog").textContent).toContain("Applying this definition"),
    );
    const before = tabNames();
    expect(before).toEqual(["Query 1", "Source: app.order_total"]);

    await act(async () => {
      request.resolve(`walk ${randomUUID()}`);
      await request.promise;
    });

    await waitFor(() => expect(screen.getByTestId("workspace-apply-refusal")).toBeTruthy());
    expect(tabNames()).toEqual(before);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(ran).toEqual([]);
  });
});

describe("the embedded workspace's row action while an object apply is in flight", () => {
  test("a row action answered while an apply is in flight opens no tab", async () => {
    const DEFINITION = "walk order_total";
    const document = {
      path: ROUTINE.path,
      kind: "function",
      parts: [
        {
          id: "definition",
          label: "Function",
          text: DEFINITION,
          language: "json",
          form: "complete",
          origin: "stored",
          edit: { offered: true },
        },
      ],
    } as unknown as ObjectSourceDocument;
    const plan = {
      planVersion: 1,
      planId: "host-plan-2",
      issuedAt: "2026-12-04T00:00:00.000Z",
      connectionFingerprint: "host-fingerprint",
      type: PLANTED_EDITOR_ENGINE_ID,
      path: [...ROUTINE.path],
      kind: "function",
      partId: "definition",
      strategy: "guarded-atomic-batch",
      unit: {
        medium: "statement",
        steps: [{ text: DEFINITION, language: "json", segments: [{ from: "user", start: 0, end: DEFINITION.length }] }],
      },
      session: [],
      revision: { check: "compared", token: "t1", basis: "host", scope: "connection" },
      consequences: [],
    } as unknown as ObjectEditPlan;
    const click = async (testId: string): Promise<void> => {
      await act(async () => {
        (screen.getByTestId(testId) as HTMLElement).click();
        await Promise.resolve();
      });
    };
    const request = deferred<string>();
    const apply = deferred<ObjectEditOutcome>();
    const { reader, asked } = writingReader(() => request.promise);
    const host: WorkspaceObjectReader = {
      ...withWidget(reader),
      readObjectSource: async () => document,
      objectEditor: {
        build: async () => ({ built: true, plan, preimage: { text: DEFINITION, language: "json" } }) as ObjectEditBuild,
        apply: () => apply.promise,
      },
    };
    const ran: Ran = [];
    render(workspace(host, ran, [hostConnection("host-conn-1", PLANTED_EDITOR_ENGINE_ID, rowActionCapabilities)]));
    await openWidgets();

    // The row action's request is pending when the apply begins.
    await userEvent.click(rowActionItem("Inspect"));
    expect(asked).toHaveLength(1);

    await userEvent.click(screen.getByText("Functions"));
    await waitFor(() => expect(screen.getByText("order_total")).toBeTruthy());
    fireEvent.contextMenu(row(/order_total/));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "View Source" }));
    await waitFor(() => expect(screen.getByTestId("object-source-edit")).toBeTruthy());
    await click("object-source-edit");
    await waitFor(() => expect(screen.getByTestId("object-source-preview")).toBeTruthy());
    await click("object-source-preview");
    await waitFor(() => expect(screen.getByTestId("object-source-apply-confirm")).toBeTruthy());
    await click("object-source-apply-confirm");
    await waitFor(() =>
      expect(screen.getByTestId("object-source-apply-dialog").textContent).toContain("Applying this definition"),
    );
    const before = tabNames();
    expect(before).toEqual(["Query 1", "Source: app.order_total"]);

    await act(async () => {
      request.resolve(readRequest("gear", randomUUID()));
      await request.promise;
    });

    await waitFor(() => expect(screen.getByTestId("workspace-apply-refusal")).toBeTruthy());
    expect(tabNames()).toEqual(before);
    expect(screen.getByTestId("object-source-apply-dialog")).toBeTruthy();
    expect(ran).toEqual([]);
  });
});

describe("the embedded workspace and the providers entry together", () => {
  test("the embedded workspace and the providers entry write a planted package's requests end to end", async () => {
    await withCatalog(planted.server, async () => {
      const marker = randomUUID();
      requestFunctions.table = (path) => readRequest(String(path.at(-1)), `table ${marker}`);
      requestFunctions.select = (path) => readRequest(String(path.at(-1)), `select ${marker}`);
      const connectionOf = (id: string): DatabaseConnection =>
        ({ id, name: id, type: PLANTED_EDITOR_ENGINE_ID, createdAt: new Date(0) }) as unknown as DatabaseConnection;
      // The host's whole part: its browser forwards the input whole to its server, whose one line is this.
      const reader: WorkspaceObjectReader = {
        ...treeReader(),
        writeObjectRequest: (id, input) => writeObjectRequest(connectionOf(id), input),
      };
      const ran: Ran = [];
      render(workspace(reader, ran));
      await openTables();

      fireEvent.click(screen.getByText("orders"));
      await waitFor(() => expect(ran).toHaveLength(1), { timeout: 3000 });
      expect(ran[0]?.[1]).toBe(readRequest("orders", `table ${marker}`));

      await userEvent.click(generateQueryItem());
      await waitFor(() => expect(tabNames()).toContain("Query: orders"));
      expect(screen.getByTestId("query-editor").textContent).toBe(readRequest("orders", `select ${marker}`));

      // A function that declines the object: the server export's sentence is drawn, and nothing opens.
      requestFunctions.select = () => null;
      const open = tabNames();
      await userEvent.click(generateQueryItem());
      await waitFor(() => expect(requestRefusal()).toContain(PACKAGE_REQUEST_DECLINED_SENTENCE));
      expect(tabNames()).toEqual(open);
      expect(ran).toHaveLength(1);
    });
  });

  test("the embedded workspace and the providers entry write a planted package's row action end to end", async () => {
    await withCatalog(planted.server, async () => {
      const marker = randomUUID();
      requestFunctions.rowAction = (path, actionId, scope) =>
        readRequest(String(path.at(-1)), `${actionId} ${scope.kind} ${scope.readOnly} ${marker}`);
      const connectionOf = (id: string): DatabaseConnection =>
        ({ id, name: id, type: PLANTED_EDITOR_ENGINE_ID, createdAt: new Date(0) }) as unknown as DatabaseConnection;
      // The host's whole part, unchanged from the tree click's: its browser forwards the input whole to its server.
      const reader: WorkspaceObjectReader = withWidget({
        ...treeReader(),
        writeObjectRequest: (id, input) => writeObjectRequest(connectionOf(id), input),
      });
      // The host declares a third action the engine's model does not: the server refuses it before any call.
      const declared = {
        ...rowActionCapabilities,
        rowActions: [...(rowActionCapabilities.rowActions ?? []), { id: "ghost", label: "Ghost", kinds: ["widgets"] }],
      } as unknown as ProviderCapabilities;
      const ran: Ran = [];
      render(workspace(reader, ran, [hostConnection("host-conn-1", PLANTED_EDITOR_ENGINE_ID, declared)]));
      await openWidgets();

      await userEvent.click(rowActionItem("Inspect"));
      await waitFor(() => expect(ran).toHaveLength(1), { timeout: 3000 });
      expect(ran[0]?.[1]).toBe(readRequest("gear", `inspect widgets false ${marker}`));
      expect(tabNames()).toContain("Inspect: gear");

      const open = tabNames();
      await userEvent.click(rowActionItem("Ghost"));
      await waitFor(() => expect(requestRefusal()).toContain(UNDECLARED_ROW_ACTION_SENTENCE));
      expect(tabNames()).toEqual(open);
      expect(ran).toHaveLength(1);
    });
  });
});

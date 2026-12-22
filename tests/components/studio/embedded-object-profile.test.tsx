/**
 * The embedded workspace offers the data profile through its host's `WorkspaceObjectReader.readObjectProfile` (#3750),
 * and sends no request of its own while it does. A host serves none of Studio's routes, so `fetch` answers every request
 * with a 404 page here, as the host measured in #3739 did, and no case may send one: the profiler reads through the
 * host's method alone, and asks no AI summary, since the workspace has no seam for a description yet.
 *
 * The host without the method is embedded-no-studio-request.test.tsx's, whose rows draw no Profile item.
 *
 * The engine is planted (tests/helpers/generator-engine.ts); no engine id of Studio's is named. The query editor and the
 * panel library are replaced as embedded-object-tree.test.tsx replaces them; everything between the published props and
 * the surfaces is real. The row menu is a Radix context menu that does not reopen within one mount (measured in
 * embedded-source.test.tsx), so each item is chosen in a case of its own.
 */
// oxlint-disable no-await-in-loop -- each gesture waits for the one before it to settle, in one mount.
import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupFramerMotionMock, setupMonacoMock } from "../../helpers/mock-monaco";
import { plantedEngineId } from "../../helpers/generator-engine";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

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

const PLANTED = plantedEngineId();
const plantedEntry = plantedClientCatalog([PLANTED]).client.engines.find((engine) => engine.id === PLANTED);
if (plantedEntry === undefined) throw new Error(`the planted client catalog holds no entry of ${PLANTED}`);
mock.module("@/workspace/library-package-engines", () => ({ LIBRARY_PACKAGE_ENGINES: Object.freeze([plantedEntry]) }));
const { StudioWorkspace } = await import("@/exports/workspace");
import type { WorkspaceObjectReader } from "@/exports/workspace";
import type { ObjectProfileInput, ProfileData } from "@/exports/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderCapabilities } from "@/lib/db/types";

/** Two relation kinds, so the row menu is walked for each, and row writes on the table, so it offers Test Data. */
const capabilities = {
  queryLanguage: "sql",
  supportsTestDataGeneration: true,
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables", hasColumns: true, acceptsRowWrites: true },
    { id: "view", role: "relation", label: "View", labelPlural: "Views", hasColumns: true },
  ],
} as unknown as ProviderCapabilities;

/** The relation `name` of `kind` at `["app", name]` with one integer key column, as the host's reading holds it. */
function relation(name: string, kind: string): DetailedObject {
  return {
    name,
    kind,
    path: ["app", name],
    columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
    indexes: [],
  } as unknown as DetailedObject;
}

/** The host's schema reading holds both objects, so a profiler would have an object to profile. */
const OBJECTS = [relation("orders", "table"), relation("order_totals", "view")];

const reader: WorkspaceObjectReader = {
  listContainers: async () => [{ path: ["app"], level: 0, name: "app", isSessionDefault: true }],
  countObjects: async () => ({ table: { count: 1 }, view: { count: 1 } }),
  listObjects: async (_id, _container, kind) =>
    OBJECTS.filter((object) => object.kind === kind).map(({ name, kind: objectKind, path }) => ({
      name,
      kind: objectKind,
      path,
    })),
};

const realFetch = globalThis.fetch;

/** Every request the page sends, by method and pathname, each answered with the host's 404 page. */
function installFetch(): string[] {
  const sent: string[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url instanceof Request ? url.url : url), "http://localhost:3000").pathname;
    sent.push(`${init?.method ?? "GET"} ${path}`);
    return new Response("<!DOCTYPE html><title>404</title>", { status: 404, headers: { "Content-Type": "text/html" } });
  }) as unknown as typeof fetch;
  return sent;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  cleanup();
  localStorage.clear();
});

/** The profile a host answers for `path`: its total names the object, so a case reads which one was drawn. */
function profileOf(path: readonly string[]): ProfileData {
  const totalRows = path.at(-1) === "orders" ? 4242 : 77;
  return {
    tableName: path.at(-1) ?? "",
    totalRows,
    columns: [{ name: "id", totalRows, nullCount: 0, nullPercent: 0, distinctCount: totalRows, minValue: "1" }],
  };
}

/**
 * A host as a CLASS whose `readObjectProfile` reaches its answer through `this`, so a workspace that called it with no
 * receiver would fail; each call is recorded with its receiver.
 */
class ProfilingHost implements WorkspaceObjectReader {
  public readonly asked: { connectionId: string; input: ObjectProfileInput; receiver: unknown }[] = [];
  constructor(
    private readonly answer: (input: ObjectProfileInput) => Promise<unknown> = async (input) => profileOf(input.path),
  ) {}
  listContainers = reader.listContainers;
  countObjects = reader.countObjects;
  listObjects = reader.listObjects;
  readObjectProfile(connectionId: string, input: ObjectProfileInput): Promise<ProfileData> {
    this.asked.push({ connectionId, input, receiver: this });
    return this.answer(input) as Promise<ProfileData>;
  }
}

const FIRST = { id: "host-conn-1", name: "Adopter DB", type: PLANTED as never, capabilities };
const SECOND = { ...FIRST, id: "host-conn-2", name: "Second DB" };

/** The workspace with every feature on, over `connections`, whose schema readings each hold both objects. */
function workspace(host: WorkspaceObjectReader, connections: (typeof FIRST)[]) {
  return (
    <StudioWorkspace
      connections={connections}
      onQueryExecute={async () => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 })}
      onSchemaFetch={async () => OBJECTS}
      onObjectsFetch={host}
      onSaveQuery={async () => {}}
      features={{ codeGenerator: true, testDataGenerator: true, schemaDiagram: true, dataImport: true }}
    />
  );
}

/** Renders the workspace, and answers what draws it again over other connections. */
async function renderWorkspace(host: WorkspaceObjectReader, connections = [FIRST]) {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(workspace(host, connections));
  });
  return async (next: (typeof FIRST)[]) => {
    await act(async () => view?.rerender(workspace(host, next)));
    await settle();
  };
}

/** Lets every effect and every promise the last gesture started settle. */
async function settle() {
  for (let pass = 0; pass < 5; pass += 1) await act(async () => {});
}

/** Opens both folders of the session-default container and waits for their rows. */
async function openTree() {
  await screen.findByRole("treeitem", { name: /Tables/ });
  await userEvent.click(screen.getByRole("treeitem", { name: /Tables/ }));
  await screen.findByRole("treeitem", { name: /^orders/ });
  await userEvent.click(screen.getByRole("treeitem", { name: /Views/ }));
  await screen.findByRole("treeitem", { name: /^order_totals/ });
}

function menuItems(): string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

/** Opens `row`'s menu and chooses its Profile item. */
async function chooseProfile(row: string, label: string) {
  fireEvent.contextMenu(screen.getByRole("treeitem", { name: new RegExp(`^${row}`) }));
  await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: label }));
  await settle();
}

describe("the embedded workspace's data profile through its host", () => {
  test("a host that declares readObjectProfile is offered Profile on a table row", async () => {
    installFetch();
    await renderWorkspace(new ProfilingHost());
    await openTree();
    fireEvent.contextMenu(screen.getByRole("treeitem", { name: /^orders/ }));
    expect(menuItems()).toEqual([
      "Generate Query",
      "Generate Count Query",
      "Profile Table",
      "Generate Code",
      "Generate Test Data",
    ]);
  });

  test("a host that declares readObjectProfile is offered Profile on a view row", async () => {
    installFetch();
    await renderWorkspace(new ProfilingHost());
    await openTree();
    fireEvent.contextMenu(screen.getByRole("treeitem", { name: /^order_totals/ }));
    expect(menuItems()).toEqual(["Generate Query", "Generate Count Query", "Profile View", "Generate Code"]);
  });

  test("choosing Profile asks the host once, bound, with the connection id, the path and the columns, and draws the total; the page sends no request of its own and draws no AI Analysis", async () => {
    const sent = installFetch();
    const host = new ProfilingHost();
    await renderWorkspace(host);
    await openTree();
    await chooseProfile("orders", "Profile Table");
    await screen.findByText("4,242");
    expect(host.asked).toHaveLength(1);
    const [asked] = host.asked;
    expect(asked?.connectionId).toBe("host-conn-1");
    expect(asked?.input).toEqual({ path: ["app", "orders"], columns: ["id"] });
    expect([asked?.input, asked?.input.path, asked?.input.columns].every((value) => Object.isFrozen(value))).toBe(true);
    expect(asked?.receiver).toBe(host);
    expect(screen.queryByText("AI Analysis")).toBeNull();
    expect(sent).toEqual([]);
  });

  test("choosing Profile on a view row asks the host for that row", async () => {
    const sent = installFetch();
    const host = new ProfilingHost();
    await renderWorkspace(host);
    await openTree();
    await chooseProfile("order_totals", "Profile View");
    await screen.findByText("77");
    expect(host.asked.map(({ input }) => input.path)).toEqual([["app", "order_totals"]]);
    expect(sent).toEqual([]);
  });

  test("a host's refusal is drawn in the profiler", async () => {
    const sent = installFetch();
    const sentence = `The host refused the profile ${crypto.randomUUID()}`;
    await renderWorkspace(new ProfilingHost(() => Promise.reject(new Error(sentence))));
    await openTree();
    await chooseProfile("orders", "Profile Table");
    await screen.findByText(sentence);
    expect(sent).toEqual([]);
  });

  test("an answer that is not a profile is drawn as the seam's sentence", async () => {
    const sent = installFetch();
    await renderWorkspace(new ProfilingHost(async () => ({ tableName: "orders", totalRows: "many", columns: [] })));
    await openTree();
    await chooseProfile("orders", "Profile Table");
    await screen.findByText("This host answered no profile this workspace can draw for this object.");
    expect(sent).toEqual([]);
  });

  test("a late profile of an object the user left is not drawn under the object now open", async () => {
    const answers = new Map<string | undefined, PromiseWithResolvers<unknown>>();
    const host = new ProfilingHost(({ path }) => {
      const answer = Promise.withResolvers<unknown>();
      answers.set(path.at(-1), answer);
      return answer.promise;
    });
    installFetch();
    await renderWorkspace(host);
    await openTree();
    await chooseProfile("orders", "Profile Table");
    await userEvent.click(screen.getByRole("button", { name: "Close data profiler" }));
    await chooseProfile("order_totals", "Profile View");

    answers.get("order_totals")?.resolve(profileOf(["app", "order_totals"]));
    await screen.findByText("77");
    answers.get("orders")?.resolve(profileOf(["app", "orders"]));
    await settle();

    expect(screen.queryByText("77")).not.toBeNull();
    expect(screen.queryByText("4,242")).toBeNull();
  });

  test("a connection change closes the profiler, asks the new connection for nothing, and draws no late profile of the old one, also when the old one is open again", async () => {
    const answer = Promise.withResolvers<unknown>();
    const host = new ProfilingHost(() => answer.promise);
    installFetch();
    const draw = await renderWorkspace(host, [FIRST, SECOND]);
    await openTree();
    await chooseProfile("orders", "Profile Table");
    expect(screen.queryByText("Data Profiler")).not.toBeNull();

    // The host drops the open connection, so the workspace opens the second, whose schema reading holds the same path.
    await draw([SECOND]);
    answer.resolve(profileOf(["app", "orders"]));
    await settle();
    expect(screen.queryByText("Data Profiler")).toBeNull();
    expect(screen.queryByText("4,242")).toBeNull();

    await draw([FIRST]);
    expect(screen.queryByText("Data Profiler")).toBeNull();
    expect(host.asked.map(({ connectionId }) => connectionId)).toEqual([FIRST.id]);
  });

  test("closing the profiler closes it, and the page sends nothing", async () => {
    const sent = installFetch();
    await renderWorkspace(new ProfilingHost());
    await openTree();
    await chooseProfile("orders", "Profile Table");
    await screen.findByText("4,242");
    await userEvent.click(screen.getByRole("button", { name: "Close data profiler" }));
    await settle();
    expect(screen.queryByText("4,242")).toBeNull();
    expect(sent).toEqual([]);
  });
});

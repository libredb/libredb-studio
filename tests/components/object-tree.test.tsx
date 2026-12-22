import "../setup-dom";
import "../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  renderHookWithEngineCatalog as renderHook,
  renderWithEngineCatalog as render,
} from "../helpers/engine-catalog";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { ObjectTree, type ObjectTreeHandle } from "@/components/object-tree";
import { treeWindow } from "@/components/object-tree/ObjectTree";
import { TREE_ROW_HEIGHT } from "@/components/object-tree/TreeRow";
import { useTreeNodes } from "@/components/object-tree/use-tree-nodes";
import type { DatabaseObject, ProviderCapabilities } from "@/lib/db/types";
import type { ColumnSchema, DatabaseConnection } from "@/lib/types";

/**
 * The object tree, its hook and its row (#789).
 *
 * The three absence states are the point of this surface and are asserted as three different
 * outcomes: an undeclared kind draws NO folder, `{ count: 0 }` draws a folder with a zero badge,
 * and `{ unavailable }` draws the engine's own sentence on a row that cannot be opened. A fourth
 * state sits above them: an engine that answers 501, which has to read as
 * "this engine is not wired up yet" rather than as an empty database.
 */

// Only the object-model half of the capabilities is declared. `Pick` binds these two field names
// to the real type, so renaming either one in `ProviderCapabilities` fails this file rather than
// leaving every fixture silently describing nothing.
type ObjectModel = Pick<ProviderCapabilities, "containerLevels" | "objectKinds">;

function capabilitiesOf(model: ObjectModel): ProviderCapabilities {
  return { queryLanguage: "sql", ...model } as ProviderCapabilities;
}

/**
 * A connection the server has never heard of, which is what the tree posts in full.
 * `useTreeNodes` keys its cache on `connection.id`, so the id is still the identity every
 * assertion in this file uses; the object is rebuilt per render deliberately, because a
 * caller re-deriving it from a list is what the sidebar actually does.
 */
function connectionOf(id: string): DatabaseConnection {
  return { id, name: `conn ${id}`, type: "postgres", createdAt: new Date("2026-01-01") };
}

const oneLevel = capabilitiesOf({
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  ],
});

const noContainers = capabilitiesOf({
  containerLevels: [],
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
});

const twoLevels = capabilitiesOf({
  containerLevels: [
    { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
    { id: "schema", label: "Schema", labelPlural: "Schemas" },
  ],
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
});

interface FetchCall {
  readonly route: string;
  readonly body: Record<string, unknown>;
}

type Handler = (body: Record<string, never>) => unknown;

interface Handlers {
  readonly containers?: Handler;
  readonly counts?: Handler;
  readonly list?: Handler;
  // A property named `describe` in a file that imports bun's `describe`. Legal, because this is a
  // member name and never an identifier: the route's own last path segment is what names it.
  readonly describe?: Handler;
}

const realFetch = globalThis.fetch;

/** Records every object-route call and answers it from `handlers`, by the route's last segment. */
function installFetch(handlers: Handlers): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const text = String(url);
    const route = text.slice(text.lastIndexOf("/") + 1);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ route, body });
    // Awaited, so a handler may hand back a promise the test releases later.
    const answer = await handlers[route as keyof Handlers]?.(body as Record<string, never>);
    if (answer instanceof Response) return answer;
    if (answer === undefined) return Response.json({ error: `no handler for ${route}` }, { status: 500 });
    return Response.json(answer);
  }) as never;
  return calls;
}

const appSchema = [{ path: ["app"], name: "app", level: 0 }];

function routesFor(
  objects: Record<string, DatabaseObject[]>,
  counts: Record<string, unknown> = {},
  columns: ColumnSchema[] = [],
): Handlers {
  return {
    containers: () => appSchema,
    counts: () => counts,
    list: (body) => objects[String(body.kind)] ?? [],
    describe: (body) => ({ path: body.path, columns, indexes: [], foreignKeys: [] }),
  };
}

function row(name: string | RegExp): HTMLElement {
  return screen.getByRole("treeitem", { name });
}

/**
 * Opens the `app` container and returns once its folders carry the engine's counts.
 *
 * WAITING ON THE FOLDER ROW IS NOT ENOUGH, and the difference is one network round trip. A
 * folder is drawn from the DECLARED kinds, which the capabilities already carry, so `Tables`
 * is on screen the moment the container opens and before the counts read has answered. Every
 * caller then reads something the counts supply - a badge, a refusal sentence, an aria-busy
 * flag - with a synchronous `getByTestId`, which on a machine that has not answered yet throws
 * rather than retries. Returning on the badge makes the counts answer the postcondition.
 *
 * All fifteen callers install a `table` count, `{ count: 0 }` included, which still draws a
 * badge reading "0", so this is a wait the caller always satisfies and never a new premise.
 */
async function expandApp(): Promise<void> {
  await userEvent.click(await screen.findByRole("treeitem", { name: /app/ }));
  await screen.findByRole("treeitem", { name: /Tables/ });
  await within(row(/Tables/)).findByTestId("tree-row-badge");
}

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("ObjectTree", () => {
  beforeEach(() => {
    installFetch(
      routesFor(
        { view: [{ path: ["app", "order_summary"], name: "order_summary", kind: "view" }] },
        { table: { count: 2 }, view: { count: 4 } },
      ),
    );
  });

  test("renders one container row and no object rows before anything is expanded", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    expect(await screen.findByRole("treeitem", { name: /app/ })).toBeTruthy();
    expect(screen.queryByText("order_summary")).toBeNull();
  });

  test("every row carries its aria position, which virtualisation would otherwise lose", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    const container = await screen.findByRole("treeitem", { name: /app/ });
    expect(container.getAttribute("aria-level")).toBe("1");
    expect(container.getAttribute("aria-setsize")).toBe("1");
    expect(container.getAttribute("aria-posinset")).toBe("1");
  });

  test("expanding a container draws one folder per declared kind, including the empty one", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();
    expect(row(/Views/)).toBeTruthy();
  });

  test("a folder is only fetched when it is opened", async () => {
    const calls = installFetch(
      routesFor(
        { view: [{ path: ["app", "order_summary"], name: "order_summary", kind: "view" }] },
        { table: { count: 2 }, view: { count: 4 } },
      ),
    );
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();
    expect(calls.filter((call) => call.route === "list")).toHaveLength(0);

    await userEvent.click(row(/Views/));
    await waitFor(() => expect(screen.getByText("order_summary")).toBeTruthy());
    expect(calls.filter((call) => call.route === "list").map((call) => call.body.kind)).toEqual(["view"]);
  });

  test("keyboard navigation follows the tree pattern", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    const container = await screen.findByRole("treeitem", { name: /app/ });
    container.focus();
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(container.getAttribute("aria-expanded")).toBe("true"));
    await userEvent.keyboard("{ArrowLeft}");
    await waitFor(() => expect(container.getAttribute("aria-expanded")).toBe("false"));
  });
});

/**
 * MAJOR 1, #789. The signal from the shell: `Studio.tsx` bumps a counter when a statement it
 * ran matched the provider's `schemaRefreshPattern`, and this is the only thing that makes the
 * tree act on it.
 */
describe("ObjectTree refresh token", () => {
  test("a bumped token re-reads the tree, and an unchanged one reads nothing", async () => {
    const calls = installFetch(routesFor({}, { table: { count: 2 }, view: { count: 0 } }));
    const { rerender } = render(
      <ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} refreshToken={0} />,
    );
    await screen.findByRole("treeitem", { name: /app/ });
    const afterFirstPaint = calls.length;

    // A re-render with the SAME token must not re-read: the token is the message, not the
    // render. Without this the tree would re-read on every parent render.
    rerender(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} refreshToken={0} />);
    await waitFor(() => expect(calls.length).toBe(afterFirstPaint));

    rerender(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} refreshToken={1} />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(afterFirstPaint));
    expect(calls.slice(afterFirstPaint).map((call) => call.route)).toEqual(["containers"]);
  });

  test("a deferred tree reads nothing however many statements the shell ran", async () => {
    const calls = installFetch(routesFor({}, { table: { count: 2 }, view: { count: 0 } }));
    const { rerender } = render(
      <ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} deferred refreshToken={0} />,
    );
    rerender(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} deferred refreshToken={1} />);
    await waitFor(() => expect(screen.getByTestId("tree-deferred")).toBeTruthy());
    expect(calls).toHaveLength(0);
  });
});

/**
 * #1986. The reader's half of the same re-read: the sidebar's refresh control reaches `refresh`
 * through the tree's ref, so a table another client made appears without a page reload.
 */
describe("ObjectTree refresh handle", () => {
  test("re-reads the containers, keeps an expanded container open, and draws what the new answer adds", async () => {
    const tables: DatabaseObject[] = [{ path: ["app", "orders"], name: "orders", kind: "table" }];
    const calls = installFetch(routesFor({ table: tables }, { table: { count: 1 }, view: { count: 0 } }));
    const handle = createRef<ObjectTreeHandle>();
    render(<ObjectTree ref={handle} connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();
    await userEvent.click(row(/Tables/));
    await screen.findByText("orders");

    tables.push({ path: ["app", "made_elsewhere"], name: "made_elsewhere", kind: "table" });
    const before = calls.length;
    act(() => handle.current?.refresh());

    expect(await screen.findByText("made_elsewhere")).toBeTruthy();
    expect(calls.slice(before).map((call) => call.route)).toContain("containers");
    expect(row(/app/).getAttribute("aria-expanded")).toBe("true");
  });

  // The handle is the guarded `refresh` and not a read of its own: a deferred tree still hands one
  // over, and pressing it reads nothing, which the token test above pins for the shell's counter.
  test("a deferred tree hands over its refresh, and reads nothing when asked", async () => {
    const calls = installFetch(routesFor({}, { table: { count: 2 }, view: { count: 0 } }));
    const handle = createRef<ObjectTreeHandle>();
    render(<ObjectTree ref={handle} connection={connectionOf("pg")} capabilities={oneLevel} deferred />);
    await screen.findByTestId("tree-deferred");
    expect(handle.current).not.toBeNull();
    act(() => handle.current!.refresh());
    expect(calls).toHaveLength(0);
  });
});

describe("ObjectTree after an edit of the same connection (#1443)", () => {
  /*
   * An edit keeps the connection's id. Measured on MySQL 26.7.0 before the fix: a switch from
   * `root` to a user granted SELECT on one database kept the other database, its procedures and
   * a dropped table's count on screen until a page reload.
   */
  test("a changed principal discards the tree and reads the new one", async () => {
    let user = "root";
    installFetch({
      containers: () => (user === "root" ? [...appSchema, { path: ["other"], name: "other", level: 0 }] : appSchema),
      counts: () => ({ table: { count: 1 } }),
    });
    const root = { ...connectionOf("my"), user: "root" };
    const { rerender } = render(<ObjectTree connection={root} capabilities={oneLevel} />);
    expect(await screen.findByRole("treeitem", { name: /other/ })).toBeTruthy();

    user = "app";
    rerender(<ObjectTree connection={{ ...root, user: "app" }} capabilities={oneLevel} />);

    // The old tree goes as soon as the new read starts, so wait for the new tree before checking what it holds.
    expect(await screen.findByRole("treeitem", { name: /app/ })).toBeTruthy();
    expect(screen.queryByRole("treeitem", { name: /other/ })).toBeNull();
  });

  test("a cosmetic edit keeps the tree and reads nothing", async () => {
    const calls = installFetch(routesFor({}, { table: { count: 2 }, view: { count: 0 } }));
    const before = connectionOf("pg");
    const { rerender } = render(<ObjectTree connection={before} capabilities={oneLevel} />);
    await expandApp();
    const afterFirstPaint = calls.length;

    rerender(
      <ObjectTree
        connection={{ ...before, name: "renamed", color: "#ff0000", group: "g", readOnly: true }}
        capabilities={oneLevel}
      />,
    );

    // The open container stays open: the cache was kept, not rebuilt.
    expect(screen.getByRole("treeitem", { name: /Tables/ })).toBeTruthy();
    await waitFor(() => expect(calls.length).toBe(afterFirstPaint));
  });
});

describe("ObjectTree aria positions", () => {
  test("a sibling group of two reports a set size of two and distinct positions", async () => {
    installFetch({
      containers: () => [
        { path: ["app"], name: "app", level: 0 },
        { path: ["sales"], name: "sales", level: 0 },
      ],
      counts: () => ({}),
    });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    const app = await screen.findByRole("treeitem", { name: /app/ });
    const sales = row(/sales/);

    expect([app.getAttribute("aria-setsize"), app.getAttribute("aria-posinset")]).toEqual(["2", "1"]);
    expect([sales.getAttribute("aria-setsize"), sales.getAttribute("aria-posinset")]).toEqual(["2", "2"]);
  });

  test("the tab stop is not a selection: nothing is selected until the reader picks a row", async () => {
    installFetch(routesFor({}, { table: { count: 0 }, view: { count: 0 } }));
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    const app = await screen.findByRole("treeitem", { name: /app/ });

    // Reachable by keyboard from the first paint, and announced as chosen by nobody.
    expect(app.getAttribute("tabindex")).toBe("0");
    expect(app.getAttribute("aria-selected")).toBe("false");

    await expandApp();
    expect(row(/app/).getAttribute("aria-selected")).toBe("true");
    expect(
      screen.getAllByRole("treeitem").filter((item) => item.getAttribute("aria-selected") === "true"),
    ).toHaveLength(1);
  });

  test("a folder reports its level and its position among the declared kinds", async () => {
    installFetch(routesFor({}, { table: { count: 1 }, view: { count: 0 } }));
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    expect(row(/Tables/).getAttribute("aria-level")).toBe("2");
    expect([row(/Tables/).getAttribute("aria-posinset"), row(/Tables/).getAttribute("aria-setsize")]).toEqual([
      "1",
      "2",
    ]);
    expect([row(/Views/).getAttribute("aria-posinset"), row(/Views/).getAttribute("aria-setsize")]).toEqual(["2", "2"]);
  });
});

describe("ObjectTree absence states", () => {
  test("a kind the engine never declared draws no folder", async () => {
    installFetch(routesFor({}, { table: { count: 1 }, view: { count: 0 }, sequence: { count: 9 } }));
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    expect(screen.queryByRole("treeitem", { name: /Sequence/ })).toBeNull();
    expect(screen.getAllByRole("treeitem")).toHaveLength(3);
  });

  test("a declared kind holding nothing draws a folder with a zero badge", async () => {
    installFetch(routesFor({}, { table: { count: 1 }, view: { count: 0 } }));
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    expect(within(row(/Views/)).getByTestId("tree-row-badge").textContent).toBe("0");
    expect(row(/Views/).getAttribute("aria-expanded")).toBe("false");
  });

  test("a refused count draws the engine's own sentence and a row that cannot be opened", async () => {
    const calls = installFetch(
      routesFor({}, { table: { count: 1 }, view: { unavailable: "permission denied for schema app" } }),
    );
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    const views = row(/Views/);
    expect(within(views).getByTestId("tree-row-unavailable").textContent).toBe("permission denied for schema app");
    // The sentence is part of the row's NAME, not decoration beside it: the row is named by
    // reference from the spans it renders, and this one stands where the number would be.
    expect(screen.getByRole("treeitem", { name: "Views permission denied for schema app" })).toBe(views);
    expect(within(views).queryByTestId("tree-row-badge")).toBeNull();
    expect(views.hasAttribute("aria-expanded")).toBe(false);

    await userEvent.click(views);
    expect(calls.filter((call) => call.route === "list")).toHaveLength(0);
  });

  test("a bounded count draws a FLOOR the reader can see, and an exact one beside it does not", async () => {
    // All four facts have to be distinguishable in the rendered row, and this test renders
    // three of them at once against the fourth: `0` (holds none), the refusal sentence, an
    // exact `1,204`, and `1,204+` for the same number counted from a bounded read. The mark
    // is in the badge TEXT rather than in a colour or a title alone, because the text is
    // what a screen reader announces and what a person scanning a column sees (#789).
    installFetch(
      routesFor(
        {},
        {
          table: { count: 1204, sampledFrom: "the first 1,000 keys of one SCAN walk" },
          view: { count: 1204 },
        },
      ),
    );
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    const sampled = within(row(/Tables/)).getByTestId("tree-row-badge");
    const exact = within(row(/Views/)).getByTestId("tree-row-badge");
    expect(sampled.textContent).toBe("1,204+");
    expect(sampled.getAttribute("title")).toBe("At least 1,204: counted from the first 1,000 keys of one SCAN walk");
    expect(exact.textContent).toBe("1,204");
    // No title on the exact one: hovering is itself the difference, so a generic title here
    // would take that signal away from the reader who went looking for it.
    expect(exact.hasAttribute("title")).toBe(false);
    // And a floor is not a refusal: the folder still opens.
    expect(row(/Tables/).getAttribute("aria-expanded")).toBe("false");
  });

  test("a badge is the engine's count and never the length of the loaded list", async () => {
    installFetch(
      routesFor(
        { table: [{ path: ["app", "orders"], name: "orders", kind: "table" }] },
        { table: { count: 43512 }, view: { count: 0 } },
      ),
    );
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());

    expect(within(row(/Tables/)).getByTestId("tree-row-badge").textContent).toBe("43,512");
  });
});

/**
 * A kind only the Keys panel enumerates draws no folder (#1089 3.4). An engine declares such a kind with
 * `enumeratedBy: "key-browser"` so a key's Source tab and edit resolve, and a Keys folder would put
 * every key name in the tree. The folders come from `enumerableKinds`, so the kind is never listed
 * either, and every other declared kind keeps its folder and its place in the sibling group.
 */
describe("ObjectTree and a kind the Keys panel enumerates", () => {
  const keyValue = capabilitiesOf({
    containerLevels: [],
    objectKinds: [
      { id: "prefix", role: "relation", label: "Key Prefix", labelPlural: "Key Prefixes" },
      {
        id: "key",
        role: "config",
        label: "Key",
        labelPlural: "Keys",
        enumeratedBy: "key-browser",
        hasSource: true,
        sourceLanguage: "json",
      },
      { id: "member", role: "config", label: "Member", labelPlural: "Members" },
    ],
  });

  test("draws a folder for every other declared kind and none for it, and never lists it", async () => {
    const calls = installFetch({
      counts: () => ({ prefix: { count: 2 }, member: { count: 1 } }),
      list: (body) => (String(body.kind) === "prefix" ? [{ path: ["/app/*"], name: "/app/*", kind: "prefix" }] : []),
    });
    render(<ObjectTree connection={connectionOf("kv")} capabilities={keyValue} />);

    const prefixes = await screen.findByRole("treeitem", { name: /Key Prefixes/ });
    expect((await within(prefixes).findByTestId("tree-row-badge")).textContent).toBe("2");
    expect(screen.queryByRole("treeitem", { name: /^Keys/ })).toBeNull();
    expect(screen.getByRole("treeitem", { name: /Members/ }).getAttribute("aria-setsize")).toBe("2");
    expect(screen.getAllByRole("treeitem")).toHaveLength(2);

    await userEvent.click(prefixes);
    await waitFor(() => expect(screen.getByText("/app/*")).toBeTruthy());
    expect(calls.filter((call) => call.route === "list").map((call) => call.body.kind)).toEqual(["prefix"]);
  });
});

describe("ObjectTree engine gaps", () => {
  /*
    A read that settles after the reader has moved to another connection must not land on the
    connection that replaced it. `applyFor` decides that by the id the READ carried and never
    by what is currently stored, which is the only rule that also lets a connection fill a
    cache that has already been thrown away.
  */
  test("a container read that settles after a connection switch lands on neither tree", async () => {
    let releaseFirst: ((value: unknown) => void) | null = null;
    let attempt = 0;
    installFetch({
      containers: () => {
        attempt += 1;
        if (attempt === 1) {
          return new Promise((resolve) => {
            releaseFirst = () => resolve([{ path: ["stale"], name: "stale", level: 0 }]);
          });
        }
        return [{ path: ["fresh"], name: "fresh", level: 0 }];
      },
      counts: () => ({ table: { count: 1 } }),
    });

    const { rerender } = render(<ObjectTree connection={connectionOf("a")} capabilities={oneLevel} />);
    // The first read is in flight for connection `a`. Move to `b`, which reads its own.
    rerender(<ObjectTree connection={connectionOf("b")} capabilities={oneLevel} />);
    expect(await screen.findByRole("treeitem", { name: /fresh/ })).toBeTruthy();

    await act(async () => {
      releaseFirst?.(undefined);
      await Promise.resolve();
    });

    // `a`'s answer arrived last and is dropped: the tree on screen belongs to `b`.
    expect(screen.queryByRole("treeitem", { name: /stale/ })).toBeNull();
    expect(screen.getByRole("treeitem", { name: /fresh/ })).toBeTruthy();
  });

  test("an engine that answers nothing reads as empty, which is not the same panel", async () => {
    installFetch({ containers: () => [] });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);

    expect(await screen.findByTestId("tree-empty")).toBeTruthy();
  });

  /**
   * AN ENGINE THAT LISTS ITS OBJECTS ELSEWHERE IS NOT AN EMPTY ENGINE.
   *
   * MQTT and OPC UA declare one kind, enumerated by the key browser alone, so the inventory this
   * tree reads is empty BY DESIGN - and the panel above said "the engine answered, and reported
   * nothing at this level", a claim about a server that was holding 6,769 nodes. Measured in a
   * browser by pressing the Objects tab on a connected OPC UA server; every unit and route test
   * passed throughout, because each of them was right that the list is empty.
   */
  const listedElsewhere = {
    ...capabilitiesOf({
      containerLevels: [],
      objectKinds: [{ id: "node", role: "relation", label: "Node", labelPlural: "Nodes", enumeratedBy: "key-browser" }],
    }),
    // The walk itself, which is the fact that decides WHICH sentence this panel draws: a shell with
    // the Keys panel names it, and the embedded workspace has none to name.
    keyScan: { defaultCount: 200, maxCount: 1000, separator: "/", cursor: "opaque", pattern: "prefix" },
  } as ProviderCapabilities;

  test("an engine whose objects are listed in the Keys panel says so rather than reporting nothing", async () => {
    installFetch({ counts: () => ({}), list: () => [] });
    render(<ObjectTree connection={connectionOf("keys-elsewhere")} capabilities={listedElsewhere} />);

    const panel = await screen.findByTestId("tree-listed-elsewhere");
    expect(panel.textContent).toContain("Nodes are listed in the Keys panel");
    expect(panel.textContent).toContain("browsed one level at a time");
    expect(screen.queryByTestId("tree-empty")).toBeNull();
    expect(panel.textContent).not.toContain("reported nothing");
  });

  /*
   * THE EMBEDDED WORKSPACE HAS NO KEYS PANEL, because the published package ships no API routes, so
   * naming a tab that is not drawn would be the same kind of wrong sentence. `source` is the fact
   * that says which shell this is, and it is the one the sidebar reads for the tab itself.
   */
  test("the same engine in the embedded workspace does not name a tab that is not there", async () => {
    installFetch({ counts: () => ({}), list: () => [] });
    render(
      <ObjectTree
        connection={connectionOf("keys-elsewhere")}
        capabilities={listedElsewhere}
        // The embedded shell answers the tree's reads itself; this one answers them empty, which is
        // what an engine with nothing to enumerate answers anyway.
        source={async (_connection, request) => (request.route === "counts" ? {} : [])}
      />,
    );

    const panel = await screen.findByTestId("tree-listed-elsewhere");
    expect(panel.textContent).toContain("Nodes are not listed here");
    expect(panel.textContent).not.toContain("Keys tab");
  });

  test("any other failure shows the engine's message and a retry that reads again", async () => {
    let attempt = 0;
    const calls = installFetch({
      containers: () => {
        attempt += 1;
        return attempt === 1 ? Response.json({ error: "connection refused" }, { status: 500 }) : appSchema;
      },
      counts: () => ({}),
    });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);

    const failure = await screen.findByTestId("tree-failure");
    expect(failure.textContent).toContain("connection refused");

    await userEvent.click(screen.getByTestId("tree-retry"));
    expect(await screen.findByRole("treeitem", { name: /app/ })).toBeTruthy();
    expect(calls.filter((call) => call.route === "containers")).toHaveLength(2);
  });

  test("a body of the wrong shape is reported, not rendered", async () => {
    // The shape the render DEREFERENCES is checked: a wrong one used to throw inside `flattenTree`
    // during the render and take the whole tree down instead of reaching this panel.
    installFetch({ containers: () => ({}) });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);

    expect((await screen.findByTestId("tree-failure")).textContent).toContain("containers");
  });

  test("a container list holding a null entry is reported, not rendered", async () => {
    installFetch({ containers: () => [null] });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);

    expect(await screen.findByTestId("tree-failure")).toBeTruthy();
  });

  test("counts answered as a list, or holding a bare number, is reported, not rendered", async () => {
    installFetch({ containers: () => appSchema, counts: () => ({ table: 2 }) });
    const { unmount } = render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await userEvent.click(await screen.findByRole("treeitem", { name: /app/ }));
    await waitFor(() => expect(within(row(/app/)).getByTestId("tree-row-failure")).toBeTruthy());
    unmount();

    installFetch({ counts: () => [] });
    render(<ObjectTree connection={connectionOf("lite")} capabilities={noContainers} />);
    expect((await screen.findByTestId("tree-failure")).textContent).toContain("counts");
  });

  test("a body with no error field still reports the status the route answered", async () => {
    installFetch({ containers: () => new Response("", { status: 502 }) });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);

    expect((await screen.findByTestId("tree-failure")).textContent).toContain("502");
  });

  test("a folder read that fails shows on the folder, and reopening it reads again", async () => {
    let attempt = 0;
    const calls = installFetch({
      containers: () => appSchema,
      counts: () => ({ table: { count: 1 }, view: { count: 0 } }),
      list: () => {
        attempt += 1;
        return attempt === 1
          ? Response.json({ error: "relation lock timeout" }, { status: 500 })
          : [{ path: ["app", "orders"], name: "orders", kind: "table" }];
      },
    });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(within(row(/Tables/)).getByTestId("tree-row-failure")).toBeTruthy());
    expect(within(row(/Tables/)).getByTestId("tree-row-failure").textContent).toContain("relation lock timeout");
    // And the failure reaches the row's name for the same reason the refusal above does.
    expect(screen.getByRole("treeitem", { name: /relation lock timeout/ })).toBe(row(/Tables/));

    await userEvent.click(row(/Tables/));
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
    expect(calls.filter((call) => call.route === "list")).toHaveLength(2);
  });
});

describe("ObjectTree container shapes", () => {
  test("an engine with no container level draws the kind folders at the root and lists no containers", async () => {
    const calls = installFetch({
      counts: () => ({ table: { count: 3 } }),
      list: () => [{ path: ["events"], name: "events", kind: "table" }],
    });
    render(<ObjectTree connection={connectionOf("lite")} capabilities={noContainers} />);

    const tables = await screen.findByRole("treeitem", { name: /Tables/ });
    expect(tables.getAttribute("aria-level")).toBe("1");
    // `find`, not `get`: the folder row is drawn from the declared kinds, so it is on screen
    // one round trip before the counts that badge it.
    expect((await within(tables).findByTestId("tree-row-badge")).textContent).toBe("3");
    expect(calls.map((call) => call.route)).toEqual(["counts"]);
    expect(calls[0]?.body.container).toEqual([]);
  });

  test("a two-level engine nests its schemas under the catalog and only the schema holds folders", async () => {
    const calls = installFetch({
      containers: (body) =>
        body.parent === undefined
          ? [{ path: ["prod"], name: "prod", level: 0 }]
          : [{ path: ["prod", "app"], name: "app", level: 1 }],
      counts: () => ({ table: { count: 7 } }),
    });
    render(<ObjectTree connection={connectionOf("trino")} capabilities={twoLevels} />);

    const prod = await screen.findByRole("treeitem", { name: /prod/ });
    await userEvent.click(prod);

    const app = await screen.findByRole("treeitem", { name: /app/ });
    expect(app.getAttribute("aria-level")).toBe("2");
    expect(screen.queryByRole("treeitem", { name: /Tables/ })).toBeNull();

    await userEvent.click(app);
    const tables = await screen.findByRole("treeitem", { name: /Tables/ });
    expect(tables.getAttribute("aria-level")).toBe("3");
    expect((await within(tables).findByTestId("tree-row-badge")).textContent).toBe("7");
    expect(calls.map((call) => `${call.route}:${JSON.stringify(call.body.parent ?? call.body.container)}`)).toEqual([
      "containers:undefined",
      'containers:["prod"]',
      'counts:["prod","app"]',
    ]);
  });

  /**
   * U23, end to end. The row id, the expansion-set member and the counts cache key are three
   * readers of one rule, and a container named `a/b` is where they can disagree. Nothing is
   * clicked here on purpose: the engine names this container as the session's own, so the
   * cache opens it by an id it builds from the path before any row exists, and the walk then
   * has to produce that same id. A second spelling of the rule in the cache leaves the
   * container closed; a second spelling in the counts key leaves the folder unbadged.
   */
  test("a container whose name holds the id separator still opens and badges its folders", async () => {
    installFetch({
      containers: () => [{ path: ["a/b"], name: "a/b", level: 0, isSessionDefault: true }],
      counts: (body) =>
        JSON.stringify(body.container) === '["a/b"]' ? { table: { count: 5 }, view: { count: 0 } } : {},
    });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);

    const tables = await screen.findByRole("treeitem", { name: /Tables/ });
    // The confirmed flake of this file, red in 4 of 24 concurrent runs: the folder row answers
    // `findByRole` as soon as the container opens, and the badge only arrives with the counts.
    expect((await within(tables).findByTestId("tree-row-badge")).textContent).toBe("5");
    expect(screen.getByRole("treeitem", { name: /a\/b/ }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("ObjectTree current container (#1530)", () => {
  const twoLevelRoutes = (): Handlers => ({
    containers: (body) =>
      body.parent === undefined
        ? [
            { path: ["prod"], name: "prod", level: 0 },
            { path: ["staging"], name: "staging", level: 0 },
          ]
        : [{ path: ["prod", "app"], name: "app", level: 1 }],
    counts: () => ({ table: { count: 1 } }),
    list: () => [{ path: ["prod", "app", "orders"], name: "orders", kind: "table" }],
  });

  test("activating a container or a folder hands the caller its container path and still opens it", async () => {
    installFetch(twoLevelRoutes());
    const activated: (readonly string[])[] = [];
    const clicked: DatabaseObject[] = [];
    render(
      <ObjectTree
        connection={connectionOf("pg")}
        capabilities={twoLevels}
        onContainerActivate={(path) => activated.push(path)}
        onObjectClick={(object) => clicked.push(object)}
      />,
    );

    await userEvent.click(await screen.findByRole("treeitem", { name: /prod/ }));
    expect(row(/prod/).getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(await screen.findByRole("treeitem", { name: /app/ }));
    await userEvent.click(await screen.findByRole("treeitem", { name: /Tables/ }));
    await userEvent.click(await screen.findByRole("treeitem", { name: /orders/ }));

    expect(activated).toEqual([["prod"], ["prod", "app"], ["prod", "app"]]);
    // An object row is the object click's, and hands no container of its own.
    expect(clicked.map((object) => object.name)).toEqual(["orders"]);

    // The keyboard activates through the same handler: End reaches the last database, Enter acts on it.
    await userEvent.keyboard("{End}{Enter}");
    expect(activated.at(-1)).toEqual(["staging"]);
  });

  test("the current container's row says so, and no other row does", async () => {
    installFetch(twoLevelRoutes());
    const view = render(
      <ObjectTree connection={connectionOf("pg")} capabilities={twoLevels} currentContainer={["staging"]} />,
    );

    expect((await screen.findByRole("treeitem", { name: /staging/ })).getAttribute("aria-current")).toBe("true");
    expect(row(/prod/).getAttribute("aria-current")).toBeNull();

    view.rerender(<ObjectTree connection={connectionOf("pg")} capabilities={twoLevels} />);
    expect(row(/staging/).getAttribute("aria-current")).toBeNull();
  });
});

describe("ObjectTree object rows", () => {
  const withObjects = () =>
    installFetch(
      routesFor(
        {
          table: [
            { path: ["app", "orders"], name: "orders", kind: "table", rowCount: 1234, status: "INVALID" },
            { path: ["app", "order_total(integer)"], name: "order_total", kind: "table" },
          ],
        },
        { table: { count: 2 }, view: { count: 0 } },
      ),
    );

  async function openTables(onObjectClick?: (object: DatabaseObject) => void): Promise<void> {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} onObjectClick={onObjectClick} />);
    await expandApp();
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
  }

  test("an object row of a kind that declares no columns is a leaf, labelled by its name rather than by its path segment", async () => {
    withObjects();
    await openTables();

    const overload = row(/order_total/);
    expect(overload.hasAttribute("aria-expanded")).toBe(false);
    expect(overload.getAttribute("aria-level")).toBe("3");
    expect(within(overload).getByTestId("tree-row-label").textContent).toBe("order_total");
  });

  test("an object row shows the status and the row count the engine reported, and nothing where it did not", async () => {
    withObjects();
    await openTables();

    const status = within(row(/orders/)).getByTestId("tree-row-status");
    // An ICON, not a word laid out in the row: the word is there for a reader who needs it.
    expect(status.querySelector("svg")).not.toBeNull();
    expect(status.getAttribute("title")).toBe("INVALID");
    expect(within(row(/orders/)).getByTestId("tree-row-count").textContent).toBe("1.2K");
    expect(
      within(row(/orders/))
        .getByTestId("tree-row-count")
        .getAttribute("title"),
    ).toContain("1,234 rows");
    expect(within(row(/order_total/)).queryByTestId("tree-row-status")).toBeNull();
    expect(within(row(/order_total/)).queryByTestId("tree-row-count")).toBeNull();
  });

  test("the engine's own word for a notable status reaches the accessible name, not only the tooltip", async () => {
    withObjects();
    await openTables();

    // `jsx-a11y` is a hard gate here and an icon with no name is what it exists to catch. The
    // word is Oracle's, never a sentence this renderer wrote: the engine names its own states.
    expect(screen.getByRole("treeitem", { name: /INVALID/ })).toBe(row(/orders/));
    expect(within(row(/orders/)).getByTestId("tree-row-status").textContent).toBe("INVALID");
    expect(row(/order_total/).textContent).not.toContain("INVALID");
  });

  test("clicking an object hands the caller the object, path and kind included", async () => {
    const clicked: DatabaseObject[] = [];
    withObjects();
    await openTables((object) => clicked.push(object));

    await userEvent.click(row(/orders/));
    expect(clicked).toEqual([
      { path: ["app", "orders"], name: "orders", kind: "table", rowCount: 1234, status: "INVALID" },
    ]);
  });

  test("Enter on an object row activates it, and on a folder row it opens the folder", async () => {
    const clicked: DatabaseObject[] = [];
    withObjects();
    await openTables((object) => clicked.push(object));

    row(/orders/).focus();
    await userEvent.click(row(/orders/));
    clicked.length = 0;
    await userEvent.keyboard("{Enter}");
    expect(clicked).toHaveLength(1);

    row(/Views/).focus();
    await userEvent.click(row(/Views/));
    await waitFor(() => expect(row(/Views/).getAttribute("aria-expanded")).toBe("true"));
    await userEvent.keyboard(" ");
    await waitFor(() => expect(row(/Views/).getAttribute("aria-expanded")).toBe("false"));
  });

  test("a held Space on an object row activates once, and its repeats are still swallowed", async () => {
    // Every auto-repeat of a held key arrives as another keydown, so without the guard one long
    // press opened a data tab per repeat.
    const clicked: DatabaseObject[] = [];
    withObjects();
    await openTables((object) => clicked.push(object));

    row(/orders/).focus();
    await userEvent.click(row(/orders/));
    clicked.length = 0;

    expect(fireEvent.keyDown(row(/orders/), { key: " ", repeat: true })).toBe(false);
    expect(clicked).toHaveLength(0);
    expect(fireEvent.keyDown(row(/orders/), { key: " " })).toBe(false);
    expect(clicked).toHaveLength(1);
  });
});

describe("ObjectTree loading states", () => {
  test("a folder read in flight is busy, and an empty answer is loaded rather than busy", async () => {
    let release: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    installFetch({
      containers: () => appSchema,
      counts: () => ({ table: { count: 0 }, view: { count: 0 } }),
      list: () => pending,
    });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(row(/Tables/).getAttribute("aria-busy")).toBe("true"));

    await act(async () => {
      release([]);
      await pending;
    });
    await waitFor(() => expect(row(/Tables/).hasAttribute("aria-busy")).toBe(false));
    expect(screen.getAllByRole("treeitem")).toHaveLength(3);
  });

  test("a read already in flight is not issued again when the rows change under it", async () => {
    let release: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const calls = installFetch({
      containers: () => appSchema,
      counts: () => ({ table: { count: 1 }, view: { count: 1 } }),
      list: (body) => (String(body.kind) === "table" ? pending : [{ path: ["app", "v"], name: "v", kind: "view" }]),
    });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();

    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(row(/Tables/).getAttribute("aria-busy")).toBe("true"));

    // Opening a second folder changes the cache, and with it the derived read list, while the
    // first read is still outstanding. Only the in-flight guard keeps that from asking twice.
    await userEvent.click(row(/Views/));
    await waitFor(() => expect(screen.getByText("v")).toBeTruthy());
    expect(calls.filter((call) => call.route === "list" && call.body.kind === "table")).toHaveLength(1);

    await act(async () => {
      release([]);
      await pending;
    });
  });

  test("the first read shows a loading panel and no empty panel", async () => {
    installFetch({ containers: () => new Promise(() => {}) });
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);

    expect(screen.getByTestId("tree-loading")).toBeTruthy();
    expect(screen.queryByTestId("tree-empty")).toBeNull();
  });
});

describe("ObjectTree keyboard", () => {
  async function threeRows(): Promise<void> {
    installFetch(routesFor({}, { table: { count: 0 }, view: { count: 0 } }));
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();
  }

  function focused(): string {
    return document.activeElement?.getAttribute("data-row-id") ?? "none";
  }

  test("Down and Up walk the visible rows and carry the single roving tabindex with them", async () => {
    await threeRows();
    row(/app/).focus();

    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("app/table");
    expect(screen.getAllByRole("treeitem").filter((item) => item.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(row(/Tables/).getAttribute("tabindex")).toBe("0");

    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("app/view");
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("app/view");

    await userEvent.keyboard("{ArrowUp}");
    expect(focused()).toBe("app/table");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(focused()).toBe("app");
  });

  test("Home and End jump to the first and the last visible row", async () => {
    await threeRows();
    row(/app/).focus();

    await userEvent.keyboard("{End}");
    expect(focused()).toBe("app/view");
    await userEvent.keyboard("{Home}");
    expect(focused()).toBe("app");
  });

  test("Right moves into an open row, opens a closed one, and does nothing on an open row holding nothing", async () => {
    await threeRows();
    row(/app/).focus();

    // `app` was opened by the click in `threeRows`, so the first Right descends into it.
    await userEvent.keyboard("{ArrowRight}");
    expect(focused()).toBe("app/table");

    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(row(/Tables/).getAttribute("aria-expanded")).toBe("true"));
    expect(focused()).toBe("app/table");

    // The engine answered that this folder holds nothing, so there is no first child to move to.
    await userEvent.keyboard("{ArrowRight}");
    expect(focused()).toBe("app/table");
  });

  test("Left collapses an open row and otherwise moves to the parent", async () => {
    await threeRows();
    row(/Tables/).focus();
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(row(/Tables/).getAttribute("aria-expanded")).toBe("true"));

    await userEvent.keyboard("{ArrowLeft}");
    await waitFor(() => expect(row(/Tables/).getAttribute("aria-expanded")).toBe("false"));
    expect(focused()).toBe("app/table");

    await userEvent.keyboard("{ArrowLeft}");
    expect(focused()).toBe("app");
    await userEvent.keyboard("{ArrowLeft}");
    await waitFor(() => expect(row(/app/).getAttribute("aria-expanded")).toBe("false"));
    await userEvent.keyboard("{ArrowLeft}");
    expect(focused()).toBe("app");
  });

  test("Left from a row whose sibling sits above it still moves to the parent", async () => {
    // The parent search must skip a SIBLING at the same depth. With `Tables` above it, `Views` is
    // the only row in this fixture that can tell "the nearest row shallower than me" from "the
    // row above me", and a single-child group could not.
    await threeRows();
    row(/app/).focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(focused()).toBe("app/view");

    await userEvent.keyboard("{ArrowLeft}");
    expect(focused()).toBe("app");
  });

  test("focus landing on a row is not re-aimed at the active row", async () => {
    // Anything that reveals a row will focus it directly: Task 7's "show me the table this
    // statement is about", and Phase 2's reveal. The container's focus handler must not treat that
    // as focus on itself and pull focus back to whatever was active.
    await threeRows();
    row(/Views/).focus();
    // happy-dom's programmatic `focus()` does not emit the bubbling `focusin` a browser emits, and
    // that is the event the container's handler sees, so the test emits it: without the
    // target-is-me guard, this is what would pull focus off `Views` and back onto `app`.
    fireEvent.focusIn(row(/Views/));

    expect(focused()).toBe("app/view");
    expect(row(/app/).getAttribute("aria-selected")).toBe("true");
  });

  test("a key the pattern does not use is left to the browser", async () => {
    await threeRows();
    row(/app/).focus();
    await userEvent.keyboard("a");
    expect(focused()).toBe("app");
    expect(row(/app/).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("ObjectTree windowing", () => {
  const manyObjects = Array.from({ length: 300 }, (_, index) => ({
    path: ["app", `t_${String(index).padStart(3, "0")}`],
    name: `t_${String(index).padStart(3, "0")}`,
    kind: "table",
  }));

  async function bigTree(): Promise<HTMLElement> {
    installFetch(routesFor({ table: manyObjects }, { table: { count: 300 }, view: { count: 0 } }));
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await expandApp();
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.getByText("t_000")).toBeTruthy());
    return screen.getByTestId("object-tree");
  }

  test("only a window of a large tree is mounted, and each mounted row keeps the model's position", async () => {
    await bigTree();

    const items = screen.getAllByRole("treeitem");
    expect(items.length).toBeLessThan(60);
    expect(screen.queryByText("t_299")).toBeNull();

    // The set size is the sibling group's, not the mounted count: 300 objects, mounted 60 or fewer.
    const fifth = row(/t_004/);
    expect(fifth.getAttribute("aria-setsize")).toBe("300");
    expect(fifth.getAttribute("aria-posinset")).toBe("5");
    expect(fifth.getAttribute("aria-level")).toBe("3");
  });

  test("scrolling a measured viewport mounts the rows at that offset and drops the ones above", async () => {
    const tree = await bigTree();
    Object.defineProperty(tree, "clientHeight", { configurable: true, value: 112 });

    fireEvent.scroll(tree, { target: { scrollTop: 28 * 100 } });

    await waitFor(() => expect(screen.getByText("t_098")).toBeTruthy());
    expect(screen.queryByText("t_000")).toBeNull();
    expect(row(/t_098/).getAttribute("aria-posinset")).toBe("99");
    expect(screen.getAllByRole("treeitem").length).toBeLessThan(20);
  });

  test("the tree is still reachable by keyboard once the active row has scrolled out of the window", async () => {
    const tree = await bigTree();
    Object.defineProperty(tree, "clientHeight", { configurable: true, value: 112 });
    fireEvent.scroll(tree, { target: { scrollTop: 28 * 100 } });
    await waitFor(() => expect(screen.getByText("t_098")).toBeTruthy());

    // `app/table` is the active row and it is no longer mounted, so nothing inside the subtree can
    // hold the tab stop. The container has to take it, or the tree cannot be entered without a mouse.
    expect(screen.queryByRole("treeitem", { name: /Tables/ })).toBeNull();
    expect(tree.getAttribute("tabindex")).toBe("0");

    tree.focus();
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/table"));
    expect(tree.getAttribute("tabindex")).toBe("-1");

    // And the arrow keys work from there, which is the point of getting focus back in.
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/t_000/table");
  });

  test("the container takes the tab stop when the active row sits BELOW the window as well", async () => {
    const tree = await bigTree();
    Object.defineProperty(tree, "clientHeight", { configurable: true, value: 112 });
    fireEvent.scroll(tree, { target: { scrollTop: 0 } });
    row(/app/).focus();

    await userEvent.keyboard("{End}");
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/view"));

    // Back to the top, so the active row is now past the END of the window rather than before its
    // start. One bound answers both, and only this direction can tell the two apart.
    fireEvent.scroll(tree, { target: { scrollTop: 0 } });
    await waitFor(() => expect(screen.getByText("t_000")).toBeTruthy());
    expect(screen.queryByRole("treeitem", { name: /Views/ })).toBeNull();
    expect(tree.getAttribute("tabindex")).toBe("0");
  });

  test("End mounts and focuses the last row even though it was outside the window", async () => {
    const tree = await bigTree();
    Object.defineProperty(tree, "clientHeight", { configurable: true, value: 112 });
    fireEvent.scroll(tree, { target: { scrollTop: 0 } });
    expect(screen.queryByText("t_299")).toBeNull();
    row(/app/).focus();

    await userEvent.keyboard("{End}");

    // Row 303 of 303 is the Views folder, and the 300 objects above it come with it.
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/view"));
    expect(screen.getByText("t_299")).toBeTruthy();
    expect(row(/t_299/).getAttribute("aria-posinset")).toBe("300");
  });
});

describe("treeWindow", () => {
  // 28px rows, 4 of overscan each side. Exported and tested here rather than only through the
  // component, because the clamp is arithmetic with three edges and the component can only reach
  // two of them.
  test("an unscrolled tree starts at the top and mounts a viewport plus the overscan", () => {
    expect(treeWindow(1000, 0, 280, -1)).toEqual([0, 18]);
  });

  test("a scroll moves the window by whole rows, keeping the overscan above", () => {
    expect(treeWindow(1000, 28 * 50, 280, -1)).toEqual([46, 64]);
  });

  test("a tree shorter than the viewport mounts all of it and never starts below zero", () => {
    expect(treeWindow(5, 0, 280, -1)).toEqual([0, 5]);
    expect(treeWindow(5, 28 * 4, 280, -1)).toEqual([0, 5]);
  });

  test("the window never runs past the end", () => {
    expect(treeWindow(20, 28 * 100, 280, -1)).toEqual([2, 20]);
  });

  test("a focused row above the window pulls the window up to it, and one below pulls it down", () => {
    expect(treeWindow(1000, 28 * 50, 280, 10)).toEqual([10, 28]);
    expect(treeWindow(1000, 28 * 50, 280, 900)).toEqual([883, 901]);
  });

  test("a focused row already inside the window leaves it where the scroll put it", () => {
    expect(treeWindow(1000, 28 * 50, 280, 50)).toEqual([46, 64]);
  });
});

describe("useTreeNodes", () => {
  function renderTree(connectionId = "pg") {
    return renderHook(({ id }: { id: string }) => useTreeNodes(connectionOf(id), oneLevel), {
      initialProps: { id: connectionId },
    });
  }

  test("absent and empty are different states: an empty answer stops the read, absence does not", async () => {
    installFetch(routesFor({ table: [] }, { table: { count: 0 }, view: { count: 0 } }));
    const { result } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(3));

    act(() => result.current.toggle("app/table"));
    await waitFor(() => expect(result.current.isBusy(result.current.rows[1] as never)).toBe(false));
    expect(result.current.rows).toHaveLength(3);
  });

  /**
   * MAJOR 1, #789. `use-query-execution.ts` refreshes on DDL, and until this existed the tree
   * was not one of the things it refreshed: after `CREATE TABLE` the sidebar kept its cached
   * counts and listings until the connection was re-selected.
   *
   * WHICH container is re-read: every one that is OPEN, and the container listing itself.
   * Nothing is derived from the statement. The reasoning is in `refresh`'s own docblock.
   */
  test("refresh re-reads the counts and the objects of every open row", async () => {
    let generation = 0;
    const calls = installFetch({
      containers: () => appSchema,
      counts: () => ({ table: { count: generation }, view: { count: 0 } }),
      list: () => [{ path: ["app", `t${generation}`], name: `t${generation}`, kind: "table" }],
    });
    const { result } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    act(() => result.current.toggle("app/table"));
    await waitFor(() => expect(result.current.rows.map((r) => r.label)).toContain("t0"));

    generation = 1;
    act(() => result.current.refresh());
    // The listing and the counts are two reads that settle independently, and neither implies
    // the other. Waiting on the listing alone and asserting the badge on the line after left
    // the badge read at whatever the counts read happened to have reached; both facts are
    // asked for in one wait instead.
    await waitFor(() => {
      expect(result.current.rows.map((r) => r.label)).toContain("t1");
      expect(result.current.rows.find((r) => r.kindId === "table" && r.kind === "folder")?.badge).toBe("1");
    });
    expect(calls.filter((call) => call.route === "counts")).toHaveLength(2);
    expect(calls.filter((call) => call.route === "list")).toHaveLength(2);
    expect(calls.filter((call) => call.route === "containers")).toHaveLength(2);
  });

  /**
   * The cost claim, measured rather than asserted: a refresh costs one read per OPEN row and
   * nothing for a container the reader has collapsed, whose cache is simply left as it is
   * until it is opened again. That is what bounds a refresh by the tree's expansion state
   * rather than by the size of the schema.
   */
  test("refresh reads nothing for a container the reader has collapsed", async () => {
    const calls = installFetch({
      containers: () => [
        { path: ["app"], name: "app", level: 0 },
        { path: ["sales"], name: "sales", level: 0 },
      ],
      counts: () => ({ table: { count: 5 }, view: { count: 0 } }),
      list: () => [{ path: ["app", "orders"], name: "orders", kind: "table" }],
    });
    const { result } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(4));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(2));

    const before = calls.length;
    act(() => result.current.refresh());
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    // The container listing, and nothing else: no counts read is re-issued for a container
    // nobody is looking at.
    expect(calls.slice(before).map((call) => call.route)).toEqual(["containers"]);
  });

  /**
   * A refresh does not EMPTY a slot before re-reading it, and the difference is visible: a
   * forget-then-read would replace the whole sidebar with the root spinner on every
   * `CREATE TABLE`, because `rootLoading` is derived from the root slot being unfilled.
   */
  test("refresh leaves the rows on screen while the re-read is in flight", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let slow = false;
    installFetch({
      containers: async () => {
        if (slow) await gate;
        return appSchema;
      },
      counts: () => ({ table: { count: 1 }, view: { count: 0 } }),
    });
    const { result } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(3));

    slow = true;
    act(() => result.current.refresh());
    expect(result.current.rootLoading).toBe(false);
    expect(result.current.rows.map((r) => r.label)).toEqual(["app", "Tables", "Views"]);

    await act(async () => {
      release?.();
      await Promise.resolve();
    });
  });

  test("a DDL statement that created a container puts it in the tree", async () => {
    let names = ["app"];
    installFetch({
      containers: () => names.map((name) => ({ path: [name], name, level: 0 })),
      counts: () => ({ table: { count: 1 }, view: { count: 0 } }),
    });
    const { result } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));

    names = ["app", "sales"];
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.rows.map((r) => r.label)).toContain("sales"));
  });

  test("refresh clears the failure of a read that then answers", async () => {
    let failing = true;
    installFetch({
      containers: () => appSchema,
      counts: () =>
        failing ? Response.json({ error: "relation does not exist" }, { status: 500 }) : { table: { count: 2 } },
    });
    const { result } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.failureFor(result.current.rows[0] as never)).toBeDefined());

    // The premise that made the old wait below vacuous, pinned so it cannot go quiet: the
    // folders come from the DECLARED kinds, so the tree is already three rows while the counts
    // read is still refusing.
    expect(result.current.rows).toHaveLength(3);

    failing = false;
    act(() => result.current.refresh());
    // So `waitFor(rows).toHaveLength(3)` ended on its first check, before `refresh` had issued
    // anything, and the assertion after it read the failure that was still there. The wait is
    // on the failure clearing, which is the fact this test is about.
    await waitFor(() => expect(result.current.failureFor(result.current.rows[0] as never)).toBeUndefined());
    // And it was REPLACED by the engine's answer rather than merely forgotten.
    expect(result.current.rows.find((r) => r.kindId === "table" && r.kind === "folder")?.badge).toBe("2");
  });

  test("changing the connection throws the whole cache away rather than showing the last one's tree", async () => {
    installFetch({
      containers: (body) =>
        (body as { connection?: { id: string } }).connection?.id === "pg"
          ? appSchema
          : [{ path: ["other"], name: "other", level: 0 }],
      counts: () => ({}),
    });
    const view = renderTree();

    await waitFor(() => expect(view.result.current.rows.map((r) => r.label)).toEqual(["app"]));
    view.rerender({ id: "second" });
    await waitFor(() => expect(view.result.current.rows.map((r) => r.label)).toEqual(["other"]));
  });

  test("one read is issued per key however many renders ask for it", async () => {
    const calls = installFetch(routesFor({}, { table: { count: 1 }, view: { count: 0 } }));
    const { result, rerender } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    rerender({ id: "pg" });
    rerender({ id: "pg" });
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    rerender({ id: "pg" });

    expect(calls.filter((call) => call.route === "containers")).toHaveLength(1);
    expect(calls.filter((call) => call.route === "counts")).toHaveLength(1);
  });

  test("loadContainers reads the root again and keeps what is already open", async () => {
    let names = ["app"];
    const calls = installFetch({
      containers: () => names.map((name) => ({ path: [name], name, level: 0 })),
      counts: () => ({ table: { count: 1 }, view: { count: 0 } }),
    });
    const { result } = renderTree();

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(3));

    names = ["app", "sales"];
    act(() => result.current.loadContainers());
    await waitFor(() => expect(result.current.rows.map((r) => r.label)).toContain("sales"));
    expect(result.current.rows.map((r) => r.label)).toEqual(["app", "Tables", "Views", "sales"]);
    expect(calls.filter((call) => call.route === "containers")).toHaveLength(2);
  });

  /**
   * The root retry on a CONTAINERLESS engine, where the root read is the counts of the one
   * container there is rather than a container listing (#789). Both arms of the root slot's
   * forget are real: an engine with levels forgets a containers slot, one without forgets a
   * counts slot, and only the second is reachable from this shape.
   */
  test("loadContainers on an engine with no container level re-reads its counts", async () => {
    let generation = 0;
    const calls = installFetch({
      counts: () => ({ table: { count: generation } }),
    });
    const { result } = renderHook(() => useTreeNodes(connectionOf("sqlite"), noContainers));

    await waitFor(() => expect(result.current.rows.map((row) => row.badge)).toEqual(["0"]));

    generation = 3;
    act(() => result.current.loadContainers());
    await waitFor(() => expect(result.current.rows.map((row) => row.badge)).toEqual(["3"]));
    expect(calls.filter((call) => call.route === "counts")).toHaveLength(2);
  });

  // The payload shape itself, both arms, is pinned in
  // `tests/components/object-tree/first-paint.test.tsx`: this connection is one the
  // server has never heard of, so it travels whole.
  test("every request carries the connection the tree was asked for", async () => {
    const calls = installFetch(routesFor({}, { table: { count: 0 }, view: { count: 0 } }));
    const { result } = renderTree("browser-only");

    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => result.current.toggle("app"));
    await waitFor(() => expect(result.current.rows).toHaveLength(3));

    expect(calls.every((call) => (call.body.connection as { id: string }).id === "browser-only")).toBe(true);
    expect(calls).toHaveLength(2);
  });
});

/**
 * The two gestures on one object row, which are now different gestures (#789).
 *
 * The row's activation still opens the data tab, which is what `onObjectClick` has meant to both
 * shells since 0.16.0 and what every test above asserts. The columns are a SECOND gesture with its
 * own target, and what a person DOES with a row is a third thing beyond what they see and what the
 * model is told, so every case here drives a press or a key rather than reading the render.
 */
const withColumns = capabilitiesOf({
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables", hasColumns: true },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  ],
});

describe("ObjectTree object expansion", () => {
  const ordersColumns: ColumnSchema[] = [
    { name: "id", type: "integer", nullable: false, isPrimary: true },
    { name: "total", type: "numeric", nullable: true, isPrimary: false },
  ];

  /** Opens Tables on the column-bearing declaration and hands back what the shell was told. */
  async function openTables(): Promise<DatabaseObject[]> {
    const clicked: DatabaseObject[] = [];
    installFetch(
      routesFor(
        { table: [{ path: ["app", "orders"], name: "orders", kind: "table" }] },
        { table: { count: 1 }, view: { count: 0 } },
        ordersColumns,
      ),
    );
    render(
      <ObjectTree
        connection={connectionOf("pg")}
        capabilities={withColumns}
        onObjectClick={(object) => clicked.push(object)}
      />,
    );
    await expandApp();
    await userEvent.click(row(/Tables/));
    await waitFor(() => expect(screen.getByText("orders")).toBeTruthy());
    return clicked;
  }

  function twisty(name: string | RegExp): HTMLElement {
    return within(row(name)).getByTestId("tree-row-twisty");
  }

  test("the twisty opens the columns and does NOT open the data tab", async () => {
    const clicked = await openTables();

    await userEvent.click(twisty(/orders/));
    await waitFor(() => expect(screen.getByText("total")).toBeTruthy());
    // Without `stopPropagation` the press would also reach the tree's delegated click, so the
    // reader would have run a statement to see a column list.
    expect(clicked).toHaveLength(0);
  });

  test("clicking the label opens the data tab and leaves the row closed", async () => {
    const clicked = await openTables();

    await userEvent.click(within(row(/orders/)).getByTestId("tree-row-label"));
    expect(clicked.map((object) => object.name)).toEqual(["orders"]);
    expect(row(/orders/).getAttribute("aria-expanded")).toBe("false");
  });

  test("ArrowRight opens the columns rather than activating the row", async () => {
    // `activate` returns before the toggle on an object row, so an arrow key routed through it
    // would have opened a query tab instead of the columns the pattern promises.
    const clicked = await openTables();
    await userEvent.click(within(row(/orders/)).getByTestId("tree-row-label"));
    clicked.length = 0;

    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(row(/orders/).getAttribute("aria-expanded")).toBe("true"));
    expect(clicked).toHaveLength(0);
  });

  test("ArrowLeft closes an open row rather than opening a second tab", async () => {
    const clicked = await openTables();
    await userEvent.click(twisty(/orders/));
    await waitFor(() => expect(screen.getByText("total")).toBeTruthy());
    clicked.length = 0;

    await userEvent.keyboard("{ArrowLeft}");
    await waitFor(() => expect(row(/orders/).getAttribute("aria-expanded")).toBe("false"));
    expect(clicked).toHaveLength(0);
  });

  test("ArrowDown from an open table lands on its first column, and Enter there does nothing", async () => {
    const clicked = await openTables();
    await userEvent.click(twisty(/orders/));
    await waitFor(() => expect(screen.getByText("total")).toBeTruthy());
    clicked.length = 0;

    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-row-id")).toBe("column%3Aapp/orders/table/id"),
    );

    // A column row selects and does nothing else: no handler, and above all no statement.
    await userEvent.keyboard("{Enter}");
    expect(clicked).toHaveLength(0);
    expect(screen.getByTestId("object-tree")).toBeTruthy();
    expect(document.activeElement?.getAttribute("data-row-id")).toBe("column%3Aapp/orders/table/id");
  });

  test("the arrow keys still work after a pointer press on the twisty", async () => {
    // A pointer press focuses the button in most browsers, and the tree's key handler sits on the
    // tree root. `focusRow` is what pulls focus back onto the treeitem, and this is that repair.
    await openTables();
    await userEvent.click(twisty(/orders/));
    await waitFor(() => expect(screen.getByText("total")).toBeTruthy());

    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement?.getAttribute("data-row-id")).toBe("column%3Aapp/orders/table/total");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement?.getAttribute("data-row-id")).toBe("app/orders/table");
  });
});

describe("the sticky strip above the object rows", () => {
  const tables = Array.from({ length: 20 }, (_, index) => ({
    path: ["app", `t_${index}`],
    name: `t_${index}`,
    kind: "table",
  }));

  beforeEach(() => {
    installFetch(routesFor({ table: tables }, { table: { count: 20 }, view: { count: 0 } }));
  });

  /** A measured, scrolled tree box: the only state a strip is drawn in. */
  function scrolled(top: number): HTMLElement {
    const tree = screen.getByRole("tree");
    Object.defineProperty(tree, "clientHeight", { configurable: true, value: 280 });
    tree.scrollTop = top;
    fireEvent.scroll(tree);
    return tree;
  }

  function stripLabels(): string[] {
    const strip = screen.getByTestId("object-tree-sticky");
    return within(strip)
      .getAllByTestId("object-tree-sticky-row")
      .map((stripRow) => stripRow.querySelector("span.truncate")?.textContent ?? "");
  }

  async function openTables(): Promise<void> {
    await userEvent.click(await screen.findByRole("treeitem", { name: /app/ }));
    await userEvent.click(await screen.findByRole("treeitem", { name: /Tables/ }));
    await waitFor(() => expect(screen.getByText("t_0")).toBeTruthy());
  }

  test("pins the ancestors of the first visible row, root first", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await openTables();
    scrolled(TREE_ROW_HEIGHT * 5);

    const labels = stripLabels();
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/^app/);
    expect(labels[1]).toMatch(/^Tables/);
  });

  test("a chain deeper than the strip holds keeps the root and the nearest parent, with a gap between", async () => {
    const columns: ColumnSchema[] = Array.from({ length: 20 }, (_, index) => ({
      name: `c_${index}`,
      type: "integer",
      nullable: true,
      isPrimary: false,
    }));
    installFetch({
      containers: (body) =>
        body.parent === undefined
          ? [{ path: ["prod"], name: "prod", level: 0 }]
          : [{ path: ["prod", "app"], name: "app", level: 1 }],
      counts: () => ({ table: { count: 1 } }),
      list: () => [{ path: ["prod", "app", "orders"], name: "orders", kind: "table" }],
      describe: (body) => ({ path: body.path, columns, indexes: [], foreignKeys: [] }),
    });
    const twoLevelsWithColumns = capabilitiesOf({
      containerLevels: twoLevels.containerLevels,
      objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", hasColumns: true }],
    });
    render(<ObjectTree connection={connectionOf("trino")} capabilities={twoLevelsWithColumns} />);
    await userEvent.click(await screen.findByRole("treeitem", { name: /prod/ }));
    await userEvent.click(await screen.findByRole("treeitem", { name: /app/ }));
    await userEvent.click(await screen.findByRole("treeitem", { name: /Tables/ }));
    await userEvent.click(
      within(await screen.findByRole("treeitem", { name: /orders/ })).getByTestId("tree-row-twisty"),
    );
    await waitFor(() => expect(screen.getByText("c_0")).toBeTruthy());

    // A 280px box holds three strip rows, and a column row sits under four ancestors.
    scrolled(TREE_ROW_HEIGHT * 6);
    const labels = stripLabels();
    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/^prod/);
    expect(labels[1]).toMatch(/^orders/);
    expect(screen.getByTestId("object-tree-sticky-gap")).toBeTruthy();
  });

  test("draws nothing until an ancestor is fully scrolled off", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await openTables();
    // The container is the first row: at the top of the list it is still visible, so a strip over
    // the list would be covering the very row it claims to keep in sight.
    scrolled(0);
    expect(screen.queryByTestId("object-tree-sticky")).toBeNull();
  });

  test("is decorative: hidden from assistive tech, and holds no tab stop", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await openTables();
    scrolled(TREE_ROW_HEIGHT * 5);

    const strip = screen.getByTestId("object-tree-sticky");
    expect(strip.getAttribute("aria-hidden")).toBe("true");
    for (const stripRow of within(strip).getAllByTestId("object-tree-sticky-row")) {
      expect(stripRow.getAttribute("tabindex")).toBe("-1");
    }
  });

  test("a press reveals the row it names, marks it, and lets the strip go", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await openTables();
    const tree = scrolled(TREE_ROW_HEIGHT * 5);

    const strip = screen.getByTestId("object-tree-sticky");
    fireEvent.click(within(strip).getAllByTestId("object-tree-sticky-row")[0]);

    // The strip is a map, not a second surface: the press ends on the row itself.
    expect(tree.scrollTop).toBe(0);
    expect(screen.queryByTestId("object-tree-sticky")).toBeNull();
    expect(row(/app/).className).toContain("bg-brand/20");
  });

  test("a press from deep in the list ends with the pressed row clear of the strip", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await openTables();
    const tree = scrolled(TREE_ROW_HEIGHT * 8);

    const strip = screen.getByTestId("object-tree-sticky");
    fireEvent.click(within(strip).getAllByTestId("object-tree-sticky-row")[1]);

    // The repro this fixes: from deep in the list, a press on "Tables" (the second row) landed at
    // the row's own top edge, where its parent's slot pinned on top of it. The row now ends below
    // whatever the strip draws over the list.
    expect(tree.scrollTop).toBe(0);
    const stripHeight = screen.queryAllByTestId("object-tree-sticky-row").length * TREE_ROW_HEIGHT;
    expect(1 * TREE_ROW_HEIGHT - tree.scrollTop).toBeGreaterThanOrEqual(stripHeight);
  });

  test("keeps keyboard focus clear of the strip", async () => {
    render(<ObjectTree connection={connectionOf("pg")} capabilities={oneLevel} />);
    await openTables();
    const tree = scrolled(TREE_ROW_HEIGHT * 5);

    // The strip overlays the top of the box. The box pads its top by the strip's height, so the
    // scroll that follows keyboard focus - `scrollIntoView` or the browser's own - stops a row
    // below the strip instead of under it.
    expect(stripLabels()).toHaveLength(2);
    expect(tree.style.scrollPaddingTop).toBe(`${2 * TREE_ROW_HEIGHT}px`);

    scrolled(0);
    expect(tree.style.scrollPaddingTop).toBe("0px");
  });
});

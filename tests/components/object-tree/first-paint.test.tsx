import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import {
  renderHookWithEngineCatalog as renderHook,
  renderWithEngineCatalog as render,
} from "../../helpers/engine-catalog";
import userEvent from "@testing-library/user-event";
import { ObjectTree } from "@/components/object-tree";
import { BILLED_COMPUTE_HOLD } from "@/components/object-tree/ObjectTree";
import { useTreeNodes } from "@/components/object-tree/use-tree-nodes";
import type { Container, ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";

/**
 * What opening a connection reads, and what deferring it does not read (#789, #765).
 *
 * Two product decisions are pinned here and nowhere else.
 *
 * Decision A: first paint reads NO object names and NO columns. It walks the container
 * chain down to the session default at the DEEPEST declared level and reads the kind
 * counts there, so the number of reads is a consequence of the engine's shape and not the
 * rule: two on a one-level engine (containers, counts) and three on a two-level one
 * (catalogs, that catalog's schemas, counts). The container is resolved from the ENGINE at
 * every level, through `Container.isSessionDefault`, so an engine that publishes no such
 * fact reads ONCE and opens nothing. PostgreSQL is that engine on purpose
 * (`src/lib/db/types.ts` records why: a `search_path` names several schemas and none of
 * them owns the session), which is why the two-read fixture below is Oracle-shaped and
 * the one-read fixture is PostgreSQL-shaped. Guessing `public` here would be exactly the
 * per-engine knowledge in a consumer that this epic exists to remove.
 *
 * Decision C: `DatabaseConnection.skipObjectScan` reads NOTHING. The panel offers a load
 * action instead, and the editor is untouched.
 *
 * Every assertion counts requests BY PATH, in order, so it fails at one read and at
 * three rather than only at zero, and every zero is paired with a control that makes the
 * same counter see the reads.
 */

type ObjectModel = Pick<ProviderCapabilities, "containerLevels" | "objectKinds">;

function capabilitiesOf(model: ObjectModel): ProviderCapabilities {
  return { queryLanguage: "sql", ...model } as ProviderCapabilities;
}

const oneLevel = capabilitiesOf({
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  ],
});

/** The same engine with the columns declaration, which is the only shape that CAN describe. */
const oneLevelWithColumns = capabilitiesOf({
  containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
  objectKinds: [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables", hasColumns: true },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  ],
});

const twoLevels = capabilitiesOf({
  containerLevels: [
    { id: "catalog", label: "Database", labelPlural: "Databases" },
    { id: "schema", label: "Schema", labelPlural: "Schemas" },
  ],
  objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
});

function connectionOf(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "conn-1",
    name: "Reporting",
    type: "postgres",
    host: "localhost",
    port: 50000,
    user: "app",
    password: "secret",
    createdAt: new Date("2026-01-01"),
    ...overrides,
  };
}

interface Call {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

const realFetch = globalThis.fetch;

/** Records every request by PATHNAME, in order, and answers the object routes. */
function installFetch(answers: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = mock(async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url), "http://localhost:3000").pathname;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path, body });
    const answer = answers[path];
    if (answer === undefined) return Response.json({ error: `no answer for ${path}` }, { status: 500 });
    return Response.json(typeof answer === "function" ? (answer as (b: unknown) => unknown)(body) : answer);
  }) as never;
  return calls;
}

/** Only the catalog. The health pulse and the managed-seed list read no catalog. */
function catalogPaths(calls: readonly Call[]): string[] {
  return calls.map((call) => call.path).filter((path) => path.startsWith("/api/db/objects"));
}

/** Oracle's shape: the connecting user's own owner is the session default. */
const ownerContainers: Container[] = [
  { path: ["APP"], name: "APP", level: 0, isSessionDefault: true },
  { path: ["REPORTING"], name: "REPORTING", level: 0, isSessionDefault: false },
];

/** PostgreSQL's shape: schemas, and the engine names no session container. */
const schemaContainers: Container[] = [
  { path: ["app"], name: "app", level: 0 },
  { path: ["public"], name: "public", level: 0 },
];

/**
 * Returns once first paint has actually SETTLED, which the Tables row alone does not say.
 *
 * Every assertion in this file counts the reads first paint issued, and the folder rows are
 * not evidence that the last of them went out: a folder is drawn from the DECLARED kinds the
 * moment the session-default container opens, so `Tables` is on screen while the counts
 * request is still being issued from the effect after that paint. A test that stopped there
 * read `calls` in the window between the two and reported a missing read as a product
 * decision - `a two-level engine descends to the session default at each level` is the one
 * that actually did it, red in 24-way concurrent runs.
 *
 * The badge is the counts ANSWER: `TreeRow` draws it only where `row.badge` is defined, so
 * waiting on its text waits on the read this file is counting, and asserting the text rather
 * than the node's presence keeps the wait tied to the fixture's own number.
 */
async function firstPaintSettled(badge: string): Promise<void> {
  const tables = await screen.findByRole("treeitem", { name: /Tables/ });
  expect((await within(tables).findByTestId("tree-row-badge")).textContent).toBe(badge);
}

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("opening a connection", () => {
  test("a one-level engine reads the containers, then the counts of the active one, and stops", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 }, view: { count: 0 } },
    });

    render(<ObjectTree connection={connectionOf()} capabilities={oneLevel} />);

    await firstPaintSettled("2");

    expect(catalogPaths(calls)).toEqual(["/api/db/objects/containers", "/api/db/objects/counts"]);
    // The counts are read for the container the ENGINE named, not for the first one
    // alphabetically and not for every container in the list.
    expect(calls[1].body.container).toEqual(["APP"]);
  });

  test("the session-default container is the one that opens, and the others stay closed", async () => {
    installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 }, view: { count: 0 } },
    });

    render(<ObjectTree connection={connectionOf()} capabilities={oneLevel} />);

    await waitFor(() => expect(screen.getByRole("treeitem", { name: /Tables/ })).toBeTruthy());

    expect(screen.getByRole("treeitem", { name: /APP/ }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("treeitem", { name: /REPORTING/ }).getAttribute("aria-expanded")).toBe("false");
  });

  test("an engine that names no session container reads ONCE and opens nothing", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": schemaContainers,
      "/api/db/objects/counts": { table: { count: 9 } },
    });

    render(<ObjectTree connection={connectionOf({ type: "postgres" })} capabilities={oneLevel} />);

    await waitFor(() => expect(screen.getByRole("treeitem", { name: /public/ })).toBeTruthy());

    expect(catalogPaths(calls)).toEqual(["/api/db/objects/containers"]);
    expect(screen.getByRole("treeitem", { name: /public/ }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: /Tables/ })).toBeNull();
  });

  /**
   * The same rule on a two-level engine, and the fixture is SQL Server's own shape rather
   * than an invented one (standing ruling 5a). Measured from its provider, now its package's
   * session (libredb-studio-plugins/providers/mssql/src/session.ts): `listContainers()` answers every
   * database this login can open with `DB_ID()` marking the connected one,
   * `listContainers([db])` answers that database's schemas, and `SCHEMA_NAME()` marks the
   * session's own schema for the connected database ONLY, so `master`'s schemas carry no
   * mark at all. Task 7 added that second mark to the provider; before it, first paint on
   * the only two-level engine in the repo opened a database and stopped with no folder and
   * no count. The connection is PostgreSQL's with the two levels declared, since first
   * paint reads the declared levels, never the engine.
   *
   * Three reads, not two, and that is the rule holding rather than bending: the counts of
   * the active container cannot be reached without listing the level between.
   */
  test("a two-level engine descends to the session default at each level", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": (body: unknown) => {
        const parent = (body as { parent?: string[] }).parent;
        if (parent === undefined) {
          return [
            { path: ["shop"], name: "shop", level: 0, isSessionDefault: true },
            { path: ["master"], name: "master", level: 0, isSessionDefault: false },
          ];
        }
        // Only the connected database's schemas carry the mark: `SCHEMA_NAME()` answers for
        // the database the session is in, so naming `dbo` under `master` too would point
        // first paint at a schema the session has nothing to do with.
        return parent[0] === "shop"
          ? [
              { path: ["shop", "app"], name: "app", level: 1, isSessionDefault: false },
              { path: ["shop", "dbo"], name: "dbo", level: 1, isSessionDefault: true },
            ]
          : [{ path: ["master", "dbo"], name: "dbo", level: 1, isSessionDefault: false }];
      },
      "/api/db/objects/counts": { table: { count: 7 } },
    });

    render(<ObjectTree connection={connectionOf({ type: "postgres" })} capabilities={twoLevels} />);

    await firstPaintSettled("7");

    expect(catalogPaths(calls)).toEqual([
      "/api/db/objects/containers",
      "/api/db/objects/containers",
      "/api/db/objects/counts",
    ]);
    expect(calls[1].body.parent).toEqual(["shop"]);
    expect(calls[2].body.container).toEqual(["shop", "dbo"]);
  });

  /**
   * Decision A's second half, and it needs a control for the reason every zero in this file does:
   * "no describe at first paint" is satisfied by a tree that can never describe anything at all.
   *
   * So the DECLARATION here is the one that grants a twisty, and the control below drives the
   * gesture on the same fixture and the same counter until the path appears. A column read is per
   * gesture, which is the whole argument for the per-row shape over a per-folder prefetch: a
   * reader who opens a connection and expands nothing pays nothing, where a folder read would
   * pay 293 ms on Couchbase and 165 ms on Trino for columns nobody asked to see.
   */
  test("first paint reads no columns, on an engine whose kind declares them", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 }, view: { count: 0 } },
      "/api/db/objects/list": [{ path: ["APP", "ORDERS"], name: "ORDERS", kind: "table" }],
      "/api/db/objects/describe": { path: ["APP", "ORDERS"], columns: [], indexes: [], foreignKeys: [] },
    });

    render(<ObjectTree connection={connectionOf()} capabilities={oneLevelWithColumns} />);

    await firstPaintSettled("2");
    expect(catalogPaths(calls)).toEqual(["/api/db/objects/containers", "/api/db/objects/counts"]);
  });

  test("control: the same counter sees a describe the moment a row is opened", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 }, view: { count: 0 } },
      "/api/db/objects/list": [{ path: ["APP", "ORDERS"], name: "ORDERS", kind: "table" }],
      "/api/db/objects/describe": {
        path: ["APP", "ORDERS"],
        columns: [{ name: "ID", type: "NUMBER", nullable: false, isPrimary: true }],
        indexes: [],
        foreignKeys: [],
      },
    });

    render(<ObjectTree connection={connectionOf()} capabilities={oneLevelWithColumns} />);
    await firstPaintSettled("2");
    await userEvent.click(screen.getByRole("treeitem", { name: /Tables/ }));
    await screen.findByText("ORDERS");
    await userEvent.click(within(screen.getByRole("treeitem", { name: /ORDERS/ })).getByTestId("tree-row-twisty"));
    await screen.findByText("ID");

    expect(catalogPaths(calls)).toEqual([
      "/api/db/objects/containers",
      "/api/db/objects/counts",
      "/api/db/objects/list",
      "/api/db/objects/describe",
    ]);
  });

  test("a browser-only connection is posted as the whole connection, a seed as its id", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": schemaContainers,
      "/api/db/objects/counts": {},
    });

    const { unmount } = render(<ObjectTree connection={connectionOf({ type: "postgres" })} capabilities={oneLevel} />);
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /public/ })).toBeTruthy());
    // The whole object, because the server has never heard of this connection. Posting
    // the id alone is what made the tree readable for seed connections only.
    expect((calls[0].body.connection as DatabaseConnection).id).toBe("conn-1");
    expect(calls[0].body.connectionId).toBeUndefined();
    unmount();

    const seeded = installFetch({
      "/api/db/objects/containers": schemaContainers,
      "/api/db/objects/counts": {},
    });
    render(
      <ObjectTree
        connection={connectionOf({ id: "seed:pg", managed: true, seedId: "pg", type: "postgres" })}
        capabilities={oneLevel}
      />,
    );
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /public/ })).toBeTruthy());
    expect(seeded[0].body.connectionId).toBe("seed:pg");
    expect(seeded[0].body.connection).toBeUndefined();
  });
});

describe("the no-scan escape hatch", () => {
  test("a deferred tree reads no catalog at all", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 } },
    });

    // The declaration that DOES grant a twisty, so this zero is the flag and not the fixture.
    render(<ObjectTree connection={connectionOf()} capabilities={oneLevelWithColumns} deferred />);

    expect(await screen.findByTestId("tree-deferred")).toBeTruthy();
    // Not the spinner: nothing is loading, because nothing was asked for.
    expect(screen.queryByTestId("tree-loading")).toBeNull();
    expect(catalogPaths(calls)).toEqual([]);
  });

  /**
   * The control for the assertion above, and the reason it is not vacuous: the same
   * component, the same fixture and the same counter, with `deferred` the only
   * difference, makes two reads.
   */
  test("control: the same tree without the flag reads twice", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 } },
    });

    render(<ObjectTree connection={connectionOf()} capabilities={oneLevel} />);

    await firstPaintSettled("2");
    expect(catalogPaths(calls)).toEqual(["/api/db/objects/containers", "/api/db/objects/counts"]);
    expect(screen.queryByTestId("tree-deferred")).toBeNull();
  });

  test("the panel names the connection it is holding back", async () => {
    installFetch({});

    render(<ObjectTree connection={connectionOf({ name: "Prod Oracle" })} capabilities={oneLevel} deferred />);

    expect((await screen.findByTestId("tree-deferred")).textContent).toContain("Prod Oracle");
  });

  test("the load action is offered, and reads the catalog the connection deferred", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 } },
    });
    const onLoad = mock(() => {});

    const { rerender } = render(
      <ObjectTree connection={connectionOf()} capabilities={oneLevel} deferred onLoad={onLoad} />,
    );

    await userEvent.click(await screen.findByTestId("tree-load"));
    expect(onLoad).toHaveBeenCalledTimes(1);
    // Still nothing read: the connection owns the answer, so the press asks its owner
    // rather than reading behind its back.
    expect(catalogPaths(calls)).toEqual([]);

    // What the owner does with it, which is the state the reader then sees.
    rerender(<ObjectTree connection={connectionOf()} capabilities={oneLevel} onLoad={onLoad} />);
    await firstPaintSettled("2");
    expect(catalogPaths(calls)).toEqual(["/api/db/objects/containers", "/api/db/objects/counts"]);
  });

  /**
   * The hook's own answer, which the panel above hides: `ObjectTree` checks `deferred`
   * before it checks anything else, so nothing in a rendered tree can distinguish
   * "deferred" from "loading". A consumer calling the hook directly can, and it is a
   * published export, so the state it reports has to be the truth: nothing was asked
   * for, so nothing is loading and nothing failed.
   */
  test("the hook reports a deferred tree as neither loading nor failed", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 } },
    });

    const { result, rerender } = renderHook(
      ({ deferred }: { deferred: boolean }) => useTreeNodes(connectionOf(), oneLevel, deferred),
      { initialProps: { deferred: true } },
    );

    expect(result.current.rootLoading).toBe(false);
    expect(result.current.rootFailure).toBeUndefined();
    expect(result.current.rows).toEqual([]);
    expect(catalogPaths(calls)).toEqual([]);

    // The control, on the same hook instance: releasing it starts the read and the
    // loading state the assertion above denies.
    rerender({ deferred: false });
    expect(result.current.rootLoading).toBe(true);
    // The badge, for the reason `firstPaintSettled` gives above: `rows.length > 1` was already
    // true with the two containers alone, before the counts read had been issued at all, so the
    // read count below was asserted against a paint that was still one request short.
    await waitFor(() => expect(result.current.rows.find((r) => r.kind === "folder")?.badge).toBe("2"));
    expect(catalogPaths(calls)).toEqual(["/api/db/objects/containers", "/api/db/objects/counts"]);
  });

  test("no load action is drawn where nothing can perform the load", async () => {
    installFetch({});

    render(<ObjectTree connection={connectionOf()} capabilities={oneLevel} deferred />);

    expect(await screen.findByTestId("tree-deferred")).toBeTruthy();
    expect(screen.queryByTestId("tree-load")).toBeNull();
  });

  /**
   * CL-CORE-2: a connection the page opened by itself, whose every request can resume billed compute, is held the same
   * way, and the panel says why in place of the escape hatch's own sentence, still offering the load.
   */
  test("held for billed compute, the panel says so, reads nothing, and still offers the load", async () => {
    const calls = installFetch({
      "/api/db/objects/containers": ownerContainers,
      "/api/db/objects/counts": { table: { count: 2 } },
    });
    const onLoad = mock(() => {});

    render(
      <ObjectTree
        connection={connectionOf()}
        capabilities={oneLevel}
        deferred
        deferredForBilledCompute
        onLoad={onLoad}
      />,
    );

    const panel = await screen.findByTestId("tree-deferred");
    expect(panel.textContent).toContain(BILLED_COMPUTE_HOLD);
    expect(panel.textContent).not.toContain("opens without reading its catalog");
    await userEvent.click(screen.getByTestId("tree-load"));
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(catalogPaths(calls)).toEqual([]);
  });
});

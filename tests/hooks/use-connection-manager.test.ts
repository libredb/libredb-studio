import "../setup-dom";
import { mockToastSuccess, mockToastError } from "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { act, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, IDLE_TITLE, withNotInUse } from "../helpers/engine-not-in-use";
import { PLANTED_REFUSAL_CODE, plantedClientCatalog } from "../helpers/planted-client-catalog";
import { PLANTED_CAPABILITY_ENGINES, packageEngineCapabilities } from "../helpers/package-engine-capabilities";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../helpers/mock-fetch";

import {
  MANAGED_REFRESH_DEFAULT_FLOOR_MS,
  MANAGED_REFRESH_MAX_MS,
  managedRefreshIntervalMs,
} from "@/lib/connection-refresh";
import { useConnectionManager } from "@/hooks/use-connection-manager";
import { SEED_CONFIG_UNREADABLE_REASON, type ManagedConnectionPayload } from "@/hooks/use-connection-payload";
import { useTabManager } from "@/hooks/use-tab-manager";
import { logger } from "@/lib/logger";
import { storage } from "@/lib/storage";
import type { DatabaseConnection } from "@/lib/types";
import { ABSENT_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id-sentences";
import { rowWritableObjects } from "@/lib/db/detailed-object";
import type { ObjectReadRange, ProviderCapabilities } from "@/lib/db/types";
import type { OwnConnectionsAvailability } from "@/lib/own-connections/vocabulary";
import { SAMPLED_MARKER } from "../fixtures/sampled-schema";
import { PLANTED_SAMPLE_NAME, PLANTED_SAMPLE_SEED_ID } from "../helpers/planted-declared-sample";

/** A built-in sample's seed id, of an engine the bundled catalog serves. */
const SAMPLE_SEED_ID = "duckdb-embedded-sample";

/** The description of the one "Schema Error" toast raised, drawn as the toaster draws it. */
const schemaErrorToast = (): HTMLElement => {
  const raised = (mockToastError.mock.calls as unknown[][]).filter(([title]) => title === "Schema Error");
  expect(raised).toHaveLength(1);
  const { description } = raised[0][1] as { description: ReactNode };
  return render(description).container;
};

// ── Test Data ───────────────────────────────────────────────────────────────

const makeConnection = (overrides: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
  id: "conn-1",
  name: "Test DB",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "testdb",
  user: "admin",
  password: "secret",
  createdAt: new Date("2026-01-01"),
  ...overrides,
});

/**
 * What PostgreSQL 18 really declares, copied from `provider.getCapabilities().objectKinds`
 * on the live container (libredb-postgres, measured 2026-09-12). Seven kinds, of which
 * three carry `role: "relation"` - the ratio the cost finding is about.
 */
const PG_OBJECT_KINDS = [
  { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
  { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  { id: "materialized_view", role: "relation", label: "Materialized View", labelPlural: "Materialized Views" },
  { id: "sequence", role: "config", label: "Sequence", labelPlural: "Sequences" },
  { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
  { id: "procedure", role: "routine", label: "Procedure", labelPlural: "Procedures" },
  { id: "trigger", role: "attached", label: "Trigger", labelPlural: "Triggers", attachedTo: "table" },
];

const PG_RELATION_KINDS = ["table", "view", "materialized_view"];

/** MySQL 26.7.0, same source. Six kinds, two of them relations. */
const MYSQL_OBJECT_KINDS = [
  { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
  { id: "view", role: "relation", label: "View", labelPlural: "Views" },
  { id: "procedure", role: "routine", label: "Procedure", labelPlural: "Procedures" },
  { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
  { id: "trigger", role: "attached", label: "Trigger", labelPlural: "Triggers", attachedTo: "table" },
  { id: "event", role: "config", label: "Event", labelPlural: "Events" },
];

const providerMeta = (objectKinds: unknown = PG_OBJECT_KINDS) => ({
  ok: true,
  json: { capabilities: { queryLanguage: "sql", containerLevels: [{ id: "schema" }], objectKinds }, labels: {} },
});

type InventoryObject = {
  name: string;
  kind: string;
  path: string[];
  rowCount?: number;
  readRanges?: readonly ObjectReadRange[];
};

/** The two tables every schema test below reads, as the object surface answers them. */
const OBJECTS: InventoryObject[] = [
  { name: "users", kind: "table", path: ["public", "users"], rowCount: 100 },
  { name: "orders", kind: "table", path: ["public", "orders"], rowCount: 500 },
];

const DETAILS = [
  {
    path: ["public", "users"],
    columns: [
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "email", type: "varchar", nullable: false, isPrimary: false },
    ],
    indexes: [{ name: "users_pkey", columns: ["id"], unique: true }],
    foreignKeys: [],
  },
  {
    path: ["public", "orders"],
    columns: [
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "user_id", type: "integer", nullable: false, isPrimary: false },
    ],
    indexes: [{ name: "orders_pkey", columns: ["id"], unique: true }],
    foreignKeys: [{ columnName: "user_id", referencedTable: "users", referencedColumn: "id" }],
  },
];

/** The same objects as the hook holds them once the two halves are joined on the path. */
const joined = (objects: InventoryObject[] = OBJECTS, details = DETAILS) =>
  objects.map((object) => {
    const detail = details.find((entry) => entry.path.join("/") === object.path.join("/"));
    return {
      name: object.name,
      kind: object.kind,
      path: object.path,
      columns: detail?.columns ?? [],
      indexes: detail?.indexes ?? [],
      foreignKeys: detail?.foreignKeys ?? [],
      ...(object.rowCount === undefined ? {} : { rowCount: object.rowCount }),
    };
  });

/**
 * The inventory route's own kind resolution, in four lines: an absent `kinds` means every
 * declared kind, and a named one is answered exactly. Bodies are recorded so a test can
 * assert WHAT was asked for as well as what came back.
 */
const inventoryRoute =
  (
    objects: InventoryObject[],
    bodies: { kinds?: string[]; includeColumns?: boolean }[] = [],
    extra: Record<string, unknown> = {},
    declared: { id: string }[] = PG_OBJECT_KINDS,
    details: unknown[] = DETAILS,
  ) =>
  async (req: Request) => {
    const body = (await req.json()) as { kinds?: string[]; includeColumns?: boolean };
    bodies.push(body);
    const kinds = body.kinds ?? declared.map((kind) => kind.id);
    const answered = objects.filter((object) => kinds.includes(object.kind));
    return {
      ok: true,
      json: { objects: answered, ...(body.includeColumns === true ? { details } : {}), ...extra },
    };
  };

/**
 * Opens `conn` and reads its objects, as the shell's connection effect does once the render that opened it has committed:
 * the hook reads only the open connection (#3811), so a read of one nobody opened is never sent.
 */
function openAndRead(hook: ReturnType<typeof useConnectionManager>, conn: DatabaseConnection): Promise<void> {
  flushSync(() => {
    hook.setActiveConnection(conn);
  });
  return hook.fetchSchema(conn);
}

/** The two requests a catalog read makes, answered so the join produces `joined()`. */
const catalogRoutes = (objects: InventoryObject[] = OBJECTS) => ({
  "/api/db/provider-meta": providerMeta(),
  "/api/db/objects/inventory": inventoryRoute(objects),
});

// =============================================================================
// useConnectionManager Tests
// =============================================================================
describe("useConnectionManager", () => {
  beforeEach(() => {
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
    localStorage.clear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  // ── Initial State ─────────────────────────────────────────────────────────

  test("starts with empty connections and null activeConnection", () => {
    mockGlobalFetch({});

    const { result } = renderHook(() => useConnectionManager(true));

    expect(result.current.connections).toEqual([]);
    expect(result.current.activeConnection).toBeNull();
    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  // ── Load from localStorage ────────────────────────────────────────────────

  test("loads connections from localStorage on mount", async () => {
    const conn = makeConnection();
    storage.saveConnection(conn);

    mockGlobalFetch({
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections.length).toBe(1);
    });

    expect(result.current.connections[0].id).toBe("conn-1");
    expect(result.current.connections[0].name).toBe("Test DB");
  });

  // ── Active Connection from Persisted ID ───────────────────────────────────

  test("sets activeConnection from persisted active ID", async () => {
    const conn1 = makeConnection({ id: "conn-1", name: "DB One" });
    const conn2 = makeConnection({ id: "conn-2", name: "DB Two" });
    storage.saveConnection(conn1);
    storage.saveConnection(conn2);
    storage.setActiveConnectionId("conn-2");

    mockGlobalFetch({
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.activeConnection).not.toBeNull();
    });

    expect(result.current.activeConnection!.id).toBe("conn-2");
    expect(result.current.activeConnection!.name).toBe("DB Two");
  });

  // ── First Connection as Fallback ──────────────────────────────────────────

  test("sets first connection as active if no persisted ID", async () => {
    const conn1 = makeConnection({ id: "conn-1", name: "DB One" });
    const conn2 = makeConnection({ id: "conn-2", name: "DB Two" });
    storage.saveConnection(conn1);
    storage.saveConnection(conn2);
    // No setActiveConnectionId call — no persisted ID

    mockGlobalFetch({
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.activeConnection).not.toBeNull();
    });

    expect(result.current.activeConnection!.id).toBe("conn-1");
  });

  // ── fetchSchema success ───────────────────────────────────────────────────

  /*
    ONE catalog read, not three (#789).

    It was `/api/db/schema/list` for names and columns, `/api/db/objects/inventory` for the
    kind and the address, and `/api/db/schema/relations` for foreign keys and indexes, held
    together by a join on the display NAME. The flat reading is deleted, so the inventory
    answers both halves and they are joined on the PATH inside the hook.
  */

  test("fetchSchema reads the object inventory with its columns, and holds the joined objects", async () => {
    const bodies: { kinds?: string[]; includeColumns?: boolean }[] = [];
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema).toEqual(joined());
    expect(result.current.isLoadingSchema).toBe(false);
    // The columns are asked for, and only the relation kinds are: a routine or a trigger in
    // this list is a row the diagram and the import target cannot use.
    expect(bodies[0].includeColumns).toBe(true);
    expect(bodies[0].kinds).toEqual(PG_RELATION_KINDS);

    const inventoryCall = fetchMock.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/api/db/objects/inventory"),
    );
    expect(inventoryCall).toBeDefined();
    expect(inventoryCall![1]?.method).toBe("POST");
  });

  test("the session's default container is held with the schema and cleared with it (#1397)", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, [], { defaultContainer: ["public"] }),
    });
    const { result } = renderHook(() => useConnectionManager(true));
    expect(result.current.defaultContainer).toBeUndefined();

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });
    expect(result.current.defaultContainer).toEqual(["public"]);

    // A failed read describes no connection's catalog, so the default goes with the objects.
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => ({ ok: false, json: { error: "boom" } }),
    });
    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });
    expect(result.current.defaultContainer).toBeUndefined();
  });

  test("an object the read described nothing for keeps empty columns rather than vanishing", async () => {
    // A routine has no columns and a bounded read can stop before a folder: both reach the
    // hook as an object with no detail, and neither may cost the object its row.
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, [], {}, PG_OBJECT_KINDS, [DETAILS[0]]),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema.map((object) => [object.name, object.columns.length])).toEqual([
      ["users", 2],
      ["orders", 0],
    ]);
  });

  // ── fetchSchema error ─────────────────────────────────────────────────────

  test("fetchSchema shows toast on error", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": { ok: false, status: 500, json: { error: "Connection refused" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);

    // useToast calls sonnerToast.error for destructive variant
    expect(schemaErrorToast().textContent).toBe("Connection refused");
  });

  test("a long failure's toast is bounded, with the whole of it in the title (#3832)", async () => {
    const long = `<html>${"gateway error ".repeat(230)}</html>`;
    mockGlobalFetch({ "/api/db/provider-meta": { ok: false, status: 502, json: { error: long } } });
    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    const bounded = schemaErrorToast().querySelector("[title]");
    expect(bounded?.getAttribute("title")).toBe(long);
    expect(bounded?.textContent).toBe(long);
    expect(bounded?.className.split(" ")).toContain("line-clamp-6");
  });

  test("the same failure twice raises two toasts, neither replacing the other (#3832)", async () => {
    mockGlobalFetch({ "/api/db/provider-meta": { ok: false, status: 502, json: { error: "Connection refused" } } });
    const { result } = renderHook(() => useConnectionManager(true));
    const connection = makeConnection();

    await act(async () => {
      await openAndRead(result.current, connection);
    });
    await act(async () => {
      await result.current.fetchSchema(connection);
    });

    const raised = (mockToastError.mock.calls as unknown[][]).filter(([title]) => title === "Schema Error");
    expect(raised).toHaveLength(2);
    // A toast given an id replaces the one that holds it.
    for (const [, options] of raised) expect(options).not.toHaveProperty("id");
  });

  test("metadata that could not be read is the engine's own failure, and is reported as one", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: false, status: 503, json: { error: "Connection refused" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schemaError).toBe("Connection refused");
  });

  test("an engine that declares no relation kind holds nothing, and that is not an error", async () => {
    // A true statement about the engine: nothing declared a kind whose rows this list
    // renders, so there is nothing to ask for. No reading failed, so nothing is reported
    // as a failure and no toast is raised.
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta([{ id: "function", role: "routine", label: "F", labelPlural: "Fs" }]),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaError).toBeNull();
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a connection of a package engine whose session offers no object tree reads no object list and reports no schema error", async () => {
    const { tree, noTree } = PLANTED_CAPABILITY_ENGINES;
    const planted = plantedClientCatalog([tree, noTree]).client;
    const packageConnection = (type: string) =>
      ({ ...makeConnection({ id: `conn-${type}`, name: "Acme" }), type }) as unknown as DatabaseConnection;
    const metaOf = (type: string) => ({ ok: true, json: { capabilities: packageEngineCapabilities(type) } });
    /** The paths `fetchMock` was asked for. */
    const pathsOf = (fetchMock: ReturnType<typeof mockGlobalFetch>) =>
      fetchMock.mock.calls.map((call) => new URL(String(call[0]), "http://localhost").pathname);

    // The session states a model and offers no tree: nothing of its objects is read, and nothing fails.
    const withheld = mockGlobalFetch({ "/api/db/provider-meta": metaOf(noTree) });
    const { result } = renderHook(() => useConnectionManager(true), { catalog: planted });
    await act(async () => {
      await openAndRead(result.current, packageConnection(noTree));
    });
    expect(pathsOf(withheld).filter((path) => path.startsWith("/api/db/"))).toEqual(["/api/db/provider-meta"]);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaError).toBeNull();
    expect(result.current.isLoadingSchema).toBe(false);
    expect(mockToastError).not.toHaveBeenCalled();
    restoreGlobalFetch();

    // The same model where the session offers the tree: the relation kinds are read as for any engine, so the gate is
    // the offer and not the engine's source.
    const bodies: { kinds?: string[]; includeColumns?: boolean }[] = [];
    const items: InventoryObject[] = [{ name: "crate", kind: "item", path: ["shelf", "crate"] }];
    const offered = mockGlobalFetch({
      "/api/db/provider-meta": metaOf(tree),
      "/api/db/objects/inventory": inventoryRoute(items, bodies, {}, [{ id: "item" }], []),
    });
    await act(async () => {
      await openAndRead(result.current, packageConnection(tree));
    });
    expect(pathsOf(offered).filter((path) => path.startsWith("/api/db/"))).toEqual([
      "/api/db/provider-meta",
      "/api/db/objects/inventory",
    ]);
    expect(bodies.map((body) => body.kinds)).toEqual([["item"]]);
    expect(result.current.schema.map((object) => object.name)).toEqual(["crate"]);
    expect(result.current.schemaError).toBeNull();
  });

  test("an inventory body that is not a list of objects is refused rather than rendered", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": { ok: true, json: { objects: "everything" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaError).toBe("The object inventory answered a body this list cannot render");
  });

  // A failing read must not leave the PREVIOUS connection's tables on screen (D31).
  // The assertion above is vacuous on its own — `schema` starts empty — so this one
  // loads a schema first and then fails the next read, which is the measured sequence.
  test("a failed read clears the schema loaded for the previous connection", async () => {
    mockGlobalFetch(catalogRoutes());

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });
    expect(result.current.schema.map((t) => t.name)).toEqual(["users", "orders"]);
    expect(result.current.schemaError).toBeNull();

    restoreGlobalFetch();
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": { ok: false, status: 500, json: { error: "'(' expected" } },
    });

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-2", name: "Other DB" }));
    });

    expect(result.current.schema).toEqual([]);
    // The engine's own words, so the empty tree can say why it is empty rather than
    // reading as "this database has no tables".
    expect(result.current.schemaError).toBe("'(' expected");
  });

  test("a read that succeeds after a failure drops the previous error", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": { ok: false, status: 500, json: { error: "Prepare is not support in Databend" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });
    expect(result.current.schemaError).toBe("Prepare is not support in Databend");

    restoreGlobalFetch();
    mockGlobalFetch(catalogRoutes());

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-2" }));
    });

    expect(result.current.schemaError).toBeNull();
    expect(result.current.schema.map((t) => t.name)).toEqual(["users", "orders"]);
  });

  test("a truncated inventory is logged, and the objects it did carry are still rendered", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, [], {
        truncated: { limit: 5000, reason: "inventory limit reached" },
      }),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema.map((t) => t.name)).toEqual(["users", "orders"]);
    expect(warn).toHaveBeenCalledWith(
      "Object inventory truncated; objects beyond the limit are not listed",
      expect.objectContaining({ limit: 5000, reason: "inventory limit reached" }),
    );
    warn.mockRestore();
  });

  // ── schemaContext derived value ────────────────────────────────────────────

  test("schemaContext is JSON string of schema", async () => {
    mockGlobalFetch(catalogRoutes());

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schemaContext).toBe(JSON.stringify(joined()));
  });

  /**
   * #1089 3.4 and E13: a group's readable ranges are the connection's own grants, and a piece
   * can be a single key. The schema keeps them, because the two generators read them off the
   * schema entry, and `schemaContext` is what the AI panels post to the model, so it is the same
   * JSON with the ranges left out.
   */
  test("schemaContext leaves out the readable ranges the schema itself keeps", async () => {
    const ranges: readonly ObjectReadRange[] = [
      { key: "grant-key-a" },
      { prefix: "grant-prefix-b/" },
      { start: "grant-start-c", end: "grant-end-d" },
    ];
    mockGlobalFetch(catalogRoutes([{ ...OBJECTS[0], readRanges: ranges }, OBJECTS[1]]));

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema[0]?.readRanges).toEqual(ranges);
    expect(result.current.schemaContext).toBe(JSON.stringify(joined()));
    expect(result.current.schemaContext).not.toContain("grant-");
  });

  /**
   * A column the provider only inferred from sampled data stays in `schema`, which the human
   * views read, and never reaches `schemaContext`, which the AI panels send to a model.
   */
  test("schemaContext leaves out a column the engine only inferred from sampled data", async () => {
    const sampled = { name: SAMPLED_MARKER, type: "text", nullable: true, isPrimary: false, provenance: "sampled" };
    const details = [{ ...DETAILS[0], columns: [...DETAILS[0].columns, sampled] }, DETAILS[1]];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, [], {}, PG_OBJECT_KINDS, details),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(result.current.schema[0]?.columns.map((column) => column.name)).toContain(SAMPLED_MARKER);
    expect(result.current.schemaContext).not.toContain(SAMPLED_MARKER);
    expect(result.current.schemaContext).toBe(JSON.stringify(joined()));
  });

  // ── isLoadingSchema during fetch ──────────────────────────────────────────

  test("isLoadingSchema is true during fetch, false after", async () => {
    let resolveSchema: ((value: Response) => void) | undefined;
    const schemaPromise = new Promise<Response>((resolve) => {
      resolveSchema = resolve;
    });

    mockGlobalFetch({ "/api/db/provider-meta": providerMeta() });

    const originalMockedFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/objects/inventory")) {
        return schemaPromise;
      }
      return originalMockedFetch(input, init);
    }) as typeof fetch;

    const { result } = renderHook(() => useConnectionManager(true));

    // Start fetching schema
    let fetchPromise: Promise<void>;
    act(() => {
      fetchPromise = openAndRead(result.current, makeConnection());
    });

    // isLoadingSchema should be true while waiting
    expect(result.current.isLoadingSchema).toBe(true);

    // Resolve the schema request
    resolveSchema!(
      new Response(JSON.stringify({ objects: OBJECTS, details: DETAILS }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await act(async () => {
      await fetchPromise!;
    });

    expect(result.current.isLoadingSchema).toBe(false);
  });

  // ── setActiveConnection persists to storage ───────────────────────────────

  test("setActiveConnection persists to storage", async () => {
    mockGlobalFetch({
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    const conn = makeConnection({ id: "new-conn-42" });

    await act(async () => {
      result.current.setActiveConnection(conn);
    });

    await waitFor(() => {
      expect(storage.getActiveConnectionId()).toBe("new-conn-42");
    });
  });

  // ── setConnections updates array ──────────────────────────────────────────

  test("setConnections updates connections array", async () => {
    mockGlobalFetch({});

    const { result } = renderHook(() => useConnectionManager(true));

    const newConns = [makeConnection({ id: "a", name: "Alpha" }), makeConnection({ id: "b", name: "Beta" })];

    act(() => {
      result.current.setConnections(newConns);
    });

    expect(result.current.connections).toHaveLength(2);
    expect(result.current.connections[0].name).toBe("Alpha");
    expect(result.current.connections[1].name).toBe("Beta");
  });

  // ── No connection pulse ───────────────────────────────────────────────

  // The pulse is `useConnectionPulse`'s, which waits for the provider's declaration before it may
  // send anything; a post from here would reach a connection whose compute it wakes and bills.
  test("posts no /api/db/health and reports no pulse of its own", async () => {
    const conn = makeConnection();
    storage.saveConnection(conn);

    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects": { json: { objects: OBJECTS } },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.activeConnection?.id).toBe("conn-1");
    });
    // The read the shell's connection effect issues for the connection it opens.
    await act(async () => {
      await result.current.fetchSchema(result.current.activeConnection!);
    });
    await waitFor(() => {
      expect(result.current.isLoadingSchema).toBe(false);
    });
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/api/db/health"))).toHaveLength(0);
    expect("connectionPulse" in result.current).toBe(false);
  });

  // ── fetchSchema error with non-JSON response ──────────────────────────

  test("fetchSchema handles non-JSON error response", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/provider-meta")) {
        return new Response(JSON.stringify(providerMeta().json), { status: 200 });
      }
      if (url.includes("/api/db/objects/inventory")) {
        return new Response("Internal Server Error", { status: 500 });
      }
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    }) as typeof fetch;

    const { result } = renderHook(() => useConnectionManager(true));

    const conn = makeConnection();
    await act(async () => {
      await openAndRead(result.current, conn);
    });

    expect(result.current.isLoadingSchema).toBe(false);
    expect(mockToastError).toHaveBeenCalled();

    globalThis.fetch = originalFetch;
  });

  // ── fetchSchema with non-Error exception → 'Unknown error' ────────────

  test("fetchSchema with non-Error exception shows Unknown error", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/db/provider-meta")) {
        return new Response(JSON.stringify(providerMeta().json), { status: 200 });
      }
      if (url.includes("/api/db/objects/inventory")) {
        throw "non-error string";
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const { result } = renderHook(() => useConnectionManager(true));

    const conn = makeConnection();
    await act(async () => {
      await openAndRead(result.current, conn);
    });

    expect(result.current.isLoadingSchema).toBe(false);
    expect(schemaErrorToast().textContent).toBe("Unknown error");

    globalThis.fetch = originalFetch;
  });

  // ── No activeConnection ID persistence when connection is null ─────────

  test("does not persist active connection ID when connection is null", async () => {
    mockGlobalFetch({});

    const { result } = renderHook(() => useConnectionManager(true));

    // activeConnection should be null (no saved connections)
    expect(result.current.activeConnection).toBeNull();

    // localStorage should not have active connection id for null
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // setActiveConnectionId is only called when activeConnection is truthy
    // so we verify no ID was persisted
    const savedId = storage.getActiveConnectionId();
    // It might be null or whatever was there before, but no new call should have been made
    expect(result.current.activeConnection).toBeNull();
    expect(savedId).toBeFalsy();
  });

  // ── Managed (seed) connection merging ────────────────────────────────────

  test("fetchSchema for regular connection success shows schema", async () => {
    mockGlobalFetch(catalogRoutes());

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "pg-1" }));
    });

    expect(result.current.schema).toEqual(joined());
    expect(result.current.isLoadingSchema).toBe(false);
  });

  // Server payloads are JSON — createdAt arrives as an ISO string, not a Date.
  const makeManagedConnection = (overrides: Partial<ManagedConnectionPayload> = {}): ManagedConnectionPayload => ({
    id: "srv-1",
    name: "Seeded DB",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    database: "seeded",
    user: "svc",
    password: "pw",
    createdAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  });

  test("merges managed and seed connections from /api/connections/managed", async () => {
    // Existing editable user copy of seed "seed-copy" — must be kept, not re-created.
    storage.saveConnection(makeConnection({ id: "user-copy-1", name: "My Copy", seedId: "seed-copy", managed: false }));

    // Plain user connection unrelated to any seed — must survive the merge.
    storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));

    // Dismiss seed "seed-dismissed" through the public API (deleting a seed copy records the dismissal).
    storage.saveConnection(makeConnection({ id: "dismiss-me", seedId: "seed-dismissed" }));
    storage.deleteConnection("dismiss-me");

    storage.setActiveConnectionId("plain-1");

    mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: {
          connections: [
            makeManagedConnection({ id: "managed-1", managed: true, seedId: "seed-managed" }),
            makeManagedConnection({ id: "seed-new-srv", managed: false, seedId: "seed-new" }),
            makeManagedConnection({ id: "seed-copy-srv", managed: false, seedId: "seed-copy" }),
            makeManagedConnection({ id: "seed-dismissed-srv", managed: false, seedId: "seed-dismissed" }),
          ],
        },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections).toHaveLength(4);
    });

    const ids = result.current.connections.map((c) => c.id);

    // managed:true always comes from the server, createdAt revived as a Date.
    const managed = result.current.connections.find((c) => c.id === "managed-1")!;
    expect(managed.managed).toBe(true);
    expect(managed.createdAt).toBeInstanceOf(Date);

    // A new seed gets an editable local copy persisted to storage.
    const newCopy = result.current.connections.find((c) => c.seedId === "seed-new")!;
    expect(newCopy.managed).toBe(false);
    expect(storage.getConnections().some((c) => c.seedId === "seed-new")).toBe(true);

    // The existing user copy wins over the server version of the same seed.
    expect(ids).toContain("user-copy-1");
    expect(ids).not.toContain("seed-copy-srv");

    // Dismissed seeds are never re-added.
    expect(result.current.connections.some((c) => c.seedId === "seed-dismissed")).toBe(false);

    // The plain user connection survives, and the persisted active ID is honored.
    expect(ids).toContain("plain-1");
    expect(result.current.activeConnection!.id).toBe("plain-1");
  });

  test.each([
    ["turned on", undefined, true],
    ["turned off", true, undefined],
  ])("a stored copy of a seed follows the file where column values were %s", async (_, stored, served) => {
    const copy = { id: "seed:shop", name: "My shop", seedId: "shop", managed: false, agentColumnValues: stored };
    storage.saveConnection(makeConnection(copy));
    const seed = { id: "seed:shop", seedId: "shop", managed: false, host: "moved.internal", agentColumnValues: served };
    mockGlobalFetch({
      "/api/connections/managed": { ok: true, json: { connections: [makeManagedConnection(seed)] } },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => expect(result.current.activeConnection?.id).toBe("seed:shop"));
    // In the storage too, from which the list is read again when a connection is saved or deleted.
    for (const connection of [
      result.current.activeConnection,
      result.current.connections[0],
      storage.getConnections()[0],
    ])
      expect(connection).toMatchObject({ name: "My shop", host: "localhost" });
    expect(result.current.activeConnection?.agentColumnValues).toBe(served);
    expect(result.current.connections[0].agentColumnValues).toBe(served);
    expect(storage.getConnections()[0].agentColumnValues).toBe(served);
  });

  // The rail needs the server's own descriptors, not just the merged list: an
  // editable seed copy is startable by id exactly while it still matches the
  // descriptor it came from, and the merged list has already lost that side.
  test("exposes the seed descriptors the server served, unmerged", async () => {
    const served = makeManagedConnection({ id: "seed-new-srv", managed: false, seedId: "seed-new" });
    mockGlobalFetch({
      "/api/connections/managed": { ok: true, json: { connections: [served] } },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [served] });
    });
    // The server's copy, not the user's: the merged entry is the one that may drift,
    // and it carries the raw `createdAt` string rather than a Date.
    expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [{ ...served, createdAt: served.createdAt }] });
  });

  // An answer that carries no connections is an answer: the server served none. That is
  // what a deployment with no seed file looks like, and it stays LOADED — the empty list
  // is a measurement, not a gap.
  test("serves no descriptors when the endpoint answers with no connections", async () => {
    mockGlobalFetch({
      "/api/connections/managed": { json: {} },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections).toEqual([]);
    });
    expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [] });
  });

  // B37. The endpoint failing is not the endpoint answering "none": one malformed
  // seed-connections.yaml used to reach the browser as an empty list, and everything
  // downstream then reported an absence it had never measured.
  test("holds the seed list as UNREAD when the server says it could not read its own configuration", async () => {
    mockGlobalFetch({
      "/api/connections/managed": {
        status: 500,
        json: { error: "Failed to load managed connections", reason: "seed-config-unreadable" },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.servedSeeds).toEqual({ loaded: false });
    });
  });

  // The other arm: a failure the server did NOT attribute to its seed configuration
  // says nothing about that configuration, so it may not be recorded as one. This is
  // also the shape the platform embed produces, where the route does not exist at all.
  test("a failure the server did not attribute to its seed config leaves the list loaded", async () => {
    mockGlobalFetch({
      "/api/connections/managed": { status: 404, json: { error: "Not found" } },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections).toEqual([]);
    });
    expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [] });
  });

  // A gateway's HTML error page is not a server statement about anything: the body does
  // not parse, so no reason is read from it and the seed list stays a measured empty.
  test("a failure whose body is not JSON attributes nothing", async () => {
    mockGlobalFetch({
      "/api/connections/managed": {
        status: 502,
        text: "<html>Bad Gateway</html>",
        headers: { "content-type": "text/html" },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections).toEqual([]);
    });
    expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [] });
  });

  test("managed merge falls back to the first merged connection when no active ID is persisted", async () => {
    mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: { connections: [makeManagedConnection({ id: "managed-1", managed: true, seedId: "seed-managed" })] },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.activeConnection).not.toBeNull();
    });

    expect(result.current.connections).toHaveLength(1);
    expect(result.current.activeConnection!.id).toBe("managed-1");
  });

  // ── Async seed poll (pendingSeeds) ─────────────────────────────────────────

  // A built-in sample of an engine the bundled catalog serves: LibreDB's, this case's sample until its move into its
  // provider package (#3182), is served by its package.
  const sampleSeed = () =>
    makeManagedConnection({
      id: `seed:${SAMPLE_SEED_ID}`,
      managed: false,
      seedId: SAMPLE_SEED_ID,
      name: "Sample (DuckDB)",
      type: "duckdb",
    });

  const managedCallCount = (fetchMock: ReturnType<typeof mockGlobalFetch>) =>
    fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/connections/managed")).length;

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("polls while a seed is pending and merges the sample when it appears, without a refresh", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
    let managedCalls = 0;
    const fetchMock = mockGlobalFetch({
      "/api/connections/managed": () => {
        managedCalls += 1;
        return managedCalls === 1
          ? { ok: true, json: { connections: [], pendingSeeds: [SAMPLE_SEED_ID] } }
          : { ok: true, json: { connections: [sampleSeed()], pendingSeeds: [] } };
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    try {
      const { result } = renderHook(() => useConnectionManager(true));

      await waitFor(
        () => {
          expect(result.current.connections.some((c) => c.seedId === SAMPLE_SEED_ID)).toBe(true);
        },
        { timeout: 3000 },
      );
      expect(result.current.activeConnection?.seedId).toBe(SAMPLE_SEED_ID);

      // The poll must stop once nothing is pending.
      const callsWhenFound = managedCallCount(fetchMock);
      await sleep(150);
      expect(managedCallCount(fetchMock)).toBe(callsWhenFound);
    } finally {
      delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    }
  });

  test("a sample that lands mid-poll joins the list without taking over the connection already in use", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
    const inUse = makeManagedConnection({ id: "managed-1", managed: true, seedId: "seed-managed" });
    let managedCalls = 0;
    mockGlobalFetch({
      "/api/connections/managed": () => {
        managedCalls += 1;
        return managedCalls === 1
          ? { ok: true, json: { connections: [inUse], pendingSeeds: [SAMPLE_SEED_ID] } }
          : { ok: true, json: { connections: [sampleSeed(), inUse], pendingSeeds: [] } };
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    try {
      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("managed-1");
      });

      await waitFor(
        () => {
          expect(result.current.connections.some((c) => c.seedId === SAMPLE_SEED_ID)).toBe(true);
        },
        { timeout: 3000 },
      );
      expect(result.current.activeConnection?.id).toBe("managed-1");
    } finally {
      delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    }
  });

  test("a transient HTTP failure mid-poll does not stop the poll before the sample appears", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
    let managedCalls = 0;
    mockGlobalFetch({
      "/api/connections/managed": () => {
        managedCalls += 1;
        if (managedCalls === 1) return { ok: true, json: { connections: [], pendingSeeds: [SAMPLE_SEED_ID] } };
        if (managedCalls === 2) return { status: 503, json: { error: "warming up" } };
        return { ok: true, json: { connections: [sampleSeed()], pendingSeeds: [] } };
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    try {
      const { result } = renderHook(() => useConnectionManager(true));

      // The 503 on tick 1 must NOT be read as "nothing pending" — the poll
      // keeps going and the sample lands on the next successful tick.
      await waitFor(
        () => {
          expect(result.current.connections.some((c) => c.seedId === SAMPLE_SEED_ID)).toBe(true);
        },
        { timeout: 3000 },
      );
      expect(managedCalls).toBeGreaterThanOrEqual(3);
    } finally {
      delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    }
  });

  test("does not poll when the managed response has no pending seeds", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
    const fetchMock = mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: { connections: [makeManagedConnection({ id: "managed-1", managed: true, seedId: "seed-managed" })] },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    try {
      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(1);
      });

      await sleep(150);
      expect(managedCallCount(fetchMock)).toBe(1);
    } finally {
      delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    }
  });

  // An entry whose type names no provider is listed managed whatever the file says (FND-1), so the dismissal a user
  // recorded by deleting their copy of it is kept while it is listed so: it would otherwise come back as an
  // Unavailable row the user cannot delete. A dismissed seed the operator lists managed with a known type is kept.
  test("skips a dismissed seed listed managed because its type names no provider", async () => {
    storage.saveConnection(makeConnection({ id: "dismiss-me", seedId: "seed-dismissed" }));
    storage.deleteConnection("dismiss-me");
    storage.saveConnection(makeConnection({ id: "dismiss-known", seedId: "seed-dismissed-known" }));
    storage.deleteConnection("dismiss-known");

    mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: {
          connections: [
            makeManagedConnection({
              id: "seed:seed-dismissed",
              managed: true,
              seedId: "seed-dismissed",
              type: "acmefoo" as never,
            }),
            makeManagedConnection({
              id: "seed:seed-kept",
              managed: true,
              seedId: "seed-kept",
              type: "acmefoo" as never,
            }),
            makeManagedConnection({
              id: "seed:seed-dismissed-known",
              managed: true,
              seedId: "seed-dismissed-known",
              type: "postgres",
            }),
          ],
        },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:seed-kept", "seed:seed-dismissed-known"]);
    });
  });

  test("does not poll for a seed the user has dismissed", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
    // Deleting a seed copy records the dismissal.
    storage.saveConnection(makeConnection({ id: "dismiss-me", seedId: SAMPLE_SEED_ID }));
    storage.deleteConnection("dismiss-me");

    const fetchMock = mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: { connections: [], pendingSeeds: [SAMPLE_SEED_ID] },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    try {
      renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBe(1);
      });

      await sleep(150);
      expect(managedCallCount(fetchMock)).toBe(1);
    } finally {
      delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    }
  });

  test("stops polling after the attempt budget even if the seed never appears", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "5";
    const fetchMock = mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: { connections: [], pendingSeeds: [SAMPLE_SEED_ID] },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    try {
      renderHook(() => useConnectionManager(true));

      // 1 initial fetch + at most 30 poll attempts.
      await sleep(500);
      const after = managedCallCount(fetchMock);
      expect(after).toBeGreaterThan(1);
      expect(after).toBeLessThanOrEqual(31);
      await sleep(100);
      expect(managedCallCount(fetchMock)).toBe(after);
    } finally {
      delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    }
  });

  test("clears the seed poll on unmount", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
    const fetchMock = mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: { connections: [], pendingSeeds: [SAMPLE_SEED_ID] },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    try {
      const { unmount } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBeGreaterThanOrEqual(1);
      });
      unmount();

      const atUnmount = managedCallCount(fetchMock);
      await sleep(150);
      expect(managedCallCount(fetchMock)).toBe(atUnmount);
    } finally {
      delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    }
  });

  // ── Initialization failure is logged, never thrown ────────────────────────

  test("logs a warning when connection initialization fails", async () => {
    mockGlobalFetch({});

    const getConnectionsSpy = spyOn(storage, "getConnections").mockImplementation(() => {
      throw new Error("storage exploded");
    });
    const warnSpy = spyOn(logger, "warn");

    try {
      const { result } = renderHook(() => useConnectionManager(true));

      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith("Connection initialization failed", {
          route: "use-connection-manager",
          error: "storage exploded",
        });
      });

      // The hook stays usable with empty state — the rejection never escapes.
      expect(result.current.connections).toEqual([]);
      expect(result.current.activeConnection).toBeNull();
    } finally {
      getConnectionsSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
  // ── Managed refresh interval (#1502) ──────────────────────────────────────

  describe("managed refresh interval", () => {
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
    });

    test("follows the server's cacheHint above the floor", () => {
      expect(managedRefreshIntervalMs(12000)).toBe(12000);
    });

    test("never refreshes faster than the floor, which defaults to five seconds", () => {
      expect(MANAGED_REFRESH_DEFAULT_FLOOR_MS).toBe(5000);
      expect(managedRefreshIntervalMs(null)).toBe(5000);
      expect(managedRefreshIntervalMs(1000)).toBe(5000);
      expect(managedRefreshIntervalMs(0)).toBe(5000);
    });

    test("never waits longer than the cap", () => {
      expect(MANAGED_REFRESH_MAX_MS).toBe(60000);
      expect(managedRefreshIntervalMs(600000)).toBe(60000);
    });

    test("NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS moves the floor, and the cap still holds", () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      expect(managedRefreshIntervalMs(null)).toBe(25);
      expect(managedRefreshIntervalMs(40)).toBe(40);
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "90000";
      expect(managedRefreshIntervalMs(null)).toBe(60000);
    });

    test("a floor that is not a number falls back to the default", () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "soon";
      expect(managedRefreshIntervalMs(null)).toBe(5000);
    });
  });
  // ── Managed connection refresh (#1502) ────────────────────────────────────

  const firstManaged = () =>
    makeManagedConnection({ id: "managed-1", managed: true, seedId: "seed-1", name: "First DB" });
  const secondManaged = () =>
    makeManagedConnection({ id: "managed-2", managed: true, seedId: "seed-2", name: "Second DB" });
  const healthy = { ok: true, json: { status: "healthy" } };
  const focusWindow = () => {
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
  };
  const announceVisibility = () => {
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };
  /** happy-dom always reports "visible"; an own accessor shadows its prototype getter until removed. */
  const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  };

  describe("managed connection refresh", () => {
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
      Reflect.deleteProperty(document, "visibilityState");
    });

    test("a new managed connection appears when the window regains focus", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      let managedCalls = 0;
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return {
            ok: true,
            json: { connections: managedCalls === 1 ? [firstManaged()] : [firstManaged(), secondManaged()] },
          };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(1);
      });

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["managed-1", "managed-2"]);
      });
      expect(managedCallCount(fetchMock)).toBe(2);
    });

    test("a new managed connection appears on the interval, with no event at all", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return { ok: true, json: { connections: managedCalls === 1 ? [] : [firstManaged()] } };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(
        () => {
          expect(result.current.connections.map((c) => c.id)).toEqual(["managed-1"]);
        },
        { timeout: 3000 },
      );
      expect(result.current.activeConnection?.id).toBe("managed-1");
    });

    test("the interval follows the server's cacheHint when it is above the floor", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": { ok: true, json: { connections: [firstManaged()], cacheHint: 60000 } },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(1);
      });

      await sleep(200);
      expect(managedCallCount(fetchMock)).toBe(1);
    });

    test("the document becoming visible refreshes at once, and becoming hidden does not", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      let managedCalls = 0;
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return {
            ok: true,
            json: { connections: managedCalls === 1 ? [firstManaged()] : [firstManaged(), secondManaged()] },
          };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(1);
      });

      setVisibility("hidden");
      announceVisibility();
      await sleep(50);
      expect(managedCallCount(fetchMock)).toBe(1);

      setVisibility("visible");
      announceVisibility();
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["managed-1", "managed-2"]);
      });
      expect(managedCallCount(fetchMock)).toBe(2);
    });

    test("nothing is fetched while the tab is hidden, and the interval resumes once it is visible", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": { ok: true, json: { connections: [firstManaged()] } },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(1);
      });

      setVisibility("hidden");
      await sleep(50);
      const hiddenCount = managedCallCount(fetchMock);
      await sleep(200);
      expect(managedCallCount(fetchMock)).toBe(hiddenCount);
      focusWindow();
      await sleep(50);
      expect(managedCallCount(fetchMock)).toBe(hiddenCount);

      setVisibility("visible");
      await waitFor(
        () => {
          expect(managedCallCount(fetchMock)).toBeGreaterThan(hiddenCount);
        },
        { timeout: 3000 },
      );
    });

    test("a refresh in flight absorbs further triggers until it answers", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = () => resolve();
      });
      let managedCalls = 0;
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": async () => {
          managedCalls += 1;
          const connections = managedCalls === 1 ? [firstManaged()] : [firstManaged(), secondManaged()];
          if (managedCalls === 2) await held;
          return { ok: true, json: { connections } };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(1);
      });

      focusWindow();
      focusWindow();
      focusWindow();
      await sleep(50);
      expect(managedCallCount(fetchMock)).toBe(2);

      release();
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(2);
      });
      focusWindow();
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBe(3);
      });
    });

    test("nothing is fetched before storage is ready", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": { ok: true, json: { connections: [firstManaged()] } },
        "/api/db/health": healthy,
      });

      renderHook(() => useConnectionManager(false));
      focusWindow();
      announceVisibility();
      await sleep(150);
      expect(managedCallCount(fetchMock)).toBe(0);
    });

    test("no refresh starts after an initial fetch that answered non-OK", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": { status: 503, json: { error: "warming up" } },
        "/api/db/health": healthy,
      });

      renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBe(1);
      });
      await sleep(150);
      focusWindow();
      await sleep(50);
      expect(managedCallCount(fetchMock)).toBe(1);
    });

    test("no refresh starts after an initial fetch that threw", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": () => {
          throw new Error("offline");
        },
        "/api/db/health": healthy,
      });

      renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBe(1);
      });
      await sleep(150);
      focusWindow();
      await sleep(50);
      expect(managedCallCount(fetchMock)).toBe(1);
    });

    test("a failed refresh changes nothing, served seeds included", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      const debugSpy = spyOn(logger, "debug").mockImplementation(() => {});
      let managedCalls = 0;
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          if (managedCalls === 1) return { ok: true, json: { connections: [firstManaged()] } };
          if (managedCalls === 2) {
            return {
              status: 500,
              json: { error: "Failed to load managed connections", reason: SEED_CONFIG_UNREADABLE_REASON },
            };
          }
          throw new Error("network down");
        },
        "/api/db/health": healthy,
      });

      try {
        const { result } = renderHook(() => useConnectionManager(true));
        await waitFor(() => {
          expect(result.current.connections).toHaveLength(1);
        });
        const before = result.current.connections;

        // A non-OK answer, attributed to the seed configuration: a quiet refresh never records that
        // (only the initial load and the pending-seed poll may), so the served seeds stay loaded and the
        // list stays the same object.
        focusWindow();
        await waitFor(() => {
          expect(managedCallCount(fetchMock)).toBe(2);
        });
        await sleep(50);
        expect(result.current.connections).toBe(before);
        expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [firstManaged()] });

        // A rejected request: logged, nothing else.
        focusWindow();
        await waitFor(() => {
          expect(debugSpy).toHaveBeenCalledWith("Managed connection refresh failed", {
            route: "use-connection-manager",
            error: "network down",
          });
        });
        expect(result.current.connections).toBe(before);
        expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [firstManaged()] });
      } finally {
        debugSpy.mockRestore();
      }
    });

    test("unmount removes the focus and visibility listeners and the timer", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "25";
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": { ok: true, json: { connections: [firstManaged()] } },
        "/api/db/health": healthy,
      });

      const { result, unmount } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(1);
      });
      unmount();

      const atUnmount = managedCallCount(fetchMock);
      await sleep(150);
      focusWindow();
      announceVisibility();
      await sleep(50);
      expect(managedCallCount(fetchMock)).toBe(atUnmount);
    });
  });
  describe("managed connection withdrawal", () => {
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
    });

    test("an empty managed list withdraws the managed entries and leaves only the user's own", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return { ok: true, json: { connections: managedCalls === 1 ? [firstManaged()] : [] } };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["managed-1", "plain-1"]);
      });
      expect(result.current.activeConnection?.id).toBe("managed-1");

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["plain-1"]);
      });
      expect(result.current.activeConnection?.id).toBe("plain-1");
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
      expect(mockToastSuccess).toHaveBeenCalledWith("Connection removed", {
        description: "First DB is no longer available.",
      });
    });

    test("the active connection keeps its object identity while it is still listed", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return {
            ok: true,
            json: { connections: managedCalls === 1 ? [firstManaged()] : [firstManaged(), secondManaged()] },
          };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("managed-1");
      });
      const activeBefore = result.current.activeConnection;

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections).toHaveLength(2);
      });
      // A new object for the same id would reset the transaction, discard edits and re-read
      // the schema in Studio's connection-change effect.
      expect(result.current.activeConnection).toBe(activeBefore);
      // The list carries that same object: every way of picking a connection passes the list's entry to
      // setActiveConnection, so a fresh copy there would re-run Studio's effect on a click on the open one.
      expect(result.current.connections.find((c) => c.id === "managed-1")).toBe(
        result.current.activeConnection ?? undefined,
      );
      expect(mockToastSuccess).not.toHaveBeenCalled();
    });

    test("the user's own active connection stays the list's entry after a refresh with no managed connection", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": { ok: true, json: { connections: [] } },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      const activeBefore = result.current.activeConnection;
      const listBefore = result.current.connections;

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections).not.toBe(listBefore);
      });
      expect(managedCallCount(fetchMock)).toBe(2);
      expect(result.current.activeConnection).toBe(activeBefore);
      expect(result.current.connections.find((c) => c.id === "plain-1")).toBe(
        result.current.activeConnection ?? undefined,
      );
    });

    test("a withdrawn active connection falls back to the first remaining one with exactly one notice", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.setActiveConnectionId("managed-2");
      let managedCalls = 0;
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return {
            ok: true,
            json: { connections: managedCalls === 1 ? [firstManaged(), secondManaged()] : [firstManaged()] },
          };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("managed-2");
      });

      focusWindow();
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("managed-1");
      });
      expect(result.current.connections.map((c) => c.id)).toEqual(["managed-1"]);
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
      expect(mockToastSuccess).toHaveBeenCalledWith("Connection removed", {
        description: "Second DB is no longer available.",
      });

      // The next refresh finds the new active connection listed and says nothing more.
      focusWindow();
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBe(3);
      });
      await sleep(50);
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    });

    test("withdrawing the last connection leaves none active, with exactly one notice", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      let managedCalls = 0;
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return { ok: true, json: { connections: managedCalls === 1 ? [firstManaged()] : [] } };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("managed-1");
      });

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections).toEqual([]);
      });
      expect(result.current.activeConnection).toBeNull();
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
      expect(mockToastSuccess).toHaveBeenCalledWith("Connection removed", {
        description: "First DB is no longer available.",
      });

      // Two more refreshes find nothing to withdraw and say nothing more.
      focusWindow();
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBe(3);
      });
      focusWindow();
      await waitFor(() => {
        expect(managedCallCount(fetchMock)).toBe(4);
      });
      await sleep(50);
      expect(result.current.activeConnection).toBeNull();
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    });

    test("withdrawing another connection keeps the active one, wherever it sits in the list, with no notice", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      storage.setActiveConnectionId("plain-1");
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return {
            ok: true,
            json: { connections: managedCalls === 1 ? [firstManaged(), secondManaged()] : [firstManaged()] },
          };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      const activeBefore = result.current.activeConnection;

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["managed-1", "plain-1"]);
      });
      expect(result.current.activeConnection).toBe(activeBefore);
      expect(mockToastSuccess).not.toHaveBeenCalled();
    });
  });

  // ALLOW_CUSTOM_CONNECTIONS off (contract A3.4): the refresh keeps, falls back to and makes active
  // only a connection the policy view lists, so it never opens one the server refuses.
  describe("managed connection refresh under the custom connections policy", () => {
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
    });

    // Seeds as the route lists them, in the `seed:` namespace the policy keeps.
    const ordersSeed = () =>
      makeManagedConnection({ id: "seed:orders", managed: true, seedId: "orders", name: "Orders" });
    const billingSeed = () =>
      makeManagedConnection({ id: "seed:billing", managed: true, seedId: "billing", name: "Billing" });
    const refusingPolicy = { ok: true, json: { customConnections: false } };
    const sandboxCopy = () =>
      makeConnection({ id: "seed:sandbox", seedId: "sandbox", name: "Sandbox copy", managed: false });

    test("a refresh lists the seeds it finds and keeps the user's own connections stored but hidden", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/policy": refusingPolicy,
        "/api/connections/managed": () => {
          managedCalls += 1;
          return {
            ok: true,
            json: { connections: managedCalls === 1 ? [ordersSeed()] : [ordersSeed(), billingSeed()] },
          };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:orders");
      });
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:orders"]);
      const active = result.current.activeConnection;

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["seed:orders", "seed:billing"]);
      });
      expect(result.current.activeConnection).toBe(active);
      expect(storage.getConnections().map((c) => c.id)).toEqual(["plain-1"]);
      expect(mockToastSuccess).not.toHaveBeenCalled();
    });

    test("a withdrawn active seed falls back to the first remaining connection the policy shows, never to a hidden one", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      // Stored first, so it heads the user's own list that the empty answer leaves.
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      storage.saveConnection(sandboxCopy());
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/policy": refusingPolicy,
        "/api/connections/managed": () => {
          managedCalls += 1;
          return { ok: true, json: { connections: managedCalls === 1 ? [ordersSeed()] : [] } };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:orders");
      });

      focusWindow();
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:sandbox");
      });
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:sandbox"]);
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
      expect(mockToastSuccess).toHaveBeenCalledWith("Connection removed", {
        description: "Orders is no longer available.",
      });
      expect(storage.getConnections().map((c) => c.id)).toEqual(["plain-1", "seed:sandbox"]);
    });

    test("a hidden connection made active counts as none, so a refresh makes the first connection the policy shows active", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      const own = makeConnection({ id: "plain-1", name: "Plain" });
      storage.saveConnection(own);
      mockGlobalFetch({
        "/api/connections/policy": refusingPolicy,
        "/api/connections/managed": { ok: true, json: { connections: [ordersSeed()] } },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:orders");
      });

      // The shell can still hand over a connection the policy hides, from a dialog opened before
      // the policy answered; the raw state then holds it while the view reports none.
      act(() => {
        result.current.setActiveConnection(own);
      });
      expect(result.current.activeConnection).toBeNull();

      focusWindow();
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:orders");
      });
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:orders"]);
      expect(mockToastSuccess).not.toHaveBeenCalled();
    });

    test("with nothing active, a refresh makes the first connection the policy shows active, never a hidden one", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      mockGlobalFetch({
        "/api/connections/policy": refusingPolicy,
        "/api/connections/managed": { ok: true, json: { connections: [] } },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      // The first load answered, so the refresh is listening, and it found nothing the policy shows.
      await waitFor(() => {
        expect(result.current.servedSeeds).toEqual({ loaded: true, seeds: [] });
      });
      expect(result.current.connections).toEqual([]);
      expect(result.current.activeConnection).toBeNull();

      // An unmanaged seed's copy reaches storage behind the hidden connection, so the user's own
      // list the next empty answer leaves is [plain-1, seed:sandbox].
      storage.saveConnection(sandboxCopy());
      focusWindow();
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:sandbox");
      });
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:sandbox"]);
      expect(mockToastSuccess).not.toHaveBeenCalled();
    });
  });

  describe("managed connection refresh and the open editor", () => {
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
    });

    // Studio's connection-change effect resets the transaction, discards pending edits and reads
    // the schema again whenever the active connection's object changes (src/components/Studio.tsx),
    // and the tab manager reloads its tabs whenever that connection's id changes
    // (src/hooks/use-tab-manager.ts), so a refresh that changes nothing, or fails, has to hand back
    // the same active object.
    test("a refresh that changes nothing, or fails, leaves the open connection, its tabs and the user's own connections as they were, and says nothing", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      const debugSpy = spyOn(logger, "debug").mockImplementation(() => {});
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      // The route stamps createdAt afresh on every request, so an unchanged list still differs there.
      const unchanged = { ...firstManaged(), createdAt: "2026-01-02T00:00:05.000Z" };
      let managedCalls = 0;
      const fetchMock = mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          if (managedCalls === 1) return { ok: true, json: { connections: [firstManaged()] } };
          if (managedCalls === 2) return { ok: true, json: { connections: [unchanged] } };
          if (managedCalls === 3) return { status: 503, json: { error: "warming up" } };
          if (managedCalls === 4) {
            return {
              status: 500,
              json: { error: "Failed to load managed connections", reason: SEED_CONFIG_UNREADABLE_REASON },
            };
          }
          throw new Error("network down");
        },
        "/api/db/health": healthy,
      });

      try {
        const { result } = renderHook(() => {
          const conn = useConnectionManager(true);
          const tabs = useTabManager({
            activeConnection: conn.activeConnection,
            metadata: null,
            schema: conn.schema,
            persistWorkspace: true,
          });
          return { conn, tabs };
        });
        await waitFor(() => {
          expect(result.current.conn.activeConnection?.id).toBe("managed-1");
        });
        act(() => result.current.tabs.addTab());
        act(() => result.current.tabs.updateCurrentTab({ query: "SELECT 1" }));
        const { tabs, activeTabId } = result.current.tabs;
        const active = result.current.conn.activeConnection;
        const stored = storage.getConnections();
        expect(tabs).toHaveLength(2);

        const refreshAndSettle = async (calls: number) => {
          focusWindow();
          await waitFor(() => {
            expect(managedCallCount(fetchMock)).toBe(calls);
          });
          await sleep(50);
        };
        // One unchanged answer, then three failures in a row: a non-OK answer, one the server
        // blames on its seed configuration, and a request that fails outright.
        await refreshAndSettle(2);
        await refreshAndSettle(3);
        await refreshAndSettle(4);
        await refreshAndSettle(5);

        expect(result.current.conn.activeConnection).toBe(active);
        // The list hands the same object to whatever picks the connection again.
        expect(active).toBe(result.current.conn.connections[0]);
        expect(result.current.conn.connections.map((c) => c.id)).toEqual(["managed-1", "plain-1"]);
        expect(result.current.conn.servedSeeds).toEqual({ loaded: true, seeds: [unchanged] });
        expect(storage.getConnections()).toEqual(stored);
        expect(storage.getActiveConnectionId()).toBe("managed-1");
        expect(result.current.tabs.tabs).toBe(tabs);
        expect(result.current.tabs.activeTabId).toBe(activeTabId);
        expect(result.current.tabs.currentTab.query).toBe("SELECT 1");
        expect(mockToastSuccess).not.toHaveBeenCalled();
        expect(mockToastError).not.toHaveBeenCalled();
      } finally {
        debugSpy.mockRestore();
      }
    });
  });

  // The engines the page's catalog serves decide availability, legacy or package alike: a connection of a served
  // package engine is opened like any other, and one of an engine only refused packages name is listed and refused.
  describe("a connection of an engine the served catalog names", () => {
    const planted = plantedClientCatalog(["acmebrowse"], ["acmegone"]).client;
    const served = () =>
      ({
        ...makeConnection({ id: "served-1", name: "Acme Browse" }),
        type: "acmebrowse",
      }) as unknown as DatabaseConnection;
    const gone = () =>
      ({
        ...makeConnection({ id: "gone-1", name: "Acme Gone" }),
        type: "acmegone",
      }) as unknown as DatabaseConnection;

    test("a connection of a served package engine is available and activated", async () => {
      storage.saveConnection(served());
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true), { catalog: planted });
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("served-1");
      });
      let selected: boolean | undefined;
      act(() => {
        selected = result.current.setActiveConnection(result.current.activeConnection);
      });
      expect(selected).toBe(true);
      expect(result.current.activeConnection?.id).toBe("served-1");
      expect(mockToastError).not.toHaveBeenCalledWith("Connection unavailable", expect.anything());
    });

    test("a saved active id naming a connection of a served package engine opens it", async () => {
      storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
      storage.saveConnection(served());
      storage.setActiveConnectionId("served-1");
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true), { catalog: planted });
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("served-1");
      });
      expect(mockToastError).not.toHaveBeenCalled();
    });

    test("a connection of an engine not in use is listed, never activated, and its pick says so under its own title", async () => {
      const idle = {
        ...makeConnection({ id: "idle-1", name: "Events" }),
        type: IDLE.id,
      } as unknown as DatabaseConnection;
      storage.saveConnection(idle);
      storage.setActiveConnectionId("idle-1");
      mockGlobalFetch({ "/api/db/health": healthy });
      const notice = [IDLE_TITLE, { description: `Events: ${IDLE_SENTENCE}` }] as const;

      const { result } = renderHook(() => useConnectionManager(true), { catalog: withNotInUse(planted) });
      await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(...notice));
      expect(result.current.activeConnection).toBeNull();
      let selected: boolean | undefined;
      act(() => {
        selected = result.current.setActiveConnection(result.current.connections[0]);
      });
      expect(selected).toBe(false);
      expect(mockToastError).toHaveBeenLastCalledWith(...notice);
      expect(result.current.connections.map((c) => c.id)).toEqual(["idle-1"]);
    });

    test("a connection of an engine only refused packages name is listed, never activated, and its pick names the refusal codes and no package", async () => {
      storage.saveConnection(gone());
      storage.setActiveConnectionId("gone-1");
      mockGlobalFetch({ "/api/db/health": healthy });
      const sentence = unavailableTypeSentence("acmegone", [PLANTED_REFUSAL_CODE]);

      const { result } = renderHook(() => useConnectionManager(true), { catalog: planted });
      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
          description: `Acme Gone: ${sentence}`,
        });
      });
      expect(result.current.activeConnection).toBeNull();
      expect(result.current.connections.map((c) => c.id)).toEqual(["gone-1"]);

      const target = result.current.connections.find((c) => c.id === "gone-1");
      let selected: boolean | undefined;
      act(() => {
        selected = result.current.setActiveConnection(target ?? null);
      });
      expect(selected).toBe(false);
      expect(result.current.activeConnection).toBeNull();
      expect(mockToastError).toHaveBeenLastCalledWith("Connection unavailable", {
        description: `Acme Gone: ${sentence}`,
      });
      expect(sentence).toContain(PLANTED_REFUSAL_CODE);
      expect(sentence).not.toContain("acme-refused-");
    });

    describe("in the managed list", () => {
      const servedSeed = (seedId: string) =>
        makeManagedConnection({
          id: `seed:${seedId}`,
          name: "Acme Browse",
          managed: true,
          seedId,
          type: "acmebrowse" as never,
        });

      afterEach(() => {
        delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
        delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
      });

      // A dismissal is dropped only for a seed listed managed because no provider serves its type: a served package
      // engine's seed the operator lists managed is listed like a bundled one.
      test("a dismissed seed of a served package engine listed managed stays listed", async () => {
        storage.saveConnection(makeConnection({ id: "dismiss-served", seedId: "seed-served" }));
        storage.deleteConnection("dismiss-served");
        expect(storage.getDismissedSeeds()).toContain("seed-served");
        mockGlobalFetch({
          "/api/connections/managed": { ok: true, json: { connections: [servedSeed("seed-served")] } },
          "/api/db/health": healthy,
        });

        const { result } = renderHook(() => useConnectionManager(true), { catalog: planted });
        await waitFor(() => {
          expect(result.current.activeConnection?.id).toBe("seed:seed-served");
        });
        expect(result.current.connections.map((c) => c.id)).toEqual(["seed:seed-served"]);
      });

      test("the pending-seed poll makes a seed of a served package engine active when nothing is", async () => {
        process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
        let managedCalls = 0;
        mockGlobalFetch({
          "/api/connections/managed": () => {
            managedCalls += 1;
            return managedCalls === 1
              ? { ok: true, json: { connections: [], pendingSeeds: ["acme-sample"] } }
              : { ok: true, json: { connections: [servedSeed("acme-sample")], pendingSeeds: [] } };
          },
          "/api/db/health": healthy,
        });

        const { result } = renderHook(() => useConnectionManager(true), { catalog: planted });
        await waitFor(
          () => {
            expect(result.current.connections.map((c) => c.id)).toEqual(["seed:acme-sample"]);
          },
          { timeout: 3000 },
        );
        await waitFor(() => {
          expect(result.current.activeConnection?.id).toBe("seed:acme-sample");
        });
        expect(mockToastError).not.toHaveBeenCalled();
      });

      // The refresh keeps the active object while its refreshed record is available, and the list carries that same
      // object, so nothing downstream resets: the same holds for a served package engine as for a bundled one.
      test("a managed refresh keeps the active connection of a served package engine, as the same object, and says nothing", async () => {
        process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
        storage.saveConnection(makeConnection({ id: "plain-1", name: "Plain" }));
        let managedCalls = 0;
        mockGlobalFetch({
          "/api/connections/managed": () => {
            managedCalls += 1;
            return { ok: true, json: { connections: [servedSeed("acme-live")] } };
          },
          "/api/db/health": healthy,
        });

        const { result } = renderHook(() => useConnectionManager(true), { catalog: planted });
        await waitFor(() => {
          expect(result.current.activeConnection?.id).toBe("seed:acme-live");
        });
        const active = result.current.activeConnection;

        focusWindow();
        await waitFor(() => {
          expect(managedCalls).toBe(2);
        });
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(result.current.activeConnection).toBe(active);
        expect(result.current.connections.find((c) => c.id === "seed:acme-live")).toBe(active ?? undefined);
        expect(mockToastError).not.toHaveBeenCalled();
        expect(mockToastSuccess).not.toHaveBeenCalled();
      });
    });
  });

  // FND-1: a stored connection whose type names no provider is listed, never made active, and a pick of it is refused
  // by name. The record in storage stays as it was saved.
  describe("a connection whose type names no provider", () => {
    const unknown = () =>
      ({
        ...makeConnection({ id: "unknown-1", name: "Acme Store" }),
        type: "acmefoo",
      }) as unknown as DatabaseConnection;
    const plain = () => makeConnection({ id: "plain-1", name: "Plain" });
    const storedUnknown = () => storage.getConnections().find((c) => c.id === "unknown-1");

    afterEach(() => {
      delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
    });

    test("the first load makes the first available connection active, not the unknown one", async () => {
      storage.saveConnection(unknown());
      storage.saveConnection(plain());
      const before = storedUnknown();
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      expect(result.current.connections.map((c) => c.id)).toEqual(["unknown-1", "plain-1"]);
      expect(storedUnknown()).toEqual(before);
    });

    test("a saved active id naming the unknown connection is refused by name, and the first available one opens", async () => {
      storage.saveConnection(unknown());
      storage.saveConnection(plain());
      storage.setActiveConnectionId("unknown-1");
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      // The connection the reader had open last time is not replaced in silence.
      expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
        description: `Acme Store: ${unknownTypeSentence("acmefoo")}`,
      });
      expect(mockToastError).toHaveBeenCalledTimes(1);
    });

    test("a saved active id naming the unknown connection is refused by name when nothing else is available", async () => {
      storage.saveConnection(unknown());
      storage.setActiveConnectionId("unknown-1");
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
          description: `Acme Store: ${unknownTypeSentence("acmefoo")}`,
        });
      });
      expect(mockToastError).toHaveBeenCalledTimes(1);
      expect(result.current.activeConnection).toBeNull();
      expect(storage.getActiveConnectionId()).toBe("unknown-1");
    });

    test("a saved active id naming nothing listed opens the first available one with no toast", async () => {
      storage.saveConnection(plain());
      storage.setActiveConnectionId("gone-1");
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      expect(mockToastError).not.toHaveBeenCalled();
    });

    test("a pick of the unknown connection is refused by name and changes nothing", async () => {
      storage.saveConnection(unknown());
      storage.saveConnection(plain());
      const before = storedUnknown();
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      const active = result.current.activeConnection;
      // A pick of the available connection first, so it is used: a refused pick must not move the used id.
      act(() => {
        result.current.setActiveConnection(active);
      });
      expect(result.current.activeAwaitsUse).toBe(false);
      const target = result.current.connections.find((c) => c.id === "unknown-1");
      expect(target).toBeDefined();

      let selected: boolean | undefined;
      act(() => {
        selected = result.current.setActiveConnection(target ?? null);
      });

      expect(selected).toBe(false);
      expect(result.current.activeConnection).toBe(active);
      expect(result.current.activeAwaitsUse).toBe(false);
      expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
        description: `Acme Store: ${unknownTypeSentence("acmefoo")}`,
      });
      expect(storage.getActiveConnectionId()).toBe("plain-1");
      expect(storedUnknown()).toEqual(before);
    });

    test("a pick of an available connection answers that it selected", async () => {
      storage.saveConnection(plain());
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });

      const target = result.current.connections.find((c) => c.id === "plain-1");
      expect(target).toBeDefined();
      let selected: boolean | undefined;
      act(() => {
        selected = result.current.setActiveConnection(target ?? null);
      });
      expect(selected).toBe(true);
      expect(result.current.activeConnection?.id).toBe("plain-1");

      act(() => {
        selected = result.current.setActiveConnection(null);
      });
      expect(selected).toBe(true);
      expect(result.current.activeConnection).toBeNull();
    });

    test("a pick of a connection with no name and no type is refused as this connection", async () => {
      const nameless = { id: "nameless-1", createdAt: new Date("2026-01-01") } as unknown as DatabaseConnection;
      storage.saveConnection(nameless);
      storage.saveConnection(plain());
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      const target = result.current.connections.find((c) => c.id === "nameless-1");
      act(() => {
        result.current.setActiveConnection(target ?? null);
      });
      expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
        description: `This connection: ${ABSENT_TYPE_SENTENCE}`,
      });
    });

    test("a pick of a connection with an empty name is refused as this connection", async () => {
      storage.saveConnection({ ...unknown(), name: "" });
      storage.saveConnection(plain());
      mockGlobalFetch({ "/api/db/health": healthy });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      const target = result.current.connections.find((c) => c.id === "unknown-1");
      act(() => {
        result.current.setActiveConnection(target ?? null);
      });
      expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
        description: `This connection: ${unknownTypeSentence("acmefoo")}`,
      });
    });

    test("a managed refresh that withdraws the active seed falls back past the unknown connection", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(unknown());
      storage.saveConnection(plain());
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return { ok: true, json: { connections: managedCalls === 1 ? [firstManaged()] : [] } };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("managed-1");
      });

      focusWindow();
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["unknown-1", "plain-1"]);
      });
      expect(result.current.activeConnection?.id).toBe("plain-1");
    });

    // A seed entry whose type names no provider is listed by the server as a managed connection of that type (FND-1):
    // the browser lists it, draws it Unavailable from its type, never opens it and never stores a copy of it.
    test("a managed seed whose type names no provider is listed, never made active and never stored", async () => {
      const acme = makeManagedConnection({
        id: "seed:acme",
        name: "Acme Store",
        type: "acmefoo",
        managed: true,
        seedId: "acme",
        host: undefined,
        port: undefined,
        database: undefined,
        user: undefined,
        password: undefined,
      } as unknown as Partial<ManagedConnectionPayload>);
      const pg = makeManagedConnection({ id: "seed:pg", name: "PG", managed: true, seedId: "pg" });
      mockGlobalFetch({
        "/api/connections/managed": { ok: true, json: { connections: [acme, pg] } },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:pg");
      });
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:acme", "seed:pg"]);
      expect(storage.getConnections()).toEqual([]);
      expect(mockToastError).not.toHaveBeenCalled();
    });

    test("a refresh that finds the active seed's type names no provider moves to the first available connection and says why by name", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(plain());
      const pg = makeManagedConnection({ id: "seed:pg", name: "PG", managed: true, seedId: "pg" });
      let managedCalls = 0;
      mockGlobalFetch({
        "/api/connections/managed": () => {
          managedCalls += 1;
          return {
            ok: true,
            json: { connections: [managedCalls === 1 ? pg : { ...pg, type: "acmefoo" }] },
          };
        },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("seed:pg");
      });

      focusWindow();
      await waitFor(() => {
        expect(result.current.activeConnection?.id).toBe("plain-1");
      });
      expect(result.current.connections.find((c) => c.id === "seed:pg")?.type).toBe("acmefoo" as never);
      expect(mockToastError).toHaveBeenCalledWith("Connection unavailable", {
        description: `PG: ${unknownTypeSentence("acmefoo")}`,
      });
      expect(mockToastSuccess).not.toHaveBeenCalledWith("Connection removed", expect.anything());
    });

    test("a managed refresh with nothing active never picks the unknown connection", async () => {
      process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
      storage.saveConnection(unknown());
      mockGlobalFetch({
        "/api/connections/managed": { ok: true, json: { connections: [] } },
        "/api/db/health": healthy,
      });

      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => {
        expect(result.current.connections.map((c) => c.id)).toEqual(["unknown-1"]);
      });
      focusWindow();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(result.current.activeConnection).toBeNull();
    });
  });
});

// =============================================================================
// The no-scan escape hatch (#765, #789)
// =============================================================================
//
// `skipObjectScan` on a connection means ZERO catalog reads when it opens. The
// reporter of #765 asked for exactly this, in their own words: "not preloading
// anything using command line option or at db connection level". A connection whose
// owner holds tens of thousands of objects froze the whole editor behind one
// `/api/db/objects/inventory`, and the tree's two cheap reads are worth deferring as well.
//
// Every assertion below COUNTS requests by path rather than checking that something
// rendered, and every zero is paired with a control that makes the same counter see
// the requests: an assertion that nothing was requested is vacuous while the reason
// might be that the counter cannot see requests at all.
describe("deferring the object scan", () => {
  // A sibling describe inherits nothing from the one above it, so the fetch mock and
  // the storage this block installs are restored here or they leak into the next file.
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  /** Catalog reads only. `/api/db/health` is the connection pulse and reads no catalog. */
  const catalogPaths = (fetchMock: ReturnType<typeof mockGlobalFetch>): string[] =>
    fetchMock.mock.calls
      .map((call) => new URL(String(call[0]), "http://localhost:3000").pathname)
      .filter((path) => path.startsWith("/api/db/schema") || path.startsWith("/api/db/objects"));

  const installSchemaRoutes = () => mockGlobalFetch(catalogRoutes());

  /**
   * What a connection that reads its catalog asks for. `/api/db/provider-meta` is not in the
   * list because `catalogPaths` filters it out: it opens no connection and reads no catalog,
   * which is the whole reason the inventory's kinds can be resolved from it.
   */
  const FULL_READ = ["/api/db/objects/inventory"];

  test("a connection that defers its scan reads no catalog at all", async () => {
    const fetchMock = installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection({ skipObjectScan: true }));
    });

    expect(catalogPaths(fetchMock)).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  /**
   * D31, which this file already states at the top: the previous connection's list is not
   * evidence about this one. A deferred connection reads nothing, so it has NO objects,
   * and the four surfaces fed from here - `schemaContext` into the AI panels and the agent
   * rail, the ER diagram, the mobile explorer, and the profiler/codegen/test-data lookups -
   * must not be handed the last connection's tables under this connection's name. Feeding
   * them to a model as grounding is the failure class #414 measured.
   *
   * The assertion this replaces was vacuous: `schema` is `[]` from mount, so asserting
   * emptiness after a deferred read proved nothing. The scan of A is the control.
   */
  test("deferring a connection drops the tables the PREVIOUS connection loaded", async () => {
    const fetchMock = installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-a" }));
    });
    expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]);

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-b", skipObjectScan: true }));
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaContext).toBe("[]");
    // Nothing failed either, so nothing may be reported as a failure: an empty panel that
    // blames the engine for a read nobody issued is worse than an empty panel.
    expect(result.current.schemaError).toBeNull();
    expect(catalogPaths(fetchMock)).toEqual(FULL_READ);
  });

  test("deferring the open connection drops the objects read before", async () => {
    installSchemaRoutes();
    const { result } = renderHook(() => useConnectionManager(true));
    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });
    expect(result.current.schema).toHaveLength(2);

    await act(async () => {
      await openAndRead(result.current, makeConnection({ skipObjectScan: true }));
    });
    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("deferring the open connection while its read is out ends the loading and drops the answer", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => {
        await held;
        return { ok: true, json: { objects: OBJECTS, details: DETAILS } };
      },
    });
    const { result } = renderHook(() => useConnectionManager(true));
    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = openAndRead(result.current, makeConnection());
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);

    await act(async () => {
      await openAndRead(result.current, makeConnection({ skipObjectScan: true }));
    });
    expect(result.current.isLoadingSchema).toBe(false);

    await act(async () => {
      release();
      await first;
    });
    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("deferring a connection also drops the PREVIOUS connection's failure", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": { ok: false, status: 500, json: { error: "'(' expected" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-a" }));
    });
    expect(result.current.schemaError).toBe("'(' expected");

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-b", skipObjectScan: true }));
    });

    expect(result.current.schemaError).toBeNull();
  });

  // The control for the assertion above. Same hook, same routes, same counter, and
  // the ONLY difference is the flag.
  test("control: the same read without the flag issues both schema requests", async () => {
    const fetchMock = installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(catalogPaths(fetchMock)).toEqual(FULL_READ);
    expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]);
  });

  test("objectScanDeferred answers for the ACTIVE connection, and is null-safe", async () => {
    installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    expect(result.current.objectScanDeferred).toBe(false);

    await act(async () => {
      result.current.setActiveConnection(makeConnection({ skipObjectScan: true }));
    });
    expect(result.current.objectScanDeferred).toBe(true);

    await act(async () => {
      result.current.setActiveConnection(makeConnection({ id: "conn-2" }));
    });
    expect(result.current.objectScanDeferred).toBe(false);
  });

  test("loadObjects performs the read the connection deferred, and stops deferring", async () => {
    const fetchMock = installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      result.current.setActiveConnection(makeConnection({ skipObjectScan: true }));
    });
    await act(async () => {
      await openAndRead(result.current, makeConnection({ skipObjectScan: true }));
    });
    expect(catalogPaths(fetchMock)).toEqual([]);

    await act(async () => {
      result.current.loadObjects();
    });

    await waitFor(() => expect(result.current.objectScanDeferred).toBe(false));
    await waitFor(() => expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]));
    expect(catalogPaths(fetchMock)).toEqual(FULL_READ);
  });

  // The state is the connection the reader asked for BY ID, derived rather than reset
  // in an effect. A boolean would leave the next deferred connection already loaded.
  test("switching to another deferred connection defers again", async () => {
    installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      result.current.setActiveConnection(makeConnection({ skipObjectScan: true }));
    });
    await act(async () => {
      result.current.loadObjects();
    });
    await waitFor(() => expect(result.current.objectScanDeferred).toBe(false));

    await act(async () => {
      result.current.setActiveConnection(makeConnection({ id: "conn-9", skipObjectScan: true }));
    });

    expect(result.current.objectScanDeferred).toBe(true);
  });

  // A statement's own refresh goes through `fetchSchema` too (use-query-execution.ts),
  // so the guard has to hold for it: a reader who deferred the scan did not ask for a
  // full catalog read after every DDL statement either.
  test("a deferred connection stays deferred across a later fetchSchema", async () => {
    const fetchMock = installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    const conn = makeConnection({ skipObjectScan: true });
    await act(async () => {
      await openAndRead(result.current, conn);
      await openAndRead(result.current, conn);
    });

    expect(catalogPaths(fetchMock)).toEqual([]);
  });

  test("loadObjects with no active connection reads nothing", async () => {
    const fetchMock = installSchemaRoutes();

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      result.current.loadObjects();
    });

    expect(catalogPaths(fetchMock)).toEqual([]);
    expect(result.current.objectScanDeferred).toBe(false);
  });
});

// =============================================================================
// A restore that would resume billed compute (CL-CORE-2)
// =============================================================================
//
// Measured on Databend Cloud: signing in, with no click, opened the restored connection and read its inventory twice,
// which resumes and bills a suspended warehouse. A connection the page made active by itself, whose provider declares
// `resumesBilledCompute`, now reads nothing past its declaration until the person uses it: picks it, loads its
// objects, or sends it a statement. `/api/db/provider-meta` opens no connection, so it still runs.
describe("a restore of a connection whose requests resume billed compute", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  const BILLED_ID = "billed";
  const billed = makeConnection({ id: BILLED_ID, name: "Cloud", type: "postgres", port: 443 });
  const plain = makeConnection({ id: "plain", name: "Local" });

  /** The declaration read: the billed connection declares the capability, any other does not. */
  const declaration = (gate?: Promise<void>) => async (req: Request) => {
    const body = (await req.json()) as { connection?: { id?: string } };
    await gate;
    const capabilities = {
      queryLanguage: "sql",
      containerLevels: [{ id: "schema" }],
      objectKinds: PG_OBJECT_KINDS,
      ...(body.connection?.id === BILLED_ID ? { resumesBilledCompute: true } : {}),
    };
    return { ok: true, json: { capabilities, labels: {} } };
  };

  const install = (gate?: Promise<void>) =>
    mockGlobalFetch({
      "/api/db/provider-meta": declaration(gate),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS),
    });

  const pathsOf = (fetchMock: ReturnType<typeof mockGlobalFetch>, prefix: string): string[] =>
    fetchMock.mock.calls
      .map((call) => new URL(String(call[0]), "http://localhost:3000").pathname)
      .filter((path) => path.startsWith(prefix));

  /** Sign in with `stored` saved and `active` the connection open last time, then the read Studio's effect asks for. */
  const restore = async (fetchMock: ReturnType<typeof mockGlobalFetch>, active: DatabaseConnection) => {
    storage.saveConnection(billed);
    storage.saveConnection(plain);
    storage.setActiveConnectionId(active.id);
    const hook = renderHook(() => useConnectionManager(true));
    await waitFor(() => expect(hook.result.current.activeConnection?.id).toBe(active.id));
    await act(async () => {
      await hook.result.current.fetchSchema(hook.result.current.activeConnection!);
    });
    expect(pathsOf(fetchMock, "/api/db/provider-meta").length).toBeGreaterThan(0);
    return hook;
  };

  test("a restored connection that resumes billed compute reads nothing past its declaration", async () => {
    const fetchMock = install();

    const { result } = await restore(fetchMock, billed);

    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual([]);
    expect(result.current.activeAwaitsUse).toBe(true);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaError).toBeNull();
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("control: a restored connection whose provider bills nothing per request is read as before", async () => {
    const fetchMock = install();

    const { result } = await restore(fetchMock, plain);

    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual(["/api/db/objects/inventory"]);
    expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]);
    expect(result.current.activeAwaitsUse).toBe(true);
  });

  test("picking the restored connection again reads what the restore held, once", async () => {
    const fetchMock = install();
    const { result } = await restore(fetchMock, billed);

    await act(async () => {
      result.current.setActiveConnection(result.current.activeConnection);
    });

    await waitFor(() => expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]));
    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual(["/api/db/objects/inventory"]);
    expect(result.current.activeAwaitsUse).toBe(false);

    // Picked again, it has been read: nothing more is sent.
    await act(async () => {
      result.current.setActiveConnection(result.current.activeConnection);
    });
    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual(["/api/db/objects/inventory"]);
  });

  test("loading its objects reads what the restore held", async () => {
    const fetchMock = install();
    const { result } = await restore(fetchMock, billed);

    await act(async () => {
      result.current.loadObjects();
    });

    await waitFor(() => expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]));
    expect(result.current.activeAwaitsUse).toBe(false);
  });

  test("a statement sent to it reads what the restore held, and a second one reads nothing more", async () => {
    const fetchMock = install();
    const { result } = await restore(fetchMock, billed);

    await act(async () => {
      result.current.markActiveUsed();
    });

    await waitFor(() => expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]));
    expect(result.current.activeAwaitsUse).toBe(false);
    await act(async () => {
      result.current.markActiveUsed();
    });
    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual(["/api/db/objects/inventory"]);
  });

  test("a connection the person picks is read at once, though it resumes billed compute", async () => {
    const fetchMock = install();
    const { result } = await restore(fetchMock, plain);

    await act(async () => {
      result.current.setActiveConnection(billed);
    });
    await act(async () => {
      await result.current.fetchSchema(billed);
    });

    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual(["/api/db/objects/inventory", "/api/db/objects/inventory"]);
    expect(result.current.activeAwaitsUse).toBe(false);
  });

  // The person can pick the connection while its declaration is still being read: that read then reads on, and the
  // pick sends no second one.
  test("a pick made while the declaration is being read is honoured by that read", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    storage.saveConnection(billed);
    storage.setActiveConnectionId(BILLED_ID);
    const fetchMock = install(gate);
    const { result } = renderHook(() => useConnectionManager(true));
    await waitFor(() => expect(result.current.activeConnection?.id).toBe(BILLED_ID));

    let read: Promise<void> = Promise.resolve();
    act(() => {
      read = result.current.fetchSchema(result.current.activeConnection!);
    });
    await act(async () => {
      result.current.setActiveConnection(result.current.activeConnection);
    });
    await act(async () => {
      open();
      await read;
    });

    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual(["/api/db/objects/inventory"]);
    expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]);
  });

  // D31: nothing read for this connection may stay on screen as its objects.
  test("a held read drops the objects of the connection read before it", async () => {
    const { result } = await restore(install(), plain);
    expect(result.current.schema).toHaveLength(2);

    act(() => result.current.activateFallback(billed));
    await act(async () => {
      await result.current.fetchSchema(billed);
    });

    // Opening it already hides the objects; the held read is what ends the loading.
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaContext).toBe("[]");
  });

  // Deleting the open connection makes the first one left active. The page chose it, not the person, so it is held as a
  // restored one is, though the person used the one they deleted; picking it reads it.
  test("the connection a delete falls back to is held, though the person used the deleted one", async () => {
    const fetchMock = install();
    const { result } = await restore(fetchMock, plain);
    await act(async () => {
      result.current.setActiveConnection(result.current.activeConnection);
    });
    expect(result.current.activeAwaitsUse).toBe(false);

    await act(async () => {
      result.current.activateFallback(billed);
    });
    await act(async () => {
      await result.current.fetchSchema(result.current.activeConnection!);
    });

    expect(result.current.activeConnection?.id).toBe(BILLED_ID);
    expect(result.current.activeAwaitsUse).toBe(true);
    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual(["/api/db/objects/inventory"]);
    expect(result.current.schema).toEqual([]);

    await act(async () => {
      result.current.setActiveConnection(result.current.activeConnection);
    });

    await waitFor(() => expect(result.current.schema.map((table) => table.name)).toEqual(["users", "orders"]));
    expect(result.current.activeAwaitsUse).toBe(false);
  });

  test("nothing is held, and nothing is marked used, with no active connection", async () => {
    const fetchMock = install();
    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      result.current.markActiveUsed();
    });

    expect(result.current.activeAwaitsUse).toBe(false);
    expect(pathsOf(fetchMock, "/api/db/objects")).toEqual([]);
  });
});

// =============================================================================
// The object surface's kinds and paths (#789, Task 25c)
// =============================================================================
//
// Every consumer filter Task 25a wrote reads `kind`, and the flat schema reading carries
// none, so until this hook asks the object surface for one the filters keep everything and
// the behaviour is byte-identical to the flat model. These tests are what make the
// difference observable: each one names the object that must NOT survive a filter, and the
// mutation that removes the tagging turns them red.
//
// The inventory fake below answers the way the ROUTE answers, kinds filter included, rather
// than replaying one fixed list. `resolveKinds` in `src/lib/api/object-route.ts` returns
// EVERY enumerable kind when the body names none, so a fake that ignored the field would be
// green for a request that asks for all seven kinds and for one that asks for three, which
// is exactly the difference the fix round exists to make.
describe("the object inventory the explorer reads", () => {
  beforeEach(() => {
    localStorage.clear();
    // A sibling describe inherits no beforeEach, and a toast left over from the block above
    // would make the "no toast" assertion below report another test's call.
    mockToastError.mockClear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  /** Catalog and metadata requests, in order, by path. */
  const requestPaths = (fetchMock: ReturnType<typeof mockGlobalFetch>): string[] =>
    fetchMock.mock.calls
      .map((call) => new URL(String(call[0]), "http://localhost:3000").pathname)
      .filter((path) => path.startsWith("/api/db/objects") || path.startsWith("/api/db/provider-meta"));

  /*
    THE INVENTORY IS ASKED FOR RELATION KINDS ONLY.

    Measured on the live MySQL 26.7.0 container rather than invented, because standing
    ruling 3 already records that a table, a procedure, a function, a trigger and an event
    called `foo` coexist in one MySQL database. Asking for every declared kind would put
    four objects this list cannot render beside the one it can, and each one costs a
    sequential `listObjects` round trip per container inside the route.
  */
  test("the inventory names the relation kinds, so the fan-out is three listings per container and not seven", async () => {
    const bodies: { kinds?: string[] }[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(bodies).toHaveLength(1);
    expect(bodies[0].kinds).toEqual(PG_RELATION_KINDS);
    // Derived from the declaration rather than restated: a hardcoded list here would pass
    // while the hook asked for something else entirely.
    expect(PG_RELATION_KINDS).toEqual(
      PG_OBJECT_KINDS.filter((kind) => kind.role === "relation").map((kind) => kind.id),
    );
  });

  test("a routine declared beside a relation is never asked for", async () => {
    const bodies: { kinds?: string[] }[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(MYSQL_OBJECT_KINDS),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies, {}, MYSQL_OBJECT_KINDS),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(bodies[0].kinds).toEqual(["table", "view"]);
  });

  test("an engine whose capabilities cannot be read is not asked for an inventory at all", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": { ok: false, status: 503, json: { error: "Connection refused" } },
      "/api/db/objects/inventory": inventoryRoute(OBJECTS),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    // Asking for every kind is the defect the kind filter exists to prevent, so with no
    // declaration the request is not sent rather than sent unfiltered.
    expect(requestPaths(fetchMock)).toEqual(["/api/db/provider-meta"]);
  });

  test("a connection whose engine declares no relation kind is not asked for an inventory, and its schema is empty", async () => {
    // Planted object kinds of no relation role: a container listed by itself and an entry listed elsewhere.
    const objectKinds = [
      { id: "acmecontainer", role: "config", label: "Container", labelPlural: "Containers", countIsListing: true },
      { id: "acmeentry", role: "config", label: "Entry", labelPlural: "Entries", enumeratedBy: "key-browser" },
    ];
    const fetchMock = mockGlobalFetch({
      "/api/db/provider-meta": {
        ok: true,
        json: { capabilities: { queryLanguage: "json", objectKinds }, labels: {} },
      },
      "/api/db/objects/inventory": inventoryRoute(OBJECTS),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(requestPaths(fetchMock)).toEqual(["/api/db/provider-meta"]);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaContext).toBe("[]");
  });

  test("the inventory is addressed the way the object routes require, never as a bare body", async () => {
    // `/api/db/objects/*` refuses a body that names neither `connection` nor `connectionId`
    // with a 400, so a request built as a bare connection object would be refused on every
    // connection.
    const bodies: unknown[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async (req: Request) => {
        bodies.push(await req.json());
        return { ok: true, json: { objects: OBJECTS, details: DETAILS } };
      },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    const conn = makeConnection();
    await act(async () => {
      await openAndRead(result.current, conn);
    });
    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "seeded", managed: true, seedId: "sample" }));
    });

    expect(bodies).toEqual([
      // `createdAt` arrives as the ISO string JSON carries, not as the Date the caller held.
      {
        connection: { ...conn, createdAt: conn.createdAt.toISOString() },
        kinds: PG_RELATION_KINDS,
        includeColumns: true,
      },
      { connectionId: "seed:sample", kinds: PG_RELATION_KINDS, includeColumns: true },
    ]);
  });

  // ---------------------------------------------------------------------------
  // A connection switch mid-read (review Minor 8)
  // ---------------------------------------------------------------------------
  //
  // A read used to write the schema under whichever connection was on screen when its
  // answer landed. Connection A's objects under connection B's name tag nothing where the
  // names differ and tag WRONGLY where they coincide, and `rowWritableObjects` then offers
  // an import into a view on the strength of a declaration about A.
  test("a connection switch mid-read leaves the newer connection's list alone", async () => {
    // Both connections hold an object called `orders`, which is what makes a stale write
    // VISIBLE rather than merely wasted: on A it is a table and on B it is a view.
    let releaseFirstInventory: (() => void) | null = null;
    const firstInventory = new Promise<void>((resolve) => {
      releaseFirstInventory = resolve;
    });
    let inventoryCalls = 0;

    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => {
        inventoryCalls += 1;
        if (inventoryCalls === 1) {
          await firstInventory;
          return { ok: true, json: { objects: [{ name: "orders", kind: "table", path: ["public", "orders"] }] } };
        }
        return { ok: true, json: { objects: [{ name: "orders", kind: "view", path: ["public", "orders"] }] } };
      },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = openAndRead(result.current, makeConnection({ id: "conn-a" }));
      await Promise.resolve();
    });

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-b", name: "B" }));
    });
    expect(result.current.schema.map((object) => [object.name, object.kind])).toEqual([["orders", "view"]]);

    await act(async () => {
      releaseFirstInventory?.();
      await first;
    });

    // A's answer landed after B's whole read. B's view stays a view.
    expect(result.current.schema.map((object) => [object.name, object.kind])).toEqual([["orders", "view"]]);

    const capabilities = {
      queryLanguage: "sql",
      objectKinds: [
        { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
        { id: "view", role: "relation", label: "View", labelPlural: "Views" },
      ],
    } as unknown as ProviderCapabilities;
    expect(rowWritableObjects(result.current.schema, capabilities)).toEqual([]);
  });

  test("a superseded read does not report the newer one as finished", async () => {
    let releaseFirst: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;

    let releaseSecond: (() => void) | null = null;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });

    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => {
        calls += 1;
        await (calls === 1 ? gate : secondGate);
        return { ok: true, json: { objects: OBJECTS, details: DETAILS } };
      },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = openAndRead(result.current, makeConnection({ id: "conn-a" }));
      await Promise.resolve();
    });

    let second: Promise<void> = Promise.resolve();
    await act(async () => {
      second = openAndRead(result.current, makeConnection({ id: "conn-b" }));
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);

    // The superseded read finishes first. It owns no flag, so the newer read is still
    // reported as in flight.
    await act(async () => {
      releaseFirst?.();
      await first;
    });
    expect(result.current.isLoadingSchema).toBe(true);

    await act(async () => {
      releaseSecond?.();
      await second;
    });
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("a read of another connection takes the previous connection's objects off the list while it is out (#3762)", async () => {
    let releaseSecond: (() => void) | null = null;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let calls = 0;
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => {
        calls += 1;
        if (calls === 1)
          return { ok: true, json: { objects: [{ name: "a_table", kind: "table", path: ["public", "a_table"] }] } };
        await secondGate;
        return { ok: true, json: { objects: [{ name: "b_table", kind: "table", path: ["public", "b_table"] }] } };
      },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-a" }));
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table"]);

    let second: Promise<void> = Promise.resolve();
    await act(async () => {
      second = openAndRead(result.current, makeConnection({ id: "conn-b", name: "B" }));
      await Promise.resolve();
    });

    // B's read is held: nothing of A's may stand as B's objects meanwhile.
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaContext).not.toContain("a_table");

    await act(async () => {
      releaseSecond?.();
      await second;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["b_table"]);
  });

  test("the render that opens another connection holds none of the previous connection's objects (#3762)", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, [], { defaultContainer: ["public"] }),
    });
    const renders: {
      open: string | undefined;
      names: string[];
      context: string;
      container: unknown;
      loading: boolean;
    }[] = [];

    const { result } = renderHook(() => {
      const hook = useConnectionManager(true);
      renders.push({
        open: hook.activeConnection?.id,
        names: hook.schema.map((object) => object.name),
        context: hook.schemaContext,
        container: hook.defaultContainer,
        loading: hook.isLoadingSchema,
      });
      return hook;
    });
    const a = makeConnection({ id: "conn-a" });

    await act(async () => {
      result.current.setActiveConnection(a);
    });
    await act(async () => {
      await result.current.fetchSchema(a);
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["users", "orders"]);
    expect(result.current.defaultContainer).toEqual(["public"]);

    renders.length = 0;
    await act(async () => {
      result.current.setActiveConnection(makeConnection({ id: "conn-b", name: "B" }));
    });

    // No read of B has been issued: the shell issues it from an effect, after this render has painted. Every render that
    // serves B says its objects are being read, so no surface draws B as empty meanwhile.
    const opened = renders.filter((render) => render.open === "conn-b");
    expect(opened.length).toBeGreaterThan(0);
    for (const render of opened) {
      expect(render.names).toEqual([]);
      expect(render.context).not.toContain("users");
      expect(render.container).toBeUndefined();
      expect(render.loading).toBe(true);
    }

    await act(async () => {
      await result.current.fetchSchema(result.current.activeConnection!);
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["users", "orders"]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("a read of the same connection keeps its objects while it reloads", async () => {
    let releaseSecond: (() => void) | null = null;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let calls = 0;
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => {
        calls += 1;
        if (calls === 1)
          return { ok: true, json: { objects: [{ name: "a_table", kind: "table", path: ["public", "a_table"] }] } };
        await secondGate;
        return {
          ok: true,
          json: {
            objects: [
              { name: "a_table", kind: "table", path: ["public", "a_table"] },
              { name: "a_other", kind: "table", path: ["public", "a_other"] },
            ],
          },
        };
      },
    });

    const { result } = renderHook(() => useConnectionManager(true));
    const conn = makeConnection({ id: "conn-a" });

    await act(async () => {
      await openAndRead(result.current, conn);
    });

    let second: Promise<void> = Promise.resolve();
    await act(async () => {
      second = openAndRead(result.current, conn);
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table"]);

    await act(async () => {
      releaseSecond?.();
      await second;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table", "a_other"]);
  });

  /** The first inventory read answers `old_host_table`; every later one waits for `release` and answers `new_table`. */
  const heldRereadRoutes = () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const table = (name: string) => ({
      ok: true,
      json: { objects: [{ name, kind: "table", path: ["public", name] }], defaultContainer: ["public"] },
    });
    return {
      release: () => release(),
      routes: {
        "/api/db/provider-meta": providerMeta(),
        "/api/db/objects/inventory": async () => {
          calls += 1;
          if (calls === 1) return table("old_host_table");
          await gate;
          return table("new_table");
        },
      },
    };
  };

  test("a connection edited to reach another host drops its objects from the render of the edit on (#3811)", async () => {
    const { release, routes } = heldRereadRoutes();
    mockGlobalFetch(routes);
    const { result } = renderHook(() => useConnectionManager(true));
    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["old_host_table"]);

    // The edit alone, before the shell's effect has issued its read.
    const edited = makeConnection({ host: "other-host" });
    act(() => {
      result.current.setActiveConnection(edited);
    });
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema).toEqual([]);

    let reread: Promise<void> = Promise.resolve();
    await act(async () => {
      reread = result.current.fetchSchema(edited);
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaContext).not.toContain("old_host_table");
    expect(result.current.defaultContainer).toBeUndefined();

    await act(async () => {
      release();
      await reread;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["new_table"]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("a renamed and recoloured connection keeps its objects while it is read again (#3811)", async () => {
    const { release, routes } = heldRereadRoutes();
    mockGlobalFetch(routes);
    const { result } = renderHook(() => useConnectionManager(true));
    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    let reread: Promise<void> = Promise.resolve();
    await act(async () => {
      reread = openAndRead(result.current, makeConnection({ name: "Renamed", color: "#ff0000" }));
      await Promise.resolve();
    });
    expect(result.current.activeConnection?.name).toBe("Renamed");
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema.map((object) => object.name)).toEqual(["old_host_table"]);

    await act(async () => {
      release();
      await reread;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["new_table"]);
  });

  test("a switch back before the other connection's read lands keeps the first one's objects, and the late answer is dropped", async () => {
    // One entry per inventory read, in the order the reads were issued: A, B, then A again.
    const answers: ((names: string[]) => void)[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": () =>
        new Promise((resolve) => {
          answers.push((names) =>
            resolve({
              ok: true,
              json: { objects: names.map((name) => ({ name, kind: "table", path: ["public", name] })) },
            }),
          );
        }),
    });
    const renders: { open: string | undefined; names: string[] }[] = [];
    const { result } = renderHook(() => {
      const hook = useConnectionManager(true);
      renders.push({ open: hook.activeConnection?.id, names: hook.schema.map((object) => object.name) });
      return hook;
    });
    const a = makeConnection({ id: "conn-a" });

    let readA: Promise<void> = Promise.resolve();
    act(() => {
      readA = openAndRead(result.current, a);
    });
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => {
      answers[0](["a_table"]);
      await readA;
    });

    // B opens and its read is held; the reader goes back to A, whose reread is held too.
    let readB: Promise<void> = Promise.resolve();
    act(() => {
      readB = openAndRead(result.current, makeConnection({ id: "conn-b", name: "B" }));
    });
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(result.current.schema).toEqual([]);
    renders.length = 0;
    act(() => {
      result.current.setActiveConnection(a);
    });
    let reread: Promise<void> = Promise.resolve();
    act(() => {
      reread = result.current.fetchSchema(a);
    });
    await waitFor(() => expect(answers).toHaveLength(3));
    await act(async () => {
      answers[1](["b_table"]);
      await readB;
    });

    // Every render since the switch back serves A its own objects, and B's late answer does not end A's reread.
    expect(renders.length).toBeGreaterThan(0);
    expect(renders.map((render) => [render.open, render.names])).toEqual(renders.map(() => ["conn-a", ["a_table"]]));
    expect(result.current.isLoadingSchema).toBe(true);

    await act(async () => {
      answers[2](["a_table", "a_other"]);
      await reread;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table", "a_other"]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("moving to a deferred connection stops reporting the superseded read as in flight", async () => {
    let releaseFirst: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => {
        await gate;
        return { ok: true, json: { objects: OBJECTS, details: DETAILS } };
      },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = openAndRead(result.current, makeConnection({ id: "conn-a" }));
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);

    // The deferred connection issues no request, so it is the only party that can clear the
    // flag: the read it superseded asks whether it is still current and it is not.
    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-b", skipObjectScan: true }));
    });
    expect(result.current.isLoadingSchema).toBe(false);

    await act(async () => {
      releaseFirst?.();
      await first;
    });
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schema).toEqual([]);
  });

  test("a failed read for the connection left behind reports nothing under the new one", async () => {
    let releaseFirst: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;

    mockGlobalFetch({
      "/api/db/provider-meta": providerMeta(),
      "/api/db/objects/inventory": async () => {
        calls += 1;
        if (calls === 1) {
          await gate;
          return { ok: false, status: 500, json: { error: "Connection refused" } };
        }
        return { ok: true, json: { objects: OBJECTS, details: DETAILS } };
      },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = openAndRead(result.current, makeConnection({ id: "conn-a" }));
      await Promise.resolve();
    });

    await act(async () => {
      await openAndRead(result.current, makeConnection({ id: "conn-b" }));
    });

    await act(async () => {
      releaseFirst?.();
      await first;
    });

    // The failure belongs to a connection nobody is looking at. Naming it would blame the
    // current connection for a read never issued against it.
    expect(result.current.schema.map((object) => object.name)).toEqual(["users", "orders"]);
    expect(result.current.schemaError).toBeNull();
    expect(mockToastError).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Scoping the connect-time read to the session default on a two-level engine (#1402)
// =============================================================================
//
// Left to `/api/db/objects/inventory`'s own enumeration, a two-level engine (catalog → schema)
// is walked whole on every connect: one listing per schema of every catalog. The hook instead
// makes one cheap top-level listing first and, when it marks a session default, a second
// listing scoped to that one catalog - the explicit `containers` it then hands the inventory
// route. A single-level engine (postgres, used everywhere else in this file) has nothing to
// scope and never makes either request, which the bodies/paths assertions below also cover.
describe("scoping the connect-time read to the session default", () => {
  afterEach(() => {
    restoreGlobalFetch();
  });

  const providerMetaTwoLevel = () => ({
    ok: true,
    json: {
      capabilities: {
        queryLanguage: "sql",
        containerLevels: [{ id: "catalog" }, { id: "schema" }],
        objectKinds: PG_OBJECT_KINDS,
      },
      labels: {},
    },
  });

  /** `/api/db/objects/containers`: the top level with no `parent`, a level's children otherwise. */
  const containersRoute =
    (
      topLevel: { path: string[]; isSessionDefault?: boolean }[],
      children: Record<string, { path: string[]; isSessionDefault?: boolean }[]> = {},
    ) =>
    async (req: Request) => {
      const body = (await req.json()) as { parent?: string[] };
      if (body.parent === undefined) return { ok: true, json: topLevel };
      return { ok: true, json: children[JSON.stringify(body.parent)] ?? [] };
    };

  test("scopes to the pinned catalog's schemas when the top level marks a default", async () => {
    const bodies: { kinds?: string[] }[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMetaTwoLevel(),
      "/api/db/objects/containers": containersRoute(
        [{ path: ["memory"], isSessionDefault: true }, { path: ["tpch"] }],
        {
          '["memory"]': [{ path: ["memory", "default"], isSessionDefault: true }, { path: ["memory", "app"] }],
        },
      ),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(bodies[0]).toMatchObject({
      containers: [
        ["memory", "default"],
        ["memory", "app"],
      ],
    });
    // `tpch`, the other catalog, was never descended into - no listing for it was made.
    expect(result.current.defaultContainer).toEqual(["memory", "default"]);
  });

  test("declines a default schema on a tie, same as the unscoped route would (#1592)", async () => {
    const bodies: { kinds?: string[] }[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMetaTwoLevel(),
      "/api/db/objects/containers": containersRoute([{ path: ["memory"], isSessionDefault: true }], {
        '["memory"]': [
          { path: ["memory", "default"], isSessionDefault: true },
          { path: ["memory", "app"], isSessionDefault: true },
        ],
      }),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(bodies[0]).toMatchObject({
      containers: [
        ["memory", "default"],
        ["memory", "app"],
      ],
    });
    expect(result.current.defaultContainer).toBeUndefined();
  });

  test("falls back to the route's own enumeration when nothing is pinned", async () => {
    const bodies: { kinds?: string[] }[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMetaTwoLevel(),
      "/api/db/objects/containers": containersRoute([{ path: ["memory"] }, { path: ["tpch"] }]),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(bodies[0]).not.toHaveProperty("containers");
  });

  test("falls back to the route's own enumeration when the pinned catalog has no schemas of its own", async () => {
    const bodies: { kinds?: string[] }[] = [];
    mockGlobalFetch({
      "/api/db/provider-meta": providerMetaTwoLevel(),
      "/api/db/objects/containers": containersRoute([{ path: ["empty"], isSessionDefault: true }], {
        '["empty"]': [],
      }),
      "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies),
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    expect(bodies[0]).not.toHaveProperty("containers");
  });

  test("a single-level engine never calls the containers route at all", async () => {
    const fetchMock = mockGlobalFetch(catalogRoutes());

    const { result } = renderHook(() => useConnectionManager(true));

    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });

    const paths = fetchMock.mock.calls.map((call) => new URL(String(call[0]), "http://localhost:3000").pathname);
    expect(paths).not.toContain("/api/db/objects/containers");
  });
});

// =============================================================================
// ALLOW_CUSTOM_CONNECTIONS: what the editor lists and makes active
// =============================================================================
//
// The server refuses a connection of the user's own while custom connections are off, so the
// hook lists only what the server opens and never makes anything else active. Seeds stay,
// the editable copy of an unmanaged seed included, because its id is still `seed:<id>`.
describe("the custom connections policy", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  const managedSeed = {
    id: "seed:orders",
    seedId: "orders",
    name: "Orders",
    type: "postgres",
    host: "orders-db",
    createdAt: "2026-10-01T00:00:00.000Z",
    managed: true,
  };
  const editableSeed = {
    id: "seed:sandbox",
    seedId: "sandbox",
    name: "Sandbox",
    type: "postgres",
    host: "sandbox-db",
    createdAt: "2026-10-01T00:00:00.000Z",
    managed: false,
  };
  const own = makeConnection({ id: "own-1", name: "My own", host: "anywhere.example" });

  const routes = (policy: { status?: number; json: unknown }) => ({
    "/api/connections/policy": policy,
    "/api/connections/managed": { json: { connections: [managedSeed, editableSeed] } },
    "/api/db/health": { json: { status: "healthy" } },
  });

  test("a server that refuses custom connections lists the seeds only, the editable one included", async () => {
    storage.saveConnection(own);
    mockGlobalFetch(routes({ json: { customConnections: false } }));

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:orders", "seed:sandbox"]);
    });
    expect(result.current.customConnections).toBe(false);
    expect(storage.getConnections().some((c) => c.id === "own-1")).toBe(true);
  });

  test("the first active connection is one the server will open, whatever was saved", async () => {
    storage.saveConnection(own);
    storage.setActiveConnectionId("own-1");
    mockGlobalFetch(routes({ json: { customConnections: false } }));

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.activeConnection?.id).toBe("seed:orders");
    });
  });

  test("without the managed list, the stored connections obey the policy too", async () => {
    storage.saveConnection(own);
    storage.saveConnection(
      makeConnection({ id: "seed:sandbox", seedId: "sandbox", name: "Sandbox copy", managed: false }),
    );
    mockGlobalFetch({
      "/api/connections/policy": { json: { customConnections: false } },
      "/api/connections/managed": { status: 404, json: { error: "Not found" } },
      "/api/db/health": { json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.activeConnection?.id).toBe("seed:sandbox");
    });
    expect(result.current.connections.map((c) => c.id)).toEqual(["seed:sandbox"]);
  });

  test("a refused connection made active later is reported as none", async () => {
    storage.saveConnection(own);
    mockGlobalFetch(routes({ json: { customConnections: false } }));

    const { result } = renderHook(() => useConnectionManager(true));
    await waitFor(() => {
      expect(result.current.activeConnection?.id).toBe("seed:orders");
    });

    act(() => {
      result.current.setActiveConnection(own);
    });

    expect(result.current.activeConnection).toBeNull();
    expect(result.current.objectScanDeferred).toBe(false);
  });

  test("a server that allows them lists every connection, as before", async () => {
    storage.saveConnection(own);
    mockGlobalFetch(routes({ json: { customConnections: true } }));

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:orders", "seed:sandbox", "own-1"]);
    });
    expect(result.current.customConnections).toBe(true);
  });

  test("exposes whether the user's own connections are available, from the policy it read", async () => {
    const ownConnections: OwnConnectionsAvailability = { available: false, unmet: ["STORAGE_LOCAL", "SWITCH_OFF"] };
    mockGlobalFetch(routes({ json: { customConnections: true, ownConnections } }));

    const { result } = renderHook(() => useConnectionManager(true));

    expect(result.current.ownConnections).toEqual({ state: "pending" });
    await waitFor(() => {
      expect(result.current.ownConnections).toEqual({ state: "answered", availability: ownConnections });
    });
  });

  // Pending until the first read settles, so nothing says the policy is unread while it is still being read.
  test("the user's own connections read as pending until the first policy read settles, then unread when it failed", async () => {
    let answerPolicy: () => void = () => {};
    mockGlobalFetch({
      ...routes({ json: {} }),
      "/api/connections/policy": () =>
        new Promise((resolve) => {
          answerPolicy = () => resolve({ status: 500, json: { error: "down" } });
        }),
    });

    const { result } = renderHook(() => useConnectionManager(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(result.current.ownConnections).toEqual({ state: "pending" });

    answerPolicy();
    await waitFor(() => {
      expect(result.current.ownConnections).toEqual({ state: "unread" });
    });
  });

  // An operator who switches custom connections off on a Studio whose users already saved
  // connections of their own hides those connections and refuses them, and deletes nothing: their
  // records, and the favorite, order and group entries that name them, are still in storage after
  // a load under the refusal, and the first load after the switch is back on lists them again and
  // opens one when it is chosen. The load may add the unmanaged seed's editable copy and move the
  // saved active id to a seed, as it does with the switch on; nothing that belongs to the user's
  // own connections changes.
  test("switched off, the user's stored connections are hidden and refused but never deleted, and switched back on they are listed again", async () => {
    const second = makeConnection({ id: "own-2", name: "My second", host: "elsewhere.example" });
    storage.saveConnection(own);
    storage.saveConnection(second);
    storage.setActiveConnectionId("own-1");
    storage.toggleFavoriteConnection("own-1");
    storage.setConnectionOrder(["own-2", "own-1"]);
    storage.setConnectionGroups([{ id: "group-1", name: "Mine", collapsed: false, connectionIds: ["own-2"] }]);
    const storedOwn = storage.getConnections();
    const expectOwnStateKept = () => {
      expect(storage.getConnections().filter((c) => !c.id.startsWith("seed:"))).toEqual(storedOwn);
      expect(storage.getFavoriteConnectionIds()).toEqual(["own-1"]);
      expect(storage.getConnectionOrder()).toEqual(["own-2", "own-1"]);
      expect(storage.getConnectionGroups()).toEqual([
        { id: "group-1", name: "Mine", collapsed: false, connectionIds: ["own-2"] },
      ]);
    };

    mockGlobalFetch(routes({ json: { customConnections: false } }));
    const switchedOff = renderHook(() => useConnectionManager(true));
    await waitFor(() => {
      expect(switchedOff.result.current.activeConnection?.id).toBe("seed:orders");
    });
    expect(switchedOff.result.current.connections.map((c) => c.id)).toEqual(["seed:orders", "seed:sandbox"]);
    await act(async () => {
      switchedOff.result.current.setActiveConnection(second);
    });
    expect(switchedOff.result.current.activeConnection).toBeNull();
    expectOwnStateKept();
    switchedOff.unmount();
    restoreGlobalFetch();

    mockGlobalFetch(routes({ json: { customConnections: true } }));
    const switchedOn = renderHook(() => useConnectionManager(true));
    await waitFor(() => {
      expect(switchedOn.result.current.connections.map((c) => c.id)).toEqual([
        "seed:orders",
        "seed:sandbox",
        "own-1",
        "own-2",
      ]);
    });
    await act(async () => {
      switchedOn.result.current.setActiveConnection(second);
    });
    expect(switchedOn.result.current.activeConnection?.id).toBe("own-2");
    expect(switchedOn.result.current.customConnections).toBe(true);
    expectOwnStateKept();
  });

  test("the policy is read once per mount", async () => {
    const fetchMock = mockGlobalFetch(routes({ json: { customConnections: false } }));

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.customConnections).toBe(false);
    });
    await waitFor(() => {
      expect(result.current.activeConnection?.id).toBe("seed:orders");
    });
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes("/api/connections/policy"))).toHaveLength(1);
  });
});

// The managed route under governance (docs/GOVERNANCE.md): an outage answers 503
// GOVERNANCE_UNAVAILABLE, which the hook reports as a state of its own rather than as an empty list.
describe("connection access under governance", () => {
  const governedSeed = {
    id: "seed:orders",
    seedId: "orders",
    name: "Orders",
    type: "postgres",
    host: "orders-db",
    createdAt: "2026-10-01T00:00:00.000Z",
    managed: true,
  };
  const unavailable = {
    status: 503,
    json: { error: "Connection access is temporarily unavailable", code: "GOVERNANCE_UNAVAILABLE" },
  };
  const governedPolicy = { json: { customConnections: false, governance: true } };
  const focus = () => {
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
  };
  const managedCalls = (fetchMock: ReturnType<typeof mockGlobalFetch>) =>
    fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/connections/managed")).length;

  beforeEach(() => {
    localStorage.clear();
    process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS = "60000";
  });

  afterEach(() => {
    restoreGlobalFetch();
    delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
  });

  test("a 503 GOVERNANCE_UNAVAILABLE from the managed route sets the unavailable state", async () => {
    let calls = 0;
    const fetchMock = mockGlobalFetch({
      "/api/connections/policy": governedPolicy,
      "/api/connections/managed": () => {
        calls += 1;
        return calls === 1 ? unavailable : { json: { connections: [governedSeed] } };
      },
      "/api/db/health": { json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.connectionAccessUnavailable).toBe(true);
    });
    expect(result.current.governance).toBe(true);
    expect(result.current.connections).toEqual([]);
    expect(result.current.activeConnection).toBeNull();

    // The outage keeps the refresh listening, so the list comes back without a reload.
    focus();
    await waitFor(() => {
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:orders"]);
    });
    expect(result.current.connectionAccessUnavailable).toBe(false);
    expect(result.current.activeConnection?.id).toBe("seed:orders");
    expect(managedCalls(fetchMock)).toBe(2);
  });

  test("an outage during a refresh keeps the list and sets the unavailable state", async () => {
    let calls = 0;
    const fetchMock = mockGlobalFetch({
      "/api/connections/policy": governedPolicy,
      "/api/connections/managed": () => {
        calls += 1;
        return calls === 1 ? { json: { connections: [governedSeed] } } : unavailable;
      },
      "/api/db/health": { json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));
    await waitFor(() => {
      expect(result.current.connections.map((c) => c.id)).toEqual(["seed:orders"]);
    });
    expect(result.current.connectionAccessUnavailable).toBe(false);
    const before = result.current.connections;

    focus();
    await waitFor(() => {
      expect(result.current.connectionAccessUnavailable).toBe(true);
    });
    expect(managedCalls(fetchMock)).toBe(2);
    expect(result.current.connections).toBe(before);
  });

  test("without governance a 503 is an unanswered list, as before, and no unavailable state", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/connections/policy": { json: { customConnections: true } },
      "/api/connections/managed": { status: 503, json: { error: "Service unavailable" } },
      "/api/db/health": { json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));
    await waitFor(() => {
      expect(managedCalls(fetchMock)).toBe(1);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(result.current.governance).toBe(false);
    expect(result.current.connectionAccessUnavailable).toBe(false);
    // An unanswered first load starts no refresh, as before.
    focus();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(managedCalls(fetchMock)).toBe(1);
  });
});

// =============================================================================
// A server-level connection reads one database (#1530)
// =============================================================================
describe("useConnectionManager on a server-level connection (#1530)", () => {
  const SERVER = makeConnection({ id: "srv-1", name: "Server", database: "" });
  const serverMeta = {
    ok: true,
    json: {
      capabilities: {
        queryLanguage: "sql",
        catalogSessions: true,
        containerLevels: [{ id: "catalog" }, { id: "schema" }],
        objectKinds: PG_OBJECT_KINDS,
      },
      labels: {},
    },
  };
  const databases = (...names: string[]) => ({ ok: true, json: names.map((name) => ({ path: [name], name })) });
  const publicOf = (parent: string[]): MockFetchResponse => ({
    ok: true,
    json: [{ path: [...parent, "public"], name: "public", isSessionDefault: true }],
  });
  // The databases for no `parent`, one database's schemas under one.
  const routes = (
    containers: MockFetchResponse,
    bodies: { containers?: string[][] }[] = [],
    schemas: (parent: string[]) => MockFetchResponse = publicOf,
  ) => ({
    "/api/db/health": { ok: true, json: { status: "healthy" } },
    "/api/db/provider-meta": serverMeta,
    "/api/db/objects/containers": async (req: Request) => {
      const { parent } = (await req.json()) as { parent?: string[] };
      return parent === undefined ? containers : schemas(parent);
    },
    "/api/db/objects/inventory": inventoryRoute(OBJECTS, bodies as { kinds?: string[] }[]),
  });

  beforeEach(() => {
    localStorage.clear();
    storage.saveConnection(SERVER);
    storage.setActiveConnectionId(SERVER.id);
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  async function readSchema(hook: { current: ReturnType<typeof useConnectionManager> }) {
    await waitFor(() => expect(hook.current.activeConnection?.id).toBe(SERVER.id));
    await act(async () => {
      await hook.current.fetchSchema(hook.current.activeConnection!);
    });
  }

  test("reads the remembered database while listed, else the first, and a new choice is remembered", async () => {
    const bodies: { containers?: string[][] }[] = [];
    mockGlobalFetch(routes(databases("analytics", "shop"), bodies));
    storage.setActiveCatalog(SERVER.id, "shop");
    const { result } = renderHook(() => useConnectionManager(true));
    await readSchema(result);
    expect(result.current.activeCatalog).toBe("shop");
    expect(bodies.at(-1)?.containers).toEqual([["shop", "public"]]);
    expect(result.current.defaultContainer).toEqual(["shop", "public"]);

    storage.setActiveCatalog(SERVER.id, "dropped_since");
    await readSchema(result);
    expect(result.current.activeCatalog).toBe("analytics");

    act(() => result.current.setActiveCatalog("shop"));
    await waitFor(() => expect(bodies.at(-1)?.containers).toEqual([["shop", "public"]]));
    expect(storage.getActiveCatalog(SERVER.id)).toBe("shop");
  });

  test("a database the server no longer lists is not opened, and the open one stays", async () => {
    const bodies: { containers?: string[][] }[] = [];
    mockGlobalFetch(routes(databases("analytics", "shop"), bodies));
    storage.setActiveCatalog(SERVER.id, "shop");
    const { result } = renderHook(() => useConnectionManager(true));
    await readSchema(result);
    const reads = bodies.length;
    act(() => result.current.setActiveCatalog("dropped_since"));
    await waitFor(() => expect(bodies).toHaveLength(reads + 1));
    expect(result.current.activeCatalog).toBe("shop");
    expect(storage.getActiveCatalog(SERVER.id)).toBe("shop");
  });

  test.each([
    ["listed", "shop", "analytics", "shop"],
    ["not listed, with a remembered one", "dropped_since", "shop", "shop"],
    ["not listed, with none remembered", "dropped_since", null, "analytics"],
  ])(
    "a connection opened for a database that is %s remembers the one that opened",
    async (_, asked, before, opened) => {
      const bodies: { containers?: string[][] }[] = [];
      mockGlobalFetch(routes(databases("analytics", "shop"), bodies));
      storage.saveConnection(makeConnection({ id: "other" }));
      storage.setActiveConnectionId("other");
      if (before !== null) storage.setActiveCatalog(SERVER.id, before);
      const { result } = renderHook(() => useConnectionManager(true));
      await waitFor(() => expect(result.current.activeConnection?.id).toBe("other"));
      act(() => void result.current.setActiveConnection(SERVER, asked));
      expect(storage.getActiveCatalog(SERVER.id)).toBe(before);
      // The page may read the connection again before the first reading has named a database.
      await act(async () => {
        await Promise.all([result.current.fetchSchema(SERVER), result.current.fetchSchema(SERVER)]);
      });
      expect(result.current.activeCatalog).toBe(opened);
      expect(storage.getActiveCatalog(SERVER.id)).toBe(opened);

      // It was asked for that one opening only.
      storage.setActiveCatalog(SERVER.id, "analytics");
      await readSchema(result);
      expect(result.current.activeCatalog).toBe("analytics");
    },
  );

  test("a database asked for before the connection has named one takes the place of the one it was opened for", async () => {
    mockGlobalFetch(routes(databases("analytics", "sales", "shop")));
    const { result } = renderHook(() => useConnectionManager(true));
    await waitFor(() => expect(result.current.activeConnection?.id).toBe(SERVER.id));
    act(() => void result.current.setActiveConnection(result.current.activeConnection, "shop"));
    act(() => result.current.setActiveCatalog("sales"));
    await readSchema(result);
    expect(result.current.activeCatalog).toBe("sales");
  });

  test("a new active database drops the previous one's objects while it is read, and a reload keeps them (#3811)", async () => {
    let gate: Promise<void> = Promise.resolve();
    const inventory = inventoryRoute(OBJECTS);
    mockGlobalFetch({
      ...routes(databases("analytics", "shop")),
      "/api/db/objects/inventory": async (req: Request) => {
        await gate;
        return inventory(req);
      },
    });
    const { result } = renderHook(() => useConnectionManager(true));
    await readSchema(result);
    expect(result.current.activeCatalog).toBe("analytics");
    expect(result.current.schema).toHaveLength(2);

    let release: () => void = () => {};
    const hold = () => {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    };

    hold();
    let reload: Promise<void> = Promise.resolve();
    await act(async () => {
      reload = result.current.fetchSchema(result.current.activeConnection!);
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema).toHaveLength(2);
    await act(async () => {
      release();
      await reload;
    });

    hold();
    act(() => result.current.setActiveCatalog("shop"));
    await waitFor(() => expect(result.current.activeCatalog).toBe("shop"));
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema).toEqual([]);
    expect(result.current.defaultContainer).toBeUndefined();

    act(() => release());
    await waitFor(() => expect(result.current.isLoadingSchema).toBe(false));
    expect(result.current.schema).toHaveLength(2);
    expect(result.current.defaultContainer).toEqual(["shop", "public"]);
  });

  test("a new active database drops the previous one's failure while it is read (#3811)", async () => {
    const refused = { ok: false, status: 500, json: { error: "analytics is refused" } };
    mockGlobalFetch({ ...routes(databases("analytics", "shop")), "/api/db/objects/inventory": refused });
    const { result } = renderHook(() => useConnectionManager(true));
    await readSchema(result);
    expect(result.current.schemaError).toBe("analytics is refused");

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inventory = inventoryRoute(OBJECTS);
    mockGlobalFetch({
      ...routes(databases("analytics", "shop")),
      "/api/db/objects/inventory": async (req: Request) => {
        await gate;
        return inventory(req);
      },
    });
    act(() => result.current.setActiveCatalog("shop"));
    await waitFor(() => expect(result.current.activeCatalog).toBe("shop"));
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schemaError).toBeNull();

    act(() => release());
    await waitFor(() => expect(result.current.schema).toHaveLength(2));
  });

  test("a reload that fails before it reaches a database states its error while one is active (#3811)", async () => {
    mockGlobalFetch(routes(databases("analytics")));
    const { result } = renderHook(() => useConnectionManager(true));
    await readSchema(result);
    expect(result.current.activeCatalog).toBe("analytics");

    mockGlobalFetch(routes({ ok: false, status: 503, json: { error: "the server is unreachable" } }));
    await readSchema(result);
    expect(result.current.activeCatalog).toBe("analytics");
    expect(result.current.schemaError).toBe("the server is unreachable");
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schema).toEqual([]);
  });

  test("no database to open holds no objects, and a refused list is the schema error", async () => {
    mockGlobalFetch(routes(databases()));
    const { result } = renderHook(() => useConnectionManager(true));
    await readSchema(result);
    expect(result.current.activeCatalog).toBeUndefined();
    expect(result.current.schemaError).toBeNull();

    mockGlobalFetch(routes({ ok: false, status: 503, json: { error: "the server is unreachable" } }));
    await readSchema(result);
    expect(result.current.schemaError).toBe("the server is unreachable");
    mockGlobalFetch(routes({ ok: false, status: 500, text: "not json" }));
    await readSchema(result);
    expect(result.current.schemaError).toBe("Failed to list the server's databases");

    // A database with no schema holds no objects; its schemas refused is the schema error.
    mockGlobalFetch(routes(databases("empty"), [], () => ({ ok: true, json: [] })));
    await readSchema(result);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaError).toBeNull();
    mockGlobalFetch(routes(databases("shop"), [], () => ({ ok: false, status: 500, text: "not json" })));
    await readSchema(result);
    expect(result.current.schemaError).toBe("Failed to list the database's schemas");
  });

  test("a connection naming its own database lists none, and a choice with no connection does nothing", async () => {
    localStorage.clear();
    mockGlobalFetch({ ...catalogRoutes(), "/api/db/health": { ok: true, json: { status: "healthy" } } });
    const { result } = renderHook(() => useConnectionManager(true));
    act(() => result.current.setActiveCatalog("shop"));
    await act(async () => {
      await openAndRead(result.current, makeConnection());
    });
    expect(result.current.activeCatalog).toBeUndefined();
    expect(storage.getActiveCatalog("conn-1")).toBeNull();
  });
});

// =============================================================================
// A built-in sample whose copy failed
// =============================================================================

describe("built-in samples listed unavailable", () => {
  const plantedFailed = {
    seedId: PLANTED_SAMPLE_SEED_ID,
    name: PLANTED_SAMPLE_NAME,
    reason: "asset-missing" as const,
    sentence: "This sample's file is not in its provider package, so it was not copied.",
  };
  const secondFailed = {
    seedId: SAMPLE_SEED_ID,
    name: "Sample (DuckDB)",
    reason: "copy-failed" as const,
    sentence: "This sample could not be copied into the server's data directory (EACCES).",
  };
  const focus = () => {
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
  };
  const managedCalls = (fetchMock: ReturnType<typeof mockGlobalFetch>) =>
    fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/connections/managed")).length;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    restoreGlobalFetch();
    delete process.env.NEXT_PUBLIC_MANAGED_POLL_MS;
    delete process.env.NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS;
  });

  test("keeps the server's unavailable samples without the dismissed ones", async () => {
    // Dismiss the LibreDB sample through the public API: deleting a seed copy records the dismissal.
    storage.saveConnection(makeConnection({ id: "dismissed-sample", seedId: SAMPLE_SEED_ID }));
    storage.deleteConnection("dismissed-sample");
    mockGlobalFetch({
      "/api/connections/managed": {
        ok: true,
        json: { connections: [], pendingSeeds: [], unavailableSamples: [plantedFailed, secondFailed] },
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));

    await waitFor(() => {
      expect(result.current.unavailableSamples).toEqual([plantedFailed]);
    });
    // Never a connection.
    expect(result.current.connections.some((c) => c.seedId === PLANTED_SAMPLE_SEED_ID)).toBe(false);
  });

  test("an answer without the field, or with a field that is not a list, reads as none", async () => {
    // Rows, then an answer without the field, then rows again, then a field that is not a list.
    const answers = [
      { connections: [], pendingSeeds: [], unavailableSamples: [plantedFailed] },
      { connections: [], pendingSeeds: [] },
      { connections: [], pendingSeeds: [], unavailableSamples: [plantedFailed] },
      { connections: [], pendingSeeds: [], unavailableSamples: "none" },
    ];
    let calls = 0;
    mockGlobalFetch({
      "/api/connections/managed": () => {
        calls += 1;
        return { ok: true, json: answers[Math.min(calls, answers.length) - 1] };
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    const { result } = renderHook(() => useConnectionManager(true));
    await waitFor(() => {
      expect(result.current.unavailableSamples).toEqual([plantedFailed]);
    });
    focus();
    await waitFor(() => {
      expect(calls).toBe(2);
      expect(result.current.unavailableSamples).toEqual([]);
    });
    focus();
    await waitFor(() => {
      expect(result.current.unavailableSamples).toEqual([plantedFailed]);
    });
    focus();
    await waitFor(() => {
      expect(calls).toBe(4);
      expect(result.current.unavailableSamples).toEqual([]);
    });
  });

  test("the pending-seed poll shows a sample whose copy failed", async () => {
    process.env.NEXT_PUBLIC_MANAGED_POLL_MS = "25";
    let calls = 0;
    const fetchMock = mockGlobalFetch({
      "/api/connections/managed": () => {
        calls += 1;
        return calls === 1
          ? { ok: true, json: { connections: [], pendingSeeds: [PLANTED_SAMPLE_SEED_ID] } }
          : { ok: true, json: { connections: [], pendingSeeds: [], unavailableSamples: [plantedFailed] } };
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });

    const { result } = renderHook(() => useConnectionManager(true));
    expect(result.current.unavailableSamples).toEqual([]);

    await waitFor(
      () => {
        expect(result.current.unavailableSamples).toEqual([plantedFailed]);
      },
      { timeout: 3000 },
    );
    expect(managedCalls(fetchMock)).toBeGreaterThanOrEqual(2);
  });

  test("a quiet refresh that fails keeps the unavailable samples it had", async () => {
    let calls = 0;
    const fetchMock = mockGlobalFetch({
      "/api/connections/managed": () => {
        calls += 1;
        return calls === 1
          ? { ok: true, json: { connections: [], pendingSeeds: [], unavailableSamples: [plantedFailed] } }
          : { status: 500, json: { error: "Failed to load managed connections" } };
      },
      "/api/db/health": { ok: true, json: { status: "healthy" } },
    });
    const { result } = renderHook(() => useConnectionManager(true));
    await waitFor(() => {
      expect(result.current.unavailableSamples).toEqual([plantedFailed]);
    });
    const before = result.current.unavailableSamples;

    focus();
    await waitFor(() => {
      expect(managedCalls(fetchMock)).toBe(2);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.unavailableSamples).toBe(before);
  });
});

// =============================================================================
// The loading state while a read of the open connection is due (#3762)
// =============================================================================
//
// The shell issues a connection's read from an effect, after the render that opened it has painted, so the hook says it
// is reading from that render on, and every way a read can end, or never be issued, says it no longer is.
describe("the loading state of the connection the shell opens (#3762)", () => {
  beforeEach(() => {
    localStorage.clear();
    mockToastError.mockClear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  const A = makeConnection({ id: "conn-a", name: "A" });

  /** Capabilities as `/api/db/provider-meta` answers them for B, and the routes B's read reaches past them. */
  interface Ending {
    readonly capabilities?: Record<string, unknown>;
    readonly routes?: Record<string, MockFetchResponse | ((req: Request) => Promise<MockFetchResponse>)>;
    /** The objects B is left holding, by name. */
    readonly names: string[];
    readonly error: string | null;
  }

  const SCHEMA_CAPABILITIES = {
    queryLanguage: "sql",
    containerLevels: [{ id: "schema" }],
    objectKinds: PG_OBJECT_KINDS,
  };
  const CATALOG_CAPABILITIES = {
    queryLanguage: "sql",
    catalogSessions: true,
    containerLevels: [{ id: "catalog" }, { id: "schema" }],
    objectKinds: PG_OBJECT_KINDS,
  };
  /** The databases for no `parent`, a database's schemas under one. */
  const containers =
    (databases: string[], schemas: string[]) =>
    async (req: Request): Promise<MockFetchResponse> => {
      const { parent } = (await req.json()) as { parent?: string[] };
      const names = parent === undefined ? databases : schemas;
      return { ok: true, json: names.map((name) => ({ path: [...(parent ?? []), name], name })) };
    };

  const ENDINGS: Record<string, Ending> = {
    "answers with its objects": {
      routes: { "/api/db/objects/inventory": inventoryRoute(OBJECTS) },
      names: ["users", "orders"],
      error: null,
    },
    fails: {
      routes: { "/api/db/objects/inventory": { ok: false, status: 500, json: { error: "boom" } } },
      names: [],
      error: "boom",
    },
    "reads no object tree, because the session offers none": {
      capabilities: { ...SCHEMA_CAPABILITIES, supportsObjectTree: false },
      names: [],
      error: null,
    },
    "finds no database on a server-level connection": {
      capabilities: CATALOG_CAPABILITIES,
      routes: { "/api/db/objects/containers": containers([], []) },
      names: [],
      error: null,
    },
    "finds no schema in the chosen database": {
      capabilities: CATALOG_CAPABILITIES,
      routes: { "/api/db/objects/containers": containers(["shop"], []) },
      names: [],
      error: null,
    },
    "asks for nothing, because no relation kind is declared": {
      capabilities: {
        ...SCHEMA_CAPABILITIES,
        objectKinds: [{ id: "function", role: "routine", label: "F", labelPlural: "Fs" }],
      },
      names: [],
      error: null,
    },
  };

  /** Whether `req` is a read of A. */
  const ofA = async (req: Request) =>
    ((await req.clone().json()) as { connection?: { id?: string } }).connection?.id === A.id;

  /** A's read answers its objects; B's reads answer as `ending` says. */
  function install(ending: Ending) {
    const ofB = Object.fromEntries(
      Object.entries(ending.routes ?? {}).map(([path, route]) => [
        path,
        async (req: Request) =>
          (await ofA(req)) ? inventoryRoute(OBJECTS)(req) : typeof route === "function" ? route(req) : route,
      ]),
    );
    mockGlobalFetch({
      "/api/db/provider-meta": async (req: Request) => {
        const capabilities = (await ofA(req)) ? SCHEMA_CAPABILITIES : (ending.capabilities ?? SCHEMA_CAPABILITIES);
        return { ok: true, json: { capabilities, labels: {} } };
      },
      "/api/db/objects/inventory": inventoryRoute(OBJECTS),
      ...ofB,
    });
  }

  /** The hook with A open and read, recording whether each render says it is reading and which connection it serves. */
  async function openOnA() {
    const renders: { open: string | undefined; loading: boolean }[] = [];
    const hook = renderHook(() => {
      const manager = useConnectionManager(true);
      renders.push({ open: manager.activeConnection?.id, loading: manager.isLoadingSchema });
      return manager;
    });
    await act(async () => {
      hook.result.current.setActiveConnection(A);
    });
    await act(async () => {
      await hook.result.current.fetchSchema(A);
    });
    expect(hook.result.current.schema.map((object) => object.name)).toEqual(["users", "orders"]);
    expect(hook.result.current.isLoadingSchema).toBe(false);
    renders.length = 0;
    return { ...hook, renders };
  }

  for (const [path, ending] of Object.entries(ENDINGS)) {
    test(`says it reads from the render that opens a connection until its read ${path}`, async () => {
      install(ending);
      const { result, renders } = await openOnA();
      const b = makeConnection({ id: "conn-b", name: "B" });

      await act(async () => {
        result.current.setActiveConnection(b);
      });
      const opened = renders.filter((render) => render.open === b.id);
      expect(opened.length).toBeGreaterThan(0);
      expect(opened.map((render) => render.loading)).toEqual(opened.map(() => true));

      await act(async () => {
        await result.current.fetchSchema(b);
      });
      expect(result.current.isLoadingSchema).toBe(false);
      expect(result.current.schema.map((object) => object.name)).toEqual(ending.names);
      expect(result.current.schemaError).toBe(ending.error);
    });
  }

  test("no render that opens another connection states the failure of the one it left", async () => {
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, json: { capabilities: SCHEMA_CAPABILITIES, labels: {} } },
      "/api/db/objects/inventory": { ok: false, status: 500, json: { error: "refused for A" } },
    });
    const renders: { open: string | undefined; error: string | null }[] = [];
    const { result } = renderHook(() => {
      const manager = useConnectionManager(true);
      renders.push({ open: manager.activeConnection?.id, error: manager.schemaError });
      return manager;
    });
    await act(async () => {
      result.current.setActiveConnection(A);
    });
    await act(async () => {
      await result.current.fetchSchema(A);
    });
    expect(result.current.schemaError).toBe("refused for A");
    renders.length = 0;

    await act(async () => {
      result.current.setActiveConnection(makeConnection({ id: "conn-b", name: "B" }));
    });
    expect(renders.length).toBeGreaterThan(0);
    expect(renders).toEqual(renders.map(() => ({ open: "conn-b", error: null })));

    renders.length = 0;
    await act(async () => {
      result.current.setActiveConnection(null);
    });
    expect(renders.length).toBeGreaterThan(0);
    expect(renders).toEqual(renders.map(() => ({ open: undefined, error: null })));
  });

  // The message goes with the last read that ended, as the objects do: back on A before B's read ends, that is still
  // A's failure, and once B's has ended nothing is known of A until A is read again.
  test("coming back to a connection whose read failed states its message again only while no other read has ended", async () => {
    let releaseB = () => {};
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, json: { capabilities: SCHEMA_CAPABILITIES, labels: {} } },
      "/api/db/objects/inventory": async (req: Request) => {
        if (await ofA(req)) return { ok: false, status: 500, json: { error: "refused for A" } };
        await gateB;
        return inventoryRoute(OBJECTS)(req);
      },
    });
    const { result } = renderHook(() => useConnectionManager(true));
    const b = makeConnection({ id: "conn-b", name: "B" });
    await act(async () => {
      await openAndRead(result.current, A);
    });
    expect(result.current.schemaError).toBe("refused for A");

    let readOfB = Promise.resolve();
    await act(async () => {
      readOfB = openAndRead(result.current, b);
    });
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schemaError).toBeNull();
    await act(async () => {
      result.current.setActiveConnection(A);
    });
    expect(result.current.schemaError).toBe("refused for A");

    await act(async () => {
      result.current.setActiveConnection(b);
    });
    await act(async () => {
      releaseB();
      await readOfB;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["users", "orders"]);
    await act(async () => {
      result.current.setActiveConnection(A);
    });
    expect(result.current.schemaError).toBeNull();
    expect(result.current.isLoadingSchema).toBe(true);
    await act(async () => {
      await result.current.fetchSchema(A);
    });
    expect(result.current.schemaError).toBe("refused for A");
  });

  test("a retry of the same connection that answers withdraws its failure and draws its objects", async () => {
    let refuse = true;
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, json: { capabilities: SCHEMA_CAPABILITIES, labels: {} } },
      "/api/db/objects/inventory": async (req: Request) =>
        refuse ? { ok: false, status: 500, json: { error: "refused for A" } } : inventoryRoute(OBJECTS)(req),
    });
    const { result } = renderHook(() => useConnectionManager(true));
    await act(async () => {
      await openAndRead(result.current, A);
    });
    expect(result.current.schemaError).toBe("refused for A");

    refuse = false;
    await act(async () => {
      await result.current.fetchSchema(A);
    });
    expect(result.current.schemaError).toBeNull();
    expect(result.current.schema.map((object) => object.name)).toEqual(["users", "orders"]);
  });

  test("says it reads from the render the page opens a connection whose reads resume billed compute, until its read is held", async () => {
    install({ capabilities: { ...SCHEMA_CAPABILITIES, resumesBilledCompute: true }, names: [], error: null });
    const { result, renders } = await openOnA();
    const b = makeConnection({ id: "conn-b", name: "B" });

    // The page's own choice, not the person's, so B is not used and its read stops at its declaration.
    await act(async () => {
      result.current.activateFallback(b);
    });
    const opened = renders.filter((render) => render.open === b.id);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.map((render) => render.loading)).toEqual(opened.map(() => true));

    await act(async () => {
      await result.current.fetchSchema(b);
    });
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaError).toBeNull();
  });

  test("never says it reads a connection that defers its scan, on the render that opens it either", async () => {
    // A's first read answers at once; its reread is still out when B opens, and is never answered.
    let calls = 0;
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, json: { capabilities: SCHEMA_CAPABILITIES, labels: {} } },
      "/api/db/objects/inventory": async (req: Request) => {
        calls += 1;
        if (calls > 1) await new Promise(() => {});
        return inventoryRoute(OBJECTS)(req);
      },
    });
    const { result, renders } = await openOnA();
    await act(async () => {
      void result.current.fetchSchema(A);
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);
    const b = makeConnection({ id: "conn-b", name: "B", skipObjectScan: true });

    await act(async () => {
      result.current.setActiveConnection(b);
    });
    await act(async () => {
      await result.current.fetchSchema(b);
    });
    const opened = renders.filter((render) => render.open === b.id);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.map((render) => render.loading)).toEqual(opened.map(() => false));
    expect(result.current.schema).toEqual([]);
  });

  test("says it reads nothing while no connection is open, a read of the closed one in flight included", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockGlobalFetch({
      "/api/db/provider-meta": { ok: true, json: { capabilities: SCHEMA_CAPABILITIES, labels: {} } },
      "/api/db/objects/inventory": async (req: Request) => {
        await gate;
        return inventoryRoute(OBJECTS)(req);
      },
    });
    const renders: { open: string | undefined; loading: boolean }[] = [];
    const { result } = renderHook(() => {
      const manager = useConnectionManager(true);
      renders.push({ open: manager.activeConnection?.id, loading: manager.isLoadingSchema });
      return manager;
    });

    let read: Promise<void> = Promise.resolve();
    await act(async () => {
      result.current.setActiveConnection(A);
    });
    await act(async () => {
      read = result.current.fetchSchema(A);
      await Promise.resolve();
    });
    expect(result.current.isLoadingSchema).toBe(true);

    renders.length = 0;
    await act(async () => {
      result.current.setActiveConnection(null);
    });
    expect(renders.length).toBeGreaterThan(0);
    expect(renders.map((render) => [render.open, render.loading])).toEqual(renders.map(() => [undefined, false]));

    await act(async () => {
      release?.();
      await read;
    });
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schema).toEqual([]);
  });
});

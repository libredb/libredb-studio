import "../setup-dom";

import { describe, test, expect, mock } from "bun:test";
import { DIALECT_REQUEST_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { act } from "@testing-library/react";
import { defaultClientCatalog, renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { PLANTED_REFUSAL_CODE, publishedPlantedClientCatalog } from "../helpers/planted-client-catalog";
import { plantedEditorEngine } from "../helpers/planted-editor-engine";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";

import { useConnectionAdapter } from "@/workspace/hooks/use-connection-adapter";
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/workspace/types";
import { relationObjects, type DetailedObject } from "@/lib/db/detailed-object";
import type {
  Container,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectProfileInput,
  ObjectRequestInput,
  ProviderCapabilities,
  SqlWritingAnswer,
  SqlWritingInput,
} from "@/lib/db/types";
import type { ColumnSchema } from "@/lib/types";
import type { ProfileData } from "@/lib/export/data-profile";
import { SAMPLED_MARKER } from "../fixtures/sampled-schema";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id-sentences";

// ── Test Data ───────────────────────────────────────────────────────────────

const makeWorkspaceConnection = (overrides: Partial<WorkspaceConnection> = {}): WorkspaceConnection => ({
  id: "ws-conn-1",
  name: "Platform DB",
  type: "postgres",
  ...overrides,
});

/**
 * The host's object reader (#789, B76). Required on the hook, so every case supplies one; the
 * cases that exercise it replace it with their own and assert what it was asked.
 */
const noObjectReads: WorkspaceObjectReader = {
  listContainers: async () => [],
  countObjects: async () => ({}),
  listObjects: async () => [],
};

const makeSchema = (): DetailedObject[] => [
  {
    name: "users",
    kind: "table",
    path: ["users"],
    columns: [
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "email", type: "varchar", nullable: false, isPrimary: false },
    ],
    indexes: [{ name: "users_pkey", columns: ["id"], unique: true }],
    rowCount: 100,
  },
  {
    name: "orders",
    kind: "table",
    path: ["orders"],
    columns: [
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "user_id", type: "integer", nullable: false, isPrimary: false },
    ],
    indexes: [{ name: "orders_pkey", columns: ["id"], unique: true }],
    rowCount: 500,
  },
];

// =============================================================================
// useConnectionAdapter Tests
// =============================================================================
describe("useConnectionAdapter", () => {
  // ── Initializes with first connection as active ─────────────────────────

  test("initializes with first connection as active", () => {
    const connections = [
      makeWorkspaceConnection({ id: "c1", name: "DB One" }),
      makeWorkspaceConnection({ id: "c2", name: "DB Two" }),
    ];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    expect(result.current.activeConnection).not.toBeNull();
    expect(result.current.activeConnection!.id).toBe("c1");
    expect(result.current.activeConnection!.name).toBe("DB One");
    expect(result.current.activeConnection!.managed).toBe(true);
  });

  // ── Returns null activeConnection when connections array is empty ───────

  test("returns null activeConnection when connections array is empty", () => {
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections: [], onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    expect(result.current.connections).toEqual([]);
    expect(result.current.activeConnection).toBeNull();
    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.connectionPulse).toBeNull();
  });

  // ── setActiveConnection updates active connection ───────────────────────

  test("setActiveConnection updates active connection", () => {
    const connections = [
      makeWorkspaceConnection({ id: "c1", name: "DB One" }),
      makeWorkspaceConnection({ id: "c2", name: "DB Two" }),
    ];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    expect(result.current.activeConnection!.id).toBe("c1");

    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });

    expect(result.current.activeConnection!.id).toBe("c2");
    expect(result.current.activeConnection!.name).toBe("DB Two");
  });

  // ── fetchSchema calls onSchemaFetch and updates schema state ────────────

  test("fetchSchema calls onSchemaFetch and updates schema state", async () => {
    const schemaData = makeSchema();
    const onSchemaFetch = mock(() => Promise.resolve(schemaData));

    const connections = [makeWorkspaceConnection({ id: "c1" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });

    // Verify onSchemaFetch was called with the connection ID
    expect(onSchemaFetch).toHaveBeenCalledTimes(1);
    expect(onSchemaFetch).toHaveBeenCalledWith("c1");

    // Verify schema was set
    expect(result.current.schema).toEqual(schemaData);

    // Verify schemaContext derived value
    expect(result.current.schemaContext).toBe(JSON.stringify(schemaData));

    // Verify loading is done
    expect(result.current.isLoadingSchema).toBe(false);
  });

  /**
   * #1089 3.4 and E13, on the embedded shell: a host's object may carry the readable ranges of
   * a user who is not root, and a piece can be a single key. The schema keeps the host's array for
   * the two generators, and `schemaContext`, which the AI panels post to the model, leaves it out.
   */
  test("schemaContext leaves out the readable ranges the schema keeps as the host gave them", async () => {
    const ranges = [
      { key: "grant-key-a" },
      { prefix: "grant-prefix-b/" },
      { start: "grant-start-c", end: "grant-end-d" },
    ];
    const [users, orders] = makeSchema();
    const onSchemaFetch = mock(() => Promise.resolve([{ ...users, readRanges: ranges }, orders]));
    const connections = [makeWorkspaceConnection({ id: "c1" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });

    expect(result.current.schema[0]?.readRanges).toBe(ranges);
    expect(result.current.schemaContext).toBe(JSON.stringify(makeSchema()));
    expect(result.current.schemaContext).not.toContain("grant-");
  });

  /** The workspace's `schemaContext` drops a sampled column, and its `schema` keeps it. */
  test("schemaContext leaves out a column the engine only inferred from sampled data", async () => {
    const [users, orders] = makeSchema();
    const sampled = {
      name: SAMPLED_MARKER,
      type: "text",
      nullable: true,
      isPrimary: false,
      provenance: "sampled" as const,
    };
    const onSchemaFetch = mock(() => Promise.resolve([{ ...users, columns: [...users.columns, sampled] }, orders]));
    const connections = [makeWorkspaceConnection({ id: "c1" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });

    expect(result.current.schema[0]?.columns.map((column) => column.name)).toContain(SAMPLED_MARKER);
    expect(result.current.schemaContext).toBe(JSON.stringify(makeSchema()));
  });

  // ── fetchSchema sets isLoadingSchema during fetch ───────────────────────

  test("fetchSchema sets isLoadingSchema during fetch", async () => {
    let resolveSchema: ((value: DetailedObject[]) => void) | undefined;
    const schemaPromise = new Promise<DetailedObject[]>((resolve) => {
      resolveSchema = resolve;
    });
    const onSchemaFetch = mock(() => schemaPromise);

    const connections = [makeWorkspaceConnection({ id: "c1" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    // Start fetching schema (don't await)
    let fetchPromise: Promise<void>;
    act(() => {
      fetchPromise = result.current.fetchSchema(result.current.connections[0]);
    });

    // isLoadingSchema should be true while waiting
    expect(result.current.isLoadingSchema).toBe(true);

    // Resolve the schema request
    resolveSchema!(makeSchema());

    await act(async () => {
      await fetchPromise!;
    });

    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schema).toHaveLength(2);
  });

  // ── fetchSchema error sets empty schema ─────────────────────────────────

  test("fetchSchema error sets empty schema", async () => {
    const onSchemaFetch = mock(() => Promise.reject(new Error("Connection refused")));

    const connections = [makeWorkspaceConnection({ id: "c1" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  // ── Updates connections when props change ───────────────────────────────

  test("updates connections when props change", () => {
    const initialConnections = [makeWorkspaceConnection({ id: "c1", name: "DB One" })];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result, rerender } = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      {
        initialProps: { connections: initialConnections },
      },
    );

    expect(result.current.connections).toHaveLength(1);
    expect(result.current.connections[0].id).toBe("c1");

    // Rerender with updated connections
    const updatedConnections = [
      makeWorkspaceConnection({ id: "c1", name: "DB One" }),
      makeWorkspaceConnection({ id: "c2", name: "DB Two" }),
      makeWorkspaceConnection({ id: "c3", name: "DB Three", type: "mysql" }),
    ];

    rerender({ connections: updatedConnections });

    expect(result.current.connections).toHaveLength(3);
    expect(result.current.connections[2].id).toBe("c3");
    expect(result.current.connections[2].type).toBe("mysql");
    expect(result.current.connections[2].managed).toBe(true);
  });

  // ── Resets activeConnection when it is removed from connections ─────────

  test("resets activeConnection when it is removed from connections", async () => {
    const initialConnections = [
      makeWorkspaceConnection({ id: "c1", name: "DB One" }),
      makeWorkspaceConnection({ id: "c2", name: "DB Two" }),
    ];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result, rerender } = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      {
        initialProps: { connections: initialConnections },
      },
    );

    // Set active to c2
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.activeConnection!.id).toBe("c2");

    // Remove c2 from connections
    const updatedConnections = [makeWorkspaceConnection({ id: "c1", name: "DB One" })];

    rerender({ connections: updatedConnections });

    // Synchronous on purpose: the fallback is committed DURING the render that
    // dropped c2 — adjusting state while rendering re-runs the hook before anything
    // commits — so it must already hold here. A `waitFor` would also pass against an
    // effect that repairs the selection one render late.
    expect(result.current.activeConnection!.id).toBe("c1");
  });

  // ── Resets activeConnection to null when all connections removed ─────────

  test("resets activeConnection to null when all connections removed", async () => {
    const initialConnections = [makeWorkspaceConnection({ id: "c1", name: "DB One" })];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result, rerender } = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      {
        initialProps: { connections: initialConnections },
      },
    );

    expect(result.current.activeConnection!.id).toBe("c1");

    // Remove all connections
    rerender({ connections: [] });

    // Synchronous for the same reason as the test above.
    expect(result.current.activeConnection).toBeNull();
  });

  // ── Clearing the selection falls back to the host's first connection ────

  /**
   * Documents a real change: while the selection was held as an object,
   * `setActiveConnection(null)` left `activeConnection` null even with a non-empty
   * list. It is now a request to clear the CHOICE, and the render-phase guard
   * immediately commits the host's first connection again — the same value a fresh
   * mount shows.
   *
   * Unreachable from the shipped shell: the adapter's setter is passed only to
   * `Sidebar`'s `onSelectConnection`, typed `(connection: DatabaseConnection) => void`,
   * so nothing hands it null. Pinned here so the semantic is a decision, not a
   * discovery.
   */
  test("clearing the selection falls back to the first connection, not null", () => {
    const connections = [
      makeWorkspaceConnection({ id: "c1", name: "DB One" }),
      makeWorkspaceConnection({ id: "c2", name: "DB Two" }),
    ];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.activeConnection!.id).toBe("c2");

    act(() => {
      result.current.setActiveConnection(null);
    });

    expect(result.current.activeConnection!.id).toBe("c1");
  });

  // ── The active connection follows the host's latest object ──────────────

  /**
   * The selection is held by id, not by object. Holding the object meant that a
   * host renaming a connection in place kept serving the captured one: the
   * "is it still in the list?" check passed on id, so nothing ever re-synced.
   */
  test("the active connection follows the host's latest object for that id", () => {
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result, rerender } = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      {
        initialProps: { connections: [makeWorkspaceConnection({ id: "c1", name: "DB One" })] },
      },
    );

    expect(result.current.activeConnection!.name).toBe("DB One");

    rerender({ connections: [makeWorkspaceConnection({ id: "c1", name: "DB One, renamed" })] });

    expect(result.current.activeConnection!.id).toBe("c1");
    expect(result.current.activeConnection!.name).toBe("DB One, renamed");
  });

  // ── The resolved fallback is sticky against host reordering ──────────

  /**
   * The fallback resolves ONCE and is then held by id. A positional
   * `?? connections[0]` re-resolved on every render, so a host that prepended or
   * reordered its list moved the selection to a database the user never picked --
   * and StudioWorkspace keys its schema fetch on `activeConnection?.id`, so the
   * editor silently changed database and re-fetched a schema.
   */
  test("keeps the implicitly selected connection when the host reorders its list", () => {
    const onSchemaFetch = mock(() => Promise.resolve([]));
    const a = makeWorkspaceConnection({ id: "c1", name: "DB One" });
    const b = makeWorkspaceConnection({ id: "c2", name: "DB Two" });

    const { result, rerender } = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      {
        initialProps: { connections: [a, b] },
      },
    );

    expect(result.current.activeConnection!.id).toBe("c1");

    // Same two connections, host order flipped. Nothing was selected by the user,
    // so only the committed fallback can keep this on c1.
    rerender({ connections: [b, a] });

    expect(result.current.activeConnection!.id).toBe("c1");
    expect(result.current.activeConnection!.name).toBe("DB One");
  });

  test("the fallback chosen after a removal is itself sticky across a later reorder", () => {
    const onSchemaFetch = mock(() => Promise.resolve([]));
    const c1 = makeWorkspaceConnection({ id: "c1", name: "DB One" });
    const c2 = makeWorkspaceConnection({ id: "c2", name: "DB Two" });
    const c3 = makeWorkspaceConnection({ id: "c3", name: "DB Three" });

    const { result, rerender } = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      {
        initialProps: { connections: [c1, c2, c3] },
      },
    );

    act(() => {
      result.current.setActiveConnection(result.current.connections[2]);
    });
    expect(result.current.activeConnection!.id).toBe("c3");

    // c3 is dropped by the host: the fallback takes over.
    rerender({ connections: [c1, c2] });
    expect(result.current.activeConnection!.id).toBe("c1");

    // ...and that replacement must be held too, not re-resolved positionally.
    rerender({ connections: [c2, c1] });
    expect(result.current.activeConnection!.id).toBe("c1");
  });

  // ── Maps WorkspaceConnection to DatabaseConnection correctly ────────────

  test("maps WorkspaceConnection to DatabaseConnection with managed flag", () => {
    const connections = [makeWorkspaceConnection({ id: "c1", name: "Platform DB", type: "mysql" })];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    const mapped = result.current.connections[0];
    expect(mapped.id).toBe("c1");
    expect(mapped.name).toBe("Platform DB");
    expect(mapped.type).toBe("mysql");
    expect(mapped.managed).toBe(true);
    expect(mapped.createdAt).toBeInstanceOf(Date);
  });

  // ── setConnections is a no-op ──────────────────────────────────────────

  test("setConnections is a no-op (connections are externally managed)", () => {
    const connections = [makeWorkspaceConnection({ id: "c1" })];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    // Calling setConnections should not throw and should not change connections
    act(() => {
      result.current.setConnections([]);
    });

    expect(result.current.connections).toHaveLength(1);
  });

  // ── connectionPulse is always null ─────────────────────────────────────

  test("connectionPulse is always null (no health check in adapter)", () => {
    const connections = [makeWorkspaceConnection({ id: "c1" })];
    const onSchemaFetch = mock(() => Promise.resolve([]));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    expect(result.current.connectionPulse).toBeNull();
  });

  // ── Provider metadata (#427) ───────────────────────────────────────────

  describe("provider metadata", () => {
    // A planted engine with a dialect of its own, its name generated at run time, served in the catalog each case renders
    // in beside the published catalog's engines (the other connection's PostgreSQL among them): the host declares the
    // five members below for it.
    const planted = plantedEditorEngine();
    const plantedType = planted.engine.id as WorkspaceConnection["type"];
    const published = defaultClientCatalog();
    const catalog = {
      catalog: { engines: [...published.engines, planted.engine], unavailable: published.unavailable },
    };
    const plantedCapabilities = {
      queryLanguage: "json",
      queryDialect: planted.capabilities.queryDialect,
      tablesAreDerivedGroupings: true,
      supportsMaintenance: true,
      maintenanceOperations: ["analyze"],
    } as unknown as NonNullable<WorkspaceConnection["capabilities"]>;

    test("is null when the host declares no capabilities", () => {
      const connections = [makeWorkspaceConnection({ id: "c1" })];
      const onSchemaFetch = mock(() => Promise.resolve([]));

      const { result } = renderHook(() =>
        useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      );

      expect(result.current.metadata).toBeNull();
    });

    test("reports the active connection's declared capabilities", () => {
      const connections = [
        makeWorkspaceConnection({ id: "c1", type: plantedType, capabilities: plantedCapabilities }),
        makeWorkspaceConnection({ id: "c2" }),
      ];
      const onSchemaFetch = mock(() => Promise.resolve([]));

      const { result } = renderHook(
        () => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
        catalog,
      );

      expect(result.current.metadata?.capabilities.queryDialect).toBe(planted.capabilities.queryDialect);
    });

    test("follows the active connection when it changes", () => {
      const connections = [
        makeWorkspaceConnection({ id: "c1", type: plantedType, capabilities: plantedCapabilities }),
        makeWorkspaceConnection({ id: "c2" }),
      ];
      const onSchemaFetch = mock(() => Promise.resolve([]));

      const { result } = renderHook(
        () => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
        catalog,
      );

      act(() => {
        result.current.setActiveConnection(result.current.connections[1]);
      });

      expect(result.current.metadata).toBeNull();
    });

    test("passes the host's labels through when it declares them", () => {
      const labels = { vacuumAction: "Memory Doctor" } as unknown as NonNullable<WorkspaceConnection["labels"]>;
      const connections = [
        makeWorkspaceConnection({ id: "c1", type: plantedType, capabilities: plantedCapabilities, labels }),
      ];
      const onSchemaFetch = mock(() => Promise.resolve([]));

      const { result } = renderHook(
        () => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
        catalog,
      );

      expect(result.current.metadata?.labels?.vacuumAction).toBe("Memory Doctor");
    });

    // `ProviderMetadata.labels` is optional precisely so this case needs no cast:
    // a host that knows only the capabilities leaves the wording to studio's own
    // fallbacks, and every consumer reads labels through `?.` (#427).
    test("leaves labels absent when the host declares only capabilities", () => {
      const connections = [makeWorkspaceConnection({ id: "c1", type: plantedType, capabilities: plantedCapabilities })];
      const onSchemaFetch = mock(() => Promise.resolve([]));

      const { result } = renderHook(
        () => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
        catalog,
      );

      expect(result.current.metadata?.labels).toBeUndefined();
    });
  });

  // ── The no-scan escape hatch, embedded (#765) ──────────────────────────────
  //
  // The two shells render different chrome and a change verified in one is not verified
  // in the other (AGENTS.md), so the deferral is asserted here on its own terms: this hook
  // is the embedded shell's whole connection layer, and the host is the only party that
  // can declare the flag.
  describe("deferring the object scan", () => {
    test("a host connection that defers its scan is never read", async () => {
      const onSchemaFetch = mock(() => Promise.resolve(makeSchema()));
      const connections = [makeWorkspaceConnection({ id: "c1", skipObjectScan: true })];

      const { result } = renderHook(() =>
        useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      );

      await act(async () => {
        await result.current.fetchSchema(result.current.connections[0]);
      });

      expect(onSchemaFetch).not.toHaveBeenCalled();
      expect(result.current.objectScanDeferred).toBe(true);
    });

    // The control for the assertion above: same hook, same host callback, flag removed.
    test("control: the same connection without the flag is read", async () => {
      const onSchemaFetch = mock(() => Promise.resolve(makeSchema()));
      const connections = [makeWorkspaceConnection({ id: "c1" })];

      const { result } = renderHook(() =>
        useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      );

      await act(async () => {
        await result.current.fetchSchema(result.current.connections[0]);
      });

      expect(onSchemaFetch).toHaveBeenCalledWith("c1");
      expect(result.current.objectScanDeferred).toBe(false);
    });

    test("the host's flag survives the mapping into a DatabaseConnection", () => {
      const onSchemaFetch = mock(() => Promise.resolve([]));
      const connections = [makeWorkspaceConnection({ id: "c1", skipObjectScan: true })];

      const { result } = renderHook(() =>
        useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      );

      // The mapper writes a fixed field list, so a field it forgets is dropped silently -
      // and the tree would then read the catalog the host asked it not to.
      expect(result.current.connections[0].skipObjectScan).toBe(true);
    });

    test("loadObjects performs the read the host deferred, and stops deferring", async () => {
      const onSchemaFetch = mock(() => Promise.resolve(makeSchema()));
      const connections = [makeWorkspaceConnection({ id: "c1", skipObjectScan: true })];

      const { result } = renderHook(() =>
        useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      );

      await act(async () => {
        await result.current.fetchSchema(result.current.connections[0]);
      });
      expect(onSchemaFetch).not.toHaveBeenCalled();

      await act(async () => {
        result.current.loadObjects();
      });

      expect(onSchemaFetch).toHaveBeenCalledWith("c1");
      expect(result.current.objectScanDeferred).toBe(false);
      expect(result.current.schema).toHaveLength(2);
    });

    // D31, embedded: the host's previous connection is not evidence about this one.
    test("deferring a connection drops the tables the previous one loaded", async () => {
      const onSchemaFetch = mock(() => Promise.resolve(makeSchema()));
      const connections = [
        makeWorkspaceConnection({ id: "c1" }),
        makeWorkspaceConnection({ id: "c2", skipObjectScan: true }),
      ];

      const { result } = renderHook(() =>
        useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      );

      await act(async () => {
        await result.current.fetchSchema(result.current.connections[0]);
      });
      expect(result.current.schema).toHaveLength(2);

      await act(async () => {
        await result.current.fetchSchema(result.current.connections[1]);
      });

      expect(result.current.schema).toEqual([]);
      expect(result.current.schemaContext).toBe("[]");
    });

    test("loadObjects with no active connection reads nothing", async () => {
      const onSchemaFetch = mock(() => Promise.resolve(makeSchema()));

      const { result } = renderHook(() =>
        useConnectionAdapter({ connections: [], onSchemaFetch, onObjectsFetch: noObjectReads }),
      );

      await act(async () => {
        result.current.loadObjects();
      });

      expect(onSchemaFetch).not.toHaveBeenCalled();
      expect(result.current.objectScanDeferred).toBe(false);
    });
  });
});

// =============================================================================
// The object model in the embedded shell (#789, Task 25c)
// =============================================================================
//
// This shell has NO object routes: it holds no credentials and calls back into its host for
// every reading, so unlike the standalone app it cannot fetch an inventory and tag anything
// itself. What it can do is stop flattening what the host already knows, which is what
// `onSchemaFetch` returning `DetailedObject[]` buys. AGENTS.md is explicit that the two
// shells are different chrome and that a change verified in one is not verified in the
// other, so the same property is asserted here rather than inferred from the other hook.
describe("useConnectionAdapter and the object model", () => {
  const capabilities = {
    queryLanguage: "sql",
    objectKinds: [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true },
      { id: "procedure", role: "routine", label: "Procedure", labelPlural: "Procedures" },
    ],
  } as unknown as ProviderCapabilities;

  test("the kind and the segments the HOST declares reach the consumers unchanged", async () => {
    const hostObjects: DetailedObject[] = [
      { name: "users", kind: "table", path: ["public", "users"], columns: [], indexes: [] },
      {
        name: "recalculate_totals",
        kind: "procedure",
        path: ["public", "recalculate_totals"],
        columns: [],
        indexes: [],
      },
    ];
    const connections = [makeWorkspaceConnection()];
    const onSchemaFetch = mock(() => Promise.resolve(hostObjects));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.activeConnection!);
    });

    expect(result.current.schema.map((object) => [object.name, object.kind])).toEqual([
      ["users", "table"],
      ["recalculate_totals", "procedure"],
    ]);
    expect(result.current.schema[0].path).toEqual(["public", "users"]);
    // The consumer-level consequence: the routine is not drawn as a relation. Nothing in
    // the flat shape could have expressed this, because it had no kind to refuse by.
    expect(relationObjects(result.current.schema, capabilities).map((object) => object.name)).toEqual(["users"]);
  });

  test("a host that declares no kinds keeps every object, because nothing said otherwise", async () => {
    // The control, and the compatibility statement: `kind` and `path` are optional, so a
    // host answering exactly what it answered before this migration loses nothing.
    const connections = [makeWorkspaceConnection()];
    const onSchemaFetch = mock(() => Promise.resolve(makeSchema()));

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.activeConnection!);
    });

    expect(relationObjects(result.current.schema, capabilities).map((object) => object.name)).toEqual([
      "users",
      "orders",
    ]);
  });
});

// =============================================================================
// A host connection whose type names no provider (FND-1)
// =============================================================================
//
// A host is ordinary JavaScript, so a `WorkspaceConnection` may carry a type this version of the
// package has no provider for (one the host's own backend serves), no type, or a type that is not
// text. The shell lists such a connection and never opens it, as the standalone connection hook
// does since FND-1: it is never shown by itself, a pick of it is refused by name, and a host list
// that gives the open connection such a type closes it without opening another and says why.
describe("useConnectionAdapter and a host connection whose type names no provider (FND-1)", () => {
  const ACME_SENTENCE = unknownTypeSentence("acmefoo");
  const hostRecord = (record: object) => record as unknown as WorkspaceConnection;
  const U = hostRecord({ id: "u", name: "Acme", type: "acmefoo" });
  const N = hostRecord({ id: "n", name: "Untyped" });
  const M = hostRecord({ id: "m", name: "Malformed", type: { id: "postgres" } });
  const P1 = makeWorkspaceConnection({ id: "p1", name: "DB One" });
  const P2 = makeWorkspaceConnection({ id: "p2", name: "DB Two" });

  function adapterOver(initial: WorkspaceConnection[]) {
    const onSchemaFetch = mock<(id: string) => Promise<DetailedObject[]>>(() => Promise.resolve([]));
    const hook = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      { initialProps: { connections: initial } },
    );
    return { ...hook, onSchemaFetch };
  }

  test("a host connection of a served package engine is made active and its pick accepted", () => {
    const S = hostRecord({ id: "s", name: "Acme Browse", type: "acmebrowse" });
    const G = hostRecord({ id: "g", name: "Acme Gone", type: "acmegone" });
    const onSchemaFetch = mock<(id: string) => Promise<DetailedObject[]>>(() => Promise.resolve([]));
    const { result } = renderHook(
      ({ connections }) => useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
      {
        initialProps: { connections: [G, S, P1] },
        catalog: publishedPlantedClientCatalog(["acmebrowse"], ["acmegone"]).client,
      },
    );
    expect(result.current.activeConnection?.id).toBe("s");

    let answer: boolean | undefined;
    act(() => {
      answer = result.current.setActiveConnection(result.current.connections[2]);
    });
    expect([answer, result.current.activeConnection?.id]).toEqual([true, "p1"]);
    act(() => {
      answer = result.current.setActiveConnection(result.current.connections[1]);
    });
    expect([answer, result.current.activeConnection?.id]).toEqual([true, "s"]);
    expect(result.current.connectionRefusal).toBeNull();

    act(() => {
      answer = result.current.setActiveConnection(result.current.connections[0]);
    });
    expect([answer, result.current.activeConnection?.id]).toEqual([false, "s"]);
    expect(result.current.connectionRefusal).toEqual({
      title: "Connection unavailable",
      description: `Acme Gone: ${unavailableTypeSentence("acmegone", [PLANTED_REFUSAL_CODE])}`,
    });
  });

  test("opens on the first connection a provider can open, not on the first one listed", () => {
    expect(adapterOver([U, P1]).result.current.activeConnection?.id).toBe("p1");
    expect(adapterOver([N, M, P1]).result.current.activeConnection?.id).toBe("p1");
  });

  test("opens on no connection when no listed connection can be opened, and lists each as the host gave it", () => {
    const { result } = adapterOver([U, N]);

    expect(result.current.activeConnection).toBeNull();
    expect(result.current.connections.map((c): unknown[] => [c.id, c.type])).toEqual([
      ["u", "acmefoo"],
      ["n", undefined],
    ]);
    // Said on the workspace's line, which is drawn below the mobile breakpoint too, where no sidebar marks the rows.
    expect(result.current.connectionRefusal).toEqual({
      title: "Connection unavailable",
      description: `Acme: ${ACME_SENTENCE}`,
    });
  });

  test("a dismissed line for a list with nothing to open stays dismissed while the host passes the same list again", () => {
    const { result, rerender } = adapterOver([U, N]);
    act(() => {
      result.current.dismissConnectionRefusal();
    });

    rerender({ connections: [U, N] });

    expect(result.current.connectionRefusal).toBeNull();
    expect(result.current.activeConnection).toBeNull();
  });

  test("a connection the host withdraws falls back past one whose type names no provider", () => {
    const { result, rerender } = adapterOver([P1, P2]);
    expect(result.current.activeConnection?.id).toBe("p1");

    rerender({ connections: [U, P2] });

    expect(result.current.activeConnection?.id).toBe("p2");
  });

  test("clearing the selection falls back to the first connection a provider can open", () => {
    const { result } = adapterOver([U, P1, P2]);
    act(() => {
      result.current.setActiveConnection(result.current.connections[2]);
    });
    expect(result.current.activeConnection?.id).toBe("p2");

    act(() => {
      result.current.setActiveConnection(null);
    });

    expect(result.current.activeConnection?.id).toBe("p1");
  });

  test("never reads the declared capabilities of a connection that cannot be opened", () => {
    const capabilities = { queryLanguage: "sql" } as unknown as ProviderCapabilities;
    const { result } = adapterOver([hostRecord({ id: "u", name: "Acme", type: "acmefoo", capabilities })]);

    expect(result.current.activeConnection).toBeNull();
    expect(result.current.metadata).toBeNull();
  });

  test("reads no declared capabilities while no connection is open, whatever ids the host left out", () => {
    const capabilities = { queryLanguage: "sql" } as unknown as ProviderCapabilities;
    const { result } = adapterOver([hostRecord({ name: "Acme", type: "acmefoo", capabilities })]);

    expect(result.current.activeConnection).toBeNull();
    expect(result.current.metadata).toBeNull();
  });

  test("a pick of it is refused by name and changes nothing", () => {
    const { result, onSchemaFetch } = adapterOver([P1, U]);
    let answer: boolean | undefined;

    act(() => {
      answer = result.current.setActiveConnection(result.current.connections[1]);
    });

    expect(answer).toBe(false);
    expect(result.current.activeConnection?.id).toBe("p1");
    expect(result.current.connectionRefusal).toEqual({
      title: "Connection unavailable",
      description: `Acme: ${ACME_SENTENCE}`,
    });
    expect(onSchemaFetch.mock.calls.map(([id]) => id)).not.toContain("u");
  });

  test("a connection with no type, a type that is not text, or no name is refused in its own words", () => {
    const { result } = adapterOver([P1, N, M, hostRecord({ id: "x", type: "acmefoo" })]);
    const refusalOf = (index: number) => {
      act(() => {
        result.current.setActiveConnection(result.current.connections[index]);
      });
      return result.current.connectionRefusal?.description;
    };

    expect(refusalOf(1)).toBe(`Untyped: ${ABSENT_TYPE_SENTENCE}`);
    expect(refusalOf(2)).toBe(`Malformed: ${MALFORMED_TYPE_SENTENCE}`);
    expect(refusalOf(3)).toBe(`This connection: ${ACME_SENTENCE}`);
    expect(result.current.activeConnection?.id).toBe("p1");
  });

  test("an accepted pick clears the refusal, and so does dismissing it", () => {
    const { result } = adapterOver([P1, U, P2]);
    let answer: boolean | undefined;
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.connectionRefusal).not.toBeNull();

    act(() => {
      answer = result.current.setActiveConnection(result.current.connections[2]);
    });
    expect(answer).toBe(true);
    expect(result.current.activeConnection?.id).toBe("p2");
    expect(result.current.connectionRefusal).toBeNull();

    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.connectionRefusal).not.toBeNull();
    act(() => {
      result.current.dismissConnectionRefusal();
    });
    expect(result.current.connectionRefusal).toBeNull();
    expect(result.current.activeConnection?.id).toBe("p2");
  });

  test("a refused pick's line is withdrawn when the host makes that connection openable, or drops it", () => {
    const { result, rerender } = adapterOver([P1, U]);
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.connectionRefusal?.description).toBe(`Acme: ${ACME_SENTENCE}`);

    rerender({ connections: [P1, hostRecord({ ...U, type: "postgres" })] });
    expect(result.current.connectionRefusal).toBeNull();
    expect(result.current.activeConnection?.id).toBe("p1");

    rerender({ connections: [P1, U] });
    expect(result.current.connectionRefusal).toBeNull();

    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.connectionRefusal).not.toBeNull();
    rerender({ connections: [P1] });
    expect(result.current.connectionRefusal).toBeNull();
  });

  test("a host list that gives the open connection such a type opens no connection in its place and says why", () => {
    const { result, rerender, onSchemaFetch } = adapterOver([P1, P2]);
    expect(result.current.activeConnection?.id).toBe("p1");

    rerender({ connections: [hostRecord({ ...P1, type: "acmefoo" }), P2] });

    // Synchronous, as the removal pins above: the connection is closed in the render that retyped it, and the shell
    // does not move the reader to DB Two, a database they did not pick.
    expect(result.current.activeConnection).toBeNull();
    expect(result.current.connectionRefusal).toEqual({
      title: "Connection unavailable",
      description: `DB One: ${ACME_SENTENCE}`,
    });
    expect(result.current.connections[0].type as unknown).toBe("acmefoo");
    expect(onSchemaFetch.mock.calls.map(([id]) => id)).not.toContain("p2");
  });

  test("and opens the same connection again, withdrawing the line, when the host gives its type back", () => {
    const { result, rerender } = adapterOver([P1]);

    rerender({ connections: [hostRecord({ ...P1, type: "acmefoo" })] });
    expect(result.current.activeConnection).toBeNull();
    expect(result.current.connectionRefusal?.description).toBe(`DB One: ${ACME_SENTENCE}`);

    rerender({ connections: [P1] });
    expect(result.current.activeConnection?.id).toBe("p1");
    expect(result.current.connectionRefusal).toBeNull();
  });

  test("a dismissed line stays dismissed while the host repeats the list, and is drawn again for the next retype", () => {
    const retyped = [hostRecord({ ...P1, type: "acmefoo" }), P2];
    const { result, rerender } = adapterOver([P1, P2]);
    rerender({ connections: retyped });
    expect(result.current.connectionRefusal).not.toBeNull();

    act(() => {
      result.current.dismissConnectionRefusal();
    });
    rerender({ connections: [...retyped] });
    expect(result.current.connectionRefusal).toBeNull();
    expect(result.current.activeConnection).toBeNull();

    rerender({ connections: [P1, P2] });
    expect(result.current.activeConnection?.id).toBe("p1");
    expect(result.current.connectionRefusal).toBeNull();

    rerender({ connections: [...retyped] });
    expect(result.current.connectionRefusal?.description).toBe(`DB One: ${ACME_SENTENCE}`);
  });

  test("a retype of the open connection replaces the line about a pick refused before it", () => {
    const { result, rerender } = adapterOver([P1, U]);
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.connectionRefusal?.description).toBe(`Acme: ${ACME_SENTENCE}`);

    rerender({ connections: [hostRecord({ ...P1, type: "acmefoo" }), U] });

    expect(result.current.activeConnection).toBeNull();
    expect(result.current.connectionRefusal?.description).toBe(`DB One: ${ACME_SENTENCE}`);

    // A pick refused after the retype is the newer fact, so the line names it, and the host repeating the list keeps it.
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    rerender({ connections: [hostRecord({ ...P1, type: "acmefoo" }), U] });
    expect(result.current.connectionRefusal?.description).toBe(`Acme: ${ACME_SENTENCE}`);
  });

  test("one dismiss clears the line when the refused pick is the connection the list line already names", () => {
    const { result } = adapterOver([U]);
    act(() => {
      result.current.setActiveConnection(result.current.connections[0]);
    });
    expect(result.current.connectionRefusal?.description).toBe(`Acme: ${ACME_SENTENCE}`);

    act(() => {
      result.current.dismissConnectionRefusal();
    });

    expect(result.current.connectionRefusal).toBeNull();
  });

  test("one dismiss clears the line when the refused pick is the retyped open connection", () => {
    const { result, rerender } = adapterOver([P1, P2]);
    rerender({ connections: [hostRecord({ ...P1, type: "acmefoo" }), P2] });
    act(() => {
      result.current.setActiveConnection(result.current.connections[0]);
    });

    act(() => {
      result.current.dismissConnectionRefusal();
    });

    expect(result.current.connectionRefusal).toBeNull();
    expect(result.current.activeConnection).toBeNull();
  });

  test("a pick of another connection while the open one is retyped opens it and withdraws the line", () => {
    const { result, rerender } = adapterOver([P1, P2]);
    rerender({ connections: [hostRecord({ ...P1, type: "acmefoo" }), P2] });

    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });

    expect(result.current.activeConnection?.id).toBe("p2");
    expect(result.current.connectionRefusal).toBeNull();
  });
});

// =============================================================================
// The read generation guard (#789)
// =============================================================================
//
// The host supplies `onSchemaFetch`, so its latency is not this hook's to bound: a read for
// connection A can settle after the reader has moved to B. `src/hooks/use-connection-manager.ts`
// has held this guard since the flat reading; the embedded adapter shipped without it.
describe("useConnectionAdapter and a slow host read", () => {
  /** One deferred answer per connection id, so a test can settle them out of order. */
  function pendingReader() {
    const settle = new Map<string, (value: DetailedObject[]) => void>();
    const onSchemaFetch = mock(
      (id: string) =>
        new Promise<DetailedObject[]>((resolve) => {
          settle.set(id, resolve);
        }),
    );
    return { onSchemaFetch, settle };
  }

  const objectNamed = (name: string): DetailedObject => ({
    name,
    kind: "table",
    path: [name],
    columns: [],
    indexes: [],
  });

  test("a read that settles after the reader switched connections is discarded", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let readA: Promise<void>;
    let readB: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
      result.current.setActiveConnection(result.current.connections[1]);
      readB = result.current.fetchSchema(result.current.connections[1]);
    });

    // B answers first, then A: the reader is on B, so A's objects must never land.
    await act(async () => {
      settle.get("b")!([objectNamed("b_table")]);
      await readB!;
      settle.get("a")!([objectNamed("a_table")]);
      await readA!;
    });

    expect(result.current.schema.map((object) => object.name)).toEqual(["b_table"]);
  });

  test("a superseded read that fails does not clear the current connection's objects", async () => {
    const settle = new Map<string, (value: DetailedObject[]) => void>();
    const reject = new Map<string, (reason: Error) => void>();
    const onSchemaFetch = mock(
      (id: string) =>
        new Promise<DetailedObject[]>((resolve, fail) => {
          settle.set(id, resolve);
          reject.set(id, fail);
        }),
    );
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let readA: Promise<void>;
    let readB: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
      result.current.setActiveConnection(result.current.connections[1]);
      readB = result.current.fetchSchema(result.current.connections[1]);
    });

    await act(async () => {
      settle.get("b")!([objectNamed("b_table")]);
      await readB!;
      reject.get("a")!(new Error("Connection refused"));
      await readA!;
    });

    expect(result.current.schema.map((object) => object.name)).toEqual(["b_table"]);
    // The flag belongs to the read that is current. A superseded one clearing it would report
    // the newer read as finished while it is still in flight; here both have settled, so the
    // assertion is that the failure did not leave it stuck on either.
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("a superseded read does not report the newer read as finished", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let readA: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
      void result.current.fetchSchema(result.current.connections[1]);
    });

    await act(async () => {
      settle.get("a")!([objectNamed("a_table")]);
      await readA!;
    });

    // B is still in flight.
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema).toEqual([]);
  });

  test("clearing the schema when no connection is open supersedes the read in flight", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [makeWorkspaceConnection({ id: "a" })];

    const { result, rerender } = renderHook(
      ({ list }) => useConnectionAdapter({ connections: list, onSchemaFetch, onObjectsFetch: noObjectReads }),
      { initialProps: { list: connections } },
    );

    let readA: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.isLoadingSchema).toBe(true);

    // The shell clears when the host's list leaves no connection open.
    rerender({ list: [] });
    act(() => {
      result.current.clearSchema();
    });
    await act(async () => {
      settle.get("a")!([objectNamed("a_table")]);
      await readA!;
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);

    // Listed again, A is a connection nobody has read: the late answer was dropped, not kept for it.
    rerender({ list: connections });
    expect(result.current.activeConnection?.id).toBe("a");
    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(true);
  });

  test("a read of another connection takes the previous connection's objects off the list while it is out (#3762)", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let readA: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
    });
    await act(async () => {
      settle.get("a")!([objectNamed("a_table")]);
      await readA!;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table"]);

    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
      void result.current.fetchSchema(result.current.connections[1]);
    });

    // B's read is held: nothing of A's may stand as B's objects meanwhile.
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaContext).not.toContain("a_table");
  });

  test("the render that opens another connection holds none of the previous connection's objects (#3762)", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];
    const renders: { open: string | undefined; names: string[]; context: string; loading: boolean }[] = [];

    const { result } = renderHook(() => {
      const hook = useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads });
      renders.push({
        open: hook.activeConnection?.id,
        names: hook.schema.map((object) => object.name),
        context: hook.schemaContext,
        loading: hook.isLoadingSchema,
      });
      return hook;
    });

    let readA: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
    });
    await act(async () => {
      settle.get("a")!([objectNamed("a_table")]);
      await readA!;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table"]);

    renders.length = 0;
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });

    // No read of B has been issued: the shell issues it from an effect, after this render has painted. Every render that
    // serves B says its objects are being read, so no surface draws B as empty meanwhile.
    expect(onSchemaFetch).toHaveBeenCalledTimes(1);
    const opened = renders.filter((render) => render.open === "b");
    expect(opened.length).toBeGreaterThan(0);
    for (const render of opened) {
      expect(render.names).toEqual([]);
      expect(render.context).not.toContain("a_table");
      expect(render.loading).toBe(true);
    }

    let readB: Promise<void>;
    act(() => {
      readB = result.current.fetchSchema(result.current.connections[1]);
    });
    expect(result.current.isLoadingSchema).toBe(true);
    await act(async () => {
      settle.get("b")!([objectNamed("b_table")]);
      await readB!;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["b_table"]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("a read of the same connection keeps its objects while it reloads", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [makeWorkspaceConnection({ id: "a" })];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let first: Promise<void>;
    act(() => {
      first = result.current.fetchSchema(result.current.connections[0]);
    });
    await act(async () => {
      settle.get("a")!([objectNamed("a_table")]);
      await first!;
    });

    let second: Promise<void>;
    act(() => {
      second = result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.isLoadingSchema).toBe(true);
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table"]);

    await act(async () => {
      settle.get("a")!([objectNamed("a_table"), objectNamed("a_other")]);
      await second!;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table", "a_other"]);
  });

  test("a switch back before the other connection's read lands keeps the first one's objects, and the late answer is dropped", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];
    const renders: { open: string | undefined; names: string[]; loading: boolean }[] = [];

    const { result } = renderHook(() => {
      const hook = useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads });
      renders.push({
        open: hook.activeConnection?.id,
        names: hook.schema.map((object) => object.name),
        loading: hook.isLoadingSchema,
      });
      return hook;
    });

    let readA: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
    });
    await act(async () => {
      settle.get("a")!([objectNamed("a_table")]);
      await readA!;
    });

    // B opens and its read is held; the reader goes back to A, whose reread is held too.
    let readB: Promise<void>;
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
      readB = result.current.fetchSchema(result.current.connections[1]);
    });
    expect(result.current.schema).toEqual([]);
    renders.length = 0;
    act(() => {
      result.current.setActiveConnection(result.current.connections[0]);
    });
    let reread: Promise<void>;
    act(() => {
      reread = result.current.fetchSchema(result.current.connections[0]);
    });
    await act(async () => {
      settle.get("b")!([objectNamed("b_table")]);
      await readB!;
    });

    // Every render since the switch back serves A its own objects, and B's late answer does not end A's reread.
    expect(renders.length).toBeGreaterThan(0);
    expect(renders.map((render) => [render.open, render.names])).toEqual(renders.map(() => ["a", ["a_table"]]));
    expect(result.current.isLoadingSchema).toBe(true);

    await act(async () => {
      settle.get("a")!([objectNamed("a_table"), objectNamed("a_other")]);
      await reread!;
    });
    expect(result.current.schema.map((object) => object.name)).toEqual(["a_table", "a_other"]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  /** The hook over `connections` with A open and read, recording whether each render says it reads and what it serves. */
  async function openOnA(
    connections: WorkspaceConnection[],
    onSchemaFetch: (id: string) => Promise<readonly DetailedObject[]>,
  ) {
    const renders: { open: string | undefined; loading: boolean }[] = [];
    const hook = renderHook(
      ({ list }) => {
        const adapter = useConnectionAdapter({ connections: list, onSchemaFetch, onObjectsFetch: noObjectReads });
        renders.push({ open: adapter.activeConnection?.id, loading: adapter.isLoadingSchema });
        return adapter;
      },
      { initialProps: { list: connections } },
    );
    expect(hook.result.current.activeConnection?.id).toBe("a");
    // Opened and not read yet: the shell's effect is about to read it.
    expect(hook.result.current.isLoadingSchema).toBe(true);
    await act(async () => {
      await hook.result.current.fetchSchema(hook.result.current.connections[0]);
    });
    expect(hook.result.current.isLoadingSchema).toBe(false);
    renders.length = 0;
    return { ...hook, renders };
  }

  test("says it reads from the render that opens another connection until that read fails (#3762)", async () => {
    let fail: (reason: Error) => void = () => {};
    const onSchemaFetch = mock((id: string) =>
      id === "a"
        ? Promise.resolve([objectNamed("a_table")])
        : new Promise<DetailedObject[]>((_answer, reject) => {
            fail = reject;
          }),
    );
    const { result, renders } = await openOnA(
      [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })],
      onSchemaFetch,
    );

    let readB: Promise<void>;
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    act(() => {
      readB = result.current.fetchSchema(result.current.connections[1]);
    });
    const opened = renders.filter((render) => render.open === "b");
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.map((render) => render.loading)).toEqual(opened.map(() => true));

    await act(async () => {
      fail(new Error("Connection refused"));
      await readB!;
    });
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schemaError).toBe("Connection refused");
    expect(result.current.schema).toEqual([]);
  });

  test("never says it reads a connection that defers its scan, on the render that opens it either (#3762)", async () => {
    // A's first read answers at once; its reread is still out when B opens, and is never answered.
    const onSchemaFetch = mock((): Promise<DetailedObject[]> =>
      onSchemaFetch.mock.calls.length === 1 ? Promise.resolve([objectNamed("a_table")]) : new Promise(() => {}),
    );
    const { result, renders } = await openOnA(
      [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b", skipObjectScan: true })],
      onSchemaFetch,
    );
    act(() => {
      void result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.isLoadingSchema).toBe(true);

    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    await act(async () => {
      await result.current.fetchSchema(result.current.connections[1]);
    });
    const opened = renders.filter((render) => render.open === "b");
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.map((render) => render.loading)).toEqual(opened.map(() => false));
    expect(result.current.schema).toEqual([]);
    expect(onSchemaFetch).toHaveBeenCalledTimes(2);
  });

  test("says it reads nothing while no connection is open, a read of the closed one in flight included (#3762)", async () => {
    // The first read of A answers at once; the reread is held until the case answers it.
    let answerReread: (objects: DetailedObject[]) => void = () => {};
    let calls = 0;
    const onSchemaFetch = (): Promise<DetailedObject[]> => {
      calls += 1;
      if (calls === 1) return Promise.resolve([objectNamed("a_table")]);
      return new Promise((answer) => {
        answerReread = answer;
      });
    };
    const { result, renders, rerender } = await openOnA([makeWorkspaceConnection({ id: "a" })], onSchemaFetch);

    let reread: Promise<void>;
    act(() => {
      reread = result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.isLoadingSchema).toBe(true);

    rerender({ list: [] });
    expect(result.current.activeConnection).toBeNull();
    const closed = renders.filter((render) => render.open === undefined);
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.map((render) => render.loading)).toEqual(closed.map(() => false));

    act(() => {
      result.current.clearSchema();
    });
    await act(async () => {
      answerReread([objectNamed("a_late")]);
      await reread!;
    });
    expect(result.current.isLoadingSchema).toBe(false);
    expect(result.current.schema).toEqual([]);

    // Listed again, now with its scan deferred, A holds neither the objects nor the read from before it was closed.
    rerender({ list: [makeWorkspaceConnection({ id: "a", skipObjectScan: true })] });
    expect(result.current.activeConnection?.id).toBe("a");
    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
  });

  test("moving to a connection that defers its scan supersedes the read in flight", async () => {
    const { onSchemaFetch, settle } = pendingReader();
    const connections = [
      makeWorkspaceConnection({ id: "a" }),
      makeWorkspaceConnection({ id: "b", skipObjectScan: true }),
    ];

    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let readA: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
    });

    // The deferred connection issues no request at all and must still supersede A's.
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    await act(async () => {
      await result.current.fetchSchema(result.current.connections[1]);
      settle.get("a")!([objectNamed("a_table")]);
      await readA!;
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.isLoadingSchema).toBe(false);
  });
});

// =============================================================================
// A rejected host read (#3749)
// =============================================================================
describe("useConnectionAdapter and a rejected host read", () => {
  /** One deferred read per call, in call order, so a test can answer or reject each when it chooses. */
  function pendingReads() {
    const reads: { id: string; answer: (value: DetailedObject[]) => void; reject: (reason: unknown) => void }[] = [];
    const onSchemaFetch = mock(
      (id: string) =>
        new Promise<DetailedObject[]>((answer, reject) => {
          reads.push({ id, answer, reject });
        }),
    );
    return { reads, onSchemaFetch };
  }

  test("keeps the rejection's message, and a rejection that is not an Error reads as standalone Studio's", async () => {
    let reason: unknown = new Error("Connection refused");
    const onSchemaFetch = mock(() => Promise.reject(reason));
    const connections = [makeWorkspaceConnection({ id: "c1" })];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );
    expect(result.current.schemaError).toBeNull();

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.schemaError).toBe("Connection refused");

    reason = "a host string";
    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.schemaError).toBe("Unknown error");
  });

  test("a read of the current connection withdraws the message as it starts, and its answer keeps it withdrawn", async () => {
    const { reads, onSchemaFetch } = pendingReads();
    const connections = [makeWorkspaceConnection({ id: "a" })];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let first: Promise<void>;
    act(() => {
      first = result.current.fetchSchema(result.current.connections[0]);
    });
    await act(async () => {
      reads[0].reject(new Error("Connection refused"));
      await first!;
    });
    expect(result.current.schemaError).toBe("Connection refused");

    let second: Promise<void>;
    act(() => {
      second = result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.schemaError).toBeNull();
    await act(async () => {
      reads[1].answer([]);
      await second!;
    });
    expect(result.current.schemaError).toBeNull();
  });

  test("a superseded read that rejects states nothing about the current connection", async () => {
    const { reads, onSchemaFetch } = pendingReads();
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let readA: Promise<void>;
    let readB: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
      readB = result.current.fetchSchema(result.current.connections[1]);
    });
    await act(async () => {
      reads[1].answer([]);
      await readB!;
      reads[0].reject(new Error("Connection refused"));
      await readA!;
    });

    expect(result.current.schemaError).toBeNull();
  });

  test("closing the connection, or moving to one that defers its scan, withdraws the message", async () => {
    const onSchemaFetch = mock(() => Promise.reject(new Error("Connection refused")));
    const connections = [
      makeWorkspaceConnection({ id: "a" }),
      makeWorkspaceConnection({ id: "b", skipObjectScan: true }),
    ];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.schemaError).toBe("Connection refused");
    act(() => {
      result.current.clearSchema();
    });
    expect(result.current.schemaError).toBeNull();

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.schemaError).toBe("Connection refused");
    await act(async () => {
      await result.current.fetchSchema(result.current.connections[1]);
    });
    expect(result.current.schemaError).toBeNull();
  });

  test("a rejected read of another connection takes the previous connection's objects off the list", async () => {
    const { reads, onSchemaFetch } = pendingReads();
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    let readA: Promise<void>;
    act(() => {
      readA = result.current.fetchSchema(result.current.connections[0]);
    });
    await act(async () => {
      reads[0].answer([makeSchema()[0]]);
      await readA!;
    });
    expect(result.current.schema).toHaveLength(1);

    let readB: Promise<void>;
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
      readB = result.current.fetchSchema(result.current.connections[1]);
    });
    await act(async () => {
      reads[1].reject(new Error("Connection refused"));
      await readB!;
    });

    expect(result.current.schema).toEqual([]);
    expect(result.current.schemaError).toBe("Connection refused");
  });

  test("the message belongs to the connection whose read rejected, and is null once another one is open", async () => {
    const onSchemaFetch = mock(() => Promise.reject(new Error("Connection refused")));
    const connections = [makeWorkspaceConnection({ id: "a" }), makeWorkspaceConnection({ id: "b" })];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch, onObjectsFetch: noObjectReads }),
    );

    await act(async () => {
      await result.current.fetchSchema(result.current.connections[0]);
    });
    expect(result.current.schemaError).toBe("Connection refused");

    // No read of b has started yet: the shell starts one only after this render, so a message here would be a's.
    act(() => {
      result.current.setActiveConnection(result.current.connections[1]);
    });
    expect(result.current.activeConnection?.id).toBe("b");
    expect(result.current.schemaError).toBeNull();
  });
});

// =============================================================================
// The describe seam (#789, columns under an object row)
// =============================================================================
//
// `objectSource` is what the object tree reads through in this shell, and its fourth arm is the
// one an adopter can decline: `describeObject` is optional, so the two answers this block pins
// are "the host's own method, bound" and "a rejection nobody can render a twisty over". The tree
// never issues the second, because `readsColumns` withholds the affordance, and that is exactly
// why the arm is asserted here: it is unreachable through the component and still executable.
describe("useConnectionAdapter and the describe seam", () => {
  /**
   * A host as a CLASS, which is what makes the receiver assertion real.
   *
   * Every field this method needs is reached through `this`, so a seam that read the method off
   * the object as a value and called it with no receiver gets a TypeError out of `this.details`
   * rather than a detail. `readObjectSource`'s docblock in `src/workspace/types.ts` records the
   * same fault for the read seam; the methods are on the prototype rather than arrow properties
   * for that reason, since an arrow property would be bound whatever the caller did.
   */
  class HostWithDetail implements WorkspaceObjectReader {
    public readonly asked: unknown[][] = [];
    constructor(private readonly details: Record<string, ObjectDetail>) {}
    async listContainers(): Promise<readonly Container[]> {
      return [];
    }
    async countObjects(): Promise<Record<string, KindCount>> {
      return {};
    }
    async listObjects(): Promise<readonly DatabaseObject[]> {
      return [];
    }
    async describeObject(connectionId: string, path: readonly string[], kind: string): Promise<ObjectDetail> {
      this.asked.push([connectionId, path, kind]);
      return this.details[connectionId];
    }
  }

  function adapterFor(onObjectsFetch: WorkspaceObjectReader) {
    const connections = [makeWorkspaceConnection({ id: "host-conn-1" })];
    return renderHook(() => useConnectionAdapter({ connections, onSchemaFetch: async () => [], onObjectsFetch }));
  }

  test("a describe read reaches the host's method, bound, with the connection id, path and kind", async () => {
    const detail: ObjectDetail = {
      path: ["app", "orders"],
      columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
      indexes: [],
      foreignKeys: [],
    };
    const host = new HostWithDetail({ "host-conn-1": detail });
    const { result } = adapterFor(host);

    // NOT `table`, and the value is the assertion. An arm that dropped `request.kind` and passed
    // the literal `"table"` was indistinguishable from one that threads it while this seam only
    // ever asked about a table, and that mutant survived the suite. A host is asked about the
    // kind the row declares: Cassandra answers a `materialized_view`, a `type` and a `table`
    // through three different catalogs, so the wrong word here reads the wrong object or refuses.
    const answer = await result.current.objectSource(result.current.connections[0], {
      route: "describe",
      path: ["app", "orders"],
      kind: "materialized_view",
    });

    expect(answer).toBe(detail);
    expect(host.asked).toEqual([["host-conn-1", ["app", "orders"], "materialized_view"]]);
  });

  test("a host that declares no describe read rejects, rather than answering nothing", async () => {
    const { result } = adapterFor(noObjectReads);

    // A rejection and not `undefined`: `undefined` fails the tree's shape check and is reported
    // as "answered with a body this tree cannot render", which blames the host's answer for a
    // method the host never declared.
    await expect(
      result.current.objectSource(result.current.connections[0], {
        route: "describe",
        path: ["app", "orders"],
        kind: "table",
      }),
    ).rejects.toThrow("This host reads no object detail");
  });

  test("readsColumns is true only where the host declared the member", () => {
    expect(adapterFor(new HostWithDetail({})).result.current.readsColumns).toBe(true);
    expect(adapterFor(noObjectReads).result.current.readsColumns).toBe(false);
  });
});

describe("useConnectionAdapter and the object request seam", () => {
  /**
   * A host as a CLASS whose `writeObjectRequest` reaches its answer through `this`, so a seam that called it with no
   * receiver gets a TypeError rather than the text. Each answer is a promise the case settles itself.
   */
  class HostWritingRequests implements WorkspaceObjectReader {
    public readonly asked: { connectionId: string; input: ObjectRequestInput; receiver: unknown }[] = [];
    constructor(private readonly answer: () => Promise<unknown>) {}
    async listContainers(): Promise<readonly Container[]> {
      return [];
    }
    async countObjects(): Promise<Record<string, KindCount>> {
      return {};
    }
    async listObjects(): Promise<readonly DatabaseObject[]> {
      return [];
    }
    writeObjectRequest(connectionId: string, input: ObjectRequestInput): Promise<string> {
      this.asked.push({ connectionId, input, receiver: this });
      return this.answer() as Promise<string>;
    }
  }

  function adapterFor(onObjectsFetch: WorkspaceObjectReader) {
    const connections = [makeWorkspaceConnection({ id: "host-conn-1" })];
    return renderHook(() => useConnectionAdapter({ connections, onSchemaFetch: async () => [], onObjectsFetch }));
  }

  /** `input` as a tree click's or Generate Query's input; a row action's is a defect of the case that reads it so. */
  function requestInput(
    input: ObjectRequestInput | undefined,
  ): Extract<ObjectRequestInput, { form: "table" | "select" | "count" }> {
    if (input === undefined || input.form === "rowAction" || input.form === "insert")
      throw new Error("the host was asked no request of a column form");
    return input;
  }

  /** What the seam answered for a `select` request of `["app", "orders"]`, or the error it rejected with. */
  async function outcome(host: WorkspaceObjectReader): Promise<{ text?: string; error?: unknown }> {
    const { result } = adapterFor(host);
    const writer = result.current.requestWriter;
    if (writer === undefined) throw new Error("the host declared a request writer and the seam holds none");
    try {
      // A row of the tree's own, holding more members than a request reads.
      const row: ColumnSchema = { name: "id", type: "text", nullable: false, isPrimary: true };
      const columns: Extract<ObjectRequestInput, { form: "table" | "select" | "count" }>["columns"] = [row];
      return {
        text: await writer(result.current.connections[0], { form: "select", path: ["app", "orders"], columns }),
      };
    } catch (error) {
      return { error };
    }
  }

  const UNREADABLE = "This host answered no request this workspace can open for this object.";
  const WITHOUT_SENTENCE = "This host's request writer failed without a sentence.";

  test("a host that declares no request writer gives the seam none", () => {
    expect(adapterFor(noObjectReads).result.current.requestWriter).toBeUndefined();
  });

  test("a request reaches the host's method, bound, with the connection id and a frozen input, and answers its text", async () => {
    const text = `read ${crypto.randomUUID()}`;
    const host = new HostWritingRequests(async () => text);
    expect(await outcome(host)).toEqual({ text });
    expect(host.asked).toHaveLength(1);
    const [asked] = host.asked;
    expect(asked.connectionId).toBe("host-conn-1");
    // Each column reaches the host as its name and type alone, whatever else the shell's row held.
    expect(asked.input).toEqual({ form: "select", path: ["app", "orders"], columns: [{ name: "id", type: "text" }] });
    const { columns } = requestInput(asked.input);
    expect(Object.keys(columns[0] ?? {})).toEqual(["name", "type"]);
    expect(Object.isFrozen(asked.input)).toBe(true);
    expect(Object.isFrozen(asked.input.path)).toBe(true);
    expect([columns, ...columns].every((value) => Object.isFrozen(value))).toBe(true);
    expect(asked.receiver).toBe(host);
  });

  test("an input whose path names one key reaches the host with namesKey true, and one that names none without it", async () => {
    const host = new HostWritingRequests(async () => "read");
    const { result } = adapterFor(host);
    const writer = result.current.requestWriter;
    if (writer === undefined) throw new Error("the host declared a request writer and the seam holds none");
    const connection = result.current.connections[0];
    await writer(connection, { form: "table", path: ["0", "cache:*"], columns: [], namesKey: true });
    await writer(connection, { form: "table", path: ["0", "cache:*"], columns: [] });
    expect(host.asked.map(({ input }) => input)).toEqual([
      { form: "table", path: ["0", "cache:*"], columns: [], namesKey: true },
      { form: "table", path: ["0", "cache:*"], columns: [] },
    ]);
    expect(Object.hasOwn(host.asked[1]?.input ?? {}, "namesKey")).toBe(false);
  });

  test("an input's readable pieces reach the host as a frozen copy, and an input that states none carries no such member", async () => {
    const host = new HostWritingRequests(async () => "read");
    const { result } = adapterFor(host);
    const writer = result.current.requestWriter;
    if (writer === undefined) throw new Error("the host declared a request writer and the seam holds none");
    const connection = result.current.connections[0];
    const marker = crypto.randomUUID();
    const readRanges = [
      { key: `${marker}/a` },
      { prefix: `${marker}/b/` },
      { start: `${marker}/c`, end: `${marker}/d` },
    ];
    await writer(connection, { form: "table", path: ["0", "app/"], columns: [], readRanges });
    await writer(connection, { form: "select", path: ["0", "app/"], columns: [], readRanges: [] });
    await writer(connection, { form: "table", path: ["0", "app/"], columns: [] });
    expect(host.asked.map(({ input }) => requestInput(input).readRanges)).toEqual([readRanges, [], undefined]);
    const stated = requestInput(host.asked[0]?.input);
    expect(stated.readRanges).not.toBe(readRanges);
    expect([stated.readRanges, ...(stated.readRanges ?? [])].every((value) => Object.isFrozen(value))).toBe(true);
    expect(stated.readRanges?.[0]).not.toBe(readRanges[0]);
    expect(Object.hasOwn(host.asked[2]?.input ?? {}, "readRanges")).toBe(false);
  });

  test("a row action's input reaches the host as a frozen copy of its form, path, action and kind alone", async () => {
    const text = `inspect ${crypto.randomUUID()}`;
    const host = new HostWritingRequests(async () => text);
    const { result } = adapterFor(host);
    const writer = result.current.requestWriter;
    if (writer === undefined) throw new Error("the host declared a request writer and the seam holds none");
    const path = ["app", "gear"];
    // An input carrying a member of the other form too, as a caller outside the type could: it is not handed on.
    const input = { form: "rowAction", path, action: "inspect", kind: "widgets", columns: [] } as ObjectRequestInput;

    expect(await writer(result.current.connections[0], input)).toBe(text);
    expect(host.asked).toHaveLength(1);
    const [asked] = host.asked;
    expect(asked?.connectionId).toBe("host-conn-1");
    expect(asked?.input).toEqual({ form: "rowAction", path, action: "inspect", kind: "widgets" });
    expect(Object.keys(asked?.input ?? {})).toEqual(["form", "path", "action", "kind"]);
    expect(asked?.input.path).not.toBe(path);
    expect([asked?.input, asked?.input.path].every((value) => Object.isFrozen(value))).toBe(true);
    expect(asked?.receiver).toBe(host);
  });

  test("a rejection with an Error keeps its sentence, and any other rejection is the seam's own sentence", async () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    const withError = await outcome(new HostWritingRequests(() => Promise.reject(new Error(sentence))));
    expect((withError.error as Error).message).toBe(sentence);
    for (const reason of ["a string", { sentence }, new Error("")]) {
      const { error } = await outcome(new HostWritingRequests(() => Promise.reject(reason)));
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(WITHOUT_SENTENCE);
    }
  });

  test("a method that throws before returning, or returns no promise, rejects rather than throwing out of the call", async () => {
    const sentence = `thrown ${crypto.randomUUID()}`;
    const throwing = await outcome(
      new HostWritingRequests(() => {
        throw new Error(sentence);
      }),
    );
    expect((throwing.error as Error).message).toBe(sentence);
    const returningNothing = await outcome(new HostWritingRequests(() => undefined as never));
    expect((returningNothing.error as Error).message).toBe(UNREADABLE);
  });

  test("an answer that is not a request of the request form is refused in the seam's own sentence", async () => {
    const answers: unknown[] = [
      42,
      null,
      "",
      `walk ${"x".repeat(DIALECT_REQUEST_MAX_BYTES)}`,
      "walk\u0009orders",
      "walk\u202Eorders",
    ];
    for (const answer of answers) {
      const { error } = await outcome(new HostWritingRequests(async () => answer));
      expect({ answer, message: (error as Error | undefined)?.message }).toEqual({ answer, message: UNREADABLE });
    }
  });
});

describe("useConnectionAdapter and the object profile seam", () => {
  /**
   * A host as a CLASS whose `readObjectProfile` reaches its answer through `this`, so a seam that called it with no
   * receiver gets a TypeError rather than the profile.
   */
  class HostProfiling implements WorkspaceObjectReader {
    public readonly asked: { connectionId: string; input: ObjectProfileInput; receiver: unknown }[] = [];
    constructor(private readonly answer: () => Promise<unknown>) {}
    async listContainers(): Promise<readonly Container[]> {
      return [];
    }
    async countObjects(): Promise<Record<string, KindCount>> {
      return {};
    }
    async listObjects(): Promise<readonly DatabaseObject[]> {
      return [];
    }
    readObjectProfile(connectionId: string, input: ObjectProfileInput): Promise<ProfileData> {
      this.asked.push({ connectionId, input, receiver: this });
      return this.answer() as Promise<ProfileData>;
    }
  }

  function adapterFor(onObjectsFetch: WorkspaceObjectReader) {
    const connections = [makeWorkspaceConnection({ id: "host-conn-1" })];
    return renderHook(() => useConnectionAdapter({ connections, onSchemaFetch: async () => [], onObjectsFetch }));
  }

  /** A profile as a host's server answers it after JSON, every optional member of a column present. */
  const PROFILE: ProfileData = {
    tableName: "orders",
    totalRows: 3,
    columns: [
      {
        name: "id",
        type: "integer",
        totalRows: 3,
        nullCount: 0,
        nullPercent: 0,
        distinctCount: 3,
        minValue: "1",
        maxValue: "3",
        sampleValues: ["1", "2", "3"],
        warnings: ["Min/max: refused"],
      },
      { name: "blob", totalRows: 3, error: "Could not profile this column" },
    ],
    omittedColumns: ["late"],
  };

  /** What the seam answered for a profile of `["app", "orders"]` over `columns`, or the error it rejected with. */
  async function outcome(
    host: WorkspaceObjectReader,
    columns: readonly string[] = ["id", "blob"],
  ): Promise<{ profile?: ProfileData; error?: unknown }> {
    const { result } = adapterFor(host);
    const reader = result.current.profileReader;
    if (reader === undefined) throw new Error("the host declared a profile reader and the seam holds none");
    try {
      return { profile: await reader("host-conn-1", { path: ["app", "orders"], columns }) };
    } catch (error) {
      return { error };
    }
  }

  const UNREADABLE = "This host answered no profile this workspace can draw for this object.";
  const WITHOUT_SENTENCE = "This host's profile reader failed without a sentence.";

  test("a host that declares no profile reader gives the seam none", () => {
    expect(adapterFor(noObjectReads).result.current.profileReader).toBeUndefined();
  });

  test("a profile reaches the host's method, bound, with the connection id and a frozen input, and answers a copy of its figures", async () => {
    const answered = structuredClone(PROFILE);
    const host = new HostProfiling(async () => answered);
    const columns = ["id", "blob"];
    const { profile } = await outcome(host, columns);
    expect(profile).toEqual(PROFILE);
    expect(profile).not.toBe(answered);
    expect(profile?.columns[0]).not.toBe(answered.columns[0]);
    expect(host.asked).toHaveLength(1);
    const [asked] = host.asked;
    expect(asked?.connectionId).toBe("host-conn-1");
    expect(asked?.input).toEqual({ path: ["app", "orders"], columns });
    expect(asked?.input.columns).not.toBe(columns);
    expect([asked?.input, asked?.input.path, asked?.input.columns].every((value) => Object.isFrozen(value))).toBe(true);
    expect(asked?.receiver).toBe(host);
  });

  test("an answer whose optional members are absent or undefined is read as a profile without them", async () => {
    const answer = { tableName: "t", totalRows: 0, columns: [{ name: "a", totalRows: 0, minValue: undefined }] };
    expect(await outcome(new HostProfiling(async () => answer))).toEqual({
      profile: { tableName: "t", totalRows: 0, columns: [{ name: "a", totalRows: 0 }] },
    });
  });

  test.each([
    ["no record", 42],
    ["null", null],
    ["a missing total", { tableName: "t", columns: [] }],
    ["a total that is no finite number", { tableName: "t", totalRows: Number.NaN, columns: [] }],
    ["a missing table name", { totalRows: 1, columns: [] }],
    ["columns that are no list", { tableName: "t", totalRows: 1, columns: {} }],
    ["a column with no name", { tableName: "t", totalRows: 1, columns: [{ totalRows: 1 }] }],
    ["a column that is no record", { tableName: "t", totalRows: 1, columns: ["id"] }],
    [
      "a figure that is no finite number",
      { tableName: "t", totalRows: 1, columns: [{ name: "a", totalRows: 1, nullCount: "0" }] },
    ],
    ["a min that is no text", { tableName: "t", totalRows: 1, columns: [{ name: "a", totalRows: 1, minValue: 1 }] }],
    [
      "sample values holding a non-text",
      { tableName: "t", totalRows: 1, columns: [{ name: "a", totalRows: 1, sampleValues: [1] }] },
    ],
    [
      "omitted columns that are no list of texts",
      { tableName: "t", totalRows: 1, columns: [], omittedColumns: "late" },
    ],
  ])("an answer that is %s is refused in the seam's own sentence", async (_label, answer) => {
    const { error } = await outcome(new HostProfiling(async () => answer));
    expect((error as Error | undefined)?.message).toBe(UNREADABLE);
  });

  test("a host's Error is relayed with its sentence, and any other throw is answered in the seam's own", async () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    const withError = await outcome(new HostProfiling(() => Promise.reject(new Error(sentence))));
    expect((withError.error as Error).message).toBe(sentence);
    const thrown = await outcome(
      new HostProfiling(() => {
        throw new Error(sentence);
      }),
    );
    expect((thrown.error as Error).message).toBe(sentence);
    for (const reason of ["a string", { sentence }, new Error("")]) {
      const { error } = await outcome(new HostProfiling(() => Promise.reject(reason)));
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(WITHOUT_SENTENCE);
    }
  });
});

describe("useConnectionAdapter and the SQL writing seam", () => {
  /**
   * A host as a CLASS whose `writeEngineSql` reaches its answer through `this`, so a seam that called it with no
   * receiver gets a TypeError rather than the SQL.
   */
  class HostWritingSql implements WorkspaceObjectReader {
    public readonly asked: { connectionId: string; input: SqlWritingInput; receiver: unknown }[] = [];
    constructor(private readonly answer: () => Promise<unknown>) {}
    async listContainers(): Promise<readonly Container[]> {
      return [];
    }
    async countObjects(): Promise<Record<string, KindCount>> {
      return {};
    }
    async listObjects(): Promise<readonly DatabaseObject[]> {
      return [];
    }
    writeEngineSql(connectionId: string, input: SqlWritingInput): Promise<SqlWritingAnswer> {
      this.asked.push({ connectionId, input, receiver: this });
      return this.answer() as Promise<SqlWritingAnswer>;
    }
  }

  const EXPORT_INPUT: SqlWritingInput = {
    form: "export",
    format: "sql-insert",
    fields: ["id"],
    rows: [{ id: 1 }],
    firstRow: 0,
    tabName: "orders",
  };
  const BOUND_EDIT_INPUT: SqlWritingInput = { form: "bound-edit", edits: [{ text: "x", declaredType: null }] };
  const UNREADABLE = "This host answered no SQL this workspace can read.";
  const WITHOUT_SENTENCE = "This host's SQL writer failed without a sentence.";

  function writerOf(onObjectsFetch: WorkspaceObjectReader) {
    const connections = [makeWorkspaceConnection({ id: "host-conn-1" })];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch: async () => [], onObjectsFetch }),
    );
    const writer = result.current.sqlWriter;
    if (writer === undefined) throw new Error("the host declared an SQL writer and the seam holds none");
    return (input: SqlWritingInput) => writer(result.current.connections[0], input);
  }

  /** What the seam answered for `input`, or the error it rejected with. */
  async function outcome(
    host: WorkspaceObjectReader,
    input: SqlWritingInput,
  ): Promise<{ answer?: unknown; error?: unknown }> {
    try {
      return { answer: await writerOf(host)(input) };
    } catch (error) {
      return { error };
    }
  }

  test("a host that declares no SQL writer gives the seam none", () => {
    const connections = [makeWorkspaceConnection({ id: "host-conn-1" })];
    const { result } = renderHook(() =>
      useConnectionAdapter({ connections, onSchemaFetch: async () => [], onObjectsFetch: noObjectReads }),
    );
    expect(result.current.sqlWriter).toBeUndefined();
  });

  test("an input reaches the host's method, bound, with the connection id, and a text answer is read as the text", async () => {
    const text = `INSERT ${crypto.randomUUID()}`;
    const host = new HostWritingSql(async () => ({ text, extra: "dropped" }));
    expect(await outcome(host, EXPORT_INPUT)).toEqual({ answer: { text } });
    expect(host.asked).toEqual([{ connectionId: "host-conn-1", input: EXPORT_INPUT, receiver: host }]);
  });

  test("a values and binds answer is read as frozen copies of its two lists", async () => {
    const values = [`ACME(?) ${crypto.randomUUID()}`];
    const binds = [crypto.randomUUID()];
    const { answer } = await outcome(new HostWritingSql(async () => ({ values, binds })), BOUND_EDIT_INPUT);
    expect(answer).toEqual({ values, binds });
    const read = answer as { values: readonly string[]; binds: readonly string[] };
    expect(read.values).not.toBe(values);
    expect([read, read.values, read.binds].every((value) => Object.isFrozen(value))).toBe(true);
  });

  test("a rejection with an Error keeps its sentence, and any other rejection is the seam's own sentence", async () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    const withError = await outcome(new HostWritingSql(() => Promise.reject(new Error(sentence))), EXPORT_INPUT);
    expect((withError.error as Error).message).toBe(sentence);
    for (const reason of ["a string", { sentence }, new Error("")]) {
      const { error } = await outcome(new HostWritingSql(() => Promise.reject(reason)), EXPORT_INPUT);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(WITHOUT_SENTENCE);
    }
  });

  test("an answer that is neither a text nor values and binds of texts is refused in the seam's own sentence", async () => {
    const answers: unknown[] = [42, null, "INSERT", {}, { text: 7 }, { values: ["v"] }, { values: ["v"], binds: [1] }];
    for (const answer of answers) {
      const { error } = await outcome(new HostWritingSql(async () => answer), EXPORT_INPUT);
      expect({ answer, message: (error as Error | undefined)?.message }).toEqual({ answer, message: UNREADABLE });
    }
  });
});

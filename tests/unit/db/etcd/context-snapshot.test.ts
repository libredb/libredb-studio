/**
 * etcd's grounding walk: describe "captureContextSnapshot \u2014 the object surface that says what each entry IS" >
 * "etcd past its group cap: the walk grounds the groups read with the floor note, and the members, leases, users and
 * roles", "etcd as a reader granted one key: the capture names the key's group and the scope, and never the key (spec
 * E13)" and "etcd as a reader granted a prefix and one key of another group: the group read in part is marked, by name
 * only", moved out of the shared test tests/unit/lib/agent/context-snapshot.test.ts with their titles, describe path,
 * inputs, assertions and comments kept, with `etcdSurface` and `etcdHarness`. The parts of that file the cases read
 * are copied as it writes them: the host core install, `RELAYED_BY`, `GroundedObject`, `capabilities`,
 * `connectionOf`, `result`, the PostgreSQL answers `answerPostgres` reads, `frozenClock`, and the describe's
 * `OBJECT_KINDS`, `COLUMNS`, `objectHarness` and `inventoryOf`. The describe title's dash is written as its escape.
 * The rules over every engine stay in the shared file on planted kinds: the walk going on past a floor count whose
 * bulk read cut nothing, with the floor note packed, in "a kind counted as a floor whose bulk read cut nothing does
 * not stop the walk, and its floor is packed"; the partly readable mark in both packed inventories, by name only, in
 * "a listed object the grant reads only in part is marked partly readable, by name only, in both packed
 * inventories"; a floor count's own sentence in "a kind counted from a bounded read is marked as a floor, with the
 * engine's own sentence"; and a listed object's ranges kept out in "a listed object's readable ranges reach neither
 * the inventory nor the snapshot". etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its
 * case table.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { captureContextSnapshot, packContextForTask, packOperationsInventory } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import type { AgentToolContext } from "@/lib/agent/tools";
import type { AgentContextSnapshot } from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { providerAuthor } from "@/lib/db/operations/provider-text";
import type {
  Container,
  DatabaseObject,
  DatabaseProvider,
  KindCount,
  ObjectDetailBatch,
  ObjectKindSpec,
  ProviderCapabilities,
} from "@/lib/db/types";
import {
  countEtcdObjects,
  describeEtcdObjects,
  ETCD_GROUP_CAP,
  ETCD_OBJECT_KINDS,
  type EtcdSurfaceContext,
  listEtcdObjects,
} from "@/lib/db/providers/keyvalue/etcd/objects";
import { prefixRangeEnd } from "@/lib/db/providers/keyvalue/etcd/keys";
import { TABLE_LABELS } from "../../../fixtures/provider-labels";
import { createFakeEtcdClient } from "../../../helpers/etcd-fake-client";
import { etcdWalkSpace } from "../../../helpers/etcd-walk-space";
import type {
  ColumnSchema,
  DatabaseConnection,
  DatabaseType,
  ForeignKeySchema,
  IndexSchema,
  QueryResult,
} from "@/lib/types";
import type { EngineConnection } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { LEGACY_RUN_SESSIONS } from "../../../helpers/agent-engine-sessions";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The provider that relays every inventory this file packs. */
const RELAYED_BY = providerAuthor("postgres");

/** One object as a grounding fixture declares it, before the walk addresses it. */
interface GroundedObject {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly indexes: readonly IndexSchema[];
  readonly foreignKeys?: readonly ForeignKeySchema[];
  readonly rowCount?: number;
  readonly size?: string;
}

const capabilities: ProviderCapabilities = {
  queryLanguage: "sql",
  supportsExplain: true,
  explainFormat: "postgres-json",
  supportsExternalQueryLimiting: true,
  supportsInlineRowEdit: true,
  supportsMaintenance: false,
  maintenanceOperations: [],
  supportsConnectionString: true,
  defaultPort: 5432,
  schemaRefreshPattern: "manual",
};

function connectionOf(type: DatabaseType): DatabaseConnection {
  return { id: "conn-1", name: "Orders", type, createdAt: new Date(0) };
}

function result(rows: readonly Record<string, unknown>[]): QueryResult {
  return {
    rows: rows as Record<string, unknown>[],
    fields: Object.keys(rows[0] ?? {}),
    rowCount: rows.length,
    executionTime: 3,
  };
}

/**
 * What a PostgreSQL server answers the composed column read: one row per table (B52),
 * each carrying the `relkind` the statement joins from `pg_class` (#789 fix round 3).
 */
const PG_COLUMNS = [
  {
    table_schema: "public",
    table_name: "orders",
    relkind: "r",
    columns: [
      { name: "id", type: "integer", nullable: "NO" },
      { name: "customer_id", type: "integer", nullable: "NO" },
      { name: "total", type: "numeric", nullable: "YES" },
    ],
  },
  {
    table_schema: "public",
    table_name: "customers",
    relkind: "r",
    columns: [
      { name: "id", type: "integer", nullable: "NO" },
      { name: "name", type: "text", nullable: "YES" },
    ],
  },
];

const PG_RELATIONS = [
  {
    table_schema: "public",
    table_name: "orders",
    column_name: "customer_id",
    referenced_schema: "public",
    referenced_table: "customers",
    referenced_column: "id",
  },
];

const PG_INDEXES = [
  {
    table_schema: "public",
    table_name: "orders",
    index_name: "orders_pkey",
    is_unique: true,
    is_primary: true,
    column_name: "id",
  },
  {
    table_schema: "public",
    table_name: "orders",
    index_name: "orders_customer_idx",
    is_unique: false,
    is_primary: false,
    column_name: "customer_id",
  },
];

function answerPostgres(sql: string): QueryResult {
  if (sql.includes("information_schema.columns")) return result(PG_COLUMNS);
  if (sql.includes("pg_constraint")) return result(PG_RELATIONS);
  return result(PG_INDEXES);
}
const frozenClock = () => 1_000;

describe("captureContextSnapshot \u2014 the object surface that says what each entry IS", () => {
  const OBJECT_KINDS: readonly ObjectKindSpec[] = [
    { id: "table", role: "relation", label: "Table", labelPlural: "Tables" },
    { id: "view", role: "relation", label: "View", labelPlural: "Views" },
    { id: "function", role: "routine", label: "Function", labelPlural: "Functions" },
  ];

  const COLUMNS: GroundedObject[] = [
    {
      name: "public.orders",
      columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
      indexes: [{ name: "orders_pkey", columns: ["id"], unique: true }],
      foreignKeys: [],
    },
    {
      name: "public.order_summary",
      columns: [{ name: "id", type: "integer", nullable: false, isPrimary: false }],
      indexes: [],
      foreignKeys: [],
    },
  ];

  interface ObjectHarness {
    readonly context: AgentToolContext;
    readonly listObjects: ReturnType<typeof mock>;
    readonly countObjects: ReturnType<typeof mock>;
    readonly listContainers: ReturnType<typeof mock>;
    /** Every profile an acquisition asked the factory for, in order. */
    readonly profiles: () => unknown[];
  }

  function objectHarness(
    options: {
      readonly kinds?: readonly ObjectKindSpec[];
      readonly containerLevels?: ProviderCapabilities["containerLevels"];
      readonly derivedGroupings?: boolean;
      /** The agent walk scope the object model states; absent, the model states no scope. */
      readonly agentWalkScope?: ProviderCapabilities["agentWalkScope"];
      readonly schema?: readonly GroundedObject[];
      readonly counts?: (container: readonly string[]) => Record<string, KindCount>;
      readonly objects?: (container: readonly string[], kind: string) => readonly DatabaseObject[];
      readonly containers?: (parent?: readonly string[]) => readonly Container[];
      /** The folder's bulk column read; absent, it answers the table and view columns of `schema`. */
      readonly describeObjects?: (
        container: readonly string[],
        kind: string,
        limit?: number,
      ) => Promise<ObjectDetailBatch>;
      readonly omitObjectSurface?: boolean;
      readonly omitContainerListing?: boolean;
      readonly listThrows?: Error;
      /** The engine, which decides WHICH grounding reading this capture takes. */
      readonly type?: DatabaseType;
    } = {},
  ): ObjectHarness {
    const listObjects = mock(async (container: readonly string[], kind: string) => {
      if (options.listThrows !== undefined) throw options.listThrows;
      return (
        options.objects?.(container, kind) ??
        (kind === "table"
          ? [{ path: [...container, "orders"], name: "orders", kind }]
          : kind === "view"
            ? [{ path: [...container, "order_summary"], name: "order_summary", kind }]
            : [])
      );
    });
    const countObjects = mock(
      async (container: readonly string[]) =>
        options.counts?.(container) ?? { table: { count: 1 }, view: { count: 1 }, function: { count: 0 } },
    );
    const listContainers = mock(
      async (parent?: readonly string[]) =>
        options.containers?.(parent) ?? [{ path: ["public"], name: "public", level: 0 }],
    );

    const modelCapabilities: ProviderCapabilities = {
      ...capabilities,
      objectKinds: options.kinds ?? OBJECT_KINDS,
      containerLevels: options.containerLevels ?? [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
      ...(options.derivedGroupings === true ? { tablesAreDerivedGroupings: true } : {}),
      ...(options.agentWalkScope === undefined ? {} : { agentWalkScope: options.agentWalkScope }),
    };
    const provider = {
      type: options.type ?? "mongodb",
      // The provider answers the object model the run's context states, which its session states and every read is held to.
      getCapabilities: () => modelCapabilities,
      describeObjects: mock(async (container: readonly string[], kind: string, limit?: number) =>
        options.describeObjects !== undefined
          ? options.describeObjects(container, kind, limit)
          : {
              details: (options.schema ?? COLUMNS)
                .filter((object) =>
                  kind === "table" ? object.name.endsWith("orders") : object.name.endsWith("summary"),
                )
                .map((object) => ({
                  path: [...container, object.name.split(".")[object.name.split(".").length - 1]],
                  columns: object.columns,
                  indexes: object.indexes,
                  foreignKeys: object.foreignKeys ?? [],
                })),
            },
      ),
      // Carried so a catalog dialect can be driven through this harness: the composed
      // path reads through `queryReadOnly` and never asks the object surface.
      queryReadOnly: mock(async (sql: string) => answerPostgres(sql)),
      ...(options.omitObjectSurface === true ? {} : { listObjects, countObjects }),
      ...(options.omitContainerListing === true ? {} : { listContainers }),
    } as unknown as DatabaseProvider;
    const profiles: unknown[] = [];

    return {
      context: {
        runId: "run-1",
        modelId: "unmeasured-model-for-tests",
        mode: "agent",
        workflowType: "investigation",
        actor: { sessionId: "session-1", role: "user" },
        connection: connectionOf(options.type ?? "mongodb"),
        capabilities: modelCapabilities,
        labels: TABLE_LABELS,
        registry: createCanonicalOperationRegistry(),
        scope: createTargetScope("conn-1"),
        tracker: new ExecutionBudgetTracker(),
        artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
        deadline: new AgentRunDeadline(
          AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs * 2,
          frozenClock,
        ),
        repairs: new AgentRepairLedger(),
        sessions: LEGACY_RUN_SESSIONS,
        acquireProvider: mock(async (_connection: EngineConnection, profile: unknown) => {
          profiles.push(profile);
          return provider;
        }),
        clock: frozenClock,
      },
      listObjects,
      countObjects,
      listContainers,
      profiles: () => profiles,
    };
  }

  async function inventoryOf(harness: ObjectHarness): Promise<AgentContextSnapshot> {
    const capture = await captureContextSnapshot(harness.context);
    if (capture.kind !== "captured") throw new Error(`expected a capture, got ${capture.kind}`);
    return capture.snapshot;
  }

  /**
   * etcd's key-prefix walk (#1089 spec 4.3, KE1, E13). Past its group cap the prefix listing holds the
   * first G groups and says it is a floor through the kind's `sampledFrom`, while its bulk read marks
   * no batch truncated, so this walk goes on to the members, leases, users and roles (R12 CIC-3). Both
   * arms run through the real walk over the etcd module's own declaration, counts, listings and bulk
   * reads, over the shared fake client and an in-memory key space, since no live fixture reaches G.
   */
  function etcdSurface(over: Partial<EtcdSurfaceContext> = {}): EtcdSurfaceContext {
    return {
      readable: { kind: "all" },
      writable: { kind: "all" },
      signal: new AbortController().signal,
      now: () => 0,
      errors: {
        host: "etcd.test",
        port: 2379,
        runtimeReportsTlsCause: true,
        receiveCapBytes: 8 * 1024 * 1024,
        timeoutMs: 60_000,
      },
      ...over,
    };
  }

  async function etcdHarness(keys: readonly string[], context: EtcdSurfaceContext): Promise<ObjectHarness> {
    const header = { clusterId: "1", memberId: "10276657743932975437", revision: "100", raftTerm: "3" };
    const client = createFakeEtcdClient({
      range: etcdWalkSpace(keys).range,
      memberList: async () => ({
        header,
        members: [
          {
            id: "10276657743932975437",
            name: "etcd-1",
            peerUrls: ["https://10.0.0.1:2380"],
            clientUrls: ["https://10.0.0.1:2379"],
            isLearner: false,
          },
        ],
      }),
      alarmList: async () => [],
      leaseLeases: async () => ({ header, ids: ["7587863092875085000"] }),
      userList: async () => ["root"],
      roleList: async () => ["root"],
    });
    const counts = await countEtcdObjects(client, context);
    const listed = new Map(
      await Promise.all(
        ["prefix", "member", "lease", "user", "role"].map(
          async (kind) => [kind, await listEtcdObjects(client, context, kind)] as const,
        ),
      ),
    );
    return objectHarness({
      kinds: ETCD_OBJECT_KINDS,
      containerLevels: [],
      derivedGroupings: true,
      counts: () => counts,
      objects: (_container, kind) => listed.get(kind) ?? [],
      describeObjects: async (_container, kind, limit) => describeEtcdObjects(kind, listed.get(kind) ?? [], limit),
    });
  }

  test("etcd past its group cap: the walk grounds the groups read with the floor note, and the members, leases, users and roles", async () => {
    const keys = Array.from(
      { length: ETCD_GROUP_CAP + 1 },
      (_unused, index) => `/g/${String(index).padStart(5, "0")}/k`,
    );
    const harness = await etcdHarness(keys, etcdSurface());

    const snapshot = await inventoryOf(harness);

    expect(snapshot.truncated).toBeUndefined();
    const byKind = Object.groupBy(snapshot.objects, (object) => object.kind ?? "");
    expect(byKind.prefix).toHaveLength(ETCD_GROUP_CAP);
    expect(byKind.member?.map((object) => object.name)).toEqual(["8e9e05c52164694d"]);
    expect(byKind.lease?.map((object) => object.name)).toEqual(["694d8147df1dc4c8"]);
    expect(byKind.user?.map((object) => object.name)).toEqual(["root"]);
    expect(byKind.role?.map((object) => object.name)).toEqual(["root"]);
    const floor = `one key-prefix walk capped at ${ETCD_GROUP_CAP.toLocaleString("en-US")} groups`;
    expect(snapshot.kinds?.find((kind) => kind.id === "prefix")?.sampledFrom).toBe(floor);
    // Plan mode carries the floor note (plan Review Focus 4).
    expect(packContextForTask(snapshot, "Which routes does the gateway serve?", RELAYED_BY)).toContain(
      `they were counted from ${floor}.`,
    );
    // E13: the capture names groups, never a key.
    expect(JSON.stringify(snapshot)).not.toContain("/g/00000/k");
    expect(harness.listObjects.mock.calls.map((call) => call[1])).toEqual([
      "prefix",
      "member",
      "lease",
      "user",
      "role",
    ]);
  });

  test("etcd as a reader granted one key: the capture names the key's group and the scope, and never the key (spec E13)", async () => {
    const context = etcdSurface({
      readable: { kind: "ranges", ranges: [{ key: new TextEncoder().encode("/config/a") }] },
      writable: { kind: "ranges", ranges: [] },
      principal: { name: "reader", via: "password" },
    });
    const harness = await etcdHarness(["/config/a", "/config/b", "/app/x/y"], context);

    const snapshot = await inventoryOf(harness);

    expect(snapshot.objects.filter((object) => object.kind === "prefix").map((object) => object.name)).toEqual([
      "/config/*",
    ]);
    expect(snapshot.kinds?.find((kind) => kind.id === "prefix")?.sampledFrom).toBe(
      "the 1 range etcd user reader may read",
    );
    expect(JSON.stringify(snapshot)).not.toContain("/config/a");
  });

  /**
   * The etcd-auth reader of Task 27 (#1089 spec 4.7, E13): granted the prefix /app/ and the one key
   * /config/a, it reads /app/a/* and /app/x/* whole and /config/* only in part, and etcd refuses a read
   * of the whole of /config/*. Plan mode drafted `get /config/ --prefix` in 2 of 2 runs, because the
   * inventory listed /config/* exactly as it listed the groups read whole. The group read in part is
   * marked by its name, which E13 allows, and never by the ranges, which name the key.
   */
  test("etcd as a reader granted a prefix and one key of another group: the group read in part is marked, by name only", async () => {
    const utf8 = (text: string) => new TextEncoder().encode(text);
    const context = etcdSurface({
      readable: {
        kind: "ranges",
        ranges: [{ key: utf8("/app/"), rangeEnd: prefixRangeEnd(utf8("/app/")) }, { key: utf8("/config/a") }],
      },
      writable: { kind: "ranges", ranges: [] },
      principal: { name: "reader", via: "password" },
    });
    const harness = await etcdHarness(["/app/a/1", "/app/x/1", "/config/a", "/config/b"], context);

    const snapshot = await inventoryOf(harness);

    expect(
      snapshot.objects
        .filter((object) => object.kind === "prefix")
        .map((object) => [object.name, Object.hasOwn(object, "partlyReadable")]),
    ).toEqual([
      ["/app/a/*", false],
      ["/app/x/*", false],
      ["/config/*", true],
    ]);
    const note =
      "Each object marked partly readable below may be read by this connection only in part: a read of the whole object is refused, so do not draft or run one, and say that the object is only partly readable for this connection.";
    const packed = packContextForTask(snapshot, "What keys and values are in the configuration group?", RELAYED_BY);
    expect(packed).toContain(note);
    expect(packed).toContain("\n/config/* (Key Prefix) (partly readable): ");
    expect(packed).toContain("\n/app/a/* (Key Prefix): ");
    expect(packed).toContain("\n/app/x/* (Key Prefix): ");
    const operations = packOperationsInventory(snapshot, RELAYED_BY);
    expect(operations).toContain(note);
    expect(operations).toContain('\n"/config/*" (Key Prefix) (partly readable): ');
    expect(operations).toContain('\n"/app/a/*" (Key Prefix): ');
    // E13: the mark names the group and never the key the grant reads.
    for (const text of [JSON.stringify(snapshot), packed, operations]) expect(text).not.toContain("/config/a");
  });
});

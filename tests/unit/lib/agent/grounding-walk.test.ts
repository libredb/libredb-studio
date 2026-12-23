/**
 * The agent's grounding walk over a provider's object surface: the kinds whose names it withholds, the containers
 * a scoped walk leaves out or cannot list, a read of one part its provider package refuses or fails, and a listing its
 * provider capped, each as the walk records it and as both packers tell a run.
 *
 * The provider is a stub answering the four object methods, so each rule is pinned apart from any engine. The run's
 * engine is a planted provider package engine whose object model is the stub's (`walkedEngineCatalog`), and its
 * read-only metadata session's tree reads answer what the stub's members answer (`walkedEngineSessions`).
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import type { RegisterGrants } from "@/lib/grant-register";
import type { CallContext, TreeRequest } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import {
  captureContextSnapshot,
  fingerprintInventory,
  OPERATIONS_INVENTORY_MAX_CHARS,
  packOperationsInventory,
} from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import type { AgentToolContext } from "@/lib/agent/tools";
import type { AgentContextSnapshot, AgentInventory } from "@/lib/agent/types";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { READ_ALLOWANCE_PREFIX, RunReadAllowance } from "@/lib/db/read-allowance";
import { logger } from "@/lib/logger";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type {
  Container,
  DatabaseObject,
  DatabaseProvider,
  KindCount,
  ObjectDetailBatch,
  ObjectKindSpec,
  ProviderCapabilities,
} from "@/lib/db/types";
import type { QueryResult } from "@/lib/types";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";
import { packageReadAllowance } from "@/lib/provider-host/package-read-allowance";
import { TABLE_LABELS } from "../../../fixtures/provider-labels";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import {
  WALKED_ENGINE,
  walkedEngineCatalog,
  walkedEngineRecord,
  walkedEngineSessions,
} from "../../../helpers/walked-package-engine";
import { schemaMessageOf } from "../../../helpers/schema-message";

// The walk reads the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);
afterAll(forgetServerCatalog);

/**
 * The provider that relays every inventory this file packs, an author the packers repeat as they are handed it. It was
 * LibreDB's bundled provider until its move into its provider package (#3182).
 */
const RELAYED_BY = "Acme Stores provider, named by a test";

const frozenClock = () => 1_000;

const BASE: ProviderCapabilities = {
  queryLanguage: "json",
  supportsExplain: false,
  supportsExternalQueryLimiting: false,
  supportsInlineRowEdit: false,
  supportsMaintenance: false,
  maintenanceOperations: [],
  supportsConnectionString: false,
  defaultPort: null,
  schemaRefreshPattern: "manual",
  containerLevels: [{ id: "schema", label: "Namespace", labelPlural: "Namespaces" }],
};

const POD: ObjectKindSpec = { id: "pods", role: "config", label: "Pod", labelPlural: "Pods" };
const SECRET: ObjectKindSpec = {
  id: "secrets",
  role: "config",
  label: "Secret",
  labelPlural: "Secrets",
  machineNames: "withheld",
};

/** A planted Secret name: it must reach no part of the capture and no packing. */
const SECRET_NAME = "secret/db-password-marker";

interface Stub {
  readonly kinds?: readonly ObjectKindSpec[];
  /** Further capability declarations, such as a walk scope. */
  readonly extra?: Partial<ProviderCapabilities>;
  readonly containers?: readonly Container[];
  /** A tree of more than one level: the containers under a parent, the root's where none is given. */
  readonly containersUnder?: (parent?: readonly string[]) => readonly Container[];
  readonly counts?: (container: readonly string[]) => Record<string, KindCount>;
  readonly objects?: (container: readonly string[], kind: string) => readonly DatabaseObject[];
  /** Declares `inventoryNeedsConfiguration`, answering this; absent leaves the method undeclared. */
  readonly needs?: { readonly reason: string | undefined };
  /** Fields the run's connection carries beyond the fixture's, such as a password. */
  readonly connection?: Partial<AgentToolContext["connection"]>;
  /** The bulk description of one folder; absent answers no detail. */
  readonly describe?: (container: readonly string[], kind: string) => ObjectDetailBatch;
  /** The engine's register row beyond the planted one's, such as a grant of no words of its own. */
  readonly grants?: Partial<RegisterGrants>;
}

function stub(options: Stub = {}) {
  const listObjects = mock(
    async (container: readonly string[], kind: string, ..._options: unknown[]) =>
      options.objects?.(container, kind) ?? [
        kind === "secrets"
          ? { path: [...container, SECRET_NAME], name: SECRET_NAME, kind }
          : { path: [...container, "pod/web"], name: "pod/web", kind },
      ],
  );
  const countObjects = mock(
    async (container: readonly string[], ..._options: unknown[]) =>
      options.counts?.(container) ?? { pods: { count: 1 }, secrets: { count: 2 } },
  );
  const listContainers = mock(
    async (parent?: readonly string[]) =>
      options.containersUnder?.(parent) ??
      options.containers ?? [
        { path: ["default"], name: "default", level: 0, isSessionDefault: true },
        { path: ["shop"], name: "shop", level: 0 },
      ],
  );
  const describeObjects = mock(
    async (container: readonly string[], kind: string, ..._rest: unknown[]): Promise<ObjectDetailBatch> =>
      options.describe?.(container, kind) ?? { details: [] },
  );
  const inventoryNeedsConfiguration = mock(async () => options.needs?.reason);
  const capabilities: ProviderCapabilities = {
    ...BASE,
    objectKinds: options.kinds ?? [POD, SECRET],
    ...options.extra,
  };
  const provider = {
    type: WALKED_ENGINE,
    // The provider answers the object model the run's context states, which its session states and every read is held to.
    getCapabilities: () => capabilities,
    // The engine is a SQL engine, whose grounding read takes the read-only profile, granted on a provider holding a
    // read-only statement path; the walk sends no statement through it.
    queryReadOnly: async () => {
      throw new Error("the grounding walk sends no statement");
    },
    listObjects,
    countObjects,
    listContainers,
    describeObjects,
    ...(options.needs === undefined ? {} : { inventoryNeedsConfiguration }),
  } as unknown as DatabaseProvider;
  // The run's engine: a planted package engine whose model is the stub's, installed for this harness's capture.
  const catalog = walkedEngineCatalog(capabilities, undefined, options.grants);
  forgetServerCatalog();
  installServerCatalog(catalog);
  const connection = { id: "conn-1", name: "Cluster", createdAt: new Date(0), ...options.connection };
  const { sessions } = walkedEngineSessions(walkedEngineRecord(catalog), provider, connection);
  const context: AgentToolContext = {
    runId: "run-1",
    modelId: "unmeasured-model-for-tests",
    mode: "planning",
    workflowType: "investigation",
    actor: { sessionId: "session-1", role: "user" },
    connection: { ...connection, type: WALKED_ENGINE },
    capabilities,
    labels: TABLE_LABELS,
    registry: createCanonicalOperationRegistry(),
    scope: createTargetScope("conn-1"),
    tracker: new ExecutionBudgetTracker(),
    artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
    deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs * 2, frozenClock),
    repairs: new AgentRepairLedger(),
    sessions,
    clock: frozenClock,
  };
  return { context, listObjects, countObjects, listContainers, describeObjects, inventoryNeedsConfiguration };
}

async function captured(
  options: Stub = {},
): Promise<{ snapshot: AgentContextSnapshot; harness: ReturnType<typeof stub> }> {
  const harness = stub(options);
  const capture = await captureContextSnapshot(harness.context);
  if (capture.kind !== "captured") throw new Error(`expected a capture, got ${capture.kind}`);
  return { snapshot: capture.snapshot, harness };
}

const packings = (snapshot: AgentContextSnapshot): readonly string[] => [
  schemaMessageOf(snapshot, "why do pods restart", RELAYED_BY),
  boundedOperations(snapshot),
];

function boundedOperations(snapshot: AgentContextSnapshot): string {
  const packed = packOperationsInventory(snapshot, RELAYED_BY);
  expect(packed.length).toBeLessThanOrEqual(OPERATIONS_INVENTORY_MAX_CHARS);
  return packed;
}

describe("control 3.43: a kind whose names are withheld", () => {
  test("is counted and never listed, and its names reach neither the capture nor either packing", async () => {
    const { snapshot, harness } = await captured();

    expect(harness.listObjects.mock.calls.map((call) => call[1])).toEqual(["pods", "pods"]);
    expect(snapshot.kinds?.find((kind) => kind.id === "secrets")?.withheldCount).toBe(4);
    expect(snapshot.objects.every((object) => object.kind === "pods")).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain("db-password-marker");
    for (const packed of packings(snapshot)) {
      expect(packed).not.toContain("db-password-marker");
      expect(packed).toContain(
        "The names of the Secrets are withheld from this inventory: this server counted 4 of them in what it read, and none is listed below.",
      );
    }
  });

  test("a refused count carries the provider's sentence and still lists nothing", async () => {
    const refusal = "Listing Secrets in default is forbidden for this identity";
    const { snapshot, harness } = await captured({
      containers: [{ path: ["default"], name: "default", level: 0, isSessionDefault: true }],
      counts: () => ({ pods: { count: 1 }, secrets: { unavailable: refusal } }),
    });

    expect(harness.listObjects.mock.calls.map((call) => call[1])).toEqual(["pods"]);
    const secrets = snapshot.kinds?.find((kind) => kind.id === "secrets");
    expect(secrets?.unavailable).toBe(refusal);
    expect(secrets?.withheldCount).toBeUndefined();
  });

  test("a refused count whose sentence carries the connection's credential is withheld", async () => {
    const password = crypto.randomUUID();
    const { snapshot } = await captured({
      containers: [{ path: ["default"], name: "default", level: 0, isSessionDefault: true }],
      counts: () => ({ pods: { count: 1 }, secrets: { unavailable: `forbidden for the login ${password}` } }),
      connection: { password },
    });

    expect(snapshot.kinds?.find((kind) => kind.id === "secrets")?.unavailable).toBe(PROVIDER_TEXT_WITHHELD);
    expect(JSON.stringify(snapshot)).not.toContain(password);
    for (const packed of packings(snapshot)) expect(packed).not.toContain(password);
  });

  test("a sampled count is said as a floor", async () => {
    const { snapshot } = await captured({
      containers: [{ path: ["default"], name: "default", level: 0, isSessionDefault: true }],
      counts: () => ({ pods: { count: 1 }, secrets: { count: 7, sampledFrom: "one bounded page" } }),
    });

    for (const packed of packings(snapshot)) expect(packed).toContain("this server counted at least 7 of them");
  });

  test("a kind counted as none everywhere carries no count and no note", async () => {
    const { snapshot } = await captured({ counts: () => ({ pods: { count: 1 }, secrets: { count: 0 } }) });

    expect(snapshot.kinds?.find((kind) => kind.id === "secrets")?.withheldCount).toBeUndefined();
    for (const packed of packings(snapshot)) expect(packed).not.toContain("withheld");
  });

  test("a kind with no count is never listed, and the run is told its names are withheld and were not counted", async () => {
    const { snapshot, harness } = await captured({ counts: () => ({ pods: { count: 1 } }) });

    expect(harness.listObjects.mock.calls.map((call) => call[1])).toEqual(["pods", "pods"]);
    expect(JSON.stringify(snapshot)).not.toContain("db-password-marker");
    const secrets = snapshot.kinds?.find((kind) => kind.id === "secrets");
    expect(secrets?.withheldUncounted).toBe(true);
    expect(secrets?.withheldCount).toBeUndefined();
    for (const packed of packings(snapshot)) {
      expect(packed).toContain(
        "The names of the Secrets are withheld from this inventory and were not counted: none is listed below.",
      );
    }
  });

  test("a count in one container and none in another is said as a floor", async () => {
    const { snapshot } = await captured({
      counts: (container): Record<string, KindCount> =>
        container[0] === "default" ? { pods: { count: 1 }, secrets: { count: 3 } } : { pods: { count: 1 } },
    });

    for (const packed of packings(snapshot)) expect(packed).toContain("this server counted at least 3 of them");
  });

  test("a count in one container and a refusal in another is said as a floor beside the provider's sentence", async () => {
    const refusal = "Listing Secrets in shop is forbidden for this identity";
    const { snapshot } = await captured({
      counts: (container): Record<string, KindCount> =>
        container[0] === "default"
          ? { pods: { count: 1 }, secrets: { count: 3 } }
          : { pods: { count: 1 }, secrets: { unavailable: refusal } },
    });

    for (const packed of packings(snapshot)) {
      expect(packed).toContain(`The Secrets could not be read: ${refusal}.`);
      expect(packed).toContain("this server counted at least 3 of them");
    }
  });
});

describe("control 3.43: a provider's sentence that carries the connection's credential", () => {
  const DEFAULT_ONLY: readonly Container[] = [{ path: ["default"], name: "default", level: 0, isSessionDefault: true }];

  /** The capture holds no form of `password`, and neither packing does. */
  function expectAbsent(snapshot: AgentContextSnapshot, password: string): void {
    expect(JSON.stringify(snapshot)).not.toContain(password);
    for (const packed of packings(snapshot)) expect(packed).not.toContain(password);
  }

  test("a countIsListing kind's refused count is withheld, and its listing is never sent", async () => {
    const password = crypto.randomUUID();
    const { snapshot, harness } = await captured({
      kinds: [POD, { ...POD, id: "leases", label: "Lease", labelPlural: "Leases", countIsListing: true }],
      containers: DEFAULT_ONLY,
      counts: () => ({ pods: { count: 1 }, leases: { unavailable: `permission denied for ${password}` } }),
      connection: { password },
    });

    expect(harness.listObjects.mock.calls.map((call) => call[1])).toEqual(["pods"]);
    expect(snapshot.kinds?.find((kind) => kind.id === "leases")?.unavailable).toBe(PROVIDER_TEXT_WITHHELD);
    expectAbsent(snapshot, password);
  });

  test("an index read the provider refused is withheld on the object", async () => {
    const password = crypto.randomUUID();
    const { snapshot } = await captured({
      kinds: [POD],
      containers: DEFAULT_ONLY,
      counts: () => ({ pods: { count: 1 } }),
      describe: (container) => ({
        details: [
          {
            path: [...container, "pod/web"],
            columns: [],
            indexes: { unavailable: `Code: 497. ${password}: Not enough privileges (ACCESS_DENIED)` },
            foreignKeys: [],
          },
        ],
      }),
      connection: { password },
    });

    expect(snapshot.objects[0]?.indexes).toEqual({ unavailable: PROVIDER_TEXT_WITHHELD });
    expect(packOperationsInventory(snapshot, RELAYED_BY)).toContain(`indexes unavailable (${PROVIDER_TEXT_WITHHELD})`);
    expectAbsent(snapshot, password);
  });

  test("an index read the provider refused keeps its sentence when it holds no credential", async () => {
    const sentence = "Not enough privileges to read the index list";
    const { snapshot } = await captured({
      kinds: [POD],
      containers: DEFAULT_ONLY,
      counts: () => ({ pods: { count: 1 } }),
      describe: (container) => ({
        details: [
          { path: [...container, "pod/web"], columns: [], indexes: { unavailable: sentence }, foreignKeys: [] },
        ],
      }),
      connection: { password: crypto.randomUUID() },
    });

    expect(snapshot.objects[0]?.indexes).toEqual({ unavailable: sentence });
  });

  test("a sampled count's sentence is withheld, on a listed kind and on one whose names are withheld", async () => {
    const password = crypto.randomUUID();
    const { snapshot } = await captured({
      containers: DEFAULT_ONLY,
      counts: () => ({
        pods: { count: 1, sampledFrom: `one walk as ${password}` },
        secrets: { count: 2, sampledFrom: `one walk as ${password}` },
      }),
      connection: { password },
    });

    expect(snapshot.kinds?.map((kind) => kind.sampledFrom)).toEqual([PROVIDER_TEXT_WITHHELD, PROVIDER_TEXT_WITHHELD]);
    expectAbsent(snapshot, password);
  });

  test("the reason a provider gives for a bounded description is withheld", async () => {
    const password = crypto.randomUUID();
    const { snapshot } = await captured({
      kinds: [POD],
      containers: DEFAULT_ONLY,
      counts: () => ({ pods: { count: 1 } }),
      describe: () => ({ details: [], truncated: { limit: 1, reason: `bounded for ${password}` } }),
      connection: { password },
    });

    expect(snapshot.truncated).toEqual({ limit: 1, reason: PROVIDER_TEXT_WITHHELD });
    expectAbsent(snapshot, password);
  });
});

/**
 * U189: a provider whose inventory cannot be listed without configuration the connection lacks says so, and the walk
 * asks it nothing more. Every kind carries the provider's sentence as `unavailable`, the note a refused kind already
 * has, and the packings say that nothing was listed instead of "This database reported no tables".
 */
describe("control 3.43: an inventory its provider cannot list without configuration", () => {
  const reason = "this connection keeps no map, so none of its objects can be listed";

  test("a reason that carries the connection's credential is withheld on every kind", async () => {
    const password = crypto.randomUUID();
    const { snapshot } = await captured({ needs: { reason: `no map for ${password}` }, connection: { password } });

    expect(snapshot.kinds?.map((kind) => kind.unavailable)).toEqual([PROVIDER_TEXT_WITHHELD, PROVIDER_TEXT_WITHHELD]);
    expect(JSON.stringify(snapshot)).not.toContain(password);
  });

  test("is read from the provider's declaration, lists nothing and carries the reason on every kind", async () => {
    const { snapshot, harness } = await captured({ needs: { reason } });

    expect(harness.inventoryNeedsConfiguration).toHaveBeenCalledTimes(1);
    expect(harness.listContainers).not.toHaveBeenCalled();
    expect(harness.countObjects).not.toHaveBeenCalled();
    expect(harness.listObjects).not.toHaveBeenCalled();
    expect(snapshot.objects).toEqual([]);
    expect(snapshot.kinds?.map((kind) => [kind.id, kind.unavailable])).toEqual([
      ["pods", reason],
      ["secrets", reason],
    ]);
    for (const packed of packings(snapshot)) {
      expect(packed).toContain(`None of the Pods and Secrets could be listed: ${reason}.`);
      expect(packed).toContain(
        "Nothing was listed, so this inventory says nothing about which tables the database holds.",
      );
      expect(packed).not.toContain("could not be read");
      expect(packed).not.toContain("reported no");
    }
  });

  test("a provider that declares the method and answers none is walked as before", async () => {
    const { snapshot, harness } = await captured({ needs: { reason: undefined } });

    expect(harness.inventoryNeedsConfiguration).toHaveBeenCalledTimes(1);
    expect(harness.listContainers).toHaveBeenCalled();
    expect(snapshot.objects.length).toBeGreaterThan(0);
    expect(snapshot.kinds?.every((kind) => kind.unavailable === undefined)).toBe(true);
  });
});

describe("a listing its provider capped", () => {
  test("a sampled count over 1,000 listed objects is said as a floor in both packings, and the walk adds no bound of its own", async () => {
    const floor = "the first 1,000 objects of the folder";
    const { snapshot } = await captured({
      kinds: [POD],
      containers: [{ path: ["default"], name: "default", level: 0, isSessionDefault: true }],
      counts: () => ({ pods: { count: 1000, sampledFrom: floor } }),
      objects: (container, kind) =>
        Array.from({ length: 1000 }, (_unused, index) => ({
          path: [...container, `pod/web-${index}`],
          name: `pod/web-${index}`,
          kind,
        })),
    });

    expect(snapshot.objects).toHaveLength(1000);
    expect(snapshot.truncated).toBeUndefined();
    expect(snapshot.kinds?.[0]?.sampledFrom).toBe(floor);
    for (const packed of packings(snapshot)) {
      expect(packed).toContain(
        `The Pods below are at least what is shown and never a total: they were counted from ${floor}.`,
      );
    }
  });
});

describe("a scoped walk", () => {
  const containers: readonly Container[] = [
    { path: ["Cluster"], name: "Cluster", level: 0 },
    { path: ["default"], name: "default", level: 0, isSessionDefault: true },
    { path: ["shop"], name: "shop", level: 0 },
    { path: ["billing"], name: "billing", level: 0 },
  ];

  test("reads the session-default container and the ones the provider names, and says how many it did not", async () => {
    const { snapshot, harness } = await captured({
      kinds: [POD],
      containers,
      extra: { agentWalkScope: { mode: "session-default", alsoWalk: [["Cluster"]] } },
    });

    expect(harness.countObjects.mock.calls.map((call) => call[0])).toEqual([["Cluster"], ["default"]]);
    expect(snapshot.unreadContainers).toEqual({
      count: 2,
      label: "Namespace",
      labelPlural: "Namespaces",
      read: ["Cluster", "default"],
    });
    for (const packed of packings(snapshot)) {
      expect(packed).toContain(
        'Not read: 2 other Namespaces. This inventory covers only what it read in ("Cluster", "default"), so an object in any other Namespace is not listed below.',
      );
    }
  });

  test("a read that lists nothing still names the containers it read", async () => {
    const { snapshot } = await captured({
      containers: containers.slice(0, 3),
      counts: () => ({ pods: { count: 0 }, secrets: { count: 2 } }),
      extra: { agentWalkScope: { mode: "session-default", alsoWalk: [["Cluster"]] } },
    });

    expect(snapshot.objects).toEqual([]);
    for (const packed of packings(snapshot)) {
      expect(packed).toContain(
        'Not read: 1 other Namespace. This inventory covers only what it read in ("Cluster", "default"),',
      );
    }
  });

  test("the containers read are named, not counted under the level's label, since a named one may not be of it", async () => {
    const { snapshot } = await captured({
      kinds: [POD],
      containers: containers.slice(1, 3),
      extra: { agentWalkScope: { mode: "session-default" } },
    });

    for (const packed of packings(snapshot)) {
      expect(packed).toContain('This inventory covers only what it read in ("default"),');
      expect(packed).not.toContain("Namespace it read");
    }
  });

  test("one container left out is named in the singular", async () => {
    const { snapshot } = await captured({
      kinds: [POD],
      containers: containers.slice(0, 3),
      extra: { agentWalkScope: { mode: "session-default", alsoWalk: [["Cluster"]] } },
    });

    for (const packed of packings(snapshot)) expect(packed).toContain("Not read: 1 other Namespace.");
  });

  test("no scope reads every container and carries no note", async () => {
    const { snapshot, harness } = await captured({ kinds: [POD], containers });

    expect(harness.countObjects).toHaveBeenCalledTimes(4);
    expect(snapshot.unreadContainers).toBeUndefined();
    for (const packed of packings(snapshot)) expect(packed).not.toContain("Not read:");
  });

  test("a scope that keeps every container carries no note", async () => {
    const { snapshot } = await captured({
      kinds: [POD],
      containers: containers.slice(0, 2),
      extra: { agentWalkScope: { mode: "session-default", alsoWalk: [["Cluster"]] } },
    });

    expect(snapshot.unreadContainers).toBeUndefined();
  });
});

describe("a scoped walk over two levels with no deepest default", () => {
  const TABLE: ObjectKindSpec = { id: "table", role: "relation", label: "Table", labelPlural: "Tables" };
  const schemas = (database: string, ...names: string[]): Container[] =>
    names.map((name) => ({ path: [database, name], name, level: 1, isSessionDefault: false }));
  // Shaped like Snowflake with a Database and no Schema: the database is marked, no schema is.
  const containersUnder = (parent?: readonly string[]): readonly Container[] =>
    parent === undefined
      ? [
          { path: ["OTHER"], name: "OTHER", level: 0, isSessionDefault: false },
          { path: ["SALES"], name: "SALES", level: 0, isSessionDefault: true },
        ]
      : parent[0] === "SALES"
        ? schemas("SALES", "INFORMATION_SCHEMA", "PUBLIC", "RAW")
        : schemas("OTHER", "PUBLIC");
  const twoLevels: Partial<ProviderCapabilities> = {
    containerLevels: [
      { id: "catalog", label: "Database", labelPlural: "Databases" },
      { id: "schema", label: "Schema", labelPlural: "Schemas" },
    ],
  };
  const table = (container: readonly string[], kind: string): readonly DatabaseObject[] => [
    { path: [...container, "ORDERS"], name: "ORDERS", kind },
  ];

  test("with the fallback, reads the configured database's schemas minus the skipped, and counts the rest", async () => {
    const { snapshot, harness } = await captured({
      kinds: [TABLE],
      containersUnder,
      counts: () => ({ table: { count: 1 } }),
      objects: table,
      extra: {
        ...twoLevels,
        agentWalkScope: {
          mode: "session-default",
          whenNoDefault: { walk: "parent-default-children", skip: ["INFORMATION_SCHEMA"] },
        },
      },
    });

    expect(harness.countObjects.mock.calls.map((call) => call[0])).toEqual([
      ["SALES", "PUBLIC"],
      ["SALES", "RAW"],
    ]);
    expect(harness.listObjects.mock.calls.map((call) => call[0])).toEqual([
      ["SALES", "PUBLIC"],
      ["SALES", "RAW"],
    ]);
    expect(harness.describeObjects.mock.calls.map((call) => call[0])).toEqual([
      ["SALES", "PUBLIC"],
      ["SALES", "RAW"],
    ]);
    expect(snapshot.objects.map((object) => object.path)).toEqual([
      ["SALES", "PUBLIC", "ORDERS"],
      ["SALES", "RAW", "ORDERS"],
    ]);
    expect(snapshot.unreadContainers).toEqual({
      count: 2,
      label: "Schema",
      labelPlural: "Schemas",
      read: ["SALES.PUBLIC", "SALES.RAW"],
    });
  });

  test("without the fallback, reads no container and counts every one, as before", async () => {
    const { snapshot, harness } = await captured({
      kinds: [TABLE],
      containersUnder,
      counts: () => ({ table: { count: 1 } }),
      objects: table,
      extra: { ...twoLevels, agentWalkScope: { mode: "session-default" } },
    });

    expect(harness.countObjects).not.toHaveBeenCalled();
    expect(snapshot.objects).toEqual([]);
    expect(snapshot.unreadContainers?.count).toBe(4);
  });

  test("with the fallback and two databases marked, reads no container, as with no default", async () => {
    const { snapshot, harness } = await captured({
      kinds: [TABLE],
      containersUnder: (parent) =>
        parent === undefined
          ? [
              { path: ["OTHER"], name: "OTHER", level: 0, isSessionDefault: true },
              { path: ["SALES"], name: "SALES", level: 0, isSessionDefault: true },
            ]
          : containersUnder(parent),
      counts: () => ({ table: { count: 1 } }),
      objects: table,
      extra: {
        ...twoLevels,
        agentWalkScope: {
          mode: "session-default",
          whenNoDefault: { walk: "parent-default-children", skip: ["INFORMATION_SCHEMA"] },
        },
      },
    });

    expect(harness.countObjects).not.toHaveBeenCalled();
    expect(snapshot.objects).toEqual([]);
    expect(snapshot.unreadContainers?.count).toBe(4);
  });
});

describe("control 3.43: a scoped walk over two levels where a catalog's namespaces cannot be listed", () => {
  const TABLE: ObjectKindSpec = { id: "table", role: "relation", label: "Table", labelPlural: "Tables" };
  const twoLevels: Partial<ProviderCapabilities> = {
    containerLevels: [
      { id: "catalog", label: "Catalog", labelPlural: "Catalogs" },
      { id: "schema", label: "Namespace", labelPlural: "Namespaces" },
    ],
  };
  const scoped: Partial<ProviderCapabilities> = {
    ...twoLevels,
    agentWalkScope: { mode: "session-default", whenNoDefault: { walk: "parent-default-children" } },
  };
  /** The provider's sentence for a configured catalog it cannot load. */
  const NOT_LOADED = "[CATALOG_NOT_FOUND] The catalog `studio_unloaded` cannot be loaded.";
  const notLoaded = () => providerError("query", { message: NOT_LOADED });

  /**
   * A tree shaped like Apache Spark's: the first catalog is the session's and its `default` namespace the session's
   * namespace. A catalog mapped to an error raises it when its namespaces are listed.
   */
  const sparkShaped =
    (tree: Readonly<Record<string, readonly string[] | Error>>) =>
    (parent?: readonly string[]): readonly Container[] => {
      const [session] = Object.keys(tree);
      if (parent === undefined) {
        return Object.keys(tree).map((name): Container =>
          name === session
            ? { path: [name], name, level: 0, isSessionDefault: true }
            : { path: [name], name, level: 0 },
        );
      }
      const listing = tree[parent[0]];
      if (listing instanceof Error) throw listing;
      return listing.map((name): Container =>
        parent[0] === session && name === "default"
          ? { path: [parent[0], name], name, level: 1, isSessionDefault: true }
          : { path: [parent[0], name], name, level: 1 },
      );
    };
  const walk = (tree: Readonly<Record<string, readonly string[] | Error>>, extra: Partial<ProviderCapabilities>) => ({
    kinds: [TABLE],
    containersUnder: sparkShaped(tree),
    counts: () => ({ table: { count: 1 } }),
    objects: (container: readonly string[], kind: string): readonly DatabaseObject[] => [
      { path: [...container, "ORDERS"], name: "ORDERS", kind },
    ],
    extra,
  });
  /** The scope's note in a packing: every line that says what the walk read in. */
  const scopeNotes = (packed: string): readonly string[] =>
    packed.split("\n").filter((line) => line.includes("This inventory covers only what it read in"));

  /** A capture that ended unavailable: the walk read nothing, or met a failure that is not one part's. */
  async function refusedCapture(options: Stub) {
    const harness = stub(options);
    const capture = await captureContextSnapshot(harness.context);
    expect(capture).toStrictEqual({
      kind: "unavailable",
      reasonCode: "CATALOG_READ_REFUSED",
      detail: expect.any(String),
      modelText: expect.any(String),
      charged: { statements: 1, elapsedMs: expect.any(Number) },
    });
    return { capture, harness };
  }

  test("every listing answering: the walk, its count and its note are exactly what they were", async () => {
    const { snapshot, harness } = await captured(
      walk({ spark_catalog: ["default", "staging"], studio_unloaded: ["raw"], warehouse: ["raw"] }, scoped),
    );

    expect(harness.listContainers.mock.calls).toStrictEqual([
      [undefined],
      [["spark_catalog"]],
      [["studio_unloaded"]],
      [["warehouse"]],
    ]);
    expect(harness.countObjects.mock.calls).toStrictEqual([[["spark_catalog", "default"]]]);
    expect(snapshot.objects.map((object) => object.path)).toStrictEqual([["spark_catalog", "default", "ORDERS"]]);
    expect(snapshot.unreadContainers).toStrictEqual({
      count: 3,
      label: "Namespace",
      labelPlural: "Namespaces",
      read: ["spark_catalog.default"],
    });
    for (const packed of packings(snapshot)) {
      expect(scopeNotes(packed)).toStrictEqual([
        'Not read: 3 other Namespaces. This inventory covers only what it read in ("spark_catalog.default"), so an object in any other Namespace is not listed below. Do not read its absence as an absence in the database.',
      ]);
    }
  });

  test("a catalog the scope does not read is named as not read with the provider's sentence, and the walk goes on", async () => {
    const { snapshot, harness } = await captured(
      walk({ spark_catalog: ["default", "staging"], studio_unloaded: notLoaded(), warehouse: ["raw"] }, scoped),
    );

    expect(harness.listContainers.mock.calls).toStrictEqual([
      [undefined],
      [["spark_catalog"]],
      [["studio_unloaded"]],
      [["warehouse"]],
    ]);
    expect(harness.countObjects.mock.calls).toStrictEqual([[["spark_catalog", "default"]]]);
    expect(harness.listObjects.mock.calls).toStrictEqual([[["spark_catalog", "default"], "table"]]);
    expect(snapshot.objects.map((object) => object.path)).toStrictEqual([["spark_catalog", "default", "ORDERS"]]);
    expect(snapshot.unreadContainers).toStrictEqual({
      count: 2,
      label: "Namespace",
      labelPlural: "Namespaces",
      read: ["spark_catalog.default"],
      unlistedParents: [{ path: "studio_unloaded", label: "Catalog", reason: NOT_LOADED }],
    });
    for (const packed of packings(snapshot)) {
      expect(scopeNotes(packed)).toStrictEqual([
        'Not read: 2 other Namespaces. The Catalog "studio_unloaded" was not read: listing its Namespaces failed with "[CATALOG_NOT_FOUND] The catalog `studio_unloaded` cannot be loaded.". This inventory covers only what it read in ("spark_catalog.default"), so an object in any other Namespace is not listed below. Do not read its absence as an absence in the database.',
      ]);
    }
  });

  test("a parent the walk could not list is named with its reason withheld", async () => {
    const password = crypto.randomUUID();
    const { snapshot } = await captured({
      ...walk(
        {
          spark_catalog: ["default"],
          studio_unloaded: providerError("query", { message: `catalog login failed with ${password}` }),
        },
        scoped,
      ),
      connection: { password },
    });

    expect(snapshot.unreadContainers?.unlistedParents).toStrictEqual([
      { path: "studio_unloaded", label: "Catalog", reason: PROVIDER_TEXT_WITHHELD },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain(password);
    for (const packed of packings(snapshot)) expect(packed).not.toContain(password);
  });

  test("where the failed catalog is all the walk left out, the note names it alone", async () => {
    const { snapshot } = await captured(walk({ spark_catalog: ["default"], studio_unloaded: notLoaded() }, scoped));

    expect(snapshot.unreadContainers).toStrictEqual({
      count: 0,
      label: "Namespace",
      labelPlural: "Namespaces",
      read: ["spark_catalog.default"],
      unlistedParents: [{ path: "studio_unloaded", label: "Catalog", reason: NOT_LOADED }],
    });
    for (const packed of packings(snapshot)) {
      expect(scopeNotes(packed)).toStrictEqual([
        'The Catalog "studio_unloaded" was not read: listing its Namespaces failed with "[CATALOG_NOT_FOUND] The catalog `studio_unloaded` cannot be loaded.". This inventory covers only what it read in ("spark_catalog.default"), so an object in any other Namespace is not listed below. Do not read its absence as an absence in the database.',
      ]);
    }
  });

  test("each failed catalog is named in walk order, its sentence on one line and cut at 200 code points", async () => {
    const { snapshot } = await captured(
      walk(
        {
          spark_catalog: ["default"],
          lakehouse: providerError("query", {
            message: `\n  Spark could not load the catalog.\n\tCaused by:   ${"x".repeat(300)}`,
          }),
          // A character outside the Basic Multilingual Plane is two UTF-16 units: the cut keeps it whole.
          studio_unloaded: providerError("query", { message: `${"a".repeat(199)}${"\u{1D538}".repeat(3)}` }),
        },
        scoped,
      ),
    );

    expect(snapshot.unreadContainers?.unlistedParents).toStrictEqual([
      {
        path: "lakehouse",
        label: "Catalog",
        reason: `${"Spark could not load the catalog. Caused by: ".padEnd(200, "x")}...`,
      },
      { path: "studio_unloaded", label: "Catalog", reason: `${"a".repeat(199)}\u{1D538}...` },
    ]);
  });

  // A character outside the Basic Multilingual Plane is two UTF-16 units and one code point: the bound counts code
  // points, and the cut never splits one.
  test.each([
    ["199 code points is kept whole", "a".repeat(199), "a".repeat(199)],
    ["200 code points is kept whole", "a".repeat(200), "a".repeat(200)],
    ["201 code points is cut at 200 and marked", "a".repeat(201), `${"a".repeat(200)}...`],
    [
      "200 code points ending outside the Basic Multilingual Plane is kept whole",
      `${"a".repeat(199)}\u{1D538}`,
      `${"a".repeat(199)}\u{1D538}`,
    ],
    [
      "201 code points whose 200th is outside the Basic Multilingual Plane keeps that one whole",
      `${"a".repeat(199)}\u{1D538}b`,
      `${"a".repeat(199)}\u{1D538}...`,
    ],
    [
      "201 code points whose 201st is outside the Basic Multilingual Plane leaves that one out whole",
      `${"a".repeat(200)}\u{1D538}`,
      `${"a".repeat(200)}...`,
    ],
  ])("a sentence of %s", async (_case, message, reason) => {
    const { snapshot } = await captured(
      walk({ spark_catalog: ["default"], lakehouse: providerError("query", { message }) }, scoped),
    );

    expect(snapshot.unreadContainers?.unlistedParents).toStrictEqual([{ path: "lakehouse", label: "Catalog", reason }]);
  });

  describe("more catalogs failing than the inventory names", () => {
    /** The provider's sentence for a configured catalog named `name` that it cannot load. */
    const notLoadedSentence = (name: string) => `[CATALOG_NOT_FOUND] The catalog \`${name}\` cannot be loaded.`;
    /** The session's catalog and its `default` namespace, then each named catalog failing to load, in this order. */
    const failing = (names: readonly string[]) => ({
      spark_catalog: ["default"],
      ...Object.fromEntries(names.map((name) => [name, providerError("query", { message: notLoadedSentence(name) })])),
    });
    const named = (names: readonly string[]) =>
      names.map((name) => ({ path: name, label: "Catalog", reason: notLoadedSentence(name) }));
    /** What the note says of one catalog it names. */
    const namedNote = (name: string) =>
      `The Catalog "${name}" was not read: listing its Namespaces failed with ${JSON.stringify(notLoadedSentence(name))}.`;
    const COVERS =
      'This inventory covers only what it read in ("spark_catalog.default"), so an object in any other Namespace is not listed below. Do not read its absence as an absence in the database.';
    // Walk order is not name order, so a note that sorted or picked by name would name the wrong five.
    const FIVE = ["lake_e", "lake_d", "lake_c", "lake_b", "lake_a"];

    test("five are each named in walk order, and the note is what it was", async () => {
      const { snapshot } = await captured(walk(failing(FIVE), scoped));

      expect(snapshot.unreadContainers).toStrictEqual({
        count: 0,
        label: "Namespace",
        labelPlural: "Namespaces",
        read: ["spark_catalog.default"],
        unlistedParents: named(FIVE),
      });
      for (const packed of packings(snapshot)) {
        expect(scopeNotes(packed)).toStrictEqual([[...FIVE.map(namedNote), COVERS].join(" ")]);
      }
    });

    test("past five, the first five the walk met are named and the rest are counted", async () => {
      const names = [...FIVE, "lake_z", "lake_y", "lake_x"];
      const { snapshot, harness } = await captured(walk(failing(names), scoped));

      // The bound is on what the inventory names: every catalog is still asked for its namespaces.
      expect(harness.listContainers.mock.calls).toStrictEqual([
        [undefined],
        ...["spark_catalog", ...names].map((name): [readonly string[]] => [[name]]),
      ]);
      expect(snapshot.unreadContainers).toStrictEqual({
        count: 0,
        label: "Namespace",
        labelPlural: "Namespaces",
        read: ["spark_catalog.default"],
        unlistedParents: named(FIVE),
        unlistedParentsNotNamed: { count: 3, label: "Catalog", labelPlural: "Catalogs" },
      });
      for (const packed of packings(snapshot)) {
        expect(scopeNotes(packed)).toStrictEqual([
          [
            ...FIVE.map(namedNote),
            "3 more Catalogs were not read: listing their Namespaces failed as well, and they are not named here.",
            COVERS,
          ].join(" "),
        ]);
      }
    });

    test("one past five is counted in the singular", async () => {
      const { snapshot } = await captured(walk(failing([...FIVE, "lake_z"]), scoped));

      expect(snapshot.unreadContainers?.unlistedParents).toStrictEqual(named(FIVE));
      expect(snapshot.unreadContainers?.unlistedParentsNotNamed).toStrictEqual({
        count: 1,
        label: "Catalog",
        labelPlural: "Catalogs",
      });
      for (const packed of packings(snapshot)) {
        expect(scopeNotes(packed)).toStrictEqual([
          [
            ...FIVE.map(namedNote),
            "1 more Catalog was not read: listing its Namespaces failed as well, and it is not named here.",
            COVERS,
          ].join(" "),
        ]);
      }
    });

    test("forty failing with sentences at the cut: the whole inventory names the first five and counts 35, and both packings stay inside their bound, holding the session's rows", async () => {
      // Every one named, their notes alone were about twice the bound, and no row fitted beside them.
      const tree = {
        spark_catalog: ["default"],
        ...Object.fromEntries(
          Array.from({ length: 40 }, (_unused, index) => [
            `lake_${index}`,
            providerError("query", { message: `Spark could not load the catalog lake_${index}: ${"x".repeat(300)}` }),
          ]),
        ),
      };
      const { snapshot } = await captured(walk(tree, scoped));

      // The first five the walk met, each sentence cut at 200 code points; the other 35 counted; no namespace left out.
      const inventory: AgentInventory = {
        objects: [
          {
            path: ["spark_catalog", "default", "ORDERS"],
            name: "spark_catalog.default.ORDERS",
            kind: "table",
            columns: [],
            indexes: [],
            foreignKeys: [],
            label: "ORDERS",
          },
        ],
        kinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
        unreadContainers: {
          count: 0,
          label: "Namespace",
          labelPlural: "Namespaces",
          read: ["spark_catalog.default"],
          unlistedParents: Array.from({ length: 5 }, (_unused, index) => ({
            path: `lake_${index}`,
            label: "Catalog",
            reason: `${`Spark could not load the catalog lake_${index}: `.padEnd(200, "x")}...`,
          })),
          unlistedParentsNotNamed: { count: 35, label: "Catalog", labelPlural: "Catalogs" },
        },
        defaultContainer: ["spark_catalog", "default"],
      };
      expect(snapshot).toStrictEqual({
        connectionId: "conn-1",
        fingerprint: fingerprintInventory(inventory),
        capturedAtMs: 1_000,
        ...inventory,
        readVia: "provider-inventory",
      });
      for (const packed of packings(snapshot)) {
        expect(packed).toMatch(/^(ORDERS|"spark_catalog\.default\.ORDERS"[^:]*): /m);
        expect(packed).toContain(
          "35 more Catalogs were not read: listing their Namespaces failed as well, and they are not named here.",
        );
      }
    });

    test("five whose sentences are mostly control characters leave both packings inside their bound, holding the rows", async () => {
      // The note quotes a sentence as JSON, which writes a control character as six: read as they came, five such
      // sentences at the cut were more than the bound on their own.
      const { snapshot } = await captured(
        walk(
          {
            spark_catalog: ["default"],
            ...Object.fromEntries(
              FIVE.map((name) => [
                name,
                providerError("query", { message: `Spark could not load the catalog ${name}:${"\u0001".repeat(300)}` }),
              ]),
            ),
          },
          scoped,
        ),
      );

      expect(snapshot.unreadContainers?.unlistedParents).toStrictEqual(
        FIVE.map((name) => ({ path: name, label: "Catalog", reason: `Spark could not load the catalog ${name}:` })),
      );
      for (const packed of packings(snapshot)) {
        expect(packed).toMatch(/^(ORDERS|"spark_catalog\.default\.ORDERS"[^:]*): /m);
      }
    });
  });

  test("a control character in the sentence is read as a space, and a lone surrogate as the replacement character", async () => {
    const { snapshot } = await captured(
      walk(
        {
          spark_catalog: ["default"],
          lakehouse: providerError("query", {
            message: "\u0000Spark\u0007could not\u001f load\u0085 the catalog \uD800.\u007f",
          }),
        },
        scoped,
      ),
    );

    expect(snapshot.unreadContainers?.unlistedParents).toStrictEqual([
      { path: "lakehouse", label: "Catalog", reason: "Spark could not load the catalog \uFFFD." },
    ]);
  });

  test("the session's catalog failing to list, with nothing else in scope, is the whole failure in its own sentence", async () => {
    const { capture, harness } = await refusedCapture(walk({ spark_catalog: notLoaded(), warehouse: ["raw"] }, scoped));

    expect(capture.kind === "unavailable" && capture.detail.includes(NOT_LOADED)).toBe(true);
    // Every parent is still asked: the walk ends whole only once it has read nothing.
    expect(harness.listContainers.mock.calls).toStrictEqual([[undefined], [["spark_catalog"]], [["warehouse"]]]);
    expect(harness.countObjects).not.toHaveBeenCalled();
  });

  test("a catalog on the path of a container the scope names is named as not read while the session's is read", async () => {
    const { snapshot, harness } = await captured(
      walk(
        { spark_catalog: ["default"], warehouse: notLoaded() },
        { ...twoLevels, agentWalkScope: { mode: "session-default", alsoWalk: [["warehouse", "raw"]] } },
      ),
    );

    expect(harness.countObjects.mock.calls).toStrictEqual([[["spark_catalog", "default"]]]);
    expect(snapshot.objects.map((object) => object.path)).toStrictEqual([["spark_catalog", "default", "ORDERS"]]);
    expect(snapshot.unreadParts).toStrictEqual([
      { read: "containers", container: "warehouse", containerLabel: "Catalog", reason: NOT_LOADED },
    ]);
    expect(snapshot.unreadPartsNotNamed).toBeUndefined();
  });

  test("with no scope, a catalog that fails to list is named as not read and the others are listed", async () => {
    const { snapshot, harness } = await captured(
      walk({ spark_catalog: ["default"], studio_unloaded: notLoaded(), warehouse: ["raw"] }, twoLevels),
    );

    expect(harness.countObjects.mock.calls).toStrictEqual([[["spark_catalog", "default"]], [["warehouse", "raw"]]]);
    expect(snapshot.objects.map((object) => object.path)).toStrictEqual([
      ["spark_catalog", "default", "ORDERS"],
      ["warehouse", "raw", "ORDERS"],
    ]);
    expect(snapshot.unreadParts).toStrictEqual([
      { read: "containers", container: "studio_unloaded", containerLabel: "Catalog", reason: NOT_LOADED },
    ]);
    // A parent the walk would have read is no parent the scope left out.
    expect(snapshot.unreadContainers).toBeUndefined();
  });

  test("a failure that is not the provider's answer ends the capture whatever the scope", async () => {
    const { harness } = await refusedCapture(
      walk({ spark_catalog: ["default"], studio_unloaded: new TypeError("listing is not iterable") }, scoped),
    );

    expect(harness.countObjects).not.toHaveBeenCalled();
  });
});

describe("control 3.43: a read of one part that its package refuses or fails", () => {
  const TABLE: ObjectKindSpec = { id: "table", role: "relation", label: "Table", labelPlural: "Tables" };
  const LIBRARY: ObjectKindSpec = {
    id: "function",
    role: "routine",
    label: "Function Library",
    labelPlural: "Function Libraries",
  };
  const DATABASES: Partial<ProviderCapabilities> = {
    containerLevels: [{ id: "catalog", label: "Database", labelPlural: "Databases" }],
  };
  const ONE_DATABASE: readonly Container[] = [{ path: ["0"], name: "0", level: 0, isSessionDefault: true }];
  /** The package's sentence for a read the server refused it. */
  const REFUSED = "The server refused the read: the login does not hold the command it needs.";
  const refused = (message = REFUSED) => providerError("query", { message });
  const table = (container: readonly string[], name = "orders"): DatabaseObject => ({
    path: [...container, name],
    name,
    kind: "table",
  });

  /** The log lines of a package's failed tree read `body` wrote, the logger otherwise silenced. */
  async function treeReadFailuresLogged<T>(body: () => Promise<T>): Promise<{ result: T; logged: number }> {
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const result = await body();
      const logged = errorLog.mock.calls.filter(([message]) => message === "A provider package's tree read failed");
      return { result, logged: logged.length };
    } finally {
      errorLog.mockRestore();
    }
  }

  test("a kind whose listing is refused after its count said so is named as not read, and the other kind is listed", async () => {
    const { snapshot, harness } = await captured({
      kinds: [TABLE, LIBRARY],
      extra: DATABASES,
      containers: ONE_DATABASE,
      counts: () => ({ table: { count: 1 }, function: { unavailable: "NOPERM" } }),
      objects: (container, kind) => {
        if (kind === "function") throw refused();
        return [table(container)];
      },
    });

    expect(harness.listObjects.mock.calls.map((call) => [call[0], call[1]])).toStrictEqual([
      [["0"], "table"],
      [["0"], "function"],
    ]);
    expect(snapshot.objects.map((object) => object.path)).toStrictEqual([["0", "orders"]]);
    expect(snapshot.unreadParts).toStrictEqual([
      { read: "list", container: "0", containerLabel: "Database", kind: "function", reason: REFUSED },
    ]);
    expect(snapshot.unreadPartsNotNamed).toBeUndefined();
  });

  test("a container whose count is refused is named as not read, and no listing of it is sent", async () => {
    const { snapshot, harness } = await captured({
      kinds: [TABLE],
      counts: (container) => {
        if (container[0] === "shop") throw refused();
        return { table: { count: 1 } };
      },
      objects: (container) => [table(container)],
    });

    expect(harness.countObjects.mock.calls.map((call) => call[0])).toStrictEqual([["default"], ["shop"]]);
    expect(harness.listObjects.mock.calls.map((call) => call[0])).toStrictEqual([["default"]]);
    expect(snapshot.objects.map((object) => object.path)).toStrictEqual([["default", "orders"]]);
    expect(snapshot.unreadParts).toStrictEqual([
      { read: "count", container: "shop", containerLabel: "Namespace", reason: REFUSED },
    ]);
  });

  test("a folder whose bulk description is refused keeps its names, with no columns, and is named", async () => {
    const { snapshot } = await captured({
      kinds: [TABLE],
      containers: [{ path: ["default"], name: "default", level: 0, isSessionDefault: true }],
      counts: () => ({ table: { count: 2 } }),
      objects: (container) => [table(container, "orders"), table(container, "customers")],
      describe: () => {
        throw refused();
      },
    });

    expect(snapshot.objects.map((object) => [object.path, object.columns, object.indexes])).toStrictEqual([
      [["default", "customers"], [], []],
      [["default", "orders"], [], []],
    ]);
    expect(snapshot.unreadParts).toStrictEqual([
      { read: "describeMany", container: "default", containerLabel: "Namespace", kind: "table", reason: REFUSED },
    ]);
  });

  test("every read failing is the failure it was, in the first failure's sentence", async () => {
    const harness = stub({
      kinds: [TABLE],
      counts: (container) => {
        throw refused(`counting ${container.join(".")} was refused`);
      },
    });

    const { result: capture, logged } = await treeReadFailuresLogged(() => captureContextSnapshot(harness.context));

    expect(capture).toStrictEqual({
      kind: "unavailable",
      reasonCode: "CATALOG_READ_REFUSED",
      detail: expect.stringContaining("counting default was refused"),
      modelText: expect.any(String),
      charged: { statements: 1, elapsedMs: expect.any(Number) },
    });
    expect(capture.kind === "unavailable" && capture.detail.includes("counting shop")).toBe(false);
    // Each container was still asked, and each failure logged once: none of them twice.
    expect(harness.countObjects.mock.calls.map((call) => call[0])).toStrictEqual([["default"], ["shop"]]);
    expect(logged).toBe(2);
  });

  test("a lost connection in one listing ends the capture", async () => {
    const harness = stub({
      kinds: [TABLE],
      counts: () => ({ table: { count: 1 } }),
      objects: (container) => {
        if (container[0] === "shop") throw providerError("connection", { message: "the server closed the socket" });
        return [table(container)];
      },
    });

    const capture = await captureContextSnapshot(harness.context);

    expect(capture).toMatchObject({ kind: "unavailable", reasonCode: "CATALOG_READ_REFUSED" });
  });

  test("a refusal of the run's read allowance inside a listing ends the capture in Studio's sentence", async () => {
    // The service the host hands a package over the run's ledger; a package passes its refusal on unchanged.
    const allowance = packageReadAllowance(new RunReadAllowance(1));
    const harness = stub({
      kinds: [TABLE],
      counts: () => ({ table: { count: 1 } }),
      objects: (container) => {
        if (container[0] === "shop") allowance.charge(2);
        return [table(container)];
      },
    });

    const { result: capture, logged } = await treeReadFailuresLogged(() => captureContextSnapshot(harness.context));

    expect(capture).toMatchObject({ kind: "unavailable", reasonCode: "CATALOG_READ_REFUSED" });
    expect(capture.kind === "unavailable" && capture.detail.includes(READ_ALLOWANCE_PREFIX)).toBe(true);
    // Studio's own refusal, which the package only passed on: never logged as the package's failure.
    expect(logged).toBe(0);
  });

  test("a profile refusal in one listing ends the capture", async () => {
    const harness = stub({
      kinds: [TABLE, LIBRARY],
      extra: DATABASES,
      containers: ONE_DATABASE,
      counts: () => ({ table: { count: 1 }, function: { count: 1 } }),
      objects: (container, kind) => {
        if (kind === "table") throw providerError("execution-profile", { message: "the login may write" });
        return [{ path: [...container, "lib"], name: "lib", kind }];
      },
    });

    const capture = await captureContextSnapshot(harness.context);

    expect(capture).toMatchObject({ kind: "unavailable", reasonCode: "CATALOG_READ_REFUSED" });
    expect(harness.listObjects.mock.calls.map((call) => call[1])).toStrictEqual(["table"]);
  });

  test("a part's reason is Studio's sentence where the engine is granted no words of its own, and the package's words are nowhere", async () => {
    const words = `the login ${crypto.randomUUID()} does not hold the command`;
    const { snapshot } = await captured({
      kinds: [TABLE, LIBRARY],
      extra: DATABASES,
      containers: ONE_DATABASE,
      counts: () => ({ table: { count: 1 }, function: { count: 1 } }),
      objects: (container, kind) => {
        if (kind === "function") throw refused(words);
        return [table(container)];
      },
      grants: { ownWords: "code-only" },
    });

    expect(snapshot.unreadParts).toStrictEqual([
      {
        read: "list",
        container: "0",
        containerLabel: "Database",
        kind: "function",
        reason: expect.stringContaining("The provider package's tree read failed"),
      },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain(words);
    for (const packed of packings(snapshot)) expect(packed).not.toContain(words);
  });

  test("a part's reason that carries the connection's credential is withheld", async () => {
    const password = crypto.randomUUID();
    const { snapshot } = await captured({
      kinds: [TABLE, LIBRARY],
      extra: DATABASES,
      containers: ONE_DATABASE,
      counts: () => ({ table: { count: 1 }, function: { count: 1 } }),
      objects: (container, kind) => {
        if (kind === "function") throw refused(`NOPERM for the login ${password}`);
        return [table(container)];
      },
      connection: { password },
    });

    expect(snapshot.unreadParts?.map((part) => part.reason)).toStrictEqual([PROVIDER_TEXT_WITHHELD]);
    expect(JSON.stringify(snapshot)).not.toContain(password);
    for (const packed of packings(snapshot)) expect(packed).not.toContain(password);
  });

  test("five failed listings: three are named in walk order, two are counted, and each is logged once", async () => {
    // Walk order is not name order, so a record that sorted by name would name the wrong three.
    const failing = ["lake_e", "lake_d", "lake_c", "lake_b", "lake_a"];
    const harness = stub({
      kinds: [TABLE],
      extra: DATABASES,
      containers: [
        { path: ["0"], name: "0", level: 0, isSessionDefault: true },
        ...failing.map((name): Container => ({ path: [name], name, level: 0 })),
      ],
      counts: () => ({ table: { count: 1 } }),
      objects: (container) => {
        if (container[0] !== "0") throw refused(`listing ${container[0]} was refused`);
        return [table(container)];
      },
    });

    const { result: capture, logged } = await treeReadFailuresLogged(() => captureContextSnapshot(harness.context));

    if (capture.kind !== "captured") throw new Error(`expected a capture, got ${capture.kind}`);
    expect(capture.snapshot.unreadParts).toStrictEqual(
      failing.slice(0, 3).map((name) => ({
        read: "list",
        container: name,
        containerLabel: "Database",
        kind: "table",
        reason: `listing ${name} was refused`,
      })),
    );
    expect(capture.snapshot.unreadPartsNotNamed).toBe(2);
    expect(logged).toBe(5);
  });

  test("a part's reason is on one line and cut at 200 code points, the cut marked", async () => {
    const { snapshot } = await captured({
      kinds: [TABLE, LIBRARY],
      extra: DATABASES,
      containers: ONE_DATABASE,
      counts: () => ({ table: { count: 1 }, function: { count: 1 } }),
      objects: (container, kind) => {
        if (kind === "function") throw refused(`\n  NOPERM:\u0007\tCaused by:   ${"x".repeat(300)}`);
        return [table(container)];
      },
    });

    expect(snapshot.unreadParts?.map((part) => part.reason)).toStrictEqual([
      `${"NOPERM: Caused by: ".padEnd(200, "x")}...`,
    ]);
  });
});

describe("an object with no columns", () => {
  const TABLE: ObjectKindSpec = { id: "tables", role: "relation", label: "Table", labelPlural: "Tables" };

  test("a kind that is not a relation carries no column clause; a relation still says none was derivable", async () => {
    const { snapshot } = await captured({
      kinds: [POD, TABLE],
      counts: () => ({ pods: { count: 1 }, tables: { count: 1 } }),
      objects: (container, kind) =>
        kind === "tables"
          ? [{ path: [...container, "orders"], name: "orders", kind }]
          : [{ path: [...container, "pod/web"], name: "pod/web", kind }],
    });
    // The schema block's lines: the operations packer lists names and indexes only, never columns.
    const lines = schemaMessageOf(snapshot, "why do pods restart", RELAYED_BY).split("\n");
    expect(lines.find((line) => line.includes("pod/web"))).toBe('pod "pod/web"');
    expect(lines.find((line) => line.includes("orders"))).toMatch(
      /^table orders: no columns derivable from the stored definition$/,
    );
  });
});

// The cases "each count, listing and bulk describe is handed the drive's allowance, so a billing engine can charge
// it", "a context that carries no allowance hands the reads none, as before" and "the drive's allowance reaches each
// count, listing and bulk describe by reference through the host's tree call" read the trailing argument the legacy
// bridge handed a provider's object members, which no engine's walk reads since LibreDB, the last legacy engine,
// moved into its provider package (#3182); the bridge goes with PP398. A package engine's tree call is handed its
// call context, which carries no read allowance.

/** Runs `body` with a core that records every tree call around the real one installed, then puts the real one back. */
async function withTreeCalls<T>(
  body: (seen: { readonly request: TreeRequest; readonly ctx: CallContext }[]) => Promise<T>,
): Promise<T> {
  const real = hostCore();
  const seen: { request: TreeRequest; ctx: CallContext }[] = [];
  const spying: HostCore = {
    ...real,
    treeCall: (session, request, ctx, ports) => {
      seen.push({ request, ctx });
      return real.treeCall(session, request, ctx, ports);
    },
  };
  forgetHostCore();
  installHostCore(spying, "test");
  try {
    return await body(seen);
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

describe("the walk on the host core", () => {
  test("every read of the walk is a host core tree call on one deadline, the time its call was granted", async () => {
    const harness = stub({ kinds: [POD], describe: () => ({ details: [] }) });
    // The walk's session opens when the capture starts, so its grant is counted from no earlier than this.
    const startedAt = Date.now();

    const { capture, seen, after } = await withTreeCalls(async (seen) => {
      const capture = await captureContextSnapshot(harness.context);
      return { capture, seen, after: Date.now() };
    });

    expect(capture.kind).toBe("captured");
    const memberCalls =
      harness.listContainers.mock.calls.length +
      harness.countObjects.mock.calls.length +
      harness.listObjects.mock.calls.length +
      harness.describeObjects.mock.calls.length;
    expect(memberCalls).toBeGreaterThan(4);
    expect(seen.map(({ request }) => request.action)).toEqual([
      "containers",
      "count",
      "list",
      "describeMany",
      "count",
      "list",
      "describeMany",
    ]);
    expect(seen).toHaveLength(memberCalls);
    const granted = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.statementTimeoutMs;
    const deadlines = new Set(seen.map(({ ctx }) => ctx.deadline));
    expect(deadlines.size).toBe(1);
    const [deadline] = [...deadlines] as [number];
    expect(deadline).toBeGreaterThanOrEqual(startedAt + granted);
    expect(deadline).toBeLessThanOrEqual(after + granted);
    expect(harness.listContainers.mock.calls).toEqual([[undefined]]);
  });

  test("a walk whose grant ends sends no further read and answers timed-out, and the run counts only the read in flight until it settles", async () => {
    const pending = Promise.withResolvers<Record<string, KindCount>>();
    const harness = stub({ kinds: [POD] });
    harness.countObjects.mockImplementation(() => pending.promise);
    // 250ms is `AGENT_MINIMUM_CALL_MS`, the smallest call this deadline will admit, so the granted timeout is the
    // whole of what the run has left.
    const context: AgentToolContext = { ...harness.context, deadline: new AgentRunDeadline(250, frozenClock) };

    // A plain await of the capture, which the grant's real deadline ends.
    const capture = await captureContextSnapshot(context);

    expect(capture).toMatchObject({ kind: "unavailable", reasonCode: "PROVIDER_INVENTORY_TIMED_OUT" });
    expect(context.tracker.usage(context.runId)).toMatchObject({ activeExecutions: 1, executedStatements: 1 });
    pending.resolve({ pods: { count: 1 } });
    await pending.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(harness.countObjects).toHaveBeenCalledTimes(1);
    expect(harness.listObjects).not.toHaveBeenCalled();
    expect(harness.describeObjects).not.toHaveBeenCalled();
    expect(context.tracker.usage(context.runId)).toMatchObject({ activeExecutions: 0, executedStatements: 1 });
  });

  test("the walk reads its top-level listing once, and it is the walk's first level", async () => {
    const harness = stub({
      kinds: [POD],
      needs: { reason: undefined },
      extra: {
        containerLevels: [
          { id: "catalog", label: "Database", labelPlural: "Databases" },
          { id: "schema", label: "Schema", labelPlural: "Schemas" },
        ],
      },
      containersUnder: (parent) =>
        parent === undefined
          ? [{ path: ["app"], name: "app", level: 0, isSessionDefault: true }]
          : [{ path: [...parent, "public"], name: "public", level: 1, isSessionDefault: true }],
    });

    const { capture, seen } = await withTreeCalls(async (seen) => ({
      capture: await captureContextSnapshot(harness.context),
      seen,
    }));

    expect(capture.kind).toBe("captured");
    expect(seen.slice(0, 2).map(({ request }) => request)).toEqual([
      { action: "containers" },
      { action: "containers", parent: ["app"] },
    ]);
    expect(harness.inventoryNeedsConfiguration).toHaveBeenCalledTimes(1);
    expect(harness.listContainers.mock.calls).toEqual([[undefined], [["app"]]]);
    expect(harness.countObjects.mock.calls.map((call) => call[0])).toEqual([["app", "public"]]);
  });
});

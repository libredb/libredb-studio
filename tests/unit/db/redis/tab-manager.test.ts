/**
 * The tab manager over Redis's own generator: Redis's cases moved out of the shared test
 * tests/hooks/use-tab-manager.test.ts, each with its title, describe path, inputs, assertions and comments kept, and the
 * file-local `makeConnection`, `defaultMetadata`, the Redis-shaped metadata and `testSchema` they read copied. Each
 * asserts the statement Redis's generator writes for a key (its sampled type read from the columns the caller or the
 * schema hands it, the `namesKey` mark that changes Redis's output, the path join that finds the right key's type), so
 * none can be held on a planted engine, whose request templates write no column. The rules over every engine stay in
 * that file: a tab opens under its entry's tab type ("a package engine's tabs open under its entry's tab type"), a
 * package engine's tree click and Generate Query write its dialect's templates, and the walked database rides on the
 * tab, held on a planted editor engine. The hook's column rules are held there too, on a planted SQL engine whose
 * preview projection reads its columns ("the tree click hands its generator the columns"): the caller's columns, the
 * columns found by path, and one tab shared where the mark changes nothing. One arm is held only here: a marked
 * activation keeps a tab of its own where the mark changes the statement, and Redis's generator is the only one that
 * reads `GeneratorScope.namesKey`, so that arm leaves with it. Redis's switch removes tests/unit/db/redis/ whole and
 * names each title here in its case table.
 */
import "../../../setup-dom";

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { act } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { useTabManager } from "@/hooks/use-tab-manager";
import type { DatabaseConnection } from "@/lib/types";
import type { DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";

// Helper to create a minimal connection
function makeConnection(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "conn-1",
    name: "Test DB",
    type: "postgres",
    host: "localhost",
    port: 5432,
    database: "testdb",
    createdAt: new Date(),
    ...overrides,
  };
}

// Helper metadata
const defaultMetadata: ProviderMetadata = {
  capabilities: {
    queryLanguage: "sql" as const,
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    schemaRefreshPattern: "CREATE|ALTER|DROP",
    defaultPort: 5432,
  },
  labels: {
    entityName: "Table",
    entityNamePlural: "Tables",
    rowName: "Row",
    rowNamePlural: "Rows",
    selectAction: "SELECT",
    generateAction: "Generate SELECT",
    analyzeAction: "Analyze",
    vacuumAction: "Vacuum",
    searchPlaceholder: "Search tables...",
    analyzeGlobalLabel: "Analyze All",
    analyzeGlobalTitle: "Analyze All Tables",
    analyzeGlobalDesc: "Analyze all tables in the database",
    vacuumGlobalLabel: "Vacuum All",
    vacuumGlobalTitle: "Vacuum All Tables",
    vacuumGlobalDesc: "Vacuum all tables in the database",
  },
};

/**
 * The same labels over a Redis-shaped declaration.
 *
 * `queryDialect: "redis"` is what routes generation to the command grammar (#427); the labels are the
 * postgres ones because nothing under test reads them, and copying twenty strings would suggest it
 * does.
 */
const redisMetadata = {
  capabilities: {
    ...defaultMetadata.capabilities,
    queryLanguage: "json",
    queryDialect: "redis",
    defaultPort: 6379,
  },
  labels: defaultMetadata.labels,
} as ProviderMetadata;

// Helper schema
const testSchema: DetailedObject[] = [
  {
    name: "users",
    kind: "table",
    path: ["users"],
    columns: [
      { name: "id", type: "integer", nullable: false, isPrimary: true },
      { name: "name", type: "varchar", nullable: true, isPrimary: false },
    ],
    indexes: [],
  },
];

describe("useTabManager", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  /**
   * A key activated in the key browser.
   *
   * A key is NOT a schema node (the cache this hook looks objects up in holds prefix groups), so its
   * type is handed in. The two tests below are the pair that makes the parameter load-bearing: the
   * same path, the same cache, and the only difference is whether the caller knew the type.
   */
  test("handleTableClick generates from columns the caller supplies", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: testSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["videobackend:login:refreshToken:1"], executeFn, [
        { name: "type", type: "hash", nullable: false, isPrimary: false },
      ]);
    });

    // A READ, because the type was known: `HGETALL` rather than a probe for what the value is.
    expect(result.current.tabs[1].query).toBe("HGETALL videobackend:login:refreshToken:1");
  });

  /**
   * A key whose name ends in `:*` is spelled like the prefix group the tree draws for it, so the key
   * browser says the path names a key, and the tab it opens reads that key rather than scanning.
   */
  test("handleTableClick reads a key named like a prefix group when the caller says it names a key", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: testSchema,
      }),
    );
    const stringType = [{ name: "type", type: "string", nullable: false, isPrimary: false }];

    act(() => {
      result.current.handleTableClick(["cache:*"], executeFn);
    });
    act(() => {
      result.current.handleTableClick(["cache:*"], executeFn, stringType, undefined, true);
    });

    // Two tabs: the group's scan does not capture the key's activation, though the path is the same.
    expect(result.current.tabs.map((tab) => tab.query)).toEqual([
      expect.any(String),
      "SCAN 0 MATCH cache:* COUNT 50",
      "GET cache:*",
    ]);

    act(() => {
      result.current.handleTableClick(["cache:*"], executeFn, stringType, undefined, true);
    });

    // A second activation of the key focuses the key's tab.
    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.activeTabId).toBe(result.current.tabs[2].id);
  });

  /**
   * The key browser's mark changes nothing for a key no group is spelled like, so it is not recorded and
   * not compared: the tree and the key browser share one tab for `plain`, as a tab saved before the mark
   * existed is shared too.
   */
  test("handleTableClick shares one tab between the tree and the key browser for a key the mark does not change", () => {
    const executeFn = mock(() => {});
    const stringType = [{ name: "type", type: "string", nullable: false, isPrimary: false }];
    const plainSchema: DetailedObject[] = [
      { name: "plain", kind: "table", path: ["plain"], columns: stringType, indexes: [] },
    ];
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: plainSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["plain"], executeFn);
    });
    act(() => {
      result.current.handleTableClick(["plain"], executeFn, stringType, undefined, true);
    });
    act(() => {
      result.current.handleTableClick(["plain"], executeFn);
    });

    expect(result.current.tabs.map((tab) => tab.query)).toEqual([expect.any(String), "GET plain"]);
    expect(result.current.tabs[1].origin?.namesKey).toBeUndefined();
    expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
  });

  test("handleTableClick falls back to the type probe for a key nobody described", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: testSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["videobackend:login:refreshToken:1"], executeFn);
    });

    // The generator's own unknown branch (#427), reached because no schema node holds this key: the
    // editor opens on a command that FINDS OUT what the key is, which is the honest answer when
    // nobody knows, and it is exactly what the shell avoids by passing the type the page carried.
    expect(result.current.tabs[1].query).toBe("TYPE videobackend:login:refreshToken:1");
  });
});

// ─── Redis: dialect-aware tab type and type-aware generation (#427) ───

describe("useTabManager — Redis dialect", () => {
  const redisMetadata: ProviderMetadata = {
    capabilities: {
      ...defaultMetadata.capabilities,
      queryLanguage: "json" as const,
      queryDialect: "redis" as const,
      defaultPort: 6379,
    },
    labels: defaultMetadata.labels,
  } as ProviderMetadata;

  // The provider's schema nodes: a `:`-prefix grouping and a bare key, each
  // carrying the sampled Redis type on the `type` column (redis.ts getSchema).
  const redisSchema: DetailedObject[] = [
    {
      name: "session:*",
      kind: "table",
      path: ["session:*"],
      columns: [
        { name: "key", type: "string", nullable: false, isPrimary: true },
        { name: "type", type: "hash", nullable: false, isPrimary: false },
        { name: "value", type: "hash", nullable: true, isPrimary: false },
      ],
      indexes: [],
    },
    {
      name: "counter",
      kind: "table",
      path: ["counter"],
      columns: [
        { name: "key", type: "string", nullable: false, isPrimary: true },
        { name: "type", type: "hash", nullable: false, isPrimary: false },
        { name: "value", type: "hash", nullable: true, isPrimary: false },
      ],
      indexes: [],
    },
  ];

  beforeEach(() => {
    localStorage.clear();
  });

  test("addTab creates a redis tab type", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: redisSchema,
      }),
    );

    act(() => {
      result.current.addTab();
    });

    expect(result.current.tabs[1].type).toBe("redis");
  });

  test("handleTableClick creates a redis tab and passes the table's columns to the generator", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: redisSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["session:*"], executeFn);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.type).toBe("redis");
    expect(newTab.query).toBe("SCAN 0 MATCH session:* COUNT 50");
  });

  test("handleTableClick on a bare key uses the sampled type from its columns", () => {
    const executeFn = mock(() => {});
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: redisSchema,
      }),
    );

    act(() => {
      result.current.handleTableClick(["counter"], executeFn);
    });

    expect(result.current.tabs[1].query).toBe("HGETALL counter");
  });

  test("handleGenerateSelect creates a redis tab", () => {
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: redisMetadata,
        schema: redisSchema,
      }),
    );

    act(() => {
      result.current.handleGenerateSelect(["session:*"]);
    });

    const newTab = result.current.tabs[1];
    expect(newTab.type).toBe("redis");
    expect(newTab.query).toContain("SCAN 0 MATCH session:* COUNT 50");
    expect(newTab.query).not.toContain('"collection"');
  });
});

describe("useTabManager addresses an object by its path", () => {
  /**
   * `handleTableClick` has a lookup of its own, and only the Redis dialect reads what it
   * finds: the reader a key gets comes from its SAMPLED TYPE, which lives on the schema
   * node's columns (#427). So this is the one shape that can tell the two joins apart in
   * that handler - two keys with one name, in two databases, with different types.
   */
  test("handleTableClick joins on the path too, so a same-named key gets ITS OWN reader", () => {
    const executeFn = mock(() => {});
    const redisTwoDatabases: DetailedObject[] = [
      {
        name: "counter",
        kind: "key",
        path: ["0", "counter"],
        columns: [{ name: "type", type: "string", nullable: false, isPrimary: false }],
        indexes: [],
      },
      {
        name: "counter",
        kind: "key",
        path: ["1", "counter"],
        columns: [{ name: "type", type: "hash", nullable: false, isPrimary: false }],
        indexes: [],
      },
    ];
    const { result } = renderHook(() =>
      useTabManager({
        activeConnection: makeConnection({ type: "redis", port: 6379 }),
        metadata: {
          ...defaultMetadata,
          capabilities: {
            ...defaultMetadata.capabilities,
            queryLanguage: "json",
            queryDialect: "redis",
            defaultPort: 6379,
          },
        },
        schema: redisTwoDatabases,
      }),
    );

    act(() => {
      result.current.handleTableClick(["1", "counter"], executeFn);
    });

    expect(result.current.tabs[1].query).toBe("HGETALL counter");
  });
});

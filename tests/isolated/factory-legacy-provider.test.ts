/**
 * The provider factory's cache, removal, idle sweep, close and refusal claims for a provider it builds through the
 * legacy adapter (src/lib/db/factory.ts), held on the fake legacy provider (tests/helpers/fake-legacy-provider.ts).
 *
 * Under tests/isolated because the fake is mounted with `mock.module()` on the legacy stand-in's provider module, which
 * the legacy adapter imports when it builds, and bun replaces a module for the whole process the runner gives this
 * file. The mount is not in tests/isolated/factory.test.ts because that file builds every legacy provider on mocked
 * drivers in its construction censuses. The SSH tunnel module is stood in for too: a close is recorded, a dial refused.
 *
 * The subclass below adds only what these cases read: the labels `readProviderDeclarations` reads, the context each
 * build was handed, and reads answered from the rows a case states per database and statement, a read of anything not
 * stated throwing by name. A case about an engine whose record reads the file-access posture, refuses a denied handle
 * or opens a local file crafts the stand-in's record inside `withCatalog`, its refusal sentence generated at run time,
 * as is every fabricated secret; every host is a reserved example name, and no case awaits a timer before asserting.
 */
import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { ProviderBuildContext, ProviderExecutionContext } from "@/lib/db/types";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { builtLegacyStandIn, FakeLegacyProvider, LEGACY_STAND_IN } from "../helpers/fake-legacy-provider";
import { craftedCatalog, withCatalog } from "../helpers/package-catalog";
import { resolveSpecifier } from "../unit/lib/db/provider-imports/scan";

/** The labels the recorded provider declares, read by `readProviderDeclarations`. */
const LABELS = Object.freeze({ entityName: "Table" });

/** One build the factory made: the provider and the context it was handed. */
interface Build {
  readonly provider: RecordedLegacyProvider;
  readonly context: ProviderBuildContext | undefined;
}

/** The fake legacy provider with its labels, each build's context, and the rows a case states (`stateRows`). */
class RecordedLegacyProvider extends FakeLegacyProvider {
  /** Every build since the file's `beforeEach`, oldest first. */
  static builds: Build[] = [];
  /** The rows a read answers, by database and then by statement. */
  static rows = new Map<string, Map<string, Record<string, unknown>[]>>();

  constructor(
    config: { readonly type: DatabaseConnection["type"] },
    _options?: unknown,
    context?: ProviderBuildContext,
  ) {
    super(config);
    RecordedLegacyProvider.builds.push({ provider: this, context });
  }

  getLabels(): typeof LABELS {
    return LABELS;
  }

  /**
   * @throws {Error} Naming the database and the statement, when the case stated no rows for that statement there.
   */
  async query(statement: string): Promise<QueryResult> {
    return this.answer(statement);
  }

  /**
   * @throws {Error} As `query`.
   */
  override async queryReadOnly(statement: string): Promise<QueryResult> {
    return this.answer(statement);
  }

  private answer(statement: string): QueryResult {
    const database = String((this.config as { database?: unknown }).database);
    const rows = RecordedLegacyProvider.rows.get(database)?.get(statement);
    if (rows === undefined) {
      throw new Error(`the recorded legacy provider holds no rows for "${statement}" in the database ${database}`);
    }
    return { rows, fields: Object.keys(rows[0] ?? {}), rowCount: rows.length, executionTime: 0 };
  }
}

mock.module(LEGACY_STAND_IN.module, () => ({
  [LEGACY_STAND_IN.exportName]: RecordedLegacyProvider,
  [LEGACY_STAND_IN.buildName]: (
    connection: { readonly type: DatabaseConnection["type"] },
    options: unknown,
    context: ProviderBuildContext,
  ) => new RecordedLegacyProvider(connection, options, context),
}));

const mockCloseSSHTunnel = mock<(connectionId: string) => Promise<void>>(async () => {});
mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: async () => {
    throw new Error("the stood-in tunnel module refuses every dial: no case here opens a tunnel");
  },
  closeSSHTunnel: mockCloseSSHTunnel,
  releaseUnopenedTunnel: async () => {},
  tunnelProviderOpened: () => {},
  getTunnelInfo: () => undefined,
}));

const {
  acquireExecutionProfileProvider,
  clearProviderCache,
  createDatabaseProvider,
  evictIdleProviders,
  getExecutionProfileCacheStats,
  getOrCreateMetadataProvider,
  getOrCreateProvider,
  getProviderCacheStats,
  readProviderDeclarations,
  removeProvider,
} = await import("@/lib/db/factory");
const { legacyProviderEngine, servedEngineRecord } = await import("@/lib/db/server-catalog");
const { DatabaseConfigError } = await import("@/lib/db/errors");
const { errorOutcome } = await import("@/lib/db/error-record");
const { databaseErrorBody } = await import("@/lib/api/error-body");
const { logger } = await import("@/lib/logger");
const { closeProviderCaches, resetShutdownHooks } = await import("@/lib/shutdown");

/** The legacy stand-in's engine id. */
const STAND_IN = LEGACY_STAND_IN.type;

/** The enforcement caps the agent profile's reads are given. */
const AGENT_BUDGET = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 64 * 1024 };

/** The sentence the crafted record refuses a denied handle with, generated for the run. */
const DENIED = `The stand-in refuses a denied file-access posture ${randomUUID()}`;

/** Studio's catalog with the stand-in's record crafted to read the file-access posture and refuse a denied handle. */
const POSTURED = craftedCatalog({ [STAND_IN]: { readsFileAccessPosture: true, deniedFileAccessRefusal: DENIED } });

/** Studio's catalog with the stand-in's record crafted to open a local file. */
const FILED = craftedCatalog({ [STAND_IN]: { opensLocalFile: true } });

/** A connection of the legacy stand-in at a reserved example host, with `overrides`. */
function standIn(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "legacy-stand-in",
    name: "Legacy stand-in",
    type: STAND_IN,
    host: "db.example.test",
    database: "app",
    createdAt: new Date(),
    ...overrides,
  } as DatabaseConnection;
}

/** States `rows` as what a read of `statement` on `database` answers. */
function stateRows(database: string, statement: string, rows: Record<string, unknown>[]): void {
  const statements = RecordedLegacyProvider.rows.get(database) ?? new Map<string, Record<string, unknown>[]>();
  statements.set(statement, rows);
  RecordedLegacyProvider.rows.set(database, statements);
}

/** The build of `provider`, or a failure naming that the factory never built it. */
function buildOf(provider: unknown): Build {
  const build = RecordedLegacyProvider.builds.find((each) => each.provider === provider);
  if (build === undefined) throw new Error("the factory built no recorded legacy provider for this provider");
  return build;
}

beforeEach(async () => {
  await clearProviderCache();
  mockCloseSSHTunnel.mockClear();
  RecordedLegacyProvider.builds = [];
  RecordedLegacyProvider.rows = new Map();
});

test("the provider the factory built is the fake", async () => {
  expect(await builtLegacyStandIn()).toBeInstanceOf(FakeLegacyProvider);
});

describe("createDatabaseProvider", () => {
  test("the factory builds a legacy engine's provider through its record's open and imports no provider module itself", async () => {
    const legacyOpen = await import("@/lib/provider-host/legacy-adapter/open");
    const open = spyOn(legacyOpen, "openLegacyEngine");
    try {
      const connection = standIn();
      const provider = await createDatabaseProvider(connection);
      await readProviderDeclarations(connection);
      const record = legacyProviderEngine(STAND_IN);
      expect(open).toHaveBeenCalledTimes(2);
      expect(open.mock.calls[0]?.[0]).toBe(record);
      expect(open.mock.calls[1]?.[0]).toBe(record);
      expect(await open.mock.results[0]?.value).toBe(provider);
    } finally {
      open.mockRestore();
    }

    const FACTORY = "src/lib/db/factory.ts";
    const root = join(import.meta.dir, "..", "..");
    const listed = new Set(
      execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        cwd: root,
        encoding: "utf8",
      }).split("\0"),
    );
    const text = readFileSync(join(root, FACTORY), "utf8");
    const resolved = ts
      .preProcessFile(text, true, true)
      .importedFiles.map(({ fileName }) => resolveSpecifier(FACTORY, fileName, listed))
      .flatMap((resolution) => (resolution.kind === "package" ? [] : [resolution.path]));
    expect(resolved.length).toBeGreaterThan(0);
    expect(resolved.filter((file) => file.startsWith("src/lib/db/providers/"))).toEqual([]);
    expect(text).not.toContain("typeIdRow");
  });
});

describe("getOrCreateProvider", () => {
  test("creates and caches a provider", async () => {
    const conn = standIn();
    const provider = await getOrCreateProvider(conn);
    expect(provider).toBeDefined();
    expect(provider.isConnected()).toBe(true);

    const stats = getProviderCacheStats();
    expect(stats.size).toBe(1);
    expect(stats.connections).toContain(conn.id);
  });

  test("returns cached provider on second call", async () => {
    const conn = standIn();
    const first = await getOrCreateProvider(conn);
    const second = await getOrCreateProvider(conn);
    expect(first).toBe(second);
  });

  test("creates new provider if cached one is disconnected", async () => {
    const conn = standIn();
    const first = await getOrCreateProvider(conn);
    await first.disconnect();
    expect(first.isConnected()).toBe(false);

    const second = await getOrCreateProvider(conn);
    expect(second).not.toBe(first);
    expect(second.isConnected()).toBe(true);
  });

  test("an inline connection without an id is refused before the cache key is computed (#1539)", async () => {
    // The provider's own validate() refuses this record with DatabaseConfigError("Connection ID is
    // required"), but the cache key is computed ahead of the provider: providerCacheKey length-frames
    // connection.id, and a missing id crashed there with a TypeError, which createErrorResponse turned
    // into a 500 INTERNAL_ERROR on query, health and multi-query. The refusal now happens first, as the
    // same DatabaseConfigError the provider would have raised, so no cache key and no fallback key for a
    // missing id.
    const conn = standIn({ id: undefined as unknown as string });
    await expect(getOrCreateProvider(conn)).rejects.toThrow("Connection ID is required");
    await expect(getOrCreateProvider(conn)).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("an execution-profile acquisition without an id is refused the same way (#1539)", async () => {
    const conn = standIn({ id: undefined as unknown as string });
    await expect(acquireExecutionProfileProvider(conn, "agent-operations")).rejects.toThrow(
      "Connection ID is required",
    );
    await expect(acquireExecutionProfileProvider(conn, "agent-operations")).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });
});

// ─── The cache key may not be a string the caller typed (GHSA-3wh2-8x78-jfw4) ──
//
// Reported privately 2026-09-20 and reproduced before anything was changed.
//
// `getOrCreateProvider` keyed `providerCache` on `connection.id`, and that id arrives in the
// request body: `resolveServedConnection` (`src/lib/seed/resolve-connection.ts`) hands an inline
// `connection` back verbatim, id included, so any signed-in caller can name any id. Naming one
// another session already opened returned THAT session's live provider, still authenticated as
// them, without ever comparing the credentials the caller sent. A `seed:` id is an operator-chosen
// slug like `prod`, so it is guessable, and the role filter that guards the `connectionId` path
// is not on the inline one.
//
// `connection.id` was already known here to be caller-typed: `connectionFingerprint`'s docblock
// (`src/lib/db/connection-fingerprint.ts`) records the same measurement as its reason for NOT
// sealing a plan to the id. The provider cache was the other half of that lesson.
//
// Each provider here answers only the rows a case stated for its own database, so the victim's
// row is the whole assertion: reading it through the attacker's call is the vulnerability, and no
// bookkeeping count can stand in for it.

describe("getOrCreateProvider cache isolation", () => {
  const CARD = "SELECT card FROM customers";

  /** The connection the victim opened: a database holding one secret row. */
  async function openVictim(id: string) {
    const database = `${id.replace(/\W/g, "_")}-victim`;
    stateRows(database, CARD, [{ card: "4111-1111-1111-1111" }]);
    return getOrCreateProvider(standIn({ id, database }));
  }

  test("a caller naming another session's connection id never reaches that session's provider", async () => {
    const victim = await openVictim("seed:prod");

    // The attacker's request: the victim's id, their own empty database, unrelated credentials.
    const attacker = await getOrCreateProvider(
      standIn({ id: "seed:prod", database: "attacker", user: "attacker", password: randomUUID() }),
    );

    expect(attacker).not.toBe(victim);
    // Their own database holds no rows, so the victim's table must not answer on it.
    await expect(attacker.query(CARD)).rejects.toThrow();
  });

  test("the execution-profile cache is keyed the same way, not on the id alone", async () => {
    stateRows("agent-victim", CARD, [{ card: "4111-1111-1111-1111" }]);
    await getOrCreateProvider(standIn({ id: "seed:agent", database: "agent-victim" }));

    // The same forgery on the agent path: `profiledCacheKey` framed the id straight from the
    // request too, so an attacker naming it reached whatever that profile had already opened.
    const seeded = await acquireExecutionProfileProvider(
      standIn({ id: "seed:agent", database: "agent-victim" }),
      "agent-read-only",
    );
    // The attacker's own database holds an unrelated table, so a provider that never reached it would
    // not pass the control below - it must reach ITS OWN database and find no such table.
    stateRows("agent-attacker", "SELECT x FROM unrelated", []);

    const attacker = await acquireExecutionProfileProvider(
      standIn({ id: "seed:agent", database: "agent-attacker", password: randomUUID() }),
      "agent-read-only",
    );

    expect(attacker).not.toBe(seeded);
    // The control: the attacker's provider really is open and serving its own database.
    expect(await attacker.queryReadOnly!("SELECT x FROM unrelated", { ...AGENT_BUDGET })).toMatchObject({ rows: [] });
    await expect(attacker.queryReadOnly!(CARD, { ...AGENT_BUDGET })).rejects.toThrow();
  });

  test("a caller naming another session's connection id cannot evict that session's provider", async () => {
    const victim = await openVictim("seed:reports");

    // Under the old key, a differing queryTimeout disconnected and deleted the entry the
    // victim was using: denial of service on the same forgeable id.
    await getOrCreateProvider(standIn({ id: "seed:reports", database: "reports-attacker", queryTimeout: 1_234 }));

    expect(victim.isConnected()).toBe(true);
    const rows = await victim.query(CARD);
    expect(rows.rows).toHaveLength(1);
  });

  test("two connections that differ only in their SASL mechanism are never handed one provider", async () => {
    // Kafka keeps a SCRAM credential per mechanism, so the mechanism decides which stored secret
    // the broker checks the password against: it changes who a connection authenticates as, and
    // `credentialDigest` frames it. The field is inert on the fake, which is what lets it stand in
    // here: only the cache key can tell these records apart.
    const password = randomUUID();
    const record = (saslMechanism: DatabaseConnection["saslMechanism"]) =>
      standIn({ id: "seed:events", database: "sasl-mechanism", user: "reader", password, saslMechanism });

    const none = await getOrCreateProvider(record(undefined));
    const sha256 = await getOrCreateProvider(record("SCRAM-SHA-256"));
    const sha512 = await getOrCreateProvider(record("SCRAM-SHA-512"));

    expect(new Set([none, sha256, sha512]).size).toBe(3);
    // The control that the cache is still a cache: the same record asked for twice is one provider.
    expect(await getOrCreateProvider(record("SCRAM-SHA-512"))).toBe(sha512);
    expect(await getOrCreateProvider(record(undefined))).toBe(none);
  });

  test("two connections that differ only in their API key pair are never handed one provider", async () => {
    // An Elasticsearch connection sends `Authorization: ApiKey` built from the pair in preference to
    // its user and password, so the pair decides who it authenticates as, and `credentialDigest`
    // frames both halves. The fields are inert on the fake, as the mechanism is above: only the cache
    // key can tell these records apart.
    const password = randomUUID();
    const [first, second, shared, swapped] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const record = (pair: Pick<DatabaseConnection, "apiKeyId" | "apiKeySecret"> = {}) =>
      standIn({ id: "seed:search", database: "api-key-pair", user: "reader", password, ...pair });

    const none = await getOrCreateProvider(record());
    const paired = await getOrCreateProvider(record({ apiKeyId: first, apiKeySecret: shared }));
    const otherId = await getOrCreateProvider(record({ apiKeyId: second, apiKeySecret: shared }));
    const otherSecret = await getOrCreateProvider(record({ apiKeyId: first, apiKeySecret: swapped }));

    expect(new Set([none, paired, otherId, otherSecret]).size).toBe(4);
    // The control that the cache is still a cache: the same record asked for twice is one provider.
    expect(await getOrCreateProvider(record({ apiKeyId: first, apiKeySecret: shared }))).toBe(paired);
    expect(await getOrCreateProvider(record())).toBe(none);
  });

  test("two connections that differ only in their MongoDB auth database are never handed one provider", async () => {
    // MongoDB looks the user up in `authSource`, so the same user and password under another auth
    // database are another principal's record, and `credentialDigest` frames it. Inert on the fake,
    // like the two fields above: only the cache key can tell these records apart.
    const password = randomUUID();
    const record = (authSource?: string) =>
      standIn({
        id: "seed:documents",
        database: "auth-source",
        user: "reader",
        password,
        ...(authSource === undefined ? {} : { authSource }),
      });

    const none = await getOrCreateProvider(record());
    const admin = await getOrCreateProvider(record("admin"));
    const app = await getOrCreateProvider(record("app"));

    expect(new Set([none, admin, app]).size).toBe(3);
    // The control that the cache is still a cache: the same record asked for twice is one provider.
    expect(await getOrCreateProvider(record("app"))).toBe(app);
    expect(await getOrCreateProvider(record())).toBe(none);
  });

  test("readOnly: false and an absent readOnly are one mode, so they are handed one provider (#1089)", async () => {
    // The fourth part of the cache key is spelled `read-only` for `true` alone, so a record saved before
    // the mode existed and one that says `false` share a pool. The other half, `true` sharing none, is
    // held at the key in tests/unit/lib/db/provider-cache-key.test.ts.
    const record = (overrides: Partial<DatabaseConnection> = {}) =>
      standIn({ id: "seed:mode", database: "read-write-mode", ...overrides });

    const absent = await getOrCreateProvider(record());
    expect(await getOrCreateProvider(record({ readOnly: false }))).toBe(absent);
  });
});

describe("removeProvider", () => {
  test("removes provider from cache and calls disconnect", async () => {
    const conn = standIn();
    const provider = await getOrCreateProvider(conn);
    expect(provider.isConnected()).toBe(true);

    await removeProvider(conn.id);

    const stats = getProviderCacheStats();
    expect(stats.size).toBe(0);
    expect(stats.connections).not.toContain(conn.id);
    expect(provider.isConnected()).toBe(false);
  });

  test("calls closeSSHTunnel", async () => {
    const conn = standIn();
    await getOrCreateProvider(conn);
    await removeProvider(conn.id);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith(conn.id);
  });

  test("logs and continues when disconnect fails during removal", async () => {
    const conn = standIn({ id: "remove-disconnect-err" });
    const provider = await getOrCreateProvider(conn);
    provider.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    // Should not throw: the error is caught and logged
    await removeProvider("remove-disconnect-err");
    expect(getProviderCacheStats().size).toBe(0);
  });
});

describe("teardown of an owned provider", () => {
  test("the providers not closed at shutdown are named with their author and Studio's version", async () => {
    const savedVersion = process.env.NEXT_PUBLIC_APP_VERSION;
    process.env.NEXT_PUBLIC_APP_VERSION = "9.9.9-named";
    const shared = await getOrCreateProvider(standIn({ id: "named-shared" }));
    const failure = new Error("disconnect failed");
    shared.disconnect = () => Promise.reject(failure);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    resetShutdownHooks();
    try {
      expect(await closeProviderCaches()).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({
          message: `Providers not closed: named-shared (${servedEngineRecord(STAND_IN).displayName} provider, bundled with Studio 9.9.9-named)`,
        }),
        { route: "shutdown" },
      );
      expect(consoleError).toHaveBeenCalledWith("[DB] Error disconnecting provider", "named-shared", String(failure));
    } finally {
      resetShutdownHooks();
      error.mockRestore();
      consoleError.mockRestore();
      if (savedVersion === undefined) delete process.env.NEXT_PUBLIC_APP_VERSION;
      else process.env.NEXT_PUBLIC_APP_VERSION = savedVersion;
    }
  });
});

describe("clearProviderCache", () => {
  test("clears all cached providers and disconnects each", async () => {
    const d1 = standIn({ id: "legacy-a" });
    const d2 = standIn({ id: "legacy-b" });

    const prov1 = await getOrCreateProvider(d1);
    const prov2 = await getOrCreateProvider(d2);

    expect(getProviderCacheStats().size).toBe(2);

    await clearProviderCache();

    expect(getProviderCacheStats().size).toBe(0);
    expect(prov1.isConnected()).toBe(false);
    expect(prov2.isConnected()).toBe(false);
  });

  /*
   * `connection.id` is a string the caller typed - that is this file's other security group and
   * the whole of GHSA-3wh2-8x78-jfw4 - so every log line that INTERPOLATES one is a place a
   * caller writes into the log. A newline forges a whole entry; `createDatabaseProvider` has
   * sanitized `type` and `name` for that reason since long before this.
   */
  test("a connection id cannot forge a log line when a disconnect rejects", async () => {
    const forged = 'evil%s\n[DB] Creating admin provider for "prod"';
    const provider = await getOrCreateProvider(standIn({ id: forged }));
    provider.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    const calls: unknown[][] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => void calls.push(args);
    try {
      await clearProviderCache();
    } finally {
      console.error = realError;
    }

    // The control: the line was written, and it named this connection.
    const mine = calls.filter((args) => args.some((arg) => String(arg).includes("evil")));
    expect(mine).toHaveLength(1);
    expect(mine.flat().every((arg) => !String(arg).includes("\n"))).toBe(true);

    /*
     * The id is an ARGUMENT, never part of the first one. `console.error`'s first argument is a
     * format string, so an id carrying `%s` would otherwise consume the error beside it - which
     * is what `js/tainted-format-string` names, and what stripping control characters does not
     * address. A constant first argument cannot be a format attack at all.
     */
    expect(String(mine[0]![0])).not.toContain("evil");
  });

  test("logs and continues when a provider disconnect rejects during clear", async () => {
    const conn = standIn({ id: "clear-disconnect-err" });
    const provider = await getOrCreateProvider(conn);
    provider.disconnect = async () => {
      throw new Error("disconnect failed");
    };

    // Should not throw: rejections are caught per provider
    await clearProviderCache();
    expect(getProviderCacheStats().size).toBe(0);
  });
});

describe("getProviderCacheStats", () => {
  test("returns correct size and connection IDs", async () => {
    expect(getProviderCacheStats()).toEqual({ size: 0, connections: [] });

    await getOrCreateProvider(standIn({ id: "legacy-x" }));
    await getOrCreateProvider(standIn({ id: "legacy-y" }));
    await getOrCreateProvider(standIn({ id: "legacy-z" }));

    const stats = getProviderCacheStats();
    expect(stats.size).toBe(3);
    expect(stats.connections).toContain("legacy-x");
    expect(stats.connections).toContain("legacy-y");
    expect(stats.connections).toContain("legacy-z");
  });
});

describe("evictIdleProviders", () => {
  test("evicts providers idle longer than maxIdleMs", async () => {
    await getOrCreateProvider(standIn({ id: "idle-a" }));
    await getOrCreateProvider(standIn({ id: "idle-b" }));

    expect(getProviderCacheStats().size).toBe(2);

    // Use maxIdleMs=0 so all providers are considered idle immediately
    const evicted = await evictIdleProviders(0);
    expect(evicted).toBe(2);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("does not evict recently used providers", async () => {
    await getOrCreateProvider(standIn({ id: "fresh-a" }));

    // Use a very large maxIdleMs: nothing should be evicted
    const evicted = await evictIdleProviders(999_999_999);
    expect(evicted).toBe(0);
    expect(getProviderCacheStats().size).toBe(1);
  });

  test("closes SSH tunnel for evicted providers", async () => {
    await getOrCreateProvider(standIn({ id: "tunnel-evict" }));
    await evictIdleProviders(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("tunnel-evict");
  });

  test("a tunnel that fails to close does not stop the sweep from evicting", async () => {
    await getOrCreateProvider(standIn({ id: "tunnel-close-fails" }));
    await getOrCreateProvider(standIn({ id: "tunnel-after" }));
    mockCloseSSHTunnel.mockImplementationOnce(async () => {
      throw new AggregateError([new Error("channel closed")], "Failed to close 1 SSH tunnel(s)");
    });

    expect(await evictIdleProviders(0)).toBe(2);
    expect(getProviderCacheStats().size).toBe(0);
    expect(mockCloseSSHTunnel).toHaveBeenCalledWith("tunnel-after");
  });

  test("handles disconnect errors gracefully during eviction", async () => {
    const conn = standIn({ id: "err-evict" });
    const provider = await getOrCreateProvider(conn);
    // Make disconnect throw
    const origDisconnect = provider.disconnect.bind(provider);
    provider.disconnect = async () => {
      await origDisconnect();
      throw new Error("disconnect failed");
    };

    // Should not throw: errors are caught internally
    const evicted = await evictIdleProviders(0);
    expect(evicted).toBe(1);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("an idle entry whose provider reports a run in flight is kept, then evicted once it reports none", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      const provider = await getOrCreateProvider(standIn({ id: "busy-a" }));
      let busy = true;
      const disconnect = spyOn(provider, "disconnect");
      Object.assign(provider, { hasRunsInFlight: () => busy });

      expect(await evictIdleProviders(0)).toBe(0);
      expect(getProviderCacheStats().size).toBe(1);
      expect(disconnect).not.toHaveBeenCalled();
      expect(mockCloseSSHTunnel).not.toHaveBeenCalledWith("busy-a");
      const kept = info.mock.calls
        .map((call) => call.join(" "))
        .filter((line) => line.includes("reports a run in flight"));
      expect(kept).toHaveLength(1);
      expect(kept[0]).toContain("busy-a");

      busy = false;
      expect(await evictIdleProviders(0)).toBe(1);
      expect(getProviderCacheStats().size).toBe(0);
      expect(mockCloseSSHTunnel).toHaveBeenCalledWith("busy-a");
    } finally {
      info.mockRestore();
    }
  });

  test("a fresh entry's hasRunsInFlight is never called", async () => {
    const provider = await getOrCreateProvider(standIn({ id: "fresh-busy" }));
    const asked = mock(() => true);
    Object.assign(provider, { hasRunsInFlight: asked });
    expect(await evictIdleProviders(999_999_999)).toBe(0);
    expect(asked).not.toHaveBeenCalled();
  });

  test("of two idle entries whose first one's hasRunsInFlight throws, both are evicted and one error names the first", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const first = await getOrCreateProvider(standIn({ id: "throws-a" }));
      await getOrCreateProvider(standIn({ id: "plain-b" }));
      Object.assign(first, {
        hasRunsInFlight: () => {
          throw new Error("registry exploded");
        },
      });
      expect(await evictIdleProviders(0)).toBe(2);
      expect(getProviderCacheStats().size).toBe(0);
      const lines = error.mock.calls
        .map((call) => call.join(" "))
        .filter((line) => line.includes("hasRunsInFlight() threw"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("throws-a");
      expect(lines[0]).toContain("registry exploded");
    } finally {
      error.mockRestore();
    }
  });
});

describe("idle sweep timer", () => {
  test("sweep interval callback invokes evictIdleProviders", async () => {
    const originalSetInterval = globalThis.setInterval;
    let sweepCallback: (() => void) | undefined;
    globalThis.setInterval = ((handler: () => void) => {
      sweepCallback = handler;
      // Return a real (far-future) timer so unref/clearInterval behave normally
      return originalSetInterval(() => {}, 2_147_000_000);
    }) as typeof globalThis.setInterval;

    try {
      // Cache is empty (beforeEach), so this starts a fresh sweep timer
      await getOrCreateProvider(standIn({ id: "sweep-cb" }));
      expect(sweepCallback).toBeDefined();

      // Fire the captured sweep callback; the default idle timeout evicts nothing
      sweepCallback?.();
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(getProviderCacheStats().size).toBe(1);
    } finally {
      globalThis.setInterval = originalSetInterval;
      await clearProviderCache();
    }
  });
});

describe("acquireExecutionProfileProvider", () => {
  test("a caller-supplied options object cannot put the shared provider into the read-only profile", async () => {
    // ProviderOptions is caller-supplied and flows through getOrCreateProvider;
    // the execution profile must be unreachable from it in either direction.
    const shared = await getOrCreateProvider(standIn(), { readOnly: true } as never);

    const { context } = buildOf(shared);
    expect(context?.readOnly).toBeUndefined();
    expect(context?.sendsStatements).toBeUndefined();
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("nor can an execution context: a readOnly in it is refused, so no read-only handle enters the writable cache", async () => {
    // The execution context is server-injected, and getOrCreateProvider takes the file-access
    // posture on it (non-admin DuckDB file access). A readOnly riding along used to reach the provider while the key
    // ignored it: the read-only provider was then served to every later editor request, or a
    // read-only caller was handed the writable one. Refused before the cache is touched.
    const conn = standIn();

    for (const readOnly of [true, false]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next call, and neither may reach the cache.
      const refusal: unknown = await getOrCreateProvider(conn, {}, { readOnly } as never).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toContain("takes no readOnly");
    }
    expect(getProviderCacheStats().size).toBe(0);
    expect(RecordedLegacyProvider.builds).toEqual([]);

    // The editor is still served a provider built with no readOnly.
    const shared = await getOrCreateProvider(conn);
    expect(buildOf(shared).context?.readOnly).toBeUndefined();
    expect(getProviderCacheStats().size).toBe(1);
  });

  test("the readOnly refusal names the entry point the caller used", async () => {
    const conn = standIn();

    const editor: unknown = await getOrCreateProvider(conn, {}, { readOnly: true } as never).catch((e: unknown) => e);
    expect(editor).toBeInstanceOf(DatabaseConfigError);
    expect((editor as Error).message).toStartWith("getOrCreateProvider takes no readOnly in its execution context:");

    const tree: unknown = await getOrCreateMetadataProvider(conn, {}, { readOnly: true } as never).catch(
      (e: unknown) => e,
    );
    expect(tree).toBeInstanceOf(DatabaseConfigError);
    expect((tree as Error).message).toStartWith(
      "getOrCreateMetadataProvider takes no readOnly in its execution context:",
    );
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("every profile opens a handle of an engine whose record refuses a denied one only under a trusted posture, as the editor does", async () => {
    // An engine whose record refuses a denied handle cannot confine what a statement reads, read-only included, so a
    // denied requester is refused at connect on the profiled path too, and an absent one reads as denied.
    const conn = standIn({ id: "postured-profiles" });
    await withCatalog(POSTURED, async () => {
      for (const profile of ["agent-read-only", "agent-operations", "agent-handover"] as const) {
        for (const requester of [{ allowExternalFileAccess: false }, {}]) {
          // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next call, and none may reach the cache.
          const refusal: unknown = await acquireExecutionProfileProvider(conn, profile, {}, requester).catch(
            (e: unknown) => e,
          );
          expect(refusal).toBeInstanceOf(DatabaseConfigError);
          expect((refusal as Error).message).toBe(DENIED);
        }
      }
      expect(getExecutionProfileCacheStats().size).toBe(0);
      expect(RecordedLegacyProvider.builds).toEqual([]);

      const agent = await acquireExecutionProfileProvider(
        conn,
        "agent-read-only",
        {},
        { allowExternalFileAccess: true },
      );
      expect(buildOf(agent).context?.allowExternalFileAccess).toBe(true);
      expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [conn.id] });
    });
  });

  test("a profiled handle a trusted requester opened is never served to a denied one", async () => {
    // The profiled cache splits by posture for an engine that reads it, as the writable cache does;
    // without that, the denied request below would be handed the trusted handle cached first.
    const conn = standIn({ id: "postured-profiled" });
    await withCatalog(POSTURED, async () => {
      await acquireExecutionProfileProvider(conn, "agent-read-only", {}, { allowExternalFileAccess: true });

      const refusal: unknown = await acquireExecutionProfileProvider(
        conn,
        "agent-read-only",
        {},
        { allowExternalFileAccess: false },
      ).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toBe(DENIED);
      expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [conn.id] });
    });
  });
});

test("a denied caller cannot borrow a cached administrator handle of an engine whose record reads the posture", async () => {
  const connection = standIn({ id: "postured-borrow" });
  await withCatalog(POSTURED, async () => {
    const trusted = await getOrCreateProvider(connection, {}, { allowExternalFileAccess: true });
    await expect(getOrCreateProvider(connection, {}, { allowExternalFileAccess: false })).rejects.toThrow(DENIED);
    expect(trusted.isConnected()).toBe(true);
    expect(await getOrCreateProvider(connection, {}, { allowExternalFileAccess: true })).toBe(trusted);
    expect(RecordedLegacyProvider.builds).toHaveLength(1);
  });
});

describe("every refusal raised while a provider is built answers outcome not-sent (FND-2 slice 6c)", () => {
  interface BuildRefusal {
    readonly catalog: ReturnType<typeof craftedCatalog>;
    readonly connection: () => DatabaseConnection;
    readonly execution?: () => ProviderExecutionContext;
    /** Words of the refusal, so each fixture is held to the check it names and to no earlier one. */
    readonly says: string;
  }
  /** The refusals a crafted record of the stand-in raises: its denied posture, and its admitted file. */
  const REFUSALS: Readonly<Record<string, BuildRefusal>> = {
    "a denied file-access posture": {
      catalog: POSTURED,
      connection: () => standIn(),
      execution: () => ({ allowExternalFileAccess: false }),
      says: DENIED,
    },
    "an admitted file holding a NUL byte": {
      catalog: FILED,
      connection: () => standIn({ database: "s6c\u0000.db" }),
      says: "Invalid database path: NUL bytes",
    },
  };

  test.each(Object.keys(REFUSALS))("%s answers not-sent through createDatabaseProvider", async (name) => {
    const refusal = REFUSALS[name];
    const error: unknown = await withCatalog(refusal.catalog, () =>
      createDatabaseProvider(refusal.connection(), {}, refusal.execution?.() ?? {}).catch((e: unknown) => e),
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain(refusal.says);
    expect(errorOutcome(error)).toBe("not-sent");
    expect(databaseErrorBody(error)?.body.outcome).toBe("not-sent");
  });

  test.each(Object.keys(REFUSALS))("%s answers not-sent through readProviderDeclarations", async (name) => {
    const refusal = REFUSALS[name];
    const error: unknown = await withCatalog(refusal.catalog, () =>
      readProviderDeclarations(refusal.connection(), refusal.execution?.() ?? {}).catch((e: unknown) => e),
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain(refusal.says);
    expect(errorOutcome(error)).toBe("not-sent");
  });

  test("a refusal a getOrCreateProvider build raises answers not-sent, and nothing is cached", async () => {
    const error: unknown = await withCatalog(FILED, () =>
      getOrCreateProvider(standIn({ id: "legacy-s6c-nul", database: "s6c\u0000.db" })).catch((e: unknown) => e),
    );
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain("Invalid database path: NUL bytes");
    expect(errorOutcome(error)).toBe("not-sent");
    expect(getProviderCacheStats().size).toBe(0);
  });
});

/**
 * The provider factory's import, its execution profiles' contexts, and its refusal of a connection whose type names no
 * provider.
 *
 * The legacy factory's cache, open in flight, waits, deadlines, removals, execution-profile acquisitions, single-writer
 * borrow, one-shot tunnel, metadata session and field and egress checks ran on a legacy engine until LibreDB, the last
 * one, moved into its provider package (#3182): no legacy engine is left for them to build, and M18a deletes the
 * machinery (backlog PP398). Each describe that left names the package-path tests that hold its mechanism where they
 * exist, in the comment where it stood.
 *
 * WHY THIS FILE LIVES UNDER `tests/isolated/` AND NOT `tests/unit/db/` (#789).
 *
 * It can only pass while it is the FIRST thing in its bun process to evaluate
 * `@/lib/db/factory`. Two of its setup steps happen exactly once per process and cannot be
 * repeated: the `mock.module()` calls below, which stand in for `@/lib/ssh/tunnel` and the
 * connect budgets, and the
 * `await import("@/lib/db/factory")` under a temporary `NODE_ENV=production`, which shows by
 * diffing `process.listeners` that the import adds no SIGTERM or SIGINT listener even under
 * production.
 *
 * If any other file in the same process has already evaluated the factory, this file inherits
 * an already-built module. Its import then evaluates nothing at an observable moment, so the
 * `importing the factory` tests prove nothing; and `getOrCreateProvider` caches a provider
 * built on unmocked drivers, whose entry then throws inside the `clearProviderCache()` in
 * `beforeEach` and fails every remaining test in the file.
 *
 * MEASURED 2026-09-13, so the claim is not an inference from the design:
 *
 * - This file alone: 99 pass 0 fail.
 * - Plus a three-line probe under `tests/unit/` whose only content is
 *   `import { createDatabaseProvider } from "@/lib/db/factory"`: 44 pass 56 fail. Three of the
 *   56 are the shutdown tests and 53 are the cascade from the `beforeEach`.
 * - The same probe importing `@/lib/ssh/tunnel` instead, or `@/lib/db/compatibility`, or doing
 *   nothing at all: 100 pass 0 fail. So it is the factory specifier and nothing else.
 * - Both CLI orders give the same 56. bun does not run test files in the order they are
 *   listed, measured by tracing the console output, so which file wins is not something the
 *   other file can arrange.
 *
 * The old component runner named this hazard from the other side and fixed it by moving the
 * OTHER file out of the group. That stopped working when #789 added two `tests/unit` files that
 * construct every provider through the real factory: a fleet census cannot do its job without
 * importing it. So the requirement sits on the file that needs it, which is this paragraph, and
 * the runner is what enforces it: one bun process per test file, no directory and no
 * registration, and `bun test tests/unit` is clean again.
 */
import { describe, test, expect, mock, beforeEach, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "@/lib/db/types";
import { ExecutionProfileError, UnknownProviderError } from "@/lib/db/errors";
import { ABSENT_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id";
import type { SSHTunnelConfig } from "@/lib/types";
import { setEgressFlag } from "../helpers/egress-flag";

// ============================================================================
// Helper: build a minimal DatabaseConnection for a given type
// ============================================================================

function makeConnection(type: string, overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: `test-${type}`,
    name: `Test ${type}`,
    type,
    host: "localhost",
    port: 5432,
    database: "testdb",
    user: "test",
    password: "test",
    createdAt: new Date(),
    ...overrides,
  } as DatabaseConnection;
}

// ============================================================================
// The SSH tunnel, stood in for so a case reads that no refused connection dials it. We do NOT mock provider module
// paths, which would poison other test files.
// ============================================================================

/**
 * The tunnel this mock stands in for now HAS a far end, and a test can make it a different
 * one from the address the record names (D86).
 *
 * It used to answer a local endpoint and nothing else, so there was no far end to be wrong
 * about and a test asserting what the factory sealed could only have pinned the defect. The
 * default echoes the address it was asked to forward to, which is the honest case; the D86
 * test overrides one call with a forward that reaches somewhere else, which is what a pooled
 * tunnel opened for a previous record actually is.
 */
const forwardToTheAskedAddress = async (_id: string, _sshConfig: unknown, remoteHost: string, remotePort: number) => ({
  localHost: "127.0.0.1",
  localPort: 54321,
  remoteHost,
  remotePort,
  close: mock(async () => {}),
});
const mockCreateSSHTunnel = mock(forwardToTheAskedAddress);

const mockCloseSSHTunnel = mock(async () => {});

/**
 * The two reports a cached entry point makes on the tunnel it was handed: its provider opened, or it did not and the
 * tunnel is released. Whether a release closes the forward is the pool's decision (it closes only when no other caller
 * is connecting through it and no provider opened on it), and `tests/unit/lib/ssh/tunnel-package-session.test.ts` drives
 * that against the real pool. This release closes, which is the pool's answer for a forward only this call held; a test
 * that needs the pool to keep the forward overrides it.
 */
const releaseByClosing = async (tunnel: unknown) => (tunnel as { close: () => Promise<void> }).close();
const mockReleaseUnopenedTunnel = mock(releaseByClosing);
const mockTunnelProviderOpened = mock((_tunnel: unknown) => {});

mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: mockCreateSSHTunnel,
  closeSSHTunnel: mockCloseSSHTunnel,
  releaseUnopenedTunnel: mockReleaseUnopenedTunnel,
  tunnelProviderOpened: mockTunnelProviderOpened,
  getTunnelInfo: mock(() => undefined),
}));

// ============================================================================
// Import factory AFTER mocking the tunnel.
// NODE_ENV is temporarily overridden to production, and the process listeners
// diffed around the import, to show the import adds no SIGTERM or SIGINT
// listener in any NODE_ENV.
// ============================================================================

const sigtermListenersBefore = process.listeners("SIGTERM");
const sigintListenersBefore = process.listeners("SIGINT");

const nodeEnvBefore = process.env.NODE_ENV;
(process.env as Record<string, string>).NODE_ENV = "production";
const {
  createDatabaseProvider,
  getOrCreateProvider,
  clearProviderCache,
  getProviderCacheStats,
  acquireExecutionProfileProvider,
  executionContextFor,
  getExecutionProfileCacheStats,
  withOneShotTunnel,
} = await import("@/lib/db/factory");
if (nodeEnvBefore === undefined) {
  delete (process.env as Record<string, string>).NODE_ENV;
} else {
  (process.env as Record<string, string>).NODE_ENV = nodeEnvBefore;
}

const sigtermListenersAdded = process.listeners("SIGTERM").filter((l) => !sigtermListenersBefore.includes(l));
const sigintListenersAdded = process.listeners("SIGINT").filter((l) => !sigintListenersBefore.includes(l));

// Detach anything the import attached, so a real signal to this process never runs it; the test below fails on it.
for (const listener of sigtermListenersAdded) process.removeListener("SIGTERM", listener);
for (const listener of sigintListenersAdded) process.removeListener("SIGINT", listener);

// ============================================================================
// Tests
// ============================================================================

beforeEach(async () => {
  await clearProviderCache();
  // Resets, not clears: a test that overrides one dial or one release and fails before its call would otherwise
  // leave the override queued for whichever later test dials or releases a tunnel next (Bun's mockClear keeps a
  // queued mockImplementationOnce).
  mockCreateSSHTunnel.mockReset();
  mockCreateSSHTunnel.mockImplementation(forwardToTheAskedAddress);
  mockCloseSSHTunnel.mockClear();
  mockReleaseUnopenedTunnel.mockReset();
  mockReleaseUnopenedTunnel.mockImplementation(releaseByClosing);
  mockTunnelProviderOpened.mockClear();
});

// The legacy factory's createDatabaseProvider, the connect's deadline, per-user providers, one open in flight per cache
// key, a caller's own wait, an execution-profile acquisition's own wait, an open's deadline and an open a removal or a
// cache close overtakes ran on LibreDB's legacy provider, the last legacy engine, and left with its move into its
// provider package (#3182, PP398). A package engine's session holds each in
// tests/isolated/editor-cache-package-engines.test.ts ("the sessions of a provider package's engine": once per key, the
// open's own deadline, an open every caller stopped waiting for) and tests/isolated/factory-package-engines.test.ts.

// The legacy cache's editorCacheKey and findCachedEditorEntry, removeProvider (by connection, owner scope and key scope),
// the teardown of an owned provider, clearProviderCache and evictIdleProviders left with LibreDB's legacy provider
// (#3182, PP398); a package engine's session is removed, swept, closed and torn down in
// tests/isolated/editor-cache-package-engines.test.ts and tests/isolated/factory-package-engines.test.ts.

describe("importing the factory", () => {
  test("importing the factory adds no SIGTERM or SIGINT listener, even under NODE_ENV=production", () => {
    expect(sigtermListenersAdded).toEqual([]);
    expect(sigintListenersAdded).toEqual([]);
  });

  // The registration of the caches' close with the shutdown registry was read on two legacy cache entries, which no
  // engine builds since LibreDB's move (#3182, PP398); a package engine's session is closed by it in
  // tests/isolated/factory-package-engines.test.ts ("clearProviderCache closes package sessions and names a close that
  // never settles as not closed, by connection and package").
});

// ─── executionContextFor: what each profile opens its provider under (#1614) ──────

describe("executionContextFor", () => {
  test("all three profiles open read-only, and only the two that send statements say they do", () => {
    expect(executionContextFor("agent-read-only")).toEqual({
      readOnly: true,
      sendsStatements: true,
      allowExternalFileAccess: false,
    });
    expect(executionContextFor("agent-operations")).toEqual({
      readOnly: true,
      sendsStatements: false,
      allowExternalFileAccess: false,
    });
    expect(executionContextFor("agent-handover")).toEqual({
      readOnly: true,
      sendsStatements: true,
      allowExternalFileAccess: false,
    });
  });

  test("the file-access posture is the requester's, and an absent one reads as denied", () => {
    expect(executionContextFor("agent-read-only", { allowExternalFileAccess: true }).allowExternalFileAccess).toBe(
      true,
    );
    expect(executionContextFor("agent-operations", { allowExternalFileAccess: true }).allowExternalFileAccess).toBe(
      true,
    );
    expect(executionContextFor("agent-handover", { allowExternalFileAccess: false }).allowExternalFileAccess).toBe(
      false,
    );
    expect(executionContextFor("agent-read-only", {}).allowExternalFileAccess).toBe(false);
  });

  test("an unknown profile is refused rather than defaulted, an inherited property name included", () => {
    // A lookup that read `toString` or `constructor` off the table would answer a context with no `readOnly` in it,
    // which is the editor's writable reach under a profile's name.
    for (const profile of ["agent-read-write", "toString", "constructor", "__proto__"]) {
      let error: unknown = null;
      try {
        executionContextFor(profile as never);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as InstanceType<typeof ExecutionProfileError>).reasonCode).toBe("UNSUPPORTED_PROFILE");
    }
  });
});

// acquireExecutionProfileProvider (its agent read-only, operations and handover profiles, the agent credential forms and
// the profiled cache), the single-writer file reuse, withOneShotTunnel on a legacy record, core's SSH tunnel decision,
// the masking exemption a client is handed and assertReadOnlyHonoured read a legacy engine's provider and left with
// LibreDB's (#3182, PP398). A package engine's read-only sessions are held by
// tests/isolated/factory-package-read-only-session.test.ts, its open checks (read-only honoured, the tunnel offered,
// claims granted) by tests/isolated/editor-cache-package-engines.test.ts ("each open check refuses before the package's
// open is called and before any file is read"), and LibreDB's one writer per file by its package's single-writer tests.

describe("a connection whose type names no provider (FND-1)", () => {
  const bastion: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example.com",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: randomUUID(),
  };

  /** The lines `createDatabaseProvider` logs, one for every provider it builds. */
  const buildLines = (log: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }) =>
    log.mock.calls.filter(([line]) => String(line).startsWith("[DB] Creating"));

  const rejection = async (run: () => Promise<unknown>): Promise<unknown> => {
    try {
      await run();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  const tunnelled = (type: string | undefined) =>
    ({
      id: `fnd1-${String(type)}`,
      name: "Unknown",
      type,
      host: "db.internal",
      port: 5432,
      sshTunnel: bastion,
      createdAt: new Date(),
    }) as unknown as DatabaseConnection;

  test("createDatabaseProvider refuses an unknown type by name before it builds anything", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const error = await rejection(() => createDatabaseProvider(makeConnection("acmefoo")));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect((error as UnknownProviderError).reason).toBe("unknown");
      expect((error as UnknownProviderError).typeId).toBe("acmefoo");
      expect((error as Error).message).toBe(unknownTypeSentence("acmefoo"));
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  test("createDatabaseProvider refuses a connection with no type as absent, not with a TypeError", async () => {
    const connection = makeConnection("libredb");
    delete (connection as { type?: unknown }).type;
    const error = await rejection(() => createDatabaseProvider(connection));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect((error as UnknownProviderError).reason).toBe("absent");
    expect((error as Error).message).toBe(ABSENT_TYPE_SENTENCE);
  });

  test.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])(
    "createDatabaseProvider refuses the prototype key %p as unknown",
    async (type) => {
      const error = await rejection(() => createDatabaseProvider(makeConnection(type)));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect((error as UnknownProviderError).typeId).toBe(type);
    },
  );

  test("an unknown type with readOnly: true is refused for its type, not for the mode", async () => {
    const error = await rejection(() => createDatabaseProvider(makeConnection("acmefoo", { readOnly: true })));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect((error as Error).message).toBe(unknownTypeSentence("acmefoo"));
  });

  test("an unknown type is refused for its type while LIBREDB_ENABLED_PROVIDERS is set", async () => {
    const before = process.env.LIBREDB_ENABLED_PROVIDERS;
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb";
    try {
      const error = await rejection(() => createDatabaseProvider(makeConnection("acmefoo")));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect((error as Error).message).toBe(unknownTypeSentence("acmefoo"));
    } finally {
      if (before === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
      else process.env.LIBREDB_ENABLED_PROVIDERS = before;
    }
  });

  test("an unknown type is refused for its type while DB_HTTP_BLOCK_PRIVATE_HOSTS is invalid, by every entry point, before the tunnel", async () => {
    const before = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
    setEgressFlag("yes");
    const run = mock(async () => "ran");
    try {
      const built = await rejection(() => createDatabaseProvider(makeConnection("acmefoo")));
      expect(built).toBeInstanceOf(UnknownProviderError);
      expect((built as Error).message).toBe(unknownTypeSentence("acmefoo"));
      for (const refused of [
        await rejection(() => getOrCreateProvider(tunnelled("acmefoo"))),
        await rejection(() => acquireExecutionProfileProvider(tunnelled("acmefoo"), "agent-operations")),
        await rejection(() => withOneShotTunnel(tunnelled("acmefoo"), run)),
      ]) {
        expect(refused).toBeInstanceOf(UnknownProviderError);
        expect((refused as Error).message).toBe(unknownTypeSentence("acmefoo"));
      }
    } finally {
      setEgressFlag(before);
    }
    expect(run).not.toHaveBeenCalled();
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("a record with neither an id nor a type is refused for its type by both cached entry points", async () => {
    const connection = { name: "Neither", host: "db.internal", port: 5432 } as unknown as DatabaseConnection;
    const cached = await rejection(() => getOrCreateProvider(connection));
    expect(cached).toBeInstanceOf(UnknownProviderError);
    const profiled = await rejection(() => acquireExecutionProfileProvider(connection, "agent-operations"));
    expect(profiled).toBeInstanceOf(UnknownProviderError);
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("getOrCreateProvider refuses an unknown tunnelled type before the tunnel and the cache", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const error = await rejection(() => getOrCreateProvider(tunnelled("acmefoo")));
      expect(error).toBeInstanceOf(UnknownProviderError);
      expect(buildLines(log)).toEqual([]);
    } finally {
      log.mockRestore();
    }
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("acquireExecutionProfileProvider refuses an unknown tunnelled type before the tunnel and the cache", async () => {
    const error = await rejection(() => acquireExecutionProfileProvider(tunnelled("acmefoo"), "agent-operations"));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect(mockReleaseUnopenedTunnel).not.toHaveBeenCalled();
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("withOneShotTunnel refuses an unknown tunnelled type before it dials, and never runs its callback", async () => {
    const run = mock(async () => "ran");
    const error = await rejection(() => withOneShotTunnel(tunnelled("acmefoo"), run));
    expect(error).toBeInstanceOf(UnknownProviderError);
    expect(mockCreateSSHTunnel).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  // The control of a tunnelled record with a type id, opened and cached, left this file with PostgreSQL's move: no
  // legacy engine left takes a tunnel (backlog PP398).
});

// The legacy cached connection query timeout, the tunnelled provider's fingerprint of the far end (X23), the SSH
// tunnel's secret fields kept in core, the egress decision before any cache, tunnel or provider, the refusal of an
// execution context that is not plain data, the engine's own fields handed on every entry point, the not-sent outcome of
// every refusal raised while a provider is built, the refusal of a field its engine refuses on every connect path and
// the legacy metadata session read a legacy engine's provider build and left with LibreDB's move into its provider
// package (#3182, PP398). A package engine's open is held to the same checks by tests/isolated/editor-cache-package-engines.test.ts,
// its handed fields by tests/unit/lib/provider-host/open-context.test.ts, and its metadata session by
// tests/isolated/factory-package-read-only-session.test.ts.

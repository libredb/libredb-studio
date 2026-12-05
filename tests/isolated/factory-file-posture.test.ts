/**
 * The file-access posture in the provider cache's key and in the single-writer borrow (non-admin DuckDB file access):
 * an admin's full handle is never shared with, nor borrowed by, a non-admin, nor the reverse, and one record reopened
 * under the other posture closes its stale handle first, so the file keeps one writer.
 *
 * Studio's factory reads the posture of a legacy engine whose register row grants `readsFileAccessPosture` and whose
 * file it holds one handle on. No legacy engine's row grants the read since DuckDB moved into its provider package, so
 * LibreDB's row is planted to grant it (tests/helpers/planted-legacy-register.ts): LibreDB keeps one handle per file
 * and its file lock refuses a second, so every branch is reached on its real provider and a real file. What a denied
 * posture does inside an engine is the engine's, held by its package's tests
 * (packages/provider-duckdb/tests/integration/file-access.test.ts for DuckDB's). `@libredb/grant-register` is mocked
 * before anything that reads the grants is imported, so this file imports only `bun:test` and Node's modules statically.
 *
 * Paths are a scratch directory's, built with `path.join`, and LibreDB's lock refuses a second read-write handle on
 * Linux, macOS and Windows alike, so every case reaches the same step on all three.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { plantedRegisterReader } = await import("../helpers/planted-legacy-register");
const realRegister = { ...(await import("@libredb/grant-register")) };
mock.module("@libredb/grant-register", () => ({
  ...realRegister,
  readGrantRegister: plantedRegisterReader(realRegister, { libredb: { readsFileAccessPosture: true } }),
}));

const {
  acquireExecutionProfileProvider,
  clearProviderCache,
  findOpenSingleWriterProvider,
  getExecutionProfileCacheStats,
  getOrCreateProvider,
  getProviderCacheStats,
  isSingleWriterFileOpen,
  removeProvider,
} = await import("@/lib/db/factory");
const { legacyEngineGrants } = await import("@/lib/db/claim-grants");
const { withheldErrorMessage } = await import("@/lib/db/operations/provider-text");
const { LibreDBProvider } = await import("@/lib/db/providers/embedded/libredb");
const { logger } = await import("@/lib/logger");
const { createHostCore } = await import("@/lib/provider-host/core/host-core");
const { forgetHostCore, installHostCore } = await import("@/lib/provider-host/instance");
type DatabaseConnection = import("@/lib/types").DatabaseConnection;
type DatabaseProvider = import("@/lib/db/types").DatabaseProvider;

let dir = "";
let seq = 0;

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  dir = mkdtempSync(join(tmpdir(), "libredb-factory-file-posture-"));
});

afterEach(async () => {
  await clearProviderCache();
});

afterAll(async () => {
  // The cache is emptied before the directory goes: Windows refuses to remove a file a handle still holds.
  await clearProviderCache();
  forgetHostCore();
  rmSync(dir, { recursive: true, force: true });
});

/** A LibreDB connection on a file of its own under the scratch directory, unless `overrides` names another. */
function fileConnection(overrides: Partial<DatabaseConnection> = {}): DatabaseConnection {
  seq += 1;
  return {
    id: `file-posture-${seq}`,
    name: `File posture ${seq}`,
    type: "libredb",
    database: join(dir, `file-posture-${seq}.libredb`),
    createdAt: new Date(),
    ...overrides,
  } as DatabaseConnection;
}

/** The line a stale handle's failed disconnect logs when its text holds the record's credential. */
const withheldLine = (className: string) => `ProviderTextWithheldError: ${withheldErrorMessage(className)}`;

/** Closes `provider`'s real handle, so the file is released for the reopen, then rejects with `failure`. */
function closesThenFails(provider: DatabaseProvider, failure: Error): void {
  const realDisconnect = provider.disconnect.bind(provider);
  provider.disconnect = async () => {
    await realDisconnect();
    throw failure;
  };
}

test("the plant: LibreDB's row reads the posture and keeps one handle per file", () => {
  expect(legacyEngineGrants("libredb").readsFileAccessPosture).toBe(true);
  expect(legacyEngineGrants("libredb").singleWriterFile).toBe(true);
});

describe("the posture in the cache key", () => {
  test("a record reopened under the other posture closes the stale handle first, and stays one entry", async () => {
    // One file under two postures would be two read-write handles on one file (the operator-edits-roles case). The
    // second open must close the first, leaving one writer: the order of the stale close and the new open is recorded,
    // since a stale handle merely dropped from the cache, or closed after the reopen, is still a second writer while the
    // new one opens. The stale handle's disconnect rejects, so the warn-and-continue path runs; it still closes the real
    // handle first, so the file lock is released for the reopen.
    const conn = fileConnection();
    const admin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });
    const order: string[] = [];
    const realDisconnect = admin.disconnect.bind(admin);
    admin.disconnect = async () => {
      await realDisconnect();
      order.push("close");
      throw new Error("disconnect failed");
    };
    const realConnect = LibreDBProvider.prototype.connect;
    const connectSpy = spyOn(LibreDBProvider.prototype, "connect").mockImplementation(async function (
      this: InstanceType<typeof LibreDBProvider>,
    ) {
      order.push("open");
      return realConnect.call(this);
    });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});

    const nonAdmin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false }).finally(() => {
      connectSpy.mockRestore();
      warn.mockRestore();
    });

    expect(nonAdmin).not.toBe(admin);
    expect(admin.isConnected()).toBe(false);
    expect(nonAdmin.isConnected()).toBe(true);
    expect(order).toEqual(["close", "open"]);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: [conn.id] });
    // Each posture asked again is served the one open handle of the posture that holds the file now.
    expect(await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false })).toBe(nonAdmin);
  });

  test("a stale handle's failed disconnect is logged as its own text, and withheld when it holds the record's credential", async () => {
    // The record carries a password all the same, and the stale handle's line reads the scrub of the record that handle
    // was built from.
    const password = randomUUID();
    const conn = fileConnection({ password });
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      closesThenFails(
        await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true }),
        new Error("disconnect failed"),
      );
      closesThenFails(
        await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false }),
        new Error(`password authentication failed for "${password}"`),
      );
      await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

      expect(warn.mock.calls).toEqual([
        [
          "[DB] Error disconnecting a stale single-writer handle before reopening",
          { connectionId: conn.id, error: "Error: disconnect failed" },
        ],
        [
          "[DB] Error disconnecting a stale single-writer handle before reopening",
          { connectionId: conn.id, error: withheldLine("Error") },
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(password);
    } finally {
      warn.mockRestore();
      await removeProvider(conn.id);
    }
  });

  test("a reopen under a new key closes only the stale handle of its own record, not another record on the file", async () => {
    // The stale close is bounded to one connection id. A different record naming the same file is the separate D240
    // case, and opening it must not tear down the first record's handle: otherwise anyone naming the path would close
    // every handle on it. The borrow does not lend the admin's handle to the other posture, so the second record opens
    // its own, which the file lock refuses.
    const first = fileConnection();
    const second = fileConnection({ database: first.database });
    const held = await getOrCreateProvider(first, {}, { allowExternalFileAccess: true });

    const opened = await getOrCreateProvider(second, {}, { allowExternalFileAccess: false }).then(
      () => null,
      (error: unknown) => error,
    );

    expect(opened).toBeInstanceOf(Error);
    expect(held.isConnected()).toBe(true);
    expect(getProviderCacheStats().connections).toContain(first.id);
  });
});

describe("the posture in the single-writer borrow", () => {
  test("findOpenSingleWriterProvider does not hand an admin handle to a non-admin caller, nor the reverse", async () => {
    const conn = fileConnection();
    const admin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    // A non-admin borrow is refused the admin's full handle (it would open its own instead); the admin posture borrows
    // its own handle back.
    expect(findOpenSingleWriterProvider(conn, false)).toBeNull();
    expect(findOpenSingleWriterProvider(conn, true)).toBe(admin);
    // And a bare lookup (no posture) reads as deny, so it does not reach the admin handle either.
    expect(findOpenSingleWriterProvider(conn)).toBeNull();
    await removeProvider(conn.id);

    // The reverse: a non-admin handle open, an admin borrow does not reach it.
    const nonAdmin = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: false });
    expect(findOpenSingleWriterProvider(conn, true)).toBeNull();
    expect(findOpenSingleWriterProvider(conn, false)).toBe(nonAdmin);
  });

  test("an operations acquisition borrows the open handle of its requester's editor posture (B49)", async () => {
    // An admin running an Operate agent on a connection only admins use, while the editor holds the file under the
    // admin's posture. The agent profile itself carries no posture, so before the requester's was passed the borrow
    // read as deny, skipped the admin's handle, and the run opened a second handle beside it.
    const conn = fileConnection();
    const editor = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    const agent = await acquireExecutionProfileProvider(
      conn,
      "agent-operations",
      {},
      { allowExternalFileAccess: true },
    );

    expect(agent).toBe(editor);
    // Borrowed, never owned, exactly as the posture-free borrow is.
    expect(getExecutionProfileCacheStats()).toEqual({ size: 0, connections: [] });
  });

  test("an operations acquisition never borrows a handle wider than its requester's posture", async () => {
    // The fail-closed default: no requester posture reads as deny, so an admin's full handle is not lent to it, and the
    // acquisition opens its own handle beside the writer instead.
    const conn = fileConnection();
    const editor = await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    const acquired = await acquireExecutionProfileProvider(conn, "agent-operations").then(
      (provider) => provider,
      (error: unknown) => error,
    );

    expect(acquired).not.toBe(editor);
  });

  test("isSingleWriterFileOpen sees a held file whatever posture holds it, which the borrow cannot", async () => {
    // The question Test Connection asks when the borrow answers null: is the file open under the OTHER posture, where a
    // second read-write handle must not be opened beside it.
    const conn = fileConnection();
    const other = fileConnection({ database: conn.database });
    expect(isSingleWriterFileOpen(other)).toBe(false);

    await getOrCreateProvider(conn, {}, { allowExternalFileAccess: true });

    expect(findOpenSingleWriterProvider(other, false)).toBeNull();
    expect(isSingleWriterFileOpen(other)).toBe(true);
    await removeProvider(conn.id);
    // Closed, so nothing holds it any more.
    expect(isSingleWriterFileOpen(other)).toBe(false);
  });

  test("isSingleWriterFileOpen is false for a connection with no file, the anonymous in-memory spelling included", async () => {
    await getOrCreateProvider(fileConnection(), {}, { allowExternalFileAccess: true });

    expect(isSingleWriterFileOpen(fileConnection({ database: ":memory:" }))).toBe(false);
    expect(isSingleWriterFileOpen(fileConnection({ database: undefined }))).toBe(false);
  });
});

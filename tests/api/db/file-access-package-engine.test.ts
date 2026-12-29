/**
 * The non-admin file access posture, end to end through the real routes, the real seed loader and
 * `resolveServedConnection`, the provider factory's real editor cache and the real host core, on an engine that opens a
 * local file and reads the posture: what each route hands the engine's open is the posture the session and the resolved
 * connection decide, never the request body's.
 *
 * The engine is a provider package planted in a scratch providers directory and admitted through Studio's boot
 * admission (tests/helpers/package-session-fixture.ts), its register row granting a local file, the posture's read and
 * no refusal of a denied posture, so a denied open reaches the package. Its open records
 * `ctx.policy.allowExternalFileAccess` on the handle it answers, and its execute answers that value as a row, so a case
 * reads the posture its route opened with from the route's own answer. What the engine does with a denied posture (a
 * file read refused by the engine) is the engine's, and is held by its package's tests
 * (libredb-studio-plugins/providers/duckdb/tests/integration/file-access.test.ts for DuckDB's).
 *
 * This file was DuckDB's end-to-end reproduction of non-admin file access through its legacy provider. Its cases that
 * held DuckDB's single writer per file in Studio's legacy factory (two roles' requests on one handle, the stale handle
 * of a seed whose roles changed closed before the other posture's open, a Test Connection beside a writer leaving the
 * write-ahead log in place) moved with DuckDB into its package: the package shares one database per file in the process
 * (libredb-studio-plugins/providers/duckdb/tests/integration/single-writer.test.ts), and the changes are the parity ledger's
 * duckdb/singleWriterFile and duckdb/secondWriter rows. Here, a seed every role uses is one posture and one cache entry
 * for every role.
 *
 * Only `getSession` is mocked, to choose the role. Paths are the scratch directory's, built with `path.join`, and no
 * file is opened by the planted engine, so the same step is reached on Linux, macOS and Windows. Nothing awaits a
 * timer.
 */
// oxlint-disable no-await-in-loop -- each request runs after the one before, so the cache is read after each.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExecuteAnswer, type OpenContext, rowsSource } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { resetCache as resetSeedCache } from "@/lib/seed";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { type EditableEngine, opensLocalFile, withHostPaging } from "../../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

let role = "user";
// The spread form, not a hand-written stub: only getSession is replaced (backlog D85).
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role, username: role })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role, username: role },
  })),
}));

const { POST: queryPost } = await import("@/app/api/db/query/route");
const { POST: multiQueryPost } = await import("@/app/api/db/multi-query/route");
const { POST: testConnectionPost } = await import("@/app/api/db/test-connection/route");
const { POST: profilePost } = await import("@/app/api/db/profile/route");
const { clearProviderCache, getProviderCacheStats } = await import("@/lib/db/factory");

/** The planted engine's id: no engine Studio ships. */
const ENGINE = "acmefileposture";

/**
 * The planted package: an engine that opens a local file and reads the file access posture, stating host paging, so
 * the profile route writes its statements with Studio's forms.
 */
const FILE_PACKAGE: SessionPackage = {
  name: "acme-file-posture",
  engine: ENGINE,
  edit: (engine: EditableEngine) => {
    opensLocalFile(engine);
    // Left out, the posture claim reads true and the engine requests no denied file access refusal of its own (#3252).
    delete engine.policy.readsFileAccessPosture;
    withHostPaging()(engine);
  },
};

const providers = scratchDirectory("studio-file-access-package-");
const workDir = mkdtempSync(join(tmpdir(), "libredb-file-access-api-"));

/**
 * The operator's seed file: one seed of the planted engine every role can use, one offered to admin and user, and one
 * only admins can. Read through the real loader and `resolveServedConnection`, so the record each role resolves is the
 * one the product builds.
 */
const sharedSeedFile = join(workDir, "shared-seed.db");
const adminSeedFile = join(workDir, "admin-seed.db");
const pairSeedFile = join(workDir, "pair-seed.db");
const seedConfigFile = join(workDir, "seed-connections.json");
const previousSeedConfigPath = process.env.SEED_CONFIG_PATH;

/** The posture each open of the planted engine was handed, in order. */
let opens: boolean[] = [];

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(providers, [FILE_PACKAGE], {
    [ENGINE]: {
      opensLocalFile: true,
      readsFileAccessPosture: true,
      deniedFileAccessRefusal: null,
      grammarSha256: declaredGrammarSha256(FILE_PACKAGE),
    },
  });
  writeFileSync(
    seedConfigFile,
    JSON.stringify({
      version: "1",
      connections: [
        { id: "file-shared", name: "Shared file", type: ENGINE, database: sharedSeedFile, roles: ["*"] },
        { id: "file-pair", name: "Pair file", type: ENGINE, database: pairSeedFile, roles: ["admin", "user"] },
        { id: "file-admin", name: "Admin file", type: ENGINE, database: adminSeedFile, roles: ["admin"] },
      ],
    }),
  );
  process.env.SEED_CONFIG_PATH = seedConfigFile;
});

beforeEach(async () => {
  clearRateLimitState();
  resetSeedCache();
  await clearProviderCache();
  opens = [];
  setHooks(ENGINE, {
    open: (ctx: unknown) => {
      const reach = (ctx as OpenContext).policy.allowExternalFileAccess;
      opens.push(reach);
      return Promise.resolve({ handle: { reach } });
    },
    close: () => Promise.resolve(),
    health: () => Promise.resolve({ ok: true }),
    execute: (handle: unknown): Promise<ExecuteAnswer> =>
      Promise.resolve({
        results: [rowsSource([{ name: "reach" }], [[(handle as { reach: boolean }).reach]])],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      }),
  });
});

afterEach(async () => {
  await clearProviderCache();
});

afterAll(async () => {
  if (previousSeedConfigPath === undefined) delete process.env.SEED_CONFIG_PATH;
  else process.env.SEED_CONFIG_PATH = previousSeedConfigPath;
  resetSeedCache();
  forgetHostCore();
  removeScratch(providers);
  rmSync(workDir, { recursive: true, force: true });
});

/** An inline connection of the planted engine on a scratch file of the caller's own. */
function inlineBody(sql: string): Record<string, unknown> {
  return {
    connection: { id: "inline-file", name: "Inline file", type: ENGINE, database: join(workDir, "inline.db") },
    sql,
  };
}

/** POST /api/db/query with any body: a seed id, or an inline connection of the caller's own. */
async function queryWith(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await queryPost(createMockRequest("/api/db/query", { method: "POST", body }) as never);
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

async function postMultiQuery(sql: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await multiQueryPost(
    createMockRequest("/api/db/multi-query", { method: "POST", body: inlineBody(sql) }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

/** The posture a query answer reports: the one its session was opened with. */
function reachOf(body: Record<string, unknown>): unknown {
  return (body.rows as { reach: unknown }[])[0]?.reach;
}

// An administrator reaches every file where the server says so; the first case of the next describe reads its default.
beforeEach(() => {
  process.env.LIBREDB_ADMIN_FILE_ACCESS = "full";
});
afterEach(() => {
  delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
});

describe("POST /api/db/query opens a standard user's local file engine with file access denied (non-admin file access)", () => {
  test("a user's query is served by a session opened with file access denied", async () => {
    role = "user";
    const { status, body } = await queryWith(inlineBody("SELECT 1"));

    expect(status).toBe(200);
    expect(reachOf(body)).toBe(false);
    expect(opens).toEqual([false]);
  });

  test("the same request as an admin is served by a session opened with file access denied by default", async () => {
    delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
    role = "admin";
    const { status, body } = await queryWith(inlineBody("SELECT 1"));

    expect(status).toBe(200);
    expect(reachOf(body)).toBe(false);
    expect(opens).toEqual([false]);
  });

  test("the same request as an admin is served by a session opened with full file access", async () => {
    role = "admin";
    const { status, body } = await queryWith(inlineBody("SELECT 1"));

    expect(status).toBe(200);
    expect(reachOf(body)).toBe(true);
    expect(opens).toEqual([true]);
  });

  test("a user's body that claims the full reach still opens a session with external access off", async () => {
    // The posture is the session's and the resolved connection's, never the body's: every spelling of
    // the admin posture a body could carry, at its top level and inside the connection, is ignored.
    role = "user";
    const forged = { allowExternalFileAccess: true, execution: { allowExternalFileAccess: true }, role: "admin" };
    const body = {
      ...inlineBody("SELECT 1"),
      ...forged,
      connection: { ...(inlineBody("SELECT 1").connection as Record<string, unknown>), ...forged, roles: ["admin"] },
    };

    const answer = await queryWith(body);
    expect(answer.status).toBe(200);
    expect(reachOf(answer.body)).toBe(false);
    expect(opens).toEqual([false]);
  });
});

describe("POST /api/db/multi-query carries the same per-role split (non-admin file access)", () => {
  test("a user's multi-query is served by a session opened with file access denied", async () => {
    role = "user";
    const { status, body } = await postMultiQuery("SELECT 1");

    expect(status).toBe(200);
    expect(opens).toEqual([false]);
    expect(JSON.stringify(body)).toContain('"reach":false');
  });

  test("the same multi-query as an admin is served by a session opened with full file access", async () => {
    role = "admin";
    const { status, body } = await postMultiQuery("SELECT 1");

    expect(status).toBe(200);
    expect(opens).toEqual([true]);
    expect(JSON.stringify(body)).toContain('"reach":true');
  });
});

describe("one seed a non-admin role can use is one posture for every role (non-admin file access)", () => {
  const SHARED = { connectionId: "seed:file-shared" };
  const PAIR = { connectionId: "seed:file-pair" };

  test("an admin and a user share one cache entry, opened once with file access denied", async () => {
    for (const each of ["admin", "user", "admin", "user"]) {
      role = each;
      const { status, body } = await queryWith({ ...SHARED, sql: "SELECT 1" });
      expect(status).toBe(200);
      expect(reachOf(body)).toBe(false);
    }

    // One record, one entry: both roles were served by the same session.
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["seed:file-shared"] });
    expect(opens).toEqual([false]);
  });

  test.each([
    ["every role", SHARED],
    ["admin and user", PAIR],
  ] as const)(
    "on a seed offered to %s an admin's session is opened with file access denied too",
    async (_offered, seed) => {
      role = "admin";
      const { status, body } = await queryWith({ ...seed, sql: "SELECT 1" });

      expect(status).toBe(200);
      expect(reachOf(body)).toBe(false);
      expect(opens).toEqual([false]);
    },
  );

  test("a seed only admins can use keeps the admin's full file access", async () => {
    role = "admin";
    const { status, body } = await queryWith({ connectionId: "seed:file-admin", sql: "SELECT 1" });

    expect(status).toBe(200);
    expect(reachOf(body)).toBe(true);
    expect(opens).toEqual([true]);
  });

  test("an admin's own file-backed connection keeps its full file access", async () => {
    role = "admin";
    const { status, body } = await queryWith({
      connection: { id: "admin-file", name: "Admin file", type: ENGINE, database: join(workDir, "admin-own.db") },
      sql: "SELECT 1",
    });

    expect(status).toBe(200);
    expect(reachOf(body)).toBe(true);
    expect(opens).toEqual([true]);
  });
});

describe("POST /api/db/test-connection opens under the caller's posture (non-admin file access)", () => {
  test.each([
    ["user", false],
    ["admin", true],
  ] as const)("a %s's test of a file opens the engine with file access %p", async (caller, reach) => {
    role = caller;
    const response = await testConnectionPost(
      createMockRequest("/api/db/test-connection", {
        method: "POST",
        body: { connection: { id: "tested", name: "Tested", type: ENGINE, database: join(workDir, "tested.db") } },
      }) as never,
    );
    const answer = await parseResponseJSON<Record<string, unknown>>(response);

    expect(response.status).toBe(200);
    expect(answer.success).toBe(true);
    expect(opens).toEqual([reach]);
  });
});

describe("POST /api/db/profile opens a standard user's local file engine with file access denied (non-admin file access)", () => {
  // The route writes its own profiling statements, but the table address is the caller's, and an engine can read a
  // quoted path in it as a file: the posture the session opens with is what keeps that read closed.
  async function profile(): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await profilePost(
      createMockRequest("/api/db/profile", {
        method: "POST",
        body: {
          connection: inlineBody("").connection,
          tablePath: [join(workDir, "services.json")],
          columns: ["reach"],
        },
      }) as never,
    );
    return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
  }

  test.each([
    ["user", false],
    ["admin", true],
  ] as const)("a %s's profile opens the engine with file access %p", async (caller, reach) => {
    role = caller;
    const { status } = await profile();

    expect(status).toBe(200);
    expect(opens).toEqual([reach]);
  });
});

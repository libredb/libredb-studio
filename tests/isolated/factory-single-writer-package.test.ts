/**
 * One writer per file for a provider package's session (#3146, the duckdb/singleWriterFile row): on an engine whose
 * record grants a single-writer file and the file access posture's read, the factory's editor cache records the file a
 * package's editor session holds and the posture it was opened under, so Test Connection beside that session opens its
 * own session under the holder's posture, whatever the tester's, and a reopen of the same connection under another
 * key closes the stale session on the file before it opens. A package's session is never lent.
 *
 * The package is an in-memory record whose functions call the hooks a case sets and record each open's policy, planted
 * with the grants DuckDB's register row holds (`singleWriterFile`, `readsFileAccessPosture`, a denied posture confined
 * rather than refused, and the reason its connections serve one session). Studio's reserved paths are taken under a
 * scratch directory (tests/helpers/reserved-file-paths.ts), so no case reads the checkout's data directory; the file
 * named is never created, since the planted package opens nothing.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { OpenContext, ProviderImpl } from "@libredb/provider-sdk/calls";
import { testConnection } from "@/lib/api/test-connection";
import {
  clearProviderCache,
  getOrCreateEditorSession,
  getProviderCacheStats,
  singleWriterFileHolder,
} from "@/lib/db/factory";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  serverEngine,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import {
  admittedFor,
  admittedManifest,
  opensLocalFile,
  packageRow,
  withEngineRecord,
} from "../helpers/package-catalog";
import { type ReservedScratch, takeReservedScratch } from "../helpers/reserved-file-paths";

const ENGINE = "acmewriter";
const HEALTH = { databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] };
/** An admin's posture: file access allowed. */
const ADMIN = Object.freeze({ allowExternalFileAccess: true });
/** Every other role's posture: file access denied. */
const DENIED = Object.freeze({ allowExternalFileAccess: false });

/** Each package call in order, an open naming its policy's posture and read-only flag, a close its handle. */
const seen: string[] = [];
/** How many sessions the package opened in this case, which names each handle. */
let opens = 0;

/** A package whose open answers a fresh handle named in `seen`, and whose health and close succeed. */
function recordingImpl(): ProviderImpl<unknown> {
  return {
    open: (ctx: OpenContext) => {
      opens += 1;
      const handle = `h${opens}`;
      seen.push(
        `open ${handle} ${ctx.policy.allowExternalFileAccess ? "allowed" : "denied"}${ctx.policy.readOnly ? " read-only" : ""}`,
      );
      return Promise.resolve({ handle });
    },
    close: (handle: unknown) => {
      seen.push(`close ${String(handle)}`);
      return Promise.resolve();
    },
    health: () => {
      seen.push("health");
      return Promise.resolve(HEALTH);
    },
    console: { execute: () => Promise.reject(new Error("not called")) },
  } as unknown as ProviderImpl<unknown>;
}

let scratch: ReservedScratch;

beforeAll(() => {
  scratch = takeReservedScratch("libredb-factory-single-writer-package-");
  installHostCore(createHostCore(), "test");
  const planted = admittedFor("acme-writer", admittedManifest(ENGINE, opensLocalFile));
  installServerCatalog(
    withEngineRecord(
      composeServerCatalog(
        [{ ...planted, record: { ...planted.record, impl: recordingImpl() } }],
        [],
        STUDIO_GRANT_REGISTER.withPackageRows([packageRow(planted, ENGINE, { opensLocalFile: true })]),
      ),
      ENGINE,
      // DuckDB's grants of the rule: one writer per file, an editor handle opened under the posture, a denied posture
      // confined rather than refused, and every tree read on the editor's session.
      (engine) => ({
        ...engine,
        grants: Object.freeze({
          ...engine.grants,
          singleWriterFile: true,
          readsFileAccessPosture: true,
          deniedFileAccessRefusal: null,
          servesOneSession: "one handle per file",
        }),
      }),
    ),
  );
});

afterEach(async () => {
  await clearProviderCache();
  seen.length = 0;
  opens = 0;
});

afterAll(() => {
  forgetServerCatalog();
  scratch.restore();
});

function engineOf(): EngineRecord {
  const served = serverEngine(ENGINE);
  if (served.kind !== "served") throw new Error(`the catalog serves no ${ENGINE}`);
  return served.engine;
}

/** A connection of the planted engine on `file`, with `id` or a fresh one. */
function fileConnection(file: string, id = `conn-${randomUUID()}`): EngineConnection {
  return { id, name: "F", type: ENGINE, database: path.join(scratch.directory, file) } as unknown as EngineConnection;
}

describe("a provider package's session on a single-writer file", () => {
  test("Test Connection beside a package writer of the other posture opens under the writer's posture", async () => {
    const engine = engineOf();
    // Vacuity: the plant is a package engine granted the rule.
    expect([
      engine.source.package !== null,
      engine.grants.singleWriterFile,
      engine.grants.readsFileAccessPosture,
    ]).toEqual([true, true, true]);
    const connection = fileConnection("beside.db");
    await getOrCreateEditorSession(connection, engine, ADMIN);
    expect(singleWriterFileHolder(connection)).toEqual({ allowExternalFileAccess: true });

    const answer = await testConnection(connection, engine, DENIED, "test", { logged: false });

    expect(answer.message).toBe("Connection successful");
    // The whole list: the crossing opens, reads health and closes, and runs nothing else.
    expect(seen).toEqual(["open h1 allowed", "open h2 allowed", "health", "close h2"]);
  });

  test("Test Connection beside a denied package writer opens denied, whatever the tester's posture", async () => {
    const engine = engineOf();
    const connection = fileConnection("denied-beside.db");
    await getOrCreateEditorSession(connection, engine, DENIED);

    const answer = await testConnection(connection, engine, ADMIN, "test", { logged: false });

    expect(answer.message).toBe("Connection successful");
    expect(seen).toEqual(["open h1 denied", "open h2 denied", "health", "close h2"]);
  });

  test("the holder of a single-writer file is the posture of the editor session that holds it, and none once it closed", async () => {
    const engine = engineOf();
    const connection = fileConnection("holder.db");
    await getOrCreateEditorSession(connection, engine, DENIED);

    expect(singleWriterFileHolder(connection)).toEqual({ allowExternalFileAccess: false });
    expect(singleWriterFileHolder(fileConnection("another.db"))).toBeNull();
    expect(
      singleWriterFileHolder({
        id: `conn-${randomUUID()}`,
        name: "M",
        type: ENGINE,
        database: ":memory:",
      } as unknown as EngineConnection),
    ).toBeNull();

    await clearProviderCache();
    expect(singleWriterFileHolder(connection)).toBeNull();
  });

  test("a reopen under the other posture closes the stale package session first", async () => {
    const engine = engineOf();
    const connection = fileConnection("reopen.db");
    // Another connection on the same file is the separate case the stale close leaves alone.
    const other = fileConnection("reopen.db");
    await getOrCreateEditorSession(other, engine, ADMIN);
    await getOrCreateEditorSession(connection, engine, ADMIN);

    await getOrCreateEditorSession(connection, engine, DENIED);

    expect(seen).toEqual(["open h1 allowed", "open h2 allowed", "close h2", "open h3 denied"]);
    expect(getProviderCacheStats().size).toBe(2);
  });

  test("a package session is never lent", async () => {
    const engine = engineOf();
    const connection = fileConnection("lent.db");
    await getOrCreateEditorSession(connection, engine, ADMIN);

    // Nothing is lent to a caller of the same posture, so its test opens a session of its own, under the holder's
    // posture, and closes only that one.
    await testConnection(connection, engine, ADMIN, "test", { logged: false });
    expect(seen).toEqual(["open h1 allowed", "open h2 allowed", "health", "close h2"]);
    expect(singleWriterFileHolder(connection)).toEqual({ allowExternalFileAccess: true });
  });
});

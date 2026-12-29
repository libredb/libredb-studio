/**
 * The provider factory's entry points with a server catalog installed (src/lib/db/server-catalog.ts): an engine whose
 * provider package was refused at boot answers `PROVIDER_UNAVAILABLE` naming the refusal code at the one-shot tunnel
 * scope, `withOneShotTunnel`, before any cache, tunnel or build; the scope serves any record the catalog serves, a
 * package's included.
 *
 * Each connection of those cases carries no id and an SSH tunnel that is on, so a check that ran after the type check
 * would answer another refusal (the id's, the tunnel's), and the callback a tunnel scope runs records its call. The
 * SSH tunnel module is stood in for: a dial answers a local end on the loopback address and records the far end, so no
 * case opens a socket.
 *
 * An admitted package's session lives in the factory's editor cache: cached under its frame and its package's name,
 * swept, removed, closed and counted as every entry is. The package here is an in-memory record whose functions call
 * the hooks a case sets. The cut of a close that never settles is read under fake
 * timers, advanced past the close deadline before the case awaits the close; no case awaits a timer.
 *
 * Three planted engines open a local file: one whose register row grants it, one that declares it with no row, and one
 * that declares none with no row, whose claim reads its restrictive value. Three more name both host path fields: one
 * whose register row grants both, one with no row and one whose row grants one of the two. Their reserved paths are Studio's storage
 * location and providers directories taken under a scratch directory by its real path
 * (tests/helpers/reserved-file-paths.ts), so each refusal reaches the same step on every platform; the path through a
 * regular file is `ENOTDIR` on POSIX only and is not listed on Windows, where the filesystem reports it absent.
 */
// oxlint-disable no-await-in-loop -- each entry point runs after the one before, so the cache is read after each.
import { afterAll, beforeAll, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { CLEANUP_DEADLINE_MS, type OpenContext, type ProviderImpl } from "@libredb/provider-sdk/calls";
import * as dataDir from "@/lib/data-dir";
import { UNGRANTED_STATE_DIRECTORY_SENTENCE } from "@/lib/db/claim-grants";
import { DatabaseConfigError, ProviderUnavailableError } from "@/lib/db/errors";
import { DEFAULT_POOL_CONFIG } from "@/lib/db/types";
import {
  clearProviderCache,
  editorCacheKey,
  evictIdleProviders,
  findCachedEditorEntry,
  findCachedMetadataEntry,
  getExecutionProfileCacheStats,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getProviderCacheStats,
  IdleSweepTunnelError,
  logIdleSweepFailure,
  openEngineOnce,
  removeProvider,
  withOneShotTunnel,
} from "@/lib/db/factory";
import { SWEEP_INTERVAL_MS } from "@/lib/db/idle-sweep";
import { frameCacheKey } from "@/lib/db/provider-cache-key";
import {
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  serverEngine,
} from "@/lib/db/server-catalog";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { teardownContractSession } from "@/lib/provider-host/core/contract-session";
import { TEARDOWN_CLOSE_MS } from "@/lib/provider-host/core/teardown";
import { installHostCore } from "@/lib/provider-host/instance";
import { closeProviderCaches, resetShutdownHooks } from "@/lib/shutdown";
import type { DatabaseConnection } from "@/lib/types";
import { errorOutcome } from "@/lib/db/error-record";
import { RESERVED_STORAGE_PATH } from "@/lib/db/provider-files";
import {
  admittedFor,
  admittedManifest,
  opensLocalFile,
  packageRow,
  hostPathGrants,
  PLANTED_HOST_PATH_FIELDS,
  SASL_MECHANISM_GRANTS,
  withEngineRecord,
  withHostEndpoint,
  withHostPathFields,
  withSaslMechanismField,
  withStateDirectory,
} from "../helpers/package-catalog";
import {
  type ReservedScratch,
  reservedFileCases,
  reservedHostPathCases,
  takeReservedScratch,
} from "../helpers/reserved-file-paths";

/** The far end of each dial of the stood-in tunnel module, and each of its tunnels' closes, in order. */
const tunnelEvents: string[] = [];
const TUNNEL_LOCAL_PORT = 54_321;
/** The failure the stood-in close of a connection's tunnels raises, by connection id; none unless a case sets one. */
const tunnelCloseFailures = new Map<string, Error>();
/** The connection ids whose tunnels the factory asked the stood-in module to close, in order. */
const tunnelCloseAttempts: string[] = [];
const realTunnel = { ...(await import("@/lib/ssh/tunnel")) };
mock.module("@/lib/ssh/tunnel", () => ({
  ...realTunnel,
  // The stood-in dial pools nothing, so the pool's own record of an open has no tunnel to find.
  tunnelProviderOpened: () => undefined,
  closeSSHTunnel: async (id: string) => {
    tunnelCloseAttempts.push(id);
    const failure = tunnelCloseFailures.get(id);
    if (failure !== undefined) throw failure;
    await realTunnel.closeSSHTunnel(id);
  },
  createSSHTunnel: async (_id: string, _tunnel: unknown, host: string, port: number) => {
    tunnelEvents.push(`dial ${host}:${port}`);
    return {
      localHost: "127.0.0.1",
      localPort: TUNNEL_LOCAL_PORT,
      remoteHost: host,
      remotePort: port,
      close: async () => {
        tunnelEvents.push("tunnel close");
      },
    };
  },
}));

/** The hooks the cached package's functions call, set per case. */
let hooks: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
/** The names of the package calls a case saw, in order. */
const seen: string[] = [];

/** An implementation whose every function records its name and calls the case's hook. */
function hookImpl(): ProviderImpl<unknown> {
  const call =
    (name: string) =>
    (...args: unknown[]) => {
      seen.push(name);
      return (hooks[name] ?? (() => Promise.resolve(undefined)))(...args);
    };
  return {
    open: call("open"),
    close: call("close"),
    health: call("health"),
    console: { execute: call("execute") },
    monitoring: { panel: call("panel") },
  } as unknown as ProviderImpl<unknown>;
}

/** Hooks of a package that opens a fresh handle and closes it, or never closes it with `closes` false. */
function packageHooks(closes = true): typeof hooks {
  return {
    open: () => Promise.resolve({ handle: { session: randomUUID() } }),
    close: () => (closes ? Promise.resolve() : new Promise<void>(() => undefined)),
  };
}

let scratch: ReservedScratch;

beforeAll(() => {
  scratch = takeReservedScratch("libredb-factory-package-engines-");
  installHostCore(createHostCore(), "test");
  const cached = admittedFor("acme-cached", admittedManifest("acmecached"));
  // An engine that declares a SASL mechanism field of its own, framed in the provider cache key, as Kafka's is.
  const mechanism = admittedFor(
    "acme-mechanism",
    admittedManifest("acmemechanism", (engine) => withSaslMechanismField(engine)),
  );
  const one = admittedFor("acme-one", admittedManifest("acmeone"));
  const tunnelled = admittedFor("acme-tunnelled", admittedManifest("acmetunnelled"));
  const endpoint = admittedFor("acme-endpoint", admittedManifest("acmeendpoint", withHostEndpoint()));
  const filed = admittedFor("acme-filed", admittedManifest("acmefiled", opensLocalFile));
  const filedNoRow = admittedFor("acme-filednorow", admittedManifest("acmefilednorow", opensLocalFile));
  const serverNoRow = admittedFor("acme-servernorow", admittedManifest("acmeservernorow"));
  const hostGranted = admittedFor("acme-hostfiles", admittedManifest("acmehostgranted", withHostPathFields()));
  const hostNoRow = admittedFor("acme-hostfiles-norow", admittedManifest("acmehostnorow", withHostPathFields()));
  const hostPartial = admittedFor("acme-hostfiles-partial", admittedManifest("acmehostpartial", withHostPathFields()));
  // A package Studio's distribution ships and one of the operator's, each stating a state directory of its own.
  const stateShipped = admittedFor(
    "acme-stated",
    admittedManifest("acmestated", undefined, [], withStateDirectory("acme-state", "ACME_STATE_ROOT")),
    { bundled: true },
  );
  const stateOperator = admittedFor(
    "acme-stated-operator",
    admittedManifest("acmestatedop", undefined, [], withStateDirectory("acme-operator-state", "ACME_OPERATOR_ROOT")),
  );
  // The one-session package's record names a reason its connections serve one session, as a register row would.
  installServerCatalog(
    withEngineRecord(
      composeServerCatalog(
        [
          admittedFor("acme-factory", admittedManifest("acmefactory")),
          { ...cached, record: { ...cached.record, impl: hookImpl() } },
          { ...mechanism, record: { ...mechanism.record, impl: hookImpl() } },
          { ...one, record: { ...one.record, impl: hookImpl() } },
          { ...tunnelled, record: { ...tunnelled.record, impl: hookImpl() } },
          { ...endpoint, record: { ...endpoint.record, impl: hookImpl() } },
          { ...filed, record: { ...filed.record, impl: hookImpl() } },
          { ...filedNoRow, record: { ...filedNoRow.record, impl: hookImpl() } },
          { ...serverNoRow, record: { ...serverNoRow.record, impl: hookImpl() } },
          { ...hostGranted, record: { ...hostGranted.record, impl: hookImpl() } },
          { ...hostNoRow, record: { ...hostNoRow.record, impl: hookImpl() } },
          { ...hostPartial, record: { ...hostPartial.record, impl: hookImpl() } },
          { ...stateShipped, record: { ...stateShipped.record, impl: hookImpl() } },
          { ...stateOperator, record: { ...stateOperator.record, impl: hookImpl() } },
        ],
        [{ name: "acme-factory-gone", version: "1.0.0", engines: ["acmefactorygone"], code: "PROVIDER_LOAD_FAILED" }],
        // The tunnelled and endpoint packages' rows grant their engines the SSH tunnel their declarations offer, and the filed package's
        // grants its engine the local file its declaration opens; the host files package's row grants its engine both
        // host path fields its declaration names, and the partial one's names one of the two.
        STUDIO_GRANT_REGISTER.withPackageRows([
          packageRow(tunnelled, "acmetunnelled", { sshTunnel: null }),
          packageRow(endpoint, "acmeendpoint", { sshTunnel: null }),
          packageRow(mechanism, "acmemechanism", SASL_MECHANISM_GRANTS),
          packageRow(filed, "acmefiled", { opensLocalFile: true }),
          packageRow(hostGranted, "acmehostgranted", hostPathGrants()),
          packageRow(hostPartial, "acmehostpartial", {
            ...hostPathGrants(),
            hostPathFields: [PLANTED_HOST_PATH_FIELDS[0]],
          }),
        ]),
      ),
      "acmeone",
      (engine) => ({ ...engine, grants: Object.freeze({ ...engine.grants, servesOneSession: "one handle per file" }) }),
    ),
  );
});
afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  scratch.restore();
});

/** A connection of `type` with no id and a tunnel that is on. */
function connectionOf(type: string): DatabaseConnection {
  return {
    name: "c",
    type,
    host: "db.local",
    port: 7000,
    sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
  } as unknown as DatabaseConnection;
}

/**
 * What the one-shot tunnel scope, which serves any record the catalog serves, answers for `type`, and whether it ran
 * its callback.
 */
async function refusals(type: string): Promise<{ errors: unknown[]; ran: number }> {
  let ran = 0;
  const error = await withOneShotTunnel(connectionOf(type), async () => {
    ran += 1;
  }).catch((caught: unknown) => caught);
  return { errors: [error], ran };
}

describe("the factory and a provider package's engine", () => {
  test("an engine whose package was refused answers PROVIDER_UNAVAILABLE naming the refusal at the one-shot tunnel scope, before any cache, tunnel or build", async () => {
    const { errors, ran } = await refusals("acmefactorygone");
    expect(errors.length).toBe(1);
    for (const error of errors) {
      expect(error).toBeInstanceOf(ProviderUnavailableError);
      expect((error as ProviderUnavailableError).codes).toEqual(["PROVIDER_LOAD_FAILED"]);
    }
    expect(ran).toBe(0);
    expect(getProviderCacheStats().size).toBe(0);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("withOneShotTunnel hands a package engine's connection the tunnel's local end and far end, and a tunnelled connection built outside it is refused before any open", async () => {
    const contexts: OpenContext[] = [];
    hooks = {
      ...packageHooks(),
      open: (ctx: unknown) => {
        contexts.push(ctx as OpenContext);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
    };
    seen.length = 0;
    tunnelEvents.length = 0;
    const engine = engineOf("acmetunnelled");
    const connection = {
      id: `tunnelled-${randomUUID()}`,
      name: "T",
      type: "acmetunnelled",
      host: "db.local",
      port: 7001,
      sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
    } as unknown as DatabaseConnection;
    const within = () => ({ deadline: Date.now() + 60_000, signal: new AbortController().signal });

    // Outside the scope the tunnel was never opened: the open check refuses it, not-sent, before any open or dial.
    const refused = await openEngineOnce(connection, engine, {}, within(), 60_000).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as DatabaseConfigError).outcome).toBe("not-sent");
    expect(seen).toEqual([]);
    expect(tunnelEvents).toEqual([]);

    // Inside it, one tunnel is dialled to the far end, the open is handed its local end and the far end, and the
    // session closes before the scope closes the tunnel.
    await withOneShotTunnel(connection, async (effective) => {
      const opened = await openEngineOnce(effective, engine, {}, within(), 60_000);
      const outcome = await teardownContractSession(opened.session, opened.env, opened.socketEgress, undefined);
      expect(outcome.close).toBe("done");
    });
    expect(tunnelEvents).toEqual(["dial db.local:7001", "tunnel close"]);
    const [ctx] = contexts;
    expect([ctx?.connection.host, ctx?.connection.port]).toEqual(["127.0.0.1", TUNNEL_LOCAL_PORT]);
    expect(ctx?.tunnelFarEnd).toEqual({ host: "db.local", port: 7001 });
    expect(seen).toEqual(["open", "close"]);
    // The cases below count the package calls they cause from none.
    seen.length = 0;
  });

  test("withEngineOneShotTunnel forwards to an endpoint URL's host and port and hands the package the URL at the tunnel's local end, its path kept", async () => {
    const contexts: OpenContext[] = [];
    hooks = {
      ...packageHooks(),
      open: (ctx: unknown) => {
        contexts.push(ctx as OpenContext);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
    };
    seen.length = 0;
    tunnelEvents.length = 0;
    const engine = engineOf("acmeendpoint");
    const connection = endpointConnection("acme.tcp://plc.example.net:4841/milo");
    const within = () => ({ deadline: Date.now() + 60_000, signal: new AbortController().signal });

    await withOneShotTunnel(connection, async (effective) => {
      const opened = await openEngineOnce(effective, engine, {}, within(), 60_000);
      const outcome = await teardownContractSession(opened.session, opened.env, opened.socketEgress, undefined);
      expect(outcome.close).toBe("done");
    });
    expect(tunnelEvents).toEqual(["dial plc.example.net:4841", "tunnel close"]);
    const [ctx] = contexts;
    expect([ctx?.connection.host, ctx?.connection.port]).toEqual([
      `acme.tcp://127.0.0.1:${TUNNEL_LOCAL_PORT}/milo`,
      TUNNEL_LOCAL_PORT,
    ]);
    expect(ctx?.tunnelFarEnd).toEqual({ host: "plc.example.net", port: 4841 });
    expect(seen).toEqual(["open", "close"]);

    // A URL the reader refuses, with the tunnel on, is refused before anything is dialled or opened.
    seen.length = 0;
    tunnelEvents.length = 0;
    let ran = 0;
    const refused = await withOneShotTunnel(endpointConnection("acme.tcp://127.1/milo"), async () => {
      ran += 1;
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as DatabaseConfigError).message).toBe(
      "Invalid host: expected a hostname, an IPv4 address or an IPv6 address",
    );
    expect([ran, tunnelEvents, seen]).toEqual([0, [], []]);
  });
});

/** An admin's execution context: full file access, no owner. */
const ADMIN = Object.freeze({ allowExternalFileAccess: true });

/** The served record of engine `id`. */
function engineOf(id: string): EngineRecord {
  const served = serverEngine(id);
  if (served.kind !== "served") throw new Error(`the catalog serves no ${id}`);
  return served.engine;
}

/** A connection of the endpoint package's engine whose host is `host` and whose tunnel is on, with a fresh id. */
function endpointConnection(host: string): DatabaseConnection {
  return {
    id: `endpoint-${randomUUID()}`,
    name: "E",
    type: "acmeendpoint",
    host,
    sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
  } as unknown as DatabaseConnection;
}

/** A connection of the cached package's engine, or of `type`, with a fresh id. */
function packageConnection(type = "acmecached"): EngineConnection {
  return { id: `conn-${randomUUID()}`, name: "P", type, host: "db.local" } as unknown as EngineConnection;
}

/** The warnings `warn` saw, as their lines and payloads. */
function warnings(warn: { mock: { calls: unknown[][] } }): unknown[][] {
  return warn.mock.calls.map((call) => call.slice(0, 2));
}

/** The line a package session's close cut at the close deadline is logged with. */
function cutLine(connectionId: string): string {
  return `[DB] A provider package's session of ${connectionId} did not close within ${TEARDOWN_CLOSE_MS} ms, so it is given up.`;
}

describe("the factory's editor cache and a provider package's engine", () => {
  test("a package engine's session is cached in the factory's editor cache under its frame and its package's identity", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    const connection = packageConnection();
    const engine = engineOf("acmecached");
    const entry = await getOrCreateEditorSession(connection, engine, ADMIN);

    expect(getProviderCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    const frame = await frameCacheKey(connection, {
      readsPosture: engine.grants.readsFileAccessPosture,
      declaredKeyFields: engine.connection.cacheKeyFields,
      fingerprintFields: engine.connection.fingerprintFields,
      allowExternalFileAccess: true,
      owner: undefined,
    });
    expect(entry.frame).toBe(frame);
    expect([entry.connectionId, entry.engine, entry.running]).toEqual([connection.id, engine, 0]);
    expect(entry.opened.session.calls.console.execute).toBeDefined();
    // The entry is found by its connection's id and its frame.
    expect(findCachedEditorEntry(connection.id, frame)).toBe(entry);
    // A second call reads the cache: no second open.
    expect(await getOrCreateEditorSession(connection, engine, ADMIN)).toBe(entry);
    expect(seen.filter((name) => name === "open")).toHaveLength(1);
    await clearProviderCache();
  });

  test("two connections that differ only in a declared cache-key field are never handed one provider", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    seen.length = 0;
    const engine = engineOf("acmemechanism");
    expect(engine.connection.cacheKeyFields).toEqual(["saslMechanism"]);
    // The mechanism decides which stored credential the server checks the password against, so it changes who a
    // connection authenticates as; only the cache key can tell these connections apart.
    const id = `conn-${randomUUID()}`;
    const password = randomUUID();
    const record = (saslMechanism: string | undefined) =>
      ({
        id,
        name: "M",
        type: "acmemechanism",
        host: "db.local",
        user: "reader",
        password,
        ...(saslMechanism === undefined ? {} : { saslMechanism }),
      }) as unknown as EngineConnection;

    const none = await getOrCreateEditorSession(record(undefined), engine, ADMIN);
    const sha256 = await getOrCreateEditorSession(record("SCRAM-SHA-256"), engine, ADMIN);
    const sha512 = await getOrCreateEditorSession(record("SCRAM-SHA-512"), engine, ADMIN);
    expect(new Set([none, sha256, sha512]).size).toBe(3);
    // The control that the cache is still a cache: the same record asked for twice is one session.
    expect(await getOrCreateEditorSession(record("SCRAM-SHA-512"), engine, ADMIN)).toBe(sha512);
    expect(await getOrCreateEditorSession(record(undefined), engine, ADMIN)).toBe(none);
    expect(seen.filter((name) => name === "open")).toHaveLength(3);
    await clearProviderCache();
  });

  // The cache key may not be a string the caller typed (GHSA-3wh2-8x78-jfw4): a connection id arrives in the request
  // body, so a caller naming another session's id, with credentials and a database of its own, must open a session of
  // its own; a package engine's editor session holds it here.
  test("a caller naming another session's connection id is never handed that session, and never evicts it", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    seen.length = 0;
    const engine = engineOf("acmecached");
    const id = `seed:${randomUUID()}`;
    const victimRecord = {
      id,
      name: "V",
      type: "acmecached",
      host: "db.local",
      user: "victim",
      password: randomUUID(),
      database: "victim",
    } as unknown as EngineConnection;
    const victim = await getOrCreateEditorSession(victimRecord, engine, ADMIN);
    const attackerRecord = {
      ...victimRecord,
      user: "attacker",
      password: randomUUID(),
      database: "attacker",
    } as unknown as EngineConnection;
    const attacker = await getOrCreateEditorSession(attackerRecord, engine, ADMIN);
    expect(attacker).not.toBe(victim);
    // The victim's session is still the one its own record answers: the attacker's open evicted nothing.
    expect(await getOrCreateEditorSession(victimRecord, engine, ADMIN)).toBe(victim);
    expect(seen.filter((name) => name === "open")).toHaveLength(2);
    expect(seen.filter((name) => name === "close")).toHaveLength(0);
    await clearProviderCache();
  });

  test("a package engine's cached session carries the engine user its open answered", async () => {
    await clearProviderCache();
    const engine = engineOf("acmecached");
    const engineUser = `user-${randomUUID()}`;
    hooks = {
      ...packageHooks(),
      open: () => Promise.resolve({ handle: { session: randomUUID() }, engineUser }),
    };
    const connection = packageConnection();
    const editor = await getOrCreateEditorSession(connection, engine, ADMIN);
    const metadata = await getOrCreateMetadataSession(connection, engine, ADMIN);
    expect(metadata).not.toBe(editor);
    expect(editor.opened.engineUser).toBe(engineUser);
    expect(metadata.opened.engineUser).toBe(engineUser);
    expect(editor.opened).toEqual({
      session: expect.anything(),
      env: expect.anything(),
      socketEgress: expect.anything(),
      engineUser,
      singleWriterFile: null,
    });

    hooks = packageHooks();
    const unnamed = await getOrCreateEditorSession(packageConnection(), engine, ADMIN);
    expect("engineUser" in unnamed.opened).toBe(false);
    expect("engineUser" in unnamed.opened).toBe(false);
    await clearProviderCache();
  });

  test("a package engine's record keys its editor session by the frame editorCacheKey answers", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    seen.length = 0;
    const connection = packageConnection();
    const engine = engineOf("acmecached");
    const owned = { allowExternalFileAccess: true, owner: "alice-subject", ownerPoolMax: 2 };
    for (const execution of [ADMIN, owned]) {
      const editor = await getOrCreateEditorSession(connection, engine, execution);
      const metadata = await getOrCreateMetadataSession(connection, engine, execution);
      const key = await editorCacheKey(connection, execution);
      expect([editor.frame, metadata.frame]).toEqual([key, key]);
    }
    // The other owner's key names other entries, so a removal by one record's key closes that record's two sessions.
    expect(await editorCacheKey(connection, owned)).not.toBe(await editorCacheKey(connection, ADMIN));
    await removeProvider(connection.id, { key: await editorCacheKey(connection, ADMIN) });
    expect(seen.filter((name) => name === "close")).toHaveLength(2);
    expect(getProviderCacheStats().size).toBe(1);

    // A package's connection without an id is refused by name before anything is framed, naming no legacy provider.
    const refusal = await editorCacheKey({ ...connection, id: "" }, ADMIN).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect([(refusal as DatabaseConfigError).message, (refusal as DatabaseConfigError).provider]).toEqual([
      "Connection ID is required",
      undefined,
    ]);
    await clearProviderCache();
  });

  // Its legacy half, a legacy entry found by its key, left with LibreDB's legacy provider (#3182; backlog PP398).
  test("findCachedEditorEntry answers the editor entry a record's frame names, and opens nothing", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    seen.length = 0;
    const connection = packageConnection();
    const engine = engineOf("acmecached");
    const owned = { allowExternalFileAccess: true, owner: "alice-subject", ownerPoolMax: 2 };
    const entry = await getOrCreateEditorSession(connection, engine, ADMIN);
    const ownedEntry = await getOrCreateEditorSession(connection, engine, owned);
    const other = packageConnection();
    await getOrCreateEditorSession(other, engine, ADMIN);
    const before = [entry.lastUsed, ownedEntry.lastUsed];
    const opens = seen.filter((name) => name === "open").length;

    // A package's entry by the frame `editorCacheKey` answers, each owner's its own.
    expect(findCachedEditorEntry(connection.id, await editorCacheKey(connection, ADMIN))).toBe(entry);
    expect(findCachedEditorEntry(connection.id, await editorCacheKey(connection, owned))).toBe(ownedEntry);
    // Another frame, or the frame under another connection's id, names no entry.
    expect(findCachedEditorEntry(connection.id, await editorCacheKey(other, ADMIN))).toBeNull();
    expect(findCachedEditorEntry(other.id, await editorCacheKey(connection, ADMIN))).toBeNull();
    expect(findCachedEditorEntry(connection.id, "another-frame")).toBeNull();

    // A lookup, not a use: no open, no entry added, and each entry's idle clock untouched.
    expect(seen.filter((name) => name === "open")).toHaveLength(opens);
    expect(getProviderCacheStats().size).toBe(3);
    expect([entry.lastUsed, ownedEntry.lastUsed]).toEqual(before);
    await clearProviderCache();
  });

  // The legacy record's half, a provider built and not connected, left with LibreDB's legacy provider (#3182; backlog
  // PP398).
  test("openEngineOnce answers a package's connected session, never cached", async () => {
    await clearProviderCache();
    const within = () => ({ deadline: Date.now() + 1_000, signal: new AbortController().signal });
    hooks = packageHooks();
    seen.length = 0;
    const { session } = await openEngineOnce(packageConnection(), engineOf("acmecached"), ADMIN, within(), 60_000);
    expect(typeof session.health).toBe("function");
    expect(seen).toEqual(["open"]);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("removeProvider by connection, by owner and by key closes a package engine's cached session with today's teardown deadlines", async () => {
    await clearProviderCache();
    const engine = engineOf("acmecached");
    const owned = (connection: EngineConnection, owner: string) =>
      getOrCreateEditorSession(connection, engine, { ...ADMIN, owner, ownerPoolMax: 2 });
    const scopes: [string, (connection: EngineConnection) => Promise<() => Promise<void>>][] = [
      [
        "connection",
        async (connection) => {
          await getOrCreateEditorSession(connection, engine, ADMIN);
          return () => removeProvider(connection.id);
        },
      ],
      [
        "owner",
        async (connection) => {
          await owned(connection, "bob");
          await owned(connection, "alice");
          return () => removeProvider(connection.id, { owner: "alice" });
        },
      ],
      [
        "key",
        async (connection) => {
          const entry = await getOrCreateEditorSession(connection, engine, ADMIN);
          return () => removeProvider(connection.id, { key: entry.frame });
        },
      ],
    ];
    for (const [scope, open] of scopes) {
      // Every close never settles, read when the close is called, so each removal is cut at the close deadline.
      hooks = packageHooks(false);
      const connection = packageConnection();
      const remove = await open(connection);
      seen.length = 0;
      const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
      jest.useFakeTimers();
      try {
        const removal = remove();
        expect(seen).toEqual(["close"]);
        jest.advanceTimersByTime(CLEANUP_DEADLINE_MS);
        await removal;
        expect(warnings(warn)).toEqual([[cutLine(connection.id), { connectionId: connection.id }]]);
      } finally {
        jest.useRealTimers();
        warn.mockRestore();
      }
      // The owner scope leaves the other owner's session; every other scope leaves nothing of the connection.
      expect(getProviderCacheStats().connections).toEqual(scope === "owner" ? [connection.id] : []);
      hooks = packageHooks();
      await clearProviderCache();
    }
  });

  test("clearProviderCache closes package sessions and names a close that never settles as not closed, by connection and package", async () => {
    await clearProviderCache();
    hooks = packageHooks(false);
    const cleared = packageConnection();
    await getOrCreateEditorSession(cleared, engineOf("acmecached"), ADMIN);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    jest.useFakeTimers();
    try {
      const clearing = clearProviderCache();
      jest.advanceTimersByTime(CLEANUP_DEADLINE_MS);
      await clearing;
      expect(warnings(warn)).toEqual([[cutLine(cleared.id), { connectionId: cleared.id }]]);
    } finally {
      jest.useRealTimers();
      warn.mockRestore();
    }
    expect(getProviderCacheStats().size).toBe(0);

    const named = packageConnection();
    await getOrCreateEditorSession(named, engineOf("acmecached"), ADMIN);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const quiet = spyOn(logger, "warn").mockImplementation(() => undefined);
    resetShutdownHooks();
    jest.useFakeTimers();
    try {
      const closing = closeProviderCaches();
      jest.advanceTimersByTime(CLEANUP_DEADLINE_MS);
      expect(await closing).toEqual({ cut: 0, failed: 1 });
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({ message: `Providers not closed: ${named.id} (acme-cached 1.0.0)` }),
        { route: "shutdown" },
      );
    } finally {
      jest.useRealTimers();
      resetShutdownHooks();
      error.mockRestore();
      quiet.mockRestore();
    }
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("a close of the caches waits an open still connecting at most the close deadline, logs it as still connecting, and names it not closed", async () => {
    await clearProviderCache();
    const connection = packageConnection();
    seen.length = 0;
    hooks = { ...packageHooks(), open: () => new Promise(() => undefined) };
    // Overtaken by the close, the open fails; this case reads the close, not the open's answer.
    void getOrCreateEditorSession(connection, engineOf("acmecached"), ADMIN).catch(() => undefined);
    // The package's open was called, so the open is in flight and connecting when the caches close.
    for (let turn = 0; turn < 50 && !seen.includes("open"); turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each turn waits for the one before it.
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(seen).toEqual(["open"]);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    resetShutdownHooks();
    jest.useFakeTimers();
    try {
      const closing = closeProviderCaches();
      jest.advanceTimersByTime(TEARDOWN_CLOSE_MS);
      expect(await closing).toEqual({ cut: 0, failed: 1 });
      expect(warnings(warn)).toEqual([
        [
          `[DB] The open of ${connection.id} was still connecting when the caches closed, after ${TEARDOWN_CLOSE_MS} ms; it closes itself if its connect answers.`,
          { connectionId: connection.id },
        ],
      ]);
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({ message: `Providers not closed: ${connection.id} (acme-cached 1.0.0)` }),
        { route: "shutdown" },
      );
    } finally {
      jest.useRealTimers();
      resetShutdownHooks();
      warn.mockRestore();
      error.mockRestore();
    }
    expect(getProviderCacheStats().size).toBe(0);
    hooks = packageHooks();
  });

  test("a close of the caches waits an open still closing the provider it opened at most the close deadline, logs it as still closing, and names it not closed", async () => {
    await clearProviderCache();
    // A first close of the caches runs while the open below answers: the session it tears down never closes.
    hooks = packageHooks(false);
    const held = packageConnection();
    await getOrCreateEditorSession(held, engineOf("acmecached"), ADMIN);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    resetShutdownHooks();
    jest.useFakeTimers();
    try {
      const first = clearProviderCache();
      // An open that starts while that close runs and whose package answers it: overtaken by the running close, it
      // closes the provider it opened, and that close never settles either.
      const answer = Promise.withResolvers<unknown>();
      hooks = { ...packageHooks(false), open: () => answer.promise };
      const connection = packageConnection();
      seen.length = 0;
      const opening = getOrCreateEditorSession(connection, engineOf("acmecached"), ADMIN).then(
        () => "admitted",
        () => "overtaken",
      );
      for (let turn = 0; turn < 50 && !seen.includes("open"); turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each turn waits for the one before it.
        await new Promise((resolve) => setImmediate(resolve));
      }
      answer.resolve({ handle: { session: randomUUID() } });
      for (let turn = 0; turn < 50 && !seen.includes("close"); turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each turn waits for the one before it.
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(seen).toEqual(["open", "close"]);
      // The shutdown's close of the caches overtakes the open while it is still closing what it opened.
      const closing = closeProviderCaches();
      jest.advanceTimersByTime(TEARDOWN_CLOSE_MS);
      expect(await closing).toEqual({ cut: 0, failed: 1 });
      await first;
      expect(await opening).toBe("overtaken");
      expect(warnings(warn)).toContainEqual([
        `[DB] The open of ${connection.id} was still closing the provider it opened when the caches closed, after ${TEARDOWN_CLOSE_MS} ms; its close is cut at its own deadline.`,
        { connectionId: connection.id },
      ]);
      expect(error).toHaveBeenCalledWith(
        "Provider cache close failed",
        expect.objectContaining({ message: `Providers not closed: ${connection.id} (acme-cached 1.0.0)` }),
        { route: "shutdown" },
      );
    } finally {
      jest.useRealTimers();
      resetShutdownHooks();
      warn.mockRestore();
      error.mockRestore();
    }
    expect(getProviderCacheStats().size).toBe(0);
    hooks = packageHooks();
  });

  test("getProviderCacheStats counts a package engine's session", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    const connection = packageConnection();
    await getOrCreateEditorSession(connection, engineOf("acmecached"), ADMIN);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    await clearProviderCache();
  });

  /** A connection of the tunnelled package's engine whose tunnel is on, with a fresh id. */
  function tunnelledConnection(): EngineConnection {
    return {
      id: `tunnelled-${randomUUID()}`,
      name: "T",
      type: "acmetunnelled",
      host: "db.local",
      port: 7001,
      sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
    } as unknown as EngineConnection;
  }

  test("the idle sweep raises an SSH tunnel that did not close, after it swept every idle entry", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    const engine = engineOf("acmetunnelled");
    const [failing, closing] = [tunnelledConnection(), tunnelledConnection()];
    await getOrCreateEditorSession(failing, engine, ADMIN);
    await getOrCreateEditorSession(closing, engine, ADMIN);
    const failure = new Error(randomUUID());
    tunnelCloseFailures.set(failing.id as string, failure);
    seen.length = 0;
    tunnelCloseAttempts.length = 0;
    const info = spyOn(logger, "info").mockImplementation(() => undefined);
    try {
      const raised = await evictIdleProviders(0).catch((error: unknown) => error);
      expect(raised).toBeInstanceOf(IdleSweepTunnelError);
      expect((raised as IdleSweepTunnelError).message).toBe(
        `The idle sweep evicted 2 session(s) and could not close the SSH tunnel of 1 connection(s): ${failing.id}`,
      );
      expect((raised as IdleSweepTunnelError).connectionIds).toEqual([failing.id as string]);
      expect((raised as IdleSweepTunnelError).errors).toEqual([failure]);
      // The failure stranded nothing: both sessions closed, and the second connection's tunnel was closed after it.
      expect(seen).toEqual(["close", "close"]);
      expect(tunnelCloseAttempts).toEqual([failing.id as string, closing.id as string]);
      expect(getProviderCacheStats().size).toBe(0);
      expect(await evictIdleProviders(0)).toBe(0);
    } finally {
      info.mockRestore();
      tunnelCloseFailures.clear();
    }
  });

  test("the sweep timer logs a sweep that raised by its connections, never by a text of what a close raised", async () => {
    await clearProviderCache();
    // A sweep over empty caches stops the timer, so the session below starts one under the fake clock.
    expect(await evictIdleProviders(0)).toBe(0);
    hooks = packageHooks();
    const connection = tunnelledConnection();
    // What the tunnel's close raised holds a text only this case knows, in its message and its name.
    const text = randomUUID();
    const failure = Object.assign(new Error(`close failed: ${text}`), { name: `Close${text}` });
    tunnelCloseFailures.set(connection.id as string, failure);
    const logged = Promise.withResolvers<void>();
    const lines: unknown[][] = [];
    const record = (...args: unknown[]) => {
      lines.push(args);
      if (String(args[0]).startsWith("[DB] The idle sweep")) logged.resolve();
    };
    const spies = (["error", "warn"] as const).map((level) => spyOn(logger, level).mockImplementation(record));
    const info = spyOn(logger, "info").mockImplementation(() => undefined);
    try {
      jest.useFakeTimers();
      try {
        const entry = await getOrCreateEditorSession(connection, engineOf("acmetunnelled"), ADMIN);
        entry.lastUsed = 0;
        jest.advanceTimersByTime(SWEEP_INTERVAL_MS);
      } finally {
        jest.useRealTimers();
      }
      await logged.promise;
      // One line, at the level of the factory's other teardown lines, naming the connection: no error object is
      // handed to the logger, so nothing of what the close raised is rendered.
      expect(lines).toEqual([
        [
          `[DB] The idle sweep evicted 1 session(s) and could not close the SSH tunnel of 1 connection(s): ${connection.id}`,
          { connectionIds: [connection.id] },
        ],
      ]);
      expect(Bun.inspect(lines)).not.toContain(text);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
      info.mockRestore();
      tunnelCloseFailures.clear();
    }
  });
});

describe("the sweep timer's log of a sweep that raised", () => {
  test("any value that is not the sweep's own error is logged by its kind and code, never by its text", () => {
    const text = randomUUID();
    const lines: unknown[][] = [];
    const spies = (["error", "warn"] as const).map((level) =>
      spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      }),
    );
    try {
      logIdleSweepFailure(new DatabaseConfigError(`refused: ${text}`));
      logIdleSweepFailure(Object.assign(new Error(text), { name: text }));
      logIdleSweepFailure(text);
      expect(lines).toEqual([
        ["[DB] The idle sweep raised", { kind: "config", code: "CONFIG_ERROR" }],
        ["[DB] The idle sweep raised", { kind: "internal", code: "INTERNAL_ERROR" }],
        ["[DB] The idle sweep raised", { kind: "internal", code: "INTERNAL_ERROR" }],
      ]);
      expect(Bun.inspect(lines)).not.toContain(text);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

/** The pools the package's opens were handed, in order, each open answering a fresh handle. */
function poolHooks(pools: unknown[]): typeof hooks {
  return {
    ...packageHooks(),
    open: (ctx: unknown) => {
      pools.push((ctx as { pool: unknown }).pool);
      return Promise.resolve({ handle: { session: randomUUID() } });
    },
  };
}

describe("the factory's metadata session of a provider package's engine", () => {
  test("a package engine's metadata session opens once per key through its package, beside its editor session", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    seen.length = 0;
    const connection = packageConnection();
    const engine = engineOf("acmecached");
    const [first, joined] = await Promise.all([
      getOrCreateMetadataSession(connection, engine, ADMIN),
      getOrCreateMetadataSession(connection, engine, ADMIN),
    ]);
    expect(joined).toBe(first);
    expect(seen).toEqual(["open"]);
    expect([first.connectionId, first.engine, first.running]).toEqual([connection.id, engine, 0]);
    expect(first.opened.session.calls.console.execute).toBeDefined();
    // The metadata cache is not the editor's: the editor cache counts none of it, and the editor opens its own.
    expect(getProviderCacheStats().size).toBe(0);
    const editor = await getOrCreateEditorSession(connection, engine, ADMIN);
    expect(editor).not.toBe(first);
    expect(editor.frame).toBe(first.frame);
    expect(seen).toEqual(["open", "open"]);
    expect(await getOrCreateMetadataSession(connection, engine, ADMIN)).toBe(first);
    expect(seen).toEqual(["open", "open"]);

    // A legacy record's metadata session, the provider getOrCreateMetadataProvider answers, left with LibreDB's legacy
    // provider (#3182; backlog PP398).
    await clearProviderCache();
  });

  test("the metadata lookup answers the session getOrCreateMetadataSession holds, opens none, leaves its idle clock alone, and so lets the sweep close it (#3534)", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    seen.length = 0;
    const connection = packageConnection();
    const engine = engineOf("acmecached");
    expect(await findCachedMetadataEntry(connection, engine, ADMIN)).toBe(null);
    expect(seen).toEqual([]);
    // Refused as getOrCreateMetadataSession refuses it.
    expect(await findCachedMetadataEntry({ ...connection, id: "" }, engine, ADMIN).catch(String)).toBe(
      "DatabaseConfigError: Connection ID is required",
    );

    const opened = await getOrCreateMetadataSession(connection, engine, ADMIN);
    opened.lastUsed = 1;
    expect(await findCachedMetadataEntry(connection, engine, ADMIN)).toBe(opened);
    expect(opened.lastUsed).toBe(1);
    // A connection with another statement timeout would open a session of its own, so it finds none.
    expect(await findCachedMetadataEntry({ ...connection, queryTimeout: 12_345 }, engine, ADMIN)).toBe(null);
    expect(seen).toEqual(["open"]);

    const info = spyOn(logger, "info").mockImplementation(() => undefined);
    try {
      expect(await evictIdleProviders(60_000)).toBe(1);
    } finally {
      info.mockRestore();
    }
    expect(seen).toEqual(["open", "close"]);
    expect(await findCachedMetadataEntry(connection, engine, ADMIN)).toBe(null);

    // A one-session package's metadata session is its editor session, found the same way.
    const single = packageConnection("acmeone");
    const editor = await getOrCreateEditorSession(single, engineOf("acmeone"), ADMIN);
    expect(await findCachedMetadataEntry(single, engineOf("acmeone"), ADMIN)).toBe(editor);
    await clearProviderCache();
  });

  test("a package engine's metadata session opens with a pool of at most two that opens none until asked, shared and owned, and a one-session package reads on its editor session", async () => {
    await clearProviderCache();
    const pools: unknown[] = [];
    hooks = poolHooks(pools);
    const engine = engineOf("acmecached");
    const owned = { ...ADMIN, owner: "alice", ownerPoolMax: 7 };
    await getOrCreateMetadataSession(packageConnection(), engine, ADMIN);
    await getOrCreateMetadataSession(packageConnection(), engine, owned);
    await getOrCreateEditorSession(packageConnection(), engine, owned);
    expect(pools).toEqual([
      { ...DEFAULT_POOL_CONFIG, min: 0, max: 2 },
      { ...DEFAULT_POOL_CONFIG, min: 0, max: 2 },
      { ...DEFAULT_POOL_CONFIG, min: 0, max: 7 },
    ]);

    seen.length = 0;
    const single = packageConnection("acmeone");
    const editor = await getOrCreateEditorSession(single, engineOf("acmeone"), ADMIN);
    expect(await getOrCreateMetadataSession(single, engineOf("acmeone"), ADMIN)).toBe(editor);
    expect(seen).toEqual(["open"]);
    await clearProviderCache();
  });

  test("a package engine's in-memory database reads its tree on the editor's session, and its file on a metadata session of its own", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    const engine = engineOf("acmefiled");
    // Vacuity: the plant is a package engine granted a local file whose record names no reason to serve one session.
    expect([engine.grants.opensLocalFile, engine.grants.servesOneSession]).toEqual([true, null]);

    seen.length = 0;
    const memory = { id: `conn-${randomUUID()}`, name: "M", type: "acmefiled", database: ":memory:" };
    const editor = await getOrCreateEditorSession(memory as unknown as EngineConnection, engine, ADMIN);
    expect(await getOrCreateMetadataSession(memory as unknown as EngineConnection, engine, ADMIN)).toBe(editor);
    expect(seen).toEqual(["open"]);

    seen.length = 0;
    const file = {
      id: `conn-${randomUUID()}`,
      name: "F",
      type: "acmefiled",
      database: path.join(scratch.directory, "tree.db"),
    };
    const fileEditor = await getOrCreateEditorSession(file as unknown as EngineConnection, engine, ADMIN);
    expect(await getOrCreateMetadataSession(file as unknown as EngineConnection, engine, ADMIN)).not.toBe(fileEditor);
    expect(seen).toEqual(["open", "open"]);
    await clearProviderCache();
  });

  test("a package engine's metadata session leaves with a removal, the idle sweep and the cache close, and is kept while a read runs", async () => {
    await clearProviderCache();
    hooks = packageHooks();
    const engine = engineOf("acmecached");
    const removals: [string, (connection: EngineConnection) => Promise<() => Promise<void>>][] = [
      [
        "connection",
        async (connection) => {
          await getOrCreateMetadataSession(connection, engine, ADMIN);
          return () => removeProvider(connection.id);
        },
      ],
      [
        "owner",
        async (connection) => {
          await getOrCreateMetadataSession(connection, engine, { ...ADMIN, owner: "bob", ownerPoolMax: 2 });
          await getOrCreateMetadataSession(connection, engine, { ...ADMIN, owner: "alice", ownerPoolMax: 2 });
          return () => removeProvider(connection.id, { owner: "alice" });
        },
      ],
      [
        "key",
        async (connection) => {
          const entry = await getOrCreateMetadataSession(connection, engine, ADMIN);
          return () => removeProvider(connection.id, { key: entry.frame });
        },
      ],
    ];
    for (const [, open] of removals) {
      const remove = await open(packageConnection());
      seen.length = 0;
      await remove();
      expect(seen).toEqual(["close"]);
    }
    await clearProviderCache();

    // The idle sweep keeps a metadata session a read runs on, and closes it once none runs.
    const swept = await getOrCreateMetadataSession(packageConnection(), engine, ADMIN);
    swept.running = 1;
    seen.length = 0;
    const info = spyOn(logger, "info").mockImplementation(() => undefined);
    try {
      expect(await evictIdleProviders(0)).toBe(0);
      expect(seen).toEqual([]);
      swept.running = 0;
      expect(await evictIdleProviders(0)).toBe(1);
      expect(seen).toEqual(["close"]);
    } finally {
      info.mockRestore();
    }

    // The cache close closes it.
    await getOrCreateMetadataSession(packageConnection(), engine, ADMIN);
    seen.length = 0;
    await clearProviderCache();
    expect(seen).toEqual(["close"]);
    expect(await getOrCreateMetadataSession(packageConnection(), engine, ADMIN)).toBeDefined();
    expect(seen).toEqual(["close", "open"]);
    await clearProviderCache();
  });

  // The open is held until the case releases it, and the hook resolves `reached` when the open reaches it, so the case
  // aborts the wait at a signal of the fixture's, never after a timer.
  test("a package engine's metadata session open releases a caller whose wait stopped, and the open admits itself for the next caller", async () => {
    // The metadata place's own session, and a one-session package's, which is the editor's.
    for (const type of ["acmecached", "acmeone"]) {
      await clearProviderCache();
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      hooks = {
        open: async () => {
          reached.resolve();
          await release.promise;
          return { handle: { session: randomUUID() } };
        },
        close: () => Promise.resolve(),
      };
      seen.length = 0;
      const connection = packageConnection(type);
      const engine = engineOf(type);
      const stop = new AbortController();
      const reason = new Error("the caller stopped waiting");
      const waiting = getOrCreateMetadataSession(connection, engine, ADMIN, { signal: stop.signal }).catch(
        (error: unknown) => error,
      );
      await reached.promise;
      stop.abort(reason);
      expect(await waiting).toBe(reason);
      release.resolve();
      const entry = await getOrCreateMetadataSession(connection, engine, ADMIN);
      expect(await getOrCreateMetadataSession(connection, engine, ADMIN)).toBe(entry);
      expect(seen).toEqual(["open"]);
    }
    await clearProviderCache();
  });
});

describe("the local file of a provider package's engine", () => {
  /** A connection of `type` with a fresh id and `fields`. */
  const fileConnection = (type: string, fields: Readonly<Record<string, unknown>>) =>
    ({ id: `conn-${randomUUID()}`, name: "F", type, ...fields }) as unknown as EngineConnection;
  const within = () => ({ deadline: Date.now() + 1_000, signal: new AbortController().signal });

  /** The session kinds of this file, each opening `connection` of `engine`. */
  const sessionKinds: readonly (readonly [
    string,
    (connection: EngineConnection, engine: EngineRecord) => Promise<unknown>,
  ])[] = [
    ["the editor's session", (connection, engine) => getOrCreateEditorSession(connection, engine, ADMIN)],
    ["the metadata session", (connection, engine) => getOrCreateMetadataSession(connection, engine, ADMIN)],
    ["Test Connection's one open", (connection, engine) => openEngineOnce(connection, engine, ADMIN, within(), 60_000)],
  ];

  /** Every way `open` of `engine` failed to refuse `fields` by `sentence`, not-sent and naming no provider, before the open. */
  async function mismatches(type: string, fields: Readonly<Record<string, unknown>>, sentence: string, label: string) {
    const found: string[] = [];
    for (const [kind, open] of sessionKinds) {
      hooks = packageHooks();
      seen.length = 0;
      const error = await open(fileConnection(type, fields), engineOf(type)).then(
        () => null,
        (failure: unknown) => failure,
      );
      const answer =
        error instanceof DatabaseConfigError
          ? `${error.message} | ${errorOutcome(error)} | ${String(error.provider)}`
          : String(error);
      const expected = `${sentence} | not-sent | undefined`;
      if (answer !== expected) found.push(`${type}, ${label}, ${kind}: ${answer}`);
      if (seen.length > 0) found.push(`${type}, ${label}, ${kind}: the package saw ${seen.join(", ")}`);
      if (getProviderCacheStats().size > 0) found.push(`${type}, ${label}, ${kind}: an entry was cached`);
    }
    return found;
  }

  test("a package engine granted a local file is refused a reserved path before its open, by each of core's sentences", async () => {
    await clearProviderCache();
    const found: string[] = [];
    for (const { label, fields, sentence } of reservedFileCases(scratch)) {
      found.push(...(await mismatches("acmefiled", fields, sentence, label)));
    }
    expect(found).toEqual([]);

    // A file core admits reaches the open as `admittedFile`, and `database` as the connection holds it.
    hooks = packageHooks();
    const contexts: OpenContext[] = [];
    const open = hooks.open as (...args: unknown[]) => Promise<unknown>;
    hooks.open = (...args) => {
      contexts.push(args[0] as OpenContext);
      return open(...args);
    };
    const file = path.join(scratch.directory, "acme.db");
    await getOrCreateEditorSession(fileConnection("acmefiled", { database: file }), engineOf("acmefiled"), ADMIN);
    expect(contexts.map((ctx) => [ctx.admittedFile, ctx.connection.database])).toEqual([[file, file]]);
    await clearProviderCache();
  });

  test("a package engine with no register row is admitted and refused as a granted one, whatever it declares", async () => {
    await clearProviderCache();
    const found: string[] = [];
    for (const type of ["acmefilednorow", "acmeservernorow"]) {
      found.push(
        ...(await mismatches(type, { database: scratch.storageFile }, RESERVED_STORAGE_PATH, "the storage file")),
      );
    }
    expect(found).toEqual([]);

    const contexts: OpenContext[] = [];
    const file = path.join(scratch.directory, "acme.db");
    for (const type of ["acmefilednorow", "acmeservernorow"]) {
      hooks = packageHooks();
      const open = hooks.open as (...args: unknown[]) => Promise<unknown>;
      hooks.open = (...args) => {
        contexts.push(args[0] as OpenContext);
        return open(...args);
      };
      await getOrCreateEditorSession(fileConnection(type, { database: file }), engineOf(type), ADMIN);
    }
    expect(contexts.map((ctx) => [ctx.engine, ctx.admittedFile])).toEqual([
      ["acmefilednorow", file],
      ["acmeservernorow", file],
    ]);
    await clearProviderCache();
  });

  test("a package engine's host path that names one of Studio's storage files is refused before its open, once per session kind", async () => {
    await clearProviderCache();
    const logged = (["debug", "info", "warn", "error"] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => undefined),
    );
    try {
      const found: string[] = [];
      for (const field of PLANTED_HOST_PATH_FIELDS) {
        for (const { label, fields, sentence } of reservedHostPathCases(scratch, field)) {
          found.push(...(await mismatches("acmehostgranted", fields, sentence, `${field}, ${label}`)));
        }
        // Without the grant, no row or a row naming one field of two, the open check's step 9 refuses the field.
        for (const type of ["acmehostnorow", "acmehostpartial"]) {
          found.push(
            ...(await mismatches(
              type,
              { [field]: path.join(scratch.directory, "client.pem") },
              `No grant of this LibreDB Studio admits a host file for this provider package's engine, so it does not hand on ${field}.`,
              `${field}, ungranted`,
            )),
          );
        }
      }
      expect(found).toEqual([]);
      // No log line holds a refused path: the unreadable one is named by its error code alone.
      const lines = logged.flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call)));
      expect(lines.filter((line) => line.includes(scratch.plainFile))).toEqual([]);
    } finally {
      for (const spy of logged) spy.mockRestore();
    }

    // A path core admits reaches the open as `admittedHostPaths`, absolute, and never as a connection value.
    hooks = packageHooks();
    const contexts: OpenContext[] = [];
    const open = hooks.open as (...args: unknown[]) => Promise<unknown>;
    hooks.open = (...args) => {
      contexts.push(args[0] as OpenContext);
      return open(...args);
    };
    const key = path.join(scratch.directory, "client-k.pem");
    const [certificatePath, keyPath] = PLANTED_HOST_PATH_FIELDS;
    await getOrCreateEditorSession(
      fileConnection("acmehostgranted", { [certificatePath]: "pki/c.pem", [keyPath]: key }),
      engineOf("acmehostgranted"),
      ADMIN,
    );
    expect(contexts.map((ctx) => [ctx.admittedHostPaths, Object.hasOwn(ctx.connection, keyPath)])).toEqual([
      [{ [certificatePath]: path.resolve("pki/c.pem"), [keyPath]: key }, false],
    ]);
    await clearProviderCache();
  });

  test("a package Studio does not ship that states a state directory is refused at every open, before its open is called", async () => {
    await clearProviderCache();
    const location = spyOn(dataDir, "storageLocation");
    try {
      const found = await mismatches("acmestatedop", {}, UNGRANTED_STATE_DIRECTORY_SENTENCE, "the operator's package");
      expect(found).toEqual([]);
      // Step 3 refuses before step 11 takes Studio's storage location.
      expect(location).not.toHaveBeenCalled();
    } finally {
      location.mockRestore();
    }

    // The package Studio ships is handed the root its manifest states, under Studio's data directory.
    hooks = packageHooks();
    const contexts: OpenContext[] = [];
    const open = hooks.open as (...args: unknown[]) => Promise<unknown>;
    hooks.open = (...args) => {
      contexts.push(args[0] as OpenContext);
      return open(...args);
    };
    await getOrCreateEditorSession(fileConnection("acmestated", {}), engineOf("acmestated"), ADMIN);
    expect(contexts.map((ctx) => ctx.stateDirectory)).toEqual([
      path.join(path.dirname(scratch.storageFile), "acme-state"),
    ]);
    await clearProviderCache();
  });
});

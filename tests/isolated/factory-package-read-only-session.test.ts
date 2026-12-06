/**
 * A provider package's read-only statement session in the provider factory's profiled cache (src/lib/db/factory.ts,
 * `getOrCreateReadOnlyStatementSession`; docs/providers/CONTRACT.md, clauses C-78 and C-109): opened through the
 * package's own `open` under the read-only statement policy, once per package and frame, beside the editor's session,
 * swept, removed and torn down with every other profiled entry, and refused by name before the package opens for every
 * engine the factory opens none for, in the gates' order. A provider package's read-only metadata session
 * (`getOrCreateReadOnlyMetadataSession`; clause C-66) in the same cache: opened under the read-only policy that sends
 * no statement, once per key, beside the editor's, the metadata and the read-only statement sessions on a connection of
 * either session capacity class, and refused by name for a legacy record. Both read-only sessions open as the seed's
 * agent credential where the connection states one, in the form the engine's grant takes, through an SSH tunnel too,
 * and core's open check reads that credential, not the connection's own; they refuse by name, before the package
 * opens, one the grant does not take, one beside a connection string and one with a half the declaration names no
 * field for; the editor's sessions open as the connection's own login.
 *
 * Fixture packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), each with a register row the case states; each function of a package
 * calls the hook the case sets. The SSH tunnel module is stood in for. Nothing awaits a timer: every wait settles on a
 * promise a hook resolves. Paths are the scratch directory's real paths, so the same step is reached on every
 * platform; no file mode, link or line ending is relied on. Every password is generated at run time.
 *
 * One package's engine opens a local file, granted by its row: Studio's storage location and both providers
 * directories are taken under a scratch directory by its real path, the providers directory being the one the packages
 * were admitted from (tests/helpers/reserved-file-paths.ts), so each reserved path reaches the same step on every
 * platform; the path through a regular file is `ENOTDIR` on POSIX only and is not listed on Windows, where the
 * filesystem reports it absent.
 */
// oxlint-disable no-await-in-loop -- each refusal is read after the one before, so its hooks read one open at a time.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import {
  type CachedSession,
  clearProviderCache,
  evictIdleProviders,
  getExecutionProfileCacheStats,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getOrCreateReadOnlyMetadataSession,
  getOrCreateReadOnlyStatementSession,
  getProviderCacheStats,
  removeProvider,
} from "@/lib/db/factory";
import { READ_ROOTS_REQUIRED_SENTENCE } from "@/lib/db/compatibility";
import { agentCredentialStandIn } from "@/lib/db/connection-field-rules";
import { IDLE_TIMEOUT_MS } from "@/lib/db/idle-sweep";
import { ConnectionError, DatabaseConfigError, StudioProfileRefusal } from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import { type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { QUERY_TIMEOUT_REFUSAL } from "@/lib/db/statement-timeout";
import { DEFAULT_QUERY_TIMEOUT } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { readOnlyStatementSession } from "@/lib/api/editor-provider";
import { runReadOnlyExecute } from "@/lib/api/read-only-execute";
import { PROVIDER_TEXT_WITHHELD, scrubProviderText } from "@/lib/db/operations/provider-text";
import { type EditableEngine, opensLocalFile, plantedAgentCredential } from "../helpers/package-catalog";
import { admitSessionPackages, setHooks } from "../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { type ReservedScratch, reservedFileCases, takeReservedScratch } from "../helpers/reserved-file-paths";

/** A package that honours readOnly, granted agent execution by a row that requires no read roots. */
const MAIN = "acmerosmain";
/** One that honours no request field, under the same row. */
const BARE = "acmerosbare";
/** One that honours readOnly and has no register row. */
const NO_ROW = "acmerosnorow";
/** One that honours readOnly under a row that does not grant agent execution. */
const UNREVIEWED = "acmerosunrev";
/** One that honours readOnly under a row that grants agent execution and an SSH tunnel and requires read roots. */
const ROOTS = "acmerosroots";
/** One that honours readOnly under a row that grants agent execution and names a one-session reason. */
const ONE = "acmerosone";
/** One that honours no request field and has no register row. */
const NEITHER = "acmerosneither";
/** One that honours readOnly under a row that neither grants agent execution nor waives read roots. */
const UNREVIEWED_ROOTS = "acmerosunroots";
/** One that honours readOnly and offers its monitoring panel, under the row MAIN's is. */
const PANEL = "acmerospanel";
/** One that honours readOnly and offers its monitoring panel, under the row ONE's is. */
const ONE_PANEL = "acmerosonepanel";

/** One that honours readOnly, granted agent execution and an agent credential of a user and a password together. */
const PAIR = "acmerospair";
/** One that honours readOnly, granted agent execution and an agent token alone. */
const TOKEN = "acmerostoken";
/** PAIR's grant on a declaration that names neither a user nor a password field. */
const NO_FIELD = "acmerosnofield";
/** PAIR's grant on a declaration that names a password field and no user field, and refuses none. */
const NO_USER_FIELD = "acmerosnouserfield";
/** PAIR's grant on a declaration that refuses a user name. */
const REFUSES_USER = "acmerosrefusesuser";
/** PAIR's grant with an SSH tunnel granted by its register row. */
const PAIR_TUNNEL = "acmerospairtunnel";
/** One that honours readOnly and opens a local file, granted agent execution and the file by its register row. */
const FILED = "acmerosfiled";

const REVIEWED = Object.freeze({ agentExecution: true, readRootsRequired: false });
const PAIR_FORM = plantedAgentCredential("pair");
const TOKEN_FORM = plantedAgentCredential("token");

/** PAIR's declaration edit, then its connection fields replaced by `fields`. */
const pairWithFields =
  (fields: readonly string[], refused: readonly Record<string, string>[] = []) =>
  (engine: EditableEngine) => {
    PAIR_FORM.edit(engine);
    engine.connection.fields = [...fields];
    engine.connection.refused = [...refused];
  };

/**
 * The far end of each dial of the stood-in tunnel module, in order. The module is stood in, its pool's bookkeeping
 * included, since these cases read only the connection a tunnelled open is handed; the real pool under a package's
 * session is tests/unit/lib/ssh/tunnel-package-session.test.ts's.
 */
const tunnelDials: string[] = [];
/** The local port every tunnel of the stood-in module answers. */
const TUNNEL_LOCAL_PORT = 54_321;
const realTunnel = { ...(await import("@/lib/ssh/tunnel")) };
mock.module("@/lib/ssh/tunnel", () => ({
  ...realTunnel,
  createSSHTunnel: async (_id: string, _tunnel: unknown, host: string, port: number) => {
    tunnelDials.push(`${host}:${port}`);
    return {
      localHost: "127.0.0.1",
      localPort: TUNNEL_LOCAL_PORT,
      remoteHost: host,
      remotePort: port,
      close: async () => undefined,
    };
  },
  tunnelProviderOpened: () => undefined,
  releaseUnopenedTunnel: () => undefined,
  closeSSHTunnel: async () => undefined,
}));

const providers = scratchDirectory("studio-factory-package-read-only-session-");
let engines: Map<string, EngineRecord>;
let reserved: ReservedScratch;

beforeAll(async () => {
  engines = await admitSessionPackages(
    providers,
    [
      { name: "acme-ros-main", engine: MAIN, honours: ["readOnly"] },
      { name: "acme-ros-bare", engine: BARE },
      { name: "acme-ros-norow", engine: NO_ROW, honours: ["readOnly"] },
      { name: "acme-ros-unrev", engine: UNREVIEWED, honours: ["readOnly"] },
      { name: "acme-ros-roots", engine: ROOTS, honours: ["readOnly"] },
      { name: "acme-ros-one", engine: ONE, honours: ["readOnly"] },
      { name: "acme-ros-neither", engine: NEITHER },
      { name: "acme-ros-unroots", engine: UNREVIEWED_ROOTS, honours: ["readOnly"] },
      { name: "acme-ros-panel", engine: PANEL, honours: ["readOnly"], offered: ["monitoring.panel"] },
      { name: "acme-ros-onepanel", engine: ONE_PANEL, honours: ["readOnly"], offered: ["monitoring.panel"] },
      { name: "acme-ros-pair", engine: PAIR, honours: ["readOnly"], edit: PAIR_FORM.edit },
      { name: "acme-ros-token", engine: TOKEN, honours: ["readOnly"], edit: TOKEN_FORM.edit },
      {
        name: "acme-ros-nofield",
        engine: NO_FIELD,
        honours: ["readOnly"],
        edit: pairWithFields(["host", "port", "database"]),
      },
      {
        name: "acme-ros-nouserfield",
        engine: NO_USER_FIELD,
        honours: ["readOnly"],
        edit: pairWithFields(["host", "port", "password", "database"]),
      },
      { name: "acme-ros-pairtunnel", engine: PAIR_TUNNEL, honours: ["readOnly"], edit: PAIR_FORM.edit },
      { name: "acme-ros-filed", engine: FILED, honours: ["readOnly"], edit: opensLocalFile },
      {
        name: "acme-ros-refusesuser",
        engine: REFUSES_USER,
        honours: ["readOnly"],
        edit: pairWithFields(
          ["host", "port", "password", "database"],
          [{ field: "user", refusal: "This engine signs in with a password alone, so it takes no user name." }],
        ),
      },
    ],
    {
      [MAIN]: REVIEWED,
      [BARE]: REVIEWED,
      [UNREVIEWED]: { agentExecution: false, readRootsRequired: false },
      [ROOTS]: { agentExecution: true, sshTunnel: null },
      [ONE]: { ...REVIEWED, servesOneSession: "The engine answers one session per connection." },
      [UNREVIEWED_ROOTS]: {},
      [PANEL]: REVIEWED,
      [ONE_PANEL]: { ...REVIEWED, servesOneSession: "The engine answers one session per connection." },
      [PAIR]: { ...REVIEWED, ...PAIR_FORM.row },
      [TOKEN]: { ...REVIEWED, ...TOKEN_FORM.row },
      [NO_FIELD]: { ...REVIEWED, ...PAIR_FORM.row },
      [NO_USER_FIELD]: { ...REVIEWED, ...PAIR_FORM.row },
      [REFUSES_USER]: { ...REVIEWED, ...PAIR_FORM.row },
      [PAIR_TUNNEL]: { ...REVIEWED, ...PAIR_FORM.row, sshTunnel: null },
      [FILED]: { ...REVIEWED, opensLocalFile: true },
    },
  );
  installHostCore(createHostCore(), "test");
  reserved = takeReservedScratch("studio-factory-package-read-only-reserved-", providers);
});
afterAll(async () => {
  await clearProviderCache();
  reserved.restore();
  removeScratch(providers);
});

/** The engine `id` as the catalog holds it. */
function engineOf(id: string): EngineRecord {
  return engines.get(id) as EngineRecord;
}

/** A connection of `id`'s engine with a generated secret and `fields`. */
function connectionOf(id: string, fields: Record<string, unknown> = {}): EngineConnection {
  return {
    id: `conn-${randomUUID()}`,
    name: "ROS",
    type: id,
    host: "db.local",
    password: randomUUID(),
    ...fields,
  } as unknown as EngineConnection;
}

/** An admin's execution context: full file access, no owner. */
const ADMIN = Object.freeze({ allowExternalFileAccess: true });

/** What the hooks of one case recorded. */
interface Recorder {
  readonly calls: { name: string; args: unknown[] }[];
  /** Resolves once the package's open was called. */
  readonly opened: Promise<void>;
  /** Resolves the open the case holds, when it holds one. */
  answer: (value: unknown) => void;
}

/**
 * Hooks for `id` that record every call: `open` answers a fresh handle, or, when `hold` is set, waits for the case on
 * its first call and answers every later one at once.
 */
function record(id: string, options: { hold?: boolean } = {}): Recorder {
  const opened = Promise.withResolvers<void>();
  const recorder: Recorder = { calls: [], opened: opened.promise, answer: () => undefined };
  let held = options.hold === true;
  const push =
    (name: string, answer: unknown) =>
    (...args: unknown[]) => {
      recorder.calls.push({ name, args });
      return Promise.resolve(answer);
    };
  setHooks(id, {
    open: (...args) => {
      recorder.calls.push({ name: "open", args });
      opened.resolve();
      if (!held) return Promise.resolve({ handle: { session: randomUUID() } });
      held = false;
      return new Promise((resolve) => {
        recorder.answer = resolve;
      });
    },
    close: push("close", undefined),
    health: push("health", { databaseSize: "1", cacheHitRatio: "1", slowQueries: [], activeSessions: [] }),
    execute: push("execute", { results: [], warnings: [], executionTimeMs: 0, pageApplied: false }),
  });
  return recorder;
}

/** The names of the calls `recorder` saw. */
const names = (recorder: Recorder) => recorder.calls.map(({ name }) => name);

/** The open contexts `recorder`'s opens were handed, in order. */
const openContexts = (recorder: Recorder) =>
  recorder.calls.filter(({ name }) => name === "open").map(({ args }) => args[0] as OpenContext);

/** The refusal of an agent credential on connection `id` of an engine whose grant takes none (clause M-58). */
const TAKES_NONE = (id: string) =>
  `Connection "${id}" configures an agent credential, and this engine takes none: it has no user for the agent to sign in as, so clear the agent user and password`;

/** The refusal of an agent credential on connection `id` whose `field` half the engine's declaration names no field for. */
const UNDECLARED = (id: string, field: string) =>
  `Connection "${id}" configures an agent credential, and this engine's provider package declares no ${field} field to receive the agent's ${field}, so no session opens as the agent: clear the agent credential`;

/** Resolves after `count` turns of the event loop, each a `setImmediate`, never a timer. */
const turns = (count: number): Promise<void> =>
  count === 0 ? Promise.resolve() : new Promise<void>((resolve) => setImmediate(resolve)).then(() => turns(count - 1));

/**
 * Every `crypto.subtle.digest` the code under test starts. A call computes its cache key with digests that settle off
 * the event loop, so a concurrent caller reaches the open in flight only after its digests settle; `settled` resolves
 * once every digest started so far has settled and a turn passed with none started, as tests/isolated/factory.test.ts
 * reads a legacy joiner.
 */
function trackDigests(): { settled(): Promise<void>; restore(): void } {
  const started: Promise<ArrayBuffer>[] = [];
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const spy = spyOn(crypto.subtle, "digest").mockImplementation((...args: Parameters<SubtleCrypto["digest"]>) => {
    const pending = digest(...args);
    started.push(pending);
    return pending;
  });
  return {
    async settled() {
      for (let seen = -1; seen !== started.length; ) {
        seen = started.length;
        await Promise.allSettled(started);
        await turns(1);
      }
    },
    restore: () => spy.mockRestore(),
  };
}

/** What `work` rejected with. */
async function rejection(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

describe("a provider package's read-only statement session", () => {
  test("a package's read-only statement session opens through its package under the read-only statement policy, once per package and frame, beside the editor's session", async () => {
    await clearProviderCache();
    const hooks = record(MAIN, { hold: true });
    const connection = connectionOf(MAIN);
    const first = getOrCreateReadOnlyStatementSession(connection, engineOf(MAIN), ADMIN);
    const second = getOrCreateReadOnlyStatementSession(connection, engineOf(MAIN), ADMIN);
    // Both reach the open table before the open answers: the key is computed asynchronously.
    await hooks.opened;
    hooks.answer({ handle: { session: randomUUID() } });
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(names(hooks)).toEqual(["open"]);
    const [ctx] = openContexts(hooks);
    expect(ctx?.policy).toMatchObject({ readOnly: true, sendsStatements: true, allowExternalFileAccess: true });
    expect(a.opened.form).toBe("session");
    if (a.opened.form !== "session") throw new Error("not a session");
    expect(a.opened.session.readOnlyStatements).toBe(true);
    expect(a.engine).toBe(engineOf(MAIN));
    // A later call reads the cache.
    expect(await getOrCreateReadOnlyStatementSession(connection, engineOf(MAIN), ADMIN)).toBe(a);
    expect(names(hooks)).toEqual(["open"]);
    // The profiled cache holds it; the editor cache does not.
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    expect(getProviderCacheStats().size).toBe(0);

    // The editor's and the metadata session of the same connection are other entries, each opened with the editor's
    // policy, which is no read-only statement session (clause C-78).
    const editor = await getOrCreateEditorSession(connection, engineOf(MAIN), ADMIN);
    const metadata = await getOrCreateMetadataSession(connection, engineOf(MAIN), ADMIN);
    expect(new Set([a, editor, metadata]).size).toBe(3);
    expect(names(hooks)).toEqual(["open", "open", "open"]);
    for (const opened of openContexts(hooks).slice(1)) {
      expect(opened.policy).toMatchObject({ readOnly: false, sendsStatements: false });
    }
    if (editor.opened.form !== "session") throw new Error("not a session");
    expect(editor.opened.session.readOnlyStatements).toBe(false);
    // Its frame is the editor's key, by which a removal's key scope names it.
    expect(a.frame).toBe(editor.frame);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    expect(getExecutionProfileCacheStats().size).toBe(1);
    await removeProvider(connection.id);
  });

  test("a package's read-only statement session leaves with every removal that names its connection, its owner or its record's key, with the idle sweep and with the caches' teardown", async () => {
    await clearProviderCache();
    const hooks = record(MAIN);
    const closes = () => names(hooks).filter((name) => name === "close").length;

    // By connection.
    const byConnection = connectionOf(MAIN);
    await getOrCreateReadOnlyStatementSession(byConnection, engineOf(MAIN), ADMIN);
    await removeProvider(byConnection.id);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(closes()).toBe(1);

    // By owner: only that owner's session leaves; by the record's key: the other one.
    const owned = connectionOf(MAIN);
    const ownerContext = (owner: string) => ({ ...ADMIN, owner, ownerPoolMax: 2 });
    const alice = await getOrCreateReadOnlyStatementSession(owned, engineOf(MAIN), ownerContext("alice"));
    const bob = await getOrCreateReadOnlyStatementSession(owned, engineOf(MAIN), ownerContext("bob"));
    expect(alice).not.toBe(bob);
    expect(openContexts(hooks).at(-1)?.pool).toMatchObject({ min: 0, max: 2 });
    await removeProvider(owned.id, { owner: "alice" });
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [owned.id] });
    expect(closes()).toBe(2);
    await removeProvider(owned.id, { key: bob.frame });
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(closes()).toBe(3);

    // The idle sweep keeps it while a call runs on it, and tears it down once none does.
    const idle = await getOrCreateReadOnlyStatementSession(connectionOf(MAIN), engineOf(MAIN), ADMIN);
    idle.lastUsed = Date.now() - IDLE_TIMEOUT_MS;
    idle.running = 1;
    expect(await evictIdleProviders()).toBe(0);
    idle.running = 0;
    expect(await evictIdleProviders()).toBe(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(closes()).toBe(4);

    // The caches' teardown.
    await getOrCreateReadOnlyStatementSession(connectionOf(MAIN), engineOf(MAIN), ADMIN);
    await clearProviderCache();
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(closes()).toBe(5);

    // An open a removal overtook is closed and not admitted.
    const held = record(MAIN, { hold: true });
    const overtaken = connectionOf(MAIN);
    const opening = getOrCreateReadOnlyStatementSession(overtaken, engineOf(MAIN), ADMIN);
    await held.opened;
    const removal = removeProvider(overtaken.id);
    const handle = { session: randomUUID() };
    held.answer({ handle });
    const error = await rejection(opening);
    await removal;
    expect(error).toBeInstanceOf(ConnectionError);
    expect(errorOutcome(error)).toBe("not-sent");
    expect(held.calls.filter(({ name, args }) => name === "close" && args[0] === handle)).toHaveLength(1);
    expect(getExecutionProfileCacheStats().size).toBe(0);

    // A caller whose wait ends is released with its reason, and the open admits itself for the next caller.
    const waited = record(MAIN, { hold: true });
    const released = connectionOf(MAIN);
    const caller = new AbortController();
    const waiting = getOrCreateReadOnlyStatementSession(released, engineOf(MAIN), ADMIN, { signal: caller.signal });
    await waited.opened;
    const reason = new Error(randomUUID());
    caller.abort(reason);
    expect(await rejection(waiting)).toBe(reason);
    waited.answer({ handle: { session: randomUUID() } });
    await getOrCreateReadOnlyStatementSession(released, engineOf(MAIN), ADMIN);
    expect(names(waited)).toEqual(["open"]);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [released.id] });
    await clearProviderCache();
  });

  test("readOnlyStatementSession answers the read-only execute's target and the tree target of one read-only statement session, its failures read through core's scrub of the connection", async () => {
    await clearProviderCache();
    const hooks = record(MAIN);
    const connection = connectionOf(MAIN);
    const { statements, tree } = await readOnlyStatementSession({ role: "admin" }, connection, engineOf(MAIN));
    if (statements.form !== "session") throw new Error("not a session target");
    expect(statements.engine).toBe(engineOf(MAIN));
    expect(tree.session).toBe(statements.session);
    expect(tree.wholeServer()).toBeNull();
    expect(statements.session.readOnlyStatements).toBe(true);
    // The scrub reads every field the package receives, the connection's own password among them.
    expect(scrubProviderText(statements.scrub, `denied ${connection.password}`)).toBe(PROVIDER_TEXT_WITHHELD);
    const result = await runReadOnlyExecute(statements, {
      type: MAIN,
      statement: "list",
      budget: { statementTimeoutMs: 60_000, maxResultRows: 10, maxResultBytes: 4096 },
      caller: new AbortController().signal,
      route: "test",
    });
    expect(result).toEqual({ rows: [], fields: [], rowCount: 0, executionTime: 0 });
    expect(names(hooks)).toEqual(["open", "execute"]);
    expect(openContexts(hooks)[0]?.policy).toMatchObject({ readOnly: true, sendsStatements: true });
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    await clearProviderCache();
  });

  test("a package engine the factory opens no read-only statement session for is refused by name before its package opens, in the gates' order", async () => {
    await clearProviderCache();
    /** The refusal of `id`'s connection with `fields`, checked to have opened and cached nothing. */
    const refusalOf = async (id: string, fields: Record<string, unknown> = {}) => {
      const hooks = record(id);
      const error = await rejection(getOrCreateReadOnlyStatementSession(connectionOf(id, fields), engineOf(id), ADMIN));
      expect([id, names(hooks)]).toEqual([id, []]);
      expect(getExecutionProfileCacheStats().size).toBe(0);
      return error as Error;
    };
    const profileRefusal = (error: Error) => {
      expect(error).toBeInstanceOf(StudioProfileRefusal);
      expect(errorOutcome(error)).toBe("not-sent");
      return [(error as StudioProfileRefusal).reasonCode, error.message];
    };
    const label = (id: string) => engineOf(id).displayName;

    // A legacy record's statements go through the execution-profile acquisition: a host defect here. No legacy engine is
    // left since LibreDB moved into its provider package (#3182), so the record is a package record crafted to offer a
    // legacy provider.
    const legacy = { ...engineOf(MAIN), offers: { ...engineOf(MAIN).offers, legacyProvider: true } } as EngineRecord;
    const defect = await rejection(
      getOrCreateReadOnlyStatementSession(
        { id: "conn-legacy", name: "L", type: MAIN, host: "h" } as EngineConnection,
        legacy,
        ADMIN,
      ),
    );
    expect(defect).not.toBeInstanceOf(StudioProfileRefusal);
    expect((defect as Error).message).toBe(
      "The factory opens a read-only statement session only through a provider package, and this caller handed it a legacy engine's record, whose statements go through the execution-profile acquisition: a host defect.",
    );

    const unoffered = `The provider package of ${label(BARE)} takes no read-only execute (it does not list readOnly among the request fields it honours), so Studio opens no read-only statement session on it.`;
    expect(profileRefusal(await refusalOf(BARE))).toEqual(["PROFILE_UNSUPPORTED_BY_PROVIDER", unoffered]);
    const unreviewed = (id: string) =>
      `Provider type "${id}" is not on the review record of engines that run agent and MCP statements, so no statement is sent on it, whatever its provider implements`;
    for (const id of [NO_ROW, UNREVIEWED]) {
      expect(profileRefusal(await refusalOf(id))).toEqual(["PROFILE_ENGINE_NOT_REVIEWED", unreviewed(id)]);
    }
    // A record whose grant requires read roots, on a connection that declares none.
    expect(profileRefusal(await refusalOf(ROOTS))).toEqual(["READ_ROOTS_REQUIRED", READ_ROOTS_REQUIRED_SENTENCE]);
    for (const credential of [{ agentUser: "agent" }, { agentPassword: randomUUID() }]) {
      const error = await refusalOf(MAIN, { id: "conn-agent", ...credential });
      // The row grants no agent credential form, so the credential is refused by the form's rule (clause M-58).
      expect(profileRefusal(error)).toEqual(["AGENT_CREDENTIAL_UNRESOLVABLE", TAKES_NONE("conn-agent")]);
      if ("agentPassword" in credential) expect(error.message).not.toContain(credential.agentPassword);
    }
    // Core's one ordered open check refuses what it refuses for every open: a read-only connection of an engine that
    // enforces no read-only mode.
    const openCheck = await refusalOf(MAIN, { readOnly: true });
    expect(openCheck).toBeInstanceOf(DatabaseConfigError);
    expect(errorOutcome(openCheck)).toBe("not-sent");
    expect(openCheck.message).toStartWith("readOnly: true is refused for");

    // The order: unoffered before unreviewed, unreviewed before the read roots, the agent credential before the read
    // roots.
    expect(profileRefusal(await refusalOf(NEITHER))[0]).toBe("PROFILE_UNSUPPORTED_BY_PROVIDER");
    expect(profileRefusal(await refusalOf(UNREVIEWED_ROOTS))[0]).toBe("PROFILE_ENGINE_NOT_REVIEWED");
    expect(profileRefusal(await refusalOf(ROOTS, { agentUser: "agent" }))[0]).toBe("AGENT_CREDENTIAL_UNRESOLVABLE");
  });

  test("a one-session package engine's read-only statement session opens through its package beside its editor's session, as a legacy engine's agent profile opens its own", async () => {
    await clearProviderCache();
    // Capacity class one names the session the editor's tree, monitoring and health reads run on (clause C-66); the
    // read-only statement session opens beside it, as the execution-profile acquisition opens a legacy one-session
    // engine's own provider beside the editor's (clause C-118).
    const hooks = record(ONE);
    const connection = connectionOf(ONE);
    const editor = await getOrCreateEditorSession(connection, engineOf(ONE), ADMIN);
    const statements = await getOrCreateReadOnlyStatementSession(connection, engineOf(ONE), ADMIN);
    expect(statements).not.toBe(editor);
    expect(names(hooks)).toEqual(["open", "open"]);
    expect(openContexts(hooks)[1]?.policy).toMatchObject({ readOnly: true, sendsStatements: true });
    if (statements.opened.form !== "session") throw new Error("not a session");
    expect(statements.opened.session.readOnlyStatements).toBe(true);
    // Once per key, in the profiled cache; the editor's entry stays cached beside it.
    expect(await getOrCreateReadOnlyStatementSession(connection, engineOf(ONE), ADMIN)).toBe(statements);
    expect(names(hooks)).toEqual(["open", "open"]);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    expect(await getOrCreateEditorSession(connection, engineOf(ONE), ADMIN)).toBe(editor);
    // The editor's tree, monitoring and health reads of a one-session connection still run on the editor's session
    // (clause C-66).
    expect(await getOrCreateMetadataSession(connection, engineOf(ONE), ADMIN)).toBe(editor);
    expect(names(hooks)).toEqual(["open", "open"]);
    await clearProviderCache();
  });

  test("a package engine whose row requires read roots opens its read-only statement session handed the seed's roots, and its read-only metadata session handed the same", async () => {
    await clearProviderCache();
    expect(engineOf(ROOTS).grants.readRootsRequired).toBe(true);
    const roots = [randomUUID(), randomUUID()];
    const connection = connectionOf(ROOTS, { agentReadRoots: roots });
    const hooks = record(ROOTS);
    const statements = await getOrCreateReadOnlyStatementSession(connection, engineOf(ROOTS), ADMIN);
    const metadata = await getOrCreateReadOnlyMetadataSession(connection, engineOf(ROOTS), ADMIN);
    expect(statements).not.toBe(metadata);
    if (statements.opened.form !== "session") throw new Error("not a session");
    expect(statements.opened.session.readOnlyStatements).toBe(true);
    expect(
      openContexts(hooks).map(({ policy, agentReadRoots }) => [
        policy.readOnly,
        policy.sendsStatements,
        agentReadRoots,
      ]),
    ).toEqual([
      [true, true, roots],
      [true, false, roots],
    ]);
    // The editor's session is handed none.
    await getOrCreateEditorSession(connection, engineOf(ROOTS), ADMIN);
    expect(Object.hasOwn(openContexts(hooks)[2] ?? {}, "agentReadRoots")).toBe(false);
    await clearProviderCache();
  });

  test("such a connection with no read roots is refused the statement session before any cache read, tunnel or open, and its metadata session opens handed none", async () => {
    await clearProviderCache();
    tunnelDials.length = 0;
    const connection = connectionOf(ROOTS, {
      port: 7001,
      sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
    });
    const hooks = record(ROOTS);
    const error = await rejection(getOrCreateReadOnlyStatementSession(connection, engineOf(ROOTS), ADMIN));
    expect(error).toBeInstanceOf(StudioProfileRefusal);
    expect([(error as StudioProfileRefusal).reasonCode, (error as Error).message]).toEqual([
      "READ_ROOTS_REQUIRED",
      READ_ROOTS_REQUIRED_SENTENCE,
    ]);
    expect(errorOutcome(error)).toBe("not-sent");
    expect(names(hooks)).toEqual([]);
    expect(tunnelDials).toEqual([]);
    expect(getExecutionProfileCacheStats().size).toBe(0);

    await getOrCreateReadOnlyMetadataSession(connection, engineOf(ROOTS), ADMIN);
    expect(tunnelDials).toEqual(["db.local:7001"]);
    const [context] = openContexts(hooks);
    expect(context?.policy).toMatchObject({ readOnly: true, sendsStatements: false });
    expect(Object.hasOwn(context ?? {}, "agentReadRoots")).toBe(false);
    await clearProviderCache();
  });

  test("a connection whose roots are not a well-formed list is refused both read-only sessions before the open", async () => {
    await clearProviderCache();
    tunnelDials.length = 0;
    const marker = randomUUID();
    const openers = [
      ["statement", getOrCreateReadOnlyStatementSession],
      ["metadata", getOrCreateReadOnlyMetadataSession],
    ] as const;
    for (const agentReadRoots of [null, marker, [], [marker, 1], [marker, " "]]) {
      for (const [session, open] of openers) {
        const hooks = record(ROOTS);
        const connection = connectionOf(ROOTS, {
          agentReadRoots,
          sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
        });
        const error = await rejection(open(connection, engineOf(ROOTS), ADMIN));
        expect([session, error instanceof DatabaseConfigError]).toEqual([session, true]);
        expect((error as Error).message).toStartWith("The connection's agentReadRoots is refused: ");
        expect((error as Error).message).not.toContain(marker);
        expect(errorOutcome(error)).toBe("not-sent");
        expect([session, names(hooks)]).toEqual([session, []]);
      }
    }
    expect(tunnelDials).toEqual([]);
    expect(getExecutionProfileCacheStats().size).toBe(0);
  });

  test("two connections that differ only in their roots open two sessions", async () => {
    await clearProviderCache();
    const hooks = record(ROOTS);
    const id = `conn-${randomUUID()}`;
    const password = randomUUID();
    const first = [randomUUID()];
    const second = [randomUUID()];
    const one = await getOrCreateReadOnlyStatementSession(
      connectionOf(ROOTS, { id, password, agentReadRoots: first }),
      engineOf(ROOTS),
      ADMIN,
    );
    const other = await getOrCreateReadOnlyStatementSession(
      connectionOf(ROOTS, { id, password, agentReadRoots: second }),
      engineOf(ROOTS),
      ADMIN,
    );
    expect(one).not.toBe(other);
    expect(openContexts(hooks).map(({ agentReadRoots }) => agentReadRoots)).toEqual([first, second]);
    // The same roots again read the cache.
    expect(
      await getOrCreateReadOnlyStatementSession(
        connectionOf(ROOTS, { id, password, agentReadRoots: [...first] }),
        engineOf(ROOTS),
        ADMIN,
      ),
    ).toBe(one);
    expect(names(hooks)).toEqual(["open", "open"]);
    await clearProviderCache();
  });

  test("a package's read-only statement session whose open withdrew readOnly from its honours is closed and refused by name, and never cached", async () => {
    await clearProviderCache();
    /** Hooks for MAIN whose open answers `honours` as the refinement of execute's request fields. */
    const refining = (honours: string[]) => {
      const calls: string[] = [];
      setHooks(MAIN, {
        open: () => {
          calls.push("open");
          return Promise.resolve({
            handle: { session: randomUUID() },
            refine: { calls: { console: { execute: { honours } } } },
          });
        },
        close: () => {
          calls.push("close");
          return Promise.resolve();
        },
        health: () => Promise.resolve({ databaseSize: "1", cacheHitRatio: "1", slowQueries: [], activeSessions: [] }),
        execute: () => Promise.resolve({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }),
      });
      return calls;
    };
    const connection = connectionOf(MAIN);
    const withdrawn = refining([]);
    for (const round of [1, 2]) {
      const error = await rejection(getOrCreateReadOnlyStatementSession(connection, engineOf(MAIN), ADMIN));
      expect(error).toBeInstanceOf(StudioProfileRefusal);
      expect((error as StudioProfileRefusal).reasonCode).toBe("PROFILE_UNSUPPORTED_BY_PROVIDER");
      expect(errorOutcome(error)).toBe("not-sent");
      expect((error as Error).message).toBe(
        `The provider package of ${engineOf(MAIN).displayName} withdrew readOnly from the request fields its session honours when it opened, so Studio opens no read-only statement session on it.`,
      );
      // Each call opens again, closes what it opened, and caches nothing.
      expect([round, withdrawn]).toEqual([round, Array.from({ length: round }, () => ["open", "close"]).flat()]);
      expect(getExecutionProfileCacheStats()).toEqual({ size: 0, connections: [] });
    }

    // A refinement that keeps readOnly is admitted and cached.
    const kept = refining(["readOnly"]);
    const entry = await getOrCreateReadOnlyStatementSession(connection, engineOf(MAIN), ADMIN);
    expect(kept).toEqual(["open"]);
    expect(entry.opened.form).toBe("session");
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    await clearProviderCache();
  });
});

describe("a provider package's read-only metadata session", () => {
  test("a package's read-only metadata session opens through its package under the read-only policy that sends no statement, once per key, beside the editor's, the metadata and the read-only statement sessions, and leaves with a removal and the caches' close", async () => {
    await clearProviderCache();
    const hooks = record(MAIN, { hold: true });
    const connection = connectionOf(MAIN);
    const first = getOrCreateReadOnlyMetadataSession(connection, engineOf(MAIN), ADMIN);
    const second = getOrCreateReadOnlyMetadataSession(connection, engineOf(MAIN), ADMIN);
    await hooks.opened;
    hooks.answer({ handle: { session: randomUUID() } });
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(names(hooks)).toEqual(["open"]);
    expect(openContexts(hooks)[0]?.policy).toMatchObject({
      readOnly: true,
      sendsStatements: false,
      allowExternalFileAccess: true,
    });
    if (a.opened.form !== "session") throw new Error("not a session");
    // It takes no read-only execute: it is no read-only statement session.
    expect(a.opened.session.readOnlyStatements).toBe(false);
    expect(await getOrCreateReadOnlyMetadataSession(connection, engineOf(MAIN), ADMIN)).toBe(a);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    expect(getProviderCacheStats().size).toBe(0);

    // The editor's, the metadata and the read-only statement sessions are three other entries, each under its own
    // policy.
    const editor = await getOrCreateEditorSession(connection, engineOf(MAIN), ADMIN);
    const metadata = await getOrCreateMetadataSession(connection, engineOf(MAIN), ADMIN);
    const statements = await getOrCreateReadOnlyStatementSession(connection, engineOf(MAIN), ADMIN);
    expect(new Set([a, editor, metadata, statements]).size).toBe(4);
    expect(names(hooks)).toEqual(["open", "open", "open", "open"]);
    expect(openContexts(hooks).map(({ policy }) => [policy.readOnly, policy.sendsStatements])).toEqual([
      [true, false],
      [false, false],
      [false, false],
      [true, true],
    ]);
    // Its frame is the editor's key, by which a removal's key scope names it.
    expect(a.frame).toBe(editor.frame);
    expect(getExecutionProfileCacheStats()).toEqual({ size: 2, connections: [connection.id, connection.id] });

    // A removal that names its connection closes it with the others.
    await removeProvider(connection.id);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(names(hooks).filter((name) => name === "close")).toHaveLength(4);

    // The caches' close.
    const closing = record(MAIN);
    await getOrCreateReadOnlyMetadataSession(connectionOf(MAIN), engineOf(MAIN), ADMIN);
    await clearProviderCache();
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(names(closing)).toEqual(["open", "close"]);
  });

  test("a refinement a package answers on its read-only metadata session withdraws the calls it names on that session only, and the editor's metadata session keeps them", async () => {
    await clearProviderCache();
    const opens: OpenContext[] = [];
    // The package withdraws its monitoring panel on the session opened for agent mode's reads alone.
    setHooks(PANEL, {
      open: (ctx) => {
        const context = ctx as OpenContext;
        opens.push(context);
        const agentRead = context.policy.readOnly && !context.policy.sendsStatements;
        return Promise.resolve({
          handle: { session: randomUUID() },
          ...(agentRead && { refine: { calls: { monitoring: { panel: "not-offered" } } } }),
        });
      },
      close: () => Promise.resolve(),
    });
    const connection = connectionOf(PANEL);
    const readOnly = await getOrCreateReadOnlyMetadataSession(connection, engineOf(PANEL), ADMIN);
    const metadata = await getOrCreateMetadataSession(connection, engineOf(PANEL), ADMIN);
    expect(opens.map(({ policy }) => [policy.readOnly, policy.sendsStatements])).toEqual([
      [true, false],
      [false, false],
    ]);
    if (readOnly.opened.form !== "session" || metadata.opened.form !== "session") throw new Error("not a session");
    expect(readOnly.opened.session.calls.monitoring.panel).toBe("not-offered");
    // The control: the declaration offers the panel, and the editor's metadata session, opened with no refinement,
    // keeps it.
    expect(servedPackage(engineOf(PANEL)).session.calls.monitoring.panel).toBe("offered");
    expect(metadata.opened.session.calls.monitoring.panel).toBe("offered");
    await clearProviderCache();
  });

  test("a refinement a one-session package answers on its read-only metadata session withdraws the calls it names on that session only, and its editor's session keeps them", async () => {
    await clearProviderCache();
    const opens: OpenContext[] = [];
    // The package withdraws its monitoring panel on the session opened for agent mode's and MCP's reads alone.
    setHooks(ONE_PANEL, {
      open: (ctx) => {
        const context = ctx as OpenContext;
        opens.push(context);
        const agentRead = context.policy.readOnly && !context.policy.sendsStatements;
        return Promise.resolve({
          handle: { session: randomUUID() },
          ...(agentRead && { refine: { calls: { monitoring: { panel: "not-offered" } } } }),
        });
      },
      close: () => Promise.resolve(),
    });
    const connection = connectionOf(ONE_PANEL);
    const readOnly = await getOrCreateReadOnlyMetadataSession(connection, engineOf(ONE_PANEL), ADMIN);
    // On class one the editor-side metadata session is the editor's session.
    const editor = await getOrCreateMetadataSession(connection, engineOf(ONE_PANEL), ADMIN);
    expect(editor).toBe(await getOrCreateEditorSession(connection, engineOf(ONE_PANEL), ADMIN));
    expect(opens.map(({ policy }) => [policy.readOnly, policy.sendsStatements])).toEqual([
      [true, false],
      [false, false],
    ]);
    if (readOnly.opened.form !== "session" || editor.opened.form !== "session") throw new Error("not a session");
    expect(readOnly.opened.session.calls.monitoring.panel).toBe("not-offered");
    expect(editor.opened.session.calls.monitoring.panel).toBe("offered");
    await clearProviderCache();
  });

  test("a one-session package's agent and MCP reads that send no statement run on a read-only metadata session of their own, opened under the read-only policy beside its editor's session", async () => {
    await clearProviderCache();
    // Capacity class one names the session the editor's tree, monitoring and health reads run on; agent mode's and
    // MCP's reads that send no statement open their own under readOnly without sendsStatements, as on class several
    // (clause C-66).
    const one = record(ONE);
    const connection = connectionOf(ONE);
    const editor = await getOrCreateEditorSession(connection, engineOf(ONE), ADMIN);
    const entry = await getOrCreateReadOnlyMetadataSession(connection, engineOf(ONE), ADMIN);
    expect(entry).not.toBe(editor);
    expect(await getOrCreateReadOnlyMetadataSession(connection, engineOf(ONE), ADMIN)).toBe(entry);
    // Its frame is the editor's key, by which a removal's key scope names it.
    expect(entry.frame).toBe(editor.frame);
    const policies = () => openContexts(one).map(({ policy }) => [policy.readOnly, policy.sendsStatements]);
    expect(policies()).toEqual([
      [false, false],
      [true, false],
    ]);
    if (entry.opened.form !== "session") throw new Error("not a session");
    expect(entry.opened.session.readOnlyStatements).toBe(false);
    // The read-only statement session is a third entry; the editor's tree reads still run on the editor's session.
    const statements = await getOrCreateReadOnlyStatementSession(connection, engineOf(ONE), ADMIN);
    expect(new Set([editor, entry, statements]).size).toBe(3);
    expect(policies()).toEqual([
      [false, false],
      [true, false],
      [true, true],
    ]);
    expect(await getOrCreateMetadataSession(connection, engineOf(ONE), ADMIN)).toBe(editor);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: [connection.id] });
    expect(getExecutionProfileCacheStats()).toEqual({ size: 2, connections: [connection.id, connection.id] });
    // A removal that names its connection closes all three.
    await removeProvider(connection.id);
    expect(names(one).filter((name) => name === "close")).toHaveLength(3);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(getProviderCacheStats().size).toBe(0);

    // A legacy record's agent and MCP reads go through the execution-profile acquisition: a host defect here, read on a
    // package record crafted to offer a legacy provider, since no legacy engine is left (#3182).
    const defect = await rejection(
      getOrCreateReadOnlyMetadataSession(
        { id: "conn-legacy", name: "L", type: MAIN, host: "h" } as EngineConnection,
        { ...engineOf(MAIN), offers: { ...engineOf(MAIN).offers, legacyProvider: true } } as EngineRecord,
        ADMIN,
      ),
    );
    expect(defect).not.toBeInstanceOf(StudioProfileRefusal);
    expect((defect as Error).message).toBe(
      "The factory opens a read-only metadata session only through a provider package, and this caller handed it a legacy engine's record, whose agent and MCP reads go through the execution-profile acquisition: a host defect.",
    );

    // An agent credential in a form the record's grant does not take (clause M-58), on either capacity class.
    for (const [id, credential] of [MAIN, ONE].flatMap((id) =>
      [{ agentUser: "agent" }, { agentPassword: randomUUID() }].map((credential) => [id, credential] as const),
    )) {
      const hooks = record(id);
      const error = await rejection(
        getOrCreateReadOnlyMetadataSession(connectionOf(id, { id: "conn-agent", ...credential }), engineOf(id), ADMIN),
      );
      expect(error).toBeInstanceOf(StudioProfileRefusal);
      expect(errorOutcome(error)).toBe("not-sent");
      expect([(error as StudioProfileRefusal).reasonCode, (error as Error).message]).toEqual([
        "AGENT_CREDENTIAL_UNRESOLVABLE",
        TAKES_NONE("conn-agent"),
      ]);
      if ("agentPassword" in credential) expect((error as Error).message).not.toContain(credential.agentPassword);
      expect(names(hooks)).toEqual([]);
      expect(getExecutionProfileCacheStats().size).toBe(0);
    }
  });
});

describe("the seed's agent credential on a provider package's read-only sessions", () => {
  /** The two read-only openers, each with the word its refusal names. */
  const READ_ONLY_OPENERS = [
    ["statement", getOrCreateReadOnlyStatementSession],
    ["metadata", getOrCreateReadOnlyMetadataSession],
  ] as const;

  /**
   * The refusal both read-only openers answer for `connection` of `id`: the same on each, a not-sent
   * `StudioProfileRefusal` named by its reason code, or a not-sent `DatabaseConfigError` named by its class, with
   * nothing opened or cached, its sentence holding none of `secrets`.
   */
  const refusedOnBoth = async (id: string, connection: EngineConnection, secrets: readonly string[]) => {
    const answers: [string, string][] = [];
    for (const [session, open] of READ_ONLY_OPENERS) {
      const hooks = record(id);
      const error = await rejection(open(connection, engineOf(id), ADMIN));
      expect([session, error instanceof StudioProfileRefusal || error instanceof DatabaseConfigError]).toEqual([
        session,
        true,
      ]);
      expect([session, errorOutcome(error)]).toEqual([session, "not-sent"]);
      expect([session, names(hooks)]).toEqual([session, []]);
      expect(getExecutionProfileCacheStats().size).toBe(0);
      for (const secret of secrets) expect((error as Error).message).not.toContain(secret);
      const named = error instanceof StudioProfileRefusal ? error.reasonCode : (error as Error).name;
      answers.push([named, (error as Error).message]);
    }
    expect(answers[1]).toEqual(answers[0] as [string, string]);
    return answers[0] as [string, string];
  };

  test("a package's read-only statement session opens with the agent credential its grant's form takes", async () => {
    await clearProviderCache();
    const own = randomUUID();
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };

    // A pair: the agent's user and password, in place of the connection's own, under the read-only statement policy.
    const pair = record(PAIR);
    await getOrCreateReadOnlyStatementSession(
      connectionOf(PAIR, { user: "owner", password: own, ...agent }),
      engineOf(PAIR),
      ADMIN,
    );
    const [paired] = openContexts(pair);
    expect(paired?.policy).toMatchObject({ readOnly: true, sendsStatements: true });
    expect([paired?.connection.user, paired?.connection.password]).toEqual([agent.agentUser, agent.agentPassword]);
    // The connection's own secret is nowhere in the context, and the credential is handed under no other name.
    expect(JSON.stringify(paired)).not.toContain(own);
    expect(Object.keys(paired?.connection ?? {})).not.toContain("agentUser");
    expect(Object.keys(paired?.connection ?? {})).not.toContain("agentPassword");

    // A token: the agent's token as the password, beside the connection's own user, which the form holds no agent
    // user for, as the execution-profile acquisition hands a legacy engine's.
    const token = record(TOKEN);
    const bearer = randomUUID();
    await getOrCreateReadOnlyStatementSession(
      connectionOf(TOKEN, { user: "owner", password: own, agentPassword: bearer }),
      engineOf(TOKEN),
      ADMIN,
    );
    const [tokened] = openContexts(token);
    expect([tokened?.connection.user, tokened?.connection.password]).toEqual(["owner", bearer]);
    expect(JSON.stringify(tokened)).not.toContain(own);

    // No agent credential: the connection's own login, as before.
    const plain = record(PAIR);
    await getOrCreateReadOnlyStatementSession(
      connectionOf(PAIR, { user: "owner", password: own }),
      engineOf(PAIR),
      ADMIN,
    );
    const [unprofiled] = openContexts(plain);
    expect([unprofiled?.connection.user, unprofiled?.connection.password]).toEqual(["owner", own]);
    await clearProviderCache();
  });

  test("a package's read-only metadata session opens with the same credential, and neither is the editor's session", async () => {
    await clearProviderCache();
    const own = randomUUID();
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    const connection = connectionOf(PAIR, { user: "owner", password: own, ...agent });
    const hooks = record(PAIR);
    const editor = await getOrCreateEditorSession(connection, engineOf(PAIR), ADMIN);
    const statements = await getOrCreateReadOnlyStatementSession(connection, engineOf(PAIR), ADMIN);
    const metadata = await getOrCreateReadOnlyMetadataSession(connection, engineOf(PAIR), ADMIN);
    const editorMetadata = await getOrCreateMetadataSession(connection, engineOf(PAIR), ADMIN);
    expect(new Set([editor, statements, metadata, editorMetadata]).size).toBe(4);
    // The editor's two sessions sign in as the connection's own login, the two read-only ones as the agent.
    expect(
      openContexts(hooks).map(({ policy, connection: handed }) => [
        policy.readOnly,
        policy.sendsStatements,
        handed.user,
        handed.password,
      ]),
    ).toEqual([
      [false, false, "owner", own],
      [true, true, agent.agentUser, agent.agentPassword],
      [true, false, agent.agentUser, agent.agentPassword],
      [false, false, "owner", own],
    ]);
    // Each read-only entry's frame is the editor's key, by which a removal's key scope names it.
    expect([statements.frame, metadata.frame]).toEqual([editor.frame, editor.frame]);

    // A connection that differs only in its agent password is answered none of the first one's entries.
    const rotated = { ...connection, agentPassword: randomUUID() } as EngineConnection;
    const rotatedStatements = await getOrCreateReadOnlyStatementSession(rotated, engineOf(PAIR), ADMIN);
    const rotatedMetadata = await getOrCreateReadOnlyMetadataSession(rotated, engineOf(PAIR), ADMIN);
    expect([rotatedStatements === statements, rotatedMetadata === metadata]).toEqual([false, false]);
    expect(
      openContexts(hooks)
        .slice(4)
        .map(({ connection: handed }) => handed.password),
    ).toEqual([rotated.agentPassword, rotated.agentPassword]);

    // A removal that names the connection closes every entry.
    await removeProvider(connection.id);
    expect(getExecutionProfileCacheStats().size).toBe(0);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("both read-only sessions of a connection through an SSH tunnel open at the tunnel's local end as the agent credential", async () => {
    await clearProviderCache();
    tunnelDials.length = 0;
    const own = randomUUID();
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    const connection = connectionOf(PAIR_TUNNEL, {
      user: "owner",
      password: own,
      port: 7001,
      ...agent,
      sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
    });
    const hooks = record(PAIR_TUNNEL);
    for (const [, open] of READ_ONLY_OPENERS) await open(connection, engineOf(PAIR_TUNNEL), ADMIN);
    expect(tunnelDials).toEqual(["db.local:7001", "db.local:7001"]);
    const contexts = openContexts(hooks);
    expect(
      contexts.map(({ policy, connection: handed, tunnelFarEnd }) => [
        policy.sendsStatements,
        handed.host,
        handed.port,
        handed.user,
        handed.password,
        tunnelFarEnd,
      ]),
    ).toEqual(
      [true, false].map((sendsStatements) => [
        sendsStatements,
        "127.0.0.1",
        TUNNEL_LOCAL_PORT,
        agent.agentUser,
        agent.agentPassword,
        { host: "db.local", port: 7001 },
      ]),
    );
    for (const context of contexts) expect(JSON.stringify(context)).not.toContain(own);
    await clearProviderCache();
  });

  test("a required secret left blank beside an agent credential opens both read-only sessions as the agent, and the editor's session is refused", async () => {
    await clearProviderCache();
    const pair = engineOf(PAIR);
    const required = "Enter the password. Nothing was sent.";
    const requiresPassword = {
      ...pair,
      fieldRules: { connectionFields: ["password"], fieldRules: { password: { required } } },
    } as EngineRecord;
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    const connection = connectionOf(PAIR, { user: "owner", password: "", ...agent });
    const hooks = record(PAIR);
    for (const [, open] of READ_ONLY_OPENERS) await open(connection, requiresPassword, ADMIN);
    expect(openContexts(hooks).map(({ connection: handed }) => [handed.user, handed.password])).toEqual([
      [agent.agentUser, agent.agentPassword],
      [agent.agentUser, agent.agentPassword],
    ]);
    // The connection's own login holds no password, which the open check refuses for the editor's session.
    const error = await rejection(getOrCreateEditorSession(connection, requiresPassword, ADMIN));
    expect([(error as Error).message, errorOutcome(error)]).toEqual([required, "not-sent"]);
    expect(names(hooks)).toEqual(["open", "open"]);
    await clearProviderCache();
  });

  test("a required user and password both left blank beside an agent credential open both read-only sessions as the agent, in the fields the seed load's stand-in names", async () => {
    await clearProviderCache();
    const pair = engineOf(PAIR);
    const requiredPassword = "Enter the password. Nothing was sent.";
    const requiresLogin = {
      ...pair,
      fieldRules: {
        connectionFields: ["user", "password"],
        fieldRules: {
          user: { required: "Enter the user. Nothing was sent." },
          password: { required: requiredPassword },
        },
      },
    } as EngineRecord;
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    // The shape the seed load admits through the stand-in: no own user and no own password, a complete agent pair.
    const connection = connectionOf(PAIR, { password: undefined, ...agent });
    const hooks = record(PAIR);
    for (const [, open] of READ_ONLY_OPENERS) await open(connection, requiresLogin, ADMIN);
    const handed = openContexts(hooks).map(({ connection: opened }) => [opened.user, opened.password]);
    expect(handed).toEqual([
      [agent.agentUser, agent.agentPassword],
      [agent.agentUser, agent.agentPassword],
    ]);
    // The stand-in the seed load reads answers, field for field, what each read-only session is handed.
    const standIn = agentCredentialStandIn(requiresLogin, connection);
    expect([standIn("user"), standIn("password"), standIn("host")]).toEqual([...(handed[0] ?? []), undefined]);
    // The editor's session opens the connection's own login, whose blank password the open check refuses.
    const error = await rejection(getOrCreateEditorSession(connection, requiresLogin, ADMIN));
    expect([(error as Error).message, errorOutcome(error)]).toEqual([requiredPassword, "not-sent"]);
    expect(names(hooks)).toEqual(["open", "open"]);
    await clearProviderCache();
  });

  test("a connection string beside an agent credential is refused for a package record, not-sent", async () => {
    await clearProviderCache();
    const agentPassword = randomUUID();
    const connectionString = `acme://owner:${randomUUID()}@db.local/orders`;
    const connection = connectionOf(PAIR, { id: "conn-url", agentUser: "agent", agentPassword, connectionString });
    expect(
      await refusedOnBoth(PAIR, connection, [agentPassword, connectionString, String(connection.password)]),
    ).toEqual([
      "AGENT_CREDENTIAL_WITH_CONNECTION_STRING",
      'Connection "conn-url" configures an agent credential alongside a connection string; the credential cannot be applied, so acquisition is refused',
    ]);
  });

  test("an agent credential a package engine's grant does not take is refused by name before its package opens, on both read-only sessions", async () => {
    await clearProviderCache();
    const agentPassword = randomUUID();
    const unresolvable = (sentence: string) => ["AGENT_CREDENTIAL_UNRESOLVABLE", sentence] as const;
    const cases: [string, Record<string, unknown>, readonly [string, string], Record<string, () => unknown>?][] = [
      // A grant of no form, with either field.
      [MAIN, { agentUser: "agent" }, unresolvable(TAKES_NONE("conn-agent"))],
      [MAIN, { agentPassword }, unresolvable(TAKES_NONE("conn-agent"))],
      // A token form with an agent user.
      [
        TOKEN,
        { agentUser: "agent", agentPassword },
        unresolvable(
          'Connection "conn-agent" configures an agent user, and this engine takes the agent\'s token alone: clear the agent user',
        ),
      ],
      // A pair with one half.
      [
        PAIR,
        { agentPassword },
        unresolvable(
          'Connection "conn-agent" configures an incomplete agent credential (user and password are both required)',
        ),
      ],
      [
        PAIR,
        { agentUser: "agent" },
        unresolvable(
          'Connection "conn-agent" configures an incomplete agent credential (user and password are both required)',
        ),
      ],
      // A password shaped like a storage envelope, refused unopened.
      [
        PAIR,
        { agentUser: "agent", agentPassword: `v1:${agentPassword}` },
        unresolvable('Connection "conn-agent" configures an agent credential that cannot be resolved'),
      ],
      // A pair on an engine whose declaration refuses a user name.
      [
        REFUSES_USER,
        { agentUser: "agent", agentPassword },
        unresolvable(
          'Connection "conn-agent" configures an agent user, and this engine takes no user name: clear the agent user',
        ),
      ],
      // A pair over a connection whose own password is a getter, which is not plain data: refused as the legacy
      // acquisition refuses it, before the agent credential is copied over it, since the copy would be plain data.
      [
        PAIR,
        { agentUser: "agent", agentPassword },
        ["DatabaseConfigError", "A connection must be a plain object of data fields; no provider was built."],
        { password: () => randomUUID() },
      ],
    ];
    for (const [id, credential, answer, getters = {}] of cases) {
      const connection = connectionOf(id, { id: "conn-agent", ...credential });
      for (const [field, get] of Object.entries(getters)) {
        Object.defineProperty(connection, field, { get, enumerable: true, configurable: true });
      }
      expect([id, ...(await refusedOnBoth(id, connection, [agentPassword]))]).toEqual([id, ...answer]);
    }
  });

  test("an agent credential half a package engine's declaration names no field for is refused by name, never dropped", async () => {
    await clearProviderCache();
    const agentPassword = randomUUID();
    const credential = { id: "conn-agent", agentUser: "agent", agentPassword };
    // A declaration that names neither field: the agent's password has nowhere to go.
    const unnamedPassword = connectionOf(NO_FIELD, { ...credential, password: undefined });
    expect(await refusedOnBoth(NO_FIELD, unnamedPassword, [agentPassword])).toEqual([
      "AGENT_CREDENTIAL_UNRESOLVABLE",
      UNDECLARED("conn-agent", "password"),
    ]);
    // A declaration that names a password field and no user field: the agent's user has nowhere to go.
    const unnamedUser = connectionOf(NO_USER_FIELD, credential);
    expect(await refusedOnBoth(NO_USER_FIELD, unnamedUser, [agentPassword])).toEqual([
      "AGENT_CREDENTIAL_UNRESOLVABLE",
      UNDECLARED("conn-agent", "user"),
    ]);
  });
});

describe("the local file of a provider package's read-only sessions", () => {
  test("a package engine granted a local file is refused a reserved path before its open, by each of core's sentences", async () => {
    await clearProviderCache();
    const kinds = [
      ["the read-only statement session", getOrCreateReadOnlyStatementSession],
      ["the read-only metadata session", getOrCreateReadOnlyMetadataSession],
    ] as const;
    const found: string[] = [];
    for (const { label, fields, sentence } of reservedFileCases(reserved)) {
      for (const [kind, open] of kinds) {
        const recorder = record(FILED);
        const connection = { id: `conn-${randomUUID()}`, name: "F", type: FILED, ...fields } as EngineConnection;
        const error = await open(connection, engineOf(FILED), ADMIN).then(
          () => null,
          (failure: unknown) => failure,
        );
        const answer =
          error instanceof DatabaseConfigError
            ? `${error.message} | ${errorOutcome(error)} | ${String(error.provider)}`
            : String(error);
        if (answer !== `${sentence} | not-sent | undefined`) found.push(`${label}, ${kind}: ${answer}`);
        if (names(recorder).length > 0) found.push(`${label}, ${kind}: the package saw ${names(recorder).join(", ")}`);
        if (getExecutionProfileCacheStats().size > 0) found.push(`${label}, ${kind}: an entry was cached`);
      }
    }
    expect(found).toEqual([]);
    await clearProviderCache();
  });
});

describe("the statement timeout of a provider package's cached sessions", () => {
  /** Every place of the factory that caches a package's session. */
  const PLACES = [
    ["the editor's session", getOrCreateEditorSession],
    ["the metadata session", getOrCreateMetadataSession],
    ["the read-only statement session", getOrCreateReadOnlyStatementSession],
    ["the read-only metadata session", getOrCreateReadOnlyMetadataSession],
  ] as const;

  test("every cached session of a package engine is handed the connection's statement timeout, or Studio's default where it states none, and still waits the engine's connect budget", async () => {
    const budget = packageConnectBudget(engineOf(MAIN));
    const found: string[] = [];
    for (const [stated, handed] of [
      [5_000, 5_000],
      [undefined, DEFAULT_QUERY_TIMEOUT],
    ] as const) {
      for (const [place, open] of PLACES) {
        await clearProviderCache();
        const hooks = record(MAIN);
        const start = Date.now();
        await open(connectionOf(MAIN, { queryTimeout: stated }), engineOf(MAIN), ADMIN);
        const [ctx] = openContexts(hooks);
        if (ctx?.statementTimeoutMs !== handed) found.push(`${place}, ${stated}: handed ${ctx?.statementTimeoutMs}`);
        if ((ctx?.deadline ?? 0) < start + budget - 1_000)
          found.push(`${place}, ${stated}: a deadline short of the budget`);
        if (ctx?.signal.aborted !== false) found.push(`${place}, ${stated}: a signal aborted at the open`);
      }
    }
    expect(found).toEqual([]);
    await clearProviderCache();
  });

  test("a saved query timeout change closes a cached package session and opens one handed the new statement timeout, on every place", async () => {
    const found: string[] = [];
    for (const [place, open] of PLACES) {
      await clearProviderCache();
      const hooks = record(MAIN);
      const connection = connectionOf(MAIN, { queryTimeout: 5_000 });
      const changed = { ...connection, queryTimeout: 7_000 } as EngineConnection;
      const first = await open(connection, engineOf(MAIN), ADMIN);
      const second = await open(changed, engineOf(MAIN), ADMIN);
      const again = await open(changed, engineOf(MAIN), ADMIN);
      const back = await open(connection, engineOf(MAIN), ADMIN);
      const answer = {
        calls: names(hooks),
        handed: openContexts(hooks).map((ctx) => ctx.statementTimeoutMs),
        fresh: first !== second && again === second && back !== second,
      };
      const expected = {
        calls: ["open", "close", "open", "close", "open"],
        handed: [5_000, 7_000, 5_000],
        fresh: true,
      };
      if (JSON.stringify(answer) !== JSON.stringify(expected)) found.push(`${place}: ${JSON.stringify(answer)}`);
    }
    expect(found).toEqual([]);
    await clearProviderCache();
  });

  test("a cached package session whose close fails on a query timeout change is still replaced, and the failure is logged by kind and code", async () => {
    await clearProviderCache();
    const hooks = record(MAIN);
    const connection = connectionOf(MAIN, { queryTimeout: 5_000 });
    const first = await getOrCreateEditorSession(connection, engineOf(MAIN), ADMIN);
    const words = `the close failed ${randomUUID()}`;
    setHooks(MAIN, {
      open: () => Promise.resolve({ handle: { session: randomUUID() } }),
      close: () => Promise.reject(new Error(words)),
    });
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const second = await getOrCreateEditorSession(
        { ...connection, queryTimeout: 7_000 } as EngineConnection,
        engineOf(MAIN),
        ADMIN,
      );
      expect(second).not.toBe(first);
      const lines = warn.mock.calls.filter(([line]) => String(line).includes("failed to close"));
      expect(lines).toHaveLength(1);
      expect(lines[0]?.[1]).toMatchObject({ connectionId: connection.id, kind: expect.any(String) });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(words);
    } finally {
      warn.mockRestore();
    }
    expect(names(hooks)).toEqual(["open"]);
    await clearProviderCache();
  });

  test("a joiner naming another query timeout is answered a package session opened under its own after the shared open", async () => {
    await clearProviderCache();
    const hooks = record(MAIN, { hold: true });
    const connection = connectionOf(MAIN, { queryTimeout: 5_000 });
    const digests = trackDigests();
    let shared: CachedSession | undefined;
    let own: CachedSession | undefined;
    try {
      const first = getOrCreateEditorSession(connection, engineOf(MAIN), ADMIN);
      const joiner = getOrCreateEditorSession(
        { ...connection, queryTimeout: 7_000 } as EngineConnection,
        engineOf(MAIN),
        ADMIN,
      );
      // The joiner reaches the open in flight once its key's digests settle, before the open answers.
      await hooks.opened;
      await digests.settled();
      await turns(20);
      hooks.answer({ handle: { session: randomUUID() } });
      [shared, own] = await Promise.all([first, joiner]);
    } finally {
      digests.restore();
    }
    expect(own).not.toBe(shared);
    expect(names(hooks)).toEqual(["open", "close", "open"]);
    expect(openContexts(hooks).map((ctx) => ctx.statementTimeoutMs)).toEqual([5_000, 7_000]);
    expect(
      await getOrCreateEditorSession({ ...connection, queryTimeout: 7_000 } as EngineConnection, engineOf(MAIN), ADMIN),
    ).toBe(own);
    await clearProviderCache();
  });

  test("a query timeout cleared to Studio's default keeps the cached package session", async () => {
    await clearProviderCache();
    const hooks = record(MAIN);
    const connection = connectionOf(MAIN);
    const first = await getOrCreateEditorSession(connection, engineOf(MAIN), ADMIN);
    const stated = { ...connection, queryTimeout: DEFAULT_QUERY_TIMEOUT } as EngineConnection;
    expect(await getOrCreateEditorSession(stated, engineOf(MAIN), ADMIN)).toBe(first);
    expect(await getOrCreateEditorSession(connection, engineOf(MAIN), ADMIN)).toBe(first);
    expect(names(hooks)).toEqual(["open"]);
    await clearProviderCache();
  });

  test("a package connection whose query timeout is no whole number of milliseconds is refused by name, not-sent, before the cache, the tunnel and the open", async () => {
    const found: string[] = [];
    for (const malformed of [0, "5000"]) {
      for (const [place, open] of PLACES) {
        await clearProviderCache();
        tunnelDials.length = 0;
        const hooks = record(ROOTS);
        const connection = connectionOf(ROOTS, {
          port: 7001,
          queryTimeout: 5_000,
          agentReadRoots: ["root"],
          sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
        });
        // The well-formed twin is cached under the same key: the key leaves the query timeout out.
        await open(connection, engineOf(ROOTS), ADMIN);
        hooks.calls.length = 0;
        tunnelDials.length = 0;
        const error = await rejection(
          open({ ...connection, queryTimeout: malformed } as EngineConnection, engineOf(ROOTS), ADMIN),
        );
        const answer =
          error instanceof DatabaseConfigError ? `${error.message} | ${errorOutcome(error)}` : String(error);
        if (answer !== `${QUERY_TIMEOUT_REFUSAL} | not-sent`) found.push(`${place}, ${malformed}: ${answer}`);
        if (names(hooks).length > 0) found.push(`${place}, ${malformed}: the package saw ${names(hooks).join(", ")}`);
        if (tunnelDials.length > 0) found.push(`${place}, ${malformed}: a tunnel was dialled`);
      }
    }
    expect(found).toEqual([]);
    await clearProviderCache();
  });
});

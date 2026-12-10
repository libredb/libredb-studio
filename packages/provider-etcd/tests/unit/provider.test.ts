/**
 * The record at its own seams, served as Studio's host reaches it (#1089, spec 3.1, 3.5): the connect sequence of spec
 * 6.1 step by step, with the calls each step makes; the grants of 4.7 and their re-read after an auth-store change
 * (R13 D10); who a surface names; each call's deadline, the time the call has left; the query path's refusals and
 * bounds (5.4), the watch window closing before the call's deadline (5.3); cancel (5.5); the value edit's three actions
 * on a read-only connection and on a key deleted between the plan and the apply; and that every surface answers exactly
 * what the module that owns it answers over the same client and the same context, with the same calls, so the record
 * composes and never reshapes.
 *
 * Every client is the shared fake of tests/helpers/fake-client.ts over the key space of tests/helpers/key-space.ts,
 * handed to the record through its `loadWire` seam (tests/helpers/served.ts); the real client over etcd's recorded
 * answers runs in the package's integration tests. The client certificates of certificate mode are generated with
 * openssl when the file starts and never written into the repository.
 */
import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EditApplyRequest, EditPlanRequest, OpenPolicy } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  type EtcdAlarm,
  type EtcdCallOptions,
  type EtcdClient,
  EtcdError,
  type EtcdMember,
  type EtcdPermission,
  type EtcdStatus,
} from "../../src/client";
import { type EtcdParseLimits, parseEtcdCommand } from "../../src/commands";
import { buildEtcdConnectionOptions, etcdErrorConnection } from "../../src/connection-options";
import { applyEtcdValueEdit, buildEtcdValueEdit } from "../../src/edit";
import { toEtcdError } from "../../src/errors";
import { ETCD_READ_BOUNDS, executeCommand } from "../../src/execute";
import { assessCommand } from "../../src/guard";
import { scanEtcdKeysPage } from "../../src/key-scan";
import { groupLabel, memberHexId, prefixGroups } from "../../src/keys";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  TimeoutError,
} from "../../src/kinds";
import { runEtcdMaintenance } from "../../src/maintenance";
import { readEtcdHealth, readEtcdOverview, readEtcdStorageStats, readEtcdTableStats } from "../../src/monitoring-reads";
import {
  countEtcdObjects,
  describeEtcdObject,
  describeEtcdObjects,
  type EtcdSurfaceContext,
  listEtcdObjects,
  readEtcdObjectSource,
} from "../../src/objects";
import { describeScope, readableScope, writableScope } from "../../src/permissions";
import { commandResult } from "../../src/results";
import { readOnlySentence, refuseBeforeSend } from "../../src/write-policy";
import { passThroughEgress } from "../helpers/egress";
import { createFakeEtcdClient, type FakeEtcdClient } from "../helpers/fake-client";
import { KEY_SPACE_HEADER, type KeySpaceEntry, keySpaceRange, permissionDenied } from "../helpers/key-space";
import {
  AGENT_METADATA,
  CLOCK,
  callContext,
  EDITOR,
  type EditPlanAddress,
  fakeWire,
  type Opening,
  READ_ONLY_CONNECTION,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";
import { howItFailed } from "../helpers/spawn-outcome";

const QUERY_TIMEOUT = 5_000;
/** Studio's default query limit, which bounds a console result's rows and a get's --limit (spec 5.4). */
const ROW_LIMIT = 500;
/** What the editor's command path answers on a session opened for an agent-mode profile. */
const AGENT_SURFACE_REFUSED =
  "An etcd handle opened for agent mode answers only the agent's metadata reads, through queryReadOnly, and lists no key, value or key range.";
/** A password made at run time: no value is compared but the one this run hands the connection. */
const PASSWORD = crypto.randomUUID();
const encode = (text: string) => new TextEncoder().encode(text);
const OPERATIONS = manifest.engines[0].facets.maintenance as readonly ("compact" | "defragment" | "disarm")[];

const CONNECTION: Opening = { queryTimeout: QUERY_TIMEOUT };
/** Password sign-in, which needs TLS (spec E2); `require` verifies nothing, which no fake minds. */
const PASSWORD_CONNECTION: Opening = {
  connection: { user: "reader", password: PASSWORD },
  tls: { mode: "require" },
  queryTimeout: QUERY_TIMEOUT,
};

const STATUS: EtcdStatus = {
  header: KEY_SPACE_HEADER,
  version: "3.7.2",
  dbSize: "20480",
  dbSizeInUse: "16384",
  dbSizeQuota: "0",
  leader: "10276657743932975437",
  raftIndex: "40",
  raftTerm: "2",
  raftAppliedIndex: "40",
  errors: [],
  isLearner: false,
  storageVersion: "3.7.0",
};
const MEMBER: EtcdMember = {
  id: "10276657743932975437",
  name: "etcd-1",
  peerUrls: ["http://127.0.0.1:2380"],
  clientUrls: ["http://127.0.0.1:2379"],
  isLearner: false,
};
/** A raised NOSPACE alarm, and an answer for each maintenance call, so every operation has a request to send. */
const ALARM: EtcdAlarm = { memberId: MEMBER.id, alarm: "nospace" };
const MAINTENANCE: Partial<EtcdClient> = {
  compact: async () => {},
  defragment: async () => {},
  alarmList: async () => [ALARM],
  alarmDisarm: async (alarm) => [alarm],
};

/** The shapes of the prefix-group rule (spec 4.1): a deep and a flat first segment, and a key in no group. */
const KEYS: readonly KeySpaceEntry[] = [
  { key: "/app/a/b", value: "nested" },
  { key: "/app/cfg", value: '{"mode":"blue"}' },
  { key: "/app/x/y", value: "deeper" },
  { key: "/config/a", value: "alpha" },
  { key: "/config/b", value: "beta" },
  { key: "/feature-flag", value: "enabled" },
];

/** The reader of spec 9: READ on the prefix /app/ and on the single key /config/a. */
const READER_PERMISSIONS: readonly EtcdPermission[] = [
  { type: "read", key: encode("/app/"), rangeEnd: encode("/app0") },
  { type: "read", key: encode("/config/a") },
];

/** A value edit of a key KEYS holds. */
const REQUEST: EditPlanAddress = { path: ["/app/cfg"], kind: "key", partId: "value", text: '{"mode":"green"}' };
const PLAN_REQUEST: EditPlanRequest = { action: "plan", ...REQUEST };

const denied = () => permissionDenied();
const notEnabled = () => new EtcdError("failed-precondition", "etcdserver: authentication is not enabled", 9);
const nameEmpty = () => new EtcdError("unauthenticated", "etcdserver: user name is empty", 3);
const userNotFound = () => new EtcdError("failed-precondition", "etcdserver: user name not found", 9);
const unavailable = () => new EtcdError("unavailable", "etcdserver: request timed out", 14);
const committed = async () => ({
  header: KEY_SPACE_HEADER,
  succeeded: true,
  responses: [{ op: "put" as const, response: { header: KEY_SPACE_HEADER } }],
});

/** A cluster with authentication off, over KEYS. */
function etcdClient(overrides: Partial<EtcdClient> = {}): FakeEtcdClient {
  return createFakeEtcdClient({
    authStatus: async () => ({ enabled: false, authRevision: "1" }),
    status: async () => STATUS,
    range: keySpaceRange(KEYS),
    memberList: async () => ({ header: KEY_SPACE_HEADER, members: [MEMBER] }),
    alarmList: async () => [],
    leaseLeases: async () => ({ header: KEY_SPACE_HEADER, ids: [] }),
    userList: async () => [],
    roleList: async () => [],
    close: async () => {},
    ...overrides,
  });
}

/** The same cluster with authentication on, signed in as the reader, whose listings of users, roles and leases etcd refuses. */
function readerClient(overrides: Partial<EtcdClient> = {}): FakeEtcdClient {
  return etcdClient({
    authenticate: async () => {},
    authStatus: async () => ({ enabled: true, authRevision: "5" }),
    userGet: async () => ["reader"],
    roleGet: async () => READER_PERMISSIONS,
    range: keySpaceRange(KEYS, READER_PERMISSIONS),
    userList: async () => {
      throw denied();
    },
    roleList: async () => {
      throw denied();
    },
    leaseLeases: async () => {
      throw denied();
    },
    ...overrides,
  });
}

/** A self-signed certificate and its key for `subject`, made with openssl and never written into the repository. */
function selfSigned(subject: string): { readonly cert: string; readonly key: string } {
  const dir = mkdtempSync(join(tmpdir(), "etcd-provider-cert-"));
  try {
    const made = Bun.spawnSync(
      [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
        "-subj",
        subject,
        "-days",
        "1",
      ],
      { stderr: "pipe" },
    );
    if (made.exitCode !== 0) {
      throw new Error(`openssl ${howItFailed(made)} and made no test certificate: ${made.stderr.toString()}`);
    }
    return { cert: readFileSync(join(dir, "cert.pem"), "utf8"), key: readFileSync(join(dir, "key.pem"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let CERTIFICATE_CONNECTION: Opening = CONNECTION;
let NAMELESS_CERTIFICATE_CONNECTION: Opening = CONNECTION;
beforeAll(() => {
  const named = selfSigned("/CN=cert-only");
  const nameless = selfSigned("/O=libredb-test");
  CERTIFICATE_CONNECTION = {
    ...CONNECTION,
    tls: { mode: "require", clientCert: named.cert, clientKey: named.key },
  };
  NAMELESS_CERTIFICATE_CONNECTION = {
    ...CONNECTION,
    tls: { mode: "require", clientCert: nameless.cert, clientKey: nameless.key },
  };
});

/** A connection of `opening`, under `policy`, whose open hands out `client` and records the hooks it was given. */
function build(opening: Opening, client: FakeEtcdClient | readonly FakeEtcdClient[], policy: OpenPolicy = EDITOR) {
  const wire = fakeWire(client);
  const provider = servedProvider({ ...opening, policy }, served({ loadWire: wire.loadWire }));
  return { provider, hooks: wire.hooks, opened: wire.opened };
}

async function connected(opening: Opening, client: FakeEtcdClient, policy: OpenPolicy = EDITOR) {
  const built = build(opening, client, policy);
  await built.provider.connect();
  return built;
}

const methods = (client: FakeEtcdClient, from = 0) => client.calls.slice(from).map((call) => call.method);

/**
 * The calls from `from` on, each without its call options, since every call carries a signal of its own, and without
 * a watch's batch callback, which every caller makes its own.
 */
function callsOf(client: FakeEtcdClient, from = 0): Array<{ readonly method: string; readonly args: unknown[] }> {
  return client.calls.slice(from).map((call) => ({
    method: String(call.method),
    args: call.args.filter(
      (arg) => typeof arg !== "function" && !(typeof arg === "object" && arg !== null && "signal" in arg),
    ),
  }));
}

/** The options of a call: its last argument. */
const optionsOf = (args: readonly unknown[]) => args.at(-1) as EtcdCallOptions;

/** The connection options the record reads from `opening`, through the real connection reader. */
function optionsFor(opening: Opening, refuseWrites = false) {
  return buildEtcdConnectionOptions({
    connection: { host: "etcd.test", port: 2379, ...opening.connection },
    ...(opening.tls === undefined ? {} : { tls: opening.tls }),
    refuseWrites,
    executionReadOnly: false,
    socketEgress: passThroughEgress(),
  });
}

/** The context the record builds for a surface call, built here from the same inputs, on the same clock. */
function contextFor(opening: Opening, permissions?: readonly EtcdPermission[]): EtcdSurfaceContext {
  const options = optionsFor(opening);
  return {
    readable: permissions === undefined ? { kind: "all" } : readableScope(permissions),
    writable: permissions === undefined ? { kind: "all" } : writableScope(permissions),
    ...(options.principal === undefined ? {} : { principal: options.principal }),
    ...(permissions === undefined && options.principal !== undefined ? { unscoped: true as const } : {}),
    signal: AbortSignal.timeout(QUERY_TIMEOUT),
    deadline: CLOCK.now() + QUERY_TIMEOUT,
    now: CLOCK.now,
    errors: etcdErrorConnection(options, QUERY_TIMEOUT),
  };
}

const LIMITS: EtcdParseLimits = {
  maxLimit: ROW_LIMIT,
  txnRangeLimit: ETCD_READ_BOUNDS.firstPageSize,
  maxCommandTimeoutMs: QUERY_TIMEOUT,
  maxWatchWindowMs: Math.max(0, QUERY_TIMEOUT - ETCD_READ_BOUNDS.watchMarginMs),
};

/** Waits for `condition`, polling every 2 ms, at most `tries` times; recursive, so no await sits in a loop. */
async function until(condition: () => boolean, tries = 500): Promise<void> {
  if (condition()) return;
  if (tries === 0) throw new Error("the condition never held");
  await Bun.sleep(2);
  return until(condition, tries - 1);
}

/** The parser's refusal of `text` under `limits`, the record's own caps by default; a text that parses is a mistake. */
function refusalOf(text: string, limits = LIMITS): string {
  const parsed = parseEtcdCommand(text, limits);
  if (parsed.ok) throw new Error(`${JSON.stringify(text)} parsed`);
  return parsed.refusal.message;
}

/** A failure's class and words, or "answered". */
const outcomeOf = (pending: Promise<unknown>) =>
  pending.then(
    () => "answered",
    (error: unknown) => (error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error)),
  );

/** A plan built on a writable session over `client`, as Studio seals it and hands its members back to an apply. */
async function sealedPlan(client: FakeEtcdClient): Promise<Omit<EditApplyRequest, "action">> {
  const { provider } = await connected(CONNECTION, client);
  const built = await provider.buildObjectEdit(REQUEST);
  if (!built.built) throw new Error(`the build refused the edit: ${JSON.stringify(built.refusal)}`);
  return {
    path: REQUEST.path,
    kind: REQUEST.kind,
    partId: REQUEST.partId,
    strategy: built.strategy,
    unit: built.unit,
    session: built.session,
    revision: built.revision,
    consequences: built.consequences,
  };
}

// ============================================================================
// The connect sequence (spec 6.1) and the grants (spec 4.7)
// ============================================================================

describe("the connect sequence (spec 6.1)", () => {
  test("a refused host is refused before any client is built", async () => {
    const client = etcdClient();
    const { provider, opened } = build({ ...CONNECTION, connection: { host: "etcd:2379" } }, client);
    expect(await rejection(provider.connect())).toEqual(
      new DatabaseConfigError(
        "Host takes a name or address only; put the port in Port and choose TLS under SSL / TLS.",
      ),
    );
    expect(opened).toEqual([]);
    expect(client.calls).toEqual([]);
    expect(provider.isConnected()).toBe(false);
  });

  test("no credential on an etcd whose authentication is off: AuthStatus, then Status", async () => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    expect(methods(client)).toEqual(["authStatus", "status"]);
    expect(provider.isConnected()).toBe(true);
  });

  test("a password signs in first, then Status, AuthStatus and the reader's grants", async () => {
    const client = readerClient();
    await connected(PASSWORD_CONNECTION, client);
    expect(callsOf(client)).toEqual([
      { method: "authenticate", args: [] },
      { method: "status", args: [] },
      { method: "authStatus", args: [] },
      { method: "userGet", args: ["reader"] },
      { method: "roleGet", args: ["reader"] },
    ]);
  });

  test("an open handed a statement timeout gives every connect step the shorter of it and the open's time left, in whole seconds, as the legacy provider's query timeout bounded its connect", async () => {
    const deadlinesOf = async (opening: Opening): Promise<number[]> => {
      const client = readerClient();
      await connected(opening, client);
      const mark = CLOCK.now();
      return client.calls.map((call) => optionsOf(call.args).deadline - mark);
    };
    const steps = ["authenticate", "status", "authStatus", "userGet", "roleGet"].length;
    expect(await deadlinesOf({ ...PASSWORD_CONNECTION, queryTimeout: 60_000, statementTimeoutMs: 10_000 })).toEqual(
      Array(steps).fill(10_000),
    );
    expect(await deadlinesOf({ ...PASSWORD_CONNECTION, queryTimeout: 60_000, statementTimeoutMs: 10_900 })).toEqual(
      Array(steps).fill(10_000),
    );
    expect(await deadlinesOf({ ...PASSWORD_CONNECTION, queryTimeout: 60_000, statementTimeoutMs: 400 })).toEqual(
      Array(steps).fill(1_000),
    );
    expect(await deadlinesOf({ ...PASSWORD_CONNECTION, queryTimeout: 20_000, statementTimeoutMs: 50_000 })).toEqual(
      Array(steps).fill(20_000),
    );
    expect(await deadlinesOf({ ...PASSWORD_CONNECTION, queryTimeout: 60_000 })).toEqual(Array(steps).fill(60_000));
  });

  test("the open names the user the session acts as, never its password", async () => {
    const { provider } = await connected(PASSWORD_CONNECTION, readerClient());
    expect(provider.opened().engineUser).toBe("reader");
    expect(JSON.stringify(provider.opened())).not.toContain(PASSWORD);
    const { provider: anonymous } = await connected(CONNECTION, etcdClient());
    expect(anonymous.opened().engineUser).toBeUndefined();
  });

  test("a root user's grants are every key, and no role is read", async () => {
    // A key space that checks no grant, as etcd checks none for root: the walk covers every key.
    const client = readerClient({ userGet: async () => ["root", "reader"], range: keySpaceRange(KEYS) });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect(methods(client)).toEqual(["authenticate", "status", "authStatus", "userGet"]);
    const groups = (await provider.listObjects([], "prefix")).map((group) => group.name).sort();
    expect(groups).toEqual(
      prefixGroups(KEYS.map((entry) => encode(entry.key)))
        .groups.map(groupLabel)
        .sort(),
    );
    // A user can lose the root role, so the walk reads the auth store's revision first, and then keys alone (spec 4.7).
    const [check, ...walk] = methods(client, 4);
    expect(check).toBe("authStatus");
    expect(walk.every((method) => method === "range")).toBe(true);
  });

  test("each role's permissions are read, in the order UserGet names the roles, and the grants are their union", async () => {
    // Two roles with disjoint grants: the prefix /app/ and the one key /config/a (spec 4.7).
    const byRole = new Map<string, readonly EtcdPermission[]>([
      ["reader", [{ type: "read", key: encode("/app/"), rangeEnd: encode("/app0") }]],
      ["auditor", [{ type: "read", key: encode("/config/a") }]],
    ]);
    const client = readerClient({
      userGet: async () => ["reader", "auditor"],
      roleGet: async (role) => {
        const permissions = byRole.get(role);
        if (permissions === undefined) throw new Error(`the test gives no role ${role}`);
        return permissions;
      },
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect(callsOf(client).filter((call) => call.method === "roleGet")).toEqual([
      { method: "roleGet", args: ["reader"] },
      { method: "roleGet", args: ["auditor"] },
    ]);
    const both = prefixGroups(["/app/a/b", "/app/cfg", "/app/x/y", "/config/a"].map(encode))
      .groups.map(groupLabel)
      .sort();
    expect((await provider.countObjects([])).prefix).toEqual({
      count: both.length,
      sampledFrom: "the 2 ranges etcd user reader may read",
    });
    expect((await provider.listObjects([], "prefix")).map((group) => group.name).sort()).toEqual(both);
  });

  test("a password on an etcd whose AuthStatus then answers off reads no grant", async () => {
    const client = readerClient({ authStatus: async () => ({ enabled: false, authRevision: "1" }) });
    await connected(PASSWORD_CONNECTION, client);
    expect(methods(client)).toEqual(["authenticate", "status", "authStatus"]);
  });

  test("step 1: a password on an etcd whose authentication is off is refused, and the channel is closed", async () => {
    const client = readerClient({
      authenticate: async () => {
        throw notEnabled();
      },
    });
    const { provider } = build(PASSWORD_CONNECTION, client);
    const failure = (await rejection(provider.connect())) as Error;
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect(failure.message).toBe(
      "Authentication is not enabled on this etcd, so the User and Password would not be used. Clear them to connect. (etcd: authentication is not enabled)",
    );
    expect(failure.message).not.toContain(PASSWORD);
    expect(methods(client)).toEqual(["authenticate", "close"]);
    expect(provider.isConnected()).toBe(false);
  });

  test("step 1: a wrong password is etcd's refusal of the sign-in", async () => {
    const client = readerClient({
      authenticate: async () => {
        throw new EtcdError("auth-failed", "etcdserver: authentication failed, invalid user ID or password", 3);
      },
    });
    const { provider } = build(PASSWORD_CONNECTION, client);
    expect(await rejection(provider.connect())).toEqual(
      new AuthenticationError(
        "etcd refused the sign-in: the user is unknown or the password is wrong. (etcd: authentication failed, invalid user ID or password)",
      ),
    );
    expect(methods(client)).toEqual(["authenticate", "close"]);
  });

  test("step 1: a sign-in etcd does not answer is named as the sign-in", async () => {
    const client = readerClient({
      authenticate: async () => {
        throw unavailable();
      },
    });
    const { provider } = build(PASSWORD_CONNECTION, client);
    const failure = (await rejection(provider.connect())) as Error;
    expect(failure).toBeInstanceOf(ConnectionError);
    expect(failure.message).toBe("etcd did not answer the sign-in. (etcd: request timed out)");
    expect(methods(client)).toEqual(["authenticate", "close"]);
  });

  test("step 1: a defect's own error surfaces as itself", async () => {
    const defect = new TypeError("a defect in the adapter");
    const client = readerClient({
      authenticate: async () => {
        throw defect;
      },
    });
    const { provider } = build(PASSWORD_CONNECTION, client);
    expect(await rejection(provider.connect())).toBe(defect);
    // A rejection that carries nothing is a defect too, never a step's refusal handed no answer.
    const empty = build(PASSWORD_CONNECTION, readerClient({ authenticate: () => Promise.reject(undefined) }));
    expect(await rejection(empty.provider.connect())).toEqual(
      new Error("The etcd provider received a thrown value that is not an Error: undefined"),
    );
  });

  test("step 3: authentication on and no credential is refused before any other call", async () => {
    const client = etcdClient({ authStatus: async () => ({ enabled: true, authRevision: "5" }) });
    const { provider } = build(CONNECTION, client);
    expect(await rejection(provider.connect())).toEqual(
      new AuthenticationError(
        "This etcd has authentication enabled. Enter a User and Password, or add a client certificate under SSL / TLS whose Common Name is an etcd user.",
      ),
    );
    expect(methods(client)).toEqual(["authStatus", "close"]);
  });

  test("step 2: below 3.7, 'user name is empty' means authentication is on", async () => {
    const client = etcdClient({
      authStatus: async () => {
        throw nameEmpty();
      },
    });
    const { provider } = build(CONNECTION, client);
    expect(await rejection(provider.connect())).toBeInstanceOf(AuthenticationError);
    expect(methods(client)).toEqual(["authStatus", "close"]);
  });

  test("step 2: any other AuthStatus failure is the error table's, a lost quorum refused at once", async () => {
    const client = etcdClient({
      authStatus: async () => {
        throw new EtcdError("no-leader", "etcdserver: no leader", 14);
      },
    });
    const { provider } = build(CONNECTION, client);
    const failure = (await rejection(provider.connect())) as Error;
    expect(failure).toBeInstanceOf(ConnectionError);
    expect(failure.message).toContain("the cluster has lost quorum, so nothing was applied");
    expect(methods(client)).toEqual(["authStatus", "close"]);
  });

  test("step 4: a client certificate on an etcd with authentication on reads its Common Name's user, then its grants", async () => {
    const client = readerClient({ userGet: async () => ["reader"] });
    await connected(CERTIFICATE_CONNECTION, client);
    expect(callsOf(client)).toEqual([
      { method: "authStatus", args: [] },
      { method: "userGet", args: ["cert-only"] },
      { method: "status", args: [] },
      { method: "roleGet", args: ["reader"] },
    ]);
  });

  test("step 2's auth revision is the one the grants are read under, so a certificate user's first walk reads AuthStatus and no grant (spec 4.7)", async () => {
    const client = readerClient();
    const { provider } = await connected(CERTIFICATE_CONNECTION, client);
    const mark = client.calls.length;
    expect((await provider.listObjects([], "prefix")).length).toBeGreaterThan(0);
    expect(methods(client, mark).filter((method) => method !== "range")).toEqual(["authStatus"]);
  });

  /**
   * etcd below 3.7 as measured on 3.6.0 and 3.6.6 with --client-cert-auth and authentication on: AuthStatus and
   * Status answer the root role alone, whatever the credential, a caller etcd reads no user for meets "user name is
   * empty", and UserGet answers a user about itself. `seen` is the user etcd reads from the credential, or undefined.
   */
  function etcd36(seen: { readonly user: string; readonly root: boolean } | undefined): FakeEtcdClient {
    const asRoot = <T>(answer: T): Promise<T> => {
      if (seen === undefined) return Promise.reject(nameEmpty());
      return seen.root ? Promise.resolve(answer) : Promise.reject(denied());
    };
    return readerClient({
      authStatus: () => asRoot({ enabled: true, authRevision: "8" }),
      status: () => asRoot(STATUS),
      userGet: async (name) => {
        if (seen === undefined) throw nameEmpty();
        if (name !== seen.user) throw denied();
        return seen.root ? ["root"] : ["reader"];
      },
      // etcd checks no grant for root.
      ...(seen?.root === true ? { range: keySpaceRange(KEYS) } : {}),
    });
  }

  const ROOT_SEEN = (user: string) => ({ user, root: true });
  const READER_SEEN = (user: string) => ({ user, root: false });
  test.each([
    [
      "a client certificate of root connects",
      "certificate",
      ROOT_SEEN("cert-only"),
      ["authStatus", "userGet", "status"],
      undefined,
    ],
    [
      "a password of root connects",
      "password",
      ROOT_SEEN("reader"),
      ["authenticate", "status", "authStatus", "userGet"],
      undefined,
    ],
    [
      "a client certificate of a user who is not root is refused at the auth status",
      "certificate",
      READER_SEEN("cert-only"),
      ["authStatus", "close"],
      "QueryError: etcd refused the auth status: this connection's etcd user is not granted all of it. (etcd: permission denied)",
    ],
    [
      "a password of a user who is not root is refused at the endpoint status",
      "password",
      READER_SEEN("reader"),
      ["authenticate", "status", "close"],
      "QueryError: etcd refused the endpoint status: this connection's etcd user is not granted all of it. (etcd: permission denied)",
    ],
    [
      "a client certificate etcd does not read is refused at the user get",
      "certificate",
      undefined,
      ["authStatus", "userGet", "close"],
      "AuthenticationError: etcd did not read the client certificate: the server must run with --client-cert-auth. (etcd: user name is empty)",
    ],
  ] as const)(
    "below 3.7 with authentication on, where AuthStatus and Status answer root alone, no session connects without an auth revision: %s (spec 4.7, 6.1)",
    async (_label, mode, seen, calls, owed) => {
      const client = etcd36(seen);
      const { provider } = build(mode === "certificate" ? CERTIFICATE_CONNECTION : PASSWORD_CONNECTION, client);
      const refused = await provider.connect().then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error)),
      );
      expect({ refused, calls: methods(client) }).toEqual({ refused: owed, calls: [...calls] });
      if (refused !== undefined) return;
      // A session that connected holds AuthStatus's revision, so its walk reads AuthStatus first (spec 4.7).
      const mark = client.calls.length;
      await provider.listObjects([], "prefix");
      expect(methods(client, mark)[0]).toBe("authStatus");
    },
  );

  test("step 4: a Common Name that holds root reads no role", async () => {
    const client = readerClient({ userGet: async () => ["root"] });
    await connected(CERTIFICATE_CONNECTION, client);
    expect(methods(client)).toEqual(["authStatus", "userGet", "status"]);
  });

  test("a client certificate on an etcd whose authentication is off reads no user", async () => {
    const client = etcdClient();
    await connected(CERTIFICATE_CONNECTION, client);
    expect(methods(client)).toEqual(["authStatus", "status"]);
  });

  test("step 4: a Common Name etcd does not know is named", async () => {
    const client = readerClient({
      userGet: async () => {
        throw userNotFound();
      },
    });
    const { provider } = build(CERTIFICATE_CONNECTION, client);
    expect(await rejection(provider.connect())).toEqual(
      new AuthenticationError(
        'The client certificate\'s Common Name "cert-only" is not an etcd user. (etcd: user name not found)',
      ),
    );
    expect(methods(client)).toEqual(["authStatus", "userGet", "close"]);
  });

  test("step 4: an etcd that did not read the certificate is told to run with --client-cert-auth", async () => {
    const client = readerClient({
      userGet: async () => {
        throw nameEmpty();
      },
    });
    const { provider } = build(CERTIFICATE_CONNECTION, client);
    expect(await rejection(provider.connect())).toEqual(
      new AuthenticationError(
        "etcd did not read the client certificate: the server must run with --client-cert-auth. (etcd: user name is empty)",
      ),
    );
  });

  test("step 4: a UserGet etcd does not answer is named as the user get", async () => {
    const client = readerClient({
      userGet: async () => {
        throw unavailable();
      },
    });
    const { provider } = build(CERTIFICATE_CONNECTION, client);
    const failure = (await rejection(provider.connect())) as Error;
    expect(failure).toBeInstanceOf(ConnectionError);
    expect(failure.message).toBe("etcd did not answer the user get. (etcd: request timed out)");
    expect(methods(client)).toEqual(["authStatus", "userGet", "close"]);
  });

  test("a client certificate that names no Common Name is step 3's refusal, never a UserGet of no name", async () => {
    const client = readerClient();
    const { provider } = build(NAMELESS_CERTIFICATE_CONNECTION, client);
    expect(await rejection(provider.connect())).toBeInstanceOf(AuthenticationError);
    expect(methods(client)).toEqual(["authStatus", "close"]);
  });

  test("step 5: a Status failure is the error table's, after the sign-in", async () => {
    const client = etcdClient({
      status: async () => {
        throw unavailable();
      },
    });
    const { provider } = build(CONNECTION, client);
    expect(await rejection(provider.connect())).toEqual(
      new ConnectionError("etcd did not answer the endpoint status. (etcd: request timed out)"),
    );
    expect(methods(client)).toEqual(["authStatus", "status", "close"]);
  });

  test("step 5: a member whose Status names no leader refuses the connection at once (spec 4.7)", async () => {
    const client = etcdClient({ status: async () => ({ ...STATUS, leader: "0" }) });
    const { provider } = build(CONNECTION, client);
    const failure = (await rejection(provider.connect())) as Error;
    expect(failure).toBeInstanceOf(ConnectionError);
    expect(failure.message).toBe(
      "The etcd member this connection reaches has no leader: the cluster has lost quorum, so nothing was applied. Bring the stopped members back, then run the command again. (the answering member's Status names no leader)",
    );
    expect(methods(client)).toEqual(["authStatus", "status", "close"]);
  });

  test("password mode: step 5's AuthStatus failure is the error table's", async () => {
    const client = readerClient({
      authStatus: async () => {
        throw unavailable();
      },
    });
    const { provider } = build(PASSWORD_CONNECTION, client);
    expect(await rejection(provider.connect())).toBeInstanceOf(ConnectionError);
    expect(methods(client)).toEqual(["authenticate", "status", "authStatus", "close"]);
  });

  test("a grants read that fails is raised, and the channel is closed", async () => {
    const client = readerClient({
      userGet: async () => {
        throw unavailable();
      },
    });
    const { provider } = build(PASSWORD_CONNECTION, client);
    expect(((await rejection(provider.connect())) as Error).message).toBe(
      "etcd did not answer the read of etcd user reader's grants. (etcd: request timed out)",
    );
    expect(methods(client)).toEqual(["authenticate", "status", "authStatus", "userGet", "close"]);
  });

  test("a grants read etcd refuses connects, and every surface that reads keys says so (spec 4.7)", async () => {
    const client = readerClient({
      roleGet: async () => {
        throw denied();
      },
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    const refusal =
      "etcd refused the read of etcd user reader's grants: this connection's etcd user is not granted all of it. (etcd: permission denied)";
    const counted = client.calls.length;
    expect((await provider.countObjects([])).prefix).toEqual({ unavailable: refusal });
    // The count walks no range: with its grants unread, the reader is sent over none (spec 4.7).
    expect(methods(client, counted)).not.toContain("range");
    const refusals: string[] = await Promise.all([
      outcomeOf(provider.listObjects([], "prefix")),
      outcomeOf(provider.readObjectSource(["/app/cfg"], "key")),
      outcomeOf(provider.scanKeysPage({ cursor: "0", count: 10 })),
      outcomeOf(provider.buildObjectEdit(REQUEST)),
      outcomeOf(provider.getOverview()),
      outcomeOf(provider.getTableStats()),
      outcomeOf(provider.describeObjects([], "prefix")),
    ]);
    expect(refusals).toEqual(refusals.map(() => `QueryError: ${refusal}`));
    // A surface that reads no key still answers.
    expect((await provider.listObjects([], "member")).length).toBe(1);
    expect(await provider.getHealth()).toBeDefined();
  });

  test("the client's own failure to be built is the error table's, and nothing was opened to close", async () => {
    const record = served({
      loadWire: async () => ({
        ...(await fakeWire(etcdClient()).loadWire()),
        createGrpcEtcdClient: async () => {
          throw new EtcdError("closed", "the channel could not be built");
        },
      }),
    });
    const provider = servedProvider(CONNECTION, record);
    expect(await rejection(provider.connect())).toEqual(
      new ConnectionError("This connection to etcd is closed: connect again. (the channel could not be built)"),
    );
  });

  test("one connect builds one client with the hooks, and disconnect closes it once (E16)", async () => {
    const client = etcdClient();
    const { provider, hooks, opened } = await connected(CONNECTION, client);
    expect(opened).toHaveLength(1);
    expect(hooks).toHaveLength(1);
    expect(typeof hooks[0]?.onAuthStoreChanged).toBe("function");
    await provider.disconnect();
    expect(methods(client).filter((method) => method === "close")).toHaveLength(1);
    expect(provider.isConnected()).toBe(false);
    await provider.disconnect();
    expect(methods(client).filter((method) => method === "close")).toHaveLength(1);
    await provider.connect();
    expect(opened).toHaveLength(2);
  });

  test("the session's close stops a call in flight as a cancel", async () => {
    let reached = false;
    const client = etcdClient({
      range: (_request, { signal }) =>
        new Promise((_resolve, reject) => {
          reached = true;
          signal.addEventListener("abort", () => reject(toEtcdError(signal.reason, signal)), { once: true });
        }),
    });
    const { provider } = await connected(CONNECTION, client);
    const running = rejection(provider.query("get /app/cfg"));
    await until(() => reached);
    await provider.disconnect();
    expect(await running).toBeInstanceOf(QueryCancelledError);
  });
});

describe("the grants after an auth-store change (spec 4.7, R13 D10)", () => {
  /** The groups spec 4.1's rule makes of the keys a reader may read: the walk's oracle, in sorted order. */
  const visibleGroups = (keys: readonly string[]) => prefixGroups(keys.map(encode)).groups.map(groupLabel).sort();
  const listed = async (provider: ReturnType<typeof servedProvider>) =>
    (await provider.listObjects([], "prefix")).map((group) => group.name).sort();

  test("under etcd's default simple tokens, where no call after an auth change meets the stale revision, a walk reads the grants again once the auth store's revision moved", async () => {
    let permissions: readonly EtcdPermission[] = READER_PERMISSIONS;
    let authRevision = "5";
    const client = readerClient({
      authStatus: async () => ({ enabled: true, authRevision }),
      roleGet: async () => permissions,
      // etcd checks every call against the grants as they stand, whatever the record read.
      range: (request, options) => keySpaceRange(KEYS, permissions)(request, options),
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect(await listed(provider)).toEqual(visibleGroups(["/app/a/b", "/app/cfg", "/app/x/y", "/config/a"]));
    // An admin took the prefix away and granted another key: the auth store moved on, and the client said nothing.
    permissions = [
      { type: "read", key: encode("/config/a") },
      { type: "read", key: encode("/config/b") },
    ];
    authRevision = "7";
    const before = client.calls.length;
    expect(await listed(provider)).toEqual(visibleGroups(["/config/a", "/config/b"]));
    expect(methods(client, before).slice(0, 3)).toEqual(["authStatus", "userGet", "roleGet"]);
    expect((await provider.countObjects([])).prefix).toEqual({
      count: 1,
      sampledFrom: "the 2 ranges etcd user reader may read",
    });
    // The revision the grants were read under is kept, so a walk after it reads AuthStatus and no grant.
    const again = client.calls.length;
    expect(await listed(provider)).toEqual(visibleGroups(["/config/a", "/config/b"]));
    expect(methods(client, again).filter((method) => method !== "range")).toEqual(["authStatus"]);
  });

  test("once an admin turns authentication off, the next walk reads every key, as a connect with it off does, and no grant; turned on again, the grants are read again (spec 4.7)", async () => {
    let enabled = true;
    let authRevision = "5";
    // A group outside the reader's grants, so the key space it walks with authentication off is wider.
    const keys: readonly KeySpaceEntry[] = [...KEYS, { key: "/secret/x/y", value: "hidden" }];
    // With authentication off etcd checks no grant and admits every caller to root's listings (IsAdminPermitted).
    const whileOn = <T>(answer: T) => (enabled ? Promise.reject(denied()) : Promise.resolve(answer));
    const client = readerClient({
      authStatus: async () => ({ enabled, authRevision }),
      range: (request, options) => keySpaceRange(keys, enabled ? READER_PERMISSIONS : undefined)(request, options),
      userList: () => whileOn(["reader", "root"]),
      roleList: () => whileOn(["reader", "root"]),
      leaseLeases: () => whileOn({ header: KEY_SPACE_HEADER, ids: [] }),
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    const everyGroup = visibleGroups(keys.map((entry) => entry.key)).length;
    // auth disable: etcd commits a new auth revision (AuthDisable's commitRevision) and serves every key.
    enabled = false;
    authRevision = "6";
    const disabled = client.calls.length;
    expect((await provider.countObjects([])).prefix).toEqual({ count: everyGroup });
    expect(methods(client, disabled)[0]).toBe("authStatus");
    expect(methods(client, disabled)).not.toContain("userGet");
    expect(methods(client, disabled)).not.toContain("roleGet");
    // Every key is writable as well, so the reader's grant of READ alone on /config/a no longer refuses its edit.
    const built = await provider.buildObjectEdit({ ...REQUEST, path: ["/config/a"], text: "omega" });
    expect(built.built).toBe(true);
    const kept = client.calls.length;
    expect(await listed(provider)).toEqual(visibleGroups(keys.map((entry) => entry.key)));
    expect(methods(client, kept).filter((method) => method !== "range")).toEqual(["authStatus"]);
    // auth enable commits no revision, so only AuthStatus's enabled tells the walk to read the grants again.
    enabled = true;
    const reenabled = client.calls.length;
    expect((await provider.countObjects([])).prefix).toEqual({
      count: visibleGroups(["/app/a/b", "/app/cfg", "/app/x/y", "/config/a"]).length,
      sampledFrom: "the 2 ranges etcd user reader may read",
    });
    expect(methods(client, reenabled).slice(0, 3)).toEqual(["authStatus", "userGet", "roleGet"]);
  });

  test("a session that connected with authentication off reads nothing before its walks, so once an admin turns authentication on, etcd's own refusal answers them (spec 4.7)", async () => {
    let enabled = false;
    const client = etcdClient({
      authStatus: async () => ({ enabled, authRevision: "2" }),
      range: (request, options) => keySpaceRange(KEYS, enabled ? READER_PERMISSIONS : undefined)(request, options),
    });
    const { provider } = await connected(CERTIFICATE_CONNECTION, client);
    enabled = true;
    const mark = client.calls.length;
    expect(await rejection(provider.listObjects([], "prefix"))).toEqual(
      new QueryError(
        "etcd refused the Key Prefixes listing: this connection's etcd user is not granted all of it. (etcd: permission denied)",
      ),
    );
    expect(methods(client, mark)).toEqual(["range"]);
  });

  test("a renewal that met the stale auth revision narrows the next walk to the grants read again", async () => {
    let permissions: readonly EtcdPermission[] = READER_PERMISSIONS;
    const client = readerClient({ roleGet: async () => permissions, range: keySpaceRange(KEYS, READER_PERMISSIONS) });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    expect(await listed(provider)).toEqual(visibleGroups(["/app/a/b", "/app/cfg", "/app/x/y", "/config/a"]));
    // An admin took the prefix away; the client's renewal met "revision of auth store is old" and said so.
    permissions = [{ type: "read", key: encode("/config/a") }];
    hooks[0]?.onAuthStoreChanged?.();
    const before = client.calls.length;
    expect(await listed(provider)).toEqual(visibleGroups(["/config/a"]));
    expect(methods(client, before).slice(0, 3)).toEqual(["authStatus", "userGet", "roleGet"]);
    for (const call of callsOf(client, before + 3)) {
      expect(call.method).toBe("range");
      expect(Buffer.from((call.args[0] as { key: Uint8Array }).key).toString()).toStartWith("/config/a");
    }
    // The grants read again are the ones kept: the walk after it reads the revision and no grant again.
    const again = client.calls.length;
    expect(await listed(provider)).toEqual(visibleGroups(["/config/a"]));
    expect(methods(client, again).filter((method) => method !== "range")).toEqual(["authStatus"]);
  });

  test("without the hook, no grant is read again", async () => {
    const client = readerClient();
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    await provider.countObjects([]);
    await provider.listObjects([], "prefix");
    expect(methods(client).filter((method) => method === "userGet")).toHaveLength(1);
  });

  test("a walk raises an AuthStatus it meets refused, 'user name is empty' among them, as the read of the grants (spec 4.7)", async () => {
    let refuse = false;
    const client = readerClient({
      authStatus: async () => {
        if (refuse) throw nameEmpty();
        return { enabled: true, authRevision: "5" };
      },
    });
    const { provider } = await connected(CERTIFICATE_CONNECTION, client);
    refuse = true;
    const mark = client.calls.length;
    expect(await rejection(provider.listObjects([], "prefix"))).toEqual(
      new AuthenticationError(
        "etcd did not accept this connection's sign-in for the read of etcd user cert-only's grants: connect again. (etcd: user name is empty)",
      ),
    );
    expect(methods(client, mark)).toEqual(["authStatus"]);
  });

  test("surfaces that start together share one read of the grants, and each walks the grants it read", async () => {
    let permissions: readonly EtcdPermission[] = READER_PERMISSIONS;
    const client = readerClient({ roleGet: async () => permissions, range: keySpaceRange(KEYS, READER_PERMISSIONS) });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    permissions = [{ type: "read", key: encode("/config/a") }];
    hooks[0]?.onAuthStoreChanged?.();
    const [counts, groups, overview] = await Promise.all([
      provider.countObjects([]),
      listed(provider),
      provider.getOverview(),
    ]);
    expect(methods(client).filter((method) => method === "authStatus")).toHaveLength(2);
    expect(methods(client).filter((method) => method === "userGet")).toHaveLength(2);
    expect(methods(client).filter((method) => method === "roleGet")).toHaveLength(2);
    // None of them walks the grants the change replaced while the new ones are being read.
    expect(counts.prefix).toEqual({ count: 1, sampledFrom: "the 1 range etcd user reader may read" });
    expect(groups).toEqual(visibleGroups(["/config/a"]));
    expect(overview).toMatchObject({
      tableCount: 1,
      tableCountSampledFrom: "the ranges etcd user reader may read: /config/a",
    });
  });

  /**
   * A client whose AuthStatus, once `hold()` is called, answers only on `release()`, and otherwise ends as the channel
   * ends a call whose signal aborts: with that signal's stop.
   */
  function heldAuthStatusClient() {
    let held = false;
    let release: () => void = () => undefined;
    const client = readerClient({
      authStatus: (options) => {
        const status = { enabled: true, authRevision: "5" };
        if (!held) return Promise.resolve(status);
        held = false;
        return new Promise((resolve, reject) => {
          release = () => resolve(status);
          options.signal.addEventListener("abort", () => reject(toEtcdError(options.signal.reason, options.signal)), {
            once: true,
          });
        });
      },
    });
    return {
      client,
      hold: () => {
        held = true;
      },
      release: () => release(),
    };
  }

  test("a walk that joins a read of the grants another call started is not cancelled when that call is", async () => {
    const { client, hold, release } = heldAuthStatusClient();
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    hold();
    const leaving = new AbortController();
    const starter = provider.listObjects([], "prefix", { ...callContext(60_000), signal: leaving.signal });
    const joiner = provider.listObjects([], "prefix", callContext(60_000));
    leaving.abort();
    expect(await rejection(starter)).toEqual(
      new QueryCancelledError("The read of etcd user reader's grants was cancelled."),
    );
    release();
    expect((await joiner).map((group) => group.name).sort()).toEqual(
      visibleGroups(["/app/a/b", "/app/cfg", "/app/x/y", "/config/a"]),
    );
  });

  test("a walk that joins a read of the grants under a shorter deadline than its own reads them again under its own", async () => {
    const { client, hold } = heldAuthStatusClient();
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    hold();
    // D is whole seconds: one second for the call that starts the read, which etcd never answers.
    const starter = provider.listObjects([], "prefix", callContext(1_500));
    const joiner = provider.listObjects([], "prefix", callContext(60_000));
    const timedOut = (await rejection(starter)) as Error;
    expect(timedOut).toBeInstanceOf(TimeoutError);
    expect(timedOut.message).toStartWith("The read of etcd user reader's grants reached its deadline of 1,000 ms.");
    expect((await joiner).map((group) => group.name).sort()).toEqual(
      visibleGroups(["/app/a/b", "/app/cfg", "/app/x/y", "/config/a"]),
    );
  });

  test("a read of the grants etcd refuses is kept, for the surfaces that read keys to name", async () => {
    let refuse = false;
    const client = readerClient({
      roleGet: async () => {
        if (refuse) throw denied();
        return READER_PERMISSIONS;
      },
    });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    refuse = true;
    hooks[0]?.onAuthStoreChanged?.();
    const counts = await provider.countObjects([]);
    expect(counts.prefix).toEqual({
      unavailable:
        "etcd refused the read of etcd user reader's grants: this connection's etcd user is not granted all of it. (etcd: permission denied)",
    });
    expect(counts.member).toEqual({ count: 1 });
  });

  test("a read of the grants that fails is raised by a walk, carried by the prefix folder in the count, and read again by the next walk", async () => {
    let fail = false;
    const client = readerClient({
      userGet: async () => {
        if (fail) throw unavailable();
        return ["reader"];
      },
    });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    fail = true;
    hooks[0]?.onAuthStoreChanged?.();
    expect(await rejection(provider.listObjects([], "prefix"))).toBeInstanceOf(ConnectionError);
    const counts = await provider.countObjects([]);
    expect(counts.prefix).toEqual({
      unavailable: "etcd did not answer the read of etcd user reader's grants. (etcd: request timed out)",
    });
    expect(counts.member).toEqual({ count: 1 });
    fail = false;
    expect((await provider.countObjects([])).prefix).toEqual({
      count: visibleGroups(["/app/a/b", "/app/cfg", "/app/x/y", "/config/a"]).length,
      sampledFrom: "the 2 ranges etcd user reader may read",
    });
    expect(methods(client).filter((method) => method === "userGet")).toHaveLength(4);
  });

  test("a typed command started while a walk reads the auth store's revision waits for nothing it does not need", async () => {
    let release: () => void = () => undefined;
    let held = false;
    const client = readerClient({
      authStatus: () => {
        if (!held) return Promise.resolve({ enabled: true, authRevision: "5" });
        return new Promise((resolve) => {
          release = () => resolve({ enabled: true, authRevision: "5" });
        });
      },
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    held = true;
    const walk = provider.listObjects([], "prefix");
    // The command's own answer settles it; the walk's read of the revision is still held.
    expect((await provider.query("get /app/cfg")).rowCount).toBe(1);
    release();
    expect((await walk).length).toBeGreaterThan(0);
  });

  test("after an auth-store change, a typed command is sent before any read of the grants, so a serializable get still answers during a lost quorum (spec 4.7, 6.1)", async () => {
    let quorum = true;
    const noLeader = () => new EtcdError("no-leader", "etcdserver: no leader", 14);
    const whileQuorum = <T>(answer: T) => (quorum ? Promise.resolve(answer) : Promise.reject(noLeader()));
    const client = readerClient({
      authStatus: () => whileQuorum({ enabled: true, authRevision: "5" }),
      userGet: () => whileQuorum(["reader"]),
      roleGet: () => whileQuorum(READER_PERMISSIONS),
      // A serializable Range carries no hasleader, so a member without a leader still answers it (spec 6.1).
      range: (request, options) =>
        quorum || request.serializable === true
          ? keySpaceRange(KEYS, READER_PERMISSIONS)(request, options)
          : Promise.reject(noLeader()),
    });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    hooks[0]?.onAuthStoreChanged?.();
    quorum = false;
    const mark = client.calls.length;
    expect((await provider.query("get /app/cfg --consistency=s")).rowCount).toBe(1);
    expect((await provider.query("get /app/cfg --consistency=s")).rowCount).toBe(1);
    expect(methods(client, mark)).toEqual(["range", "range"]);
  });

  test("after an auth-store change, a refusal etcd gives a typed command or a surface that walks no key names what the user may read as the grants were last read, until the next walk reads them again (spec 4.7, 5.6)", async () => {
    let permissions: readonly EtcdPermission[] = READER_PERMISSIONS;
    const client = readerClient({
      roleGet: async () => permissions,
      alarmList: async () => {
        throw denied();
      },
    });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    const narrowed: readonly EtcdPermission[] = [{ type: "read", key: encode("/config/a") }];
    permissions = narrowed;
    hooks[0]?.onAuthStoreChanged?.();
    const refusals = async () => {
      const words = (error: unknown) => (error instanceof QueryError ? error.message : String(error));
      const command = await provider.query("get /secret/x").then(() => "answered", words);
      const health = await provider.getHealth().then(() => "answered", words);
      return [command, health];
    };
    const mayRead = (granted: readonly EtcdPermission[]) =>
      expect.stringContaining(`etcd user reader may read: ${describeScope(readableScope(granted))}.`);
    const mark = client.calls.length;
    expect(await refusals()).toEqual([mayRead(READER_PERMISSIONS), mayRead(READER_PERMISSIONS)]);
    expect(methods(client, mark)).not.toContain("userGet");
    await provider.listObjects([], "prefix");
    expect(await refusals()).toEqual([mayRead(narrowed), mayRead(narrowed)]);
  });

  test("a defect met reading the grants is raised by the count, never kept as the prefix folder's sentence", async () => {
    let defect = false;
    const client = readerClient({
      authStatus: async () => {
        if (defect) throw new TypeError("the adapter could not read its own answer");
        return { enabled: true, authRevision: "5" };
      },
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    defect = true;
    expect(await rejection(provider.countObjects([]))).toEqual(
      new TypeError("the adapter could not read its own answer"),
    );
  });

  test("during a lost quorum the count of a user who is not root still lists the members, and the prefix folder carries the lost quorum (spec 4.3)", async () => {
    let quorum = true;
    const noLeader = () => new EtcdError("no-leader", "etcdserver: no leader", 14);
    const client = readerClient({
      authStatus: async () => {
        if (!quorum) throw noLeader();
        return { enabled: true, authRevision: "5" };
      },
      range: (request, options) =>
        quorum ? keySpaceRange(KEYS, READER_PERMISSIONS)(request, options) : Promise.reject(noLeader()),
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    quorum = false;
    const counts = await provider.countObjects([]);
    expect(counts.member).toEqual({ count: 1 });
    expect(counts.prefix).toEqual({ unavailable: expect.stringContaining("the cluster has lost quorum") });
  });

  test("an apply reads no grant before its one Txn, so a read of them that fails cannot turn an edit never sent into one whose outcome is unknown (spec 4.5, E6)", async () => {
    const writer: readonly EtcdPermission[] = [{ type: "readwrite", key: encode("/app/"), rangeEnd: encode("/app0") }];
    let grantsAnswer = true;
    const overrides: Partial<EtcdClient> = {
      roleGet: async () => writer,
      range: keySpaceRange(KEYS, writer),
      userGet: async () => {
        if (grantsAnswer) return ["reader"];
        throw unavailable();
      },
      txn: committed,
    };
    const client = readerClient(overrides);
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    const plan = await sealedPlan(etcdClient());
    const readOnlyClient = readerClient(overrides);
    const readOnly = await connected(PASSWORD_CONNECTION, readOnlyClient, READ_ONLY_CONNECTION);
    // An admin changed the auth store, a renewal met the stale revision, and the grants cannot be read now.
    hooks[0]?.onAuthStoreChanged?.();
    readOnly.hooks[0]?.onAuthStoreChanged?.();
    grantsAnswer = false;
    const mark = client.calls.length;
    expect((await provider.applyObjectEdit(plan)).outcome).toBe("applied");
    expect(methods(client, mark)).toEqual(["txn"]);
    const readOnlyMark = readOnlyClient.calls.length;
    expect(await readOnly.provider.applyObjectEdit(plan)).toEqual({
      outcome: "refused",
      refusal: { refusal: "privilege", sentence: readOnlySentence("connection"), at: { within: "none" } },
    });
    expect(readOnlyClient.calls.length).toBe(readOnlyMark);
    // The change is still read before the next walk.
    grantsAnswer = true;
    const walked = client.calls.length;
    await provider.listObjects([], "prefix");
    expect(methods(client, walked).slice(0, 3)).toEqual(["authStatus", "userGet", "roleGet"]);
  });

  test("on an etcd whose authentication is off the hook has no grant to read", async () => {
    const client = etcdClient();
    const { provider, hooks } = await connected(CONNECTION, client);
    hooks[0]?.onAuthStoreChanged?.();
    await provider.countObjects([]);
    expect(methods(client)).not.toContain("userGet");
  });

  /** The reader's client, whose read of the grants etcd stops answering once `answers` says so. */
  function failingGrants(answers: { now: boolean }, overrides: Partial<EtcdClient> = {}): FakeEtcdClient {
    return readerClient({
      ...overrides,
      userGet: async () => {
        if (answers.now) return ["reader"];
        throw unavailable();
      },
    });
  }

  test("after an auth-store change, a refusal that needs no request is given before the grants are read again (spec E6, E8)", async () => {
    const answers = { now: true };
    const readOnlyClient = failingGrants(answers, MAINTENANCE);
    const readOnly = await connected(PASSWORD_CONNECTION, readOnlyClient, READ_ONLY_CONNECTION);
    const writerClient = failingGrants(answers);
    const writer = await connected(PASSWORD_CONNECTION, writerClient);
    readOnly.hooks[0]?.onAuthStoreChanged?.();
    writer.hooks[0]?.onAuthStoreChanged?.();
    answers.now = false;
    const marks = [readOnlyClient.calls.length, writerClient.calls.length];
    const readOnlyRefusal = new QueryError(readOnlySentence("connection"));
    expect(await rejection(readOnly.provider.query("put /app/x 1"))).toEqual(readOnlyRefusal);
    expect(await rejection(readOnly.provider.runMaintenance("compact"))).toEqual(readOnlyRefusal);
    expect(await readOnly.provider.buildObjectEdit(REQUEST)).toEqual({
      built: false,
      refusal: { refusal: "privilege", sentence: readOnlySentence("connection"), at: { within: "none" } },
    });
    const protectedWrite = "del /registry/ --prefix";
    const parsed = parseEtcdCommand(protectedWrite, LIMITS);
    if (!parsed.ok) throw new Error(parsed.refusal.message);
    const protectedRefusal = refuseBeforeSend(assessCommand(parsed.parsed.command), {});
    expect(protectedRefusal?.reason).toBe("protected-prefix");
    expect(await rejection(writer.provider.query(protectedWrite))).toEqual(
      new QueryError(protectedRefusal?.message as string),
    );
    expect([readOnlyClient.calls.length, writerClient.calls.length]).toEqual(marks);
  });

  test("a walk's own refusal that needs no request is given before the walk reads AuthStatus, so it sends nothing and a lost quorum never stands in for it (spec 4.3, 4.6, 5.6, E8)", async () => {
    let quorum = true;
    const client = readerClient({
      authStatus: async () => {
        if (!quorum) throw new EtcdError("no-leader", "etcdserver: no leader", 14);
        return { enabled: true, authRevision: "5" };
      },
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    quorum = false;
    const twin = readerClient();
    const context = contextFor(PASSWORD_CONNECTION, READER_PERMISSIONS);
    const protectedKey: EditPlanRequest = { ...PLAN_REQUEST, path: ["/registry/pods/default/nginx"] };
    const metadata: EditPlanRequest = { ...PLAN_REQUEST, partId: "metadata" };
    type Served = ReturnType<typeof servedProvider>;
    const refusals: ReadonlyArray<
      readonly [
        string,
        (provider: Served) => Promise<unknown>,
        (client: FakeEtcdClient, context: EtcdSurfaceContext) => Promise<unknown>,
      ]
    > = [
      [
        "a cursor the record did not write",
        (p) => p.scanKeysPage({ cursor: "12", count: 10 }),
        (c, x) => scanEtcdKeysPage(c, x, { cursor: "12", count: 10 }),
      ],
      [
        "a prefix that is not text",
        (p) => p.scanKeysPage({ cursor: "0", count: 10, pattern: "/app/\uD800" }),
        (c, x) => scanEtcdKeysPage(c, x, { cursor: "0", count: 10, pattern: "/app/\uD800" }),
      ],
      ["the listing of the key kind", (p) => p.listObjects([], "key"), (c, x) => listEtcdObjects(c, x, "key")],
      [
        "the source of an empty key",
        (p) => p.readObjectSource([""], "key"),
        (c, x) => readEtcdObjectSource(c, x, [""], "key"),
      ],
      [
        "the build of a protected key's value edit (E8)",
        (p) => p.buildObjectEdit(protectedKey),
        (c, x) => buildEtcdValueEdit(c, x, protectedKey),
      ],
      [
        "the build of an edit of a key's metadata",
        (p) => p.buildObjectEdit(metadata),
        (c, x) => buildEtcdValueEdit(c, x, metadata),
      ],
    ];
    const outcome = (pending: Promise<unknown>) =>
      pending.then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error: error instanceof Error ? `${error.constructor.name}: ${error.message}` : error }),
      );
    const answers: unknown[] = [];
    for (const [name, surface] of refusals) {
      const mark = client.calls.length;
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, so each one's calls are its own.
      const answered = await outcome(surface(provider));
      answers.push({ name, answered, calls: methods(client, mark) });
    }
    const owed = await Promise.all(
      refusals.map(async ([name, , module]) => ({ name, answered: await outcome(module(twin, context)), calls: [] })),
    );
    expect(answers).toEqual(owed);
    // The modules' own refusals send nothing either: each is a refusal, never an answer read from etcd.
    expect(twin.calls).toEqual([]);
  });

  test("after an auth-store change, a surface that walks no key answers over the grants as they stand: the members, the health and the storage (spec 4.7, 7.1)", async () => {
    const answers = { now: true };
    const client = failingGrants(answers);
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    hooks[0]?.onAuthStoreChanged?.();
    answers.now = false;
    const member = memberHexId(MEMBER.id);
    const twin = readerClient();
    const context = contextFor(PASSWORD_CONNECTION, READER_PERMISSIONS);
    const mark = client.calls.length;
    expect(await provider.listObjects([], "member")).toEqual(await listEtcdObjects(twin, context, "member"));
    expect(await provider.readObjectSource([member], "member")).toEqual(
      await readEtcdObjectSource(twin, context, [member], "member"),
    );
    expect(await provider.getHealth()).toEqual(await readEtcdHealth(twin, context));
    expect(await provider.getStorageStats()).toEqual(await readEtcdStorageStats(twin, context));
    expect(callsOf(client, mark)).toEqual(callsOf(twin));
    // The change is still read before the next walk.
    answers.now = true;
    const walked = client.calls.length;
    await provider.listObjects([], "prefix");
    expect(methods(client, walked).slice(0, 3)).toEqual(["authStatus", "userGet", "roleGet"]);
  });
});

/**
 * The user a surface names (spec 4.7): whenever authentication is on and the user does not hold root, whatever its
 * grants read, and never otherwise. The prefix count names the user whose grants scope it, so it shows which context a
 * surface was given.
 */
describe("who a surface names (spec 4.7)", () => {
  const everyGroup = prefixGroups(KEYS.map((entry) => encode(entry.key))).groups.length;
  /** The key space unchecked and the three listings answered, as etcd answers root, and anyone with authentication off. */
  const UNREFUSED: Partial<EtcdClient> = {
    range: keySpaceRange(KEYS),
    userList: async () => ["reader", "root"],
    roleList: async () => ["reader", "root"],
    leaseLeases: async () => ({ header: KEY_SPACE_HEADER, ids: [] }),
  };

  test("as root, the count names no user and no range", async () => {
    const client = readerClient({ ...UNREFUSED, userGet: async () => ["root"] });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect((await provider.countObjects([])).prefix).toEqual({ count: everyGroup });
  });

  test("a password on an etcd whose AuthStatus then answers off names no user", async () => {
    const client = readerClient({ ...UNREFUSED, authStatus: async () => ({ enabled: false, authRevision: "1" }) });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect((await provider.countObjects([])).prefix).toEqual({ count: everyGroup });
  });

  test("a client certificate's Common Name on an etcd whose authentication is off names no user", async () => {
    const { provider } = await connected(CERTIFICATE_CONNECTION, etcdClient());
    expect((await provider.countObjects([])).prefix).toEqual({ count: everyGroup });
  });

  test("a user who is not root is named even when its grants read every key", async () => {
    const everyKey: readonly EtcdPermission[] = [
      { type: "readwrite", key: Uint8Array.of(0), rangeEnd: Uint8Array.of(0) },
    ];
    const client = readerClient({ roleGet: async () => everyKey, range: keySpaceRange(KEYS) });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect((await provider.countObjects([])).prefix).toEqual({
      count: everyGroup,
      sampledFrom: "the 1 range etcd user reader may read",
    });
  });

  test("a user who is not root whose grants read every key is scoped on the overview, and a refused command names what it may read (spec 4.7, 5.6)", async () => {
    const everyKey: readonly EtcdPermission[] = [{ type: "read", key: Uint8Array.of(0), rangeEnd: Uint8Array.of(0) }];
    const client = readerClient({ roleGet: async () => everyKey, range: keySpaceRange(KEYS) });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect(await provider.getOverview()).toMatchObject({
      tableCount: KEYS.length,
      tableCountSampledFrom: "the ranges etcd user reader may read: every key",
    });
    // etcd refuses `user list` to a user who is not root, whatever its grants read.
    expect(((await rejection(provider.query("user list"))) as Error).message).toBe(
      "etcd refused the user list: this connection's etcd user is not granted all of it. (etcd: permission denied) etcd user reader may read: every key.",
    );
  });

  test("a user whose grants etcd refused to read is still named where a refusal names it", async () => {
    const client = readerClient({
      roleGet: async () => {
        throw denied();
      },
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    expect((await provider.countObjects([])).user).toEqual({
      unavailable: "Listing users needs the etcd root role, which reader does not hold (etcd: permission denied)",
    });
  });

  test("a user granted root since the connect is no longer named once the grants are read again", async () => {
    let roles: readonly string[] = ["reader"];
    const client = readerClient({ ...UNREFUSED, userGet: async () => roles });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    expect((await provider.countObjects([])).prefix).toMatchObject({ sampledFrom: expect.any(String) });
    roles = ["root"];
    hooks[0]?.onAuthStoreChanged?.();
    expect((await provider.countObjects([])).prefix).toEqual({ count: everyGroup });
  });

  test("a user who lost the root role since the grants were read is named where etcd refuses it, before any walk reads them again: the users and roles listings and maintenance (spec 4.3, 4.7, 7.2)", async () => {
    let root = true;
    let authRevision = "5";
    const asRoot = <T>(answer: T) => (root ? Promise.resolve(answer) : Promise.reject(denied()));
    const client = readerClient({
      ...UNREFUSED,
      authStatus: async () => ({ enabled: true, authRevision }),
      userGet: async () => (root ? ["root"] : ["reader"]),
      userList: () => asRoot(["reader", "root"]),
      roleList: () => asRoot(["reader", "root"]),
      compact: () => asRoot(undefined),
    });
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    // An admin revoked root from the reader; the next thing opened is the Users folder, and no walk ran since.
    root = false;
    authRevision = "6";
    expect(await outcomeOf(provider.listObjects([], "user"))).toBe(
      "QueryError: Listing users needs the etcd root role, which reader does not hold (etcd: permission denied)",
    );
    expect(await outcomeOf(provider.listObjects([], "role"))).toBe(
      "QueryError: Listing roles needs the etcd root role, which reader does not hold (etcd: permission denied)",
    );
    expect(await outcomeOf(provider.runMaintenance("compact"))).toBe(
      "QueryError: Compaction, defragmentation and alarm disarm need the etcd root role; this connection signs in as reader. (etcd: permission denied)",
    );
  });

  test("a certificate session that connected with authentication off is named where etcd refuses it once an admin turns authentication on (spec 4.3, 4.7)", async () => {
    let enabled = false;
    const asRoot = <T>(answer: T) => (enabled ? Promise.reject(denied()) : Promise.resolve(answer));
    const client = etcdClient({
      authStatus: async () => ({ enabled, authRevision: "2" }),
      range: (request, options) => keySpaceRange(KEYS, enabled ? READER_PERMISSIONS : undefined)(request, options),
      userList: () => asRoot(["cert-only", "root"]),
      roleList: () => asRoot(["root"]),
      leaseLeases: () => asRoot({ header: KEY_SPACE_HEADER, ids: [] }),
    });
    const { provider } = await connected(CERTIFICATE_CONNECTION, client);
    enabled = true;
    const counts = await provider.countObjects([]);
    expect(counts.user).toEqual({
      unavailable: "Listing users needs the etcd root role, which cert-only does not hold (etcd: permission denied)",
    });
    expect(counts.role).toEqual({
      unavailable: "Listing roles needs the etcd root role, which cert-only does not hold (etcd: permission denied)",
    });
    // Its grants were never read, so no range is named: etcd's refusal is the whole answer (spec 4.7).
    expect(counts.prefix).toEqual({
      unavailable:
        "etcd refused the Key Prefixes listing: this connection's etcd user is not granted all of it. (etcd: permission denied)",
    });
    expect(await outcomeOf(provider.listObjects([], "user"))).toBe(
      "QueryError: Listing users needs the etcd root role, which cert-only does not hold (etcd: permission denied)",
    );
  });
});

/**
 * Every call's deadline is the time the call has left, in whole seconds (spec 5.3): the open's steps, each surface's
 * read, each command's and the read of the grants after an auth-store change carry it as their gRPC deadline, and the
 * timeout each answers names it; a call with under a second left sends nothing.
 */
describe("each call's deadline, the time the call has left (spec 5.3)", () => {
  /** A call etcd never answers, ended as the client ends one at its gRPC deadline. */
  const atDeadline = (...args: unknown[]): Promise<never> =>
    Promise.reject(toEtcdError({ code: 4, details: "Deadline exceeded" }, optionsOf(args).signal));

  test("every step of the open carries the open's deadline", async () => {
    const client = readerClient();
    const { provider } = build(PASSWORD_CONNECTION, client);
    await provider.connect();
    const deadlines = client.calls.map((call) => optionsOf(call.args).deadline);
    expect(new Set(deadlines).size).toBe(1);
    expect(deadlines[0]).toBe(CLOCK.now() + QUERY_TIMEOUT);
  });

  test.each([
    ["a step of the open", "authStatus", (p: ReturnType<typeof servedProvider>) => p.connect(), "auth status"],
    [
      "a surface's read",
      "memberList",
      (p: ReturnType<typeof servedProvider>) => p.listObjects([], "member"),
      "Members listing",
    ],
    ["a command", "range", (p: ReturnType<typeof servedProvider>) => p.query("get /app/cfg"), "get"],
  ] as const)(
    "%s etcd never answers ends at its deadline, which the timeout names",
    async (_label, method, call, command) => {
      const client = etcdClient();
      const { provider } = build(CONNECTION, method === "authStatus" ? etcdClient({ authStatus: atDeadline }) : client);
      if (method !== "authStatus") await provider.connect();
      (client as unknown as Record<string, unknown>)[method] = atDeadline;
      const failure = (await rejection(call(provider))) as Error;
      expect(failure).toBeInstanceOf(TimeoutError);
      expect(failure.message).toStartWith(
        `The ${command} reached its deadline of ${QUERY_TIMEOUT.toLocaleString("en-US")} ms.`,
      );
    },
  );

  test("the read of the grants after an auth-store change carries the walk's deadline", async () => {
    let answer = true;
    const client = readerClient({
      userGet: (...args: unknown[]) => (answer ? Promise.resolve(["reader"]) : atDeadline(...args)),
    });
    const { provider, hooks } = await connected(PASSWORD_CONNECTION, client);
    answer = false;
    hooks[0]?.onAuthStoreChanged?.();
    const mark = client.calls.length;
    const failure = (await rejection(provider.listObjects([], "prefix"))) as Error;
    expect(failure.message).toStartWith(
      `The read of etcd user reader's grants reached its deadline of ${QUERY_TIMEOUT.toLocaleString("en-US")} ms.`,
    );
    expect(client.calls.slice(mark).map((call) => optionsOf(call.args).deadline)).toEqual([
      CLOCK.now() + QUERY_TIMEOUT,
      CLOCK.now() + QUERY_TIMEOUT,
    ]);
  });

  test("a call with under a second left is its timeout, and sends nothing", async () => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    const mark = client.calls.length;
    const failure = (await rejection(provider.execute("get /app/cfg", undefined, callContext(900)))) as Error;
    expect(failure).toBeInstanceOf(TimeoutError);
    expect(failure.message).toBe("The command reached its deadline of 0 ms. (it had no time left and sent nothing)");
    expect(client.calls.length).toBe(mark);
  });
});

// ============================================================================
// The surfaces, delegated (spec 3.5)
// ============================================================================

describe("every surface answers what its module answers, with the same calls (spec 3.5)", () => {
  const member = memberHexId(MEMBER.id);
  type Served = ReturnType<typeof servedProvider>;

  /**
   * Each surface, what its module answers over the same client and context, and whether it is a walk that reads keys,
   * which reads the auth store's revision first for a user who is not root (spec 4.7).
   */
  const SURFACES: ReadonlyArray<
    readonly [
      string,
      (provider: Served) => Promise<unknown>,
      (client: FakeEtcdClient, context: EtcdSurfaceContext) => Promise<unknown>,
      walks: boolean,
    ]
  > = [
    ["countObjects", (p) => p.countObjects([]), (c, x) => countEtcdObjects(c, x), true],
    ["listObjects of the groups", (p) => p.listObjects([], "prefix"), (c, x) => listEtcdObjects(c, x, "prefix"), true],
    [
      "listObjects of the members",
      (p) => p.listObjects([], "member"),
      (c, x) => listEtcdObjects(c, x, "member"),
      false,
    ],
    [
      "describeObjects of the groups",
      (p) => p.describeObjects([], "prefix", 10),
      async (c, x) => describeEtcdObjects("prefix", await listEtcdObjects(c, x, "prefix"), 10),
      true,
    ],
    [
      "describeObjects of a kind with no columns",
      (p) => p.describeObjects([], "member"),
      async () => describeEtcdObjects("member", []),
      false,
    ],
    [
      "a member's source",
      (p) => p.readObjectSource([member], "member"),
      (c, x) => readEtcdObjectSource(c, x, [member], "member"),
      false,
    ],
    [
      "a key's source",
      (p) => p.readObjectSource(["/app/cfg"], "key"),
      (c, x) => readEtcdObjectSource(c, x, ["/app/cfg"], "key"),
      true,
    ],
    [
      "a Keys panel page",
      (p) => p.scanKeysPage({ cursor: "0", count: 10, pattern: "/app/" }),
      (c, x) => scanEtcdKeysPage(c, x, { cursor: "0", count: 10, pattern: "/app/" }),
      true,
    ],
    ["a value edit's build", (p) => p.buildObjectEdit(REQUEST), (c, x) => buildEtcdValueEdit(c, x, PLAN_REQUEST), true],
    ["getHealth", (p) => p.getHealth(), (c, x) => readEtcdHealth(c, x), false],
    ["getOverview", (p) => p.getOverview(), (c, x) => readEtcdOverview(c, x), true],
    ["getStorageStats", (p) => p.getStorageStats(), (c, x) => readEtcdStorageStats(c, x), false],
    [
      "getTableStats",
      (p) => p.getTableStats(),
      async (c, x) =>
        readEtcdTableStats(
          c,
          x,
          (await listEtcdObjects(c, x, "prefix")).map((group) => group.name.slice(0, -1)),
        ),
      true,
    ],
  ];

  test.each(SURFACES)("%s, as the reader", async (_name, surface, module, walks) => {
    const client = readerClient();
    const { provider } = await connected(PASSWORD_CONNECTION, client);
    const twin = readerClient();
    const mark = client.calls.length;
    const answered = await surface(provider);
    expect(answered).toEqual(await module(twin, contextFor(PASSWORD_CONNECTION, READER_PERMISSIONS)));
    // The revision matches the one the grants were read under, so no grant is read again.
    const check = walks ? [{ method: "authStatus", args: [] }] : [];
    expect(callsOf(client, mark)).toEqual([...check, ...callsOf(twin)]);
  });

  test.each(SURFACES)("%s, with authentication off", async (_name, surface, module) => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    const twin = etcdClient();
    const mark = client.calls.length;
    const answered = await surface(provider);
    expect(answered).toEqual(await module(twin, contextFor(CONNECTION)));
    expect(callsOf(client, mark)).toEqual(callsOf(twin));
  });

  test("describeObject reads nothing: a group's columns are fixed (spec 4.2)", async () => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    const mark = client.calls.length;
    expect(await provider.describeObject(["/app/a/*"], "prefix")).toEqual(describeEtcdObject(["/app/a/*"], "prefix"));
    expect(client.calls.length).toBe(mark);
  });

  test("a value edit's apply sends the plan its build made, as the edit module sends it", async () => {
    const client = etcdClient({ txn: committed });
    const { provider } = await connected(CONNECTION, client);
    const plan = await sealedPlan(etcdClient());
    const twin = etcdClient({ txn: committed });
    const mark = client.calls.length;
    const outcome = await provider.applyObjectEdit(plan);
    expect(outcome).toEqual(await applyEtcdValueEdit(twin, contextFor(CONNECTION), { action: "apply", ...plan }));
    expect(callsOf(client, mark)).toEqual(callsOf(twin));
  });

  test.each([...OPERATIONS])("maintenance is the maintenance module's, with the same calls: %s", async (type) => {
    const client = etcdClient(MAINTENANCE);
    const { provider } = await connected(CONNECTION, client);
    const twin = etcdClient(MAINTENANCE);
    const mark = client.calls.length;
    const result = await provider.runMaintenance(type);
    const expected = await runEtcdMaintenance(twin, contextFor(CONNECTION), type);
    expect({ ...result, executionTime: 0 }).toEqual({ ...expected, executionTime: 0 });
    expect(callsOf(client, mark)).toEqual(callsOf(twin));
  });

  test("the containers answer empty and read nothing: a connection is one key space (spec 4.1)", async () => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    const mark = client.calls.length;
    expect(await provider.listContainers()).toEqual([]);
    expect(client.calls.length).toBe(mark);
  });
});

// ============================================================================
// The value edit's three actions (spec 4.5)
// ============================================================================

describe("the value edit's current read and apply (spec 4.5, E6)", () => {
  test("on a read-only connection the apply is refused before any request reaches the server, while the current read answers", async () => {
    const plan = await sealedPlan(etcdClient());
    const client = etcdClient({ txn: committed });
    const { provider } = await connected(CONNECTION, client, READ_ONLY_CONNECTION);
    const mark = client.calls.length;
    expect(await provider.readObjectEditCurrent({ path: ["/app/cfg"], kind: "key", partId: "value" })).toEqual({
      current: { text: '{"mode":"blue"}', language: "json" },
    });
    expect(methods(client, mark)).toEqual(["range"]);
    const applied = client.calls.length;
    expect(await provider.applyObjectEdit(plan)).toEqual({
      outcome: "refused",
      refusal: { refusal: "privilege", sentence: readOnlySentence("connection"), at: { within: "none" } },
    });
    expect(client.calls.length).toBe(applied);
  });

  test("a key deleted between the plan and the apply: the current read Studio makes before the apply raises a sentence naming the key, and no Txn is sent", async () => {
    const plan = await sealedPlan(etcdClient());
    // The key is gone: etcd answers its read with no key-value.
    const client = etcdClient({
      range: keySpaceRange(KEYS.filter((entry) => entry.key !== "/app/cfg")),
      txn: committed,
    });
    const { provider } = await connected(CONNECTION, client);
    const mark = client.calls.length;
    const failure = await rejection(provider.readObjectEditCurrent({ path: plan.path, kind: "key", partId: "value" }));
    expect(failure).toEqual(
      new QueryError("etcd holds no key /app/cfg: it may have been deleted since the edit read it."),
    );
    expect((failure as QueryError).kind).toBe("query");
    // Studio refuses the apply when its current read fails, so the record is never asked to send the Txn.
    expect(methods(client, mark)).toEqual(["range"]);
  });

  test("a part other than the value is raised before any request by the plan and the current read alike", async () => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    const mark = client.calls.length;
    const plan = await rejection(provider.buildObjectEdit({ ...REQUEST, partId: "metadata" }));
    const current = await rejection(
      provider.readObjectEditCurrent({ path: ["/app/cfg"], kind: "key", partId: "metadata" }),
    );
    expect(plan).toEqual(new QueryError("etcd keeps a key's metadata itself: only its value is edited."));
    expect(current).toEqual(plan);
    expect(client.calls.length).toBe(mark);
  });
});

// ============================================================================
// The query path (spec 5)
// ============================================================================

describe("the query path (spec 5.1, 5.4, E6)", () => {
  test("a command the parser refuses is its sentence, and nothing is sent", async () => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    const mark = client.calls.length;
    const refused = ["compaction 5", "get /app/cfg --sort-by=KEY", "get /a\nget /b"];
    const failures = await Promise.all(refused.map((text) => rejection(provider.query(text))));
    expect(failures).toEqual(refused.map((text) => new QueryError(refusalOf(text))));
    expect(client.calls.length).toBe(mark);
  });

  test("the time the call has left and the row limit are the parser's caps (spec 5.1.2, 5.3, 5.4)", async () => {
    const { provider } = await connected(CONNECTION, etcdClient());
    const overCaps = [
      "get /app/ --prefix --command-timeout=10s",
      `get /app/ --prefix --limit=${ROW_LIMIT + 1}`,
      // Inside the call's time and past the watch cap, that time less KE5's margin (spec 5.3).
      `watch /app/ --prefix --command-timeout=${QUERY_TIMEOUT - Math.ceil(ETCD_READ_BOUNDS.watchMarginMs / 2)}ms`,
      `txn\n\nget /app/ --prefix --limit=${ETCD_READ_BOUNDS.firstPageSize + 1}\n\n`,
    ];
    const failures = await Promise.all(overCaps.map((text) => rejection(provider.query(text))));
    expect(failures.map((failure) => (failure as Error).message)).toEqual(overCaps.map((text) => refusalOf(text)));
  });

  test("a context deadline nearer than the query timeout closes the watch window before the call's deadline, and the warning names the time Studio gave the command (spec 5.3)", async () => {
    // A watch that sees no event and settles when its window aborts its signal.
    const watch: EtcdClient["watch"] = (_request, _onBatch, { signal }) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true });
      });
    const client = etcdClient({ watch });
    // The connection's query timeout is a minute; this call has 2 s left, so the window is at most 1 s of it.
    const { provider } = await connected({ queryTimeout: 60_000 }, client);
    const mark = client.calls.length;
    const ctx = callContext(2_000);
    const started = Date.now();
    const answer = await provider.execute("watch /app/ --prefix", undefined, ctx);
    const took = Date.now() - started;
    const [sent] = client.calls.slice(mark);
    expect(sent?.method).toBe("watch");
    // The watch's own gRPC deadline is the call's, and the window closed a second before it.
    expect(optionsOf(sent?.args ?? []).deadline).toBe(ctx.deadline);
    expect(took).toBeLessThan(2_000);
    expect(answer.warnings.map((warning) => warning.message)).toEqual([
      "Watched /app/ (prefix) for 1 s: no event. The window was capped at 1 s by the time Studio gives this command (2 s); raise Query Timeout in the connection to watch longer.",
    ]);
    // A typed window past the cap is refused before any request, naming the cap the call's time sets.
    const typed = await rejection(
      provider.execute("watch /app/ --prefix --command-timeout=1500ms", undefined, callContext(2_000)),
    );
    expect((typed as Error).message).toBe(
      "--command-timeout sets the watch window, which is at most 1 s for this command, the time Studio gives it less the time a watch needs to return its events: lower it, or raise Query Timeout in the connection's settings.",
    );
    expect(client.calls.length).toBe(mark + 1);
  });

  test("a --command-timeout is the command's own deadline, which the record's timer keeps (spec 5.1.2)", async () => {
    // A read that answers only when its signal aborts, so only the command's deadline ends it.
    const client = etcdClient({
      range: (_request, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(toEtcdError(signal.reason, signal)), { once: true });
        }),
    });
    const { provider } = await connected(CONNECTION, client);
    const failure = (await rejection(provider.query("get /app/cfg --command-timeout=40ms"))) as Error;
    expect(failure).toBeInstanceOf(TimeoutError);
    expect(failure.message).toBe("The get reached its deadline of 40 ms. (--command-timeout reached)");
  });

  test("the deadline of a command that answers first is cleared with it", async () => {
    const set = spyOn(globalThis, "setTimeout");
    const cleared = spyOn(globalThis, "clearTimeout");
    try {
      const { provider } = await connected(CONNECTION, etcdClient());
      expect((await provider.query("get /app/cfg --command-timeout=3s")).rowCount).toBe(1);
      const deadline = set.mock.calls.findIndex((call) => call[1] === 3_000);
      expect(deadline).toBeGreaterThanOrEqual(0);
      const timer: unknown = set.mock.results[deadline]?.value;
      expect(cleared.mock.calls.some((call) => call[0] === timer)).toBe(true);
    } finally {
      set.mockRestore();
      cleared.mockRestore();
    }
  });

  test("a read answers what the command modules answer, with the same calls", async () => {
    const client = etcdClient();
    const { provider } = await connected(CONNECTION, client);
    const twin = etcdClient();
    const mark = client.calls.length;
    const answer = await provider.execute("get /app/ --prefix --limit=2");
    const parsed = parseEtcdCommand("get /app/ --prefix --limit=2", LIMITS);
    if (!parsed.ok) throw new Error(parsed.refusal.message);
    const context = contextFor(CONNECTION);
    const outcome = await executeCommand(twin, parsed.parsed, {
      bounds: { ...ETCD_READ_BOUNDS, rowLimit: ROW_LIMIT, callTimeMs: QUERY_TIMEOUT },
      signal: context.signal,
      deadline: context.deadline,
      endpoint: "etcd.test:2379",
      now: CLOCK.now,
      setTimer: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      errors: context.errors,
      onWriteSent: () => {},
    });
    const expected = commandResult(outcome, { executionTime: 0, cellLimit: ETCD_READ_BOUNDS.cellLimit });
    const result = await provider.query("get /app/ --prefix --limit=2");
    expect({ ...result, executionTime: 0 }).toEqual({ ...expected, fields: [...expected.fields], executionTime: 0 });
    expect(answer.pageApplied).toBe(false);
    expect(callsOf(client, mark).slice(0, callsOf(twin).length)).toEqual(callsOf(twin));
  });

  test("the endpoint an endpoint status names is the configured one, an IPv6 literal in brackets", async () => {
    const byName = await connected(CONNECTION, etcdClient());
    expect((await byName.provider.query("endpoint status")).rows[0]?.endpoint).toBe("etcd.test:2379");
    const byAddress = await connected({ ...CONNECTION, connection: { host: "::1", port: 12379 } }, etcdClient());
    expect((await byAddress.provider.query("endpoint status")).rows[0]?.endpoint).toBe("[::1]:12379");
  });

  test.each([
    ["a seed", { ...CONNECTION, seedId: "prod" }, READ_ONLY_CONNECTION, "seed"],
    ["a connection of the user's own", CONNECTION, READ_ONLY_CONNECTION, "connection"],
    [
      "an execution profile (spec E12's operations profile among them)",
      CONNECTION,
      AGENT_METADATA,
      "execution-profile",
    ],
    [
      "a connection and a profile both, which the connection's own sentence names",
      CONNECTION,
      { ...AGENT_METADATA, refuseWrites: true },
      "connection",
    ],
  ] as const)(
    "read-only through %s: every write is refused before any request (spec E6)",
    async (_label, opening, policy, source) => {
      const client = etcdClient({ ...MAINTENANCE, txn: committed });
      const { provider } = await connected(opening, client, policy);
      // A plan a read-write session built, which the read-only one is then handed.
      const plan = await sealedPlan(etcdClient({ txn: committed }));
      const mark = client.calls.length;
      const sentence = readOnlySentence(source);
      // An execution profile's session is agent mode's, whose editor command path is refused whatever it holds.
      const agentMode = policy.readOnly;
      const writes = ["put /app/cfg value", "del /app/ --prefix", "lease grant 60", "lease revoke 694d8147df1dc4c8"];
      const commandRefusals = await Promise.all(writes.map((text) => rejection(provider.query(text))));
      expect(commandRefusals).toEqual(
        writes.map(() => (agentMode ? new RefusedBeforeSendError(AGENT_SURFACE_REFUSED) : new QueryError(sentence))),
      );
      // An edit and each maintenance operation are refused the same way, through the surface's context.
      const maintenance = await Promise.all(OPERATIONS.map((type) => rejection(provider.runMaintenance(type))));
      expect(maintenance).toEqual(OPERATIONS.map(() => new QueryError(sentence)));
      const refusal = { refusal: "privilege", sentence, at: { within: "none" } } as const;
      expect(await provider.buildObjectEdit(REQUEST)).toEqual({ built: false, refusal });
      expect(await provider.applyObjectEdit(plan)).toEqual({ outcome: "refused", refusal });
      expect(client.calls.length).toBe(mark);
      // A read still runs on an editor session, and is refused with no request on an agent-mode one.
      if (agentMode) {
        expect(await rejection(provider.query("get /app/cfg"))).toEqual(
          new RefusedBeforeSendError(AGENT_SURFACE_REFUSED),
        );
        expect(client.calls.length).toBe(mark);
      } else {
        expect((await provider.query("get /app/cfg")).rowCount).toBe(1);
      }
    },
  );

  test("a read-only reader's value edit is refused before any request, the auth store's revision unread (spec 4.5, E6)", async () => {
    const client = readerClient();
    const { provider } = await connected(PASSWORD_CONNECTION, client, READ_ONLY_CONNECTION);
    const mark = client.calls.length;
    expect(await provider.buildObjectEdit(REQUEST)).toEqual({
      built: false,
      refusal: { refusal: "privilege", sentence: readOnlySentence("connection"), at: { within: "none" } },
    });
    expect(client.calls.length).toBe(mark);
  });

  test("a read etcd refuses names what the reader may read (spec 5.6, 4.7)", async () => {
    const { provider } = await connected(PASSWORD_CONNECTION, readerClient());
    const failure = (await rejection(provider.query("get /secret/x"))) as Error;
    expect(failure).toBeInstanceOf(QueryError);
    expect(failure.message).toContain(
      `etcd user reader may read: ${describeScope(readableScope(READER_PERMISSIONS))}.`,
    );
  });

  test("with authentication off, or as root, a refusal carries no list of what may be read", async () => {
    // etcd's refusal in the table's words, and nothing after it: no user's ranges to name.
    const bare =
      "etcd refused the get on /a: this connection's etcd user is not granted all of it. (etcd: permission denied)";
    const message = async (provider: ReturnType<typeof servedProvider>) =>
      ((await rejection(provider.query("get /a"))) as Error).message;
    const off = await connected(CONNECTION, etcdClient({ range: async () => Promise.reject(denied()) }));
    expect(await message(off.provider)).toBe(bare);
    const root = await connected(
      PASSWORD_CONNECTION,
      readerClient({ userGet: async () => ["root"], range: async () => Promise.reject(denied()) }),
    );
    expect(await message(root.provider)).toBe(bare);
    const refused = await connected(
      PASSWORD_CONNECTION,
      readerClient({
        roleGet: async () => {
          throw denied();
        },
        range: async () => Promise.reject(denied()),
      }),
    );
    expect(await message(refused.provider)).toBe(bare);
  });
});

describe("cancel (spec 5.5)", () => {
  /** A read that answers only when its signal aborts, as grpc-js answers a cancelled call. */
  const hangingRange =
    (): EtcdClient["range"] =>
    (_request, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(toEtcdError(signal.reason, signal)), { once: true });
      });

  test("answers false when nothing runs under the id", async () => {
    const { provider } = await connected(CONNECTION, etcdClient());
    expect(await provider.cancelQuery("nothing")).toBe(false);
  });

  test("stops a read in flight and answers true; the read is the cancel the editor reads as its own", async () => {
    const client = etcdClient({ range: hangingRange() });
    const { provider } = await connected(CONNECTION, client);
    const running = rejection(provider.query("get /app/ --prefix", "q-read"));
    await until(() => client.calls.some((call) => call.method === "range"));
    expect(await provider.cancelQuery("q-read")).toBe(true);
    expect(await running).toBeInstanceOf(QueryCancelledError);
    expect(await provider.cancelQuery("q-read")).toBe(false);
  });

  test("answers false for a write already sent, which then finishes", async () => {
    let release: (() => void) | undefined;
    const client = etcdClient({
      txn: () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              header: KEY_SPACE_HEADER,
              succeeded: true,
              responses: [{ op: "put", response: { header: KEY_SPACE_HEADER } }],
            });
        }),
    });
    const { provider } = await connected(CONNECTION, client);
    const running = provider.query("put /app/new value", "q-put");
    await until(() => release !== undefined);
    expect(await provider.cancelQuery("q-put")).toBe(false);
    release?.();
    expect((await running).rowCount).toBeGreaterThan(0);
  });

  test("a query with no id cannot be cancelled, and an id a later query reuses stays that query's", async () => {
    // Each read waits until the test answers it, or until its signal aborts.
    const answer: Array<() => void> = [];
    const client = etcdClient({
      range: (_request, { signal }) =>
        new Promise((resolve, reject) => {
          answer.push(() => resolve({ header: KEY_SPACE_HEADER, kvs: [], more: false, count: "0" }));
          signal.addEventListener("abort", () => reject(toEtcdError(signal.reason, signal)), { once: true });
        }),
    });
    const { provider } = await connected(CONNECTION, client);
    const unnamed = provider.query("get /app/ --prefix");
    const first = provider.query("get /app/ --prefix", "q");
    const second = rejection(provider.query("get /config/ --prefix", "q"));
    await until(() => answer.length === 3);
    // The first query under the id ends while the second, which took the id over, still runs.
    answer[1]?.();
    expect((await first).rowCount).toBe(0);
    expect(await provider.cancelQuery("q")).toBe(true);
    expect(await second).toBeInstanceOf(QueryCancelledError);
    expect(await provider.cancelQuery("q")).toBe(false);
    answer[0]?.();
    expect((await unnamed).rowCount).toBe(0);
  });
});

/**
 * etcd's record, end to end over the real adapter and the recorded wire (#1089, spec 10, gate 1).
 *
 * The real adapter (`grpc-client.ts`), the real connect sequence, object surface, command run, monitoring reads and
 * error table all run, served as Studio's host reaches them (tests/helpers/served.ts); only the server is fake. The fake
 * is the recorded transport of tests/helpers/fixtures.ts, handed to the record through its `transport` seam, so every
 * call the composition makes goes through the adapter's request building, decoding, token renewal and error
 * translation and is answered from what etcd answered live. Every capture set the package holds is replayed through the
 * record here: the four services' (`etcd`, `etcd-cluster`, `etcd-auth`, `etcd-auth-password`) over the recorded
 * cluster of tests/helpers/runs.ts, which says what it builds from a capture rather than reads from one, the transport
 * captures at the open, and the two v3.7.2 sets (`agent-boundary`, `mcp-scope`) through the agent's open and read.
 * `mock.module()` is not used.
 *
 * The answers were captured by Studio's live evidence harness from `gcr.io/etcd-development/etcd:v3.7.2`
 * (`sha256:7c6c239825d00e3f6328a69caafd54be92063acf0c2ce78b8394699f52b75dc3`), the build every etcd service of Studio's
 * compose file pins: `etcd` (one member, plaintext, RBAC off), `etcd-cluster` (three members), `etcd-auth` (TLS with
 * `--client-cert-auth`, RBAC on) and `etcd-auth-password` (TLS, RBAC on, password sign-in). tests/fixtures/etcd/README.md
 * lists each capture with its member id and date, and a test below holds every capture this file reads to that digest.
 *
 * Studio's own checks over a served engine (the object-surface conformance, the tree the Studio draws, the agent's
 * grounding capture and its packing) run against the served package once Studio serves it; the titles here hold the
 * record's half of each, what it answers and what it sends.
 *
 * A section number below, "spec 4.7" for example, is a section of #1089's design.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ETCD_PROOF_SENTENCES } from "../../src/agent-read-only-proof";
import type { EtcdClient, EtcdPermission } from "../../src/client";
import { grpcWireTransport } from "../../src/grpc-client";
import { groupLabel, prefixGroups } from "../../src/keys";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  ExecutionProfileError,
  QueryCancelledError,
  QueryError,
} from "../../src/kinds";
import type { EtcdWire } from "../../src/provider";
import type { EtcdAgentBudget } from "../../src/read-only-budget";
import * as realWire from "../../src/wire";
import {
  type CapturedAnswer,
  capturedAlarms,
  capturedClient,
  capturedError,
  capturedMembers,
  capturedPermissions,
  capturedStatus,
  ETCD_AGENT_PRINCIPALS,
  principalCapture,
} from "../helpers/agent";
import { createFakeEtcdClient } from "../helpers/fake-client";
import { etcdCapture, etcdFixture } from "../helpers/fixtures";
import {
  ALL,
  always,
  clusterWire,
  connected,
  ETCD,
  FULL_READS,
  intervalOf,
  overWire,
  READER,
  READER_PASSWORD,
  readerMayRead,
  readerWire,
  servedRange,
  VALUE_CAPTURES,
  type WireHeader,
  type WireRange,
  type WireRangeRequest,
} from "../helpers/runs";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  fakeWire,
  type Opening,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";
import { howItFailed } from "../helpers/spawn-outcome";

const IMAGE = "gcr.io/etcd-development/etcd:v3.7.2";
const DIGEST = "sha256:7c6c239825d00e3f6328a69caafd54be92063acf0c2ce78b8394699f52b75dc3";

const KEY_NAMES_WITHHELD =
  "Agent mode on etcd reads metadata only, and key names count as stored values, so no key, key prefix or key range is listed to it.";

const failure = (pending: Promise<unknown>): Promise<Error> => rejection(pending) as Promise<Error>;

/** A self-signed certificate for `subject`, made with openssl and never written into the repository. */
function selfSigned(subject: string): { readonly cert: string; readonly key: string } {
  const dir = mkdtempSync(join(tmpdir(), "etcd-integration-cert-"));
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
    if (made.exitCode !== 0)
      throw new Error(`openssl ${howItFailed(made)} and made no test certificate: ${made.stderr.toString()}`);
    return { cert: readFileSync(join(dir, "cert.pem"), "utf8"), key: readFileSync(join(dir, "key.pem"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The groups spec 4.1's rule makes of the seeded keys: the walk's oracle, in sorted order. */
const SEEDED_GROUPS = prefixGroups(ALL.kvs.map((kv) => kv.key))
  .groups.map(groupLabel)
  .sort();

const USERS = etcdFixture<{ readonly users: readonly string[] }>("etcd-auth/user-list").users;
const ROLES = etcdFixture<{ readonly roles: readonly string[] }>("etcd-auth/role-list").roles;
const MEMBERS = etcdFixture<{ readonly members: readonly unknown[] }>("etcd/member-list-serializable").members;

/** Every key of the seeded key space that is text, as a name the agent or the tree might be handed. */
const KEY_TEXTS = ALL.kvs.map((kv) => kv.key.toString("utf8")).filter((text) => !text.includes("\uFFFD"));

// ============================================================================
// The captures
// ============================================================================

describe("the captures this file reads", () => {
  const READ = [
    "etcd/range-keys-only-all",
    ...VALUE_CAPTURES,
    "etcd/lease-leases",
    "etcd/lease-time-to-live-keys",
    "etcd/member-list-serializable",
    "etcd/status",
    "etcd/auth-status-off",
    "etcd/alarm-list-none",
    "etcd/error-authenticate-not-enabled",
    "etcd-cluster/error-no-leader",
    "etcd-cluster/status-no-leader",
    "etcd-auth/auth-status-on",
    "etcd-auth/user-list",
    "etcd-auth/role-list",
    "etcd-auth/user-get-reader",
    "etcd-auth/user-get-cert-only",
    "etcd-auth/role-get-reader",
    "etcd-auth/error-permission-denied",
    "etcd-auth/error-permission-denied-user-list",
    "etcd-auth/error-permission-denied-role-list",
    "etcd-auth/error-permission-denied-lease-leases",
    "etcd-auth/error-user-name-not-found",
    "etcd-auth-password/authenticate",
    "etcd-auth-password/status",
    "etcd-auth-password/error-authenticate-wrong-password",
    "etcd-auth-password/error-auth-revision-old",
    "etcd-auth-password/error-user-name-empty-certificate",
  ];

  test.each(READ)("%s was answered by the pinned build", (name) => {
    expect(etcdCapture(name).$captured).toMatchObject({ image: IMAGE, digest: DIGEST });
  });

  test("the one keys-only capture holds the whole seeded key space", () => {
    expect(ALL.more).toBe(false);
    expect(ALL.kvs).toHaveLength(Number(ALL.count));
  });

  test.each(["etcd/range-keys-only-all", ...VALUE_CAPTURES])(
    "the served key space answers the request of %s as etcd answered it",
    (name) => {
      const capture = etcdCapture(name);
      expect(servedRange()(capture.$captured.request)).toEqual(capture.payload as WireRange);
    },
  );

  test("a full read over the real adapter carries the lease etcd's full read of the key answered (spec 5.2)", async () => {
    const provider = await connected(ETCD, clusterWire());
    const result = await provider.query("get /registry/events/ --prefix");
    // 694d8147df1dc4c9 is the held lease in hex, the lease etcd/range-prefix-registry holds for the key.
    expect(result.rows.map((row) => [row.key, row.lease])).toEqual([
      ["/registry/events/default/nginx.1", "694d8147df1dc4c9"],
    ]);
    await provider.disconnect();
  });

  test("the reader's grants this file checks are the captured role's", () => {
    const role = etcdFixture<{ readonly perm: ReadonlyArray<{ permType: string; key: Buffer; range_end: Buffer }> }>(
      "etcd-auth/role-get-reader",
    );
    expect(role.perm.map((perm) => [perm.permType, perm.key.toString(), perm.range_end.toString()])).toEqual([
      ["READ", "/app/", "/app0"],
      ["READ", "/config/a", ""],
    ]);
  });

  test("the served key space holds the secret and the envelopes E9 greps for (the grep's control)", () => {
    const servedBytes = Buffer.concat([...FULL_READS.values()].map((read) => read.kv.value));
    expect(servedBytes.includes("libredb-fixture-secret")).toBe(true);
    expect(servedBytes.includes("bGlicmVkYi1maXh0dXJlLXNlY3JldA")).toBe(true);
    expect(servedBytes.includes(Buffer.from("k8s\u0000"))).toBe(true);
    expect(servedBytes.includes("k8s:enc:")).toBe(true);
  });
});

// ============================================================================
// Connect and disconnect (spec 6.1, 4.7, E16)
// ============================================================================

describe("connect, on one channel (spec 6.1, E16)", () => {
  test("with authentication off: AuthStatus and Status on one channel, closed by disconnect", async () => {
    const wire = clusterWire();
    const provider = await connected(ETCD, wire);
    expect(wire.opened).toHaveLength(1);
    expect(wire.calls.map((call) => call.rpc)).toEqual(["Auth/AuthStatus", "Maintenance/Status"]);
    await provider.disconnect();
    expect(wire.closes).toBe(1);
    await provider.connect();
    expect(wire.opened).toHaveLength(2);
    await provider.disconnect();
  });

  test("as the reader: the sign-in, Status, AuthStatus and the reader's grants, every call after the sign-in with its token", async () => {
    const wire = readerWire();
    const provider = await connected(READER, wire);
    expect(wire.calls.map((call) => call.rpc)).toEqual([
      "Auth/Authenticate",
      "Maintenance/Status",
      "Auth/AuthStatus",
      "Auth/UserGet",
      "Auth/RoleGet",
    ]);
    expect(wire.calls.slice(1).every((call) => call.metadata.token === "<token>")).toBe(true);
    await provider.disconnect();
  });

  test("a member that lost its leader fails the connect at once, and the channel is closed (spec 4.7)", async () => {
    const wire = clusterWire({ "Auth/AuthStatus": [{ fixture: "etcd-cluster/error-no-leader" }] });
    const provider = overWire(ETCD, wire);
    const refused = await failure(provider.connect());
    expect(refused).toBeInstanceOf(ConnectionError);
    expect(refused.message).toContain("the cluster has lost quorum, so nothing was applied");
    expect(refused.message).toContain("(etcd: no leader)");
    expect(wire.closes).toBe(1);
    expect(provider.isConnected()).toBe(false);
  });

  test("a Status that names no leader fails the connect too", async () => {
    const wire = clusterWire({ "Maintenance/Status": [{ fixture: "etcd-cluster/status-no-leader" }] });
    expect(await failure(overWire(ETCD, wire).connect())).toBeInstanceOf(ConnectionError);
    expect(wire.closes).toBe(1);
  });

  test("step 1 on an etcd whose authentication is off refuses the password, in etcd's words after the record's", async () => {
    const wire = readerWire({ "Auth/Authenticate": [{ fixture: "etcd/error-authenticate-not-enabled" }] });
    const refused = await failure(overWire(READER, wire).connect());
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect(refused.message).toBe(
      "Authentication is not enabled on this etcd, so the User and Password would not be used. Clear them to connect. (etcd: authentication is not enabled)",
    );
    expect(refused.message).not.toContain(READER_PASSWORD);
    expect(wire.closes).toBe(1);
  });

  test("step 1 with a wrong password is the sign-in's refusal", async () => {
    const wire = readerWire({
      "Auth/Authenticate": [{ fixture: "etcd-auth-password/error-authenticate-wrong-password" }],
    });
    const refused = await failure(overWire(READER, wire).connect());
    expect(refused).toBeInstanceOf(AuthenticationError);
    expect(refused.message).not.toContain(READER_PASSWORD);
  });

  test("step 3: authentication on and no credential is refused after AuthStatus alone", async () => {
    const wire = readerWire();
    const provider = overWire({ ...ETCD, tls: { mode: "require" } }, wire);
    expect((await failure(provider.connect())).message).toBe(
      "This etcd has authentication enabled. Enter a User and Password, or add a client certificate under SSL / TLS whose Common Name is an etcd user.",
    );
    expect(wire.calls.map((call) => call.rpc)).toEqual(["Auth/AuthStatus"]);
  });

  test("step 4: a certificate whose Common Name etcd does not know is named", async () => {
    const certificate = selfSigned("/CN=unknown-user");
    const wire = readerWire({ "Auth/UserGet": [{ fixture: "etcd-auth/error-user-name-not-found" }] });
    const provider = overWire(
      { ...ETCD, tls: { mode: "require", clientCert: certificate.cert, clientKey: certificate.key } },
      wire,
    );
    expect((await failure(provider.connect())).message).toBe(
      'The client certificate\'s Common Name "unknown-user" is not an etcd user. (etcd: user name not found)',
    );
    expect(wire.calls.map((call) => call.rpc)).toEqual(["Auth/AuthStatus", "Auth/UserGet"]);
  });

  test("step 4: an etcd that did not read the certificate is told to run with --client-cert-auth", async () => {
    const certificate = selfSigned("/CN=cert-only");
    const wire = readerWire({
      "Auth/UserGet": [{ fixture: "etcd-auth-password/error-user-name-empty-certificate" }],
    });
    const provider = overWire(
      { ...ETCD, tls: { mode: "require", clientCert: certificate.cert, clientKey: certificate.key } },
      wire,
    );
    expect((await failure(provider.connect())).message).toBe(
      "etcd did not read the client certificate: the server must run with --client-cert-auth. (etcd: user name is empty)",
    );
  });
});

// ============================================================================
// The object surface (spec 4, gate 1)
// ============================================================================

describe("the object surface (spec 4, gate 1)", () => {
  test.each([
    ["/values/empty", "The value is empty (0 bytes).", 0],
    ["/values/whitespace", "The value holds only whitespace (5 bytes).", 5],
  ] as const)(
    "the Source tab of the seeded %s is the refusal naming the fact, with value_bytes in Part 2 (spec 4.4, R12 CIC-16)",
    async (key, sentence, bytes) => {
      const provider = await connected(ETCD, clusterWire());
      const [value, metadata] = (await provider.readObjectSource([key], "key")).parts;
      expect(value).toEqual({ id: "value", label: "Value", unavailable: sentence });
      expect(JSON.parse((metadata as { readonly text: string }).text).value_bytes).toBe(bytes);
      await provider.disconnect();
    },
  );

  test("lists the groups spec 4.1's rule makes of the seeded keys, and no key name", async () => {
    const provider = await connected(ETCD, clusterWire());
    const groups = (await provider.listObjects([], "prefix")).map((group) => group.name).sort();
    expect(groups).toEqual(SEEDED_GROUPS);
    const keys = new Set(KEY_TEXTS);
    expect(groups.filter((group) => keys.has(group))).toEqual([]);
  });

  test("counts every kind the tree draws a folder for: the groups, the members, the one lease, the users and the roles (spec 3.4, 4.1)", async () => {
    const provider = await connected(ETCD, clusterWire());
    const counts = await provider.countObjects([]);
    expect(Object.keys(counts).sort()).toEqual(["lease", "member", "prefix", "role", "user"]);
    expect(counts).toEqual({
      prefix: { count: SEEDED_GROUPS.length },
      member: { count: MEMBERS.length },
      lease: { count: 1 },
      user: { count: USERS.length },
      role: { count: ROLES.length },
    });
  });
});

// ============================================================================
// E9 and E13
// ============================================================================

describe("E9: no withheld value leaves any surface", () => {
  test("every serialised answer over the Kubernetes-shaped keys holds neither the secret nor an envelope's bytes", async () => {
    const provider = await connected(ETCD, clusterWire());
    const answers = await Promise.all([
      provider.query("get /registry/ --prefix"),
      provider.query("get registry/ --prefix"),
      provider.query("get /tenant-a/ --prefix"),
      provider.readObjectSource(["/registry/secrets/default/db-creds"], "key"),
      provider.readObjectSource(["registry/secrets/default/legacy"], "key"),
      provider.readObjectSource(["/registry/pods/default/nginx"], "key"),
      provider.readObjectSource(["/registry/configmaps/default/encrypted"], "key"),
      provider.readObjectSource(["/tenant-a/configmaps/default/cm"], "key"),
      provider.scanKeysPage({ cursor: "0", count: 100, pattern: "/registry/" }),
      provider.listObjects([], "prefix"),
      provider.describeObjects([], "prefix"),
      provider.countObjects([]),
      provider.getOverview(),
      provider.getTableStats(),
    ]);
    const serialised = JSON.stringify(answers);
    for (const marker of [
      "libredb-fixture-secret",
      "bGlicmVkYi1maXh0dXJlLXNlY3JldA",
      "k8s\\u0000",
      "azhzAA",
      "k8s:enc:",
      "azhzOmVu",
    ]) {
      expect({ marker, found: serialised.includes(marker) }).toEqual({ marker, found: false });
    }
  });
});

describe("E13: key names stay in the Keys panel and the Source tab", () => {
  test("as the reader granted one key, that key's name is only in readRanges, never in a group's name or count", async () => {
    const provider = await connected(READER, readerWire());
    const groups = await provider.listObjects([], "prefix");
    expect(groups.find((group) => group.name === "/config/*")?.readRanges).toEqual([{ key: "/config/a" }]);
    const withoutRanges = JSON.stringify(groups, (key, value: unknown) => (key === "readRanges" ? undefined : value));
    expect(withoutRanges).not.toContain("/config/a");
    expect(JSON.stringify(await provider.countObjects([]))).not.toContain("/config/a");
  });

  test("as the reader granted one key, once an admin revokes its prefix grant, the next walk reads the grants again and lists what remains, and asks etcd nothing of the revoked prefix", async () => {
    // BUILT as etcd records a revoke, which commits a new auth revision: AuthStatus answers etcd-auth/auth-status-on
    // with only its authRevision raised by one, RoleGet answers etcd-auth/role-get-reader without its /app/
    // permission, and a Range of /app/ meets the captured refusal, since etcd checks the grants as they stand.
    let revoked = false;
    const appRevoked = (request: WireRangeRequest) =>
      readerMayRead(request) && !(revoked && intervalOf(request).start.toString().startsWith("/app/"));
    const status = etcdFixture<{ readonly authRevision: string }>("etcd-auth/auth-status-on");
    const role = etcdFixture<{ readonly perm: ReadonlyArray<{ readonly key: Buffer }> }>("etcd-auth/role-get-reader");
    const wire = readerWire({
      "KV/Range": always(servedRange(appRevoked)),
      "Auth/AuthStatus": always(() =>
        revoked ? { ...status, authRevision: String(BigInt(status.authRevision) + BigInt(1)) } : status,
      ),
      "Auth/RoleGet": always(() =>
        revoked ? { ...role, perm: role.perm.filter((perm) => !perm.key.toString().startsWith("/app/")) } : role,
      ),
    });
    const provider = await connected(READER, wire);
    revoked = true;
    const revokedAt = wire.calls.length;
    // Every walk reads AuthStatus first, so the moved revision has the grants read again before any key (spec 4.7).
    const groups = await provider.listObjects([], "prefix");
    expect(groups.map((group) => group.name)).toEqual(["/config/*"]);
    expect((await provider.countObjects([])).prefix).toMatchObject({ count: 1 });
    // The agent's inspect_operations reads the Tables panel's statistics.
    const stats = await provider.getTableStats();
    expect(stats.map((stat) => [stat.tableName, stat.rowCount])).toEqual([["/config/*", 1]]);
    // The first walk after the revoke read the grants again, and no read asked etcd for the revoked prefix.
    const after = wire.calls.slice(revokedAt);
    expect(after.filter((call) => call.rpc === "Auth/RoleGet")).toHaveLength(1);
    const asked = after.filter((call) => call.rpc === "KV/Range");
    expect(asked.length).toBeGreaterThan(0);
    for (const call of asked) {
      expect(Buffer.from((call.request as WireRangeRequest).key ?? new Uint8Array()).toString()).not.toStartWith(
        "/app/",
      );
    }
  });
});

// ============================================================================
// Agent mode and a user who is not root (spec 4.3, 4.7)
// ============================================================================

describe("agent mode over the real adapter: metadata only", () => {
  test("the operations profile's handle counts the key-prefix folder as withheld with its reason, and sends no key read for it", async () => {
    const wire = clusterWire();
    const provider = await connected({ ...ETCD, policy: AGENT_METADATA }, wire);
    const mark = wire.calls.length;
    const counts = await provider.countObjects([]);
    expect(counts.prefix).toEqual({ unavailable: KEY_NAMES_WITHHELD });
    expect(counts.member).toEqual({ count: MEMBERS.length });
    expect(await provider.listObjects([], "prefix")).toEqual([]);
    expect((await provider.describeObjects([], "prefix")).details).toEqual([]);
    expect(wire.calls.slice(mark).filter((call) => call.rpc === "KV/Range")).toEqual([]);
    await provider.disconnect();
  });

  test("the operations profile's handle names no group and no key in anything it answers, and refuses the table statistics", async () => {
    const provider = await connected({ ...ETCD, policy: AGENT_METADATA }, clusterWire());
    const answered = JSON.stringify(
      await Promise.all([
        provider.countObjects([]),
        provider.listObjects([], "prefix"),
        provider.listObjects([], "member"),
        provider.listObjects([], "lease"),
        provider.getHealth(),
        provider.getStorageStats(),
      ]),
    );
    for (const group of SEEDED_GROUPS)
      expect({ group, found: answered.includes(group) }).toEqual({ group, found: false });
    for (const text of KEY_TEXTS) {
      // `plain` is a word prose may hold, so it is looked for as the JSON string a name would be.
      const needle = text === "plain" ? JSON.stringify(text) : text;
      expect({ key: text, found: answered.includes(needle) }).toEqual({ key: text, found: false });
    }
    expect((await failure(provider.getTableStats())).message).toContain("key names count as stored values");
    await provider.disconnect();
  });
});

describe("the reader of spec 9 (spec 4.3, 4.7)", () => {
  test("counts its groups over its two ranges, names no range, and says which three kinds it may not list", async () => {
    const provider = await connected(READER, readerWire());
    const counts = await provider.countObjects([]);
    expect(counts.prefix).toEqual({ count: 3, sampledFrom: "the 2 ranges etcd user reader may read" });
    expect(counts.member).toEqual({ count: 1 });
    expect(counts.user).toEqual({
      unavailable: "Listing users needs the etcd root role, which reader does not hold (etcd: permission denied)",
    });
    expect(counts.role).toEqual({
      unavailable: "Listing roles needs the etcd root role, which reader does not hold (etcd: permission denied)",
    });
    expect(counts.lease).toEqual({
      unavailable: "Listing leases needs READ on every leased key in the cluster (etcd: permission denied)",
    });
  });

  test("a refused listing is etcd's refusal, never an empty folder", async () => {
    const provider = await connected(READER, readerWire());
    const refusals = await Promise.all(
      ["user", "role", "lease"].map((kind) => failure(provider.listObjects([], kind))),
    );
    for (const refused of refusals) expect(refused).toBeInstanceOf(QueryError);
  });

  test("a typed read outside the grants carries what the reader may read (spec 5.6)", async () => {
    const provider = await connected(READER, readerWire());
    const refused = await failure(provider.query("get /feature-flag"));
    expect(refused).toBeInstanceOf(QueryError);
    expect(refused.message).toContain("etcd user reader may read: ");
    expect(refused.message).toContain("(etcd: permission denied)");
  });

  test("a renewal on the stale auth revision narrows the next walk to the grants read again (R13 D10)", async () => {
    const narrowed = () => {
      const role = etcdFixture<{ readonly header: WireHeader; readonly perm: ReadonlyArray<{ readonly key: Buffer }> }>(
        "etcd-auth/role-get-reader",
      );
      return { ...role, perm: role.perm.filter((perm) => perm.key.toString() === "/config/a") };
    };
    const wire = readerWire({
      "KV/Range": [{ fixture: "etcd-auth-password/error-auth-revision-old" }, ...always(servedRange(readerMayRead))],
      "Auth/RoleGet": [{ fixture: "etcd-auth/role-get-reader" }, ...always(narrowed)],
    });
    const provider = await connected(READER, wire);
    // The first Range meets "revision of auth store is old": the adapter signs in again, retries it, and reports the
    // change through the client's hook.
    expect((await provider.query("get /app/cfg")).rowCount).toBe(1);
    const renewed = wire.calls.findIndex((call, index) => index > 5 && call.rpc === "Auth/Authenticate");
    expect(renewed).toBeGreaterThan(5);
    const counts = await provider.countObjects([]);
    expect(counts.prefix).toMatchObject({ count: 1 });
    const reread = wire.calls.map((call) => call.rpc).lastIndexOf("Auth/RoleGet");
    expect(reread).toBeGreaterThan(renewed);
    const walked = wire.calls.slice(reread + 1).filter((call) => call.rpc === "KV/Range");
    expect(walked.length).toBeGreaterThan(0);
    for (const call of walked) {
      expect(Buffer.from((call.request as WireRangeRequest).key ?? new Uint8Array()).toString()).toStartWith(
        "/config/a",
      );
    }
  });
});

// ============================================================================
// E1 and E2 before any socket (spec 3.1)
// ============================================================================

describe("E1 and E2 refuse before the client is built and before any socket (spec 3.1, E1, E2)", () => {
  /** Long enough that every call has whole seconds left, so a refusal below is the rule's and never the time's. */
  const QUERY_TIMEOUT = 1_500;

  /** A local listener that counts every connection it accepts and answers none. */
  async function listener() {
    let accepts = 0;
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      accepts += 1;
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as net.AddressInfo;
    return {
      port,
      accepts: () => accepts,
      close: () =>
        new Promise<void>((resolve) => {
          for (const socket of sockets) socket.destroy();
          server.close(() => resolve());
        }),
    };
  }

  /** The record over the real wire and the real gRPC transport, counting the clients the wire builds. */
  function real(opening: Opening) {
    let built = 0;
    const wire: EtcdWire = {
      ...realWire,
      createGrpcEtcdClient: (options, hooks, transport) => {
        built += 1;
        return realWire.createGrpcEtcdClient(options, hooks, transport);
      },
    };
    const provider = servedProvider(
      { ...opening, queryTimeout: QUERY_TIMEOUT },
      served({ loadWire: async () => wire }),
    );
    return { provider, clientsBuilt: () => built };
  }

  test("E1: a host carrying the port is refused, with no client built and no accept", async () => {
    const local = await listener();
    try {
      const { provider, clientsBuilt } = real({ connection: { host: `127.0.0.1:${local.port}`, port: local.port } });
      const refused = await failure(provider.connect());
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect(refused.message).toBe(
        "Host takes a name or address only; put the port in Port and choose TLS under SSL / TLS.",
      );
      expect(refused.message).not.toContain(String(local.port));
      expect(clientsBuilt()).toBe(0);
      expect(local.accepts()).toBe(0);
    } finally {
      await local.close();
    }
  });

  test("E2: a password with TLS off is refused, echoed nowhere, with no client built and no accept", async () => {
    const local = await listener();
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { provider, clientsBuilt } = real({
        connection: { ...READER.connection, host: "127.0.0.1", port: local.port },
      });
      const refused = await failure(provider.connect());
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect(refused.message).toBe(
        "A User or Password needs TLS on etcd: choose an SSL mode under SSL / TLS, or clear them. A plaintext etcd with password authentication cannot be connected.",
      );
      expect(refused.message).not.toContain(READER_PASSWORD);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(READER_PASSWORD);
      expect(clientsBuilt()).toBe(0);
      expect(local.accepts()).toBe(0);
    } finally {
      logged.mockRestore();
      await local.close();
    }
  });

  test("the control: an accepted connection dials the listener, which is what the two above would have recorded", async () => {
    const local = await listener();
    const byDefault = await listener();
    try {
      const { provider, clientsBuilt } = real({ connection: { host: "127.0.0.1", port: local.port } });
      // Served with no seams: the record's own wire, the real adapter and transport.
      const defaulted = servedProvider(
        { connection: { host: "127.0.0.1", port: byDefault.port }, queryTimeout: QUERY_TIMEOUT },
        served(),
      );
      // The listeners speak no HTTP/2, so the first call reaches its deadline; the accept is what is measured.
      await Promise.all([failure(provider.connect()), failure(defaulted.connect())]);
      expect(clientsBuilt()).toBe(1);
      expect(local.accepts()).toBeGreaterThan(0);
      expect(byDefault.accepts()).toBeGreaterThan(0);
    } finally {
      await Promise.all([local.close(), byDefault.close()]);
    }
  }, 10_000);
});

// ============================================================================
// A channel that never answers SETTINGS (spec 5.6)
// ============================================================================

describe("a channel that never answers SETTINGS: a call whose time ends before it had a connection never left (spec 5.6)", () => {
  /** The shortest call time that leaves a request a whole second. */
  const CALL_TIME = 1_500;

  /** A local listener that accepts and never writes a byte, so grpc-js never receives the HTTP/2 SETTINGS. */
  async function silentListener() {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as net.AddressInfo;
    return {
      port,
      close: () =>
        new Promise<void>((resolve) => {
          for (const socket of sockets) socket.destroy();
          server.close(() => resolve());
        }),
    };
  }

  /**
   * The record connected through `port`: its connect sequence (AuthStatus, then Status, with authentication off) is
   * answered from the `etcd` captures, and every call after it goes over the real gRPC transport to the silent
   * listener, where it waits for its LB pick. A call ends at its whole-second deadline by whichever fires first,
   * grpc-js's deadline before the pick or the client's own timer that cancels it, and both are a call that never left
   * (errors.test.ts holds each classification). `reached` settles when the first call after the open reaches the real
   * transport, the signal a test that cancels waits on.
   */
  async function connectedOverSilence(port: number, queryTimeout = CALL_TIME) {
    const captured = clusterWire();
    let reachedWire: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      reachedWire = resolve;
    });
    const provider = servedProvider(
      { connection: { host: "127.0.0.1", port }, queryTimeout },
      served({
        transport: (channelOptions) => {
          const recorded = captured.transport(channelOptions);
          const wire = grpcWireTransport(channelOptions);
          const connectStep = (rpc: string) => rpc === "Auth/AuthStatus" || rpc === "Maintenance/Status";
          return {
            unary: (rpc, request, call) => {
              if (connectStep(rpc)) return recorded.unary(rpc, request, call) as never;
              reachedWire();
              return wire.unary(rpc, request, call);
            },
            stream: (rpc, call) => {
              reachedWire();
              return wire.stream(rpc, call);
            },
            close: () => {
              recorded.close();
              wire.close();
            },
          };
        },
      }),
    );
    await provider.connect();
    return { provider, reached };
  }

  const noAnswer = (port: number) =>
    `No etcd answered a plaintext connection at 127.0.0.1:${port}. If this etcd serves TLS (kubeadm and k3s always do), choose an SSL mode under SSL / TLS; otherwise check the host, the port and the tunnel.`;

  test.each([
    ["a typed read", "get /app/cfg"],
    ["a typed write, one DeleteRange", "del /app/ --prefix"],
    ["a keep-alive, a write on a stream", "lease keep-alive --once 694d77aa9e38260f"],
  ])(
    "%s is a failure to connect, never a deadline or a write that may have been applied",
    async (_label, text) => {
      const silent = await silentListener();
      const { provider } = await connectedOverSilence(silent.port);
      try {
        const refused = await failure(provider.query(text));
        expect(refused).toBeInstanceOf(ConnectionError);
        expect(refused.message).toStartWith(noAnswer(silent.port));
      } finally {
        await provider.disconnect();
        await silent.close();
      }
    },
    10_000,
  );

  test("a walk is a failure to connect, never a deadline", async () => {
    const silent = await silentListener();
    const { provider } = await connectedOverSilence(silent.port);
    try {
      const refused = await failure(provider.listObjects([], "prefix"));
      expect(refused).toBeInstanceOf(ConnectionError);
      expect(refused.message).toStartWith(noAnswer(silent.port));
    } finally {
      await provider.disconnect();
      await silent.close();
    }
  }, 10_000);

  test("a typed watch whose window closes before its stream had a connection is a failure to connect, never a quiet window (spec 5.3)", async () => {
    const silent = await silentListener();
    const { provider } = await connectedOverSilence(silent.port, 8_000);
    try {
      const refused = await failure(provider.query("watch /app/ --prefix --command-timeout=1s"));
      expect(refused).toBeInstanceOf(ConnectionError);
      expect(refused.message).toStartWith(noAnswer(silent.port));
    } finally {
      await provider.disconnect();
      await silent.close();
    }
  }, 15_000);

  test("a watch the user cancels while it waits for its connection stays the user's cancel (spec 5.5)", async () => {
    const silent = await silentListener();
    const { provider, reached } = await connectedOverSilence(silent.port, 8_000);
    try {
      const pending = failure(provider.query("watch /app/ --prefix --command-timeout=2s", "watching"));
      await reached;
      expect(await provider.cancelQuery("watching")).toBe(true);
      expect(await pending).toBeInstanceOf(QueryCancelledError);
    } finally {
      await provider.disconnect();
      await silent.close();
    }
  }, 15_000);

  test("a read the user cancels while it waits for its connection stays the user's cancel (spec 5.5)", async () => {
    const silent = await silentListener();
    const { provider, reached } = await connectedOverSilence(silent.port, 8_000);
    try {
      const pending = failure(provider.query("get /app/cfg", "waiting"));
      await reached;
      expect(await provider.cancelQuery("waiting")).toBe(true);
      const cancelled = await pending;
      expect(cancelled).toBeInstanceOf(QueryCancelledError);
      expect(cancelled.message).toBe("The get was cancelled.");
    } finally {
      await provider.disconnect();
      await silent.close();
    }
  }, 15_000);
});

// ============================================================================
// The transport captures and the two v3.7.2 sets, through the record
// ============================================================================

describe("transport: a refused socket at the open, as each runtime raised it", () => {
  test.each(["transport/error-refused.bun", "transport/error-refused.node"])(
    "%s fails the open as a failure to connect, and closes the channel",
    async (fixture) => {
      const wire = clusterWire({ "Auth/AuthStatus": [{ fixture }] });
      const refused = await failure(overWire(ETCD, wire).connect());
      expect(refused).toBeInstanceOf(ConnectionError);
      expect(refused.message).toStartWith("No etcd answered a plaintext connection at 127.0.0.1:2379.");
      expect(wire.calls.map((call) => call.rpc)).toEqual(["Auth/AuthStatus"]);
      expect(wire.closes).toBe(1);
    },
  );
});

describe("v3.7.2/agent-boundary: the record's open under the agent read-only profile, principal by principal", () => {
  test("the record opens for exactly the READ-only principals whose READ does not hold every key, and refuses every other as the profile's", async () => {
    const outcomes: Record<string, string> = {};
    for (const principal of ETCD_AGENT_PRINCIPALS) {
      const capture = principalCapture(principal);
      const client = createFakeEtcdClient({
        ...capturedClient(capture),
        authenticate: async () => {},
        close: async () => {},
      });
      const provider = servedProvider(
        {
          connection: { user: capture.$captured.principal, password: READER_PASSWORD },
          tls: { mode: "require" },
          policy: AGENT_STATEMENTS,
        },
        served({ loadWire: fakeWire(client).loadWire }),
      );
      // oxlint-disable-next-line no-await-in-loop -- one principal at a time, as the captures were taken.
      outcomes[principal] = await provider.connect().then(
        () => "opened",
        (error: unknown) => (error instanceof ExecutionProfileError ? "refused" : String(error)),
      );
    }
    expect(outcomes).toEqual({
      root: "refused",
      "root-role": "refused",
      "reader-all": "refused",
      "reader-range": "opened",
      "readwrite-range": "refused",
      "write-range": "refused",
      "no-roles": "opened",
    });
  });
});

describe("v3.7.2/mcp-scope: what a reader of /app/ reaches through the record's agent read", () => {
  type ScopeCapture = CapturedAnswer & {
    readonly principal: string;
    readonly grants: ReadonlyArray<{
      readonly role: string;
      readonly permissions: ReadonlyArray<{ readonly type: string; readonly key: unknown; readonly end: unknown }>;
    }>;
  };
  const scope = (name: string): ScopeCapture =>
    JSON.parse(
      readFileSync(join(import.meta.dir, "..", "fixtures", "etcd", "v3.7.2", "mcp-scope", `${name}.json`), "utf8"),
    ) as ScopeCapture;
  const answerOf = <T>(name: string): T => {
    const captured = scope(name);
    if (captured.outcome !== "ok") throw new Error(`${name} holds a refusal`);
    return captured.answer as T;
  };
  const BUDGET: EtcdAgentBudget = { maxResultRows: 100, maxResultBytes: 65_536, statementTimeoutMs: 5_000 };
  const encode = (text: unknown) => new TextEncoder().encode((text as { readonly $text: string }).$text);

  /**
   * The reader the captures were taken as, over the record. BUILT: the proof's AuthStatus (authentication on), and its
   * UserGet and RoleGet answered from the grants the capture records the principal was given; every read the
   * principal sent is answered as the server answered it.
   */
  async function reader() {
    const principal = scope("status-reader-app");
    const [grant] = principal.grants;
    if (grant === undefined) throw new Error("the capture names no grant");
    const permissions: EtcdPermission[] = grant.permissions.map((permission) => ({
      type: permission.type.toLowerCase() as EtcdPermission["type"],
      key: encode(permission.key),
      rangeEnd: encode(permission.end),
    }));
    const refusedRange: Record<string, string> = {
      "/registry/secrets/default/present": "secret-present-reader-app",
      "/registry/secrets/default/absent": "secret-absent-reader-app",
      "/other/credential": "outside-reader-app",
    };
    const client = createFakeEtcdClient({
      authenticate: async () => {},
      close: async () => {},
      authStatus: async () => ({ enabled: true, authRevision: "1" }),
      userGet: async () => [grant.role],
      roleGet: async () => permissions,
      status: async () => capturedStatus(answerOf("status-reader-app")),
      memberList: async () => ({
        header: capturedStatus(answerOf("status-reader-app")).header,
        members: capturedMembers(answerOf("member-list-reader-app")),
      }),
      alarmList: async () => capturedAlarms(answerOf("alarm-list-reader-app")),
      leaseLeases: async () => Promise.reject(capturedError(scope("lease-list-reader-app"))),
      range: async (request) => {
        const name = refusedRange[new TextDecoder().decode(request.key)];
        if (name === undefined) throw new Error("the captures hold no such read");
        return Promise.reject(capturedError(scope(name)));
      },
    } satisfies Partial<EtcdClient>);
    const provider = servedProvider(
      {
        connection: { user: principal.principal, password: READER_PASSWORD },
        tls: { mode: "require" },
        policy: AGENT_STATEMENTS,
      },
      served({ loadWire: fakeWire(client).loadWire }),
    );
    await provider.connect();
    return provider;
  }

  test("the cluster's status, alarms and members are answered, a member's addresses counted and never named", async () => {
    const provider = await reader();
    expect((await provider.queryReadOnly("endpoint status", BUDGET)).rowCount).toBe(1);
    expect((await provider.queryReadOnly("alarm list", BUDGET)).rowCount).toBe(0);
    const members = await provider.queryReadOnly("member list", BUDGET);
    expect(members.rows).toEqual([expect.objectContaining({ peer_urls: 1, client_urls: 1 })]);
    expect(JSON.stringify(members)).not.toContain("127.0.0.1");
  });

  test("a Secret that exists and one that does not are refused in one sentence, with no word of etcd's and no key", async () => {
    const provider = await reader();
    const present = await failure(provider.queryReadOnly("get /registry/secrets/default/present", BUDGET));
    const absent = await failure(provider.queryReadOnly("get /registry/secrets/default/absent", BUDGET));
    const outside = await failure(provider.queryReadOnly("get /other/credential", BUDGET));
    expect(present.message).toBe(absent.message);
    expect(outside.message).toBe(absent.message);
    for (const refused of [present, absent, outside]) {
      expect(refused.message).not.toContain("etcdserver");
      expect(refused.message).not.toContain("/registry/");
      expect(refused.message).not.toContain("/other/");
    }
  });

  test("the lease list the server refused is refused with no word of etcd's", async () => {
    const provider = await reader();
    const refused = await failure(provider.queryReadOnly("lease list", BUDGET));
    expect(refused.message).not.toContain("etcdserver");
  });

  test("the proof the record runs at the open admits this reader, and refuses READ on every key over the server's RoleGet answer", async () => {
    expect(await reader()).toBeDefined();
    const all = scope("role-read-all");
    const client = createFakeEtcdClient({
      authenticate: async () => {},
      close: async () => {},
      authStatus: async () => ({ enabled: true, authRevision: "1" }),
      userGet: async () => all.grants.map((grant) => grant.role),
      roleGet: async () => capturedPermissions(answerOf("role-read-all")),
      status: async () => capturedStatus(answerOf("status-reader-app")),
    });
    const provider = servedProvider(
      {
        connection: { user: all.principal, password: READER_PASSWORD },
        tls: { mode: "require" },
        policy: AGENT_STATEMENTS,
      },
      served({ loadWire: fakeWire(client).loadWire }),
    );
    const refused = await failure(provider.connect());
    expect(refused).toBeInstanceOf(ExecutionProfileError);
    expect(refused.message).toBe(ETCD_PROOF_SENTENCES.everyKey);
  });
});

/**
 * The recorded cluster the package's replay runs the record over (tests/integration/etcd-provider.test.ts): the
 * services etcd v3.7.2 answered, played back by the recorded transport of tests/helpers/fixtures.ts, and the
 * connections that open the served record on them.
 *
 * What is BUILT from a capture rather than read from one, each said again where it is built:
 * - The key space. `KV/Range` is served from the whole seeded key space of `etcd/range-keys-only-all` by etcd's range
 *   rules, because the record's walks and pages ask ranges no capture was taken for. A keys-only page is that
 *   capture's, whose leases etcd answers as 0; a full read answers each key whole, lease and revisions included, as the
 *   full read of `etcd` that holds it did, under the latest of those reads' headers. A value no capture holds is never
 *   invented: reading one fails the test by name.
 * - The reader's refusals. A range the `etcd-auth` reader may not read whole is refused with that service's captured
 *   `PermissionDenied`, by the reader's two grants, which a test ties to `etcd-auth/role-get-reader`.
 * - One cluster from two services. The cluster wire reads the key space, members, leases and status of `etcd` and the
 *   users and roles `etcd-auth`'s root listed, because no one service counts every listed kind with a number: users
 *   and roles exist only where RBAC is on, and there the key space is read as a reader.
 * - The leases. `LeaseLeases` answers only the lease `etcd/lease-time-to-live-keys` was captured for, so the one
 *   object of the Leases folder has its source.
 * - UserGet and RoleGet answer by the name asked, from the captures of each name.
 */
import { type Opening, served, servedProvider } from "./served";
import { etcdCapture, etcdFixture, type RecordedEtcdAnswer, type RecordedEtcdWire, recordedEtcdWire } from "./fixtures";

/** The wire's own shapes, as grpc-js hands them over with the adapter's loader options (C5, C11). */
export interface WireHeader {
  readonly cluster_id: string;
  readonly member_id: string;
  readonly revision: string;
  readonly raft_term: string;
}
interface WireKeyValue {
  readonly key: Buffer;
  readonly create_revision: string;
  readonly mod_revision: string;
  readonly version: string;
  readonly value: Buffer;
  readonly lease: string;
}
export interface WireRange {
  readonly header: WireHeader;
  readonly kvs: readonly WireKeyValue[];
  readonly more: boolean;
  readonly count: string;
}
export interface WireRangeRequest {
  readonly key?: Uint8Array;
  readonly range_end?: Uint8Array;
  readonly limit?: string | number;
  readonly keys_only?: boolean;
  readonly count_only?: boolean;
}

/** The whole seeded key space, keys only, in etcd's byte order, every lease 0 as etcd answers a keys-only read. */
export const ALL = etcdFixture<WireRange>("etcd/range-keys-only-all");

/** Every full read the `etcd` captures took, which hold the values. */
export const VALUE_CAPTURES = [
  "etcd/range-key",
  "etcd/range-prefix-app",
  "etcd/range-prefix-values",
  "etcd/range-prefix-registry",
  "etcd/range-prefix-registry-slashless",
  "etcd/range-prefix-tenant-a",
  "etcd/range-compact-rev-key",
] as const;

/** Each key a full read holds, by its bytes, as that read answered it, with the read's header. */
export const FULL_READS = new Map(
  VALUE_CAPTURES.flatMap((name) => {
    const read = etcdFixture<WireRange>(name);
    return read.kvs.map((kv) => [kv.key.toString("hex"), { kv, header: read.header }] as const);
  }),
);

const runsToEnd = (end: Uint8Array): boolean => end.length === 1 && end[0] === 0;

/** The request's interval with an explicit end, by etcd's rules: no end is the key alone, `[k, k + 0x00)`. */
export function intervalOf(request: WireRangeRequest): { readonly start: Buffer; readonly end: Buffer } {
  const start = Buffer.from(request.key ?? new Uint8Array());
  const end =
    request.range_end === undefined || request.range_end.length === 0
      ? Buffer.concat([start, Buffer.from([0])])
      : Buffer.from(request.range_end);
  return { start, end };
}

function inRange(key: Buffer, request: WireRangeRequest): boolean {
  const { start, end } = intervalOf(request);
  return Buffer.compare(key, start) >= 0 && (runsToEnd(end) || Buffer.compare(key, end) < 0);
}

function fullRead(key: Buffer): { readonly kv: WireKeyValue; readonly header: WireHeader } {
  const read = FULL_READS.get(key.toString("hex"));
  if (read === undefined) throw new Error(`No capture holds the value of ${JSON.stringify(key.toString())}`);
  return read;
}

/**
 * BUILT: `KV/Range` over the seeded key space, by etcd's rules for `limit`, `keys_only` and `count_only`. A keys-only
 * page is the keys-only capture's. A full read answers each key as the full read holding it did, under the latest of
 * those reads' headers: `etcd/range-prefix-registry-slashless` was read again at revision 82, after only its one key
 * had been seeded again (tests/fixtures/etcd/README.md), so every key read at 67 still held that state at 82.
 * `permitted` stands for etcd's grant check, whose refusal is the captured one.
 */
export function servedRange(
  permitted: (request: WireRangeRequest) => boolean = () => true,
): (request: unknown) => WireRange {
  return (request: unknown) => {
    const asked = request as WireRangeRequest;
    if (!permitted(asked)) throw etcdCapture("etcd-auth/error-permission-denied").payload;
    const matching = ALL.kvs.filter((kv) => inRange(kv.key, asked));
    const limit = Number(asked.limit ?? 0);
    const page = asked.count_only === true ? [] : limit > 0 ? matching.slice(0, limit) : matching;
    const reads = asked.keys_only === true ? [] : page.map((kv) => fullRead(kv.key));
    return {
      header: reads.reduce(
        (latest, read) => (BigInt(read.header.revision) > BigInt(latest.revision) ? read.header : latest),
        ALL.header,
      ),
      kvs: asked.keys_only === true ? page : reads.map((read) => read.kv),
      more: asked.count_only !== true && limit > 0 && matching.length > limit,
      count: String(matching.length),
    };
  };
}

/** The reader of spec 9: READ on the prefix `/app/` and on the single key `/config/a`. */
const READER_GRANTS = [
  { start: Buffer.from("/app/"), end: Buffer.from("/app0") },
  { start: Buffer.from("/config/a"), end: Buffer.from("/config/a\u0000") },
] as const;

/** BUILT: etcd's grant check for the reader, a request no one grant holds whole being refused (spec 4.7). */
export function readerMayRead(request: WireRangeRequest): boolean {
  const { start, end } = intervalOf(request);
  return READER_GRANTS.some(
    (grant) => Buffer.compare(start, grant.start) >= 0 && !runsToEnd(end) && Buffer.compare(end, grant.end) <= 0,
  );
}

/** Every call of an rpc answered by `answer`, far more calls than any test makes. */
export const always = (answer: RecordedEtcdAnswer): RecordedEtcdAnswer[] => Array.from({ length: 5_000 }, () => answer);

/** BUILT: UserGet by the name asked, from the capture of that name. */
function userGet(request: unknown): unknown {
  const { name } = request as { readonly name?: string };
  if (name === "reader") return etcdFixture("etcd-auth/user-get-reader");
  if (name === "cert-only") return etcdFixture("etcd-auth/user-get-cert-only");
  throw new Error(`No capture holds UserGet of ${JSON.stringify(name)}`);
}

/** BUILT: RoleGet by the role asked, from the capture of that role. */
function roleGet(request: unknown): unknown {
  const { role } = request as { readonly role?: string };
  if (role === "reader") return etcdFixture("etcd-auth/role-get-reader");
  throw new Error(`No capture holds RoleGet of ${JSON.stringify(role)}`);
}

/** 694d8147df1dc4c9, the lease `etcd/lease-time-to-live-keys` was captured for (the fixtures README). */
const HELD_LEASE = "7587863092875085001";

/** BUILT: LeaseLeases narrowed to the lease whose TimeToLive was captured. */
function heldLeases(): unknown {
  const all = etcdFixture<{ readonly header: WireHeader; readonly leases: ReadonlyArray<{ readonly ID: string }> }>(
    "etcd/lease-leases",
  );
  return { ...all, leases: all.leases.filter((lease) => lease.ID === HELD_LEASE) };
}

/** The `etcd` service, with the users and roles `etcd-auth`'s root listed: every listed kind counted. */
export function clusterWire(answers: Record<string, readonly RecordedEtcdAnswer[]> = {}): RecordedEtcdWire {
  return recordedEtcdWire({
    service: "etcd",
    answers: {
      "KV/Range": always(servedRange()),
      "Lease/LeaseLeases": always(heldLeases),
      "Auth/UserList": always({ fixture: "etcd-auth/user-list" }),
      "Auth/UserGet": always(userGet),
      "Auth/RoleList": always({ fixture: "etcd-auth/role-list" }),
      "Auth/RoleGet": always(roleGet),
      ...answers,
    },
  });
}

/** The `etcd-auth-password` service as its reader: signed in with a password, refused root's listings. */
export function readerWire(answers: Record<string, readonly RecordedEtcdAnswer[]> = {}): RecordedEtcdWire {
  return recordedEtcdWire({
    service: "etcd-auth-password",
    answers: {
      "Auth/Authenticate": always({ fixture: "etcd-auth-password/authenticate" }),
      "Auth/AuthStatus": always({ fixture: "etcd-auth/auth-status-on" }),
      "Auth/UserGet": always({ fixture: "etcd-auth/user-get-reader" }),
      "Auth/RoleGet": always({ fixture: "etcd-auth/role-get-reader" }),
      "KV/Range": always(servedRange(readerMayRead)),
      "Cluster/MemberList": always({ fixture: "etcd/member-list-serializable" }),
      "Maintenance/Alarm": always({ fixture: "etcd/alarm-list-none" }),
      "Auth/UserList": always({ fixture: "etcd-auth/error-permission-denied-user-list" }),
      "Auth/RoleList": always({ fixture: "etcd-auth/error-permission-denied-role-list" }),
      "Lease/LeaseLeases": always({ fixture: "etcd-auth/error-permission-denied-lease-leases" }),
      ...answers,
    },
  });
}

/** The `etcd` service's plaintext address, with RBAC off. */
export const ETCD: Opening = { connection: { host: "127.0.0.1", port: 2379 } };

/** A password made at run time: no value is compared but the one this run hands the connection. */
export const READER_PASSWORD = crypto.randomUUID();

/** The reader over TLS with a password, as `etcd-auth-password` serves it; `require` verifies nothing. */
export const READER: Opening = {
  connection: { host: "127.0.0.1", port: 12479, user: "reader", password: READER_PASSWORD },
  tls: { mode: "require" },
};

/** The served record of `opening` over the real adapter and `wire`. */
export function overWire(opening: Opening, wire: RecordedEtcdWire) {
  return servedProvider(opening, served({ transport: wire.transport }));
}

/** `overWire`, opened. */
export async function connected(opening: Opening, wire: RecordedEtcdWire) {
  const provider = overWire(opening, wire);
  await provider.connect();
  return provider;
}

/**
 * What the package's live checks (`tests/live/etcd-live.ts` and `tests/live/etcd-mcp-read.ts`) need of the servers
 * themselves, kept apart from Studio's black box: the store-side snapshot and the check's own admin writes.
 *
 * Nothing here imports the provider's adapter or `@grpc/grpc-js`: the snapshot reads the servers
 * through `etcdctl` inside their own containers, and the admin writes go through etcd's JSON gateway,
 * so what judges the provider never shares its code (spec E15).
 *
 * No credential is ever placed in an argument list: `etcdctl` reads the root user from an
 * `--env-file` of mode 0600, and the gateway takes the password in a request body.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Every write the live check makes stays under this prefix (spec E15). */
export const SCRATCH_PREFIX = "/libredb-live-check/";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const b64 = (value: Uint8Array | string): string =>
  Buffer.from(typeof value === "string" ? bytes(value) : value).toString("base64");
const fromB64 = (value: string | undefined): Uint8Array => new Uint8Array(Buffer.from(value ?? "", "base64"));

/** Byte order, etcd's own. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) if (a[index] !== b[index]) return a[index] - b[index];
  return a.length - b.length;
}
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => compareBytes(a, b) === 0;

/** etcd's range convention: no end is the key alone, an end of one 0x00 runs to the end of the key space. */
export interface LiveRange {
  readonly key: Uint8Array;
  readonly rangeEnd?: Uint8Array;
}
/** etcd's prefix rule (R06 2.3): the prefix with its last byte below 0xff incremented, else the whole tail. */
function prefixEnd(prefix: Uint8Array): Uint8Array {
  const end = Uint8Array.from(prefix);
  for (let index = end.length - 1; index >= 0; index--) {
    if (end[index] < 0xff) {
      end[index] += 1;
      return end.slice(0, index + 1);
    }
  }
  return new Uint8Array([0]);
}
export const prefixRange = (prefix: string | Uint8Array): LiveRange => {
  const key = typeof prefix === "string" ? bytes(prefix) : prefix;
  return { key, rangeEnd: prefixEnd(key) };
};

// ============================================================================
// etcdctl inside a fixture's own container
// ============================================================================

export interface EtcdctlTarget {
  readonly container: string;
  /** The endpoint and TLS flags as the container sees itself; never a credential. */
  readonly flags: readonly string[];
  /** A file holding ETCDCTL_USER and ETCDCTL_PASSWORD, mode 0600, or absent where no password is needed. */
  readonly envFile?: string;
}

export function etcdctl(target: EtcdctlTarget, args: readonly string[]): string {
  const env = target.envFile === undefined ? [] : ["--env-file", target.envFile];
  return execFileSync("docker", ["exec", ...env, target.container, "etcdctl", ...target.flags, ...args], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
}

/** Writes the root user's env file for `docker exec --env-file`, readable by this user only. */
export function rootEnvFile(directory: string, password: string): string {
  const file = path.join(directory, "etcdctl-root.env");
  writeFileSync(file, `ETCDCTL_USER=root\nETCDCTL_PASSWORD=${password}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/** etcdctl's JSON with every integer of 15 or more digits quoted, so an id past 2^53 keeps its digits. */
function parseEtcdctlJson<T>(text: string): T {
  return JSON.parse(text.replace(/:(-?\d{15,})([,}\]])/g, ':"$1"$2')) as T;
}

interface EtcdctlKv {
  readonly key: string;
  readonly value?: string;
  readonly create_revision: number | string;
  readonly mod_revision: number | string;
  readonly version: number | string;
  readonly lease?: number | string;
}

/** Every key of the key space, as etcdctl's JSON gives it (base64 key and value). */
function readAllKeys(target: EtcdctlTarget): EtcdctlKv[] {
  const answer = parseEtcdctlJson<{ kvs?: EtcdctlKv[] }>(etcdctl(target, ["get", "", "--prefix", "-w", "json"]));
  return answer.kvs ?? [];
}

/**
 * The E15 snapshot: every key outside the scratch prefix with its value, create and mod revisions,
 * version and lease, then every lease with its granted TTL and keys, then (on an auth server) every
 * user and role that is not the check's own. Sorted, so two snapshots compare line for line.
 */
export function snapshot(target: EtcdctlTarget, auth: boolean): string[] {
  const scratch = bytes(SCRATCH_PREFIX);
  const lines: string[] = [];
  for (const kv of readAllKeys(target)) {
    const key = fromB64(kv.key);
    if (key.length >= scratch.length && sameBytes(key.slice(0, scratch.length), scratch)) continue;
    lines.push(
      `kv ${kv.key} ${kv.value ?? ""} c=${kv.create_revision} m=${kv.mod_revision} v=${kv.version} l=${kv.lease ?? 0}`,
    );
  }
  const leases = etcdctl(target, ["lease", "list"])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{1,16}$/.test(line));
  for (const lease of leases) {
    const answer = etcdctl(target, ["lease", "timetolive", lease, "--keys"]).trim();
    // "lease <id> granted with TTL(<n>s), remaining(<n>s), attached keys([...])": the remaining TTL moves.
    const granted = /granted with TTL\((\d+)s\)/.exec(answer)?.[1] ?? "?";
    // etcd keeps a lease's keys in a Go map, so their order varies from one answer to the next (measured
    // on 3.7.2: the two keys of 694d8147df1dc4c9 swapped between two snapshots); sorted, they compare.
    // A lease with no key reads as [""], which is not the check's own, so it stays in the snapshot.
    const keys = (/attached keys\(\[(.*)\]\)/.exec(answer)?.[1] ?? "").split(" ").sort();
    if (keys.every((key) => key.startsWith(SCRATCH_PREFIX))) continue;
    lines.push(`lease ${lease} granted=${granted} keys=${keys.join(" ")}`);
  }
  if (auth) {
    for (const user of etcdctl(target, ["user", "list"])
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)) {
      if (!user.startsWith("libredb-live-"))
        lines.push(`user ${user} ${etcdctl(target, ["user", "get", user]).trim().replace(/\n/g, " ")}`);
    }
    for (const role of etcdctl(target, ["role", "list"])
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)) {
      if (!role.startsWith("libredb-live-"))
        lines.push(`role ${role} ${etcdctl(target, ["role", "get", role]).trim().replace(/\n/g, " ")}`);
    }
  }
  return lines.sort();
}

/** The lines whose presence differs, as "- line" and "+ line"; "" when equal. */
export function snapshotDiff(before: readonly string[], after: readonly string[]): string {
  const a = new Set(before);
  const b = new Set(after);
  return [
    ...before.filter((line) => !b.has(line)).map((line) => `- ${line}`),
    ...after.filter((line) => !a.has(line)).map((line) => `+ ${line}`),
  ].join("\n");
}

// ============================================================================
// The gateway, for the check's own admin writes and seeding
// ============================================================================

export interface Gateway {
  readonly origin: string;
  readonly tls?: { readonly ca: string; readonly cert?: string; readonly key?: string };
  token?: string;
  /** Who `token` signs in, kept so a call that meets an expired token signs in once more. */
  credentials?: { readonly name: string; readonly password: string };
}

async function gatewayRequest(
  gateway: Gateway,
  route: string,
  body: unknown,
): Promise<{ readonly status: number; readonly text: string }> {
  // `connection: close`, so no keep-alive socket of this process to the endpoint outlives the call and
  // blurs the socket checks of E3 and E16.
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (gateway.token !== undefined) headers.authorization = gateway.token;
  // Bun's fetch takes `tls` for a private CA and a client certificate; the cast is Bun's extension of RequestInit.
  const init = { method: "POST", headers, body: JSON.stringify(body), tls: gateway.tls } as RequestInit;
  const response = await fetch(`${gateway.origin}${route}`, init);
  return { status: response.status, text: await response.text() };
}

async function gatewayCall(gateway: Gateway, route: string, body: unknown): Promise<Record<string, unknown>> {
  let answer = await gatewayRequest(gateway, route, body);
  // The fixtures expire a token after 10 seconds of disuse (--auth-token-ttl=10), which a check's own waits
  // pass, so this exact answer signs in once more and resends the call; any other failure is raised.
  if (
    answer.status === 401 &&
    answer.text.includes("etcdserver: invalid auth token") &&
    gateway.credentials !== undefined
  ) {
    await gatewaySignIn(gateway, gateway.credentials.name, gateway.credentials.password);
    answer = await gatewayRequest(gateway, route, body);
  }
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`gateway ${route} answered HTTP ${answer.status}: ${answer.text.slice(0, 300)}`);
  return answer.text === "" ? {} : (JSON.parse(answer.text) as Record<string, unknown>);
}

export async function gatewaySignIn(gateway: Gateway, name: string, password: string): Promise<void> {
  gateway.token = undefined;
  const answer = await gatewayRequest(gateway, "/v3/auth/authenticate", { name, password });
  if (answer.status !== 200)
    throw new Error(`gateway /v3/auth/authenticate answered HTTP ${answer.status}: ${answer.text.slice(0, 300)}`);
  gateway.token = String((JSON.parse(answer.text) as Record<string, unknown>).token);
  gateway.credentials = { name, password };
}

export type LivePermission = {
  readonly type: "READ" | "WRITE" | "READWRITE";
  readonly key: Uint8Array;
  readonly rangeEnd?: Uint8Array;
};

export async function gatewayRoleWith(
  gateway: Gateway,
  role: string,
  permissions: readonly LivePermission[],
): Promise<void> {
  await gatewayCall(gateway, "/v3/auth/role/add", { name: role });
  for (const permission of permissions) {
    const perm: Record<string, string> = { permType: permission.type, key: b64(permission.key) };
    if (permission.rangeEnd !== undefined) perm.range_end = b64(permission.rangeEnd);
    // oxlint-disable-next-line no-await-in-loop -- each grant is a request of its own, sent in order once the role exists.
    await gatewayCall(gateway, "/v3/auth/role/grant", { name: role, perm });
  }
}

export async function gatewayUserWith(
  gateway: Gateway,
  user: string,
  password: string,
  roles: readonly string[],
): Promise<void> {
  await gatewayCall(gateway, "/v3/auth/user/add", { name: user, password });
  // oxlint-disable-next-line no-await-in-loop -- each role is granted in order, once the user exists.
  for (const role of roles) await gatewayCall(gateway, "/v3/auth/user/grant", { user, role });
}

/**
 * Removes the check's own users and roles. Only etcd's answer that one is absent passes (a setup that
 * stopped part way); any other failure is raised, so a user the check made is never left behind unseen.
 */
export async function gatewayRemove(
  gateway: Gateway,
  users: readonly string[],
  roles: readonly string[],
): Promise<void> {
  const absent = (error: unknown) => {
    if (!(error instanceof Error && /etcdserver: (?:user|role) name not found/.test(error.message))) throw error;
  };
  // oxlint-disable-next-line no-await-in-loop -- one removal at a time, so a failure names the user or role it met.
  for (const user of users) await gatewayCall(gateway, "/v3/auth/user/delete", { name: user }).catch(absent);
  // oxlint-disable-next-line no-await-in-loop -- one removal at a time, so a failure names the user or role it met.
  for (const role of roles) await gatewayCall(gateway, "/v3/auth/role/delete", { role }).catch(absent);
}

/**
 * Live check of a built Studio serving this package over its HTTP routes, against the seeded etcd servers of
 * tests/fixtures/docker/README.md: does every editor surface answer over Studio's routes what the servers hold, does a
 * connection that reached nothing, or was refused, say so, and does a refused request leave the servers as they were?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay what the fixture servers answered once (the captures under
 * tests/fixtures/etcd/), through the record. Only a running Studio and running servers say what the routes answer
 * today: the revision a server is at, the users a server accepts, the certificates it trusts and the TLS it speaks.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection on `etcd` (plain), on
 * `etcd-auth-password` as `reader` by password, on `etcd-auth` as `reader` by client certificate, verify-full by the
 * name `localhost` and by the address `127.0.0.1`, a password with TLS disabled refused naming both fields, a scheme
 * in Host refused, and a closed port answered as a connection failure; on `etcd`, the console's reads, a write asked
 * for and run under the check's own prefix, the same write on a read-only connection refused before anything is sent,
 * and a command the parser refuses; the tree's prefix groups and a key's Source; the Keys panel walked to its end
 * through its opaque cursor; the monitoring panels the manifest offers, and health; the maintenance disarm on a
 * connection that is not read-only, and refused on a read-only one. When LIBREDB_LIVE_SSH_HOST is given, Test
 * Connection through the bastion to a far end only it resolves, by a name the server's certificate holds, and refused
 * by a name it does not. Around the whole run, the store-side snapshot of etcd-live-support.ts, read with etcdctl in
 * the `etcd` container, must be the same after as before outside the check's own prefix.
 *
 * Not carried from Studio's legacy live scripts at 19b49e9c9 (tests/live/etcd-live-check.ts and
 * tests/live/etcd-tunnel-check.ts), which drove the legacy provider's classes and Studio's provider factory in the
 * process (each is held by the package's own tests over the captures, or probed by hand at the server leg): the
 * provider's reads compared with raw gRPC client reads; the Node bundle run of the legacy provider; the factory's
 * static import check; the socket counts of an open and a close; compact and defragment, which run only on the
 * scratch cluster at the server leg.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the services of tests/fixtures/docker/README.md, `etcd`, `etcd-auth` and `etcd-auth-password`, brought up
 * and seeded as it says, with the certificate volume copied out to a directory only you can read, outside the
 * repository; then a built Studio with local auth and custom connections allowed for the admin, which reaches the
 * servers at LIBREDB_LIVE_ETCD_HOST. For the tunnel section, an SSH bastion that forwards to the auth server by a
 * name only the bastion resolves.
 *
 * ENVIRONMENT, every variable required but the tunnel's, none printed:
 *   LIBREDB_LIVE_BASE_URL                Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL             Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD          Studio's admin's password
 *   LIBREDB_LIVE_ETCD_HOST               the servers' host as Studio reaches them, 127.0.0.1
 *   LIBREDB_LIVE_ETCD_PORT               etcd's port, 2379 from the host
 *   LIBREDB_LIVE_ETCD_AUTH_PORT          etcd-auth's port, 12379 from the host
 *   LIBREDB_LIVE_ETCD_PASSWORD_PORT      etcd-auth-password's port, 12479 from the host
 *   LIBREDB_LIVE_ETCD_CERTS              the copy of the certificate volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_SSH_HOST, LIBREDB_LIVE_SSH_PORT, LIBREDB_LIVE_SSH_USER, LIBREDB_LIVE_SSH_PASSWORD,
 *   LIBREDB_LIVE_SSH_FAR_HOST, LIBREDB_LIVE_SSH_FAR_ALIAS
 *                                        optional, all or none: the bastion, its user and password, the far end's
 *                                        name the certificate holds, and another name of it the certificate lacks
 *
 * RUN, from packages/provider-etcd:
 *   bun run live:etcd
 *
 * Its only writes are under SCRATCH_PREFIX, which it removes at the end; every other request it sends is a read, and
 * the refusals it checks are Studio's, before anything is sent. The test runner never collects it: it excludes every
 * `live` directory of a test root by name, and the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
// oxlint-disable no-await-in-loop -- the checks run one at a time on purpose: each reads what the server holds after the one before.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { type EtcdctlTarget, etcdctl, SCRATCH_PREFIX, snapshot, snapshotDiff } from "./etcd-live-support";
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_ETCD_HOST",
  "LIBREDB_LIVE_ETCD_PORT",
  "LIBREDB_LIVE_ETCD_AUTH_PORT",
  "LIBREDB_LIVE_ETCD_PASSWORD_PORT",
  "LIBREDB_LIVE_ETCD_CERTS",
]);
const TUNNEL_NAMES = [
  "LIBREDB_LIVE_SSH_HOST",
  "LIBREDB_LIVE_SSH_PORT",
  "LIBREDB_LIVE_SSH_USER",
  "LIBREDB_LIVE_SSH_PASSWORD",
  "LIBREDB_LIVE_SSH_FAR_HOST",
  "LIBREDB_LIVE_SSH_FAR_ALIAS",
] as const;
const tunnelGiven = TUNNEL_NAMES.filter((name) => (process.env[name] ?? "") !== "");
if (tunnelGiven.length > 0 && tunnelGiven.length < TUNNEL_NAMES.length) {
  throw new Error(`The tunnel section needs all of ${TUNNEL_NAMES.join(", ")} or none, and nothing was sent`);
}
const tunnel = tunnelGiven.length === 0 ? undefined : requireEnvironment(TUNNEL_NAMES);

const ENGINE = manifest.engines[0];
const RUN = crypto.randomUUID().slice(0, 8);
const certificate = (name: string): string => readFileSync(join(env.LIBREDB_LIVE_ETCD_CERTS, name), "utf8");
const CA = certificate("ca.pem");
const READER_PASSWORD = certificate("reader.password").trim();
const READER_CERT = certificate("reader.crt");
const READER_KEY = certificate("reader.key");

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  READER_PASSWORD,
  READER_KEY,
  ...(tunnel === undefined ? [] : [tunnel.LIBREDB_LIVE_SSH_PASSWORD]),
]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount?: number;
}

/** An inline connection as the connection form sends one. */
function connection(name: string, port: string | number, extra: Row = {}): Row {
  return {
    id: `live-etcd-${RUN}-${name}`,
    name: `etcd live check (${name})`,
    type: "etcd",
    host: env.LIBREDB_LIVE_ETCD_HOST,
    port: Number(port),
    ...extra,
  };
}

const PLAIN = connection("plain", env.LIBREDB_LIVE_ETCD_PORT);
const READ_ONLY = connection("read-only", env.LIBREDB_LIVE_ETCD_PORT, { readOnly: true });
const BY_PASSWORD = connection("password", env.LIBREDB_LIVE_ETCD_PASSWORD_PORT, {
  user: "reader",
  password: READER_PASSWORD,
  ssl: { mode: "verify-full", caCert: CA },
});
const BY_CERTIFICATE = connection("certificate", env.LIBREDB_LIVE_ETCD_AUTH_PORT, {
  ssl: { mode: "verify-full", caCert: CA, clientCert: READER_CERT, clientKey: READER_KEY },
});

/** The plain server as etcdctl inside its own container reaches it, for the store-side snapshot. */
const STORE: EtcdctlTarget = { container: "libredb-etcd", flags: ["--endpoints=http://127.0.0.1:2379"] };

/** Reads the console answers on the plain server, each with what its page must hold. */
const READS: readonly (readonly [string, (page: Page) => boolean])[] = [
  ["get /config/a", (page) => page.rows.length === 1],
  ["get /app/ --prefix", (page) => page.rows.length === 3],
  ["get /app/ --prefix --keys-only", (page) => page.rows.length === 3],
  ["get /app/ --prefix --count-only", (page) => page.rows.length === 1],
  // The seed leaves the key space at revision 37 with the counter's third value (tests/fixtures/docker/README.md); a
  // revision of 0 is not one the console takes (--rev takes 1 or more), so the read names the seed's own revision.
  ["get /history/counter --rev=37", (page) => page.rows.length === 1 && page.rows[0]?.value === "3"],
  ["endpoint status", (page) => page.rows.length === 1],
  ["member list", (page) => page.rows.length === 1],
  ["alarm list", (page) => page.rows.length === 0],
  ["lease list", (page) => page.rows.length >= 2],
  ["lease timetolive 694d8147df1dc4c8 --keys", (page) => page.rows.length === 1],
];

async function main(): Promise<void> {
  console.log(`etcd live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const query = (target: Row, sql: string) => studio.post("/api/db/query", { connection: target, sql });
  const run = async (target: Row, sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await query(target, sql));
  const testConnection = (target: Row) => studio.post("/api/db/test-connection", { connection: target });
  const succeeds = async (target: Row): Promise<string> => {
    const answer = answered<{ success: boolean; message: string }>(
      "POST /api/db/test-connection",
      await testConnection(target),
    );
    must(answer.success, `the test answered ${answer.message}`);
    return answer.message;
  };
  const fails = async (target: Row): Promise<string> => {
    const answer = await testConnection(target);
    if (answer.status === 200) {
      const body = answer.body as { success: boolean; message: string };
      must(!body.success, `the test succeeded: ${body.message}`);
      return body.message;
    }
    return refused("POST /api/db/test-connection", answer).error;
  };

  const before = snapshot(STORE, false);
  const opened: Row[] = [PLAIN, READ_ONLY, BY_PASSWORD, BY_CERTIFICATE];
  try {
    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("Test Connection opens the plain server", () => succeeds(PLAIN));
    await check("Test Connection opens etcd-auth-password as reader by password", () => succeeds(BY_PASSWORD));
    await check("Test Connection opens etcd-auth as reader by its client certificate", () => succeeds(BY_CERTIFICATE));
    await check("verify-full checks the server by the name localhost", () =>
      succeeds({ ...BY_PASSWORD, id: `${String(BY_PASSWORD.id)}-name`, host: "localhost" }),
    );
    await check("verify-full checks the server by the address 127.0.0.1", () =>
      succeeds({ ...BY_PASSWORD, id: `${String(BY_PASSWORD.id)}-ip`, host: "127.0.0.1" }),
    );
    await check("a password with TLS disabled is refused, naming both fields", async () => {
      const message = await fails({
        ...BY_PASSWORD,
        id: `${String(BY_PASSWORD.id)}-plaintext`,
        ssl: { mode: "disable" },
      });
      must(/password/i.test(message) && /ssl|tls/i.test(message), `the refusal says: ${message}`);
      return message;
    });
    await check("a scheme in Host is refused before any socket opens", async () =>
      fails({ ...PLAIN, id: `${String(PLAIN.id)}-scheme`, host: `https://${env.LIBREDB_LIVE_ETCD_HOST}` }),
    );
    await check("a closed port is answered as a connection failure", async () =>
      fails({ ...PLAIN, id: `${String(PLAIN.id)}-closed`, port: 1 }),
    );

    for (const [sql, holds] of READS) {
      await check(`${sql} answers`, async () => {
        const page = await run(PLAIN, sql);
        must(holds(page), `the page holds ${JSON.stringify(page.rows).slice(0, 300)}`);
        return `${page.rows.length} rows`;
      });
    }
    const scratchKey = `${SCRATCH_PREFIX}${RUN}`;
    await check("a write under the check's prefix is asked for and runs once confirmed", async () => {
      // Studio asks only a request that says so: without a confirmation field the write would run unasked.
      const asked = await studio.post("/api/db/query", {
        connection: PLAIN,
        sql: `put ${scratchKey} live`,
        confirmation: "ask",
      });
      must(asked.status === 428, `the write asked for a confirmation answered ${asked.status}`);
      const body = asked.body as { confirmation?: { token?: string } };
      const token = body.confirmation?.token;
      must(typeof token === "string", `no confirmation token in ${JSON.stringify(asked.body).slice(0, 300)}`);
      const ran = answered<Page>(
        "POST /api/db/query",
        await studio.post("/api/db/query", {
          connection: PLAIN,
          sql: `put ${scratchKey} live`,
          confirmation: { token },
        }),
      );
      return `${ran.rows.length} rows`;
    });
    await check("the same write on a read-only connection is refused before anything is sent", async () => {
      const failure = refused("POST /api/db/query", await query(READ_ONLY, `put ${scratchKey} other`));
      const page = await run(PLAIN, `get ${scratchKey}`);
      must(JSON.stringify(page.rows).includes("live"), "the key no longer holds the first write");
      return `${failure.status} ${failure.error}`;
    });
    await check("a command the parser refuses is refused before anything is sent", async () => {
      const failure = refused("POST /api/db/query", await query(PLAIN, "get /config/a --no-such-flag"));
      return `${failure.status} ${failure.error}`;
    });

    await check("the tree lists the prefix groups", async () => {
      const listed = answered<{ name: string }[]>(
        "POST /api/db/objects/list",
        await studio.post("/api/db/objects/list", { connection: PLAIN, container: [], kind: "prefix" }),
      );
      const names = listed.map((object) => object.name);
      for (const group of ["/config/*", "/app/a/*"])
        must(names.includes(group), `no ${group} among ${names.join(", ")}`);
      return `${listed.length} listed`;
    });
    await check("a key's Source tab answers", async () => {
      const document = answered<{ parts: { id: string; title?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: PLAIN, path: ["/config/a"], kind: "key" }),
      );
      must(document.parts.length > 0, `the parts are ${JSON.stringify(document.parts).slice(0, 300)}`);
      return `parts ${document.parts.map((part) => part.title ?? part.id).join(", ")}`;
    });

    await check("the Keys panel walks the key space to its end through its opaque cursor", async () => {
      const keys = new Set<string>();
      let cursor = "0";
      let pages = 0;
      do {
        const page = answered<{ keys: string[]; cursor: string }>(
          "POST /api/db/keys/scan",
          await studio.post("/api/db/keys/scan", { connection: PLAIN, cursor, pattern: "/", count: 10 }),
        );
        for (const key of page.keys) keys.add(key);
        cursor = page.cursor;
        pages += 1;
        must(pages < 100, "the walk did not end within 100 pages");
      } while (cursor !== "0");
      must(keys.has("/config/a"), "the walk never named /config/a");
      return `${keys.size} keys in ${pages} pages`;
    });

    await check("the monitoring panels the manifest offers answer, and health answers", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", {
          connection: PLAIN,
          options: { includeTables: true, includeIndexes: true, includeStorage: true },
        }),
      );
      const offered = Object.entries(ENGINE.facets.monitoring)
        .filter(([, state]) => state === "offered")
        .map(([panel]) => panel);
      const missing = offered.filter((panel) => monitoring[panel] === undefined);
      must(missing.length === 0, `no ${missing.join(", ")} in ${Object.keys(monitoring).join(", ")}`);
      const health = answered<Record<string, unknown>>(
        "POST /api/db/health",
        await studio.post("/api/db/health", { connection: PLAIN }),
      );
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });

    await check("the maintenance disarm runs on a connection that is not read-only", async () => {
      const ran = answered<Record<string, unknown>>(
        "POST /api/db/maintenance",
        await studio.post("/api/db/maintenance", { connection: PLAIN, type: "disarm" }),
      );
      return Object.keys(ran).join(", ");
    });
    await check("the maintenance disarm is refused on a read-only connection before any request", async () => {
      const failure = refused(
        "POST /api/db/maintenance",
        await studio.post("/api/db/maintenance", { connection: READ_ONLY, type: "disarm" }),
      );
      return `${failure.status} ${failure.error}`;
    });

    if (tunnel !== undefined) {
      const through = (name: string, host: string): Row => ({
        ...BY_PASSWORD,
        id: `${String(BY_PASSWORD.id)}-tunnel-${name}`,
        host,
        port: 2379,
        sshTunnel: {
          enabled: true,
          host: tunnel.LIBREDB_LIVE_SSH_HOST,
          port: Number(tunnel.LIBREDB_LIVE_SSH_PORT),
          username: tunnel.LIBREDB_LIVE_SSH_USER,
          authMethod: "password",
          password: tunnel.LIBREDB_LIVE_SSH_PASSWORD,
        },
      });
      await check("through the bastion, verify-full checks the far end by the name its certificate holds", () =>
        succeeds(through("far", tunnel.LIBREDB_LIVE_SSH_FAR_HOST)),
      );
      await check("through the bastion, a far end name the certificate does not hold is refused", () =>
        fails(through("alias", tunnel.LIBREDB_LIVE_SSH_FAR_ALIAS)),
      );
    }
  } finally {
    for (const target of opened) {
      await studio.post("/api/db/disconnect", { connection: target });
    }
    etcdctl(STORE, ["del", SCRATCH_PREFIX, "--prefix"]);
  }
  await check("the plain server's key space reads the same after the run, outside the check's prefix", () => {
    const difference = snapshotDiff(before, snapshot(STORE, false));
    must(difference === "", `the key space changed:\n${difference.slice(0, 2000)}`);
    return "unchanged";
  });
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

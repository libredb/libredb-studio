/**
 * Live check of a built Studio serving this package over its HTTP routes, against the fixture device
 * (tests/fixtures/docker, Netopeer2 2.8.7): is the device pinned by its own host key before any credential is sent,
 * does every editor surface read what the device holds, is a write refused before anything is sent, and does the
 * device still answer as it did when the run began?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's integration layer replays bytes this device really sent, which reaches
 * everything but the socket. Three claims are left over: the host key (the replay pins a key of its own, so it proves
 * the comparison and not the pairing; here the pin is read out of band and the key is the device's), the SSH
 * handshake and the device's own authentication (a wrong password is refused by Netopeer2, not by a fake), and the
 * session table (a device refuses a new session when its table is full, so a session that opens after every check is
 * the claim that each one was given back).
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection with the password account and the
 * pin, with the passphrase account's encrypted key and its passphrase, with a pin made for this run that is not the
 * device's (refused with the host key sentence, kind connection), with a wrong password (refused by the device, kind
 * authentication) and on a port with nothing on it (the device that could not be reached); the console's read of
 * ietf-interfaces with a limit, every description's four-byte character intact, one entry addressed by a key
 * holding a slash, and a path ending at that entry's description leaf answering its value; a write and an SQL statement refused before anything is sent; the tree's datastores and modules, a
 * module's count of top-level nodes and its YANG text as Source; a key level folding the interface list into one
 * folder, and a prefix with no separator refused; health and the overview; and, read before the first check and after
 * the last, the interface list unchanged.
 *
 * NOT CARRIED, and why: agent mode's reads (an agent run through a model, run by hand against the fixture) and a
 * connection through an SSH tunnel (a bastion fixture this kit does not build). The package's tests hold both with an
 * in-process device.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts. It replaces Studio's legacy
 * live check, which drove the legacy provider's class directly under Bun and a Node bundle; Studio now serves the
 * package on Node, the runtime the server ships on, and the package's node-runtime test runs the built bundle under
 * Node and Bun, so this check has no second runtime leg.
 *
 * SETUP: the fixture up (`docker compose -f tests/fixtures/docker/compose-service.yml up -d` from the package's
 * directory with the three credential variables set, or CI's step), reachable from Studio at LIBREDB_LIVE_NETCONF_HOST
 * and LIBREDB_LIVE_NETCONF_PORT; its host key fingerprint read out of band (`ssh-keyscan -p <port> <host> |
 * ssh-keygen -lf -`), since the image generates its host key at build time; the passphrase account's key copied out
 * of the container (`docker exec <name> cat /fixture/ro-passphrase`); then a built Studio with local auth and custom
 * connections allowed for the admin.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                 Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL              Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD           Studio's admin's password
 *   LIBREDB_LIVE_NETCONF_HOST             the device's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_NETCONF_PORT             the device's port as Studio reaches it, 1830 from the host under compose
 *   LIBREDB_LIVE_NETCONF_PASSWORD         the ro-pass account's password, the fixture's LIBREDB_NETCONF_RO_PASSWORD
 *   LIBREDB_LIVE_NETCONF_FINGERPRINT      the device's host key fingerprint, SHA256: and 43 base64 characters
 *   LIBREDB_LIVE_NETCONF_KEY_FILE         the path of the ro-passphrase account's private key
 *   LIBREDB_LIVE_NETCONF_KEY_PASSPHRASE   that key's passphrase, the fixture's LIBREDB_NETCONF_KEY_PASSPHRASE
 *
 * RUN, from packages/provider-netconf:
 *   bun run live:netconf
 *
 * It writes nothing to the device: every request it sends is a read, and the refusals it checks are made before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  answered,
  closeAfter,
  must,
  Outcomes,
  refused,
  requireEnvironment,
  servedEngine,
  Studio,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_NETCONF_HOST",
  "LIBREDB_LIVE_NETCONF_PORT",
  "LIBREDB_LIVE_NETCONF_PASSWORD",
  "LIBREDB_LIVE_NETCONF_FINGERPRINT",
  "LIBREDB_LIVE_NETCONF_KEY_FILE",
  "LIBREDB_LIVE_NETCONF_KEY_PASSPHRASE",
]);

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
const PRIVATE_KEY = readFileSync(env.LIBREDB_LIVE_NETCONF_KEY_FILE, "utf8");

/**
 * What the fixture holds, MEASURED 2026-10-15 and 2026-10-31 against `libredb-fixture/netconf:2.8.7`
 * (tests/fixtures/docker/README.md, setup.sh): the four datastores its RFC 8525 datastore list names, and not
 * `intended`, which it does not serve; the 52 modules its YANG library reports as implemented; interfaces named
 * ge-0/0/N whose descriptions each carry one four-byte character, so the chunked framing and the decoder have a
 * character to split.
 */
const DATASTORES = ["running", "candidate", "startup", "operational"];
const MODULES = 52;
const MODULE = "ietf-interfaces";
const FOUR_BYTE = "\u{1F600}";

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_NETCONF_PASSWORD,
  env.LIBREDB_LIVE_NETCONF_KEY_PASSPHRASE,
]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount: number;
}

/** An inline connection to the fixture's device as the password account, pinned to its key, as the form sends one. */
function connection(name: string, over: Row = {}): Row {
  return {
    id: `live-netconf-${RUN}-${name}`,
    name: `netconf live check (${name})`,
    type: "netconf",
    host: env.LIBREDB_LIVE_NETCONF_HOST,
    port: Number(env.LIBREDB_LIVE_NETCONF_PORT),
    user: "ro-pass",
    password: env.LIBREDB_LIVE_NETCONF_PASSWORD,
    hostKeyFingerprint: env.LIBREDB_LIVE_NETCONF_FINGERPRINT,
    ...over,
  };
}

const DEVICE = connection("device");

/** A pin in the fingerprint's own format, made for this run, which is not the device's key. */
function otherPin(): string {
  const pin = `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
  must(pin !== env.LIBREDB_LIVE_NETCONF_FINGERPRINT, "the pin made for this run is the device's own");
  return pin;
}

/** The console's read request of the interface list, with its limit. */
const interfaces = (limit: number): string =>
  JSON.stringify({ datastore: "running", path: `${MODULE}:interfaces`, limit });

async function main(): Promise<void> {
  console.log(`NETCONF live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console read on the device, answered as a page. */
  const run = async (sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: DEVICE, sql }));
  /** One console statement on the device that must be refused, answered as Studio's failure body. */
  const refuse = async (sql: string) =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: DEVICE, sql }));
  /** One Test Connection that must fail, answered as Studio's failure body. */
  const testRefused = async (over: Row) =>
    refused(
      "POST /api/db/test-connection",
      await studio.post("/api/db/test-connection", { connection: connection("refused", over) }),
    );
  /** What the run must leave as it found it: the first interfaces, by every value the console reads of them. */
  const state = async (): Promise<string> => JSON.stringify((await run(interfaces(20))).rows);

  await closeAfter(
    async () => {
      const before = await state();

      await check("the served engine matches the manifest", () =>
        servedEngine(studio, {
          id: ENGINE.id,
          objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
          monitoring: ENGINE.facets.monitoring,
        }),
      );

      await check("Test Connection with the password account and the pin read out of band succeeds", async () => {
        const answer = answered<{ success: boolean; message: string }>(
          "POST /api/db/test-connection",
          await studio.post("/api/db/test-connection", { connection: DEVICE }),
        );
        must(answer.success, `the test answered ${answer.message}`);
        return answer.message;
      });
      await check(
        "Test Connection with the passphrase account's encrypted key and its passphrase succeeds",
        async () => {
          const answer = answered<{ success: boolean; message: string }>(
            "POST /api/db/test-connection",
            await studio.post("/api/db/test-connection", {
              connection: connection("key", {
                user: "ro-passphrase",
                password: undefined,
                privateKey: PRIVATE_KEY,
                privateKeyPassphrase: env.LIBREDB_LIVE_NETCONF_KEY_PASSPHRASE,
              }),
            }),
          );
          must(answer.success, `the test answered ${answer.message}`);
          return answer.message;
        },
      );
      await check("a pin that is not the device's key is refused by a real handshake, naming both keys", async () => {
        // The claim the replay cannot make: there the key is built and its own hash is the pin, so the pairing is
        // untested. Here the key is the device's own, and the refusal comes before any credential is sent.
        const pin = otherPin();
        const failure = await testRefused({ hostKeyFingerprint: pin });
        must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
        must(failure.error.includes("host key"), `the sentence is ${failure.error}`);
        must(failure.error.includes(pin), "the refusal does not say which pin was expected");
        must(
          failure.error.includes(env.LIBREDB_LIVE_NETCONF_FINGERPRINT),
          "the refusal does not name the device's key",
        );
        return `${failure.status} ${failure.kind}`;
      });
      await check("a wrong password is refused by the device, and the refusal carries no credential", async () => {
        // The kind, and not just that something failed: a dead port is a refusal whose sentence holds no password too.
        const failure = await testRefused({ password: `wrong-${crypto.randomUUID()}` });
        must(failure.kind === "authentication", `kind ${failure.kind}: ${failure.error}`);
        return `${failure.status} ${failure.kind}: ${failure.error}`;
      });
      await check(
        "Test Connection on a port with nothing on it fails as a device that could not be reached",
        async () => {
          const failure = await testRefused({ host: "127.0.0.1", port: 1 });
          must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
          must(failure.error.includes("the device could not be reached"), `the sentence is ${failure.error}`);
          return `${failure.status} ${failure.kind}: ${failure.error}`;
        },
      );

      await check("a limit is a limit, and every description's four-byte character arrives intact", async () => {
        const page = await run(interfaces(5));
        must(page.rowCount === 5, `asked for 5 rows and the device's answer became ${page.rowCount}`);
        const intact = page.rows.filter((row) => JSON.stringify(row).includes(FOUR_BYTE)).length;
        must(intact === 5, `${5 - intact} of 5 descriptions lost their four-byte character`);
        return `fields ${page.fields.join(", ")}`;
      });
      await check("a key value holding a slash addresses one entry, and not the list", async () => {
        const page = await run(
          JSON.stringify({ datastore: "running", path: `${MODULE}:interfaces/interface=ge-0%2F0%2F1`, limit: 10 }),
        );
        must(page.rowCount === 1, `the read answered ${page.rowCount} rows`);
        must(page.rows[0]?.name === "ge-0/0/1", `the entry read as ${JSON.stringify(page.rows[0]?.name)}`);
        return "ge-0/0/1";
      });
      await check("a path ending at a leaf answers the leaf's value as one row and one column", async () => {
        const page = await run(
          JSON.stringify({ datastore: "running", path: `${MODULE}:interfaces/interface=ge-0%2F0%2F1/description` }),
        );
        must(page.rowCount === 1, `the read answered ${page.rowCount} rows`);
        must(
          JSON.stringify(page.fields) === JSON.stringify(["description"]),
          `the fields are ${JSON.stringify(page.fields)}`,
        );
        const value = page.rows[0]?.description;
        must(value === `port 1 ${FOUR_BYTE} uplink`, `the leaf read as ${JSON.stringify(value)}`);
        return "ge-0/0/1 description";
      });
      await check("a write and an SQL statement are refused before anything is sent", async () => {
        const refusals = [];
        for (const statement of [
          "<edit-config><target><running/></target></edit-config>",
          "UPDATE interfaces SET enabled = false",
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, in order
          const failure = await refuse(statement);
          must(failure.kind === "query", `${statement}: kind ${failure.kind}: ${failure.error}`);
          must(failure.error.includes("reads a device and does not write to it"), `the sentence is ${failure.error}`);
          refusals.push(`${failure.status} ${failure.kind}`);
        }
        // The session is still the same session: a provider that refused by ending it would cost the user the console.
        must((await run(interfaces(1))).rowCount === 1, "the session that refused a write could not read afterwards");
        return refusals.join(" / ");
      });

      await check("the tree's datastores and modules are the device's, and a module's count is its own", async () => {
        const containers = async (parent?: string[]) =>
          answered<{ name: string }[]>(
            "POST /api/db/objects/containers",
            await studio.post("/api/db/objects/containers", { connection: DEVICE, ...(parent ? { parent } : {}) }),
          ).map((container) => container.name);
        const datastores = await containers();
        must(JSON.stringify(datastores) === JSON.stringify(DATASTORES), `the tree drew ${datastores.join(", ")}`);
        const modules = await containers(["running"]);
        must(modules.length === MODULES, `the tree drew ${modules.length} modules, the library reports ${MODULES}`);
        must(modules.includes(MODULE), `no ${MODULE} among the modules`);
        const counts = answered<Record<string, { count?: number; unavailable?: string }>>(
          "POST /api/db/objects/counts",
          await studio.post("/api/db/objects/counts", { connection: DEVICE, container: ["running", MODULE] }),
        );
        must(counts.node?.count === 1, `${MODULE} counted ${JSON.stringify(counts.node)} top-level nodes, wanted 1`);
        return `${datastores.length} datastores, ${modules.length} modules`;
      });
      await check("a module's Source is its YANG text, read from the device", async () => {
        const document = answered<{ parts: { text?: string; origin?: string }[] }>(
          "POST /api/db/objects/source",
          await studio.post("/api/db/objects/source", {
            connection: DEVICE,
            path: ["running", MODULE, "interfaces"],
            kind: "node",
          }),
        );
        const [part] = document.parts;
        must(part?.text?.startsWith(`module ${MODULE} {`) === true, `the text starts ${part?.text?.slice(0, 80)}`);
        must(part.origin === "stored", `the part's origin is ${part.origin}`);
        return `${part.text?.length} characters`;
      });
      await check(
        "a key level folds the interface list into one folder, and a prefix with no separator is refused",
        async () => {
          const scan = (pattern: string) =>
            studio.post("/api/db/keys/scan", { connection: DEVICE, pattern, cursor: "0", count: 100, level: true });
          const level = answered<{ keys: string[]; prefixes?: string[] }>(
            "POST /api/db/keys/scan",
            await scan(`running/${MODULE}:interfaces/`),
          );
          must(
            JSON.stringify(level.prefixes) === JSON.stringify([`running/${MODULE}:interfaces/interface/`]) &&
              level.keys.length === 0,
            `the level below interfaces holds ${JSON.stringify(level.prefixes)} and ${JSON.stringify(level.keys)}`,
          );
          const failure = refused("POST /api/db/keys/scan", await scan(`running/${MODULE}:interfaces`));
          must(failure.error.includes("ends with the separator"), `the sentence is ${failure.error}`);
          return `${failure.status} ${failure.kind}`;
        },
      );

      await check("health and the overview are built from what the device said", async () => {
        const health = answered<{ databaseSize: string; cacheHitRatio: string }>(
          "POST /api/db/health",
          await studio.post("/api/db/health", { connection: DEVICE }),
        );
        must(health.databaseSize === `${MODULES} modules in the YANG library`, `health reads ${health.databaseSize}`);
        must(health.cacheHitRatio === "unknown", `a cache ratio of ${health.cacheHitRatio} was reported`);
        const { overview } = answered<{ overview: { version: string; databaseSize: string } }>(
          "POST /api/db/monitoring",
          await studio.post("/api/db/monitoring", { connection: DEVICE, options: {} }),
        );
        must(overview.version === "NETCONF with NMDA (get-data)", `the version line reads ${overview.version}`);
        must(
          overview.databaseSize === `${DATASTORES.length} datastores, ${MODULES} modules`,
          `the size line reads ${overview.databaseSize}`,
        );
        return `${overview.version}; ${overview.databaseSize}`;
      });

      await check(
        "the device gave each session back, and the list reads as it did before any of this ran",
        async () => {
          // Netopeer2 refuses a new session when its table is full, so a session that opens after every check above is
          // the claim, measured the only way it can be; the read is that new session's.
          answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: DEVICE }));
          const after = await state();
          must(after === before, "the interface list changed during the run");
          return "unchanged";
        },
      );
    },
    async () => {
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: DEVICE }));
    },
  );
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

/**
 * Live check of a built Studio serving this package, by hand against a live broker: does every editor surface answer
 * over Studio's routes, and does the broker's retained set stay exactly as it was found?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests run the record over recorded bytes and a scripted broker, so they
 * say what the package answers to what a broker answered once. Only a running Studio and a real broker say what the
 * routes answer today, and only the broker says whether a run changed anything. So this script reads the broker's
 * retained set with its own client before and after a run of every surface, and fails on any line that differs.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; the retained set the hand step seeded; Test
 * Connection, and a password without TLS to a host that is not this machine refused before any socket with no password
 * in the answer; the Keys panel's first page against the seeded topics, a page narrowed by a prefix, and a refresh that
 * sees a topic retained after the first page; a topic's Source tab carrying its payload; the overview panel and health;
 * a statement sent to the editor, refused with the protocol's reason; with `--blocked`, a broker on a private address
 * refused by Studio's egress rule; and the retained set again, which must equal the first but for the one topic the
 * refresh check retained, which the script clears.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * HAND SETUP: the pinned Mosquitto of tests/fixtures/mqtt/mosquitto-2.1.2/agent-boundary/run.sh, or any Mosquitto 2.1.2
 * started with `docker run --memory 256m`, reachable from the host at LIBREDB_LIVE_MQTT_HOST and LIBREDB_LIVE_MQTT_PORT,
 * with a user that may read and write; then a built Studio started by the operator on the host, with local auth and
 * custom connections allowed for the admin. With `--blocked`, Studio runs with `DB_HTTP_BLOCK_PRIVATE_HOSTS=true` and
 * LIBREDB_LIVE_MQTT_HOST is a private address.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL         Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL      the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD   the admin's password
 *   LIBREDB_LIVE_MQTT_CONTAINER   the broker's container, whose `mosquitto_pub` and `mosquitto_sub` seed and read it
 *   LIBREDB_LIVE_MQTT_HOST        the broker's host as Studio reaches it
 *   LIBREDB_LIVE_MQTT_PORT        the broker's port as Studio reaches it
 *   LIBREDB_LIVE_MQTT_USER        a user that may read and write every topic
 *   LIBREDB_LIVE_MQTT_PASSWORD    that user's password
 *
 * RUN, from packages/provider-mqtt:
 *   bun run live:read-only
 *   bun run live:read-only -- --blocked
 *
 * The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  answered,
  mosquittoTimedRead,
  mosquittoTool,
  must,
  Outcomes,
  refused,
  requireEnvironment,
  servedEngine,
  sortedLines,
  Studio,
} from "./live-support";

const BLOCKED = process.argv.slice(2).includes("--blocked");

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MQTT_CONTAINER",
  "LIBREDB_LIVE_MQTT_HOST",
  "LIBREDB_LIVE_MQTT_PORT",
  "LIBREDB_LIVE_MQTT_USER",
  "LIBREDB_LIVE_MQTT_PASSWORD",
]);

const ENGINE = manifest.engines[0];
/** The run's own topics, under a prefix of its own, so two runs never read each other's. */
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
const SEEDED: Readonly<Record<string, string>> = {
  [`${RUN}/plant/line1/state`]: "RUN",
  [`${RUN}/plant/line2/state`]: '{"state":"IDLE"}',
  [`${RUN}/yard/gate`]: "closed",
};
const LATE_TOPIC = `${RUN}/plant/line3/state`;

const outcomes = new Outcomes();
const check = outcomes.check.bind(outcomes);

/** The broker's client inside its container, as the read and write user, against its own listener. */
const client = (name: string, ...args: string[]) =>
  mosquittoTool(
    env.LIBREDB_LIVE_MQTT_CONTAINER,
    name,
    "-u",
    env.LIBREDB_LIVE_MQTT_USER,
    "-P",
    env.LIBREDB_LIVE_MQTT_PASSWORD,
    ...args,
  );

/** Retains `payload` on `topic`. */
const retain = (topic: string, payload: string) => client("mosquitto_pub", "-r", "-t", topic, "-m", payload);

/** Clears the retained message on `topic`: a retained message of zero bytes. */
const clear = (topic: string) => client("mosquitto_pub", "-r", "-t", topic, "-n");

/** The run's retained set: every retained topic under the run's prefix and its payload, one line each, sorted. */
function retainedSet(): string[] {
  const answer = mosquittoTimedRead(
    env.LIBREDB_LIVE_MQTT_CONTAINER,
    "-u",
    env.LIBREDB_LIVE_MQTT_USER,
    "-P",
    env.LIBREDB_LIVE_MQTT_PASSWORD,
    "-t",
    `${RUN}/#`,
    "-v",
    "--retained-only",
    "-W",
    "2",
  );
  return sortedLines(answer);
}

/** An inline connection to the broker, as the connection form sends one, filtered to the run's own topics. */
function connection(extra: object = {}): Record<string, unknown> {
  return {
    id: `live-mqtt-${RUN}`,
    name: "mqtt live check",
    type: "mqtt",
    host: env.LIBREDB_LIVE_MQTT_HOST,
    port: Number(env.LIBREDB_LIVE_MQTT_PORT),
    user: env.LIBREDB_LIVE_MQTT_USER,
    password: env.LIBREDB_LIVE_MQTT_PASSWORD,
    database: `${RUN}/#`,
    // The broker is on this machine's loopback or a lab network, and the hand step runs it without TLS.
    allowInsecureAuth: true,
    ...extra,
  };
}

interface KeyPage {
  readonly keys: string[];
  readonly cursor: string;
  readonly types: Record<string, string>;
  readonly readOutcome?: { readonly scope: string; readonly endReason: string };
}

const page = async (studio: Studio, body: object = {}) =>
  answered<KeyPage>(
    "POST /api/db/keys/scan",
    await studio.post("/api/db/keys/scan", { connection: connection(), cursor: "0", count: 100, ...body }),
  );

async function main(): Promise<void> {
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  await check("the served engine matches the manifest", () =>
    servedEngine(studio, {
      objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
      monitoring: ENGINE.facets.monitoring,
    }),
  );

  if (BLOCKED) {
    await check("a broker on a private address is refused by Studio's egress rule, and nothing is read", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: connection() }),
      );
      return `${failure.status} ${failure.kind ?? ""}: ${failure.error}`;
    });
    outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
    return;
  }

  for (const [topic, payload] of Object.entries(SEEDED)) retain(topic, payload);
  const before = retainedSet();
  await check("the hand step's retained set holds the run's three topics", () => {
    must(before.length === 3, `the broker retained ${before.length} topics under the run's prefix`);
    return `${before.length} retained topics`;
  });

  try {
    await check("Test Connection reads the broker", async () => {
      answered(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: connection() }),
      );
      return "answered";
    });

    await check(
      "a password without TLS to a remote host is refused before any socket, and the answer holds no password",
      async () => {
        const failure = refused(
          "POST /api/db/test-connection",
          await studio.post("/api/db/test-connection", {
            connection: connection({ host: "broker.example.invalid", allowInsecureAuth: false }),
          }),
        );
        must(failure.error.includes("without TLS"), `the refusal says: ${failure.error}`);
        must(!JSON.stringify(failure).includes(env.LIBREDB_LIVE_MQTT_PASSWORD), "the refusal carries the password");
        return `${failure.status} ${failure.kind ?? ""}`;
      },
    );

    await check("the Keys panel's first page lists the seeded topics, each retained, and ends the walk", async () => {
      const first = await page(studio);
      must(
        JSON.stringify(first.keys) === JSON.stringify(Object.keys(SEEDED).sort()),
        `the page listed ${JSON.stringify(first.keys)}`,
      );
      must(first.cursor === "0", `the page's cursor is ${first.cursor}`);
      must(
        first.keys.every((key) => first.types[key] === "retained"),
        `the types are ${JSON.stringify(first.types)}`,
      );
      must(first.readOutcome?.scope !== "complete", "the page claims a complete read");
      return `${first.keys.length} topics, ${first.readOutcome?.scope ?? "no outcome"}`;
    });

    await check("a page narrowed by a prefix lists that branch alone", async () => {
      const narrowed = await page(studio, { pattern: `${RUN}/plant/` });
      must(
        JSON.stringify(narrowed.keys) === JSON.stringify([`${RUN}/plant/line1/state`, `${RUN}/plant/line2/state`]),
        `the narrowed page listed ${JSON.stringify(narrowed.keys)}`,
      );
      return `${narrowed.keys.length} topics`;
    });

    await check("a refresh reads the broker again and lists a topic retained after the first page", async () => {
      retain(LATE_TOPIC, "RUN");
      // Clearing the prefix changes the pattern served last, so this page narrows the read held and reads nothing; only
      // a first page with the pattern served last is a refresh, as the panel's refresh sends it.
      const widened = await page(studio);
      must(!widened.keys.includes(LATE_TOPIC), `the widened page read the broker: ${JSON.stringify(widened.keys)}`);
      const refreshed = await page(studio);
      must(refreshed.keys.includes(LATE_TOPIC), `the refreshed page listed ${JSON.stringify(refreshed.keys)}`);
      return `${widened.keys.length} topics held, ${refreshed.keys.length} after the refresh`;
    });

    await check("a topic's Source tab carries its payload", async () => {
      const topic = `${RUN}/plant/line2/state`;
      const document = answered<{ parts: { id: string; text?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: connection(), path: [topic], kind: "topic" }),
      );
      const payload = document.parts.find((part) => part.id === "payload");
      must(payload?.text?.includes("IDLE") === true, `the payload part is ${JSON.stringify(payload)}`);
      return `parts ${document.parts.map((part) => part.id).join(", ")}`;
    });

    await check("the overview panel and health answer from the last read", async () => {
      const monitoring = answered<{ overview?: { version?: string } }>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", { connection: connection() }),
      );
      must(monitoring.overview?.version === "MQTT 5.0", `the overview is ${JSON.stringify(monitoring.overview)}`);
      const health = answered<{ databaseSize?: string }>(
        "POST /api/db/health",
        await studio.post("/api/db/health", { connection: connection() }),
      );
      must(/\d+ topics?$/.test(health.databaseSize ?? ""), `health is ${JSON.stringify(health)}`);
      return `overview ${monitoring.overview?.version}, health ${health.databaseSize}`;
    });

    await check("a statement sent to the editor is refused, and nothing is published", async () => {
      const failure = refused(
        "POST /api/db/query",
        await studio.post("/api/db/query", { connection: connection(), sql: '{"read": "window"}' }),
      );
      return `${failure.status} ${failure.kind ?? ""}: ${failure.error}`;
    });
  } finally {
    clear(LATE_TOPIC);
    await check("the broker's retained set is as the run found it", () => {
      const after = retainedSet();
      must(
        JSON.stringify(after) === JSON.stringify(before),
        `before ${before.join(" | ")}, after ${after.join(" | ")}`,
      );
      return `${after.length} retained topics, unchanged`;
    });
    for (const topic of Object.keys(SEEDED)) clear(topic);
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: connection() }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

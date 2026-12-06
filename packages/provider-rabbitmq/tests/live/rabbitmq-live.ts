/**
 * Live check of a built Studio serving this package over its HTTP routes, against a RabbitMQ broker the package's seed
 * filled (tests/fixtures/docker/README.md): does every editor surface answer over Studio's routes what the broker
 * holds, does Test Connection say what the broker lets the user read, and does nothing Studio does take a message
 * from any classic or quorum queue or leave a connection behind?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's seam guard is syntactic: it proves the AMQP client has no encoder for a
 * take. Only the broker can say that nothing was taken, so this check asks the broker's own counters (the oracle of
 * tests/helpers/rabbitmq-oracle.ts) before and after every surface, and proves the oracle can see a take with one
 * control take of its own. The replays under tests/fixtures say what the package answered to what a broker sent once;
 * only a running Studio and a running broker say what the routes answer today.
 *
 * WHAT IT CHECKS, in order: the broker's digest is the one the manifest's compatibility names as tested for its
 * version; the served engine against the manifest; Test Connection as `studio-wide-read` names the readable classic
 * and quorum queues of `/` (with `--plugin=absent`, against a broker without rabbitmq_stream_management, none), with
 * no AMQP port it answers the manifest's caution, and as `studio-reader` it answers no caution; the tree's two virtual
 * hosts, each one's counts, and the streams of `/` equal to the seed's in byte order; every listed object's Source and
 * every stream's describe; a read of every seeded stream from "first", whose offsets and body sizes are the seed's (a
 * body the broker re-encodes excepted, ./rabbitmq-expected.ts) and whose poison streams end with the broker's 541
 * sentence, and st-events read from every other `from` form; a running
 * read stopped through Studio's cancel route; the overview panel and health; then, a second after the last read, no
 * classic or quorum queue's take counters moved (with `--dedicated`, the broker-wide ones neither), the control take
 * moved its queue's by exactly one, and 6 s after the run the broker lists no connection named LibreDB Studio, with a
 * positive control of its own. When the run states that Studio was started with `DB_HTTP_BLOCK_PRIVATE_HOSTS=true`,
 * it checks instead that Test Connection to the broker's private address is refused by that setting, since every other
 * check needs that address reachable.
 *
 * Not carried from Studio's legacy read-only check, which drove the legacy provider's class directly (each is held by
 * the package's own tests over the captures, or probed by hand at the server leg): the consume 403 on a stream
 * `studio-reader`'s pattern does not name, which needs a read the record refuses no differently; the count of AMQP
 * dials the reads made, which Studio's routes do not expose (the counters' comparison reads the reads' effect
 * instead); Studio's version in the AMQP client properties during a read, held by the package's codec test.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the broker started and seeded as tests/fixtures/docker/README.md says (`rabbitmq` and `rabbitmq-init`, or the
 * CI step's broker and seed), reachable from Studio and from this check at RABBITMQ_LIVE_HOST; then a built Studio
 * with local auth and custom connections allowed for the admin. Studio sends a password without TLS only to this
 * machine or through an SSH tunnel, so the host is a loopback address.
 *
 * ENVIRONMENT, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000 (required)
 *   LIBREDB_LIVE_ADMIN_EMAIL            Studio's admin's email (required)
 *   LIBREDB_LIVE_ADMIN_PASSWORD         Studio's admin's password (required)
 *   LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS   `true` when Studio was started with DB_HTTP_BLOCK_PRIVATE_HOSTS=true, else
 *                                       `false`: the run never guesses it (required)
 *   RABBITMQ_LIVE_DIGEST, RABBITMQ_LIVE_ADMIN_PASSWORD and RABBITMQ_LIVE_FIXTURE_PASSWORD (required), and
 *   RABBITMQ_LIVE_HOST, RABBITMQ_LIVE_MANAGEMENT_PORT, RABBITMQ_LIVE_AMQP_PORT, RABBITMQ_LIVE_PROMETHEUS_PORT and
 *   RABBITMQ_LIVE_ADMIN_USER, as tests/helpers/rabbitmq-live.ts reads them for the seed
 *
 * RUN, from packages/provider-rabbitmq:
 *   bun run live:rabbitmq -- [--dedicated] [--plugin=present|absent] [--strict]
 *
 * `--dedicated` says the broker serves this run alone (CI, or a compose broker just started), which makes the
 * broker-wide take counters meaningful too; `--strict`, as CI runs it, fails a run that measured less than it claims:
 * one without `--dedicated`. It takes one message from q-canary, the control, and publishes one there when it is empty;
 * every other request is a read. The test runner never collects it: it excludes every `live` directory of a test root
 * by name, and the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { setTimeout as sleep } from "node:timers/promises";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { cancelWarning, conversionAfter, conversionNoRowKeyword, readableQueuesCaution } from "../../src/errors";
import { RABBITMQ_PREFETCH_MAX } from "../../src/limits";
import { basicGetOnce } from "../helpers/rabbitmq-basic-get";
import {
  AdminApi,
  liveTarget,
  RABBITMQ_PINNED_DIGESTS,
  type RabbitMQLiveTarget,
  segment,
} from "../helpers/rabbitmq-live";
import {
  type CounterRows,
  controlMoved,
  globalTakeCounters,
  parseDeliveryMetrics,
  rowDifferences,
} from "../helpers/rabbitmq-oracle";
import { TestAmqpConnection, TestPublisher } from "../helpers/rabbitmq-test-amqp091";
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";
import { deliveredBodyBytes } from "./rabbitmq-expected";
import { RABBITMQ_FIXTURE_VHOSTS, RABBITMQ_SEED_TABLE } from "./rabbitmq-seed";

const argv = process.argv.slice(2);
const STRICT = argv.includes("--strict");
const DEDICATED = argv.includes("--dedicated");
const PLUGIN = argv.find((arg) => arg.startsWith("--plugin="))?.slice("--plugin=".length) ?? "present";
if (PLUGIN !== "present" && PLUGIN !== "absent")
  throw new Error("--plugin takes present or absent, and nothing was sent");

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS",
]);
if (!["true", "false"].includes(env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS)) {
  throw new Error("LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS must be true or false, and nothing was sent");
}
const BLOCKS_PRIVATE_HOSTS = env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS === "true";
const TARGET: RabbitMQLiveTarget = liveTarget();

const ENGINE = manifest.engines[0];
const COMPATIBILITY = manifest.compatibility[0];
const CANARY = "q-canary";
/** The name the package's AMQP client gives every connection it opens (`connection_name` in src/amqp/codec.ts). */
const STUDIO_CONNECTION_NAME = "LibreDB Studio";
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
/**
 * How long after sending a read from "next" the cancel check sends its first cancel: well inside the read's 1 s idle
 * stop, and past the time its consume takes to start on a broker beside Studio (a cancel sent about 50 ms after the
 * read stopped it running, on the legacy provider and on this package alike, at the server leg of #2912).
 */
const CANCEL_AFTER_MS = 250;

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, TARGET.adminPassword, TARGET.fixturePassword]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly warnings?: readonly (string | { readonly message?: string })[];
}

const notices = (warnings: Page["warnings"]): string[] =>
  (warnings ?? []).map((one) => (typeof one === "string" ? one : (one.message ?? "")));

/** An inline connection as the connection form sends one, as `user`, with the AMQP port unless `amqp` is false. */
function connection(name: string, user: string, amqp = true): Row {
  return {
    id: `live-rabbitmq-${RUN}-${name}`,
    name: `rabbitmq live check (${name})`,
    type: "rabbitmq",
    host: TARGET.host,
    port: TARGET.managementPort,
    ...(amqp ? { amqpPort: String(TARGET.amqpPort) } : {}),
    user,
    password: TARGET.fixturePassword,
  };
}

const WIDE = connection("wide", "studio-wide-read");
const READER = connection("reader", "studio-reader");
const BROWSE_ONLY = connection("browse-only", "studio-wide-read", false);

/** Names in byte order, the order the management API sorts them in. */
const byteOrder = (names: readonly string[]): string[] =>
  [...names].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));

const readRequest = (vhost: string, stream: string, from: string, limit: number): string =>
  `{"vhost": ${JSON.stringify(vhost)}, "stream": ${JSON.stringify(stream)}, "from": ${from}, "limit": ${limit}}`;

async function scrape(): Promise<Record<string, CounterRows>> {
  const out: Record<string, CounterRows> = {};
  for (const vhost of RABBITMQ_FIXTURE_VHOSTS) {
    // oxlint-disable-next-line no-await-in-loop -- one vhost at a time, in order
    const response = await fetch(
      `http://${TARGET.host}:${TARGET.prometheusPort}/metrics/detailed?family=queue_delivery_metrics&vhost=${segment(vhost)}`,
      { signal: AbortSignal.timeout(30_000) },
    );
    if (response.status !== 200)
      throw new Error(`The oracle is broken: /metrics/detailed answered ${response.status}.`);
    // oxlint-disable-next-line no-await-in-loop -- one vhost at a time, in order
    out[vhost] = parseDeliveryMetrics(await response.text(), vhost);
  }
  return out;
}

async function globals(): Promise<Readonly<Record<string, number>>> {
  const response = await fetch(`http://${TARGET.host}:${TARGET.prometheusPort}/metrics`, {
    signal: AbortSignal.timeout(30_000),
  });
  return globalTakeCounters(await response.text());
}

async function studioConnections(admin: AdminApi): Promise<number> {
  const listed = await admin.json<{ client_properties?: { connection_name?: string } }[]>(
    "/api/connections?columns=client_properties",
  );
  return listed.filter((entry) => entry.client_properties?.connection_name === STUDIO_CONNECTION_NAME).length;
}

async function main(): Promise<void> {
  console.log(`RabbitMQ live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);

  await check("the broker runs the image the manifest names as tested for its version", () => {
    const version = RABBITMQ_PINNED_DIGESTS[TARGET.digest];
    const tested = COMPATIBILITY?.tested.find((entry) => entry.version === version);
    must(tested !== undefined, `the manifest names no tested ${String(version)}`);
    must(tested.image.digest === TARGET.digest, `RABBITMQ_LIVE_DIGEST is not the manifest's ${String(version)} digest`);
    return `${tested.image.repository} ${version} at ${TARGET.digest}`;
  });

  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const testConnection = (target: Row) => studio.post("/api/db/test-connection", { connection: target });
  /** A Test Connection that must succeed, answered with its cautions. */
  const cautions = async (target: Row): Promise<string[]> => {
    const answer = answered<{ success: boolean; message: string; warnings?: Page["warnings"] }>(
      "POST /api/db/test-connection",
      await testConnection(target),
    );
    must(answer.success, `the test answered ${answer.message}`);
    return notices(answer.warnings);
  };

  await check("the served engine matches the manifest", () =>
    servedEngine(studio, {
      id: ENGINE.id,
      objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
      monitoring: ENGINE.facets.monitoring,
    }),
  );

  if (BLOCKS_PRIVATE_HOSTS) {
    await check(
      "Test Connection to the broker's private address is refused by DB_HTTP_BLOCK_PRIVATE_HOSTS",
      async () => {
        const failure = refused("POST /api/db/test-connection", await testConnection(WIDE));
        must(failure.error.includes("DB_HTTP_BLOCK_PRIVATE_HOSTS"), `${failure.kind}: ${failure.error}`);
        return `${failure.status} ${failure.kind}: ${failure.error}`;
      },
    );
    outcomes.finish(`${env.LIBREDB_LIVE_BASE_URL}, which blocks private hosts, so no other check ran`);
    return;
  }

  const admin = new AdminApi(TARGET);
  const amqpAdmin = {
    host: TARGET.host,
    port: TARGET.amqpPort,
    vhost: "/",
    username: TARGET.adminUser,
    password: TARGET.adminPassword,
  };
  const scraped = await scrape();
  await check("the queue_delivery_metrics family is present", () => Object.keys(scraped).join(", "));
  const canary = await admin.json<{ messages?: number }>(`/api/queues/%2F/${CANARY}?columns=messages`);
  if ((canary.messages ?? 0) === 0) {
    const publisher = await TestPublisher.open(amqpAdmin);
    await publisher.publish("", CANARY, new TextEncoder().encode("canary"));
    await publisher.close();
  }
  const guarded: Record<string, string[]> = {};
  for (const vhost of RABBITMQ_FIXTURE_VHOSTS) {
    // oxlint-disable-next-line no-await-in-loop -- one vhost at a time, in order
    const queues = await admin.json<{ name: string; type: string }[]>(
      `/api/queues/${segment(vhost)}?columns=name,type`,
    );
    guarded[vhost] = queues
      .filter((queue) => queue.type === "classic" || queue.type === "quorum")
      .map((queue) => queue.name)
      .filter((name) => name !== CANARY);
  }
  const before = await scrape();
  const globalBefore = DEDICATED ? await globals() : {};

  /** One read on `target`, answered as a page or as the refusal Studio's route answered. */
  const query = (target: Row, sql: string, queryId?: string) =>
    studio.post("/api/db/query", { connection: target, sql, ...(queryId === undefined ? {} : { queryId }) });
  const read = async (sql: string): Promise<Page> => answered<Page>("POST /api/db/query", await query(WIDE, sql));

  const opened: Row[] = [WIDE, READER, BROWSE_ONLY];
  try {
    if (PLUGIN === "present") {
      await check("Test Connection as studio-wide-read names the readable classic and quorum queues of /", async () => {
        const said = await cautions(WIDE);
        const expected = readableQueuesCaution(
          "/",
          ["q-canary", "q-classic-dead", "q-classic-empty", "q-classic-orders", "q-quorum-nodlx"],
          1,
          0,
        );
        must(said.includes(expected), said.join(" | "));
        return said.join(" | ");
      });
    } else {
      await check("Test Connection without the plugin names no queue", async () => {
        const said = await cautions(WIDE);
        must(
          said.every((message) => !message.includes("can read classic or quorum")),
          said.join(" | "),
        );
        return said.join(" | ") || "no caution";
      });
    }
    await check("Test Connection with no AMQP port answers the manifest's caution", async () => {
      const said = await cautions(BROWSE_ONLY);
      const sentence = ENGINE.cautions.find((caution) => caution.id === "amqp-port-empty")?.sentence ?? "";
      must(sentence !== "" && said.includes(sentence), said.join(" | "));
      return sentence;
    });
    await check("Test Connection as studio-reader answers no caution", async () => {
      const said = await cautions(READER);
      must(said.length === 0, said.join(" | "));
      return "no caution";
    });

    await check("the tree lists both fixture virtual hosts and counts each", async () => {
      const containers = answered<{ name: string }[]>(
        "POST /api/db/objects/containers",
        await studio.post("/api/db/objects/containers", { connection: WIDE }),
      ).map((container) => container.name);
      const missing = RABBITMQ_FIXTURE_VHOSTS.filter((vhost) => !containers.includes(vhost));
      must(missing.length === 0, `no ${missing.join(", ")} among ${containers.join(", ")}`);
      for (const vhost of RABBITMQ_FIXTURE_VHOSTS) {
        // oxlint-disable-next-line no-await-in-loop -- one vhost at a time, in order
        answered(
          "POST /api/db/objects/counts",
          await studio.post("/api/db/objects/counts", { connection: WIDE, container: [vhost] }),
        );
      }
      return containers.join(", ");
    });
    await check("the Streams listing of / is the seed's streams of /, in byte order", async () => {
      const listed = answered<{ name: string }[]>(
        "POST /api/db/objects/list",
        await studio.post("/api/db/objects/list", { connection: WIDE, container: ["/"], kind: "stream" }),
      ).map((object) => object.name);
      const seeded = byteOrder(
        RABBITMQ_SEED_TABLE.filter((q) => q.vhost === "/" && q.type === "stream").map((q) => q.name),
      );
      must(
        JSON.stringify(listed) === JSON.stringify(seeded),
        `listed ${listed.join(", ")}; seeded ${seeded.join(", ")}`,
      );
      return `${listed.length} streams`;
    });
    for (const vhost of RABBITMQ_FIXTURE_VHOSTS) {
      for (const kind of ["stream", "queue", "exchange"]) {
        // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
        await check(`every ${kind} of ${vhost} has a Source, and every stream a describe`, async () => {
          const listed = answered<{ name: string; path: string[] }[]>(
            "POST /api/db/objects/list",
            await studio.post("/api/db/objects/list", { connection: WIDE, container: [vhost], kind }),
          );
          for (const object of listed) {
            // oxlint-disable-next-line no-await-in-loop -- one object at a time, in order
            answered(
              `POST /api/db/objects/source ${object.name}`,
              await studio.post("/api/db/objects/source", { connection: WIDE, path: object.path, kind }),
            );
            if (kind === "stream") {
              // oxlint-disable-next-line no-await-in-loop -- one object at a time, in order
              answered(
                `POST /api/db/objects/describe ${object.name}`,
                await studio.post("/api/db/objects/describe", { connection: WIDE, path: object.path, kind }),
              );
            }
          }
          return `${listed.length} objects`;
        });
      }
    }

    for (const queue of RABBITMQ_SEED_TABLE.filter((q) => q.type === "stream")) {
      const request = readRequest(queue.vhost, queue.name, '"first"', 50);
      const poison = queue.messages.some((message) => message.note.startsWith("poison"));
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(
        `a read of ${queue.vhost} ${queue.name} from "first" answers the seed's offsets and body sizes`,
        async () => {
          const answer = await query(WIDE, request);
          if (poison) {
            // A poison stream read from "first" ends with the broker's 541: after the rows before it, or before any row.
            const page = answer.status === 200 ? (answer.body as Page) : undefined;
            const rows = page?.rows ?? [];
            const last = rows.length > 0 ? BigInt(String(rows[rows.length - 1]?.offset)) : null;
            const expected =
              last === null
                ? conversionNoRowKeyword('"first"', false, queue.vhost, queue.name)
                : conversionAfter(last, RABBITMQ_PREFETCH_MAX, queue.vhost, queue.name);
            const said = page === undefined ? [refused("POST /api/db/query", answer).error] : notices(page.warnings);
            must(said.includes(expected), said.join(" | "));
            return `${rows.length} rows, then the 541 sentence`;
          }
          const page = answered<Page>("POST /api/db/query", answer);
          for (const row of page.rows) {
            const offset = Number(row.offset);
            const message = queue.messages[offset];
            must(message !== undefined, `offset ${String(row.offset)} is past the seed's ${queue.messages.length}`);
            const expected = deliveredBodyBytes(message);
            if (expected === null) continue;
            must(
              Number(row.payload_bytes) === expected,
              `offset ${offset}: ${String(row.payload_bytes)} bytes, the seed's ${expected}`,
            );
          }
          return `${page.rows.length} rows`;
        },
      );
    }
    for (const from of [
      '"last"',
      '"next"',
      '{"offset": 990}',
      '{"age": "1h"}',
      '{"timestamp": "2000-01-01T00:00:00Z"}',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`a read of st-events from ${from} answers`, async () => {
        const page = await read(readRequest("/", "st-events", from, 50));
        if (from === '{"offset": 990}')
          must(String(page.rows[0]?.offset) === "990", `first offset ${String(page.rows[0]?.offset)}`);
        return `${page.rows.length} rows`;
      });
    }

    await check(
      "a running read is stopped through Studio's cancel route, with the package's cancel warning",
      async () => {
        // A read from "next" waits for a message that never comes until its idle stop, 1 s after its consume started, so
        // it is running while the cancel is sent. The first cancel waits CANCEL_AFTER_MS: a cancel that reaches the run
        // after it is registered and before its consume starts stops it before it started (499, nothing read), which is
        // Studio's answer for a read that was never running, not this check's case. Then the cancel is sent every 100 ms
        // until the run is registered and stopped, or the read has ended.
        const queryId = `${RUN}-cancel`;
        const running = query(WIDE, readRequest("/", "st-events", '"next"', 50), queryId);
        // Set by the read's own answer, so the loop below stops sending once the read has ended.
        const reading = { settled: false };
        void running.then(() => {
          reading.settled = true;
        });
        await sleep(CANCEL_AFTER_MS);
        let cancelled = false;
        while (!cancelled && !reading.settled) {
          // oxlint-disable-next-line no-await-in-loop -- one cancel at a time, until one lands
          const answer = answered<{ cancelled: boolean }>(
            "POST /api/db/cancel",
            await studio.post("/api/db/cancel", { connection: WIDE, queryId }),
          );
          cancelled = answer.cancelled;
          // oxlint-disable-next-line no-await-in-loop -- the next try waits its turn
          if (!cancelled) await sleep(100);
        }
        const page = answered<Page>("POST /api/db/query", await running);
        must(cancelled, "the read ended before a cancel reached it");
        must(notices(page.warnings).includes(cancelWarning(null)), notices(page.warnings).join(" | "));
        return cancelWarning(null);
      },
    );

    await check("the overview panel and health answer", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", { connection: WIDE, options: {} }),
      );
      const offered = Object.entries(ENGINE.facets.monitoring)
        .filter(([, state]) => state === "offered")
        .map(([panel]) => panel);
      const missing = offered.filter((panel) => monitoring[panel] === undefined);
      must(missing.length === 0, `no ${missing.join(", ")} in ${Object.keys(monitoring).join(", ")}`);
      const health = answered<Row>("POST /api/db/health", await studio.post("/api/db/health", { connection: WIDE }));
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });
  } finally {
    for (const target of opened) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: target }));
    }
  }
  await sleep(1000);

  const after = await scrape();
  for (const vhost of RABBITMQ_FIXTURE_VHOSTS) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`no classic or quorum queue in ${vhost} was taken from (${guarded[vhost]?.length} guarded)`, () => {
      const differences = rowDifferences(guarded[vhost] ?? [], before[vhost] ?? {}, after[vhost] ?? {});
      must(differences.length === 0, differences.join("; "));
      return "no counter moved";
    });
  }
  await check("the broker-wide classic and quorum take counters did not move", async () => {
    if (!DEDICATED) {
      must(!STRICT, "the run is not --dedicated, and --strict refuses a run that measured less than it claims");
      return "not measured: the broker serves more than this run";
    }
    const globalAfter = await globals();
    const moved = Object.keys({ ...globalBefore, ...globalAfter }).filter(
      (key) => globalBefore[key] !== globalAfter[key],
    );
    must(moved.length === 0, moved.join(", "));
    return "none moved";
  });

  await check("the control take got the canary's message and moved queue_get_total by exactly 1", async () => {
    const take = await basicGetOnce(
      { ...amqpAdmin, username: "studio-wide-read", password: TARGET.fixturePassword },
      CANARY,
    );
    must(take.kind === "get-ok", take.kind);
    await sleep(1000);
    const control = await scrape();
    const verdict = controlMoved(after["/"] ?? {}, control["/"] ?? {}, CANARY);
    must(verdict === null, verdict ?? "");
    return "moved by 1";
  });

  await sleep(6000);
  const leftover = await studioConnections(admin);
  await check("the connection listing sees a connection named LibreDB Studio (the control)", async () => {
    const marker = await TestAmqpConnection.open(amqpAdmin, STUDIO_CONNECTION_NAME);
    let seen = 0;
    try {
      for (let attempt = 0; attempt < 20 && seen === 0; attempt++) {
        // oxlint-disable-next-line no-await-in-loop -- the listing is asked again until it shows the marker
        seen = await studioConnections(admin);
        // oxlint-disable-next-line no-await-in-loop -- the next try waits its turn
        if (seen === 0) await sleep(500);
      }
    } finally {
      await marker.close();
    }
    must(seen === 1, `${seen} listed`);
    return "1 listed";
  });
  await check("6 s after the run, no connection named LibreDB Studio is left", () => {
    must(leftover === 0, `${leftover} left`);
    return "none left";
  });

  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

/**
 * Live check of a built Studio serving this package over its HTTP routes, against the fixture's agent and adapter
 * (tests/fixtures/docker/init, the `mtconnect` and `mtconnect-adapter` services of Studio's `database-compose.yml`, or
 * CI's pinned pair): does every editor surface answer over Studio's routes what the agent holds, does a request this
 * provider never sends stay unsent, and does a session keep reading as the agent's buffer moves?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay captures of one frozen moment (tests/fixtures/mtconnect),
 * through the record. An agent's buffer does not stand still: sequence numbers advance while a session is open, and a
 * window read at connect is a fact with an expiry date. Only a running Studio and a running agent say whether a
 * session still reads a minute after it connected, and what the routes answer today.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; the agent's digest against the manifest's tested
 * image; Test Connection on the agent and on a port with nothing on it (a connection failure); the tree's device with
 * its data items and conditions; an asset's Source, the agent's stored document, and a data item's Source refused
 * before anything is sent (400, outcome not-sent, naming the kind); each of the nine routes of the console data from
 * the editor; a PUT, `/cancel` and a streaming key refused before anything is sent; a sequence the buffer reached after
 * the session connected still read; the overview panel the manifest offers, and health.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts. It replaces Studio's legacy
 * tests/live/mtconnect-live-check.ts, which drove the legacy provider's class directly.
 *
 * SETUP: the agent and its adapter up and the agent reading the adapter (`ConnectionStatus` ESTABLISHED on
 * `/current`), reachable from Studio at LIBREDB_LIVE_MTCONNECT_HOST and LIBREDB_LIVE_MTCONNECT_PORT; then a built
 * Studio with local auth and custom connections allowed for the admin.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    Studio's admin's password
 *   LIBREDB_LIVE_MTCONNECT_HOST    the agent's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_MTCONNECT_PORT    the agent's port as Studio reaches it, 17322 from the host under compose
 * and, optionally, MTCONNECT_LIVE_DIGEST, the digest the agent was started from: unset, the digest item is not
 * measured and says so; with `--strict`, as CI runs it, an item that is not measured fails the run.
 *
 * RUN, from packages/provider-mtconnect:
 *   bun run live:mtconnect
 *   bun run live:mtconnect -- --strict
 *
 * It writes nothing to the agent: every request it sends is a GET, and the refusals it checks are Studio's, before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  answered,
  must,
  Outcomes,
  refused,
  refusedKind,
  requireEnvironment,
  servedEngine,
  Studio,
} from "./live-support";

const STRICT = process.argv.slice(2).includes("--strict");

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MTCONNECT_HOST",
  "LIBREDB_LIVE_MTCONNECT_PORT",
]);

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
/** The fixture's device, its X axis position and its tool asset (tests/fixtures/docker/init/devices.xml, adapter.py). */
const DEVICE = "LIBREDB-LATHE-1722";
const POSITION = "Xposition";
const ASSET = "TOOL-1722";
/** The adapter sends a position every ten seconds, so this is one step of the buffer plus slack. */
const STEP_MS = 12_000;

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
}

/** An inline connection to the fixture's agent, as the connection form sends one. */
function connection(name: string, port: string | number = env.LIBREDB_LIVE_MTCONNECT_PORT): Row {
  return {
    id: `live-mtconnect-${RUN}-${name}`,
    name: `mtconnect live check (${name})`,
    type: "mtconnect",
    host: env.LIBREDB_LIVE_MTCONNECT_HOST,
    port: Number(port),
  };
}

const AGENT = connection("agent");

/** One request line per route of the console data, in its order, each read against the fixture. */
const ROUTE_REQUESTS: readonly string[] = ENGINE.editor.language.consoleData.routes.map((route) => {
  const path = route.template.replace("{device}", DEVICE).replace("{assetIds}", ASSET);
  return route.op === "sample" ? `/${path}?count=5` : `/${path}`;
});

/** The highest sequence a page's rows carry. */
const highestSequence = (page: Page): number =>
  Math.max(...page.rows.map((row) => Number(row.sequence)).filter((sequence) => Number.isFinite(sequence)));

async function main(): Promise<void> {
  console.log(`MTConnect live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console request on the agent, answered as a page. */
  const run = async (sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: AGENT, sql }));
  /** One console request on the agent that must be refused, answered as Studio's failure body. */
  const refuse = async (sql: string) =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: AGENT, sql }));

  try {
    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("the agent this ran against is the one the manifest states as tested", () => {
      // CI exports the digest it started the agent from; this item holds it equal to the manifest's compatibility.
      // Unset means a hand run, and the item says it was not measured rather than passing.
      const declared = process.env.MTCONNECT_LIVE_DIGEST;
      if (declared === undefined || declared === "") {
        must(!STRICT, "MTCONNECT_LIVE_DIGEST is not set, and --strict refuses a run that measured less than it claims");
        return "not measured: MTCONNECT_LIVE_DIGEST is not set";
      }
      const tested = manifest.compatibility.flatMap((entry) => entry.tested.map((one) => one.image.digest));
      must(
        tested.includes(declared),
        `the agent was started from ${declared}, the manifest tests ${tested.join(", ")}`,
      );
      return declared;
    });

    await check("Test Connection on the agent succeeds", async () => {
      const answer = answered<{ success: boolean; message: string }>(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: AGENT }),
      );
      must(answer.success, `the test answered ${answer.message}`);
      return answer.message;
    });
    await check("Test Connection on a port with nothing on it is a connection failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: { ...connection("silent", 1), host: "127.0.0.1" } }),
      );
      must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    await check("the tree shows the fixture's device, its data items and its conditions", async () => {
      const devices = answered<{ name: string }[]>(
        "POST /api/db/objects/containers",
        await studio.post("/api/db/objects/containers", { connection: AGENT }),
      );
      must(
        devices.some((device) => device.name === DEVICE),
        `no ${DEVICE} among ${devices.map((d) => d.name).join(", ")}`,
      );
      const list = async (kind: string) =>
        answered<{ name: string }[]>(
          "POST /api/db/objects/list",
          await studio.post("/api/db/objects/list", { connection: AGENT, container: [DEVICE], kind }),
        );
      const items = await list("dataitem");
      must(
        items.some((item) => item.name.endsWith(`/${POSITION}`)),
        `no ${POSITION} among ${items.map((i) => i.name).join(", ")}`,
      );
      const conditions = await list("condition");
      return `${devices.length} devices, ${items.length} data items and ${conditions.length} conditions in ${DEVICE}`;
    });
    await check("an asset's Source tab carries the agent's stored document, and a data item has none", async () => {
      const document = answered<{ parts: { id: string; text?: string; origin?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: AGENT, path: [DEVICE, ASSET], kind: "asset" }),
      );
      const part = document.parts[0];
      must(
        document.parts.length === 1 && part?.origin === "stored" && (part.text ?? "").includes(ASSET),
        `the parts are ${JSON.stringify(document.parts).slice(0, 300)}`,
      );
      // The object model states no source for a data item, so Studio refuses it before the package is called.
      const failure = refusedKind(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", {
          connection: AGENT,
          path: [DEVICE, "x1722-pos"],
          kind: "dataitem",
        }),
        { status: 400, kind: "dataitem" },
      );
      return `asset document of ${(part.text ?? "").length} characters; a data item: ${failure.status} ${failure.outcome} ${failure.error}`;
    });

    for (const request of ROUTE_REQUESTS) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${request} answers from the editor`, async () => {
        const page = await run(request);
        must(page.rows.length > 0, `${request} answered no row`);
        return `${page.rows.length} rows, fields ${page.fields.join(", ")}`;
      });
    }

    await check("a PUT, /cancel and a streaming key are refused before anything is sent", async () => {
      const refusals = await Promise.all(
        ["PUT /probe", "/cancel/id=1", "/sample?interval=1000"].map(async (request) => {
          const failure = await refuse(request);
          return `${request}: ${failure.status} ${failure.error}`;
        }),
      );
      return refusals.join(" / ");
    });

    await check("a sequence the buffer reached after the session connected is still read", async () => {
      const atConnect = highestSequence(await run("/current"));
      must(Number.isFinite(atConnect), "the first /current carried no sequence");
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
      const now = highestSequence(await run("/current"));
      must(now > atConnect, `the buffer did not move in ${STEP_MS} ms: ${atConnect} then ${now}`);
      const page = await run(`/current?at=${now}`);
      must(page.rows.length > 0, `/current?at=${now} answered no row`);
      return `connected at ${atConnect}, read at ${now}: ${page.rows.length} rows`;
    });

    await check("the overview panel the manifest offers answers, and health answers", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", { connection: AGENT, options: {} }),
      );
      const offered = Object.entries(ENGINE.facets.monitoring)
        .filter(([, state]) => state === "offered")
        .map(([panel]) => panel);
      const missing = offered.filter((panel) => monitoring[panel] === undefined);
      must(missing.length === 0, `no ${missing.join(", ")} in ${Object.keys(monitoring).join(", ")}`);
      const health = answered<Record<string, unknown>>(
        "POST /api/db/health",
        await studio.post("/api/db/health", { connection: AGENT }),
      );
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });
  } finally {
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: AGENT }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

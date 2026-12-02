/**
 * Live check of a built Studio serving this package, against the pinned broker and the independent edge node that
 * publishes onto it (`tests/fixtures/docker/compose-service.yml`): does every editor surface answer over Studio's
 * routes what the publisher wrote, and does a connection that reached nothing say so?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests run the record over a recorded capture and a scripted broker, so
 * they say what the package answers to what a broker answered once. Only a running Studio and a running plant say what
 * the routes answer today.
 *
 * WHAT IT CHECKS, the legacy live check's twelve items in HTTP form: the console reads carry the plant, the node's
 * four values, the device apart from its node, a birth-only node's values, a node with no certificate reported as
 * unnameable, a stored certificate that says its value may be stale, an empty Group against a named one; the tree's
 * groups and edge nodes; the four requests this version refuses, refused by name; the served engine against the
 * manifest; the broker's digest against the one the fixture pins; and a port with nothing on it answered as a
 * connection failure, not an empty read. A thirteenth, the quiet-plant caution: Test Connection on a group no edge node
 * publishes under answers success with the legacy provider's caution, and on the publishing group none. The package
 * writes nothing to a broker, so nothing is left to restore.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the fixture up (`docker compose -f tests/fixtures/docker/compose-service.yml up -d`, or CI's pinned broker and
 * publisher), reachable from Studio at LIBREDB_LIVE_SPARKPLUG_HOST and LIBREDB_LIVE_SPARKPLUG_PORT; then a built Studio
 * with local auth and custom connections allowed for the admin.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    the admin's password
 *   LIBREDB_LIVE_SPARKPLUG_HOST    the broker's host as Studio reaches it
 *   LIBREDB_LIVE_SPARKPLUG_PORT    the broker's port as Studio reaches it
 * and, optionally, SPARKPLUG_LIVE_DIGEST, the digest the broker was started from: unset, the digest item is not
 * measured and says so; with `--strict`, as CI runs it, an item that is not measured fails the run.
 *
 * RUN, from packages/provider-sparkplug:
 *   bun run live:sparkplug
 *   bun run live:sparkplug -- --strict
 *
 * The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const STRICT = process.argv.slice(2).includes("--strict");

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_SPARKPLUG_HOST",
  "LIBREDB_LIVE_SPARKPLUG_PORT",
]);

const ENGINE = manifest.engines[0];
/** The fixture's compose file, beside this package's other fixtures. */
const COMPOSE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "docker",
  "compose-service.yml",
);
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;

const outcomes = new Outcomes();
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly warnings?: readonly (string | { readonly message?: string })[];
}

/** An inline connection to the fixture's broker, as the connection form sends one, with the Group field. */
function connection(group = "", extra: object = {}): Record<string, unknown> {
  return {
    id: `live-sparkplug-${RUN}-${group || "every"}`,
    name: "sparkplug live check",
    type: "sparkplug",
    host: env.LIBREDB_LIVE_SPARKPLUG_HOST,
    port: Number(env.LIBREDB_LIVE_SPARKPLUG_PORT),
    database: group,
    ...extra,
  };
}

const notices = (page: Page): string =>
  (page.warnings ?? []).map((one) => (typeof one === "string" ? one : (one.message ?? ""))).join(" ");
const valueOf = (rows: Row[], metric: string, device: string | null = null): unknown =>
  rows.find((row) => row.metric === metric && (row.device ?? null) === device)?.value;

/** The legacy provider's quiet-plant caution for a window of `seconds`, its template as it stood at b588b3b17. */
function legacyQuietPlant(seconds: number): string {
  return (
    `The broker accepted the connection and sent nothing for ${seconds} ${seconds === 1 ? "second" : "seconds"}: ` +
    "no birth certificate and no data message arrived on the subscribed filters. An edge node republishes its " +
    "birth on every reconnect and on every rebirth request, so a window this quiet is either an idle plant or " +
    "a group that no edge node publishes under."
  );
}

function same(got: unknown, want: unknown, what: string): void {
  must(got === want, `${what}: expected ${JSON.stringify(want)}, read ${JSON.stringify(got)}`);
}

async function main(): Promise<void> {
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console read of `statement` on the connection naming `group`. */
  const read = async (statement: string, group = ""): Promise<Page> =>
    answered<Page>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: connection(group), sql: statement }),
    );

  /** The sentence a refused console read carries. */
  const refusal = async (statement: string): Promise<string> =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: connection(), sql: statement }))
      .error;

  try {
    await check("1. the broker answers, and the read carries the plant", async () => {
      const { rows } = await read('{"seconds":4}');
      // A zero-row answer is not a clean answer: the fixture always publishes, so zero rows means it is down.
      must(rows.length > 0, "no rows at all, so the fixture is not publishing");
      const nodes = new Set(rows.map((row) => `${row.group}/${row.edgeNode}`));
      must(nodes.size >= 5, "fewer than five edge nodes, so some of the fixture is missing");
      return `${rows.length} rows from ${nodes.size} edge nodes`;
    });

    await check("2. the node's four values are what the publisher wrote", async () => {
      const { rows } = await read('{"group":"SekoyaPlant","edgeNode":"Line1","seconds":4}');
      same(valueOf(rows, "Temperature"), "42.5", "Temperature");
      same(valueOf(rows, "CycleCount"), "1234567890123", "CycleCount");
      same(valueOf(rows, "MotorRunning"), "true", "MotorRunning");
      same(valueOf(rows, "BatchName"), "BATCH-7781", "BatchName");
      return "four values";
    });

    await check("3. the device is told apart from its node", async () => {
      const { rows } = await read('{"group":"SekoyaPlant","edgeNode":"Line1","device":"Press01","seconds":4}');
      same(rows.length, 4, "rows under the device");
      same(valueOf(rows, "PressForce", "Press01"), "118.25", "PressForce");
      same(valueOf(rows, "RecipeName", "Press01"), "RCP-ALPHA", "RecipeName");
      return "four rows under the device";
    });

    await check("4. a birth-only node shows the values its certificate carries", async () => {
      const { rows } = await read('{"group":"SekoyaPlant","edgeNode":"Line4","seconds":4}');
      same(valueOf(rows, "Temperature"), "99.9", "Temperature from the birth");
      same(valueOf(rows, "ShiftName"), "NIGHT-SHIFT", "ShiftName from the birth");
      return "two values from the birth";
    });

    await check("5. a node with no certificate is reported as unnameable", async () => {
      const page = await read('{"group":"SekoyaPlant","edgeNode":"Line2","seconds":4}');
      must(page.rows.length > 0, "no rows, so the uncertified values were dropped instead of reported");
      for (const row of page.rows) {
        must(row.metric === null, "an unnameable value was given a name");
        same(row.alias, "7", "the alias the value arrived under");
      }
      must(
        notices(page).includes("no certificate in hand defines"),
        "the result does not say it could not name what it saw",
      );
      return `${page.rows.length} unnamed rows`;
    });

    await check("6. a stored certificate is read, and says its value may be stale", async () => {
      const { rows } = await read('{"group":"SekoyaPlant","edgeNode":"Line3","seconds":4}');
      same(valueOf(rows, "Humidity"), "61", "Humidity from the stored certificate");
      const row = rows.find((one) => one.metric === "Humidity");
      same(row?.definedBy, "stored", "where the definition came from");
      must(String(row?.note).includes("cannot be expected to be the current ones"), "the stale sentence is missing");
      return "stored, with its sentence";
    });

    await check("7. an empty Group reads every group, a named one does not", async () => {
      const every = (await read('{"seconds":4}')).rows;
      must(new Set(every.map((row) => row.group)).size === 2, "an empty Group did not read both groups of the fixture");
      const named = (await read('{"seconds":4}', "AnkaraPlant")).rows;
      must(named.length > 0, "the named group answered nothing");
      must(new Set(named.map((row) => row.group)).size === 1, "a named Group read more than the group it named");
      same(valueOf(named, "MixerSpeed"), "1450", "MixerSpeed in the second group");
      return `${every.length} rows over every group, ${named.length} in AnkaraPlant`;
    });

    await check("8. the tree shows the groups and their edge nodes", async () => {
      const groups = answered<{ name: string }[]>(
        "POST /api/db/objects/containers",
        await studio.post("/api/db/objects/containers", { connection: connection() }),
      );
      must(
        groups.some((one) => one.name === "SekoyaPlant") && groups.some((one) => one.name === "AnkaraPlant"),
        `the tree is missing one of the fixture's groups: ${JSON.stringify(groups)}`,
      );
      const nodes = answered<{ name: string }[]>(
        "POST /api/db/objects/containers",
        await studio.post("/api/db/objects/containers", { connection: connection(), parent: ["SekoyaPlant"] }),
      );
      must(nodes.length >= 4, `SekoyaPlant shows ${nodes.length} edge nodes, fewer than the fixture publishes`);
      return `${groups.length} groups, ${nodes.length} edge nodes in SekoyaPlant`;
    });

    await check("9. the four requests this version refuses, refused by name", async () => {
      must((await refusal('{"rebirth":true}')).includes("sends no rebirth request"), "rebirth was not refused");
      must((await refusal('{"hostId":"studio"}')).includes("no host id"), "hostId was not refused");
      must(
        (await refusal('{"device":"Press01"}')).includes('"device" needs its "edgeNode"'),
        "a device with no edge node was not refused",
      );
      must(
        (await refusal('{"grup":"x"}')).includes("is not a field of a Sparkplug read"),
        "an unknown key was not refused",
      );
      return "four refusals";
    });

    await check("10. the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("11. the broker this ran against is the one the fixture pins", () => {
      // CI exports the digest it started the broker from; this item holds it equal to the one the committed compose
      // block names. Unset means a hand run, and the item says it was not measured rather than passing.
      const declared = process.env.SPARKPLUG_LIVE_DIGEST;
      if (declared === undefined || declared === "") {
        must(!STRICT, "SPARKPLUG_LIVE_DIGEST is not set, and --strict refuses a run that measured less than it claims");
        return "not measured: SPARKPLUG_LIVE_DIGEST is not set";
      }
      const pinned = /image: eclipse-mosquitto:[\d.]+@(sha256:[0-9a-f]{64})/.exec(readFileSync(COMPOSE, "utf8"))?.[1];
      must(pinned !== undefined, "the compose block names no mosquitto digest");
      same(declared, pinned, "the digest the broker was started from");
      return pinned;
    });

    await check("12. a port with nothing on it is a connection failure, not an empty read", async () => {
      // Port 1 is never a broker, and the refusal has to say that nothing was read AND that this is not an empty broker.
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", {
          connection: connection("", { id: `live-sparkplug-${RUN}-silent`, host: "127.0.0.1", port: 1 }),
        }),
      );
      must(
        failure.error.includes("Nothing was read") && failure.error.includes("not an empty broker"),
        `the refusal does not separate silence from an empty broker: ${failure.error}`,
      );
      return `${failure.status} ${failure.kind ?? ""}`;
    });

    await check(
      "13. a group no edge node publishes under answers success with the quiet-plant caution, and the publishing group none",
      async () => {
        interface Tested {
          readonly success: boolean;
          readonly message: string;
          readonly warnings?: readonly { readonly message: string }[];
        }
        const test = async (group: string): Promise<Tested> =>
          answered<Tested>(
            "POST /api/db/test-connection",
            await studio.post("/api/db/test-connection", { connection: connection(group) }),
          );
        const quiet = await test("NobodyPublishesHere");
        must(quiet.success && quiet.message === "Connection successful", `the quiet group answered ${quiet.message}`);
        must(quiet.warnings?.length === 1, `the quiet group answered ${quiet.warnings?.length ?? 0} cautions, not one`);
        const caution = quiet.warnings[0]?.message ?? "";
        const seconds = /sent nothing for (\d+) seconds?:/.exec(caution)?.[1];
        must(seconds !== undefined, `the caution names no window: ${caution}`);
        same(caution, legacyQuietPlant(Number(seconds)), "the quiet-plant caution");
        const busy = await test("SekoyaPlant");
        must(busy.success && busy.message === "Connection successful", `the publishing group answered ${busy.message}`);
        must(busy.warnings === undefined, `the publishing group answered cautions: ${JSON.stringify(busy.warnings)}`);
        return `${seconds} seconds of silence, and none on the publishing group`;
      },
    );
  } finally {
    for (const group of ["", "AnkaraPlant"]) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: connection(group) }));
    }
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

/**
 * Live check of a built Studio serving this package over its HTTP routes, against the fixture agent
 * (tests/fixtures/docker, Net-SNMP 5.9.4): does every editor surface read what the agent holds, is what this provider
 * never sends refused before anything is sent, and is the agent left as it was found?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's integration layer answers from recordings, so it can only say what the
 * agent said on the day the recording was taken. It cannot see the agent change: a new Net-SNMP release, a platform
 * that frames differently, a value that only moves while the agent is up. This check asks the living agent, through
 * Studio, and it is the layer that found the defect of 14 October 2026, where every `walk` returned nothing while
 * `snmpwalk` read sixteen objects from the same subtree.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection over v2c with the fixture's
 * community, with a wrong community (silence, which over v2c says either no agent or the wrong community) and on a
 * port with nothing on it; the console's `get sysName.0`, a written name against its identifier, a walk of the
 * playpen subtree (sixteen objects) and of `system`, the playpen table by index, an object the agent lacks (no row);
 * a `set` and a Net-SNMP tool line refused as statements this provider never sends; the tree's bundled catalog, and a
 * described table's columns against a walk of it; health and the overview, with the uptime read again on one
 * connection; and, read before the first item and after the last, the agent's sysName, sysLocation and playpen values
 * unchanged.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts. It replaces Studio's legacy
 * tests/live/snmp-live-check.ts, which drove the legacy provider's class directly under Bun and a Node bundle; Studio
 * now serves the package on Node, the runtime the server ships on, so this check has no second runtime leg.
 *
 * SETUP: the fixture up (`docker compose -f tests/fixtures/docker/compose-service.yml up -d` from the package's
 * directory, or CI's step), reachable from Studio at LIBREDB_LIVE_SNMP_HOST and LIBREDB_LIVE_SNMP_PORT; then a built
 * Studio with local auth and custom connections allowed for the admin. The community is the fixture's own, read from
 * its configuration by `fixtureCommunity()`, and never printed.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    Studio's admin's password
 *   LIBREDB_LIVE_SNMP_HOST         the agent's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_SNMP_PORT         the agent's UDP port as Studio reaches it, 1161 from the host under compose
 *
 * RUN, from packages/provider-snmp:
 *   bun run live:snmp
 *
 * It writes nothing to the agent: every statement it sends is a read, and the refusals it checks are made before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import { fixtureCommunity } from "../fixtures/identity";
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_SNMP_HOST",
  "LIBREDB_LIVE_SNMP_PORT",
]);

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
const COMMUNITY = fixtureCommunity();
/** The fixture's playpen subtree and its recognisable values (tests/fixtures/docker/README.md, playpen.sh). */
const PLAYPEN = "1.3.6.1.4.1.8072.9999.9999";
const SYS_NAME = "live-test-agent";
const SYS_DESCR = "LibreDB live-check agent, net-snmp, 127.0.0.1 port 1161";

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, COMMUNITY]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount: number;
}

/** An inline connection to the fixture's agent over v2c, as the connection form sends one. */
function connection(name: string, over: Row = {}): Row {
  return {
    id: `live-snmp-${RUN}-${name}`,
    name: `snmp live check (${name})`,
    type: "snmp",
    host: env.LIBREDB_LIVE_SNMP_HOST,
    port: Number(env.LIBREDB_LIVE_SNMP_PORT),
    password: COMMUNITY,
    ...over,
  };
}

const AGENT = connection("agent");

async function main(): Promise<void> {
  console.log(`SNMP live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console statement on the agent, answered as a page. */
  const run = async (sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: AGENT, sql }));
  /** One console statement on the agent that must be refused, answered as Studio's failure body. */
  const refuse = async (sql: string) =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: AGENT, sql }));
  /** What the run must leave as it found it: the system group's name and location, and every playpen value. */
  const state = async (): Promise<string> =>
    JSON.stringify({
      name: (await run("get sysName.0")).rows[0]?.value,
      location: (await run("get sysLocation.0")).rows[0]?.value,
      playpen: (await run(`walk ${PLAYPEN}`)).rows.map((row) => [row.object, row.value]),
    });
  /** The overview panel on the agent's connection. */
  const overview = async () =>
    answered<{ overview: { version: string; uptime: string } }>(
      "POST /api/db/monitoring",
      await studio.post("/api/db/monitoring", { connection: AGENT, options: {} }),
    ).overview;

  try {
    const before = await state();

    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("Test Connection over v2c with the fixture's community succeeds", async () => {
      const answer = answered<{ success: boolean; message: string }>(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: AGENT }),
      );
      must(answer.success, `the test answered ${answer.message}`);
      return answer.message;
    });
    await check("a wrong community is silence, which over v2c is either no agent or the wrong community", async () => {
      // The fixture enforces its community. An agent that answered every community would let a provider send the
      // wrong secret and still look healthy, which is why this is read here and not only in the fixture's README.
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", {
          connection: connection("wrong", { password: `wrong-${crypto.randomUUID()}` }),
        }),
      );
      must(failure.kind === "config", `kind ${failure.kind}: ${failure.error}`);
      must(failure.error.includes("the wrong community"), `the sentence is ${failure.error}`);
      return `${failure.status} ${failure.kind}`;
    });
    await check("Test Connection on a port with nothing on it fails, and names the address", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", {
          connection: connection("silent", { host: "127.0.0.1", port: 1 }),
        }),
      );
      must(failure.kind === "config", `kind ${failure.kind}: ${failure.error}`);
      must(failure.error.includes("127.0.0.1:1"), `the sentence is ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    await check("the console's get answers the agent's own name", async () => {
      const page = await run("get sysName.0");
      must(page.rows[0]?.value === SYS_NAME, `sysName read as ${JSON.stringify(page.rows[0]?.value)}`);
      return `fields ${page.fields.join(", ")}`;
    });
    await check("a written name reads the same object as its identifier", async () => {
      const byName = (await run("get sysName.0")).rows[0]?.value;
      const byIdentifier = (await run("get 1.3.6.1.2.1.1.5.0")).rows[0]?.value;
      must(byName === byIdentifier, `by name ${JSON.stringify(byName)}, by identifier ${JSON.stringify(byIdentifier)}`);
      return String(byName);
    });
    await check("a walk reads every object of its subtree", async () => {
      const page = await run(`walk ${PLAYPEN}`);
      // Sixteen is what the fixture publishes and what `snmpwalk` reads from it.
      must(page.rowCount === 16, `the walk answered ${page.rowCount} rows, not 16`);
      must(
        page.rows.every((row) => String(row.object).startsWith(`${PLAYPEN}.`)),
        "the walk answered an object from outside its subtree",
      );
      return `${page.rowCount} rows`;
    });
    await check("a walk of a named group reads that group", async () => {
      const page = await run("walk system");
      must(page.rowCount === 38, `walk system answered ${page.rowCount} rows, not 38`);
      return `${page.rowCount} rows`;
    });
    await check("a table shapes its rows by index", async () => {
      const page = await run(`table ${PLAYPEN}.10.1`);
      must(page.rowCount === 3, `the table answered ${page.rowCount} rows, not 3`);
      const names = page.rows.map((row) => row.column2).join(",");
      must(names === "sensor-one,sensor-two,sensor-three", `column 2 read as ${names}`);
      return `${page.rowCount} rows`;
    });
    await check("an object the agent does not have is no row, not an error", async () => {
      const page = await run(`get ${PLAYPEN}.404.0`);
      must(page.rowCount === 0, `answered ${page.rowCount} rows`);
      return "no row";
    });

    await check("a set and a Net-SNMP tool line are refused as statements this provider never sends", async () => {
      const refusals = [];
      for (const statement of ["set sysName.0 s changed", `snmpget -v2c -c x 127.0.0.1 1.3.6.1.2.1.1.5.0`]) {
        // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, in order
        const failure = await refuse(statement);
        must(failure.kind === "query", `${statement}: kind ${failure.kind}: ${failure.error}`);
        refusals.push(`${failure.status} ${failure.kind}: ${failure.error.slice(0, 80)}`);
      }
      return refusals.join(" / ");
    });

    await check("the tree lists the bundled catalog's tables and scalar groups", async () => {
      const list = async (kind: string) =>
        answered<{ name: string }[]>(
          "POST /api/db/objects/list",
          await studio.post("/api/db/objects/list", { connection: AGENT, container: [], kind }),
        ).map((object) => object.name);
      const tables = await list("table");
      const groups = await list("scalars");
      must(tables.includes("ifTable"), `no ifTable among ${tables.length} tables`);
      must(groups.includes("system"), `no system among ${groups.length} scalar groups`);
      return `${tables.length} tables and ${groups.length} scalar groups`;
    });
    await check("a described table's columns are the ones a walk of it answers", async () => {
      // The module's declaration against the living agent: every column the agent answers under ifTable must be one
      // the description names, so the description is the agent's shape and not only the module's.
      const detail = answered<{ columns: { name: string; declaredType?: string }[] }>(
        "POST /api/db/objects/describe",
        await studio.post("/api/db/objects/describe", { connection: AGENT, path: ["ifTable"], kind: "table" }),
      );
      const bySubId = new Map(
        detail.columns.map((column) => [String(column.declaredType).split(".").at(-1), column.name]),
      );
      const walked = (await run("table ifEntry")).fields.filter((field) => field !== "index");
      must(walked.length > 0, "the agent answered no ifTable column");
      const unknown = walked.filter((field) => !bySubId.has(field.replace("column", "")));
      must(unknown.length === 0, `the agent answered columns the description lacks: ${unknown.join(", ")}`);
      return `${detail.columns.length} columns described, ${walked.length} answered`;
    });

    await check("health answers, and the overview carries the agent's own description", async () => {
      const health = answered<Row>("POST /api/db/health", await studio.post("/api/db/health", { connection: AGENT }));
      const panel = await overview();
      must(panel.version === SYS_DESCR, `sysDescr read as ${JSON.stringify(panel.version)}`);
      must(Number(panel.uptime) > 0, `uptime read as ${JSON.stringify(panel.uptime)}`);
      return `health ${Object.keys(health).join(", ")}; uptime ${panel.uptime}`;
    });
    await check("the uptime the overview reports is read again, not remembered", async () => {
      // A recording is one frozen moment, so a value read once and kept passes every recorded test. sysUpTime is the
      // one value this fixture changes on its own, and both reads are on one connection, the only shape in which a
      // value cached at connect time would show.
      const first = (await overview()).uptime;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const second = (await overview()).uptime;
      must(Number(second) > Number(first), `uptime did not move: ${first} then ${second}`);
      return `${first} then ${second}`;
    });

    await check("the agent is left as it was found", async () => {
      // This provider writes nothing by construction: the valve reads every outgoing datagram and refuses any PDU that
      // is not a Get, GetNext or GetBulk. "Cannot write" is still a claim about behaviour, which a live run can read.
      const after = await state();
      must(after === before, "the agent's name, location or playpen values changed during the run");
      return "unchanged";
    });
  } finally {
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: AGENT }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

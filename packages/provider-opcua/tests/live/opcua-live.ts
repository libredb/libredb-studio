/**
 * Live check of a built Studio serving this package over its HTTP routes, against the pinned OPC PLC fixture
 * (tests/fixtures/docker): does every editor surface read what the server holds, is what this provider refuses refused
 * in its own words, and does the server hold no session of the run's after it?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's integration layer answers from an in-process server and from captures,
 * so neither can say what a real server saw: how many sessions it holds after a run, whether a history read pages to
 * its end, whether a pin refuses before a session exists. Only the server can, and `CurrentSessionCount` (`i=2277`) is
 * where OPC PLC says so.
 *
 * WHAT IT CHECKS, in order: the server's session count read through the console before the first item; the served
 * engine against the manifest; Test Connection on None; a console value read of the server's clock (`i=2258`) and of
 * the fixture's slow and fast nodes; a history read of the historized node to its end, and every cap below what it
 * holds exact and saying the node holds more; a node that keeps no history told apart from an empty window; the Keys
 * panel's own request, its folders as prefixes, its pages by cursor to the level's end and a cursor it did not write
 * refused; a Variable that bears children answered as a key and a folder; the Source of a node; the overview; a pin on
 * Sign that does not match refused before any session; SignAndEncrypt answered BadCertificateUntrusted from Studio's
 * fresh trust list, as designed; a closed port and a username the server does not take answered in the package's own
 * sentences carrying no credential; a link-local endpoint refused before any socket whatever the private block says;
 * and the session count read again after the last item, equal to the first.
 *
 * NOT CARRIED, and held elsewhere: a PKI root Studio cannot create needs Studio's own environment to set, so it is held
 * by the package's tests and run by hand; the security mode and policy pairs need `securityPolicyUri`, a field a seed
 * file alone sets, so they are held by tests/integration/opcua-server.test.ts against the in-process server.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts. It replaces Studio's legacy
 * tests/live/opcua-live-check.ts, which drove the legacy provider's class directly under Bun and a Node bundle; Studio
 * now serves the package on Node, the runtime the server ships on, so this check has no second runtime leg.
 *
 * SETUP: the fixture up (`docker compose -f tests/fixtures/docker/compose-service.yml up -d` from the package's
 * directory, or CI's step), reachable from Studio at LIBREDB_LIVE_OPCUA_URL; then a built Studio with local auth and
 * custom connections allowed for the admin, and a state directory of its own, so its OPC UA trust list starts empty.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    Studio's admin's password
 *   LIBREDB_LIVE_OPCUA_URL         the fixture's endpoint URL as Studio reaches it, such as opc.tcp://127.0.0.1:50000/
 *
 * RUN, from packages/provider-opcua:
 *   bun run live:opcua
 *
 * It writes nothing to the server: every request it sends is a read, and the refusals it checks are made before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { randomBytes, randomUUID } from "node:crypto";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_OPCUA_URL",
]);

const ENGINE = manifest.engines[0];
const RUN = `live-${randomUUID().slice(0, 8)}`;
/** The fixture's historized node, which `--hn` adds (tests/fixtures/docker/README.md). */
const HISTORIZED = "ns=3;s=HistorianInt32";
/** The server's own session count, which OPC PLC answers. */
const SESSION_COUNT = "i=2277";
/** A user name and password made for the run, which the fixture does not know. */
const STRANGER = { user: `reader-${randomUUID().slice(0, 8)}`, password: randomUUID() };

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, STRANGER.password]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount: number;
  readonly warnings?: readonly { readonly message: string }[];
}

interface LevelPage {
  readonly keys: string[];
  readonly prefixes?: string[];
  readonly cursor: string;
}

/** An inline connection to the fixture, as the connection form sends one. */
function connection(name: string, over: Row = {}): Row {
  return {
    id: `live-opcua-${RUN}-${name}`,
    name: `opcua live check (${name})`,
    type: "opcua",
    host: env.LIBREDB_LIVE_OPCUA_URL,
    securityMode: "None",
    ...over,
  };
}

const SERVER = connection("server");

async function main(): Promise<void> {
  console.log(`OPC UA live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console request on the fixture, answered as a page. */
  const run = async (request: object): Promise<Page> =>
    answered<Page>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: SERVER, sql: JSON.stringify(request) }),
    );
  /** The server's session count, read on the run's own connection. */
  const sessions = async (): Promise<number> => {
    const [row] = (await run({ read: [SESSION_COUNT] })).rows;
    const count = Number(row?.value);
    must(row?.statusCode === "Good" && Number.isInteger(count), `the session count read as ${JSON.stringify(row)}`);
    return count;
  };
  /** One Keys panel page of the level `pattern` names, from `cursor`. */
  const level = async (cursor: string, count: number, pattern?: string): Promise<LevelPage> =>
    answered<LevelPage>(
      "POST /api/db/keys/scan",
      await studio.post("/api/db/keys/scan", {
        connection: SERVER,
        cursor,
        count,
        level: true,
        ...(pattern === undefined ? {} : { pattern }),
      }),
    );
  /** Test Connection on `over`, which must be refused, answered as Studio's failure body. */
  const refusedTest = async (name: string, over: Row) =>
    refused(
      "POST /api/db/test-connection",
      await studio.post("/api/db/test-connection", { connection: connection(name, over) }),
    );

  try {
    const before = await sessions();

    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("Test Connection on None succeeds", async () => {
      const answer = answered<{ success: boolean; message: string }>(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: connection("test") }),
      );
      must(answer.success, `the test answered ${answer.message}`);
      return answer.message;
    });

    await check("the console reads the server's clock and the fixture's slow and fast nodes", async () => {
      const page = await run({ read: ["i=2258", "ns=3;s=SlowUInt1", "ns=3;s=FastUInt1"] });
      must(page.rowCount === 3, `the read answered ${page.rowCount} rows`);
      const bad = page.rows.filter((row) => row.statusCode !== "Good");
      must(bad.length === 0, `rows not Good: ${JSON.stringify(bad)}`);
      return `fields ${page.fields.join(", ")}`;
    });

    let held = 0;
    await check("a history read of the historized node reads to its end", async () => {
      const page = await run({ history: HISTORIZED, limit: 10_000 });
      held = page.rowCount;
      const ending = page.warnings?.[0]?.message ?? "";
      must(held > 0, "the historized node answered no values at all");
      must(ending.startsWith("The server had no more values in this window"), `the read ended: ${ending}`);
      return `${held} values`;
    });
    await check("a capped history read is exact, and says the node holds more", async () => {
      // THE CAPS ARE CHOSEN FROM WHAT THE NODE HOLDS, not written here, because the node grows: OPC PLC appends a value
      // every 10 s, so caps written as literals would measure how long the fixture has been up.
      must(held >= 4, `the historized node holds ${held} values, too few to cap: let the fixture run`);
      const caps = [...new Set([held - 1, Math.floor(held / 2), Math.max(1, Math.floor(held / 4)), 1])];
      for (const limit of caps) {
        // oxlint-disable-next-line no-await-in-loop -- one read after another, so the server's load is fixed
        const page = await run({ history: HISTORIZED, limit });
        const ending = page.warnings?.[0]?.message ?? "";
        must(page.rowCount === limit, `a cap of ${limit} answered ${page.rowCount} values`);
        must(ending.includes("and the node holds more"), `a cap of ${limit} ended: ${ending}`);
      }
      return `caps ${caps.join(", ")}`;
    });
    await check("a node that keeps no history is told apart from an empty window", async () => {
      const page = await run({ history: "ns=3;s=SlowUInt1", limit: 100 });
      const ending = page.warnings?.[0]?.message ?? "";
      must(page.rowCount === 0, `answered ${page.rowCount} values`);
      must(ending !== "" && !ending.includes("had no more values"), `the read ended: ${ending}`);
      return ending;
    });

    await check(
      "the Keys panel's own request answers folders as prefixes and pages by its cursor to the end",
      async () => {
        const first = await level("0", 4);
        const folders = first.prefixes ?? [];
        must(folders.length > 0, "the root level answered no folder at all");
        must(
          folders.every((prefix) => prefix.endsWith("/")),
          `a folder is not one level deeper: ${folders.join(", ")}`,
        );
        must(first.keys.length + folders.length <= 4, "a page exceeded its count");
        const folder = folders[0] as string;
        const deeper = await level("0", 50, folder);
        const outside = [...deeper.keys, ...(deeper.prefixes ?? [])].filter((entry) => !entry.startsWith(folder));
        must(outside.length === 0, `entries outside the level: ${outside.join(", ")}`);
        // THE LEVEL HAS TO END, AND IT HAS TO END IN "0", which is the only end the panel reads. Pages are counted, so a
        // cursor that does not advance fails rather than hangs.
        let cursor = "0";
        let pages = 0;
        const walked: string[] = [];
        do {
          // oxlint-disable-next-line no-await-in-loop -- each page is asked with the cursor the last one answered
          const page = await level(cursor, 2);
          walked.push(...page.keys, ...(page.prefixes ?? []));
          cursor = page.cursor;
          pages += 1;
          must(pages <= 60, "the root level never reported itself finished");
        } while (cursor !== "0");
        must(walked.length === new Set(walked).size, "paging the root level repeated an entry");
        const whole = await level("0", 1_000);
        must(whole.cursor === "0", "a level read in one page did not report itself finished");
        const onePage = [...whole.keys, ...(whole.prefixes ?? [])];
        must(
          onePage.length === walked.length,
          `the level is ${onePage.length} entries, and paging it answered ${walked.length}`,
        );
        return `${pages} pages of ${walked.length} entries`;
      },
    );
    await check("a cursor the provider did not write is refused", async () => {
      const failure = refused(
        "POST /api/db/keys/scan",
        await studio.post("/api/db/keys/scan", {
          connection: SERVER,
          cursor: `after:${randomUUID()}`,
          count: 4,
          level: true,
        }),
      );
      must(failure.error.includes("Open the folder again"), `the sentence is ${failure.error}`);
      return `${failure.status} ${failure.kind}`;
    });
    await check("a Variable that bears children is answered as a key AND a folder", async () => {
      // `Server/ServerStatus` is one on every OPC UA server: a structured value with children under it.
      const page = await level("0", 200, "Server/");
      must(page.keys.includes("Server/ServerStatus"), "Server/ServerStatus is not a key");
      must((page.prefixes ?? []).includes("Server/ServerStatus/"), "Server/ServerStatus is not a folder");
      return "a key and a folder";
    });
    await check("a node's Source carries its node id and class", async () => {
      const document = answered<{ parts: { id: string; text?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", {
          connection: SERVER,
          path: ["Server/ServerStatus"],
          kind: "node",
        }),
      );
      const text = document.parts[0]?.text ?? "";
      must(text.includes("i=2256") && text.includes("Variable"), `the document is ${text.slice(0, 300)}`);
      return `${text.length} characters`;
    });
    await check("the overview answers", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", { connection: SERVER, options: {} }),
      );
      must(monitoring.overview !== undefined, `no overview among ${Object.keys(monitoring).join(", ")}`);
      return Object.keys(monitoring).join(", ");
    });

    await check("a pin on Sign that does not match is refused before any session", async () => {
      const counted = await sessions();
      const failure = await refusedTest("pin", {
        securityMode: "Sign",
        serverCertificateThumbprint: randomBytes(32).toString("hex"),
      });
      must(failure.error.includes("pins the server certificate"), `refused for another reason: ${failure.error}`);
      const after = await sessions();
      must(after === counted, `the refusal left ${after} sessions where ${counted} were`);
      return `${failure.status} ${failure.kind}`;
    });
    await check("SignAndEncrypt answers BadCertificateUntrusted from a fresh trust list, as designed", async () => {
      // A strict trust list is not a defect: the server's certificate is unknown to Studio's PKI root until an
      // administrator puts it there. Any other refusal is the wiring failing, and the two must not be confused.
      const failure = await refusedTest("secured", { securityMode: "SignAndEncrypt" });
      must(
        failure.error.includes("BadCertificateUntrusted") || failure.error.includes("not trusted"),
        `refused for another reason: ${failure.error}`,
      );
      return `${failure.status} ${failure.kind}`;
    });
    await check("a closed port and a username the server does not take are the package's own sentences", async () => {
      const closed = "opc.tcp://127.0.0.1:1/";
      const dead = await refusedTest("closed", { host: closed });
      must(dead.error.includes(`could not be opened to ${closed}`), `the closed port answered: ${dead.error}`);
      must(!dead.error.includes("\n"), "the refusal carries a newline, which nothing that draws it reads");
      const named = await refusedTest("stranger", STRANGER);
      must(named.error.includes("takes no username"), `the username answered: ${named.error}`);
      must(!named.error.includes(STRANGER.user), "the refusal carried the user name");
      return `${dead.status} ${dead.kind} / ${named.status} ${named.kind}`;
    });
    await check("a link-local endpoint is refused before any socket, whatever the private block says", async () => {
      const failure = await refusedTest("link-local", { host: "opc.tcp://169.254.169.254:4840/" });
      must(failure.error.includes("link-local"), `the sentence is ${failure.error}`);
      return `${failure.status} ${failure.kind}`;
    });

    await check("every session the run opened is closed, which the server's count after it shows", async () => {
      const after = await sessions();
      must(after === before, `the server holds ${after} sessions, not the ${before} it held before the run`);
      return `${before} then ${after}`;
    });
  } finally {
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: SERVER }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();

/**
 * Drift guards for the agent runtime's cross-cutting documentation (#329 T13).
 *
 * The agent runtime is the first feature in this repository whose behaviour is
 * spread across a dozen modules, six API route paths, a rail, a durable backend and a
 * chart constraint, and none of that is derivable from any single file. `docs/AGENT.md`
 * is where it is written down. These tests keep the claims below honest, because
 * prose is the one part of the repository nothing else checks:
 *
 *  1. **The configuration surface is complete.** Every environment variable the agent
 *     modules read is documented in BOTH `.env.example` and `docs/AGENT.md`, and the
 *     companion assertion is what keeps that check honest: across every agent-owned file
 *     (the runtime, the routes, the rail, its hooks, the run-access helper) only
 *     `config.ts` touches `process.env`, so a fourth variable read from one of them
 *     cannot slip past undocumented.
 *
 * The chart block covers the one deployment constraint the runtime imposes (the
 * zero-config durable backend takes file locks, so it is single-instance) plus the
 * verbatim operator copy of the chart, which is the mistake a chart edit made outside
 * `bun run chart:bump` actually produces — CI catches it, and this is the local guard.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { operatorCopyViolations } from "../../scripts/sync-chart-version.mjs";
import { namedList } from "@/lib/agent/engine-support";
import { AGENT_HISTORY_MAX_CONVERSATIONS, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import * as engineClientResolvers from "@/lib/agent/languages/engines/client";
import * as enginePackResolvers from "@/lib/agent/languages/engines/index";
import * as engineServerResolvers from "@/lib/agent/languages/engines/server";
import { agentPosture } from "@/lib/agent/posture";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import type { DatabaseType } from "@/lib/types";
import { legacyRegisterEngines } from "../helpers/legacy-register";
import { providerDirectoryFiles } from "../helpers/provider-directory-map";
import { providerTriad } from "../helpers/provider-layout";
import { publishedClientCatalog, publishedServerCatalog } from "../helpers/planted-client-catalog";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";

const ROOT = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

/**
 * `Bun.Glob().scanSync()` yields HOST-separated paths, so on Windows a hit arrives as
 * `src\app\api\agent\config\route.ts` (measured on windows-latest, where this file's own
 * non-vacuity control failed along with the nine assertions it guards). Every use of a
 * scanned path below is POSIX-spelled - the `src/app` prefix stripped off a route, the
 * comparison against `src/lib/agent/config.ts` - and so is the documentation being searched, which no
 * platform rewrites. So the separator is normalised once where the paths are produced
 * rather than in each comparison.
 *
 * Unconditional, not a win32 branch: a tracked path holding a backslash cannot be
 * checked out on Windows at all, and this suite runs there, so no name under `src/` can
 * carry one. That makes this a no-op on POSIX rather than a branch nothing here runs.
 */
const scan = (pattern: string): string[] =>
  [...new Bun.Glob(pattern).scanSync(ROOT)].map((hit) => hit.replaceAll("\\", "/"));

const AGENT_DOC_PATH = "docs/AGENT.md";
const AGENT_DOC = read(AGENT_DOC_PATH);
const ENV_EXAMPLE = read(".env.example");
const AGENT_CONFIG = read("src/lib/agent/config.ts");
const CHART_VALUES = read("charts/libredb-studio/values.yaml");
/** The ledger directory the chart writes; the same path the image will also set. */
const CHART_LEDGER_PATH = "/app/data/workflow";
const CHART_README = read("charts/libredb-studio/README.md");

describe("the agent's environment surface is documented where an operator looks", () => {
  /**
   * `src/lib/agent/config.ts` declares each variable it reads as a `*_ENV` constant, so
   * the names can be extracted rather than restated here — a fourth variable added to
   * that file is then covered by this test without editing it.
   */
  const envNames = [...AGENT_CONFIG.matchAll(/\b\w+_ENV\b\s*=\s*"([A-Z][A-Z0-9_]*)"/g)].map((m) => m[1]);

  test("the extraction found the module's variables (a vacuous pass would hide everything below)", () => {
    expect(envNames.length).toBeGreaterThanOrEqual(3);
    expect(envNames).toContain("LIBREDB_AGENT_ENABLED");
    expect(envNames).toContain("WORKFLOW_TARGET_WORLD");
  });

  test.each(envNames)("%s is documented in .env.example", (name) => {
    expect(ENV_EXAMPLE).toContain(name);
  });

  test.each(envNames)("%s is documented in docs/AGENT.md", (name) => {
    expect(AGENT_DOC).toContain(name);
  });

  test("no other agent module reads process.env, so the documented set is the whole set", () => {
    // One Glob per root: Bun.Glob does not brace-expand whole alternative patterns
    // (verified — a single "{a/**,b/**}" pattern matches nothing), and a silently
    // empty scan would make this assertion pass for the wrong reason.
    const roots = [
      "src/lib/agent/**/*.ts",
      "src/app/api/agent/**/*.ts",
      "src/components/agent/**/*.{ts,tsx}",
      "src/hooks/use-agent-*.ts",
      "src/lib/api/agent-run-access.ts",
    ];
    const files = roots.flatMap(scan);
    expect(files.length).toBeGreaterThan(20);

    const readers = files.filter((file) => read(file).includes("process.env"));
    expect(readers).toEqual(["src/lib/agent/config.ts"]);
  });
});

describe("the two companion pages exist and are reachable", () => {
  /**
   * `docs/AGENT.md` is the behaviour document, and #331 T6 split two audiences out of
   * it: the user guide and the data-flow page. A page nobody links is a page nobody
   * reads, and the data-flow
   * page in particular is what `docs/SECURITY.md` now points at for egress, so it
   * cannot quietly stop existing.
   */
  const COMPANIONS = ["docs/AGENT_GUIDE.md", "docs/AGENT_DATA_FLOW.md"];

  test.each(COMPANIONS)("%s exists", (page) => {
    expect(existsSync(path.join(ROOT, page))).toBe(true);
  });

  test.each(COMPANIONS)("%s is linked from docs/AGENT.md", (page) => {
    expect(AGENT_DOC).toContain(`(./${path.basename(page)})`);
  });

  test("README.md links the user guide, which is where a reader starts", () => {
    expect(read("README.md")).toContain("docs/AGENT_GUIDE.md");
  });
});

/**
 * The rail runs on MongoDB, Redis, Couchbase, Elasticsearch, OpenSearch, Druid,
 * ClickHouse and Trino as well as on the two dialects the agent composes SQL for, and
 * #414 took the SQL-and-tables vocabulary out of the surfaces themselves: the answer
 * card lists identifiers it could not find as bare chips under a sentence about the
 * inventory, `applyStatementName` builds its accessible name from `draft.noun.singular`,
 * and the schema-capture entry renders the count in `noun.singular`/`noun.plural` — "17
 * key patterns" on Redis, "3 datasources" on Druid.
 *
 * These pages are what the next change reads to learn what the panel is allowed to say,
 * so prose describing those surfaces in tables and SQL is how the noun comes back. Each
 * claim below is pinned against the code that decides the word, so the assertion fails
 * whichever side drifts.
 */
describe("the panel's documentation describes the rail in the words it renders", () => {
  const AGENT_GUIDE = read("docs/AGENT_GUIDE.md");
  const ANSWER_CARD = read("src/components/agent/AnswerCard.tsx");
  const RAIL_PARTS = read("src/components/agent/rail-parts.tsx");
  const TIMELINE = read("src/components/agent/timeline.ts");

  test("the answer card's identifier marking is documented in the noun the card uses", () => {
    // What the card actually says about names the inventory does not hold, and where
    // the control beside them takes its own noun from.
    expect(ANSWER_CARD).toContain("These names are not in the inventory this run read");
    expect(RAIL_PARTS).toContain("draft.noun.singular");

    const row = AGENT_DOC.split("\n").find((line) => line.includes("One click that RAN the model's SQL"));
    expect(row).toBeDefined();
    // The first cell is about NL2SQL, which wrote SQL, so it says SQL. The cell that
    // describes today's card is the second one, and the card names no engine's rows.
    const instead = row?.split("|")[2] ?? "";
    expect(instead).toContain("the inventory does not hold");
    expect(instead).not.toMatch(/\btables?\b/i);
  });

  test("the one-hand-off rule is stated over the statement, not over SQL", () => {
    // A plan run on MongoDB drafts an aggregation, so the general statement of the rule
    // cannot be made about a language only some engines speak.
    expect(AGENT_DOC).toContain("an unmarked control against the statement is the silent hand-off");
    expect(AGENT_DOC).not.toContain("against the SQL");
  });

  test("the guide's Schema captured row states the engine's own noun, not a table count", () => {
    // The renderer takes the word from the provider's labels, never from the shape the
    // capture happens to be recorded in.
    // A regex rather than the line, so a reflow of that ternary is not a doc failure.
    expect(TIMELINE).toMatch(/tableCount === 1\s*\?\s*noun\.singular\s*:\s*noun\.plural/);

    // The row, not the paragraph above it that also names the entry: the fingerprint is
    // what only the row states.
    const row = AGENT_GUIDE.split("\n").find(
      (line) => line.includes("`Schema captured`") && line.includes("fingerprint"),
    );
    expect(row).toBeDefined();
    expect(row).not.toContain("table count");
    expect(row).toContain("the engine's own noun");
  });

  test("the guide's strip table has one row for each reading the posture renders, and no other", () => {
    // Every reading the strip can show, from the module that writes it: plan mode with no connection resolved and on
    // every engine (a language pack may declare its own plan posture), agent mode with no connection resolved, agent
    // mode on every engine with the hand-over consented and not, and agent mode on every engine after a run on the
    // connection was refused for the connection itself. The engine is labelled the way the guide names one, so the arm
    // that names it renders the guide's own placeholder.
    const label = "`<engine>`";
    // Every published engine, read in the published catalog: the bundled engines and the listed packages' engines.
    const catalog = publishedClientCatalog();
    // A published engine's id is a member of the published `DatabaseType` union, a packaged engine's included.
    const engines = catalog.engines.map(({ id }) => id as DatabaseType);
    const postures = [
      agentPosture({
        catalog,
        mode: "planning",
        engine: null,
        engineLabel: label,
        handover: false,
      }),
      ...engines.map((engine) =>
        agentPosture({
          catalog,
          mode: "planning",
          engine,
          engineLabel: label,
          handover: false,
        }),
      ),
      agentPosture({
        catalog,
        mode: "agent",
        engine: null,
        engineLabel: label,
        handover: false,
      }),
      ...engines.flatMap((engine) =>
        [false, true].map((handover) => agentPosture({ catalog, mode: "agent", engine, engineLabel: label, handover })),
      ),
      ...engines.map((engine) =>
        agentPosture({
          catalog,
          mode: "agent",
          engine,
          engineLabel: label,
          handover: false,
          refusedHere: "Refused.",
        }),
      ),
    ];
    const readings = [...new Set(postures.map((posture) => `*${posture.headline}* | *${posture.qualifier}*`))].sort();
    const table = AGENT_GUIDE.split("| The pill says | Beside it | When |\n| --- | --- | --- |\n")[1]?.split("\n\n")[0];
    const rows = (table ?? "").split("\n").map((row) =>
      row
        .split("|")
        .slice(1, 3)
        .map((cell) => cell.trim())
        .join(" | "),
    );
    expect(rows).toHaveLength(readings.length);
    expect([...rows].sort()).toEqual(readings);
  });
});

/**
 * The egress table states ranges over the frozen decision table, and a range is the
 * kind of figure that goes stale silently (#373 review): `maxModelTurns` still said
 * "20-48" after `data-analysis` landed at 60, so the page that answers "how much can
 * leave" understated a ceiling by a fifth of a run.
 *
 * Derived from `AGENT_WORKFLOW_BUDGETS` rather than listed here, so the row that fails
 * is the row a workflow moved — the same shape as the route scan above.
 */
describe("docs/AGENT_DATA_FLOW.md states the frozen ceilings as they are", () => {
  const DATA_FLOW = read("docs/AGENT_DATA_FLOW.md");
  const rows = Object.values(AGENT_WORKFLOW_BUDGETS);

  const range = (values: readonly number[]): string => `${Math.min(...values)}-${Math.max(...values)}`;

  test.each([
    ["maxModelTurns", range(rows.map((row) => row.maxModelTurns))],
    ["maxStatementsPerRun", range(rows.map((row) => row.policy.budgets.maxStatementsPerRun))],
  ])("the %s row states %s, by workflow", (bound, expected) => {
    // The bound's own row, not the document: two rows could otherwise cover for each
    // other while both were wrong.
    const row = DATA_FLOW.split("\n").find((line) => line.includes(`\`${bound}\``));
    expect(row).toBeDefined();
    expect(row).toContain(`${expected}, by workflow`);
  });
});

describe("the guide's history bound is the retention constant", () => {
  const AGENT_GUIDE = read("docs/AGENT_GUIDE.md");

  test("the number in the newest-conversations sentence is AGENT_HISTORY_MAX_CONVERSATIONS", () => {
    // Prose is the one part nothing else checks: "50" could become "5" here and
    // every gate stays green, which is exactly the drift this guard exists for.
    const match = AGENT_GUIDE.match(/keeps the (\d+) newest conversations/);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBe(AGENT_HISTORY_MAX_CONVERSATIONS);
  });
});

describe("the removal's coverage map cites a measurement that exists (#331 T7)", () => {
  /**
   * `docs/AGENT.md` claims the removed NL2SQL and Autopilot panels' happy paths are
   * measured as agent runs, and names the file that does it. A claim about a test file
   * is worth exactly what the file's existence is worth: if the evals are renamed or
   * deleted, the section stops being evidence and starts being a story about one.
   */
  const SECTION = "## What the removed AI panels did that a run does not";
  const COVERAGE_EVAL = "tests/evals/legacy-surface-coverage.test.ts";

  test("the section exists and names the eval that measures it", () => {
    expect(AGENT_DOC).toContain(SECTION);
    // Bounded at the next heading, so a mention somewhere else in the document
    // cannot stand in for this section carrying its own evidence.
    const section = AGENT_DOC.split(SECTION)[1]?.split(/^## /m)[0] ?? "";
    expect(section).toContain(COVERAGE_EVAL);
  });

  test("the eval file it names is in the repository", () => {
    expect(existsSync(path.join(ROOT, COVERAGE_EVAL))).toBe(true);
  });

  test("the two largest losses are IN the list, not only elsewhere in the document", () => {
    // Review found the section flattering: it listed six losses and omitted the two
    // biggest ones, both in our favour. The agent is standalone-only, so for an
    // embedded user every "what a run does instead" cell is false; and a toolless
    // model, which drove both panels, is refused outright. Both facts were stated in
    // other sections, which made the record incomplete rather than concealed — and a
    // section whose purpose is to say what a user lost has to carry them itself.
    const section = AGENT_DOC.split(SECTION)[1]?.split(/^## /m)[0] ?? "";

    expect(section).toContain("tests/unit/agent-package-boundary.test.ts");
    expect(section).toContain("src/lib/agent/capability-gate.ts");
  });
});

describe("the container image carries the ledger default a plain `docker run` cannot pass", () => {
  /**
   * The ratified T5 proposal says a plain `docker run` must carry the same ledger
   * default `docker-compose.yml` sets. Compose can express it in a file the operator
   * already edits; a bare `docker run -p 3000:3000 ghcr.io/...` cannot, and with no
   * default in the image the SDK resolves `.workflow-data` against the working
   * directory — `/app`, the container's writable layer, which survives a restart and
   * is discarded on the next recreate or image upgrade. The image is the only place
   * that reaches every one of those runs, so the default lives there.
   */
  const DOCKERFILE = read("Dockerfile");
  const COMPOSE = read("docker-compose.yml");
  const LEDGER_PATH = "/app/data/workflow";

  test("the runtime stage sets WORKFLOW_LOCAL_DATA_DIR inside the data volume", () => {
    const runner = DOCKERFILE.split(/^FROM .* AS runner$/m)[1] ?? "";
    expect(runner).toContain(`ENV WORKFLOW_LOCAL_DATA_DIR=${LEDGER_PATH}`);
  });

  test("the image default is the path compose and the operator documentation already name", () => {
    // Three files stating three paths would put the ledger somewhere no volume is
    // mounted for two of them.
    expect(COMPOSE).toContain(`WORKFLOW_LOCAL_DATA_DIR=\${WORKFLOW_LOCAL_DATA_DIR:-${LEDGER_PATH}}`);
    expect(ENV_EXAMPLE).toContain(`WORKFLOW_LOCAL_DATA_DIR=${LEDGER_PATH}`);
    expect(AGENT_DOC).toContain(LEDGER_PATH);
  });

  test("the default sits under the directory the entrypoint makes writable for the app user", () => {
    // The runtime stage never issues `USER`: the container starts as root, the
    // entrypoint chowns the data directory and drops to `nextjs` with gosu. A ledger
    // default outside that directory would be unwritable under a mounted volume.
    const entrypoint = read("docker-entrypoint.sh");
    expect(entrypoint).toContain("/app/data");
    expect(LEDGER_PATH.startsWith("/app/data/")).toBe(true);
  });
});

describe("the chart says the zero-config durable backend is single-instance", () => {
  test("the replicaCount comment names the variable that lifts the constraint", () => {
    const comment =
      CHART_VALUES.split(/^replicaCount:/m)[0]
        .split(/\n\s*\n/)
        .at(-1) ?? "";
    expect(comment).toContain("WORKFLOW_TARGET_WORLD");
  });

  test("the chart README states the constraint and how to opt out of it", () => {
    // Bounded on BOTH sides: the README says "replicaCount > 1" in other sections
    // (sqlite storage, rate limiting), so a section that ran to end-of-file would let
    // the replica assertion pass on somebody else's paragraph.
    const section = CHART_README.split(/^## Agent Runtime/m)[1]?.split(/^## /m)[0] ?? "";
    expect(section).toContain("LIBREDB_AGENT_ENABLED");
    expect(section).toContain("WORKFLOW_TARGET_WORLD");
    expect(section).toContain("@workflow/world-postgres");
    expect(section).toMatch(/single-instance/i);
    expect(section).toMatch(/replicaCount[^.]*\b1\b/);
    // The README must name the path the chart actually writes, so a reader who
    // overrides it knows what they are replacing.
    expect(section).toContain(`WORKFLOW_LOCAL_DATA_DIR=${CHART_LEDGER_PATH}`);
  });

  /**
   * This assertion used to be `/WORKFLOW_LOCAL_DATA_DIR[\s\S]*\/app\/data/` on the
   * README, guarding an `extraEnv` recipe. It survived the recipe's deletion — the
   * two tokens still appeared in prose that said there was NO such variable to
   * remember — and so it passed while a default install was broken. A documentation
   * regex cannot check a deployment; the deployment can. What actually has to hold
   * is that the packaged chart steers the ledger into the one writable volume,
   * because `securityContext.readOnlyRootFilesystem: true` leaves the SDK's
   * cwd-relative default (`.workflow-data` under `WORKDIR /app`) unwritable and no
   * run can start. The image carries its own copy only from an app version later
   * than the `appVersion` this chart deploys, so the chart is what makes a default
   * install work today.
   */
  test("the chart itself writes the ledger into the writable volume", () => {
    const deployment = read("charts/libredb-studio/templates/deployment.yaml");
    expect(deployment).toMatch(new RegExp(`- name: WORKFLOW_LOCAL_DATA_DIR\\s*\\n\\s*value: ${CHART_LEDGER_PATH}\\b`));
    // The volume that path lives in is mounted unconditionally, not only under
    // persistence: an emptyDir still makes the agent work, it only makes it forget.
    expect(deployment).toMatch(/mountPath: \/app\/data\b/);
  });

  test("the operator's verbatim chart copy still matches the source chart", () => {
    expect(operatorCopyViolations(ROOT)).toEqual([]);
  });
});

/** The engines whose legacy row of the grant register grants agent execution, in catalog order: the list. */
const AGENT_EXECUTION = legacyRegisterEngines("agentExecution");

/** A provider module that defines the `queryReadOnly` method, read from its source. */
const DEFINES_QUERY_READ_ONLY = /^\s+(public\s+)?(override\s+)?(async\s+)?queryReadOnly\s*\(/m;

/**
 * The provider files that implement a listed engine's `queryReadOnly`, which `docs/AGENT.md` links in its engine
 * paragraph, read from the tree: the files of the engine's provider code (`providerTriad`), a directory's files narrowed
 * to the engine's own and the shared ones where two type-ids share it (`providerDirectoryFiles`), that define the method.
 */
function readOnlyProviderFiles(type: DatabaseType): string[] {
  const code = providerTriad(ROOT, type).code;
  const files = statSync(code).isFile()
    ? [code]
    : (providerDirectoryFiles(code, type) ??
      readdirSync(code)
        .filter((name) => name.endsWith(".ts"))
        .map((name) => path.join(code, name)));
  return files
    .filter((file) => DEFINES_QUERY_READ_ONLY.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(ROOT, file).split(path.sep).join("/"));
}

/** The one read-only provider file of each listed engine, keyed by the list. */
const READ_ONLY_PROVIDER_FILES: Readonly<Record<string, string>> = Object.fromEntries(
  AGENT_EXECUTION.map((type) => [type, readOnlyProviderFiles(type).join(", ")]),
);

/**
 * The copy that names the engines agent mode executes on: the READMEs and their translations, the agent pages, and the
 * marketplace listings (the `LISTINGS` of `tests/unit/marketplace-copy.test.ts` that carry such a sentence, plus the
 * Azure offer's HTML description and the PCSC page body). Each is held to state no engine count.
 */
const ENGINE_CLAIM_FILES = [
  "README.md",
  "README_hi.md",
  "README_ja.md",
  "README_ko.md",
  "README_ru.md",
  "README_zh.md",
  "DOCKERHUB.md",
  "docs/AGENT.md",
  "docs/AGENT_GUIDE.md",
  "docs/AGENT_DEMO.md",
  "docs/FEATURES.md",
  "deploy/railway/TEMPLATE_OVERVIEW.md",
  "deploy/digitalocean/assets/description-long.md",
  "deploy/rancher/CATALOG_LISTING.md",
  "deploy/rancher/app-readme.md",
  "deploy/rancher/pcsc-listing.html",
  "deploy/azure/listing/description.html",
];

/** Copy that names no agent-mode engine today, scanned so that a count added there fails too. */
const ENGINE_CLAIM_SCANNED = [
  "README_es.md",
  "README_pt.md",
  "README_ur.md",
  "docs/AGENT_DATA_FLOW.md",
  "deploy/azure/listing/listing-fields.md",
  "deploy/aws/listing/listing-fields.md",
];

/**
 * An engine count where the engines should be named (#1614: "Never write a count of engines; name them from the
 * list"), in each language a README states one in.
 */
const ENGINE_COUNT =
  /\b(five|six|seven) (engines|providers)\b|thirty-five|sixth engine|шести|여섯|六种|यही चार engines|この\d+つのエンジン/;

/** The part of the Rancher listing that is submitted, as `tests/unit/marketplace-copy.test.ts` cuts it. */
const rancherSubmittedCopy = (): string => {
  const listing = read("deploy/rancher/CATALOG_LISTING.md");
  const from = listing.indexOf("## Short description");
  const to = listing.indexOf("## Outstanding corrections");
  // Thrown rather than sliced: a heading renamed away would leave an empty slice, which no count can fail.
  if (from < 0 || to < from) throw new Error("deploy/rancher/CATALOG_LISTING.md: the submitted sections moved");
  return listing.slice(from, to);
};

describe("every agent-mode engine sentence is the one engine list (#246)", () => {
  /**
   * The published engines granted agent execution are the list, a legacy row's grant or a listed provider package's
   * register row's, read from the published catalog, and the sentences of `.env.example` and the factory's profile
   * comment that name the engines agent mode executes on are derived from it. These said PostgreSQL and SQLite long
   * after DuckDB and SQL Server joined, which no test could see. Every line break is joined away first,
   * with the comment marker that continues it, if any, and the indentation around it, so a
   * sentence may wrap where the file wraps: in a docblock, in a # comment, or in a block comment
   * whose lines carry no marker at all.
   */
  const list = namedList(
    [...publishedServerCatalog().engines.values()]
      .filter((engine) => engine.grants.agentExecution)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((engine) => engine.displayName),
  );
  const prose = (relative: string) => read(relative).replace(/\n[ \t]*(?:\*|\/\/|#)?[ \t]*/g, " ");

  test("the derived list is today's thirty-nine engines", () => {
    expect(list).toBe(
      "Apache Cassandra, ClickHouse, Couchbase, Db2 LUW, Apache Druid, DuckDB, Elasticsearch, etcd, Firestore, InfluxDB (InfluxQL), InfluxDB 3 (SQL), Apache Kafka, Kubernetes, LibreDB, libSQL, Milvus, Modbus, MongoDB, MQTT, SQL Server, MTConnect, MySQL, Neo4j, NETCONF, OPC UA, OpenSearch, Oracle, Oxia, PostgreSQL, Prometheus, Qdrant, RabbitMQ, Redis, S3-compatible object storage, SNMP, Sparkplug B, SQLite, Trino and Weaviate",
    );
  });

  test(".env.example states it, and says plan mode is grounded on every engine", () => {
    const env = prose(".env.example");
    expect(env).toContain(`AGENT MODE EXECUTES STATEMENTS ON ${list.toUpperCase()} ONLY.`);
    expect(env).toContain("grounded on every engine");
    expect(env).not.toContain("POSTGRESQL AND SQLITE ONLY");
  });

  test("the factory's profile comment states it", () => {
    expect(prose("src/lib/db/factory.ts")).toContain(`implement that: ${list} (`);
  });

  test("each engine on the list has exactly one read-only provider file", () => {
    expect(AGENT_EXECUTION.length).toBeGreaterThan(0);
    for (const type of AGENT_EXECUTION) expect([type, readOnlyProviderFiles(type).length]).toEqual([type, 1]);
    for (const file of Object.values(READ_ONLY_PROVIDER_FILES)) expect(existsSync(path.join(ROOT, file))).toBe(true);
  });

  test.each([
    ...ENGINE_CLAIM_FILES,
    ...ENGINE_CLAIM_SCANNED,
    "src/lib/agent/engine-support.ts",
    "src/lib/db/compatibility.ts",
  ])("%s counts no engines", (file) => {
    // The Rancher file's editorial notes date old copy by its engine count, so only its submitted copy is held.
    const text = file === "deploy/rancher/CATALOG_LISTING.md" ? rancherSubmittedCopy() : read(file);
    // The READMEs and listings wrap their lines, so a count split by a line break is matched too.
    expect(text.replace(/\s+/g, " ")).not.toMatch(ENGINE_COUNT);
  });
});

/** The descriptor table of `docs/AGENT.md`, pinned against the registry that declares each row. */
describe("docs/AGENT.md's descriptor table is the operation registry", () => {
  const cells = (row: string): string[] =>
    row
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
  const ticked = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

  test("the descriptor table holds every registered descriptor, each row as the registry declares it", () => {
    // The published catalog installed, so the registry composes the read of each listed package's declared language.
    installServerCatalog(publishedServerCatalog());
    const registry = (() => {
      try {
        return createCanonicalOperationRegistry();
      } finally {
        forgetServerCatalog();
      }
    })();
    const header = "| Descriptor | Risk class | Access level | Cost | Audit action | Reached by |";
    const table = AGENT_DOC.split(header)[1]?.split(/\n\n/)[0] ?? "";
    const rows = table
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map(cells);
    expect(rows.map((row) => ticked(row[0])[0]).sort()).toEqual([...registry.registeredIds()]);
    for (const id of ["kubectl.query.read", "cluster.usage.read", "cluster.workloads.read"]) {
      expect(rows.some((row) => ticked(row[0])[0] === id)).toBe(true);
    }
    for (const row of rows) {
      const resolution = registry.resolve(ticked(row[0])[0]);
      expect(resolution.kind).toBe("resolved");
      if (resolution.kind !== "resolved") continue;
      const { descriptor } = resolution;
      expect(row[1]).toBe(`R${descriptor.riskClass}`);
      expect(row[2]).toBe(`\`${descriptor.accessLevel}\``);
      expect(row[3]).toBe(`\`${descriptor.resourceCost}\``);
      // The audit stream records the descriptor's own id as the action (`execution.ts`).
      expect(row[4]).toBe(`\`${descriptor.id}\``);
    }
  });
});

describe("docs/AGENT.md names every language-pack resolver in its Language packs section (#1821)", () => {
  const section = AGENT_DOC.split("\n## Language packs\n")[1]?.split(/^## /m)[0] ?? "";
  const RESOLVERS = [
    ...Object.keys(engineClientResolvers),
    ...Object.keys(engineServerResolvers),
    ...Object.keys(enginePackResolvers),
    "languageClientPack",
    "servedClientPacks",
    "languageServerPack",
    "agentLanguagePack",
    "statementFamilyOf",
    "DEFAULT_STATEMENT_LANGUAGE",
    "CURATED_CALL_LANGUAGE",
  ];

  test("the section exists and is in the table of contents", () => {
    expect(section.length).toBeGreaterThan(0);
    expect(AGENT_DOC).toContain("[Language packs](#language-packs)");
  });

  test("the engine resolvers were read from their modules (an empty read would pass everything below)", () => {
    expect(RESOLVERS).toContain("runServerPack");
    expect(RESOLVERS).toContain("agentEnginePack");
    expect(RESOLVERS).toContain("engineFamily");
  });

  test("each resolver is named in backticks", () => {
    expect(RESOLVERS.filter((name) => !section.includes(`\`${name}\``))).toEqual([]);
  });
});

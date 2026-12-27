/**
 * Drift guards for the agent runtime's cross-cutting documentation (#329 T13).
 *
 * The agent runtime is the first feature in this repository whose behaviour is
 * spread across a dozen modules, six API route paths, a rail, a durable backend and a
 * chart constraint, and none of that is derivable from any single file. `docs/AGENT.md`
 * is where an operator reads it. These tests keep the claims below honest, because
 * prose is the one part of the repository nothing else checks:
 *
 *  1. **The configuration surface is complete.** Every environment variable the agent
 *     modules read is documented in BOTH `.env.example` and `docs/AGENT.md`, and the
 *     companion assertion is what keeps that check honest: across every agent-owned file
 *     (the runtime, the routes, the rail, its hooks, the run-access helper) only
 *     `config.ts` touches `process.env`, so a fourth variable read from one of them
 *     cannot slip past undocumented.
 *  2. **The descriptor table is the registry.** The operations Studio's own modules
 *     register are listed with the risk class, access level, cost and approval the
 *     registry declares, and a statement language a provider package declares is
 *     described by its rule, never by its name.
 *
 * The chart block covers the one deployment constraint the runtime imposes (the
 * zero-config durable backend takes file locks, so it is single-instance) plus the
 * verbatim operator copy of the chart, which is the mistake a chart edit made outside
 * `bun run chart:bump` actually produces — CI catches it, and this is the local guard.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { operatorCopyViolations } from "../../scripts/sync-chart-version.mjs";
import { BUTTONS, factSentence, QUERY_HEADINGS } from "@/components/agent/copy";
import { PERMISSIONS } from "@/components/agent/permission-labels";
import { ACTIONS, HOW_TO_FIX } from "@/components/agent/failure-copy";
import { AGENT_MINIMUM_WINDOW, AGENT_TESTED_WINDOW } from "@/lib/agent/context/window/ranges";
import { namedList } from "@/lib/agent/engine-support";
import { AGENT_HISTORY_MAX_CONVERSATIONS, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { declaredLanguageReadDescriptor } from "@/lib/db/operations/declared-language-read";
import { declaredReadingDescriptor } from "@/lib/db/operations/declared-reading";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { servedLanguageAdmission, servedLanguageData } from "@/lib/db/operations/served-language-data";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { publishedServerCatalog } from "../helpers/planted-client-catalog";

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
/** Read when a test asks, so a missing document fails the tests that read it and no other. */
const agentDoc = (): string => read(AGENT_DOC_PATH);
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
    expect(agentDoc()).toContain(name);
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
   * page in particular is what `docs/SECURITY_CONTROLS.md` now points at for egress, so it
   * cannot quietly stop existing.
   */
  const COMPANIONS = ["docs/AGENT_GUIDE.md", "docs/AGENT_DATA_FLOW.md"];

  test.each(COMPANIONS)("%s exists", (page) => {
    expect(existsSync(path.join(ROOT, page))).toBe(true);
  });

  test("README.md links the user guide, which is where a reader starts", () => {
    expect(read("README.md")).toContain("docs/AGENT_GUIDE.md");
  });
});

/** The guide quotes the panel, so each sentence it quotes is held against the module that writes it (`copy.ts`). */
describe("the guide says what the panel says", () => {
  const AGENT_GUIDE = read("docs/AGENT_GUIDE.md");
  const { maxResultRows } = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

  test.each(Object.values(PERMISSIONS))("the permission $name", ({ name }) => {
    expect(AGENT_GUIDE).toContain(`| **${name}** |`);
  });

  test.each([
    factSentence({ kind: "no-query" }),
    factSentence({ kind: "earlier-rows", queried: false }),
    factSentence({ kind: "row-limit", rowCount: maxResultRows }),
    factSentence({ kind: "part-read", shown: 50, rowCount: 120 }),
    factSentence({ kind: "unknown-result" }),
    factSentence({ kind: "reply-cut" }),
    factSentence({ kind: "schema-incomplete", part: "..." }),
    factSentence(
      {
        kind: "schema-left-out",
        leftOut: {
          level: { label: "Schema", labelPlural: "Schemas" },
          containers: ["accounting", "audit"].map((container) => ({ container, kinds: [] })),
          notNamed: 25,
        },
        noun: { singular: "table", plural: "tables" },
        levels: [{ label: "Schema", labelPlural: "Schemas" }],
      },
      true,
    ),
    factSentence({ kind: "schema-too-large", levels: [{ label: "Schema", labelPlural: "Schemas" }] }, true),
  ])("the fact: %s", (sentence) => {
    expect(AGENT_GUIDE).toContain(`| *${sentence}* |`);
  });

  test.each([...new Set(Object.values(QUERY_HEADINGS))])("the heading of a suggested query: %s", (heading) => {
    expect(AGENT_GUIDE).toContain(`**${heading}**`);
  });

  test.each([
    BUTTONS.openInNewTab,
    BUTTONS.correct,
    BUTTONS.readAgain,
    BUTTONS.history,
    BUTTONS.new,
    ACTIONS["ask-again"],
    ACTIONS["check-again"],
    ACTIONS.details,
    HOW_TO_FIX,
  ])("the button %s", (name) => {
    expect(AGENT_GUIDE).toContain(`**${name}**`);
  });

  test("the smallest window and the tested one", () => {
    expect(AGENT_GUIDE).toContain(
      `at least ${AGENT_MINIMUM_WINDOW.toLocaleString("en-US")} tokens, and the agent is tested from ${AGENT_TESTED_WINDOW.toLocaleString("en-US")}`,
    );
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

  test("the number of conversations it says the list keeps is AGENT_HISTORY_MAX_CONVERSATIONS", () => {
    // Prose is the one part nothing else checks: "50" could become "5" here and
    // every gate stays green, which is exactly the drift this guard exists for.
    const match = AGENT_GUIDE.match(/keeps the (\d+) newest conversations/);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBe(AGENT_HISTORY_MAX_CONVERSATIONS);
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

  test("the image default is the path compose and .env.example already name", () => {
    // Files stating different paths would put the ledger somewhere no volume is
    // mounted for some of them.
    expect(COMPOSE).toContain(`WORKFLOW_LOCAL_DATA_DIR=\${WORKFLOW_LOCAL_DATA_DIR:-${LEDGER_PATH}}`);
    expect(ENV_EXAMPLE).toContain(`WORKFLOW_LOCAL_DATA_DIR=${LEDGER_PATH}`);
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

/**
 * The copy that names the engines agent mode executes on: the READMEs and their translations, the agent pages, and the
 * marketplace listings (the `LISTINGS` of `tests/unit/marketplace-copy.test.ts` that carry such a sentence, plus the
 * Azure offer's HTML description and the PCSC page body). Each is held to state no engine count.
 */
const ENGINE_CLAIM_FILES = [
  "README.md",
  "docs/i18n/README.hi.md",
  "docs/i18n/README.id.md",
  "docs/i18n/README.ja.md",
  "docs/i18n/README.ko.md",
  "docs/i18n/README.ru.md",
  "docs/i18n/README.zh-CN.md",
  "DOCKERHUB.md",
  "docs/AGENT.md",
  "docs/AGENT_GUIDE.md",
  "deploy/railway/TEMPLATE_OVERVIEW.md",
  "deploy/digitalocean/assets/description-long.md",
  "deploy/rancher/CATALOG_LISTING.md",
  "deploy/rancher/app-readme.md",
  "deploy/rancher/pcsc-listing.html",
  "deploy/azure/listing/description.html",
];

/** Copy that names no agent-mode engine today, scanned so that a count added there fails too. */
const ENGINE_CLAIM_SCANNED = [
  "docs/i18n/README.es.md",
  "docs/i18n/README.pt-BR.md",
  "docs/i18n/README.ur.md",
  "docs/AGENT_DATA_FLOW.md",
  "docs/FEATURES.md",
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
   * register row's, read from the published catalog, and the sentence of `.env.example` that names the engines
   * agent mode executes on is derived from it. These said PostgreSQL and SQLite long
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

  test(".env.example states it, and says a question that only suggests queries is grounded on every engine", () => {
    const env = prose(".env.example");
    expect(env).toContain(`THE AGENT EXECUTES STATEMENTS ON ${list.toUpperCase()} ONLY.`);
    expect(env).toContain("grounded on every engine");
    expect(env).not.toContain("POSTGRESQL AND SQLITE ONLY");
  });

  // The case "each engine on the list has exactly one read-only provider file" read the legacy register rows that
  // grant agent execution and each one's legacy provider module, of which none is left since LibreDB moved into its
  // provider package (#3182); the legacy layout goes with PP398. A package engine's read-only session is its package's.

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

/**
 * The descriptor table of `docs/AGENT.md`, pinned against the registry that declares each row.
 *
 * The table lists the operations Studio's own modules define. A statement language a provider package declares adds
 * its own read and its curated readings to the registry; the document states the rule those ids follow and names none
 * of them, because a package's language is the package's fact. Each package id is composed here by the functions the
 * registry composes it with, from the published catalog's served languages, so the split follows the registry.
 */
describe("docs/AGENT.md's descriptor table is the operation registry", () => {
  const HEADER = "| Descriptor | Risk class | Access level | Cost | Needs approval |";
  const cells = (row: string): string[] =>
    row
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
  const ticked = (cell: string): string => /`([^`]+)`/.exec(cell)?.[1] ?? "";

  /** The registry over the published catalog, and the ids its packages' declared languages add to it. */
  const composed = (): { registry: ReturnType<typeof createCanonicalOperationRegistry>; packageIds: Set<string> } => {
    installServerCatalog(publishedServerCatalog());
    try {
      const packageIds = new Set<string>();
      for (const language of servedLanguageData()) {
        if (language.agent === null) continue;
        const admission = servedLanguageAdmission(language.name);
        packageIds.add(declaredLanguageReadDescriptor(language, admission).id);
        for (const reading of language.agent.readings ?? []) {
          packageIds.add(declaredReadingDescriptor(language.name, reading, admission).id);
        }
      }
      return { registry: createCanonicalOperationRegistry(), packageIds };
    } finally {
      forgetServerCatalog();
    }
  };

  test("the table holds every descriptor Studio's own modules register, each row as the registry declares it", () => {
    const { registry, packageIds } = composed();
    // Non-vacuity: the published packages declare languages, so the split below removes something.
    expect(packageIds.size).toBeGreaterThan(0);
    const own = registry.registeredIds().filter((id) => !packageIds.has(id));
    expect(own).toContain("sql.query.read");

    const table = agentDoc().split(`${HEADER}\n`)[1]?.split(/\n\n/)[0] ?? "";
    const rows = table
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map(cells);
    expect(rows.map((row) => ticked(row[0])).sort()).toEqual([...own].sort());
    for (const row of rows) {
      const resolution = registry.resolve(ticked(row[0]));
      expect(resolution.kind).toBe("resolved");
      if (resolution.kind !== "resolved") continue;
      const { descriptor } = resolution;
      expect(row.slice(1)).toEqual([
        `R${descriptor.riskClass}`,
        `\`${descriptor.accessLevel}\``,
        `\`${descriptor.resourceCost}\``,
        descriptor.requiresApproval ? "Yes" : "No",
      ]);
    }
  });

  test("states the rule a package's language ids follow, and names none of them", () => {
    const { packageIds } = composed();
    const doc = agentDoc();
    expect(doc).toContain("`<language>.query.read`");
    expect(doc).toContain("`<language>.<reading>.read`");
    expect([...packageIds].filter((id) => doc.includes(id))).toEqual([]);
  });
});

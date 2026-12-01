import { describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as manifest from "@/lib/agent/agent-manifest";
import { namedList } from "@/lib/agent/engine-support";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { UnknownProviderError } from "@/lib/db/errors";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { AGENT_HANDOVER_BUDGET, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import * as clientPacks from "@/lib/agent/languages/client";
import { languageClientPack, MODULE_CLIENT_PACKS } from "@/lib/agent/languages/client";
import { engineServerDialect } from "@/lib/agent/languages/engines/server";
import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";
import {
  agentExecutionEngineNames,
  agentPosture,
  agentRailOf,
  autoExecuteTerms,
  handoverLanguageOf,
  noAdapterSentence,
  railLanguageOf,
  startRefusalSentence,
} from "@/lib/agent/posture";
import {
  POSTURE_ARMS,
  POSTURE_ENGINES,
  UNRESOLVED_ARMS,
  postureOf,
  unresolvedPostureOf,
} from "../../../fixtures/agent/posture/golden-posture";
import type { AgentRunWorkflowType } from "@/lib/agent/types";
import { getDBConfig } from "@/lib/db-ui-config";
import type { DatabaseType } from "@/lib/types";
import { legacyRegisterEngines } from "../../../helpers/legacy-register";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { plantedClientCatalog, withAgentRail, withGrants } from "../../../helpers/planted-client-catalog";
import {
  agentRailOfRecords,
  BUNDLED_CLIENT_PACKS,
  DECLARED_AGENT_LANGUAGES,
  languageClientPack as bundledClientPack,
  projectClientPacks as projectBundledPacks,
  registryOf,
} from "../../../helpers/bundled-agent-registry";
import { AGENT_PACKAGE_LANGUAGE, agentPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { randomUUID } from "node:crypto";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { withCatalog } from "../../../helpers/package-catalog";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";

/**
 * The rail's one-axis reading of what the selected mode does to the database.
 *
 * Every claim in this module is a claim the server already enforces somewhere else, so the
 * tests below check two different things and it matters which is which:
 *
 *  - the exact reviewed wording, because the strings were approved as written; and
 *  - that every engine name and every number in that wording is DERIVED - from the engines the
 *    engine catalog grants agent execution, from the engines' `catalogCapture` and from the policy rows - so a change
 *    on the enforcing side cannot leave a stale claim behind. The block "the engine names follow the catalog" is
 *    that guard: it reads a catalog with a third executing engine and fails if the copy does not follow.
 */

/**
 * The same join the copy uses, and it is `namedList` rather than a local `join(" and ")`:
 * a local copy would have gone on asserting "PostgreSQL and SQLite and DuckDB" - the
 * sentence a three-engine list produced before the shared helper existed.
 */
const labelsOf = (types: readonly string[]): string =>
  namedList(types.map((type) => getDBConfig(type as Parameters<typeof getDBConfig>[0]).label));

/** The engines whose legacy row of the grant register grants agent execution, in catalog order. */
const AGENT_EXECUTION = legacyRegisterEngines("agentExecution");
const EXECUTION_ENGINE_NAMES = labelsOf(AGENT_EXECUTION);
/** The same engines' display names, as the posture is handed them. */
const EXECUTION_ENGINE_LABELS = AGENT_EXECUTION.map((type) => getDBConfig(type).label);
/** The browser's copy of the bundled catalog, the one GET /api/engines answers with nothing installed. */
const CATALOG = bundledClientCatalog();
const WORKFLOW_TYPES = Object.keys(AGENT_WORKFLOW_BUDGETS) as AgentRunWorkflowType[];
const STATEMENT_BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

/**
 * The dialects whose grounding capture is a COMPOSED CATALOG READ: the engines whose server
 * `catalogCapture` is supplied, in catalog order.
 *
 * The server dialect is server tier, so a posture module that imported it would stop being
 * client-safe - which is the rule the review record's docblock in `src/lib/db/claim-grants.ts` records. So the
 * production module reads the client dialects, and this reads the real server one to keep
 * them honest: an engine that gains a `catalogCapture` fails this file until the copy names it.
 */
function catalogPlanDialects(): string[] {
  return SHIPPED_DATABASE_TYPES.filter((type) => engineServerDialect(type).catalogCapture !== "unsupported");
}

describe("agentPosture in plan mode", () => {
  test("reads the same on every engine, and says what its one reach is", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "planning",
      engine: "postgres",
      engineLabel: getDBConfig("postgres").label,
      handover: false,
    });

    expect(posture.tone).toBe("safe");
    expect(posture.headline).toBe("Executes nothing it drafts");
    expect(posture.qualifier).toBe("one schema read grounds it, nothing else reaches the database");
    expect(posture.title).toBe("Plan mode drafts, and never runs what it drafted");
    expect(posture.body).toBe(
      `Plan mode never executes the statement it wrote, on any engine — production included. Its one reach is the schema capture that grounds it: metadata only, no data rows, and it is where the inventory in Run details came from. On ${labelsOf(catalogPlanDialects())} that capture is itself a catalog read; on every other engine it asks the provider to describe its own schema.`,
    );
  });

  test("the engines named as capturing by a catalog read are written out, a package's among them", () => {
    // The literal beside the derived one above: the mirror and its source could move together. The catalog is the
    // test's own, PostgreSQL's entry beside a planted package engine that states a capture. The legacy engines named
    // are the legacy dialect registry's, whatever the catalog holds, so the literal pins the first of them and the
    // package engine, which the sentence names last.
    const capturing = plantedSqlOverlay({
      capture: { kinds: ["columns"] as const, kindWords: [], build: () => new Map() },
      edit: (engine: { [key: string]: unknown }) => {
        engine.displayName = "Acme Capturing";
      },
    });
    const engines = new Map([...capturing.catalog.engines].filter(([id]) => id === "postgres" || id === capturing.id));
    const catalog: ClientCatalog = JSON.parse(
      canonicalJsonText(
        clientCatalogOf(engines, new Map(), agentRailOfRecords(engines)),
        "written-out capture catalog",
      ),
    );

    const posture = agentPosture({ catalog, mode: "planning", engine: null, engineLabel: "", handover: false });

    expect(posture.body).toContain("On PostgreSQL");
    expect(posture.body).toContain(" and Acme Capturing that capture is itself a catalog read");
  });

  test("a package engine with a capture is named among the engines whose grounding is a composed catalog read", () => {
    const capture = { kinds: ["columns"] as const, kindWords: [], build: () => new Map() };
    const named = (displayName: string) => (engine: { [key: string]: unknown }) => {
      engine.displayName = displayName;
    };
    const capturing = plantedSqlOverlay({ capture, edit: named("Acme Capturing") });
    const ungranted = plantedSqlOverlay({ capture, grantsLanguage: false, edit: named("Acme Ungranted") });
    const plain = plantedSqlOverlay({ edit: named("Acme Plain") });
    const engines = new Map([...capturing.catalog.engines, ...ungranted.catalog.engines, ...plain.catalog.engines]);
    const catalog: ClientCatalog = JSON.parse(
      canonicalJsonText(clientCatalogOf(engines, new Map(), agentRailOfRecords(engines)), "planted capture catalog"),
    );

    const posture = agentPosture({ catalog, mode: "planning", engine: null, engineLabel: "", handover: false });

    // The bundled engines by their labels, as on the bundled catalog, then the package engine by its display name.
    const bundled = catalogPlanDialects().map((type) => getDBConfig(type as DatabaseType).label);
    expect(posture.body).toContain(
      `On ${namedList([...bundled, "Acme Capturing"])} that capture is itself a catalog read`,
    );
    expect(posture.body).not.toContain("Acme Ungranted");
    expect(posture.body).not.toContain("Acme Plain");
  });

  test("an engine agent mode cannot execute on gets the identical plan posture", () => {
    const onMongo = agentPosture({
      catalog: CATALOG,
      mode: "planning",
      engine: "spark",
      engineLabel: getDBConfig("spark").label,
      handover: false,
    });
    const onPostgres = agentPosture({
      catalog: CATALOG,
      mode: "planning",
      engine: "postgres",
      engineLabel: getDBConfig("postgres").label,
      handover: false,
    });

    expect(onMongo).toEqual(onPostgres);
  });

  /**
   * Modbus's grounding is the connection's register map, which sends the device nothing, but opening the connection
   * dials it, so "nothing else reaches the database" was not true there. Its language pack names the dial for what it
   * is, and the plan posture is otherwise the shared one.
   */
  test("on Modbus it names the dial that opening the connection makes, and says no request is sent", () => {
    const onModbus = agentPosture({
      catalog: CATALOG,
      mode: "planning",
      engine: "modbus",
      engineLabel: getDBConfig("modbus").label,
      handover: true,
    });

    expect(onModbus.tone).toBe("safe");
    expect(onModbus.headline).toBe("Executes nothing it drafts");
    expect(onModbus.qualifier).toBe(
      "the register map grounds it; opening the connection dials the device, and no request is sent to it",
    );
    expect(onModbus.title).toBe("Plan mode drafts, and never runs what it drafted");
    expect(onModbus.body).toBe(
      "Plan mode never sends the request it wrote. It is grounded on the connection's register map, which is read without a request to the device, and it is where the inventory in Run details came from. Opening the connection to read it dials the device's port and closes the connection again, and no Modbus request is sent to the device.",
    );
  });

  test("the hand-over tick cannot widen plan mode", () => {
    const ticked = agentPosture({
      catalog: CATALOG,
      mode: "planning",
      engine: "postgres",
      engineLabel: getDBConfig("postgres").label,
      handover: true,
    });

    expect(ticked.tone).toBe("safe");
    expect(ticked.headline).toBe("Executes nothing it drafts");
  });

  test("no resolved connection still reads as plan mode, which is engine-independent", () => {
    const unresolved = agentPosture({
      catalog: CATALOG,
      mode: "planning",
      engine: null,
      engineLabel: "",
      handover: false,
    });

    expect(unresolved.tone).toBe("safe");
    expect(unresolved).toEqual(
      agentPosture({
        catalog: CATALOG,
        mode: "planning",
        engine: "postgres",
        engineLabel: getDBConfig("postgres").label,
        handover: false,
      }),
    );
  });
});

describe("agentPosture in agent mode, on an engine it can execute on", () => {
  test("without the hand-over it names the bounds the engine enforces", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "postgres",
      engineLabel: getDBConfig("postgres").label,
      handover: false,
    });
    const rows = STATEMENT_BUDGETS.maxResultRows;
    const seconds = STATEMENT_BUDGETS.statementTimeoutMs / 1000;

    expect(posture.tone).toBe("reads");
    expect(posture.headline).toBe("Reads only");
    expect(posture.qualifier).toBe(`${rows} rows and ${seconds} s per statement, enforced by the engine`);
    expect(posture.title).toBe("Agent mode reads, under a boundary the engine enforces");
    expect(posture.body).toBe(
      `Agent mode runs statements it wrote itself, in a read-only session the database enforces, bounded to ${rows} rows and ${seconds} seconds each. Writes and DDL are refused by the engine rather than by reading the statement. Nothing reaches your editor unless you tick the hand-over when the run opens.`,
    );
  });

  test("every executable engine reads the same, on the same tone", () => {
    for (const engine of AGENT_EXECUTION) {
      const posture = agentPosture({
        catalog: CATALOG,
        mode: "agent",
        engine,
        engineLabel: getDBConfig(engine).label,
        handover: false,
      });
      expect(posture.tone).toBe("reads");
      expect(posture.headline).toBe("Reads only");
    }
  });

  test("with the hand-over it is widened, and its body is the consent's own terms", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "postgres",
      engineLabel: getDBConfig("postgres").label,
      handover: true,
    });

    expect(posture.tone).toBe("widened");
    expect(posture.headline).toBe("Reads only, and one statement in your editor");
    expect(posture.qualifier).toBe(
      `${AGENT_HANDOVER_BUDGET.maxResultRows} rows, no time limit, same read-only session`,
    );
    expect(posture.title).toBe("Reads only, and one statement lands in your editor");
    expect(posture.body).toBe(autoExecuteTerms("investigation", "sql"));
  });
});

describe("the posture on MongoDB", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "mongodb",
    engineLabel: getDBConfig("mongodb").label,
    handover: false,
  });
  const rows = STATEMENT_BUDGETS.maxResultRows;
  const seconds = STATEMENT_BUDGETS.statementTimeoutMs / 1000;

  // Who holds each bound, in this engine's own terms: the server's deadline with Studio's kill behind it, the server's
  // row bound, a principal the server must report and test before a command-sending run's first model turn (the
  // operations workflow sends none and is not verified), and the fence. There is no read-only session to name.
  test("states the reviewed wording, with the figures read from the policy row", () => {
    expect(posture.tone).toBe("reads");
    expect(posture.headline).toBe("Reads only");
    expect(posture.qualifier).toBe(`${rows} rows and ${seconds} s per command, enforced by the server`);
    expect(posture.title).toBe("Agent mode reads, under a boundary the server enforces");
    expect(posture.body).toBe(
      `Agent mode runs commands it wrote itself, bounded to ${rows} rows and ${seconds} seconds each: maxTimeMS is the server's own deadline, and Studio ends a command the server does not. On the server, find and aggregate stop one row past the budget. Before the first model turn of a run that sends commands, the server must report that this connection's user holds only read privileges on this database and must refuse a write from it: a user that can write, a server without authentication, or a server that is not MongoDB ends that run there. The fence refuses writes, write stages, server-side JavaScript and diagnostic stages before the engine is reached. Nothing reaches your editor.`,
    );
  });

  test("a hand-over tick widens nothing, because no hand-over is offered on this engine", () => {
    const ticked = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "mongodb",
      engineLabel: "MongoDB",
      handover: true,
    });

    expect(ticked).toEqual(posture);
  });

  test("autoExecuteTerms on mongo says no hand-over runs there, in the kubectl sentence's shape", () => {
    expect(autoExecuteTerms("data-analysis", "mongo")).toBe(
      "A MongoDB answer is never run in your editor: the hand-over is not offered on this engine, so the run produces its answer on its own read-only path only.",
    );
  });

  test("no MongoDB sentence promises what the engine does not do", () => {
    const ticked = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "mongodb",
      engineLabel: "MongoDB",
      handover: true,
    });
    const sentences = [
      ...Object.values(posture),
      ...Object.values(ticked),
      ...WORKFLOW_TYPES.map((workflowType) => autoExecuteTerms(workflowType, "mongo")),
    ];
    for (const sentence of sentences) {
      for (const overclaim of [
        "proven read-only at open",
        "no time limit",
        "run it there",
        "read-only session",
        "before they cross the wire",
      ]) {
        expect(sentence, sentence).not.toContain(overclaim);
      }
    }
  });
});

describe("agentPosture in agent mode, where it cannot execute", () => {
  test("an unsupported engine is blocked, and the copy names what still runs", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "spark",
      engineLabel: getDBConfig("spark").label,
      handover: false,
    });

    expect(posture.tone).toBe("blocked");
    expect(posture.headline).toBe("Cannot execute on Apache Spark");
    expect(posture.qualifier).toBe("plan mode drafts here, and the operations workflow still runs");
    expect(posture.title).toBe("Agent mode has no read-only statement path on Apache Spark");
    expect(posture.body).toBe(
      `Agent mode executes only where the provider implements a read-only statement path under a boundary it declares: ${EXECUTION_ENGINE_NAMES}. On Apache Spark a run whose workflow sends a statement is refused when it is started, before a run is opened. The operations workflow still runs here, because it sends no statement at all: it takes the operational readings this engine offers agent mode. Plan mode drafts on every engine.`,
    );
  });

  test("the start refusal names the engine by its label and the operations workflow only where it opens, and the no-adapter sentence where it opens is the legacy posture's body", () => {
    const spark = { ...legacyAgentEngine("spark"), displayName: "Apache Spark" };
    const unread = { ...spark, grants: { ...spark.grants, agentReadings: [] } };
    const noAdapter = { open: false, cause: "no-adapter" } as const;
    expect(startRefusalSentence(noAdapter, spark, CATALOG)).toBe(
      agentPosture({
        catalog: CATALOG,
        mode: "agent",
        engine: "spark",
        engineLabel: getDBConfig("spark").label,
        handover: false,
      }).body,
    );
    expect(startRefusalSentence(noAdapter, spark, CATALOG)).toBe(
      noAdapterSentence("Apache Spark", true, EXECUTION_ENGINE_LABELS),
    );
    expect(startRefusalSentence(noAdapter, unread, CATALOG)).toBe(
      `Agent mode executes only where the provider implements a read-only statement path under a boundary it declares: ${EXECUTION_ENGINE_NAMES}. On Apache Spark a run whose workflow sends a statement is refused when it is started, before a run is opened. Plan mode drafts on every engine.`,
    );
    for (const engine of [spark, unread]) {
      const opens = manifest.operationsWorkflowOpens(engine);
      expect(startRefusalSentence({ open: false, cause: "not-reviewed" }, engine, CATALOG)).toBe(
        manifest.notReviewedSentence("Apache Spark", opens),
      );
      expect(startRefusalSentence({ open: false, cause: "no-statement-session" }, engine, CATALOG)).toBe(
        manifest.noStatementSessionSentence("Apache Spark", opens),
      );
    }
    for (const cause of ["no-variant", "requirement-unmet"] as const) {
      expect(
        startRefusalSentence({ open: false, cause, sentence: "The manifest's own sentence." }, spark, CATALOG),
      ).toBe("The manifest's own sentence.");
    }
  });

  test("the hand-over tick cannot unblock an unsupported engine", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "spark",
      engineLabel: getDBConfig("spark").label,
      handover: true,
    });

    expect(posture.tone).toBe("blocked");
    expect(posture.headline).toBe("Cannot execute on Apache Spark");
    expect(posture.body).toContain(
      "On Apache Spark a run whose workflow sends a statement is refused when it is started",
    );
  });

  test("no resolved connection claims nothing about an engine it has not seen", () => {
    const posture = agentPosture({ catalog: CATALOG, mode: "agent", engine: null, engineLabel: "", handover: false });

    expect(posture.tone).toBe("blocked");
    expect(posture.headline).toBe("Cannot execute yet");
    expect(posture.qualifier).toBe("no connection is resolved, so no engine has been established");
    expect(posture.title).toBe("Agent mode has no connection to execute on");
    expect(posture.body).toBe(
      `Agent mode executes only where the provider implements a read-only statement path under a boundary it declares: ${EXECUTION_ENGINE_NAMES}. No connection is resolved here, so this panel cannot say which engine you are on, or whether it is one of those: until one is resolved, agent mode executes nothing. The operations workflow sends no statement at all, so it runs on every engine that offers agent mode an operational reading, and plan mode drafts on every engine.`,
    );
  });

  test("the unresolved arm claims no engine-independent reach", () => {
    const posture = agentPosture({ catalog: CATALOG, mode: "agent", engine: null, engineLabel: "", handover: false });

    expect(posture.body).not.toContain("wherever a connection does");
    expect(posture.body).toContain("it runs on every engine that offers agent mode an operational reading");
  });

  test.each([
    ["agent mode", "agent", false],
    ["agent mode with the hand-over ticked", "agent", true],
    ["plan mode", "planning", false],
  ] as const)(
    "an engine id that names no provider is refused with UnknownProviderError in %s",
    (_label, mode, handover) => {
      const engine = `nosuch-${crypto.randomUUID()}`;
      let thrown: unknown;
      try {
        agentPosture({ catalog: CATALOG, mode, engine: engine as DatabaseType, engineLabel: "Nosuch", handover });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(UnknownProviderError);
      expect((thrown as UnknownProviderError).reason).toBe("unknown");
      expect((thrown as UnknownProviderError).message).toBe(unknownTypeSentence(engine));
    },
  );

  test("the unresolved reading never states an engine label, not even an empty one", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: null,
      engineLabel: "Postgres-shaped guess",
      handover: true,
    });

    expect(posture.headline).toBe("Cannot execute yet");
    expect(posture.body).not.toContain("Postgres-shaped guess");
  });
});

describe("the posture on Kubernetes", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "kubernetes",
    engineLabel: "Kubernetes",
    handover: false,
  });
  const rows = STATEMENT_BUDGETS.maxResultRows;
  const seconds = STATEMENT_BUDGETS.statementTimeoutMs / 1000;

  test("says Studio's request allowlist and RBAC bound it, never that the engine or the database does", () => {
    expect(posture.tone).toBe("reads");
    expect(posture.body).toContain("request allowlist");
    expect(posture.body).toContain("RBAC");
    expect(posture.body).not.toMatch(/database-enforced|database-native|refused by the engine|the database enforces/);
  });

  test("names both identities the agent may run as, and recommends a view token", () => {
    expect(posture.body).toContain("agent token");
    expect(posture.body).toContain("view");
  });

  test("states the reviewed wording, with the figures read from the policy row", () => {
    expect(posture.headline).toBe("Reads only");
    expect(posture.qualifier).toBe(
      `${rows} rows and ${seconds} s per statement, enforced by Studio's request allowlist`,
    );
    expect(posture.title).toBe("Agent mode reads, under a boundary Studio enforces");
    expect(posture.body).toBe(
      `Agent mode runs kubectl reads it wrote itself, bounded to ${rows} rows and ${seconds} seconds each. Studio's request allowlist admits reads only, checked on the final request before it is sent, and the identity's RBAC decides what is visible: the agent runs on the connection's agent token when one is set, and on the connection's own token otherwise, so give it a token bound to view. Values Studio masks, such as env values, annotation values, ConfigMap data and Secret names and values, never reach the model. Nothing reaches your editor.`,
    );
  });

  test("a hand-over tick widens nothing, because no hand-over is offered on this engine", () => {
    const ticked = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "kubernetes",
      engineLabel: "Kubernetes",
      handover: true,
    });

    expect(ticked).toEqual(posture);
  });

  test("the SQL posture is unchanged", () => {
    const sql = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "postgres",
      engineLabel: "PostgreSQL",
      handover: false,
    });
    expect(sql.body).toContain("in a read-only session the database enforces");
  });

  test("the engine-less arms no longer call every listed engine database-native", () => {
    const unsupported = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "spark",
      engineLabel: "Apache Spark",
      handover: false,
    });
    expect(unsupported.body).not.toContain("database-native");
    expect(unsupported.body).toContain("Kubernetes");
    const unresolved = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: null,
      engineLabel: "",
      handover: false,
    });
    expect(unresolved.body).not.toContain("database-native");
    expect(unresolved.body).toContain("Kubernetes");
  });

  test("autoExecuteTerms on kubectl says no hand-over runs there", () => {
    expect(autoExecuteTerms("data-analysis", "kubectl")).toContain("never run in your editor");
    expect(autoExecuteTerms("data-analysis", "kubectl")).toBe(
      "A kubectl answer is never run in your editor: the hand-over is not offered on this engine, so the run produces its answer on its own read-only path only.",
    );
  });
});

describe("the posture on Oxia", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "oxia",
    engineLabel: "Oxia",
    handover: false,
  });
  const rows = STATEMENT_BUDGETS.maxResultRows;

  test("claims the count of every key in the namespace, never a count over a range a command names", () => {
    // A count over a named range or prefix is refused before the network, so the rail may not offer it.
    expect(posture.body).not.toMatch(/keys in a range a command names|a range holding more than/);
    expect(posture.body).toContain("the count of every key in the namespace, never their names");
    expect(posture.body).toContain(`a namespace holding more than ${rows} keys is refused rather than counted in part`);
  });
});

describe("the posture on etcd", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "etcd",
    engineLabel: "etcd",
    handover: false,
  });

  test("names the READ-range condition, and never offers a count of every key the server refuses", () => {
    // The proof refuses a READ range on every key or under a Kubernetes storage prefix, so no admitted user reads
    // every key: the count of every key may not be claimed as a read the agent runs.
    expect(posture.body).toContain(
      "holds READ permissions only, on no range that holds every key or a key under a Kubernetes storage prefix such as /registry/",
    );
    expect(posture.body).not.toContain("the count of every key and,");
    expect(posture.body).toContain("the count of every key is refused by the server");
  });
});

describe("the posture on RabbitMQ", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "rabbitmq",
    engineLabel: "RabbitMQ",
    handover: false,
  });

  test("names exactly what the agent reads: each message's offset and body size, never a value", () => {
    expect(posture.qualifier).toBe(
      `metadata only, ${STATEMENT_BUDGETS.maxResultRows} rows and ${STATEMENT_BUDGETS.statementTimeoutMs / 1000} s per read, over a client that cannot take a message`,
    );
    expect(posture.body).toContain(
      "answers each message's offset and body size, never its body, headers, properties or routing key",
    );
    expect(posture.body).toContain("refuses a classic or quorum queue before any frame");
    expect(posture.body).not.toMatch(/payload|headers are shown|message cells/);
  });
});

describe("the posture on S3-compatible object storage", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "s3",
    engineLabel: "S3-compatible object storage",
    handover: false,
  });

  test("names exactly what the agent reads: bucket metadata, totals and named objects, never a key or a value", () => {
    expect(posture.qualifier).toBe(
      `metadata only, ${STATEMENT_BUDGETS.maxResultRows} rows and ${STATEMENT_BUDGETS.statementTimeoutMs / 1000} s per read, over a client that holds only GET and HEAD reads of bucket metadata`,
    );
    expect(posture.body).toContain(
      "never an object key it was not given, a body, user metadata, a tag, an ETag, a version id, an owner, an ACL, a policy or the endpoint",
    );
    expect(posture.body).toContain("A bucket is counted whole and never by prefix");
    expect(posture.body).not.toMatch(/lists keys|previews|object contents are shown/);
  });

  test("names what the client sends: no key listing by prefix, delimiter or start position, and a summary that reads whole-bucket key pages it never passes on", () => {
    expect(posture.body).toContain(
      "Studio's agent client holds only those six reads, each a GET or a HEAD, so it cannot read an object, list keys by prefix, delimiter or start position, write, delete or sign a URL; a bucket's summary reads its whole-bucket key pages, which Studio totals and never passes on.",
    );
    expect(posture.body).not.toContain("cannot read or list an object");
  });
});

describe("the posture on Google Cloud Firestore", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "firestore",
    engineLabel: "Google Cloud Firestore",
    handover: false,
  });

  test("names exactly what the agent reads: collection ids, whole counts and named documents' times, never a value", () => {
    expect(posture.qualifier).toBe(
      `metadata only, ${STATEMENT_BUDGETS.maxResultRows} rows and ${STATEMENT_BUDGETS.statementTimeoutMs / 1000} s per read, each read charged to the run's read allowance, over a client that holds only collection id listings, whole-collection counts and named-document times`,
    );
    expect(posture.body).toContain("never a document id or path it was not given, a field name or a field value");
    expect(posture.body).toContain("A collection is counted whole, never through a filter");
    expect(posture.body).not.toMatch(/previews|sampled fields|document contents are shown/);
  });

  test("names the billing: every read, the grounding's included, is charged to the run's allowance before it is sent", () => {
    expect(posture.body).toContain(
      "Firestore bills every read, so each one, the grounding's collection id listings included, is charged to the run's read allowance before it is sent and refused once the allowance is spent.",
    );
  });

  test("names the client's three requests before it counts them, so the four reads are not taken for the three", () => {
    expect(posture.body).toContain(
      "Studio's agent client holds only three kinds of request, a collection id listing, a count that nothing narrows and a read of one named document's times, so it cannot",
    );
    expect(posture.body).not.toContain("those three kinds");
  });
});

describe("the posture on SNMP", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "snmp",
    engineLabel: "SNMP",
    handover: false,
  });

  test("names exactly what the agent reads: the device's values through four named commands, never a write", () => {
    expect(posture.qualifier).toBe(
      `${STATEMENT_BUDGETS.maxResultRows} rows and ${STATEMENT_BUDGETS.statementTimeoutMs / 1000} s per read, over a client that sends only Get, GetNext and GetBulk, with the SNMP security modules withheld`,
    );
    expect(posture.body).toContain(
      "each one of the console's four commands, get, next, walk and table, and answers the device's values as the console renders them",
    );
    expect(posture.body).toContain("Studio's agent client holds only the Get, GetNext and GetBulk requests");
    expect(posture.body).not.toMatch(/metadata only|those three/);
  });

  test("names every withheld module, and why, and counts none of them", () => {
    expect(posture.body).toContain(
      "Withheld, because they hold community strings, user names, keys and access rules, are SNMP-TARGET-MIB, SNMP-NOTIFICATION-MIB, SNMP-PROXY-MIB, SNMP-USER-BASED-SM-MIB, SNMP-VIEW-BASED-ACM-MIB, SNMP-COMMUNITY-MIB, SNMP-SSH-TM-MIB, SNMP-TSM-MIB, SNMP-TLS-TM-MIB, SNMP-USM-DH-OBJECTS-MIB and Net-SNMP's NET-SNMP-VACM-MIB, and, because a command line, a script's output or a copy's login can carry credentials, the running processes (HOST-RESOURCES-MIB::hrSWRun), the commands the agent runs and what they print (NET-SNMP-AGENT-MIB::nsExtensions, UCD-SNMP-MIB::extTable and UCD-SNMP-MIB::prErrFixCmd) and Cisco's file copies (CISCO-CONFIG-COPY-MIB and CISCO-FLASH-MIB::ciscoFlashCopyTable);",
    );
    expect(posture.body).toContain(
      "a walk that covers one steps over it and names it, and a walk inside one is refused",
    );
    expect(posture.body).not.toMatch(/\b(?:Six|six|Eleven|eleven) modules\b/);
    expect(posture.body).toContain("The community never reaches an answer.");
  });
});

describe("autoExecuteTerms", () => {
  // No default: a caller that names no language would be shown SQL's terms on whatever engine it is on, SQL's
  // read-only session included, on an engine that has none.
  test("takes the language it states, with no default", () => {
    // @ts-expect-error: the language is required, so this call does not compile
    expect(() => autoExecuteTerms("data-analysis")).toThrow();
  });

  test("names the run's own bounds and the editor's, for every workflow", () => {
    for (const workflowType of WORKFLOW_TYPES) {
      const budgets = AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets;
      const terms = autoExecuteTerms(workflowType, "sql");

      expect(terms).toContain(
        `bounded to ${budgets.maxResultRows} rows and ${budgets.statementTimeoutMs / 1000} seconds`,
      );
      expect(terms).toContain(
        `at the editor's ${AGENT_HANDOVER_BUDGET.maxResultRows}-row limit and with no time limit`,
      );
      expect(terms).toContain(
        "It is the same database-enforced read-only session either way, so writes and DDL are refused by the engine rather than by reading the statement.",
      );
    }
  });

  /**
   * The widened posture carries no workflow, so it can only state one pair of figures.
   * That is honest exactly while every row states the same pair - `workflowBudget()` writes
   * `statementTimeoutMs` and `maxResultRows` once and varies only the per-run ceilings. If a
   * row ever varies them this fails, and the fix is to give the posture a workflow rather
   * than to edit a digit.
   */
  test("every workflow row agrees on the per-statement bounds the posture states", () => {
    for (const workflowType of WORKFLOW_TYPES) {
      const budgets = AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets;
      expect(budgets.maxResultRows).toBe(STATEMENT_BUDGETS.maxResultRows);
      expect(budgets.statementTimeoutMs).toBe(STATEMENT_BUDGETS.statementTimeoutMs);
      expect(autoExecuteTerms(workflowType, "sql")).toBe(
        agentPosture({
          catalog: CATALOG,
          mode: "agent",
          engine: "postgres",
          engineLabel: getDBConfig("postgres").label,
          handover: true,
        }).body,
      );
    }
  });
});

/**
 * What the strip renders for every engine in every arm is what it rendered on the commit before core derived the tone
 * and the headline: `tests/fixtures/agent/posture/golden-posture.json` was generated there, and its docblock says how
 * to regenerate it for a change that means to move an answer.
 */
describe("every engine in every arm", () => {
  const golden = JSON.parse(
    readFileSync(
      join(import.meta.dir, "..", "..", "..", "fixtures", "agent", "posture", "golden-posture.json"),
      "utf8",
    ),
  ) as {
    readonly engines: Record<string, Record<string, number>>;
    readonly unresolved: Record<string, number>;
    readonly answers: readonly unknown[];
  };

  test("the walk covers every engine the manifest lists, and the golden file no other", () => {
    expect(Object.keys(golden.engines)).toEqual(POSTURE_ENGINES);
  });

  test.each(POSTURE_ENGINES)("%s renders in each arm what the golden file records", (engine) => {
    for (const arm of POSTURE_ARMS) {
      expect(postureOf(engine, arm), `${engine} ${arm}`).toEqual(golden.answers[golden.engines[engine][arm]] as never);
    }
  });

  test("no resolved connection renders in each arm what the golden file records", () => {
    for (const arm of UNRESOLVED_ARMS) {
      expect(unresolvedPostureOf(arm), arm).toEqual(golden.answers[golden.unresolved[arm]] as never);
    }
  });
});

const LANGUAGES = Object.keys(projectBundledPacks((pack) => pack)) as manifest.AgentStatementLanguageId[];
const LANGUAGES_DIR = join(import.meta.dir, "..", "..", "..", "..", "src", "lib", "agent", "languages");

/** Whether some workflow variant of the language hands a statement to the editor: the fact the start route reads. */
const offersHandover = (pack: AgentLanguageClientPack): boolean =>
  Object.values(pack.variants).some((variant) => variant?.canAutoExecute === true);

/**
 * A language pack supplies the words of its arms; the tone and the headline are core's, from the arm and the review
 * record. The compiler holds the shape (`posture-copy-types.test.ts`); these hold what each shipped pack answers and
 * what each client pack module is written as.
 */
describe("what a language pack supplies to the posture", () => {
  test.each(LANGUAGES)(
    "%s supplies the qualifier, the title and the body of each arm, and nothing else",
    (language) => {
      const posture = bundledClientPack(language).posture;
      for (const workflowType of WORKFLOW_TYPES) {
        const bounds = AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets;
        const copies = [posture.reads(bounds), posture.widened?.(bounds), posture.plan?.()];
        for (const copy of copies.filter((each) => each !== undefined)) {
          expect(Object.keys(copy).sort(), `${language} ${workflowType}`).toEqual(["body", "qualifier", "title"]);
        }
      }
    },
  );

  test.each(LANGUAGES)(
    "%s supplies a widened copy exactly where one of its variants hands a statement over",
    (language) => {
      const pack = bundledClientPack(language);
      expect(pack.posture.widened !== undefined).toBe(offersHandover(pack));
    },
  );

  test("no client pack module names the posture module or writes a posture tone or headline", () => {
    const modules = readdirSync(LANGUAGES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "engines")
      .map((entry) => entry.name);
    // Every language has a pack module but one a declaration states as data, which has no module of its own.
    const dataDeclared = new Set<string>(DECLARED_AGENT_LANGUAGES.map(({ id }) => id));
    // The bundled languages stated as data are the legacy part of the languages every shipped engine's declaration or
    // manifest states with an agent part.
    const stated = shippedEngines().flatMap(({ layout, declaration }) =>
      declaration.statementLanguageData?.agent ? [{ layout, name: declaration.statementLanguageData.name }] : [],
    );
    expect(stated.length).toBeGreaterThan(0);
    expect([...dataDeclared].sort()).toEqual(
      stated
        .filter(({ layout }) => layout === "legacy")
        .map(({ name }) => name)
        .sort(),
    );
    expect([...modules].sort()).toEqual(LANGUAGES.filter((language) => !dataDeclared.has(language)).sort());
    for (const language of modules) {
      const source = readFileSync(join(LANGUAGES_DIR, language, "client.ts"), "utf8");
      expect(source, language).not.toMatch(/from "(?:\.\.\/\.\.\/|@\/lib\/agent\/)posture"/);
      expect(source, language).not.toMatch(/\bAgentPosture(Tone)?\b/);
      expect(source, language).not.toMatch(/\btone:\s*"(safe|reads|widened|blocked)"/);
      // A pack's evidence events write a timeline headline each (`AgentEvidenceTimelineEntry`), and nothing else in a
      // client pack module may: one more is a posture headline.
      const headlines = source.match(/\bheadline:/g)?.length ?? 0;
      expect(headlines, language).toBe(Object.keys(languageClientPack(language as never).evidenceEvents).length);
    }
  });
});

/**
 * A language declared as data reaches the strip in its engine's catalog entry: the server composes the reads arm's words
 * from its registry (`agentRailOf`), and the browser reads them from the entry (`railLanguageOf`), with no registry of
 * declared languages of its own.
 */
describe("the agent rail's words of a language declared as data", () => {
  /**
   * The planted package engine granted its own language declared as data, the language it is granted, and the registry
   * the server would compose over its catalog.
   */
  const plantedGrant = () => {
    const planted = agentPackageLanguageCatalog();
    const record = planted.engines.get(AGENT_PACKAGE_LANGUAGE);
    if (record === undefined) throw new Error(`the planted catalog serves no ${AGENT_PACKAGE_LANGUAGE}`);
    const granted = record.grants.statementLanguage as manifest.AgentStatementLanguageId;
    // Premise: the planted engine is granted its own declared language, no module language.
    expect<readonly unknown[]>([granted, Object.hasOwn(MODULE_CLIENT_PACKS, granted)]).toEqual(["acmeread", false]);
    return { record, granted, packs: registryOf(planted.engines) };
  };
  const marked = (label: string) => `${label} ${randomUUID()}`;
  const markedWords = () => ({ qualifier: marked("qualifier"), title: marked("title"), body: marked("body") });

  test("agentRailOf composes a declared language's reads words from the registry it is handed, and null for a module language or none", () => {
    const { record: declared, granted: language, packs } = plantedGrant();
    const rail = agentRailOf(declared, packs);
    expect(rail).toEqual({ reads: packs[language].posture.reads(STATEMENT_BUDGETS) });
    expect([Object.isFrozen(rail), Object.isFrozen(rail?.reads)]).toEqual([true, true]);
    // A language that states no plan posture carries none, so its entry is the one it was before a language could.
    expect(rail !== null && "plan" in rail).toBe(false);
    // One that states one carries it beside its reads words, frozen.
    const plan = markedWords();
    const planned = agentRailOf(declared, {
      ...packs,
      [language]: { ...packs[language], posture: { ...packs[language].posture, plan: () => plan } },
    });
    expect(planned).toEqual({ reads: packs[language].posture.reads(STATEMENT_BUDGETS), plan });
    expect(Object.isFrozen(planned?.plan)).toBe(true);
    for (const record of LEGACY_ENGINES.values()) {
      const granted = record.grants.statementLanguage;
      if (granted !== null && !Object.hasOwn(MODULE_CLIENT_PACKS, granted)) continue;
      expect([record.id, agentRailOf(record, BUNDLED_CLIENT_PACKS)]).toEqual([record.id, null]);
    }
  });

  test("agentRailOf refuses a declared facet that offers widened words or a hand-over the catalog does not carry, and a grant its registry holds no facet for, by name", () => {
    const { record, granted, packs } = plantedGrant();
    const pack = packs[granted];
    const copy = { qualifier: "q", title: "t", body: "b" };
    const changed = (facet: AgentLanguageClientPack) => ({ ...packs, [granted]: facet });
    const cases: [AgentLanguageClientPack, string][] = [
      [{ ...pack, posture: { ...pack.posture, widened: () => copy } }, "a widened arm"],
      [
        {
          ...pack,
          variants: { ...pack.variants, investigation: { ...pack.variants.investigation!, canAutoExecute: true } },
        },
        "a hand-over",
      ],
    ];
    for (const [facet, offered] of cases) {
      expect(() => agentRailOf(record, changed(facet))).toThrow(
        `The statement language ${JSON.stringify(granted)} declared as data offers ${offered}, which the engine catalog's agent rail words do not carry: a host defect, since Studio composes no such declared facet.`,
      );
    }
    // A registry with no facet for the granted language: `agentLanguageOfGrant`'s sentence.
    expect(() => agentRailOf(record, MODULE_CLIENT_PACKS as never)).toThrow(
      `${record.id} is granted the statement language ${JSON.stringify(granted)}, for which agent mode holds no pack`,
    );
  });

  test("the reads arm of an engine granted a declared language draws its entry's words, with the shared plan words and no hand-over", () => {
    const language = marked("acmelang");
    const words = markedWords();
    const catalog = withAgentRail(CATALOG, "mongodb", language, { reads: words });
    const base = { catalog, engine: "mongodb" as const, engineLabel: "MongoDB" };
    for (const handover of [false, true]) {
      expect(agentPosture({ ...base, mode: "agent", handover })).toEqual({
        tone: "reads",
        headline: "Reads only",
        ...words,
      });
    }
    // Plan mode reads the shared words, the ones an engine granted no language reads.
    expect(agentPosture({ ...base, mode: "planning", handover: false })).toEqual(
      agentPosture({
        catalog: CATALOG,
        mode: "planning",
        engine: "spark",
        engineLabel: "Apache Spark",
        handover: false,
      }),
    );
    // The rail's reading of the language, and no hand-over in it for any workflow.
    const entry = catalog.engines.find(({ id }) => id === "mongodb");
    if (entry === undefined) throw new Error("the catalog serves no mongodb");
    const read = railLanguageOf(entry);
    expect(read).toEqual({ module: null, id: language, reads: words });
    for (const workflow of WORKFLOW_TYPES) {
      expect(handoverLanguageOf(read as never, workflow)).toBeNull();
    }
    // A module language hands over exactly where its variant may auto-execute.
    const sql = railLanguageOf(CATALOG.engines.find(({ id }) => id === "postgres") as never);
    expect(sql).toEqual({ module: "sql" });
    for (const workflow of WORKFLOW_TYPES) {
      const variant = languageClientPack("sql").variants[workflow];
      expect([workflow, handoverLanguageOf(sql as never, workflow)]).toEqual([
        workflow,
        variant?.canAutoExecute === true ? "sql" : null,
      ]);
    }
    // An engine granted no language reads none.
    expect(railLanguageOf(CATALOG.engines.find(({ id }) => id === "spark") as never)).toBeNull();
  });

  test("plan mode on an engine granted a declared language shows the plan posture its catalog entry carries", () => {
    const language = marked("acmelang");
    const words = markedWords();
    const plan = markedWords();
    const catalog = withAgentRail(CATALOG, "mongodb", language, { reads: words, plan });
    const base = { catalog, engine: "mongodb" as const, engineLabel: "MongoDB" };
    for (const handover of [false, true]) {
      expect(agentPosture({ ...base, mode: "planning", handover })).toEqual({
        tone: "safe",
        headline: "Executes nothing it drafts",
        ...plan,
      });
      // Agent mode reads its reads words still.
      expect(agentPosture({ ...base, mode: "agent", handover })).toEqual({
        tone: "reads",
        headline: "Reads only",
        ...words,
      });
    }
    const entry = catalog.engines.find(({ id }) => id === "mongodb");
    if (entry === undefined) throw new Error("the catalog serves no mongodb");
    expect(railLanguageOf(entry)).toEqual({ module: null, id: language, reads: words, plan });
  });

  test("an entry granted a language that is no module language and carries no rail words is refused by name", () => {
    const language = marked("acmelang");
    const catalog = withAgentRail(CATALOG, "mongodb", language, null);
    for (const mode of ["agent", "planning"] as const) {
      expect(() => agentPosture({ catalog, mode, engine: "mongodb", engineLabel: "MongoDB", handover: false })).toThrow(
        `mongodb is granted the statement language ${JSON.stringify(language)}, which is no module language, and its engine catalog entry carries no agent rail words: a host defect of the catalog's composition.`,
      );
    }
  });
});

/*
  A provider package's SQL engine whose declared dialect composes what data-analysis requires opens that workflow with
  the hand-over at the start route, and the rail reads its catalog entry's grant as any SQL engine's: the consent is in
  the SQL language's own terms, the very string a bundled SQL engine is shown.
*/
describe("the hand-over on a package SQL engine", () => {
  test("a package SQL engine is offered the hand-over in the SQL language's own terms", async () => {
    const planted = plantedSqlOverlay();
    const client: ClientCatalog = JSON.parse(
      canonicalJsonText(
        clientCatalogOf(
          planted.catalog.engines,
          planted.catalog.unavailable,
          agentRailOfRecords(planted.catalog.engines),
        ),
        "planted SQL overlay catalog",
      ),
    );
    const entry = client.engines.find(({ id }) => id === planted.id);
    if (entry === undefined) throw new Error(`the planted client catalog serves no ${planted.id}`);
    const language = railLanguageOf(entry);
    expect(language).toEqual({ module: "sql" });
    // The start route opens data-analysis on it with the hand-over, from the variant the rail reads.
    await withCatalog(planted.catalog, () => {
      const availability = manifest.workflowAvailability(
        "agent",
        "data-analysis",
        planted.record,
        servedAvailabilityTables(),
      );
      expect(availability).toMatchObject({ open: true, variant: { canAutoExecute: true } });
    });
    expect(handoverLanguageOf(language as never, "data-analysis")).toBe("sql");
    const posture = agentPosture({
      catalog: client,
      mode: "agent",
      engine: planted.id as DatabaseType,
      engineLabel: planted.record.displayName,
      handover: true,
    });
    const bundled = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "postgres",
      engineLabel: getDBConfig("postgres").label,
      handover: true,
    });
    expect(posture).toEqual(bundled);
    expect(posture.body).toBe(autoExecuteTerms("investigation", "sql"));
    for (const workflow of WORKFLOW_TYPES) {
      expect([workflow, handoverLanguageOf(language as never, workflow)]).toEqual([
        workflow,
        handoverLanguageOf({ module: "sql" }, workflow),
      ]);
    }
  });
});

/**
 * The engines the posture names, and whether an engine executes, are read from the catalog it is handed: a catalog
 * whose entries grant otherwise reads otherwise, with no mock and no copy edit.
 */
describe("the engine names follow the catalog", () => {
  test("the executing engines the posture names are the catalog's, in its order", () => {
    expect(agentExecutionEngineNames(CATALOG)).toEqual(EXECUTION_ENGINE_LABELS);
    // A catalog granting agent execution on exactly three engines names those three, in the catalog's order.
    const three = {
      ...CATALOG,
      engines: CATALOG.engines.map((engine) => ({
        ...engine,
        grants: { ...engine.grants, agentExecution: ["postgres", "mssql", "mysql"].includes(engine.id) },
      })),
    };
    // The three entries' display names, in the catalog's order: read from the entries, not written.
    const names = three.engines
      .filter((engine) => ["postgres", "mssql", "mysql"].includes(engine.id))
      .map((engine) => engine.client.displayName);
    expect(names).toHaveLength(3);
    expect(agentExecutionEngineNames(three)).toEqual(names);
    const blocked = agentPosture({
      catalog: three,
      mode: "agent",
      engine: "spark",
      engineLabel: getDBConfig("spark").label,
      handover: false,
    });
    expect(blocked.body).toContain(`boundary it declares: ${namedList(names)}.`);
    expect(
      agentPosture({ catalog: three, mode: "agent", engine: null, engineLabel: "", handover: false }).body,
    ).toContain(`boundary it declares: ${namedList(names)}.`);
    expect(
      agentPosture({ catalog: three, mode: "agent", engine: "mysql", engineLabel: "MySQL", handover: false }).tone,
    ).toBe("reads");
  });

  test("the posture reads its engine's grants and the executing engines from the catalog: a served package engine reads, is blocked or is not reviewed as its entry grants", () => {
    const planted = plantedClientCatalog(["acmestoreone"]).client;
    const base = {
      mode: "agent",
      engine: "acmestoreone" as DatabaseType,
      engineLabel: "Acme Store",
      handover: false,
    } as const;
    const executes = withGrants(planted, "acmestoreone", {
      statementLanguage: "sql",
      agentExecution: true,
      agentReadings: ["sessions"],
    });
    // Granted a statement language and agent execution, it reads in its language's words, the SQL engines' own.
    expect(agentPosture({ ...base, catalog: executes })).toEqual(
      agentPosture({ catalog: CATALOG, mode: "agent", engine: "postgres", engineLabel: "PostgreSQL", handover: false }),
    );
    // It is among the executing engines the catalog names, in the catalog's order: last.
    expect(agentExecutionEngineNames(executes).at(-1)).toBe(
      executes.engines.find((engine) => engine.id === "acmestoreone")?.client.displayName,
    );
    // Granted no statement language, it is blocked, naming exactly the catalog's executing engines.
    const none = agentPosture({ ...base, catalog: planted });
    expect(none.tone).toBe("blocked");
    expect(none.body).toBe(noAdapterSentence("Acme Store", false, agentExecutionEngineNames(planted)));
    expect(agentExecutionEngineNames(planted)).toEqual(EXECUTION_ENGINE_LABELS);
    // A language without agent execution is not reviewed; its readings decide whether the operations workflow is named.
    const unreviewed = withGrants(planted, "acmestoreone", { statementLanguage: "sql", agentExecution: false });
    expect(agentPosture({ ...base, catalog: unreviewed })).toEqual({
      tone: "blocked",
      headline: "Cannot execute on Acme Store",
      qualifier: "plan mode drafts here",
      title: "Studio has not reviewed agent mode's read-only statement path on Acme Store",
      body: manifest.notReviewedSentence("Acme Store", false),
    });
    const read = withGrants(unreviewed, "acmestoreone", { agentReadings: ["sessions"] });
    expect(agentPosture({ ...base, catalog: read }).body).toBe(manifest.notReviewedSentence("Acme Store", true));
    // A value the catalog does not serve is refused by name before every arm, plan mode's included.
    for (const mode of ["agent", "planning"] as const) {
      expect(() => agentPosture({ ...base, mode, catalog: CATALOG })).toThrow(UnknownProviderError);
    }
  });

  test("the start refusal names the executing engines of the catalog it is given", () => {
    const spark = { ...legacyAgentEngine("spark"), displayName: "Apache Spark" };
    const noAdapter = { open: false, cause: "no-adapter" } as const;
    // With nothing installed, today's sentence, byte for byte.
    expect(startRefusalSentence(noAdapter, spark, CATALOG)).toBe(
      `Agent mode executes only where the provider implements a read-only statement path under a boundary it declares: ${EXECUTION_ENGINE_NAMES}. On Apache Spark a run whose workflow sends a statement is refused when it is started, before a run is opened. The operations workflow still runs here, because it sends no statement at all: it takes the operational readings this engine offers agent mode. Plan mode drafts on every engine.`,
    );
    // An admitted package engine whose grants hold agent execution is named, in the catalog's order.
    const planted = withGrants(plantedClientCatalog(["acmestoreone"]).client, "acmestoreone", { agentExecution: true });
    const name = planted.engines.find((engine) => engine.id === "acmestoreone")?.client.displayName as string;
    expect(startRefusalSentence(noAdapter, spark, planted)).toContain(
      `boundary it declares: ${namedList([...EXECUTION_ENGINE_LABELS, name])}.`,
    );
  });

  test("whether an engine executes is Studio's grant of its statement language: an engine granted one reads", () => {
    const planted = withGrants(withGrants(CATALOG, "mongodb", { statementLanguage: "sql" }), "postgres", {
      statementLanguage: null,
    });
    const posture = (engine: DatabaseType | null, engineLabel: string) =>
      agentPosture({ catalog: planted, mode: "agent", engine, engineLabel, handover: false });
    expect(posture("mongodb", "MongoDB").tone).toBe("reads");
    expect(posture("postgres", "PostgreSQL").headline).toBe("Cannot execute on PostgreSQL");
    // No connection is still no engine, whatever the grant holds: it reads as unresolved, not as SQL.
    expect(posture(null, "").headline).toBe("Cannot execute yet");
  });

  test("the list is read per call, so nothing in the copy is frozen at module load", () => {
    expect(
      agentPosture({ catalog: CATALOG, mode: "agent", engine: "spark", engineLabel: "Apache Spark", handover: false })
        .body,
    ).toContain(`boundary it declares: ${EXECUTION_ENGINE_NAMES}.`);
  });
});

describe("a connection whose last run was refused for the connection itself", () => {
  const refusal =
    "The credential this run would execute as, a database user or a token, holds privileges the read-only boundary cannot contain.";

  test("is blocked in agent mode, in the refusal's own words, and says what still runs", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "mongodb",
      engineLabel: getDBConfig("mongodb").label,
      handover: false,
      refusedHere: refusal,
    });
    expect(posture.tone).toBe("blocked");
    expect(posture.headline).toBe("Refused on this connection");
    expect(posture.qualifier).toContain("plan mode drafts here");
    expect(posture.title).toContain("MongoDB");
    expect(posture.body).toStartWith(refusal);
  });

  test("the refused arm on an engine without a reading does not say the operations workflow runs", () => {
    // A served package engine granted a statement language and agent execution, and no reading.
    const catalog = withGrants(plantedClientCatalog(["acmestoreone"]).client, "acmestoreone", {
      statementLanguage: "sql",
      agentExecution: true,
      agentReadings: [],
    });
    const posture = agentPosture({
      catalog,
      mode: "agent",
      engine: "acmestoreone" as DatabaseType,
      engineLabel: "Acme Store",
      handover: false,
      refusedHere: refusal,
    });
    expect(posture.tone).toBe("blocked");
    expect(posture.qualifier).toBe("plan mode drafts here");
    expect(posture.body).toBe(`${refusal} Plan mode drafts on every connection.`);
    expect(`${posture.qualifier} ${posture.body}`).not.toContain("operations workflow");
  });

  test("the refused arm on an engine with a reading still names the operations workflow", () => {
    const posture = agentPosture({
      catalog: CATALOG,
      mode: "agent",
      engine: "mongodb",
      engineLabel: getDBConfig("mongodb").label,
      handover: false,
      refusedHere: refusal,
    });
    expect(posture.qualifier).toBe("plan mode drafts here, and the operations workflow still runs");
    expect(posture.body).toBe(
      `${refusal} Plan mode drafts on every connection, and the operations workflow still runs here, because it sends no statement.`,
    );
  });

  test("leaves plan mode, an unsupported engine and a connection with no refusal as they were", () => {
    const base = { engine: "mongodb" as const, engineLabel: "MongoDB", handover: false };
    expect(agentPosture({ catalog: CATALOG, ...base, mode: "planning", refusedHere: refusal }).tone).toBe("safe");
    expect(agentPosture({ catalog: CATALOG, ...base, mode: "agent", refusedHere: null }).headline).toBe("Reads only");
    expect(
      agentPosture({
        catalog: CATALOG,
        mode: "agent",
        engine: "spark",
        engineLabel: "Apache Spark",
        handover: false,
        refusedHere: refusal,
      }).headline,
    ).toContain("Apache Spark");
  });
});

/**
 * The tone and the headline are core's, from the arm and the review record, whatever a pack holds. Kept last beside
 * the block above for the same reason: each test substitutes a module with `mock.module` and restores it at the end.
 */
describe("core decides the tone and the headline from the arm and the review record", () => {
  const copy = (name: string) => ({ qualifier: `${name} qualifier`, title: `${name} title`, body: `${name} body` });

  /** The real client packs, with `language`'s posture and variants replaced as given. */
  async function withPack(
    language: manifest.AgentModuleLanguageId,
    change: (pack: AgentLanguageClientPack) => AgentLanguageClientPack,
    check: (posture: typeof agentPosture) => void,
  ): Promise<void> {
    const real = { ...clientPacks };
    try {
      mock.module("@/lib/agent/languages/client", () => ({
        ...real,
        languageClientPack: (id: manifest.AgentModuleLanguageId) =>
          id === language ? change(real.languageClientPack(id)) : real.languageClientPack(id),
      }));
      const { agentPosture: withChange } = await import("@/lib/agent/posture");
      check(withChange);
    } finally {
      mock.module("@/lib/agent/languages/client", () => real);
    }
  }

  test("a pack's copy carries no tone and no headline to the strip, even one cast past the compiler", async () => {
    const claim = { tone: "safe", headline: "Executes nothing it drafts", extra: "not a posture member" };
    await withPack(
      "sql",
      (pack) => ({
        ...pack,
        posture: {
          ...pack.posture,
          reads: () => ({ ...copy("reads"), ...claim }) as never,
          widened: () => ({ ...copy("widened"), ...claim, tone: "reads", headline: "Reads only" }) as never,
          plan: () => ({ ...copy("plan"), ...claim, tone: "blocked", headline: "Cannot execute" }) as never,
        },
      }),
      (posture) => {
        const base = { catalog: CATALOG, engine: "postgres" as const, engineLabel: "PostgreSQL" };
        expect(posture({ ...base, mode: "agent", handover: false })).toEqual({
          tone: "reads",
          headline: "Reads only",
          ...copy("reads"),
        });
        expect(posture({ ...base, mode: "agent", handover: true })).toEqual({
          tone: "widened",
          headline: "Reads only, and one statement in your editor",
          ...copy("widened"),
        });
        expect(posture({ ...base, mode: "planning", handover: false })).toEqual({
          tone: "safe",
          headline: "Executes nothing it drafts",
          ...copy("plan"),
        });
      },
    );
  });

  test("the widened arm follows the language's variants, not the copy its pack holds", async () => {
    // MongoDB offers no hand-over, so a tick reads as the reads arm even with a widened copy in the pack.
    await withPack(
      "mongo",
      (pack) => ({ ...pack, posture: { ...pack.posture, widened: () => copy("widened") } }),
      (posture) => {
        const ticked = posture({
          catalog: CATALOG,
          mode: "agent",
          engine: "mongodb",
          engineLabel: "MongoDB",
          handover: true,
        });
        expect(ticked.tone).toBe("reads");
        expect(ticked.headline).toBe("Reads only");
        expect(ticked.title).not.toBe("widened title");
      },
    );
    // The same language with a variant that hands a statement over widens, in its own copy.
    await withPack(
      "mongo",
      (pack) => ({
        ...pack,
        variants: { ...pack.variants, investigation: { ...pack.variants.investigation!, canAutoExecute: true } },
        posture: { ...pack.posture, widened: () => copy("widened") },
      }),
      (posture) => {
        expect(
          posture({ catalog: CATALOG, mode: "agent", engine: "mongodb", engineLabel: "MongoDB", handover: true }),
        ).toEqual({
          tone: "widened",
          headline: "Reads only, and one statement in your editor",
          ...copy("widened"),
        });
      },
    );
  });

  test("a language that hands a statement over and supplies no widened copy is a named error, never its reads copy", async () => {
    await withPack(
      "sql",
      (pack) => ({ ...pack, posture: { reads: pack.posture.reads, handoverTerms: pack.posture.handoverTerms } }),
      (posture) => {
        expect(() =>
          posture({ catalog: CATALOG, mode: "agent", engine: "postgres", engineLabel: "PostgreSQL", handover: true }),
        ).toThrow('The "sql" language pack offers the editor hand-over and supplies no widened posture copy.');
      },
    );
  });

  test("the not-reviewed arm on an engine that offers no reading names only plan mode as the way forward", () => {
    // A served package engine granted a statement language without agent execution, and no reading.
    const unreviewed = withGrants(plantedClientCatalog(["acmestoreone"]).client, "acmestoreone", {
      statementLanguage: "sql",
      agentExecution: false,
      agentReadings: [],
    });
    expect(
      agentPosture({
        catalog: unreviewed,
        mode: "agent",
        engine: "acmestoreone" as DatabaseType,
        engineLabel: "Acme Store",
        handover: false,
      }),
    ).toEqual({
      tone: "blocked",
      headline: "Cannot execute on Acme Store",
      qualifier: "plan mode drafts here",
      title: "Studio has not reviewed agent mode's read-only statement path on Acme Store",
      body: manifest.notReviewedSentence("Acme Store", false),
    });
  });

  test("the unsupported arm on an engine that offers no reading names only plan mode as the way forward", () => {
    const unread = withGrants(CATALOG, "spark", { agentReadings: [] });
    expect(
      agentPosture({ catalog: unread, mode: "agent", engine: "spark", engineLabel: "Apache Spark", handover: false }),
    ).toEqual({
      tone: "blocked",
      headline: "Cannot execute on Apache Spark",
      qualifier: "plan mode drafts here",
      title: "Agent mode has no read-only statement path on Apache Spark",
      body: noAdapterSentence("Apache Spark", false, EXECUTION_ENGINE_LABELS),
    });
  });

  test("an engine with a statement language whose grants hold no agent execution is blocked, in the start route's words", () => {
    const catalog = withGrants(CATALOG, "mongodb", { agentExecution: false });
    const unreviewed = (input: Omit<Parameters<typeof agentPosture>[0], "catalog">) =>
      agentPosture({ ...input, catalog });
    for (const handover of [false, true]) {
      const posture = unreviewed({ mode: "agent", engine: "mongodb", engineLabel: "MongoDB", handover });
      expect(posture).toEqual({
        tone: "blocked",
        headline: "Cannot execute on MongoDB",
        qualifier: "plan mode drafts here, and the operations workflow still runs",
        title: "Studio has not reviewed agent mode's read-only statement path on MongoDB",
        body: manifest.notReviewedSentence("MongoDB", true),
      });
      // The engine's refusal comes before the connection's, as the start route reads them.
      expect(
        unreviewed({ mode: "agent", engine: "mongodb", engineLabel: "MongoDB", handover, refusedHere: "Refused." }),
      ).toEqual(posture);
    }
    expect(unreviewed({ mode: "planning", engine: "mongodb", engineLabel: "MongoDB", handover: false }).tone).toBe(
      "safe",
    );
    expect(unreviewed({ mode: "agent", engine: "postgres", engineLabel: "PostgreSQL", handover: false }).tone).toBe(
      "reads",
    );
  });
});

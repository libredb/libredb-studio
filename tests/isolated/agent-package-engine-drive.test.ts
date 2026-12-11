/**
 * An agent run on an engine an admitted provider package serves, driven from its ledger by the composition root
 * (`driveAgentRunOutcome` in src/lib/agent/runtime.ts): the drive resolves the run's connection through the served
 * resolve under the run's persisted actor, grounds a plan-mode run on the package's read-only metadata session, reading
 * what the package answers under the read-only policy that sends no statement, refuses by name before its first model
 * turn an agent-mode run whose workflow sends statements where availability closes it or where its record now grants
 * another language than the run was recorded in, and a run recorded with a database on a connection that serves no
 * catalog session, reads a run recorded with a database on a server-level connection on a session opened in that
 * database, grounds and sends the statements of an agent-mode run in the package's own declared language through the
 * package's read-only statement session, a failure of its statement repairable as a legacy engine's, and reads the
 * operations workflow's granted readings on the package's read-only metadata session, a reading's failure answered by
 * the engine's record and logged once; each read-only session opens as the seed's agent credential where the
 * connection states one the engine's grant takes; and grounds a plan-mode run on a package SQL engine that states a
 * catalog capture on its composed catalog read, through its read-only statement session and its capture builder.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), each function calling the hook a case sets; the ledger is a local world in
 * a scratch directory, the model a scripted transport (tests/isolated/fixtures/agent-scripted-model.ts), and the run's
 * connection the one a case sets. Each replaced module spreads the real module captured before its replacement, and
 * each recorder calls the captured function. Paths are built with `path.join`, no file mode, link or line ending is
 * read, and no case awaits a timer.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type CallContext,
  DEFAULT_CONNECT_BUDGET_MS,
  type ExecuteRequest,
  type OpenContext,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_PROFILE_DENY_CODES, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { createLocalWorld } from "@workflow/world-local";
import {
  languageNoLongerGrantedSentence,
  noStatementSessionSentence,
  notReviewedSentence,
  workflowAvailability,
} from "@/lib/agent/agent-manifest";
import { type AgentCatalogSelector, type CatalogRows, emptyTable, type TableIndex } from "@libredb/provider-sdk/agent";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { AGENT_RUN_READ_ALLOWANCE, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { noAdapterSentence } from "@/lib/agent/posture";
import { type ExecutionArtifact, ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import type { QueryResult } from "@/lib/types";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import type { AgentModel } from "@/lib/agent/model-adapter";
import type { AgentRunEvent, AgentRunMode, AgentRunWorkflowType, AgentToolProtocol } from "@/lib/agent/types";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import { describeRunFailure, foldLedgerEntries } from "@/components/agent/timeline";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { ConnectionError, ExecutionProfileError, StudioProfileRefusal } from "@/lib/db/errors";
import { languageDataSha256 } from "@/lib/db/language-digest";
import { READ_ALLOWANCE_PREFIX } from "@/lib/db/read-allowance";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { type EngineConnection, servedEngineRecord, servedEngines } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { SeedConnectionError } from "@/lib/seed/resolve-connection";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { offByOneByte } from "../helpers/agent-package-catalog";
import { acmereadData } from "../helpers/declared-agent-language";
import {
  type EditableEngine,
  plantedAgentCredential,
  withLoosestClaims,
  withStatementLanguageData,
} from "../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../helpers/package-session-fixture";
import { VECTOR_RESULT_COLUMNS, VECTOR_RESULT_VECTOR_COLUMNS, vectorResultRow } from "../helpers/package-vector-result";
import { plantedSqlAgent } from "../helpers/planted-sql-agent";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { servedResolveOver } from "../helpers/served-resolve";
import {
  answersProse,
  callsTool,
  modelOver,
  promptText,
  reportCitingWhatWasOffered,
  reportOnAll,
  type ScriptedTurn,
  scriptedModel,
  type Turn,
} from "./fixtures/agent-scripted-model";

/** The display names of the served engines whose records grant agent execution, in the catalog's order. */
function servedExecutingNames(): string[] {
  return [...servedEngines().values()]
    .filter((record) => record.grants.agentExecution)
    .map((record) => record.displayName);
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-package-engine-drive-"));
const world = createLocalWorld({ dataDir, recoverActiveRuns: false });

/** The connection the run's drive resolves to, set by a case; null outside a drive. */
let connection: EngineConnection | null = null;
/** The model the drive builds, set by a case; null outside a drive. */
let model: Promise<AgentModel> | null = null;

const realRunStore = { ...(await import("@/lib/agent/run-store")) };
const realModelAdapter = { ...(await import("@/lib/agent/model-adapter")) };
const realResolve = { ...(await import("@/lib/seed/resolve-connection")) };
const realGuard = { ...(await import("@/lib/db/operations/statement-guard")) };
const realBuild = { ...(await import("@/lib/query-events/build")) };
const realSink = { ...(await import("@/lib/query-events/sink")) };
const realFactory = { ...(await import("@/lib/db/factory")) };
const realInspect = realGuard.inspectAgentStatement;
const realBuildQueryEvent = realBuild.buildQueryEvent;
const realRecordQueryEvent = realSink.recordQueryEvent;

/** Each call of the run's connection resolve, with the arguments it was given. */
const resolved = mock(async () => {
  if (connection === null) throw new Error("no drive is in flight");
  return connection;
});
const createAgentModel = mock(async () => {
  if (model === null) throw new Error("no drive is in flight");
  return model;
});
const inspected = mock((...args: Parameters<typeof realInspect>) => realInspect(...args));
const built = mock((...args: Parameters<typeof realBuildQueryEvent>) => realBuildQueryEvent(...args));
const recorded = mock((...args: Parameters<typeof realRecordQueryEvent>) => realRecordQueryEvent(...args));

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/agent/model-adapter", () => ({ ...realModelAdapter, createAgentModel }));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realResolve,
  resolveServedConnection: servedResolveOver(resolved),
}));
mock.module("@/lib/db/operations/statement-guard", () => ({ ...realGuard, inspectAgentStatement: inspected }));
mock.module("@/lib/query-events/build", () => ({ ...realBuild, buildQueryEvent: built }));
mock.module("@/lib/query-events/sink", () => ({ ...realSink, recordQueryEvent: recorded }));

const { driveAgentRunOutcome, getAgentRunService } = await import("@/lib/agent/runtime");

/** One container level and one relation kind, in words no engine of Studio's uses. */
const TREE_MODEL: ObjectModel = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "collection",
      role: "relation",
      label: "Collection",
      labelPlural: "Collections",
      hasColumns: true,
      enumeratedBy: null,
      machineNames: null,
    },
  ],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
};

/**
 * A package whose row grants the health reading; the same with its words granted; one with no register row; one whose
 * row grants `sql` and agent execution and reviews no grammar (its manifest states SQL text, its row no digest); and one
 * declaring the crafted language `acmeread` (tests/helpers/declared-agent-language.ts), its row granting it under the
 * digest of its data and agent execution, its package honouring `readOnly` and its row reading no read roots, so the
 * factory opens its read-only statement session; one declaring the same language whose row grants none, so Studio
 * has not reviewed its statement path; and one declaring the same language under another name, granted as the first
 * one's is, whose row also grants one session per connection and whose execute serves only the read-only statement
 * session; and one whose row grants the health reading and one session per connection; and two declaring a language
 * of their own that states the words its statements are written in, one granted it under the digest of its data and
 * agent execution, as the first one's, and one whose row states that digest one byte off; and one declaring the same
 * language under a third name, granted as the first one's is, whose object model states an agent walk scope of none;
 * and one declaring the same language under a fifth name that states the sentences an ungrounded plan is told, granted
 * as the first one's is, whose object model states an agent walk scope of none too;
 * and two whose rows grant the seed's agent credential: one granted the health reading as the first one's is, with a
 * user and a password together, and one declaring the same language under a fourth name, granted as the first one's
 * is, with an agent token alone; and one declaring the same language under a sixth name, granted as the first one's
 * is, whose row also grants the package's own words and the seed's agent credential as a user and a password.
 */
const READS = "acmedrivereads";
const WORDS = "acmedrivewords";
const BARE = "acmedrivebare";
const EXEC = "acmedriveexec";
const LANG = "acmedrivelang";
const UNREVIEWED = "acmedriveunreviewed";
const ONE = "acmedriveone";
const ONE_READS = "acmedriveonereads";
const LANGUAGE_DATA = acmereadData();
const ONE_DATA = acmereadData("acmedriveoneread", "run_acmedriveone_read");
const WRITTEN = "acmedrivewritten";
const STALE = "acmedrivestale";
/** The words the two languages below state their statements are written in, generated per run. */
const WRITTEN_IN = `the Acme request ${randomUUID()}`;
/** The crafted language under `name`, with `tool`, stating `WRITTEN_IN` as the words its statements are written in. */
function writtenData(name: string, tool: string): typeof LANGUAGE_DATA {
  const data = acmereadData(name, tool);
  const agent = data.agent as NonNullable<typeof data.agent>;
  return { ...data, agent: { ...agent, text: { ...agent.text, writtenIn: WRITTEN_IN } } };
}
const WRITTEN_DATA = writtenData("acmewrittenread", "run_acmewritten_read");
const STALE_DATA = writtenData("acmestaleread", "run_acmestale_read");
const WITHHELD = "acmedrivewithheld";
const WITHHELD_DATA = acmereadData("acmewithheldread", "run_acmewithheld_read");
/** The tree model stating an agent walk scope of none, and the crafted language under its own name. */
const withWithheldModelAndLanguage = (engine: EditableEngine) => {
  withModelAndLanguageOf(WITHHELD_DATA)(engine);
  ((engine as Record<string, unknown>).objects as Record<string, unknown>).agentWalkScope = {
    mode: "none",
  };
};
const PLANNED = "acmedriveplanned";
/** The sentences the language below states an ungrounded plan is told, each carrying a marker generated per run. */
const PLANNED_SENTENCES = Object.freeze([
  `Draft from the names the question gives ${randomUUID()}.`,
  `Name each one as the question writes it ${randomUUID()}.`,
  `Say which names you could not place ${randomUUID()}.`,
]);
/** The crafted language under its own name, stating `PLANNED_SENTENCES` as what an ungrounded plan is told. */
const PLANNED_DATA = (() => {
  const data = acmereadData("acmeplannedread", "run_acmeplanned_read");
  const agent = data.agent as NonNullable<typeof data.agent>;
  const grounding = { ...agent.text.grounding, ungroundedPlanning: PLANNED_SENTENCES };
  return { ...data, agent: { ...agent, text: { ...agent.text, grounding } } };
})();
/** The tree model stating an agent walk scope of none, and the planned language. */
const withPlannedModelAndLanguage = (engine: EditableEngine) => {
  withModelAndLanguageOf(PLANNED_DATA)(engine);
  ((engine as Record<string, unknown>).objects as Record<string, unknown>).agentWalkScope = {
    mode: "none",
  };
};
const READS_PAIR = "acmedrivereadspair";
/**
 * A package SQL engine stating the planted SQL dialect (tests/helpers/planted-sql-agent.ts), with no statistics probe,
 * its execute honouring `readOnly`, and its row granting the SQL language under the digest of its declared grammar,
 * agent execution and no read roots, so its read-only statement session opens.
 */
const SQL_ARM = "acmedrivesqlarm";
const SQL_ARM_LIMIT_NOTE = "This engine keeps no per-column estimate.";
const SQL_ARM_PACKAGE: SessionPackage = {
  name: "acme-drive-sqlarm",
  engine: SQL_ARM,
  offered: ["objects.tree"],
  honours: ["readOnly"],
  edit: (engine) => {
    withModel(engine);
    engine.agent = plantedSqlAgent(null, SQL_ARM_LIMIT_NOTE);
  },
};
/**
 * A package SQL engine stating the planted SQL dialect with a catalog capture of its columns, the word `base` naming
 * its object model's collection, its execute honouring `readOnly` and its row granted as the SQL arm's is.
 */
const SQL_CAPTURE = "acmedrivesqlcapture";
const SQL_CAPTURE_PACKAGE: SessionPackage = {
  name: "acme-drive-sqlcapture",
  engine: SQL_CAPTURE,
  offered: ["objects.tree"],
  honours: ["readOnly"],
  edit: (engine) => {
    withModel(engine);
    engine.agent = plantedSqlAgent(null, SQL_ARM_LIMIT_NOTE, {
      kinds: ["columns"],
      kindWords: [{ word: "base", kind: "collection" }],
    });
  },
};
/**
 * A package SQL engine stating the planted SQL dialect, as the SQL arm's, and planning rules as data: two rules, each
 * carrying a marker generated per run, and no relations block; its row granted as the SQL arm's is.
 */
const SQL_PLANNING = "acmedrivesqlplanning";
const SQL_PLANNING_RULES = Object.freeze([
  `Name each table as space.table ${randomUUID()}.`,
  `Read one table per statement ${randomUUID()}.`,
]);
const SQL_PLANNING_PACKAGE: SessionPackage = {
  name: "acme-drive-sqlplanning",
  engine: SQL_PLANNING,
  offered: ["objects.tree"],
  honours: ["readOnly"],
  edit: (engine) => {
    withModel(engine);
    engine.agent = plantedSqlAgent(null, SQL_ARM_LIMIT_NOTE);
    Object.assign((engine.agent as { overlay: Record<string, unknown> }).overlay, {
      planning: { relations: false, rules: [...SQL_PLANNING_RULES] },
    });
  },
};
const LANG_TOKEN = "acmedrivelangtoken";
const LANG_TOKEN_DATA = acmereadData("acmedrivetokenread", "run_acmedrivetoken_read");
const LANG_WORDS = "acmedrivelangwords";
const LANG_WORDS_DATA = acmereadData("acmedrivewordsread", "run_acmedrivewords_read");
const PAIR_FORM = plantedAgentCredential("pair");
const TOKEN_FORM = plantedAgentCredential("token");
const withModel = (engine: EditableEngine) => {
  (engine as Record<string, unknown>).objects = structuredClone(TREE_MODEL);
};
/** The tree model and the crafted language `data`, requested as the engine's agent statement language. */
const withModelAndLanguageOf = (data: typeof LANGUAGE_DATA) => (engine: EditableEngine) => {
  withModel(engine);
  engine.agent = { statementLanguage: data.name };
  withStatementLanguageData(engine, data);
};
/** The tree model and the crafted language, requested as the engine's agent statement language. */
const withModelAndLanguage = withModelAndLanguageOf(LANGUAGE_DATA);
/** The tree model, the active sessions panel, and a request of the health and sessions readings. */
const withModelAndReadings = (engine: EditableEngine) => {
  withModel(engine);
  engine.facets = {
    ...engine.facets,
    monitoring: { ...(engine.facets.monitoring as Record<string, unknown>), activeSessions: "offered" },
    agentReadings: ["health", "sessions"],
  };
};
/** Opens the engine for a caller whose file access is denied, the run's actor being no administrator. */
const OPEN = { deniedFileAccessRefusal: null } as const;
/**
 * A package whose engine reaches a whole server when its connection names no database (`connection.serverLevel`, its
 * databases selected by the field `database`), its row granting it, so a run recorded with a database reads a
 * connection naming that database.
 */
const SERVER_LEVEL = "acmedriveserver";
const HEALTH = { ...OPEN, agentReadings: Object.freeze(["health"] as const) };
const providers = scratchDirectory("studio-agent-package-drive-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      {
        name: "acme-drive-reads",
        engine: READS,
        offered: ["objects.tree", "monitoring.panel"],
        edit: withModelAndReadings,
      },
      {
        name: "acme-drive-words",
        engine: WORDS,
        offered: ["objects.tree", "monitoring.panel"],
        edit: withModelAndReadings,
      },
      { name: "acme-drive-bare", engine: BARE, offered: ["objects.tree"], edit: withModel },
      { name: "acme-drive-exec", engine: EXEC, offered: ["objects.tree", "monitoring.panel"], edit: withLoosestClaims },
      {
        name: "acme-drive-lang",
        engine: LANG,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: withModelAndLanguage,
      },
      {
        name: "acme-drive-one",
        engine: ONE,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        sessions: ["readOnly"],
        edit: withModelAndLanguageOf(ONE_DATA),
      },
      {
        name: "acme-drive-onereads",
        engine: ONE_READS,
        offered: ["objects.tree", "monitoring.panel"],
        edit: withModelAndReadings,
      },
      {
        name: "acme-drive-unreviewed",
        engine: UNREVIEWED,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: withModelAndLanguage,
      },
      {
        name: "acme-drive-written",
        engine: WRITTEN,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: withModelAndLanguageOf(WRITTEN_DATA),
      },
      {
        name: "acme-drive-stale",
        engine: STALE,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: withModelAndLanguageOf(STALE_DATA),
      },
      {
        name: "acme-drive-withheld",
        engine: WITHHELD,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: withWithheldModelAndLanguage,
      },
      {
        name: "acme-drive-planned",
        engine: PLANNED,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: withPlannedModelAndLanguage,
      },
      {
        name: "acme-drive-reads-pair",
        engine: READS_PAIR,
        offered: ["objects.tree", "monitoring.panel"],
        edit: (engine) => {
          withModelAndReadings(engine);
          PAIR_FORM.edit(engine);
        },
      },
      SQL_ARM_PACKAGE,
      SQL_CAPTURE_PACKAGE,
      SQL_PLANNING_PACKAGE,
      {
        name: "acme-drive-server",
        engine: SERVER_LEVEL,
        offered: ["objects.tree"],
        edit: (engine) => {
          withModel(engine);
          engine.connection.serverLevel = { field: "database", label: "Database", labelPlural: "Databases" };
        },
      },
      {
        name: "acme-drive-lang-token",
        engine: LANG_TOKEN,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: (engine) => {
          withModelAndLanguageOf(LANG_TOKEN_DATA)(engine);
          TOKEN_FORM.edit(engine);
        },
      },
      {
        name: "acme-drive-lang-words",
        engine: LANG_WORDS,
        offered: ["objects.tree"],
        honours: ["readOnly"],
        edit: (engine) => {
          withModelAndLanguageOf(LANG_WORDS_DATA)(engine);
          PAIR_FORM.edit(engine);
        },
      },
    ],
    {
      [READS]: HEALTH,
      [WORDS]: { ...HEALTH, ownWords: "scrubbed" },
      [EXEC]: { ...OPEN, statementLanguage: "sql", agentExecution: true },
      [LANG]: {
        ...OPEN,
        statementLanguage: LANGUAGE_DATA.name,
        languageSha256: languageDataSha256(LANGUAGE_DATA),
        agentExecution: true,
        readRootsRequired: false,
      },
      [UNREVIEWED]: { ...OPEN, readRootsRequired: false },
      [ONE]: {
        ...OPEN,
        statementLanguage: ONE_DATA.name,
        languageSha256: languageDataSha256(ONE_DATA),
        agentExecution: true,
        readRootsRequired: false,
        servesOneSession: "The engine answers one session per connection.",
      },
      [ONE_READS]: { ...HEALTH, servesOneSession: "The engine answers one session per connection." },
      [WRITTEN]: {
        ...OPEN,
        statementLanguage: WRITTEN_DATA.name,
        languageSha256: languageDataSha256(WRITTEN_DATA),
        agentExecution: true,
        readRootsRequired: false,
      },
      [STALE]: {
        ...OPEN,
        statementLanguage: STALE_DATA.name,
        languageSha256: offByOneByte(languageDataSha256(STALE_DATA)),
        agentExecution: true,
        readRootsRequired: false,
      },
      [WITHHELD]: {
        ...OPEN,
        statementLanguage: WITHHELD_DATA.name,
        languageSha256: languageDataSha256(WITHHELD_DATA),
        agentExecution: true,
        readRootsRequired: false,
      },
      [PLANNED]: {
        ...OPEN,
        statementLanguage: PLANNED_DATA.name,
        languageSha256: languageDataSha256(PLANNED_DATA),
        agentExecution: true,
        readRootsRequired: false,
      },
      [READS_PAIR]: { ...HEALTH, ...PAIR_FORM.row },
      [SERVER_LEVEL]: { ...OPEN, serverLevelWithoutDatabase: true },
      [SQL_ARM]: {
        ...OPEN,
        statementLanguage: "sql",
        grammarSha256: declaredGrammarSha256(SQL_ARM_PACKAGE),
        agentExecution: true,
        readRootsRequired: false,
      },
      [SQL_CAPTURE]: {
        ...OPEN,
        statementLanguage: "sql",
        grammarSha256: declaredGrammarSha256(SQL_CAPTURE_PACKAGE),
        agentExecution: true,
        readRootsRequired: false,
      },
      [SQL_PLANNING]: {
        ...OPEN,
        statementLanguage: "sql",
        grammarSha256: declaredGrammarSha256(SQL_PLANNING_PACKAGE),
        agentExecution: true,
        readRootsRequired: false,
      },
      [LANG_TOKEN]: {
        ...OPEN,
        statementLanguage: LANG_TOKEN_DATA.name,
        languageSha256: languageDataSha256(LANG_TOKEN_DATA),
        agentExecution: true,
        readRootsRequired: false,
        ...TOKEN_FORM.row,
      },
      [LANG_WORDS]: {
        ...OPEN,
        statementLanguage: LANG_WORDS_DATA.name,
        languageSha256: languageDataSha256(LANG_WORDS_DATA),
        agentExecution: true,
        readRootsRequired: false,
        ownWords: "scrubbed",
        ...PAIR_FORM.row,
      },
    },
  );
});

beforeEach(() => {
  configureAgentModel();
});

afterEach(async () => {
  forgetHeldSnapshots();
  await realFactory.clearProviderCache();
  restoreAgentModel();
  connection = null;
  model = null;
  policies.length = 0;
  handed.length = 0;
  for (const recorder of [resolved, createAgentModel, inspected, built, recorded]) recorder.mockClear();
});

afterAll(async () => {
  await realFactory.clearProviderCache();
  forgetHostCore();
  removeScratch(providers);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** Whether the default `open` of `hooksFor` answered `handle` under `policy.readOnly`. */
function openedReadOnly(handle: unknown): boolean {
  return (handle as { readOnly?: boolean }).readOnly === true;
}

/**
 * The answer a tree hook gives each action: two collections in one folder, or only `orders` on a handle opened under
 * `policy.readOnly`, as a package that answers agent and MCP reads less than the editor's.
 */
function treeAnswer(request: TreeRequest, readOnly: boolean): unknown {
  const names = readOnly ? ["orders"] : ["orders", "users"];
  switch (request.action) {
    case "containers":
      return { containers: [{ path: ["main"], name: "main", level: 0, isSessionDefault: true }] };
    case "count":
      return { counts: { collection: { count: names.length } } };
    case "list":
      return {
        objects: names.map((name) => ({ path: [...request.container, name], name, kind: "collection" })),
      };
    case "describe":
      return { detail: { path: request.path, columns: [], indexes: [], foreignKeys: [] } };
    case "describeMany":
      return {
        details: names.map((name) => ({
          path: [...request.container, name],
          columns: [{ name: "id", type: "int", nullable: false, isPrimary: true }],
          indexes: [],
          foreignKeys: [],
        })),
      };
  }
}

/** The policy of each open of a package in the current case, in order; emptied after each case. */
const policies: OpenContext["policy"][] = [];
/** The connection each open of a package in the current case was handed, in order; emptied after each case. */
const handed: OpenContext["connection"][] = [];
/** The health reading's row as the model is told it, on a read-only handle and on the editor's. */
const HEALTH_READ_ONLY = '{"activeConnections":3,';
const HEALTH_EDITOR = '{"activeConnections":7,';

/** The names of the package's functions a case's hooks were called by, in order. */
type Seen = string[];

/**
 * Hooks for `engine`'s package: `open`'s answer or a fresh handle per open, handed the open's context, the tree, which
 * withholds one of its two collections from a handle opened under `policy.readOnly`, `health`, which answers three
 * active connections on such a handle and seven otherwise, and `execute`'s answer, handed the request and the call's
 * context, where a case sets one. A case's own `open` answers a handle the tree and health read as the editor's.
 */
function hooksFor(
  engine: string,
  options: {
    open?: (ctx: OpenContext) => Promise<unknown>;
    health?: () => Promise<unknown>;
    execute?: (request: ExecuteRequest, ctx: CallContext, handle: unknown) => Promise<unknown>;
    /** What `tree` answers in place of `treeAnswer`, handed the request, the call's context and the handle. */
    tree?: (request: TreeRequest, ctx: CallContext, handle: unknown) => Promise<unknown>;
    /** The functions of the package's function table, by name, each recorded in `seen` as it is called. */
    functions?: Readonly<Record<string, (...args: unknown[]) => unknown>>;
  } = {},
): Seen {
  const seen: Seen = [];
  const functions = Object.fromEntries(
    Object.entries(options.functions ?? {}).map(([name, fn]) => [
      name,
      (...args: unknown[]) => {
        seen.push(name);
        return fn(...args);
      },
    ]),
  );
  setHooks(engine, {
    ...functions,
    open: (ctx: unknown) => {
      seen.push("open");
      const opened = (ctx as OpenContext).policy.readOnly;
      policies.push((ctx as OpenContext).policy);
      handed.push((ctx as OpenContext).connection);
      return (options.open ?? (() => Promise.resolve({ handle: { session: randomUUID(), readOnly: opened } })))(
        ctx as OpenContext,
      );
    },
    execute: (handle: unknown, request: unknown, ctx: unknown) => {
      seen.push("execute");
      if (options.execute === undefined) throw new Error("this case's package answers no execute");
      return options.execute(request as ExecuteRequest, ctx as CallContext, handle);
    },
    close: () => Promise.resolve(),
    tree: (handle: unknown, request: unknown, ctx: unknown) => {
      seen.push("tree");
      if (options.tree !== undefined) return options.tree(request as TreeRequest, ctx as CallContext, handle);
      return Promise.resolve(treeAnswer(request as TreeRequest, openedReadOnly(handle)));
    },
    health: (handle: unknown) => {
      seen.push("health");
      return (
        options.health ??
        (() =>
          Promise.resolve({
            activeConnections: openedReadOnly(handle) ? 3 : 7,
            databaseSize: "1 MB",
            cacheHitRatio: "99%",
            slowQueries: [],
            activeSessions: [],
          }))
      )();
    },
    panel: () => {
      seen.push("panel");
      return Promise.resolve({ tables: [] });
    },
  });
  return seen;
}

/** A connection of `engine` with its own id and a generated secret, and the agent credential `agent` names. */
function connectionOf(engine: string, agent: { agentUser?: string; agentPassword?: string } = {}): EngineConnection {
  return {
    id: `seed:${randomUUID()}`,
    name: "Acme",
    type: engine,
    host: "drive.local",
    password: randomUUID(),
    createdAt: new Date(0),
    ...agent,
  };
}

/** What one drive answered: its outcome, the run's ledger events and the prompts the model was sent. */
interface Driven {
  readonly outcome: Awaited<ReturnType<typeof driveAgentRunOutcome>> | undefined;
  readonly thrown: unknown;
  readonly events: readonly AgentRunEvent[];
  readonly turns: readonly Turn[];
}

/**
 * A run planted in the ledger as the start route would record it on `on`, with the engine's id, and `catalog`,
 * `statementLanguage` and `toolProtocol` where one is named, and the hand-over consented where `autoExecute` is true,
 * then driven from its ledger by the composition root with `turns` as its model.
 */
async function drive(
  on: EngineConnection,
  mode: AgentRunMode,
  workflowType: AgentRunWorkflowType,
  turns: readonly ScriptedTurn[],
  catalog?: string,
  statementLanguage?: string,
  toolProtocol?: AgentToolProtocol,
  autoExecute?: boolean,
): Promise<Driven> {
  const service = await getAgentRunService();
  const { runId } = await service.start({
    mode,
    workflowType,
    engine: on.type,
    actor: { sessionId: "sess_1", role: "user" },
    connectionId: on.id,
    ...(catalog === undefined ? {} : { catalog }),
    ...(statementLanguage === undefined ? {} : { statementLanguage: statementLanguage as never }),
    ...(toolProtocol === undefined ? {} : { toolProtocol }),
    ...(autoExecute === undefined ? {} : { autoExecute }),
    objective: "Is the engine healthy?",
  });
  const script = scriptedModel(...turns);
  connection = on;
  model = modelOver(script.fetch);
  let outcome: Driven["outcome"];
  let thrown: unknown;
  try {
    outcome = await driveAgentRunOutcome(runId);
  } catch (error) {
    thrown = error;
  }
  const report = await service.status(runId);
  if (report === null) throw new Error(`run ${runId} has no ledger`);
  return { outcome, thrown, events: report.record.events, turns: script.turns };
}

/** The run's settled ending. */
function finishedOf(events: readonly AgentRunEvent[]): Extract<AgentRunEvent, { kind: "run-finished" }> {
  const finished = events.find((event) => event.kind === "run-finished");
  if (finished?.kind !== "run-finished") throw new Error("the run did not finish");
  return finished;
}

/** Every prompt the model was sent, as prose. */
const transcriptOf = (turns: readonly Turn[]): string => turns.map((turn) => promptText(turn)).join("\n");

/** The calls of a logger spy whose line is `line`. */
function linesOf(spy: { readonly mock: { readonly calls: readonly unknown[][] } }, line: string): unknown[][] {
  return spy.mock.calls.filter(([logged]) => logged === line);
}

/** The text the SQL arm's composer of `kind` writes for `selector`, its schema written with the handed literal writer. */
function sqlArmStatement(
  kind: string,
  selector: AgentCatalogSelector,
  quoteLiteral: (value: string) => string,
): string {
  return `SELECT name, detail FROM acme_${kind} WHERE schema_name = ${quoteLiteral(selector.schema ?? "main")}`;
}

/** A composer of the SQL arm for `kind`: it writes `sqlArmStatement`. */
const sqlArmComposer =
  (kind: string) =>
  (...args: unknown[]): unknown =>
    sqlArmStatement(kind, args[0] as AgentCatalogSelector, args[1] as (value: string) => string);

/** The SQL arm's function table, each composer written by `composer`, its schema fold lower-casing. */
function sqlArmFunctions(
  composer: (kind: string) => (...args: unknown[]) => unknown = sqlArmComposer,
): Readonly<Record<string, (...args: unknown[]) => unknown>> {
  return {
    catalogColumns: composer("columns"),
    catalogRelations: composer("relations"),
    catalogIndexes: composer("indexes"),
    catalogStatistics: composer("statistics"),
    declaredSchema: (schema) => (schema as string).toLowerCase(),
    emailShapeTest: (quoted, pattern) => `${quoted as string} LIKE '${pattern as string}'`,
    digitRunShapeTest: (quoted) => `${quoted as string} LIKE '%0%'`,
    statisticsBuild: () => new Map(),
  };
}

/** One row under two columns, answered for every execute of the SQL arm's package. */
const sqlArmAnswer = () =>
  Promise.resolve({
    results: [
      {
        columns: [{ name: "name" }, { name: "detail" }],
        next: () => Promise.resolve({ rows: [["orders", "id int"]], done: true }),
        close: () => Promise.resolve(),
      },
    ],
    warnings: [],
    executionTimeMs: 1,
    pageApplied: false,
  });

describe("an agent run's drive on a provider package's engine", () => {
  test("a plan-mode run on a package engine is driven from its ledger through the served resolve, and grounds on its package's read-only metadata session, reading what the package answers there", async () => {
    const seen = hooksFor(READS);
    const on = connectionOf(READS);
    const run = await drive(on, "planning", "investigation", [answersProse("No plan."), answersProse("No plan.")]);

    expect(run.thrown).toBeUndefined();
    expect(run.outcome?.kind).toBe("finished");
    // Resolved once, through the served resolve, under the run's persisted actor.
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(resolved).toHaveBeenCalledWith({ connectionId: on.id }, { role: "user", username: "sess_1" });
    // The walk reads what the package answers under the read-only policy that sends no statement: one collection.
    const captured = run.events.find((event) => event.kind === "context-captured");
    expect(captured).toMatchObject({ tableCount: 1, snapshot: { readVia: "provider-inventory" } });
    expect(JSON.stringify(captured)).toContain("orders");
    expect(JSON.stringify(captured)).not.toContain("users");
    expect(seen.filter((call) => call === "open")).toEqual(["open"]);
    expect(policies).toEqual([expect.objectContaining({ readOnly: true, sendsStatements: false })]);
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
  });

  test("an agent-mode run whose workflow sends statements on a package engine its availability closes is refused by name before its first model turn, and its package never opens", async () => {
    // A package that requests no language, and one granted sql whose package takes no read-only execute: each refused
    // in the start route's sentence.
    const sentences: Record<string, (label: string) => string> = {
      [BARE]: (label) => noAdapterSentence(label, false, servedExecutingNames()),
      [EXEC]: (label) => noStatementSessionSentence(label, false),
    };
    for (const engine of [BARE, EXEC]) {
      const seen = hooksFor(engine);
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before cleared.
      const run = await drive(connectionOf(engine), "agent", "investigation", [answersProse("No report.")]);

      expect(run.outcome?.kind, engine).toBe("failed");
      const error = run.outcome?.kind === "failed" ? run.outcome.error : undefined;
      expect(error, engine).toBeInstanceOf(StudioProfileRefusal);
      expect((error as StudioProfileRefusal).reasonCode, engine).toBe("PROFILE_UNSUPPORTED_BY_PROVIDER");
      expect((error as Error).message, engine).toBe(
        (sentences[engine] as (label: string) => string)(servedEngineRecord(engine).displayName),
      );
      expect(finishedOf(run.events), engine).toMatchObject({ status: "failed", reason: "engine-unsupported" });
      expect(createAgentModel, engine).not.toHaveBeenCalled();
      expect(run.turns, engine).toEqual([]);
      expect(seen, engine).toEqual([]);
      createAgentModel.mockClear();
    }

    // The operations workflow and plan mode send no statement, so the drive refuses neither: it builds their model.
    for (const [engine, mode, workflowType] of [
      [READS, "agent", "operations"],
      [EXEC, "planning", "investigation"],
    ] as const) {
      hooksFor(engine);
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time.
      await drive(connectionOf(engine), mode, workflowType, [answersProse("No report."), answersProse("No report.")]);
      expect(createAgentModel, `${mode} ${workflowType}`).toHaveBeenCalledTimes(1);
      createAgentModel.mockClear();
    }
  });

  test("an agent-mode run whose workflow sends statements on a package engine that requests a language its row does not grant is refused as not reviewed before its first model turn, and its package never opens", async () => {
    // Vacuity: the declaration requests the crafted language, the row grants none.
    expect(servedEngineRecord(UNREVIEWED).grants).toMatchObject({
      requestsStatementLanguage: true,
      statementLanguage: null,
    });
    const seen = hooksFor(UNREVIEWED);
    const run = await drive(connectionOf(UNREVIEWED), "agent", "investigation", [answersProse("No report.")]);

    expect(run.outcome?.kind).toBe("failed");
    const error = run.outcome?.kind === "failed" ? run.outcome.error : undefined;
    expect(error).toBeInstanceOf(StudioProfileRefusal);
    expect((error as StudioProfileRefusal).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");
    expect((error as Error).message).toBe(notReviewedSentence(servedEngineRecord(UNREVIEWED).displayName, false));
    expect(finishedOf(run.events)).toMatchObject({ status: "failed", reason: "engine-unsupported" });
    expect(createAgentModel).not.toHaveBeenCalled();
    expect(run.turns).toEqual([]);
    expect(seen).toEqual([]);
  });

  test("an agent-mode run recorded in a statement language its package engine's record no longer grants is refused by name before its first model turn, and its package never opens", async () => {
    // A run recorded with no language, sql, as it was where the row granted sql when it started; the row now grants the
    // crafted language, and availability is open on it.
    const seen = hooksFor(LANG);
    const run = await drive(connectionOf(LANG), "agent", "investigation", [answersProse("No report.")]);

    expect(run.outcome?.kind).toBe("failed");
    const error = run.outcome?.kind === "failed" ? run.outcome.error : undefined;
    expect(error).toBeInstanceOf(StudioProfileRefusal);
    expect((error as StudioProfileRefusal).reasonCode).toBe("PROFILE_UNSUPPORTED_BY_PROVIDER");
    expect((error as Error).message).toBe(
      languageNoLongerGrantedSentence(servedEngineRecord(LANG).displayName, "sql", LANGUAGE_DATA.name),
    );
    expect(finishedOf(run.events)).toMatchObject({ status: "failed", reason: "engine-unsupported" });
    expect(createAgentModel).not.toHaveBeenCalled();
    expect(run.turns).toEqual([]);
    expect(seen).toEqual([]);
  });

  test("a plan-mode run on a package engine whose row grants its own declared language is driven in that language from its ledger, reaching no fence, query event or execution profile", async () => {
    const seen = hooksFor(LANG);
    // Vacuity: the record grants its own language and agent execution.
    expect(servedEngineRecord(LANG).grants).toMatchObject({ statementLanguage: "acmeread", agentExecution: true });
    const objective = (LANGUAGE_DATA.agent as NonNullable<typeof LANGUAGE_DATA.agent>).text.investigation
      .objective as string;
    const run = await drive(
      connectionOf(LANG),
      "planning",
      "investigation",
      [answersProse("No plan."), answersProse("No plan.")],
      undefined,
      LANGUAGE_DATA.name,
    );

    expect(run.thrown).toBeUndefined();
    expect(run.outcome?.kind).toBe("finished");
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    // The first model turn's system prompt states the declared investigation objective.
    expect(JSON.stringify(run.turns[0]?.body)).toContain(objective);
    // It grounds on the read-only metadata session, where the package withholds one collection.
    expect(run.events.find((event) => event.kind === "context-captured")).toMatchObject({
      tableCount: 1,
      snapshot: { readVia: "provider-inventory" },
    });
    expect(seen.filter((call) => call === "open")).toEqual(["open"]);
    expect(policies).toEqual([expect.objectContaining({ readOnly: true, sendsStatements: false })]);
    expect(inspected).not.toHaveBeenCalled();
    expect(built).not.toHaveBeenCalled();
    expect(recorded).not.toHaveBeenCalled();
  });

  test("a run on a package engine whose object model states an agent walk scope of none grounds nothing: its package never opens, and the run is told Studio's withheld sentence and its language's ungrounded text", async () => {
    const withheld = `This server reads no inventory for a ${WITHHELD} connection: the engine withholds its object names from agent mode, so nothing is listed.`;
    // The declared ungrounded text with its noun filled, built from the planted data, whose parts carry a run-time marker.
    const parts = (WITHHELD_DATA.agent as NonNullable<typeof WITHHELD_DATA.agent>).text.grounding.ungrounded;
    if (typeof parts === "string") throw new Error("acmeread's ungrounded text is written in parts");
    const ungrounded = parts.map((part) => (typeof part === "string" ? part : "collection")).join("");
    const planningNote =
      "So nothing about this database has been established for you: not its collections, not its columns, not its relations, and not the size of anything. You have no tools and can read nothing further.";
    /** The first user message after the objective, and the system prompt, of a run's first model turn. */
    const firstMessages = (run: Driven) => {
      const messages = (run.turns[0]?.body.messages ?? []) as { role: string; content: unknown }[];
      const users = messages.filter((message) => message.role === "user");
      return { system: String(messages[0]?.content), first: String(users[1]?.content) };
    };

    for (const mode of ["agent", "planning"] as const) {
      const seen = hooksFor(WITHHELD);
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before cleared.
      const run = await drive(
        connectionOf(WITHHELD),
        mode,
        "investigation",
        [answersProse("No report."), answersProse("No report.")],
        undefined,
        WITHHELD_DATA.name,
      );

      expect(run.thrown, mode).toBeUndefined();
      expect(run.outcome?.kind, mode).toBe("finished");
      // The package never opens, so nothing is read, charged or audited.
      expect(seen, mode).toEqual([]);
      expect(policies, mode).toEqual([]);
      for (const recorder of [inspected, built, recorded]) expect(recorder, mode).not.toHaveBeenCalled();
      expect(run.events, mode).toContainEqual(
        expect.objectContaining({
          kind: "context-unavailable",
          reasonCode: "CATALOG_READ_REFUSED",
          detail: withheld,
          charged: expect.objectContaining({ statements: 0 }),
        }),
      );
      expect(
        run.events.some((event) => event.kind === "context-captured"),
        mode,
      ).toBe(false);
      const { system, first } = firstMessages(run);
      if (mode === "agent") {
        // Agent mode: Studio's sentence, then the language's ungrounded text.
        expect(first).toBe(`${withheld}\n${ungrounded}`);
      } else {
        // Plan mode: Studio's sentence, then its planning note, under the ungrounded rules.
        expect(first).toBe(`${withheld}\n${planningNote}`);
        expect(system).not.toContain("A schema inventory for this database is in this conversation");
        expect(system).toContain("No schema inventory is available to this run");
      }
      expect(finishedOf(run.events), mode).toBeDefined();
      policies.length = 0;
      for (const recorder of [inspected, built, recorded]) recorder.mockClear();
    }
  });

  test("a statement plan on a never-listed package engine whose language states ungrounded planning sentences is told them and the statement contract in place of the no-inventory refusal, and agent mode is told none of them", async () => {
    const withheld = `This server reads no inventory for a ${PLANNED} connection: the engine withholds its object names from agent mode, so nothing is listed.`;
    const planningNote =
      "So nothing about this database has been established for you: not its collections, not its columns, not its relations, and not the size of anything. You have no tools and can read nothing further.";
    const toollessRule =
      "You have no tools in this mode: nothing further will be read for you, and everything you can know about this database is already in this conversation.";
    // Vacuity: the record grants the planned language, and its data states the sentences.
    expect(servedEngineRecord(PLANNED).grants).toMatchObject({ statementLanguage: PLANNED_DATA.name });
    expect(
      (PLANNED_DATA.agent as NonNullable<typeof PLANNED_DATA.agent>).text.grounding.ungroundedPlanning,
    ).toHaveLength(3);

    for (const mode of ["planning", "agent"] as const) {
      const seen = hooksFor(PLANNED);
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before cleared.
      const run = await drive(
        connectionOf(PLANNED),
        mode,
        "investigation",
        [answersProse("No report."), answersProse("No report.")],
        undefined,
        PLANNED_DATA.name,
      );

      expect(run.thrown, mode).toBeUndefined();
      expect(run.outcome?.kind, mode).toBe("finished");
      // The package never opens, so nothing is read.
      expect(seen, mode).toEqual([]);
      expect(run.events, mode).toContainEqual(
        expect.objectContaining({ kind: "context-unavailable", reasonCode: "CATALOG_READ_REFUSED", detail: withheld }),
      );
      const messages = (run.turns[0]?.body.messages ?? []) as { role: string; content: unknown }[];
      const system = String(messages[0]?.content);
      const users = messages.filter((message) => message.role === "user");
      const prompts = run.turns.map((turn) => JSON.stringify(turn.body));
      if (mode === "planning") {
        // The sentences, joined with one space, lead the statement contract, after the toolless rule.
        expect(system).toContain(`${toollessRule} ${PLANNED_SENTENCES.join(" ")} Produce ONE runnable statement`);
        expect(system).toContain("begin a line with `NO STATEMENT:`");
        for (const refusal of [
          "No schema inventory is available to this run",
          "that is not in that inventory",
          "built only from names in the inventory",
        ]) {
          expect(system).not.toContain(refusal);
        }
        // The first user message after the objective is still Studio's withheld sentence and its planning note.
        expect(String(users[1]?.content)).toBe(`${withheld}\n${planningNote}`);
      } else {
        // The sentences are a plan's alone: no prompt of an agent-mode run holds any of them.
        for (const sentence of PLANNED_SENTENCES) {
          for (const prompt of prompts) expect(prompt).not.toContain(sentence);
        }
      }
      policies.length = 0;
      for (const recorder of [inspected, built, recorded]) recorder.mockClear();
    }
  });

  test("an agent-mode run in a package's own declared language is driven from its ledger, grounds and sends its statements through the package's read-only statement session", async () => {
    const budgets = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;
    const opens: OpenContext[] = [];
    const executes: ExecuteRequest[] = [];
    /** One row under one column, answered for every execute. */
    const answered = () =>
      Promise.resolve({
        results: [
          {
            columns: [{ name: "topic" }],
            next: () => Promise.resolve({ rows: [["orders"]], done: true }),
            close: () => Promise.resolve(),
          },
        ],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      });
    const seen = hooksFor(LANG, {
      open: (ctx) => {
        opens.push(ctx);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
      execute: (request) => {
        executes.push(request);
        return answered();
      },
    });
    const run = await drive(
      connectionOf(LANG),
      "agent",
      "investigation",
      [
        callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
        reportCitingWhatWasOffered("The engine holds one topic."),
      ],
      undefined,
      LANGUAGE_DATA.name,
    );

    expect(run.thrown).toBeUndefined();
    expect(run.outcome?.kind).toBe("finished");
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    // One read-only statement session, opened once through the package, for the walk and the statement alike.
    expect(seen.filter((call) => call === "open")).toEqual(["open"]);
    expect(opens.map(({ policy }) => policy)).toEqual([
      expect.objectContaining({ readOnly: true, sendsStatements: true }),
    ]);
    expect(run.events.find((event) => event.kind === "context-captured")).toMatchObject({
      tableCount: 2,
      snapshot: { readVia: "provider-inventory" },
    });
    // The statement reaches the package as admitted, under the investigation's budget, one row past it as its page.
    expect(executes).toEqual([
      {
        statement: '{"read":"topics"}',
        page: { limit: budgets.maxResultRows + 1, offset: 0 },
        readOnly: { budget: { maxRows: budgets.maxResultRows, maxBytes: budgets.maxResultBytes } },
      },
    ]);
    expect(run.events).toContainEqual(
      expect.objectContaining({
        kind: "tool-completed",
        artifact: expect.objectContaining({ operationId: "acmeread.query.read" }),
      }),
    );
    for (const recorder of [inspected, built, recorded]) expect(recorder).not.toHaveBeenCalled();

    // A package's failure of the statement is a repairable statement failure in Studio's sentence, its words in the
    // log only; the run repairs it with a differently written request and reports.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const marker = randomUUID();
      let calls = 0;
      hooksFor(LANG, {
        execute: () => {
          calls += 1;
          return calls === 1 ? Promise.reject(new Error(`the read lost ${marker}`)) : answered();
        },
      });
      const repaired = await drive(
        connectionOf(LANG),
        "agent",
        "investigation",
        [
          callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
          callsTool("run_read_query", { statement: '{"read":"topics","limit":1}' }, "call_again"),
          reportCitingWhatWasOffered("The engine holds one topic."),
        ],
        undefined,
        LANGUAGE_DATA.name,
      );
      expect(repaired.thrown).toBeUndefined();
      expect(finishedOf(repaired.events)).toMatchObject({ status: "succeeded" });
      expect(calls).toBe(2);
      const told = transcriptOf(repaired.turns);
      expect(told).toContain(
        `The provider package's execute failed (${ApiErrorCode.INTERNAL_ERROR}); the server's log holds its words.`,
      );
      expect(told).not.toContain(marker);
      expect(JSON.stringify(repaired.events)).not.toContain(marker);
      expect(linesOf(error, "A provider package's execute failed")).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  test("a package engine's open is handed the connection's statement timeout", async () => {
    const opens: OpenContext[] = [];
    // The package's connect waited the handed bound and got nothing, so it answers in words naming it.
    hooksFor(LANG, {
      open: (ctx) => {
        opens.push(ctx);
        return Promise.reject(new Error(`no answer within ${ctx.statementTimeoutMs} ms`));
      },
    });
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    let run: Driven;
    const start = Date.now();
    try {
      run = await drive(
        { ...connectionOf(LANG), queryTimeout: 5_000 },
        "agent",
        "investigation",
        [answersProse("No report.")],
        undefined,
        LANGUAGE_DATA.name,
      );
    } finally {
      error.mockRestore();
    }
    expect(opens.map((ctx) => ctx.statementTimeoutMs)).toEqual([5_000]);
    // Studio still waits the engine's connect budget.
    expect(opens[0]?.deadline ?? 0).toBeGreaterThanOrEqual(start + DEFAULT_CONNECT_BUDGET_MS - 1_000);
    // The run's grounding answers the open's failure in Studio's sentence, as for any failed open of a package: this
    // route never carries a package's words.
    expect(run.events.filter((event) => event.kind === "context-unavailable")).toEqual([
      expect.objectContaining({ reasonCode: "CATALOG_READ_REFUSED" }),
    ]);
    expect(JSON.stringify(run.events)).not.toContain("no answer within");
    policies.length = 0;
  });

  test("an agent-mode run on a package engine charges its read-only executes to the run's read allowance, records what they spent, and a spent allowance refuses the next read as Studio's own refusal", async () => {
    const answered = () =>
      Promise.resolve({
        results: [
          {
            columns: [{ name: "topic" }],
            next: () => Promise.resolve({ rows: [["orders"]], done: true }),
            close: () => Promise.resolve(),
          },
        ],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      });
    // Each execute charges two billed reads before it answers, through the service its context carries.
    const spentBefore: number[] = [];
    hooksFor(LANG, {
      execute: (_request, ctx) => {
        const allowance = ctx.readAllowance;
        if (allowance === undefined) throw new Error("the read-only execute carried no read allowance");
        spentBefore.push(allowance.spent());
        allowance.charge(2);
        return answered();
      },
    });
    const run = await drive(
      connectionOf(LANG),
      "agent",
      "investigation",
      [
        callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
        reportCitingWhatWasOffered("The engine holds one topic."),
      ],
      undefined,
      LANGUAGE_DATA.name,
    );

    expect(run.thrown).toBeUndefined();
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    expect(spentBefore).toEqual([0]);
    // The settled step records what the run had spent by then: the package's one charge.
    expect(run.events.find((event) => event.kind === "tool-completed")).toMatchObject({ readsSpent: 2 });

    // A charge past what the run may spend is refused before the database, in Studio's voice, never fenced as the
    // database's or the package's text, and the run goes on.
    hooksFor(LANG, {
      execute: (_request, ctx) => {
        ctx.readAllowance?.charge(AGENT_RUN_READ_ALLOWANCE + 1);
        return answered();
      },
    });
    const refused = await drive(
      connectionOf(LANG),
      "agent",
      "investigation",
      [
        callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
        reportCitingWhatWasOffered("The engine holds one topic."),
      ],
      undefined,
      LANGUAGE_DATA.name,
    );
    expect(refused.thrown).toBeUndefined();
    expect(refused.events.filter((event) => event.kind === "tool-refused")).toMatchObject([
      { refusal: { class: "database-error", sent: false, refusedBy: "studio" } },
    ]);
    const told = transcriptOf(refused.turns);
    expect(told).toContain(
      `${READ_ALLOWANCE_PREFIX}: the provider package's read needs ${AGENT_RUN_READ_ALLOWANCE + 1} billed reads`,
    );
    expect(told).toContain("refused by this server before it was sent; the database was not asked");
    expect(told).not.toContain("[UNTRUSTED DATABASE CONTENT: database error");
    expect(told).not.toContain("The provider package's execute failed");
  });

  test("a grounding's tree calls on a package engine are handed the run's read allowance, and a charge past it is refused in Studio's sentence", async () => {
    // Each tree call charges one billed read before it answers, through the service its context carries.
    const handedAllowance: (number | undefined)[] = [];
    const charging = (units: number) => (request: TreeRequest, ctx: CallContext, handle: unknown) => {
      const allowance = ctx.readAllowance;
      handedAllowance.push(allowance?.spent());
      allowance?.charge(units);
      return Promise.resolve(treeAnswer(request, openedReadOnly(handle)));
    };
    hooksFor(READS, { tree: charging(1) });
    const run = await drive(connectionOf(READS), "planning", "investigation", [
      answersProse("No plan."),
      answersProse("No plan."),
    ]);
    expect(run.thrown).toBeUndefined();
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    expect(run.events.find((event) => event.kind === "context-captured")).toMatchObject({ tableCount: 1 });
    // Every tree call of the walk carried the run's one ledger, each seeing what the calls before it spent.
    expect(handedAllowance.length).toBeGreaterThan(1);
    expect(handedAllowance).toEqual(handedAllowance.map((_spent, index) => index));

    // A charge past what the run may spend is the ledger's refusal, answered in Studio's sentence, never as the
    // package's failure, and the plan run goes on without an inventory.
    handedAllowance.length = 0;
    hooksFor(READS, { tree: charging(AGENT_RUN_READ_ALLOWANCE + 1) });
    const refused = await drive(connectionOf(READS), "planning", "investigation", [
      answersProse("No plan."),
      answersProse("No plan."),
    ]);
    expect(refused.thrown).toBeUndefined();
    expect(handedAllowance).toEqual([0]);
    expect(refused.events.some((event) => event.kind === "context-captured")).toBe(false);
    const told = `${JSON.stringify(refused.events)}\n${transcriptOf(refused.turns)}`;
    expect(told).toContain(
      `${READ_ALLOWANCE_PREFIX}: the provider package's read needs ${AGENT_RUN_READ_ALLOWANCE + 1} billed reads`,
    );
    expect(told).not.toContain("The provider package's tree");
  });

  test("a package engine's blob reaches the model as the hex the legacy path writes", async () => {
    hooksFor(LANG, {
      execute: () =>
        Promise.resolve({
          results: [
            {
              columns: [{ name: "blob" }],
              next: () => Promise.resolve({ rows: [[Uint8Array.of(0xde, 0xad, 0xbe, 0xef)]], done: true }),
              close: () => Promise.resolve(),
            },
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const run = await drive(
      connectionOf(LANG),
      "agent",
      "investigation",
      [
        callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
        reportCitingWhatWasOffered("The engine holds one blob."),
      ],
      undefined,
      LANGUAGE_DATA.name,
    );

    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    const told = transcriptOf(run.turns);
    // The row text a legacy provider's Buffer of the same bytes is written as, never the value codec's tag.
    expect(told).toContain(String.raw`{"blob":"\\xdeadbeef"}`);
    expect(told).not.toContain("3q2+7w==");
    expect(told).not.toContain('"$":"bytes"');
  });

  test("an agent-mode run's statement on a package engine keeps its vector columns on the artifact it holds", async () => {
    hooksFor(LANG, {
      execute: () =>
        Promise.resolve({
          results: [
            {
              columns: VECTOR_RESULT_COLUMNS,
              next: () => Promise.resolve({ rows: [vectorResultRow()], done: true }),
              close: () => Promise.resolve(),
            },
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    // The run's artifacts are released with the run, so what it held is read as the run's store is handed it.
    const put = spyOn(ExecutionArtifactStore.prototype, "put");
    let run: Driven;
    let stored: unknown[][];
    try {
      run = await drive(
        connectionOf(LANG),
        "agent",
        "investigation",
        [
          callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
          reportCitingWhatWasOffered("The engine holds one vector row."),
        ],
        undefined,
        LANGUAGE_DATA.name,
      );
    } finally {
      // Read before the restore, which clears what the spy recorded.
      stored = [...put.mock.calls];
      put.mockRestore();
    }

    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    const completed = run.events.find((event) => event.kind === "tool-completed");
    if (completed?.kind !== "tool-completed" || completed.artifact === undefined) {
      throw new Error("the run's statement recorded no artifact");
    }
    const correlationId = completed.artifact.correlationId;
    const held = stored
      .map(([artifact]) => artifact as ExecutionArtifact<QueryResult>)
      .find((artifact) => artifact.correlationId === correlationId);
    expect(held?.value.vectorColumns).toEqual({ ...VECTOR_RESULT_VECTOR_COLUMNS });
    expect(held?.value.fields).toEqual(VECTOR_RESULT_COLUMNS.map((column) => column.name));
  });

  test("an agent-mode run on a package engine's seed that states an agent credential grounds and sends its statements as the agent", async () => {
    const opens: OpenContext[] = [];
    const seen = hooksFor(LANG_TOKEN, {
      open: (ctx) => {
        opens.push(ctx);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
      execute: () =>
        Promise.resolve({
          results: [
            {
              columns: [{ name: "topic" }],
              next: () => Promise.resolve({ rows: [["orders"]], done: true }),
              close: () => Promise.resolve(),
            },
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const agentPassword = randomUUID();
    const credentialed = connectionOf(LANG_TOKEN, { agentPassword });
    const run = await drive(
      credentialed,
      "agent",
      "investigation",
      [
        callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
        reportCitingWhatWasOffered("The engine holds one topic."),
      ],
      undefined,
      LANG_TOKEN_DATA.name,
    );
    expect(run.thrown).toBeUndefined();
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    // One read-only statement session, for the walk and the statement alike, handed the agent's token in place of the
    // connection's own password.
    expect(seen.filter((call) => call === "open" || call === "execute")).toEqual(["open", "execute"]);
    expect(
      opens.map(({ policy, connection: opened }) => [policy.readOnly, policy.sendsStatements, opened.password]),
    ).toEqual([[true, true, agentPassword]]);
    expect(JSON.stringify(opens)).not.toContain(credentialed.password as string);
    expect(JSON.stringify(run.events)).not.toContain(agentPassword);

    // A credential the grant does not take, an agent user beside the token: the run ends before its first model turn,
    // as on a legacy engine, and the package never opens.
    const refusedSeen = hooksFor(LANG_TOKEN);
    const misformed = await drive(
      connectionOf(LANG_TOKEN, { agentUser: "agent", agentPassword }),
      "agent",
      "investigation",
      [reportCitingWhatWasOffered("No report.")],
      undefined,
      LANG_TOKEN_DATA.name,
    );
    expect(refusedSeen).toEqual([]);
    expect(misformed.turns).toEqual([]);
    expect(misformed.events).toContainEqual(
      expect.objectContaining({ kind: "context-unavailable", profileReasonCode: "AGENT_CREDENTIAL_UNRESOLVABLE" }),
    );
    expect(finishedOf(misformed.events)).toMatchObject({ status: "failed", reason: "agent-credential-unusable" });
    expect(JSON.stringify(misformed.events)).not.toContain(agentPassword);
  });

  test("agent mode and a statement plan state a package engine's writtenIn sentence under its language grant, and neither under a digest one byte off", async () => {
    // Vacuity: one row grants its language under the digest of its data, the other's digest is one byte off, so its
    // record grants no language although its declaration requests one.
    expect(servedEngineRecord(WRITTEN).grants).toMatchObject({
      statementLanguage: WRITTEN_DATA.name,
      agentExecution: true,
    });
    expect(servedEngineRecord(STALE).grants).toMatchObject({
      requestsStatementLanguage: true,
      statementLanguage: null,
    });
    const agentSentence = `Write every statement in ${WRITTEN_IN}.`;
    const planSentence = `Write it in ${WRITTEN_IN}.`;

    hooksFor(WRITTEN, {
      execute: () =>
        Promise.resolve({
          results: [
            {
              columns: [{ name: "topic" }],
              next: () => Promise.resolve({ rows: [["orders"]], done: true }),
              close: () => Promise.resolve(),
            },
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const agent = await drive(
      connectionOf(WRITTEN),
      "agent",
      "investigation",
      [
        callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
        reportCitingWhatWasOffered("The engine holds one topic."),
      ],
      undefined,
      WRITTEN_DATA.name,
    );
    expect(finishedOf(agent.events)).toMatchObject({ status: "succeeded" });
    expect(promptText(agent.turns[0] as Turn)).toContain(agentSentence);
    expect(transcriptOf(agent.turns)).not.toContain(planSentence);

    hooksFor(WRITTEN);
    const plan = await drive(
      connectionOf(WRITTEN),
      "planning",
      "investigation",
      [answersProse("No plan."), answersProse("No plan.")],
      undefined,
      WRITTEN_DATA.name,
    );
    expect(finishedOf(plan.events)).toMatchObject({ status: "succeeded" });
    expect(plan.events.find((event) => event.kind === "context-captured")).toMatchObject({ tableCount: 1 });
    expect(promptText(plan.turns[0] as Turn)).toContain(planSentence);
    expect(transcriptOf(plan.turns)).not.toContain(agentSentence);

    // Under a digest one byte off the record grants no language: agent mode is refused as not reviewed before any
    // model turn, and a plan opens with no language, so no prompt says the declared words.
    const staleSeen = hooksFor(STALE);
    const refused = await drive(connectionOf(STALE), "agent", "investigation", [answersProse("No report.")]);
    const error = refused.outcome?.kind === "failed" ? refused.outcome.error : undefined;
    expect((error as Error).message).toBe(notReviewedSentence(servedEngineRecord(STALE).displayName, false));
    expect(refused.turns).toEqual([]);
    expect(staleSeen).toEqual([]);

    hooksFor(STALE);
    const stalePlan = await drive(connectionOf(STALE), "planning", "investigation", [
      answersProse("No plan."),
      answersProse("No plan."),
    ]);
    expect(finishedOf(stalePlan.events)).toMatchObject({ status: "succeeded" });
    expect(stalePlan.turns.length).toBeGreaterThan(0);
    expect(transcriptOf(stalePlan.turns)).not.toContain(WRITTEN_IN);
    expect(transcriptOf(stalePlan.turns)).not.toContain("Write it in");
  });

  test("an agent-mode run on a one-session package engine grounds and sends its statements through a read-only statement session beside its editor's, as a legacy one-session engine's run opens its own", async () => {
    const executes: ExecuteRequest[] = [];
    const seen = hooksFor(ONE, {
      execute: (request) => {
        executes.push(request);
        return Promise.resolve({
          results: [
            {
              columns: [{ name: "topic" }],
              next: () => Promise.resolve({ rows: [["orders"]], done: true }),
              close: () => Promise.resolve(),
            },
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        });
      },
    });
    const on = connectionOf(ONE);
    // The editor's session of the connection is open first (a one-session connection's tree reads run on it).
    const editor = await realFactory.getOrCreateEditorSession(on, servedEngineRecord(ONE), {
      allowExternalFileAccess: true,
    });
    const run = await drive(
      on,
      "agent",
      "investigation",
      [
        callsTool("run_read_query", { statement: '{"read":"topics"}' }, "call_read"),
        reportCitingWhatWasOffered("The engine holds one topic."),
      ],
      undefined,
      ONE_DATA.name,
    );

    expect(run.thrown).toBeUndefined();
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    expect(run.outcome?.kind).toBe("finished");
    // A second open, under the read-only statement policy, beside the editor's.
    expect(seen.filter((call) => call === "open")).toEqual(["open", "open"]);
    expect(policies).toEqual([
      expect.objectContaining({ readOnly: false, sendsStatements: false }),
      expect.objectContaining({ readOnly: true, sendsStatements: true }),
    ]);
    // The grounding walk read the read-only statement session, whose tree withholds one collection, not the editor's.
    expect(run.events.find((event) => event.kind === "context-captured")).toMatchObject({
      tableCount: 1,
      snapshot: { readVia: "provider-inventory" },
    });
    expect(executes.map(({ statement }) => statement)).toEqual(['{"read":"topics"}']);
    // The editor's entry stays cached.
    expect(
      await realFactory.getOrCreateEditorSession(on, servedEngineRecord(ONE), { allowExternalFileAccess: true }),
    ).toBe(editor);
    expect(seen.filter((call) => call === "open")).toEqual(["open", "open"]);
  });

  test("a plan-mode run on a one-session package engine grounds on its read-only metadata session, never the editor's", async () => {
    const seen = hooksFor(ONE_READS);
    const on = connectionOf(ONE_READS);
    // The editor's session of the connection is open first, under the run's actor's posture (a
    // one-session connection's editor tree reads run on it).
    const editor = await realFactory.getOrCreateEditorSession(on, servedEngineRecord(ONE_READS), {
      allowExternalFileAccess: false,
    });
    const run = await drive(on, "planning", "investigation", [answersProse("No plan."), answersProse("No plan.")]);

    expect(run.thrown).toBeUndefined();
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    // The walk reads what the package answers under the read-only policy that sends no statement: one collection.
    const captured = run.events.find((event) => event.kind === "context-captured");
    expect(captured).toMatchObject({ tableCount: 1, snapshot: { readVia: "provider-inventory" } });
    expect(JSON.stringify(captured)).toContain("orders");
    expect(JSON.stringify(captured)).not.toContain("users");
    // A second open, under readOnly without sendsStatements, beside the editor's.
    expect(seen.filter((call) => call === "open")).toEqual(["open", "open"]);
    expect(policies.map(({ readOnly, sendsStatements }) => [readOnly, sendsStatements])).toEqual([
      [false, false],
      [true, false],
    ]);
    expect(
      await realFactory.getOrCreateEditorSession(on, servedEngineRecord(ONE_READS), { allowExternalFileAccess: false }),
    ).toBe(editor);
  });

  test("the operations workflow on a one-session package engine reads its granted readings on its read-only metadata session, never the editor's", async () => {
    const seen = hooksFor(ONE_READS);
    const on = connectionOf(ONE_READS);
    await realFactory.getOrCreateEditorSession(on, servedEngineRecord(ONE_READS), { allowExternalFileAccess: false });
    const run = await drive(on, "agent", "operations", [
      callsTool("inspect_operations", { kind: "health" }, "call_health"),
      reportOnAll("The engine answers three connections."),
    ]);

    expect(run.thrown).toBeUndefined();
    expect(seen.filter((call) => call === "health")).toEqual(["health"]);
    // The reading carries what the package answers under the read-only policy: three connections, not the editor's
    // seven.
    expect(transcriptOf(run.turns)).toContain(HEALTH_READ_ONLY);
    expect(transcriptOf(run.turns)).not.toContain(HEALTH_EDITOR);
    // One read-only metadata session beside the editor's, for the walk and the reading alike; no legacy acquisition.
    expect(seen.filter((call) => call === "open")).toEqual(["open", "open"]);
    expect(policies.map(({ readOnly, sendsStatements }) => [readOnly, sendsStatements])).toEqual([
      [false, false],
      [true, false],
    ]);
  });

  test("a run recorded with a database on a connection that serves no catalog session no longer resolves, refused by name before anything opens", async () => {
    // An engine whose record grants no server level, and a server-level engine's connection that now names a database.
    const cases = [
      { engine: READS, on: connectionOf(READS) },
      { engine: SERVER_LEVEL, on: { ...connectionOf(SERVER_LEVEL), database: "crm" } },
    ];
    for (const { engine, on } of cases) {
      const seen = hooksFor(engine);
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before left.
      const run = await drive(on, "planning", "investigation", [answersProse("No plan.")], "shop");

      expect(run.outcome).toBeUndefined();
      expect(run.thrown).toBeInstanceOf(SeedConnectionError);
      expect((run.thrown as SeedConnectionError).statusCode).toBe(409);
      expect((run.thrown as Error).message).toBe(
        `This run reads the database "shop" of connection "${on.id}", and that connection of ${servedEngineRecord(engine).displayName} no longer reaches every database on its server in this LibreDB Studio, so the run's connection no longer resolves.`,
      );
      expect(finishedOf(run.events)).toMatchObject({ status: "failed", reason: "connection-unresolvable" });
      expect(createAgentModel).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
    }
  });

  test("the run's drive reads a connection naming the catalog", async () => {
    const seen = hooksFor(SERVER_LEVEL);
    const on = connectionOf(SERVER_LEVEL);
    const run = await drive(
      on,
      "planning",
      "investigation",
      [answersProse("No plan."), answersProse("No plan.")],
      "shop",
    );

    expect(run.thrown).toBeUndefined();
    expect(run.outcome?.kind).toBe("finished");
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    // The grounding walk read the package on a session opened in the run's database, never on a server session.
    expect(seen.filter((call) => call === "open")).toEqual(["open"]);
    expect(handed.map((connection) => [connection.host, connection.database])).toEqual([[on.host, "shop"]]);
    expect(JSON.stringify(run.events.find((event) => event.kind === "context-captured"))).toContain("orders");
  });

  test("the operations workflow reads a package engine's granted readings on its package's read-only metadata session, and refuses every other by name", async () => {
    const seen = hooksFor(READS);
    const run = await drive(connectionOf(READS), "agent", "operations", [
      callsTool("inspect_operations", { kind: "health" }, "call_health"),
      callsTool("inspect_operations", { kind: "sessions" }, "call_sessions"),
      reportOnAll("The engine answers three connections."),
    ]);

    expect(run.thrown).toBeUndefined();
    // The health reading is answered by the package's health call and stored as an artifact of one row.
    expect(seen.filter((call) => call === "health")).toEqual(["health"]);
    expect(run.events).toContainEqual(
      expect.objectContaining({
        kind: "tool-completed",
        artifact: expect.objectContaining({
          operationId: "db.operations.read",
          summary: expect.objectContaining({
            rowCount: 1,
            columnNames: ["activeConnections", "databaseSize", "cacheHitRatio"],
          }),
        }),
      }),
    );
    // A reading the record does not grant is refused by name, naming the engine by its record.
    expect(transcriptOf(run.turns)).toContain(
      `"sessions" is not a reading the ${servedEngineRecord(READS).displayName} connection offers agent mode; it offers health.`,
    );
    // The reading carries what the package answers under the read-only policy: three connections, not the editor's
    // seven.
    expect(transcriptOf(run.turns)).toContain(HEALTH_READ_ONLY);
    expect(transcriptOf(run.turns)).not.toContain(HEALTH_EDITOR);
    // One read-only metadata session, opened once through the package, for the walk and the reading alike; no legacy
    // acquisition.
    expect(seen.filter((call) => call === "open")).toEqual(["open"]);
    expect(policies).toEqual([expect.objectContaining({ readOnly: true, sendsStatements: false })]);

    // On a seed that states an agent credential the row grants, the walk and the reading read as the agent: the one
    // open is handed the agent's user and password in place of the connection's own.
    policies.length = 0;
    handed.length = 0;
    const agentSeen = hooksFor(READS_PAIR);
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    const credentialed = connectionOf(READS_PAIR, agent);
    const asAgent = await drive(credentialed, "agent", "operations", [
      callsTool("inspect_operations", { kind: "health" }, "call_health"),
      reportOnAll("The engine answers three connections."),
    ]);
    expect(asAgent.thrown).toBeUndefined();
    expect(agentSeen.filter((call) => call === "health")).toEqual(["health"]);
    expect(transcriptOf(asAgent.turns)).toContain(HEALTH_READ_ONLY);
    expect(agentSeen.filter((call) => call === "open")).toEqual(["open"]);
    expect(policies).toEqual([expect.objectContaining({ readOnly: true, sendsStatements: false })]);
    expect(handed.map(({ user, password }) => [user, password])).toEqual([[agent.agentUser, agent.agentPassword]]);
    expect(JSON.stringify(handed)).not.toContain(credentialed.password as string);
    expect(JSON.stringify(asAgent.events)).not.toContain(agent.agentPassword);
  });

  test.each([
    ["native", callsTool("inspect_operations", { kind: "sessions" })],
    ["prompted", answersProse('{"action": "inspect_operations", "arguments": {"kind": "sessions"}}')],
  ] as const)(
    "an operations run on a package engine is refused a reading its row does not grant as READING_NOT_OFFERED, settled as a refused step, with nothing acquired (%s)",
    async (toolProtocol, turn) => {
      const seen = hooksFor(READS);
      const run = await drive(connectionOf(READS), "agent", "operations", [turn], undefined, undefined, toolProtocol);
      const detail = `"sessions" is not a reading the ${servedEngineRecord(READS).displayName} connection offers agent mode; it offers health.`;

      const invoked = run.events.find((event) => event.kind === "tool-invoked" && event.tool === "inspect_operations");
      expect(invoked).toBeDefined();
      const refused = run.events.find((event) => event.kind === "tool-refused");
      expect(refused?.kind === "tool-refused" && refused.refusal).toEqual({
        class: "not-sent",
        reasonCode: "READING_NOT_OFFERED",
        detail,
      });
      expect(refused?.kind === "tool-refused" && refused.stepId).toBe(
        invoked?.kind === "tool-invoked" ? invoked.stepId : "none",
      );
      expect(run.events.some((event) => event.kind === "tool-completed")).toBe(false);
      // Neither the package's readings nor a legacy acquisition was reached: only the walk's open and tree reads.
      expect(seen.filter((call) => call === "health" || call === "panel")).toEqual([]);
      // The model hears the refusal, naming the kind and the readings offered, on its next turn.
      expect(promptText(run.turns[1] as Turn)).toContain(detail);
    },
  );

  test("the operations run on a package engine is offered inspect_operations with only the readings its row grants", async () => {
    hooksFor(READS);
    const run = await drive(connectionOf(READS), "agent", "operations", []);
    const tools = (run.turns[0]?.body.tools ?? []) as {
      readonly function: { readonly name: string; readonly parameters: { properties: { kind: { enum: unknown } } } };
    }[];
    const inspect = tools.find((tool) => tool.function.name === "inspect_operations");

    expect(inspect?.function.parameters.properties.kind.enum).toEqual(["health"]);
  });

  test("the no-reading notice on a package engine names only the readings its row grants", async () => {
    // A report resting on the captured inventory alone, which is what earns `no-reading`.
    const reportsOffTheInventory: ScriptedTurn = (turn) => {
      const fingerprint = /ctx_[0-9a-f]+/.exec(turn.transcript)?.[0];
      if (fingerprint === undefined) throw new Error("no inventory was offered");
      return callsTool("compose_report", {
        claims: [
          { claim: "The engine holds two collections.", evidence: [{ source: "context-snapshot", fingerprint }] },
        ],
      })(turn);
    };
    hooksFor(READS);
    const run = await drive(connectionOf(READS), "agent", "operations", [reportsOffTheInventory]);

    const held = run.events.find((event) => event.kind === "call-held");
    expect(held?.kind === "call-held" && held.reason).toContain(
      "Your compose_report call was not run. Call inspect_operations first (health), then cite the artifact id it returns in a claim, and then call compose_report.",
    );
    // The run's rules name no kind: the tool definition carries the list.
    expect(promptText(run.turns[0] as Turn)).toContain(
      "Take the readings your objective needs, of the kinds inspect_operations offers on this engine, one call each",
    );
  });

  test("a package engine's reading failure is answered by its record and logged once, and an agent credential is refused by name before its package opens", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // A code-only row: Studio's sentence reaches the run, the package's words only the log, once, even words that
      // carry the connection's password.
      const marker = randomUUID();
      const coded = connectionOf(READS);
      hooksFor(READS, {
        health: () => Promise.reject(new Error(`the health probe lost ${marker} as ${coded.password as string}`)),
      });
      const refused = await drive(coded, "agent", "operations", [
        callsTool("inspect_operations", { kind: "health" }, "call_health"),
        answersProse("No report."),
      ]);
      const told = transcriptOf(refused.turns);
      expect(told).toContain(
        `The provider package's health failed (${ApiErrorCode.INTERNAL_ERROR}); the server's log holds its words.`,
      );
      for (const words of [marker, coded.password as string]) {
        expect(told).not.toContain(words);
        expect(JSON.stringify(refused.events)).not.toContain(words);
      }
      expect(linesOf(error, "A provider package's health failed")).toHaveLength(1);
      expect(linesOf(error, "A provider package's health failed")[0]?.[2]).toEqual({
        route: "agent/inspect_operations",
      });

      // A row granting its words: the package's own sentence reaches the run, through the scrub of its connection.
      error.mockClear();
      const own = randomUUID();
      const words = connectionOf(WORDS);
      hooksFor(WORDS, { health: () => Promise.reject(new Error(`the health probe lost ${own}`)) });
      const granted = await drive(words, "agent", "operations", [
        callsTool("inspect_operations", { kind: "health" }, "call_health"),
        answersProse("No report."),
      ]);
      expect(transcriptOf(granted.turns)).toContain(own);
      expect(linesOf(error, "A provider package's health failed")).toHaveLength(1);

      // The same row, its words carrying the connection's password: the run is told the scrubbed form, never the
      // password, and the package's failure is logged once.
      error.mockClear();
      const leaked = randomUUID();
      const leaking = connectionOf(WORDS);
      hooksFor(WORDS, {
        health: () => Promise.reject(new Error(`the health probe lost ${leaked} as ${leaking.password as string}`)),
      });
      const scrubbed = await drive(leaking, "agent", "operations", [
        callsTool("inspect_operations", { kind: "health" }, "call_health"),
        answersProse("No report."),
      ]);
      const heard = transcriptOf(scrubbed.turns);
      expect(heard).toContain(PROVIDER_TEXT_WITHHELD);
      for (const words of [leaked, leaking.password as string]) {
        expect(heard).not.toContain(words);
        expect(JSON.stringify(scrubbed.events)).not.toContain(words);
      }
      expect(linesOf(error, "A provider package's health failed")).toHaveLength(1);

      // The package's open fails: the reading is answered by the record as a failed open, before its call is sent, and
      // logged under the reading's route, as the walk's open before it is under the walk's.
      error.mockClear();
      const signIn = randomUUID();
      const failing = hooksFor(READS, {
        open: () => Promise.reject(new Error(`the package could not sign in ${signIn}`)),
      });
      const unopened = await drive(connectionOf(READS), "agent", "operations", [
        callsTool("inspect_operations", { kind: "health" }, "call_health"),
        answersProse("No report."),
      ]);
      expect(failing.filter((call) => call === "health")).toEqual([]);
      // A failed open is the environment's, as a legacy reading's acquisition that cannot connect is: the drive ends.
      const failed = unopened.outcome?.kind === "failed" ? unopened.outcome.error : undefined;
      expect(failed).toBeInstanceOf(ConnectionError);
      expect((failed as Error).message).toStartWith("The provider package's open failed (");
      expect((failed as Error).message).not.toContain(signIn);
      expect(JSON.stringify(unopened.events)).not.toContain(signIn);
      expect(transcriptOf(unopened.turns)).not.toContain(signIn);
      const readingOpens = linesOf(error, "A provider package's open failed").filter(
        ([, , context]) => (context as { route?: unknown } | undefined)?.route === "agent/inspect_operations",
      );
      expect(readingOpens).toHaveLength(1);

      // An agent credential the row's grant does not take: refused by name before the package opens, for the walk and
      // the reading alike.
      const seen = hooksFor(READS);
      const credentialed = connectionOf(READS, { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() });
      const run = await drive(credentialed, "agent", "operations", [
        callsTool("inspect_operations", { kind: "health" }, "call_health"),
        answersProse("No report."),
      ]);
      expect(seen).toEqual([]);
      expect(run.events).toContainEqual(
        expect.objectContaining({ kind: "context-unavailable", profileReasonCode: "AGENT_CREDENTIAL_UNRESOLVABLE" }),
      );
      expect(finishedOf(run.events)).toMatchObject({ status: "failed", reason: "agent-credential-unusable" });
    } finally {
      error.mockRestore();
    }
  });

  test("an agent-mode data-analysis run opens with the hand-over consented on a package SQL engine", async () => {
    // The start route's reading: the workflow opens on the engine, from the variant that may hand its answer over.
    const availability = workflowAvailability(
      "agent",
      "data-analysis",
      servedEngineRecord(SQL_ARM),
      servedAvailabilityTables(),
    );
    expect(availability).toMatchObject({ open: true, variant: { canAutoExecute: true } });
    for (const autoExecute of [true, false]) {
      hooksFor(SQL_ARM, { execute: sqlArmAnswer, functions: sqlArmFunctions() });
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before cleared.
      const run = await drive(
        connectionOf(SQL_ARM),
        "agent",
        "data-analysis",
        [reportCitingWhatWasOffered("The engine holds two collections.")],
        undefined,
        undefined,
        undefined,
        autoExecute,
      );

      // The run opens and reaches its model: no refusal of the engine before its first turn.
      expect(run.thrown, `${autoExecute}`).toBeUndefined();
      expect(createAgentModel, `${autoExecute}`).toHaveBeenCalledTimes(1);
      expect(run.turns.length, `${autoExecute}`).toBeGreaterThan(0);
      expect(finishedOf(run.events).reason, `${autoExecute}`).not.toBe("engine-unsupported");
      // The model is told the hand-over is on exactly where the run was opened with it consented.
      expect(promptText(run.turns[0] as Turn).includes("AUTO-EXECUTE IS ON for this run"), `${autoExecute}`).toBe(
        autoExecute,
      );
      createAgentModel.mockClear();
    }
  });

  test("an agent-mode run on a package SQL engine reads its catalog through its declared composer, on its read-only statement session, as composed", async () => {
    const budgets = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;
    const executes: { request: ExecuteRequest; policy: OpenContext["policy"] | undefined }[] = [];
    const opened = new Map<string, OpenContext["policy"]>();
    const folded: unknown[] = [];
    const sqlArmHooks = (composer?: (kind: string) => (...args: unknown[]) => unknown) => ({
      open: (ctx: OpenContext) => {
        const handle = { session: randomUUID() };
        opened.set(handle.session, ctx.policy);
        return Promise.resolve({ handle });
      },
      execute: (request: ExecuteRequest, _ctx: CallContext, handle: unknown) => {
        executes.push({ request, policy: opened.get((handle as { session: string }).session) });
        return sqlArmAnswer();
      },
      functions: {
        ...sqlArmFunctions(composer),
        declaredSchema: (schema: unknown) => {
          folded.push(schema);
          return (schema as string).toLowerCase();
        },
      },
    });
    const schemaRead = callsTool("inspect_schema", { kind: "columns", schema: "MAIN" }, "call_schema");
    const seen = hooksFor(SQL_ARM, sqlArmHooks());
    const run = await drive(connectionOf(SQL_ARM), "agent", "investigation", [
      schemaRead,
      reportCitingWhatWasOffered("The engine holds one table."),
    ]);

    expect(run.thrown).toBeUndefined();
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    // The composer wrote the read with the literal writer the engine's declared SQL writing names, and the selector's
    // schema the policy target declares is its fold.
    expect(seen.filter((call) => call === "catalogColumns" || call === "declaredSchema")).toEqual([
      "catalogColumns",
      "declaredSchema",
    ]);
    expect(folded).toEqual(["MAIN"]);
    // Sent exactly as composed, as a read-only execute under the investigation's budget, on the read-only statement
    // session; the walk read the tree on the read-only metadata session.
    expect(executes).toEqual([
      {
        request: {
          statement: "SELECT name, detail FROM acme_columns WHERE schema_name = 'MAIN'",
          page: { limit: budgets.maxResultRows + 1, offset: 0 },
          readOnly: { budget: { maxRows: budgets.maxResultRows, maxBytes: budgets.maxResultBytes } },
        },
        policy: expect.objectContaining({ readOnly: true, sendsStatements: true }),
      },
    ]);
    expect([...opened.values()]).toEqual([
      expect.objectContaining({ readOnly: true, sendsStatements: false }),
      expect.objectContaining({ readOnly: true, sendsStatements: true }),
    ]);
    expect(run.events).toContainEqual(
      expect.objectContaining({
        kind: "tool-completed",
        artifact: expect.objectContaining({ operationId: "sql.query.read" }),
      }),
    );
    for (const recorder of [built, recorded]) expect(recorder).not.toHaveBeenCalled();

    // A selector the composer refuses with a composed SQL deny code is the model's invalid input, carrying the code, and
    // nothing is sent.
    executes.length = 0;
    const refusing = hooksFor(
      SQL_ARM,
      sqlArmHooks(() => () => {
        throw Object.assign(new Error("no schemas here"), { reasonCode: "SELECTOR_UNSUPPORTED_BY_DIALECT" });
      }),
    );
    const refused = await drive(connectionOf(SQL_ARM), "agent", "investigation", [
      schemaRead,
      reportCitingWhatWasOffered("The engine holds two collections."),
    ]);
    expect(refused.thrown).toBeUndefined();
    expect(refusing).not.toContain("execute");
    expect(executes).toEqual([]);
    expect(refused.events).toContainEqual(
      expect.objectContaining({
        kind: "tool-refused",
        refusal: { class: "not-sent", reasonCode: "INVALID_TOOL_INPUT", detail: "SELECTOR_UNSUPPORTED_BY_DIALECT" },
      }),
    );
    expect(transcriptOf(refused.turns)).toContain("SELECTOR_UNSUPPORTED_BY_DIALECT");

    // A composer that throws anything else ends the run failed in Studio's sentence, naming the engine and the slot,
    // its words reaching neither the ledger, the model nor the log.
    const marker = randomUUID();
    const throwing = hooksFor(
      SQL_ARM,
      sqlArmHooks(() => () => {
        throw new Error(`the composer lost ${marker}`);
      }),
    );
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const failed = await drive(connectionOf(SQL_ARM), "agent", "investigation", [
        schemaRead,
        reportCitingWhatWasOffered("The engine holds two collections."),
      ]);
      expect(throwing).not.toContain("execute");
      expect(failed.thrown).toBeUndefined();
      const thrown = failed.outcome?.kind === "failed" ? failed.outcome.error : undefined;
      expect(thrown).toBeInstanceOf(PackageFunctionError);
      expect((thrown as Error).message).toBe(
        `The function the provider package engine "${SQL_ARM}" names for its catalog read of columns threw, so Studio composed nothing from it.`,
      );
      expect(finishedOf(failed.events)).toMatchObject({ status: "failed", reason: "internal" });
      expect(JSON.stringify(failed.events)).not.toContain(marker);
      expect(transcriptOf(failed.turns)).not.toContain(marker);
      expect(JSON.stringify(error.mock.calls)).not.toContain(marker);
    } finally {
      error.mockRestore();
    }
  });

  test("a plan-mode run on a package SQL engine that states a capture grounds on its composed catalog read through its read-only statement session, and a builder whose answer is refused ends the run failed in Studio's sentence with no inventory recorded", async () => {
    const executes: { request: ExecuteRequest; policy: OpenContext["policy"] | undefined }[] = [];
    const opened = new Map<string, OpenContext["policy"]>();
    const handedRows: CatalogRows[] = [];
    const captureHooks = (build: (rows: CatalogRows, kindOf: (word: unknown) => string | undefined) => unknown) => ({
      open: (ctx: OpenContext) => {
        const handle = { session: randomUUID() };
        opened.set(handle.session, ctx.policy);
        return Promise.resolve({ handle });
      },
      execute: (request: ExecuteRequest, _ctx: CallContext, handle: unknown) => {
        executes.push({ request, policy: opened.get((handle as { session: string }).session) });
        return sqlArmAnswer();
      },
      functions: {
        ...sqlArmFunctions(),
        captureBuild: (...args: unknown[]) => build(args[0] as CatalogRows, args[1] as (word: unknown) => string),
      },
    });

    // The builder folds each columns row into a table of the word `base`'s kind.
    const seen = hooksFor(
      SQL_CAPTURE,
      captureHooks((rows, kindOf) => {
        handedRows.push(rows);
        const tables: TableIndex = new Map();
        for (const row of rows.get("columns") ?? []) {
          tables.set(String(row.name), { ...emptyTable(String(row.name)), kind: kindOf("base") });
        }
        return tables;
      }),
    );
    const run = await drive(connectionOf(SQL_CAPTURE), "planning", "investigation", [
      answersProse("No plan."),
      answersProse("No plan."),
    ]);

    expect(run.thrown).toBeUndefined();
    expect(finishedOf(run.events)).toMatchObject({ status: "succeeded" });
    expect(seen.filter((call) => call === "captureBuild")).toEqual(["captureBuild"]);
    expect([...(handedRows[0] ?? new Map())]).toEqual([["columns", [{ name: "orders", detail: "id int" }]]]);
    const captured = run.events.find((event) => event.kind === "context-captured");
    expect(captured).toMatchObject({ tableCount: 1 });
    expect(JSON.stringify(captured)).toContain('"kind":"collection"');
    expect(JSON.stringify(captured)).not.toContain("provider-inventory");
    // The capture's read went first, composed, on the read-only statement session; the tree was never read.
    expect(executes[0]?.request.statement).toBe("SELECT name, detail FROM acme_columns WHERE schema_name = 'main'");
    for (const { policy } of executes) {
      expect(policy).toEqual(expect.objectContaining({ readOnly: true, sendsStatements: true }));
    }
    expect(seen).not.toContain("tree");

    // A builder whose answer is refused ends the run failed in Studio's sentence, no inventory recorded, and nothing of
    // its answer reaches the ledger, the model or the log.
    const marker = randomUUID();
    hooksFor(
      SQL_CAPTURE,
      captureHooks(() => new Map([["orders", { ...emptyTable(`orders ${marker}`) }]])),
    );
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const failed = await drive(connectionOf(SQL_CAPTURE), "planning", "investigation", [
        answersProse("No plan."),
        answersProse("No plan."),
      ]);
      expect(failed.thrown).toBeUndefined();
      const thrown = failed.outcome?.kind === "failed" ? failed.outcome.error : undefined;
      expect(thrown).toBeInstanceOf(PackageFunctionError);
      expect((thrown as Error).message).toBe(
        `The function the provider package engine "${SQL_CAPTURE}" names for its catalog capture answered a value of another form than its slot's, so Studio composed nothing from it.`,
      );
      expect(finishedOf(failed.events)).toMatchObject({ status: "failed", reason: "internal" });
      expect(failed.events.some((event) => event.kind === "context-captured")).toBe(false);
      expect(JSON.stringify(failed.events)).not.toContain(marker);
      expect(transcriptOf(failed.turns)).not.toContain(marker);
      expect(JSON.stringify(error.mock.calls)).not.toContain(marker);
    } finally {
      error.mockRestore();
    }
  });

  test("a package's declared planning rules are said to a plan run, and relations false withholds the relations block", async () => {
    const contract = "Produce ONE runnable statement";
    // The relations block of agent mode's grounding, fenced under its label.
    const relationsBlock = "schema relations";
    const agentRun = (engine: string) => {
      hooksFor(engine, { functions: sqlArmFunctions(), execute: () => sqlArmAnswer() });
      return drive(connectionOf(engine), "agent", "investigation", [
        reportCitingWhatWasOffered("The engine holds one collection."),
      ]);
    };
    const planRun = (engine: string) => {
      hooksFor(engine, { functions: sqlArmFunctions(), execute: () => sqlArmAnswer() });
      return drive(connectionOf(engine), "planning", "investigation", [
        answersProse("No plan."),
        answersProse("No plan."),
      ]);
    };

    // Vacuity: an engine that states no planning is told its family's grounding, a relations block in agent mode
    // among it, and none of the rules.
    const familyPlan = await planRun(SQL_ARM);
    expect(finishedOf(familyPlan.events)).toMatchObject({ status: "succeeded" });
    expect(transcriptOf(familyPlan.turns)).toContain(contract);
    for (const rule of SQL_PLANNING_RULES) expect(transcriptOf(familyPlan.turns)).not.toContain(rule);
    const familyAgent = await agentRun(SQL_ARM);
    expect(familyAgent.turns.length).toBeGreaterThan(0);
    expect(promptText(familyAgent.turns[0] as Turn)).toContain(relationsBlock);

    // A plan run is told each rule after the statement contract's opening sentence, in order.
    const plan = await planRun(SQL_PLANNING);
    expect(finishedOf(plan.events)).toMatchObject({ status: "succeeded" });
    const planText = promptText(plan.turns[0] as Turn);
    const at = SQL_PLANNING_RULES.map((rule) => planText.indexOf(rule));
    expect(at.every((index) => index > planText.indexOf(contract))).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));

    // An agent run is grounded in the inventory and shown no relations block, as the legacy overlay's relations false.
    const agent = await agentRun(SQL_PLANNING);
    expect(agent.turns.length).toBeGreaterThan(0);
    const agentText = promptText(agent.turns[0] as Turn);
    expect(agentText).toContain("schema inventory");
    expect(agentText).not.toContain(relationsBlock);
  });

  test("an agent-mode run whose package refuses its read-only session under a deny code, on rows that grant no words of its own, ends before its first model turn with that code's reason and repair sentence, and as an unsupported engine where the refusal states none", async () => {
    /**
     * The run reason and a phrase of the repair sentence each code is answered with: the rows a legacy provider raising
     * the code is answered with (tests/isolated/agent-runtime.test.ts "records %s as %s", and the advice sentences
     * tests/unit/lib/agent/context-snapshot.test.ts pins). Total over the SDK's set, so a code added to it has a row.
     */
    const EXPECTED: Readonly<Record<ProviderProfileDenyCode | "PROFILE_UNSUPPORTED_BY_PROVIDER", [string, string]>> = {
      PROFILE_UNSUPPORTED_TARGET: ["profile-target-unsupported", "but not against this target"],
      PROFILE_PRIVILEGES_TOO_BROAD: ["agent-principal-refused", "Connect with a least-privilege credential"],
      PROFILE_PRIVILEGES_TOO_NARROW: ["agent-principal-underprivileged", "Grant that credential the missing privilege"],
      PROFILE_SERVER_UNENFORCED: ["server-authorization-off", "Turn on the server's authorization"],
      PROFILE_UNSUPPORTED_BY_PROVIDER: ["engine-unsupported", "implements no read-only statement path"],
    };
    const phrases = Object.values(EXPECTED).map(([, phrase]) => phrase);
    // The declared-language engine, whose grounding opens its read-only statement session, and the SQL arm engine,
    // whose composed catalog reads open its read-only metadata session.
    for (const [engine, language, sendsStatements] of [
      [LANG, LANGUAGE_DATA.name, true],
      [SQL_ARM, undefined, false],
    ] as const) {
      for (const reasonCode of [...PROVIDER_PROFILE_DENY_CODES, undefined]) {
        const code = reasonCode ?? "PROFILE_UNSUPPORTED_BY_PROVIDER";
        const [reason, phrase] = EXPECTED[code];
        const label = `${engine} ${code}`;
        const words = `refused ${randomUUID()}`;
        const seen = hooksFor(engine, {
          open: () =>
            Promise.reject(
              providerError("execution-profile", {
                message: words,
                ...(reasonCode === undefined ? {} : { reasonCode }),
              }),
            ),
          functions: engine === SQL_ARM ? sqlArmFunctions() : undefined,
        });
        const error = spyOn(logger, "error").mockImplementation(() => undefined);
        let run: Driven;
        let opens: number;
        try {
          // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before cleared.
          run = await drive(
            connectionOf(engine),
            "agent",
            "investigation",
            [answersProse("No report.")],
            undefined,
            language,
            undefined,
            engine === SQL_ARM ? true : undefined,
          );
          opens = linesOf(error, "A provider package's open failed").length;
        } finally {
          error.mockRestore();
        }

        // The drive fails with the stated code before its first model turn; only the package's open was called, under
        // the read-only policy.
        expect(run.outcome?.kind, label).toBe("failed");
        const failed = run.outcome?.kind === "failed" ? run.outcome.error : undefined;
        expect(failed, label).toBeInstanceOf(ExecutionProfileError);
        expect(failed, label).not.toBeInstanceOf(StudioProfileRefusal);
        expect((failed as ExecutionProfileError).reasonCode, label).toBe(code);
        expect(run.turns, label).toEqual([]);
        expect(seen, label).toEqual(["open"]);
        expect(policies, label).toEqual([expect.objectContaining({ readOnly: true, sendsStatements })]);

        // One unavailable grounding naming the code, whose repair sentence is that code's and no other code's.
        const unavailable = run.events.filter((event) => event.kind === "context-unavailable");
        expect(unavailable, label).toEqual([
          expect.objectContaining({ reasonCode: "CATALOG_READ_REFUSED", profileReasonCode: code }),
        ]);
        const detail = String((unavailable[0] as { detail?: unknown }).detail);
        for (const other of phrases) expect(detail.includes(other), `${label} ${other}`).toBe(other === phrase);
        expect(finishedOf(run.events), label).toMatchObject({ status: "failed", reason });

        // The package's words reach no event and no prompt, its ending records no sentence of the package's, and its
        // failure is logged once as the package's.
        expect(JSON.stringify(run.events).includes(words), label).toBe(false);
        expect("packageSentence" in finishedOf(run.events), label).toBe(false);
        expect(transcriptOf(run.turns).includes(words), label).toBe(false);
        expect(opens, label).toBe(1);
        policies.length = 0;
      }
    }
  });

  test("an agent-mode run whose package refuses its read-only session on a row granting its words ends with the package's sentence on its ending and nowhere else", async () => {
    expect(servedEngineRecord(LANG_WORDS).grants.ownWords).toBe("scrubbed");
    /** The reason each code is recorded as, total over the SDK's set and the code a refusal stating none is answered. */
    const REASON: Readonly<Record<ProviderProfileDenyCode | "PROFILE_UNSUPPORTED_BY_PROVIDER", string>> = {
      PROFILE_UNSUPPORTED_TARGET: "profile-target-unsupported",
      PROFILE_PRIVILEGES_TOO_BROAD: "agent-principal-refused",
      PROFILE_PRIVILEGES_TOO_NARROW: "agent-principal-underprivileged",
      PROFILE_SERVER_UNENFORCED: "server-authorization-off",
      PROFILE_UNSUPPORTED_BY_PROVIDER: "engine-unsupported",
    };

    /** Drives an agent-mode run on `on` whose package refuses its open with `words` under `reasonCode`. */
    async function refusedRun(
      on: EngineConnection,
      words: string,
      reasonCode: ProviderProfileDenyCode | undefined,
    ): Promise<{ run: Driven; opens: number }> {
      hooksFor(LANG_WORDS, {
        open: () =>
          Promise.reject(
            providerError("execution-profile", {
              message: words,
              ...(reasonCode === undefined ? {} : { reasonCode }),
            }),
          ),
      });
      const error = spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        const run = await drive(
          on,
          "agent",
          "investigation",
          [answersProse("No report.")],
          undefined,
          LANG_WORDS_DATA.name,
        );
        return { run, opens: linesOf(error, "A provider package's open failed").length };
      } finally {
        error.mockRestore();
        policies.length = 0;
      }
    }

    for (const reasonCode of [...PROVIDER_PROFILE_DENY_CODES, undefined]) {
      const code = reasonCode ?? "PROFILE_UNSUPPORTED_BY_PROVIDER";
      const words = `The read-only profile needs a setting this server lacks ${randomUUID()}.`;
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before cleared.
      const { run, opens } = await refusedRun(connectionOf(LANG_WORDS), words, reasonCode);

      expect(run.turns, code).toEqual([]);
      expect(finishedOf(run.events), code).toMatchObject({
        status: "failed",
        reason: REASON[code],
        packageSentence: words,
      });
      // The ending is the one event that holds the words, and no prompt holds them.
      const unavailable = run.events.find((event) => event.kind === "context-unavailable");
      expect(unavailable, code).toEqual(expect.objectContaining({ profileReasonCode: code }));
      expect(JSON.stringify(unavailable).includes(words), code).toBe(false);
      expect(JSON.stringify(run.events).split(words).length - 1, code).toBe(1);
      expect(transcriptOf(run.turns).includes(words), code).toBe(false);
      expect(opens, code).toBe(1);

      // The rail folds the sentence beside the reason and describes the run by the reason's heading, never by the
      // sentence the same ending reads without the package's words: each reason the drive records has a heading.
      const timeline = foldLedgerEntries(run.events.map((event): AgentLedgerEntry => ({ kind: "event", event })));
      expect(timeline.packageRefusal, code).toBe(words);
      const unspoken = foldLedgerEntries(
        run.events.map(
          (event): AgentLedgerEntry => ({
            kind: "event",
            event: event.kind === "run-finished" ? { ...event, packageSentence: undefined } : event,
          }),
        ),
      );
      expect(unspoken.packageRefusal, code).toBeNull();
      expect(describeRunFailure(timeline), code).not.toBeNull();
      expect(describeRunFailure(timeline), code).not.toBe(describeRunFailure(unspoken));
    }

    // Words holding a credential of the run's connection are recorded as the scrub's marker: the connection's own
    // password, the seed's agent password, and the connection's own password on a connection that states an agent
    // credential, whose read-only session opens as the agent.
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    const plain = connectionOf(LANG_WORDS);
    const asAgent = connectionOf(LANG_WORDS, agent);
    for (const [label, on, secret] of [
      ["the connection's password", plain, plain.password as string],
      ["the agent password", asAgent, agent.agentPassword],
      ["the connection's password beside an agent credential", asAgent, asAgent.password as string],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time, each reading the recorders the one before cleared.
      const { run } = await refusedRun(on, `refused as ${secret}`, "PROFILE_PRIVILEGES_TOO_BROAD");
      expect(finishedOf(run.events), label).toMatchObject({
        reason: "agent-principal-refused",
        packageSentence: PROVIDER_TEXT_WITHHELD,
      });
      expect(JSON.stringify(run.events).includes(secret), label).toBe(false);
      expect(
        foldLedgerEntries(run.events.map((event): AgentLedgerEntry => ({ kind: "event", event }))).packageRefusal,
        label,
      ).toBe(PROVIDER_TEXT_WITHHELD);
    }
  });
});

/**
 * A plan run's draft on an engine whose statements are not SQL is read by the request check the engine's provider
 * package states (#3379), on Studio's server, and the `plan-statement-drafted` event records the verdict: the editor's
 * reader where the engine's statement language row has one, else the agent request rules its language states, else no
 * check at all. A SQL engine's draft is recorded as before, and reading a draft executes nothing: the only package call
 * a draft adds to its run is one call of the check's reader with the draft's text.
 *
 * Each run is a real `runInvestigation` in planning mode, grounded as the drive grounds it, on a package written into a
 * scratch providers directory and admitted by Studio's boot admission (tests/helpers/package-session-fixture.ts), each
 * function calling the hook a case sets; the ledger is a local world in a scratch directory and the model a scripted
 * transport (tests/isolated/fixtures/agent-scripted-model.ts). Every sentence, marker and password is generated at run
 * time, paths are built with `path.join`, no file mode, link or line ending is read, and no case awaits a timer, so the
 * three platforms take the same steps.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConfirmationReading, TreeRequest } from "@libredb/provider-sdk/calls";
import type { AgentRequestTextForm, ObjectModel, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { createLocalWorld } from "@workflow/world-local";
import { persistedRunFacts, workflowAvailability } from "@/lib/agent/agent-manifest";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { PLAN_NO_STATEMENT_MARKER } from "@/lib/agent/plan-draft";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { type AgentToolResources, runInvestigation } from "@/lib/agent/investigation";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import type { AgentRunEvent } from "@/lib/agent/types";
import { readOnlyMetadataSession, readOnlyStatementSession } from "@/lib/api/editor-provider";
import { clearProviderCache } from "@/lib/db/factory";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { type EngineConnection, forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { CONSOLE_ROUTE_DATA, CONSOLE_ROUTE_MONACO_ID } from "../helpers/console-route-engine";
import { acmetextData } from "../helpers/declared-agent-language";
import {
  admittedManifest,
  declaredLanguageSha256,
  type EditableEngine,
  withStatementLanguageData,
} from "../helpers/package-catalog";
import { admitSessionPackages, declaredGrammarSha256, setHooks } from "../helpers/package-session-fixture";
import {
  DROP_CONFIRMATION,
  namingConfirmationReader,
  PLANTED_CONFIRMATION_FUNCTION,
  PLANTED_CONFIRMATION_LANGUAGE,
} from "../helpers/planted-confirmation-readers";
import { readAcmeText } from "../helpers/planted-request-readers";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { answersProse, modelOver, scriptedModel } from "./fixtures/agent-scripted-model";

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

/** `engine` stating the tree's object model and `alias` as its fence alias. */
const withModel = (engine: EditableEngine, alias: string) => {
  (engine as Record<string, unknown>).objects = structuredClone(TREE_MODEL);
  engine.editor.fenceAliases = [alias];
};

/** `engine` with the tree's model, a dialect and a console of its own: statements that are not SQL. */
const withOwnDialect = (engine: EditableEngine, id: string, alias: string) => {
  withModel(engine, alias);
  engine.editor.dialect = { name: `${id}x`, withholdsSqlExport: true };
  engine.editor.language = {
    queryLanguage: "json",
    monacoId: CONSOLE_ROUTE_MONACO_ID,
    accent: "border-hue-teal/40",
    consoleData: structuredClone(CONSOLE_ROUTE_DATA),
  };
};

/** An engine whose statement language row has an editor reader: the package's own confirmation reader. */
const EDITOR = "acmedrafteditor";
const EDITOR_ALIAS = "acmedrafteditorql";
const editEditor = (engine: EditableEngine) => {
  withOwnDialect(engine, EDITOR, EDITOR_ALIAS);
  namingConfirmationReader(engine, DROP_CONFIRMATION);
};

/** An engine whose row has no editor reader and whose language states agent request rules, read by `readAcmeText`. */
const AGENT = "acmedraftagent";
const AGENT_ALIAS = "acmedraftagentql";
const AGENT_DATA = acmetextData("acmedraftagenttext", "run_acmedraftagenttext_read");
const editAgent = (engine: EditableEngine) => {
  withOwnDialect(engine, AGENT, AGENT_ALIAS);
  (engine as Record<string, unknown>).agent = { statementLanguage: AGENT_DATA.name };
  withStatementLanguageData(engine, AGENT_DATA as NonNullable<StatementLanguageData>);
};
/** The declared refusal `readAcmeText` answers by code for any text that is not `get <name>`. */
const NOT_A_GET = (() => {
  const form = AGENT_DATA.agent?.request as AgentRequestTextForm;
  const declared = form.readerRefusals?.answered.find((refusal) => refusal.code === "not-a-get");
  if (declared === undefined) throw new Error("the planted text form declares no not-a-get refusal");
  return declared;
})();

/** An engine whose statements are not SQL and which states no statement language data: no request check. */
const NONE = "acmedraftnone";
const NONE_ALIAS = "acmedraftnoneql";

/** An engine whose statements are SQL. */
const SQL = "acmedraftsql";
const SQL_ALIAS = "acmedraftsqlql";

/** A row that opens the engine for a caller whose file access is denied, the run's actor being no administrator. */
const ROW = { deniedFileAccessRefusal: null } as const;

const EDITOR_PACKAGE = { name: "acme-draft-editor", engine: EDITOR, offered: ["objects.tree"], edit: editEditor };
const AGENT_PACKAGE = { name: "acme-draft-agent", engine: AGENT, offered: ["objects.tree"], edit: editAgent };

const providers = scratchDirectory("studio-agent-plan-draft-request-check-");
const dataDirs: string[] = [];

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      EDITOR_PACKAGE,
      AGENT_PACKAGE,
      {
        name: "acme-draft-none",
        engine: NONE,
        offered: ["objects.tree"],
        edit: (engine) => withOwnDialect(engine, NONE, NONE_ALIAS),
      },
      {
        name: "acme-draft-sql",
        engine: SQL,
        offered: ["objects.tree"],
        edit: (engine) => withModel(engine, SQL_ALIAS),
      },
    ],
    {
      [EDITOR]: {
        ...ROW,
        grammarSha256: declaredGrammarSha256(EDITOR_PACKAGE),
        statementLanguage: PLANTED_CONFIRMATION_LANGUAGE,
        languageSha256: declaredLanguageSha256(admittedManifest(EDITOR, editEditor)),
        decidesAlone: true,
        readsSqlText: false,
      },
      [AGENT]: {
        ...ROW,
        agentExecution: true,
        readRootsRequired: false,
        statementLanguage: AGENT_DATA.name,
        languageSha256: declaredLanguageSha256(admittedManifest(AGENT, editAgent)),
      },
      [NONE]: ROW,
      [SQL]: ROW,
    },
  );
});

afterEach(async () => {
  forgetHeldSnapshots();
  await clearProviderCache();
});

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  forgetHostCore();
  removeScratch(providers);
  for (const dir of dataDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** The answer a tree hook gives each action: two collections in one folder. */
function answerOf(request: TreeRequest): unknown {
  switch (request.action) {
    case "containers":
      return { containers: [{ path: ["main"], name: "main", level: 0, isSessionDefault: true }] };
    case "count":
      return { counts: { collection: { count: 2 } } };
    case "list":
      return {
        objects: ["orders", "users"].map((name) => ({ path: [...request.container, name], name, kind: "collection" })),
      };
    case "describe":
      return { detail: { path: request.path, columns: [], indexes: [], foreignKeys: [] } };
    case "describeMany":
      return {
        details: ["orders", "users"].map((name) => ({
          path: [...request.container, name],
          columns: [{ name: "id", type: "int", nullable: false, isPrimary: true }],
          indexes: [],
          foreignKeys: [],
        })),
      };
  }
}

/** Every package call of one case, by the function's name, with the arguments of each reader call. */
interface Calls {
  readonly names: string[];
  readonly readerTexts: unknown[];
}

/**
 * Hooks for `engine`'s package recording every call by name: open, close and tree answer the grounding, execute
 * records itself and fails, and the two readers answer as a package's would. The editor's reader refuses a text that
 * starts with `refuse` in `refusal()`'s sentence and names nothing of any other; the agent request reader is
 * `readAcmeText`.
 */
function hooksFor(engine: string, refusal: () => string = () => "unused"): Calls {
  const calls: Calls = { names: [], readerTexts: [] };
  setHooks(engine, {
    open: () => {
      calls.names.push("open");
      return Promise.resolve({ handle: { session: randomUUID() } });
    },
    close: () => {
      calls.names.push("close");
      return Promise.resolve();
    },
    tree: (_handle: unknown, request: unknown) => {
      calls.names.push("tree");
      return Promise.resolve(answerOf(request as TreeRequest));
    },
    execute: () => {
      calls.names.push("execute");
      return Promise.reject(new Error("a plan draft was executed"));
    },
    [PLANTED_CONFIRMATION_FUNCTION]: (...args: unknown[]): ConfirmationReading => {
      calls.names.push("confirmationReader");
      calls.readerTexts.push(args[0]);
      const text = args[0] as string;
      return text.startsWith("refuse")
        ? { kind: "refusal", sentence: refusal() }
        : { kind: "operations", operations: [] };
    },
    readAcmeText: (...args: unknown[]) => {
      calls.names.push("readAcmeText");
      calls.readerTexts.push(args[0]);
      return readAcmeText(args[0] as string);
    },
  });
  return calls;
}

/** A connection of `engine` with its own id and a generated password. */
function connectionOf(engine: string): EngineConnection {
  return {
    id: `seed:${randomUUID()}`,
    name: "Acme",
    type: engine,
    host: "draft.local",
    password: randomUUID(),
    createdAt: new Date(0),
  };
}

/** A plan-mode investigation of `connection` driven to its end, closing with `closing`: its events. */
async function planRun(connection: EngineConnection, closing: string): Promise<readonly AgentRunEvent[]> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-plan-draft-request-check-"));
  dataDirs.push(dataDir);
  const store = new AgentRunStore({ world: createLocalWorld({ dataDir, recoverActiveRuns: false }) });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });
  const engine = servedEngineRecord(connection.type);
  const availability = workflowAvailability("planning", "investigation", engine, servedAvailabilityTables());
  if (!availability.open) throw new Error(`a planning investigation does not open on ${connection.type}`);
  const started = await service.start({
    mode: "planning",
    workflowType: "investigation",
    actor: { sessionId: "sess_1", role: "user" as const },
    connectionId: connection.id,
    ...persistedRunFacts("planning", "investigation", connection.type, availability),
    objective: "Which collections hold the orders?",
  });
  const { capabilities, labels } = agentEngineDeclarations(engine);
  const resources: AgentToolResources = {
    connection,
    capabilities,
    labels,
    registry: createCanonicalOperationRegistry(),
    scope: createTargetScope(connection.id),
    tracker,
    artifacts,
    deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.investigation.runDeadlineMs, () => 10_000),
    repairs: new AgentRepairLedger(),
    sessions: {
      metadataTree: async () => (await readOnlyMetadataSession({ role: "user" }, connection, engine)).tree,
      monitoring: async () => (await readOnlyMetadataSession({ role: "user" }, connection, engine)).monitoring,
      readOnlyStatements: () => readOnlyStatementSession({ role: "user" }, connection, engine),
      composedStatements: async () => (await readOnlyMetadataSession({ role: "user" }, connection, engine)).composed,
    },
  };
  const script = scriptedModel(answersProse(closing), answersProse(closing));
  await runInvestigation(started.runId, { service, model: await modelOver(script.fetch), resources });
  const view = await store.read(started.runId);
  if (!view) throw new Error(`run ${started.runId} has no ledger`);
  return view.record.events;
}

/** The closing prose of a run that drafts `draft` in a block tagged `alias`. */
const drafting = (alias: string, draft: string): string =>
  `Read the orders collection.\n\n\`\`\`${alias}\n${draft}\n\`\`\``;

/** The run's one drafted statement. */
function draftedOf(events: readonly AgentRunEvent[]) {
  const drafted = events.filter((event) => event.kind === "plan-statement-drafted");
  expect(drafted).toHaveLength(1);
  return drafted[0] as Extract<AgentRunEvent, { kind: "plan-statement-drafted" }>;
}

/** The run ended `succeeded`. */
function expectSucceeded(events: readonly AgentRunEvent[]): void {
  expect(events.at(-1)).toMatchObject({ kind: "run-finished", status: "succeeded" });
}

describe("a plan draft on a provider package's engine is read by its request check", () => {
  test("a draft the editor's reader refuses is recorded as refused, in the reader's sentence", async () => {
    const sentence = `Refused by the editor's reader ${randomUUID()}.`;
    hooksFor(EDITOR, () => sentence);
    const draft = `refuse ${randomUUID()}`;
    const events = await planRun(connectionOf(EDITOR), drafting(EDITOR_ALIAS, draft));

    expect(draftedOf(events)).toMatchObject({
      sql: draft,
      dialect: EDITOR,
      readOnly: false,
      guardApplicable: false,
      requestCheck: { rules: "editor", verdict: "refused", sentence },
    });
    expect(draftedOf(events).requestCheck).not.toHaveProperty("code");
    expectSucceeded(events);
  });

  test("a draft the editor's reader does not refuse is recorded as not refused", async () => {
    hooksFor(EDITOR);
    const events = await planRun(connectionOf(EDITOR), drafting(EDITOR_ALIAS, "get orders"));

    expect(draftedOf(events)).toMatchObject({
      sql: "get orders",
      readOnly: false,
      guardApplicable: false,
      requestCheck: { rules: "editor", verdict: "accepted" },
    });
    expectSucceeded(events);
  });

  test("a draft the agent request rules refuse is recorded as refused, in the declared sentence and code", async () => {
    hooksFor(AGENT);
    const events = await planRun(connectionOf(AGENT), drafting(AGENT_ALIAS, "scan orders"));

    expect(draftedOf(events)).toMatchObject({
      sql: "scan orders",
      readOnly: false,
      guardApplicable: false,
      requestCheck: { rules: "agent", verdict: "refused", code: "not-a-get", sentence: NOT_A_GET.sentence },
    });
    expectSucceeded(events);
  });

  test("a draft the agent request rules admit is recorded as not refused", async () => {
    hooksFor(AGENT);
    const events = await planRun(connectionOf(AGENT), drafting(AGENT_ALIAS, "get orders"));

    expect(draftedOf(events)).toMatchObject({
      sql: "get orders",
      requestCheck: { rules: "agent", verdict: "accepted" },
    });
    expectSucceeded(events);
  });

  // Passes before #3379 by design: the regression half, an engine with no check keeps today's record.
  test("an engine that states no request check keeps the unexamined record", async () => {
    hooksFor(NONE);
    const events = await planRun(connectionOf(NONE), drafting(NONE_ALIAS, "GET /orders"));
    const drafted = draftedOf(events);

    expect(drafted).toMatchObject({
      sql: "GET /orders",
      dialect: NONE,
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "not-applicable" },
    });
    expect(drafted).not.toHaveProperty("requestCheck");
    expectSucceeded(events);
  });

  // Passes before #3379 by design: the regression half, a SQL draft is recorded as it was.
  test("a SQL engine's draft is recorded exactly as before", async () => {
    hooksFor(SQL);
    const events = await planRun(connectionOf(SQL), drafting(SQL_ALIAS, "SELECT * FROM main.orders"));
    const { atMs: _atMs, ...drafted } = draftedOf(events) as Extract<
      AgentRunEvent,
      { kind: "plan-statement-drafted" }
    > & {
      atMs?: number;
    };

    expect(drafted).toEqual({
      kind: "plan-statement-drafted",
      sql: "SELECT * FROM main.orders",
      dialect: SQL,
      language: drafted.language,
      readOnly: true,
      guardApplicable: true,
      identifiers: { kind: "checked", unknownTables: [] },
    });
    expect(drafted).not.toHaveProperty("requestCheck");
    expectSucceeded(events);
  });

  test("reading a draft calls the check's reader once and nothing else of the package", async () => {
    for (const [engine, alias, draft] of [
      [EDITOR, EDITOR_ALIAS, `refuse ${randomUUID()}`],
      [AGENT, AGENT_ALIAS, "scan orders"],
    ] as const) {
      const control = hooksFor(engine);
      await planRun(connectionOf(engine), `${PLAN_NO_STATEMENT_MARKER} nothing in this request needs a statement.`);
      const drafted = hooksFor(engine);
      await planRun(connectionOf(engine), drafting(alias, draft));

      const reader = engine === EDITOR ? PLANTED_CONFIRMATION_FUNCTION : "readAcmeText";
      expect(control.names).not.toContain(reader);
      expect(drafted.names.filter((name) => name !== reader)).toEqual(control.names);
      expect(drafted.names.filter((name) => name === reader)).toEqual([reader]);
      expect(drafted.readerTexts).toEqual([draft]);
      expect(drafted.names).not.toContain("execute");
      expect(control.names).not.toContain("execute");
      expect(drafted.names.filter((name) => name === "open")).toEqual(["open"]);
    }
  });

  test("a refusal sentence holding the connection's secret is withheld", async () => {
    const connection = connectionOf(EDITOR);
    const secret = connection.password as string;
    hooksFor(EDITOR, () => `The reader saw ${secret} and refused.`);
    const events = await planRun(connection, drafting(EDITOR_ALIAS, `refuse ${randomUUID()}`));

    expect(draftedOf(events).requestCheck).toEqual({
      rules: "editor",
      verdict: "refused",
      sentence: PROVIDER_TEXT_WITHHELD,
    });
    expect(JSON.stringify(events)).not.toContain(secret);
  });
});

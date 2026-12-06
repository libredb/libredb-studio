/**
 * An agent run's grounding on an engine an admitted provider package serves: the run's context is built as the drive
 * builds it (`agentEngineDeclarations` for its engine facts, `sessions.metadataTree` over the real
 * `readOnlyMetadataSession` for its tree), and the grounding walk reads the package's objects through the host core's
 * tree facade on the record's read-only metadata session, opened once through the package's own `open` under the
 * read-only policy that sends no statement in the provider factory's real profiled cache. The run's acquirer, which
 * opens a legacy provider only, fails the case if called. A sentence the package wrote reaches the run only as its
 * record grants the package its words; a failure of its open or of its tree read is answered by the record and logged
 * once; a Studio error is Studio's own; a seed's agent credential is what the package's open is handed, and one the
 * engine's grant does not take is refused by name before the package opens; and a
 * statement-sending run grounds on its read-only statement session (`sessions.readOnlyStatements` over the real
 * `readOnlyStatementSession`), whose opener refuses by name, before the package opens, a package that takes no
 * read-only execute.
 *
 * A package engine whose object model names an address name list is grounded on its objects' addresses written by
 * that list's spelling, and one naming none on the dotted segments.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), each function calling the hook a case sets; the ledger is a local world in
 * a scratch directory and the model a scripted transport (tests/isolated/fixtures/agent-scripted-model.ts). Paths are
 * built with `path.join`, no file mode, link or line ending is read, and no case awaits a timer.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OpenContext, TreeRequest } from "@libredb/provider-sdk/calls";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { createLocalWorld } from "@workflow/world-local";
import { persistedRunFacts } from "@/lib/agent/agent-manifest";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { type AgentToolResources, runInvestigation } from "@/lib/agent/investigation";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import type { AgentRunEvent, AgentRunMode, AgentRunWorkflowType } from "@/lib/agent/types";
import { readOnlyMetadataSession, readOnlyStatementSession } from "@/lib/api/editor-provider";
import { StudioProfileRefusal } from "@/lib/db/errors";
import { clearProviderCache } from "@/lib/db/factory";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { PACKAGE_SENTENCE_WITHHELD } from "@/lib/db/operations/provider-text";
import { type EngineConnection, forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { type EditableEngine, plantedAgentCredential } from "../helpers/package-catalog";
import { CONSOLE_ROUTE_DATA, CONSOLE_ROUTE_MONACO_ID } from "../helpers/console-route-engine";
import { admitSessionPackages, setHooks } from "../helpers/package-session-fixture";
import { statementCompletion, statementTokenizer } from "../helpers/planted-completions";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { answersProse, modelOver, promptText, scriptedModel } from "./fixtures/agent-scripted-model";
import { workflowAvailability } from "../helpers/bundled-agent-registry";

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
      hasSource: false,
      sourceLanguage: null,
      hasColumns: true,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      enumeratedBy: null,
      countIsListing: false,
      machineNames: null,
      group: null,
    },
  ],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
};

/** A package offering the tree, whose row grants no words; one whose row grants its words; one offering no tree. */
const TREE = "acmeagenttree";
const WORDS = "acmeagentwords";
const BARE = "acmeagentbare";
/** A package offering the tree whose row grants an agent credential of a user and a password together. */
const PAIR = "acmeagentpairtree";
const PAIR_FORM = plantedAgentCredential("pair");
/** The fence alias TREE's declaration states, a tag no engine of Studio's uses. */
const TREE_ALIAS = "acmeagenttreeql";
const withModel = (engine: EditableEngine) => {
  (engine as Record<string, unknown>).objects = structuredClone(TREE_MODEL);
};
const withModelAndAlias = (engine: EditableEngine) => {
  withModel(engine);
  engine.editor.fenceAliases = [TREE_ALIAS];
};
/**
 * A package offering the tree whose engine states a dialect of its own and a console under its own Monaco id, neither
 * of which Studio's bundled registries hold, and the fence alias that tags its blocks.
 */
const OWN = "acmeagentowndialect";
const OWN_ALIAS = "acmeagentownql";
const withOwnDialect = (engine: EditableEngine) => {
  withModel(engine);
  engine.editor.fenceAliases = [OWN_ALIAS];
  engine.editor.dialect = {
    name: `${OWN}x`,
    offersColumnProfiling: false,
    offersCodeGeneration: false,
    offersCountQuery: false,
    offersSqlExport: false,
    historyMask: null,
    generators: null,
  };
  engine.editor.language = {
    queryLanguage: "json",
    monacoId: CONSOLE_ROUTE_MONACO_ID,
    accent: "border-hue-teal/40",
    console: true,
    consoleData: structuredClone(CONSOLE_ROUTE_DATA),
  };
};
/**
 * A package offering the tree whose engine names its address name list: a dialect of its own and a language of its
 * own stating the planted statement tokenizer and a completion table whose list over `collection` writes every segment
 * between brackets with `]]` for a `]`, joined by `::`. Its id is generated at run time.
 */
const SPELLED = `acmeagentspelled${randomUUID().slice(0, 8)}`;
const withSpelling = (engine: EditableEngine) => {
  engine.editor.dialect = {
    name: `${SPELLED}x`,
    offersColumnProfiling: false,
    offersCodeGeneration: false,
    offersCountQuery: false,
    offersSqlExport: false,
    historyMask: null,
    generators: null,
  };
  (engine as Record<string, unknown>).objects = { ...structuredClone(TREE_MODEL), addressNameList: "collections" };
  const planted = statementCompletion();
  const nameLists = [
    {
      name: "collections",
      objectKinds: ["collection"],
      segments: "all",
      join: "::",
      quote: { open: "[", close: "]", escapes: [{ of: "]", as: "]]" }] },
      label: "inserted",
      kind: "class",
    },
  ];
  const positions = planted.positions
    ?.slice(0, 1)
    .map((position) => ({ ...position, offers: [{ names: "collections" }] }));
  const completion = { ...planted, nameLists, positions };
  Object.assign(engine.editor.language as Record<string, unknown>, {
    queryLanguage: "json",
    monacoId: "acme-agent-spelled",
    tokenizerData: statementTokenizer(),
    completionData: completion,
  });
};
/** A row that opens the engine for a caller whose file access is denied, the run's actor being no administrator. */
const ROW = { deniedFileAccessRefusal: null } as const;
const providers = scratchDirectory("studio-agent-package-grounding-");
const dataDirs: string[] = [];

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      { name: "acme-agent-tree", engine: TREE, offered: ["objects.tree"], edit: withModelAndAlias },
      { name: "acme-agent-words", engine: WORDS, offered: ["objects.tree"], edit: withModel },
      // States a model and offers no tree: its session answers no tree read.
      { name: "acme-agent-bare", engine: BARE, edit: withModel },
      { name: "acme-agent-own-dialect", engine: OWN, offered: ["objects.tree"], edit: withOwnDialect },
      { name: "acme-agent-spelled", engine: SPELLED, offered: ["objects.tree"], edit: withSpelling },
      {
        name: "acme-agent-pair-tree",
        engine: PAIR,
        offered: ["objects.tree"],
        edit: (engine) => {
          withModel(engine);
          PAIR_FORM.edit(engine);
        },
      },
    ],
    {
      [TREE]: ROW,
      [WORDS]: { ...ROW, ownWords: "scrubbed" },
      [BARE]: ROW,
      [OWN]: ROW,
      [SPELLED]: ROW,
      [PAIR]: { ...ROW, ...PAIR_FORM.row },
    },
  );
});

afterEach(async () => {
  forgetHeldSnapshots();
  await clearProviderCache();
  policies.length = 0;
  handed.length = 0;
});

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  forgetHostCore();
  removeScratch(providers);
  for (const dir of dataDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** The answer a tree hook gives each action unless a case gives its own: two collections in one folder. */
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

/** The names of the package's functions a case's hooks were called by, in order. */
type Seen = string[];

/** The policy of each open of a package in the current case, in order; emptied after each case. */
const policies: OpenContext["policy"][] = [];
/** The connection each open of a package in the current case was handed, in order; emptied after each case. */
const handed: OpenContext["connection"][] = [];

/** Hooks for `engine`'s package that open a fresh handle, close, and answer each tree request with `tree`. */
function hooksFor(
  engine: string,
  options: { open?: () => Promise<unknown>; tree?: (request: TreeRequest) => Promise<unknown> } = {},
): Seen {
  const seen: Seen = [];
  setHooks(engine, {
    open: (...args: unknown[]) => {
      seen.push("open");
      policies.push((args[0] as OpenContext).policy);
      handed.push((args[0] as OpenContext).connection);
      return (options.open ?? (() => Promise.resolve({ handle: { session: randomUUID() } })))(...(args as []));
    },
    close: () => Promise.resolve(),
    tree: (_handle: unknown, request: unknown) => {
      seen.push("tree");
      return (options.tree ?? ((asked: TreeRequest) => Promise.resolve(answerOf(asked))))(request as TreeRequest);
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
    host: "tree.local",
    password: randomUUID(),
    createdAt: new Date(0),
    ...agent,
  };
}

/** A run of `connection` opened on a fresh ledger, and the resources the drive builds for it. */
async function openRun(
  connection: EngineConnection,
  mode: AgentRunMode,
  workflowType: AgentRunWorkflowType,
  facts: { readonly statementLanguage?: "sql" } = {},
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-package-grounding-"));
  dataDirs.push(dataDir);
  const store = new AgentRunStore({ world: createLocalWorld({ dataDir, recoverActiveRuns: false }) });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });
  const engine = servedEngineRecord(connection.type);
  const base = {
    mode,
    workflowType,
    actor: { sessionId: "sess_1", role: "user" as const },
    connectionId: connection.id,
  };
  let started: { readonly runId: string };
  if (facts.statementLanguage === undefined) {
    const availability = workflowAvailability(mode, workflowType, engine);
    if (!availability.open) throw new Error(`a ${mode} ${workflowType} run does not open on ${connection.type}`);
    started = await service.start({
      ...base,
      ...persistedRunFacts(mode, workflowType, connection.type, availability),
      objective: "Which collections hold the orders?",
    });
  } else {
    // A run recorded with a statement language of its own, which no entry point opens on a package engine yet: the
    // drive's grounding is what refuses it.
    started = await service.start({
      ...base,
      engine: connection.type,
      statementLanguage: facts.statementLanguage,
      objective: "Which collections hold the orders?",
    });
  }
  const { capabilities, labels } = await agentEngineDeclarations(engine, connection, {});
  const acquireProvider = mock(async () => {
    throw new Error(
      "the run's acquirer opens a legacy provider only, and this run is a package engine's: a test defect",
    );
  });
  const resources: AgentToolResources = {
    connection,
    capabilities,
    labels,
    registry: createCanonicalOperationRegistry(),
    scope: createTargetScope(connection.id),
    tracker,
    artifacts,
    deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS[workflowType].runDeadlineMs, () => 10_000),
    repairs: new AgentRepairLedger(),
    sessions: {
      metadataTree: async () => (await readOnlyMetadataSession({ role: "user" }, connection, engine)).tree,
      monitoring: async () => (await readOnlyMetadataSession({ role: "user" }, connection, engine)).monitoring,
      readOnlyStatements: () => readOnlyStatementSession({ role: "user" }, connection, engine),
      composedStatements: async () => (await readOnlyMetadataSession({ role: "user" }, connection, engine)).composed,
    },
    acquireProvider,
  };
  return { store, service, runId: started.runId, resources, acquireProvider };
}

async function eventsOf(store: AgentRunStore, runId: string): Promise<readonly AgentRunEvent[]> {
  const view = await store.read(runId);
  if (!view) throw new Error(`run ${runId} has no ledger`);
  return view.record.events;
}

/** A plan-mode investigation of `connection` driven to its end: its events and the prompts the model was sent. */
async function planRun(connection: EngineConnection, closing = "No plan.") {
  const run = await openRun(connection, "planning", "investigation");
  const script = scriptedModel(answersProse(closing), answersProse(closing));
  await runInvestigation(run.runId, {
    service: run.service,
    model: await modelOver(script.fetch),
    resources: run.resources,
  });
  return { ...run, events: await eventsOf(run.store, run.runId), turns: script.turns };
}

/** The calls of a logger spy whose line is `line`. */
function linesOf(spy: { readonly mock: { readonly calls: readonly unknown[][] } }, line: string): unknown[][] {
  return spy.mock.calls.filter(([logged]) => logged === line);
}

describe("an agent run's grounding on a provider package's engine", () => {
  test("a plan-mode run on a package engine grounds through its package's read-only metadata session and answers", async () => {
    const seen = hooksFor(TREE);
    const closing = "Read the orders collection.\n\n```sql\nSELECT * FROM main.orders\n```";
    const run = await planRun(connectionOf(TREE), closing);

    const captured = run.events.find((event) => event.kind === "context-captured");
    expect(captured).toMatchObject({
      kind: "context-captured",
      tableCount: 2,
      snapshot: {
        readVia: "provider-inventory",
        defaultContainer: ["main"],
        objects: [
          { path: ["main", "orders"], name: "main.orders", kind: "collection" },
          { path: ["main", "users"], name: "main.users", kind: "collection" },
        ],
      },
    });
    // One open, through the package, on the read-only metadata session; the acquirer is never asked.
    expect(seen.filter((call) => call === "open")).toEqual(["open"]);
    expect(policies).toEqual([expect.objectContaining({ readOnly: true, sendsStatements: false })]);
    expect(run.acquireProvider).not.toHaveBeenCalled();
    // The run's prose names the rows by the package's own noun.
    expect(promptText(run.turns[0] as never)).toContain("2 collection(s)");
    // The closing statement is drafted for the engine by its id.
    expect(run.events.find((event) => event.kind === "plan-statement-drafted")).toMatchObject({
      sql: "SELECT * FROM main.orders",
      dialect: TREE,
    });
    expect(run.events.at(-1)).toMatchObject({ kind: "run-finished", status: "succeeded" });
  });

  test("a package engine's grounding writes its addresses by its stated spelling", async () => {
    hooksFor(SPELLED);
    const run = await planRun(connectionOf(SPELLED));

    expect(run.events.find((event) => event.kind === "context-captured")).toMatchObject({
      kind: "context-captured",
      tableCount: 2,
      snapshot: {
        objects: [
          { path: ["main", "orders"], name: "[main]::[orders]", label: "orders", kind: "collection" },
          { path: ["main", "users"], name: "[main]::[users]", label: "users", kind: "collection" },
        ],
      },
    });
    // The model is told the spelled addresses, never the dotted ones.
    const prompt = promptText(run.turns[0] as never);
    expect(prompt).toContain("[main]::[orders]");
    expect(prompt).not.toContain("main.orders");
    expect(run.events.at(-1)).toMatchObject({ kind: "run-finished", status: "succeeded" });
  });

  // The scripted model answers the same closing twice (`planRun`), so a run whose draft is absent, which the drive asks
  // once more for a statement, ends without the event rather than past its script.
  test("a plan-mode run on a package engine records the block its fence alias tags as its drafted statement", async () => {
    hooksFor(TREE);
    const closing = `Read the orders collection.\n\n\`\`\`${TREE_ALIAS}\nSELECT * FROM main.orders\n\`\`\``;
    const run = await planRun(connectionOf(TREE), closing);

    expect(run.events.find((event) => event.kind === "plan-statement-drafted")).toMatchObject({
      sql: "SELECT * FROM main.orders",
      dialect: TREE,
    });
    expect(run.events.at(-1)).toMatchObject({ kind: "run-finished", status: "succeeded" });
  });

  test("a plan-mode run on a package engine records its draft in the editor language the engine's served record states", async () => {
    // A dialect and a console of the package's own, which Studio's bundled dialect registry does not hold: the language is
    // the record's, never the bundled resolution's fallback for a dialect it does not know.
    hooksFor(OWN);
    const own = await planRun(
      connectionOf(OWN),
      `Read the orders collection.\n\n\`\`\`${OWN_ALIAS}\nGET /orders\n\`\`\``,
    );
    expect(own.events.find((event) => event.kind === "plan-statement-drafted")).toMatchObject({
      sql: "GET /orders",
      dialect: OWN,
      language: CONSOLE_ROUTE_MONACO_ID,
    });
    // A package engine that states no dialect of its own renders in the bundled language its record states.
    hooksFor(TREE);
    const tree = await planRun(connectionOf(TREE), "Read it.\n\n```sql\nSELECT * FROM main.orders\n```");
    const treeRecord = servedEngineRecord(TREE);
    expect(tree.events.find((event) => event.kind === "plan-statement-drafted")).toMatchObject({
      language: treeRecord.client.editor.tabEditor.monacoId,
    });
  });

  test("a package's sentence in a grounding answer reaches the run by its record's grant of its own words", async () => {
    for (const engine of [TREE, WORDS]) {
      const own = `the count was sampled ${randomUUID()}`;
      hooksFor(engine, {
        tree: (request) =>
          Promise.resolve(
            request.action === "count" ? { counts: { collection: { count: 2, sampledFrom: own } } } : answerOf(request),
          ),
      });
      const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one engine at a time, so each case's log spy reads only its run.
        const run = await planRun(connectionOf(engine));
        const granted = engine === WORDS;
        const captured = run.events.find((event) => event.kind === "context-captured");
        expect(captured).toMatchObject({
          snapshot: { kinds: [{ id: "collection", sampledFrom: granted ? own : PACKAGE_SENTENCE_WITHHELD }] },
        });
        expect(linesOf(warn, "A provider package's answer gave a reason").map(([, payload]) => payload)).toEqual(
          granted ? [] : [{ route: "agent/object-inventory", reason: own }],
        );
        if (!granted) expect(run.turns.map((turn) => promptText(turn as never)).join("\n")).not.toContain(own);
      } finally {
        warn.mockRestore();
      }
    }
  });

  test("a package whose top-level listing says why nothing is listed grounds a plan run that is told nothing was listed, and why", async () => {
    // The answer a provider package gives where its session lists nothing by its own rule, as a session opened under
    // the read-only policy may, under a row granting the package its words: the walk reads nothing below the top level.
    const why = `no request lists what this holds ${randomUUID()}`;
    const asked: string[] = [];
    hooksFor(WORDS, {
      tree: (request) => {
        asked.push(request.action);
        return Promise.resolve(
          request.action === "containers" ? { containers: [], needsConfiguration: why } : answerOf(request),
        );
      },
    });
    const run = await planRun(connectionOf(WORDS));

    expect(asked).toEqual(["containers"]);
    expect(run.events.find((event) => event.kind === "context-captured")).toMatchObject({
      tableCount: 0,
      snapshot: { objects: [], kinds: [{ id: "collection", unavailable: why }] },
    });
    const prompt = run.turns.map((turn) => promptText(turn as never)).join("\n");
    expect(prompt).toContain(`None of the Collections could be listed: ${why}.`);
    expect(prompt).toContain(
      "Nothing was listed, so this inventory says nothing about which collections the database holds.",
    );
    expect(prompt).not.toContain("This database reported no collections.");
    expect(run.events.at(-1)).toMatchObject({ kind: "run-finished", status: "succeeded" });
  });

  test("a package's open or tree failure in the grounding walk is answered by its record and logged once", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // The open fails in the package's words: an unavailable capture in Studio's words, and the plan run goes on.
      const opened = `the package could not sign in ${randomUUID()}`;
      const seen = hooksFor(TREE, { open: () => Promise.reject(new Error(opened)) });
      const refused = await planRun(connectionOf(TREE));
      expect(seen).toEqual(["open"]);
      const unavailable = refused.events.find((event) => event.kind === "context-unavailable");
      expect(unavailable).toMatchObject({ reasonCode: "CATALOG_READ_REFUSED" });
      expect(JSON.stringify(refused.events)).not.toContain(opened);
      expect(refused.turns.length).toBeGreaterThan(0);
      expect(refused.turns.map((turn) => promptText(turn as never)).join("\n")).not.toContain(opened);
      expect(linesOf(error, "A provider package's open failed")).toHaveLength(1);

      // The tree read fails in the package's words, under no grant of its words: Studio's sentence reaches the run.
      error.mockClear();
      const read = `the folder is gone ${randomUUID()}`;
      hooksFor(TREE, { tree: () => Promise.reject(new Error(read)) });
      const failed = await planRun(connectionOf(TREE));
      const unread = failed.events.find((event) => event.kind === "context-unavailable");
      expect(unread).toMatchObject({ reasonCode: "CATALOG_READ_REFUSED" });
      expect((unread as { detail: string }).detail).toMatch(
        /The provider package's tree read failed \(.+\); the server's log holds its words\./,
      );
      expect(JSON.stringify(failed.events)).not.toContain(read);
      expect(failed.turns.map((turn) => promptText(turn as never)).join("\n")).not.toContain(read);
      expect(linesOf(error, "A provider package's tree read failed")).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  test("a Studio error in the grounding walk on a package engine is Studio's own, never the package's", async () => {
    // A session whose package offers no tree: Studio refuses the tree before any read, after the package's open.
    const seen = hooksFor(BARE);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const run = await planRun(connectionOf(BARE));
      expect(seen).toEqual(["open"]);
      expect(run.events.find((event) => event.kind === "context-unavailable")).toMatchObject({
        reasonCode: "CATALOG_READ_REFUSED",
      });
      expect(error.mock.calls.filter(([line]) => String(line).startsWith("A provider package's"))).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("a plan-mode run on a package engine's seed that states an agent credential grounds as the agent", async () => {
    const seen = hooksFor(PAIR);
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    const connection = connectionOf(PAIR, agent);
    const run = await planRun(connection);
    expect(run.events.find((event) => event.kind === "context-captured")).toMatchObject({ tableCount: 2 });
    // One open, on the read-only metadata session, handed the agent's user and password in place of the connection's.
    expect(seen.filter((call) => call === "open")).toEqual(["open"]);
    expect(policies).toEqual([expect.objectContaining({ readOnly: true, sendsStatements: false })]);
    expect(handed.map(({ user, password }) => [user, password])).toEqual([[agent.agentUser, agent.agentPassword]]);
    expect(JSON.stringify(handed)).not.toContain(String(connection.password));
    expect(run.acquireProvider).not.toHaveBeenCalled();
  });

  test("an agent credential a package engine's grant does not take leaves a plan run ungrounded, told why", async () => {
    // TREE's row grants no agent credential form.
    const seen = hooksFor(TREE);
    const connection = connectionOf(TREE, { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() });
    const run = await planRun(connection);
    expect(seen).toEqual([]);
    expect(run.acquireProvider).not.toHaveBeenCalled();
    const unavailable = run.events.find((event) => event.kind === "context-unavailable");
    expect(unavailable).toMatchObject({
      reasonCode: "CATALOG_READ_REFUSED",
      profileReasonCode: "AGENT_CREDENTIAL_UNRESOLVABLE",
    });
    expect((unavailable as { detail: string }).detail).toContain(
      "The connection configures an agent credential that could not be resolved",
    );
    expect(JSON.stringify(unavailable)).not.toContain(String(connection.agentPassword));
    // A plan run goes on ungrounded.
    expect(run.turns.length).toBeGreaterThan(0);
  });

  test("a statement-sending run's grounding on a package engine that takes no read-only execute is refused by name at its read-only statement session's opener, before its package opens", async () => {
    const seen = hooksFor(TREE);
    const connection = connectionOf(TREE);
    // SQL, a statement language this Studio holds: LibreDB's libredbkv was this case's language until it became its
    // provider package's data (#3182).
    const run = await openRun(connection, "agent", "investigation", { statementLanguage: "sql" });
    const script = scriptedModel(answersProse("No report."));
    const driven = await runInvestigation(run.runId, {
      service: run.service,
      model: await modelOver(script.fetch),
      resources: run.resources,
    }).catch((error: unknown) => error);
    expect(driven).toBeInstanceOf(StudioProfileRefusal);
    expect((driven as StudioProfileRefusal).reasonCode).toBe("PROFILE_UNSUPPORTED_BY_PROVIDER");
    expect((driven as Error).message).toBe(
      `The provider package of ${servedEngineRecord(TREE).displayName} takes no read-only execute (it does not list readOnly among the request fields it honours), so Studio opens no read-only statement session on it.`,
    );
    expect(seen).toEqual([]);
    expect(run.acquireProvider).not.toHaveBeenCalled();
    // Ended before its first model turn.
    expect(script.turns).toEqual([]);
    expect(await eventsOf(run.store, run.runId)).toContainEqual(
      expect.objectContaining({ kind: "context-unavailable", profileReasonCode: "PROFILE_UNSUPPORTED_BY_PROVIDER" }),
    );
  });
});

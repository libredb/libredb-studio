/**
 * Agent mode checks a declared language's request against the run's captured inventory with the inventory check its
 * provider package states (src/lib/agent/languages/declared-inventory-check.ts, through the server facet of
 * src/lib/agent/languages/declared-server.ts and `runReadQueryTool` in src/lib/agent/tools.ts): after the request
 * reader admits a request and before anything is sent, the check is handed the text and Studio's deep-frozen copy of
 * the run's addressable objects; a problem it states refuses the request in the package's sentence, scrubbed and fenced
 * as the provider's text; a check that fails refuses it in Studio's own sentence; and a request the check passes, or
 * any request of a run with no inventory, is sent as written. A plan draft's identifiers are the names the check
 * reports not listed.
 *
 * The package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); its engine states the planted text language of `acmecheckData`
 * (tests/helpers/declared-agent-language.ts), whose register row grants it by the data's digest, read by
 * `readAcmeText` (tests/helpers/planted-request-readers.ts, `get <name>`), and its inventory check calls the hook the
 * case sets. Each case calls `runReadQueryTool` on a run context built as the drive builds it, over the real read-only
 * statement session. Paths are built with `path.join` and no file mode, link or line ending is read, so every platform
 * takes the same steps; no case awaits a timer; every password and marker is generated at run time.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { InventoryCheckInventory } from "@libredb/provider-sdk/calls";
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import type { AgentDeclaredLanguageId } from "@/lib/agent/agent-manifest";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { DECLARED_INVENTORY_CHECK_FAILED } from "@/lib/agent/languages/declared-inventory-check";
import { languageServer } from "@/lib/agent/languages/server";
import { validatePlanStatement } from "@/lib/agent/plan-statement";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { UNAVAILABLE_TEXT } from "@/lib/agent/tool-contracts";
import { type AgentToolContext, runReadQueryTool } from "@/lib/agent/tools";
import type { AgentContextSnapshot, AgentInventoryKind, AgentInventoryObject } from "@/lib/agent/types";
import { UNTRUSTED_PROVIDER_TEXT_BEGIN, UNTRUSTED_PROVIDER_TEXT_END } from "@/lib/ai/untrusted-content";
import { readOnlyStatementSession } from "@/lib/api/editor-provider";
import { clearProviderCache } from "@/lib/db/factory";
import { languageDataSha256 } from "@libredb/provider-sdk/digests";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { engineAuthor } from "@/lib/db/operations/provider-text";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { REFUSED_RUN_SESSIONS } from "../../../helpers/agent-engine-sessions";
import { acmecheckData } from "../../../helpers/declared-agent-language";
import { withStatementLanguageData } from "../../../helpers/package-catalog";
import { admitSessionPackages, setHooks } from "../../../helpers/package-session-fixture";
import { readAcmeText } from "../../../helpers/planted-request-readers";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The planted language, its engine, and the data it states: a text form read by `readAcmeText`, with a check. */
const LANGUAGE = "acmeinventorycheck";
const ENGINE = "acmeinventorycheckengine";
const DATA = acmecheckData(LANGUAGE, "run_acmeinventorycheck_read");
const LANGUAGE_ID = LANGUAGE as AgentDeclaredLanguageId;
const OPERATION = `${LANGUAGE}.query.read`;
const SLOT = "/statementLanguageData/agent/request/inventoryCheck";

/** The engine edit that states `DATA` and requests its language. */
const statesLanguage = (engine: Record<string, Record<string, unknown>>) => {
  engine.agent = { statementLanguage: DATA.name };
  withStatementLanguageData(engine as never, DATA as NonNullable<StatementLanguageData>);
};

const providers = scratchDirectory("studio-declared-inventory-check-");
beforeAll(async () => {
  await admitSessionPackages(
    providers,
    [{ name: "acme-inventory-check", engine: ENGINE, honours: ["readOnly"], edit: statesLanguage }],
    {
      [ENGINE]: {
        agentExecution: true,
        readRootsRequired: false,
        deniedFileAccessRefusal: null,
        statementLanguage: DATA.name,
        languageSha256: languageDataSha256(DATA),
      },
    },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
});

/** What the package was called with in one case: each check's text and inventory, and each statement it executed. */
interface PackageCalls {
  readonly checks: { readonly text: unknown; readonly inventory: unknown }[];
  readonly executes: unknown[];
}

/**
 * The package's check as a package writes one: it reads `get <name>`, answers unread for any other text, and answers
 * the name not listed where no object's last path part, or name where it has no path, is the name; it states a problem
 * only where the inventory is complete.
 */
function plantedCheck(text: unknown, inventory: unknown): unknown {
  const read = /^get ([a-z][a-z0-9]*)$/.exec(text as string);
  if (read === null) return { kind: "unread" };
  const name = read[1] as string;
  const handed = inventory as InventoryCheckInventory;
  const listed = handed.objects.some((object) => (object.path?.at(-1) ?? object.name) === name);
  if (listed) return { kind: "checked", notListed: [], problem: null };
  return {
    kind: "checked",
    notListed: [name],
    problem: handed.complete ? `There is no collection ${name}. Nothing was sent.` : null,
  };
}

/** Hooks of the engine's package recording every check and execute; `check` answers the check. */
function hooks(check: (text: unknown, inventory: unknown) => unknown = plantedCheck): PackageCalls {
  const calls: PackageCalls = { checks: [], executes: [] };
  setHooks(ENGINE, {
    open: () => Promise.resolve({ handle: { session: randomUUID() } }),
    close: () => Promise.resolve(),
    execute: (_handle, request) => {
      calls.executes.push(request);
      return Promise.resolve({
        results: [
          {
            columns: [{ name: "name" }],
            next: () => Promise.resolve({ rows: [["t"]], done: true }),
            close: () => Promise.resolve(),
          },
        ],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      });
    },
    readAcmeText: (text) => readAcmeText(text as string),
    checkAcmeInventory: (text, inventory) => {
      calls.checks.push({ text, inventory });
      return check(text, inventory);
    },
  });
  return calls;
}

/** An investigation run's tool context on the planted engine, over a connection whose password is generated. */
function run() {
  const record = servedEngineRecord(ENGINE);
  const connection = {
    id: `seed:${randomUUID()}`,
    name: "Acme",
    type: ENGINE,
    host: "inventory.local",
    password: randomUUID(),
    createdAt: new Date(0),
  };
  const { capabilities, labels } = agentEngineDeclarations(record);
  return {
    record,
    connection,
    context: {
      runId: "run-inventory-check",
      modelId: "unmeasured-model-for-tests",
      mode: "agent" as const,
      workflowType: "investigation" as const,
      statementLanguage: LANGUAGE_ID,
      actor: { sessionId: "session-1", role: "user" as const },
      connection,
      capabilities,
      labels,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope(connection.id),
      tracker: new ExecutionBudgetTracker(),
      artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
      deadline: new AgentRunDeadline(
        AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs * 2,
        () => 1_000,
      ),
      repairs: new AgentRepairLedger(),
      sessions: {
        ...REFUSED_RUN_SESSIONS,
        readOnlyStatements: () => readOnlyStatementSession({ role: "user" }, connection, record),
      },
      clock: () => 1_000,
    },
  };
}

/** An inventory object named `name`, at the path `[name]` unless one is given, with one column. */
function object(name: string, extra: Partial<AgentInventoryObject> = {}): AgentInventoryObject {
  return { name, path: [name], columns: [{ name: "id", type: "int" } as never], indexes: [], ...extra };
}

/** A captured snapshot of `objects`, complete unless `extra` says otherwise. */
function snapshot(
  objects: readonly AgentInventoryObject[],
  extra: Partial<AgentContextSnapshot> = {},
): AgentContextSnapshot {
  return { connectionId: "c", fingerprint: randomUUID(), capturedAtMs: 0, objects, ...extra };
}

const ORDERS = snapshot([object("orders")]);

describe("a declared language's inventory check", () => {
  test("an agent request naming a collection the complete inventory does not list is refused before it is sent, in the package's fenced sentence", async () => {
    const { context, connection, record } = run();
    const calls = hooks();
    const outcome = await runReadQueryTool(context, { statement: "get orderz" }, ORDERS);
    expect(outcome).toMatchObject({ kind: "unavailable", reasonCode: "INVENTORY_CHECK_REFUSED" });
    if (outcome.kind !== "unavailable") throw new Error("the request was not refused");
    expect(outcome.modelText.startsWith(`${UNAVAILABLE_TEXT.INVENTORY_CHECK_REFUSED}\n`)).toBe(true);
    for (const held of [
      UNTRUSTED_PROVIDER_TEXT_BEGIN,
      UNTRUSTED_PROVIDER_TEXT_END,
      "There is no collection orderz. Nothing was sent.",
      `written by the ${engineAuthor(record)}`,
      `operation ${OPERATION}`,
    ]) {
      expect(outcome.modelText).toContain(held);
    }
    expect(outcome.detail).toBe("There is no collection orderz. Nothing was sent.");
    expect(calls.checks.map(({ text }) => text)).toEqual(["get orderz"]);
    expect(calls.executes).toEqual([]);

    // A sentence carrying the connection's password is scrubbed before the model or the ledger reads it.
    const signed = hooks((text, inventory) => {
      const answer = plantedCheck(text, inventory) as { kind: string; problem?: string | null };
      return answer.kind === "checked" && answer.problem !== null
        ? { ...answer, problem: `${answer.problem} Signed ${connection.password}.` }
        : answer;
    });
    const scrubbed = await runReadQueryTool(context, { statement: "get orderz" }, ORDERS);
    expect(scrubbed).toMatchObject({ kind: "unavailable", reasonCode: "INVENTORY_CHECK_REFUSED" });
    expect(JSON.stringify(scrubbed)).not.toContain(connection.password);
    expect(signed.executes).toEqual([]);
  });

  test("a request naming what the question does not cover is refused in Studio's words, before the check's own problem", async () => {
    const { context } = run();
    const calls = hooks((text, inventory) =>
      text === "get foreign"
        ? { kind: "checked", notListed: ["crm.customers"], problem: "There is no collection crm.customers." }
        : plantedCheck(text, inventory),
    );
    const limited: AgentToolContext = {
      ...context,
      capabilities: {
        ...context.capabilities,
        containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
      },
      chosen: { containers: [["shop"]], others: [["crm"]], session: ["shop"] },
    };

    expect(await runReadQueryTool(limited, { statement: "get foreign" }, ORDERS)).toMatchObject({
      reasonCode: "STATEMENT_OUTSIDE_CHOSEN",
      detail: "crm.customers is in the database crm. This question covers only shop, so the query was not sent.",
    });
    // One in the covered database that the check finds missing is the check's own to refuse.
    expect(await runReadQueryTool(limited, { statement: "get orderz" }, ORDERS)).toMatchObject({
      reasonCode: "INVENTORY_CHECK_REFUSED",
    });
    expect(calls.executes).toHaveLength(0);
    expect(await runReadQueryTool(limited, { statement: "get orders" }, ORDERS)).toMatchObject({ kind: "completed" });
    expect(calls.executes).toHaveLength(1);
  });

  test("a choice that covers all that is listed leaves nothing out, so the check reads the inventory as a whole one", async () => {
    const { context } = run();
    const calls = hooks();
    const completeOf = async (chosen: AgentToolContext["chosen"], read: AgentContextSnapshot | null) => {
      calls.checks.length = 0;
      await runReadQueryTool({ ...context, chosen }, { statement: "get orders" }, read);
      return [...new Set(calls.checks.map(({ inventory }) => (inventory as InventoryCheckInventory).complete))];
    };
    const limited = { ...ORDERS, onlyIn: [["shop"]] };
    const containers = [["shop"]];
    expect(await completeOf({ containers, others: [] }, limited)).toEqual([true]);
    expect(await completeOf({ containers, others: [["crm"]] }, limited)).toEqual([false]);
    expect(await completeOf({ containers, others: [], othersNotNamed: 1 }, limited)).toEqual([false]);
    // Nothing was listed, so nothing says that the choice covers everything.
    expect(await completeOf({ containers }, limited)).toEqual([false]);
    expect(
      await completeOf({ containers, others: [] }, { ...limited, truncated: { limit: 1, reason: "capped" } }),
    ).toEqual([false]);
    expect(await completeOf({ containers, others: [] }, null)).toEqual([]);
  });

  test("a throwing inventory check refuses the request in Studio's sentence, and nothing is sent", async () => {
    const marker = randomUUID();
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const calls = hooks(() => {
        throw new Error(marker);
      });
      const outcome = await runReadQueryTool(run().context, { statement: "get orders" }, ORDERS);
      expect(outcome).toEqual({
        kind: "unavailable",
        reasonCode: "STATEMENT_NOT_ADMITTED",
        modelText: `${UNAVAILABLE_TEXT.STATEMENT_NOT_ADMITTED} (${DECLARED_INVENTORY_CHECK_FAILED})`,
        detail: DECLARED_INVENTORY_CHECK_FAILED,
      });
      expect(calls.executes).toEqual([]);
      expect(logged.mock.calls.map((call) => call[1])).toEqual([{ engine: ENGINE, slot: SLOT, kind: "threw" }]);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });

  test("an inventory check answering outside its form refuses the request in Studio's sentence", async () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const [answer, kind] of [
        [{ kind: "checked", notListed: "orderz", problem: null }, "wrong-form"],
        [{ kind: "checked", notListed: [], problem: "x".repeat(4_097) }, "over-bound"],
        [Promise.resolve({ kind: "unread" }), "thenable"],
      ] as const) {
        logged.mockClear();
        const calls = hooks(() => answer);
        // oxlint-disable-next-line no-await-in-loop -- one case at a time: each reads its own log.
        const outcome = await runReadQueryTool(run().context, { statement: "get orders" }, ORDERS);
        expect({ kind, outcome }).toMatchObject({
          kind,
          outcome: { reasonCode: "STATEMENT_NOT_ADMITTED", detail: DECLARED_INVENTORY_CHECK_FAILED },
        });
        expect(calls.executes).toEqual([]);
        expect(logged.mock.calls.map((call) => call[1])).toEqual([{ engine: ENGINE, slot: SLOT, kind }]);
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("a plan draft's identifiers are the collections the inventory check names", () => {
    const calls = hooks();
    const identifiers = languageServer(LANGUAGE_ID).planDraftIdentifiers;
    expect(identifiers).toBeDefined();
    expect(validatePlanStatement("get orderz", ORDERS, "json", identifiers)).toEqual({
      readOnly: false,
      guardApplicable: false,
      identifiers: { kind: "checked", unknownTables: ["orderz"] },
    });
    // A listed collection is no unknown one; an incomplete inventory still lists the name it does not hold.
    expect(identifiers?.("get orders", ORDERS)).toEqual({ kind: "checked", unknownTables: [] });
    const truncated = snapshot([object("orders")], { truncated: { limit: 1, reason: "capped" } });
    expect(identifiers?.("get orderz", truncated)).toEqual({ kind: "checked", unknownTables: ["orderz"] });
    expect(calls.checks.map(({ text }) => text)).toEqual(["get orderz", "get orders", "get orderz"]);
  });

  test("a plan draft the check cannot read, or a failed check, is not applicable, and a draft with no inventory calls no check", () => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const identifiers = languageServer(LANGUAGE_ID).planDraftIdentifiers;
      if (identifiers === undefined) throw new Error("the language states no plan draft identifiers");
      const calls = hooks();
      expect(identifiers("walk system", ORDERS)).toEqual({ kind: "not-applicable" });
      expect(identifiers("get orderz", null)).toEqual({ kind: "no-inventory" });
      expect(calls.checks.map(({ text }) => text)).toEqual(["walk system"]);
      hooks(() => {
        throw new Error(randomUUID());
      });
      expect(identifiers("get orderz", ORDERS)).toEqual({ kind: "not-applicable" });
      expect(logged.mock.calls.map((call) => call[1])).toEqual([{ engine: ENGINE, slot: SLOT, kind: "threw" }]);
    } finally {
      logged.mockRestore();
    }
  });

  test("a request the check passes, and a request with no inventory, is sent as written", async () => {
    const passed = hooks();
    const listed = await runReadQueryTool(run().context, { statement: "get orders" }, ORDERS);
    expect(listed.kind).toBe("completed");
    if (listed.kind === "completed") expect(listed.artifact.operationId).toBe(OPERATION);
    expect(passed.executes).toEqual([expect.objectContaining({ statement: "get orders" })]);

    // An incomplete inventory states no problem, so a collection past its bound is read.
    const incomplete = hooks();
    const unread = snapshot([object("orders")], {
      unreadContainers: { count: 1, label: "Database", labelPlural: "Databases", read: [] },
    });
    expect((await runReadQueryTool(run().context, { statement: "get orderz" }, unread)).kind).toBe("completed");
    expect(incomplete.checks.map(({ text }) => text)).toEqual(["get orderz"]);
    expect(incomplete.executes).toEqual([expect.objectContaining({ statement: "get orderz" })]);

    // With no inventory the check is not called, and the request is sent.
    const uninventoried = hooks();
    expect((await runReadQueryTool(run().context, { statement: "get orderz" })).kind).toBe("completed");
    expect(uninventoried.checks).toEqual([]);
    expect(uninventoried.executes).toEqual([expect.objectContaining({ statement: "get orderz" })]);
  });

  test("a name not listed holding a zero width non-joiner is checked, not failed: the request is sent and a plan draft names it", async () => {
    // Written as an escape: U+200C, ordinary in Persian names, is a format character a database name can hold.
    const name = "orders\u200carchive";
    const unread = snapshot([object("orders")], {
      unreadContainers: { count: 1, label: "Database", labelPlural: "Databases", read: [] },
    });
    const calls = hooks(() => ({ kind: "checked", notListed: [name], problem: null }));
    expect((await runReadQueryTool(run().context, { statement: "get orderz" }, unread)).kind).toBe("completed");
    expect(calls.executes).toEqual([expect.objectContaining({ statement: "get orderz" })]);
    expect(languageServer(LANGUAGE_ID).planDraftIdentifiers?.("get orderz", unread)).toEqual({
      kind: "checked",
      unknownTables: [name],
    });
  });

  test("the check is handed the run's addressable objects only, frozen, and an inventory that says a bound bit as incomplete", async () => {
    const calls = hooks();
    const kinds: AgentInventoryKind[] = [
      { id: "collection", role: "relation", label: "Collection", labelPlural: "Collections" },
      { id: "group", role: "relation", label: "Group", labelPlural: "Groups", derivedGroupings: true },
      { id: "pipeline", role: "config", label: "Pipeline", labelPlural: "Pipelines" },
    ];
    const objects = [
      object("orders", { kind: "collection" }),
      object("loose", { path: undefined }),
      object("grouped", { kind: "group", path: ["shop", "grouped"] }),
      object("nightly", { kind: "pipeline" }),
    ];
    await runReadQueryTool(run().context, { statement: "get orders" }, snapshot(objects, { kinds }));
    expect(calls.checks).toHaveLength(1);
    const handed = calls.checks[0]?.inventory as InventoryCheckInventory;
    expect(handed).toEqual({
      complete: true,
      objects: [
        { name: "orders", path: ["orders"], kind: "collection", columns: [{ name: "id", type: "int" }] },
        { name: "loose", path: null, kind: null, columns: [{ name: "id", type: "int" }] },
      ],
    });
    const frozen = [handed, handed.objects, handed.objects[0], handed.objects[0]?.path, handed.objects[0]?.columns];
    expect(frozen.map((value) => Object.isFrozen(value))).toEqual([true, true, true, true, true]);
    expect(Object.isFrozen(handed.objects[0]?.columns[0])).toBe(true);

    // A truncated listing, a part that was left out, unread containers and an unread part each make the inventory incomplete.
    const extras: Partial<AgentContextSnapshot>[] = [
      { truncated: { limit: 1, reason: "capped" } },
      {
        leftOut: { containers: [{ kinds: [{ label: "Collection", labelPlural: "Collections", count: 9, held: 1 }] }] },
      },
      { unreadContainers: { count: 1, label: "Database", labelPlural: "Databases", read: [] } },
      {
        unreadParts: [
          { read: "list", container: "shop", containerLabel: "Database", kind: "collection", reason: "refused" },
        ],
      },
    ];
    for (const extra of extras) {
      const bounded = hooks();
      // oxlint-disable-next-line no-await-in-loop -- one case at a time: each reads its own calls.
      await runReadQueryTool(run().context, { statement: "get orders" }, snapshot([object("orders")], extra));
      expect(bounded.checks.map(({ inventory }) => (inventory as InventoryCheckInventory).complete)).toEqual([false]);
    }
  });
});

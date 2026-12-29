import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { verifyRunGoal } from "@/lib/agent/goal-verifier";
import { fingerprintInventory, reusableSnapshot } from "@/lib/agent/context-snapshot";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore, ledgerStreamName } from "@/lib/agent/run-store";
import type { AgentInventory, AgentRunEvent } from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { selectAgentTools } from "@/lib/agent/tools";
import { type AgentDeclaredLanguageId, requiredVariant } from "@/lib/agent/agent-manifest";
import { servedClientPacks } from "@/lib/agent/languages/server";
import { BUNDLED_CLIENT_PACKS } from "../../../helpers/bundled-agent-registry";
import { agentPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";
import { withCatalog } from "../../../helpers/package-catalog";
import { smallSchema } from "../../../helpers/schema-ranking";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";

/**
 * The #330 T2 gate: **a ledger written before `workflowType` existed still folds to
 * the same timeline.**
 *
 * The fixture is not synthetic. `tests/fixtures/agent/pre-workflow-type-ledger.ndjson`
 * is a real run, driven in a browser against the bundled SQLite sample on 2026-08-12
 * while verifying #342, read back out of `.workflow-data/streams/chunks/*.bin` and
 * copied here verbatim — only the actor's session id was replaced, because a real
 * account name does not belong in a fixture. Every other byte is what the server
 * wrote, which is the whole point: a hand-written fixture proves that the fold
 * handles the shape somebody THOUGHT the old writer produced.
 *
 * That run is also a useful one to keep: it is the #341 F5 strategy defect caught in
 * the wild — the answer obtained in one query returning nine rows, then a
 * near-identical second query returning the same nine — ended by the model provider's
 * rate limit before any report was composed.
 *
 * A ledger like this one will exist on real deployments for as long as those
 * deployments keep their run history. If a later field ever changes what one of them
 * MEANS, this test is what says so.
 */

const FIXTURE = path.resolve(import.meta.dir, "../../../fixtures/agent/pre-workflow-type-ledger.ndjson");

/**
 * A query-optimization run as the ledger wrote it before the statement-language layer: captured through
 * `AgentRunService` on the commit before that layer, so every entry is in the writer's own shape.
 */
const PRE_LANGUAGE = path.resolve(import.meta.dir, "../../../fixtures/agent/pre-statement-language-ledger.ndjson");

/** Replays a raw ledger into a real backend and folds it, exactly as a server would. */
async function foldFixture(file = FIXTURE): Promise<Awaited<ReturnType<AgentRunStore["read"]>>> {
  const { store, runId } = await replayed(file);
  return store.read(runId);
}

/** The ledger in a store, each of its lines through `rewrite` first. */
async function replayed(
  file = FIXTURE,
  rewrite: (line: string) => string = (line) => line,
): Promise<{ readonly store: AgentRunStore; readonly runId: string }> {
  const dataDir = ledgerFolder("agent-ledger-compat-");
  const world = localWorldAt(dataDir);
  const lines = fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0);
  const runId = String((JSON.parse(lines[0] ?? "{}") as { runId?: unknown }).runId);
  for (const line of lines) await world.streams.write(runId, ledgerStreamName(runId), `${rewrite(line)}\n`);
  return { store: new AgentRunStore({ world }), runId };
}

describe("a ledger written before workflowType existed", () => {
  test("still folds, and to the same timeline it always had", async () => {
    const view = await foldFixture();

    expect(view).not.toBeNull();
    expect(view?.record.events.map((event) => event.kind)).toEqual([
      "run-started",
      "context-captured",
      "statement-drafted",
      "tool-invoked",
      "tool-completed",
      "statement-drafted",
      "tool-invoked",
      "tool-completed",
      "tool-invoked",
      "tool-completed",
      "run-finished",
    ]);
    expect(view?.record.mode).toBe("agent");
    expect(view?.record.status).toBe("failed");
    expect(view?.terminal).toBe(true);
    expect(view?.record.objective).toBe("Which department has the most employees?");
  });

  test("reads as an investigation, because that is the only thing the runtime could do when it was written", async () => {
    const view = await foldFixture();

    // The default is a READING of the old ledger, not a fallback: every run written
    // before this field was an investigation, so answering anything else would be
    // inventing a fact about a run nobody can go back and ask.
    expect(view?.record.workflowType).toBe("investigation");
  });

  test("its settled steps and its ending survive the new field", async () => {
    const view = await foldFixture();

    expect(view?.settledSteps.size).toBe(3);
    expect(view?.unsettledStepIds).toEqual([]);
    const finished = view?.record.events.at(-1);
    expect(finished).toMatchObject({ kind: "run-finished", status: "failed", reason: "model-rate-limited" });
  });
});

describe("the fixture is the real thing", () => {
  test("its header carries no workflowType at all, which is what makes this test mean anything", () => {
    const header = JSON.parse(fs.readFileSync(FIXTURE, "utf8").split("\n")[0] ?? "{}") as Record<string, unknown>;

    expect(header.kind).toBe("run-opened");
    expect("workflowType" in header).toBe(false);
  });
});

afterAll(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("a ledger written before workflowSource existed", () => {
  test("reads as a chosen workflow, because every run written then carried the workflow it was sent", async () => {
    // Nothing inferred
    // a workflow when this header was written — the client sent one on every open
    // request — so `"inferred"` would be inventing a classification that never ran.
    const view = await foldFixture();

    expect(view?.record.workflowSource).toBe("chosen");
  });
});

describe("a ledger written before workflowReading existed", () => {
  test("records no classifier outcome, rather than being read as one that succeeded or one that failed", async () => {
    // Both alternatives are claims this header cannot support. `"classified"` would
    // present a fallback as a verdict — the defect the field was added to end — and
    // `"unclassified"` asserts a failure nobody recorded, which can contradict the
    // workflow beside it.
    const view = await foldFixture();

    expect(view?.record.workflowReading).toBe("unrecorded");
  });
});

describe("a ledger written before goalVerdict existed", () => {
  test("still folds, and its ending still reads as the ending it always was", async () => {
    // B24's field is additive for the same reason `workflowType` was: an older
    // ending carries no verdict, and its ABSENCE means exactly what is true of it —
    // no verifier ran. Adding a fourth STATUS instead would have split `succeeded`
    // by ledger generation, with nothing in a record like this one to say which
    // meaning applied.
    const view = await foldFixture();

    const finished = view?.record.events.at(-1);
    if (finished?.kind !== "run-finished") throw new Error("expected an ending");
    expect(finished.goalVerdict).toBeUndefined();
    expect(finished.status).toBe("failed");
    expect(finished.reason).toBe("model-rate-limited");
  });
});

describe("a ledger written before statementLanguage existed", () => {
  test("folds to a query-optimization run whose verdict is the one recorded", async () => {
    const view = await foldFixture(PRE_LANGUAGE);

    expect(view?.record.workflowType).toBe("query-optimization");
    expect(view?.record.events.some((event) => event.kind === "recommendation")).toBe(true);
    expect(view?.record.events.at(-1)).toMatchObject({
      kind: "run-finished",
      status: "succeeded",
      goalVerdict: { outcome: "answered", verifier: "agent-query-optimization.3" },
    });
  });

  test("reads as an SQL run under the SQL verifier", async () => {
    const view = await foldFixture(PRE_LANGUAGE);
    const record = view?.record;
    if (record === undefined) throw new Error("no record");
    expect(record.statementLanguage).toBeUndefined();
    expect(verifyRunGoal(record, BUNDLED_CLIENT_PACKS).verifier).toBe("agent-query-optimization.3");
    expect(selectAgentTools(record).map((tool) => tool.name)).toContain("inspect_plan");
  });
});

describe("a ledger written before a stored result had a name", () => {
  const service = (store: AgentRunStore) =>
    new AgentRunService({
      store,
      resources: {
        tracker: new ExecutionBudgetTracker(),
        artifacts: new ExecutionArtifactStore({ ttlMs: 1_000, maxArtifacts: 1 }),
      },
    });
  const completed = (events: readonly AgentRunEvent[] = []) =>
    events.flatMap((event) => (event.kind === "tool-completed" ? [event] : []));

  test("folds without one, and is read with the numbers of its events' order", async () => {
    const { store, runId } = await replayed();
    const events = (await store.read(runId))?.record.events;
    expect(completed(events).map(({ resultId, rowsShown }) => [resultId, rowsShown])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);

    const read = (await service(store).status(runId))?.record.events;
    expect(completed(read).map(({ resultId }) => resultId)).toEqual(["r1", "r2", "r3"]);
    // Nothing else of it is another.
    const unnamed = read?.map((event) => (event.kind === "tool-completed" ? { ...event, resultId: undefined } : event));
    expect<unknown>(unnamed).toEqual(events);
  });

  test("a ledger that has the names folds to the same timeline as one that does not", async () => {
    // An older release reads such a ledger through a fold that knows neither field, as this one knows no `later`.
    const { store, runId } = await replayed(FIXTURE, (line) =>
      line.replace('"kind":"tool-completed"', '"kind":"tool-completed","resultId":"r1","rowsShown":2,"later":true'),
    );
    const plain = await foldFixture();
    const view = await store.read(runId);
    expect(view?.record.status).toBe("failed");
    expect(view?.settledSteps.size).toBe(3);
    expect(view?.unsettledStepIds).toEqual([]);
    expect(view?.record.events.map((event) => event.kind)).toEqual(
      plain?.record.events.map((event) => event.kind) as [],
    );
    expect(completed(view?.record.events)).toHaveLength(3);
    for (const event of completed(view?.record.events)) {
      expect(event).toMatchObject({ resultId: "r1", rowsShown: 2, later: true });
    }
  });
});

describe("a capture that did not read the foreign keys or the indexes", () => {
  test("is read back whole and reused, and the unread parts do not enter its identity", async () => {
    const inventory: AgentInventory = {
      objects: [{ name: "public.orders", columns: [], indexes: { unavailable: "not read" }, foreignKeys: [] }],
      unreadCatalogParts: [{ part: "indexes", reason: "row budget: 61204 rows > 50000 allowed" }],
    };
    const fingerprint = fingerprintInventory(inventory);
    // An older release computes the identity without knowing the field, and refuses a capture whose identity differs.
    expect(fingerprintInventory({ objects: inventory.objects })).toBe(fingerprint);
    const snapshot = { ...inventory, connectionId: "conn_1", fingerprint, capturedAtMs: 1 };
    const world = localWorldAt(ledgerFolder("agent-ledger-compat-"));
    const store = new AgentRunStore({ world });
    const opened = await store.openRun({
      mode: "agent",
      workflowType: "investigation",
      actor: { sessionId: "sess_1", role: "user" },
      connectionId: "conn_1",
      objective: "Which tables are there?",
    });
    await store.appendEvent(opened.runId, {
      kind: "context-captured",
      atMs: 2,
      fingerprint,
      tableCount: 1,
      snapshot,
    });

    const view = await new AgentRunStore({ world }).read(opened.runId);

    expect((await reusableSnapshot(view?.record.events ?? [], "conn_1"))?.snapshot).toEqual(snapshot);
  });
});

/**
 * An unfinished run in the form written after 2.7.0: its capture holds the objects packed under `packedSnapshot`. The
 * lines are what the store of that release wrote for this small schema.
 */
const PACKED_SCHEMA = path.resolve(import.meta.dir, "../../../fixtures/agent/packed-schema-ledger.ndjson");

describe("a ledger whose capture holds its schema packed", () => {
  test("is read back, and its schema is the one that was recorded", async () => {
    const view = await foldFixture(PACKED_SCHEMA);
    const events = view?.record.events ?? [];

    expect(view?.record.status).toBe("running");
    const capture = events.find((event) => event.kind === "context-captured");
    expect(capture).toMatchObject({ tableCount: 2, packedSnapshot: { objects: { count: 2 } } });
    // A release up to 2.7.0 finds no inventory it knows, and reads the schema again.
    expect(capture).not.toHaveProperty("snapshot");

    const kept = await reusableSnapshot(events, "conn_1");
    const schema = smallSchema(
      "customers; id bigint pk; name text",
      "orders; id bigint pk; customer_id bigint > customers.id; total numeric(12,2)",
    );
    expect(kept?.snapshot.objects).toEqual(schema.objects);
    expect(kept?.snapshot.fingerprint).toBe(fingerprintInventory(schema));
  });
});

describe("a run of a declared language resumed in a fresh process", () => {
  test("is offered its language's tools and judged by its verifier from the ledger alone", async () => {
    // The planted package engine's own declared language, served while its catalog is installed.
    await withCatalog(agentPackageLanguageCatalog({ honours: ["readOnly"] }), async () => {
      const dataDir = ledgerFolder("agent-ledger-compat-");
      const world = localWorldAt(dataDir);
      const opened = await new AgentRunStore({ world }).openRun({
        mode: "agent",
        workflowType: "investigation",
        statementLanguage: "acmeread" as AgentDeclaredLanguageId,
        actor: { sessionId: "sess_1", role: "user" },
        connectionId: "conn_acme",
        objective: "Which reads are slow?",
      });

      // A second store over the same world holds nothing in memory: the record is the ledger's.
      const view = await new AgentRunStore({ world }).read(opened.runId);
      const record = view?.record;
      if (record === undefined) throw new Error("no record");
      expect<string | undefined>(record.statementLanguage).toBe("acmeread");
      expect(selectAgentTools(record).map((tool) => tool.name)).toEqual(["run_read_query", "compose_report"]);
      expect(verifyRunGoal(record, servedClientPacks()).verifier).toBe("agent-investigation.1");
    });
  });
});

/**
 * The two generations of an investigation (#3889). Both ledgers were written by the code of commit 7a1727395c, the last
 * one whose investigation filed a report: its own store, loop and scripted model drove the runs, and the lines are what
 * the store wrote. Neither header names a goal rule, because that code left out the rule the SQL variant named.
 */
describe("an investigation recorded before a question ended in text", () => {
  const OF_THE_REPORT = path.resolve(import.meta.dir, "../../../fixtures/agent/pre-text-answer-finished-ledger.ndjson");

  test("the ledger is the old writer's: its header names no rule, and its ending records the old rule's verdict", () => {
    const lines = fs.readFileSync(OF_THE_REPORT, "utf8").trim().split("\n");
    const header = JSON.parse(lines[0] as string) as Record<string, unknown>;
    expect(header).toMatchObject({ kind: "run-opened", workflowType: "investigation", engine: "postgres" });
    expect(header).not.toHaveProperty("verifier");
    expect(JSON.parse(lines.at(-1) as string)).toMatchObject({
      event: { kind: "run-finished", goalVerdict: { outcome: "answered", verifier: "agent-investigation.1" } },
    });
  });

  test("it keeps its verdict and its tools, whatever rule the workflow names today", async () => {
    // The header names its engine, so the catalog that serves it is the one every published package states.
    await withCatalog(publishedServerCatalog(), async () => {
      const record = (await foldFixture(OF_THE_REPORT))?.record;
      if (record === undefined) throw new Error("no record");
      expect(requiredVariant("sql", "investigation", BUNDLED_CLIENT_PACKS).verifier).toBe("agent-investigation.2");
      expect(verifyRunGoal(record, servedClientPacks())).toEqual({
        outcome: "answered",
        verifier: "agent-investigation.1",
        unmet: [],
      });
      expect(selectAgentTools(record).map((tool) => tool.name)).toContain("compose_report");
    });
  });

  test("the same events under the new rule are no answer, so the header's rule is what decides", async () => {
    const { store, runId } = await replayed(OF_THE_REPORT, (line) =>
      line.replace('"engine":"postgres"', '"engine":"postgres","verifier":"agent-investigation.2"'),
    );
    const record = (await withCatalog(publishedServerCatalog(), () => store.read(runId)))?.record;
    if (record === undefined) throw new Error("no record");
    expect(verifyRunGoal(record, servedClientPacks())).toEqual({
      outcome: "unanswered",
      verifier: "agent-investigation.2",
      unmet: ["no-answer"],
    });
  });
});

import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { createLocalWorld } from "@workflow/world-local";
import { foldLedgerEntries } from "@/components/agent/timeline";
import type { AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import type { AgentGoalVerifierId } from "@/lib/agent/goal-verifier";
import { declaredPriorProgress } from "@/lib/agent/languages/server";
import { AgentRunService } from "@/lib/agent/run-service";
import { type AgentLedgerEntry, AgentRunStore } from "@/lib/agent/run-store";
import type {
  AgentArtifactReference,
  AgentDeclaredEvidenceKind,
  AgentRunActor,
  AgentRunEvent,
} from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import type { QueryResult } from "@/lib/types";
import { acmereadData, acmereadReadingData } from "../../../helpers/declared-agent-language";
import { mcpPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { withCatalog } from "../../../helpers/package-catalog";

/**
 * What a provider package's curated reading writes into a run's ledger, read back: the evidence event under Studio's
 * tag `declared-evidence`, its spelling, artifact and input values byte-equal, and a reading refusal under the
 * package's own code. The store reads a line by its kind alone, so a line whose spelling the installed catalog's
 * language no longer states still reads; the timeline says each in Studio's own sentence, and a resumed run is told it
 * in its reading's words, or in Studio's sentence naming the stored spelling where the language no longer declares it.
 *
 * Each case runs over a real `@workflow/world-local` ledger in a temporary directory, as run-store.test.ts does, with
 * a package engine installed that states the planted language `acmeread` (tests/helpers/declared-agent-language.ts),
 * with its curated reading `sample` (`acmereadReadingData`) or without it (`acmereadData`).
 */

const LANGUAGE = "acmeread";
const ENGINE = "acmereadingcodes";
const ACTOR: AgentRunActor = { sessionId: "sess_codes", role: "admin" };
const SAMPLED = "widgets-sampled" as AgentDeclaredEvidenceKind;
const OFFLINE = "sampler-offline" as AgentDeclaredEvidenceKind;

const dataDirs: string[] = [];

afterAll(() => {
  for (const dir of dataDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function freshStore(): AgentRunStore {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-reading-codes-"));
  dataDirs.push(dataDir);
  return new AgentRunStore({ world: createLocalWorld({ dataDir, recoverActiveRuns: false }) });
}

/**
 * `acmeread`'s data with its reading `sample`, whose evidence tells a resumed run the optional `filter` too, so a value
 * the model left out is seen filled.
 */
function readingData(): NonNullable<StatementLanguageData> {
  const data = acmereadReadingData(LANGUAGE, "run_acmecodes_read");
  const agent = data.agent as NonNullable<typeof data.agent>;
  const [reading] = agent.readings as NonNullable<typeof agent.readings>;
  const told = reading as NonNullable<typeof reading>;
  return {
    ...data,
    agent: {
      ...agent,
      readings: [
        {
          ...told,
          evidence: {
            ...told.evidence,
            priorProgress: [
              "The widgets of ",
              { fill: "space" },
              " under the filter '",
              { fill: "filter" },
              "' were already sampled, artifact ",
              { fill: "artifact" },
            ],
          },
        },
      ],
    },
  };
}

/** The catalog of Studio's engines and the package engine stating `acmeread`, with its reading where `reading`. */
function catalog(reading: boolean) {
  const data = reading ? readingData() : acmereadData(LANGUAGE, "run_acmecodes_read");
  return mcpPackageLanguageCatalog({ id: ENGINE, data });
}

function artifact(runId: string): AgentArtifactReference {
  return {
    correlationId: `corr-${randomUUID()}`,
    runId,
    operationId: `${LANGUAGE}.sample.read`,
    summary: { rowCount: 7, columnNames: ["widget"], elapsedMs: 4 },
  };
}

/** A run of `acmeread` on the package engine, `events` appended, read back through a second store on the same files. */
async function roundTrip(events: (runId: string) => readonly AgentRunEvent[]): Promise<{
  readonly written: readonly AgentRunEvent[];
  readonly read: readonly AgentRunEvent[];
}> {
  const store = freshStore();
  const record = await store.openRun({
    mode: "agent",
    actor: ACTOR,
    connectionId: "conn_codes",
    objective: "How healthy are the widgets?",
    statementLanguage: LANGUAGE as AgentStatementLanguageId,
    engine: ENGINE,
  });
  const written = events(record.runId);
  for (const event of written) await store.appendEvent(record.runId, event);
  const view = await store.read(record.runId);
  return { written, read: view?.record.events ?? [] };
}

const ledger = (events: readonly AgentRunEvent[]): AgentLedgerEntry[] =>
  events.map((event) => ({ kind: "event", event }));

describe("a provider package's curated reading in the run ledger", () => {
  test("a declared evidence line round-trips byte-equal with its spelling, artifact and input values", async () => {
    await withCatalog(catalog(true), async () => {
      const { written, read } = await roundTrip((runId): AgentRunEvent[] => [
        {
          kind: "declared-evidence",
          atMs: 10,
          event: SAMPLED,
          artifact: artifact(runId),
          values: { space: "w1", filter: "x" },
        },
        { kind: "declared-evidence", atMs: 11, event: OFFLINE, values: { space: "w2" } },
      ]);
      expect(read).toEqual(written);
      expect(JSON.stringify(read)).toBe(JSON.stringify(written));
    });
  });

  test("a package's reading refusal code round-trips through the ledger", async () => {
    await withCatalog(catalog(true), async () => {
      const refused: AgentRunEvent = {
        kind: "tool-refused",
        atMs: 12,
        stepId: "s1",
        refusal: { class: "reading-refused", reasonCode: "SAMPLER_OFFLINE" as never, elapsedMs: 9 },
      };
      const { written, read } = await roundTrip(() => [refused]);
      expect(JSON.stringify(read)).toBe(JSON.stringify(written));
      // Folded by the timeline into Studio's own sentence, the code as the detail.
      expect(foldLedgerEntries(ledger(read)).items[0]).toMatchObject({
        headline: "The engine's provider package refused the reading",
        detail: "SAMPLER_OFFLINE",
      });
    });
  });

  test("a declared evidence line whose spelling the run's language no longer declares stays readable and is told in Studio's sentence", async () => {
    // The installed package's language states no reading at all, so `widgets-sampled` is no spelling of it.
    await withCatalog(catalog(false), async () => {
      const { written, read } = await roundTrip((runId): AgentRunEvent[] => [
        { kind: "declared-evidence", atMs: 10, event: SAMPLED, artifact: artifact(runId), values: { space: "w1" } },
        { kind: "declared-evidence", atMs: 11, event: OFFLINE, values: { space: "w2" } },
      ]);
      expect(read).toEqual(written);
      const [completed, refusal] = read as Extract<AgentRunEvent, { kind: "declared-evidence" }>[];
      const items = foldLedgerEntries(ledger(read)).items;
      expect(items[0]).toMatchObject({
        tone: "progress",
        headline: "Recorded a reading its provider package declares",
        detail: "widgets-sampled: 7 row(s).",
        artifactId: completed?.artifact?.correlationId,
      });
      expect(items[1]).toMatchObject({
        tone: "neutral",
        headline: "The provider package recorded a fact about the engine",
        detail: "sampler-offline",
      });
      expect(declaredPriorProgress(LANGUAGE, completed as NonNullable<typeof completed>)).toBe(
        `A reading this run took is recorded as widgets-sampled, artifact ${completed?.artifact?.correlationId}, and its provider package no longer declares it; it is recorded, so do not take it again.`,
      );
      expect(declaredPriorProgress(LANGUAGE, refusal as NonNullable<typeof refusal>)).toBe(
        "A reading this run took is recorded as sampler-offline, and its provider package no longer declares it; it is recorded, so do not take it again.",
      );
    });
  });

  test("a resumed run is told a declared evidence event in its reading's words, filled with the values it covered", async () => {
    await withCatalog(catalog(true), async () => {
      const reference = artifact("run-told");
      const told = (event: Extract<AgentRunEvent, { kind: "declared-evidence" }>) =>
        declaredPriorProgress(LANGUAGE, event);
      expect(
        told({ kind: "declared-evidence", atMs: 1, event: SAMPLED, artifact: reference, values: { space: "w1" } }),
      ).toBe(`The widgets of w1 under the filter '' were already sampled, artifact ${reference.correlationId}`);
      expect(
        told({
          kind: "declared-evidence",
          atMs: 2,
          event: SAMPLED,
          artifact: reference,
          values: { space: "w1", filter: "x" },
        }),
      ).toBe(`The widgets of w1 under the filter 'x' were already sampled, artifact ${reference.correlationId}`);
      expect(told({ kind: "declared-evidence", atMs: 3, event: OFFLINE, values: { space: "w2" } })).toBe(
        "No sampler answers in space w2.",
      );
      // A spelling outside a plain name is named quoted, so a stored spelling never ends a line of the prompt.
      expect(
        told({ kind: "declared-evidence", atMs: 4, event: "a b\nc" as AgentDeclaredEvidenceKind, values: {} }),
      ).not.toContain("\n");
    });
  });

  test("a run whose provider package dropped its curated reading is read and finishes with its rule withdrawn, no verdict", async () => {
    // The package's language is still served and states no reading: the reading's rule resolves no more, and the
    // reading's workflow has no variant on the language, the case a package update that drops a reading leaves.
    const withdrawn = `agent-database-assessment-${LANGUAGE}.1` as AgentGoalVerifierId;
    await withCatalog(catalog(false), async () => {
      const store = freshStore();
      const service = new AgentRunService({
        store,
        resources: {
          tracker: new ExecutionBudgetTracker(),
          artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 4 }),
        },
      });
      const { runId } = await store.openRun({
        mode: "agent",
        actor: ACTOR,
        connectionId: "conn_codes",
        objective: "How healthy are the widgets?",
        workflowType: "database-assessment",
        statementLanguage: LANGUAGE as AgentStatementLanguageId,
        verifier: withdrawn,
        engine: ENGINE,
      });
      await store.appendEvent(runId, { kind: "run-started", atMs: 1, mode: "agent" });
      expect((await store.read(runId))?.record.status).toBe("running");

      await service.finish(runId, "succeeded");

      const ending = (await store.read(runId))?.record.events.at(-1);
      expect(ending).toMatchObject({ kind: "run-finished", status: "succeeded", goalRuleWithdrawn: withdrawn });
      expect(ending).not.toHaveProperty("goalVerdict");
    });
  });
});

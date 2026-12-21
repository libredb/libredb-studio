/**
 * Agent mode offers and records a recommendation card a provider package's engine's statement language states as data
 * (src/lib/agent/languages/declared-card.ts, through the server facet of src/lib/agent/languages/declared-server.ts
 * and `recommendChangeTool` in src/lib/agent/tools.ts): the card is offered as `recommend_change` in the workflow of
 * the reading it names and in no other; a call is parsed by the input composed from the card's fields, its evidence is
 * verified against the run's ledger, its values are read by the SDK's reader of a card's values, a fault refused in the
 * SDK's sentence, and only then is the package's check called with the card's values; a refusal of
 * the check is told at each field in its declared sentence and records nothing; a recorded card is stored flat under
 * its declared word with its fields as members and read back as written; and a stored card the language no longer
 * declares, by its word or by its members, is told in Studio's own sentence naming the word.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); the engine states the planted language of `acmereadCardData`
 * (tests/helpers/declared-agent-language.ts), whose register row grants it by the data's digest, and the package's card
 * check calls the hook the case sets. A drive is the real `runInvestigation` over a real ledger in a scratch directory
 * and a scripted model (tests/helpers/declared-reading-drive.ts). Paths are built with `path.join` and no file mode,
 * link or line ending is read, so every platform takes the same steps; no case awaits a timer; every password and
 * marker is generated at run time.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type AgentCardValueRule, agentCardValueSentence, readAgentCardValues } from "@libredb/provider-sdk/calls";
import type { AgentRecommendationCard, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { declaredCardFills, fillAgentText } from "@/lib/agent/languages/declared-words";
import { servedClientPacks } from "@/lib/agent/languages/server";
import { AgentRunStore } from "@/lib/agent/run-store";
import { agentToolDefinition, selectAgentTools } from "@/lib/agent/tools";
import { AGENT_EVIDENCE_CONTRACT } from "@/lib/agent/tool-contracts";
import type { AgentRunEvent } from "@/lib/agent/types";
import { clearProviderCache } from "@/lib/db/factory";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { bundledPackage } from "../../../../scripts/bundled-set.mjs";
import { acmereadCardData } from "../../../helpers/declared-agent-language";
import { driveDeclaredReading, toolMessagesOf, userMessagesOf } from "../../../helpers/declared-reading-drive";
import { admittedManifest, declaredLanguageSha256, withStatementLanguageData } from "../../../helpers/package-catalog";
import { admitSessionPackages, setHooks } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import { answersProse, callsTool, type ScriptedTurn, type Turn } from "../../../isolated/fixtures/agent-scripted-model";
import { chatToolCallStream } from "../../../isolated/fixtures/agent-transport";
import { localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const ROOT = path.resolve(import.meta.dir, "../../../..");

/** The planted language, its engine, and the data it states: the gauge reading and the resize card. */
const LANGUAGE = "acmecardrun";
const ENGINE = "acmecardrunengine";
const DATA = acmereadCardData(LANGUAGE, "run_acmecardrun_read");
const CARD = (DATA.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>).card as AgentRecommendationCard;

/** The engine edit that states `DATA` and requests its language. */
const statesLanguage = (engine: Record<string, Record<string, unknown>>) => {
  engine.agent = { statementLanguage: DATA.name };
  withStatementLanguageData(engine as never, DATA);
};

const providers = scratchDirectory("studio-declared-card-");
beforeAll(async () => {
  await admitSessionPackages(
    providers,
    [
      {
        name: "acme-card-run",
        engine: ENGINE,
        honours: ["readOnly"],
        offered: ["agent.reading"],
        edit: statesLanguage,
      },
    ],
    {
      [ENGINE]: {
        agentExecution: true,
        readRootsRequired: false,
        deniedFileAccessRefusal: null,
        statementLanguage: DATA.name,
        languageSha256: declaredLanguageSha256(
          admittedManifest(ENGINE, statesLanguage, ["readOnly"], (manifest) => {
            (manifest.calls as Record<string, unknown>).agent = { reading: "offered" };
          }),
        ),
      },
    },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
  expect(await releaseLedgerFolders()).toEqual([]);
});

/** Hooks of the engine's package: each reading answers two rows, and the card check answers `check`. */
function hooks(check: (values: unknown) => unknown): unknown[] {
  const checked: unknown[] = [];
  setHooks(ENGINE, {
    open: () => Promise.resolve({ handle: { session: randomUUID() } }),
    close: () => Promise.resolve(),
    execute: () => Promise.resolve({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }),
    reading: () =>
      Promise.resolve({ kind: "rows", columns: [{ name: "widget", type: "text" }], rows: [["w0"], ["w1"]] }),
    checkResize: (values) => {
      checked.push(values);
      return check(values);
    },
  });
  return checked;
}

/** The card's own members a case writes, beside Studio's three. */
const RESIZE = { space: "w1", ownerKind: "Deployment", current: { limits: { low: "2" } } };

/**
 * A recommend_change call of the card with `members`, a rationale among them where a case writes its own, citing the
 * artifact the run was handed last, or `cited` where it is given.
 */
const recommends =
  (members: Record<string, unknown>, cited?: string): ScriptedTurn =>
  (turn: Turn): Response => {
    const stored = cited ?? [...turn.transcript.matchAll(/Stored as artifact ([0-9a-f-]{36})/g)].at(-1)?.[1];
    if (stored === undefined) throw new Error("the run was handed no artifact to cite");
    const call = {
      change: "resize",
      rationale: "The gauge reads low.",
      ...members,
      evidence: [{ source: "artifact", correlationId: stored }],
    };
    return chatToolCallStream("recommend_change", JSON.stringify(call), `call_card_${randomUUID()}`);
  };

/** One drive of the gauge's workflow with `turns`, a gauge of space w1 first. */
const driveCard = (turns: readonly ScriptedTurn[], prior: readonly AgentRunEvent[] = []) =>
  driveDeclaredReading(ENGINE, {
    workflowType: "query-optimization",
    prior,
    turns: [callsTool("gauge_widgets", { space: "w1" }, "call_gauge"), ...turns],
  });

/** The recommendation events of a run. */
const recommendations = (events: readonly AgentRunEvent[]) => events.filter((event) => event.kind === "recommendation");

describe("a package engine's declared recommendation card", () => {
  test("a package engine's declared card is offered as recommend_change in its reading's workflow and nowhere else", async () => {
    const language = LANGUAGE as never;
    // The offer: the gauge's workflow holds the declared read, the reading's tool, the card and the report, and keeps
    // the reading's tool and the card on a narrowed run; no other workflow of the language is offered the card.
    const tools = selectAgentTools({ mode: "agent", workflowType: "query-optimization", statementLanguage: language });
    expect<readonly string[]>(tools.map((tool) => tool.name)).toEqual([
      "run_read_query",
      "gauge_widgets",
      "recommend_change",
      "compose_report",
    ]);
    const variants = servedClientPacks()[language]?.variants ?? {};
    expect<readonly string[] | undefined>(variants["query-optimization"]?.narrowedExtras).toEqual([
      "gauge_widgets",
      "recommend_change",
    ]);
    const definition = agentToolDefinition(language, "query-optimization", "recommend_change");
    // Elsewhere recommend_change is Studio's own definition where a workflow offers it at all (the operations
    // workflow's reference card), never the declared card's.
    for (const [workflow, variant] of Object.entries(variants)) {
      if (workflow === "query-optimization" || !variant?.tools.includes("recommend_change")) continue;
      expect(agentToolDefinition(language, workflow as never, "recommend_change")).not.toBe(definition);
    }
    expect(definition).toBe(tools[2] as typeof definition);
    expect(definition.description).toBe(`${CARD.tool.description as string} ${AGENT_EVIDENCE_CONTRACT}`);

    // The record: a call citing the gauge is checked by the package with the card's values alone, deep-frozen, then
    // recorded, and the model is told the card's declared recorded text.
    const checked = hooks(() => ({ accepted: true }));
    const run = await driveCard([recommends(RESIZE), answersProse("Done.")]);
    expect(checked).toEqual([RESIZE]);
    expect(Object.isFrozen(checked[0])).toBe(true);
    expect(Object.isFrozen((checked[0] as typeof RESIZE).current.limits)).toBe(true);
    expect(recommendations(run.events)).toHaveLength(1);
    expect(toolMessagesOf(run.turns[2]).join("\n")).toContain(
      fillAgentText(CARD.text.recorded, { space: "w1", ownerKind: "Deployment" }),
    );
  });

  test("a card the package's check refuses is refused at each field in the declared sentence, and nothing is recorded", async () => {
    const [notASize] = CARD.checkRefusals.answered;
    if (notASize === undefined) throw new Error("the card declares no answered refusal");
    hooks(() => ({
      accepted: false,
      refusals: [{ code: notASize.code, field: "current.limits.low" }, { code: notASize.code }],
    }));
    const refused = await driveCard([recommends(RESIZE), answersProse("Done.")]);
    expect(recommendations(refused.events)).toEqual([]);
    expect<unknown>(refused.events.find((event) => event.kind === "call-declined")).toMatchObject({
      tool: "recommend_change",
      reasonCode: "INVALID_TOOL_INPUT",
      detail: `current.limits.low: ${notASize.sentence}\n${notASize.sentence}`,
    });

    // A check that answers outside what the card declares is told the card's generic refusal, and records nothing.
    hooks(() => ({ accepted: false, refusals: [{ code: "never-declared" }] }));
    const failed = await driveCard([recommends(RESIZE), answersProse("Done.")]);
    expect(recommendations(failed.events)).toEqual([]);
    expect<unknown>(failed.events.find((event) => event.kind === "call-declined")).toMatchObject({
      reasonCode: "INVALID_TOOL_INPUT",
      detail: CARD.checkRefusals.failed.sentence,
    });
  });

  test("a card with unverifiable evidence is refused before the package is called", async () => {
    const checked = hooks(() => ({ accepted: true }));
    const run = await driveCard([recommends(RESIZE, randomUUID()), answersProse("Done.")]);
    expect(checked).toEqual([]);
    expect(recommendations(run.events)).toEqual([]);
    expect<unknown>(run.events.find((event) => event.kind === "call-declined")).toMatchObject({
      tool: "recommend_change",
      reasonCode: "UNVERIFIABLE_EVIDENCE",
    });

    // A label that is no DNS label is refused by the composed input, before the evidence and the package; so is a
    // rationale past 2,048 code units or holding a control character, the text rule of a curated reading's field.
    for (const members of [
      { ...RESIZE, space: "Not A Label" },
      { ...RESIZE, rationale: "r".repeat(2049) },
      { ...RESIZE, rationale: "Low\u0007 usage." },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time: each case reads its own ledger.
      const malformed = await driveCard([recommends(members), answersProse("Done.")]);
      expect(checked).toEqual([]);
      expect<unknown>(malformed.events.find((event) => event.kind === "call-declined")).toMatchObject({
        reasonCode: "INVALID_TOOL_INPUT",
      });
    }
    // A rationale of exactly 2,048 code units is recorded.
    const longest = await driveCard([recommends({ ...RESIZE, rationale: "r".repeat(2048) }), answersProse("Done.")]);
    expect(recommendations(longest.events)).toHaveLength(1);
  });

  test("a card leaf's value fault is refused in the SDK's sentence at its path, and the package is not called", async () => {
    const checked = hooks(() => ({ accepted: true }));
    const sentence = (rule: AgentCardValueRule, path: string) => agentCardValueSentence({ rule, path });
    // A text leaf blank, past its length or holding a control character is read by the SDK's reader of a card's
    // values once the evidence is verified, and each refusal is one line.
    const cases: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ ...RESIZE, ownerKind: "   " }, sentence("card-field-not-value", "ownerKind")],
      [{ ...RESIZE, ownerKind: "D".repeat(65) }, sentence("card-field-not-value", "ownerKind")],
      [{ ...RESIZE, ownerKind: "Deploy\u0007ment" }, sentence("card-field-character", "ownerKind")],
      [
        { ...RESIZE, ownerKind: "", current: { limits: { low: "2".repeat(33) } } },
        `${sentence("card-field-not-value", "ownerKind")}\n${sentence("card-field-not-value", "current.limits.low")}`,
      ],
    ];
    for (const [members, detail] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one drive at a time: each case reads its own ledger.
      const refused = await driveCard([recommends(members), answersProse("Done.")]);
      expect(recommendations(refused.events)).toEqual([]);
      expect<unknown>(refused.events.find((event) => event.kind === "call-declined")).toMatchObject({
        tool: "recommend_change",
        reasonCode: "INVALID_TOOL_INPUT",
        detail,
      });
    }
    // A label that is no DNS label is refused by the leaf that shows the model the SDK's pattern, in the same sentence.
    const label = await driveCard([recommends({ ...RESIZE, space: "Not A Label" }), answersProse("Done.")]);
    expect<unknown>(label.events.find((event) => event.kind === "call-declined")).toMatchObject({
      tool: "recommend_change",
      reasonCode: "INVALID_TOOL_INPUT",
      detail: expect.stringContaining(`space: ${sentence("card-field-not-value", "space")}`),
    });
    expect(checked).toEqual([]);
  });

  test("a recorded card is stored flat under its declared word and read back from the ledger byte-equal", async () => {
    hooks(() => ({ accepted: true }));
    const run = await driveCard([recommends(RESIZE), answersProse("Done.")]);
    const [recorded] = recommendations(run.events);
    if (recorded === undefined) throw new Error("no card was recorded");
    const evidence = (recorded as { evidence: unknown }).evidence;
    // Flat: Studio's members and the card's own fields, one object, in the order the call was recorded and the ledger
    // stamped it.
    expect(JSON.stringify(recorded)).toBe(
      JSON.stringify({
        kind: "recommendation",
        change: "resize",
        ...RESIZE,
        rationale: "The gauge reads low.",
        evidence,
        atMs: recorded.atMs,
      }),
    );
    // Read back by a second store over the same files, as a later request reads it.
    const store = new AgentRunStore({ world: localWorldAt(run.dataDir) });
    const view = await store.read(run.record.runId);
    expect(JSON.stringify(recommendations(view?.record.events ?? []))).toBe(JSON.stringify([recorded]));

    // A resumed run is told the card in its declared prior progress text.
    const resumed = await driveCard([answersProse("Done.")], [recorded]);
    expect(userMessagesOf(resumed.turns[0]).join("\n")).toContain(
      fillAgentText(CARD.text.priorProgress, { space: "w1", ownerKind: "Deployment" }),
    );

    // Kubernetes' card reads a resources line its legacy module stored, member for member, and its quoted line reads
    // as the legacy timeline wrote it.
    const manifest = JSON.parse(fs.readFileSync(bundledPackage(ROOT, "provider-kubernetes").manifestFile, "utf8")) as {
      engines: { statementLanguageData: { agent: { card: AgentRecommendationCard } } }[];
    };
    const kubernetes = manifest.engines[0]?.statementLanguageData.agent.card as AgentRecommendationCard;
    const legacy = {
      namespace: "shop",
      ownerKind: "Deployment",
      ownerName: "web",
      container: "app",
      current: { requests: { cpu: "250m" }, limits: {} },
      proposed: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "256Mi" } },
    };
    const read = readAgentCardValues(kubernetes, legacy);
    if (read.kind !== "read") throw new Error(`the legacy line is refused: ${JSON.stringify(read.refusals)}`);
    expect(read.values).toEqual(legacy);
    expect(fillAgentText(kubernetes.timeline.quoted, declaredCardFills(kubernetes.fields, read.values))).toBe(
      "Deployment/web, container app: requests cpu 250m, memory unset to cpu 100m, memory 128Mi; limits unset to cpu unset, memory 256Mi",
    );
  });

  test("a stored card its language no longer declares is shown as Studio's stated sentence with the word", async () => {
    hooks(() => ({ accepted: true }));
    const evidence = [{ source: "artifact" as const, correlationId: randomUUID() }] as const;
    const stored = (members: Record<string, unknown>): AgentRunEvent =>
      ({ kind: "recommendation", atMs: 1, rationale: "Earlier.", evidence, ...members }) as unknown as AgentRunEvent;
    const run = await driveCard(
      [answersProse("Done.")],
      [
        // A word the language no longer declares, and the card's word with a member its card no longer reads.
        stored({ change: "regrow", space: "w2" }),
        stored({ change: "resize", ...RESIZE, retired: "x" }),
        // Two words an earlier Studio's own card recorded, as it stored them: no card of this language reads either.
        stored({
          change: "resources",
          namespace: "shop",
          ownerKind: "Deployment",
          ownerName: "web",
          container: "app",
          current: { requests: { cpu: "250m" }, limits: {} },
          proposed: { requests: { cpu: "100m" }, limits: {} },
        }),
        stored({ change: "document-index", collection: "orders", keys: { customer: 1, status: -1 } }),
      ],
    );
    const opening = userMessagesOf(run.turns[0]).join("\n");
    for (const word of ["regrow", "resize", "resources", "document-index"]) {
      expect(opening).toContain(
        `A change was already recommended under the card ${word}, which its provider package no longer declares; it is recorded, so do not propose it a second time.`,
      );
    }
  });
});

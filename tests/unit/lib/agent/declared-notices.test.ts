/**
 * What a run of a curated reading's workflow is told from the reading a provider package's statement language states
 * as data (src/lib/agent/languages/declared-readings.ts, read by the run loop in src/lib/agent/investigation.ts): a
 * report held for a declared shortfall is answered in that shortfall's declared notice, read by the run's own language;
 * and the run that holds the reading's evidence for the first time is told the reading's declared held notice, once,
 * after every result its turn owes.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts); each engine states a planted language with one curated reading
 * (tests/helpers/declared-agent-language.ts) its register row grants by the data's digest. A drive is the real
 * `runInvestigation` over a real ledger and a scripted model (tests/helpers/declared-reading-drive.ts). No case awaits
 * a timer, no file mode, link or line ending is read, and every password and marker is generated at run time.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rowsSource } from "@libredb/provider-sdk/calls";
import type { AgentCuratedReading, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { clearProviderCache } from "@/lib/db/factory";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { acmereadReadingData } from "../../../helpers/declared-agent-language";
import { driveDeclaredReading, toolMessagesOf, userMessagesOf } from "../../../helpers/declared-reading-drive";
import { admittedManifest, declaredLanguageSha256, withStatementLanguageData } from "../../../helpers/package-catalog";
import { admitSessionPackages, type SessionPackage, setHooks } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import { answersProse, callsTool, type Turn } from "../../../isolated/fixtures/agent-scripted-model";
import { chatToolCallStream } from "../../../isolated/fixtures/agent-transport";
import { releaseLedgerFolders } from "../../../helpers/local-world";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** `label` and a marker generated at run time, so a sentence found in a request is the declared one. */
const marked = (label: string) => `${label} ${randomUUID()}.`;

/** The language whose reading is judged on the held bar and states a held notice, and its engine. */
const HELD = "acmenoticeheld";
const HELD_ENGINE = "acmenoticeheldengine";
/** The language whose reading is judged on the cited bar and states no held notice, and its engine. */
const CITED = "acmenoticecited";
const CITED_ENGINE = "acmenoticecitedengine";

/** `acmereadReadingData`'s language named `name`, its one reading changed by `change`. */
function withReading(
  name: string,
  change: (reading: AgentCuratedReading) => AgentCuratedReading,
): NonNullable<StatementLanguageData> {
  const data = acmereadReadingData(name, `run_${name}_read`);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  const [reading] = agent.readings as readonly AgentCuratedReading[];
  return { ...data, agent: { ...agent, readings: [change(reading as AgentCuratedReading)] } };
}

const HELD_NOTICE = marked("You hold a widget sample: cite it in your report.");
const NONE_NOTICE = marked("Call sample_widgets on the space before you report.");
const HELD_DATA = withReading(HELD, (reading) => ({
  ...reading,
  evidence: { ...reading.evidence, heldNotice: HELD_NOTICE },
  goal: {
    ...reading.goal,
    shortfalls: { ...reading.goal.shortfalls, none: { ...reading.goal.shortfalls.none, notice: NONE_NOTICE } },
  },
}));
const UNCITED_NOTICE = marked("Cite the sample_widgets artifact in a claim.");
const CITED_DATA = withReading(CITED, (reading) => ({
  ...reading,
  goal: {
    verifier: `agent-database-assessment-${CITED}.1`,
    bar: "cited",
    shortfalls: {
      ...reading.goal.shortfalls,
      uncited: { id: "no-widget-citation", sentence: "No sample is cited.", notice: UNCITED_NOTICE },
    },
  },
}));

/** The engine edit that states `data` and requests its language. */
const statesLanguage =
  (data: NonNullable<StatementLanguageData>) => (engine: Record<string, Record<string, unknown>>) => {
    engine.agent = { statementLanguage: data.name };
    withStatementLanguageData(engine as never, data);
  };
const packageOf = (name: string, engine: string, data: NonNullable<StatementLanguageData>): SessionPackage => ({
  name,
  engine,
  honours: ["readOnly"],
  offered: ["agent.reading"],
  edit: statesLanguage(data),
});
/** The register row of `engine`: agent execution, and its language granted by the digest of the data it declares. */
const rowOf = (engine: string, data: NonNullable<StatementLanguageData>) => ({
  agentExecution: true,
  readRootsRequired: false,
  deniedFileAccessRefusal: null,
  statementLanguage: data.name,
  languageSha256: declaredLanguageSha256(
    admittedManifest(engine, statesLanguage(data), ["readOnly"], (manifest) => {
      (manifest.calls as Record<string, unknown>).agent = { reading: "offered" };
    }),
  ),
});

const providers = scratchDirectory("studio-declared-notices-");
beforeAll(async () => {
  await admitSessionPackages(
    providers,
    [packageOf("acme-notice-held", HELD_ENGINE, HELD_DATA), packageOf("acme-notice-cited", CITED_ENGINE, CITED_DATA)],
    { [HELD_ENGINE]: rowOf(HELD_ENGINE, HELD_DATA), [CITED_ENGINE]: rowOf(CITED_ENGINE, CITED_DATA) },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
  expect(await releaseLedgerFolders()).toEqual([]);
});

/** Hooks of `engine`'s package: each reading answers two rows, each statement one row. */
function answersEverything(engine: string): void {
  setHooks(engine, {
    open: () => Promise.resolve({ handle: { session: randomUUID() } }),
    close: () => Promise.resolve(),
    execute: () =>
      Promise.resolve({
        results: [rowsSource([{ name: "n", type: "int4" }], [[1]])],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      }),
    reading: () =>
      Promise.resolve({
        kind: "rows",
        columns: [{ name: "widget", type: "text" }],
        rows: [["w0"], ["w1"]],
      }),
  });
}

/** A report whose one claim cites the artifact the run was handed first, or last. */
const reportOn =
  (which: "first" | "last"): ((turn: Turn) => Response) =>
  (turn) => {
    const stored = [...turn.transcript.matchAll(/Stored as artifact (r[1-9]\d*)/g)].map((match) => match[1]);
    const cited = which === "first" ? stored[0] : stored.at(-1);
    if (cited === undefined) throw new Error("the run was handed no artifact to cite");
    const claims = [{ claim: "The widgets were read.", evidence: [{ source: "artifact", correlationId: cited }] }];
    return chatToolCallStream("compose_report", JSON.stringify({ claims }), `call_report_${randomUUID()}`);
  };

/** The guidance the run's ledger records as delivered, by notice, in order. */
const guidance = (events: readonly { kind: string; notice?: string }[]) =>
  events.flatMap((event) => (event.kind === "guidance-issued" ? [event.notice] : []));

describe("what a curated reading's run is told from its declared words", () => {
  test("a reading workflow's run is told the declared shortfall and held notices", async () => {
    answersEverything(HELD_ENGINE);
    const run = await driveDeclaredReading(HELD_ENGINE, {
      workflowType: "database-assessment",
      turns: [
        callsTool("run_read_query", { statement: JSON.stringify({ read: "topics" }) }, "call_read"),
        // A report resting on a read of its own and on no reading: held, and told the `none` shortfall's notice.
        reportOn("first"),
        callsTool("sample_widgets", { space: "w1" }, "call_sample"),
        reportOn("last"),
      ],
    });

    const held = run.events.find((event) => event.kind === "call-held");
    expect<unknown>(held).toMatchObject({ tool: "compose_report", shortfall: "no-widget-sample" });
    expect(toolMessagesOf(run.turns[2]).join("\n")).toContain(NONE_NOTICE);
    // Narrowed as the held run's fix is in reach: the reading's tool is the variant's narrowed extra.
    expect(
      ((run.turns[2]?.body.tools ?? []) as { function?: { name?: string } }[])
        .map((tool) => tool.function?.name)
        .sort(),
    ).toEqual(["compose_report", "read_result", "sample_widgets"]);

    // The held notice follows the turn that took the reading, after its result, and before nothing else.
    expect(userMessagesOf(run.turns[2]).join("\n")).not.toContain(HELD_NOTICE);
    expect(userMessagesOf(run.turns[3]).filter((message) => message.includes(HELD_NOTICE))).toHaveLength(1);
    expect(guidance(run.events)).toContain("usage-bar");
    expect(run.events.some((event) => event.kind === "report-composed")).toBe(true);
  });

  test("a report that cites none of the run's readings is held in the uncited shortfall's declared notice", async () => {
    answersEverything(CITED_ENGINE);
    const run = await driveDeclaredReading(CITED_ENGINE, {
      workflowType: "database-assessment",
      turns: [
        callsTool("run_read_query", { statement: JSON.stringify({ read: "topics" }) }, "call_read"),
        callsTool("sample_widgets", { space: "w1" }, "call_sample"),
        reportOn("first"),
        reportOn("last"),
      ],
    });

    expect<unknown>(run.events.find((event) => event.kind === "call-held")).toMatchObject({
      tool: "compose_report",
      shortfall: "no-widget-citation",
    });
    expect(toolMessagesOf(run.turns[3]).join("\n")).toContain(UNCITED_NOTICE);
    // This reading states no held notice, so a run that holds it is told none.
    expect(guidance(run.events)).not.toContain("usage-bar");
    expect(run.events.some((event) => event.kind === "report-composed")).toBe(true);
  });

  test("a question that may read data takes the reading too, and is told nothing of the workflow it belongs to", async () => {
    answersEverything(HELD_ENGINE);
    const run = await driveDeclaredReading(HELD_ENGINE, {
      workflowType: "investigation",
      permission: "read-data",
      turns: [callsTool("sample_widgets", { space: "w1" }, "call_sample"), reportOn("last")],
    });

    const offered = ((run.turns[0]?.body.tools ?? []) as { function?: { name?: string; description?: string } }[]).map(
      ({ function: tool }) => tool,
    );
    expect(offered.find((tool) => tool?.name === "sample_widgets")?.description).toBe(
      HELD_DATA.agent?.readings?.[0]?.tool.description as string,
    );
    expect(run.events.some((event) => event.kind === "declared-evidence" && event.artifact !== undefined)).toBe(true);
    // The notice says what the reading's own workflow is judged on, and names tools this run does not hold.
    expect(run.turns.flatMap((turn) => userMessagesOf(turn)).join("\n")).not.toContain(HELD_NOTICE);
    expect(guidance(run.events)).not.toContain("usage-bar");
    expect(run.events.find((event) => event.kind === "run-finished")).toMatchObject({
      status: "succeeded",
      goalVerdict: { outcome: "answered", verifier: "agent-investigation.1" },
    });
  });

  test("a held notice is told once however many readings the run holds", async () => {
    answersEverything(HELD_ENGINE);
    const run = await driveDeclaredReading(HELD_ENGINE, {
      workflowType: "database-assessment",
      turns: [
        callsTool("sample_widgets", { space: "w1" }, "call_one"),
        callsTool("sample_widgets", { space: "w2" }, "call_two"),
        answersProse("Done."),
      ],
    });

    expect(guidance(run.events).filter((notice) => notice === "usage-bar")).toHaveLength(1);
    const told = run.turns.map((turn) => userMessagesOf(turn).filter((message) => message.includes(HELD_NOTICE)));
    expect(told[1]).toHaveLength(1);
    expect(told[2]).toHaveLength(1);
  });
});

describe("an investigation in a provider package's own language", () => {
  test("files its report under the rule its package names, and a text does not end it (#3889)", async () => {
    answersEverything(HELD_ENGINE);
    const run = await driveDeclaredReading(HELD_ENGINE, {
      workflowType: "investigation",
      turns: [
        callsTool("run_read_query", { statement: JSON.stringify({ read: "topics" }) }, "call_read"),
        answersProse("There are two topics."),
        reportOn("first"),
      ],
    });

    expect(run.record.verifier).toBe("agent-investigation.1");
    expect(guidance(run.events)).toEqual(["report-reminder"]);
    expect(run.events.at(-1)).toMatchObject({
      kind: "run-finished",
      stopReason: "report-composed",
      goalVerdict: { outcome: "answered", verifier: "agent-investigation.1" },
    });
  });
});

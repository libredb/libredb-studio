/**
 * kubectl's two curated readings as the manifest states them (`statementLanguageData.agent.readings`) and as the
 * package answers them through its `agent.reading` call: held by the SDK kit's `checkAgentReading`, which reads the
 * manifest, builds and checks the request and reads the answer as Studio's host does, over a session the record opened
 * under the agent read-only profile against a fake API server.
 *
 * The titles of Studio's legacy kubectl-tools test that state a fact the package now holds keep their titles here: the
 * refusal and its words, the advice past the ceiling and past the byte budget, a reading answered whole within its
 * ceiling, and an input refused before anything is sent. The audited call, its charge, the repair ledger, the run's
 * byte measure and the untrusted fence stay Studio's agent mode (the case table names each home).
 *
 * tests/fixtures/legacy-readings.json holds the legacy kubectl agent leg's words for both readings and the card (the
 * client and server packs, the refusal text and the card's record), rendered for the fixed values it names, written by
 * the lane's generator from Studio's tree on the branch's base, never typed.
 */
import { describe, expect, test } from "bun:test";
import {
  type AgentReadingAnswer,
  type CallContext,
  defineProvider,
  type OpenPolicy,
} from "@libredb/provider-sdk/calls";
import type { AgentCuratedReading, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { checkAgentReading } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacy from "../fixtures/legacy-readings.json" with { type: "json" };
import { CLUSTER_USAGE_FIELDS, WORKLOAD_PROFILE_FIELDS } from "../../src/agent-readings";
import { KUBERNETES_FUNCTIONS } from "../../src/functions";
import { MACHINE_PROFILE_SENTENCE } from "../../src/machine-read";
import { kubernetesProviderImpl } from "../../src/provider";
import { fakeCluster } from "../helpers/cluster";
import { declaredEnv } from "../helpers/connection";
import { listAnswer, type RouteAnswer, routes, sentLines } from "../helpers/console";
import { GROUPS_DISCOVERY } from "../helpers/discovery";
import { AGENT_STATEMENTS, openContext } from "../helpers/served";
import { jsonAnswer, type KubernetesAnswerFn, recordingKubernetesTransport } from "../helpers/transport";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const readings = engine?.statementLanguageData?.agent?.readings ?? [];

/** The reading the manifest states under `id`. */
function stated(id: string): AgentCuratedReading {
  const reading = readings.find((entry) => entry.id === id);
  if (reading === undefined) throw new Error(`the manifest states no reading ${id}`);
  return reading;
}

type Part = string | { readonly fill: string };

/** A text of the data, its fills filled from `values`; a fill with no value fails the case by name. */
function filled(parts: string | readonly Part[], values: Readonly<Record<string, string>> = {}): string {
  if (typeof parts === "string") return parts;
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      const value = values[part.fill];
      if (value === undefined) throw new Error(`no value for the fill ${part.fill}`);
      return value;
    })
    .join("");
}

type Json = Record<string, unknown>;

const METRICS = "GET /apis/metrics.k8s.io/v1beta1/namespaces/shop/pods?limit=500";
const PODS = "GET /api/v1/namespaces/shop/pods?limit=500";
const REPLICA_SETS = "GET /apis/apps/v1/namespaces/shop/replicasets?limit=500";
const JOBS = "GET /apis/batch/v1/namespaces/shop/jobs?limit=500";
const DEPLOYMENTS = "GET /apis/apps/v1/namespaces/shop/deployments?limit=500";
const PROFILE_LINES = [
  DEPLOYMENTS,
  "GET /apis/apps/v1/namespaces/shop/statefulsets?limit=500",
  "GET /apis/apps/v1/namespaces/shop/daemonsets?limit=500",
  JOBS,
  "GET /apis/batch/v1/namespaces/shop/cronjobs?limit=500",
  REPLICA_SETS,
  PODS,
  "GET /api/v1/namespaces/shop/events?limit=500&fieldSelector=type%3DWarning",
];

/** A pod of the namespace shop with `count` containers and no owner. */
function pod(name: string, count: number): Json {
  return {
    metadata: { name, namespace: "shop" },
    spec: { containers: Array.from({ length: count }, (_, index) => ({ name: `c${index}` })) },
  };
}

/**
 * The usage reading's lists, answering `pods` and no sample, owner or job; the two the selector narrows carry it where
 * a test names one.
 */
function usageRoutes(pods: readonly Json[], selector?: string): Record<string, RouteAnswer> {
  const narrowed = (line: string) =>
    selector === undefined ? line : `${line}&labelSelector=${encodeURIComponent(selector)}`;
  return {
    [narrowed(METRICS)]: listAnswer([]),
    [narrowed(PODS)]: listAnswer(pods),
    [REPLICA_SETS]: listAnswer([]),
    [JOBS]: listAnswer([]),
  };
}

/** The workload profile's lists, each empty but the Deployments, `count` of them with no replica. */
function profileRoutes(count: number): Record<string, RouteAnswer> {
  const deployments = Array.from({ length: count }, (_, index) => ({
    metadata: { name: `web-${index}`, namespace: "shop" },
    spec: { replicas: 0, template: { spec: { containers: [{ name: "app" }] } } },
    status: {},
  }));
  return Object.fromEntries(PROFILE_LINES.map((line) => [line, listAnswer(line === DEPLOYMENTS ? deployments : [])]));
}

/** The groups discovery serves, without metrics.k8s.io. */
function groupsWithoutMetrics(): Json {
  const items = GROUPS_DISCOVERY.items as readonly { readonly metadata: { readonly name?: string } }[];
  return { ...GROUPS_DISCOVERY, items: items.filter((item) => item.metadata.name !== "metrics.k8s.io") };
}

/**
 * The record over a fake API server whose namespaces are default and shop and whose other answers are `served`, with
 * a session opened under `policy`, the agent read-only profile unless a test names another.
 */
async function opened(served: Readonly<Record<string, RouteAnswer>>, policy: OpenPolicy = AGENT_STATEMENTS) {
  const cluster = fakeCluster({ lists: { "/api/v1/namespaces": [{ name: "default" }, { name: "shop" }] } });
  const answered = routes(served);
  const answer: KubernetesAnswerFn = (request, line) =>
    line in served ? answered(request, line) : cluster(request, line);
  const transport = recordingKubernetesTransport(answer);
  const impl = kubernetesProviderImpl({ createTransport: transport.factory, random: () => 0 });
  const record = defineProvider(manifestJson, impl, KUBERNETES_FUNCTIONS);
  const { handle } = await impl.open(openContext({ connection: { database: "shop" }, policy }));
  return { record, impl, handle, transport };
}

const ctx = (): CallContext => ({
  deadline: Date.now() + 10_000,
  signal: new AbortController().signal,
  env: declaredEnv(),
});

/** What the kit reads of the reading `id` with `input` on a session over `served`, and the lines the call sent. */
async function checked(id: string, input: Readonly<Record<string, string>>, served: Record<string, RouteAnswer>) {
  const { record, handle, transport } = await opened(served);
  const before = transport.calls.length;
  const check = await checkAgentReading(record, {
    engine: "kubernetes",
    handle,
    ctx: ctx(),
    reading: id,
    input,
    maxBytes: 262_144,
  });
  return { check, sent: sentLines({ calls: transport.calls.slice(before) }) };
}

/** The answer the kit read, or a failure naming what it found instead. */
function answerOf(check: Awaited<ReturnType<typeof checkAgentReading>>): AgentReadingAnswer {
  if (check.kind !== "read") throw new Error(`expected an answer, got ${JSON.stringify(check)}`);
  return check.answer;
}

describe("the curated readings", () => {
  test("the readings validate and the SDK kit's reading check passes", async () => {
    expect(readings.map((reading) => [reading.id, reading.tool.name, reading.workflow.type])).toEqual([
      ["usage", "inspect_usage", "query-optimization"],
      ["workloads", "profile_workloads", "database-assessment"],
    ]);
    expect(manifest.calls.agent).toEqual({ reading: "offered" });
    const usage = await checked(
      "usage",
      { namespace: "shop", selector: "app=web" },
      usageRoutes([pod("web-1", 2)], "app=web"),
    );
    expect(usage.check).toMatchObject({
      kind: "read",
      request: { reading: "usage", input: { namespace: "shop", selector: "app=web" }, maxRows: 500 },
    });
    const rows = answerOf(usage.check);
    if (rows.kind !== "rows") throw new Error(`expected rows, got ${rows.kind}`);
    expect(rows.columns.map((column) => column.name)).toEqual([...CLUSTER_USAGE_FIELDS]);
    expect(rows.rows.map((row) => row.slice(0, 5))).toEqual([
      ["shop", "Pod", "web-1", "web-1", "c0"],
      ["shop", "Pod", "web-1", "web-1", "c1"],
    ]);
    const workloads = await checked("workloads", { namespace: "shop" }, profileRoutes(1));
    const profile = answerOf(workloads.check);
    if (profile.kind !== "rows") throw new Error(`expected rows, got ${profile.kind}`);
    expect(profile.columns.map((column) => column.name)).toEqual([...WORKLOAD_PROFILE_FIELDS]);
    expect(profile.rows.map((row) => row.slice(0, 2))).toEqual([["Deployment", "web-0"]]);
    expect(workloads.sent).toEqual(PROFILE_LINES);
  });

  test("the usage reading answers METRICS_UNAVAILABLE where the cluster serves no metrics.k8s.io", async () => {
    const served = { "GET /apis": jsonAnswer(groupsWithoutMetrics()), ...usageRoutes([pod("web-1", 1)]) };
    const { check, sent } = await checked("usage", { namespace: "shop" }, served);
    expect(answerOf(check)).toEqual({ kind: "refused", code: "METRICS_UNAVAILABLE" });
    expect(sent).toEqual([]);
  });

  test("a reading past 500 rows answers over-ceiling and reads no row past it", async () => {
    const usage = await checked("usage", { namespace: "shop" }, usageRoutes([pod("a", 251), pod("b", 250)]));
    expect(answerOf(usage.check)).toEqual({ kind: "over-ceiling" });
    // Each list asks for one row past the ceiling, and no more.
    expect(usage.sent.slice(0, 2)).toEqual([METRICS, PODS]);
    const profile = await checked("workloads", { namespace: "shop" }, profileRoutes(501));
    expect(answerOf(profile.check)).toEqual({ kind: "over-ceiling" });
    // A host that asks for fewer rows than a reading holds is answered over-ceiling too, never with a cut.
    const { impl, handle } = await opened(usageRoutes([pod("web-1", 2)]));
    const request = { reading: "usage", input: { namespace: "shop" }, maxRows: 1, maxBytes: 262_144 };
    expect(await impl.agent?.reading?.(handle, request, ctx())).toEqual({ kind: "over-ceiling" });
  });

  test("the readings' words are the legacy kubectl leg's words, filled as legacy filled them", () => {
    const values = legacy.values;
    const usage = stated("usage");
    expect(filled(usage.tool.description)).toBe(legacy.usage.tool);
    if (usage.refusals === undefined) throw new Error("the manifest's usage reading states no refusal");
    const [refusal] = usage.refusals;
    expect([filled(refusal?.text ?? ""), filled(refusal?.headline ?? "")]).toEqual([
      legacy.usage.refusal.text,
      legacy.usage.refusal.headline,
    ]);
    const event = refusal?.event;
    expect([filled(event?.timeline.headline ?? ""), filled(event?.timeline.detail ?? "")]).toEqual([
      legacy.usage.unavailable.timeline.headline,
      legacy.usage.unavailable.timeline.detail,
    ]);
    expect(filled(event?.priorProgress ?? "", values)).toBe(legacy.usage.unavailable.priorProgress);
    const evidence = usage.evidence;
    expect([filled(evidence.timeline.headline, values), filled(evidence.timeline.detail, values)]).toEqual([
      legacy.usage.evidence.timeline.headline,
      legacy.usage.evidence.timeline.detail,
    ]);
    expect(filled(evidence.heldNotice ?? "")).toBe(legacy.usage.evidence.heldNotice);
    for (const [reading, words] of [
      [usage, legacy.usage],
      [stated("workloads"), legacy.workloads],
    ] as const) {
      const { workflow, goal } = reading;
      expect([
        filled(workflow.classifierDescription),
        filled(workflow.objective),
        workflow.planStatement,
        filled(workflow.toolRule),
        goal.verifier,
      ]).toEqual([
        words.workflow.classifierDescription,
        words.workflow.objective,
        words.workflow.planStatement,
        words.workflow.toolRule,
        words.workflow.verifier,
      ]);
      expect([filled(goal.shortfalls.none.sentence), filled(goal.shortfalls.none.notice)]).toEqual([
        words.shortfalls.none.sentence,
        words.shortfalls.none.notice,
      ]);
    }
    const { uncited, unavailable } = usage.goal.shortfalls;
    expect([
      filled(uncited?.sentence ?? ""),
      filled(uncited?.notice ?? ""),
      filled(unavailable?.sentence ?? ""),
    ]).toEqual([
      legacy.usage.shortfalls.uncited.sentence,
      legacy.usage.shortfalls.uncited.notice,
      legacy.usage.shortfalls.unavailable.sentence,
    ]);
    const workloads = stated("workloads");
    expect(filled(workloads.tool.description)).toBe(legacy.workloads.tool);
    expect([
      filled(workloads.evidence.timeline.headline, values),
      filled(workloads.evidence.timeline.detail, values),
      filled(workloads.evidence.priorProgress, values),
    ]).toEqual([
      legacy.workloads.evidence.timeline.headline,
      legacy.workloads.evidence.timeline.detail,
      legacy.workloads.evidence.priorProgress,
    ]);
    // The advice past the ceiling and past the byte budget was the legacy tool layer's, filled with its 500 and the
    // run's bytes (tools.ts in Studio's kubectl agent leg).
    expect(filled(usage.text.overCeiling, { ceiling: "500" })).toBe(
      "That reading holds more than 500 rows, the most it may carry, so none of it was kept. Ask again narrowed by a label selector, or for a smaller namespace.",
    );
    expect(filled(workloads.text.overCeiling, { ceiling: "500" })).toBe(
      "That profile holds more than 500 workloads, the most it may carry, so none of it was kept. Profile a smaller namespace, or read the workloads in question with run_read_query.",
    );
    // The usage reading's resume sentence is the one changed text: it names the selector, written or not.
    expect(filled(evidence.priorProgress, values)).not.toBe(legacy.usage.evidence.priorProgressSelected);
  });

  test("every text that fills the selector says what an empty one means", () => {
    // Studio fills an optional field the model did not write as the empty string, so a text naming the selector says
    // what an empty one reads.
    const texts: (string | readonly Part[])[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value) && value.some((part) => typeof part === "object" && part !== null && "fill" in part)) {
        texts.push(value as readonly Part[]);
        return;
      }
      if (typeof value === "object" && value !== null) for (const member of Object.values(value)) walk(member);
    };
    walk(readings);
    const selecting = texts.filter(
      (parts) =>
        typeof parts !== "string" && parts.some((part) => typeof part === "object" && part.fill === "selector"),
    );
    expect(selecting).toHaveLength(1);
    for (const parts of selecting) {
      expect(filled(parts, { namespace: "shop", artifact: "a-1", selector: "" })).toContain(
        'under the label selector "" (an empty selector reads every container)',
      );
    }
  });

  test("the machine context refuses a session not opened under the read-only profile, in the legacy sentence", async () => {
    // Studio's host refuses such a session before the call; a caller that skipped that check meets the package's own.
    const { impl, handle, transport } = await opened(usageRoutes([]), { ...AGENT_STATEMENTS, readOnly: false });
    const before = transport.calls.length;
    const request = { reading: "usage", input: { namespace: "shop" }, maxRows: 500, maxBytes: 262_144 };
    await expect(impl.agent?.reading?.(handle, request, ctx()) as Promise<unknown>).rejects.toThrow(
      MACHINE_PROFILE_SENTENCE,
    );
    expect(transport.calls).toHaveLength(before);
  });
});

describe("inspect_usage", () => {
  const usage = stated("usage");

  test("metrics unavailable is a reading-refused METRICS_UNAVAILABLE naming metrics-server", async () => {
    const served = { "GET /apis": jsonAnswer(groupsWithoutMetrics()), ...usageRoutes([]) };
    expect(answerOf((await checked("usage", { namespace: "shop" }, served)).check)).toEqual({
      kind: "refused",
      code: "METRICS_UNAVAILABLE",
    });
    if (usage.refusals === undefined) throw new Error("the manifest's usage reading states no refusal");
    const [refusal] = usage.refusals;
    expect(refusal?.code).toBe("METRICS_UNAVAILABLE");
    expect(filled(refusal?.text ?? "")).toContain("metrics-server");
    expect(filled(refusal?.text ?? "")).toContain("metrics.k8s.io");
  });

  test("over the ceiling is READING_OVER_BUDGET with advice to narrow by namespace or selector", () => {
    const advice = filled(usage.text.overCeiling, { ceiling: String(usage.rowCeiling) });
    expect(advice).toContain("500 rows");
    expect(advice).toContain("selector");
    expect(advice).toContain("namespace");
    expect(advice).not.toContain("smaller limit");
  });

  test("rows past the byte budget are READING_OVER_BUDGET with advice naming the budget and not the part measured before the refusal", () => {
    expect(filled(usage.text.overBudget, { allowed: "262144" })).toBe(
      "That reading holds more than the 262144 bytes this run may carry, so none of it was kept. Ask again narrowed by a label selector, or for a smaller namespace.",
    );
  });

  test("rows a provider answered past the 500-row ceiling are refused with the ceiling's advice, and none reaches the model", async () => {
    const { check } = await checked("usage", { namespace: "shop" }, usageRoutes([pod("marker", 501)]));
    expect(answerOf(check)).toEqual({ kind: "over-ceiling" });
    expect(JSON.stringify(check)).not.toContain("marker");
  });

  test("a reading of more rows than the run's row budget and within its 500-row ceiling is served whole", async () => {
    const { check } = await checked("usage", { namespace: "shop" }, usageRoutes([pod("web-1", 300)]));
    const answer = answerOf(check);
    expect(answer.kind === "rows" ? answer.rows.length : answer.kind).toBe(300);
  });

  test("an invalid namespace is invalid input and reaches nothing", async () => {
    const inputs: Readonly<Record<string, string>>[] = [
      { namespace: "Shop" },
      { namespace: "shop", selector: "  " },
      { namespace: "shop", x: "1" },
    ];
    for (const input of inputs) {
      const { check, sent } = await checked("usage", input, usageRoutes([]));
      expect([input, check.kind]).toEqual([input, "request-refused"]);
      expect(sent).toEqual([]);
    }
  });

  test("the usage tool is inspect_usage, with a namespace and an optional selector of at most 1,024 characters", () => {
    expect(usage.tool.name).toBe("inspect_usage");
    expect(usage.input).toEqual([
      { name: "namespace", kind: "dnsLabel", required: true },
      { name: "selector", kind: "text", required: false, maxLength: 1024 },
    ]);
    expect(filled(usage.tool.description)).toContain("500");
    expect(usage.rowCeiling).toBe(500);
  });
});

describe("profile_workloads", () => {
  const workloads = stated("workloads");

  test("an empty namespace is a completed profile of no rows", async () => {
    const answer = answerOf((await checked("workloads", { namespace: "shop" }, profileRoutes(0))).check);
    expect(answer).toMatchObject({ kind: "rows", rows: [] });
  });

  test("over the ceiling is READING_OVER_BUDGET with advice to narrow by namespace, never a smaller limit", () => {
    const advice = filled(workloads.text.overCeiling, { ceiling: String(workloads.rowCeiling) });
    expect(advice).toContain("500 workloads");
    expect(advice).toContain("namespace");
    expect(advice).not.toContain("selector");
    expect(advice).not.toContain("smaller limit");
  });

  test("rows past the byte budget are READING_OVER_BUDGET with advice naming the budget and not the part measured before the refusal", () => {
    expect(filled(workloads.text.overBudget, { allowed: "262144" })).toBe(
      "That profile holds more than the 262144 bytes this run may carry, so none of it was kept. Profile a smaller namespace, or read the workloads in question with run_read_query.",
    );
  });

  test("rows a provider answered past the 500-workload ceiling are refused with the ceiling's advice, and none reaches the model", async () => {
    const { check } = await checked("workloads", { namespace: "shop" }, profileRoutes(501));
    expect(answerOf(check)).toEqual({ kind: "over-ceiling" });
    expect(JSON.stringify(check)).not.toContain("web-");
  });

  test("an invalid namespace, or a selector, is invalid input and reaches nothing", async () => {
    const inputs: Readonly<Record<string, string>>[] = [
      { namespace: "Shop" },
      { namespace: "shop", selector: "app=web" },
    ];
    for (const input of inputs) {
      const { check, sent } = await checked("workloads", input, profileRoutes(0));
      expect([input, check.kind]).toEqual([input, "request-refused"]);
      expect(sent).toEqual([]);
    }
  });

  test("the workload tool is profile_workloads, with a namespace alone", () => {
    expect(workloads.tool.name).toBe("profile_workloads");
    expect(workloads.input).toEqual([{ name: "namespace", kind: "dnsLabel", required: true }]);
    expect(workloads.rowCeiling).toBe(500);
  });
});

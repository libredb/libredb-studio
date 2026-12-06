/**
 * The Weaviate record over what live servers answered (#1566 spec 7.3). Each capture under the package's
 * tests/fixtures/ is one scenario of tests/helpers/scenarios.ts, written by Studio's evidence harness against the
 * servers of tests/fixtures/docker/README.md through the legacy provider: every request it sent, the answer it got, and what
 * each call returned or threw.
 *
 * Here the served record is opened over a transport that answers from the capture (tests/helpers/scenario.ts) and
 * makes the same calls. Three things are held: every request it sends is one the capture holds, every request the
 * capture holds is sent, and every outcome is the one recorded, a failure's legacy class read as the contract kind the
 * package raises it as. So a module change that alters a request, a path decision, a column, a sentence or a refusal
 * fails here by scenario and step, with no socket and no `mock.module()`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerFailure } from "../../src/error-table";
import { ExecutionProfileError } from "../../src/errors";
import { readWeaviateViewerProof } from "../../src/metadata-read";
import { agentAnswer, agentCapture, agentCaptureNames } from "../helpers/agent";
import {
  asReplayed,
  replaySecrets,
  replayTransport,
  runScenario,
  scenarioOpening,
  type WeaviateExchange,
  type WeaviateOutcome,
} from "../helpers/scenario";
import { scenarioFile, WEAVIATE_SCENARIOS, WEAVIATE_SERVICES } from "../helpers/scenarios";
import { EDITOR, servedProvider } from "../helpers/served";

const FIXTURES = join(import.meta.dir, "..", "fixtures");

interface Capture {
  readonly $captured: { readonly service: string; readonly scenario: string; readonly version: string };
  readonly transport: readonly { readonly origin: string; readonly headers: Record<string, string> }[];
  readonly exchanges: readonly WeaviateExchange[];
  readonly outcomes: readonly WeaviateOutcome[];
}

function captureOf(file: string): Capture {
  return JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as Capture;
}

describe("the Weaviate provider over the captures", () => {
  for (const scenario of WEAVIATE_SCENARIOS) {
    const file = scenarioFile(scenario);
    test(`${file}: the same requests and the same outcomes`, async () => {
      const capture = captureOf(file);
      expect(capture.$captured.service).toBe(scenario.service);
      expect(capture.$captured.scenario).toBe(scenario.name);
      expect(capture.$captured.version).toBe(WEAVIATE_SERVICES[scenario.service].version);
      const replay = replayTransport(capture.exchanges);
      const opening = scenarioOpening(scenario, replaySecrets());
      const provider = servedProvider(
        {
          connection: opening.connection,
          ...(opening.tls === undefined ? {} : { tls: opening.tls }),
          ...(opening.seed ? { seedId: "weaviate-seed", policy: { ...EDITOR, refuseWrites: true } } : {}),
        },
        replay.factory,
      );
      const outcomes = await runScenario(provider, scenario.steps);
      expect(outcomes).toEqual(JSON.parse(JSON.stringify(capture.outcomes.map(asReplayed))));
      expect(replay.unused()).toEqual([]);
      // One transport per open, built with the recorded origin and header names.
      expect(
        replay.built.map((options) => {
          const origin = options.origin as { scheme: string; host: string; port: number };
          return `${origin.scheme}://${origin.host}:${origin.port}`;
        }),
      ).toEqual(capture.transport.map((entry) => entry.origin));
      expect(replay.built.map((options) => Object.keys(options.headers ?? {}).sort())).toEqual(
        capture.transport.map((entry) => Object.keys(entry.headers).sort()),
      );
    });
  }
});

describe("what the captures show", () => {
  const outcome = (file: string, step: string): WeaviateOutcome => {
    const found = captureOf(file).outcomes.find((entry) => entry.step === step);
    if (found === undefined) throw new Error(`${file} has no step ${step}`);
    return found;
  };
  const lines = (file: string): string[] =>
    captureOf(file).exchanges.map((exchange) => `${exchange.method} ${exchange.path}`);

  test("a search runs over REST on 1.40 and over GraphQL on 1.38 and 1.37", () => {
    expect(lines("weaviate/searches.json")).toContain("POST /v1/search/Article/bm25");
    expect(lines("weaviate/searches.json")).not.toContain("POST /v1/graphql");
    for (const file of ["weaviate-1-38/searches.json", "weaviate-1-37/searches.json"]) {
      expect(lines(file)).toContain("POST /v1/graphql");
      expect(lines(file).some((line) => line.startsWith("POST /v1/search/"))).toBe(false);
    }
  });

  test("a value list filter answers the same rows over GraphQL as over REST", () => {
    const step =
      'query POST /v1/search/Article/bm25 {"query": "vector", "where": {"path": ["tags"], "operator": "ContainsAny", "valueTextArray": ["graph", "shard"]}, "limit": 50, "returnProperties": ["title"]}';
    const ids = (file: string) =>
      ((outcome(file, step) as { value: { rows: { $id: string }[] } }).value.rows.map((row) => row.$id) ?? []).sort();
    expect(ids("weaviate-1-37/searches.json")).toEqual(ids("weaviate/searches.json"));
    expect(ids("weaviate-1-38/searches.json")).toEqual(ids("weaviate/searches.json"));
    expect(ids("weaviate/searches.json")).toHaveLength(50);
  });

  test("a WithinGeoRange aggregate on 1.37 carries the server's 0 with a note; 1.38 and 1.40 count the objects", () => {
    const step =
      'query POST /v1/aggregate/Article {"where": {"path": ["location"], "operator": "WithinGeoRange", "valueGeoRange": {"geoCoordinates": {"latitude": 41, "longitude": 29}, "distance": {"max": 3000000}}}}';
    const value = (file: string) =>
      (outcome(file, step) as { value: { rows: { count: number }[]; warnings: { message: string }[] } }).value;
    expect(value("weaviate-1-37/searches.json").rows[0]?.count).toBe(0);
    expect(value("weaviate-1-37/searches.json").warnings.map((w) => w.message)).toContain(
      "Weaviate 1.37.4 counts an aggregate filtered by WithinGeoRange as 0 even where objects match (measured on 1.37.4); read the objects with a search, or count on 1.38 or later.",
    );
    for (const file of ["weaviate/searches.json", "weaviate-1-38/searches.json"]) {
      expect(value(file).rows[0]?.count).toBe(500);
      expect(value(file).warnings.some((w) => w.message.includes("WithinGeoRange"))).toBe(false);
    }
  });

  test("a BM25 score is a number over GraphQL as it is over REST", () => {
    const step =
      'query POST /v1/search/Article/bm25 {"query": "vector", "limit": 3, "returnProperties": ["title", "wordCount"], "returnMetadata": ["score"]}';
    for (const file of ["weaviate/searches.json", "weaviate-1-37/searches.json"]) {
      const found = outcome(file, step) as { value: { rows: { $score: unknown }[] } };
      expect(found.value.rows.every((row) => typeof row.$score === "number")).toBe(true);
    }
  });

  test("with GraphQL disabled on 1.40 every search still runs, over REST", () => {
    expect(lines("weaviate-nographql/searches.json")).not.toContain("POST /v1/graphql");
    expect(
      "value" in
        outcome("weaviate-nographql/searches.json", 'query POST /v1/aggregate/Article {"groupBy": "category"}'),
    ).toBe(true);
  });

  test("a COLD tenant is refused after one read of its own record, and no data read names it", () => {
    for (const file of ["weaviate/reads.json", "weaviate-1-37/reads.json"]) {
      const named = lines(file).filter((line) => line.includes("initech") || line.includes("umbrella"));
      expect(named.every((line) => line.startsWith("GET /v1/schema/"))).toBe(true);
      expect(named.some((line) => line.includes("/shards"))).toBe(false);
    }
  });

  test("a refused request sends nothing past the connect read; an unknown tenant is looked up, never read", () => {
    expect(lines("weaviate/refusals.json").filter((line) => line !== "GET /v1/meta")).toEqual([
      "GET /v1/schema/TenantNotes",
      "GET /v1/schema/TenantNotes/tenants/nobody",
    ]);
  });

  test("the key travels as a bearer header and is never recorded", () => {
    const reader = captureOf("weaviate-auth/reader.json");
    expect(reader.transport.every((entry) => entry.headers.authorization === "Bearer <key>")).toBe(true);
    expect(captureOf("weaviate/surface.json").transport.every((entry) => !("authorization" in entry.headers))).toBe(
      true,
    );
    expect(outcome("weaviate-auth/no-key.json", "connect")).toMatchObject({ error: { name: "AuthenticationError" } });
    expect(outcome("weaviate-auth/wrong-key.json", "connect")).toMatchObject({
      error: { name: "AuthenticationError" },
    });
  });

  test("plain HTTP to the TLS port asks for an SSL mode", () => {
    expect(outcome("weaviate-tls/plain-to-tls.json", "connect")).toMatchObject({
      error: { name: "ConnectionError", message: expect.stringContaining("choose an SSL mode") },
    });
  });
});

/**
 * The agent read-only profile's boundary, from what 1.40.2 answered requests sent raw, past every Studio check
 * (the package's tests/fixtures/1.40.2/agent-boundary/, recorded by the run.sh kit beside Studio's copy): the viewer's writes refused as RBAC
 * refusals with the data unchanged, beside the root user's same write as the positive control; the viewer proof's
 * answers; a COLD tenant woken by a viewer's data read and not by its own record; and the module calls a read makes.
 * The provider's own refusals of each are held in tests/unit/metadata-*.test.ts and tests/integration/agent-provider.test.ts.
 */
describe("the agent boundary, replayed from 1.40.2", () => {
  const count = (name: string): number => (JSON.parse(agentCapture(name).body) as { count: number }).count;

  test("a viewer's object write, tenant change and collection drop are RBAC refusals, and nothing changed", () => {
    for (const [name, action] of [
      ["write-object-viewer", "create_data"],
      ["write-tenant-viewer", "update_tenants"],
      ["write-schema-viewer", "delete_collections"],
    ] as const) {
      const refusal = answerFailure(agentAnswer(name));
      expect(refusal?.category, name).toBe("forbidden");
      expect(refusal?.detail, name).toContain(`insufficient permissions to ${action}`);
    }
    expect(count("write-count-before")).toBe(3);
    expect(count("write-count-after-viewer")).toBe(3);
    expect(JSON.parse(agentCapture("write-tenant-after-viewer").body)).toEqual({ activityStatus: "HOT", name: "hot" });
    expect(agentCapture("write-schema-after-viewer").status).toBe(200);
  });

  test("the positive control: the root user's same write is answered, and the count moves", () => {
    expect(agentCapture("write-object-root").status).toBe(200);
    expect(count("write-count-after-root")).toBe(4);
  });

  test("the viewer proof: only the viewer's own record proves; every other principal's refuses", () => {
    expect(() => readWeaviateViewerProof(agentAnswer("own-info-viewer"))).not.toThrow();
    for (const name of [
      "own-info-root",
      "own-info-admin",
      "own-info-widened",
      "own-info-drift-after",
      "own-info-keyonly",
      "own-info-anonymous",
      "own-info-anonymous-open",
    ]) {
      expect(() => readWeaviateViewerProof(agentAnswer(name)), name).toThrow(ExecutionProfileError);
    }
  });

  test("a viewer's count, object list and shard read of a COLD tenant wake it; its own record does not", () => {
    const status = (name: string) => (JSON.parse(agentCapture(name).body) as { activityStatus: string }).activityStatus;
    expect(status("wake-record-before")).toBe("COLD");
    expect(status("wake-record-again")).toBe("COLD");
    expect(agentCapture("wake-aggregate").status).toBe(200);
    expect(status("wake-record-after-aggregate")).toBe("HOT");
    expect(status("wake-record-after-objects")).toBe("HOT");
    expect(status("wake-record-after-shards")).toBe("HOT");
    expect(answerFailure(agentAnswer("manual-aggregate"))?.category).toBe("tenant-not-active");
    expect(status("manual-record-after")).toBe("COLD");
  });

  test("hybrid past alpha 0, near-text, a GraphQL nearText and a generate call the module; the agent's reads do not", () => {
    const egress = (name: string) => agentCapture(name).egressRequests;
    for (const name of [
      "egress-hybrid-alpha-half",
      "egress-near-text",
      "egress-graphql-near-text",
      "egress-graphql-generate",
    ]) {
      expect(egress(name), name).toBe(1);
    }
    for (const name of ["egress-hybrid-alpha-zero", "egress-bm25", "egress-near-object", "egress-aggregate"]) {
      expect(egress(name), name).toBe(0);
    }
  });

  test("no capture holds a key, and every one names its principal and the pinned image", () => {
    for (const name of agentCaptureNames()) {
      const capture = agentCapture(name);
      expect(capture.principal, name).toMatch(/^[a-z-]+: /);
      expect(JSON.stringify(capture), name).not.toMatch(/Bearer [A-Za-z0-9]/);
      expect((capture as unknown as { image: string }).image).toBe(
        "cr.weaviate.io/semitechnologies/weaviate:1.40.2@sha256:0083587dc01f33112e5406ce9b471df1abea480c71a0407af903929a389ae08a",
      );
    }
  });
});

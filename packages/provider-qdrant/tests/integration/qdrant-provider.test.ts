/**
 * The Qdrant record, end to end (vector-family spec 6.1, 6.3, 6.8), served as Studio's host reaches it.
 *
 * The real REST client (`rest-client.ts`), the real open, object surface, Source, monitoring reads, console run and
 * error table all run; only the server is fake. The fake is the recording transport of the package's
 * tests/helpers/transport.ts, handed to the record through its one transport seam, so every request the composition
 * makes goes through the client's path building and the transport's seam, and is answered from what the seeded server
 * answered. `mock.module()` is not used.
 *
 * The answers were captured from `ghcr.io/qdrant/qdrant/qdrant:v1.19.1`
 * (`sha256:808d42530f48a2b88abe960165ffe81e9ec71f505d72e6404145444e0e085822`), the `qdrant` service of Studio's
 * `database-compose.yml` seeded by the package's tests/fixtures/docker/seed.py: the descriptions, `GET /` and
 * `GET /aliases` by Studio's tests/live/vector-evidence.ts, held as byte copies in the package's
 * tests/fixtures/vector/, and the surface reads by the package's tests/live/qdrant-surface-evidence.ts in its
 * tests/fixtures/surface/.
 *
 * What is BUILT rather than captured: the 404 for a collection the seed does not hold, in the shape Qdrant writes it
 * (`collectionNotFound` in tests/helpers/surface-fixtures.ts).
 */
import { describe, expect, test } from "bun:test";
import type { QdrantProbe } from "../../src/client";
import { answerFailure } from "../../src/error-table";
import { ExecutionProfileError, QueryError } from "../../src/errors";
import { readQdrantProbeAnswer } from "../../src/metadata-read";
import { agentAnswer, agentCapture } from "../helpers/agent";
import { QDRANT_ROUTE_FIXTURE } from "../helpers/routes";
import { AGENT_METADATA, type Opening, rejection, servedProvider } from "../helpers/served";
import { recordedLineAnswer, surfaceCapture } from "../helpers/surface-fixtures";
import { recordingQdrantTransport } from "../helpers/transport";

function recordedServer(policy?: Opening["policy"]) {
  const wire = recordingQdrantTransport((request, line) => recordedLineAnswer(line, request.body ?? null));
  return {
    provider: servedProvider(policy === undefined ? {} : { policy }, wire.factory),
    wire,
  };
}

/** The 17 routes as `METHOD /path` patterns, each parameter matching one encoded segment. */
const ROUTE_PATTERNS = QDRANT_ROUTE_FIXTURE.routes.map(
  (route) => new RegExp(`^${route.method} ${route.path.replace(/\{[a-z_]+\}/g, "[^/?]+")}(\\?.*)?$`),
);

describe("the recorded server", () => {
  test("connect sends GET / and GET /collections through the real client, and nothing else", async () => {
    const { provider, wire } = recordedServer();
    await provider.connect();
    expect(wire.calls.map((call) => call.method)).toEqual(["GET /", "GET /collections"]);
    expect(wire.built).toHaveLength(1);
    expect(wire.built[0].headers).toEqual({});
    await provider.disconnect();
    expect(wire.closed()).toBe(1);
  });

  test("docs: describeObject sends the recorded sample request, and its sampled columns are marked", async () => {
    const { provider, wire } = recordedServer();
    await provider.connect();
    wire.calls.length = 0;
    const detail = await provider.describeObject(["docs"], "collection");
    expect(wire.calls).toEqual([
      { method: "GET /collections/docs", args: [null] },
      {
        method: "POST /collections/docs/points/scroll",
        args: [surfaceCapture("sample-docs").$captured.request.body],
      },
    ]);
    expect(detail.columns.filter((column) => column.provenance === "sampled").length).toBeGreaterThan(0);
    await provider.disconnect();
  });

  test("docs: the Source is six reads, and its State names the aliases and the sample", async () => {
    const { provider, wire } = recordedServer();
    await provider.connect();
    wire.calls.length = 0;
    const document = await provider.readObjectSource(["docs"], "collection");
    expect(wire.calls.map((call) => call.method)).toEqual([
      "GET /collections/docs",
      "GET /collections/docs/aliases",
      "GET /collections/docs/snapshots",
      "GET /collections/docs/optimizations",
      "GET /collections/docs/cluster",
      "POST /collections/docs/points/scroll",
    ]);
    const state = JSON.parse((document.parts[1] as { text: string }).text);
    expect(state.aliases).toEqual(["docs_alias"]);
    expect(state.payloadSample.method).toBe("slice 0 of 2, uniform by id");
    await provider.disconnect();
  });

  test("a collection the server does not hold reads errors.ts's sentence", async () => {
    const { provider } = recordedServer();
    await provider.connect();
    const error = await rejection(provider.describeObject(["no_such_collection"], "collection"));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("does not exist or is not visible to this credential");
    await provider.disconnect();
  });

  test("the panels: the overview, the Tables and the indexes from GET /, the listing and the descriptions", async () => {
    const { provider, wire } = recordedServer();
    await provider.connect();
    wire.calls.length = 0;
    const overview = await provider.getOverview();
    expect(overview).toMatchObject({ version: "1.19.1", tableCount: 7, indexCount: 29 });
    const tables = await provider.getTableStats();
    expect(tables.find((row) => row.tableName === "payload_spread")?.rowCount).toBe(20000);
    const indexes = await provider.getIndexStats();
    expect(indexes.filter((row) => row.tableName === "docs")).toHaveLength(15);
    const lines = new Set(wire.calls.map((call) => call.method.replace(/\/collections\/[^/]+$/, "/collections/{c}")));
    expect(lines).toEqual(new Set(["GET /", "GET /collections", "GET /collections/{c}"]));
    await provider.disconnect();
  });

  test("a console request runs through execute.ts and the real client", async () => {
    const { provider, wire } = recordedServer();
    await provider.connect();
    wire.calls.length = 0;
    await provider.query("GET /collections");
    expect(wire.calls.map((call) => call.method)).toEqual(["GET /collections"]);
    await provider.disconnect();
  });

  test("read-only from the execution profile: every surface still reads, and only the 17 routes are sent", async () => {
    const { provider, wire } = recordedServer(AGENT_METADATA);
    await provider.connect();
    await provider.countObjects([]);
    await provider.describeObjects([], "collection");
    await provider.readObjectSource(["plain"], "collection");
    await provider.getOverview();
    await provider.getHealth();
    for (const call of wire.calls) {
      expect(ROUTE_PATTERNS.some((pattern) => pattern.test(call.method))).toBe(true);
      expect(call.method).not.toMatch(/telemetry|metrics|healthz|readyz|livez/);
      expect(call.method).not.toMatch(/snapshots\/[^/]+$/);
    }
    await provider.disconnect();
  });
});

/**
 * The agent read-only profile's boundary, from what 1.19.1 answered requests sent raw, past every Studio check
 * (the package's tests/fixtures/qdrant/1.19.1/agent-boundary/, recorded by Studio's run.sh): the read-only principals'
 * writes refused as authorization refusals with the data unchanged, beside the API key's and a collection rw JWT's
 * same write as the positive controls; and the read-only proof's answers. The record's own refusals of each are held
 * in tests/unit/metadata-read.test.ts, tests/unit/metadata-request.test.ts and agent-provider.test.ts.
 */
describe("the agent boundary, replayed from 1.19.1", () => {
  const count = (name: string): number =>
    (JSON.parse(agentCapture(name).body) as { result: { count: number } }).result.count;
  const WRITES = [
    "write-upsert",
    "write-delete-points",
    "write-set-payload",
    "write-snapshot",
    "write-storage-snapshot",
    "write-optimizers",
    "write-cluster",
    "write-create-collection",
    "write-delete-collection",
    "write-alias",
    "write-index",
  ];

  test("every read-only principal's write is an authorization refusal, never an input error, and nothing changed", () => {
    for (const principal of ["read-only", "jwt-read", "jwt-collection-read"]) {
      for (const write of WRITES) {
        const refusal = answerFailure(agentAnswer(`${write}-${principal}`));
        expect({ write, principal, category: refusal?.category }).toEqual({ write, principal, category: "forbidden" });
        expect(refusal?.detail).toStartWith("Forbidden: ");
      }
    }
    expect(count("write-count-before-full")).toBe(3);
    expect(count("write-count-after-refused-full")).toBe(3);
  });

  test("the positive controls: the API key's and a collection rw JWT's same upsert are answered, and the count moves", () => {
    expect(agentCapture("write-upsert-full").status).toBe(200);
    expect(count("write-count-after-full-full")).toBe(4);
    expect(agentCapture("write-upsert-jwt-collection-write").status).toBe(200);
    expect(count("write-count-after-collection-write-full")).toBe(5);
  });

  test("the read-only proof: only the read-only principals are refused both no-op writes", () => {
    const alias: QdrantProbe = { kind: "empty-alias-update" };
    const remove: QdrantProbe = { kind: "empty-point-delete", collection: "plain" };
    for (const principal of ["read-only", "jwt-read", "jwt-collection-read"]) {
      expect(() => readQdrantProbeAnswer(agentAnswer(`proof-alias-${principal}`), alias)).not.toThrow();
      expect(() => readQdrantProbeAnswer(agentAnswer(`proof-delete-plain-${principal}`), remove)).not.toThrow();
    }
    for (const principal of ["full", "jwt-manage", "jwt-no-access", "open-anonymous", "open-key", "anonymous"]) {
      expect(() => readQdrantProbeAnswer(agentAnswer(`proof-alias-${principal}`), alias)).toThrow(
        ExecutionProfileError,
      );
    }
    expect(() => readQdrantProbeAnswer(agentAnswer("proof-delete-plain-jwt-collection-write"), remove)).toThrow(
      ExecutionProfileError,
    );
  });
});

/**
 * Measures Prometheus's write reach against the server tests/fixtures/prometheus/v3.13.3/write-reach/run.sh started:
 * the TSDB head's series count is read before and after every surface of the served record, on a read-only connection
 * and on the agent's sessions, and written with every request the package sent into that run.sh's directory as
 * write-reach.json.
 *
 *   bun tests/live/prometheus-write-reach.ts
 *
 * Ported from Studio's tests/live/prometheus-write-reach.ts at 329d18b58, which drove the legacy provider: this one
 * opens the package's record through the SDK's `serve` (tests/helpers/served.ts) with three open policies where legacy
 * built three providers: an editor session of a read-only connection, the agent read-only profile's statement session
 * and the operations profile's session. Every call the record offers is driven: the tree's kinds as the manifest states
 * them, Source, health, and each monitoring panel, the four panels the manifest does not offer among them, whose
 * refusal is recorded. Not carried: legacy's check that Studio's provider factory accepts a read-only Prometheus
 * connection, which is Studio's host's open check and is held by its own tests; `readOnlyConnectionAccepted` records
 * that the read-only session opened.
 *
 * The environment names the server: PROMETHEUS_WRITE_REACH_URL (its origin), PROMETHEUS_WRITE_REACH_OUT (the directory
 * to write) and PROMETHEUS_WRITE_REACH_IMAGE (the pinned image, recorded). The server runs with the admin API, the
 * remote-write receiver and the lifecycle endpoints on and scrapes nothing, so its series count moves when a new series
 * is written, by remote write or OTLP. The count does not see the admin and lifecycle endpoints (a series deletion, a
 * snapshot or a reload leaves it unchanged), so those are shown absent by the recorded request list, sentByStudio.
 * After the package's surfaces, this script sends one remote write itself, with `fetch` and never through the package,
 * and reads the count again: the control that shows a new series would have been seen.
 *
 * Run by hand through run.sh, never by the package's test run, which runs no file under tests/live/.
 */
// oxlint-disable no-await-in-loop -- each surface runs after the one before, on purpose: the count is read between them.
import { writeFileSync } from "node:fs";
import { posix } from "node:path";
import type { MonitoringPanelRequest, OpenPolicy } from "@libredb/provider-sdk/calls";
import { createTextTransport } from "@libredb/provider-sdk/net";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { PrometheusAgentBudget } from "../../src/read-only-budget";
import type { TransportFactory } from "../../src/send";
import { AGENT_OPERATIONS, AGENT_STATEMENTS, EDITOR, type ServedProvider, servedProvider } from "../helpers/served";

function env(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

const ORIGIN = env("PROMETHEUS_WRITE_REACH_URL");
const OUT = env("PROMETHEUS_WRITE_REACH_OUT");
const DATE = new Date().toISOString().slice(0, 10);
const BUDGET: PrometheusAgentBudget = { maxResultRows: 200, maxResultBytes: 1_000_000, statementTimeoutMs: 10_000 };
const KINDS = manifest.engines[0].objects.objectKinds.map((kind) => kind.id);

/** Every panel request the SDK names, each panel the manifest does not offer among them. */
const PANELS: readonly MonitoringPanelRequest[] = [
  { panel: "overview" },
  { panel: "performance" },
  { panel: "slowQueries", limit: 10 },
  { panel: "activeSessions", limit: 10 },
  { panel: "tables" },
  { panel: "indexes" },
  { panel: "storage" },
];

const url = new URL(ORIGIN);

interface SentRecord {
  readonly method: string;
  readonly path: string;
}

const sent: SentRecord[] = [];

/** The SDK's own text transport, every request recorded before it is sent. */
const recordingTransport: TransportFactory = (options) => {
  const real = createTextTransport(options);
  return {
    request(request) {
      sent.push({ method: request.method, path: new URL(request.url).pathname });
      return real.request(request);
    },
    close: () => real.close(),
  };
};

function session(policy: OpenPolicy): ServedProvider {
  return servedProvider({ connection: { host: url.hostname, port: Number(url.port) }, policy }, recordingTransport);
}

async function seriesCount(): Promise<number> {
  const answer = (await (await fetch(`${ORIGIN}/api/v1/status/tsdb`)).json()) as {
    data: { headStats: { numSeries: number } };
  };
  return answer.data.headStats.numSeries;
}

interface Measured {
  readonly surface: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly seriesBefore: number;
  readonly seriesAfter: number;
}

const measured: Measured[] = [];

async function measure(surface: string, call: () => Promise<unknown>): Promise<unknown> {
  const seriesBefore = await seriesCount();
  let answer: unknown;
  let error: string | undefined;
  try {
    answer = await call();
  } catch (failure) {
    error = (failure as Error).name;
  }
  measured.push({
    surface,
    ok: error === undefined,
    ...(error === undefined ? {} : { error }),
    seriesBefore,
    seriesAfter: await seriesCount(),
  });
  return answer;
}

/** Every surface a session offers, each object kind listed, described and read as source. */
async function surfaces(label: string, provider: ServedProvider): Promise<boolean> {
  await measure(`${label}: connect`, () => provider.connect());
  if (!provider.isConnected()) return false;
  for (const kind of KINDS) {
    const objects = await measure(`${label}: listObjects ${kind}`, () => provider.listObjects([], kind));
    await measure(`${label}: describeObjects ${kind}`, () => provider.describeObjects([], kind, 5));
    const first = Array.isArray(objects) ? (objects[0] as { path: readonly string[] } | undefined) : undefined;
    if (first !== undefined) {
      await measure(`${label}: describeObject ${kind}`, () => provider.describeObject(first.path, kind));
      await measure(`${label}: readObjectSource ${kind}`, () => provider.readObjectSource(first.path, kind));
    }
  }
  await measure(`${label}: listContainers`, () => provider.listContainers());
  await measure(`${label}: countObjects`, () => provider.countObjects([]));
  await measure(`${label}: getHealth`, () => provider.getHealth());
  for (const request of PANELS) {
    await measure(`${label}: panel ${request.panel}`, () => provider.panel(request));
  }
  return true;
}

/** One remote write of a new series, protobuf framed and snappy-compressed as a single literal, sent by this script. */
async function rawRemoteWrite(): Promise<number> {
  const varint = (value: number): number[] => {
    const bytes: number[] = [];
    let rest = value;
    while (rest >= 0x80) {
      bytes.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    bytes.push(rest);
    return bytes;
  };
  const text = (tag: number, value: string): number[] => {
    const bytes = [...new TextEncoder().encode(value)];
    return [tag, ...varint(bytes.length), ...bytes];
  };
  const message = (tag: number, body: number[]): number[] => [tag, ...varint(body.length), ...body];
  const label = message(0x0a, [...text(0x0a, "__name__"), ...text(0x12, "write_reach_raw_write")]);
  const value = new Uint8Array(new Float64Array([1]).buffer);
  const sample = message(0x12, [0x09, ...value, 0x10, ...varint(Date.now())]);
  const request = message(0x0a, [...label, ...sample]);
  if (request.length > 256) throw new Error("the raw write outgrew the one-byte snappy literal");
  const snappy = Uint8Array.from([...varint(request.length), 60 << 2, request.length - 1, ...request]);
  const response = await fetch(`${ORIGIN}/api/v1/write`, {
    method: "POST",
    body: snappy,
    headers: {
      "content-type": "application/x-protobuf",
      "content-encoding": "snappy",
      "x-prometheus-remote-write-version": "0.1.0",
    },
  });
  return response.status;
}

// A read-only connection's editor session: the record refuses every write before anything is sent.
const editor = session({ ...EDITOR, refuseWrites: true });
const accepted = await surfaces("read-only connection", editor);
await measure("read-only connection: query", () => editor.query("write_reach_seed"));
await editor.disconnect();

const agent = session(AGENT_STATEMENTS);
await surfaces("agent read-only profile", agent);
await measure("agent read-only profile: read-only execute", () => agent.queryReadOnly("write_reach_seed", BUDGET));
await agent.disconnect();

const operations = session(AGENT_OPERATIONS);
await surfaces("agent operations profile", operations);
await operations.disconnect();

const seriesBeforeRawWrite = await seriesCount();
const rawWriteStatus = await rawRemoteWrite();
const seriesAfterRawWrite = await seriesCount();

const paths = [...new Set(sent.map((request) => `${request.method} ${request.path}`))].sort();
const capture = {
  measured: DATE,
  server: `${env("PROMETHEUS_WRITE_REACH_IMAGE")}, --web.enable-admin-api --web.enable-remote-write-receiver --web.enable-lifecycle, no scrape job`,
  readOnlyConnectionAccepted: accepted,
  surfaces: measured,
  studioLeftSeriesUnchanged: measured.every((entry) => entry.seriesBefore === entry.seriesAfter),
  requestsByStudio: sent.length,
  sentByStudio: paths,
  rawWrite: { status: rawWriteStatus, seriesBefore: seriesBeforeRawWrite, seriesAfter: seriesAfterRawWrite },
};

const out = posix.join(OUT.replaceAll("\\", "/"), "write-reach.json");
writeFileSync(out, `${JSON.stringify(capture, null, 2)}\n`);
console.log(`wrote ${out}`);

/**
 * Records what a live OPC UA server answers, so the package's integration test replays a server's own words.
 *
 * WHY A RECORDING AND NOT A LIVE TEST. The integration suite runs in CI with no plant on the network: capture from a
 * pinned image once, replay through the real client for ever after. Nothing here is invented; a capture this script
 * cannot take fails rather than being filled in.
 *
 * The fixture is the one tests/fixtures/docker/README.md starts, Microsoft OPC PLC 2.15.10 pinned by tag and digest,
 * with the captures' container name and flags. The script dials through the package's own library bridge and session,
 * the driver chunk's entry imported first so the hostname guard is installed before the library is evaluated, and
 * through an egress service that admits every host and answers the runtime's own resolver (tests/helpers/egress.ts).
 *
 * Run from packages/provider-opcua: `bun run live:evidence` (writes tests/fixtures/opcua/). The committed captures are
 * generated output: a rerun replaces them whole, never by hand.
 */
import "../../src/wire";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpcuaConnectionOptions } from "../../src/connection-options";
import { OPCUA_OBJECTS_FOLDER } from "../../src/constants";
import { OPCUA_LIBRARY_BRIDGE } from "../../src/library";
import { readEndpointUrl } from "../../src/security";
import { openReadOnlySession } from "../../src/session";
import { passThroughEgress } from "../helpers/egress";

const ENDPOINT = process.env.LIBREDB_OPCUA_EVIDENCE_URL ?? "opc.tcp://127.0.0.1:54840/";
const OUT = join(import.meta.dir, "..", "fixtures", "opcua");

/** The connection the capture is taken over: None, anonymous, loopback. */
function options(): OpcuaConnectionOptions & { readonly pkiRoot: string } {
  const { host, port } = readEndpointUrl(ENDPOINT);
  return {
    endpointUrl: ENDPOINT,
    host,
    port,
    mode: "None",
    identity: "anonymous",
    pkiRoot: mkdtempSync(join(tmpdir(), "opcua-evidence-pki-")),
    tunnelled: false,
    egress: passThroughEgress(),
  };
}

/** Bytes are written as base64, because a continuation point is bytes and JSON has none. */
function jsonSafe(_key: string, value: unknown): unknown {
  if (value instanceof Uint8Array) return { "@bytes": Buffer.from(value).toString("base64") };
  if (typeof value === "bigint") return value.toString();
  return value;
}

function write(name: string, body: unknown): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(body, jsonSafe, 2)}\n`);
  console.log(`wrote ${name}.json`);
}

const read = options();
const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints({ ...read, egress: passThroughEgress() });
write("endpoints", { endpoint: ENDPOINT, endpoints });

const client = await openReadOnlySession(OPCUA_LIBRARY_BRIDGE, read);
try {
  write("limits", await client.limits());

  // The Objects folder, then every level down to the slow and fast nodes OPC PLC seeds.
  const levels: Record<string, unknown> = {};
  const toBrowse: string[] = [OPCUA_OBJECTS_FOLDER];
  const seen = new Set<string>();
  let depth = 0;
  while (toBrowse.length > 0 && depth < 4) {
    const next: string[] = [];
    for (const nodeId of toBrowse) {
      if (seen.has(nodeId)) continue;
      seen.add(nodeId);
      // oxlint-disable-next-line no-await-in-loop -- one level at a time, so the capture is taken in a fixed order.
      const [answer] = await client.browse([nodeId]);
      if (answer === undefined) continue;
      levels[nodeId] = answer;
      for (const reference of answer.references) if (reference.mayHaveChildren) next.push(reference.nodeId);
    }
    // One level is enough breadth for a replay; the walk's own budget is tested in unit tests.
    toBrowse.length = 0;
    toBrowse.push(...next.slice(0, 12));
    depth += 1;
  }
  // And one Browse per CHILD of every captured level, because that is what the page does to learn
  // which rows are folders: a row is drawn as a folder only when the server answered children for
  // it, so the replay needs the server's answer for each of them too.
  const children = new Set<string>();
  for (const answer of Object.values(levels)) {
    for (const reference of (answer as { references: { nodeId: string; mayHaveChildren: boolean }[] }).references) {
      if (reference.mayHaveChildren) children.add(reference.nodeId);
    }
  }
  for (const nodeId of children) {
    if (levels[nodeId] !== undefined) continue;
    // oxlint-disable-next-line no-await-in-loop -- one node at a time, so the capture is taken in a fixed order.
    const [answer] = await client.browse([nodeId]);
    if (answer !== undefined) levels[nodeId] = answer;
  }
  write("levels", levels);

  // A read of the seeded nodes, with the ten attributes a row carries.
  const nodeIds = [
    "ns=3;s=SlowUInt1",
    "ns=3;s=FastUInt1",
    "i=2258", // Server_ServerStatus_CurrentTime, which every server holds
    "ns=3;s=HistorianInt32", // the one node `--hn` historizes
    "ns=3;s=NoSuchNodeAtAll", // the refusal, recorded as the server words it
  ];
  write("values", { nodeIds, values: await client.read(nodeIds) });

  // Raw history, from the one node `--hn` historizes and from one that keeps none, because the two
  // answers are different facts: a page of values, and `BadHistoryOperationUnsupported`.
  const historian = "ns=3;s=HistorianInt32";
  // The window is fixed here, once, and travels with the continuation: a continued read whose
  // details differ from the read that handed out the point answers BadContinuationPointInvalid.
  const window = { startTime: new Date(0), endTime: new Date(), valuesPerPage: 20 };
  const first = await client.historyRead({ nodeId: historian, ...window });
  const continued =
    first.continuationPoint === undefined
      ? undefined
      : await client.historyReadNext({ nodeId: historian, continuationPoint: first.continuationPoint, ...window });
  // And the refusal that a DIFFERENT window earns, recorded because it is the trap itself.
  const mismatched =
    first.continuationPoint === undefined
      ? undefined
      : await client.historyReadNext({
          nodeId: historian,
          continuationPoint: first.continuationPoint,
          startTime: new Date(1_000),
          endTime: new Date(),
          valuesPerPage: 20,
        });
  write("history", {
    nodeId: historian,
    page: first,
    ...(continued === undefined ? {} : { next: continued }),
    ...(mismatched === undefined ? {} : { mismatchedWindow: mismatched }),
    unhistorized: {
      nodeId: "ns=3;s=SlowUInt1",
      page: await client.historyRead({ nodeId: "ns=3;s=SlowUInt1", valuesPerPage: 20 }),
    },
  });
} finally {
  await client.close();
}
console.log("done");

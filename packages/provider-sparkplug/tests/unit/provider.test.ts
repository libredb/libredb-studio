/**
 * The record on an editor session: what it refuses before any socket exists, what its open makes of a read, and what
 * the tree, the source, the console, the overview and health answer from the open's read.
 *
 * Every call goes through `serve` of `@libredb/provider-sdk/testing`, so each answer is read by the SDK's checks. Every
 * read goes through the reader seam with a `ReadState` built by hand, so the test drives the same record the product
 * does and no broker is involved; the reader keeps every request it was handed, so a test reads what the record asked.
 */
import { describe, expect, test } from "bun:test";
import type { TreeAnswer, TreeRequest } from "@libredb/provider-sdk/calls";
import type { SparkplugReadOutcome, SparkplugReadRequest, SparkplugReader } from "../../src/read";
import { ReadState } from "../../src/state";
import { type NodeTopic, parseTopic } from "../../src/topics";
import {
  answered,
  callContext,
  type Opening,
  openContext,
  opened,
  query,
  recordOf,
  rejection,
  served,
} from "../helpers/served";

const topic = (t: string) => parseTopic(t) as NodeTopic;

function readWith(): SparkplugReadOutcome {
  const state = new ReadState();
  state.takeBirth(topic("spBv1.0/G1/NBIRTH/E1"), {
    origin: "live",
    bdSeq: "4",
    payloadTimestamp: "1760000000000",
    receivedAt: 1_000,
    metrics: [
      { name: "ints/i8", alias: "2", datatype: 1 },
      { name: "f/temp", alias: "3", datatype: 9 },
    ],
  });
  state.takeBirth(topic("spBv1.0/G1/DBIRTH/E1/D1"), {
    origin: "stored",
    bdSeq: "4",
    receivedAt: 1_000,
    // The certificate carries the value it published, as a real one does (4.1.1).
    metrics: [{ name: "dev/p", alias: "40", datatype: 3, text: "7" }],
  });
  state.takeBirth(topic("spBv1.0/G2/NBIRTH/E9"), {
    origin: "rebirth",
    bdSeq: "1",
    receivedAt: 1_000,
    metrics: [{ name: "only", alias: "7", datatype: 12 }],
  });
  return { state, endReason: "the 3 second budget ended the read", messagesSeen: 12, bytesSeen: 900 };
}

/** A reader that answers `outcome` to every read and keeps every request it was handed. */
function reading(outcome: () => SparkplugReadOutcome): { reader: SparkplugReader; requests: SparkplugReadRequest[] } {
  const requests: SparkplugReadRequest[] = [];
  return {
    reader: async (request) => {
      requests.push(request);
      return outcome();
    },
    requests,
  };
}

/** An editor session over a read of `state`, ended on the window. */
const stateRead = (state: ReadState, messagesSeen = 1): SparkplugReadOutcome => ({
  state,
  endReason: "time-budget",
  messagesSeen,
  bytesSeen: messagesSeen * 10,
});

async function openProvider(opening: Opening = {}, outcome: () => SparkplugReadOutcome = readWith) {
  const { reader, requests } = reading(outcome);
  return { ...(await opened(reader, opening)), requests };
}

/** One tree call on `handle`. */
async function tree(session: Awaited<ReturnType<typeof openProvider>>, request: TreeRequest): Promise<TreeAnswer> {
  const call = session.provider.objects?.tree;
  if (call === undefined) throw new Error("the tree is not served");
  return call(session.handle, request, callContext());
}

async function source(session: Awaited<ReturnType<typeof openProvider>>, path: readonly string[], kind: string) {
  const call = session.provider.objects?.source;
  if (call === undefined) throw new Error("the source is not served");
  return call(session.handle, { path, kind }, callContext());
}

const names = (answer: TreeAnswer) =>
  "containers" in answer ? answer.containers.map((one) => one.name) : "objects" in answer ? answer.objects : [];

describe("what it refuses before any socket exists", () => {
  test("a connection with no host", async () => {
    const error = await rejection(served(reading(readWith).reader).open(openContext({ connection: { host: "" } })));
    expect((error as Error).message).toMatch(/needs a broker address/);
    expect(recordOf(error)).toEqual({ kind: "config" });
  });

  test.each([[0], [70_000], [1.5]])("a port outside 1 to 65,535 (%s)", async (port) => {
    const error = await rejection(served(reading(readWith).reader).open(openContext({ connection: { port } })));
    expect((error as Error).message).toMatch(/port between 1 and 65,535/);
  });

  test.each([["plant/line1"], ["G+"], ["G#"]])("a group name that cannot be a filter (%s)", async (database) => {
    const error = await rejection(served(reading(readWith).reader).open(openContext({ connection: { database } })));
    expect((error as Error).message).toMatch(/cannot contain/);
  });

  test("an empty group field means every group and is not refused, and a named one narrows the filters", async () => {
    const every = await openProvider({ connection: { database: "" } });
    expect(every.requests[0]).toMatchObject({
      groupId: "",
      filters: ["spBv1.0/#", "$sparkplug/certificates/spBv1.0/#"],
    });
    const one = await openProvider({ connection: { database: " G1 " } });
    expect(one.requests[0]).toMatchObject({ groupId: "G1" });
    expect(one.requests[0]?.filters).toContain("spBv1.0/G1/#");
  });

  test("a field of the wrong type is refused by name, never coerced", async () => {
    for (const connection of [{ host: 7 }, { port: "1883" }, { database: false }] as const) {
      const error = await rejection(served(reading(readWith).reader).open(openContext({ connection })));
      expect((error as Error).message).toMatch(
        /^The connection's (host|port|database) must be a (string|number); nothing was sent\.$/,
      );
      expect(recordOf(error)).toEqual({ kind: "config" });
    }
  });

  test("a client certificate without its key, or a key without its certificate, is refused", async () => {
    for (const tls of [
      { mode: "verify-full", clientCert: "CERT" },
      { mode: "verify-full", clientKey: "KEY" },
    ] as const) {
      const error = await rejection(served(reading(readWith).reader).open(openContext({ tls })));
      expect((error as Error).message).toBe("Invalid ssl.clientCert and ssl.clientKey: give both or neither");
      expect(recordOf(error)).toEqual({ kind: "config" });
    }
  });
});

describe("the TLS settings a read is dialled with", () => {
  test("disable and no settings are a plain socket; require verifies nothing; every verify- mode verifies", async () => {
    expect((await openProvider()).requests[0]?.tls).toBeNull();
    expect((await openProvider({ tls: { mode: "disable" } })).requests[0]?.tls).toBeNull();
    expect((await openProvider({ tls: { mode: "require" } })).requests[0]?.tls).toEqual({
      rejectUnauthorized: false,
      identity: "broker.invalid",
    });
    for (const mode of ["verify-system", "verify-ca", "verify-full"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each mode opens its own session
      expect((await openProvider({ tls: { mode, caCert: "CA" } })).requests[0]?.tls).toEqual({
        rejectUnauthorized: true,
        ca: "CA",
        identity: "broker.invalid",
      });
    }
    // The connection's own flag decides where it is set.
    expect((await openProvider({ tls: { mode: "require", rejectUnauthorized: true } })).requests[0]?.tls).toEqual({
      rejectUnauthorized: true,
      identity: "broker.invalid",
    });
  });

  test("through a tunnel the certificate is checked against the far end, and an IPv6 literal without its brackets", async () => {
    const tunnelled = await openProvider({
      connection: { host: "127.0.0.1", port: 40_001 },
      tls: { mode: "verify-full", clientCert: "CERT", clientKey: "KEY" },
      tunnelFarEnd: { host: "broker.plant.example", port: 8883 },
    });
    expect(tunnelled.requests[0]).toMatchObject({
      host: "127.0.0.1",
      port: 40_001,
      tls: { rejectUnauthorized: true, cert: "CERT", key: "KEY", identity: "broker.plant.example" },
    });
    const literal = await openProvider({ connection: { host: "[::1]" }, tls: { mode: "verify-full" } });
    expect(literal.requests[0]?.tls).toMatchObject({ identity: "::1" });
  });

  test("the call's egress service is bound to every read's lookup", async () => {
    const session = await openProvider();
    expect(typeof session.requests[0]?.lookup).toBe("function");
  });
});

describe("what the open makes of its read", () => {
  test("the four connection refusals each send a reader somewhere different, by kind", async () => {
    const refusals: { message: string; record: unknown }[] = [];
    for (const endReason of ["dial-failed", "connect-refused", "subscription-refused", "wildcards-unavailable"]) {
      const { reader } = reading(() => ({ state: new ReadState(), endReason, messagesSeen: 0, bytesSeen: 0 }));
      // oxlint-disable-next-line no-await-in-loop -- each refusal opens its own session
      const error = await rejection(
        served(reader).open(openContext({ connection: { host: "plant.example", port: 1883 } })),
      );
      refusals.push({ message: (error as Error).message, record: recordOf(error) });
    }
    const messages = refusals.map((one) => one.message);
    // Four distinct sentences, and every one names the address it failed against.
    expect(new Set(messages).size).toBe(4);
    for (const message of messages) expect(message).toContain("plant.example:1883");
    expect(messages[0]).toMatch(/check the address/);
    expect(messages[1]).toMatch(/would not accept is this client/);
    expect(messages[2]).toMatch(/NOT a quiet plant/);
    expect(messages[3]).toMatch(/no narrower filter/);
    // The two before a session exists are connection failures; the two after it opened are refusals of this read.
    expect(refusals.map((one) => one.record)).toEqual([
      { kind: "connection" },
      { kind: "connection" },
      { kind: "query" },
      { kind: "query" },
    ]);
  });

  test("a dial that failed on a certificate names the certificate, not the address", async () => {
    const { reader } = reading(() => ({
      state: new ReadState(),
      endReason: "dial-failed",
      transportErrorCode: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      messagesSeen: 0,
      bytesSeen: 0,
    }));
    const error = await rejection(served(reader).open(openContext()));
    expect((error as Error).message).toContain("presented a certificate Studio does not trust for this host");
    expect((error as Error).message).toContain("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    expect((error as Error).message).not.toContain("check the address, the port");
    expect(recordOf(error)).toEqual({ kind: "connection" });
  });

  test("every other end reason IS a read, including a broker that closed on us", async () => {
    for (const endReason of ["time-budget", "message-budget", "byte-budget", "broker-closed", "frame-refused"]) {
      const { reader } = reading(() => ({ state: new ReadState(), endReason, messagesSeen: 0, bytesSeen: 0 }));
      // oxlint-disable-next-line no-await-in-loop -- each end reason opens its own session
      const { handle } = await served(reader).open(openContext());
      expect(handle).toBeDefined();
    }
  });
});

describe("the tree one read produces", () => {
  test("the groups the read saw, in code point order, and the edge nodes of one group", async () => {
    const session = await openProvider();
    expect(names(await tree(session, { action: "containers" }))).toEqual(["G1", "G2"]);
    expect(names(await tree(session, { action: "containers", parent: ["G1"] }))).toEqual(["E1"]);
    expect(names(await tree(session, { action: "containers", parent: ["G2"] }))).toEqual(["E9"]);
  });

  test("names are ordered by CODE POINT, which the default sort gets wrong", async () => {
    // U+10000 is a surrogate pair starting at U+D800, so `Array.prototype.sort` puts it BEFORE U+FFFD. By code point
    // U+FFFD comes first, which is also UTF-8 byte order.
    const astral = String.fromCodePoint(0x10000);
    const replacement = "�";
    expect([astral, replacement].sort()).toEqual([astral, replacement]);
    const state = new ReadState();
    for (const group of [astral, replacement]) {
      state.takeBirth(topic(`spBv1.0/${group}/NBIRTH/E1`), {
        origin: "live",
        bdSeq: "0",
        receivedAt: 1,
        metrics: [{ name: "m", alias: "2", datatype: 1 }],
      });
    }
    const session = await openProvider({}, () => stateRead(state, 2));
    expect(names(await tree(session, { action: "containers" }))).toEqual([replacement, astral]);
  });

  test("a third level is not listed, because a device is an object and not a level", async () => {
    const session = await openProvider();
    expect(await tree(session, { action: "containers", parent: ["G1", "E1"] })).toEqual({ containers: [] });
  });

  test("the counts under one edge node", async () => {
    const session = await openProvider();
    expect(await tree(session, { action: "count", container: ["G1", "E1"] })).toEqual({
      counts: { node: { count: 1 }, device: { count: 1 } },
    });
  });

  test("an edge node with no certificate produces no node object", async () => {
    const state = new ReadState();
    state.takeSeq(topic("spBv1.0/G3/NDATA/E3"), 1);
    const session = await openProvider({}, () => stateRead(state));
    expect(await tree(session, { action: "list", container: ["G3", "E3"], kind: "node" })).toEqual({ objects: [] });
    expect(await tree(session, { action: "count", container: ["G3", "E3"] })).toEqual({
      counts: { node: { count: 0 }, device: { count: 0 } },
    });
  });

  test("the tree lists the node's metrics and its devices, with a status only where one is due", async () => {
    // A stored certificate is the copy the broker already had, so the node published nothing during the read.
    const quiet = new ReadState();
    quiet.takeBirth(topic("spBv1.0/G1/NBIRTH/E1"), { origin: "stored", receivedAt: 1, metrics: [] });
    quiet.takeBirth(topic("spBv1.0/G1/DBIRTH/E1/D1"), { origin: "stored", receivedAt: 1, metrics: [] });
    const session = await openProvider({}, () => stateRead(quiet, 0));
    const nodes = await tree(session, { action: "list", container: ["G1", "E1"], kind: "node" });
    expect(nodes).toEqual({
      objects: [{ path: ["G1", "E1"], name: "E1", kind: "node", status: "not seen in this read" }],
    });
    const devices = await tree(session, { action: "list", container: ["G1", "E1"], kind: "device" });
    expect(devices).toEqual({ objects: [{ path: ["G1", "E1", "D1"], name: "D1", kind: "device" }] });
    const document = await source(session, ["G1", "E1"], "node");
    const liveness = document.parts.find((part) => part.id === "liveness");
    expect(liveness !== undefined && "text" in liveness ? liveness.text : "").toContain("not evidence that it is gone");
  });

  test("a node that published during the read carries NO status, because that is the ordinary case", async () => {
    const live = new ReadState();
    const node = topic("spBv1.0/G1/NBIRTH/E1");
    live.takeBirth(node, { origin: "live", receivedAt: 1, metrics: [] });
    live.takeSeq(node, 0);
    const session = await openProvider({}, () => stateRead(live));
    expect(await tree(session, { action: "list", container: ["G1", "E1"], kind: "node" })).toEqual({
      objects: [{ path: ["G1", "E1"], name: "E1", kind: "node" }],
    });
  });

  test("a death seen in the read is its own status, and the Source tab carries the sentence", async () => {
    const died = new ReadState();
    died.takeBirth(topic("spBv1.0/G1/NBIRTH/E1"), { origin: "live", bdSeq: "7", receivedAt: 1, metrics: [] });
    died.takeDeath(topic("spBv1.0/G1/NDEATH/E1"), "7", 2);
    const session = await openProvider({}, () => stateRead(died, 2));
    const listed = await tree(session, { action: "list", container: ["G1", "E1"], kind: "node" });
    expect("objects" in listed ? listed.objects[0]?.status : undefined).toBe("death seen in this read");
    const document = await source(session, ["G1", "E1"], "node");
    const liveness = document.parts.find((part) => part.id === "liveness");
    expect(liveness !== undefined && "text" in liveness ? liveness.text : "").toContain("bdSeq 7");
  });

  test("a death that carries no bdSeq is still a death, and the sentence names no bdSeq it does not have", async () => {
    const died = new ReadState();
    died.takeBirth(topic("spBv1.0/G1/NBIRTH/E1"), { origin: "live", receivedAt: 1, metrics: [] });
    died.takeDeath(topic("spBv1.0/G1/NDEATH/E1"), undefined, 2);
    const session = await openProvider({}, () => stateRead(died, 2));
    const document = await source(session, ["G1", "E1"], "node");
    const liveness = document.parts.find((part) => part.id === "liveness");
    expect(liveness !== undefined && "text" in liveness ? liveness.text : undefined).toBe(
      "A death message arrived during this read.",
    );
  });

  test("the columns of an object are the metrics its certificate declared, typed by datatype, none nullable", async () => {
    const session = await openProvider();
    const answer = await tree(session, { action: "describe", path: ["G1", "E1"], kind: "node" });
    if (!("detail" in answer)) throw new Error("not a describe answer");
    expect(answer.detail.columns.map((column) => [column.name, column.type])).toEqual([
      ["f/temp", "Float"],
      ["ints/i8", "Int8"],
    ]);
    expect(answer.detail.columns.every((column) => column.nullable === false && column.isPrimary === false)).toBe(true);
    expect(answer.detail.indexes).toEqual([]);
    expect(answer.detail.foreignKeys).toEqual([]);
  });

  test("the batch describes every object the same listing names, one by one", async () => {
    const session = await openProvider();
    const listed = await tree(session, { action: "list", container: ["G1", "E1"], kind: "device" });
    const batch = await tree(session, { action: "describeMany", container: ["G1", "E1"], kind: "device" });
    if (!("objects" in listed) || !("details" in batch)) throw new Error("not a list and a batch");
    expect(batch.details.map((one) => one.path)).toEqual(listed.objects.map((one) => one.path));
    for (const detail of batch.details) {
      // oxlint-disable-next-line no-await-in-loop -- each object is described alone to compare with the batch
      const alone = await tree(session, { action: "describe", path: detail.path, kind: "device" });
      expect("detail" in alone ? alone.detail.columns : []).toEqual(detail.columns);
    }
    expect(batch.truncated).toBeUndefined();
  });

  test("a batch bounded by its caller says so, and answers the first objects of the listing", async () => {
    const state = new ReadState();
    for (const device of ["D1", "D2", "D3"]) {
      state.takeBirth(topic(`spBv1.0/G1/DBIRTH/E1/${device}`), { origin: "live", receivedAt: 1, metrics: [] });
    }
    const session = await openProvider({}, () => stateRead(state, 3));
    const batch = await tree(session, { action: "describeMany", container: ["G1", "E1"], kind: "device", limit: 2 });
    expect(batch).toEqual({
      details: [
        { path: ["G1", "E1", "D1"], columns: [], indexes: [], foreignKeys: [] },
        { path: ["G1", "E1", "D2"], columns: [], indexes: [], foreignKeys: [] },
      ],
      truncated: { limit: 2, reason: "the bulk column read was bounded at 2 objects by its caller" },
    });
  });
});

describe("the certificate behind an object", () => {
  test("a stored certificate says it is stored, and a live one is rendered", async () => {
    const session = await openProvider();
    const stored = (await source(session, ["G1", "E1", "D1"], "device")).parts[0];
    expect("origin" in stored ? stored.origin : undefined).toBe("stored");
    const live = (await source(session, ["G1", "E1"], "node")).parts[0];
    expect("origin" in live ? live.origin : undefined).toBe("rendered");
    expect("text" in live ? live.text : "").toContain('"bdSeq": "4"');
  });

  test("no certificate gives a sentence that says why, not an empty document", async () => {
    const state = new ReadState();
    state.takeSeq(topic("spBv1.0/G4/NDATA/E4"), 0);
    const session = await openProvider({}, () => stateRead(state));
    const part = (await source(session, ["G4", "E4"], "node")).parts[0];
    expect("unavailable" in part ? part.unavailable : "").toContain("QoS 0 and not retained");
  });
});

describe("the console read", () => {
  test("one row per declared metric, with where the definition came from, and the host's page not applied", async () => {
    const session = await openProvider();
    const answer = await session.provider.console.execute(
      session.handle,
      { statement: '{"group":"G1","edgeNode":"E1"}', page: { limit: 100, offset: 0 } },
      callContext(),
    );
    expect(answer.pageApplied).toBe(false);
    const result = await answered(answer);
    expect(result.rowCount).toBe(3);
    expect(result.fields).toContain("definedBy");
    expect(result.fields).toContain("birthTime");
    expect(result.fields).toContain("bdSeq");
    expect(result.rows.find((row) => row.metric === "dev/p")).toMatchObject({
      device: "D1",
      definedBy: "stored",
      birthTime: true,
      value: "7",
    });
    expect(result.rows.find((row) => row.metric === "f/temp")).toMatchObject({
      device: null,
      definedBy: "live",
      birthTime: false,
    });
  });

  test("the window REACHES THE READER, and two windows reach it differently", async () => {
    // The assertion is on what the READER was handed, not on the sentence: the sentence was right while the behaviour
    // was wrong, when a console asking for 42 seconds was served the open's 3.
    const session = await openProvider();
    await query(session.provider, session.handle, '{"seconds":42}');
    await query(session.provider, session.handle, '{"seconds":7}');
    await query(session.provider, session.handle, "{}");
    expect(session.requests.map((request) => request.windowSeconds)).toEqual([3, 42, 7, 3]);
  });

  test("the scope line names the window, the row bound and the scope ASKED FOR", async () => {
    const session = await openProvider();
    const run = (statement: string) => query(session.provider, session.handle, statement);
    expect((await run("{}")).warnings[0]).toContain("3 second window over every group");
    const asked = (await run('{"seconds":42}')).warnings[0];
    expect(asked).toContain("42 second window");
    expect(asked).not.toContain("3 second window");
    expect((await run("{}")).warnings[0]).toContain("10,000 rows");
    expect((await run('{"limit":7}')).warnings[0]).toContain("7 rows");
    const oneGroup = (await run('{"group":"G1"}')).warnings[0];
    expect(oneGroup).toContain("group G1");
    expect(oneGroup).not.toContain("every group");
    expect((await run('{"group":"G1","edgeNode":"E1"}')).warnings[0]).toContain("edge node G1/E1");
  });

  test("both warning lines travel with the result: what was asked, and what it could not answer", async () => {
    const session = await openProvider();
    const result = await query(session.provider, session.handle, "{}");
    expect(result.warnings[0]).toContain("3 second window over every group");
    expect(result.warnings[1]).toContain("3 second budget");
    expect(result.warnings[1]).toContain("birth certificates");
  });

  test("a limit is honoured, a filter narrows the rows, and an empty request reads every group", async () => {
    const session = await openProvider();
    const run = (statement: string) => query(session.provider, session.handle, statement);
    expect((await run('{"limit":2}')).rowCount).toBe(2);
    expect((await run('{"limit":3}')).rowCount).toBe(3);
    expect((await run('{"group":"G2"}')).rowCount).toBe(1);
    expect((await run('{"group":"G1","edgeNode":"E1","device":"D1"}')).rowCount).toBe(1);
    expect((await run("")).rowCount).toBe(4);
  });

  test("a row's bdSeq is its OWN certificate's, and definedBy carries all three origins", async () => {
    const session = await openProvider();
    const { rows } = await query(session.provider, session.handle, "{}");
    expect(rows.find((row) => row.edgeNode === "E1")?.bdSeq).toBe("4");
    expect(rows.find((row) => row.edgeNode === "E9")?.bdSeq).toBe("1");
    expect(new Set(rows.map((row) => row.definedBy))).toEqual(new Set(["stored", "live", "rebirth"]));
  });

  test("includeBirths false drops the stored certificates and keeps the live ones", async () => {
    const session = await openProvider();
    const all = await query(session.provider, session.handle, "{}");
    const live = await query(session.provider, session.handle, '{"includeBirths":false}');
    expect(live.rowCount).toBeLessThan(all.rowCount);
    expect(live.rows.every((row) => row.definedBy !== "stored")).toBe(true);
  });

  test("a sequence gap and an edge node that published without a certificate are reported, not swallowed", async () => {
    const gap = new ReadState();
    const node = topic("spBv1.0/G5/NDATA/E5");
    gap.takeSeq(node, 1);
    gap.takeSeq(node, 9);
    const gapped = await openProvider({}, () => ({
      ...stateRead(gap, 2),
      endReason: "the 3 second budget ended the read",
    }));
    const gapResult = await query(gapped.provider, gapped.handle, "{}");
    expect(gapResult.warnings[1]).toContain("1 sequence gaps");
    expect(gapResult.warnings[1]).toContain("did not see every message");

    const unnamed = new ReadState();
    unnamed.takeSeq(topic("spBv1.0/G6/NDATA/E6"), 1);
    const nameless = await openProvider({}, () => stateRead(unnamed));
    const namelessResult = await query(nameless.provider, nameless.handle, "{}");
    expect(namelessResult.rowCount).toBe(0);
    expect(namelessResult.warnings[1]).toContain("published without a birth certificate");
  });

  test.each([
    ['{"edgenode":"E1"}', /is not a field of a Sparkplug read/],
    ['{"seconds":0}', /between 1 and 300/],
    ['{"seconds":301}', /between 1 and 300/],
    ['{"includeBirths":"yes"}', /true or false/],
    ['{"limit":10001}', /whole number between 1 and/],
    ['{"rebirth":true}', /command to somebody else's equipment/],
    ['{"hostId":"IamHost"}', /publishes nothing/],
    ['{"device":"D1"}', /needs its "edgeNode"/],
    ["not json", /JSON object/],
    ["[1,2]", /JSON object/],
    ['{"group":""}', /"group" is a non-empty string when it is given\./],
  ])("the request %s is refused by name, as a query, before anything is read", async (statement, words) => {
    const session = await openProvider();
    const error = await rejection(
      session.provider.console.execute(session.handle, { statement, page: { limit: 10, offset: 0 } }, callContext()),
    );
    expect((error as Error).message).toMatch(words);
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect(session.requests).toHaveLength(1);
  });
});

describe("health and the overview", () => {
  test("health after a read counts what was seen, and claims no cache", async () => {
    const session = await openProvider();
    const health = await session.provider.health(session.handle, callContext());
    expect(health.databaseSize).toContain("2 edge nodes");
    expect(health.databaseSize).toContain("1 devices");
    expect(health.cacheHitRatio).toBe("unknown");
  });

  test("the overview names the payload convention and never claims an uptime, and no surface says online", async () => {
    const session = await openProvider();
    const panel = session.provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panel is not served");
    const answer = await panel(session.handle, { panel: "overview" }, callContext());
    if (!("overview" in answer)) throw new Error("not an overview");
    expect(answer.overview.version).toContain("Sparkplug B");
    expect(answer.overview.uptime).toBe("unknown");
    expect(answer.overview.tableCount).toBe(0);
    expect(answer.overview.indexCount).toBe(0);
    const health = await session.provider.health(session.handle, callContext());
    expect(JSON.stringify([health, answer]).toLowerCase()).not.toContain("online");
  });
});

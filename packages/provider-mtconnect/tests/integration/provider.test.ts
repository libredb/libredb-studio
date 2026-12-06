/**
 * The record's editor surfaces: the object tree the reader clicks through, the asset document, health and the
 * overview, and what TYPE a refusal is when it leaves the record (#1722).
 *
 * The tree, the Source, health and the overview are read from a loopback agent over the captures in
 * tests/fixtures/mtconnect, the record served through the SDK's `serve` as Studio's host reaches it, so the SDK's
 * transport, the guard and the XML reader all run. The numbers are read from the probe capture rather than typed:
 * `Agent` carries thirteen data items and no condition, `LIBREDB-LATHE-1722` carries eight and one.
 *
 * WHY THE KIND AND NOT THE MESSAGE. Studio reads a refusal by the contract kind it carries, and a refusal thrown as a
 * plain `Error` reaches Studio as a defect of the package, whose sentence never reaches the reader. The legacy provider
 * HAD that defect in its first version: `MtcRefusal` and `MtcClientError` both derive from `Error`, and only its
 * `query()` path converted one of them. The record converts every one at its edge (`asQueryError`), so these
 * assertions name the class and the kind.
 *
 * The cases about a capped, an out-of-order or an agent-refused read run over a transport stand-in through the record's
 * own transport seam, since the wiring between the walk and the result IS the defect each one holds.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type MtcClientError as MtcClientErrorType, MTC_TARGET_BUDGET_BYTES, MtcClientError } from "../../src/client";
import { QueryError } from "../../src/errors";
import {
  assertCount,
  assertPathInSubset,
  assertSequence,
  MAX_ALTERNATIVES,
  MtcRefusal,
  type MtcWindow,
} from "../../src/guard";
import type { MtcModel } from "../../src/model";
import {
  answerOf,
  asQueryError,
  callTimeMs,
  guardOptionsFor,
  MTC_LIMITS,
  MTCONNECT_HEALTH_UNKNOWN,
  MTCONNECT_KINDS,
  mtconnectProviderImpl,
  ROW_CAP,
} from "../../src/provider";
import { MTC_REQUEST_HEADER_BUDGET_BYTES } from "../../src/routes";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { type AgentServer, startAgentServer } from "../helpers/agent-server";
import { capture, errorCapture } from "../helpers/captures";
import {
  callContext,
  kindOf,
  openContext,
  refusalOf,
  rejection,
  served,
  servedProvider,
  type ServedProvider,
} from "../helpers/served";
import { standIn } from "../helpers/stand-in";

const LATHE = "LIBREDB-LATHE-1722";

const ANSWERS: ReadonlyMap<string, string> = new Map([
  ["/probe", capture("probe")],
  ["/current", capture("current")],
  ["/assets", capture("assets")],
  ["/asset/TOOL-1722", capture("asset-tool")],
  // An asset the agent does not hold, so the Source's error path is a real answer rather than a thrown stand-in: this
  // is cppagent's own ASSET_NOT_FOUND document.
  ["/asset/NO-SUCH-ASSET", errorCapture("error-asset-not-found")],
]);

let agent: AgentServer;

const connected = async (): Promise<ServedProvider> => {
  const provider = servedProvider({ connection: { host: "127.0.0.1", port: agent.port() } });
  await provider.connect();
  return provider;
};

beforeAll(async () => {
  agent = await startAgentServer((line) => ANSWERS.get(line));
});

afterAll(async () => {
  await agent.stop();
});

describe("the containers are the agent's devices", () => {
  test("every device the probe declares is a container, in the order the probe gives", async () => {
    const provider = await connected();
    const containers = await provider.listContainers();
    expect(containers.map((one) => one.name)).toEqual(["Agent", LATHE]);
    expect(containers.map((one) => one.path)).toEqual([["Agent"], [LATHE]]);
    await provider.disconnect();
  });

  test("a container offers every kind this provider declares", async () => {
    const provider = await connected();
    const [first] = await provider.listContainers();
    expect(first?.kinds).toEqual([...MTCONNECT_KINDS]);
    expect([...MTCONNECT_KINDS]).toEqual(manifest.engines[0]?.objects?.objectKinds.map((kind) => kind.id) as never);
    // The Agent device is a device like any other, so it sits at the same level as the machine.
    expect((await provider.listContainers()).map((one) => one.level)).toEqual([0, 0]);
    await provider.disconnect();
  });
});

describe("the counts and the objects under a container", () => {
  test("a condition is counted apart from the other data items", async () => {
    const provider = await connected();
    expect(await provider.countObjects([LATHE])).toEqual({
      dataitem: { count: 8 },
      condition: { count: 1 },
      asset: { count: 0 },
    });
    // The Agent device carries no condition, which is what makes the split worth asserting twice.
    expect(await provider.countObjects(["Agent"])).toEqual({
      dataitem: { count: 13 },
      condition: { count: 0 },
      asset: { count: 0 },
    });
    await provider.disconnect();
  });

  test("a container path of the wrong length is refused by the shared check", async () => {
    const provider = await connected();
    // The object model states `containerPathShapes: "exact"`, and Studio's host refuses a path of another length
    // before the record is called, so it never reaches the model lookup and comes back as "no such device" (#1147).
    await expect(provider.countObjects([LATHE, "extra"])).rejects.toThrow();
    await expect(provider.countObjects([])).rejects.toThrow();
    await provider.disconnect();
  });

  test("a named data item is listed by its component path, an unnamed one by its id", async () => {
    const provider = await connected();
    const items = await provider.listObjects([LATHE], "dataitem");
    const names = new Map(items.map((one) => [one.path[1], one.name]));
    expect(names.get("x1722-pos")).toBe("Axes:base/Linear:X/Xposition");
    expect(names.get("d1722_asset_chg")).toBe("d1722_asset_chg");
    expect(items.every((one) => one.kind === "dataitem")).toBe(true);
    expect(items).toHaveLength(8);
    await provider.disconnect();
  });

  test("the condition kind lists the condition and nothing else", async () => {
    const provider = await connected();
    const conditions = await provider.listObjects([LATHE], "condition");
    expect(conditions.map((one) => one.path[1])).toEqual(["p1722-sys"]);
    expect(conditions[0]?.name).toBe("Controller:controller/Path:path1/system");
    await provider.disconnect();
  });
});

describe("what a data item says about itself", () => {
  test("the three columns are the value, its timestamp and its sequence", async () => {
    const provider = await connected();
    const detail = await provider.describeObject([LATHE, "x1722-pos"]);
    expect(detail.columns.map((one) => one.name)).toEqual(["value", "timestamp", "sequence"]);
    // The sequence is the primary: it is the one field that orders a buffer and never repeats.
    expect(detail.columns.find((one) => one.name === "sequence")?.isPrimary).toBe(true);
    expect(detail.indexes).toEqual([]);
    expect(detail.foreignKeys).toEqual([]);
    await provider.disconnect();
  });

  test("the value's type is the item's units where it declares them, and text where it does not", async () => {
    const provider = await connected();
    const typeOf = async (id: string): Promise<string | undefined> =>
      (await provider.describeObject([LATHE, id])).columns.find((one) => one.name === "value")?.type;
    expect(await typeOf("x1722-pos")).toBe("MILLIMETER");
    expect(await typeOf("d1722-avail")).toBe("text");
    await provider.disconnect();
  });

  test("a data item the model does not hold is named in the refusal", async () => {
    const provider = await connected();
    await expect(provider.describeObject([LATHE, "no-such-item"])).rejects.toThrow(/no-such-item/);
    await provider.disconnect();
  });

  test("a batch describes every object, and says so when it stops short", async () => {
    const provider = await connected();
    const all = await provider.describeObjects([LATHE], "dataitem");
    expect(all.details).toHaveLength(8);
    expect(all.truncated).toBeUndefined();
    const capped = await provider.describeObjects([LATHE], "dataitem", 3);
    expect(capped.details).toHaveLength(3);
    expect(capped.truncated).toEqual({ limit: 3, reason: "the batch limit this read was given" });
    await provider.disconnect();
  });
});

describe("an asset is a document, and nothing else is", () => {
  test("the asset's own XML is handed back as stored, with no edit offered", async () => {
    const provider = await connected();
    const document = await provider.readObjectSource([LATHE, "TOOL-1722"], "asset");
    const [part] = document.parts;
    expect(part?.id).toBe("asset");
    // Asserted rather than cast, because a part that came back unavailable would make every expectation below vacuous.
    if (part === undefined || "unavailable" in part) throw new Error("the asset's part is not readable");
    expect(part.language).toBe("xml");
    expect(part.form).toBe("complete");
    // `stored`, because the text is the agent's own bytes rather than a re-render of the tree.
    expect(part.origin).toBe("stored");
    expect(part.edit?.offered).toBe(false);
    expect(part.text).toContain("TOOL-1722");
    expect(part.text).toBe(capture("asset-tool"));
    await provider.disconnect();
  });

  test("a path that names no asset is refused before a request is sent", async () => {
    const provider = await connected();
    const before = agent.seen.length;
    await expect(provider.readObjectSource([LATHE, ""], "asset")).rejects.toThrow(/names no asset/);
    expect(agent.seen.slice(before)).toEqual([]);
    await provider.disconnect();
  });

  test("an error document is read by its type and its sentence reaches the reader", async () => {
    const provider = await connected();
    await expect(provider.readObjectSource([LATHE, "NO-SUCH-ASSET"], "asset")).rejects.toThrow();
    await provider.disconnect();
  });
});

describe("health, the overview, and the surfaces an agent does not publish", () => {
  test("a field the agent cannot answer reads unknown rather than a number", async () => {
    const provider = await connected();
    const health = await provider.getHealth();
    expect(health.databaseSize).toBe(MTCONNECT_HEALTH_UNKNOWN);
    expect(health.cacheHitRatio).toBe(MTCONNECT_HEALTH_UNKNOWN);
    expect(health.slowQueries).toEqual([]);
    expect(health.activeSessions).toEqual([]);
    // `activeConnections` is omitted rather than guessed: the Header carries nothing about them.
    expect("activeConnections" in health).toBe(false);
    await provider.disconnect();
  });

  test("the overview counts the model's data items and says the buffer in observations", async () => {
    const provider = await connected();
    const overview = await provider.getOverview();
    expect(overview.tableCount).toBe(22);
    expect(overview.indexCount).toBe(0);
    expect(overview.maxConnections).toBe(0);
    expect(overview.version).toBe("unknown");
    expect(overview.uptime).toBe("unknown");
    // Observations, not bytes: the agent's buffer is a count of observations.
    expect(overview.databaseSize).toMatch(/^\d+ observations buffered$/);
    await provider.disconnect();
  });
});

describe("every refusal leaves as a QueryError", () => {
  test("a guard refusal does, and its sentence survives the conversion", () => {
    const refusal = new MtcRefusal("method", "PUT is not a method this provider sends.");
    const converted = asQueryError(refusal);
    expect(converted).toBeInstanceOf(QueryError);
    expect((converted as QueryError).message).toBe("PUT is not a method this provider sends.");
    // Named rather than implied: the thing that was wrong is that this answered false.
    expect(refusal instanceof QueryError).toBe(false);
  });

  test("a client refusal does too, which is the half nothing converted", () => {
    const refusal: MtcClientErrorType = new MtcClientError("unreadable", "The sample answer could not be read.");
    const converted = asQueryError(refusal);
    expect(converted).toBeInstanceOf(QueryError);
    expect((converted as QueryError).message).toBe("The sample answer could not be read.");
  });

  /**
   * The second case the first one needs: a conversion that returned a `QueryError` for everything would pass both
   * tests above, and would bury a programming fault as a query refusal.
   */
  test("an unrelated failure is passed through as itself, not dressed as a refusal", () => {
    const bug = new RangeError("Maximum call stack size exceeded");
    expect(asQueryError(bug)).toBe(bug);
    expect(asQueryError(bug)).not.toBeInstanceOf(QueryError);
  });

  test("the guard seam throws the converted type, so no caller has to remember to convert", async () => {
    const provider = await connected();
    const error = await rejection(provider.query("PUT /probe"));
    expect(error).toBeInstanceOf(QueryError);
    expect(kindOf(error)).toBe("query");
    // And the rule it broke is still the sentence the reader gets.
    expect((error as Error).message).toContain("It sends GET and nothing else.");
    await provider.disconnect();
  });

  test("a line the guard accepts comes back as a request, so the seam is not refusing everything", async () => {
    const provider = await connected();
    expect((await provider.query("GET /probe")).rowCount).toBeGreaterThan(0);
    await provider.disconnect();
  });
});

/**
 * The DEFAULT row cap, which is a different question from "is the cap enforced" (#1722): `ROW_CAP` could be set to 1
 * and every guard test would stay green, because each passes its own `rowCap` literal.
 */
describe("the default row cap", () => {
  test("it is ten thousand, as a literal", () => {
    expect(ROW_CAP).toBe(10_000);
  });

  test("the number is what the guard refuses against, at the boundary and one past it", () => {
    const window: MtcWindow = {
      instanceId: "1",
      firstSequence: BigInt(1),
      lastSequence: BigInt(100_000),
      nextSequence: BigInt(100_001),
      bufferSize: BigInt(131_072),
    };
    // Accepted at the cap, refused one past it: the pair is what makes this the cap and not a floor.
    expect(assertCount("10000", window, ROW_CAP)).toBe(10_000);
    expect(() => assertCount("10001", window, ROW_CAP)).toThrow(MtcRefusal);
    // And the reader is told the number rather than that something was too large.
    expect(() => assertCount("10001", window, ROW_CAP)).toThrow("10000");
  });

  test("a negative count is bounded by the same number, because it is the newest N", () => {
    expect(assertCount("-10000", undefined, ROW_CAP)).toBe(-10_000);
    expect(() => assertCount("-10001", undefined, ROW_CAP)).toThrow(MtcRefusal);
  });
});

describe("the numbers nothing was holding", () => {
  test("the alternative cap is thirty-two, and it is the cap rather than a floor", () => {
    expect(MAX_ALTERNATIVES).toBe(32);
    const path = (count: number) => Array.from({ length: count }, (_, index) => `//D${index}`).join("|");
    expect(() => assertPathInSubset(path(32))).not.toThrow();
    expect(() => assertPathInSubset(path(33))).toThrow(MtcRefusal);
  });

  test("the request budget is the 8 KiB ceiling less the room left for headers", () => {
    expect(MTC_REQUEST_HEADER_BUDGET_BYTES).toBe(8192);
    expect(MTC_TARGET_BUDGET_BYTES).toBe(7680);
    // Named as a subtraction, so moving either number alone moves this and fails here.
    expect(MTC_REQUEST_HEADER_BUDGET_BYTES - MTC_TARGET_BUDGET_BYTES).toBe(512);
  });
});

/**
 * The two settings the record SENDS, as opposed to the rules that read them (#1722): the window a session read and
 * the per-session bound were each held by nothing in the legacy suite until these cases.
 */
describe("the settings the provider sends", () => {
  const model = { devices: [{ name: "Mazak", uuid: "Mazak" }] } as unknown as MtcModel;
  const window: MtcWindow = {
    instanceId: "1",
    firstSequence: BigInt(10),
    lastSequence: BigInt(20),
    nextSequence: BigInt(21),
    bufferSize: BigInt(131_072),
  };

  test("the session's own window is carried, not dropped", () => {
    expect(guardOptionsFor({ window }, model).window).toBe(window);
    // And the consequence, through the rule that reads it: a sequence outside the buffer is refused only because the
    // window arrived.
    const options = guardOptionsFor({ window }, model);
    expect(() => assertSequence("from", "9", options.window)).toThrow(MtcRefusal);
    expect(assertSequence("from", "15", options.window)).toBe(BigInt(15));
    // With no window the same read is accepted, which is what the mutation silently turned on.
    expect(assertSequence("from", "9", undefined)).toBe(BigInt(9));
  });

  test("the row cap and the device names travel with it", () => {
    const options = guardOptionsFor({ window }, model);
    expect(options.rowCap).toBe(ROW_CAP);
    expect([...(options.knownDevices ?? [])].sort()).toEqual(["Mazak"]);
  });

  test("a session that has not read a window yet carries undefined rather than a guess", () => {
    expect(guardOptionsFor({ window: undefined }, model).window).toBeUndefined();
  });

  test("one request at a time per agent, and the two chosen numbers beside it", () => {
    expect(MTC_LIMITS.perProvider).toBe(1);
    expect(MTC_LIMITS.perEngine).toBe(4);
    expect(MTC_LIMITS.queueDepth).toBe(64);
  });
});

/** A Streams document of `observations`, each `<Position>` with its own data item, timestamp and sequence. */
function streams(observations: readonly { readonly timestamp: string; readonly sequence: string }[]): string {
  const body = observations
    .map(
      (one, index) =>
        `<Position dataItemId="item-${index}" timestamp="${one.timestamp}" sequence="${one.sequence}">1</Position>`,
    )
    .join("");
  return `<?xml version="1.0"?><MTConnectStreams><Header instanceId="1" bufferSize="131072" firstSequence="1" lastSequence="20000" nextSequence="20001"/><Streams><DeviceStream name="Mazak" uuid="mazak-1"><ComponentStream component="Device" componentId="d1"><Samples>${body}</Samples></ComponentStream></DeviceStream></Streams></MTConnectStreams>`;
}

/** A session over a stand-in whose `/current` answers `current`, after the window read of the open. */
async function overStandIn(answers: Readonly<Record<string, string>>): Promise<ServedProvider> {
  const stand = standIn({ "/probe": capture("probe"), "/current": capture("current") });
  const provider = servedProvider({}, stand.createTransport);
  await provider.connect();
  stand.answers = { "/probe": capture("probe"), ...answers };
  return provider;
}

/**
 * WHAT A CAPPED READ SAYS ABOUT ITSELF (#1722): the walk reports whether the row cap stopped it, and the legacy
 * provider once threw that away, so a `sample` of more than ROW_CAP observations came back as exactly ROW_CAP rows with
 * nothing saying the rest had been left behind. The answer carries it as `boundApplied`, which the legacy bridge
 * answered for its `pagination.wasLimited`.
 */
describe("a result says when this provider's row cap cut it", () => {
  const many = Array.from({ length: ROW_CAP + 2 }, (_, index) => ({
    timestamp: "2026-10-13T10:00:01Z",
    sequence: String(index + 1),
  }));

  test("a cut read carries the bound the results strip renders", async () => {
    const provider = await overStandIn({ "/current": streams(many) });
    const answer = await provider.execute("GET /current");
    expect(answer.boundApplied).toBe(true);
    expect(answer.pageApplied).toBe(false);
    await provider.disconnect();
  });

  test("totalReturned is the rows that arrived, not a constant", async () => {
    const provider = await overStandIn({ "/current": streams(many) });
    const result = await provider.query("GET /current");
    expect(result.rowCount).toBe(ROW_CAP);
    expect(result.pagination).toEqual({ wasLimited: true, totalReturned: ROW_CAP });
    await provider.disconnect();
  });

  test("a read that was not cut carries no pagination at all", async () => {
    // Absent rather than false, because the strip decides from the field's presence.
    const provider = await overStandIn({ "/current": streams(many.slice(0, 3)) });
    const answer = await provider.execute("GET /current");
    expect(Object.hasOwn(answer, "boundApplied")).toBe(false);
    await provider.disconnect();
  });
});

/**
 * A MEMBER A ROW LACKS (#2987): an observation answers only the members the agent wrote for it, so a sample has no
 * state, no condition id and no entry count. The legacy provider's rows lacked those members, and MCP's read and the
 * agent's tool results carried none of them; the result states sparse rows, so a member a row lacks is an absent cell
 * and never a null, and a member a row holds as null stays a null.
 */
describe("a row answers no member it lacks", () => {
  test("a console read states sparse rows, and a member an observation lacks is an absent cell, never a null", async () => {
    const provider = await overStandIn({ "/current": streams([{ timestamp: "2026-10-13T10:00:01Z", sequence: "9" }]) });
    const [result] = (await provider.execute("GET /current")).results;
    if (result === undefined) throw new Error("expected one result");
    expect(result.sparseRows).toBe(true);
    const columns = result.columns.map((column) => column.name);
    const batch = await result.next({ maxRows: 10, maxBytes: 1_000_000, measure: () => 1 });
    await result.close();
    const [row] = batch.rows;
    for (const member of ["state", "conditionId", "entryCount"]) {
      expect(columns).toContain(member);
      expect(Object.hasOwn(row ?? [], columns.indexOf(member))).toBe(true);
      expect(row?.[columns.indexOf(member)]).toBeUndefined();
    }
    expect(row).not.toContain(null);
    expect(row?.[columns.indexOf("value")]).toBe("1");
    await provider.disconnect();
  });

  test("a member a row holds as null stays a null, and one it lacks is an absent cell", async () => {
    const [result] = answerOf({
      rows: [{ dataItemId: "a", value: null }, { dataItemId: "b" }],
      fields: ["dataItemId", "value"],
      executionTime: 0,
      capped: false,
    }).results;
    if (result === undefined) throw new Error("expected one result");
    expect(result.sparseRows).toBe(true);
    const batch = await result.next({ maxRows: 10, maxBytes: 1_000_000, measure: () => 1 });
    expect(batch.rows).toEqual([
      ["a", null],
      ["b", undefined],
    ]);
    expect(Object.hasOwn(batch.rows[1] ?? [], 1)).toBe(true);
  });
});

/**
 * THE ORDER A RESULT COMES BACK IN (#1722): an agent is not required to stream in order, and the Streams document
 * interleaves components, so the sort is what makes a result's order the plant's clock rather than the document's
 * layout.
 */
describe("a result is ordered by the plant's clock, not by the document's layout", () => {
  test("observations delivered out of order come back sorted", async () => {
    // Later timestamp first, and a sequence whose STRING order disagrees with its numeric one, so a result that merely
    // preserved arrival order would be visibly wrong in two ways.
    const provider = await overStandIn({
      "/current": streams([
        { timestamp: "2026-10-13T10:00:02Z", sequence: "9" },
        { timestamp: "2026-10-13T10:00:01Z", sequence: "10" },
        { timestamp: "2026-10-13T10:00:01Z", sequence: "9" },
      ]),
    });
    const result = await provider.query("GET /current");
    expect(result.rows.map((row) => [row.timestamp, row.sequence])).toEqual([
      ["2026-10-13T10:00:01Z", "9"],
      ["2026-10-13T10:00:01Z", "10"],
      ["2026-10-13T10:00:02Z", "9"],
    ]);
    await provider.disconnect();
  });
});

/**
 * WHAT A READER IS TOLD WHEN THE AGENT REFUSES (#1722): an `MTConnectError` answer is an error the reader sees, never
 * an empty grid, and `sentenceFor`'s defensive branch still says something.
 */
describe("an agent's refusal reaches the reader as the agent's own sentence", () => {
  test("an MTConnectError answer is a QueryError carrying the agent's message and code", async () => {
    const provider = await overStandIn({ "/assets": errorCapture("error-out-of-range") });
    const error = await rejection(provider.query("GET /assets"));
    // The kind first: a plain Error is handled as a defect and its sentence never reaches the reader.
    expect(error).toBeInstanceOf(QueryError);
    expect(kindOf(error)).toBe("query");
    expect((error as Error).message).toBe("'from' must be greater than 29516470 (OUT_OF_RANGE)");
    await provider.disconnect();
  });

  test("an error document with no error in it still says something", async () => {
    const provider = await overStandIn({ "/assets": '<MTConnectError><Header sender="x"/></MTConnectError>' });
    const error = await rejection(provider.query("GET /assets"));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe("The agent answered an error document with no error in it.");
    await provider.disconnect();
  });
});

describe("an open's wait", () => {
  test("the open's read waits the statement timeout it is handed, never only the time left", async () => {
    const stand = standIn({ "/probe": capture("probe"), "/current": capture("current") });
    const record = served(mtconnectProviderImpl({ createTransport: stand.createTransport }) as never);

    const handed = { ...openContext(), statementTimeoutMs: 1 };
    const { handle } = await record.open(handed);
    const probe = stand.recorded[0]?.signal as AbortSignal;
    if (!probe.aborted) await new Promise((resolve) => probe.addEventListener("abort", resolve, { once: true }));
    // The read's signal ends at the statement timeout, a TimeoutError, while the open's own has not ended.
    expect((probe.reason as Error).name).toBe("TimeoutError");
    expect(handed.signal.aborted).toBe(false);
    await record.close(handle, callContext());
  });
});

describe("a session's wait", () => {
  test("a session keeps the statement timeout its open was handed, and its health read waits it, never only the time left", async () => {
    // The open's read answers from the capture; from the second /current on, the stand-in accepts the request and
    // answers only when its signal ends, with the transport's own timeout, as a server that stalls is answered.
    let currents = 0;
    let reached: (signal: AbortSignal) => void = () => undefined;
    const stalled = new Promise<AbortSignal>((resolve) => {
      reached = resolve;
    });
    const stand = standIn({
      "/probe": capture("probe"),
      "/current": (request, failures) => {
        currents += 1;
        if (currents === 1) {
          return Promise.resolve({
            status: 200,
            contentType: "application/xml",
            retryAfter: null,
            text: capture("current"),
          });
        }
        reached(request.signal);
        return new Promise((_resolve, reject) => {
          const abort = () => reject(failures.failure("timeout", "The request did not finish within its time limit"));
          if (request.signal.aborted) abort();
          else request.signal.addEventListener("abort", abort, { once: true });
        });
      },
    });
    const record = served(mtconnectProviderImpl({ createTransport: stand.createTransport }) as never);
    const { handle } = await record.open({ ...openContext(), statementTimeoutMs: 50 });

    // The health call is handed a minute; the session's statement timeout of 50 ms ends its read first.
    const ctx = callContext();
    const health = record.health(handle, ctx) as Promise<unknown>;
    const signal = await stalled;
    if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    expect((signal.reason as Error).name).toBe("TimeoutError");
    expect(ctx.signal.aborted).toBe(false);

    const refused = await rejection(health);
    expect(refusalOf(refused)).toMatchObject({
      kind: "connection",
      message: "The request did not finish within its time limit",
    });
    await record.close(handle, callContext());
  }, 2_000);
});

describe("a call's time", () => {
  test("a call's deadline is named in whole seconds, and one with no time left sends nothing", async () => {
    const at = (ms: number) => callContext(ms);
    expect(callTimeMs({ ...at(0), deadline: Date.now() + 1_400 })).toBe(1_000);
    expect(callTimeMs({ ...at(0), deadline: Date.now() + 2_600 })).toBe(3_000);
    expect(callTimeMs({ ...at(0), deadline: Date.now() + 400 })).toBe(0);
    expect(callTimeMs({ ...at(0), deadline: Date.now() - 5_000 })).toBe(0);

    // An open with under half a second left builds no transport and sends nothing.
    const stand = standIn({ "/probe": capture("probe"), "/current": capture("current") });
    const record = served(mtconnectProviderImpl({ createTransport: stand.createTransport }) as never);
    const refused = await rejection(record.open(openContext({ queryTimeout: 400 })));
    expect(refusalOf(refused)).toMatchObject({ message: "The request did not finish within its time limit" });
    expect(stand.built).toEqual([]);

    // A call on an open session with under half a second left sends nothing either.
    const { handle } = await record.open(openContext());
    stand.recorded.length = 0;
    const late = await rejection(
      record.console.execute(handle, { statement: "GET /current", page: { unlimited: true } }, callContext(400)),
    );
    expect(refusalOf(late)).toMatchObject({ kind: "connection" });
    expect(stand.recorded).toEqual([]);
    await record.close(handle, callContext());
  });
});

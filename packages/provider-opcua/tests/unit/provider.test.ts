/**
 * The record's own surface: the open, the console, the Source document, health and the overview, served through the
 * SDK's `serve` as Studio's host reaches it (#1677 section 8).
 *
 * EVERY SURFACE A SERVER DOES NOT HAVE IS ASSERTED BY NAME, not left to a default. A panel that drew an empty table
 * where there is no table would be lying by omission. The surfaces the manifest offers no call for (the object tree,
 * the statistics panels, maintenance) are Studio's refusals, held by the manifest's own tests and Studio's.
 *
 * Sessions are opened through the record's `openSession` seam over a server a test states, so no socket is opened and
 * no library is loaded: the in-process server suites drive the library itself.
 */
import { describe, expect, test } from "bun:test";
import type { OpcuaDataValue, OpcuaNodeId, OpcuaReadOnlyClient, OpcuaReference } from "../../src/client";
import { OpcuaConfigError, OpcuaQueryError } from "../../src/errors";
import { levelCursorAfter } from "../../src/key-scan";
import { OPCUA_PROVIDER_SENTENCES, type OpcuaWire } from "../../src/provider";
import { type EditorReads, kindOf, type Opening, servedProvider } from "../helpers/served";

function child(name: string, mayHaveChildren = false): OpcuaReference {
  return {
    nodeId: `ns=3;s=${name}`,
    browseName: name,
    displayName: name,
    nodeClass: mayHaveChildren ? "Object" : "Variable",
    referenceTypeId: "i=47",
    mayHaveChildren,
  };
}

/** A server whose address space and values a test states, and that records what was asked. */
function fakeServer(
  tree: Readonly<Record<string, readonly OpcuaReference[]>>,
  values: Readonly<Record<string, OpcuaDataValue>>,
  record: { readBatches: number[]; closed: number },
): OpcuaReadOnlyClient {
  return {
    endpoints: async () => [],
    limits: async () => ({ maxNodesPerRead: 2_500 }),
    browse: async (nodeIds: readonly OpcuaNodeId[]) =>
      nodeIds.map((nodeId) => ({
        nodeId,
        references: tree[nodeId] ?? [],
        statusCode: "Good",
      })),
    browseNext: async () => [],
    releaseBrowseContinuationPoints: async () => {},
    read: async (nodeIds: readonly OpcuaNodeId[]) => {
      record.readBatches.push(nodeIds.length);
      return nodeIds.map(
        (nodeId) =>
          values[nodeId] ?? {
            nodeId,
            value: null,
            statusCode: "BadNodeIdUnknown",
          },
      );
    },
    historyRead: async () => ({ nodeId: "", values: [], statusCode: "Good" }),
    historyReadNext: async () => ({
      nodeId: "",
      values: [],
      statusCode: "Good",
    }),
    releaseHistoryContinuationPoint: async () => {},
    close: async () => {
      record.closed += 1;
    },
  };
}

const fresh = () => ({ readBatches: [] as number[], closed: 0, opened: 0 });

async function open(
  over: Opening = {},
  tree: Readonly<Record<string, readonly OpcuaReference[]>> = {},
  values: Readonly<Record<string, OpcuaDataValue>> = {},
  record = fresh(),
) {
  const provider = servedProvider(over, {
    openSession: async () => {
      record.opened += 1;
      return fakeServer(tree, values, record);
    },
  });
  await provider.connect();
  return { provider, record };
}

/** What a call rejected with, settled before anything is asserted on it. */
async function caught(call: Promise<unknown>): Promise<Error> {
  const outcome = await call.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(outcome instanceof Error)) throw new Error("the call was answered");
  return outcome;
}

describe("connecting", () => {
  test("read roots outside the grammar are refused at the open, naming the first, before anything is dialled", async () => {
    for (const policy of ["statements", "operations"] as const) {
      const record = fresh();
      const opening = (agentReadRoots: readonly string[]): Opening => ({
        agentReadRoots,
        policy: {
          readOnly: true,
          sendsStatements: policy === "statements",
          allowExternalFileAccess: false,
          refuseWrites: false,
          managed: false,
          literalSeedFile: false,
        },
      });
      const seams = {
        openSession: async () => {
          record.opened += 1;
          return fakeServer({}, {}, record);
        },
      };
      const refused = await caught(servedProvider(opening(["i=2256", "ns=3;s=Telemetry", "x"]), seams).connect());
      expect(refused).toBeInstanceOf(OpcuaConfigError);
      expect(refused.message).toBe(
        "This OPC UA connection's agentReadRoots is refused: agentReadRoots[1] names its namespace by index, which a server restart can move to another namespace: write it with the namespace URI, nsu=<uri>;..., as the server's NamespaceArray lists it.",
      );
      expect((await caught(servedProvider(opening([]), seams).connect())).message).toStartWith(
        "This OPC UA connection's agentReadRoots is refused: agentReadRoots is empty",
      );
      expect(record.opened).toBe(0);
      await servedProvider(opening(["nsu=urn:plant;s=Line1"]), seams).connect();
      expect([policy, record.opened]).toEqual([policy, 1]);
    }
  });

  test("a connection is read before anything is dialled, so a bad one never opens a socket", async () => {
    let wires = 0;
    let opened = 0;
    const provider = servedProvider(
      { connection: { host: "http://plc/" } },
      {
        loadWire: async () => {
          wires += 1;
          throw new Error("should not have been reached");
        },
      },
    );
    await expect(provider.connect()).rejects.toBeInstanceOf(OpcuaConfigError);
    const other = servedProvider(
      { connection: { host: "http://plc/" } },
      {
        openSession: async () => {
          opened += 1;
          throw new Error("should not have been reached");
        },
      },
    );
    await expect(other.connect()).rejects.toBeInstanceOf(OpcuaConfigError);
    expect([wires, opened]).toEqual([0, 0]);
  });

  test("the wire is loaded by the first session the implementation opens, once, and its opener opens every session", async () => {
    let wires = 0;
    const options: unknown[] = [];
    const record = fresh();
    const wire: OpcuaWire = {
      openLibrarySession: async (handed) => {
        options.push(handed);
        return fakeServer({}, {}, record);
      },
    };
    const seams = {
      loadWire: async () => {
        wires += 1;
        return wire;
      },
    };
    const shared = servedProvider({}, seams);
    const second = servedProvider({}, {}, shared.record);
    expect(wires).toBe(0);
    await shared.connect();
    await second.connect();
    await shared.query('{"read":["i=2258"]}');
    expect(wires).toBe(1);
    expect(options).toHaveLength(2);
    expect(options[0]).toMatchObject({ endpointUrl: "opc.tcp://127.0.0.1:54840/", pkiRoot: "/app/data/opcua-pki" });
  });

  /**
   * THE ROOT IS THE ONE THE OPEN WAS HANDED. Studio's host resolves it from the state directory the manifest declares
   * (the variable, or `opcua-pki` under Studio's data directory, a relative variable refused before the open) and hands
   * it over, so nothing the process's environment says at the open reaches the dial.
   */
  test("the session is opened with the state directory the open was handed, and LIBREDB_OPCUA_PKI_ROOT at the open changes nothing", async () => {
    const reached: (string | undefined)[] = [];
    const handed = "/srv/studio/opcua-pki-handed";
    const provider = servedProvider(
      { stateDirectory: handed },
      {
        openSession: async (options) => {
          reached.push(options.pkiRoot);
          throw new OpcuaQueryError("The server answered BadConnectionClosed: the connection closed.");
        },
      },
    );
    const original = process.env.LIBREDB_OPCUA_PKI_ROOT;
    process.env.LIBREDB_OPCUA_PKI_ROOT = "/elsewhere/opcua-pki";
    try {
      expect((await caught(provider.connect())).message).toMatch(/BadConnectionClosed|connection closed/);
    } finally {
      if (original === undefined) delete process.env.LIBREDB_OPCUA_PKI_ROOT;
      else process.env.LIBREDB_OPCUA_PKI_ROOT = original;
    }
    expect(reached).toEqual([handed]);
  });

  test("disconnect closes the session, and once", async () => {
    const { provider, record } = await open();
    await provider.disconnect();
    await provider.disconnect();
    expect(record.closed).toBe(1);
  });
});

describe("the read console", () => {
  test("empty text says what a request looks like rather than failing silently", async () => {
    const { provider } = await open();
    await expect(provider.query("   ")).rejects.toThrow(/nothing to run/);
    await expect(provider.query("")).rejects.toThrow(/"read"/);
  });

  test("a value read answers one row per node named, in that order", async () => {
    const { provider } = await open(
      {},
      {},
      {
        "ns=3;s=A": { nodeId: "ns=3;s=A", value: 1, statusCode: "Good" },
        "ns=3;s=B": { nodeId: "ns=3;s=B", value: 2, statusCode: "Good" },
      },
    );
    const result = await provider.query('{"read":["ns=3;s=B","ns=3;s=A"]}');
    expect(result.rows.map((row) => row.nodeId)).toEqual(["ns=3;s=B", "ns=3;s=A"]);
  });

  /** A node the server refuses is a row with its status, not a dropped row. */
  test("a node the server does not know is still a row", async () => {
    const { provider } = await open();
    const result = await provider.query('{"read":["ns=3;s=Missing"]}');
    expect(result.rowCount).toBe(1);
    expect(result.rows[0]?.statusCode).toBe("BadNodeIdUnknown");
  });

  /** Chunked by our own bound: two of four servers measured do not enforce their published one. */
  test("a long read is chunked by our own bound, not the server's", async () => {
    const ids = Array.from({ length: 600 }, (_, at) => `ns=3;s=N${at}`);
    const { provider, record } = await open({}, {}, {});
    await provider.query(JSON.stringify({ read: ids }));
    expect(record.readBatches.every((size) => size <= 250)).toBe(true);
    expect(record.readBatches.reduce((sum, size) => sum + size, 0)).toBe(600);
  });

  test("a history read of a node with no history answers an empty table that still has columns", async () => {
    const { provider } = await open();
    const result = await provider.query('{"history":"ns=3;s=H","limit":10}');
    expect(result.rowCount).toBe(0);
    expect(result.fields.length).toBeGreaterThan(0);
  });
});

describe("the Keys panel", () => {
  const tree = {
    "i=85": [child("OpcPlc", true), child("Server", true)],
    "ns=3;s=OpcPlc": [child("SlowUInt1"), child("Telemetry", true)],
    // `Telemetry` really holds something, so the measurement round answers children for it; `Server`
    // deliberately holds nothing, which is how a row that LOOKS like a folder becomes a leaf.
    "ns=3;s=Telemetry": [child("Basic", true)],
  };

  test("the first level is the Objects folder's children", async () => {
    const { provider } = await open({}, tree);
    /*
     * THE REQUEST THE PANEL REALLY SENDS: `level: true`, `cursor: "0"`, and no pattern at the root.
     * Studio's route defaults an absent cursor to `"0"` and refuses an empty one, so `""` is a request
     * nothing in the product can make.
     */
    const page = await provider.scanKeysPage({ cursor: "0", count: 100, level: true });
    // Folders are prefixes, and the flag is MEASURED: `OpcPlc` answered children, `Server` did not,
    // so one is expandable and the other is a leaf whatever its node class says.
    expect(page.prefixes).toEqual(["OpcPlc/"]);
    expect(page.keys).toEqual(["Server"]);
  });

  test("a deeper level is resolved by walking down the path", async () => {
    const { provider } = await open({}, tree);
    const page = await provider.scanKeysPage({ cursor: "0", count: 100, pattern: "OpcPlc/", level: true });
    expect(page.keys).toEqual(["OpcPlc/SlowUInt1"]);
    expect(page.prefixes).toEqual(["OpcPlc/Telemetry/"]);
    expect(page.types["OpcPlc/SlowUInt1"]).toBe("variable");
  });

  /**
   * THE LEVEL ENDS IN `"0"`, THROUGH THE RECORD AND NOT ONLY THROUGH `levelPage`. The panel reads `page.cursor === "0"`
   * and nothing else as the end of a walk, so this is the assertion that stands between a working Keys panel and one
   * whose List more button never goes away.
   */
  test("a level that fits in one page reports itself finished, in the panel's own word", async () => {
    const { provider } = await open({}, tree);
    const page = await provider.scanKeysPage({ cursor: "0", count: 100, level: true });
    expect(page.cursor).toBe("0");
  });

  test("a level longer than one page is paged by the cursor it answered, to its end", async () => {
    const { provider } = await open({}, tree);
    const first = await provider.scanKeysPage({ cursor: "0", count: 1, level: true });
    expect(first.prefixes).toEqual(["OpcPlc/"]);
    expect(first.cursor).toBe(levelCursorAfter("OpcPlc"));
    const second = await provider.scanKeysPage({ cursor: first.cursor, count: 1, level: true });
    expect(second.keys).toEqual(["Server"]);
    expect(second.cursor).toBe("0");
  });

  /** The filter box sends its text as the prefix, with no separator on the end. */
  test("a pattern with no trailing separator filters the level above it rather than breaking the route", async () => {
    const { provider } = await open({}, tree);
    const page = await provider.scanKeysPage({ cursor: "0", count: 100, pattern: "Opc", level: true });
    expect(page.prefixes).toEqual(["OpcPlc/"]);
    expect(page.keys).toEqual([]);
    // The level page's own rule over the raw pattern, which Studio's host refuses a page outside of.
    for (const entry of [...page.keys, ...(page.prefixes ?? [])]) {
      expect(entry.startsWith("Opc")).toBe(true);
      expect(entry.slice("Opc".length).replace(/\/$/, "")).not.toContain("/");
    }
  });

  test("a path that names nothing is a config error, not an empty level", async () => {
    const { provider } = await open({}, tree);
    const refused = await caught(provider.scanKeysPage({ cursor: "0", count: 10, pattern: "Nope/", level: true }));
    expect(refused).toBeInstanceOf(OpcuaConfigError);
    expect(kindOf(refused)).toBe("config");
  });

  /**
   * A WALK OF THE WHOLE KEY SPACE IS REFUSED, and that is the same decision as the bounded walk: an address space is a
   * graph with more paths than nodes and no cursor a server will resume, so one level at a time is the only listing
   * this package can stand behind. The panel always asks for a level, so nothing in the product meets this refusal.
   */
  test("a request without level is refused, because there is no whole-space walk", async () => {
    const record = fresh();
    const { provider } = await open({}, tree, {}, record);
    const refused = await caught(provider.scanKeysPage({ cursor: "0", count: 10 }));
    expect(refused.message).toMatch(/one level at a time/);
    expect(refused).toBeInstanceOf(OpcuaConfigError);
    expect(record.readBatches).toEqual([]);
  });
});

/**
 * THE SERVER'S OWN LIMITS HAVE TO REACH THE CHUNKER, and nothing asserted that they did: the read path could be handed
 * `{}` instead of the server's answer and every OPC UA test stayed green, found as a surviving mutation. A small
 * embedded server or a PLC that publishes a limit below Studio's own bound answers `BadTooManyOperations` otherwise.
 */
describe("a server that publishes a limit below Studio's own bound", () => {
  const WIDE = Array.from({ length: 9 }, (_, at) => `ns=3;s=N${at}`);

  test("a read is chunked to the server's maxNodesPerRead, not to Studio's bound", async () => {
    const batches: number[] = [];
    const provider = servedProvider(
      {},
      {
        openSession: async () => ({
          ...fakeServer({}, {}, fresh()),
          limits: async () => ({ maxNodesPerRead: 30 }),
          read: async (nodeIds: readonly OpcuaNodeId[]) => {
            batches.push(nodeIds.length);
            return nodeIds.map((nodeId) => ({ nodeId, value: 1, statusCode: "Good" }));
          },
        }),
      },
    );
    await provider.connect();
    const result = await provider.query(JSON.stringify({ read: WIDE }));
    expect(result.rows).toHaveLength(9);
    /*
     * Thirty OPERATIONS is three nodes, because one node costs ten of them: a Read takes (node, attribute) pairs and
     * this package asks for the value and the nine attributes beside it in one request (`OPCUA_READ_ATTRIBUTES`). So
     * nine nodes are 3,3,3 - and `{}` would be one request of nine, which is what the surviving mutation did.
     */
    expect(batches).toEqual([3, 3, 3]);
    await provider.disconnect();
  });

  /** A server that publishes small limits and records the batch sizes it was asked in. */
  function tightServer(
    limits: { readonly maxNodesPerRead?: number; readonly maxNodesPerBrowse?: number },
    record: { readBatches: number[]; browseBatches: number[] },
  ): OpcuaReadOnlyClient {
    const level = Array.from({ length: 7 }, (_, at) => child(`F${at}`, true));
    return {
      ...fakeServer({}, {}, fresh()),
      limits: async () => limits,
      browse: async (nodeIds: readonly OpcuaNodeId[]) => {
        record.browseBatches.push(nodeIds.length);
        return nodeIds.map((nodeId) => ({
          nodeId,
          // The Objects folder answers the level; every child answers one child of its own, so every row of the level
          // is a folder and every row is asked about.
          references: nodeId === "i=85" ? level : [child("leaf")],
          statusCode: "Good",
        }));
      },
      read: async (nodeIds: readonly OpcuaNodeId[]) => {
        record.readBatches.push(nodeIds.length);
        return nodeIds.map((nodeId) => ({ nodeId, value: 1, statusCode: "Good" }));
      },
    };
  }

  test("the folder measurement is chunked to the server's maxNodesPerBrowse", async () => {
    const record = { readBatches: [] as number[], browseBatches: [] as number[] };
    const provider = servedProvider({}, { openSession: async () => tightServer({ maxNodesPerBrowse: 3 }, record) });
    await provider.connect();
    const page = await provider.scanKeysPage({ cursor: "0", count: 100, level: true });
    expect(page.prefixes).toHaveLength(7);
    // One browse for the level, then the seven rows measured three at a time: 3,3,1.
    expect(record.browseBatches).toEqual([1, 3, 3, 1]);
    await provider.disconnect();
  });

  /** The control: with no limit published, Studio's own bounds decide, and they are wider. */
  test("a server that publishes nothing is chunked by Studio's own bound", async () => {
    const record = { readBatches: [] as number[], browseBatches: [] as number[] };
    const provider = servedProvider({}, { openSession: async () => tightServer({}, record) });
    await provider.connect();
    await provider.query(JSON.stringify({ read: WIDE }));
    expect(record.readBatches).toEqual([9]);
    await provider.scanKeysPage({ cursor: "0", count: 100, level: true });
    // 20 nodes per browse is Studio's own bound, so seven rows are one request.
    expect(record.browseBatches).toEqual([1, 7]);
    await provider.disconnect();
  });
});

/**
 * THE EDITOR'S READS TAKE THE CALL'S TIME. Studio hands every call one deadline and a signal that also aborts when the
 * caller goes; an editor's read is given the call's time in whole seconds, floored (`time.ts`), sends nothing with
 * under a second left, answers the call's timeout at its deadline and cancelled at its caller's stop, and a read so
 * stopped sends no further request on the held session, though a request already sent is the library's to finish.
 */
describe("the call's time on the editor's reads", () => {
  const NINE = Array.from({ length: 9 }, (_, at) => `ns=3;s=N${at}`);

  /** Every macrotask's worth of work the stopped read still had queued, run to its end: its microtasks drain first. */
  const afterPendingWork = () => new Promise<void>((resolve) => setImmediate(resolve));

  /**
   * A server whose first Read waits until the test releases it, signalling when it is reached, and that chunks nine
   * nodes into three Reads, so a read stopped at its first chunk has two more it must not send.
   */
  function heldServer() {
    const reads: number[] = [];
    let release: () => void = () => {};
    let reached: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const server: OpcuaReadOnlyClient = {
      ...fakeServer({}, {}, fresh()),
      limits: async () => ({ maxNodesPerRead: 30 }),
      read: async (nodeIds: readonly OpcuaNodeId[]) => {
        reads.push(nodeIds.length);
        const answer = nodeIds.map((nodeId) => ({ nodeId, value: 1, statusCode: "Good" }));
        if (reads.length > 1) return answer;
        return new Promise((resolve) => {
          release = () => resolve(answer);
          reached();
        });
      },
    };
    return { server, reads, waiting, release: () => release() };
  }

  test("an editor read with under a second left sends nothing, the console, the Source, the Keys panel and the overview alike", async () => {
    const record = fresh();
    const { provider } = await open({}, { "i=85": [child("OpcPlc")] }, {}, record);
    const short = provider.within({ deadlineMs: 900 });
    const refusals = [
      await caught(short.query(JSON.stringify({ read: ["ns=3;s=OpcPlc"] }))),
      await caught(short.readObjectSource(["OpcPlc"], "node")),
      await caught(short.scanKeysPage({ cursor: "0", count: 10, level: true })),
      await caught(short.getOverview()),
    ];
    for (const refused of refusals) {
      expect(refused.message).toBe(OPCUA_PROVIDER_SENTENCES.editorNoTime);
      expect(kindOf(refused)).toBe("refused-before-send");
    }
    expect(record.readBatches).toEqual([]);
  });

  test("an editor read its call's deadline stops answers the timeout of the call's whole seconds, and sends nothing more", async () => {
    let clock = Date.now();
    const held = heldServer();
    const provider = servedProvider({}, { openSession: async () => held.server, now: () => clock });
    await provider.connect();
    const caller = new AbortController();
    const read = caught(
      provider.within({ deadlineMs: 5_000, signal: caller.signal }).query(JSON.stringify({ read: NINE })),
    );
    await held.waiting;
    // Studio's signal aborts at the deadline: the clock reads past it when the signal goes.
    clock += 10_000;
    caller.abort();
    const refused = await read;
    expect(refused.message).toBe(OPCUA_PROVIDER_SENTENCES.editorTimeout(5_000));
    expect(kindOf(refused)).toBe("timeout");
    held.release();
    await afterPendingWork();
    expect(held.reads).toEqual([3]);
  });

  test("a caller's stop of an editor read answers cancelled, and the read sends nothing more", async () => {
    const held = heldServer();
    const provider = servedProvider({}, { openSession: async () => held.server });
    await provider.connect();
    const caller = new AbortController();
    const read = caught(provider.within({ signal: caller.signal }).query(JSON.stringify({ read: NINE })));
    await held.waiting;
    caller.abort();
    const refused = await read;
    expect(refused.message).toBe(OPCUA_PROVIDER_SENTENCES.cancelled);
    expect(kindOf(refused)).toBe("cancelled");
    held.release();
    await afterPendingWork();
    expect(held.reads).toEqual([3]);
  });

  /**
   * A STOPPED READ HANDS BACK WHAT IT HOLDS. A continuation point is a server slot shared with the plant's own clients,
   * so a read stopped while it holds one releases it instead of following it, a level's browse point and a history
   * read's alike.
   */
  test("a read stopped while it holds a continuation point hands the point back instead of following it", async () => {
    const point = new Uint8Array([7]);
    const sent: string[] = [];
    let release: () => void = () => {};
    let reached: () => void = () => {};
    /** A signal of the next held request reaching the server. */
    const reaching = () =>
      new Promise<void>((resolve) => {
        reached = resolve;
      });
    /** The first request of each read waits until the test releases it, and answers a point to follow. */
    const held = <T>(answer: T): Promise<T> =>
      new Promise((resolve) => {
        release = () => resolve(answer);
        reached();
      });
    const server: OpcuaReadOnlyClient = {
      ...fakeServer({}, {}, fresh()),
      browse: async (nodeIds) => {
        sent.push("browse");
        return held(
          nodeIds.map((nodeId) => ({ nodeId, references: [child("A")], statusCode: "Good", continuationPoint: point })),
        );
      },
      browseNext: async () => {
        sent.push("browseNext");
        return [];
      },
      releaseBrowseContinuationPoints: async (points) => {
        sent.push(`releaseBrowse ${points.length}`);
      },
      historyRead: async (options) => {
        sent.push("historyRead");
        return held({ nodeId: options.nodeId, values: [], statusCode: "Good", continuationPoint: point });
      },
      historyReadNext: async () => {
        sent.push("historyReadNext");
        return { nodeId: "", values: [], statusCode: "Good" };
      },
      releaseHistoryContinuationPoint: async () => {
        sent.push("releaseHistory");
      },
    };
    const provider = servedProvider({}, { openSession: async () => server });
    await provider.connect();
    for (const [read, expected] of [
      [
        (reads: EditorReads) => reads.scanKeysPage({ cursor: "0", count: 10, level: true }),
        ["browse", "releaseBrowse 1"],
      ],
      [(reads: EditorReads) => reads.query('{"history":"ns=3;s=H","limit":10}'), ["historyRead", "releaseHistory"]],
    ] as const) {
      sent.length = 0;
      const waiting = reaching();
      const caller = new AbortController();
      const stopped = caught(read(provider.within({ signal: caller.signal })));
      await waiting;
      caller.abort();
      expect(kindOf(await stopped)).toBe("cancelled");
      release();
      await afterPendingWork();
      expect(sent).toEqual([...expected]);
    }
  });
});

/**
 * THE LIFECYCLE. A session pool latches closed on purpose, so a closed connection opened again is a new open, with a
 * new pool and a new session, and the closed one stays closed.
 */
describe("the lifecycle", () => {
  test("a provider connects again after a disconnect, on a new session", async () => {
    const record = fresh();
    const { provider } = await open({}, {}, { "i=2258": { nodeId: "i=2258", value: 1, statusCode: "Good" } }, record);
    await provider.disconnect();
    expect(record.closed).toBe(1);

    await provider.connect();
    const result = await provider.query(JSON.stringify({ read: ["i=2258"] }));
    expect(result.rows).toHaveLength(1);
    await provider.disconnect();
    // Two sessions over the two connects, and both closed: nothing is left behind by the reconnect.
    expect([record.opened, record.closed]).toEqual([2, 2]);
  });
});

/**
 * A PATH OF EMPTY STRINGS NAMES NO NODE, and it used to be answered as the Objects folder: `pathSegments("")` is `[]`
 * and `resolvePath(client, [])` is `i=85`, both correct on their own. Studio's host refuses an empty path array in its
 * own words; this is the same refusal for the path that survives it.
 */
describe("a path that names no node", () => {
  test.each([[[""]], [["", ""]], [["/"]]])("%j is refused rather than read as the Objects folder", async (path) => {
    const { provider } = await open({}, { "i=85": [child("OpcPlc", true)] });
    await expect(provider.readObjectSource(path, "node")).rejects.toThrow(/names no node/);
    await expect(provider.readObjectSource(path, "node")).rejects.toBeInstanceOf(OpcuaConfigError);
  });

  test("a path that names one still reads it, which is the control", async () => {
    const { provider } = await open(
      {},
      { "i=85": [child("OpcPlc", true)] },
      {
        "ns=3;s=OpcPlc": {
          nodeId: "ns=3;s=OpcPlc",
          value: null,
          nodeClass: "Object",
          statusCode: "Good",
        },
      },
    );
    const document = await provider.readObjectSource(["OpcPlc"], "node");
    expect(document.parts).toHaveLength(1);
  });
});

describe("surfaces a server does not have", () => {
  test("health is honest about what it cannot read", async () => {
    const { provider } = await open();
    const health = await provider.getHealth();
    expect(health.cacheHitRatio).toBe("unknown");
    expect(health.slowQueries).toEqual([]);
  });
});

describe("every surface a server does not have", () => {
  test("a Good ServerStatus fills the overview's version and uptime, and the size stays unknown", async () => {
    const status = {
      startTime: "2026-10-12T15:28:49.204Z",
      currentTime: "2026-10-12T19:06:57.320Z",
      buildInfo: { productName: "IoT Edge OPC UA PLC", softwareVersion: "2.15.10" },
    };
    const { provider } = await open({}, {}, { "i=2256": { nodeId: "i=2256", value: status, statusCode: "Good" } });
    const overview = await provider.getOverview();
    expect(overview.version).toBe("IoT Edge OPC UA PLC 2.15.10");
    expect(overview.uptime).toBe("3.64h");
    expect(overview.databaseSize).toBe("unknown");
    // OPC UA publishes no connection ceiling, which the overview's own type writes as 0.
    expect(overview.maxConnections).toBe(0);
    await provider.disconnect();
  });

  test("an overview whose ServerStatus read fails still answers the connection ceiling as none published", async () => {
    const provider = servedProvider(
      {},
      {
        openSession: async () => ({
          ...fakeServer({}, {}, fresh()),
          read: async () => {
            throw new Error("the server answered no node");
          },
        }),
      },
    );
    await provider.connect();
    const overview = await provider.getOverview();
    expect(overview.version).toBe("unknown");
    expect(overview.maxConnections).toBe(0);
    await provider.disconnect();
  });

  /** A number a server does not publish is "unknown", and a session count is not a session list. */
  test("the health and overview reads name what is unknown", async () => {
    const { provider } = await open();
    const overview = await provider.getOverview();
    expect(overview.version).toBe("unknown");
    expect(overview.uptime).toBe("unknown");
    expect(overview.databaseSize).toBe("unknown");
    expect(overview.maxConnections).toBe(0);
    const health = await provider.getHealth();
    expect(health.databaseSize).toBe("unknown");
    expect(health.cacheHitRatio).toBe("unknown");
    expect(health.slowQueries).toEqual([]);
    expect(health.activeSessions).toEqual([]);
    await provider.disconnect();
  });
});

/**
 * The OPC UA record's agent path: the read-only execute on a session opened under the agent read-only profile, one
 * OPC UA session per read through the read services alone, only beneath the read roots the open was handed, every
 * value with its engineering units, every id outside the roots answered exactly as a missing one with nothing sent
 * for it, budgets refused rather than cut, failures worded by category, and every other reading of an agent-mode
 * session answering its reason.
 *
 * The record runs whole, served through the SDK's `serve` as Studio's host reaches it, over a scripted server handed
 * through the record's `openSession` seam that records every service it is asked with its full request. Studio's own
 * checks of a read-only execute (a session not opened for statements, a budget that is not one) are the host's, held
 * by the SDK's and Studio's tests.
 */
import { describe, expect, test } from "bun:test";
import {
  agentFailure,
  OPCUA_AGENT_FAILURE_SENTENCES,
  OPCUA_AGENT_MAX_REQUESTS,
  OPCUA_AGENT_VALUE_COLUMNS,
  opcuaAgentResult,
} from "../../src/agent-read";
import {
  OPCUA_LEAF_NOTE,
  OPCUA_READ_ROOTS_REQUIRED_SENTENCE,
  OPCUA_ROOTS_WARNING,
  outwardNote,
} from "../../src/agent-roots";
import { OPCUA_AGENT_READS } from "../../src/agent-statement";
import { OPCUA_AGENT_WITHHELD } from "../../src/agent-surface";
import { OPCUA_NO_RANGE, OPCUA_NO_UNITS, OPCUA_UNITS_OUTSIDE } from "../../src/agent-units";
import type { OpcuaDataValue, OpcuaHistoryPage, OpcuaReadOnlyClient, OpcuaReference } from "../../src/client";
import {
  OpcuaByteBudgetRefusal,
  OpcuaCancelled,
  OpcuaConfigError,
  OpcuaConnectionError,
  OpcuaProfileError,
  OpcuaQueryError,
  OpcuaRefusedBeforeSend,
  OpcuaRowBudgetRefusal,
  OpcuaTimeBudgetRefusal,
} from "../../src/errors";
import { egressLookup } from "../../src/egress";
import { OPCUA_PROVIDER_SENTENCES } from "../../src/provider";
import { type OpcuaAgentBudget, ROW_BUDGET_PREFIX, TIME_BUDGET_PREFIX } from "../../src/read-only-budget";
import { throwingEgress } from "../helpers/egress";
import { AGENT_OPERATIONS, AGENT_STATEMENTS, kindOf, type Opening, servedProvider } from "../helpers/served";

const BUDGET: OpcuaAgentBudget = { maxResultRows: 5, maxResultBytes: 1_000_000, statementTimeoutMs: 2_000 };

/** What a read rejects with, settled before anything is asserted on it. */
async function caught(read: Promise<unknown>): Promise<Error> {
  const outcome = await read.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(outcome instanceof Error)) throw new Error("the read was answered");
  return outcome;
}

const PLC = "http://microsoft.com/Opc/OpcPlc/";
const DA = "urn:plant:DataAccess";
/** The server's NamespaceArray: OPC PLC's process namespace at 3, a data access namespace at 6, diagnostics at 7. */
const TABLE = [
  "http://opcfoundation.org/UA/",
  "urn:local",
  "urn:a",
  PLC,
  "urn:b",
  "urn:c",
  DA,
  "http://opcfoundation.org/UA/Diagnostics",
];
const ROOTS = [`nsu=${PLC};s=Telemetry`, `nsu=${DA};s=DataAccess`, "i=2256"];

/** One node of the scripted server: its facts, its value, and its forward references. */
interface Node {
  readonly nodeClass?: string;
  readonly dataType?: string;
  readonly ns?: number;
  readonly name?: string;
  readonly value?: unknown;
  readonly valueStatus?: string;
  readonly browseStatus?: string;
  readonly children?: readonly { readonly target: string; readonly ref?: string; readonly name?: string }[];
}

const EU = {
  namespaceUri: "http://www.opcfoundation.org/UA/units/un/cefact",
  unitId: 12890,
  displayName: { text: "mV" },
};

/** The fixture's shape, as measured on OPC PLC 2.15.10, with the nodes beneath and outside its read roots. */
function plant(): Record<string, Node> {
  const nodes: Record<string, Node> = {
    "ns=3;s=Telemetry": {
      name: "Telemetry",
      ns: 3,
      children: [
        { target: "ns=3;s=SlowUInt1" },
        { target: "ns=3;s=HistorianInt32" },
        { target: "ns=3;s=Locked" },
        { target: "ns=0;i=2253", ref: "ns=0;i=35" },
        { target: "ns=7;i=1" },
      ],
    },
    "ns=3;s=SlowUInt1": { nodeClass: "Variable", dataType: "ns=0;i=7", name: "SlowUInt1", ns: 3, value: 7 },
    "ns=3;s=HistorianInt32": { nodeClass: "Variable", dataType: "ns=0;i=6", name: "HistorianInt32", ns: 3, value: 1 },
    "ns=3;s=Locked": { name: "Locked", ns: 3, browseStatus: "BadUserAccessDenied" },
    "ns=6;s=DataAccess": {
      name: "DataAccess",
      ns: 6,
      children: [{ target: "ns=6;s=Analog" }, { target: "ns=6;s=Plain" }, { target: "ns=6;s=Folder" }],
    },
    "ns=6;s=Analog": {
      nodeClass: "Variable",
      dataType: "ns=0;i=6",
      name: "Analog",
      ns: 6,
      value: 42,
      children: [
        { target: "ns=6;s=Analog_EURange", ref: "ns=0;i=46", name: "EURange" },
        { target: "ns=6;s=Analog_EngineeringUnits", ref: "ns=0;i=46", name: "EngineeringUnits" },
      ],
    },
    "ns=6;s=Analog_EURange": {
      nodeClass: "Variable",
      dataType: "ns=0;i=884",
      name: "EURange",
      ns: 0,
      value: { low: 0, high: 100 },
    },
    "ns=6;s=Analog_EngineeringUnits": {
      nodeClass: "Variable",
      dataType: "ns=0;i=887",
      name: "EngineeringUnits",
      ns: 0,
      value: EU,
    },
    "ns=6;s=Plain": {
      nodeClass: "Variable",
      dataType: "ns=0;i=6",
      name: "Plain",
      ns: 6,
      value: 3,
      children: [{ target: "ns=0;i=99", ref: "ns=0;i=46", name: "EngineeringUnits" }],
    },
    "ns=6;s=Folder": { name: "Folder", ns: 6, value: null, valueStatus: "BadAttributeIdInvalid" },
    // On the server and not beneath any root: an outside id, whose missing twin is ns=3;s=Missing.
    "ns=3;s=Recipe": {
      nodeClass: "Variable",
      dataType: "ns=0;i=12",
      name: "Recipe",
      ns: 3,
      value: "not-a-real-recipe",
    },
    "i=12637": { name: "ServerConfiguration", ns: 0 },
    "i=2256": { nodeClass: "Variable", dataType: "ns=0;i=862", name: "ServerStatus", ns: 0, value: { state: 0 } },
    "i=2255": { nodeClass: "Variable", dataType: "ns=0;i=12", name: "NamespaceArray", ns: 0, value: TABLE },
  };
  for (const [id, name] of [
    [2257, "StartTime"],
    [2258, "CurrentTime"],
    [2259, "State"],
    [2260, "BuildInfo"],
    [2261, "ProductName"],
    [2262, "ProductUri"],
    [2263, "ManufacturerName"],
    [2264, "SoftwareVersion"],
    [2265, "BuildNumber"],
    [2266, "BuildDate"],
    [2992, "SecondsTillShutdown"],
    [2993, "ShutdownReason"],
  ] as const)
    nodes[`i=${id}`] = { nodeClass: "Variable", dataType: "ns=0;i=13", name, ns: 0, value: name };
  return nodes;
}

interface Record_ {
  calls: string[];
  opened: number;
  closed: number;
}

const reference = (nodes: Record<string, Node>, child: NonNullable<Node["children"]>[number]): OpcuaReference => {
  const node = nodes[child.target];
  const name = child.name ?? node?.name ?? child.target;
  return {
    nodeId: child.target,
    browseName: name,
    displayName: name,
    nodeClass: node?.nodeClass ?? "Object",
    referenceTypeId: child.ref ?? "ns=0;i=47",
    mayHaveChildren: true,
  };
};

/** A session over a stated address space, recording every service called with its full request. */
function session(
  nodes: Record<string, Node>,
  record: Record_,
  over: Partial<OpcuaReadOnlyClient> & {
    write?: () => never;
    call?: () => never;
    history?: (options: Parameters<OpcuaReadOnlyClient["historyRead"]>[0]) => Promise<OpcuaHistoryPage>;
  } = {},
): OpcuaReadOnlyClient {
  const base: OpcuaReadOnlyClient & Record<string, unknown> = {
    endpoints: async () => {
      record.calls.push("endpoints");
      return [];
    },
    limits: async () => {
      record.calls.push("limits");
      return {};
    },
    browse: async (ids) => {
      record.calls.push(`browse ${ids.join(",")}`);
      return ids.map((nodeId) => {
        const node = nodes[nodeId];
        if (node === undefined) return { nodeId, references: [], statusCode: "BadNodeIdUnknown" };
        if (node.browseStatus !== undefined) return { nodeId, references: [], statusCode: node.browseStatus };
        return {
          nodeId,
          references: (node.children ?? []).map((child) => reference(nodes, child)),
          statusCode: "Good",
        };
      });
    },
    browseNext: async (points) => {
      record.calls.push(`browseNext ${points.length}`);
      return [];
    },
    releaseBrowseContinuationPoints: async (points) => {
      record.calls.push(`releaseBrowse ${points.length}`);
    },
    read: async (ids, list) => {
      record.calls.push(`read${list === "facts" ? ":facts" : ""} ${ids.join(",")}`);
      return ids.map((nodeId): OpcuaDataValue => {
        const node = nodes[nodeId];
        if (node === undefined)
          return { nodeId, value: null, statusCode: "BadNodeIdUnknown", dataTypeStatusCode: "BadNodeIdUnknown" };
        const nodeClass = node.nodeClass ?? "Object";
        if (list === "facts")
          return {
            nodeId,
            value: null,
            nodeClass,
            ...(node.dataType === undefined ? {} : { dataTypeId: node.dataType }),
            dataTypeStatusCode: "Good",
            browseName: { namespaceIndex: node.ns ?? 3, name: node.name ?? nodeId },
            displayName: node.name ?? nodeId,
            statusCode: "Good",
          };
        return {
          nodeId,
          value: node.value ?? null,
          nodeClass,
          ...(node.dataType === undefined ? {} : { dataTypeId: node.dataType }),
          statusCode: node.valueStatus ?? "Good",
        };
      });
    },
    historyRead: async (options) => {
      record.calls.push(`historyRead ${JSON.stringify(options)}`);
      return over.history?.(options) ?? { nodeId: options.nodeId, values: [], statusCode: "Good" };
    },
    historyReadNext: async (options) => {
      record.calls.push(`historyReadNext ${options.nodeId}`);
      return { nodeId: options.nodeId, values: [], statusCode: "Good" };
    },
    releaseHistoryContinuationPoint: async (options) => {
      record.calls.push(`releaseHistory ${options.nodeId}`);
    },
    close: async () => {
      record.closed += 1;
    },
    // The library's own session carries these beside the reads; the agent path must never reach them.
    write: () => {
      throw new Error("write reached");
    },
    call: () => {
      throw new Error("call reached");
    },
    ...over,
  };
  return base;
}

const fresh = (): Record_ => ({ calls: [], opened: 0, closed: 0 });

/** An open of the agent's statement session handed `roots` (null for none), or of `policy` where a test names another. */
function opening(roots: readonly string[] | null = ROOTS, policy = AGENT_STATEMENTS): Opening {
  return { ...(roots === null ? {} : { agentReadRoots: roots }), policy };
}

async function agentHandle(nodes = plant(), over: Parameters<typeof session>[2] = {}, open: Opening = opening()) {
  const record = fresh();
  const provider = servedProvider(open, {
    openSession: async () => {
      record.opened += 1;
      return session(nodes, record, over);
    },
  });
  await provider.connect();
  record.calls.length = 0;
  return { provider, record, nodes };
}

/** The requests every read starts with: the limits, the namespace table, then the read roots walk. */
async function walkOf(): Promise<string[]> {
  const { provider, record } = await agentHandle();
  await provider.queryReadOnly('{"browse": "i=85"}', BUDGET);
  return [...record.calls];
}

/** The answer and the requests of one read, the id put back to one spelling so two ids' answers compare byte for byte. */
async function answerAndRequests(statement: string, id: string) {
  const { provider, record } = await agentHandle();
  const answer = await provider.queryReadOnly(statement, BUDGET).then(
    (result) => JSON.stringify({ ...result, executionTime: 0 }),
    (error: Error) => `${error.name}: ${error.message}`,
  );
  return { answer: answer.replaceAll(id, "<id>"), requests: record.calls.map((call) => call.replaceAll(id, "<id>")) };
}

describe("an agent-mode handle opens only on a connection that declares read roots", () => {
  test("a statement profile without roots is refused at open, before any session", async () => {
    let opened = 0;
    const provider = servedProvider(opening(null), {
      openSession: async () => {
        opened += 1;
        return session(plant(), fresh());
      },
    });
    const refused = await caught(provider.connect());
    expect(refused).toBeInstanceOf(OpcuaProfileError);
    expect(refused.message).toBe(OPCUA_READ_ROOTS_REQUIRED_SENTENCE);
    expect(kindOf(refused)).toBe("execution-profile");
    expect(opened).toBe(0);
  });

  test("the operations profile, which sends no statement, opens without roots", async () => {
    const { record } = await agentHandle(plant(), {}, opening(null, AGENT_OPERATIONS));
    expect(record.opened).toBe(1);
  });
});

describe("queryReadOnly answers only on a handle opened under the agent read-only profile", () => {
  test("an estimate is refused before anything is sent", async () => {
    const { provider, record } = await agentHandle();
    await expect(provider.queryReadOnly('{"read": ["i=2256"]}', BUDGET, "estimate-plan")).rejects.toThrow(
      "OPC UA composes no estimating plan for the agent",
    );
    expect(record.opened).toBe(1);
    expect(record.calls).toEqual([]);
  });

  test("a request outside the table is refused with the list of reads, and no session is opened", async () => {
    const { provider, record } = await agentHandle();
    const refused = await caught(provider.queryReadOnly('{"write": "ns=3;s=SlowUInt1", "value": 1}', BUDGET));
    expect(refused).toBeInstanceOf(OpcuaRefusedBeforeSend);
    expect(refused.message).toContain(OPCUA_AGENT_READS);
    expect(record.opened).toBe(1);
    expect(record.calls).toEqual([]);
  });

  test("a value read of more nodes than the row budget is refused before a session is opened", async () => {
    const { provider, record } = await agentHandle();
    const ids = Array.from({ length: BUDGET.maxResultRows + 1 }, (_, at) => `ns=3;s=N${at}`);
    const refused = await caught(provider.queryReadOnly(JSON.stringify({ read: ids }), BUDGET));
    expect(refused).toBeInstanceOf(OpcuaRefusedBeforeSend);
    expect(refused.message).toContain(`${ROW_BUDGET_PREFIX}: 6 rows > 5 allowed`);
    expect(kindOf(refused)).toBe("refused-before-send");
    expect(record.opened).toBe(1);
    const exact = await provider.queryReadOnly(JSON.stringify({ read: ids.slice(0, 5) }), BUDGET);
    expect(exact.rowCount).toBe(5);
  });

  test("a call with under a second left is refused before anything is sent", async () => {
    const { provider, record } = await agentHandle();
    // The helper sets the deadline half a second past the budget it is handed, so 400 ms is 900 ms of the call's time.
    const refused = await caught(
      provider.queryReadOnly('{"read": ["i=2256"]}', { ...BUDGET, statementTimeoutMs: 400 }),
    );
    expect(refused).toBeInstanceOf(OpcuaRefusedBeforeSend);
    expect(refused.message).toBe(OPCUA_PROVIDER_SENTENCES.noTime);
    expect([record.opened, record.calls]).toEqual([1, []]);
  });
});

describe("the read roots walk", () => {
  test("every read reads the namespace table and proves the set before anything the request names is sent", async () => {
    const walk = await walkOf();
    expect(walk.slice(0, 2)).toEqual(["limits", "read i=2255"]);
    expect(walk[2]).toStartWith("read:facts ns=3;s=Telemetry,ns=6;s=DataAccess,i=2256,i=2257");
    expect(walk.filter((call) => call.startsWith("browse")).join(" | ")).toBe(
      "browse ns=3;s=Telemetry,ns=6;s=DataAccess | browse ns=3;s=SlowUInt1,ns=3;s=HistorianInt32,ns=3;s=Locked,ns=6;s=Analog,ns=6;s=Plain,ns=6;s=Folder | browse ns=6;s=Analog_EURange,ns=6;s=Analog_EngineeringUnits",
    );
    // Nothing of the walk is held: the next read walks again.
    const { provider, record } = await agentHandle();
    await provider.queryReadOnly('{"browse": "i=85"}', BUDGET);
    await provider.queryReadOnly('{"browse": "i=85"}', BUDGET);
    expect(record.calls).toEqual([...walk, ...walk]);
  });

  test("a root the server's table does not hold refuses the read whole, naming only the root", async () => {
    const { provider, record } = await agentHandle(plant(), {}, opening(["nsu=urn:gone;s=X"]));
    await expect(provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET)).rejects.toThrow(
      "Read root nsu=urn:gone;s=X is not on this server: its namespace URI is not in the server's namespace table. Nothing was answered.",
    );
    expect(record.calls).toEqual(["limits", "read i=2255"]);
    expect(record.closed).toBe(2);
  });

  test("a namespace table the server will not answer refuses the read", async () => {
    const nodes = plant();
    nodes["i=2255"] = { ...nodes["i=2255"], value: "not a list" };
    const { provider } = await agentHandle(nodes);
    await expect(provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET)).rejects.toThrow(
      OPCUA_AGENT_FAILURE_SENTENCES.namespaceTable("Good"),
    );
  });

  /**
   * The read roots are proved on the read's own session before anything the request names is sent, so a node outside
   * them is never named in a request: a value read answers its row as an id the server does not hold, and a history
   * read or a browse of it is refused with the server's own sentence for that status, every request the read sent being
   * the walk's.
   */
  test("a read outside the read roots is refused before any request", async () => {
    const walk = await walkOf();
    const outside = "ns=3;s=Recipe";
    for (const statement of [`{"read": ["${outside}"]}`, `{"history": "${outside}"}`, `{"browse": "${outside}"}`]) {
      const { provider, record } = await agentHandle();
      const answer = await provider.queryReadOnly(statement, BUDGET).then(
        (result) => JSON.stringify(result.rows),
        (error: Error) => error.message,
      );
      expect([statement, record.calls]).toEqual([statement, walk]);
      expect(record.calls.join(" ")).not.toContain("Recipe");
      expect(answer).not.toContain("not-a-real-recipe");
      expect(answer).toMatch(/BadNodeIdUnknown/);
    }
  });

  test("a connection whose roots the package cannot interpret, or a statement session with none, sends nothing at all", async () => {
    for (const open of [opening(["ns=3;s=Telemetry"]), opening(["x"]), opening(null)]) {
      const record = fresh();
      const provider = servedProvider(open, {
        openSession: async () => {
          record.opened += 1;
          return session(plant(), record);
        },
      });
      const refused = await caught(provider.connect());
      expect(refused).toBeInstanceOf(open.agentReadRoots === undefined ? OpcuaProfileError : OpcuaConfigError);
      expect([record.opened, record.calls]).toEqual([0, []]);
    }
  });
});

describe("a value read", () => {
  test("answers a member with its units, the in-set ids in one Read and their units in one more", async () => {
    const walk = await walkOf();
    const { provider, record } = await agentHandle();
    const result = await provider.queryReadOnly(
      '{"read": ["ns=6;s=Analog", "nsu=http://microsoft.com/Opc/OpcPlc/;s=SlowUInt1"]}',
      BUDGET,
    );
    expect(result.fields).toEqual([...OPCUA_AGENT_VALUE_COLUMNS]);
    expect(result.rows).toEqual([
      expect.objectContaining({
        nodeId: "ns=6;s=Analog",
        value: "42",
        statusCode: "Good",
        units: "mV",
        euRange: "0 to 100",
      }),
      expect.objectContaining({
        nodeId: "ns=3;s=SlowUInt1",
        value: "7",
        units: OPCUA_NO_UNITS,
        euRange: OPCUA_NO_RANGE,
      }),
    ]);
    expect(record.calls.slice(walk.length - 0)).toEqual([
      "read ns=6;s=Analog,ns=3;s=SlowUInt1",
      "read ns=6;s=Analog_EURange,ns=6;s=Analog_EngineeringUnits",
    ]);
    expect(record.closed).toBe(2);
  });

  test("a member whose units property lies outside the roots answers that its units were not read", async () => {
    const { provider } = await agentHandle();
    const result = await provider.queryReadOnly('{"read": ["ns=6;s=Plain"]}', BUDGET);
    expect(result.rows[0]).toMatchObject({ units: OPCUA_UNITS_OUTSIDE, euRange: OPCUA_NO_RANGE });
  });

  test("a units property the walk pruned by its own facts is never read, and its units answer as not read", async () => {
    const nodes = plant();
    nodes["ns=6;s=Guarded"] = {
      nodeClass: "Variable",
      dataType: "ns=0;i=6",
      name: "Guarded",
      ns: 6,
      value: 9,
      children: [{ target: "ns=6;s=Guarded_EU", ref: "ns=0;i=46", name: "EngineeringUnits" }],
    };
    // The property's own facts carry a session diagnostics data type, which the walk prunes.
    nodes["ns=6;s=Guarded_EU"] = {
      nodeClass: "Variable",
      dataType: "ns=0;i=865",
      name: "EngineeringUnits",
      ns: 0,
      value: EU,
    };
    nodes["ns=6;s=DataAccess"] = {
      ...nodes["ns=6;s=DataAccess"],
      children: [...(nodes["ns=6;s=DataAccess"]?.children ?? []), { target: "ns=6;s=Guarded" }],
    };
    const { provider, record } = await agentHandle(nodes);
    const result = await provider.queryReadOnly('{"read": ["ns=6;s=Guarded"]}', BUDGET);
    expect(result.rows[0]).toMatchObject({ value: "9", units: OPCUA_UNITS_OUTSIDE, euRange: OPCUA_NO_RANGE });
    expect(record.calls.filter((call) => call.startsWith("read ")).join(" ")).not.toContain("Guarded_EU");
    expect(record.calls.at(-1)).toBe("read ns=6;s=Guarded");
  });

  test("a member with no value is not looked up for units, and answers none", async () => {
    const walk = await walkOf();
    const { provider, record } = await agentHandle();
    const result = await provider.queryReadOnly('{"read": ["ns=6;s=Folder"]}', BUDGET);
    expect(result.rows[0]).toMatchObject({ statusCode: "BadAttributeIdInvalid", units: null });
    expect(record.calls.slice(walk.length)).toEqual(["read ns=6;s=Folder"]);
  });

  test("an id outside the roots and a missing one answer the same row, with nothing sent for either", async () => {
    const walk = await walkOf();
    for (const outside of ["ns=3;s=Recipe", "i=12637", "ns=7;i=1", "i=2253", "i=85", "ns=99;s=Far"]) {
      const a = await answerAndRequests(`{"read": ["${outside}"]}`, outside);
      const b = await answerAndRequests('{"read": ["ns=3;s=Missing"]}', "ns=3;s=Missing");
      expect([outside, a.answer]).toEqual([outside, b.answer]);
      expect([outside, a.requests]).toEqual([outside, b.requests]);
      expect(a.requests).toEqual(walk);
    }
    const { answer } = await answerAndRequests('{"read": ["ns=3;s=Recipe"]}', "ns=3;s=Recipe");
    expect(answer).toContain('"statusCode":"BadNodeIdUnknown"');
    expect(answer).not.toContain("not-a-real-recipe");
    expect(answer).not.toContain("warnings");
  });

  /** A server whose value Read answers one node differently from what its facts said during the walk. */
  const answering = (nodeId: string, row: Partial<OpcuaDataValue>) => {
    const base = session(plant(), fresh());
    return {
      read: async (ids: readonly string[], list?: "values" | "facts") => {
        const rows = await base.read(ids, list);
        return list === "facts" ? rows : rows.map((value) => (value.nodeId === nodeId ? { nodeId, ...row } : value));
      },
    } as Partial<OpcuaReadOnlyClient>;
  };

  test("an in-set id the server then answers as missing is answered as an outside id is", async () => {
    const missing = await answerAndRequests('{"read": ["ns=3;s=Missing"]}', "ns=3;s=Missing");
    const { provider } = await agentHandle(
      plant(),
      answering("ns=3;s=SlowUInt1", { value: null, statusCode: "BadNodeIdUnknown" }),
    );
    const result = await provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET);
    expect(JSON.stringify({ ...result, executionTime: 0 }).replaceAll("ns=3;s=SlowUInt1", "<id>")).toBe(missing.answer);
  });

  test("the answer-time check answers a value on an Object, a changed class and a withheld data type as outside", async () => {
    const outside = { statusCode: "BadNodeIdUnknown", value: "", shape: "null", units: null };
    const object = await agentHandle(
      plant(),
      answering("ns=6;s=Folder", { value: 5, nodeClass: "Object", statusCode: "Good" }),
    );
    expect((await object.provider.queryReadOnly('{"read": ["ns=6;s=Folder"]}', BUDGET)).rows[0]).toMatchObject(outside);
    const changed = await agentHandle(
      plant(),
      answering("ns=3;s=SlowUInt1", { value: 7, nodeClass: "Object", statusCode: "Good" }),
    );
    expect((await changed.provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET)).rows[0]).toMatchObject(
      outside,
    );
    const typed = await agentHandle(
      plant(),
      answering("ns=3;s=SlowUInt1", { value: 7, nodeClass: "Variable", dataTypeId: "ns=0;i=865", statusCode: "Good" }),
    );
    expect((await typed.provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET)).rows[0]).toMatchObject(
      outside,
    );
    // The walk admitted the Variable on a DataType answered Good; a Read that answers none no longer matches it.
    const untyped = await agentHandle(
      plant(),
      answering("ns=3;s=SlowUInt1", { value: 7, nodeClass: "Variable", statusCode: "Good" }),
    );
    expect((await untyped.provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET)).rows[0]).toMatchObject(
      outside,
    );
  });
});

describe("a history read", () => {
  const page = (count: number, statusCode = "Good"): OpcuaHistoryPage => ({
    nodeId: "ns=3;s=HistorianInt32",
    values: Array.from({ length: count }, (_, at) => ({
      value: at,
      sourceTimestamp: new Date(Date.UTC(2026, 9, 31, 0, 0, at)).toISOString(),
      statusCode: "Good",
    })),
    statusCode,
  });

  test("sends the console's raw history request with the window fixed and the page size set", async () => {
    const walk = await walkOf();
    const { provider, record } = await agentHandle(plant(), {
      history: async () => ({ ...page(3), continuationPoint: new Uint8Array([1]) }),
    });
    const result = await provider.queryReadOnly(
      '{"history": "ns=3;s=HistorianInt32", "start": "2026-10-31T00:00:00Z", "end": "2026-10-31T01:00:00Z", "limit": 3}',
      BUDGET,
    );
    expect(record.calls.slice(walk.length)).toEqual([
      `historyRead ${JSON.stringify({ nodeId: "ns=3;s=HistorianInt32", startTime: "2026-10-31T00:00:00.000Z", endTime: "2026-10-31T01:00:00.000Z", valuesPerPage: 3 })}`,
      "releaseHistory ns=3;s=HistorianInt32",
    ]);
    expect(result.rowCount).toBe(3);
    expect(result.rows[0]).toMatchObject({ nodeId: "ns=3;s=HistorianInt32", value: "0", units: OPCUA_NO_UNITS });
    expect(result.warnings?.[0]?.message).toContain("reached its cap of 3 values");
  });

  /** A node holding `count` values, answering each request from its start time, a page at a time, as asyncua does. */
  const holding =
    (count: number) =>
    async (options: Parameters<OpcuaReadOnlyClient["historyRead"]>[0]): Promise<OpcuaHistoryPage> => {
      const all = page(count).values.filter(
        (entry) => options.startTime === undefined || new Date(entry.sourceTimestamp as string) >= options.startTime,
      );
      return { nodeId: "ns=3;s=HistorianInt32", values: all.slice(0, options.valuesPerPage), statusCode: "Good" };
    };

  test("a window holding exactly the row budget is answered, and one value more is refused", async () => {
    const exact = await agentHandle(plant(), { history: holding(5) });
    expect((await exact.provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32"}', BUDGET)).rowCount).toBe(5);
    const over = await agentHandle(plant(), { history: holding(6) });
    const refused = await caught(over.provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32"}', BUDGET));
    expect(refused.message).toContain(OPCUA_AGENT_FAILURE_SENTENCES.historyOverRows(6, 5));
    expect(kindOf(refused)).toBe("row-budget-refusal");
    expect(over.record.calls.find((call) => call.startsWith("historyRead"))).toContain('"valuesPerPage":6');
    const limited = await agentHandle(plant(), { history: holding(60) });
    const limitedRefusal = await caught(
      limited.provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32", "limit": 50}', BUDGET),
    );
    expect(limitedRefusal.message).toContain(ROW_BUDGET_PREFIX);
    expect(kindOf(limitedRefusal)).toBe("row-budget-refusal");
  });

  test("a stated limit equal to the row budget is the request's own: answered at it, and one more is refused", async () => {
    const exact = await agentHandle(plant(), { history: holding(60) });
    const answered = await exact.provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32", "limit": 5}', BUDGET);
    expect(answered.rowCount).toBe(5);
    expect(answered.warnings?.[0]?.message).toContain("reached its cap of 5 values");
    const over = await agentHandle(plant(), { history: holding(60) });
    const refused = await caught(
      over.provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32", "limit": 6}', BUDGET),
    );
    expect(refused.message).toContain(OPCUA_AGENT_FAILURE_SENTENCES.historyOverRows(6, 5));
    expect(kindOf(refused)).toBe("row-budget-refusal");
  });

  test("with no limit written, a window past the console's own cap is refused, never cut at that cap", async () => {
    const budget = { ...BUDGET, maxResultRows: 10_000, maxResultBytes: 100_000_000 };
    const over = await agentHandle(plant(), { history: holding(10_001) });
    await expect(over.provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32"}', budget)).rejects.toThrow(
      "The history read was not finished, so it is refused rather than answered in part: The read reached its cap of 10,000 values",
    );
  });

  test("a node that keeps no history answers no rows with the server's reason in Studio's words", async () => {
    const { provider } = await agentHandle(plant(), {
      history: async () => ({ ...page(0, "BadHistoryOperationUnsupported") }),
    });
    const result = await provider.queryReadOnly('{"history": "ns=3;s=SlowUInt1"}', BUDGET);
    expect(result.rowCount).toBe(0);
    expect(result.warnings?.[0]?.message).toStartWith(
      "The server answered BadHistoryOperationUnsupported: that node keeps no history",
    );
  });

  test("history the server cut short is refused rather than answered in part", async () => {
    const partial = await agentHandle(plant(), {
      history: async () => ({ ...page(2), continuationPoint: new Uint8Array([1]) }),
      historyReadNext: async (options) => ({ nodeId: options.nodeId, values: [], statusCode: "BadTimeout" }),
    });
    const refused = await caught(partial.provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32"}', BUDGET));
    expect(refused.message).toContain(
      "The history read was not finished, so it is refused rather than answered in part",
    );
    expect(kindOf(refused)).toBe("query");
  });

  test("an id outside the roots and a missing one are refused alike, with nothing sent for either", async () => {
    const walk = await walkOf();
    const missing = await answerAndRequests('{"history": "ns=3;s=Missing"}', "ns=3;s=Missing");
    expect(missing.answer).toBe(`OpcuaAgentError: ${OPCUA_AGENT_FAILURE_SENTENCES.status("BadNodeIdUnknown")}`);
    expect(missing.requests).toEqual(walk);
    for (const outside of ["ns=3;s=Recipe", "i=3708", "ns=7;i=1"]) {
      const a = await answerAndRequests(`{"history": "${outside}"}`, outside);
      expect([outside, a.answer, a.requests]).toEqual([outside, missing.answer, missing.requests]);
    }
  });

  test("a member the walk classed as anything but a Variable is refused as missing, with nothing sent for it", async () => {
    const walk = await walkOf();
    const missing = await answerAndRequests('{"history": "ns=3;s=Missing"}', "ns=3;s=Missing");
    const nodes = plant();
    // The facts class it as an Object, so no data type was checked, and the server still keeps history for it.
    nodes["ns=3;s=Who"] = { name: "Who", ns: 3, value: "not-a-real-history-value" };
    nodes["ns=3;s=Telemetry"] = {
      ...nodes["ns=3;s=Telemetry"],
      children: [...(nodes["ns=3;s=Telemetry"]?.children ?? []), { target: "ns=3;s=Who" }],
    };
    for (const member of ["ns=3;s=Who", "ns=3;s=Telemetry", "ns=6;s=Folder"]) {
      const { provider, record } = await agentHandle(nodes, {
        history: async (options) => ({ ...page(3), nodeId: options.nodeId }),
      });
      const answer = await provider.queryReadOnly(`{"history": "${member}"}`, BUDGET).then(
        (result) => JSON.stringify(result),
        (error: Error) => `${error.name}: ${error.message}`,
      );
      expect([member, answer]).toEqual([member, missing.answer]);
      expect(record.calls.some((call) => call.startsWith("historyRead"))).toBe(false);
      expect(record.calls.length).toBe(walk.length);
    }
  });
});

describe("a browse", () => {
  test("of a member answers the references the walk kept, with no Browse sent, and counts those outside", async () => {
    const walk = await walkOf();
    const { provider, record } = await agentHandle();
    const result = await provider.queryReadOnly('{"browse": "ns=3;s=Telemetry"}', BUDGET);
    expect(result.rows).toEqual([
      {
        nodeId: "ns=3;s=SlowUInt1",
        browseName: "SlowUInt1",
        displayName: "SlowUInt1",
        nodeClass: "Variable",
        referenceTypeId: "i=47",
      },
      {
        nodeId: "ns=3;s=HistorianInt32",
        browseName: "HistorianInt32",
        displayName: "HistorianInt32",
        nodeClass: "Variable",
        referenceTypeId: "i=47",
      },
      {
        nodeId: "ns=3;s=Locked",
        browseName: "Locked",
        displayName: "Locked",
        nodeClass: "Object",
        referenceTypeId: "i=47",
      },
    ]);
    expect(result.warnings?.map((w) => w.message)).toEqual([outwardNote(2)]);
    expect(record.calls).toEqual(walk);
  });

  test("of the Objects folder answers the read roots in every spelling of its id, sending nothing more", async () => {
    const walk = await walkOf();
    const answers = new Set<string>();
    for (const spelling of ["i=85", "ns=0;i=85", "nsu=http://opcfoundation.org/UA/;i=85"]) {
      const { provider, record } = await agentHandle();
      const result = await provider.queryReadOnly(`{"browse": "${spelling}"}`, BUDGET);
      answers.add(JSON.stringify({ ...result, executionTime: 0 }));
      expect([spelling, record.calls]).toEqual([spelling, walk]);
    }
    expect(answers.size).toBe(1);
  });

  test("of the Objects folder answers the read roots, with the warning that names them", async () => {
    const { provider } = await agentHandle();
    const result = await provider.queryReadOnly('{"browse": "ns=0;i=85"}', BUDGET);
    expect(result.rows).toEqual([
      {
        nodeId: "ns=3;s=Telemetry",
        browseName: "Telemetry",
        displayName: "Telemetry",
        nodeClass: "Object",
        referenceTypeId: null,
      },
      {
        nodeId: "ns=6;s=DataAccess",
        browseName: "DataAccess",
        displayName: "DataAccess",
        nodeClass: "Object",
        referenceTypeId: null,
      },
      {
        nodeId: "i=2256",
        browseName: "ServerStatus",
        displayName: "ServerStatus",
        nodeClass: "Variable",
        referenceTypeId: null,
      },
    ]);
    expect(result.warnings?.map((w) => w.message)).toEqual([OPCUA_ROOTS_WARNING]);
  });

  test("of a namespace-0 root answers its fixed rows, and of a refused member the leaf note", async () => {
    const { provider } = await agentHandle();
    const status = await provider.queryReadOnly('{"browse": "i=2256"}', { ...BUDGET, maxResultRows: 20 });
    expect(status.rows.map((row) => row.nodeId)).toEqual(["i=2257", "i=2258", "i=2259", "i=2260", "i=2992", "i=2993"]);
    expect(status.warnings).toBeUndefined();
    const build = await provider.queryReadOnly('{"browse": "i=2260"}', { ...BUDGET, maxResultRows: 20 });
    expect(build.rows).toHaveLength(6);
    const locked = await provider.queryReadOnly('{"browse": "ns=3;s=Locked"}', BUDGET);
    expect(locked.rows).toEqual([]);
    expect(locked.warnings?.map((w) => w.message)).toEqual([OPCUA_LEAF_NOTE]);
  });

  test("of a member holding more kept references than the row budget is refused rather than cut", async () => {
    const { provider } = await agentHandle();
    const refused = await caught(
      provider.queryReadOnly('{"browse": "ns=3;s=Telemetry"}', { ...BUDGET, maxResultRows: 2 }),
    );
    expect(refused.message).toContain(OPCUA_AGENT_FAILURE_SENTENCES.browseOverRows(3, 2));
    expect(kindOf(refused)).toBe("row-budget-refusal");
  });

  test("an id outside the roots and a missing one are refused alike, with nothing sent for either", async () => {
    const missing = await answerAndRequests('{"browse": "ns=3;s=Missing"}', "ns=3;s=Missing");
    expect(missing.answer).toBe(`OpcuaAgentError: ${OPCUA_AGENT_FAILURE_SENTENCES.status("BadNodeIdUnknown")}`);
    for (const outside of ["ns=3;s=Recipe", "i=2253", "i=12637", "ns=7;i=1"]) {
      const a = await answerAndRequests(`{"browse": "${outside}"}`, outside);
      expect([outside, a.answer, a.requests]).toEqual([outside, missing.answer, missing.requests]);
    }
  });
});

describe("the bounds", () => {
  test("exactly the answer's request bound is sent, the walk counted apart, and the next request is refused", async () => {
    let history = 0;
    // One value a page and a continuation point every time, so only the request bound ends the read.
    const endless = {
      nodeId: "ns=3;s=HistorianInt32",
      values: [{ value: 1, statusCode: "Good" }],
      statusCode: "Good",
      continuationPoint: new Uint8Array([1]),
    };
    const { provider, record } = await agentHandle(plant(), {
      history: async () => {
        history += 1;
        return endless;
      },
      historyReadNext: async () => {
        history += 1;
        return endless;
      },
    });
    const refused = await caught(
      provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32"}', { ...BUDGET, maxResultRows: 1_000 }),
    );
    expect(refused.message).toContain(OPCUA_AGENT_FAILURE_SENTENCES.requests);
    expect(kindOf(refused)).toBe("query");
    // The limits and the namespace table are two of the answer's requests; the walk's own are not among them.
    expect(history).toBe(OPCUA_AGENT_MAX_REQUESTS - 2);
    expect(
      record.calls.filter((call) => call.startsWith("browse") || call.startsWith("read:facts")).length,
    ).toBeGreaterThan(0);
  });

  /**
   * The read's time is the call's in whole seconds, so the budget here is one real second: the server never answers the
   * read's first request, the record's own timer of that second refuses the read, and the session is closed once the
   * request the server held is released, which the stand-in signals rather than a timer.
   */
  test("a server that never answers is refused at the time budget, in Studio's words, and its session closed", async () => {
    let release: () => void = () => {};
    let closedSignal: () => void = () => {};
    const closing = new Promise<void>((resolve) => {
      closedSignal = resolve;
    });
    const record = fresh();
    let opened = 0;
    // The open's own session, its proof, is the first; the read's is the second, which holds its first request.
    const provider = servedProvider(opening(), {
      openSession: async () => {
        opened += 1;
        if (opened === 1) return session(plant(), fresh());
        return session(plant(), record, {
          limits: () =>
            new Promise((resolve) => {
              release = () => resolve({});
            }),
          close: async () => {
            record.closed += 1;
            closedSignal();
          },
        });
      },
    });
    await provider.connect();
    const refused = await caught(
      provider.queryReadOnly('{"read": ["i=2256"]}', { ...BUDGET, statementTimeoutMs: 1_000 }),
    );
    expect(refused).toBeInstanceOf(OpcuaTimeBudgetRefusal);
    expect(refused.message).toBe(OPCUA_AGENT_FAILURE_SENTENCES.time(1_000));
    expect(kindOf(refused)).toBe("time-budget-refusal");
    expect(refused.message).toStartWith(TIME_BUDGET_PREFIX);
    release();
    await closing;
    expect(record.closed).toBe(1);
  });

  test("a caller's stop before the deadline answers cancelled, and the read's session is closed", async () => {
    let reached: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let closedSignal: () => void = () => {};
    const closing = new Promise<void>((resolve) => {
      closedSignal = resolve;
    });
    let release: () => void = () => {};
    let opened = 0;
    const provider = servedProvider(opening(), {
      openSession: async () => {
        opened += 1;
        return session(plant(), fresh(), {
          ...(opened === 1
            ? {}
            : {
                limits: () =>
                  new Promise((resolve) => {
                    release = () => resolve({});
                    reached();
                  }),
                close: async () => closedSignal(),
              }),
        });
      },
    });
    await provider.connect();
    const caller = new AbortController();
    const read = caught(provider.queryReadOnly('{"read": ["i=2256"]}', BUDGET, undefined, caller.signal));
    await waiting;
    caller.abort();
    const refused = await read;
    expect(refused).toBeInstanceOf(OpcuaCancelled);
    expect(refused.message).toBe(OPCUA_PROVIDER_SENTENCES.cancelled);
    expect(kindOf(refused)).toBe("cancelled");
    release();
    await closing;
  });

  test("an agent read its caller stopped sends no further request, and its session is closed", async () => {
    let reached: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let closedSignal: () => void = () => {};
    const closing = new Promise<void>((resolve) => {
      closedSignal = resolve;
    });
    let release: () => void = () => {};
    const record = fresh();
    let opened = 0;
    // The read's session holds its first request, the limits; everything the read would send after it is recorded.
    const provider = servedProvider(opening(), {
      openSession: async () => {
        opened += 1;
        if (opened === 1) return session(plant(), fresh());
        return session(plant(), record, {
          limits: () =>
            new Promise((resolve) => {
              release = () => resolve({});
              reached();
            }),
          close: async () => {
            record.closed += 1;
            closedSignal();
          },
        });
      },
    });
    await provider.connect();
    const caller = new AbortController();
    const read = caught(provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET, undefined, caller.signal));
    await waiting;
    caller.abort();
    expect(kindOf(await read)).toBe("cancelled");
    const before = [...record.calls];
    release();
    await closing;
    expect(record.calls).toEqual(before);
    expect(record.closed).toBe(1);
  });

  test("an answer past the byte budget is refused rather than cut", async () => {
    const { provider } = await agentHandle();
    const refused = await caught(
      provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', { ...BUDGET, maxResultBytes: 10 }),
    );
    expect(refused.message).toContain("Read-only execution exceeded the byte budget");
    expect(kindOf(refused)).toBe("byte-budget-refusal");
  });

  test("an answer past the row budget is refused as row-budget-refusal", () => {
    // A value read past the row budget is refused before its session, and a history or a browse inside its read, so the
    // result's own row check is held here directly.
    const answer = { fields: [], rows: [{ a: 1 }, { a: 2 }], warnings: [] };
    const refused = (() => {
      try {
        opcuaAgentResult(answer, { ...BUDGET, maxResultRows: 1 }, 1);
      } catch (error) {
        return error;
      }
      throw new Error("the answer was answered");
    })();
    expect((refused as Error).message).toBe(`${ROW_BUDGET_PREFIX}: 2 rows > 1 allowed`);
    expect(kindOf(refused)).toBe("row-budget-refusal");
  });
});

describe("failures are worded by category, never in the server's or the library's text", () => {
  const SERVER_TEXT = "ns=3;s=SecretRecipe value 1234 at opc.tcp://plc-7.internal:4840";

  test("a status code is worded by the error table, and nothing else of the message is kept", async () => {
    const { provider } = await agentHandle(plant(), {
      limits: async () => {
        throw new OpcuaQueryError(`A read failed: BadUserAccessDenied ${SERVER_TEXT}`);
      },
    });
    const message = await provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET).then(
      () => "answered",
      (error: Error) => error.message,
    );
    expect(message).toBe(OPCUA_AGENT_FAILURE_SENTENCES.status("BadUserAccessDenied"));
    expect(message).not.toContain("SecretRecipe");
    expect(kindOf(agentFailure(new OpcuaQueryError("BadUserAccessDenied"), true))).toBe("query");
  });

  test.each(
    [OpcuaRowBudgetRefusal, OpcuaByteBudgetRefusal, OpcuaTimeBudgetRefusal].map(
      (Class) => [Class.name, Class] as const,
    ),
  )("a budget refusal passes through agentFailure as it is: %s", (_name, Class) => {
    const refusal = new Class(`refused ${crypto.randomUUID()}`);
    expect(agentFailure(refusal, false)).toBe(refusal);
  });

  test("a failure with no code during the read is the transport's", async () => {
    const { provider } = await agentHandle(plant(), {
      limits: async () => {
        throw new Error(SERVER_TEXT);
      },
    });
    const refused = await caught(provider.queryReadOnly('{"read": ["ns=3;s=SlowUInt1"]}', BUDGET));
    expect(refused.message).toContain(OPCUA_AGENT_FAILURE_SENTENCES.transport);
    expect(kindOf(refused)).toBe("query");
  });

  test("a session that cannot be opened is the session's, and names no endpoint or path", async () => {
    let calls = 0;
    const provider = servedProvider(opening(), {
      openSession: async () => {
        calls += 1;
        if (calls > 1) throw new OpcuaConfigError(`This connection could not be opened to ${SERVER_TEXT}`);
        return session(plant(), fresh());
      },
    });
    await provider.connect();
    const message = await provider.queryReadOnly('{"read": ["i=2256"]}', BUDGET).then(
      () => "answered",
      (error: Error) => error.message,
    );
    expect(message).toBe(OPCUA_AGENT_FAILURE_SENTENCES.session);
    expect(message).not.toContain("plc-7");
    expect(kindOf(agentFailure(new OpcuaConfigError("not opened"), false))).toBe("query");
    // A session the pool could not replace because its server was not reached is the session's too, as a dial refused
    // for its configuration is.
    const unreached = agentFailure(
      new OpcuaConnectionError(`This connection could not be opened to ${SERVER_TEXT}`),
      true,
    );
    expect({ message: unreached.message, kind: kindOf(unreached) }).toEqual({
      message: OPCUA_AGENT_FAILURE_SENTENCES.session,
      kind: "query",
    });
  });

  /**
   * The egress service's refusal is Studio's own answer, never the server's: a read whose session's dial it refuses
   * answers the service's own object, not the session sentence a failure of the server would be worded with.
   */
  test("an agent read whose dial the egress service refuses answers the service's own refusal", async () => {
    const refusal = new Error(`refused by Studio's egress rule ${crypto.randomUUID()}`);
    let calls = 0;
    const provider = servedProvider(
      { ...opening(), socketEgress: throwingEgress(refusal) },
      {
        openSession: async (options) => {
          calls += 1;
          if (calls === 1) return session(plant(), fresh());
          // The library's dial asks the call's service for the host it dials, through the package's egress lookup, as
          // the egress transport does; the service refuses the literal before any socket.
          if (options.egress === undefined) throw new Error("the open carried no egress service");
          egressLookup(options.egress, options.host, () => {});
          throw new Error("unreachable: the service refused first");
        },
      },
    );
    await provider.connect();
    const answered = await caught(provider.queryReadOnly('{"read": ["i=2256"]}', BUDGET));
    expect(answered).toBe(refusal);
  });
});

/**
 * The agent-mode open proves the server answers by opening one session, and its failure is worded as an agent read's
 * failures are (`agentFailure`): a status code by the error table's sentence, anything else by the session sentence,
 * never the text of the library or the server. A refusal of the egress service is Studio's own answer and passes on.
 */
describe("an agent-mode open that fails", () => {
  test("an agent-mode open's failure is worded as an agent read's, with nothing of the library's or the server's text", async () => {
    const marker = crypto.randomUUID();
    const refusedBy = async (thrown: Error): Promise<Error> => {
      const provider = servedProvider(opening(), {
        openSession: async () => {
          throw thrown;
        },
      });
      return caught(provider.connect());
    };
    const unopened = await refusedBy(new OpcuaConfigError(`This connection could not be opened to ${marker}`));
    expect(unopened.message).toBe(OPCUA_AGENT_FAILURE_SENTENCES.session);
    expect(kindOf(unopened)).toBe("query");
    const status = await refusedBy(new Error(`OpenSecureChannel answered BadSecurityChecksFailed ${marker}`));
    expect(status.message).toBe(OPCUA_AGENT_FAILURE_SENTENCES.status("BadSecurityChecksFailed"));
    expect(status.message).not.toContain(marker);
    expect(kindOf(status)).toBe("query");
  });

  test("an agent-mode open whose dial the egress service refuses answers the service's own refusal", async () => {
    const refusal = new Error(`refused by Studio's egress rule ${crypto.randomUUID()}`);
    const provider = servedProvider(
      { ...opening(), socketEgress: throwingEgress(refusal) },
      {
        openSession: async (options) => {
          if (options.egress === undefined) throw new Error("the open carried no egress service");
          egressLookup(options.egress, options.host, () => {});
          throw new Error("unreachable: the service refused first");
        },
      },
    );
    expect(await caught(provider.connect())).toBe(refusal);
  });
});

describe("the agent path reaches only the read services", () => {
  test("no Write, Call or other service of the session is reached by any read, and GetEndpoints is not", async () => {
    const { provider, record } = await agentHandle(plant(), {
      history: async () => ({ nodeId: "ns=3;s=HistorianInt32", values: [], statusCode: "Good" }),
    });
    await provider.queryReadOnly('{"read": ["ns=6;s=Analog", "i=12637"]}', BUDGET);
    await provider.queryReadOnly('{"history": "ns=3;s=HistorianInt32"}', BUDGET);
    await provider.queryReadOnly('{"browse": "ns=3;s=Telemetry"}', BUDGET);
    const services = new Set(record.calls.map((call) => call.split(" ")[0]));
    expect([...services].sort()).toEqual(["browse", "historyRead", "limits", "read", "read:facts"]);
  });
});

describe("an agent-mode handle", () => {
  test("connect opens one session and closes it at once; nothing is held between reads", async () => {
    const record = fresh();
    const provider = servedProvider(opening(), {
      openSession: async () => {
        record.opened += 1;
        return session(plant(), record);
      },
    });
    await provider.connect();
    expect([record.opened, record.closed]).toEqual([1, 1]);
    await provider.queryReadOnly('{"read": ["i=2256"]}', BUDGET);
    await provider.queryReadOnly('{"read": ["i=2256"]}', BUDGET);
    expect([record.opened, record.closed]).toEqual([3, 3]);
    await provider.disconnect();
    expect([record.opened, record.closed]).toEqual([3, 3]);
  });

  test("a close that fails on connect is not a failed connect", async () => {
    const provider = servedProvider(opening(), {
      openSession: async () =>
        session(plant(), fresh(), {
          close: async () => {
            throw new Error("gone");
          },
        }),
    });
    await provider.connect();
    expect((await provider.queryReadOnly('{"read": ["i=2256"]}', BUDGET)).rowCount).toBe(1);
  });

  test("the console and the Keys panel are refused, before anything is sent", async () => {
    // The console is reached on the operations session: the statement session's every execute is the read-only one.
    const operations = await agentHandle(plant(), {}, opening(ROOTS, AGENT_OPERATIONS));
    const console = await caught(operations.provider.query('{"read": ["i=2256"]}'));
    expect(console).toBeInstanceOf(OpcuaRefusedBeforeSend);
    expect(console.message).toBe(OPCUA_AGENT_WITHHELD.query);
    for (const handle of [operations, await agentHandle()]) {
      // Refused with its reason before the request is read, so a request for the walk of keys is refused alike.
      for (const request of [
        { cursor: "0", count: 10, level: true as const },
        { cursor: "0", count: 10 },
      ]) {
        await expect(handle.provider.scanKeysPage(request)).rejects.toThrow(OPCUA_AGENT_WITHHELD.keys);
      }
      await expect(handle.provider.readObjectSource(["Server"], "node")).rejects.toThrow(OPCUA_AGENT_WITHHELD.keys);
      expect(handle.record.calls).toEqual([]);
    }
  });

  test("every reading it does not report answers its reason, never a figure Studio filled in", async () => {
    const { provider, record } = await agentHandle();
    await expect(provider.getHealth()).rejects.toThrow(OPCUA_AGENT_WITHHELD.health);
    await expect(provider.getOverview()).rejects.toThrow(OPCUA_AGENT_WITHHELD.overview);
    expect(record.calls).toEqual([]);
  });
});

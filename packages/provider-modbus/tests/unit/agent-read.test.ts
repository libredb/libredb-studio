/**
 * The agent read's own rules, below the provider: the remaining failure categories, the turn that comes exactly at
 * the deadline, and the cost each shape is charged.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { createServer, type LookupFunction, type Server } from "node:net";
import type { ReadAllowance } from "@libredb/provider-sdk/calls";
import type { ModbusDevicePacer } from "../../src/agent-pacing";
import {
  deviceRequestsOf,
  MODBUS_AGENT_FAILURE_SENTENCES,
  type ModbusAgentBudget,
  runModbusAgentRead,
} from "../../src/agent-read";
import { dialModbus } from "../../src/client";
import { MAX_IDENTIFICATION_ROUNDS } from "../../src/constants";
import { parseRegisterMap } from "../../src/register-map";
import type { ReadRequest } from "../../src/request";
import { fakeModbusDevice, type FakeModbusDevice } from "../helpers/fake-device";

/**
 * A run's ledger as the read sees it, the SDK's `ReadAllowance`: what the run spent before this read, and each charge
 * the read makes. The run's own bound on the ledger is Studio's; here it is set far above the 64 requests the read keeps
 * to.
 */
class RunReadAllowance implements ReadAllowance {
  /** Every call of `charge`, with every argument it was handed. */
  readonly charges: unknown[][] = [];
  constructor(private alreadySpent = 0) {}
  spent(): number {
    return this.alreadySpent;
  }
  charge(units: number, ...rest: unknown[]): void {
    this.charges.push([units, ...rest]);
    this.alreadySpent += units;
  }
}

/** The stand-in egress service: every host dials through the runtime's own lookup. */
const PASS_THROUGH = (): LookupFunction => dnsLookup as unknown as LookupFunction;

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const MAP = parseRegisterMap(
  JSON.stringify([
    { name: "a", unitId: 1, table: "holding_register", address: 0, type: "uint16" },
    { name: "b", unitId: 1, table: "holding_register", address: 1, type: "uint16" },
    { name: "c", unitId: 1, table: "input_register", address: 0, type: "uint16" },
    { name: "d", unitId: 2, table: "holding_register", address: 0, type: "uint16" },
    {
      name: "total",
      unitId: 1,
      table: "holding_register",
      address: 4,
      type: "int64",
      scale: 2,
      wordOrder: "high_first",
      byteOrder: "high_first",
    },
  ]),
);

/** The pacer of the provider, without its waits: every read takes its turn at once. */
const immediate = {
  run: (_key: string, _deadline: number, work: () => Promise<unknown>) => work(),
} as unknown as ModbusDevicePacer;

function budget(overrides: Partial<ModbusAgentBudget> = {}): ModbusAgentBudget {
  return {
    statementTimeoutMs: 3000,
    maxResultRows: 100,
    maxResultBytes: 1_000_000,
    readAllowance: new RunReadAllowance(),
    ...overrides,
  };
}

async function device(): Promise<FakeModbusDevice> {
  const made = await fakeModbusDevice({ holding: [1, 2, 3, 4, 5, 6, 7, 8] });
  closers.push(() => made.close());
  return made;
}

/** A device that answers every request with one fixed PDU, for answers the fake device never sends. */
async function answering(pdu: Buffer): Promise<number> {
  const server: Server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (adu: Buffer) => {
      const head = Buffer.alloc(7);
      head.writeUInt16BE(adu.readUInt16BE(0), 0);
      head.writeUInt16BE(pdu.length + 1, 4);
      head[6] = adu[6] ?? 0;
      socket.write(Buffer.concat([head, pdu]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as { port: number }).port;
}

function run(
  port: number,
  plan: ReadRequest,
  overrides: Partial<ModbusAgentBudget> = {},
  startedAt = performance.now(),
  // The egress service's lookup source, as the record builds it from the call's service.
  lookup: (host: string) => LookupFunction = PASS_THROUGH,
) {
  return runModbusAgentRead(
    {
      plan,
      map: MAP,
      endpoint: { host: "127.0.0.1", port, lookup },
      unitId: 1,
      budget: budget(overrides),
      startedAt,
    },
    { dial: dialModbus, pacer: immediate },
  );
}

async function message(work: Promise<unknown>): Promise<string> {
  const outcome = await work.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(outcome instanceof Error)) throw new Error("the read was answered");
  return outcome.message;
}

describe("the cost of each shape, in device requests", () => {
  test("a points read costs one per planned block: a unit, a table and a hole each start one", () => {
    expect(deviceRequestsOf({ kind: "points", names: ["a", "b"] }, MAP)).toBe(1);
    expect(deviceRequestsOf({ kind: "points", names: ["a", "b", "c", "d"] }, MAP)).toBe(3);
    expect(deviceRequestsOf({ kind: "points", names: ["a", "total"] }, MAP)).toBe(2);
  });

  test("a block costs one, and identification the walk's most", () => {
    expect(deviceRequestsOf({ kind: "range", unitId: 1, table: "coil", address: 0, count: 2000 }, MAP)).toBe(1);
    expect(deviceRequestsOf({ kind: "identify", level: "extended" }, MAP)).toBe(MAX_IDENTIFICATION_ROUNDS);
  });
});

describe("failures by category", () => {
  test("a value the map's declaration cannot decode is the map's to fix, not the device's", async () => {
    const dev = await device();
    expect(await message(run(dev.port, { kind: "points", names: ["total"] }))).toBe(
      MODBUS_AGENT_FAILURE_SENTENCES.decode,
    );
  });

  test("an identification answer too short to read is unreadable", async () => {
    const port = await answering(Buffer.from([0x2b, 0x0e, 0x01]));
    expect(await message(run(port, { kind: "identify", level: "basic" }))).toBe(
      MODBUS_AGENT_FAILURE_SENTENCES.unreadable,
    );
  });

  test("an address the egress service refuses is answered in the service's own words, and nothing is sent", async () => {
    // The legacy read worded the egress rule's refusal as the connection's settings; Studio's host answers the
    // service's refusal from its own record by identity, so the read passes it on as the very object.
    const dev = await device();
    const plan = { kind: "range", unitId: 1, table: "coil", address: 0, count: 1 } as const;
    const refusal = new Error(randomUUID());
    const refusing = (): LookupFunction => {
      throw refusal;
    };
    const outcome = await run(dev.port, plan, {}, performance.now(), refusing).catch((error: unknown) => error);
    expect(outcome).toBe(refusal);
    expect(dev.connections).toHaveLength(0);
  });

  test("a defect on the path rises as it is, never dressed as the device's", async () => {
    await expect(
      runModbusAgentRead(
        {
          plan: { kind: "range", unitId: 1, table: "coil", address: 0, count: 1 },
          map: MAP,
          endpoint: { host: "127.0.0.1", port: 1 },
          unitId: 1,
          budget: budget(),
          startedAt: performance.now(),
        },
        {
          dial: () => Promise.reject(new TypeError("a defect")),
          pacer: immediate,
        },
      ),
    ).rejects.toThrow(TypeError);
  });
});

describe("the deadline", () => {
  test("a turn that comes at or after the deadline is refused as a wait, and dials nothing", async () => {
    const dev = await device();
    const startedAt = performance.now() - 200;
    expect(
      await message(
        run(
          dev.port,
          { kind: "range", unitId: 1, table: "coil", address: 0, count: 1 },
          { statementTimeoutMs: 100 },
          startedAt,
        ),
      ),
    ).toStartWith("Read-only execution exceeded the time budget: the read waited 100ms");
    expect(dev.connections).toHaveLength(0);
  });

  test("a turn refused at the deadline spends nothing of the run's request bound", async () => {
    const dev = await device();
    const allowance = new RunReadAllowance();
    expect(
      await message(
        run(
          dev.port,
          { kind: "identify", level: "basic" },
          { statementTimeoutMs: 100, readAllowance: allowance },
          performance.now() - 150,
        ),
      ),
    ).toStartWith("Read-only execution exceeded the time budget: the read waited 100ms");
    expect(allowance.spent()).toBe(0);
    expect(dev.connections).toHaveLength(0);
  });
});

describe("the run's request bound", () => {
  test("a read past the run's allowance is refused before any frame", async () => {
    // 62 of the run's 64 requests spent, and a read of three blocks: a unit, a table and a hole each start one.
    const dev = await device();
    const allowance = new RunReadAllowance(62);
    const plan = { kind: "points", names: ["a", "c", "d"] } as const;
    expect(deviceRequestsOf(plan, MAP)).toBe(3);
    expect(await message(run(dev.port, plan, { readAllowance: allowance }))).toBe(
      MODBUS_AGENT_FAILURE_SENTENCES.requestBound(3, 2),
    );
    expect(allowance.charges).toEqual([]);
    expect(dev.connections).toHaveLength(0);
  });

  test("a read past the run's allowance is refused before its turn on the device", async () => {
    // Refused before the lane, so a read that cannot run never waits behind another agent read of the device, nor
    // holds a place in its order.
    const dev = await device();
    const turns: string[] = [];
    const counting = {
      run: (key: string, _deadline: number, work: () => Promise<unknown>) => {
        turns.push(key);
        return work();
      },
    } as unknown as ModbusDevicePacer;
    const read = runModbusAgentRead(
      {
        plan: { kind: "points", names: ["a", "c", "d"] },
        map: MAP,
        endpoint: { host: "127.0.0.1", port: dev.port, lookup: PASS_THROUGH },
        unitId: 1,
        budget: budget({ readAllowance: new RunReadAllowance(62) }),
        startedAt: performance.now(),
      },
      { dial: dialModbus, pacer: counting },
    );
    expect(await message(read)).toBe(MODBUS_AGENT_FAILURE_SENTENCES.requestBound(3, 2));
    expect(turns).toEqual([]);
  });

  test("a read within the run's allowance is charged its device requests once, after its turn and before its dial", async () => {
    const dev = await device();
    const allowance = new RunReadAllowance(61);
    let chargedBeforeDial: boolean | undefined;
    const outcome = await runModbusAgentRead(
      {
        plan: { kind: "points", names: ["a", "c", "d"] },
        map: MAP,
        endpoint: { host: "127.0.0.1", port: dev.port, lookup: PASS_THROUGH },
        unitId: 1,
        budget: budget({ readAllowance: allowance }),
        startedAt: performance.now(),
      },
      {
        dial: (endpoint) => {
          chargedBeforeDial = allowance.charges.length === 1;
          return dialModbus(endpoint);
        },
        pacer: immediate,
      },
    );
    expect(outcome.rows.map((row) => row.point)).toEqual(["a", "c", "d"]);
    expect(chargedBeforeDial).toBe(true);
    // The SDK's charge takes the units alone: the words of a refusal are the host's.
    expect(allowance.charges).toEqual([[3]]);
  });

  test("a read whose budget carries no run is refused before anything is sent", async () => {
    const dev = await device();
    const plan = { kind: "range", unitId: 1, table: "coil", address: 0, count: 1 } as const;
    const noLedger: ModbusAgentBudget = { statementTimeoutMs: 3000, maxResultRows: 100, maxResultBytes: 1_000_000 };
    const read = runModbusAgentRead(
      {
        plan,
        map: MAP,
        endpoint: { host: "127.0.0.1", port: dev.port, lookup: PASS_THROUGH },
        unitId: 1,
        budget: noLedger,
        startedAt: performance.now(),
      },
      { dial: dialModbus, pacer: immediate },
    );
    expect(await message(read)).toBe(MODBUS_AGENT_FAILURE_SENTENCES.noLedger);
    expect(dev.connections).toHaveLength(0);
  });
});

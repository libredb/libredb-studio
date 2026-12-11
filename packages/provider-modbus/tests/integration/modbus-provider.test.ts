/**
 * The Modbus record end to end, served as Studio's host serves it, over a real socket and without Docker.
 *
 * The device here answers the SAME tables as the fixture the package's compose file runs
 * (`tests/fixtures/docker/README.md`), built from the same formulas rather than copied from it. The formulas are what
 * they are on purpose: an off-by-one against `7000 + 11 x N` moves a value by eleven, where `1000 + N` would move it by
 * one and read like a plausible number.
 *
 * What this file holds that the unit tests do not: the whole record runs - the open's dial, the map parser, the
 * planner, the valve, the session's transaction ids, the frame reader and the decoder - against bytes that came back
 * over a socket. The legacy integration and wired suites are ported here: a legacy `connect()` is the record's open,
 * `query()` the console's execute and `getHealth()` its health. Every open dials the device once and closes at once,
 * so a test that counts the device's connections settles the open's first (`opened`), and counts from there.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, Socket, type Server } from "node:net";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import type { EngineGrant } from "@libredb/provider-sdk/manifest";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  callContext,
  opened as openedServed,
  query,
  readOnly,
  refusalOf,
  rejection,
  served,
} from "../helpers/served";
import { ModbusDevicePacer, ModbusPacingTimeout } from "../../src/agent-pacing";
import { MODBUS_AGENT_FAILURE_SENTENCES } from "../../src/agent-read";
import { MODBUS_AGENT_READS } from "../../src/agent-statement";
import { MODBUS_AGENT_WITHHELD } from "../../src/agent-surface";
import { modbusProviderImpl } from "../../src/provider";
import manifest from "../../libredb-provider.json" with { type: "json" };

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** The fixture's tables, as formulas, the four the compose fixture's README carries. */
const holding = (address: number): number => 7000 + 11 * address;
const inputRegister = (address: number): number => 8500 - 7 * address;
const coil = (address: number): boolean => address % 3 === 0;
const prime = (n: number): boolean => n > 1 && [2, 3, 5, 7].some((p) => n === p || (n % p !== 0 && n < p * p));
const discreteInput = (address: number): boolean => prime(address);

interface Device {
  readonly port: number;
  /** Every connection the device accepted, so a test can ask whether one was held. */
  connections: number;
  closes: number;
}

/**
 * A Modbus TCP device.
 *
 * `oneClientAtATime` makes it serve a single client and leave any other connection UNANSWERED
 * until that one closes, which is what the legacy provider's doc (section 3.4) recorded a
 * libmodbus server doing for 3003 ms. It is the consequence that is reproduced here, not the
 * library: what matters to a plant is that its own HMI stops being answered, and that happens
 * with any server built this way.
 */
async function device(options: { oneClientAtATime?: boolean } = {}): Promise<Device> {
  const dev: Device = { port: 0, connections: 0, closes: 0 };
  let serving: Socket | undefined;
  const waiting: Socket[] = [];

  const answer = (socket: Socket, adu: Buffer): void => {
    const transactionId = adu.readUInt16BE(0);
    const unitId = adu[6] ?? 0;
    const functionCode = adu[7] ?? 0;
    const address = adu.readUInt16BE(8);
    const quantity = adu.readUInt16BE(10);
    let body: Buffer;
    if (functionCode === 3 || functionCode === 4) {
      /*
       * THE TABLE IS CHOSEN, NOT LOOKED UP BY THE BYTE. A two-key object indexed by
       * `functionCode` reads the same and ran the same - MEASURED: `adu[7]` is one byte, so the
       * index is a number in 0..255, the object held exactly two own keys, and the guard above
       * narrows it to those two, which leaves no other target reachable. But a scanner cannot
       * read a guard: CodeQL called it `js/unvalidated-dynamic-method-call` (two highs), and a
       * red gate is red whatever the pattern does. An explicit choice says the same thing in a
       * form that needs no guard to be safe.
       */
      const read = functionCode === 3 ? holding : inputRegister;
      body = Buffer.alloc(quantity * 2);
      for (let at = 0; at < quantity; at += 1) body.writeUInt16BE(read(address + at), at * 2);
    } else if (functionCode === 1 || functionCode === 2) {
      const read = functionCode === 1 ? coil : discreteInput;
      body = Buffer.alloc(Math.ceil(quantity / 8));
      for (let at = 0; at < quantity; at += 1) {
        if (read(address + at)) body[Math.floor(at / 8)] |= 1 << (at % 8);
      }
    } else {
      // Anything this device does not implement is refused the way a device refuses it, with
      // exception 01, rather than by going quiet - a silence would be read here as the lockout
      // the other test is about.
      const head = Buffer.alloc(7);
      head.writeUInt16BE(transactionId, 0);
      head.writeUInt16BE(2, 4);
      head[6] = unitId;
      socket.write(Buffer.concat([head, Buffer.from([functionCode | 0x80, 0x01])]));
      return;
    }
    const pdu = Buffer.concat([Buffer.from([functionCode, body.length]), body]);
    const head = Buffer.alloc(7);
    head.writeUInt16BE(transactionId, 0);
    head.writeUInt16BE(0, 2);
    head.writeUInt16BE(pdu.length + 1, 4);
    head[6] = unitId;
    socket.write(Buffer.concat([head, pdu]));
  };

  const serve = (socket: Socket): void => {
    socket.on("data", (adu: Buffer) => answer(socket, adu));
  };

  const server = createServer((socket) => {
    dev.connections += 1;
    socket.on("close", () => {
      dev.closes += 1;
      if (serving === socket) {
        serving = waiting.shift();
        if (serving !== undefined) serve(serving);
      }
    });
    if (options.oneClientAtATime !== true || serving === undefined || serving.destroyed) {
      serving = socket;
      serve(socket);
      return;
    }
    // Accepted and then left unanswered, which is the behaviour being reproduced.
    waiting.push(socket);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  (dev as { port: number }).port = (server.address() as { port: number }).port;
  return dev;
}

/** One point per table, so every kind the provider declares has something to list. */
const POINTS = [
  { name: "volts", unitId: 1, table: "holding_register", address: 0, type: "uint16", unit: "V" },
  { name: "amps", unitId: 1, table: "holding_register", address: 1, type: "uint16", unit: "A" },
  { name: "inlet", unitId: 1, table: "input_register", address: 0, type: "uint16", unit: "kPa" },
  { name: "pump", unitId: 1, table: "coil", address: 0, type: "bool" },
  { name: "lid", unitId: 1, table: "discrete_input", address: 2, type: "bool" },
];
const MAP = JSON.stringify(POINTS);

/**
 * A served editor session on the device at `port` with `registerMap`, opened under `policy`, once the open's own dial
 * has reached the device and closed, with the device's counts started again from there.
 */
async function opened(dev: Device, registerMap = MAP, policy?: OpenPolicy) {
  const session = await openedServed({ port: dev.port, registerMap, ...(policy === undefined ? {} : { policy }) });
  await arrives(() => dev.closes >= 1 && dev.closes === dev.connections);
  dev.connections = 0;
  dev.closes = 0;
  return session;
}

/** The console's read of `statement` on a fresh editor session over the device. */
async function consoleRead(dev: Device, statement: string, registerMap = MAP) {
  const { provider, handle } = await opened(dev, registerMap);
  return query(provider, handle, statement);
}

/** Waits for the DEVICE's own side of a fact rather than assuming the two sides are ordered. */
async function arrives(what: () => boolean, budgetMs = 1000): Promise<void> {
  const until = Date.now() + budgetMs;
  while (Date.now() < until) {
    if (what()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`The device's side never arrived within ${budgetMs} ms.`);
}

/** A raw client, standing in for the plant's own HMI: it is not this repository's code. */
function hmiRead(port: number, budgetMs: number): Promise<{ answeredInMs: number } | "unanswered"> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new Socket();
    const give = (outcome: { answeredInMs: number } | "unanswered") => {
      socket.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => give("unanswered"), budgetMs);
    socket.on("error", () => {
      clearTimeout(timer);
      give("unanswered");
    });
    socket.connect(port, "127.0.0.1", () => {
      const pdu = Buffer.from([3, 0, 0, 0, 1]);
      const head = Buffer.alloc(7);
      head.writeUInt16BE(0x4242, 0);
      head.writeUInt16BE(pdu.length + 1, 4);
      head[6] = 1;
      socket.write(Buffer.concat([head, pdu]));
    });
    socket.on("data", () => {
      clearTimeout(timer);
      give({ answeredInMs: Date.now() - started });
    });
  });
}

describe("the four tables, read through the whole provider", () => {
  /**
   * THE FORMULAS ARE TIED TO THE DEVICE THAT WAS MEASURED, and without this they are not.
   *
   * Everything below reads a value the device computed with the same function the expectation
   * computes with, which is right for what those cases are about - that the provider carries an
   * address to the right value and back - but it means a wrong formula would move both sides
   * together and pass. These four numbers came off the real fixture over raw Modbus TCP frames,
   * built by hand rather than with this repository's client, and they are what stops that.
   */
  test("the formulas are the fixture's own, measured on it rather than assumed", () => {
    expect([holding(0), holding(9)]).toEqual([7000, 7099]);
    expect([inputRegister(0), inputRegister(7)]).toEqual([8500, 8451]);
    expect([coil(0), coil(1), coil(3)]).toEqual([true, false, true]);
    expect([discreteInput(0), discreteInput(2), discreteInput(3)]).toEqual([false, true, true]);
  });

  test("a named-point read answers the value its table's formula holds", async () => {
    const dev = await device();
    const result = await consoleRead(dev, '{"read":["volts","amps","inlet","pump","lid"]}');
    const byName = new Map(result.rows.map((row) => [row.point as string, row]));

    // Each one is checked against the formula rather than a literal, so a device built to a
    // different table than the fixture's cannot pass by both sides being wrong together.
    expect(byName.get("volts")?.value).toBe(holding(0));
    expect(byName.get("amps")?.value).toBe(holding(1));
    expect(byName.get("inlet")?.value).toBe(inputRegister(0));
    expect(byName.get("pump")?.value).toBe(coil(0));
    expect(byName.get("lid")?.value).toBe(discreteInput(2));
  });

  test("a range read answers the whole descending run, in order", async () => {
    const dev = await device();
    const result = await consoleRead(dev, '{"unit":1,"table":"input_register","address":0,"count":8}');
    // A descending table is used here for the reason the fixture uses one: a reversed range reads
    // as an ascending run and would pass against `1000 + N`.
    expect(result.rows.map((row) => row.value)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(inputRegister));
  });

  test("a console read answers its execution time and the map's warnings as the result's warnings", async () => {
    const dev = await device();
    // Unit 248 is one a serial line reserves, so the map warns about it; the device answers any unit.
    const reserved = { name: "far", unitId: 248, table: "holding_register", address: 0, type: "uint16" };

    const warned = await consoleRead(dev, '{"read":["far"]}', JSON.stringify([...POINTS, reserved]));
    const quiet = await consoleRead(dev, '{"read":["volts"]}');

    expect(warned.rows.map((row) => row.value)).toEqual([holding(0)]);
    expect(Number.isFinite(warned.executionTimeMs) && warned.executionTimeMs >= 0).toBe(true);
    expect(warned.warnings).toEqual([
      { message: 'Point "far" names unit 248, which a serial line reserves. A gateway may refuse it.' },
    ]);
    expect(warned.pageApplied).toBe(false);
    expect(Number.isFinite(quiet.executionTimeMs) && quiet.executionTimeMs >= 0).toBe(true);
    // The contract carries a list of warnings always; a read that raised none answers an empty one.
    expect(quiet.warnings).toEqual([]);
  });

  test("the address column carries the register the row answered for", async () => {
    const dev = await device();
    const result = await consoleRead(dev, '{"unit":1,"table":"holding_register","address":3,"count":2}');
    expect(result.rows.map((row) => row.address)).toEqual([3, 4]);
    expect(result.rows.map((row) => row.value)).toEqual([holding(3), holding(4)]);
  });

  /**
   * The grant's masking exemption names the address column by a pattern. A read shape whose column were renamed would
   * lose the exemption without a word, and Studio would star out a register number as a postal address, so every
   * read shape that answers registers is held to answer a column the pattern names.
   */
  test("every read shape answers an address column, which the grant's masking exemption names", async () => {
    const exempt = composeEngineGrant(manifest.engines[0]?.grants as EngineGrant).grants.maskingExemptColumns;
    if (exempt === undefined || exempt === null) throw new Error("the manifest's grants name no masking exemption");
    const pattern = new RegExp(exempt.column);
    const dev = await device();
    const range = await consoleRead(dev, '{"unit":1,"table":"holding_register","address":0,"count":2}');
    const points = await consoleRead(dev, '{"read":["volts"]}');
    expect({
      range: range.fields.filter((field) => pattern.test(field)),
      points: points.fields.filter((field) => pattern.test(field)),
    }).toEqual({ range: ["address"], points: ["address"] });
  });
});

describe("nothing is held open between reads, which is what a single-client device measures", () => {
  /**
   * THE POSITIVE CONTROL, and the test below is worth nothing without it.
   *
   * It proves the device really does serve one client at a time. If it did not, the test after it
   * would pass whether the provider held its socket or released it, which is the shape of a guard
   * that measures nothing.
   */
  test("while one client is held open, another client's read goes unanswered", async () => {
    const dev = await device({ oneClientAtATime: true });
    const held = await hmiRead(dev.port, 1000);
    expect(held).not.toBe("unanswered");

    // That client is still open, so a second one must wait. `hmiRead` opens its own socket and
    // never closes the first.
    const blocked = await new Promise<"unanswered" | { answeredInMs: number }>((resolve) => {
      const first = new Socket();
      first.connect(dev.port, "127.0.0.1", () => {
        void hmiRead(dev.port, 400).then((outcome) => {
          first.destroy();
          resolve(outcome);
        });
      });
    });
    expect(blocked).toBe("unanswered");
  });

  test("after a read, the plant's own client is answered, because the provider kept nothing", async () => {
    const dev = await device({ oneClientAtATime: true });
    await consoleRead(dev, '{"read":["volts"]}');
    // The provider's socket must be gone, not merely idle: on a device that serves one client at
    // a time, an idle socket it still owns is a plant whose HMI has stopped being answered.
    await arrives(() => dev.closes >= 1);

    const hmi = await hmiRead(dev.port, 1000);
    expect(hmi).not.toBe("unanswered");
  });

  test("three reads in a row take three connections, and leave none of them open", async () => {
    const dev = await device({ oneClientAtATime: true });
    const { provider, handle } = await opened(dev);
    for (const statement of ['{"read":["volts"]}', '{"read":["amps"]}', '{"read":["inlet"]}']) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another, as a user runs them.
      await query(provider, handle, statement);
    }
    // One connection per read, each closed: a provider that held the first socket would have
    // taken one connection and left this device unable to answer anyone else.
    await arrives(() => dev.closes >= 3);
    expect({ connections: dev.connections, closes: dev.closes }).toEqual({ connections: 3, closes: 3 });
  });
});

describe("a read of many blocks runs over one connection, one exchange at a time", () => {
  /**
   * Forty points at every other address cut forty blocks, so one read is forty exchanges on one
   * socket. Each exchange removes its own listeners when it settles, so at each write the socket
   * holds the dial's own `error` listener and the current exchange's three, and nothing of the
   * exchanges before it. The counts are read at the provider's own writes to this device.
   */
  test("forty separate points answer every row and leave no earlier exchange listening", async () => {
    const dev = await device();
    const points = Array.from({ length: 40 }, (_, at) => ({
      name: `p${at}`,
      unitId: 1,
      table: "holding_register",
      address: at * 2,
      type: "uint16",
    }));
    const { provider, handle } = await opened(dev, JSON.stringify(points));

    const atWrite: Array<{ data: number; error: number; close: number }> = [];
    const warnings: string[] = [];
    const onWarning = (warning: Error) => warnings.push(warning.name);
    const originalWrite = Socket.prototype.write;
    Socket.prototype.write = function (this: Socket, ...args: unknown[]) {
      if (this.remotePort === dev.port)
        atWrite.push({
          data: this.listenerCount("data"),
          error: this.listenerCount("error"),
          close: this.listenerCount("close"),
        });
      return (originalWrite as (...a: unknown[]) => boolean).apply(this, args);
    } as typeof Socket.prototype.write;
    process.on("warning", onWarning);
    let rows: Array<Record<string, unknown>>;
    try {
      rows = (await query(provider, handle, JSON.stringify({ read: points.map((point) => point.name) }))).rows;
      // A warning is emitted on a later tick than the listener that set it off.
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      Socket.prototype.write = originalWrite;
      process.off("warning", onWarning);
    }

    expect(rows.map((row) => row.value)).toEqual(points.map((point) => holding(point.address)));
    expect(atWrite).toEqual(points.map(() => ({ data: 1, error: 2, close: 1 })));
    expect(warnings).not.toContain("MaxListenersExceededWarning");
  });
});

/**
 * The legacy wired suite's device, as small as one can be and still be real: it reads the MBAP header, answers the
 * four read function codes from a fixed word bank, echoes the transaction id and keeps every ADU it received. Its
 * counters are its own, never module-level: a close event from an earlier test's socket would land in the next one's.
 */
interface BankDevice extends Device {
  readonly received: Buffer[];
  close(): void;
}

async function bankDevice(bank: readonly number[], options: { exception?: number } = {}): Promise<BankDevice> {
  const received: Buffer[] = [];
  const server = createServer((socket) => {
    dev.connections += 1;
    socket.on("close", () => {
      dev.closes += 1;
    });
    socket.on("data", (adu: Buffer) => {
      received.push(Buffer.from(adu));
      const transactionId = adu.readUInt16BE(0);
      const unitId = adu[6] ?? 0;
      const functionCode = adu[7] ?? 0;
      const address = adu.readUInt16BE(8);
      const quantity = adu.readUInt16BE(10);
      const head = Buffer.alloc(7);
      head.writeUInt16BE(transactionId, 0);
      head.writeUInt16BE(0, 2);
      head[6] = unitId;
      if (options.exception !== undefined) {
        head.writeUInt16BE(3, 4);
        socket.write(Buffer.concat([head, Buffer.from([functionCode | 0x80, options.exception])]));
        return;
      }
      const words = bank.slice(address, address + quantity);
      const body = Buffer.alloc(words.length * 2);
      words.forEach((word, at) => body.writeUInt16BE(word, at * 2));
      const pdu = Buffer.concat([Buffer.from([functionCode, body.length]), body]);
      head.writeUInt16BE(pdu.length + 1, 4);
      socket.write(Buffer.concat([head, pdu]));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dev: BankDevice = {
    port: (server.address() as { port: number }).port,
    connections: 0,
    closes: 0,
    received,
    close: () => {
      server.close();
    },
  };
  return dev;
}

const WIRED_MAP = JSON.stringify([
  { name: "volts", unitId: 1, table: "holding_register", address: 0, type: "uint16", unit: "V" },
  { name: "amps", unitId: 1, table: "holding_register", address: 1, type: "uint16", unit: "A" },
]);

/** A served editor session on `dev` over the wired map, its open settled and the device's counts started again. */
async function wired(dev: BankDevice, registerMap = WIRED_MAP) {
  const session = await opened(dev, registerMap);
  dev.received.length = 0;
  return session;
}

describe("connect answers for the device, not only for the map", () => {
  /**
   * The legacy `connect()` parsed the map and nothing else, so it answered successfully for an address with no device
   * behind it: MEASURED at 0 ms against a closed port, and Test Connection then answered success for a device that
   * does not exist. The record's open dials, as the legacy connect came to.
   */
  test("a closed port is refused, and the refusal names the address", async () => {
    const error = await rejection(openedServed({ port: REFUSED_LOOPBACK_PORT, registerMap: WIRED_MAP }));
    expect(refusalOf(error).kind).toBe("connection");
    expect(refusalOf(error).message).toMatch(new RegExp(`127\\.0\\.0\\.1:${REFUSED_LOOPBACK_PORT}`));
  });

  test("an address that answers is accepted, and the map check is still done first", async () => {
    const dev = await bankDevice([230]);
    await openedServed({ port: dev.port, registerMap: WIRED_MAP });
    // The dial sends nothing and holds nothing: one connection, no ADU, and it is closed.
    await arrives(() => dev.connections === 1);
    expect(dev.received).toHaveLength(0);
    await arrives(() => dev.closes === 1);
    // And not more than one of either, once both sides have been seen.
    expect(dev.connections).toBe(1);
    expect(dev.closes).toBe(1);
  });

  test("an empty map is a normal state: connect answers for the device and says nothing of the map", async () => {
    const dev = await bankDevice([230]);
    const { answer } = await openedServed({ port: dev.port, registerMap: "[]" });
    expect(answer.handle).toBeDefined();
    await arrives(() => dev.connections === 1);
  });

  test("a malformed map is still refused before any socket is opened", async () => {
    const dev = await bankDevice([230]);
    const error = await rejection(openedServed({ port: dev.port, registerMap: "{not json" }));
    expect(refusalOf(error).kind).toBe("config");
    expect(refusalOf(error).message).toMatch(/valid JSON/);
    expect(dev.connections).toBe(0);
  });

  test("open on an empty map answers the empty register map caution, and on a map with a point none", async () => {
    const dev = await bankDevice([230]);
    const empty = await openedServed({ port: dev.port, registerMap: "[]" });
    const absent = await openedServed({ port: dev.port });
    const mapped = await openedServed({ port: dev.port, registerMap: WIRED_MAP });
    expect(empty.answer.cautions).toEqual([{ id: "empty-register-map" }]);
    expect(absent.answer.cautions).toEqual([{ id: "empty-register-map" }]);
    expect(mapped.answer.cautions).toBeUndefined();
  });
});

describe("a read reaches the device and comes back", () => {
  test("named points are read in one request, and the device gets a Modbus read for them", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await wired(dev);
    const result = await query(provider, handle, '{"read":["volts","amps"]}');

    // The caller's end.
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ point: "volts", value: 230, unit_of_measure: "V" });
    expect(result.rows[1]).toMatchObject({ point: "amps", value: 12, unit_of_measure: "A" });

    // The device's end: ONE request, not two, because the planner put both points in one block.
    expect(dev.received).toHaveLength(1);
    const adu = dev.received[0] as Buffer;
    expect(dev.connections).toBe(1); // the control for the assertion above: an accepted read DOES dial
    expect(adu.readUInt16BE(2)).toBe(0); // protocol id
    expect(adu[6]).toBe(1); // unit id
    expect(adu[7]).toBe(0x03); // read holding registers
    expect(adu.readUInt16BE(8)).toBe(0); // address
    expect(adu.readUInt16BE(10)).toBe(2); // quantity
  });

  test("a range read by address answers one row per register", async () => {
    const dev = await bankDevice([7, 8, 9]);
    const { provider, handle } = await wired(dev);
    const result = await query(provider, handle, '{"unit":1,"table":"holding_register","address":0,"count":3}');
    expect(result.rows.map((row) => row.value)).toEqual([7, 8, 9]);
    expect(dev.received).toHaveLength(1);
    expect((dev.received[0] as Buffer).readUInt16BE(10)).toBe(3);
  });

  test("the device's own refusal arrives as a refusal of this read, in the protocol's words", async () => {
    const dev = await bankDevice([], { exception: 0x02 });
    const { provider, handle } = await wired(dev);
    const error = await rejection(query(provider, handle, '{"read":["volts"]}'));
    expect(refusalOf(error).kind).toBe("query");
    expect(refusalOf(error).message).toMatch(/no such address/i);
  });

  test("nothing is held open: a second read dials again", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await wired(dev);
    await query(provider, handle, '{"read":["volts"]}');
    await query(provider, handle, '{"read":["amps"]}');
    expect(dev.received).toHaveLength(2);
    // Transaction ids are per connection, so a fresh socket starts at 1 again; the close count says the first
    // socket was closed, which a read that leaked its socket and dialled again would not.
    await arrives(() => dev.closes === 2);
    expect((dev.received[0] as Buffer).readUInt16BE(0)).toBe(1);
    expect((dev.received[1] as Buffer).readUInt16BE(0)).toBe(1);
  });

  test("health is an answer, not a connect: it reads one point at the device", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await wired(dev);
    const health = await provider.health(handle, callContext());
    expect(health.databaseSize).toBe("2 points");
    expect(dev.received).toHaveLength(1);
    expect((dev.received[0] as Buffer).readUInt16BE(10)).toBe(1);
  });

  test("with no map health still dials, so a wrong address cannot read as connected", async () => {
    const dev = await bankDevice([230]);
    const { provider, handle } = await wired(dev, "[]");
    const health = await provider.health(handle, callContext());
    expect(health.databaseSize).toBe("unknown");
    // Absence and zero are different facts: `activeConnections` is omitted rather than sent as 0.
    expect(Object.hasOwn(health, "activeConnections")).toBe(false);
    expect(health.cacheHitRatio).toBe("unknown");
    await arrives(() => dev.connections === 1);
    expect(dev.received).toHaveLength(0);
  });

  test("with no map a closed port fails health, which is the whole point of the dial", async () => {
    const dev = await bankDevice([230]);
    const { provider, handle } = await wired(dev, "[]");
    dev.close();
    const error = await rejection(provider.health(handle, callContext()));
    expect(refusalOf(error).kind).toBe("connection");
  });

  test("with a map the dial path is not taken: the read is what proves the device", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await wired(dev);
    await provider.health(handle, callContext());
    expect(dev.received).toHaveLength(1);
    expect((dev.received[0] as Buffer).readUInt16BE(10)).toBe(1);
    await arrives(() => dev.closes === 1);
    expect(dev.connections).toBe(1);
  });

  test("an empty request is refused before any socket, and the refusal names the three shapes", async () => {
    const dev = await bankDevice([230]);
    const { provider, handle } = await wired(dev);
    const error = refusalOf(await rejection(query(provider, handle, "{}")));
    expect(error.kind).toBe("query");
    expect(error.message).toMatch(/"read"/);
    expect(error.message).toMatch(/"identify"/);
    expect(dev.connections).toBe(0);
  });

  test("a request the parser refuses costs no connection at all", async () => {
    const dev = await bankDevice([230]);
    const { provider, handle } = await wired(dev);
    const error = await rejection(query(provider, handle, '{"read":["nothing_named_this"]}'));
    expect(refusalOf(error).kind).toBe("query");
    expect(refusalOf(error).message).toMatch(/no point named/);
    // CONNECTIONS, not ADUs: a dial sends nothing, so counting ADUs cannot tell the two apart.
    expect(dev.connections).toBe(0);
    expect(dev.received).toHaveLength(0);
  });
});

describe("agent mode on the record", () => {
  test("a read-only execute through the record without a run allowance is refused before anything is sent", async () => {
    // A call context that hands no run allowance has every agent read refused by the read's own no-ledger rule,
    // after the reader and the row bound, before its turn on the device and before any socket.
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await opened(dev, WIRED_MAP, AGENT_STATEMENTS);
    const error = await rejection(readOnly(provider, handle, '{"read":["volts"]}'));
    expect(refusalOf(error)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: MODBUS_AGENT_FAILURE_SENTENCES.noLedger,
    });
    const tooMany = await rejection(
      readOnly(provider, handle, '{"unit":1,"table":"holding_register","address":0,"count":20}', {
        maxRows: 10,
        maxBytes: 1_000_000,
      }),
    );
    expect(refusalOf(tooMany).kind).toBe("refused-before-send");
    expect(refusalOf(tooMany).message).toStartWith("Read-only execution exceeded the row budget: 20 rows > 10 allowed");
    const unread = await rejection(readOnly(provider, handle, '{"write":1}'));
    expect(refusalOf(unread).kind).toBe("refused-before-send");
    expect(dev.connections).toBe(0);
    expect(dev.received).toHaveLength(0);
  });

  test("a plain execute on an agent-mode session is refused before anything is sent", async () => {
    // The agent's metadata session is sent no statement, so a plain execute reaching it is refused by the package; on
    // the statement session the SDK refuses any execute that is not read-only before the package is called.
    const dev = await bankDevice([230, 12]);
    const plain = { statement: '{"read":["volts"]}', page: { unlimited: true } } as const;
    const metadata = await opened(dev, WIRED_MAP, AGENT_METADATA);
    const error = await rejection(metadata.provider.console.execute(metadata.handle, plain, callContext()));
    expect(refusalOf(error)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: MODBUS_AGENT_WITHHELD.query,
    });
    const statements = await opened(dev, WIRED_MAP, AGENT_STATEMENTS);
    const unproven = await rejection(statements.provider.console.execute(statements.handle, plain, callContext()));
    expect((unproven as Error).message).toContain("which takes no other execute, so the call was not made");
    expect(dev.connections).toBe(0);
    expect(dev.received).toHaveLength(0);
  });

  test("an estimating plan is not composed", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await opened(dev, WIRED_MAP, AGENT_STATEMENTS);
    const error = await rejection(
      provider.console.execute(
        handle,
        {
          statement: '{"read":["volts"]}',
          page: { unlimited: true },
          readOnly: { budget: { maxRows: 10, maxBytes: 1000 }, mode: "estimate-plan" },
        },
        callContext(),
      ),
    );
    expect(refusalOf(error)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: "Modbus composes no estimating plan for the agent",
    });
    expect(dev.connections).toBe(0);
  });

  test("an agent-mode open and health reach the device, each on a socket of its own", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await opened(dev, WIRED_MAP, AGENT_METADATA);
    const health = await provider.health(handle, callContext());
    expect(health.databaseSize).toBe("2 points");
    await arrives(() => dev.closes === 1);
    expect(dev.connections).toBe(1);
  });

  test("a request outside the console's shapes, in agent mode's words with the list of reads", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await opened(dev, WIRED_MAP, AGENT_STATEMENTS);
    for (const text of [
      '{"unit": 1, "table": "holding_register", "address": 0, "count": 1, "function": 16}',
      '{"unit": 0, "table": "coil", "address": 0, "count": 1}',
      '{"read": ["watts"]}',
      "write 40001 5",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time, on one session.
      const error = refusalOf(await rejection(readOnly(provider, handle, text)));
      expect(error.kind).toBe("refused-before-send");
      expect(error.message).toEndWith(`${MODBUS_AGENT_READS} Nothing was sent.`);
    }
    expect(dev.connections).toBe(0);
  });

  test("a points read on a connection with no map says there is no map, not that the device is empty", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await opened(dev, "", AGENT_STATEMENTS);
    const error = refusalOf(await rejection(readOnly(provider, handle, '{"read": ["volts"]}')));
    expect(error.message).toStartWith("This connection carries no register map");
    expect(dev.connections).toBe(0);
  });

  test("the map's tree is answered on an agent-mode handle, and an absent map counts as unavailable, never zero", async () => {
    const dev = await bankDevice([230, 12]);
    const mapped = await opened(dev, WIRED_MAP, AGENT_METADATA);
    const listed = await mapped.provider.objects?.tree?.(
      mapped.handle,
      { action: "list", container: ["1"], kind: "holding_register" },
      callContext(),
    );
    expect((listed as unknown as { objects: { name: string }[] }).objects.map((object) => object.name)).toEqual([
      "volts",
      "amps",
    ]);
    const empty = await opened(dev, "", AGENT_METADATA);
    const counts = await empty.provider.objects?.tree?.(
      empty.handle,
      { action: "count", container: ["1"] },
      callContext(),
    );
    expect((counts as { counts: Record<string, unknown> }).counts.holding_register).toEqual({
      unavailable: expect.stringContaining("Modbus has no discovery"),
    });
    expect(dev.connections).toBe(0);
  });

  test("health with no map dials on the lane and reads nothing", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await opened(dev, "", AGENT_METADATA);
    const health = await provider.health(handle, callContext());
    expect(health.databaseSize).toBe("unknown");
    // The dial closes at once, so the device's side may see it after the health answer returns.
    await arrives(() => dev.connections === 1);
    expect(dev.received).toHaveLength(0);
  });

  test("a connect that cannot take its turn in time is refused in Studio's words", async () => {
    const dev = await bankDevice([230, 12]);
    const refusing = {
      run: async () => {
        throw new ModbusPacingTimeout(9000);
      },
    } as unknown as ModbusDevicePacer;
    const provider = served(modbusProviderImpl({ pacer: refusing }) as never);
    const error = refusalOf(
      await rejection(openedServed({ port: dev.port, registerMap: WIRED_MAP, policy: AGENT_METADATA }, provider)),
    );
    expect(error).toEqual({ kind: "query", message: MODBUS_AGENT_WITHHELD.waited });
    expect(dev.connections).toBe(0);
  });

  test("a failure on the lane that is not a wait rises as it is", async () => {
    const defect = new TypeError("a defect");
    const failing = {
      run: async () => {
        throw defect;
      },
    } as unknown as ModbusDevicePacer;
    const provider = served(modbusProviderImpl({ pacer: failing }) as never);
    expect(await rejection(openedServed({ port: 1, registerMap: WIRED_MAP, policy: AGENT_METADATA }, provider))).toBe(
      defect,
    );
  });
});

describe("the overview panel, as 1.3 answered it", () => {
  const FIVE_POINTS = JSON.stringify(
    ["a", "b", "c", "d", "e"].map((name, address) => ({
      name,
      unitId: 1,
      table: "holding_register",
      address,
      type: "uint16",
    })),
  );

  test("the manifest offers the overview panel alone", () => {
    expect(manifest.calls.monitoring).toEqual({ panel: "offered", poolStats: "not-offered" });
    expect(manifest.engines[0]?.facets.monitoring).toEqual({
      overview: "offered",
      performance: "not-offered",
      slowQueries: "not-offered",
      activeSessions: "not-offered",
      tables: "not-offered",
      indexes: "not-offered",
      storage: "not-offered",
    });
  });

  test("the overview is the map's figures, read from the map with nothing sent to the device", async () => {
    const dev = await bankDevice([230, 12, 1, 2, 3]);
    const { provider, handle } = await wired(dev, FIVE_POINTS);
    expect(await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext())).toEqual({
      overview: {
        version: "Modbus TCP",
        uptime: "unknown",
        maxConnections: 1,
        databaseSize: "5 points",
        tableCount: 5,
        indexCount: 0,
      },
    });
    expect(dev.connections).toBe(0);
    expect(dev.received).toHaveLength(0);
  });

  test("with no map the overview's size is unknown and it counts no point", async () => {
    const dev = await bankDevice([230]);
    const { provider, handle } = await wired(dev, "[]");
    const answer = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
    expect(answer).toEqual({
      overview: {
        version: "Modbus TCP",
        uptime: "unknown",
        maxConnections: 1,
        databaseSize: "unknown",
        tableCount: 0,
        indexCount: 0,
      },
    });
  });

  test("an agent-mode session is answered the reason, not Studio's own figures", async () => {
    const dev = await bankDevice([230, 12]);
    const { provider, handle } = await opened(dev, WIRED_MAP, AGENT_METADATA);
    const error = await rejection(provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext()));
    expect(refusalOf(error)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: MODBUS_AGENT_WITHHELD.overview,
    });
    expect(dev.connections).toBe(0);
  });

  test("a panel the manifest does not offer is refused as the SDK refuses it", async () => {
    const impl = modbusProviderImpl();
    const handle = { endpoint: { host: "127.0.0.1", port: 1 }, registerMap: "[]", agentMode: false } as never;
    const error = await rejection(impl.monitoring?.panel?.(handle, { panel: "tables" }, callContext()));
    expect((error as Error).name).toBe("CallRefusalError");
  });
});

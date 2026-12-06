/**
 * The pacing of agent reads on one Modbus device: never two in flight, a gap after each measured from the moment the
 * read ended, a wait that counts against the read's own deadline, and a lane released however a read ends.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import { AGENT_METADATA, AGENT_STATEMENTS, callContext, opened, served } from "../helpers/served";
import { fakeModbusDevice } from "../helpers/fake-device";
import { deviceKey, MODBUS_AGENT_DEVICE_GAP_MS, ModbusDevicePacer, ModbusPacingTimeout } from "../../src/agent-pacing";
import { dialModbus, type Dialer } from "../../src/client";
import { modbusProviderImpl } from "../../src/provider";

// A pending promise is awaited and then matched, never matched with `.resolves` or `.rejects`: on Windows, bun 1.4.4
// left `await expect(pending).resolves` unsettled for good once a refused waiter's deadline timer had fired, while
// `expect(await pending)` settled (measured on windows-latest).
const GAP = 60;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const far = () => performance.now() + 5000;

/** A read that records when it held the device. */
function holder(log: Array<{ id: string; from: number; to: number }>, id: string, holdMs: number) {
  return async () => {
    const from = performance.now();
    await sleep(holdMs);
    const to = performance.now();
    log.push({ id, from, to });
    return id;
  };
}

describe("the gap the provider keeps", () => {
  test("is a fixed one second", () => {
    // One pacer per implementation, which every session of the process shares, is held by the record's own test,
    // "two sessions of one device share a pacing lane".
    expect(MODBUS_AGENT_DEVICE_GAP_MS).toBe(1000);
  });

  test("a lane is the device's address, host compared without case, and never the unit", () => {
    expect(deviceKey("PLC-1.Local", 502)).toBe(deviceKey("plc-1.local", 502));
    expect(deviceKey("plc", 502)).not.toBe(deviceKey("plc", 503));
  });
});

describe("two reads of one device", () => {
  test("never overlap, and the second dials no sooner than the gap after the first ended", async () => {
    const pacer = new ModbusDevicePacer(GAP);
    const log: Array<{ id: string; from: number; to: number }> = [];
    const key = deviceKey("127.0.0.1", 1502);
    const [a, b] = await Promise.all([
      pacer.run(key, far(), holder(log, "a", 30)),
      pacer.run(key, far(), holder(log, "b", 30)),
    ]);
    expect([a, b]).toEqual(["a", "b"]);
    const [first, second] = log;
    expect(first?.id).toBe("a");
    expect((second?.from ?? 0) - (first?.to ?? 0)).toBeGreaterThanOrEqual(GAP - 2);
  });

  test("of two runs, three reads queue in the order they arrived", async () => {
    const pacer = new ModbusDevicePacer(5);
    const log: Array<{ id: string; from: number; to: number }> = [];
    const key = deviceKey("plc", 502);
    await Promise.all(["x", "y", "z"].map((id) => pacer.run(key, far(), holder(log, id, 5))));
    expect(log.map((entry) => entry.id)).toEqual(["x", "y", "z"]);
    for (let at = 1; at < log.length; at += 1) {
      expect((log[at]?.from ?? 0) >= (log[at - 1]?.to ?? 0)).toBe(true);
    }
  });

  test("two devices do not wait for each other", async () => {
    const pacer = new ModbusDevicePacer(1000);
    const log: Array<{ id: string; from: number; to: number }> = [];
    await pacer.run(deviceKey("a", 502), far(), holder(log, "a1", 1));
    const started = performance.now();
    await pacer.run(deviceKey("b", 502), far(), holder(log, "b1", 1));
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("a read that failed still frees the lane, and the gap still follows it", async () => {
    const pacer = new ModbusDevicePacer(GAP);
    const key = deviceKey("plc", 502);
    let failedAt = 0;
    const failing = pacer.run(key, far(), async () => {
      await sleep(10);
      failedAt = performance.now();
      throw new Error("device gone");
    });
    let dialledAt = 0;
    const next = pacer.run(key, far(), async () => {
      dialledAt = performance.now();
      return "ok";
    });
    expect(((await failing.catch((error: unknown) => error)) as Error).message).toBe("device gone");
    expect(await next).toBe("ok");
    expect(dialledAt - failedAt).toBeGreaterThanOrEqual(GAP - 2);
  });
});

describe("a wait counts against the read's own deadline", () => {
  test("a read whose turn comes after its deadline is refused and never runs", async () => {
    const pacer = new ModbusDevicePacer(GAP);
    const key = deviceKey("plc", 502);
    const first = pacer.run(key, far(), () => sleep(80).then(() => "first"));
    let ran = false;
    const late = pacer.run(key, performance.now() + 20, async () => {
      ran = true;
      return "late";
    });
    const refused = await late.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ModbusPacingTimeout);
    expect((refused as ModbusPacingTimeout).waitedMs).toBeGreaterThanOrEqual(15);
    expect((refused as ModbusPacingTimeout).waitedMs).toBeLessThan(80);
    expect(ran).toBe(false);
    expect(await first).toBe("first");
  });

  test("a refused waiter keeps its place, so the read behind it still waits for the read in front", async () => {
    const pacer = new ModbusDevicePacer(1);
    const key = deviceKey("plc", 502);
    const log: Array<{ id: string; from: number; to: number }> = [];
    const first = pacer.run(key, far(), holder(log, "first", 60));
    const refused = pacer.run(key, performance.now() + 10, holder(log, "never", 1)).catch((error: unknown) => error);
    const third = pacer.run(key, far(), holder(log, "third", 1));
    expect(await refused).toBeInstanceOf(ModbusPacingTimeout);
    await Promise.all([first, third]);
    expect(log.map((entry) => entry.id)).toEqual(["first", "third"]);
    expect((log[1]?.from ?? 0) >= (log[0]?.to ?? 0)).toBe(true);
  });

  test("a gap that would end after the deadline refuses at once, without sleeping it", async () => {
    const pacer = new ModbusDevicePacer(500);
    const key = deviceKey("plc", 502);
    await pacer.run(key, far(), async () => "first");
    const started = performance.now();
    const refused = await pacer
      .run(key, performance.now() + 100, async () => "second")
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ModbusPacingTimeout);
    expect(performance.now() - started).toBeLessThan(90);
  });

  test("a deadline already past refuses before any wait", async () => {
    const pacer = new ModbusDevicePacer(GAP);
    const refused = await pacer
      .run(deviceKey("plc", 502), performance.now() - 1, async () => "never")
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ModbusPacingTimeout);
    expect((refused as ModbusPacingTimeout).waitedMs).toBe(0);
  });
});

describe("no state outlives its use", () => {
  test("an idle lane is dropped once its gap has passed", async () => {
    const pacer = new ModbusDevicePacer(10);
    await pacer.run(deviceKey("a", 502), far(), async () => "a");
    expect(pacer.laneCount).toBe(1);
    await sleep(20);
    await pacer.run(deviceKey("b", 502), far(), async () => "b");
    expect(pacer.laneCount).toBe(1);
  });

  test("a lane still inside its gap is kept, so the gap is not forgotten", async () => {
    const pacer = new ModbusDevicePacer(1000);
    await pacer.run(deviceKey("a", 502), far(), async () => "a");
    await pacer.run(deviceKey("b", 502), far(), async () => "b");
    expect(pacer.laneCount).toBe(2);
  });

  test("a lane whose only read was refused before its turn holds no gap", async () => {
    const pacer = new ModbusDevicePacer(10);
    await pacer.run(deviceKey("a", 502), performance.now() - 1, async () => "never").catch(() => undefined);
    await pacer.run(deviceKey("b", 502), far(), async () => "b");
    expect(pacer.laneCount).toBe(1);
  });
});

describe("a pacer's lanes", () => {
  test("a pacer keeps lanes of its own", async () => {
    const own = new ModbusDevicePacer(1000);
    await own.run(deviceKey("own.test.invalid", 502), far(), async () => "own");
    expect(own.laneCount).toBe(1);
    expect(new ModbusDevicePacer(1000).laneCount).toBe(0);
  });
});

describe("the timers the pacer sets", () => {
  // A deadline on performance.now()'s clock leaves a fraction of a millisecond in every wait; timers are set in
  // whole milliseconds, rounded up so no wait ends before the moment it waits for.
  test("are whole milliseconds, for the deadline it races and the gap it sleeps", async () => {
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      return real(handler, ms);
    }) as typeof setTimeout;
    try {
      const pacer = new ModbusDevicePacer(GAP);
      const key = deviceKey("plc", 502);
      const first = pacer.run(key, far(), () => sleep(30).then(() => "first"));
      await pacer.run(key, performance.now() + 20.5, async () => "late").catch(() => undefined);
      await first;
      await pacer.run(key, performance.now() + 500.5, async () => "after the gap");
    } finally {
      globalThis.setTimeout = real;
    }
    expect(delays.length).toBeGreaterThan(0);
    for (const delay of delays) expect(Number.isInteger(delay)).toBe(true);
  });
});

describe("the record's lanes", () => {
  test("two sessions of one device share a pacing lane", async () => {
    // Two agent-mode sessions of one implementation, as Studio's host serves the package's one record to every
    // connection of the process: their opens and health reads each take a turn on the device's one lane, so the device
    // never sees two connections at once, and each dial comes the gap after the connection before it was destroyed.
    // The test waits on the calls themselves, never on a timer promise.
    const device = await fakeModbusDevice({ holding: [230, 12] });
    // The implementation's own pacer, and the real dial, recorded: when each dial began and when its socket was
    // destroyed, on the clock the pacer counts its gap on.
    const dials: Array<{ dialledAt: number; destroyedAt?: number }> = [];
    const recording: Dialer = async (endpoint, options) => {
      const record: { dialledAt: number; destroyedAt?: number } = { dialledAt: performance.now() };
      dials.push(record);
      const socket = await dialModbus(endpoint, options);
      const destroy = socket.destroy.bind(socket);
      return Object.assign(socket, {
        destroy: () => {
          const destroyed = destroy();
          record.destroyedAt = performance.now();
          return destroyed;
        },
      });
    };
    try {
      const provider = served(modbusProviderImpl({ dial: recording }) as ProviderImpl<unknown>);
      const registerMap = JSON.stringify([
        { name: "volts", unitId: 1, table: "holding_register", address: 0, type: "uint16" },
      ]);
      const [one, two] = await Promise.all([
        opened({ port: device.port, registerMap, policy: AGENT_METADATA }, provider),
        opened({ port: device.port, registerMap, policy: AGENT_STATEMENTS }, provider),
      ]);
      await Promise.all([provider.health(one.handle, callContext()), provider.health(two.handle, callContext())]);
      expect(device.connections).toHaveLength(4);
      expect(device.maxOpen).toBe(1);
      expect(dials).toHaveLength(4);
      for (let at = 1; at < dials.length; at += 1) {
        // The gap is counted from the pacer's destroy, so it is held on the pacer's side: the device sees that close
        // only when its own event loop turns, which under load can be later than the destroy by more than any slack.
        // The two milliseconds cover a timer that fires early, as in "two reads of one device".
        expect(
          (dials[at]?.dialledAt ?? 0) - (dials[at - 1]?.destroyedAt ?? Number.POSITIVE_INFINITY),
        ).toBeGreaterThanOrEqual(MODBUS_AGENT_DEVICE_GAP_MS - 2);
      }
    } finally {
      await device.close();
    }
  }, 30_000);
});

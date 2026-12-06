/**
 * The console's page on the record: Studio's host asks one page of a read at a time, a limit one row past the page and
 * an offset, and the record applies it to the read it sends, so the host offers the next page (`pageApplied`, and the
 * manifest's `offset`). A later page of a range reads the next addresses of the same range, never more than the range
 * the request names, and the pages of a read, put together, are the read's every row. A page past a read's end reads
 * nothing at all.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { PageBound } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { fakeModbusDevice, type FakeModbusDevice } from "../helpers/fake-device";
import { answered, callContext, opened } from "../helpers/served";

const devices: FakeModbusDevice[] = [];

afterEach(async () => {
  for (const device of devices.splice(0)) await device.close();
});

const COILS = Array.from({ length: 2000 }, (_, address) => address % 3 === 0);
const HOLDING = Array.from({ length: 125 }, (_, address) => (7000 + 11 * address) & 0xffff);
const OBJECTS = [0, 1, 2, 3, 4].map((id) => ({ id, bytes: Buffer.from(`object ${id}`) }));
const POINTS = [0, 1, 2, 3, 4].map((address) => ({
  name: `p${address}`,
  unitId: 1,
  table: "holding_register",
  address: address * 10,
  type: "uint16",
}));

async function session() {
  const dev = await fakeModbusDevice({ coils: COILS, holding: HOLDING, objects: OBJECTS, perRound: 2 });
  devices.push(dev);
  const { provider, handle } = await opened({ port: dev.port, registerMap: JSON.stringify(POINTS) });
  dev.received.length = 0;
  const run = async (statement: string, page: PageBound) =>
    answered(await provider.console.execute(handle, { statement, page }, callContext()));
  return { dev, run };
}

/** The address and quantity of each read frame the device received, in order. */
const readsOf = (dev: FakeModbusDevice) =>
  dev.received.map(({ adu }) => ({ fn: adu[7], address: adu.readUInt16BE(8), quantity: adu.readUInt16BE(10) }));

describe("the console's page", () => {
  test("the manifest's console execute honours offset beside readOnly", () => {
    expect(manifest.calls.console.execute.honours).toEqual(["offset", "readOnly"]);
  });

  test("a 2,000-bit coil range answers its page, and its pages of 500 put together are every row the whole read answers", async () => {
    const { dev, run } = await session();
    const statement = '{"unit":1,"table":"coil","address":0,"count":2000}';
    const whole = await run(statement, { unlimited: true });
    expect(whole.rows).toHaveLength(2000);
    expect(whole.pageApplied).toBe(false);

    dev.received.length = 0;
    const first = await run(statement, { limit: 501, offset: 0 });
    expect(first.pageApplied).toBe(true);
    expect(first.rows).toHaveLength(501);
    expect(first.rows[0]).toMatchObject({ address: 0, value: true });
    expect(readsOf(dev)).toEqual([{ fn: 1, address: 0, quantity: 501 }]);

    const pages = [];
    for (const offset of [0, 500, 1000, 1500]) pages.push(...(await run(statement, { limit: 500, offset })).rows);
    expect(pages).toEqual(whole.rows);

    dev.received.length = 0;
    const last = await run(statement, { limit: 501, offset: 1500 });
    expect(last.rows).toHaveLength(500);
    expect(last.rows[0]).toMatchObject({ address: 1500, value: true });
    expect(last.rows.at(-1)).toMatchObject({ address: 1999 });
    // The next addresses of the same range, and none past its end.
    expect(readsOf(dev)).toEqual([{ fn: 1, address: 1500, quantity: 500 }]);
  });

  test("a range read from an address part way in pages from that address", async () => {
    const { dev, run } = await session();
    const page = await run('{"unit":1,"table":"coil","address":100,"count":900}', { limit: 3, offset: 4 });
    expect(page.rows.map((row) => row.address)).toEqual([104, 105, 106]);
    expect(readsOf(dev)).toEqual([{ fn: 1, address: 104, quantity: 3 }]);
  });

  test("a register range pages by rows of its type, each page reading the registers of its rows", async () => {
    const { dev, run } = await session();
    const statement = '{"unit":1,"table":"holding_register","address":0,"count":124,"type":"uint32"}';
    const whole = await run(statement, { unlimited: true });
    expect(whole.rows).toHaveLength(62);

    dev.received.length = 0;
    const page = await run(statement, { limit: 20, offset: 40 });
    expect(page.pageApplied).toBe(true);
    expect(page.rows).toEqual(whole.rows.slice(40, 60));
    expect(page.rows[0]).toMatchObject({ address: 80 });
    expect(readsOf(dev)).toEqual([{ fn: 3, address: 80, quantity: 40 }]);

    const pages = [];
    for (const offset of [0, 25, 50]) pages.push(...(await run(statement, { limit: 25, offset })).rows);
    expect(pages).toEqual(whole.rows);
  });

  test("a page past a read's end answers no row and sends nothing", async () => {
    const { dev, run } = await session();
    const page = await run('{"unit":1,"table":"coil","address":0,"count":10}', { limit: 501, offset: 500 });
    expect(page.pageApplied).toBe(true);
    expect(page.fields).toEqual(["unit", "table", "address", "raw", "value"]);
    expect(page.rows).toEqual([]);
    const points = await run('{"read":["p0","p1"]}', { limit: 3, offset: 2 });
    expect(points.fields).toEqual(["point", "unit", "table", "address", "type", "raw", "value", "unit_of_measure"]);
    expect(points.rows).toEqual([]);
    expect(dev.received).toEqual([]);
  });

  test("a points read pages the points in the order the request names them, reading only the page's points", async () => {
    const { dev, run } = await session();
    const statement = '{"read":["p4","p0","p3","p1","p2"]}';
    const whole = await run(statement, { unlimited: true });
    expect(whole.rows.map((row) => row.point)).toEqual(["p4", "p0", "p3", "p1", "p2"]);

    dev.received.length = 0;
    const page = await run(statement, { limit: 2, offset: 2 });
    expect(page.pageApplied).toBe(true);
    expect(page.rows).toEqual(whole.rows.slice(2, 4));
    expect(readsOf(dev).map((read) => read.address)).toEqual([10, 30]);
  });

  test("an identification read pages the objects the walk answered", async () => {
    const { run } = await session();
    const statement = '{"identify":"basic"}';
    const whole = await run(statement, { unlimited: true });
    expect(whole.rows.map((row) => row.object_id)).toEqual(["0x00", "0x01", "0x02", "0x03", "0x04"]);

    const page = await run(statement, { limit: 2, offset: 3 });
    expect(page.pageApplied).toBe(true);
    expect(page.rows).toEqual(whole.rows.slice(3, 5));
  });
});

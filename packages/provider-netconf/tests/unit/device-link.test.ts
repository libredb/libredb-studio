/**
 * The link a handle holds to the device: the reader of the session opened last, replaced by a new open when that
 * session has ended, one open at a time, and nothing opened once the host closed it.
 *
 * The opener is a fake whose opens the test settles by hand, and the readers are fakes whose session's ending the test
 * sets, so every interleaving below is driven step by step and no timer runs.
 */
import { test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readConnection } from "../../src/connection-options";
import { DeviceLink, type OpenedReader } from "../../src/device-link";
import { fingerprintOf } from "../../src/hostkey";
import { CancelledError, ConnectionError } from "../../src/kinds";
import type { OpenCall } from "../../src/open";
import type { DeviceReader } from "../../src/provider";
import type { DeviceFacts } from "../../src/reader";
import { NetconfSessionError } from "../../src/session";
import { expectBe, expectEqual, expectTruthy } from "../helpers/assertions";
import { PASS_THROUGH_EGRESS } from "../helpers/egress";
import { manualCall, untimed } from "../helpers/time";

const CONNECTION = readConnection({
  connection: {
    host: "198.51.100.7",
    user: "ro-pass",
    password: randomUUID(),
    hostKeyFingerprint: fingerprintOf(Buffer.from("the device's host key")),
  },
});

const factsOf = (sessionId: string): DeviceFacts => ({
  datastores: ["running"],
  modules: ["ietf-interfaces"],
  nmda: false,
  capabilities: [],
  sessionId,
});

/** A reader over a session the test ends, counting its closes; every read on it fails the test. */
interface FakeOpened extends OpenedReader {
  readonly closes: () => number;
  /** The session under the reader ends, by the device or a fault. */
  endSession(): void;
}

function fakeOpened(sessionId: string): FakeOpened {
  let ended = false;
  let closes = 0;
  const reached = async (): Promise<never> => {
    throw new Error("a read reached a fake reader");
  };
  const reader: DeviceReader = {
    facts: factsOf(sessionId),
    topLevelNodes: reached,
    children: reached,
    rows: reached,
    moduleText: reached,
    sourceXml: reached,
    close: async () => {
      closes += 1;
      ended = true;
    },
  };
  return {
    reader,
    ended: () => ended,
    closes: () => closes,
    endSession: () => {
      ended = true;
    },
  };
}

/** One open the link asked for: the call it was asked under, and the hands that settle it. */
interface Asked {
  readonly call: OpenCall;
  resolve(opened: OpenedReader): void;
  reject(error: unknown): void;
}

function fakeOpener(): { open: (connection: unknown, call: OpenCall) => Promise<OpenedReader>; asked: Asked[] } {
  const asked: Asked[] = [];
  return {
    asked,
    open: (connection, call) => {
      expectBe(connection, CONNECTION, "the link opened another connection than the handle's");
      return new Promise<OpenedReader>((resolve, reject) => asked.push({ call, resolve, reject }));
    },
  };
}

const callOf = (time = untimed()): OpenCall => ({ egress: PASS_THROUGH_EGRESS, time });

/** Lets the link's continuations run: every promise the test settled has been handled once this resolves. */
const settledSoon = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("a reader whose session is open is answered as it is, and nothing is opened", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  expectBe(await link.reader(callOf()), first.reader);
  expectBe(await link.reader(callOf()), first.reader);
  expectBe(opener.asked.length, 0);
});

test("a reader whose session ended is replaced by a newly opened one before the next call reads, opened with that call's egress service and time", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  first.endSession();
  const call = callOf();
  const reading = link.reader(call);
  await settledSoon();
  expectBe(opener.asked.length, 1);
  expectBe(opener.asked[0]?.call, call, "the open was not made under the call that needed it");
  const second = fakeOpened("2");
  opener.asked[0]?.resolve(second);
  expectBe(await reading, second.reader);
  // The new session is the link's from now on.
  expectBe(await link.reader(callOf()), second.reader);
  expectBe(opener.asked.length, 1);
});

test("calls that arrive while a reopen is in flight share it: one open, whatever their number", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  first.endSession();
  const readings = [link.reader(callOf()), link.reader(callOf()), link.reader(callOf())];
  await settledSoon();
  expectBe(opener.asked.length, 1);
  const second = fakeOpened("2");
  opener.asked[0]?.resolve(second);
  for (const reading of readings) expectBe(await reading, second.reader);
  expectBe(opener.asked.length, 1);
});

test("a reopen that fails answers every call waiting on it with the open's failure, and the next call opens again", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  first.endSession();
  const readings = [link.reader(callOf()), link.reader(callOf())].map((reading) => reading.catch((e: unknown) => e));
  await settledSoon();
  const refused = new ConnectionError("198.51.100.7:830: the device could not be reached (ECONNREFUSED)");
  opener.asked[0]?.reject(refused);
  for (const reading of readings) expectBe(await reading, refused);
  expectBe(opener.asked.length, 1);

  const again = link.reader(callOf());
  await settledSoon();
  expectBe(opener.asked.length, 2, "the call after a failed reopen did not open again");
  const second = fakeOpened("2");
  opener.asked[1]?.resolve(second);
  expectBe(await again, second.reader);
});

test("a call that joined a reopen is not answered the starting call's stop: it opens under its own time", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  first.endSession();
  const starter = manualCall(10_000);
  const joiner = manualCall(10_000);
  const starting = link.reader(callOf(starter.time)).catch((e: unknown) => e);
  const joining = link.reader(callOf(joiner.time));
  await settledSoon();
  expectBe(opener.asked.length, 1);
  // The starting call's caller goes, and its open answers that stop, as the dial does.
  starter.stop();
  const stopped = new CancelledError("The caller stopped the call, so the NETCONF open stopped there.");
  opener.asked[0]?.reject(stopped);
  expectBe(await starting, stopped);
  await settledSoon();
  expectBe(opener.asked.length, 2, "the joined call did not open under its own time");
  expectBe(opener.asked[1]?.call.time, joiner.time);
  const second = fakeOpened("2");
  opener.asked[1]?.resolve(second);
  expectBe(await joining, second.reader);
});

test("a link the host closed opens nothing more, and a call on it is refused with the sentence of a session this side closed", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  await link.close(untimed());
  expectBe(first.closes(), 1);
  const refused = await link.reader(callOf()).catch((e: unknown) => e);
  expectTruthy(refused instanceof NetconfSessionError);
  expectBe(refused.end.reason, "closed-by-us");
  expectBe(refused.message, "this session was closed");
  expectBe(opener.asked.length, 0);
  // A second close closes nothing again.
  await link.close(untimed());
  expectBe(first.closes(), 1);
});

test("a reopen in flight when the link is closed leaves nothing open: what it opened is closed once and its call is refused", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  first.endSession();
  const reading = link.reader(callOf()).catch((e: unknown) => e);
  await settledSoon();
  let closed = false;
  const closing = link.close(untimed()).then(() => {
    closed = true;
  });
  await settledSoon();
  expectBe(closed, false, "the close did not wait for the reopen in flight");
  const second = fakeOpened("2");
  opener.asked[0]?.resolve(second);
  await closing;
  expectBe(second.closes(), 1);
  const refused = await reading;
  expectTruthy(refused instanceof NetconfSessionError);
  expectBe(refused.end.reason, "closed-by-us");
  expectBe(opener.asked.length, 1);
});

test("the facts are those of the reader opened last, read without opening anything", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  first.endSession();
  expectEqual(link.facts, factsOf("1"));
  expectBe(opener.asked.length, 0, "reading the facts opened a session");
  const reading = link.reader(callOf());
  await settledSoon();
  opener.asked[0]?.resolve(fakeOpened("2"));
  await reading;
  expectEqual(link.facts, factsOf("2"));
});

test("a call that joined a reopen whose starter stopped answers its own stop when its time is over too, and opens nothing", async () => {
  const first = fakeOpened("1");
  const opener = fakeOpener();
  const link = new DeviceLink(first, CONNECTION, opener.open);
  first.endSession();
  const starter = manualCall(10_000);
  const joiner = manualCall(10_000);
  const starting = link.reader(callOf(starter.time)).catch((e: unknown) => e);
  const joining = link.reader(callOf(joiner.time)).catch((e: unknown) => e);
  await settledSoon();
  starter.stop();
  joiner.stop();
  opener.asked[0]?.reject(new CancelledError("The caller stopped the call, so the NETCONF open stopped there."));
  await starting;
  expectTruthy((await joining) instanceof CancelledError, "the joined call did not answer its own stop");
  expectBe(opener.asked.length, 1);
});

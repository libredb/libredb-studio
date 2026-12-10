/**
 * Session tests, driven by a fake transport so that every rule is exercised without a network.
 * The rules they hold are the ones a server may break, listed in `session.ts`.
 */
import { test } from "bun:test";
import { expectBe, expectEqual, expectMatch, expectRejects, expectThrows, expectTruthy } from "../helpers/assertions";
import { EOM, frame } from "../../src/framing";
import {
  NetconfSession,
  NetconfSessionError,
  clientHello,
  framingFor,
  readHello,
  type Transport,
} from "../../src/session";
import { rememberNamespace } from "../../src/requests";
import { CancelledError, TimeoutError } from "../../src/kinds";
import { READER_LIMITS, XmlReaderError, type XmlReaderPort } from "../../src/reader-port";
import { manualCall, untimed } from "../helpers/time";

const limits = {
  maxMessageBytes: 1024 * 1024,
  maxBufferBytes: 4 * 1024 * 1024,
  helloMs: 500,
  requestMs: 500,
  closeMs: 300,
};

class FakeTransport implements Transport {
  written: string[] = [];
  private data: ((chunk: string) => void) | null = null;
  private closed: (() => void) | null = null;
  private failed: ((error: Error) => void) | null = null;
  closedByUs = false;
  /** How many times the session closed its connection to the device. */
  closes = 0;
  /** How many times the session ended its side of the channel. */
  ends = 0;
  /** What the session did to the transport, in order: each write, each end of its side and each close. */
  events: ("write" | "end" | "close")[] = [];

  write(text: string): void {
    this.written.push(text);
    this.events.push("write");
  }
  end(): void {
    this.ends += 1;
    this.events.push("end");
  }
  onData(handler: (chunk: string) => void): void {
    this.data = handler;
  }
  onClose(handler: () => void): void {
    this.closed = handler;
  }
  onError(handler: (error: Error) => void): void {
    this.failed = handler;
  }
  close(): void {
    this.closedByUs = true;
    this.closes += 1;
    this.events.push("close");
  }
  /** Pushes bytes as if the device had sent them. */
  send(chunk: string): void {
    this.data?.(chunk);
  }
  drop(): void {
    this.closed?.();
  }
  /** The channel under the session fails, as ssh2 reports it with an `error` event. */
  fail(error: Error): void {
    this.failed?.(error);
  }
}

const helloWith = (bases: readonly string[], sessionId = "7"): string =>
  `<hello xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><capabilities>${bases
    .map((b) => `<capability>${b}</capability>`)
    .join("")}</capabilities><session-id>${sessionId}</session-id></hello>${EOM}`;

const BASE10 = "urn:ietf:params:netconf:base:1.0";
const BASE11 = "urn:ietf:params:netconf:base:1.1";

test("the client hello offers both base versions, so the device picks the framing", () => {
  expectTruthy(clientHello().includes(BASE10));
  expectTruthy(clientHello().includes(BASE11));
});

test("a hello with no session-id ends the session, which RFC 6241 8.1 requires", () => {
  expectThrows(() => readHello("<hello><capabilities/></hello>"), NetconfSessionError);
});

test("the framing follows the device: base:1.1 chunked, base:1.0 end-of-message, neither refused", () => {
  expectBe(framingFor({ sessionId: "1", capabilities: [], bases: [BASE10, BASE11] }), "chunked");
  expectBe(framingFor({ sessionId: "1", capabilities: [], bases: [BASE10] }), "eom");
  expectThrows(() => framingFor({ sessionId: "1", capabilities: [], bases: [] }), NetconfSessionError);
});

test("a session opens, settles on chunked, and answers a request matched by message-id", async () => {
  rememberNamespace("ietf-interfaces", "urn:ietf:params:xml:ns:yang:ietf-interfaces");
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10, BASE11]));
  const { session, hello } = await opening;
  expectBe(hello.sessionId, "7");
  const reply = session.request({ operation: "get-config", source: "running" }, untimed());
  // The request went out in chunked framing.
  expectMatch(transport.written[1] ?? "", /^\n#\d+\n/);
  // The chunk size counts bytes, so the reply is framed by the same writer the client uses.
  transport.send(frame('<rpc-reply message-id="1"><data/></rpc-reply>', "chunked"));
  expectMatch(await reply, /message-id="1"/);
});

test("a reply carrying another request's message-id ends the session", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const reply = session.request({ operation: "get" }, untimed());
  transport.send(`<rpc-reply message-id="999"><data/></rpc-reply>${EOM}`);
  await expectRejects(reply, /answered request 1 with another request's message-id/);
});

/**
 * The message-id is text the device chose, so the sentence never quotes it: an id holding a bidi override or kilobytes
 * of text would otherwise land in the editor's refusal as the device's words inside Studio's own sentence.
 */
for (const { name, id } of [
  { name: "a bidi override", id: "7\u202eevil text the device chose" },
  { name: "ten thousand characters", id: "x".repeat(10_000) },
]) {
  test(`a reply to another request whose message-id holds ${name} ends the session without quoting that id`, async () => {
    const transport = new FakeTransport();
    const opening = NetconfSession.open(transport, limits, untimed());
    transport.send(helloWith([BASE10]));
    const { session } = await opening;
    const reply = session.request({ operation: "get" }, untimed()).catch((e: unknown) => e);
    transport.send(`<rpc-reply message-id="${id}"><data/></rpc-reply>${EOM}`);
    const ended = await reply;
    expectTruthy(ended instanceof NetconfSessionError);
    expectBe(ended.message.includes(id), false, "the refusal quoted the device's message-id");
    expectMatch(ended.message, /answered request 1 with another request's message-id/);
  });
}

test("a notification is not a reply, and it is counted rather than mistaken for one", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const reply = session.request({ operation: "get" }, untimed());
  transport.send(
    `<notification xmlns="urn:ietf:params:xml:ns:netconf:notification:1.0"><eventTime/></notification>${EOM}`,
  );
  transport.send(`<rpc-reply message-id="1"><data/></rpc-reply>${EOM}`);
  expectMatch(await reply, /message-id="1"/);
  expectBe(session.notificationCount, 1);
});

/**
 * The same fact for a notification written with a namespace prefix, which is the same element.
 *
 * MEASURED: the detection was `message.includes("<notification")`, so a prefixed notification was
 * taken for a reply carrying no message-id and ENDED THE SESSION, with a sentence about the device.
 * A reader cannot tell "the device is misbehaving" from "this client cannot read the spelling", and
 * the first is what the sentence said.
 *
 * It is a session test and not a reader test on purpose: the previous round asserted that the id
 * reader answers null for a prefixed notification, which was true before the fix as well, so that
 * assertion could not fail. What changed is what the SESSION does with it.
 */
test("a notification written with a prefix is counted, and the session survives it", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const reply = session.request({ operation: "get" }, untimed());
  transport.send(
    '<nc:notification xmlns:nc="urn:ietf:params:xml:ns:netconf:notification:1.0"><nc:eventTime/></nc:notification>' +
      EOM,
  );
  transport.send(`<rpc-reply message-id="1"><data/></rpc-reply>${EOM}`);
  expectMatch(await reply, /message-id="1"/);
  expectBe(session.notificationCount, 1);
});

test("a reply with no message-id and no notification element ends the session", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const reply = session.request({ operation: "get" }, untimed());
  transport.send(`<rpc-reply><data/></rpc-reply>${EOM}`);
  await expectRejects(reply, /no message-id/);
});

test("a framing fault ends the session rather than waiting for the device to close the channel", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10, BASE11]));
  const { session } = await opening;
  const reply = session.request({ operation: "get" }, untimed());
  transport.send("\n#0172\n" + "x".repeat(172) + "\n##\n");
  await expectRejects(reply, /framing/);
});

test("a device that sends no hello within the deadline ends the attempt", async () => {
  const transport = new FakeTransport();
  await expectRejects(
    NetconfSession.open(transport, { ...limits, helloMs: 20 }, untimed()),
    /no hello within the deadline/,
  );
});

test("close sends close-session and then closes the transport, and never kill-session", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const closing = session.close(untimed());
  const sent = transport.written.at(-1) ?? "";
  expectMatch(sent, /<close-session\/>/);
  expectBe(sent.includes("kill-session"), false);
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  // The device closes the channel after its reply, as RFC 6242 section 5 requires.
  transport.drop();
  await closing;
  expectBe(transport.closedByUs, true);
});

test("a device that drops the channel on close-session still leaves the session closed, by us", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const closing = session.close(untimed());
  transport.drop();
  await closing;
  expectBe(transport.closedByUs, true);
});

test("a request after this side closed the session is refused with the sentence for that ending", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const closing = session.close(untimed());
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  transport.drop();
  await closing;
  await expectRejects(session.request({ operation: "get" }, untimed()), /this session was closed/);
});

test("a device that drops the channel fails the request in flight with a sentence", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const reply = session.request({ operation: "get" }, untimed());
  transport.drop();
  await expectRejects(reply, /the device closed this session/);
});

test("the reader port refuses a DOCTYPE, which RFC 6241 3.2 forbids in NETCONF content", () => {
  // The real reader lands with another session (K-10). This fake holds the provider to the shape
  // it will be given, and the DOCTYPE rule is the one the provider depends on rather than hopes for.
  const fake: XmlReaderPort = {
    parse(message) {
      if (/<!DOCTYPE/i.test(message)) throw new XmlReaderError({ kind: "doctype" });
      return { name: "data", attributes: new Map(), children: [], bindings: new Map() };
    },
  };
  expectThrows(() => fake.parse('<!DOCTYPE x [<!ENTITY a "b">]><data/>', READER_LIMITS), XmlReaderError);
  expectBe(fake.parse("<data/>", READER_LIMITS).name, "data");
});

/**
 * Four endings that a reader answers four different ways, held apart by their REASON.
 *
 * MEASURED: all four answered `protocol`, with seven different sentences across nine places. The
 * sentences serve a person reading one and serve nothing that branches on the field, so the four
 * were separated only by prose. They are answered differently: a deadline asks for patience or a
 * longer one; a device offering no base version this client speaks cannot be used at all, which is
 * compatibility rather than misbehaviour; a failure the session does not classify is THIS PROVIDER'S
 * defect and has no business wearing a word that describes the device; and a reply NETCONF does not
 * allow is the device.
 *
 * The last of those is the fourth scope of the error rules: our own defect is never dressed as a
 * fact about the device. A reason code was breaking that rule while every sentence stayed true.
 */
test("a deadline, an incompatibility, our own defect and a device fault end with four reasons", async () => {
  const deadline = new FakeTransport();
  const timedOut = await NetconfSession.open(deadline, { ...limits, helloMs: 20 }, untimed()).catch((e: unknown) => e);
  expectTruthy(timedOut instanceof NetconfSessionError);
  expectBe(timedOut.end.reason, "deadline");

  const mismatch = new FakeTransport();
  const opening = NetconfSession.open(mismatch, limits, untimed());
  mismatch.send(helloWith(["urn:ietf:params:netconf:base:0.9"]));
  const refused = await opening.catch((e: unknown) => e);
  expectTruthy(refused instanceof NetconfSessionError);
  expectBe(refused.end.reason, "incompatible");

  // Our own defect, planted: a failure the session does not classify, here the client hello's write throwing. It
  // reaches the caller as itself, never dressed as a session ending that describes the device.
  const planted = new (class extends FakeTransport {
    override write(text: string): void {
      if (text.includes("<hello")) throw new Error("planted");
      super.write(text);
    }
  })();
  const plantedOpen = NetconfSession.open(planted, limits, untimed());
  planted.send(helloWith([BASE10]));
  const defect = await plantedOpen.catch((e: unknown) => e);
  expectBe(defect instanceof NetconfSessionError, false, "our own defect must not wear a word about the device");
  expectBe((defect as Error).message, "planted");
  expectBe(planted.closedByUs, true);

  // The REQUEST deadline as well as the hello one: they are two paths with one meaning, and a test
  // that held only the first left the second free to drift back. A planted mutation did exactly
  // that and survived until this case existed.
  const slow = new FakeTransport();
  const slowOpen = NetconfSession.open(slow, { ...limits, requestMs: 20 }, untimed());
  slow.send(helloWith([BASE10]));
  const { session: waiting } = await slowOpen;
  const late = await waiting.request({ operation: "get" }, untimed()).catch((e: unknown) => e);
  expectTruthy(late instanceof NetconfSessionError);
  expectBe(late.end.reason, "deadline");

  const bad = new FakeTransport();
  const third = NetconfSession.open(bad, limits, untimed());
  bad.send(helloWith([BASE10]));
  const { session: live } = await third;
  const reply = live.request({ operation: "get" }, untimed());
  bad.send(`<rpc-reply><data/></rpc-reply>${EOM}`);
  const broken = await reply.catch((e: unknown) => e);
  expectTruthy(broken instanceof NetconfSessionError);
  expectBe(broken.end.reason, "protocol");
});

/**
 * A session that ends closes its connection to the device, whichever way it ended.
 *
 * The session owns its transport: nothing above it holds the channel or the SSH client, and
 * `disconnect()` reaches only a session that opened. So the rule is the session's own: a session
 * that ends, or fails to open, closes its connection to the device, once.
 */
const failedOpens: { name: string; open: (transport: FakeTransport) => Promise<unknown>; sentence: RegExp }[] = [
  {
    name: "a hello with no session-id",
    open: (transport) => {
      const opening = NetconfSession.open(transport, limits, untimed());
      transport.send(`<hello xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><capabilities/></hello>${EOM}`);
      return opening;
    },
    sentence: /carried no session-id/,
  },
  {
    name: "a hello offering no base version this client speaks",
    open: (transport) => {
      const opening = NetconfSession.open(transport, limits, untimed());
      transport.send(helloWith(["urn:ietf:params:netconf:base:9.9"]));
      return opening;
    },
    sentence: /offered no NETCONF base version/,
  },
  {
    name: "no hello within the deadline",
    open: (transport) => NetconfSession.open(transport, { ...limits, helloMs: 20 }, untimed()),
    sentence: /no hello within the deadline/,
  },
  {
    // By its own ending and at once, not by the hello deadline: the deadline here is the default
    // 500 ms, and the sentence names what happened rather than what was waited for.
    name: "the channel closed before any hello",
    open: (transport) => {
      const opening = NetconfSession.open(transport, limits, untimed());
      transport.drop();
      return opening;
    },
    sentence: /the device closed this session/,
  },
  {
    name: "a hello and then the channel closed in the same burst",
    open: (transport) => {
      const opening = NetconfSession.open(transport, limits, untimed());
      transport.send(helloWith([BASE10, BASE11]));
      transport.drop();
      return opening;
    },
    sentence: /the device closed this session/,
  },
];
for (const { name, open, sentence } of failedOpens) {
  test(`${name}: the open fails by name and closes its connection to the device, once`, async () => {
    const transport = new FakeTransport();
    const failure = await open(transport).catch((e: unknown) => e);
    expectTruthy(failure instanceof NetconfSessionError, "the open did not fail by name");
    expectMatch(failure.message, sentence);
    expectBe(transport.closes, 1, "the connection to the device was not closed once");
  });
}

/**
 * An ending the transport reports while the session subscribes still fails the open by name.
 *
 * The hello wait is set up after the session has subscribed, so a session that has already ended
 * by then has no ending left to reject the wait with: the wait has to see that it ended.
 */
const subscribedEndings: { name: string; transport: () => FakeTransport; sentence: RegExp }[] = [
  {
    name: "a close reported at subscription",
    transport: () =>
      Object.assign(new FakeTransport(), {
        onClose: (handler: () => void) => handler(),
      }),
    sentence: /the device closed this session/,
  },
  {
    name: "an error reported at subscription",
    transport: () =>
      Object.assign(new FakeTransport(), {
        onError: (handler: (error: Error) => void) => handler(new Error("stream.push() after EOF")),
      }),
    sentence: /the channel to the device failed \(stream\.push\(\) after EOF\)/,
  },
];
for (const { name, transport: make, sentence } of subscribedEndings) {
  test(`${name}: the open fails by name rather than waiting on a session that already ended`, async () => {
    const transport = make();
    const failure = await NetconfSession.open(transport, { ...limits, helloMs: 50 }, untimed()).catch(
      (e: unknown) => e,
    );
    expectTruthy(failure instanceof NetconfSessionError, "the open did not fail by name");
    expectMatch(failure.message, sentence);
    expectBe(transport.closes, 1, "the connection to the device was not closed once");
  });
}

/**
 * A failure inside the open that is not a session ending still ends the session, as our own
 * defect, and reaches the caller as the same error it was.
 */
test("a write that throws during the open fails it with that error and closes the connection once", async () => {
  const failing = new Error("the channel refused the write");
  const transport = Object.assign(new FakeTransport(), {
    write: () => {
      throw failing;
    },
  });
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const failure = await opening.catch((e: unknown) => e);
  expectBe(failure, failing);
  expectBe(transport.closes, 1, "the connection to the device was not closed once");
});

test("a session the device closed right after its hello writes no client hello into the closed channel", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  transport.drop();
  await expectRejects(opening, /the device closed this session/);
  expectEqual(transport.written, []);
});

const endings: { name: string; end: (transport: FakeTransport) => void; sentence: RegExp }[] = [
  { name: "the device closed the channel", end: (t) => t.drop(), sentence: /the device closed this session/ },
  {
    name: "a framing fault",
    end: (t) => t.send("\n#zz\n"),
    sentence: /broke the NETCONF framing rules/,
  },
  {
    name: "a reply with no message-id",
    end: (t) => t.send(frame("<rpc-reply><data/></rpc-reply>", "chunked")),
    sentence: /no message-id/,
  },
  {
    name: "a reply to another request",
    end: (t) => t.send(frame('<rpc-reply message-id="999"><data/></rpc-reply>', "chunked")),
    sentence: /answered request 1 with another request's message-id/,
  },
  {
    name: "the channel failed",
    end: (t) => t.fail(new Error("stream.push() after EOF")),
    sentence: /the channel to the device failed \(stream\.push\(\) after EOF\)/,
  },
];
for (const { name, end, sentence } of endings) {
  test(`${name}: the open session ends by name and closes its connection to the device, once`, async () => {
    const transport = new FakeTransport();
    const opening = NetconfSession.open(transport, limits, untimed());
    transport.send(helloWith([BASE10, BASE11]));
    const { session } = await opening;
    const reply = session.request({ operation: "get" }, untimed()).catch((e: unknown) => e);
    end(transport);
    const failure = await reply;
    expectTruthy(failure instanceof NetconfSessionError, "the request did not fail by name");
    expectMatch(failure.message, sentence);
    expectBe(transport.closes, 1, "the connection to the device was not closed once");
    // The cleanup that follows sends nothing into the ended session and closes nothing twice.
    const written = transport.written.length;
    await session.close(untimed());
    expectBe(transport.written.length, written);
    expectBe(transport.closes, 1, "close() after the end closed the connection again");
    await expectRejects(session.request({ operation: "get" }, untimed()), sentence);
  });
}

test("close sends close-session and then closes the connection to the device exactly once", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const closing = session.close(untimed());
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  transport.drop();
  await closing;
  expectBe(transport.closes, 1);
  await session.close(untimed());
  expectBe(transport.closes, 1);
});

/**
 * Every wait is bounded by the call it serves (`time.ts`): the hello by the opening call, each request by its own. The
 * waits are read on the clock the session is handed and armed through its timer seam, so these cases fire each one by
 * hand and assert on a promise they have already settled.
 */
test("the hello wait and each request's wait are the shorter of the legacy cap and what the call has left, on the clock the session is handed", async () => {
  // The hello: 100 ms left is shorter than the 500 ms cap, and ending there is the call's timeout.
  const short = manualCall(100);
  const shortTransport = new FakeTransport();
  const shortOpen = NetconfSession.open(shortTransport, limits, short.time).catch((e: unknown) => e);
  expectEqual(
    short.timers.map((timer) => timer.ms),
    [100],
  );
  short.timers[0]?.fire();
  const shortFailure = await shortOpen;
  expectTruthy(shortFailure instanceof TimeoutError, "the call's deadline did not answer the call's timeout");
  expectBe(shortTransport.closes, 1);
  expectEqual(shortTransport.written, []);

  // Ten seconds left is longer than the cap, and ending there is the legacy hello deadline.
  const long = manualCall(10_000);
  const longTransport = new FakeTransport();
  const longOpen = NetconfSession.open(longTransport, limits, long.time).catch((e: unknown) => e);
  expectEqual(
    long.timers.map((timer) => timer.ms),
    [500],
  );
  long.timers[0]?.fire();
  const longFailure = await longOpen;
  expectTruthy(longFailure instanceof NetconfSessionError);
  expectBe(longFailure.end.reason, "deadline");

  // A request: its own call's time, never the opening call's.
  const transport = new FakeTransport();
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await opening;
  const written = transport.written.length;
  const byCall = manualCall(50);
  const late = session.request({ operation: "get" }, byCall.time).catch((e: unknown) => e);
  expectEqual(
    byCall.timers.map((timer) => timer.ms),
    [50],
  );
  byCall.timers[0]?.fire();
  expectTruthy((await late) instanceof TimeoutError);
  const byCap = manualCall(10_000);
  const slow = session.request({ operation: "get" }, byCap.time).catch((e: unknown) => e);
  expectEqual(
    byCap.timers.map((timer) => timer.ms),
    [500],
  );
  byCap.timers[0]?.fire();
  const capped = await slow;
  expectTruthy(capped instanceof NetconfSessionError);
  expectBe(capped.end.reason, "deadline");
  expectBe(transport.written.length, written + 2, "each request was written once and nothing after it");

  // A call with no time left answers its timeout before anything is sent, at the open and at a request.
  const spent = manualCall(0);
  const spentFailure = await session.request({ operation: "get" }, spent.time).catch((e: unknown) => e);
  expectTruthy(spentFailure instanceof TimeoutError);
  expectBe(transport.written.length, written + 2, "a request with no time left was sent");
  const spentTransport = new FakeTransport();
  const spentOpen = await NetconfSession.open(spentTransport, limits, manualCall(0).time).catch((e: unknown) => e);
  expectTruthy(spentOpen instanceof TimeoutError);
  expectBe(spentTransport.closes, 1);
  expectEqual(spentTransport.written, []);
});

test("a caller's stop ends a pending request as cancelled and sends nothing after it", async () => {
  // A stop during the hello wait: the open is cancelled and its connection closed, with nothing written.
  const opening = manualCall(10_000);
  const openTransport = new FakeTransport();
  const stoppedOpen = NetconfSession.open(openTransport, limits, opening.time).catch((e: unknown) => e);
  opening.stop();
  expectTruthy((await stoppedOpen) instanceof CancelledError);
  expectBe(openTransport.closes, 1);
  expectEqual(openTransport.written, []);
  expectBe(opening.timers[0]?.armed, false, "the hello wait was left armed");

  // A stop while a reply is awaited.
  const transport = new FakeTransport();
  const open = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await open;
  const call = manualCall(10_000);
  const reply = session.request({ operation: "get" }, call.time).catch((e: unknown) => e);
  const written = transport.written.length;
  call.stop();
  expectTruthy((await reply) instanceof CancelledError);
  expectBe(transport.written.length, written, "something was sent after the stop");
  expectBe(call.timers[0]?.armed, false, "the request's wait was left armed");
  // A call already stopped sends nothing at all.
  const refused = await session.request({ operation: "get" }, call.time).catch((e: unknown) => e);
  expectTruthy(refused instanceof CancelledError);
  expectBe(transport.written.length, written);
});

/**
 * A request whose wait ended (its caller's stop, its call's deadline or the session's own cap) still has its reply on
 * the way, and the device answers it after the next request is sent. That late reply is our own abandoned request
 * answered, not a device fault, so it is discarded by its message-id, exactly once, and the next request is matched by
 * its own.
 */
test("a late reply to a request whose wait ended is discarded by its message-id, and the next request is answered by its own", async () => {
  const transport = new FakeTransport();
  const open = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  const { session } = await open;

  // Request 1 ends by its caller's stop, request 2 by its call's deadline, request 3 by the session's own cap.
  const stopped = manualCall(10_000);
  const first = session.request({ operation: "get" }, stopped.time).catch((e: unknown) => e);
  stopped.stop();
  expectTruthy((await first) instanceof CancelledError);
  const byCall = manualCall(50);
  const second = session.request({ operation: "get" }, byCall.time).catch((e: unknown) => e);
  byCall.timers[0]?.fire();
  expectTruthy((await second) instanceof TimeoutError);
  const byCap = manualCall(10_000);
  const third = session.request({ operation: "get" }, byCap.time).catch((e: unknown) => e);
  byCap.timers[0]?.fire();
  const capped = await third;
  expectTruthy(capped instanceof NetconfSessionError);
  expectBe(capped.end.reason, "deadline");

  // The device answers the three abandoned requests after request 4 is sent, then answers request 4.
  const fourth = session.request({ operation: "get" }, untimed());
  transport.send(`<rpc-reply message-id="1"><data/></rpc-reply>${EOM}`);
  transport.send(`<rpc-reply message-id="2"><data/></rpc-reply>${EOM}`);
  transport.send(`<rpc-reply message-id="3"><data/></rpc-reply>${EOM}`);
  transport.send(`<rpc-reply message-id="4"><data>four</data></rpc-reply>${EOM}`);
  expectMatch(await fourth, /<data>four<\/data>/);
  expectBe(transport.closes, 0, "a late reply to our own abandoned request ended the session");

  // Each abandoned id is discarded once: a second reply carrying it is a reply to no request, and ends the session.
  const fifth = session.request({ operation: "get" }, untimed());
  transport.send(`<rpc-reply message-id="1"><data/></rpc-reply>${EOM}`);
  await expectRejects(fifth, /answered request 5 with another request's message-id/);
  expectBe(transport.closes, 1);
});

/**
 * One request on the wire at a time, and the next one waits its turn rather than being refused. Studio's host reads a
 * NETCONF connection's tree on the editor's session and sends the tree's, the Keys panel's and the console's calls as
 * they come, so a refusal of the second one cost the reader the read they asked for (measured on a served Studio: the
 * console's first read after connecting was refused while the tree's inventory held the session).
 */
async function openedSession(transport: FakeTransport) {
  const opening = NetconfSession.open(transport, limits, untimed());
  transport.send(helloWith([BASE10]));
  return (await opening).session;
}

/** The requests written after the client hello. */
const rpcs = (transport: FakeTransport): string[] => transport.written.filter((text) => text.includes("<rpc "));

test("a request made while another is in flight waits its turn, and each is answered its own reply", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const first = session.request({ operation: "get" }, untimed());
  const second = session.request({ operation: "get-config", source: "running" }, untimed());
  expectBe(rpcs(transport).length, 1, "the second request was sent while the first was in flight");
  transport.send(`<rpc-reply message-id="1"><data>one</data></rpc-reply>${EOM}`);
  expectMatch(await first, /one/);
  expectBe(rpcs(transport).length, 2, "the second request was not sent after the first was answered");
  expectMatch(rpcs(transport)[1] ?? "", /message-id="2"/);
  transport.send(`<rpc-reply message-id="2"><data>two</data></rpc-reply>${EOM}`);
  expectMatch(await second, /two/);
});

test("a request stopped while it waits its turn sends nothing and answers cancelled, and the one after it is sent", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const first = session.request({ operation: "get" }, untimed());
  const call = manualCall(60_000);
  const stopped = session.request({ operation: "get" }, call.time).catch((e: unknown) => e);
  const third = session.request({ operation: "get" }, untimed());
  call.stop();
  expectTruthy((await stopped) instanceof CancelledError);
  transport.send(`<rpc-reply message-id="1"><data/></rpc-reply>${EOM}`);
  await first;
  expectBe(rpcs(transport).length, 2, "the stopped request was sent");
  transport.send(`<rpc-reply message-id="2"><data>third</data></rpc-reply>${EOM}`);
  expectMatch(await third, /third/);
});

test("a request whose call runs out of time while it waits its turn answers timeout and sends nothing", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const first = session.request({ operation: "get" }, untimed());
  const call = manualCall(50);
  const waiting = session.request({ operation: "get" }, call.time).catch((e: unknown) => e);
  call.setNow(1_000_000 + 50);
  for (const timer of call.timers.filter((armed) => armed.armed)) timer.fire();
  expectTruthy((await waiting) instanceof TimeoutError);
  transport.send(`<rpc-reply message-id="1"><data/></rpc-reply>${EOM}`);
  await first;
  expectBe(rpcs(transport).length, 1, "the timed-out request was sent");
});

test("a session that ends answers every request waiting its turn with its ending", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const first = session.request({ operation: "get" }, untimed()).catch((e: unknown) => e);
  const second = session.request({ operation: "get" }, untimed()).catch((e: unknown) => e);
  transport.drop();
  for (const answer of [await first, await second]) {
    expectTruthy(answer instanceof NetconfSessionError);
    expectBe((answer as NetconfSessionError).end.reason, "closed-by-peer");
  }
  expectEqual(rpcs(transport).length, 1);
});

/**
 * Studio's close on the wire, in the order RFC 4254 section 5.3 and RFC 6242 section 5 give it: the close-session, the
 * channel's end as soon as its reply is read, the device's close of the channel, and only then the connection's close.
 *
 * MEASURED against ssh2's own server: the close sent the channel's end and the disconnect in the same millisecond, and
 * when the device's reply and its close of the channel arrived in one burst it sent no end at all. libnetconf2 reads an
 * end followed at once by a disconnect as an error, and logs "Timeout for receiving SSH channel EOF from the client
 * elapsed." for every session Studio closed.
 */
const settledSoon = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** `closing` and whether it has resolved yet, read after the steps the test took. */
function watched(closing: Promise<void>): { readonly closing: Promise<void>; done(): boolean } {
  let done = false;
  const watching = closing.then(() => {
    done = true;
  });
  return { closing: watching, done: () => done };
}

test("close sends the channel's end as soon as the close-session reply is read, and before it closes the connection", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const closing = session.close(untimed());
  expectEqual(transport.events, ["write", "write"]);
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  // In the step that read the reply, not in a later one.
  expectEqual(transport.events, ["write", "write", "end"]);
  transport.drop();
  await closing;
  expectEqual(transport.events, ["write", "write", "end", "close"]);
});

test("a reply and the device's close of the channel arriving in one burst still leave the channel's end sent first", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const closing = session.close(untimed());
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  transport.drop();
  await closing;
  expectEqual(transport.events, ["write", "write", "end", "close"]);
});

test("close keeps the connection until the device closes the channel, then closes it once", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const call = manualCall(10_000);
  const closing = watched(session.close(call.time));
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  await settledSoon();
  expectBe(closing.done(), false, "close resolved before the device closed the channel");
  expectBe(transport.closes, 0, "the connection was closed before the device closed the channel");
  transport.drop();
  await closing.closing;
  expectBe(transport.closes, 1);
  expectBe(
    call.timers.every((timer) => !timer.armed),
    true,
    "a wait was left armed",
  );
});

test("a device that never closes the channel is waited for the shorter of the close cap and what the closing call has left, then the connection is closed", async () => {
  // The cap: ten seconds left is longer than the 300 ms close cap.
  const byCap = new FakeTransport();
  const capped = await openedSession(byCap);
  const long = manualCall(10_000);
  const closingByCap = watched(capped.close(long.time));
  byCap.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  await settledSoon();
  const capWait = long.timers.filter((timer) => timer.armed);
  expectEqual(
    capWait.map((timer) => timer.ms),
    [300],
  );
  expectBe(closingByCap.done(), false);
  capWait[0]?.fire();
  await closingByCap.closing;
  expectBe(byCap.closes, 1);
  expectEqual(byCap.events.slice(-2), ["end", "close"]);

  // The call: 50 ms left after the reply is shorter than the cap.
  const byCall = new FakeTransport();
  const short = await openedSession(byCall);
  const call = manualCall(1_000);
  const closingByCall = watched(short.close(call.time));
  call.setNow(1_000_000 + 950);
  byCall.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  await settledSoon();
  const callWait = call.timers.filter((timer) => timer.armed);
  expectEqual(
    callWait.map((timer) => timer.ms),
    [50],
  );
  callWait[0]?.fire();
  await closingByCall.closing;
  expectBe(byCall.closes, 1);
});

test("the closing call's stop ends the wait for the device's close, and the connection is closed", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const call = manualCall(10_000);
  const closing = watched(session.close(call.time));
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  await settledSoon();
  expectBe(closing.done(), false);
  call.stop();
  await closing.closing;
  expectBe(transport.closes, 1);
  expectBe(
    call.timers.every((timer) => !timer.armed),
    true,
    "the wait was left armed after the stop",
  );
});

test("a close whose call has no time left after the reply closes the connection at once", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const call = manualCall(1_000);
  const closing = session.close(call.time);
  call.setNow(1_000_000 + 1_000);
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  await closing;
  expectEqual(transport.events.slice(-2), ["end", "close"]);
  // The close-session's own wait, and no wait for the device's close.
  expectBe(call.timers.length, 1);
});

test("a close the device completes ends the session as closed by this side", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const closing = session.close(untimed());
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  await settledSoon();
  transport.drop();
  await closing;
  await expectRejects(session.request({ operation: "get" }, untimed()), /^this session was closed$/);
  expectBe(transport.closes, 1);
});

test("a request made after close began is refused as closed by this side, and nothing is written after the channel's end", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const closing = session.close(untimed());
  const late = session.request({ operation: "get" }, untimed()).catch((e: unknown) => e);
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  const refused = await late;
  expectTruthy(refused instanceof NetconfSessionError);
  expectBe(refused.end.reason, "closed-by-us");
  transport.drop();
  await closing;
  expectEqual(transport.events, ["write", "write", "end", "close"]);
  expectBe(rpcs(transport).length, 1, "a request made after the close began was written");
});

test("a session says it ended once it ended, by either side, and not before", async () => {
  const byDevice = new FakeTransport();
  const dropped = await openedSession(byDevice);
  expectBe(dropped.hasEnded, false);
  byDevice.drop();
  expectBe(dropped.hasEnded, true);

  const byUs = new FakeTransport();
  const closed = await openedSession(byUs);
  const closing = closed.close(untimed());
  expectBe(closed.hasEnded, false);
  byUs.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  byUs.drop();
  await closing;
  expectBe(closed.hasEnded, true);
});

test("a second close while the first runs sends nothing more and resolves with it", async () => {
  const transport = new FakeTransport();
  const session = await openedSession(transport);
  const first = session.close(untimed());
  const second = session.close(untimed());
  expectBe(rpcs(transport).length, 1, "the second close sent another close-session");
  transport.send(`<rpc-reply message-id="1"><ok/></rpc-reply>${EOM}`);
  transport.drop();
  await Promise.all([first, second]);
  expectEqual(transport.events, ["write", "write", "end", "close"]);
});

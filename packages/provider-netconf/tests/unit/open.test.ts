/**
 * The composition root: a connection becomes a session or a reader, or fails without leaving anything open.
 *
 * Every port is a fake, the parser included, so the join is held without a device: that the dial is given what the
 * connection says, that the session is opened on the dial's transport, that the reader is opened on that session,
 * that a failure after the session exists closes it, and that every failure leaves as the class its scope calls for,
 * with the device named.
 */
import { test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readConnection } from "../../src/connection-options";
import type { SocketPort, SshConnectOptions, SshPort } from "../../src/dial";
import { fingerprintOf } from "../../src/hostkey";
import { ConnectionError, DatabaseConfigError } from "../../src/kinds";
import { NETCONF_SESSION_LIMITS, openNetconfReader, openNetconfSession } from "../../src/open";
import type { XmlElement, XmlReaderPort } from "../../src/reader-port";
import type { Transport } from "../../src/session";
import { expectBe, expectEqual, expectRejects, expectTruthy } from "../helpers/assertions";
import { PASS_THROUGH_EGRESS } from "../helpers/egress";
import { untimed } from "../helpers/time";

const DEVICE_KEY = Buffer.from("the device's host key");
const PIN = fingerprintOf(DEVICE_KEY);

/** The connection of the lab switch, its private key generated per run. */
function connection(over: Record<string, string | number> = {}) {
  return readConnection({
    connection: { host: "198.51.100.7", user: "ro-key", privateKey: randomUUID(), hostKeyFingerprint: PIN, ...over },
  });
}

interface Seen {
  readonly dialled: { host: string; port: number }[];
  readonly connects: SshConnectOptions[];
  readonly written: string[];
  readonly closed: { count: number };
}

function ports(over: { socketError?: unknown } = {}): { ports: { ssh: SshPort; socket: SocketPort }; seen: Seen } {
  const seen: Seen = { dialled: [], connects: [], written: [], closed: { count: 0 } };
  let onData: ((chunk: string) => void) | null = null;
  let onClose: (() => void) | null = null;
  const SERVER_HELLO =
    '<hello xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><capabilities><capability>urn:ietf:params:netconf:base:1.0</capability></capabilities><session-id>4</session-id></hello>';
  let requests = 0;
  const transport: Transport = {
    write: (text) => {
      seen.written.push(text);
      // The client's hello is not answered: it is the second hello, not a request. Only a request
      // gets a reply, and its message-id has to be the one that was asked, because the session
      // matches on it.
      if (text.includes("<hello")) return;
      requests += 1;
      queueMicrotask(() => onData?.(`<rpc-reply message-id="${requests}"><ok/></rpc-reply>]]>]]>`));
      // A device closes the channel after it answered a close-session, as RFC 6242 section 5 requires.
      if (text.includes("<close-session/>")) queueMicrotask(() => onClose?.());
    },
    onData: (handler) => {
      onData = handler;
      // The device speaks first. Netopeer2 sends its hello as soon as the channel opens, without
      // waiting to be asked, and the session is written to expect that.
      queueMicrotask(() => onData?.(`${SERVER_HELLO}]]>]]>`));
    },
    onClose: (handler) => {
      onClose = handler;
    },
    onError: () => {},
    end: () => {},
    close: () => void (seen.closed.count += 1),
  };
  return {
    seen,
    ports: {
      socket: {
        connect: async (options) => {
          seen.dialled.push({ host: options.host, port: options.port });
          if (over.socketError !== undefined) throw over.socketError;
          return { sock: { socket: true }, destroy: () => {} };
        },
      },
      ssh: {
        connect: (options) => {
          seen.connects.push(options);
          let ready: (() => void) | null = null;
          queueMicrotask(() => {
            if (options.hostVerifier(DEVICE_KEY)) ready?.();
          });
          return {
            onReady: (handler) => {
              ready = handler;
            },
            onError: () => {},
            subsystem: (_name, handler) => handler(null, transport),
            end: () => {},
          };
        },
      },
    },
  };
}

const call = () => ({ egress: PASS_THROUGH_EGRESS, time: untimed() });

function el(name: string, text?: string, children: XmlElement[] = []): XmlElement {
  const base = { name, attributes: new Map<string, string>(), children, bindings: new Map<string, string>() };
  return text === undefined ? base : { ...base, text };
}

const LIBRARY = el("rpc-reply", undefined, [
  el("data", undefined, [
    el("modules-state", undefined, [
      el("module", undefined, [
        el("name", "ietf-interfaces"),
        el("namespace", "urn:x:if"),
        el("conformance-type", "implement"),
      ]),
    ]),
  ]),
]);

/** The parser, a fake: every message reads as the library, or every one is refused. */
const xml = (over: { parseThrows?: boolean } = {}): XmlReaderPort => ({
  parse: () => {
    if (over.parseThrows) throw new Error("the parser refused this message");
    return LIBRARY;
  },
});

test("a connection and a credential become a reader, and the device's facts come back", async () => {
  const { ports: p, seen } = ports();
  const key = randomUUID();
  const { reader } = await openNetconfReader(connection({ privateKey: key }), call(), p, xml());
  expectEqual(seen.dialled, [{ host: "198.51.100.7", port: 830 }]);
  expectBe(seen.connects[0]?.username, "ro-key");
  expectBe(seen.connects[0]?.privateKey, key);
  expectBe(reader.facts.sessionId, "4");
  expectEqual(reader.facts.modules, ["ietf-interfaces"]);
});

test("a failure after the session is open closes the session", async () => {
  const { ports: p, seen } = ports();
  // The parser's own refusal has to be the one that comes out: a close that swallowed it and threw
  // its own error would still "reject", and the test would pass while the cause was lost.
  await expectRejects(
    openNetconfReader(connection(), call(), p, xml({ parseThrows: true })),
    /the parser refused this message/,
  );
  expectTruthy(seen.closed.count >= 1, "the session was left open after the reader failed");
});

test("the published session limits are what the dial and the session run under", async () => {
  const { ports: p, seen } = ports();
  await openNetconfSession(connection(), call(), p);
  // The call has an hour left, so every wait is the session's own cap.
  expectBe(seen.connects[0]?.readyTimeout, NETCONF_SESSION_LIMITS.helloMs);
  expectBe(NETCONF_SESSION_LIMITS.helloMs, 15_000);
  expectBe(NETCONF_SESSION_LIMITS.requestMs, 120_000);
  expectBe(NETCONF_SESSION_LIMITS.closeMs, 1_000);
  expectBe(NETCONF_SESSION_LIMITS.maxMessageBytes, 16_777_216);
  expectBe(NETCONF_SESSION_LIMITS.maxBufferBytes, 33_554_432);
});

/**
 * THE TRANSLATION IS WIRED, which is a different claim from the translation being correct.
 *
 * `failures.test.ts` holds the table itself, and a mutation proved that is not enough: removing
 * the conversion from this composition root killed NO test, because every assertion about it was
 * made by calling the converter directly. So the wiring gets its own test here.
 */
test("a dial failure leaves this function as a ConnectionError that names the address", async () => {
  const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  const { ports: p } = ports({ socketError: refused });
  const caught = await openNetconfSession(connection({ port: 1830 }), call(), p).catch((error: unknown) => error);
  expectTruthy(caught instanceof ConnectionError);
  // The address, because the dial's own sentence carries none, and a reader told only that a dial
  // failed has not been told which device.
  expectBe(caught.message, "198.51.100.7:1830: the device could not be reached (ECONNREFUSED)");
});

test("the agent's door opens a session and reads nothing on it, through the same dial and the same conversion", async () => {
  const { ports: p, seen } = ports();
  const { session, hello } = await openNetconfSession(connection(), call(), p);
  expectEqual(seen.dialled, [{ host: "198.51.100.7", port: 830 }]);
  expectBe(hello.sessionId, "4");
  // The client's hello alone: the library is the agent client's first read, not this door's.
  expectBe(seen.written.length, 1);
  expectTruthy(seen.written[0]?.includes("<hello"));
  await session.close(untimed());
  expectTruthy(seen.written.some((text) => text.includes("<close-session/>")));
});

test("the agent's door refuses a missing address by name and names the address of a dial that fails", async () => {
  let missing: unknown;
  try {
    connection({ host: "" });
  } catch (error) {
    missing = error;
  }
  expectTruthy(missing instanceof DatabaseConfigError);
  const { ports: p } = ports({ socketError: new Error("connect ECONNREFUSED") });
  const caught = await openNetconfSession(connection({ port: 1830 }), call(), p).catch((error: unknown) => error);
  expectTruthy(caught instanceof ConnectionError);
  expectTruthy(caught.message.includes("1830"));
});

/**
 * The dial: what is checked, in what order, and what is never retried.
 *
 * Most cases hold the rules without a network, ssh2 and the socket both being ports: the pin is read before anything is
 * dialled, the call's time before anything is looked up, the address is dialled through the call's egress service,
 * the host key is checked before any credential leaves, and none of them has a second path.
 *
 * The host key cases that say no credential was sent run a real handshake against an in-process ssh2 server on
 * 127.0.0.1 (`tests/helpers/ssh-server.ts`), whose authentication listener records every attempt it is asked, so
 * "nothing was sent" is the server's own record rather than the fake's. Its account's password is generated per run.
 */
import { afterAll, beforeAll, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  classifyConnectThrow,
  ENDED_SENTENCE,
  HANDSHAKE_TIMEOUT_SENTENCE,
  NO_SUBSYSTEM_SENTENCE,
} from "../../src/auth";
import { NETCONF_PORT, readConnection } from "../../src/connection-options";
import {
  DialError,
  type DialConfig,
  type DialServices,
  dialNetconf,
  NETCONF_SUBSYSTEM,
  type SocketPort,
  type SshConnectOptions,
  type SshPort,
} from "../../src/dial";
import { fingerprintOf } from "../../src/hostkey";
import { CancelledError, TimeoutError } from "../../src/kinds";
import { nodeSocketPort, nodeSshPort } from "../../src/node-ports";
import type { Transport } from "../../src/session";
import { expectBe, expectEqual, expectMatch, expectNotBe, expectRejects, expectTruthy } from "../helpers/assertions";
import { PASS_THROUGH_EGRESS, recordingEgress } from "../helpers/egress";
import { type SshFixture, startSshServer } from "../helpers/ssh-server";
import { manualCall, untimed } from "../helpers/time";

const DEVICE_KEY = Buffer.from("the device's host key");
const PIN = fingerprintOf(DEVICE_KEY);

/** What the dial's transport was asked to do, so a test reads what it passed on to the channel's. */
const channelCalls: string[] = [];

const transport: Transport = {
  write: () => {},
  onData: () => {},
  onClose: () => {},
  onError: () => {},
  end: () => void channelCalls.push("end"),
  close: () => void channelCalls.push("close"),
};

interface Recorder {
  readonly dialled: { host: string; port: number; noDelay: true; lookup: unknown }[];
  readonly connects: SshConnectOptions[];
  readonly subsystems: string[];
  /** Teardowns of the ssh client, so a dial that fails without one can be told apart. */
  ended: number;
  /** Sockets destroyed, connected or still connecting. */
  destroyed: number;
}

function ports(
  over: {
    hostKey?: Buffer;
    subsystemError?: unknown;
    connectError?: unknown;
    /**
     * ssh2 reading the connection's credential before it takes the socket, and throwing from
     * `connect()` itself when it cannot: "Cannot parse privateKey" is thrown, not emitted.
     */
    connectThrows?: unknown;
    /** The socket itself refusing, which is what an address with nobody on it does. */
    socketError?: unknown;
    /** A socket whose connect never completes until the dial aborts it. */
    socketHangs?: boolean;
    /** A handshake that never completes: the key is never offered. */
    handshakeHangs?: boolean;
    /** A SECOND library error after the dial has already settled, which a real server sends. */
    lateError?: boolean;
    /**
     * What ssh2 does after the verifier returns false: it raises its own "Host denied
     * (verification failed)" a moment later. Without this the fake cannot show the two outcomes
     * meeting, which is the whole question.
     */
    libraryErrorAfterRefusal?: boolean;
    /** ssh2's `end()` throwing while a client that never finished connecting is torn down. */
    endThrows?: boolean;
  } = {},
): {
  ssh: SshPort;
  socket: SocketPort;
  seen: Recorder;
} {
  const seen: Recorder = { dialled: [], connects: [], subsystems: [], ended: 0, destroyed: 0 };
  const socket: SocketPort = {
    connect: (options, signal) => {
      seen.dialled.push(options);
      if (over.socketError !== undefined) return Promise.reject(over.socketError);
      const handle = { sock: { socket: true }, destroy: () => void (seen.destroyed += 1) };
      if (!over.socketHangs) return Promise.resolve(handle);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          handle.destroy();
          reject(signal.reason);
        });
      });
    },
  };
  const ssh: SshPort = {
    connect: (options) => {
      seen.connects.push(options);
      if (over.connectThrows !== undefined) throw over.connectThrows;
      let ready: (() => void) | null = null;
      let failed: ((error: unknown) => void) | null = null;
      queueMicrotask(() => {
        if (over.handshakeHangs) return;
        if (over.connectError !== undefined) {
          failed?.(over.connectError);
          // A real server keeps going after the first error: ssh2 raised "Connection lost before
          // handshake" on the same client a moment after the deadline had already answered. The
          // fake sends a second one so the handler's behaviour after settling is measurable.
          if (over.lateError) failed?.(new Error("Connection lost before handshake"));
          return;
        }
        // The library offers the host key before it authenticates, which is the order the rule
        // depends on: a refusal here means nothing was sent.
        const accepted = options.hostVerifier(over.hostKey ?? DEVICE_KEY);
        if (accepted) ready?.();
        else if (over.libraryErrorAfterRefusal) failed?.(new Error("Host denied (verification failed)"));
      });
      return {
        onReady: (handler) => {
          ready = handler;
        },
        onError: (handler) => {
          failed = handler;
        },
        subsystem: (name, handler) => {
          seen.subsystems.push(name);
          if (over.subsystemError !== undefined) handler(over.subsystemError, null);
          else handler(null, transport);
        },
        end: () => {
          seen.ended += 1;
          if (over.endThrows) throw new Error("the teardown failed");
        },
      };
    },
  };
  return { ssh, socket, seen };
}

const config = (over: Partial<DialConfig> = {}): DialConfig => ({
  host: "192.0.2.10",
  port: 830,
  username: "ro-key",
  hostKeyFingerprint: PIN,
  privateKey: "a key",
  ...over,
});

const services = (over: Partial<DialServices> = {}): DialServices => ({
  egress: PASS_THROUGH_EGRESS,
  time: untimed(),
  readyMs: 5000,
  ...over,
});

/** The failure a dial rejected with, settled before it is read. */
async function failureOf(dial: Promise<unknown>): Promise<unknown> {
  return await dial.then(
    () => {
      throw new Error("the dial was expected to fail, and it succeeded");
    },
    (error: unknown) => error,
  );
}

/**
 * The number is written out rather than compared against the constant it came from. A mutation
 * replacing `NETCONF_PORT` with a bare 830 survived the earlier version of this test, because the
 * test asserted that the constant equalled itself: it would have passed just as happily if the
 * constant had been 22. IANA registers 830/tcp as `netconf-ssh` and RFC 6242 section 3 names it,
 * so 830 is the fact and the constant is only its name.
 */
test("the default port is 830, the number the standard names, and a connection can override it", async () => {
  const { ssh, socket, seen } = ports();
  const credential = { user: "ro-key", privateKey: "a key", hostKeyFingerprint: PIN };
  const unnamed = readConnection({ connection: { host: "192.0.2.10", ...credential } });
  await dialNetconf(config({ port: unnamed.dial.port }), services(), ssh, socket);
  expectBe(seen.dialled[0]?.port, 830);
  expectBe(NETCONF_PORT, 830);
  expectBe(seen.dialled[0]?.noDelay, true);
  const named = readConnection({ connection: { host: "192.0.2.10", port: 2830, ...credential } });
  await dialNetconf(config({ port: named.dial.port }), services(), ssh, socket);
  expectBe(seen.dialled[1]?.port, 2830);
});

test("the subsystem asked for is netconf and nothing else", async () => {
  const { ssh, socket, seen } = ports();
  await dialNetconf(config(), services(), ssh, socket);
  expectEqual(seen.subsystems, [NETCONF_SUBSYSTEM]);
});

test("an empty pin is refused before anything is dialled", async () => {
  const { ssh, socket, seen } = ports();
  const egress = recordingEgress();
  await expectRejects(dialNetconf(config({ hostKeyFingerprint: "" }), services({ egress }), ssh, socket), DialError);
  expectBe(seen.dialled.length, 0);
  expectBe(seen.connects.length, 0);
  // Read before the egress service is asked anything: an unreadable pin looks nothing up.
  expectEqual(egress.asked, []);
});

/**
 * The address that was checked has to be the address that is dialled, which is the whole reason
 * this provider opens the socket instead of letting the library do it. The lookup the call's egress
 * service answers carries that guarantee, so the socket has to receive it.
 */
test("the egress lookup is handed to the socket, so the checked address is the dialled one", async () => {
  const { ssh, socket, seen } = ports();
  const egress = recordingEgress();
  await dialNetconf(config({ host: "device.example.com" }), services({ egress }), ssh, socket);
  expectEqual(egress.asked, ["device.example.com"]);
  const lookup = seen.dialled[0]?.lookup;
  expectBe(typeof lookup, "function");
  // The lookup the socket was handed is the service's: calling it is a lookup the service answers.
  await new Promise((resolve) => (lookup as (...args: unknown[]) => void)("localhost", {}, resolve));
  expectEqual(egress.looked, ["localhost"]);
});

test("a host key that does not match the pin ends the handshake, and the message names both", async () => {
  const { ssh, socket } = ports({ hostKey: Buffer.from("another host's key") });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  const failure = caught.failure;
  expectBe(failure.kind, "host-key");
  // The two fingerprints are read from fields, not out of the sentence. A test that regexed them
  // out of the message would assert the wording: it would fail on a rewording that changed nothing
  // and pass if the wrong key were reported in the right words. The sentence is checked too, but
  // as a separate requirement below, because the user has to be told both causes.
  expectTruthy(failure.kind === "host-key");
  expectBe(failure.expected, PIN);
  expectBe(failure.seen, fingerprintOf(Buffer.from("another host's key")));
  expectNotBe(failure.expected, failure.seen);
  expectMatch(failure.message, /reinstalled/);
  expectMatch(failure.message, /another host/);
});

/**
 * Returning false from the verifier makes ssh2 raise its own "Host denied (verification failed)",
 * which arrives a moment later. The dial's own record, with both fingerprints, is made inside the
 * verifier before it returns, so it always settles the dial first. That is why this is a fact and
 * not a race.
 */
test("the host key failure carries its fields even when the library raises its own error after it", async () => {
  const { ssh, socket } = ports({
    hostKey: Buffer.from("another host's key"),
    libraryErrorAfterRefusal: true,
  });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  const failure = caught.failure;
  expectBe(failure.kind, "host-key");
  expectTruthy(failure.kind === "host-key");
  expectBe(failure.expected, PIN, "the library's own error must not be the one that settles this");
});

test("a refused host key has no second path: the session is never reached", async () => {
  const { ssh, socket, seen } = ports({ hostKey: Buffer.from("another host's key") });
  await expectRejects(dialNetconf(config(), services(), ssh, socket), DialError);
  // The socket was dialled, the key was offered, and the subsystem was never asked for.
  expectBe(seen.dialled.length, 1);
  expectEqual(seen.subsystems, []);
});

test("a refused login carries one sentence and no detail", async () => {
  // ssh2 sets `level` on its own refusal of every authentication method; the text is what it
  // writes, and the package reads the level.
  const refusal = Object.assign(new Error("All configured authentication methods failed"), {
    level: "client-authentication",
  });
  const { ssh, socket } = ports({ connectError: refusal });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  expectBe(caught.failure.kind, "refused");
  expectBe(caught.failure.message, "authentication failed");
});

test("a key that cannot be opened is a configuration error, not an authentication failure", async () => {
  const { ssh, socket } = ports({
    connectThrows: new Error("Cannot parse privateKey: OpenSSH key integrity check failed -- bad passphrase?"),
  });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  expectBe(caught.failure.kind, "configuration");
});

test("a key ssh2 cannot read is a configuration error with its own sentence, and the session is never reached", async () => {
  const { ssh, socket, seen } = ports({ connectThrows: new Error("Cannot parse privateKey: Unsupported key format") });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError, "the dial did not fail by name");
  expectBe(caught.failure.kind, "configuration");
  expectBe(caught.failure.message, "this private key cannot be read: check that the whole file was pasted");
  expectEqual(seen.subsystems, []);
  // The socket dialled for that client is destroyed as the dial reports it.
  await Promise.resolve();
  expectBe(seen.destroyed, 1);
});

test("a device with no netconf subsystem is refused with a sentence that says so", async () => {
  const { ssh, socket } = ports({ subsystemError: null });
  await expectRejects(dialNetconf(config(), services(), ssh, socket), /offers no netconf subsystem/);
  // The device's own reason for refusing the channel is never the sentence.
  const peer = ports({ subsystemError: new Error("a reason the device wrote") });
  const caught = await failureOf(dialNetconf(config(), services(), peer.ssh, peer.socket));
  expectTruthy(caught instanceof DialError);
  expectBe(caught.message, NO_SUBSYSTEM_SENTENCE);
});

test("the credential reaches ssh2 only as the connection supplied it", async () => {
  const { ssh, socket, seen } = ports();
  const passphrase = randomUUID();
  await dialNetconf(config({ privateKey: "a key", passphrase }), services(), ssh, socket);
  expectBe(seen.connects[0]?.privateKey, "a key");
  expectBe(seen.connects[0]?.passphrase, passphrase);
  expectBe(seen.connects[0]?.password, undefined);
});

/**
 * Two configuration failures that are fixed in two different boxes must not answer one reason.
 *
 * MEASURED: both answered `key-unreadable`, the connection's private key and the device's host key
 * fingerprint alike. Their sentences differed, which helps a person reading the sentence and does
 * nothing for anything branching on the field, and a field that exists to be branched on has to
 * separate what the sentences separate.
 */
test("an unreadable fingerprint and an unreadable private key answer different reasons", async () => {
  const { ssh, socket } = ports();
  const caught = await failureOf(dialNetconf(config({ hostKeyFingerprint: "MD5:aa:bb" }), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  const failure = caught.failure;
  expectBe(failure.kind, "configuration");
  expectTruthy(failure.kind === "configuration");
  expectBe(failure.reason, "pin-unreadable");
  // The other one, from the same union, read off the classifier ssh2's throw at connect() goes through.
  const key = classifyConnectThrow(new Error("Cannot parse privateKey: unsupported format"));
  expectTruthy(key !== null && key.kind === "configuration");
  expectBe(key.reason, "key-unreadable");
  expectNotBe(failure.reason, key.reason);
});

/**
 * THE SOCKET'S OWN FAILURE IS A DIAL FAILURE.
 *
 * MEASURED through the real route on the legacy registration commit: an address with nobody on it
 * answered HTTP 500 `INTERNAL_ERROR`, logged "Unhandled error", carrying `connect ECONNREFUSED
 * 127.0.0.1:9`, while a port that listens and says nothing answered 503 on the same provider. The
 * socket's failure is the device that could not be reached, with the runtime's code.
 */
test("a socket that refuses leaves as a transport dial failure, not as a raw error", async () => {
  const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), { code: "ECONNREFUSED" });
  const { ssh, socket, seen } = ports({ socketError: refused });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  expectBe(caught.failure.kind, "transport");
  expectMatch(caught.failure.message, /ECONNREFUSED/);
  // The control: it failed at the socket, so the library was never asked to connect at all.
  expectEqual(seen.connects, []);
});

/**
 * A FAILED DIAL TEARS ITSELF DOWN, and the measurement behind it is a crash rather than a leak.
 *
 * On a port that listens and never speaks, the deadline answered correctly and ssh2 then raised
 * "Connection lost before handshake" on the same client. Nothing was left to receive it, so it
 * surfaced as an unhandled error out of the library, after the user had already been told the
 * truth. Two things fix it together and both are asserted here: the client is ended, and the error
 * handler stays attached, so a second delivery is ignored instead of having nowhere to go.
 */
test("a dial that fails ends its client, and a second error after that changes nothing", async () => {
  const { ssh, socket, seen } = ports({
    connectError: new Error("Timed out while waiting for handshake"),
    lateError: true,
  });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  expectBe(caught.failure.kind, "transport");
  // The teardown runs in a microtask queued before the rejection, so it has run by now.
  expectBe(seen.ended, 1, "the client was ended, so the socket is not left open");
  expectBe(seen.destroyed, 1);
});

test("a teardown that throws is not a second failure: the dial reports the first one, and nothing escapes", async () => {
  // The teardown runs in a microtask, where a throw would be an uncaught exception in the server.
  const { ssh, socket, seen } = ports({
    connectError: new Error("Timed out while waiting for handshake"),
    endThrows: true,
  });
  const caught = await failureOf(dialNetconf(config(), services(), ssh, socket));
  expectTruthy(caught instanceof DialError);
  expectBe(caught.failure.kind, "transport");
  expectBe(seen.ended, 1);
  expectBe(seen.destroyed, 1, "the socket was destroyed after the teardown threw");
});

let deviceA: SshFixture;
let deviceB: SshFixture;
const account = { username: "ro-pass", password: randomUUID() };

beforeAll(async () => {
  deviceA = await startSshServer(account);
  deviceB = await startSshServer(account);
});

afterAll(() => {
  deviceA.close();
  deviceB.close();
});

/** A dial of the real node ports to one of the in-process devices, with the account's password. */
function realDial(device: SshFixture, pin: string): Promise<Transport> {
  return dialNetconf(
    {
      host: "127.0.0.1",
      port: device.port,
      username: account.username,
      password: account.password,
      hostKeyFingerprint: pin,
    },
    services({ readyMs: 10_000 }),
    nodeSshPort,
    nodeSocketPort,
  );
}

/**
 * RFC 6242 section 6: the client verifies the server's identity before any password is sent. The
 * server here records every authentication attempt it is asked, so an empty record is the device's
 * own statement that no credential reached it.
 */
test("a host key that does not match the declared fingerprint is refused before any credential", async () => {
  const before = deviceB.attempts.length;
  const caught = await failureOf(realDial(deviceB, deviceA.fingerprint));
  expectTruthy(caught instanceof DialError);
  expectTruthy(caught.failure.kind === "host-key");
  expectBe(caught.failure.expected, deviceA.fingerprint);
  expectBe(caught.failure.seen, deviceB.fingerprint);
  expectEqual(deviceB.attempts.slice(before), []);
  expectEqual(deviceB.subsystems, []);
});

test("every dial asks its own verifier, so a second dial to another key sends no credential", async () => {
  // The device the pin names: the handshake completes and the account's password is sent.
  const first = await realDial(deviceA, deviceA.fingerprint);
  expectTruthy(deviceA.attempts.includes("password"));
  first.close();
  // The same pin dialled to another device: refused on its key, and nothing sent there.
  const before = deviceB.attempts.length;
  const caught = await failureOf(realDial(deviceB, deviceA.fingerprint));
  expectTruthy(caught instanceof DialError && caught.failure.kind === "host-key");
  expectEqual(deviceB.attempts.slice(before), []);
  // Each dial is handed a verifier of its own, never one shared across connections.
  const { ssh, socket, seen } = ports();
  await dialNetconf(config(), services(), ssh, socket);
  await dialNetconf(config(), services(), ssh, socket);
  expectNotBe(seen.connects[0]?.hostVerifier, seen.connects[1]?.hostVerifier);
});

test("the options handed to ssh2 are the closed set and nothing else", async () => {
  const keyed = ports();
  const passphrase = randomUUID();
  await dialNetconf(config({ passphrase }), services(), keyed.ssh, keyed.socket);
  expectEqual(Object.keys(keyed.seen.connects[0] ?? {}).sort(), [
    "hostVerifier",
    "passphrase",
    "privateKey",
    "readyTimeout",
    "sock",
    "username",
  ]);
  const password = randomUUID();
  const passworded = ports();
  await dialNetconf(config({ privateKey: undefined, password }), services(), passworded.ssh, passworded.socket);
  expectEqual(Object.keys(passworded.seen.connects[0] ?? {}).sort(), [
    "hostVerifier",
    "password",
    "readyTimeout",
    "sock",
    "username",
  ]);
  // The socket handed over is the one the socket port connected, and nothing ssh2 would dial itself.
  expectEqual(passworded.seen.connects[0]?.sock, { socket: true });
});

/**
 * A library error that carries no `level` is no failure ssh2 decided itself, whatever its words, so
 * it is the one fixed sentence and none of its text is kept.
 */
test("an open that ends before the key exchange answers the fixed sentence, whatever the peer sent", async () => {
  const texts = [
    "All configured authentication methods failed",
    "Host denied (verification failed)",
    "a text the peer chose \u202e",
  ];
  const failures = await Promise.all(
    texts.map((text) => {
      const { ssh, socket } = ports({ connectError: Object.assign(new Error(text), { code: 2 }) });
      return failureOf(dialNetconf(config(), services(), ssh, socket));
    }),
  );
  for (const [at, caught] of failures.entries()) {
    const text = texts[at] ?? "";
    expectTruthy(caught instanceof DialError, `${text}: the dial did not fail by name`);
    expectBe(caught.failure.kind, "transport");
    expectBe(caught.failure.message, ENDED_SENTENCE);
    expectBe(caught.message.includes(text), false);
  }
});

test("a refused credential is told apart by the library's level, never by text", async () => {
  const byLevel = ports({
    connectError: Object.assign(new Error("any words at all"), { level: "client-authentication" }),
  });
  const refused = await failureOf(dialNetconf(config(), services(), byLevel.ssh, byLevel.socket));
  expectTruthy(refused instanceof DialError);
  expectBe(refused.failure.kind, "refused");
  expectBe(refused.message, "authentication failed");
  const byText = ports({ connectError: new Error("All configured authentication methods failed") });
  const ended = await failureOf(dialNetconf(config(), services(), byText.ssh, byText.socket));
  expectTruthy(ended instanceof DialError);
  expectBe(ended.failure.kind, "transport");
  // ssh2's own handshake timeout carries its level too, and is the handshake's timeout.
  const late = ports({ connectError: Object.assign(new Error("whatever"), { level: "client-timeout" }) });
  const timedOut = await failureOf(dialNetconf(config(), services(), late.ssh, late.socket));
  expectTruthy(timedOut instanceof DialError);
  expectBe(timedOut.failure.kind, "timeout");
});

test("the dial's wait is the shorter of fifteen seconds and what the call has left", async () => {
  // Two seconds left: the call's deadline decides, and ssh2 is handed the same wait.
  const short = manualCall(2_000);
  const hung = ports({ handshakeHangs: true });
  const byCall = failureOf(
    dialNetconf(config(), services({ time: short.time, readyMs: 15_000 }), hung.ssh, hung.socket),
  );
  await Promise.resolve();
  expectEqual(
    short.timers.map((timer) => timer.ms),
    [2_000],
  );
  expectBe(hung.seen.connects[0]?.readyTimeout, 2_000);
  short.timers[0]?.fire();
  expectTruthy((await byCall) instanceof TimeoutError, "the call's deadline did not answer the call's timeout");
  // A minute left: the cap decides, and ending there is the handshake's own timeout.
  const long = manualCall(60_000);
  const slow = ports({ handshakeHangs: true });
  const byCap = failureOf(dialNetconf(config(), services({ time: long.time, readyMs: 15_000 }), slow.ssh, slow.socket));
  await Promise.resolve();
  expectEqual(
    long.timers.map((timer) => timer.ms),
    [15_000],
  );
  long.timers[0]?.fire();
  const capped = await byCap;
  expectTruthy(capped instanceof DialError);
  expectBe(capped.failure.kind, "timeout");
  expectBe(capped.message, HANDSHAKE_TIMEOUT_SENTENCE);
  // No time left: answered before the egress service is asked anything.
  const egress = recordingEgress();
  const none = ports();
  const spent = await failureOf(
    dialNetconf(config(), services({ egress, time: manualCall(0).time }), none.ssh, none.socket),
  );
  expectTruthy(spent instanceof TimeoutError);
  expectEqual(egress.asked, []);
  expectBe(none.seen.dialled.length, 0);
});

test("a caller's stop during the dial destroys the socket and answers cancelled", async () => {
  // While the socket connects.
  const connecting = manualCall(60_000);
  const hung = ports({ socketHangs: true });
  const first = failureOf(dialNetconf(config(), services({ time: connecting.time }), hung.ssh, hung.socket));
  connecting.stop();
  expectTruthy((await first) instanceof CancelledError);
  expectBe(hung.seen.destroyed, 1);
  expectEqual(hung.seen.connects, []);
  // While the handshake runs: the client is ended and the socket destroyed.
  const handshaking = manualCall(60_000);
  const slow = ports({ handshakeHangs: true });
  const second = failureOf(dialNetconf(config(), services({ time: handshaking.time }), slow.ssh, slow.socket));
  await Promise.resolve();
  expectBe(slow.seen.connects.length, 1);
  handshaking.stop();
  expectTruthy((await second) instanceof CancelledError);
  expectBe(slow.seen.ended, 1);
  expectBe(slow.seen.destroyed, 1);
  expectBe(handshaking.timers[0]?.armed, false, "the dial's wait was left armed");
});

test("a dial its call's deadline or its caller ends names the open, never a read", async () => {
  const late = manualCall(2_000);
  const hung = ports({ handshakeHangs: true });
  const byDeadline = failureOf(dialNetconf(config(), services({ time: late.time }), hung.ssh, hung.socket));
  await Promise.resolve();
  late.timers[0]?.fire();
  const timedOut = await byDeadline;
  expectTruthy(timedOut instanceof TimeoutError);
  expectBe(
    timedOut.message,
    "The call reached its deadline, so the NETCONF open stopped there and nothing more was sent.",
  );
  const stopped = manualCall(60_000);
  const slow = ports({ handshakeHangs: true });
  const byCaller = failureOf(dialNetconf(config(), services({ time: stopped.time }), slow.ssh, slow.socket));
  await Promise.resolve();
  stopped.stop();
  const cancelled = await byCaller;
  expectTruthy(cancelled instanceof CancelledError);
  expectBe(
    cancelled.message,
    "The caller stopped the call, so the NETCONF open stopped there and nothing more was sent.",
  );
  // A call with no time left at all is the open's too.
  const spent = await failureOf(dialNetconf(config(), services({ time: manualCall(0).time }), hung.ssh, hung.socket));
  expectTruthy(spent instanceof TimeoutError);
  expectBe(spent.message, timedOut.message);
});

test("a re-key whose key no longer matches the pin ends the session with the host key sentence", async () => {
  const { ssh, socket, seen } = ports();
  const opened = await dialNetconf(config(), services(), ssh, socket);
  const failures: Error[] = [];
  opened.onError((error) => failures.push(error));
  // ssh2 asks the same verifier again when the keys are renewed; another key is refused there too.
  const renewed = Buffer.from("another host's key");
  expectBe(seen.connects[0]?.hostVerifier(renewed), false);
  expectEqual(
    failures.map((error) => error.message),
    [
      `the device presented host key ${fingerprintOf(renewed)} when the session renewed its keys, ` +
        `and this connection is pinned to ${PIN}`,
    ],
  );
  // The pinned key still passes a re-key.
  expectBe(seen.connects[0]?.hostVerifier(DEVICE_KEY), true);
  expectBe(failures.length, 1);
});

test("the transport the dial hands over passes end to the channel's transport", async () => {
  const { ssh, socket } = ports();
  const opened = await dialNetconf(config(), services(), ssh, socket);
  channelCalls.length = 0;
  opened.end();
  expectEqual(channelCalls, ["end"]);
  opened.close();
  expectEqual(channelCalls, ["end", "close"]);
});

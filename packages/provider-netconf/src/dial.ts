/**
 * The socket this provider hands to ssh2, and the checks it passes on the way out (issue #1724, requirements NC-S2,
 * NC-S3, Y-S5).
 *
 * The package dials the socket itself and gives ssh2 the connected socket through its `sock` option, rather than
 * letting the library resolve and connect: the socket dials through the lookup the call's egress service answered for
 * its host (`egress.ts`), so the address Studio's rule checked is the address connected, and ssh2, handed a socket,
 * opens none and resolves no name of its own (measured with ssh2 1.17.0: with `sock` given, the library called
 * `net.Socket.prototype.connect` and `dns.lookup` zero times over a handshake, an authentication and a subsystem read).
 *
 * THE ORDER IS THE RULE. The pin is read before anything is dialled, the call's time is read before anything is
 * looked up, the address is checked before it is connected, the host key is checked before any credential leaves,
 * and a failure at any of them is final. Y-S5: a security failure is never retried another way, so there is no
 * fallback path in this function, by construction rather than by discipline.
 *
 * THE HOST KEY. ssh2 calls the verifier with the key of the key exchange's reply, verifies the exchange hash's
 * signature with that same key, and only a completed handshake requests `ssh-userauth`, so a verifier that answers
 * false ends the handshake before any authentication packet (measured: the server saw no authentication request).
 * Every dial builds its own verifier over its own pin, so a decision about one connection's key is never acted on
 * from another, and a re-key asks the same verifier again: a key that no longer matches is refused there too, and the
 * session the transport was handed to ends with the host key sentence naming both fingerprints.
 *
 * THE OPTIONS ARE A CLOSED SET (`SshConnectOptions`): the socket, the account, the handshake's wait, the verifier, and
 * the password, the key and its passphrase where the connection gave them; the node port adds `tryKeyboard: false`.
 * No agent, no agent forwarding, no host-based authentication: the connection's own credential is the only one
 * offered, so nothing on the machine running Studio can be substituted for it.
 *
 * THE TIME. The whole dial, the socket's connect, the handshake and the subsystem's open, waits the shorter of
 * `readyMs` (the legacy 15 seconds) and what the call has left, on the call's clock and timer seam (`time.ts`), and the
 * call's signal ends it: a call's deadline answers the call's timeout, its caller's stop cancelled, and the cap the
 * handshake's own timeout. ssh2 is handed the same wait as its `readyTimeout`; its timer starts when the socket is
 * handed over, after this one, so it never ends a dial first.
 *
 * MEASURED 2026-10-13 against the pinned fixture: ssh2 accepts a socket it did not open, and a NETCONF session over it
 * behaves identically; `noDelay` matters: without it a small request took 44.4 ms against 3.1 ms with it, on Node.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import {
  classifyConnectThrow,
  classifyLibraryError,
  HANDSHAKE_TIMEOUT_SENTENCE,
  type LoginFailure,
  NO_SUBSYSTEM_SENTENCE,
  unreachable,
} from "./auth";
import { type EgressLookup, egressLookup, isEgressRefusal } from "./egress";
import { checkHostKey, readPin, rekeyMismatchSentence } from "./hostkey";
import { TimeoutError } from "./kinds";
import type { Transport } from "./session";
import { type CallTime, callDeadlineSentence, stoppedError, waitFor } from "./time";

/** The subsystem name. A device that offers no such subsystem is not a NETCONF server. */
export const NETCONF_SUBSYSTEM = "netconf";

export interface DialConfig {
  /** The host exactly as the socket is handed it, an IPv6 literal without brackets. */
  readonly host: string;
  readonly port: number;
  readonly username: string;
  /** The device's host key fingerprint. Required: this provider never trusts on first sight. */
  readonly hostKeyFingerprint: string;
  readonly password?: string;
  readonly privateKey?: string;
  readonly passphrase?: string;
}

/** The call's services the dial runs on: its egress service, its time, and the handshake's own cap. */
export interface DialServices {
  readonly egress: SocketEgress | undefined;
  readonly time: CallTime;
  /** Milliseconds the dial may take at most, when the call has longer left. */
  readonly readyMs: number;
}

/**
 * The library calls this file makes, as an interface, so that every rule can be tested without a network and without
 * ssh2. `node-ports.ts` is the real one.
 */
export interface SshPort {
  connect(options: SshConnectOptions): SshSession;
}

/** The closed set of options handed to ssh2's `connect`. */
export interface SshConnectOptions {
  readonly sock: unknown;
  readonly username: string;
  readonly readyTimeout: number;
  readonly password?: string;
  readonly privateKey?: string;
  readonly passphrase?: string;
  hostVerifier(hostKey: Buffer): boolean;
}

export interface SshSession {
  onReady(handler: () => void): void;
  onError(handler: (error: unknown) => void): void;
  subsystem(name: string, handler: (error: unknown, transport: Transport | null) => void): void;
  end(): void;
}

/** A connected socket, as the socket port answers it, and the way to destroy it. */
export interface ConnectedSocket {
  readonly sock: unknown;
  destroy(): void;
}

export interface SocketPort {
  /**
   * Opens a TCP socket through `lookup`, with Nagle off, so the address dialled is the address the egress service
   * checked. `signal` aborts the connect: the socket is destroyed and the promise rejects.
   */
  connect(
    options: { host: string; port: number; noDelay: true; lookup: EgressLookup },
    signal: AbortSignal,
  ): Promise<ConnectedSocket>;
}

export class DialError extends Error {
  readonly failure: LoginFailure;
  constructor(failure: LoginFailure) {
    super(failure.message);
    this.name = "DialError";
    this.failure = failure;
  }
}

/** A transport handed to the session, and the way the dial reports a re-key's refused host key to it. */
interface RekeyWatch {
  readonly transport: Transport;
  fail(error: Error): void;
}

/**
 * `transport` as the session receives it, with the dial able to fail it: the session's handler of the transport's
 * failures is also the one a re-key's host key refusal is reported to, and a refusal made before the session
 * subscribed is kept and handed over once it does, as the node port keeps an early channel failure.
 */
function watchRekey(transport: Transport): RekeyWatch {
  let handler: ((error: Error) => void) | null = null;
  let early: Error | null = null;
  return {
    transport: {
      write: (text) => transport.write(text),
      onData: (on) => transport.onData(on),
      onClose: (on) => transport.onClose(on),
      onError: (on) => {
        handler = on;
        transport.onError(on);
        const kept = early;
        if (kept !== null) queueMicrotask(() => on(kept));
      },
      end: () => transport.end(),
      close: () => transport.close(),
    },
    fail: (error) => {
      if (handler !== null) handler(error);
      else early ??= error;
    },
  };
}

/**
 * Opens one NETCONF session's transport.
 *
 * @throws {DialError} For a pin that cannot be read, before anything is looked up.
 * @throws {TimeoutError | CancelledError} When the call has no time left or was stopped, before anything is looked up.
 * @throws {DatabaseConfigError} When the call carries no egress service, before any socket.
 * @throws The egress service's own refusal, as the very object, before any socket or before any SSH byte.
 * @returns A promise that rejects with a `DialError` for every failure the dial observed, with the call's timeout or
 *   cancel for a stop, and with the egress service's refusal as itself.
 */
export async function dialNetconf(
  config: DialConfig,
  services: DialServices,
  ssh: SshPort,
  socket: SocketPort,
): Promise<Transport> {
  const pin = readPin(config.hostKeyFingerprint);
  // `pin-unreadable` and not `key-unreadable`: this is the device's fingerprint, not the
  // connection's private key, and the two are fixed in different boxes.
  if (!pin.ok) throw new DialError({ kind: "configuration", reason: "pin-unreadable", message: pin.message });
  const { time } = services;
  const wait = waitFor(services.readyMs, time, "open");
  const lookup = egressLookup(services.egress, config.host);

  return await new Promise<Transport>((resolve, reject) => {
    let settled = false;
    let client: SshSession | undefined;
    let connected: ConnectedSocket | undefined;
    /** The session's handler of the transport's failures, once the dial has handed the transport over. */
    let opened: RekeyWatch | undefined;
    const connecting = new AbortController();
    let disarm = (): void => {};
    let onStop = (): void => {};
    const finish = (error: unknown): void => {
      if (settled) return;
      settled = true;
      disarm();
      time.signal.removeEventListener("abort", onStop);
      connecting.abort(error);
      // The dial is torn down before the caller is told, and the order matters: a dial that rejects without ending
      // the client leaves the socket open until the peer or the OS closes it, and on a port that listens and says
      // nothing that is forever. `end()` runs in a microtask rather than inline because this is also called from
      // inside ssh2's `hostVerifier`, which has not returned yet; ending the client underneath it is a reentrant call
      // into the library. It is wrapped because tearing down a client that never finished connecting is allowed to
      // throw, and that throw is not the failure the user is being told about. The socket is destroyed after it.
      queueMicrotask(() => {
        try {
          client?.end();
        } catch {
          /* the dial already failed; a teardown error is not a second fact about the device */
        }
        connected?.destroy();
      });
      reject(error);
    };
    const failWith = (failure: LoginFailure): void => finish(new DialError(failure));
    disarm = time.schedule(wait.ms, () =>
      wait.byCall
        ? finish(new TimeoutError(callDeadlineSentence("open")))
        : failWith({ kind: "timeout", message: HANDSHAKE_TIMEOUT_SENTENCE }),
    );
    onStop = () => finish(stoppedError(time, "open"));
    time.signal.addEventListener("abort", onStop, { once: true });

    const handshake = (sock: unknown): void => {
      const options: SshConnectOptions = {
        sock,
        username: config.username,
        readyTimeout: wait.ms,
        ...(config.password === undefined ? {} : { password: config.password }),
        ...(config.privateKey === undefined ? {} : { privateKey: config.privateKey }),
        ...(config.passphrase === undefined ? {} : { passphrase: config.passphrase }),
        hostVerifier: (hostKey: Buffer): boolean => {
          const mismatch = checkHostKey(hostKey, pin.pin);
          if (mismatch === null) return true;
          // A re-key of a session already handed over: the session is told, with both fingerprints, before ssh2 ends
          // the connection, so it ends with the host key sentence rather than as a device that closed it.
          if (opened !== undefined) {
            opened.fail(new Error(rekeyMismatchSentence(mismatch)));
            return false;
          }
          // Refusing here stops the handshake before any user authentication packet, which is what RFC 6242 section 6
          // asks for: the identity is verified before anything is sent. The failure is this dial's own record, with
          // both fingerprints, made before the verifier returns: the library's own "Host denied" that follows, and any
          // text a peer sends, can only arrive after it, and the dial has settled by then.
          failWith({ kind: "host-key", message: mismatch.message, expected: mismatch.expected, seen: mismatch.seen });
          return false;
        },
      };
      // ssh2 reads the connection's private key and its options inside `connect()` and throws when it cannot, before
      // it takes the socket and before any packet is read, so that throw, and only it, is sorted by ssh2's own words
      // and its own plain Error (`classifyConnectThrow`). Anything else it throws is raised as itself.
      let session: SshSession;
      try {
        session = client = ssh.connect(options);
      } catch (error) {
        const failure = classifyConnectThrow(error);
        if (failure === null) finish(error);
        else failWith(failure);
        return;
      }
      session.onError((error) => failWith(classifyLibraryError(error)));
      session.onReady(() => {
        session.subsystem(NETCONF_SUBSYSTEM, (error, transport) => {
          if (error || transport === null) {
            failWith({ kind: "transport", message: NO_SUBSYSTEM_SENTENCE });
            return;
          }
          if (settled) {
            transport.close();
            return;
          }
          settled = true;
          disarm();
          time.signal.removeEventListener("abort", onStop);
          opened = watchRekey(transport);
          resolve(opened.transport);
        });
      });
    };

    socket.connect({ host: config.host, port: config.port, noDelay: true, lookup }, connecting.signal).then(
      (handle) => {
        connected = handle;
        // A dial that ended while the socket connected destroys it here: its teardown ran before it existed.
        if (settled) {
          handle.destroy();
          return;
        }
        handshake(handle.sock);
      },
      (error: unknown) => {
        if (settled) return;
        // The egress service's refusal of the address it resolved is Studio's answer, passed on as itself.
        if (isEgressRefusal(error)) finish(error);
        else failWith(unreachable(error));
      },
    );
  });
}

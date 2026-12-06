/**
 * The one socket a read opens, and the only module of this package that imports `node:net` or `node:tls`.
 *
 * EVERY DIAL GOES THROUGH THE CALL'S EGRESS SERVICE, AND THIS MODULE WRITES NO ADDRESS CHECK OF ITS OWN. The dial asks
 * the service's lookup source (`Endpoint.lookup`, which the record builds from `ctx.socketEgress.lookup`) for the
 * lookup of the host it dials, exactly as it dials it, before any socket exists: the service throws its refusal for an
 * address literal its rule refuses, since a literal never reaches a lookup, and otherwise answers the lookup the socket
 * dials through, which checks every address the socket is handed. Without a service the dial is refused by name before
 * any socket. The rule is Studio's: for a package it always refuses link-local, the safer end the legacy dial
 * defaulted to, which also refuses a device that lost its DHCP lease and self-assigned a 169.254 address (issue #1723
 * MB-S8 leaves that cost open). Through an SSH tunnel `host` is the local forward Studio opened, so the rule is checked
 * against that address.
 *
 * A REFUSAL OF THE SERVICE IS PASSED ON AS THE VERY OBJECT. Studio answers it from its own record, by identity. Thrown
 * by `lookup(host)` it rejects the dial as it is; handed to the socket by the answered lookup it is recorded, and the
 * socket's error is told apart by identity, never by its shape: core's refusal carries a string `code` of its own, which
 * the socket boundary would otherwise word as an unreachable device. The one error the lookup hands on that is not the
 * service's is the resolver's own (`syscall === "getaddrinfo"`, which `dns.lookup` sets on every failure and Bun sets
 * too): a name no resolver answers is a device that could not be reached, and it is worded so.
 */
import { connect as netConnect, type LookupFunction, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { type TlsMaterial, tlsConnectOptions } from "@libredb/provider-sdk/net";
import { DIAL_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from "./constants";
import { ModbusConfigError, ModbusConnectionError, ModbusError } from "./errors";
import { expectationOf } from "./pdu";
import type { Wire } from "./session";
import { assertOutboundAllowed } from "./valve";
import {
  createFrameReader,
  matchToRequest,
  ModbusFramingError,
  type Exchange,
  type Expectation,
  type InboundFrame,
  type Match,
} from "./framing";

/** What this module needs of a socket. Node's `Socket` and `TLSSocket` both satisfy it. */
export interface ModbusSocket {
  write(data: Uint8Array): boolean;
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "data", listener: (chunk: Buffer) => void): unknown;
  removeListener(event: "close", listener: () => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
  setTimeout(ms: number, listener?: () => void): unknown;
  destroy(): unknown;
  readonly destroyed: boolean;
}

/** Where a failure happened, for the sentence and the error's own fields. */
export interface Where {
  readonly host: string;
  readonly port: number;
}

export interface Endpoint extends Where {
  /** The TLS the dial states for `mbaps` (`connection-options.ts`), or absent for a plain `mbap` dial. */
  readonly tls?: TlsMaterial;
  /**
   * The egress service's lookup source: asked for the lookup of the host the dial is about to dial, it throws its
   * refusal for an address it refuses before any socket exists, and otherwise answers the lookup the socket dials
   * through. The record hands `ctx.socketEgress.lookup`; `dialModbus` refuses without one, before any socket.
   */
  readonly lookup?: (host: string) => LookupFunction;
}

/** The refusal of a dial handed no egress service: no socket is opened without the lookup Studio's rule answers. */
export const MODBUS_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the device is not dialled: Studio's host hands one on every call.";

export class ModbusDialError extends Error {}
export class ModbusDialTimeout extends Error {}

/**
 * The socket boundary. Every failure that leaves this module leaves through here, but for a refusal of the egress
 * service, which the dial passes on by identity before it gets here.
 *
 * WHY `connection` AND NOT `query`. The test is scope, not type. A socket that errors or closes has not failed one
 * read, it has ended the connection: the next read on it cannot work either, so reporting it per read would leave each
 * surface answering "unavailable" while the connection looked healthy.
 *
 * WHY IT IS SELECTIVE. A package error passes through unchanged, so the user reads its words; a programming mistake
 * passes through too, because dressing one as a device problem sends the reader to the device.
 *
 * WHY THIS EXISTS AT ALL: the first version of the legacy module handed `socket.on("error")` straight to `reject`, so a
 * device that reset the connection surfaced as a raw `ECONNRESET`. One of its own tests caught it, intermittently,
 * which is the worst way to learn it: a race decided whether the suite was green.
 */
export function atSocketBoundary(error: unknown, endpoint: Where): unknown {
  if (error instanceof ModbusError) return error;
  if (error instanceof ModbusDialTimeout || error instanceof ModbusDialError)
    return new ModbusConnectionError(error.message, endpoint.host, endpoint.port);
  // A frame that cannot be read is a fact about the CONNECTION, not about the request: MB-S4 says
  // there is no state in which continuing on that socket is safe, so the connection ends with it.
  // Left to rise it arrived as a plain Error, which reads as our own defect - and this one is the
  // device's answer, which is the opposite thing for whoever has to act on it.
  if (error instanceof ModbusFramingError)
    return new ModbusConnectionError(error.message, endpoint.host, endpoint.port);
  // An AggregateError is what a dial gives when EVERY address of a host failed: it carries the
  // per-address errors and no `code` of its own, so the test below it let it through raw, and a
  // raw error reads as our defect rather than as an address that cannot be reached. Measured on
  // the boundary function directly, not reproduced through a live dial: the container the legacy
  // module was measured in had no IPv6, so both `127.0.0.1` and `localhost` produced a code-bearing
  // error instead. The branch is closed on the shape rather than on a reproduction.
  if (error instanceof AggregateError) {
    const reasons = error.errors.map((inner) => (inner instanceof Error ? inner.message : String(inner))).join("; ");
    return new ModbusConnectionError(
      `The connection to ${endpoint.host}:${endpoint.port} failed: ${reasons || error.message}`,
      endpoint.host,
      endpoint.port,
    );
  }
  if (error instanceof Error && typeof (error as { code?: unknown }).code === "string")
    return new ModbusConnectionError(
      `The connection to ${endpoint.host}:${endpoint.port} failed: ${error.message}`,
      endpoint.host,
      endpoint.port,
    );
  return error;
}

/** The seam the tests use. A test that dialled would be a test of the network. */
export type Dialer = (endpoint: Endpoint, options?: DialOptions) => Promise<ModbusSocket>;

/**
 * How a socket is made, and how long the dial may take.
 *
 * `connect` exists because the dial timer cannot otherwise be tested for what it claims. A real
 * loopback listener connects immediately, and an unroutable address makes the test depend on the
 * network's behaviour rather than on ours. With this seam a test supplies a socket that never
 * announces itself, and the timer is measured directly. It was added after a mutation showed the
 * timer was unbound: setting it to zero left the whole suite green.
 */
export interface DialOptions {
  readonly connect?: (target: Record<string, unknown>, tls: boolean) => Socket;
  readonly dialTimeoutMs?: number;
}

/** Whether a lookup's error is the resolver's own failure (`dns.lookup` sets `syscall: "getaddrinfo"`). */
function isResolverError(error: Error): boolean {
  return (error as NodeJS.ErrnoException).syscall === "getaddrinfo";
}

/**
 * Opens one socket. One attempt, no retry: a read that may have reached a device is never sent
 * again, because a read can change a device's state (issue #1723 section 6, item 9).
 */
export const dialModbus: Dialer = (endpoint, options = {}) =>
  new Promise<ModbusSocket>((resolve, reject) => {
    const dialTimeoutMs = options.dialTimeoutMs ?? DIAL_TIMEOUT_MS;
    const make =
      options.connect ??
      ((target: Record<string, unknown>, tls: boolean) =>
        tls ? tlsConnect(target as never) : netConnect(target as never));
    if (endpoint.lookup === undefined) {
      reject(new ModbusConfigError(MODBUS_NO_EGRESS_SERVICE));
      return;
    }
    let answered: LookupFunction;
    try {
      answered = endpoint.lookup(endpoint.host);
    } catch (error) {
      // The service's own refusal, before any socket, passed on as the very object.
      reject(error);
      return;
    }
    const lookupErrors = new Set<Error>();
    const lookup: LookupFunction = (hostname, lookupOptions, callback) =>
      answered(hostname, lookupOptions, (error, address, family) => {
        if (error && !isResolverError(error)) lookupErrors.add(error);
        callback(error, address as never, family as never);
      });

    const target = {
      host: endpoint.host,
      port: endpoint.port,
      // TCP_NODELAY, as the messaging guide's TCP parameterization recommends: a Modbus request is
      // one small write and waiting to coalesce it only adds latency.
      noDelay: true,
      lookup,
    };

    // The SDK's `tlsConnectOptions` and not the material as it stands: it carries the two things a hand-spread object
    // drops - `servername` for a name-addressed device, and `checkServerIdentity` against the identity the endpoint
    // states (the host the user typed, or the tunnel's far end) rather than the address the lookup returned.
    const socket: Socket = make(
      endpoint.tls === undefined ? target : { ...target, ...tlsConnectOptions(endpoint.tls) },
      endpoint.tls !== undefined,
    );

    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(lookupErrors.has(error) ? error : atSocketBoundary(error, endpoint));
    };

    // The dial carries its own timer for the reason section 5.1 of the specification measured:
    // with no timer of its own, a connect to a listener that never accepts took 134 seconds.
    socket.setTimeout(dialTimeoutMs, () =>
      fail(new ModbusDialTimeout(`The device did not accept a connection within ${dialTimeoutMs} ms.`)),
    );
    socket.on("error", (error) => fail(error));
    socket.once(endpoint.tls === undefined ? "connect" : "secureConnect", () => {
      if (settled) return;
      settled = true;
      // The dial timer is replaced by the request timer: they measure different things, and a dial
      // timer left running would end a healthy connection mid-read.
      socket.setTimeout(0);
      resolve(socket);
    });
  });

/**
 * One exchange on an open socket: write one ADU, read one complete frame, bounded.
 *
 * The bound is the frame reader's, applied at the header before anything is buffered. Nothing here
 * accumulates on its own, which is the whole reason the reader exists.
 */
/**
 * `expect` IS REQUIRED, and it was optional in the first version of this function, which is the
 * fault this comment is about. Without it the first frame off the wire was resolved as the answer:
 * a late answer to a request we had already given up on would have been read as the answer to this
 * one (TCP 4.4.1.3 exists for exactly that), and a stray frame arriving in the SAME chunk as the
 * real answer would have hidden it, because only `frames[0]` was looked at. `matchToRequest` was
 * written for this, tested, and never called - an unwired name reads as a rule that holds.
 */
/**
 * A `Wire` over one open socket: what the session needs, and nothing more.
 *
 * The expectation is derived from the ADU being sent (`expectationOf`) rather than handed in
 * beside it, so the two cannot disagree and a wrong answer cannot match.
 */
export function socketWire(socket: ModbusSocket, endpoint: Where, timeoutMs?: number): Wire {
  return {
    exchange: (adu: Buffer) =>
      exchangeOnce(socket, adu, {
        expect: expectationOf(adu),
        endpoint,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      }),
    close: () => {
      socket.destroy();
    },
  };
}

export function exchangeOnce(
  socket: ModbusSocket,
  adu: Buffer,
  options: { readonly expect: Expectation; readonly timeoutMs?: number; readonly endpoint?: Where },
): Promise<Exchange> {
  const where = options.endpoint ?? { host: "the device", port: 0 };
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  return new Promise<Exchange>((resolve, reject) => {
    const reader = createFrameReader();
    let settled = false;
    // EACH EXCHANGE REMOVES ITS OWN LISTENERS WHEN IT SETTLES, on every ending: an answer, an
    // error, a close, the deadline or a frame the valve refuses. A read of many blocks runs one exchange per block over one
    // socket, so a listener left behind would feed every later chunk to this exchange's reader too.
    // The socket keeps the dial's own `error` listener for its whole life, so removing this one
    // leaves no moment between exchanges in which an error has nobody to hear it.
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      fn();
    };
    const timer = setTimeout(
      () =>
        done(() =>
          reject(atSocketBoundary(new ModbusDialTimeout(`The device did not answer within ${timeoutMs} ms.`), where)),
        ),
      timeoutMs,
    );
    const onData = (chunk: Buffer) => {
      let frames: InboundFrame[];
      try {
        frames = reader.push(chunk);
      } catch (error) {
        done(() => reject(atSocketBoundary(error, where)));
        return;
      }
      for (const frame of frames) {
        let match: Match;
        try {
          match = matchToRequest(frame, options.expect);
        } catch (error) {
          done(() => reject(atSocketBoundary(error, where)));
          return;
        }
        // A frame nobody asked for is dropped and the wait goes on, which is the only reading
        // under which a device that answers late does not corrupt the next read.
        if (match.kind === "discard") continue;
        done(() => resolve(match));
        return;
      }
    };
    const onError = (error: Error) => done(() => reject(atSocketBoundary(error, where)));
    const onClose = () =>
      done(() =>
        reject(atSocketBoundary(new ModbusDialError("The device closed the connection before answering."), where)),
      );
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
    // THE VALVE RUNS HERE, and until this line it ran nowhere.
    //
    // It was written, tested on its own and called by NOTHING, while the README said in nine
    // languages that a valve re-checks every outbound byte. This is the one place every ADU
    // passes through on its way to a device, so it is the only place the sentence can be true.
    // A refusal here is OUR defect, not the user's, and it is raised before a single byte is
    // written rather than after. The refusal settles through `done` like every other ending, so the
    // exchange removes its own listeners and timer without waiting for a caller to close the socket.
    try {
      assertOutboundAllowed(adu);
      socket.write(adu);
    } catch (error) {
      done(() => reject(error));
    }
  });
}

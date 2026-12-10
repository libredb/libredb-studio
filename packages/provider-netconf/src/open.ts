/**
 * The composition root: a connection becomes a session, or a reader over one.
 *
 * Four things are joined here and nothing is decided: the egress rule and the host key check are the dial's, the
 * framing and the message matching are the session's, which request answers which question is the reader's, and the
 * conversion of every failure into the class its scope calls for is `failures.ts`'s. These functions exist so that the
 * join itself is testable.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import type { NetconfConnection } from "./connection-options";
import type { OpenedReader } from "./device-link";
import { dialNetconf, type SocketPort, type SshPort } from "./dial";
import { asPackageError } from "./failures";
import { DeviceReaderImpl } from "./reader";
import type { XmlReaderPort } from "./reader-port";
import { type Hello, NetconfSession, type SessionLimits } from "./session";
import type { CallTime } from "./time";

/**
 * The longest each wait of one session may take, and the sizes it runs under; every wait is also bounded by what the
 * call it serves has left (`time.ts`).
 *
 * MEASURED 2026-10-13 against the fixture over SSH on loopback: the dial, host key check and subsystem open together
 * took 44 ms cold and 212 ms on a later run, a hello was always answered well inside a second, and the five request
 * sequence took 350 ms in all, the largest single reply being 987,956 bytes.
 *
 * STILL A DEFAULT, and loopback is why: a device reached across a management network is the measurement that decides a
 * deadline, and it is UNMEASURED. These are generous against everything seen so far rather than tuned to it, and the
 * sizes come from the read caps rather than from a guess: a reply larger than the parser would accept is refused by
 * the framing first, with a sentence, instead of being parsed and then refused.
 */
export const NETCONF_SESSION_LIMITS: SessionLimits = Object.freeze({
  helloMs: 15_000,
  requestMs: 120_000,
  // This side's close waits this long, at most, for the device to close the channel once it answered the
  // close-session. RFC 6242 section 5 obliges a device to close it, and the fixture's server (libnetconf2 4.4.10)
  // polls 100 ms for this side's EOF before it does. Unmeasured against a device across a management network, like
  // the caps beside it; a device that never closes its channel adds this much to every close of a session.
  closeMs: 1_000,
  maxMessageBytes: 16 * 1024 * 1024,
  maxBufferBytes: 32 * 1024 * 1024,
});

/** The library and socket the dial runs on: the node port in the record, a fake in a test. */
export interface OpenPorts {
  readonly ssh: SshPort;
  readonly socket: SocketPort;
}

/** The call an open runs in: its egress service and its time. */
export interface OpenCall {
  readonly egress: SocketEgress | undefined;
  readonly time: CallTime;
}

/**
 * One session and nothing read on it: the dial, the host key check and the hello, under the call's time, and every
 * failure converted by `failures.ts` with the device named.
 *
 * The handshake waits as long as the hello may (`limits.helloMs`), as the legacy dial did.
 */
export async function openNetconfSession(
  connection: NetconfConnection,
  call: OpenCall,
  ports: OpenPorts,
  limits: SessionLimits = NETCONF_SESSION_LIMITS,
): Promise<{ readonly session: NetconfSession; readonly hello: Hello }> {
  const { credential } = connection;
  try {
    const transport = await dialNetconf(
      {
        host: connection.dial.host,
        port: connection.dial.port,
        username: credential.username,
        hostKeyFingerprint: credential.hostKeyFingerprint,
        ...(credential.privateKey === undefined ? {} : { privateKey: credential.privateKey }),
        ...(credential.passphrase === undefined ? {} : { passphrase: credential.passphrase }),
        ...(credential.password === undefined ? {} : { password: credential.password }),
      },
      { egress: call.egress, time: call.time, readyMs: limits.helloMs },
      ports.ssh,
      ports.socket,
    );
    return await NetconfSession.open(transport, limits, call.time);
  } catch (failure) {
    throw asPackageError(failure, connection.device);
  }
}

/**
 * The console's reader: one session, and the YANG library read on it once (`DeviceReaderImpl.open`), under the call's
 * time, every failure converted by `failures.ts` with the device named, answered with whether that session has ended,
 * which is what tells the handle's link to open the next one (`device-link.ts`). From the moment the session exists a
 * failure closes it before it is raised, rather than leave the device holding a channel open until its own idle timer
 * runs: the device's session table is a shared resource, and a provider that leaks one entry per failed open is the
 * provider that exhausts it.
 */
export async function openNetconfReader(
  connection: NetconfConnection,
  call: OpenCall,
  ports: OpenPorts,
  xml: XmlReaderPort,
  limits: SessionLimits = NETCONF_SESSION_LIMITS,
): Promise<OpenedReader> {
  const { session, hello } = await openNetconfSession(connection, call, ports, limits);
  try {
    const reader = await DeviceReaderImpl.open(session, xml, hello, call.time);
    return { reader, ended: () => session.hasEnded };
  } catch (failure) {
    await session.close(call.time).catch(() => {});
    throw asPackageError(failure, connection.device);
  }
}

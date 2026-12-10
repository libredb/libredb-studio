/**
 * A device behind fake ports, for the tests of what the record does over more than one session: every dial is
 * recorded, every SSH handshake checks the host key the device presents against the dial's own verifier, and every
 * session that opens is a new scripted transport the test can close, fail or feed.
 *
 * Each session answers as the Netopeer2 2.8.7 capture (`tests/fixtures/session.json`) did: the capture's hello, then
 * request n of the session with the capture's exchange n, chunk for chunk, ids and all, and a close-session with
 * `<ok/>` followed by the close of the channel, as RFC 6242 section 5 requires of a device. So one open and one tree
 * count of `running` and `ietf-interfaces` are answered on every session, whatever came before it on another one,
 * and a session's message-ids start at 1 again. A request that is not the one the capture recorded at its place fails
 * the write by name, so a test is never answered with bytes meant for another request.
 *
 * The capture is one fixed sequence, so reads that interleave on one session cannot be answered from it. A device set
 * to `"no-data"` answers the open's two library reads from the capture and every later read with an empty `<data/>`
 * carrying the read's own message-id, as a device holding no data at the path answers.
 *
 * The credential a handshake offers is recorded only once the host key passed, which is the order ssh2 keeps: the
 * verifier runs during the key exchange, before any user authentication packet.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SshConnectOptions } from "../../src/dial";
import type { OpenPorts } from "../../src/open";
import type { Transport } from "../../src/session";

interface Capture {
  readonly hello: readonly string[];
  readonly exchanges: readonly { readonly request: string; readonly chunks: readonly string[] }[];
}

const CAPTURE = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../fixtures/session.json"), "utf8")) as Capture;

const NC = 'xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"';

/** The id counts up per session, as the capture script strips it. */
const withoutMessageId = (rpc: string): string => rpc.replace(/message-id="[^"]*"/g, 'message-id=""');

/** One session the device opened: what it was written, and the device's side of the channel. */
export interface ScriptedSession {
  /** Every request written on this session, its framing kept, the client hello not included. */
  readonly requests: string[];
  /** How many times Studio ended its side of the channel, and closed the connection. */
  readonly ends: { count: number };
  readonly closes: { count: number };
  /** When false, a request is recorded and not answered, so it stays in flight. */
  answering: boolean;
  /** The device closes the channel, as an idle timeout does. */
  drop(): void;
  /** The channel under the session fails, as ssh2 reports it with an `error` event. */
  fail(error: Error): void;
  /** The device sends these bytes. */
  send(chunk: string): void;
}

/** One handshake: the host key the device presented and whether the dial's verifier accepted it. */
export interface HostKeyCheck {
  readonly presented: Buffer;
  readonly accepted: boolean;
}

export interface ScriptedDevice {
  readonly ports: OpenPorts;
  /** Every socket the dial asked for. */
  readonly dials: { readonly host: string; readonly port: number }[];
  /** The options of every SSH connect, in order. */
  readonly connects: SshConnectOptions[];
  /** Every host key check, in order. */
  readonly hostKeyChecks: HostKeyCheck[];
  /** The username and credential offered on each handshake whose host key passed. */
  readonly credentials: { readonly username: string; readonly password?: string; readonly privateKey?: string }[];
  /** Every session that opened, in order. */
  readonly sessions: ScriptedSession[];
  /** The host key the next handshake presents. */
  presenting: Buffer;
  /** When set, the next sockets are refused with it, as an address with nobody on it refuses. */
  refusing: Error | null;
  /** How a read after the open's library reads is answered: the capture's next exchange, or no data. */
  reads: "capture" | "no-data";
}

function scriptedSession(device: Pick<ScriptedDevice, "reads">): { session: ScriptedSession; transport: Transport } {
  let onData: ((chunk: string) => void) | null = null;
  let onClose: (() => void) | null = null;
  let onError: ((error: Error) => void) | null = null;
  let closed = false;
  const requests: string[] = [];
  const session: ScriptedSession = {
    requests,
    ends: { count: 0 },
    closes: { count: 0 },
    answering: true,
    drop: () => {
      if (closed) return;
      closed = true;
      onClose?.();
    },
    fail: (error) => onError?.(error),
    send: (chunk) => onData?.(chunk),
  };
  const reply = (chunks: readonly string[]): void => {
    for (const chunk of chunks) queueMicrotask(() => onData?.(chunk));
  };
  const transport: Transport = {
    write: (text) => {
      if (closed) throw new Error("a write reached a channel the device closed");
      if (text.includes("<hello")) return;
      requests.push(text);
      if (!session.answering) return;
      const id = /message-id="([^"]*)"/.exec(text)?.[1] ?? "";
      if (text.includes("<close-session/>")) {
        const ok = `<rpc-reply ${NC} message-id="${id}"><ok/></rpc-reply>`;
        reply([`\n#${Buffer.byteLength(ok)}\n${ok}\n##\n`]);
        queueMicrotask(() => session.drop());
        return;
      }
      // The open's library reads are the capture's first two exchanges.
      if (device.reads === "no-data" && requests.length > 2) {
        const empty = `<rpc-reply ${NC} message-id="${id}"><data/></rpc-reply>`;
        reply([`\n#${Buffer.byteLength(empty)}\n${empty}\n##\n`]);
        return;
      }
      const expected = CAPTURE.exchanges[requests.length];
      if (expected === undefined || withoutMessageId(text) !== expected.request) {
        throw new Error(
          `request ${requests.length} of this session is not the one the capture recorded: ` +
            withoutMessageId(text).slice(0, 160),
        );
      }
      reply(expected.chunks);
    },
    onData: (handler) => {
      onData = handler;
      // The device speaks first, as Netopeer2 does.
      reply(CAPTURE.hello);
    },
    onClose: (handler) => {
      onClose = handler;
    },
    onError: (handler) => {
      onError = handler;
    },
    end: () => void (session.ends.count += 1),
    close: () => {
      session.closes.count += 1;
      closed = true;
    },
  };
  return { session, transport };
}

/** A device presenting `hostKey` until a test changes it. */
export function scriptedDevice(hostKey: Buffer): ScriptedDevice {
  const device: ScriptedDevice = {
    dials: [],
    connects: [],
    hostKeyChecks: [],
    credentials: [],
    sessions: [],
    presenting: hostKey,
    refusing: null,
    reads: "capture",
    ports: {
      socket: {
        connect: async (options) => {
          device.dials.push({ host: options.host, port: options.port });
          if (device.refusing !== null) throw device.refusing;
          return { sock: { socket: true }, destroy: () => {} };
        },
      },
      ssh: {
        connect: (options) => {
          device.connects.push(options);
          const presented = device.presenting;
          let ready: (() => void) | null = null;
          queueMicrotask(() => {
            const accepted = options.hostVerifier(presented);
            device.hostKeyChecks.push({ presented, accepted });
            if (!accepted) return;
            device.credentials.push({
              username: options.username,
              ...(options.password === undefined ? {} : { password: options.password }),
              ...(options.privateKey === undefined ? {} : { privateKey: options.privateKey }),
            });
            ready?.();
          });
          return {
            onReady: (handler) => {
              ready = handler;
            },
            onError: () => {},
            subsystem: (_name, handler) => {
              const { session, transport } = scriptedSession(device);
              device.sessions.push(session);
              handler(null, transport);
            },
            end: () => {},
          };
        },
      },
    },
  };
  return device;
}

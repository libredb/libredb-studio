/**
 * One bounded read as the record asks for it, and what it answers: the session's read folded into the state the tree,
 * the console and the agent's reads are drawn from.
 */
import type { LookupFunction } from "node:net";
import { MAX_BYTES_PER_READ, MAX_MESSAGES_PER_READ } from "./constants";
import { foldMessages, type UnresolvedValue } from "./fold";
import { readOnce, type ReceivedMessage, type SparkplugTls, type TransportFactory } from "./session";
import type { ReadState } from "./state";

/** What one bounded read asks for. The transport decides how to satisfy it. */
export interface SparkplugReadRequest {
  readonly host: string;
  readonly port: number;
  /**
   * The SSL / TLS settings as the socket takes them, or null for a plain socket.
   *
   * It is part of the REQUEST and not of the transport's own setup because the dialog's panel is
   * part of what the user asked for: a read against a TLS-only broker is a different read from one
   * against a plain port, and a request that cannot carry it leaves the panel with nowhere to go.
   */
  readonly tls?: SparkplugTls | null;
  /** One group, or empty for every group. */
  readonly groupId: string;
  readonly filters: readonly string[];
  /**
   * How long the read subscribes for, in seconds.
   *
   * IT IS HERE BECAUSE THE FIRST VERSION ACCEPTED IT AND THEN THREW IT AWAY. The console request
   * took `seconds` up to 300, the result's own sentence printed it ("42 second window over every
   * group"), and the console served rows from the read the open had already done. So a user who
   * asked for 42 seconds was told they got 42 seconds and got 3. A number a user can set, that is
   * echoed back to them and changes nothing, is worse than one the field does not offer: it reads
   * as a measurement of something.
   */
  readonly windowSeconds: number;
  /** Connect and leave without subscribing, so the read holds nothing the broker carries; `filters` is not read. */
  readonly handshakeOnly?: boolean;
  /** The egress service's lookup source, the call's `ctx.socketEgress.lookup`; the dial refuses without one. */
  readonly lookup?: (host: string) => LookupFunction;
}

/**
 * What one bounded read returns.
 *
 * `endReason` is the budget that ended it, in the user's words, because a read that ended early is
 * a sample and the panel has to be able to say which bound stopped it.
 */
export interface SparkplugReadOutcome {
  readonly state: ReadState;
  /** Values the read carried under an alias nothing in hand could name. Rows are built for them. */
  readonly unresolved?: readonly UnresolvedValue[];
  /** The broker's own reason code, when a refusal carried one. */
  readonly refusalCode?: number;
  /** The runtime's code for the error that ended the dial, when there was one. */
  readonly transportErrorCode?: string;
  readonly endReason: string;
  readonly messagesSeen: number;
  readonly bytesSeen: number;
  /**
   * True when the broker answered the CONNECT with a CONNACK the session accepted.
   *
   * Optional because a seam answers without dialling, and a test handing back a recorded read is
   * not claiming a broker was silent: only a `false` carries that claim.
   */
  readonly handshook?: boolean;
  /** How long the read waited, which is the number a silent plant's sentence needs. */
  readonly elapsedMs?: number;
  /**
   * The messages as they arrived, before the fold, for a reader that counts them by message type rather than drawing
   * a tree. Optional for the reason `handshook` is: a seam that answers without dialling holds no message.
   */
  readonly messages?: readonly ReceivedMessage[];
  /** When the SUBSCRIBE was written, from the start of the read; absent when nothing was subscribed. */
  readonly subscribedAtMs?: number;
  /** When the read started, on the clock each message's `receivedAt` reads. */
  readonly startedAt?: number;
  /** How many of the read's filters the broker refused, when it refused some and granted others. */
  readonly subscriptionsRefused?: number;
}

/** One bounded read: what the record and the agent's reads call. */
export type SparkplugReader = (request: SparkplugReadRequest) => Promise<SparkplugReadOutcome>;

/**
 * Dial a broker, take one bounded read, and fold what came back into the state the panels answer
 * from.
 *
 * EXPORTED SO IT CAN BE DRIVEN WITHOUT A SOCKET. `openTransport` is the session's own seam: given
 * one, nothing is dialled and no address is resolved, so the whole path from bytes on a wire to a
 * `ReadState` is testable end to end. Left empty, it opens a real socket through the egress
 * service's lookup.
 */
export async function dialAndRead(
  request: SparkplugReadRequest,
  openTransport?: TransportFactory,
): Promise<SparkplugReadOutcome> {
  const outcome = await readOnce({
    host: request.host,
    port: request.port,
    filters: request.filters,
    windowMs: request.windowSeconds * 1000,
    ...(request.tls === undefined ? {} : { tls: request.tls }),
    maxMessages: MAX_MESSAGES_PER_READ,
    maxBytes: MAX_BYTES_PER_READ,
    ...(openTransport === undefined ? {} : { openTransport }),
    ...(request.handshakeOnly === true ? { handshakeOnly: true } : {}),
    ...(request.lookup === undefined ? {} : { lookup: request.lookup }),
  });
  const folded = foldMessages(outcome.messages);
  return {
    state: folded.state,
    unresolved: folded.unresolved,
    ...(outcome.refusalCode === undefined ? {} : { refusalCode: outcome.refusalCode }),
    ...(outcome.transportErrorCode === undefined ? {} : { transportErrorCode: outcome.transportErrorCode }),
    endReason: outcome.endReason,
    messagesSeen: outcome.messages.length,
    bytesSeen: outcome.bytesSeen,
    handshook: outcome.handshook,
    elapsedMs: outcome.elapsedMs,
    messages: outcome.messages,
    ...(outcome.subscribedAtMs === undefined ? {} : { subscribedAtMs: outcome.subscribedAtMs }),
    startedAt: outcome.startedAt,
    subscriptionsRefused: outcome.subscriptionsRefused,
  };
}

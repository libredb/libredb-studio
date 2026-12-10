/**
 * What a NETCONF handle holds: the reader of the session opened last, and the way to open the next one.
 *
 * A HANDLE THE HOST HOLDS KEEPS ANSWERING. Studio's host opens a handle once and keeps it until its own idle sweep, a
 * removal or a teardown; the handle is opaque to it, and the provider contract carries no signal that what a handle
 * holds has died. So a session the device ended under the handle (its idle timeout, a framing fault, a failed channel)
 * is this package's to replace: the next call that reads the device opens a new session through the same open path,
 * `openNetconfReader`, the same dial through that call's egress service, the same host key pin, the same credential,
 * and the YANG library read again. Every call is handed the egress service, so the reopen needs nothing the open did
 * not have. MEASURED before this existed: every call after a device's idle timeout failed with "the device closed this
 * session", and the host kept handing the dead handle back.
 *
 * THE RULES.
 *   One open at a time: calls that need a reader while a reopen runs wait for it and take its outcome.
 *   The reopen runs on the time of the call that started it. When it fails after that call stopped (its caller went or
 *   its deadline passed), the failure says nothing about the device, so each waiting call whose own time is not over
 *   opens under its own time in turn. Otherwise every waiting call takes the open's failure, worded as the open words
 *   it, and the next call tries again: no count, no backoff, no loop.
 *   Nothing is resent: a call in flight when its session ended has failed with that ending, and a call uses the reader
 *   it resolved at its start to its end, never switching sessions in the middle.
 *   The host's close is final: it waits for a reopen in flight, closes the reader current then, and opens nothing
 *   more; a call after it is refused as a session this side closed.
 *
 * THE COST. A reopen reads the YANG library again (987,956 bytes measured on the fixture), on the time of the call that
 * needed it: a call whose deadline is too short for that fails with its timeout and the next call tries again.
 *
 * This module is in the entry's static closure, so it imports nothing of the dial or the driver at run time.
 */
import type { NetconfConnection } from "./connection-options";
import type { OpenCall } from "./open";
import type { DeviceReader } from "./provider";
import type { DeviceFacts } from "./reader";
import { NetconfSessionError } from "./session";
import { type CallTime, stoppedError } from "./time";

/** What one open answers: the reader, and whether the session under it has ended, by either side. */
export interface OpenedReader {
  readonly reader: DeviceReader;
  ended(): boolean;
}

/** The open a link runs again for a session that ended: the record's opener seam. */
type ReaderOpener = (connection: NetconfConnection, call: OpenCall) => Promise<OpenedReader>;

/** A reopen's outcome, never a rejection, so a reopen nobody waits on leaves no unhandled rejection behind. */
type Outcome =
  | { readonly ok: true; readonly reader: DeviceReader }
  | { readonly ok: false; readonly error: unknown; readonly starterStopped: boolean };

/** Whether the call has stopped: its caller went, or its deadline passed on its clock. */
function stopped(time: CallTime): boolean {
  return time.signal.aborted || time.deadline - time.now() <= 0;
}

export class DeviceLink {
  private current: OpenedReader;
  private readonly connection: NetconfConnection;
  private readonly open: ReaderOpener;
  /** The outcome of the reopen in flight, if any. */
  private reopening: Promise<Outcome> | null = null;
  private closed = false;

  constructor(first: OpenedReader, connection: NetconfConnection, open: ReaderOpener) {
    this.current = first;
    this.connection = connection;
    this.open = open;
  }

  /** The facts of the reader opened last. Nothing is sent and nothing is opened. */
  get facts(): DeviceFacts {
    return this.current.reader.facts;
  }

  /**
   * The live reader for one call: the current one while its session is open, a newly opened one once it ended. The
   * reader a reopen delivered is answered as it is, so one call opens at most once for itself.
   *
   * @throws {NetconfSessionError} Closed by this side, once the host closed the link.
   * @throws The open's own failure, converted with the device named, when the reopen this call took part in failed.
   * @throws {TimeoutError | CancelledError} This call's own stop, when the reopen it joined failed after its starter
   *   stopped and this call's time is over too.
   */
  async reader(call: OpenCall): Promise<DeviceReader> {
    for (;;) {
      if (this.closed) throw new NetconfSessionError({ reason: "closed-by-us" });
      if (!this.current.ended()) return this.current.reader;
      const joined = this.reopening;
      // oxlint-disable-next-line no-await-in-loop -- one reopen at a time: a call waits for the one in flight before it may start its own.
      const outcome = await (joined ?? this.startReopen(call));
      // The host closed the link while the reopen ran: `close` closes what it opened.
      if (this.closed) throw new NetconfSessionError({ reason: "closed-by-us" });
      if (outcome.ok) return outcome.reader;
      if (joined === null || !outcome.starterStopped) throw outcome.error;
      // The starter's stop is not this call's: it opens under its own time, unless that is over too.
      if (stopped(call.time)) throw stoppedError(call.time, "open");
    }
  }

  /**
   * The host's close: final. A reopen in flight is waited for, so what it opened is closed here rather than left
   * open, and the reader current then is closed once. Nothing is opened.
   */
  async close(time: CallTime): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.reopening !== null) await this.reopening;
    await this.current.reader.close(time);
  }

  private startReopen(starter: OpenCall): Promise<Outcome> {
    const settled = this.open(this.connection, starter).then(
      (opened): Outcome => {
        this.reopening = null;
        this.current = opened;
        return { ok: true, reader: opened.reader };
      },
      (error: unknown): Outcome => {
        this.reopening = null;
        return { ok: false, error, starterStopped: stopped(starter.time) };
      },
    );
    this.reopening = settled;
    return settled;
  }
}

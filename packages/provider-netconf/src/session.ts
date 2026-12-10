/**
 * One NETCONF session: the hello exchange, the framing it settles on, and request to reply
 * matching (issue #1724, requirements NC-S1, NC-S5, NC-S6, NC-S8).
 *
 * The transport is injected rather than opened here, for two reasons. The provider dials the socket
 * itself and hands it to ssh2 through the `sock` option, so the socket is already somebody else's
 * object by the time a session exists (requirement NC-S3). And a session's rules are the part worth
 * testing without a network: every rule below is a case in `netconf.test.ts` driven by a fake
 * transport.
 *
 * Rules the client enforces because a server may not, each measured on 2026-10-13:
 *   a hello must arrive within a deadline, and it must carry a `<session-id>`;
 *   a common base version must exist, or the session ends rather than guessing a framing;
 *   a reply's `message-id` must equal its request's, and a reply carrying none is not a reply (the one exception is
 *   the late reply to a request whose wait ended, discarded by its id once, see `request`);
 *   a framing fault ends the session, which RFC 6242 4.2 requires of the peer and Netopeer2 does
 *   not always do;
 *   every read is bounded by bytes before it is bounded by anything else.
 *
 * Every ending closes the connection to the device. This side's close ends it in order, measured on 2026-12-09: the
 * channel's EOF when the close-session is answered, then the device's close of the channel or a bounded wait for it,
 * then the connection (`close`).
 *
 * Every wait is bounded by the call it serves as well (`time.ts`): the hello waits the shorter of `helloMs` and what
 * the opening call has left, each request the shorter of `requestMs` and what its own call has left, and a call's
 * signal ends the wait it is in. A wait the call's deadline ends answers the call's timeout; a wait its caller stops
 * answers cancelled; a wait the session's own cap ends answers the legacy deadline ending. Nothing is sent after
 * any of them.
 *
 * The message-id rule is here because of a measured bug rather than a reading. A probe written for
 * these measurements matched replies by arrival order. When a server accepted
 * `create-subscription` it began sending notifications, which carry no `message-id`, the probe
 * counted them as replies, and it then blamed the wrong operation for a failure: it reported 17
 * replies to 12 requests. A notification is not a reply, and only the `message-id` says so.
 */

import { FrameReader, frame, type Framing, type FrameLimits, type FrameFault } from "./framing";
import { CancelledError, TimeoutError } from "./kinds";
import { buildRpc, type NetconfRequest } from "./requests";
import { type CallTime, callDeadlineSentence, stoppedError, waitFor } from "./time";

/** What a session needs from whatever carries its bytes. */
export interface Transport {
  write(text: string): void;
  onData(handler: (chunk: string) => void): void;
  /** The device closed the channel, or the connection under it dropped. */
  onClose(handler: () => void): void;
  /** The channel under the session failed; the session ends with the error's message. */
  onError(handler: (error: Error) => void): void;
  /** This side sends nothing more: the channel's EOF. The device may still send, and close the channel itself. */
  end(): void;
  /** Ends the channel and the connection under it. */
  close(): void;
}

export interface SessionLimits extends FrameLimits {
  /** Milliseconds a hello may take, at most. Measured 18 to 36 ms on loopback, so this is generous. */
  readonly helloMs: number;
  /** Milliseconds one request may take, at most. */
  readonly requestMs: number;
  /**
   * Milliseconds this side's close waits, at most, for the device to close the channel after it answered the
   * close-session, before it closes the connection itself.
   */
  readonly closeMs: number;
}

/**
 * Why a session ended, and the four protocol-ish endings are NOT one reason.
 *
 * MEASURED: `protocol` was produced at nine places with seven different sentences, and three of
 * them are answered differently by whoever reads them. A deadline asks for patience or a longer
 * one. A device that offers no base version this client speaks cannot be used at all, which is a
 * fact about compatibility rather than about behaviour. And a failure the session does not classify
 * is THIS PROVIDER'S OWN defect, which has no business wearing the same word as a device's protocol
 * fault: the fourth scope of section 11.2 says a defect of ours is never dressed as a fact about
 * the device, and that rule was being broken by a reason code while every sentence stayed correct.
 *
 * The sentences already differed, which serves a person reading one and serves nothing that
 * branches on the field. Two states separated only by their sentence are not separated for code.
 */
export type SessionEnd =
  | { readonly reason: "closed-by-us" }
  | { readonly reason: "closed-by-peer" }
  | { readonly reason: "framing"; readonly fault: FrameFault }
  /** The device answered in a way NETCONF does not allow. */
  | { readonly reason: "protocol"; readonly detail: string }
  /** Nothing arrived in time. The device may be slow, busy or unreachable. */
  | { readonly reason: "deadline"; readonly detail: string }
  /** The device works and this client cannot speak to it. */
  | { readonly reason: "incompatible"; readonly detail: string }
  /** The channel to the device failed under the session, as the SSH library reported it. */
  | { readonly reason: "transport"; readonly detail: string }
  /** Our own defect. Never a claim about the device. */
  | { readonly reason: "internal"; readonly detail: string };

export class NetconfSessionError extends Error {
  readonly end: SessionEnd;
  constructor(end: SessionEnd) {
    super(describeEnd(end));
    this.end = end;
  }
}

function describeEnd(end: SessionEnd): string {
  switch (end.reason) {
    case "closed-by-us":
      return "this session was closed";
    case "closed-by-peer":
      return "the device closed this session";
    case "framing":
      return `the device broke the NETCONF framing rules (${end.fault.kind}), so the session was ended`;
    // The five below carry their own sentence for the same reason: it is written where the fault is
    // found, which is the only place that knows what happened. They are listed separately rather
    // than defaulted so that adding a reason to the union cannot compile until somebody has said
    // what a reader should be told.
    case "protocol":
    case "deadline":
    case "incompatible":
    case "transport":
    case "internal":
      return end.detail;
  }
}

export interface Hello {
  readonly sessionId: string;
  readonly capabilities: readonly string[];
  readonly bases: readonly string[];
}

const CLIENT_BASES = ["urn:ietf:params:netconf:base:1.0", "urn:ietf:params:netconf:base:1.1"] as const;

/** The client hello. Both base versions are offered, so the server picks the framing. */
/**
 * A name pattern that accepts a namespace PREFIX, which is the half of XML a flat pattern forgets.
 *
 * `<session-id>` and `<nc:session-id>` are the same element: the prefix binds a namespace and the
 * local name is what identifies it. MEASURED against the patterns these replaced: a hello written
 * with prefixes was refused with "the device's hello carried no session-id, which RFC 6241 8.1
 * requires", a sentence that blames the device for this client's reading, and a prefixed
 * notification was taken for a reply with no id, which ends the session with another wrong
 * sentence. Netopeer2 writes neither with a prefix, so the fixture could never show this.
 *
 * The prefix is not VALIDATED against its binding here, and that limit is deliberate: resolving a
 * prefix to a namespace is the reader port's work, and this file parses no XML. What it does is
 * stop a legal spelling from reading as an absent element.
 *
 * A start tag may also carry ATTRIBUTES and whitespace, and a closing tag may carry whitespace, so
 * the two halves are built rather than written out. MEASURED after the prefix fix, which did not
 * cover these: `<session-id xmlns="...">`, `<session-id >` and `</session-id >` each produced the
 * same refusal, "the device's hello carried no session-id, which RFC 6241 8.1 requires", and
 * `<capability xmlns="...">` answered zero capabilities, which leaves no common base version and
 * ends the session. Three legal spellings and one of them is what a server writing its namespaces
 * inline produces.
 */
const PREFIX = "(?:[A-Za-z_][A-Za-z0-9_.-]*:)?";
/** `<name>` with any attributes, and `</name>` with any trailing space. */
const opening = (name: string): string => `<${PREFIX}${name}(?:\\s[^>]*)?\\s*>`;
const closing = (name: string): string => `</${PREFIX}${name}\\s*>`;

/** The local name of an element start tag, prefix removed. */
function localNameOf(tag: string | null): string | null {
  if (tag === null) return null;
  const name = /^<\s*([A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?)/.exec(tag)?.[1];
  if (name === undefined) return null;
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}

/**
 * The first ELEMENT's start tag, skipping what may legally come before it.
 *
 * MEASURED against the first version of this function, which took the first `<`: a reply led by an
 * XML declaration answered null, and so did one led by a comment, which means EVERY reply from such
 * a device would have been refused for carrying no message-id. RFC 6241's own examples are written
 * with `<?xml version="1.0" encoding="UTF-8"?>` in front, so this is a device away rather than a
 * hypothetical; the fixture measured here does not send one, which is exactly why a test had to.
 *
 * A DOCTYPE is skipped here and refused where it matters: the reader port's contract refuses one
 * outright, because RFC 6241 section 3.2 says it MUST NOT appear in NETCONF content.
 */
function firstElementTag(message: string): string | null {
  let at = 0;
  for (;;) {
    while (at < message.length && /\s/.test(message[at] ?? "")) at += 1;
    if (message[at] !== "<") return null;
    const next = message[at + 1];
    if (next === "?") {
      const end = message.indexOf("?>", at);
      if (end === -1) return null;
      at = end + 2;
      continue;
    }
    if (next === "!") {
      const end = message.startsWith("<!--", at) ? message.indexOf("-->", at) + 2 : message.indexOf(">", at);
      if (end < at) return null;
      at = end + 1;
      continue;
    }
    const close = message.indexOf(">", at);
    return close === -1 ? null : message.slice(at, close + 1);
  }
}

/**
 * The `message-id` of a message, read from its FIRST element's start tag and nowhere else.
 *
 * Three things here are not decoration, and each one was measured against the pattern this
 * replaced, `/message-id="(\d+)"/`:
 *
 * 1. XML allows an attribute value in single quotes, so `message-id='7'` is a legal reply. The old
 *    pattern did not match it, and the session ended a healthy session saying the device sent no
 *    message-id.
 * 2. XML allows whitespace around the `=`, so `message-id = "7"` is legal and was not matched
 *    either.
 * 3. The old pattern searched the WHOLE message, so a reply whose own id was single quoted while
 *    its DATA carried the text `message-id="999"` matched 999: the content. The session then ended
 *    saying the device answered request 7 with another request's message-id, which accuses the device of a fault
 *    that is this client's reading. Limiting the search to the first start tag is what makes the
 *    content unable to answer, and content is exactly what a device's data is.
 *
 * The value is compared as TEXT rather than parsed as a number, because the id in a reply is the
 * one we sent echoed back, and an id that is not the text we sent is not our reply whatever it
 * parses to.
 */
export function messageIdOf(message: string): string | null {
  const tag = firstElementTag(message);
  if (tag === null) return null;
  const found = /\smessage-id\s*=\s*("([^"]*)"|'([^']*)')/.exec(tag);
  const value = found?.[2] ?? found?.[3];
  return value === undefined || value === "" ? null : value;
}

export function clientHello(): string {
  const caps = CLIENT_BASES.map((base) => `<capability>${base}</capability>`).join("");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<hello xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><capabilities>${caps}</capabilities></hello>`
  );
}

/**
 * Reads the server hello out of its raw text.
 *
 * It is read with a narrow scan rather than the XML reader, because the framing of the rest of the
 * session depends on it and the reader is not bound yet. The scan takes two things and nothing
 * else: the session id and the capability URIs.
 */
export function readHello(message: string): Hello {
  const id = new RegExp(`${opening("session-id")}\\s*(\\d+)\\s*${closing("session-id")}`).exec(message);
  if (!id?.[1]) {
    throw new NetconfSessionError({
      reason: "protocol",
      detail: "the device's hello carried no session-id, which RFC 6241 8.1 requires",
    });
  }
  const capabilities = [
    ...message.matchAll(new RegExp(`${opening("capability")}\\s*([^<\\s]+)\\s*${closing("capability")}`, "g")),
  ].map((m) => m[1] ?? "");
  const bases = capabilities.filter((cap) => cap.startsWith("urn:ietf:params:netconf:base:"));
  return { sessionId: id[1], capabilities, bases };
}

/**
 * The framing both sides can speak.
 *
 * Chunked framing when the server offered base:1.1, end-of-message when it offered only base:1.0,
 * and an ended session when it offered neither: a session with no common base version has no
 * defined framing, and guessing one produces a stream the peer cannot read.
 */
export function framingFor(hello: Hello): Framing {
  if (hello.bases.includes("urn:ietf:params:netconf:base:1.1")) return "chunked";
  if (hello.bases.includes("urn:ietf:params:netconf:base:1.0")) return "eom";
  throw new NetconfSessionError({
    reason: "incompatible",
    detail: "this device offered no NETCONF base version this client speaks",
  });
}

interface Pending {
  readonly messageId: number;
  /** The request is this side's close-session, whose reply ends this side of the channel. */
  readonly closing: boolean;
  resolve(message: string): void;
  reject(error: Error): void;
  /** Disarms the request's wait and stops listening to its call's signal. */
  settle(): void;
}

/** A request waiting its turn: `start` sends it, `fail` answers it before anything was sent. */
interface Turn {
  start(): void;
  fail(error: Error): void;
}

/** Whether `error` is a call's own stop, the timeout of its deadline or its caller's cancel, rather than an ending. */
function isStop(error: unknown): error is TimeoutError | CancelledError {
  return error instanceof TimeoutError || error instanceof CancelledError;
}

export class NetconfSession {
  private readonly reader: FrameReader;
  private framing: Framing = "eom";
  private nextId = 1;
  private pending: Pending | null = null;
  /**
   * The message-ids of requests whose wait ended before their reply arrived, each removed when that reply arrives.
   * It holds one number per abandoned request the device has not answered yet, so it grows only with requests this
   * side sent.
   */
  private readonly abandoned = new Set<string>();
  /** The requests made while another was in flight, in the order they were made, each sent when its turn comes. */
  private readonly waiting: Turn[] = [];
  private ended: SessionEnd | null = null;
  /** This side's close, once it began: a later `close()` answers the same promise, and no other request is sent. */
  private closing: Promise<void> | null = null;
  /** The device answered this side's close-session, so its close of the channel completes this side's close. */
  private closeAnswered = false;
  /** Ends the wait of this side's close for the device's close of the channel, while that wait runs. */
  private peerCloseWaiter: (() => void) | null = null;
  private helloWaiter: { resolve(message: string): void; reject(error: Error): void } | null = null;
  /** Settles the hello wait with `error` and ends the session as closed by this side, for a stop of the opening call. */
  private stopHello(error: Error): void {
    const waiter = this.helloWaiter;
    this.helloWaiter = null;
    waiter?.reject(error);
    this.end({ reason: "closed-by-us" });
  }
  /** Notifications arrive when a subscription exists. This provider never subscribes, so one is a fault. */
  private notifications = 0;

  private readonly transport: Transport;
  private readonly limits: SessionLimits;

  private constructor(transport: Transport, limits: SessionLimits) {
    this.transport = transport;
    this.limits = limits;
    this.reader = new FrameReader("eom", limits);
    transport.onData((chunk) => this.onData(chunk));
    // Once the device answered this side's close-session, its close of the channel is that close completing.
    transport.onClose(() => this.end({ reason: this.closeAnswered ? "closed-by-us" : "closed-by-peer" }));
    transport.onError((error) =>
      this.end({
        reason: "transport",
        detail: `the channel to the device failed (${error.message}), so the session was ended`,
      }),
    );
  }

  /**
   * Opens a session: sends the client hello, reads the server's, and settles the framing.
   *
   * A session that fails to open is ended before the failure is raised, and ending it closes its
   * connection to the device: nothing above this holds the transport, so nothing else can close it.
   *
   * `time` is the opening call's: the hello waits the shorter of `limits.helloMs` and what that call has left.
   */
  static async open(
    transport: Transport,
    limits: SessionLimits,
    time: CallTime,
  ): Promise<{ session: NetconfSession; hello: Hello }> {
    const session = new NetconfSession(transport, limits);
    try {
      const hello = readHello(await session.awaitHello(time));
      session.framing = framingFor(hello);
      // A device may send its hello and close the channel in one burst, as an OpenSSH subsystem
      // that exits does. That session has ended, so it fails to open by its own ending, and no
      // client hello is written into a channel the device already closed.
      if (session.ended) throw new NetconfSessionError(session.ended);
      if (session.framing === "chunked") session.reader.useChunked();
      transport.write(frame(clientHello(), "eom"));
      return { session, hello };
    } catch (failure) {
      session.end(
        failure instanceof NetconfSessionError
          ? failure.end
          : isStop(failure)
            ? { reason: "closed-by-us" }
            : { reason: "internal", detail: String(failure) },
      );
      throw failure;
    }
  }

  /**
   * The device's hello, or the session's ending if it ends first.
   *
   * The deadline is one ending and a device closing the channel is another, and both reject the
   * wait through `end`. A channel the device closed before its hello used to wait out the hello
   * deadline and then fail with the deadline's sentence, naming the wrong thing.
   *
   * A session that ended before the wait was set up has nothing left to reject it, because `end`
   * runs once, so the wait fails at once with that ending.
   *
   * The wait is the shorter of `helloMs` and what the opening call has left. When the call's deadline ends it, or the
   * call's caller stops it, the wait answers the call's stop and the session ends as closed by this side.
   */
  private awaitHello(time: CallTime): Promise<string> {
    if (this.ended) return Promise.reject(new NetconfSessionError(this.ended));
    let wait: ReturnType<typeof waitFor>;
    try {
      wait = waitFor(this.limits.helloMs, time, "open");
    } catch (stopped) {
      return Promise.reject(stopped);
    }
    return new Promise((resolve, reject) => {
      const disarm = time.schedule(wait.ms, () => {
        if (wait.byCall) this.stopHello(new TimeoutError(callDeadlineSentence("open")));
        else this.end({ reason: "deadline", detail: "the device sent no hello within the deadline" });
      });
      const onAbort = (): void => this.stopHello(stoppedError(time, "open"));
      time.signal.addEventListener("abort", onAbort, { once: true });
      const settled = (): void => {
        disarm();
        time.signal.removeEventListener("abort", onAbort);
        this.helloWaiter = null;
      };
      this.helloWaiter = {
        resolve: (message) => {
          settled();
          resolve(message);
        },
        reject: (error) => {
          settled();
          reject(error);
        },
      };
    });
  }

  /**
   * Sends one of the five allowed operations and answers its reply, matched by message-id.
   *
   * `time` is the call the request serves: it waits the shorter of `limits.requestMs` and what that call has left, a
   * call with no time left or a stopped one is answered before anything is sent, and a stop while the reply is awaited
   * ends the wait. A request whose wait ended, by the call's stop, the call's deadline or the session's own cap, is no
   * longer in flight and nothing more is sent for it, but the device's reply to it is still on its way and may arrive
   * after the next request is sent. The session stays open and remembers that message-id, and that one reply is
   * discarded when it arrives: it answers our own abandoned request, so it is not a device fault, and ending the
   * session on it would tell the user the device broke NETCONF. Any other id that is not the pending request's still
   * ends the session, so the message-id rule holds. Ending the session instead was the other choice, and it was not
   * taken because a session that ended costs the next call a new one, a dial, a hello and the YANG library read again,
   * so every cancelled read would have cost that.
   *
   * Once this side's close began, a request is refused as closed by this side and nothing is written for it.
   */
  request(request: NetconfRequest, time: CallTime): Promise<string> {
    if (this.ended) return Promise.reject(new NetconfSessionError(this.ended));
    if (this.closing) return Promise.reject(new NetconfSessionError({ reason: "closed-by-us" }));
    return this.enqueue(request, time);
  }

  /** Whether the session has ended, by either side: a session that ended sends nothing more. */
  get hasEnded(): boolean {
    return this.ended !== null;
  }

  /** Sends `request` now, or after the requests ahead of it. */
  private enqueue(request: NetconfRequest, time: CallTime): Promise<string> {
    // One request on the wire at a time, which is what makes the message-id rule enforceable rather than advisory
    // (Netopeer2 answers pipelined requests in order, measured). A request made while another is in flight waits its
    // turn, in the order requests were made, rather than being refused: the host sends a connection's tree, Keys panel
    // and console calls on this one session as they come.
    if (this.pending || this.waiting.length > 0) return this.awaitTurn(request, time);
    return this.send(request, time);
  }

  /**
   * Waits for the requests ahead of this one, then sends it. While it waits nothing is sent for it: a stop of its call
   * answers cancelled and its call's deadline answers timeout, and a wait longer than one request's cap answers the
   * session's deadline, each before anything is sent; a session that ends answers it with its ending.
   */
  private awaitTurn(request: NetconfRequest, time: CallTime): Promise<string> {
    let wait: ReturnType<typeof waitFor>;
    try {
      wait = waitFor(this.limits.requestMs, time, "read");
    } catch (stopped) {
      return Promise.reject(stopped);
    }
    return new Promise<string>((resolve, reject) => {
      let disarm = (): void => {};
      let onAbort = (): void => {};
      const leave = (): void => {
        disarm();
        time.signal.removeEventListener("abort", onAbort);
        const at = this.waiting.indexOf(turn);
        if (at !== -1) this.waiting.splice(at, 1);
      };
      const turn: Turn = {
        start: () => {
          leave();
          // A body the framing refuses answers rejected before anything is sent; the next turn is taken all the same.
          this.send(request, time).then(resolve, reject);
        },
        fail: (error) => {
          leave();
          reject(error);
        },
      };
      disarm = time.schedule(wait.ms, () =>
        turn.fail(
          wait.byCall
            ? new TimeoutError(callDeadlineSentence("read"))
            : new NetconfSessionError({
                reason: "deadline",
                detail: "the device did not answer the request before this one within the deadline",
              }),
        ),
      );
      onAbort = () => turn.fail(stoppedError(time, "read"));
      time.signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(turn);
    });
  }

  /** Starts the requests waiting their turn, in order, while none is in flight and the session is open. */
  private nextTurn(): void {
    while (!this.pending && !this.ended && this.waiting.length > 0) this.waiting[0]?.start();
  }

  /** Sends one request now: none is in flight. */
  private send(request: NetconfRequest, time: CallTime): Promise<string> {
    if (this.ended) return Promise.reject(new NetconfSessionError(this.ended));
    let wait: ReturnType<typeof waitFor>;
    try {
      wait = waitFor(this.limits.requestMs, time, "read");
    } catch (stopped) {
      return Promise.reject(stopped);
    }
    const messageId = this.nextId++;
    // Framed before the request counts as in flight, so a body framing refuses leaves no state set.
    let framed: string;
    try {
      framed = frame(buildRpc(request, messageId), this.framing);
    } catch (refused) {
      return Promise.reject(refused);
    }
    return new Promise<string>((resolve, reject) => {
      let disarm = (): void => {};
      let onAbort = (): void => {};
      const settle = (): void => {
        disarm();
        time.signal.removeEventListener("abort", onAbort);
      };
      const ended = (error: Error): void => {
        settle();
        this.pending = null;
        this.abandoned.add(String(messageId));
        reject(error);
        this.nextTurn();
      };
      disarm = time.schedule(wait.ms, () =>
        ended(
          wait.byCall
            ? new TimeoutError(callDeadlineSentence("read"))
            : new NetconfSessionError({ reason: "deadline", detail: "the device did not answer within the deadline" }),
        ),
      );
      onAbort = () => ended(stoppedError(time, "read"));
      time.signal.addEventListener("abort", onAbort, { once: true });
      this.pending = { messageId, closing: request.operation === "close-session", resolve, reject, settle };
      this.transport.write(framed);
    });
  }

  /**
   * This side's close, in the order RFC 4254 section 5.3 and RFC 6242 section 5 give it. Never `<kill-session>`,
   * requirement NC-S8.
   *
   *   1. From here no other request is sent: one made now is refused as closed by this side. A request already sent or
   *      already waiting its turn keeps its place.
   *   2. `<close-session>` is sent and its reply awaited, under `time`.
   *   3. The step that reads the reply ends this side of the channel (`Transport.end`, the channel's EOF), before
   *      anything else runs, so a device that answers and closes the channel in one burst reads the EOF first.
   *   4. The device closes the channel, which RFC 6242 section 5 requires of it; the close waits for that, the shorter
   *      of `limits.closeMs` and what `time` has left, and `time`'s signal ends the wait.
   *   5. The session ends as closed by this side and closes the transport, once.
   *
   * MEASURED before step 3 and 4 existed: the device received the channel's EOF and the disconnect in the same
   * millisecond, and none at all when its reply and its close arrived together, and libnetconf2 then logged "Timeout
   * for receiving SSH channel EOF from the client elapsed." for every session Studio closed.
   *
   * A close-session refused before it is sent, or whose wait ends, or that the device cuts, ends the session and closes
   * the transport at once. A session that already ended has already closed its transport, so there is nothing to send
   * and nothing left to close. A second call answers the first one's close.
   */
  close(time: CallTime): Promise<void> {
    if (this.ended) return Promise.resolve();
    this.closing ??= this.closeInOrder(time);
    return this.closing;
  }

  private async closeInOrder(time: CallTime): Promise<void> {
    try {
      await this.enqueue({ operation: "close-session" }, time);
      if (!this.ended) await this.awaitPeerClose(time);
    } catch {
      // A device that drops the channel on close is not an error worth reporting: the session is
      // over either way, which is the only thing this method promises.
    }
    this.end({ reason: "closed-by-us" });
  }

  /**
   * The wait for the device's close of the channel after it answered the close-session: the shorter of
   * `limits.closeMs` and what the closing call has left, ended also by the call's signal and by any ending of the
   * session. A call with no time left waits for nothing. It never fails: the close goes on either way.
   */
  private awaitPeerClose(time: CallTime): Promise<void> {
    let wait: ReturnType<typeof waitFor>;
    try {
      wait = waitFor(this.limits.closeMs, time, "read");
    } catch {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let disarm = (): void => {};
      const done = (): void => {
        disarm();
        time.signal.removeEventListener("abort", done);
        this.peerCloseWaiter = null;
        resolve();
      };
      disarm = time.schedule(wait.ms, done);
      time.signal.addEventListener("abort", done, { once: true });
      this.peerCloseWaiter = done;
    });
  }

  get notificationCount(): number {
    return this.notifications;
  }

  private onData(chunk: string): void {
    if (this.ended) return;
    const step = this.reader.feed(chunk);
    if (step.fault) {
      // One end, with the framing fault as its reason. A second call followed this one, describing
      // a framing fault as "a reply with no message-id": dead, because `end` keeps the FIRST reason
      // and ignores later ones, and wrong, because the two are different faults with different
      // answers. A reader told the stream broke looks at the wire; a reader told a reply carried no
      // id looks at the device's replies. The dead call could only ever have moved them the wrong
      // way, and a sentence that cannot run is still a sentence somebody will read.
      this.end({ reason: "framing", fault: step.fault });
      return;
    }
    for (const message of step.messages) {
      this.onMessage(message);
      if (this.ended) return;
    }
  }

  private onMessage(message: string): void {
    if (this.helloWaiter) {
      this.helloWaiter.resolve(message);
      return;
    }
    const id = messageIdOf(message);
    if (id === null) {
      if (localNameOf(firstElementTag(message)) === "notification") {
        // This provider sends no create-subscription, so a notification means the session is
        // carrying somebody else's subscription or the device sent one unasked. Either way it is
        // not a reply and it must not be counted as one.
        this.notifications += 1;
        return;
      }
      this.end({
        reason: "protocol",
        detail: "the device sent a reply with no message-id, so no reply can be matched to its request",
      });
      return;
    }
    if (this.abandoned.delete(id)) return;
    const pending = this.pending;
    if (!pending) return;
    if (id !== String(pending.messageId)) {
      pending.settle();
      this.pending = null;
      // The id is text the device chose, so the sentence does not quote it: it reaches the editor's refusal, and a
      // bidi override or kilobytes of text in it would read as part of Studio's own sentence.
      const end: SessionEnd = {
        reason: "protocol",
        detail: `the device answered request ${pending.messageId} with another request's message-id`,
      };
      this.end(end);
      pending.reject(new NetconfSessionError(end));
      return;
    }
    pending.settle();
    this.pending = null;
    if (pending.closing) {
      // This side's end of the channel, in the step that read the close-session's reply: a device's close of the
      // channel in the same burst is read after it.
      this.closeAnswered = true;
      this.transport.end();
    }
    pending.resolve(message);
    this.nextTurn();
  }

  /**
   * Ends the session, once, and closes its connection to the device.
   *
   * Every ending closes the transport, the device's as well as ours: a session that ended on a
   * framing fault, a protocol fault or a channel the device closed is over, and its SSH connection
   * has nothing left to carry. Closing it here rather than in `close()` is what reaches the endings
   * no caller asked for. This side's own close reaches here last, after the channel's EOF and the device's close of the
   * channel or the wait for it (`close`).
   */
  private end(end: SessionEnd): void {
    if (this.ended) return;
    this.ended = end;
    this.helloWaiter?.reject(new NetconfSessionError(end));
    const pending = this.pending;
    if (pending) {
      pending.settle();
      this.pending = null;
      pending.reject(new NetconfSessionError(end));
    }
    for (const turn of [...this.waiting]) turn.fail(new NetconfSessionError(end));
    this.peerCloseWaiter?.();
    this.transport.close();
  }
}

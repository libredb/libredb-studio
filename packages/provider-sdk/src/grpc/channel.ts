/**
 * The gRPC channel a provider dials with, its option set, and unary, bidirectional and server-streaming calls with a
 * deadline, the call's own AbortSignal and the sent or unsent notice. Nothing here knows about an engine, and no
 * provider is imported; each provider's adapter maps its own RPCs onto `openGrpcChannel` and hands it the method
 * definitions its descriptor loads. Server-only.
 */
import {
  type CallCredentials,
  type ChannelOptions,
  Client,
  type ClientDuplexStream,
  type ClientReadableStream,
  credentials,
  experimental,
  type MethodDefinition,
  Metadata,
  type ServiceError,
  status,
} from "@grpc/grpc-js";
import { LOOKUP_UNANSWERED, LOOKUP_UNSTATED, type LookupSource } from "../net/transport-core";
import { ClosingCredentials, grpcChannelCredentials } from "./credentials";
import {
  DIAL_RECORD_KEY,
  DialRecord,
  LOOKUP_SCHEME,
  LookupGatedCredentials,
  RUNTIME_LOOKUP,
  registerLookupResolver,
} from "./resolver";
import type { GrpcTlsOptions } from "./tls";

/**
 * How a channel retries a call, which each provider chooses and its doc states.
 * "transparent" is grpc-js's own default: only a call the server never processed (a refused or never-started stream)
 * is sent again, so a name that resolves to several servers fails over across them inside the channel.
 * "none" sets `grpc.enable_retries` 0: no call is ever sent twice, and every failure is the caller's explicit error.
 * Neither installs a retry policy, because no service config is ever loaded.
 */
type GrpcRetries = "transparent" | "none";

/** An HTTP/2 ping every 10 s while a call is open. */
const KEEPALIVE_TIME_MS = 10_000;
/** The connection dropped when a ping is unanswered for 6 s. */
const KEEPALIVE_TIMEOUT_MS = 6_000;

/**
 * The one option set every gRPC channel opened through this entry opens with, exactly:
 * no service config from DNS, so a `grpc_config=` TXT record installs no retry policy and no balancer;
 * the receive cap the caller passes, so no answer past it is read;
 * no proxy from the environment (`grpc_proxy`, `https_proxy`, `http_proxy`), so the endpoint itself is dialled, which
 * grpc-js otherwise asks to CONNECT to the endpoint (`mapProxyName`, http_proxy.ts);
 * the retry stance the caller passes (GrpcRetries): "none" sets `grpc.enable_retries` 0, "transparent" leaves the key
 * out;
 * an HTTP/2 ping every 10 s while a call is open, and the connection dropped when one is unanswered for 6 s, so a
 * server that stops answering without closing the connection (a lost host, a partition, a frozen VM) fails the call
 * it holds; grpc-js 1.14.7 sends no ping by default (`keepaliveTimeMs` -1, transport.ts);
 * and, with TLS, the TLS name override, so the TLS identity is the override in every TLS mode, never the dialled
 * address.
 * 10 s is twice the 5 s ping minimum every server this transport was measured against enforces (each provider doc
 * names its measurement); `grpc.keepalive_permit_without_calls` stays off, because such servers count a ping with no
 * call open as a strike.
 * Never set: `grpc.default_authority`, `grpc.max_send_message_length`, `grpc.default_compression_algorithm`.
 */
export function grpcChannelOptions(options: {
  readonly receiveCapBytes: number;
  readonly retries: GrpcRetries;
  readonly serverNameOverride?: string;
}): ChannelOptions {
  return {
    "grpc.service_config_disable_resolution": 1,
    "grpc.max_receive_message_length": options.receiveCapBytes,
    "grpc.enable_http_proxy": 0,
    ...(options.retries === "none" ? { "grpc.enable_retries": 0 } : {}),
    "grpc.keepalive_time_ms": KEEPALIVE_TIME_MS,
    "grpc.keepalive_timeout_ms": KEEPALIVE_TIMEOUT_MS,
    ...(options.serverNameOverride === undefined
      ? {}
      : { "grpc.ssl_target_name_override": options.serverNameOverride }),
  };
}

/** One call as a provider's adapter hands it to the channel. */
export interface GrpcCall {
  /** What the adapter attaches to this call, by metadata key; nothing else is sent. */
  readonly metadata: Readonly<Record<string, string>>;
  /** The gRPC deadline of this call. */
  readonly deadline: Date;
  /** The call's own signal: its abort is `call.cancel()`, and an abort before grpc-js picked a transport is `unsent`. */
  readonly signal: AbortSignal;
}

export interface GrpcChannelConfig {
  /** `dns:<host>:<port>` from validated parts (`grpcTarget`), never a server's string; no other form is taken. */
  readonly target: string;
  /**
   * Stated, never defaulted: the source of the lookup that answers every address this channel dials, `/net`'s
   * `LookupSource`. It is asked once, when the channel opens, with the target's bare host (an IPv6 literal without its
   * brackets): it throws its refusal, answers the lookup, or answers null for the runtime's own resolver. A provider
   * package passes its call's socket egress service, `(host) => ctx.socketEgress.lookup(host)`.
   */
  readonly lookup: LookupSource;
  /** Undefined is plaintext. */
  readonly tls?: GrpcTlsOptions;
  /** `grpc.max_receive_message_length`; required, no default. */
  readonly receiveCapBytes: number;
  /** The provider's retry stance; required, no default. */
  readonly retries: GrpcRetries;
  /** The provider's error for a call its own signal ended before grpc-js gave it a transport. */
  readonly unsent: (status: ServiceError) => Error;
}

/** One bidirectional stream, read in flowing mode: messages in order, then the end or the call's error. */
export interface GrpcBidiStream {
  write(message: object): void;
  /** The next message; undefined once the server ended the stream; a rejection with the call's error. */
  read(): Promise<object | undefined>;
  /** grpc-js `call.cancel()`; the stream leaves the channel's open set. */
  cancel(): void;
}

export interface GrpcServerStreamLimits {
  /** Received serialized bytes at which the stream cancels itself; required, no default. */
  readonly maxReceivedBytes: number;
}

/** One server stream, read in paused mode by one reader at a time: each read() is awaited before the next. */
export interface GrpcServerStream {
  /** The next message; undefined at the server's end, after cancel() or past the limit; rejects with the call's failure. */
  read(): Promise<object | undefined>;
  /** Serialized bytes received so far, counted in the wrapped responseDeserialize, read-ahead included. */
  readonly receivedBytes: number;
  /** True once the stream ended by cancel() or by its limit, never by the server's end. */
  readonly truncated: boolean;
  /** Ends the call; pending and later reads answer undefined. Idempotent. */
  cancel(): void;
}

/** The channel of one provider connection; messages are the provider descriptor's, as its loader options read them. */
export interface GrpcChannel {
  unary(method: MethodDefinition<object, object>, request: object, call: GrpcCall): Promise<object>;
  bidiStream(method: MethodDefinition<object, object>, call: GrpcCall): GrpcBidiStream;
  serverStream(
    method: MethodDefinition<object, object>,
    request: object,
    call: GrpcCall,
    limits: GrpcServerStreamLimits,
  ): GrpcServerStream;
  /** Cancels every stream still open, closes the grpc-js client, then ends every socket the credentials hold. */
  close(): void;
}

/** The refusal of a target that is not `dns:<host>:<port>` with no authority part. */
const INVALID_TARGET = "Invalid gRPC target: expected dns:<host>:<port>, as grpcTarget writes it";

/** The host and port of a `dns:<host>:<port>` target, the host bare; a RangeError for any other form. */
function targetParts(target: string): { readonly host: string; readonly port: number; readonly path: string } {
  const path = target.startsWith("dns:") && !target.startsWith("dns:/") ? target.slice("dns:".length) : "";
  const parts = path === "" ? null : experimental.splitHostPort(path);
  if (parts === null || parts.host === "" || parts.port === undefined) throw new RangeError(INVALID_TARGET);
  return { host: parts.host, port: parts.port, path };
}

/**
 * Opens the channel; sends nothing and dials nothing. The target is read first, then the caller's lookup source is
 * asked once with its bare host, and what the source throws, the refusal of a literal it does not admit among them,
 * is thrown as raised, before any grpc-js object exists. The channel is built on the SDK's own scheme
 * (`LOOKUP_SCHEME`, resolver.ts) over `ClosingCredentials(LookupGatedCredentials(grpcChannelCredentials(config.tls)))`,
 * so every address it dials is one the answered lookup gave, and its authority, TLS server name and checked name are
 * what a `dns:` target gives. `GRPC_NODE_USE_ALTERNATIVE_RESOLVER` and a `dns://<server>/` authority therefore never
 * reach these channels.
 */
export function openGrpcChannel(config: GrpcChannelConfig): GrpcChannel {
  const { host, port, path } = targetParts(config.target);
  if (typeof config.lookup !== "function") throw new TypeError(LOOKUP_UNSTATED);
  const answered = config.lookup(host);
  if (answered !== null && typeof answered !== "function") throw new TypeError(LOOKUP_UNANSWERED);
  const record = new DialRecord(answered ?? RUNTIME_LOOKUP, host, port);
  registerLookupResolver();
  const closing = new ClosingCredentials(new LookupGatedCredentials(grpcChannelCredentials(config.tls), record));
  const client = new Client(`${LOOKUP_SCHEME}:${path}`, closing, {
    ...grpcChannelOptions({
      receiveCapBytes: config.receiveCapBytes,
      retries: config.retries,
      ...(config.tls === undefined ? {} : { serverNameOverride: config.tls.serverNameOverride }),
    }),
    [DIAL_RECORD_KEY]: record,
  });
  const streams = new Set<{ cancel(): void }>();
  const failed: FailureRule = { unsent: config.unsent, record };
  return {
    unary: (method, request, call) => unaryCall(client, method, request, call, failed),
    bidiStream: (method, call) => openStream(client, method, call, streams, failed),
    serverStream: (method, request, call, limits) =>
      openServerStream(client, method, request, call, limits, streams, failed),
    close: () => {
      // Each stream ends with call.cancel(), grpc-js's close() releases the subchannels, and every socket they still
      // hold ends last, whatever it waits for.
      for (const stream of streams) stream.cancel();
      client.close();
      closing.endEverySocket();
    },
  };
}

function metadataOf(call: GrpcCall): Metadata {
  const metadata = new Metadata();
  for (const [key, value] of Object.entries(call.metadata)) metadata.set(key, value);
  return metadata;
}

/** Ends a call through `cancel` when its signal aborts, at once when it already has; returns the listener's removal. */
function cancelOnAbort(signal: AbortSignal, cancel: () => void): () => void {
  if (signal.aborted) {
    cancel();
    return () => undefined;
  }
  signal.addEventListener("abort", cancel, { once: true });
  return () => signal.removeEventListener("abort", cancel);
}

/**
 * Whether grpc-js gave a call a transport. grpc-js 1.14.7 asks a call's credentials for its metadata only once
 * a pick has handed it a connected subchannel, right before it opens the call's stream (`LoadBalancingCall.doPick`,
 * load-balancing-call.ts near 183), so a call never asked was still waiting for name resolution, its metadata filters or
 * its LB pick, and its request never left; a call asked is read as one whose request may have left. These credentials
 * add no metadata and only note that ask.
 */
function pickNotice(): { readonly credentials: CallCredentials; readonly picked: () => boolean } {
  let picked = false;
  return {
    credentials: credentials.createFromMetadataGenerator((_options, callback) => {
      picked = true;
      callback(null, new Metadata());
    }),
    picked: () => picked,
  };
}

/** What a call's failure is read with: the provider's `unsent` error and the channel's dial record. */
interface FailureRule {
  readonly unsent: GrpcChannelConfig["unsent"];
  readonly record: DialRecord;
}

/**
 * The failure a call raises: the provider's `unsent` error for a call its own signal ended before grpc-js gave it a
 * transport, which grpc-js words as it words a cancel after the send, so that the provider reads the request as never
 * sent; then, for an UNAVAILABLE status on a call grpc-js never gave a transport while the latest answer of the
 * channel's lookup is a refusal, that refusal, the very object the lookup raised, so the caller reads its own refusal
 * and nothing was sent; else grpc-js's own error.
 */
function callFailure(error: ServiceError, signal: AbortSignal, picked: boolean, rule: FailureRule): Error {
  if (signal.aborted && !picked) return rule.unsent(error);
  const refusal = rule.record.refusal();
  if (!picked && error.code === status.UNAVAILABLE && refusal !== null) return refusal as Error;
  return error;
}

function unaryCall(
  client: Client,
  method: MethodDefinition<object, object>,
  request: object,
  call: GrpcCall,
  rule: FailureRule,
): Promise<object> {
  const pick = pickNotice();
  return new Promise<object>((resolve, reject) => {
    // grpc-js answers after this function returns, so the listener's removal is in place by then.
    let release: () => void = () => undefined;
    const pending = client.makeUnaryRequest(
      method.path,
      method.requestSerialize,
      method.responseDeserialize,
      request,
      metadataOf(call),
      { deadline: call.deadline, credentials: pick.credentials },
      (error, value) => {
        release();
        if (error) reject(callFailure(error, call.signal, pick.picked(), rule));
        else resolve(value as object);
      },
    );
    release = cancelOnAbort(call.signal, () => pending.cancel());
  });
}

/**
 * A read() of a bidirectional stream waiting for the next message, the end or the call's error. A module-level type,
 * so no type-only line sits inside openStream: a test process that never opens a bidirectional stream reports the
 * function's whole span, and scripts/merge-lcov.mjs would count such a line as coverable and missed.
 */
interface PendingRead {
  readonly resolve: (message: object | undefined) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * A grpc-js bidirectional stream as the adapter reads it: messages in order, then the end or the call's error. It is
 * one of `open` until it is cancelled, so the channel's close() can cancel it first.
 */
function openStream(
  client: Client,
  method: MethodDefinition<object, object>,
  call: GrpcCall,
  open: Set<{ cancel(): void }>,
  rule: FailureRule,
): GrpcBidiStream {
  const pick = pickNotice();
  const duplex: ClientDuplexStream<object, object> = client.makeBidiStreamRequest(
    method.path,
    method.requestSerialize,
    method.responseDeserialize,
    metadataOf(call),
    { deadline: call.deadline, credentials: pick.credentials },
  );
  const received: object[] = [];
  const waiting: PendingRead[] = [];
  let ended = false;
  let failure: { readonly error: unknown } | undefined;
  duplex.on("data", (message: object) => {
    const reader = waiting.shift();
    if (reader === undefined) received.push(message);
    else reader.resolve(message);
  });
  duplex.on("end", () => {
    ended = true;
    for (const reader of waiting.splice(0)) reader.resolve(undefined);
  });
  // grpc-js emits a failed call's error before its end, so a reader meets the error, never a clean end.
  duplex.on("error", (error: ServiceError) => {
    const raised = callFailure(error, call.signal, pick.picked(), rule);
    failure = { error: raised };
    for (const reader of waiting.splice(0)) reader.reject(raised);
  });
  const release = cancelOnAbort(call.signal, () => duplex.cancel());
  const stream: GrpcBidiStream = {
    write: (message) => {
      duplex.write(message);
    },
    read: () => {
      const message = received.shift();
      if (message !== undefined) return Promise.resolve(message);
      if (failure !== undefined) return Promise.reject(failure.error);
      if (ended) return Promise.resolve(undefined);
      return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    },
    cancel: () => {
      open.delete(stream);
      release();
      duplex.cancel();
    },
  };
  open.add(stream);
  return stream;
}

/**
 * A grpc-js server stream as the adapter reads it: paused, one message per read(), with a received-byte limit that
 * ends the call from inside the deserializer. grpc-js deserializes up to sixteen messages ahead of a paused reader,
 * so the bytes are counted where they arrive, and every counted message is kept in the stream's own queue: the
 * reader gets exactly the messages that were counted, the one that reached the limit included, whatever grpc-js
 * keeps buffered after a cancel. It is one of `open` until it ends in any way.
 */
function openServerStream(
  client: Client,
  method: MethodDefinition<object, object>,
  request: object,
  call: GrpcCall,
  limits: GrpcServerStreamLimits,
  open: Set<{ cancel(): void }>,
  rule: FailureRule,
): GrpcServerStream {
  if (!Number.isInteger(limits.maxReceivedBytes) || limits.maxReceivedBytes < 1) {
    throw new RangeError("maxReceivedBytes must be a whole number of at least 1");
  }
  const pick = pickNotice();
  const queued: object[] = [];
  let receivedBytes = 0;
  let truncated = false; // by cancel() or by the limit
  let dropped = false; // by cancel(): what was not read is gone
  let ended = false;
  let failure: { readonly error: unknown } | undefined;
  let taken = 0; // messages handed to the reader
  let drained = 0; // messages taken out of grpc-js's own buffer, which keeps HTTP/2 flow control moving
  let wake: (() => void) | undefined;
  const notify = () => {
    const waiting = wake;
    wake = undefined;
    waiting?.();
  };
  const readable: ClientReadableStream<object> = client.makeServerStreamRequest(
    method.path,
    method.requestSerialize,
    (buffer: Buffer) => {
      // Nothing after the limit or a cancel is counted or kept.
      if (truncated) return method.responseDeserialize(buffer);
      receivedBytes += buffer.length;
      const message = method.responseDeserialize(buffer);
      queued.push(message);
      if (receivedBytes >= limits.maxReceivedBytes) {
        truncated = true;
        readable.cancel();
      }
      return message;
    },
    request,
    metadataOf(call),
    { deadline: call.deadline, credentials: pick.credentials },
  );
  // What the channel's close() and the call's abort run: grpc-js's cancel, whose status then fails the reads.
  const entry = { cancel: () => readable.cancel() };
  const release = cancelOnAbort(call.signal, entry.cancel);
  const finish = () => {
    open.delete(entry);
    release();
    notify();
  };
  readable.on("readable", notify);
  readable.on("end", () => {
    ended = true;
    finish();
  });
  // After a truncation the status grpc-js raises is the cancel this stream asked for, so it is not a failure.
  readable.on("error", (error: ServiceError) => {
    if (!truncated) failure = { error: callFailure(error, call.signal, pick.picked(), rule) };
    finish();
  });
  open.add(entry);
  const drain = () => {
    while (drained < taken && readable.read() !== null) drained++;
  };
  return {
    get receivedBytes() {
      return receivedBytes;
    },
    get truncated() {
      return truncated;
    },
    read: async () => {
      for (;;) {
        if (dropped) return undefined;
        if (failure !== undefined) throw failure.error;
        const message = queued.shift();
        if (message !== undefined) {
          taken++;
          drain();
          return message;
        }
        if (ended || truncated) return undefined;
        // Asking grpc-js for a message is what requests the next one from the server. Its answer is always null
        // here: grpc-js hands a message to the deserializer only after a promise resolves, never inside read(), and
        // drain() has taken every message the reader was given, so its buffer is empty.
        readable.read();
        // oxlint-disable-next-line no-await-in-loop -- one reader waits for the stream's next event.
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
    cancel: () => {
      if (dropped) return;
      dropped = true;
      truncated = true;
      queued.length = 0;
      readable.cancel();
      finish();
    },
  };
}

/**
 * How a channel of this entry dials only addresses its caller's lookup answered: a grpc-js resolver of the SDK's own
 * scheme, which hands grpc-js IP literals only, and a gate in the channel's credentials, which holds every TCP connect
 * until the lookup in flight has answered and refuses it while that answer is a refusal.
 *
 * grpc-js resolves a `dns:` target's name itself, so a check of the name before the dial would be believed and not
 * hold. A channel of this entry is built on `<LOOKUP_SCHEME>:<host>:<port>` instead, and the resolver registered for
 * that scheme (`experimental.registerResolver`, a documented hook) asks the channel's own lookup, the one its caller's
 * lookup source answered when the channel opened, and publishes only the IP literals that lookup answered. grpc-js
 * dials each published address with `net.connect` and no lookup of its own (grpc-js 1.14.7, `transport.ts`), and an IP
 * literal reaches no resolver, so no name grpc-js could resolve on its own ever reaches a socket.
 *
 * The lookup reaches the resolver in a per-channel dial record, handed through one channel option whose key starts
 * with `experimental.SUBCHANNEL_ARGS_EXCLUDE_KEY_PREFIX`: grpc-js hands a resolver its channel's options and leaves
 * such keys out of the subchannel arguments, so the subchannel pool key is unchanged. The resolver throws when the
 * record did not reach it, so a grpc-js change that stops passing the options fails the channel's first call, never
 * silently.
 *
 * Why the gate: after a connection drops, grpc-js asks the resolver again and, in the same turn, dials the address it
 * holds (`ResolvingLoadBalancer.exitIdle`), so a late refusal of the lookup would land after that dial. The gate is
 * the connector's `waitForReady()`, which grpc-js awaits before every TCP connect (the hook `ClosingCredentials` uses
 * to refuse a dial after close): it waits for the lookup in flight, then refuses while the latest answer is a refusal.
 * An error result alone would not stop that dial, since grpc-js keeps the addresses it holds when a resolution fails.
 *
 * What it does not give: a dial grpc-js already requested toward an address of an earlier answer can still go out
 * after a later answer admitted a different set, because a connector is not told its address; that address was itself
 * answered by the lookup. A connection already established is not checked again. And when the lookup fails with the
 * resolver's own error (`syscall` "getaddrinfo", such as ENOTFOUND), the addresses an earlier answer admitted stay
 * dialable, as under grpc-js's own resolver.
 *
 * Nothing here knows about an engine. Server-only.
 */
import { type LookupAddress, lookup as runtimeLookup } from "node:dns";
import { isIP, type LookupFunction, type Socket } from "node:net";
import {
  type CallCredentials,
  ChannelCredentials,
  type ChannelOptions,
  experimental,
  Metadata,
  status,
} from "@grpc/grpc-js";

/**
 * The scheme a channel of this entry is built on, registered with grpc-js when a channel opens. Every SDK copy that
 * shares one grpc-js registers the same class shape under it, with the same record key and the same authority rule.
 */
export const LOOKUP_SCHEME = "provider-sdk-lookup";

/** The channel option that carries the dial record to the resolver, left out of the subchannel arguments. */
export const DIAL_RECORD_KEY = `${experimental.SUBCHANNEL_ARGS_EXCLUDE_KEY_PREFIX}.provider_sdk_dial_record`;

/** What the resolver throws when it was built without its channel's dial record. */
const RECORD_MISSING =
  "The gRPC resolver was built without its channel's dial record, so it resolves nothing: the installed grpc-js no longer hands a resolver its channel's options";

/** The refusal of an answer holding anything but IP literals of their stated family, or holding none. */
const UNUSABLE_ANSWER = "The channel's lookup answered something other than IP addresses, so nothing was dialled";

/** The refusal of a lookup that failed with a value that is not an object. */
const NOT_AN_ERROR = "The channel's lookup failed with a value that is not an error object, so nothing was dialled";

/** The details grpc-js reads for a resolution the lookup refused; a call with no transport reads the refusal itself. */
const REFUSED_DETAILS = "Name resolution was refused by the channel's lookup";

/**
 * One channel's dial state, shared by its resolver and its gate: the lookup the caller's source answered, the host and
 * port of the target, the refusal the latest answer holds, and whether a lookup is in flight.
 */
export class DialRecord {
  /** The latest answer's refusal, the very object the lookup raised; null once an answer admitted addresses. */
  private latestRefusal: object | null = null;
  /** Settles when the lookup in flight has answered and its answer was published. */
  private pending: Promise<void> | null = null;
  private release: (() => void) | null = null;

  constructor(
    readonly lookup: LookupFunction,
    readonly host: string,
    readonly port: number,
  ) {}

  /** The refusal the latest answer holds, or null. */
  refusal(): object | null {
    return this.latestRefusal;
  }

  refused(refusal: object | null): void {
    this.latestRefusal = refusal;
  }

  /** A lookup started: the gate waits from here until `settle()`. */
  hold(): void {
    if (this.pending !== null) return;
    this.pending = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  /** The lookup's answer was published: the gate may read it. */
  settle(): void {
    const release = this.release;
    this.pending = null;
    this.release = null;
    release?.();
  }

  /** Resolves once no lookup is in flight. */
  settled(): Promise<void> {
    return this.pending ?? Promise.resolve();
  }
}

/** The lookup a source's null answer stands for: the runtime's own, the call grpc-js's own resolver makes. */
export const RUNTIME_LOOKUP: LookupFunction = runtimeLookup as LookupFunction;

/** The addresses of an answer, or null when it holds anything but IP literals of their stated family, or none. */
function addressesOf(answer: unknown, family: unknown): string[] | null {
  const entries: readonly unknown[] = Array.isArray(answer) ? answer : [{ address: answer, family }];
  if (entries.length === 0) return null;
  const addresses: string[] = [];
  for (const entry of entries) {
    const { address, family: stated } = (entry ?? {}) as Partial<LookupAddress>;
    if (typeof address !== "string" || (stated !== 4 && stated !== 6) || isIP(address) !== stated) return null;
    addresses.push(address);
  }
  return addresses;
}

/** Whether `error` is the resolver's own failure, which grpc-js's own resolver would have met too. */
function isResolverError(error: object): boolean {
  return (error as NodeJS.ErrnoException).syscall === "getaddrinfo";
}

/**
 * The resolver of LOOKUP_SCHEME. A literal host is published once per life, never asked of the lookup (the caller's
 * source checked it when the channel opened). A name is asked of the record's lookup with `{ all: true }`, one lookup
 * in flight at most; a request that arrives while an answer is being published is not a new question, which bounds
 * re-resolution by the subchannels' own backoff, since grpc-js's pick_first asks again inside a publication whose
 * addresses all failed. An answer is published only when every entry is an IP literal of its stated family; the
 * resolver's own error is published in grpc-js's own words; any other error is kept on the record as the refusal and
 * published as UNAVAILABLE. Every answer is handled in a later turn, so a lookup that calls back at once is never
 * answered inside `updateResolution()`. `destroy()` forgets the answer in flight, since grpc-js reuses the instance
 * after its idle timeout.
 */
class LookupResolver implements experimental.Resolver {
  private readonly record: DialRecord;
  /** `<host>:<port>` as the target writes it, an IPv6 literal in brackets. */
  private readonly path: string;
  private readonly literal: boolean;
  private generation = 0;
  private inFlight = false;
  private publishing = false;
  private literalPublished = false;

  constructor(
    target: experimental.GrpcUri,
    private readonly listener: experimental.ResolverListener,
    options: ChannelOptions,
  ) {
    const record: unknown = options[DIAL_RECORD_KEY];
    if (!(record instanceof DialRecord)) throw new Error(RECORD_MISSING);
    this.record = record;
    this.path = target.path;
    this.literal = isIP(record.host) !== 0;
  }

  /** The authority grpc-js's own `dns:` resolver answers: the target's `<host>:<port>`, as written. */
  static getDefaultAuthority(target: experimental.GrpcUri): string {
    return target.path;
  }

  updateResolution(): void {
    if (this.publishing || this.inFlight) return;
    const { host } = this.record;
    if (this.literal) {
      if (this.literalPublished) return;
      this.literalPublished = true;
      this.ask((answer) => answer(null, host, isIP(host)));
      return;
    }
    this.ask((answer) => this.record.lookup(host, { all: true }, answer as Parameters<LookupFunction>[2]));
  }

  /**
   * Forgets the answer in flight, which is then never published, and resets. The record stays held until the next
   * answer, so a connector waiting at the gate dials nothing on the forgotten one.
   */
  destroy(): void {
    this.generation++;
    this.inFlight = false;
    this.literalPublished = false;
  }

  /** Starts one question; its answer is handled in a later turn, only by the generation that asked, and only once. */
  private ask(start: (answer: (error: unknown, answer?: unknown, family?: unknown) => void) => void): void {
    const generation = this.generation;
    this.inFlight = true;
    this.record.hold();
    let answered = false;
    const answer = (error: unknown, addresses?: unknown, family?: unknown): void => {
      if (answered) return;
      answered = true;
      setImmediate(() => this.answered(generation, error, addresses, family));
    };
    try {
      start(answer);
    } catch (thrown) {
      // A lookup that throws is a refusal with what it threw, never a crash inside grpc-js's call start.
      answer(thrown ?? new Error(NOT_AN_ERROR));
    }
  }

  private answered(generation: number, error: unknown, answer: unknown, family: unknown): void {
    if (generation !== this.generation) return;
    this.inFlight = false;
    if (error !== null && error !== undefined) {
      if (typeof error !== "object") {
        this.refuse(new Error(NOT_AN_ERROR));
      } else if (isResolverError(error)) {
        this.record.refused(null);
        this.publish(
          experimental.statusOrFromError({
            code: status.UNAVAILABLE,
            details: `Name resolution failed for target dns:${this.path}`,
            metadata: new Metadata(),
          }),
        );
      } else {
        this.refuse(error);
      }
      return;
    }
    const addresses = addressesOf(answer, family);
    if (addresses === null) {
      this.refuse(new Error(UNUSABLE_ANSWER));
      return;
    }
    this.record.refused(null);
    const { port } = this.record;
    this.publish(experimental.statusOrFromValue(addresses.map((host) => ({ addresses: [{ host, port }] }))));
  }

  private refuse(refusal: object): void {
    this.record.refused(refusal);
    this.publish(
      experimental.statusOrFromError({ code: status.UNAVAILABLE, details: REFUSED_DETAILS, metadata: new Metadata() }),
    );
  }

  private publish(result: Parameters<experimental.ResolverListener>[0]): void {
    this.publishing = true;
    try {
      this.listener(result, {}, null, "");
    } finally {
      this.publishing = false;
      this.record.settle();
    }
  }
}

/** Registers the resolver under LOOKUP_SCHEME; idempotent, and called by every open, so importing changes nothing. */
export function registerLookupResolver(): void {
  experimental.registerResolver(LOOKUP_SCHEME, LookupResolver);
}

/** What the gate refuses a dial with while the latest answer is a refusal; the call reads the refusal itself. */
const DIAL_REFUSED = "The channel's lookup refused this address, so it was not dialled";

/**
 * grpc-js's own credentials, plaintext or TLS, with the gate: each connector's `waitForReady()` waits for the lookup in
 * flight and refuses while the record holds a refusal, before it defers to the inner connector. The credentials equal
 * only themselves, as ClosingCredentials do.
 */
export class LookupGatedCredentials extends ChannelCredentials {
  constructor(
    private readonly inner: ChannelCredentials,
    private readonly record: DialRecord,
  ) {
    super();
  }

  _isSecure(): boolean {
    return this.inner._isSecure();
  }

  _equals(other: ChannelCredentials): boolean {
    return other === this;
  }

  _createSecureConnector(
    channelTarget: experimental.GrpcUri,
    options: ChannelOptions,
    callCredentials?: CallCredentials,
  ): experimental.SecureConnector {
    const inner = this.inner._createSecureConnector(channelTarget, options, callCredentials);
    const record = this.record;
    return {
      connect: (socket: Socket) => inner.connect(socket),
      waitForReady: async () => {
        await record.settled();
        if (record.refusal() !== null) throw new Error(DIAL_REFUSED);
        return inner.waitForReady();
      },
      getCallCredentials: () => inner.getCallCredentials(),
      destroy: () => inner.destroy(),
    };
  }
}

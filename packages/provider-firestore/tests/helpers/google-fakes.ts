/**
 * Fakes for the tests of the package's Google sign-in (src/google): the IO a credential chain reads through (the
 * declared environment as the SDK's reader, files with errno codes, home directory, platform), a clock with
 * hand-fired deadlines, a failure factory whose every failure is a `FakeTransportFailure`, and a transport factory
 * that records every lane it builds with its options and requests and answers each request from a script.
 * A copy of Studio's own auth fakes (tests/helpers/auth-fakes.ts at e2f35740b), over the SDK's text transport types.
 *
 * A request settles the way the SDK's text transport settles one: its signal aborting rejects it with a failure of
 * kind "timeout" when the reason is a TimeoutError DOMException and "aborted" otherwise, and close() rejects every
 * request still in flight with kind "aborted".
 *
 * Every credential a test signs with or pastes is made at run time: an RSA key by `generateKeyPairSync`, every
 * secret, token and key id by `crypto.randomUUID()`, so no fabricated credential is written in the source.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { EnvReader } from "@libredb/provider-sdk/calls";
import type {
  TextRequest,
  TextResponse,
  TextTransport,
  TextTransportOptions,
  TransportFailureKind,
  TransportFailures,
} from "@libredb/provider-sdk/net";

export const FIXED_NOW = Date.UTC(2026, 9, 12, 12, 0, 0);

/** A request that did not complete, as the fake factory builds it: the SDK's kind and the sentence. */
export class FakeTransportFailure extends Error {
  constructor(
    readonly kind: TransportFailureKind,
    message: string,
  ) {
    super(message);
    this.name = "FakeTransportFailure";
  }
}

/** A refusal before any socket, as the fake factory builds it. */
export class FakeRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FakeRefusal";
  }
}

export const FAKE_FAILURES: TransportFailures = Object.freeze({
  refusal: (message: string) => new FakeRefusal(message),
  failure: (kind: TransportFailureKind, message: string) => new FakeTransportFailure(kind, message),
  unreachable: (endpoint: string) => new FakeTransportFailure("unreachable", `fake unreachable ${endpoint}`),
});

/** A PKCS #8 RSA key pair in PEM, made at run time. */
export function rsaKeyPair(modulusLength = 2048): { readonly privateKey: string; readonly publicKey: string } {
  return generateKeyPairSync("rsa", {
    modulusLength,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
}

/** A Google access token's shape (`ya29.` and URL-safe characters), made at run time. */
export function accessToken(): string {
  return `ya29.${randomUUID()}`;
}

export interface FakeIoOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly files?: Readonly<Record<string, string>>;
  /** A path whose read throws an Error carrying this errno code. */
  readonly fileErrors?: Readonly<Record<string, string>>;
  readonly home?: string;
  readonly platform?: string;
}

export interface FakeIo {
  readonly env: EnvReader;
  readFile(path: string): string;
  homeDir(): string;
  readonly platform: string;
  /** Every environment variable name read, in order, repeats included. */
  readonly envReads: string[];
  readonly fileReads: string[];
}

/** An IO whose environment and files are the ones given; any other path is absent (ENOENT). */
export function fakeIo(options: FakeIoOptions = {}): FakeIo {
  const envReads: string[] = [];
  const fileReads: string[] = [];
  const values: Readonly<Record<string, string>> = Object.freeze({ ...options.env });
  return {
    env: {
      get(name) {
        envReads.push(name);
        return Object.hasOwn(values, name) ? values[name] : undefined;
      },
    },
    readFile: (path) => {
      fileReads.push(path);
      const code = options.fileErrors?.[path];
      if (code !== undefined) throw Object.assign(new Error(`fake ${code}`), { code });
      const text = options.files?.[path];
      if (text === undefined) throw Object.assign(new Error("fake ENOENT"), { code: "ENOENT" });
      return text;
    },
    homeDir: () => options.home ?? "/home/studio",
    platform: options.platform ?? "linux",
    envReads,
    fileReads,
  };
}

export interface FakeDeadline {
  readonly ms: number;
  readonly controller: AbortController;
}

export interface FakeClock {
  now(): number;
  timeoutSignal(ms: number): AbortSignal;
  setClock(ms: number): void;
  readonly deadlines: FakeDeadline[];
  /** Aborts the deadline signal at `index` with a TimeoutError DOMException, as AbortSignal.timeout does. */
  fireDeadline(index: number): void;
}

export function fakeClock(start = FIXED_NOW): FakeClock {
  let clock = start;
  const deadlines: FakeDeadline[] = [];
  return {
    now: () => clock,
    timeoutSignal: (ms) => {
      const controller = new AbortController();
      deadlines.push({ ms, controller });
      return controller.signal;
    },
    setClock: (ms) => {
      clock = ms;
    },
    deadlines,
    fireDeadline: (index) => deadlines[index].controller.abort(new DOMException("deadline", "TimeoutError")),
  };
}

export type FakeAnswer<L extends string> = (request: TextRequest, lane: L) => TextResponse | Promise<TextResponse>;

export interface FakeLane<L extends string> {
  readonly lane: L;
  readonly options: TextTransportOptions;
  readonly requests: TextRequest[];
  closed: number;
}

export interface FakeTransports<L extends string> {
  createTransport(options: TextTransportOptions, lane: L): TextTransport;
  readonly lanes: FakeLane<L>[];
}

export function jsonAnswer(body: unknown, status = 200): TextResponse {
  return { status, contentType: "application/json", retryAfter: null, text: JSON.stringify(body) };
}

export function tokenAnswer(token: string, expiresIn = 3600): TextResponse {
  return jsonAnswer({ access_token: token, expires_in: expiresIn, token_type: "Bearer" });
}

/** A promise the test settles by hand. */
export function held<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve: (value) => resolve(value) };
}

function abortFailure(signal: AbortSignal): FakeTransportFailure {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError"
    ? new FakeTransportFailure("timeout", "fake deadline")
    : new FakeTransportFailure("aborted", "fake cancel");
}

/** A transport factory whose every transport is recorded and answered by `answer`. */
export function fakeTransports<L extends string>(answer: FakeAnswer<L> = () => jsonAnswer({})): FakeTransports<L> {
  const lanes: FakeLane<L>[] = [];
  const createTransport = (options: TextTransportOptions, lane: L): TextTransport => {
    const entry: FakeLane<L> = { lane, options, requests: [], closed: 0 };
    lanes.push(entry);
    const inFlight = new Set<(error: FakeTransportFailure) => void>();
    return {
      request(request) {
        entry.requests.push(request);
        return new Promise<TextResponse>((resolve, reject) => {
          let settled = false;
          const settle = () => {
            settled = true;
            inFlight.delete(fail);
            request.signal.removeEventListener("abort", onAbort);
          };
          const fail = (error: FakeTransportFailure) => {
            if (settled) return;
            settle();
            reject(error);
          };
          const onAbort = () => fail(abortFailure(request.signal));
          if (request.signal.aborted) {
            onAbort();
            return;
          }
          inFlight.add(fail);
          request.signal.addEventListener("abort", onAbort, { once: true });
          Promise.resolve()
            .then(() => answer(request, lane))
            .then(
              (response) => {
                if (settled) return;
                settle();
                resolve(response);
              },
              (error: unknown) => {
                if (settled) return;
                settle();
                reject(error);
              },
            );
        });
      },
      close() {
        entry.closed += 1;
        for (const fail of [...inFlight]) fail(new FakeTransportFailure("aborted", "fake transport closed"));
      },
    };
  };
  return { createTransport, lanes };
}

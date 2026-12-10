/**
 * The channel's lookup cases of the SDK's grpc entry, as both runtimes run them: under Bun inside
 * packages/provider-sdk/tests/grpc/channel.test.ts, and under Node in a child that runs a bundle of this module
 * (packages/provider-sdk/tests/grpc/lookup-runtimes.test.ts), so both run the same code against the same fixtures.
 * No bun:test and no Bun global: this module loads in Node.
 *
 * Every listener binds a loopback address of this host; the names are `localhost`, which the system resolves to the
 * planted listener, and `<random UUID>.invalid`, which only a test lookup resolves. A case answers facts with no port
 * and no timestamp in them, so the two runtimes' facts compare equal.
 */
import { randomUUID } from "node:crypto";
import net, { type AddressInfo, type LookupFunction, type Socket } from "node:net";
import tls from "node:tls";
import {
  Client,
  type MethodDefinition,
  Metadata,
  Server,
  ServerCredentials,
  type ServerUnaryCall,
  type sendUnaryData,
} from "@grpc/grpc-js";
import {
  type GrpcCall,
  type GrpcChannel,
  type GrpcTlsOptions,
  grpcChannelCredentials,
  grpcChannelOptions,
  openGrpcChannel,
} from "@libredb/provider-sdk/grpc";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";

const identity = (value: Buffer): Buffer => value;

/** One unary method on Buffer serializers: the server answers the `:authority` it saw. */
const HOST = {
  path: "/transport.Lookup/Host",
  requestStream: false,
  responseStream: false,
  requestSerialize: identity,
  requestDeserialize: identity,
  responseSerialize: identity,
  responseDeserialize: identity,
} as unknown as MethodDefinition<object, object>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const callOf = (ms = 5000): GrpcCall => ({
  metadata: {},
  deadline: new Date(Date.now() + ms),
  signal: new AbortController().signal,
});

const unsentNever = (): Error => {
  throw new Error("unsent was called, though no call of these cases is aborted");
};

/** What a settled call answered: the authority the server saw, or the failure's own fields. */
type Settled =
  | { readonly ok: true; readonly authority: string }
  | { readonly ok: false; readonly error: unknown; readonly code: unknown; readonly details: string };

/** Settles `pending` with a plain await, so a case never asserts on a promise a later timer settles. */
async function settle(pending: Promise<object>): Promise<Settled> {
  try {
    const answer = (await pending) as Buffer;
    return { ok: true, authority: answer.toString() };
  } catch (error) {
    const { code, details } = (error ?? {}) as { code?: unknown; details?: unknown };
    return { ok: false, error, code, details: typeof details === "string" ? details : "" };
  }
}

/**
 * `text` with every `:port` written as `:<port>` and grpc-js's timestamps removed, so runtimes and runs compare. The
 * port is matched after its colon and before a non-digit, since the refused port is one digit that other numbers and a
 * random UUID's text also hold.
 */
const portless = (text: string, ...ports: number[]): string =>
  ports
    .reduce((written, port) => written.replace(new RegExp(`:${port}(?!\\d)`, "g"), ":<port>"), text)
    .replace(/\(\d{4}-\d\d-\d\dT[^)]*\)/g, "(time)");

/**
 * `text` with the random `name` written as `<name>` before it is made {@link portless}: a name that begins with a port's
 * digit and a hex letter would otherwise lose that digit to `:<port>` and no longer match.
 */
export const nameless = (text: string, name: string, ...ports: number[]): string =>
  portless(text.replace(name, "<name>"), ...ports);

interface Served {
  readonly port: number;
  /** Resolves when the next call whose request is "hold" arrives; the server never answers such a call. */
  held(): Promise<void>;
  /** Sends GOAWAY: calls in flight go on, and the client's connection leaves READY. */
  drain(): void;
  close(): void;
}

/** A grpc-js server on 127.0.0.1 (or `address`) whose one method answers the `:authority` the call carried. */
async function serveHost(address = "127.0.0.1", credentialsOf = ServerCredentials.createInsecure()): Promise<Served> {
  const server = new Server();
  let arrived: () => void = () => undefined;
  server.register(
    HOST.path,
    (call: ServerUnaryCall<Buffer, Buffer>, callback: sendUnaryData<Buffer>) => {
      if (call.request.toString() === "hold") arrived();
      else callback(null, Buffer.from(call.getHost()));
    },
    identity,
    identity,
    "unary",
  );
  const bind = address.includes(":") ? `[${address}]:0` : `${address}:0`;
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync(bind, credentialsOf, (error, bound) => (error ? reject(error) : resolve(bound))),
  );
  return {
    port,
    held: () =>
      new Promise<void>((resolve) => {
        arrived = resolve;
      }),
    drain: () => server.tryShutdown(() => undefined),
    close: () => server.forceShutdown(),
  };
}

interface Relay {
  readonly port: number;
  /** Sockets the relay accepted, in all. */
  accepted(): number;
  /** Ends every socket it holds: the client's connection drops. */
  drop(): void;
  close(): void;
}

/** A TCP relay on 127.0.0.1 in front of `upstream` that counts every socket reaching it. */
async function relay(upstream: number): Promise<Relay> {
  let accepted = 0;
  const sockets = new Set<Socket>();
  const listener = net.createServer((socket) => {
    accepted++;
    sockets.add(socket);
    const up = net.connect(upstream, "127.0.0.1");
    socket.on("error", () => undefined);
    up.on("error", () => undefined);
    socket.on("close", () => {
      sockets.delete(socket);
      up.destroy();
    });
    up.on("close", () => socket.destroy());
    socket.pipe(up);
    up.pipe(socket);
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return {
    port: (listener.address() as AddressInfo).port,
    accepted: () => accepted,
    drop: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: () => {
      for (const socket of sockets) socket.destroy();
      listener.close();
    },
  };
}

/** A listener on 127.0.0.1 that counts every socket, calls `onAccept` with the count, and ends the socket at once. */
async function counter(
  onAccept: (accepted: number) => void = () => undefined,
): Promise<{ readonly port: number; accepted(): number; close(): void }> {
  let accepted = 0;
  const listener = net.createServer((socket) => {
    accepted++;
    onAccept(accepted);
    socket.on("error", () => undefined);
    socket.destroy();
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return { port: (listener.address() as AddressInfo).port, accepted: () => accepted, close: () => listener.close() };
}

/** A lookup that answers `address` for every name, in a later turn, for `all` and for one answer alike. */
const answering =
  (address: string, family: 4 | 6 = 4): LookupFunction =>
  (_hostname, options, callback) => {
    setImmediate(() =>
      (callback as (...args: unknown[]) => void)(
        null,
        ...((options as { all?: boolean }).all ? [[{ address, family }]] : [address, family]),
      ),
    );
  };

/** A lookup that calls back with `refusal` for every name, in a later turn. */
const refusing =
  (refusal: object): LookupFunction =>
  (_hostname, _options, callback) => {
    setImmediate(() => (callback as (...args: unknown[]) => void)(refusal, []));
  };

/**
 * A lookup that counts its questions and asks whichever lookup `use` set last; with `holdNext`, the next question
 * waits for `release()` and `asked` resolves when that question arrives.
 */
function switchable(initial: LookupFunction) {
  let current = initial;
  let calls = 0;
  let held: { readonly arrived: () => void; readonly gate: Promise<void>; readonly open: () => void } | null = null;
  const lookup: LookupFunction = (hostname, options, callback) => {
    calls++;
    const answer = current;
    const hold = held;
    held = null;
    if (hold === null) {
      answer(hostname, options, callback);
      return;
    }
    hold.arrived();
    void hold.gate.then(() => answer(hostname, options, callback));
  };
  return {
    lookup,
    calls: () => calls,
    use: (next: LookupFunction) => {
      current = next;
    },
    /** The next question waits for the answer's release; resolves with the release once it arrived. */
    holdNext: (): Promise<() => void> => {
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      return new Promise((resolve) => {
        held = { arrived: () => resolve(open), gate, open };
      });
    },
  };
}

const plain = (target: string, extra: Partial<Parameters<typeof openGrpcChannel>[0]> = {}): GrpcChannel =>
  openGrpcChannel({
    target,
    receiveCapBytes: 1024 * 1024,
    retries: "none",
    unsent: unsentNever,
    lookup: () => null,
    ...extra,
  });

/** grpc-js's own client on a `dns:` target with the entry's option set and credentials: the base the seam must equal. */
function baseCall(target: string, tlsOptions?: GrpcTlsOptions, ms = 5000): Promise<object> {
  const client = new Client(
    target,
    grpcChannelCredentials(tlsOptions),
    grpcChannelOptions({
      receiveCapBytes: 1024 * 1024,
      retries: "none",
      ...(tlsOptions === undefined ? {} : { serverNameOverride: tlsOptions.serverNameOverride }),
    }),
  );
  return new Promise<object>((resolve, reject) => {
    client.makeUnaryRequest(
      HOST.path,
      identity,
      identity,
      Buffer.alloc(0),
      new Metadata(),
      { deadline: new Date(Date.now() + ms) },
      (error, value) => {
        client.close();
        if (error) reject(error);
        else resolve(value as object);
      },
    );
  });
}

/** A case's facts: plain JSON, with no port and no timestamp. */
export type Facts = Readonly<Record<string, unknown>>;

/** TLS material a case needs, handed in by the test process, which makes it with openssl. */
export interface LookupTlsMaterial {
  readonly ca: string;
  readonly byName: { readonly cert: string; readonly key: string };
  readonly byAddress: { readonly cert: string; readonly key: string };
  readonly nameIdentity: string;
  readonly addressIdentity: string;
}

/** R1: a name only the lookup resolves reaches the server; `localhost` with a refusing lookup reaches nothing. */
async function dialsOnlyAnswered(): Promise<Facts> {
  const served = await serveHost();
  const front = await relay(served.port);
  const name = `${randomUUID()}.invalid`;
  try {
    const asked: string[] = [];
    const lookup = switchable(answering("127.0.0.1"));
    const channel = plain(`dns:${name}:${front.port}`, {
      lookup: (host) => {
        asked.push(host);
        return lookup.lookup;
      },
    });
    const reached = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    channel.close();
    const viaLookup = {
      ok: reached.ok,
      authority: reached.ok ? nameless(reached.authority, name, front.port) : "",
      sockets: front.accepted(),
      sourceAsked: asked.map((host) => host.replace(name, "<name>")),
      lookups: lookup.calls(),
    };
    const refusal = new Error(`refused ${randomUUID()}`);
    const before = front.accepted();
    const refused = plain(`dns:localhost:${front.port}`, { lookup: () => refusing(refusal) });
    const failed = await settle(refused.unary(HOST, Buffer.alloc(0), callOf()));
    refused.close();
    await sleep(100);
    return {
      viaLookup,
      localhostRefused: {
        ok: failed.ok,
        isTheRefusal: !failed.ok && failed.error === refusal,
        sockets: front.accepted() - before,
      },
    };
  } finally {
    front.close();
    served.close();
  }
}

/** R1 S4: a literal is the source's to refuse when the channel opens, and never reaches a lookup function. */
async function literalChecked(): Promise<Facts> {
  const served = await serveHost();
  const front = await relay(served.port);
  try {
    const refusal = new Error(`literal refused ${randomUUID()}`);
    let thrown: unknown;
    try {
      plain(`dns:127.0.0.1:${front.port}`, {
        lookup: () => {
          throw refusal;
        },
      });
    } catch (error) {
      thrown = error;
    }
    const afterRefusal = front.accepted();
    let lookups = 0;
    const asked: string[] = [];
    const channel = plain(`dns:127.0.0.1:${front.port}`, {
      lookup: (host) => {
        asked.push(host);
        return (hostname, options, callback) => {
          lookups++;
          answering("127.0.0.1")(hostname, options, callback);
        };
      },
    });
    const reached = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    channel.close();
    return {
      openThrewTheRefusal: thrown === refusal,
      socketsAfterRefusal: afterRefusal,
      admitted: reached.ok,
      sourceAsked: asked,
      lookups,
      sockets: front.accepted(),
    };
  } finally {
    front.close();
    served.close();
  }
}

/** R1 S3: an answer holding a name, or nothing, is dialled nowhere. */
async function nonAddressAnswer(): Promise<Facts> {
  const listener = await counter();
  try {
    const outcomes: Facts[] = [];
    const answers: Array<readonly [string, unknown]> = [
      ["a name", [{ address: "localhost", family: 4 }]],
      ["a family that is not the address's", [{ address: "127.0.0.1", family: 6 }]],
      ["no address", []],
    ];
    for (const [label, answer] of answers) {
      const channel = plain(`dns:${randomUUID()}.invalid:${listener.port}`, {
        lookup: () => (_hostname, _options, callback) =>
          setImmediate(() => (callback as (...args: unknown[]) => void)(null, answer)),
      });
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time, each on its own channel.
      const failed = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
      channel.close();
      outcomes.push({ label, ok: failed.ok, message: failed.ok ? "" : String((failed.error as Error).message) });
    }
    await sleep(100);
    return { outcomes, sockets: listener.accepted() };
  } finally {
    listener.close();
  }
}

/** R2 S1: every call that never got a transport rejects with the very object the lookup called back with. */
async function refusalIsTheObject(): Promise<Facts> {
  const listener = await counter();
  try {
    const refusal = Object.assign(new Error(`refused ${randomUUID()}`), { outcome: "not-sent" });
    const channel = plain(`dns:localhost:${listener.port}`, { lookup: () => refusing(refusal) });
    const settled = await Promise.all([
      settle(channel.unary(HOST, Buffer.alloc(0), callOf())),
      settle(channel.unary(HOST, Buffer.alloc(0), callOf())),
    ]);
    const stream = channel.serverStream(HOST, Buffer.alloc(0), callOf(), { maxReceivedBytes: 1024 });
    let streamError: unknown;
    try {
      await stream.read();
    } catch (error) {
      streamError = error;
    }
    channel.close();
    return {
      everyCallIsTheRefusal: settled.every((one) => !one.ok && one.error === refusal),
      streamIsTheRefusal: streamError === refusal,
      unchanged: refusal.outcome === "not-sent" && Object.keys(refusal).join(",") === "outcome",
      sockets: listener.accepted(),
    };
  } finally {
    listener.close();
  }
}

/** R2 S3: a lookup that throws is a refusal with what it threw, not a crash inside grpc-js. */
async function lookupThrows(): Promise<Facts> {
  const listener = await counter();
  try {
    const thrown = new Error(`thrown ${randomUUID()}`);
    const channel = plain(`dns:localhost:${listener.port}`, {
      lookup: () => () => {
        throw thrown;
      },
    });
    const failed = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    channel.close();
    return { isTheThrown: !failed.ok && failed.error === thrown, sockets: listener.accepted() };
  } finally {
    listener.close();
  }
}

/** R3: a reconnect asks the lookup again; once it refuses, nothing is dialled; once it admits, the next call connects. */
async function reconnects(): Promise<Facts> {
  const served = await serveHost();
  const front = await relay(served.port);
  try {
    const lookup = switchable(answering("127.0.0.1"));
    const channel = plain(`dns:${randomUUID()}.invalid:${front.port}`, { lookup: () => lookup.lookup });
    const first = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    front.drop();
    await sleep(200);
    const second = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    const afterSecond = { lookups: lookup.calls(), sockets: front.accepted() };
    // The refusal answers late, on a release this case gives once the question arrived.
    const refusal = new Error(`refused ${randomUUID()}`);
    lookup.use(refusing(refusal));
    const asked = lookup.holdNext();
    front.drop();
    await sleep(200);
    const pending = settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    (await asked)();
    const third = await pending;
    const afterRefusal = front.accepted();
    // Admitted again: the subchannel the gate refused waits out grpc-js's reconnect backoff (about a second, with
    // jitter), so the case calls until one answers, five seconds at most.
    lookup.use(answering("127.0.0.1"));
    let fourth: Settled = third;
    for (const deadline = Date.now() + 5000; !fourth.ok && Date.now() < deadline; ) {
      // oxlint-disable-next-line no-await-in-loop -- a poll: each call waits for the one before it.
      await sleep(200);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      fourth = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    }
    channel.close();
    return {
      first: first.ok,
      second: second.ok,
      afterSecond,
      thirdIsTheRefusal: !third.ok && third.error === refusal,
      newSocketsWhileRefused: afterRefusal - afterSecond.sockets,
      fourth: fourth.ok,
    };
  } finally {
    front.close();
    served.close();
  }
}

/** R2 S2: a call already in flight when a later lookup refuses keeps grpc-js's own error. */
async function inFlightKeepsItsError(): Promise<Facts> {
  const served = await serveHost();
  try {
    const lookup = switchable(answering("127.0.0.1"));
    const channel = plain(`dns:${randomUUID()}.invalid:${served.port}`, { lookup: () => lookup.lookup });
    const first = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    const refusal = new Error(`refused ${randomUUID()}`);
    lookup.use(refusing(refusal));
    const arrived = served.held();
    const pending = settle(channel.unary(HOST, Buffer.from("hold"), callOf()));
    await arrived;
    // GOAWAY moves the connection out of READY while the held call goes on, so the next call makes grpc-js ask the
    // lookup again, and the lookup's refusal is the channel's latest answer while the held call is still in flight.
    served.drain();
    await sleep(100);
    const asked = lookup.holdNext();
    const next = settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    (await asked)();
    const refusedOnNext = await next;
    served.close();
    const held = await pending;
    channel.close();
    return {
      first: first.ok,
      laterCallIsTheRefusal: !refusedOnNext.ok && refusedOnNext.error === refusal,
      inFlightKeepsItsOwnError: !held.ok && held.error !== refusal && typeof held.code === "number",
    };
  } finally {
    served.close();
  }
}

/** R4 S1: the `:authority` a server sees through the seam is the base's, by name, by IPv4 and by IPv6 literal. */
async function authority(): Promise<Facts> {
  const served = await serveHost();
  const six = await serveHost("::1");
  try {
    const facts: Record<string, unknown> = {};
    for (const [label, host, port] of [
      ["name", "localhost", served.port],
      ["ipv4", "127.0.0.1", served.port],
      ["ipv6", "[::1]", six.port],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- the base and the seam, one target at a time.
      const base = await settle(baseCall(`dns:${host}:${port}`));
      const channel = plain(`dns:${host}:${port}`);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const seam = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
      channel.close();
      facts[label] = {
        equal: base.ok && seam.ok && base.authority === seam.authority,
        seam: seam.ok ? portless(seam.authority, port) : "failed",
      };
    }
    return facts;
  } finally {
    six.close();
    served.close();
  }
}

/** R4 S2: the TLS server name and the identity checked through the seam are the base's, direct and as a tunnel dials. */
async function tlsIdentity(material: LookupTlsMaterial): Promise<Facts> {
  // A TLS listener that records the server name each handshake carried and ends the socket.
  const names: string[] = [];
  const recorder = tls.createServer({ ...material.byName, ALPNProtocols: ["h2"] }, (socket) => socket.destroy());
  recorder.on("secureConnection", (socket) => names.push(String((socket as tls.TLSSocket).servername)));
  recorder.on("tlsClientError", () => undefined);
  await new Promise<void>((resolve) => recorder.listen(0, "127.0.0.1", resolve));
  const recorderPort = (recorder.address() as AddressInfo).port;
  const byName = await serveHost(
    "127.0.0.1",
    ServerCredentials.createSsl(null, [
      { cert_chain: Buffer.from(material.byName.cert), private_key: Buffer.from(material.byName.key) },
    ]),
  );
  const byAddress = await serveHost(
    "127.0.0.1",
    ServerCredentials.createSsl(null, [
      { cert_chain: Buffer.from(material.byAddress.cert), private_key: Buffer.from(material.byAddress.key) },
    ]),
  );
  const options = (identity: string, verify: boolean): GrpcTlsOptions => {
    const identityIsIp = net.isIP(identity) !== 0;
    return {
      mode: verify ? "verify-full" : "require",
      ca: material.ca,
      verify,
      identity,
      identityIsIp,
      serverNameOverride: identityIsIp ? "ip-identity.invalid" : identity,
    };
  };
  try {
    const facts: Record<string, unknown> = {};
    const cases = [
      ["name identity, verified, by name", `dns:localhost:${byName.port}`, options(material.nameIdentity, true)],
      [
        "name identity, verified, as a tunnel dials",
        `dns:127.0.0.1:${byName.port}`,
        options(material.nameIdentity, true),
      ],
      [
        "address identity, verified, as a tunnel dials",
        `dns:127.0.0.1:${byAddress.port}`,
        options(material.addressIdentity, true),
      ],
      ["name identity, not verified", `dns:127.0.0.1:${byAddress.port}`, options(material.nameIdentity, false)],
      ["a name the certificate does not hold", `dns:127.0.0.1:${byName.port}`, options("other.invalid", true)],
    ] as const;
    for (const [label, target, tlsOptions] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- the base and the seam, one case at a time.
      const base = await settle(baseCall(target, tlsOptions));
      const channel = plain(target, { tls: tlsOptions });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const seam = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
      channel.close();
      facts[label] = {
        base: base.ok ? "answered" : `code ${String(base.code)}`,
        seam: seam.ok ? "answered" : `code ${String(seam.code)}`,
        sameAuthority: base.ok && seam.ok ? base.authority === seam.authority : base.ok === seam.ok,
      };
    }
    // The server name each handshake carries, through the base and through the seam, by name and as a tunnel dials.
    for (const [label, target, tlsOptions] of [
      ["sni by name", `dns:localhost:${recorderPort}`, options(material.nameIdentity, false)],
      [
        "sni as a tunnel dials, address identity",
        `dns:127.0.0.1:${recorderPort}`,
        options(material.addressIdentity, false),
      ],
    ] as const) {
      names.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- one handshake at a time, so the recorded names are in order.
      await settle(baseCall(target, tlsOptions, 2000));
      const channel = plain(target, { tls: tlsOptions });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await settle(channel.unary(HOST, Buffer.alloc(0), callOf(2000)));
      channel.close();
      facts[label] = { base: names[0], seam: names[1] };
    }
    return facts;
  } finally {
    recorder.close();
    byName.close();
    byAddress.close();
  }
}

/** R5: a name that does not resolve and a port nothing listens on fail in grpc-js's own words, as the base fails. */
async function failureTexts(): Promise<Facts> {
  const port = REFUSED_LOOPBACK_PORT;
  const name = `${randomUUID()}.invalid`;
  const facts: Record<string, unknown> = {};
  for (const [label, target] of [
    ["unresolvable name", `dns:${name}:${port}`],
    ["closed port", `dns:127.0.0.1:${port}`],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- the base and the seam, one target at a time.
    const base = await settle(baseCall(target));
    const channel = plain(target);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const seam = await settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    channel.close();
    const read = (one: Settled) => (one.ok ? "answered" : nameless(`${String(one.code)} ${one.details}`, name, port));
    facts[label] = { equal: read(base) === read(seam), seam: read(seam) };
  }
  return facts;
}

/** R7: close() while the first lookup is in flight dials nothing afterwards. */
async function closeDuringLookup(): Promise<Facts> {
  const listener = await counter();
  try {
    const lookup = switchable(answering("127.0.0.1"));
    const asked = lookup.holdNext();
    const channel = plain(`dns:${randomUUID()}.invalid:${listener.port}`, { lookup: () => lookup.lookup });
    const pending = settle(channel.unary(HOST, Buffer.alloc(0), callOf()));
    const release = await asked;
    channel.close();
    release();
    const failed = await pending;
    await sleep(300);
    return { ok: failed.ok, code: failed.ok ? null : failed.code, sockets: listener.accepted() };
  } finally {
    listener.close();
  }
}

/** The dials the bounded case waits for; BOUNDED_LOOKUPS is the most lookups a correct resolver asks by the last. */
export const BOUNDED_DIALS = 3;

/**
 * At most two questions per dial, plus the first. grpc-js 1.14.7 paces re-resolution with the resolving balancer's
 * backoff, which a published answer resets to its initial 1 s with no jitter, so while the subchannel backs off the
 * lookup is asked at most once a second; the subchannel waits 1 s, then 1.6 s, each at most 20% longer, between its
 * first three dials, so each of those waits holds the question its drop asks and at most one more.
 */
export const BOUNDED_LOOKUPS = 2 * BOUNDED_DIALS + 1;

/**
 * R3 S4: under a listener that ends every socket, calls made one after another until the listener has accepted
 * BOUNDED_DIALS sockets, or the lookup was asked more than BOUNDED_LOOKUPS times: the lookups counted when the last of
 * those dials arrives, and the dials. Both counts are read at the listener's accept, so the answer does not depend on
 * how long the calls took. A resolver that asked again on every request inside a publication would loop at the
 * lookup's speed and pass BOUNDED_LOOKUPS long before the last dial. Run only in a bounded child: such a loop grows
 * until something stops it.
 */
async function boundedReResolution(): Promise<Facts> {
  const lookup = switchable(answering("127.0.0.1"));
  let lookupsAtLastDial: number | null = null;
  const listener = await counter((accepted) => {
    if (accepted === BOUNDED_DIALS) lookupsAtLastDial = lookup.calls();
  });
  try {
    const channel = plain(`dns:${randomUUID()}.invalid:${listener.port}`, { lookup: () => lookup.lookup });
    let calls = 0;
    while (listener.accepted() < BOUNDED_DIALS && lookup.calls() <= BOUNDED_LOOKUPS) {
      calls++;
      // oxlint-disable-next-line no-await-in-loop -- one call after another, each failing at the dropped connection.
      await settle(channel.unary(HOST, Buffer.alloc(0), callOf(500)));
    }
    channel.close();
    return { calls: calls > 0, dials: listener.accepted(), lookups: lookupsAtLastDial ?? lookup.calls() };
  } finally {
    listener.close();
  }
}

/** The cases both runtimes run, by name. */
export const LOOKUP_CASES = {
  "dials only answered": dialsOnlyAnswered,
  "literal checked": literalChecked,
  "non-address answer": nonAddressAnswer,
  "refusal is the object": refusalIsTheObject,
  "lookup throws": lookupThrows,
  "in flight keeps its error": inFlightKeepsItsError,
  reconnects,
  authority,
  "failure texts": failureTexts,
  "close during lookup": closeDuringLookup,
} as const;

/**
 * The case that runs only in a bounded child. The child of lookup-runtimes.test.ts imports it from the module text that
 * test writes, which knip does not read.
 * @public
 */
export const BOUNDED_CASE = boundedReResolution;

/** The TLS case, which takes the material the test process made. */
export const TLS_CASE = tlsIdentity;

/** The facts every case of LOOKUP_CASES answers, on both runtimes. */
export const LOOKUP_FACTS: Readonly<Record<keyof typeof LOOKUP_CASES, Facts>> = {
  "dials only answered": {
    viaLookup: { ok: true, authority: "<name>:<port>", sockets: 1, sourceAsked: ["<name>"], lookups: 1 },
    localhostRefused: { ok: false, isTheRefusal: true, sockets: 0 },
  },
  "literal checked": {
    openThrewTheRefusal: true,
    socketsAfterRefusal: 0,
    admitted: true,
    sourceAsked: ["127.0.0.1"],
    lookups: 0,
    sockets: 1,
  },
  "non-address answer": {
    outcomes: [
      {
        label: "a name",
        ok: false,
        message: "The channel's lookup answered something other than IP addresses, so nothing was dialled",
      },
      {
        label: "a family that is not the address's",
        ok: false,
        message: "The channel's lookup answered something other than IP addresses, so nothing was dialled",
      },
      {
        label: "no address",
        ok: false,
        message: "The channel's lookup answered something other than IP addresses, so nothing was dialled",
      },
    ],
    sockets: 0,
  },
  "refusal is the object": { everyCallIsTheRefusal: true, streamIsTheRefusal: true, unchanged: true, sockets: 0 },
  "lookup throws": { isTheThrown: true, sockets: 0 },
  "in flight keeps its error": { first: true, laterCallIsTheRefusal: true, inFlightKeepsItsOwnError: true },
  reconnects: {
    first: true,
    second: true,
    afterSecond: { lookups: 2, sockets: 2 },
    thirdIsTheRefusal: true,
    newSocketsWhileRefused: 0,
    fourth: true,
  },
  authority: {
    name: { equal: true, seam: "localhost:<port>" },
    ipv4: { equal: true, seam: "127.0.0.1:<port>" },
    ipv6: { equal: true, seam: "[::1]:<port>" },
  },
  "failure texts": {
    "unresolvable name": { equal: true, seam: "14 Name resolution failed for target dns:<name>:<port>" },
    "closed port": {
      equal: true,
      seam: "14 No connection established. Last error: Error: connect ECONNREFUSED 127.0.0.1:<port>. Resolution note: ",
    },
  },
  "close during lookup": { ok: false, code: 14, sockets: 0 },
};

/** The facts the TLS case answers, on both runtimes. */
export const TLS_FACTS: Facts = {
  "name identity, verified, by name": { base: "answered", seam: "answered", sameAuthority: true },
  "name identity, verified, as a tunnel dials": { base: "answered", seam: "answered", sameAuthority: true },
  "address identity, verified, as a tunnel dials": { base: "answered", seam: "answered", sameAuthority: true },
  "name identity, not verified": { base: "answered", seam: "answered", sameAuthority: true },
  "a name the certificate does not hold": { base: "code 14", seam: "code 14", sameAuthority: true },
  "sni by name": { base: "far.test", seam: "far.test" },
  "sni as a tunnel dials, address identity": { base: "ip-identity.invalid", seam: "ip-identity.invalid" },
};

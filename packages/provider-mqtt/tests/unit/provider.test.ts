/**
 * MQTT's provider record at its own seam: the connection's rules, the dial's options, the read the Keys panel's page is
 * drawn from and when it is read again, a topic's source, the overview, health, and the console's refusal, each through
 * `serve` of `@libredb/provider-sdk/testing`, so every request and answer crosses as the contract's frames and each
 * answer is read by the SDK's checks. A thrown value crosses by reference.
 *
 * The transport seam is a factory that either answers a script, which is what a broker that gained or lost a topic
 * between two reads looks like from here, or records the options it was handed and throws, so a test reads what would
 * have been dialled. No socket is opened but by the egress cases, which dial nothing because the egress service they
 * hand refuses first, and `mock.module()` is not used.
 */
import { describe, expect, test } from "bun:test";
import {
  type CallContext,
  defineProvider,
  envReader,
  type OpenContext,
  type SocketEgress,
  type TlsSettings,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { mqttProviderImpl } from "../../src/provider";
import type { MqttSessionOptions, MqttTransport, MqttTransportFactory } from "../../src/session";

/** A fabricated credential, generated at run time, so a test that checks where a password goes carries no real one. */
const canary = `canary-${crypto.randomUUID()}`;

const CONNACK = Buffer.from([0x20, 0x03, 0x00, 0x00, 0x00]);
const SUBACK = Buffer.from([0x90, 0x04, 0x00, 0x01, 0x00, 0x00]);

/** One retained PUBLISH with a one-byte payload, hand-encoded. */
function publish(topic: string, payload = "x"): Buffer {
  const name = Buffer.from(topic, "utf8");
  const body = Buffer.concat([
    Buffer.from([(name.length >> 8) & 0xff, name.length & 0xff]),
    name,
    Buffer.from([0x00]),
    Buffer.from(payload, "utf8"),
  ]);
  return Buffer.concat([Buffer.from([0x31, body.length]), body]);
}

/** A transport whose answer changes between dials, and that records the options of each dial. */
function changing(scripts: readonly (readonly Buffer[])[]) {
  const dialled: MqttSessionOptions[] = [];
  const factory: MqttTransportFactory = (options) => {
    const chunks = scripts[Math.min(dialled.length, scripts.length - 1)] ?? [];
    dialled.push(options);
    const handlers = new Map<string, ((value: never) => void)[]>();
    const emit = (event: string, value?: unknown): void => {
      for (const handler of handlers.get(event) ?? []) (handler as (v: unknown) => void)(value);
    };
    const transport: MqttTransport = {
      write(): void {},
      on(event: string, handler: (value: never) => void): void {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
      once(event: string, handler: () => void): void {
        if (event !== "ready") return;
        queueMicrotask(() => {
          handler();
          for (const chunk of chunks) emit("data", chunk);
          emit("close");
        });
      },
      destroy(): void {},
    };
    return { transport, readyEvent: "ready" };
  };
  return { factory, dialled };
}

/** The value a refusing transport throws once it has seen the options: reaching it is how a test knows the check passed. */
class Dialled extends Error {}

/** A transport that records the options it was handed and refuses to dial. */
function refusing() {
  const dialled: MqttSessionOptions[] = [];
  const factory: MqttTransportFactory = (options) => {
    dialled.push(options);
    throw new Dialled("the dial is refused once it has been seen");
  };
  return { factory, dialled };
}

function callContext(change: Partial<CallContext> = {}): CallContext {
  return {
    deadline: Date.now() + 60_000,
    signal: new AbortController().signal,
    env: envReader([], () => undefined),
    ...change,
  };
}

function openContext(change: Partial<OpenContext> & { readonly fields?: Record<string, unknown> } = {}): OpenContext {
  const { fields, ...rest } = change;
  return {
    ...callContext(),
    engine: "mqtt",
    connectionId: "mqtt-test",
    connection: { host: "127.0.0.1", port: 1883, database: "#", ...(fields as OpenContext["connection"]) },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: {
      readOnly: false,
      sendsStatements: true,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    },
    ...rest,
  };
}

const servedOver = (factory?: MqttTransportFactory) => serve(defineProvider(manifest, mqttProviderImpl(factory)));

/** What a call rejected with. */
async function rejection(promise: Promise<unknown> | undefined): Promise<unknown> {
  if (promise === undefined) throw new Error("the call is not served");
  return promise.then(
    (answer) => {
      throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => error,
  );
}

/** The provider error record a thrown value carries, read as Studio's core reads it: the own property alone. */
function recordOf(error: unknown): unknown {
  expect(error).toBeInstanceOf(Error);
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value;
}

/** The open's refusal over a refusing transport, and every dial it reached. */
async function openRefused(change: Parameters<typeof openContext>[0]) {
  const { factory, dialled } = refusing();
  const error = await rejection(servedOver(factory).open(openContext(change)));
  return { error, dialled };
}

describe("the connection's own fields, refused before a socket is opened", () => {
  test("a connection with no address is refused by name", async () => {
    for (const host of ["", "   "]) {
      const { error, dialled } = await openRefused({ fields: { host } });
      expect((error as Error).message).toBe("An MQTT connection needs a broker address.");
      expect(recordOf(error)).toEqual({ kind: "config" });
      expect(dialled).toHaveLength(0);
    }
  });

  test("a port outside 1 to 65,535 is refused", async () => {
    for (const port of [0, -1, 65_536, 1.5]) {
      const { error } = await openRefused({ fields: { port } });
      expect((error as Error).message).toBe("An MQTT connection needs a port between 1 and 65,535.");
    }
  });

  test("a field of the wrong type is refused by name, never coerced", async () => {
    const { error, dialled } = await openRefused({ fields: { port: "1883" } });
    expect((error as Error).message).toBe("The connection's port must be a number; nothing was sent.");
    expect(recordOf(error)).toEqual({ kind: "config" });
    expect(dialled).toHaveLength(0);
  });

  test("a username or password longer than an MQTT string can carry is refused by name, before any dial", async () => {
    const long = "u".repeat(65_536);
    for (const fields of [{ user: long }, { user: "sensor", password: long }]) {
      const { error, dialled } = await openRefused({ fields, tls: { mode: "require" } });
      expect(recordOf(error)).toEqual({ kind: "config" });
      expect(dialled).toHaveLength(0);
    }
    const { error } = await openRefused({ fields: { password: long }, tls: { mode: "require" } });
    expect((error as Error).message).toBe("An MQTT password holds at most 65,535 bytes, and this one is 65,536.");
  });

  test("every SSL mode decides the transport, and only `disable` means plain TCP", async () => {
    const modes: TlsSettings["mode"][] = ["disable", "require", "verify-system", "verify-ca", "verify-full"];
    for (const mode of modes) {
      const { error, dialled } = await openRefused({ tls: { mode } });
      expect(error).toBeInstanceOf(Dialled);
      expect({ mode, tls: dialled[0]?.tls }).toEqual({ mode, tls: mode !== "disable" });
    }
    // And an absent TLS block is plain, which is what a connection typed with no SSL panel means.
    const { dialled } = await openRefused({});
    expect(dialled[0]?.tls).toBe(false);
  });

  test("TLS verifies the certificate unless the connection says otherwise", async () => {
    const seen: (boolean | undefined)[] = [];
    for (const over of [{}, { rejectUnauthorized: true }, { rejectUnauthorized: false }]) {
      const { dialled } = await openRefused({ tls: { mode: "require", ...over } });
      seen.push(dialled[0]?.rejectUnauthorized);
    }
    // `require` with nothing said encrypts and verifies nothing; an explicit value always wins.
    expect(seen).toEqual([false, true, false]);
    for (const mode of ["verify-system", "verify-ca", "verify-full"] as const) {
      const { dialled } = await openRefused({ tls: { mode } });
      expect({ mode, verify: dialled[0]?.rejectUnauthorized }).toEqual({ mode, verify: true });
    }
  });
});

describe("a password without TLS", () => {
  const remote = (fields: Record<string, unknown>) => ({ host: "broker.example.net", user: "sensor", ...fields });

  test("to a remote broker is refused before any socket is opened, and the refusal names the box that allows it", async () => {
    const { error, dialled } = await openRefused({ fields: remote({ password: canary }), tls: { mode: "disable" } });
    expect((error as Error).message).toContain("without TLS to a host that is not this machine");
    expect((error as Error).message).toContain("Send the password without TLS");
    expect((error as Error).message).not.toContain(canary);
    expect(recordOf(error)).toEqual({ kind: "config" });
    expect(dialled).toHaveLength(0);
  });

  test("is allowed once the reader ticks the box, which is what the box is for", async () => {
    const { error } = await openRefused({
      fields: remote({ password: canary, allowInsecureAuth: true }),
      tls: { mode: "disable" },
    });
    expect(error).toBeInstanceOf(Dialled);
  });

  test("is allowed to this machine, under TLS, through a tunnel, and when there is no password", async () => {
    const allowed: Parameters<typeof openContext>[0][] = [
      { fields: { host: "127.0.0.1", user: "sensor", password: canary }, tls: { mode: "disable" } },
      { fields: remote({ password: canary }), tls: { mode: "require" } },
      {
        fields: { host: "127.0.0.1", port: 40_001, user: "sensor", password: canary },
        tls: { mode: "disable" },
        tunnelFarEnd: { host: "broker.example.net", port: 1883 },
      },
      { fields: remote({}), tls: { mode: "disable" } },
    ];
    for (const change of allowed) expect((await openRefused(change)).error).toBeInstanceOf(Dialled);
  });
});

describe("an SSH tunnel", () => {
  test("that Studio opened is dialled at the local end, and the certificate is checked against the far end", async () => {
    const { dialled } = await openRefused({
      fields: { host: "127.0.0.1", port: 40_001, password: canary },
      tls: { mode: "verify-full" },
      tunnelFarEnd: { host: "broker.example.net", port: 8883 },
    });
    expect(dialled).toHaveLength(1);
    expect(dialled[0]).toMatchObject({ host: "127.0.0.1", port: 40_001, tlsIdentity: "broker.example.net" });
  });

  test("with no far end is no tunnel: the host is dialled and checked as it is named", async () => {
    const { dialled } = await openRefused({ fields: { host: "broker.example.net" }, tls: { mode: "verify-full" } });
    expect(dialled[0]?.host).toBe("broker.example.net");
    expect(dialled[0]?.tlsIdentity).toBeUndefined();
  });
});

describe("the TLS panel's certificate boxes", () => {
  test("reach the dial as ca, cert and key", async () => {
    const { dialled } = await openRefused({
      tls: {
        mode: "verify-ca",
        caCert: "-----BEGIN CERTIFICATE-----ca-----END CERTIFICATE-----",
        clientCert: "-----BEGIN CERTIFICATE-----client-----END CERTIFICATE-----",
        clientKey: "-----BEGIN PRIVATE KEY-----client-----END PRIVATE KEY-----",
      },
    });
    expect(dialled[0]?.caCert).toContain("ca");
    expect(dialled[0]?.clientCert).toContain("client");
    expect(dialled[0]?.clientKey).toContain("PRIVATE KEY");
  });

  test("an empty box is not sent as an empty certificate", async () => {
    const { dialled } = await openRefused({ tls: { mode: "require", caCert: "", clientCert: "", clientKey: "" } });
    expect(dialled[0]?.caCert).toBeUndefined();
    expect(dialled[0]?.clientCert).toBeUndefined();
    expect(dialled[0]?.clientKey).toBeUndefined();
  });
});

describe("the egress service", () => {
  test("every dial asks the call's egress service for the host it dials, and a refusal it raises reaches the open unchanged", async () => {
    const refusal = new Error(`refused-${crypto.randomUUID()}`);
    const asked: string[] = [];
    const socketEgress: SocketEgress = {
      lookup: (host) => {
        asked.push(host);
        throw refusal;
      },
    };
    const error = await rejection(servedOver().open(openContext({ fields: { host: "10.0.0.9" }, socketEgress })));
    expect(error).toBe(refusal);
    expect(asked).toEqual(["10.0.0.9"]);
  });

  test("a call that carries no egress service dials nothing and is refused by the package's own sentence", async () => {
    const error = await rejection(servedOver().open(openContext()));
    expect((error as Error).message).toBe(
      "This connection was handed no egress service, so the broker is not dialled: Studio's host hands one on every call.",
    );
    expect(recordOf(error)).toEqual({ kind: "config" });
  });
});

describe("a read, and everything that reads from it", () => {
  test("the open reads the broker, and the panel's page is drawn from that one read", async () => {
    const { factory, dialled } = changing([[CONNACK, SUBACK, publish("plant/line1/state"), publish("plant/line2/a")]]);
    const provider = servedOver(factory);
    const { handle } = await provider.open(openContext());
    const page = await provider.objects?.keyScan?.(handle, { cursor: "0", count: 100 }, callContext());
    expect(page?.keys).toEqual(["plant/line1/state", "plant/line2/a"]);
    expect(page?.types).toEqual({ "plant/line1/state": "retained", "plant/line2/a": "retained" });
    expect(dialled).toHaveLength(1);
  });

  test("a refresh lists a topic the broker retained after the open, and drops one it no longer has", async () => {
    const first = [CONNACK, SUBACK, publish("gider/konu"), publish("kalir/konu")];
    const second = [CONNACK, SUBACK, publish("kalir/konu"), publish("yeni/konu")];
    const { factory, dialled } = changing([first, second]);
    const provider = servedOver(factory);
    const { handle } = await provider.open(openContext());
    // The first page is the open's read itself, so opening a connection costs one read and not two.
    expect((await provider.objects?.keyScan?.(handle, { cursor: "0", count: 100 }, callContext()))?.keys).toEqual([
      "gider/konu",
      "kalir/konu",
    ]);
    expect(dialled).toHaveLength(1);
    const refreshed = await provider.objects?.keyScan?.(handle, { cursor: "0", count: 100 }, callContext());
    expect(refreshed?.keys).toEqual(["kalir/konu", "yeni/konu"]);
    expect(dialled).toHaveLength(2);
  });

  test("a refresh replaces the read's own account of itself, not only the list, and Health reports it", async () => {
    const full = [CONNACK, SUBACK, publish("a/b"), publish("a/c")];
    const refused = [CONNACK, Buffer.from([0x90, 0x04, 0x00, 0x01, 0x00, 0x87])];
    const { factory } = changing([full, refused]);
    const provider = servedOver(factory);
    const { handle } = await provider.open(openContext());
    expect((await provider.health(handle, callContext())).databaseSize).toBe("2 topics");
    await provider.objects?.keyScan?.(handle, { cursor: "0", count: 100 }, callContext());
    const refreshed = await provider.objects?.keyScan?.(handle, { cursor: "0", count: 100 }, callContext());
    expect(refreshed?.keys).toEqual([]);
    expect(refreshed?.readOutcome?.endReason).toMatch(/refused the subscription/);
    expect(refreshed?.readOutcome?.scope).toBe("incomplete");
    expect((await provider.health(handle, callContext())).databaseSize).toBe("0 topics");
  });

  test("a changed pattern filters the held read and opens no connection", async () => {
    const { factory, dialled } = changing([[CONNACK, SUBACK, publish("plant/a"), publish("yard/b")]]);
    const provider = servedOver(factory);
    const { handle } = await provider.open(openContext());
    const narrowed = await provider.objects?.keyScan?.(
      handle,
      { cursor: "0", count: 100, pattern: "plant/" },
      callContext(),
    );
    expect(narrowed?.keys).toEqual(["plant/a"]);
    const widened = await provider.objects?.keyScan?.(handle, { cursor: "0", count: 100 }, callContext());
    expect(widened?.keys).toEqual(["plant/a", "yard/b"]);
    expect(dialled).toHaveLength(1);
  });

  test("the Source tab subscribes to the exact topic, spaces included, and refuses an empty one", async () => {
    const topic = "plant/line 1/state";
    const { factory, dialled } = changing([
      [CONNACK, SUBACK, publish(topic)],
      [CONNACK, SUBACK, publish(topic, '{"run":true}')],
    ]);
    const provider = servedOver(factory);
    const { handle } = await provider.open(openContext());
    const document = await provider.objects?.source?.(handle, { path: [topic], kind: "topic" }, callContext());
    expect(dialled[1]).toMatchObject({ filter: topic, keepPayloadFor: topic });
    expect(document?.parts[0]).toMatchObject({ id: "payload" });
    expect(JSON.stringify(document)).toContain("run");
    const error = await rejection(provider.objects?.source?.(handle, { path: [""], kind: "topic" }, callContext()));
    expect((error as Error).message).toBe("A topic name is at least one character long.");
    expect(recordOf(error)).toEqual({ kind: "config" });
    // Refused before any dial: the open's read and the topic's read alone reached the transport.
    expect(dialled).toHaveLength(2);
  });

  test("the connection's own filter field is trimmed before it is subscribed to", async () => {
    const { factory, dialled } = changing([[CONNACK, SUBACK]]);
    await servedOver(factory).open(openContext({ fields: { database: "  plant/#  " } }));
    expect(dialled[0]?.filter).toBe("plant/#");
  });

  test("the overview names the protocol version and no table or index count", async () => {
    const { factory } = changing([[CONNACK, SUBACK, publish("a/b")]]);
    const provider = servedOver(factory);
    const { handle } = await provider.open(openContext());
    const answer = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
    expect(answer).toEqual({
      overview: {
        version: "MQTT 5.0",
        uptime: "unknown",
        maxConnections: 0,
        databaseSize: "1 topics seen in the last read",
        tableCount: 0,
        indexCount: 0,
      },
    });
    expect(await provider.health(handle, callContext())).toEqual({
      databaseSize: "1 topic",
      cacheHitRatio: "unknown",
      slowQueries: [],
      activeSessions: [],
    });
  });

  test("the console read is refused with the protocol reason, not a generic error", async () => {
    const { factory, dialled } = changing([[CONNACK, SUBACK]]);
    const provider = servedOver(factory);
    const { handle } = await provider.open(openContext());
    const error = await rejection(
      provider.console.execute(handle, { statement: "SUBSCRIBE #", page: { limit: 10, offset: 0 } }, callContext()),
    );
    expect((error as Error).message).toBe(
      "This version reads a broker through the Keys panel. There is no query text to send: MQTT has no query language, and no command that lists topics.",
    );
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect(dialled).toHaveLength(1);
  });
});

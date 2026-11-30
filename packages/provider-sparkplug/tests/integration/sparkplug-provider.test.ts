/**
 * Sparkplug B provider, end to end (#1720), with no Docker and no network beyond loopback.
 *
 * The real record runs: served through the SDK's `serve`, its own session dials a real TCP
 * socket through a stand-in egress service that answers the runtime's own lookup, its own parser
 * reads the packets, and its own fold and row builder answer. Only the broker is replaced, and it
 * is replaced by a RECORDING rather than by a mock: every PUBLISH below is the byte-for-byte packet
 * Eclipse Mosquitto sent, captured from the fixture (`tests/fixtures/sparkplug/README.md`).
 *
 * NEITHER END OF THE FIXTURE SHARES CODE WITH THE PROVIDER. The publisher
 * (`tests/fixtures/docker/publisher.py`) builds the protobuf wire and the MQTT packets by hand, and
 * the capture records raw bytes without decoding any of them. A fixture encoded by the
 * provider's own encoder would agree with the provider whether or not either agreed with the
 * specification, and the suite would be measuring itself.
 *
 * The capture is pinned to the broker digest it came from, and the fixture's own README lists
 * what each edge node is there to answer.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import path from "node:path";
import {
  type CallContext,
  defineProvider,
  encodedRowBytes,
  envReader,
  type OpenContext,
  type TlsSettings,
} from "@libredb/provider-sdk/calls";
import { serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { sparkplugProviderImpl } from "../../src/provider";
import { makeTlsMaterial } from "../helpers/tls-material";

const PACKAGE = path.join(import.meta.dir, "..", "..");
const CAPTURE = JSON.parse(readFileSync(path.join(PACKAGE, "tests/fixtures/sparkplug/plant.json"), "utf8")) as {
  readonly capturedAt: string;
  readonly broker: string;
  readonly publisher: string;
  readonly topics: readonly string[];
  readonly packets: readonly { readonly topic: string; readonly hex: string }[];
};

/** The digest `tests/fixtures/docker/compose-service.yml` pins, so a capture cannot drift from it. */
const BROKER_IMAGE = "eclipse-mosquitto:2.0.22@sha256:199ea8ef2e35ec2b1b37e59cfd1dbae538ed4dfa4a2251a121a52215a6248a21";

const CONNACK = [0x20, 0x03, 0x00, 0x00, 0x00];
/** Two reason codes, because the provider subscribes to two filters in one SUBSCRIBE. */
const SUBACK = [0x90, 0x05, 0x00, 0x01, 0x00, 0x00, 0x00];

interface Replay {
  readonly rows: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
  readonly filters: readonly string[];
}

/**
 * MQTT's own filter rule (3.1.1 section 4.7), because a fixture that is loose here measures
 * nothing about what the provider subscribed to.
 *
 * `+` matches exactly one level, `#` matches the rest and only as the last level, and neither
 * wildcard matches a topic beginning with `$` - which is why the certificate topic needs the
 * second filter the provider sends, and why a reader that only asked `spBv1.0/#` would see no
 * stored certificate at all.
 */
function matchesFilter(filter: string, topic: string): boolean {
  if (filter === topic) return true;
  const parts = filter.split("/");
  const levels = topic.split("/");
  if (topic.startsWith("$") && (parts[0] === "#" || parts[0] === "+")) return false;
  for (let at = 0; at < parts.length; at += 1) {
    const part = parts[at];
    if (part === "#") return at === parts.length - 1;
    if (at >= levels.length) return false;
    if (part !== "+" && part !== levels[at]) return false;
  }
  return parts.length === levels.length;
}

function readVarint(bytes: Buffer, from: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let at = from;
  for (;;) {
    const digit = bytes[at++] as number;
    value |= (digit & 0x7f) << shift;
    if ((digit & 0x80) === 0) return { value, next: at };
    shift += 7;
  }
}

/** The topic filters a SUBSCRIBE packet carries, which is how the Group field is measured. */
function filtersOf(packet: Buffer): string[] {
  const { next } = readVarint(packet, 1);
  let at = next + 2; // packet id
  const properties = readVarint(packet, at);
  at = properties.next + properties.value;
  const out: string[] = [];
  while (at < packet.length) {
    const length = ((packet[at] as number) << 8) | (packet[at + 1] as number);
    out.push(packet.subarray(at + 2, at + 2 + length).toString("utf8"));
    at += 2 + length + 1; // the filter and its options byte
  }
  return out;
}

/**
 * One read against a broker that answers with the recording.
 *
 * `group` is the connection's Database field, which the dialog draws as Group: empty means every
 * group, and the filters the provider sent are returned so the test can assert what that means.
 */
const answered = new Map<string, Promise<Replay>>();

/** One read per (statement, group), because every read waits out a real window on a real socket. */
function read(statement: string, group = ""): Promise<Replay> {
  const key = `${group}|${statement}`;
  const held = answered.get(key);
  if (held !== undefined) return held;
  const started = replay(statement, group);
  answered.set(key, started);
  return started;
}

/**
 * The broker's side of one read, for a plain socket and a TLS one alike: CONNACK, then SUBACK and
 * every captured packet the subscription asked for. `seen` collects the filters it was asked.
 */
function broker(seen: string[]): (socket: Socket | TLSSocket) => void {
  return (socket: Socket | TLSSocket) => {
    socket.on("data", (chunk: Buffer) => {
      let buffered = chunk;
      while (buffered.length >= 2) {
        const { value: remaining, next } = readVarint(buffered, 1);
        const total = next + remaining;
        if (buffered.length < total) return;
        const packet = buffered.subarray(0, total);
        buffered = buffered.subarray(total);
        const kind = (packet[0] as number) >> 4;
        if (kind === 1) socket.write(Buffer.from(CONNACK));
        if (kind === 8) {
          const asked = filtersOf(packet);
          seen.push(...asked);
          socket.write(Buffer.from(SUBACK));
          // ONLY WHAT WAS SUBSCRIBED TO. Writing every captured packet to every SUBSCRIBE would
          // make a wrong subscription indistinguishable from a right one: every value assertion
          // below would pass while the provider asked the broker for the wrong filter. A broker
          // that answers what it was not asked is not a strict fixture, it is a generous one.
          for (const one of CAPTURE.packets) {
            if (asked.some((filter) => matchesFilter(filter, one.topic))) socket.write(Buffer.from(one.hex, "hex"));
          }
        }
      }
    });
    // A TLS endpoint ends a refused handshake on the server side too; nothing here is measured from it.
    socket.on("error", () => {});
  };
}

/** The stand-in egress service: every host dials through the runtime's own lookup. */
const EGRESS = { lookup: (): LookupFunction => dnsLookup as unknown as LookupFunction };

function callContext(): CallContext {
  return {
    deadline: Date.now() + 60_000,
    signal: new AbortController().signal,
    env: envReader([], () => undefined),
    socketEgress: EGRESS,
  };
}

/** An editor session's open context for a broker at 127.0.0.1:`port`, with the Group field and the SSL / TLS panel. */
function openContext(port: number, group: string, tls?: TlsSettings): OpenContext {
  return {
    ...callContext(),
    engine: "sparkplug",
    connectionId: "sparkplug-integration",
    connection: { host: "127.0.0.1", port, database: group },
    ...(tls === undefined ? {} : { tls }),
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
  };
}

/** The open and one console read through the served record, its rows keyed by column and its warnings. */
async function openAndRead(
  port: number,
  group: string,
  statement: string,
  tls?: TlsSettings,
): Promise<Omit<Replay, "filters">> {
  const provider = serve(defineProvider(manifest, sparkplugProviderImpl()));
  const { handle } = await provider.open(openContext(port, group, tls));
  try {
    const answer = await provider.console.execute(
      handle,
      { statement, page: { limit: 1_000, offset: 0 } },
      callContext(),
    );
    const [result] = answer.results;
    const fields = result?.columns.map((column) => column.name) ?? [];
    const batch = await result?.next({ maxRows: 100_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
    return {
      rows: (batch?.rows ?? []).map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]]))),
      warnings: (answer.warnings ?? []).map((one) => one.message),
    };
  } finally {
    await provider.close(handle, callContext());
  }
}

async function replay(statement: string, group: string): Promise<Replay> {
  const seen: string[] = [];
  const server: Server = createServer(broker(seen));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    return { ...(await openAndRead(port, group, statement)), filters: seen };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const valueOf = (rows: Replay["rows"], metric: string, device: string | null = null): unknown =>
  rows.find((row) => row.metric === metric && (row.device ?? null) === device)?.value;

describe("the recording this file replays", () => {
  test("the compose block, the capture and this file all name one broker digest", () => {
    // Three places could drift apart: the fixture that runs, the recording that was taken from
    // it, and the constant this file holds. A capture taken from another build would replay
    // fine and prove nothing about the build the repository ships.
    const compose = readFileSync(path.join(PACKAGE, "tests/fixtures/docker/compose-service.yml"), "utf8");
    const pinned = /image: (eclipse-mosquitto:[\d.]+@sha256:[0-9a-f]{64})/.exec(compose)?.[1];
    expect(pinned).toBe(BROKER_IMAGE);
    expect(CAPTURE.broker).toBe(BROKER_IMAGE);
  });

  test("it came from the broker digest the fixture pins, and it is not empty", () => {
    // A capture that held nothing would make every assertion below pass on no evidence at all,
    // which is the one failure a replay suite cannot see from the inside.
    expect(CAPTURE.broker).toBe(BROKER_IMAGE);
    // The publisher the capture names, where it was when the capture was taken, is the one this package keeps.
    expect(path.basename(CAPTURE.publisher)).toBe("publisher.py");
    expect(existsSync(path.join(PACKAGE, "tests/fixtures/docker/publisher.py"))).toBe(true);
    expect(CAPTURE.packets.length).toBeGreaterThan(0);
  });

  test("every edge node the fixture is built around is in it", () => {
    // Each of these answers a different question, and a capture missing one would silently drop
    // the question with it. tests/fixtures/docker/README.md says what each is for.
    for (const topic of [
      "spBv1.0/SekoyaPlant/NBIRTH/Line1",
      "spBv1.0/SekoyaPlant/DBIRTH/Line1/Press01",
      "spBv1.0/SekoyaPlant/NDATA/Line1",
      "spBv1.0/SekoyaPlant/DDATA/Line1/Press01",
      "spBv1.0/SekoyaPlant/NDATA/Line2",
      "$sparkplug/certificates/spBv1.0/SekoyaPlant/NBIRTH/Line3",
      "spBv1.0/SekoyaPlant/NBIRTH/Line4",
      "spBv1.0/AnkaraPlant/NBIRTH/Mixer1",
    ]) {
      expect(CAPTURE.topics, topic).toContain(topic);
    }
  });
});

// Every test that awaits a read takes 20 s: the read waits out real windows on a real socket, a fixed 4.0 s measured at
// 4,004 to 4,023 ms idle and 4,004 to 4,055 ms under coverage beside an 8-job unit run, under 1 s from bun's 5,000 ms
// default. 20 s is about five times that, and over twice a test that awaits two reads. Every such test takes it, since
// the one that starts a shared read pays its wait and a filtered run changes which one that is.
describe("a read of the whole plant", () => {
  test("the values the publisher wrote onto the wire are the values the rows carry", async () => {
    const { rows } = await read('{"seconds":1}');
    expect(rows.length).toBeGreaterThan(0);
    expect(valueOf(rows, "Temperature")).toBe("42.5");
    expect(valueOf(rows, "CycleCount")).toBe("1234567890123");
    expect(valueOf(rows, "MotorRunning")).toBe("true");
    expect(valueOf(rows, "BatchName")).toBe("BATCH-7781");
    // The device's own four, which only a DBIRTH and a DDATA can produce.
    expect(valueOf(rows, "PressForce", "Press01")).toBe("118.25");
    expect(valueOf(rows, "StrokeCount", "Press01")).toBe("98765");
    expect(valueOf(rows, "GripperClosed", "Press01")).toBe("false");
    expect(valueOf(rows, "RecipeName", "Press01")).toBe("RCP-ALPHA");
  }, 20_000);

  test("the data messages carry aliases only, so every name above came from a certificate", async () => {
    // The point of the previous test, stated as the fact that makes it load-bearing: the values
    // arrive with no names at all, and the names come from the births (6.4.6).
    const { rows } = await read('{"seconds":1}');
    const temperature = rows.find((row) => row.metric === "Temperature" && row.device === null);
    expect(temperature?.alias).toBe("1");
    expect(temperature?.definedBy).toBe("live");
  }, 20_000);

  test("the three edge nodes with no device and the one device are all seen", async () => {
    const { rows, warnings } = await read('{"seconds":1}');
    expect([...new Set(rows.map((row) => `${row.group}/${row.edgeNode}`))].sort()).toEqual([
      "AnkaraPlant/Mixer1",
      "SekoyaPlant/Line1",
      "SekoyaPlant/Line2",
      "SekoyaPlant/Line3",
      "SekoyaPlant/Line4",
    ]);
    expect(warnings.join(" ")).toContain("5 edge nodes and 1 devices");
  }, 20_000);
});

describe("the three edge nodes that are not an ordinary one", () => {
  test("a node that published only a BIRTH still shows its values (4.1.1)", async () => {
    /*
     * THIS TEST WAS RED THIS MORNING. `definitionsOf` kept the name, the alias and the datatype
     * of every birth metric and dropped the value, so Line4 - which publishes one NBIRTH and no
     * data at all - rendered as two rows with a datatype and an empty value, although the bytes
     * in this very capture carry 99.9 and "NIGHT-SHIFT". Reverting that fix turns this red again.
     */
    const { rows } = await read('{"group":"SekoyaPlant","edgeNode":"Line4","seconds":1}');
    expect(valueOf(rows, "Temperature")).toBe("99.9");
    expect(valueOf(rows, "ShiftName")).toBe("NIGHT-SHIFT");
    expect(rows.find((row) => row.metric === "Temperature")?.birthTime).toBe(true);
  }, 20_000);

  test("a node that published NO birth is reported as unnameable rather than left out", async () => {
    const { rows, warnings } = await read('{"group":"SekoyaPlant","edgeNode":"Line2","seconds":1}');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.metric).toBeNull();
      expect(row.datatype).toBeNull();
      expect(row.alias).toBe("7");
      expect(String(row.note)).toContain("no birth certificate to name it");
    }
    expect(warnings.join(" ")).toContain("values arrived under an alias no certificate in hand defines");
  }, 20_000);

  test("a STORED certificate names its metric and says its value may be stale (10.1.4)", async () => {
    const { rows } = await read('{"group":"SekoyaPlant","edgeNode":"Line3","seconds":1}');
    const humidity = rows.find((row) => row.metric === "Humidity");
    expect(humidity?.value).toBe("61");
    expect(humidity?.definedBy).toBe("stored");
    expect(String(humidity?.note)).toContain("cannot be expected to be the current ones");
  }, 20_000);
});

describe("the Group field, measured by what the provider subscribes to", () => {
  test("empty reads every group, and the filters say so", async () => {
    const { rows, filters } = await read('{"seconds":1}');
    // MEASURED, and not what this test first asserted: the provider subscribes TWICE, once while
    // connecting and once for the query, so the filters arrive in two identical SUBSCRIBEs. The
    // claim is about what it asks for, so the set is what matters.
    expect([...new Set(filters)]).toEqual(["spBv1.0/#", "$sparkplug/certificates/spBv1.0/#"]);
    expect(filters).toHaveLength(4);
    expect([...new Set(rows.map((row) => row.group))].sort()).toEqual(["AnkaraPlant", "SekoyaPlant"]);
  }, 20_000);

  test("a named group narrows the subscription itself, not only the rows", async () => {
    // The narrowing is sent to the broker, which is what makes the empty field a promise rather
    // than a filter applied after everything arrived.
    const { filters } = await read('{"seconds":1}', "SekoyaPlant");
    // The third filter is `spBv1.0/STATE/#`, and it is the one a group name must NOT narrow: a
    // host application's state is published outside every group, so narrowing it would hide the
    // one topic that says whether a host is online. The empty-group case needs no third filter
    // because `spBv1.0/#` already covers it.
    expect([...new Set(filters)]).toEqual([
      "spBv1.0/SekoyaPlant/#",
      "$sparkplug/certificates/spBv1.0/SekoyaPlant/#",
      "spBv1.0/STATE/#",
    ]);
  }, 20_000);

  test("a group the broker has nothing under answers no rows, and the filters say why", async () => {
    /*
     * THE CASE THAT MAKES EVERY VALUE ASSERTION ABOVE LOAD-BEARING. The replay used to write all
     * twenty-five captured packets to every SUBSCRIBE, so a provider that asked for the wrong
     * filter would still have been handed the whole plant and every value above would still have
     * passed. The fixture now answers only what it was asked, and this is the control: a group no
     * packet is published under answers nothing, and the filters the provider sent name that
     * group rather than the plant.
     */
    const { rows, filters } = await read('{"seconds":1}', "NoSuchPlant");
    expect(rows).toEqual([]);
    expect([...new Set(filters)]).toEqual([
      "spBv1.0/NoSuchPlant/#",
      "$sparkplug/certificates/spBv1.0/NoSuchPlant/#",
      "spBv1.0/STATE/#",
    ]);
  }, 20_000);

  test("a request that names the second group answers from it alone", async () => {
    const { rows } = await read('{"group":"AnkaraPlant","seconds":1}');
    expect(rows.length).toBeGreaterThan(0);
    expect([...new Set(rows.map((row) => row.group))]).toEqual(["AnkaraPlant"]);
    expect(valueOf(rows, "MixerSpeed")).toBe("1450");
  }, 20_000);
});

/**
 * THE SSL / TLS PANEL, AGAINST A REAL TLS ENDPOINT (#1720).
 *
 * The engine declares the TLS modes, so the dialog offers the panel, and the record reads it from the
 * open context's TLS settings. Before these four cases were written nothing read it: a connection to
 * a TLS-only broker failed with the plain socket's own sentence, and the CA under the panel changed
 * nothing.
 *
 * THE FOUR ARE ONE MEASUREMENT AND NOT FOUR EXAMPLES:
 *   control    a plain endpoint, no panel          -> the rows this file's other cases read
 *   the fix    a TLS endpoint, the fixture's CA    -> THE SAME ROWS, which is the read that could
 *                                                     not be taken before the panel was wired
 *   negative   a TLS endpoint, a CA that signed    -> refused, and the refusal names the certificate
 *              nothing                                rather than the address
 *   symptom    a TLS endpoint, no panel            -> no connection, and the message says nothing
 *                                                     about a certificate, because none was checked
 *
 * THE NEGATIVE IS THE ONE THAT MATTERS. A panel that is carried and ignored passes the first two:
 * the fix case would connect because the endpoint's certificate is in the system store of nothing,
 * and the control is unaffected. What separates "the CA is applied" from "the CA is along for the
 * ride" is a CA that must fail, failing.
 */
describe("the SSL / TLS panel against a real TLS endpoint", () => {
  const TLS = makeTlsMaterial();

  interface Dialled {
    readonly rows: readonly Record<string, unknown>[];
    readonly refusal: string;
  }

  /** One read against a plain or a TLS endpoint, with the panel the case gives, refusal and all. */
  async function dialled(overTls: boolean, panel?: TlsSettings): Promise<Dialled> {
    const seen: string[] = [];
    const server: Server = overTls
      ? (createTlsServer({ cert: TLS.server.cert, key: TLS.server.key }, broker(seen)) as unknown as Server)
      : createServer(broker(seen));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    try {
      const { rows } = await openAndRead(port, "", '{"seconds":1}', panel);
      return { rows, refusal: "" };
    } catch (error) {
      return { rows: [], refusal: (error as Error).message };
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /**
   * The control read, taken once and shared.
   *
   * ONE READ AND NOT TWO PER CASE, measured: every case waits out a real one-second window on a
   * real socket, and a case that read the plain endpoint as well as the TLS one crossed bun's
   * 5000 ms per-test default and failed as a timeout rather than on anything it measured.
   */
  let control: Promise<Dialled> | undefined;
  const controlOnce = (): Promise<Dialled> => {
    control ??= dialled(false);
    return control;
  };

  // These reads take the same 20 s as the plant reads above, for the same measured window.
  test("control: a plain endpoint with no panel reads the plant", async () => {
    const { rows, refusal } = await controlOnce();
    expect(refusal).toBe("");
    expect(rows.length).toBeGreaterThan(0);
    expect(valueOf(rows, "MixerSpeed")).toBe("1450");
  }, 20_000);

  test("the fix: a TLS endpoint with the panel's CA reads the same plant", async () => {
    const plain = await controlOnce();
    const { rows, refusal } = await dialled(true, { mode: "verify-full", caCert: TLS.ca });
    expect(refusal).toBe("");
    // `verify-full` and not `verify-ca`: the host name is checked too, which for 127.0.0.1 reads the
    // certificate's IP SAN. A read that only verified the chain would pass a weaker case than this.
    expect(rows.length).toBe(plain.rows.length);
    expect(valueOf(rows, "MixerSpeed")).toBe("1450");
  }, 20_000);

  test("negative: a CA that signed nothing is refused, by the certificate and not by the address", async () => {
    const { rows, refusal } = await dialled(true, { mode: "verify-full", caCert: TLS.otherCa });
    expect(rows).toEqual([]);
    expect(refusal).toContain("presented a certificate Studio does not trust for this host");
    expect(refusal).toContain("check the CA certificate under SSL / TLS");
    // NOT the address sentence: both the address and the port were right, and saying otherwise sent
    // a user to check the two things that were not wrong.
    expect(refusal).not.toContain("check the address, the port");
  }, 20_000);

  test("symptom: a TLS endpoint with no panel does not connect, and no certificate is mentioned", async () => {
    const { rows, refusal } = await dialled(true);
    expect(rows).toEqual([]);
    expect(refusal).toContain("accepted a connection and then answered nothing");
    expect(refusal).toContain("the port does not require TLS");
    // Nothing was verified, so nothing about a certificate may be claimed.
    expect(refusal.toLowerCase()).not.toContain("certificate");
  }, 20_000);
});

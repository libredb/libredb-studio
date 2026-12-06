/**
 * The RabbitMQ fixture and the test-only code around it, held to the rules the live checks and the replays rest on.
 *
 * The test-only publishers, the `basic.get` control and the admin client exist so the provider never needs them: no
 * module under `src/` imports them, and the provider's encoder table is still exactly the read path's thirteen frames.
 * The seed, the oracle's arithmetic and the two test-only encoders are held here, as are the frozen captures under
 * tests/fixtures, the recording kits beside them and the files the brokers mount. Each rule that reads a file is also
 * run on a planted copy with one fault where it could otherwise not fail.
 *
 * The rows that held the repository's `database-compose.yml` and its CI step are not here: a package reads nothing
 * outside its directory, and the live checks (`tests/live/rabbitmq-live.ts --strict`) hold the broker the CI step
 * starts to the manifest's digest when they run.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { ENCODERS } from "../../src/amqp/codec";
import type { ManagementExchange } from "../helpers/captures";
import { patternBytes, patternSha256 } from "../helpers/rabbitmq-body-pattern";
import {
  liveTarget,
  RABBITMQ_42_IMAGE,
  RABBITMQ_429_DIGEST,
  RABBITMQ_436_DIGEST,
  RABBITMQ_FIXTURE_IMAGE,
  RABBITMQ_NIGHTLY_IMAGE,
  RABBITMQ_PINNED_DIGESTS,
} from "../helpers/rabbitmq-live";
import { controlMoved, parseDeliveryMetrics, rowDifferences, TAKE_COUNTERS } from "../helpers/rabbitmq-oracle";
import { decodeValue, encodeMessage, encodeValue, v } from "../helpers/rabbitmq-test-amqp10";
import { ByteWriter, contentFrames, FrameSplitter, methodFrame, methodId } from "../helpers/rabbitmq-test-amqp091";
import { fixturePasswords, RABBITMQ_SEED_TABLE, readerPattern, seedHash } from "../live/rabbitmq-seed";

/** The package's directory. */
const ROOT = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

/** Every file under `dir` of the package, its path relative to the package, sorted. */
function filesUnder(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/** The digest the manifest's compatibility states for each tested version. */
const TESTED: Readonly<Record<string, string>> = Object.fromEntries(
  (manifest.compatibility[0]?.tested ?? []).map(({ version, image }) => [version, image.digest]),
);

describe("the live target", () => {
  test("the live target refuses a digest that is not pinned, and needs both passwords", () => {
    const env = {
      RABBITMQ_LIVE_ADMIN_PASSWORD: crypto.randomUUID(),
      RABBITMQ_LIVE_FIXTURE_PASSWORD: crypto.randomUUID(),
    };
    expect(liveTarget({ ...env, RABBITMQ_LIVE_DIGEST: RABBITMQ_436_DIGEST }).managementPort).toBe(15672);
    expect(liveTarget({ ...env, RABBITMQ_LIVE_DIGEST: RABBITMQ_429_DIGEST }).amqpPort).toBe(5672);
    expect(() => liveTarget({ ...env, RABBITMQ_LIVE_DIGEST: "sha256:0" })).toThrow("must be one of the pinned digests");
    expect(() => liveTarget({ RABBITMQ_LIVE_DIGEST: RABBITMQ_436_DIGEST })).toThrow(
      "RABBITMQ_LIVE_ADMIN_PASSWORD is not set",
    );
    expect(() =>
      liveTarget({ ...env, RABBITMQ_LIVE_DIGEST: RABBITMQ_436_DIGEST, RABBITMQ_LIVE_AMQP_PORT: "0" }),
    ).toThrow("RABBITMQ_LIVE_AMQP_PORT must be a port number");
  });

  test("the digests a live script accepts are exactly the ones the manifest's compatibility names as tested", () => {
    expect(RABBITMQ_PINNED_DIGESTS).toEqual(Object.fromEntries(Object.entries(TESTED).map(([key, at]) => [at, key])));
    expect(RABBITMQ_FIXTURE_IMAGE).toBe(`rabbitmq:4.3.6-management@${TESTED["4.3.6"]}`);
    expect(RABBITMQ_42_IMAGE).toBe(`rabbitmq:4.2.9-management@${TESTED["4.2.9"]}`);
  });
});

describe("the live scripts and their test-only helpers", () => {
  const LIVE = filesUnder("tests/live");
  const HELPERS = filesUnder("tests/helpers").filter((file) => path.basename(file).startsWith("rabbitmq-"));

  test("the seed, the live checks and the helpers never call docker exec", () => {
    const sources = [...LIVE, ...HELPERS];
    expect(sources).toContain("tests/helpers/rabbitmq-test-amqp091.ts");
    expect(sources).toContain("tests/live/rabbitmq-seed.ts");
    expect(sources.filter((file) => /docker["'`,\s]+exec|docker exec/.test(read(file)))).toEqual([]);
  });

  test("no module under src/ imports a test-only publisher, the basic.get control or the admin client", () => {
    const files = filesUnder("src").filter((file) => /\.(ts|tsx)$/.test(file));
    expect(files.length).toBeGreaterThan(20);
    const forbidden =
      /from\s+["'][^"']*(tests\/|rabbitmq-test-amqp|rabbitmq-basic-get|rabbitmq-live|rabbitmq-oracle|rabbitmq-seed)/;
    expect(files.filter((file) => forbidden.test(read(file)))).toEqual([]);
    expect(forbidden.test('import { basicGetOnce } from "../tests/helpers/rabbitmq-basic-get";')).toBe(true);
  });

  test("the provider's encoder table is still the read path's thirteen frames", () => {
    expect(Object.keys(ENCODERS).sort()).toEqual(
      [
        "basic.ack",
        "basic.cancel-ok",
        "basic.consume",
        "basic.qos",
        "channel.close-ok",
        "channel.open",
        "connection.close",
        "connection.close-ok",
        "connection.open",
        "connection.start-ok",
        "connection.tune-ok",
        "heartbeat",
        "protocol-header",
      ].sort(),
    );
  });
});

describe("the body pattern", () => {
  test("its digest, computed block by block, is the digest of its bytes", () => {
    expect(patternSha256("st-orders/7", 70_000)).toBe(
      createHash("sha256").update(patternBytes("st-orders/7", 70_000)).digest("hex"),
    );
    expect(patternBytes("x", 33)).toHaveLength(33);
  });
});

describe("the test-only AMQP 0-9-1 publisher's encoding", () => {
  test("a method frame is type, channel, size, class, method, arguments and 0xCE", () => {
    expect([...methodFrame(1, 85, 10, (w) => w.u8(0))]).toEqual([1, 0, 1, 0, 0, 0, 5, 0, 85, 0, 10, 0, 0xce]);
  });

  test("a field table writes every tag RabbitMQ reads, and an empty, __proto__ or repeated name as given", () => {
    const table = new ByteWriter()
      .table([
        ["__proto__", { t: "S", v: "p" }],
        ["", { t: "t", v: true }],
        ["n", { t: "l", v: BigInt("9007199254740993") }],
        ["n", { t: "V" }],
      ])
      .bytes();
    expect(Buffer.from(table).toString("hex")).toBe(
      "00000021095f5f70726f746f5f5f530000000170007401016e6c0020000000000001016e56",
    );
  });

  test("a body is split into frames that fit the negotiated frame size", () => {
    const frames = contentFrames(1, { contentType: "text/plain" }, new Uint8Array(300), 136);
    expect(frames.map((frame) => frame[0])).toEqual([2, 3, 3, 3]);
    expect(frames.slice(1).map((frame) => frame.length - 8)).toEqual([128, 128, 44]);
  });

  test("the frame splitter returns whole frames across chunk boundaries and refuses a bad frame end", () => {
    const bytes = methodFrame(0, 10, 41, (w) => w.shortstr(""));
    const splitter = new FrameSplitter();
    expect(splitter.push(bytes.subarray(0, 5))).toEqual([]);
    const [frame] = splitter.push(bytes.subarray(5));
    expect(frame === undefined ? undefined : methodId(frame.payload)).toEqual({ classId: 10, methodId: 41 });
    const bad = bytes.slice();
    bad[bad.length - 1] = 0;
    expect(() => new FrameSplitter().push(bad)).toThrow("did not end in 0xCE");
  });
});

describe("the test-only AMQP 1.0 sender's encoding", () => {
  test("an amqp-value section round-trips through the decoder", () => {
    const encoded = encodeValue(
      v.described(0x77, v.map([v.str("a"), v.int(1)], [v.str("u"), v.uuid(new Uint8Array(16).fill(1))])),
    );
    const decoded = decodeValue(encoded, 0).value as { descriptor: bigint; value: unknown[] };
    expect(decoded.descriptor).toBe(BigInt(0x77));
    expect(decoded.value.slice(0, 2)).toEqual(["a", 1]);
    expect(decodeValue(encoded, 0).next).toBe(encoded.length);
  });

  test("a message writes its sections in the standard's order", () => {
    const bytes = encodeMessage({
      messageAnnotations: [["x-a", v.str("1")]],
      properties: { contentType: "text/plain" },
      applicationProperties: [["p", v.str("ok")]],
      body: { kind: "data", sections: [new Uint8Array([1]), new Uint8Array([2])] },
      footer: [["x-f", v.str("f")]],
    });
    const codes: bigint[] = [];
    for (let at = 0; at < bytes.length; ) {
      const section = decodeValue(bytes, at);
      codes.push((section.value as { descriptor: bigint }).descriptor);
      at = section.next;
    }
    expect(codes.map(Number)).toEqual([0x72, 0x73, 0x74, 0x75, 0x75, 0x78]);
  });
});

describe("the seed table", () => {
  test("--env prints the two fixture passwords as export lines, built from parts, and seeds nothing", () => {
    const { admin, fixture } = fixturePasswords();
    expect(admin).not.toBe(fixture);
    const run = Bun.spawnSync([process.execPath, "tests/live/rabbitmq-seed.ts", "--env"], { cwd: ROOT, env: {} });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toBe(
      `export RABBITMQ_LIVE_ADMIN_PASSWORD=${admin}\nexport RABBITMQ_LIVE_FIXTURE_PASSWORD=${fixture}\n`,
    );
  });

  test("every queue is named once per vhost", () => {
    const keys = RABBITMQ_SEED_TABLE.map((queue) => `${queue.vhost}/${queue.name}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("studio-reader's pattern names every stream it may read, and no classic or quorum queue and not st-restricted", () => {
    for (const vhost of ["/", "billing"]) {
      const pattern = new RegExp(readerPattern(vhost));
      for (const queue of RABBITMQ_SEED_TABLE.filter((q) => q.vhost === vhost)) {
        expect({ name: queue.name, matched: pattern.test(queue.name) }).toEqual({
          name: queue.name,
          matched: queue.readerMay,
        });
      }
    }
    expect(RABBITMQ_SEED_TABLE.filter((queue) => queue.readerMay && queue.type !== "stream")).toEqual([]);
    expect(new RegExp(readerPattern("/")).test("st-orders-v1")).toBe(false);
  });

  test("a large body is a pattern labelled by its stream and offset", () => {
    const orders = RABBITMQ_SEED_TABLE.find((queue) => queue.name === "st-orders");
    const patterns = (orders?.messages ?? []).flatMap((message, offset) =>
      message.via === "amqp091" && message.body.kind === "pattern" ? [{ offset, body: message.body }] : [],
    );
    expect(patterns.map(({ offset, body }) => [offset, body.label, body.size])).toEqual([
      [7, "st-orders/7", 1_048_576],
      [8, "st-orders/8", 15_728_640],
    ]);
  });
});

describe("the R-S1 oracle's arithmetic", () => {
  const types = TAKE_COUNTERS.map((counter) => `# TYPE rabbitmq_detailed_${counter} counter`).join("\n");
  const row = (vhost: string, queue: string, gets: number) =>
    `rabbitmq_detailed_queue_get_total{vhost="${vhost}",queue="${queue}"} ${gets}\nrabbitmq_detailed_queue_get_ack_total{vhost="${vhost}",queue="${queue}"} 0`;

  test("a family without its TYPE lines is a broken oracle, not an empty one", () => {
    expect(() => parseDeliveryMetrics("", "/")).toThrow("The oracle is broken");
  });

  test("rows are read for the one vhost asked, with escaped label values", () => {
    const text = [
      types,
      row("/", "q-a", 0),
      row("billing", "q-a", 9),
      row("/", 'q "quoted"', 1).replaceAll('q "quoted"', 'q \\"quoted\\"'),
    ].join("\n");
    expect(parseDeliveryMetrics(text, "/")).toEqual({
      "q-a": { queue_get_total: 0, queue_get_ack_total: 0 },
      'q "quoted"': { queue_get_total: 1, queue_get_ack_total: 0 },
    });
  });

  test("a row that appears, moves or disappears is a difference, and an unchanged absence is not", () => {
    const before = { a: { queue_get_total: 0 }, b: { queue_get_total: 0 } };
    expect(rowDifferences(["a", "b", "c"], before, before)).toEqual([]);
    expect(rowDifferences(["a", "c"], before, { a: { queue_get_total: 1 }, c: { queue_get_total: 0 } })).toEqual([
      'a: {"queue_get_total":0} -> {"queue_get_total":1}',
      'c: null -> {"queue_get_total":0}',
    ]);
  });

  test("the control passes only when queue_get_total moved by one and nothing else in the row moved", () => {
    expect(controlMoved({}, { canary: { queue_get_total: 1, queue_get_empty_total: 0 } }, "canary")).toBeNull();
    expect(controlMoved({}, {}, "canary")).toContain("by 0, not 1");
    expect(controlMoved({}, { canary: { queue_get_total: 1, queue_get_empty_total: 1 } }, "canary")).toContain(
      "also moved queue_get_empty_total",
    );
  });
});

/** Every secret that appears in a capture's text, in any of the forms an answer could carry it. */
function captureSecretHits(text: string, secrets: readonly string[]): string[] {
  return secrets.filter(
    (secret) =>
      secret.length > 0 &&
      [secret, Buffer.from(secret).toString("base64"), encodeURIComponent(secret)].some((form) => text.includes(form)),
  );
}

describe("the captures", () => {
  const SETS = ["4.3.6", "4.2.9", "nightly"] as const;
  const DIGESTS: Readonly<Record<(typeof SETS)[number], string>> = {
    "4.3.6": RABBITMQ_436_DIGEST,
    "4.2.9": RABBITMQ_429_DIGEST,
    nightly: RABBITMQ_NIGHTLY_IMAGE.slice(RABBITMQ_NIGHTLY_IMAGE.indexOf("@") + 1),
  };
  const files = SETS.flatMap((set) =>
    (["management", "amqp"] as const).flatMap((kind) =>
      readdirSync(path.join(ROOT, "tests/fixtures", set, kind))
        .filter((file) => file.endsWith(".json"))
        .sort()
        .map((name) => ({ set, kind, file: `tests/fixtures/${set}/${kind}/${name}` })),
    ),
  );

  test("every pinned set has captures, so the checks below cannot pass empty", () => {
    for (const set of SETS) expect(files.filter((f) => f.set === set).length).toBeGreaterThan(0);
  });

  test("every capture names the digest of its set and the seed it was taken from", () => {
    // seedHash() hashes every pattern body of the seed, megabytes each, so it is computed once.
    const seed = seedHash();
    for (const { set, file } of files) {
      const header = (JSON.parse(read(file)) as { $captured: { digest: string; seed: string } }).$captured;
      expect({ file, digest: header.digest, seed: header.seed }).toEqual({ file, digest: DIGESTS[set], seed });
    }
  });

  test("no capture carries a fixture password, in any form an answer could hold it", () => {
    const { admin, fixture } = fixturePasswords();
    const boundary = [
      "tests/fixtures/4.2.9/agent-boundary/boundary.json",
      "tests/fixtures/4.3.6/agent-boundary/boundary.json",
      "tests/fixtures/4.3.6/mcp-boundary/mcp-boundary.json",
    ];
    for (const file of [...files.map(({ file }) => file), ...boundary])
      expect({ file, hits: captureSecretHits(read(file), [admin, fixture]) }).toEqual({ file, hits: [] });
    // A planted capture holding the fixture password in base64 is found.
    expect(
      captureSecretHits(`{"authorization":"Basic ${Buffer.from(fixture).toString("base64")}"}`, [fixture]),
    ).toEqual([fixture]);
  });

  test("no management capture holds a key twice, so its replay answers each request as the broker did", () => {
    for (const { kind, file } of files.filter((f) => f.kind === "management")) {
      const keys = (JSON.parse(read(file)) as { exchanges: ManagementExchange[] }).exchanges.map(({ key }) => key);
      expect({ file, kind, repeated: keys.filter((key, at) => keys.indexOf(key) !== at) }).toEqual({
        file,
        kind,
        repeated: [],
      });
    }
  });

  test("the captures stay small enough to review: 1 MiB a file (2 MiB for h3-wide's ten 84 KB tables), 8 MiB in all", () => {
    const sizes = files.map(({ file }) => ({ file, size: statSync(path.join(ROOT, file)).size }));
    for (const { file, size } of sizes) {
      const cap = file.endsWith("/amqp/read-h3-wide-first.json") ? 2 * 1_048_576 : 1_048_576;
      expect({ file, over: size > cap }).toEqual({ file, over: false });
    }
    expect(sizes.reduce((sum, { size }) => sum + size, 0)).toBeLessThanOrEqual(8 * 1_048_576);
  });
});

describe("the recording kits", () => {
  const KITS = [
    "tests/fixtures/4.2.9/agent-boundary/run.sh",
    "tests/fixtures/4.3.6/agent-boundary/run.sh",
    "tests/fixtures/4.3.6/mcp-boundary/run.sh",
  ];
  /** The image a kit starts: its one `image=` line's reference. */
  const imageOf = (text: string): string | undefined => /^image="([^"]+)"$/m.exec(text)?.[1];

  test("each recording kit starts the image the manifest's compatibility names as tested for its version, and records nothing", () => {
    expect(filesUnder("tests/fixtures").filter((file) => file.endsWith("/run.sh"))).toEqual([...KITS].sort());
    for (const kit of KITS) {
      const version = kit.split("/")[2] as string;
      const text = read(kit);
      expect({ kit, image: imageOf(text) }).toEqual({
        kit,
        image: `rabbitmq:${version}-management@${TESTED[version]}`,
      });
      // The writers left with Studio's legacy provider: a kit that ran one would run a file that is not there.
      expect({ kit, runs: /^\s*(bun|node|npx|bunx)\s/m.test(text) }).toEqual({ kit, runs: false });
    }
    // A planted kit pinned to another digest, or running a writer, is found.
    const planted = read(KITS[1] as string);
    expect(imageOf(planted.replace(TESTED["4.3.6"] as string, RABBITMQ_429_DIGEST))).not.toBe(
      `rabbitmq:4.3.6-management@${TESTED["4.3.6"]}`,
    );
    expect(/^\s*(bun|node|npx|bunx)\s/m.test(`${planted}bun "$dir/writer.ts"\n`)).toBe(true);
  });
});

describe("the files the brokers mount", () => {
  test("the docker README lists every file of tests/fixtures/docker but itself, and no other", () => {
    const listed = [...read("tests/fixtures/docker/README.md").matchAll(/^\| `([^`]+)` \|/gm)].map(([, name]) => name);
    const present = filesUnder("tests/fixtures/docker")
      .map((file) => file.slice("tests/fixtures/docker/".length))
      .filter((file) => file !== "README.md");
    expect([...listed].sort()).toEqual(present);
  });

  test("the plugin list enables the management, Prometheus and stream management plugins, the last for Test Connection's queue check", () => {
    expect(read("tests/fixtures/docker/enabled_plugins").trim()).toBe(
      "[rabbitmq_management,rabbitmq_prometheus,rabbitmq_stream_management].",
    );
  });

  test("certs.sh writes its keys only into the directory it is given and removes the CA key, and no key or certificate is committed", () => {
    const script = read("tests/fixtures/docker/certs.sh");
    // Every path the script writes or removes is under the directory of its one argument.
    const written = [...script.matchAll(/(?:-keyout|-out|>)\s+"([^"]+)"/g)].map(([, target]) => target as string);
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((target) => !target.startsWith("$dir/"))).toEqual([]);
    expect(script).toMatch(/^dir="\$1"$/m);
    expect(script).toMatch(/^rm -f [^\n]*"\$dir\/ca\.key"/m);
    const committed = filesUnder("tests/fixtures").filter((file) => /\.(pem|key|crt|p12|pfx)$/.test(file));
    expect(committed).toEqual([]);
  });
});

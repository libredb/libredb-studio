/**
 * The s3 record, end to end over the recorded wire, as Studio's host reaches it through the SDK's `serve`.
 *
 * Every capture under the package's tests/fixtures/s3/captures/ is a byte copy of what Studio's live harness wrote
 * against a compose fixture and is held by the digest its README records; four of them arrive by rename in stage 2 of
 * S3's move (`S3_TOKEN_CAPTURES_ARRIVING_BY_RENAME`). Each set's A1 capture opens the record over
 * `recordedS3Transport`, which runs the SDK's memory byte transport, calls the session's signer exactly where the byte
 * transport does and checks what was signed and sent against the recording; the console's refusals are read over a
 * scripted probe. The replay opens no socket. The replay of every scenario of every capture runs through the live
 * harness's own scenario runner, which moves into the package with the harness in stage 2.
 *
 * Servers: MinIO RELEASE.2025-10-15T17-29-55Z (built from source) with and without a site region, Silo
 * RELEASE.2026-09-16T00-00-00Z, Garage v2.4.1 and RustFS 1.0.1, each pinned in Studio's database-compose.yml.
 */
// oxlint-disable no-await-in-loop -- one capture at a time, so a failure names its set.
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  captureFilesOnDisk,
  captureSets,
  loadManifest,
  loadS3Capture,
  readDigestTable,
  S3_CAPTURES_ROOT,
  S3_TOKEN_CAPTURES_ARRIVING_BY_RENAME,
} from "../helpers/fixtures";
import { fakeTransportSeam, rejection, served, servedProvider } from "../helpers/served";
import { recordedS3Transport, scriptedS3Transport } from "../helpers/wire";

/** Every file the README's digest table names: `| <set>/<file>.json | <sha256> |`. */
const TABLE = readDigestTable(readFileSync(path.join(S3_CAPTURES_ROOT, "README.md"), "utf8"));
/** The table's rows of the files on disk: every row but the captures that arrive by rename in stage 2. */
const PRESENT = TABLE.filter((row) => !S3_TOKEN_CAPTURES_ARRIVING_BY_RENAME.includes(row.file));
const CAPTURES = PRESENT.map((row) => row.file).filter((file) => !file.endsWith("/manifest.json"));

describe("S3 captures", () => {
  test("1. the README's digest table lists exactly the captures on disk, and every digest holds", () => {
    expect(CAPTURES.length).toBeGreaterThan(0);
    expect(captureFilesOnDisk()).toEqual(PRESENT.map((row) => row.file).sort());
    for (const { file, sha256 } of PRESENT)
      expect({
        file,
        sha256: createHash("sha256")
          .update(readFileSync(path.join(S3_CAPTURES_ROOT, file)))
          .digest("hex"),
      }).toEqual({ file, sha256 });
  });

  test("five sets, one per capture target, each manifest naming exactly its captures and the ones arriving by rename", () => {
    const sets = captureSets();
    expect(sets.map((set) => set.target).sort()).toEqual(["garage", "minio", "minio-region", "rustfs", "silo"]);
    for (const set of sets) {
      const manifest = loadManifest(set.name);
      const files = [...CAPTURES, ...S3_TOKEN_CAPTURES_ARRIVING_BY_RENAME]
        .filter((file) => path.dirname(file) === set.name)
        .map((file) => path.basename(file, ".json"));
      expect(manifest.scenarios.map((scenario) => scenario.name).sort()).toEqual(files.sort());
    }
  });

  test.each(captureSets().map((set) => set.name))(
    "the record opens over %s's A1 capture: its probe replays through the session's transport and signer, and its caution is the bucket count's",
    async (set) => {
      const whole = loadS3Capture(`${set}/A1.json`);
      const [first] = whole.exchanges;
      const recorded = first?.request;
      if (recorded?.authorization === null || recorded === undefined) throw new Error(`${set}/A1.json opens unsigned`);
      expect(`${recorded.method} ${recorded.path}?${recorded.query}`).toBe("GET /?max-buckets=10000");
      const [host, port] = recorded.headers.host.split(":");
      const [accessKeyId, , region] = recorded.authorization.credential.split("/");
      const wire = recordedS3Transport({ ...whole, exchanges: [first] });
      const s3 = servedProvider(
        {
          // The secret is never in a capture, which keeps no signature: any secret signs the same recorded values.
          connection: { host, port: Number(port), user: accessKeyId, password: randomUUID(), region },
        },
        served({ openTransport: fakeTransportSeam(wire.createTransport), clock: wire.clock }),
      );
      await s3.connect();
      const body = "text" in first.answer.body ? first.answer.body.text : "";
      const listed = body.split("<Bucket>").length - 1;
      expect(s3.opened().cautions).toEqual(listed === 0 ? [{ id: "no-buckets" }] : undefined);
      expect(wire.sent).toHaveLength(1);
      wire.assertConsumed();
      await s3.disconnect();
    },
  );
});

describe("console over captures", () => {
  const LIST_ALL_MY_BUCKETS =
    '<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Owner><ID>o</ID></Owner><Buckets><Bucket><Name>studio-demo</Name><CreationDate>2026-10-01T00:00:00.000Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>';

  /** An unsigned, unpinned connection opened over one scripted probe answer; nothing else is scripted. */
  async function connected() {
    const transport = scriptedS3Transport([
      {
        expect: { method: "GET", path: "/", query: "max-buckets=10000" },
        answer: {
          status: 200,
          headers: [],
          headersTruncated: false,
          contentType: "application/xml",
          contentEncoding: null,
          retryAfter: null,
          truncated: false,
          body: { text: LIST_ALL_MY_BUCKETS },
        },
        synthetic: true,
        source: "the ListAllMyBucketsResult shape of the S3 API reference",
      },
    ]);
    const provider = servedProvider(
      { connection: { host: "127.0.0.1", port: 9000, user: "", password: "" } },
      served({ openTransport: fakeTransportSeam(transport.createTransport), clock: transport.clock }),
    );
    await provider.connect();
    return { provider, transport };
  }

  test.each([
    [
      "aws s3 cp s3://studio-demo/a .",
      "cp writes, and Studio's S3 support reads only in this version: run it with the AWS CLI or your server's own tools. To read an object here, run preview s3://bucket/key.",
    ],
    [
      "aws s3api get-object-attributes --bucket studio-demo --key data/table.csv",
      "get-object-attributes is not read in this version: one of the servers Studio is verified on answers it with the whole object. Run aws s3api head-object for the size, ETag and storage class.",
    ],
    [
      "aws s3 ls --region eu-west-1",
      "--region names a region other than this connection's us-east-1: the Region field on the connection decides the region every request is signed for.",
    ],
    [
      "aws s3 ls --endpoint-url http://127.0.0.1:9001",
      "--endpoint-url names an address other than this connection's http://127.0.0.1:9000: Host and Port on the connection decide where Studio connects.",
    ],
    [
      "aws s3api list-objects-v2 --bucket studio-demo --start-after data/",
      "--start-after is refused: with a delimiter some servers skip a whole folder after it, and others return an empty page. Use --starting-token to read on.",
    ],
  ])("the server refuses %s and sends nothing (sent.length === 0 past the probe)", async (text, sentence) => {
    const { provider, transport } = await connected();
    expect(((await rejection(provider.query(text))) as Error).message).toBe(sentence);
    expect(transport.sent.length).toBe(1);
    transport.assertConsumed();
  });

  test("no recorded request carries ?attributes, start-after, fetch-owner, key-marker or version-id-marker", () => {
    const files = readdirSync(S3_CAPTURES_ROOT, { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".json"),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(path.join(S3_CAPTURES_ROOT, file), "utf8");
      expect(text, file).not.toMatch(/(^|[?&"])(attributes|start-after|fetch-owner|key-marker|version-id-marker)=/m);
    }
  });
});

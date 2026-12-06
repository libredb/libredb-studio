/**
 * The s3 record, end to end over the recorded wire, as Studio's host reaches it through the SDK's `serve`.
 *
 * Every capture under the package's tests/fixtures/s3/captures/ was written by the live harness tests/live/
 * s3-evidence.ts against a compose fixture (tests/fixtures/docker/s3/README.md) and is held by the digest its README
 * records. Each scenario of tests/live/s3-evidence-plan.ts is replayed through the served record over
 * `recordedS3Transport`, the runner the live check calls, which runs the SDK's memory byte transport, calls the
 * session's signer exactly where the byte transport does and checks what was signed and sent against the recording,
 * and must answer what the server answered. A step a capture holds that is Studio's host check (`HOST_CHECK_STEPS`:
 * a link-local or private address refused at the dial) is not the record's answer and is not replayed; the table is
 * held against the captures both ways. The console's refusals are read over a scripted probe. The replay opens no
 * socket.
 *
 * Servers: MinIO RELEASE.2025-10-15T17-29-55Z (built from source) with and without a site region, Silo
 * RELEASE.2026-09-16T00-00-00Z, Garage v2.4.1 and RustFS 1.0.1, each pinned in Studio's database-compose.yml.
 */
// oxlint-disable no-await-in-loop -- one capture at a time, so a failure names its set.
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runS3Scenario, S3_SCENARIOS, scenariosFor } from "../live/s3-evidence-plan";
import {
  HOST_CHECK_STEPS,
  replayPrincipals,
  runS3Row,
  type S3RunContext,
  type S3StepSummary,
  wireViolations,
} from "../live/s3-live-support";
import {
  captureFilesOnDisk,
  captureSets,
  loadManifest,
  loadS3Capture,
  parseSetName,
  readDigestTable,
  S3_CAPTURES_ROOT,
} from "../helpers/fixtures";
import { fakeTransportSeam, rejection, served, servedProvider } from "../helpers/served";
import { recordedS3Transport, type S3Capture, type S3RecordedTransport, scriptedS3Transport } from "../helpers/wire";

/** Every file the README's digest table names: `| <set>/<file>.json | <sha256> |`. */
const TABLE = readDigestTable(readFileSync(path.join(S3_CAPTURES_ROOT, "README.md"), "utf8"));
const CAPTURES = TABLE.map((row) => row.file).filter((file) => !file.endsWith("/manifest.json"));

/**
 * The host-check title's own bound, past bun's default: it reads every capture and runs each host-check step through
 * the record alone, about 1.5 s locally and up to 8.3 s on a CI shard running four files at once.
 */
const REPLAY_MS = 60_000;

/** The steps a capture holds that are Studio's host checks on its target: no replay answers them. */
function hostCheckSteps(capture: S3Capture): string[] {
  const target = parseSetName(path.dirname(capture.file))?.target;
  return HOST_CHECK_STEPS.filter((entry) => entry.target === target && entry.row === capture.scenario).map(
    (entry) => entry.step,
  );
}

/** A capture every step of which is Studio's host check: the plan records no such scenario now, and none is replayed. */
function hostChecksOnly(capture: S3Capture): boolean {
  const hostChecks = hostCheckSteps(capture);
  return (capture.result as readonly S3StepSummary[]).every((summary) => hostChecks.includes(summary.step));
}

/** The steps of `capture` the replay runs: a contributed scenario's own steps, a row's planned steps, or none. */
function replayedSteps(capture: S3Capture): readonly string[] {
  const target = parseSetName(path.dirname(capture.file))?.target;
  if (target === undefined) throw new Error(`${capture.file} is not in a <target>-<date>-<version> set`);
  const planned = scenariosFor(target).find(({ scenario }) => scenario.name === capture.scenario);
  if (planned === undefined) return [];
  return planned.scenario.row === undefined
    ? (capture.result as readonly S3StepSummary[]).map((summary) => summary.step)
    : planned.steps;
}

/** One step of `capture`'s row run through the record alone, over a recording that answers no request. */
function recordAlone(capture: S3Capture, step: string) {
  const target = parseSetName(path.dirname(capture.file))?.target;
  if (target === undefined) throw new Error(`${capture.file} is not in a <target>-<date>-<version> set`);
  const recorded = recordedS3Transport({ ...capture, exchanges: [] });
  return runS3Row(
    capture.scenario,
    {
      target,
      principals: replayPrincipals(target),
      createTransport: recorded.createTransport,
      clockFor: () => recorded.clock,
      signerWrapper: (signer) => signer,
      setStep: (name) => recorded.setStep(name),
      sockets: () => 0,
      recorded: () => recorded.sent,
    },
    [step],
  );
}

/** Replays one capture through the scenario it records, the same runner the live check calls. */
async function replay(
  file: string,
): Promise<{ capture: S3Capture; recorded: S3RecordedTransport; summaries: readonly S3StepSummary[] }> {
  const capture = loadS3Capture(file);
  const set = parseSetName(path.dirname(file));
  if (set === undefined) throw new Error(`${file} is not in a <target>-<date>-<version> set`);
  const planned = scenariosFor(set.target).find(({ scenario }) => scenario.name === capture.scenario);
  const recorded = recordedS3Transport(capture);
  if (planned === undefined) {
    if (!hostChecksOnly(capture))
      throw new Error(`${file} records ${capture.scenario}, which ${set.target} does not record`);
    recorded.assertConsumed();
    return { capture, recorded, summaries: [] };
  }
  const run: S3RunContext = {
    target: set.target,
    principals: replayPrincipals(set.target),
    createTransport: recorded.createTransport,
    // The recording already holds the scenario's offset: a signed exchange's x-amz-date, an unsigned one's date.
    clockFor: () => recorded.clock,
    signerWrapper: (signer) => signer,
    setStep: (step) => recorded.setStep(step),
    sockets: () => 0,
    recorded: () => recorded.sent,
  };
  const runs = await runS3Scenario(planned.scenario, run, planned.steps);
  recorded.assertConsumed();
  return { capture, recorded, summaries: runs.map((stepRun) => stepRun.summary) };
}

describe("S3 captures", () => {
  test("1. the README's digest table lists exactly the captures on disk, and every digest holds", () => {
    expect(CAPTURES.length).toBeGreaterThan(0);
    expect(captureFilesOnDisk()).toEqual(TABLE.map((row) => row.file).sort());
    for (const { file, sha256 } of TABLE)
      expect({
        file,
        sha256: createHash("sha256")
          .update(readFileSync(path.join(S3_CAPTURES_ROOT, file)))
          .digest("hex"),
      }).toEqual({ file, sha256 });
  });

  test("five sets, one per capture target, each manifest naming exactly its captures", () => {
    const sets = captureSets();
    expect(sets.map((set) => set.target).sort()).toEqual(["garage", "minio", "minio-region", "rustfs", "silo"]);
    for (const set of sets) {
      const manifest = loadManifest(set.name);
      const files = CAPTURES.filter((file) => path.dirname(file) === set.name).map((file) =>
        path.basename(file, ".json"),
      );
      expect(manifest.scenarios.map((scenario) => scenario.name).sort()).toEqual(files.sort());
      // The plan's scenarios, and the captures every step of which is now Studio's host check.
      const hostOnly = files.filter((name) => hostChecksOnly(loadS3Capture(`${set.name}/${name}.json`)));
      expect(files.sort()).toEqual(
        [...scenariosFor(set.target).map(({ scenario }) => scenario.name), ...hostOnly].sort(),
      );
    }
  });

  test.each(CAPTURES)("2. %s replays to the answer the server gave", async (file) => {
    const { capture, summaries } = await replay(file);
    const hostChecks = hostCheckSteps(capture);
    expect(summaries).toEqual(
      (capture.result as readonly S3StepSummary[]).filter((summary) => !hostChecks.includes(summary.step)),
    );
  });

  test(
    "the host-check steps of every capture are the ones HOST_CHECK_STEPS names, each with its holder",
    async () => {
      const held: string[] = [];
      for (const file of CAPTURES) {
        const capture = loadS3Capture(file);
        const recorded = (capture.result as readonly S3StepSummary[]).map((summary) => summary.step);
        const replayed = replayedSteps(capture);
        // Every step the replay runs is one the capture holds, and every step it does not run is a host check.
        expect({ file, missing: replayed.filter((step) => !recorded.includes(step)) }).toEqual({ file, missing: [] });
        const notReplayed = recorded.filter((step) => !replayed.includes(step));
        expect({ file, notReplayed }).toEqual({ file, notReplayed: hostCheckSteps(capture) });
        // A host check refuses before any request, so the capture holds no exchange for it; and it is not the record's
        // answer: the record alone, over a recording that answers no request, does not give the refusal recorded.
        for (const step of notReplayed) {
          const summary = (capture.result as readonly S3StepSummary[]).find((candidate) => candidate.step === step);
          expect({ file, step, exchanges: summary?.exchanges, refused: summary?.refused !== undefined }).toEqual({
            file,
            step,
            exchanges: 0,
            refused: true,
          });
          const [alone] = await recordAlone(capture, step);
          expect({ file, step, answered: alone.summary }).not.toEqual({ file, step, answered: summary });
          held.push(`${capture.scenario} ${step}`);
        }
      }
      // Every entry for a capture target is held by a capture, and names the host test title that holds it.
      const captureTargets = new Set(captureSets().map((set) => set.target as string));
      for (const entry of HOST_CHECK_STEPS) {
        expect(entry.holder.length).toBeGreaterThan(0);
        if (captureTargets.has(entry.target) && CAPTURES.some((file) => path.basename(file, ".json") === entry.row))
          expect(held).toContain(`${entry.row} ${entry.step}`);
      }
      expect(held.length).toBeGreaterThan(0);
    },
    REPLAY_MS,
  );

  test("3. every exchange of every capture is GET or HEAD, with no attributes query, no max-keys outside 1 to 1,000, no start-after and no multi-range", () => {
    const requests = CAPTURES.flatMap((file) => loadS3Capture(file).exchanges.map((exchange) => exchange.request));
    for (const row of ["A52", "A45", "A26", "A27", "A33", "A53", "A54"] as const)
      expect({ row, violations: wireViolations(row, requests) }).toEqual({ row, violations: [] });
  });

  test("4. the object-surface contract holds over each set's surface capture", async () => {
    const surfaces = CAPTURES.filter((file) => path.basename(file) === "surface.json");
    expect(surfaces).toHaveLength(5);
    for (const file of surfaces) {
      const { summaries } = await replay(file);
      expect(summaries).toEqual([{ step: "surface", ok: {}, exchanges: summaries[0].exchanges }]);
    }
  });

  test("every scenario of the plan is recorded on every target that runs it", () => {
    for (const set of [...new Set(CAPTURES.map((file) => path.dirname(file)))]) {
      const target = parseSetName(set)?.target;
      if (target === undefined) continue;
      for (const { scenario } of scenariosFor(target)) expect(CAPTURES).toContain(`${set}/${scenario.name}.json`);
    }
    expect(S3_SCENARIOS.length).toBeGreaterThan(0);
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
  test("a write-shaped command is refused with nothing sent", async () => {
    const files = CAPTURES.filter((name) => path.basename(name) === "A50.json");
    expect(files).toHaveLength(5);
    for (const file of files) {
      const { recorded, summaries } = await replay(file);
      expect(summaries.every((summary) => summary.refused !== undefined && summary.exchanges === 0)).toBe(true);
      // Only the session's own connect probes were sent, never anything the refused commands asked for.
      expect(recorded.sent.every((request) => request.method === "GET" && request.path === "/")).toBe(true);
    }
  });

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

describe("Source tab and preview over captures", () => {
  test("the Source tab's metadata part of meta/tagged.txt reads the measured fields on every set", async () => {
    const files = CAPTURES.filter((name) => path.basename(name) === "A28.json");
    expect(files).toHaveLength(5);
    for (const file of files) {
      const { summaries } = await replay(file);
      const tagged = summaries.find((summary) => summary.step === "tagged");
      expect(tagged?.ok?.headers?.size_bytes).toBe("12");
      expect(tagged?.ok?.headers?.["user_metadata.project"]).toBe("libredb");
    }
  });

  test("three Source tabs are the metadata part then the preview parts, and the Parquet grid carries types and notices", async () => {
    const files = CAPTURES.filter((name) => path.basename(name) === "preview-source.json");
    expect(files).toHaveLength(5);
    for (const file of files) {
      const { summaries } = await replay(file);
      expect(summaries.map((summary) => [summary.step, summary.ok?.names])).toEqual([
        ["source-table-csv", ["metadata", "preview", "preview-notes"]],
        ["source-rows-ndjson", ["metadata", "preview", "preview-notes"]],
        ["source-fx-zstd", ["metadata", "schema", "rows", "preview-notes"]],
        ["console-parquet", ["id", "name", "amount", "d", "ts", "flag", "dec", "blob", "big", "s", "l", "maybe"]],
      ]);
      const grid = summaries[3].ok;
      expect(grid?.rows).toBe(100);
      expect(grid?.headers).toMatchObject({
        id: "INT64 INT_64",
        d: "INT32 DATE",
        ts: "INT64 TIMESTAMP(MICROS, local)",
      });
      expect(grid?.notices).toContain(
        "Column dec is DECIMAL(18,2): values with more than 15 significant digits are shown rounded.",
      );
    }
  });
});

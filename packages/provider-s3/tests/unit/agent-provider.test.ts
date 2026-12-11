/**
 * The S3 record under the agent profiles, through the SDK's `serve` as Studio's host reaches it: the read-only execute
 * only on a session the agent read-only profile opened (Studio's host refuses it anywhere else before the record),
 * every command outside the closed table refused before anything is sent, and on a session of either agent profile
 * every surface read through the agent's client, with keys, the endpoint and every value withheld. The fake server
 * answers every listing with a key that carries a marker, every HEAD with an ETag, a version id, user metadata and a
 * tag count that carry one, and every error with a body that names one, so each answer is searched for the marker.
 */
// oxlint-disable no-await-in-loop -- each surface runs after the one before, so each refusal and request is its own.
import { describe, expect, test } from "bun:test";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import { S3_AGENT_FAILURE_SENTENCES } from "../../src/agent-metadata-read";
import { S3_AGENT_SENTENCES } from "../../src/agent-statement";
import { S3_AGENT_SHAPE, S3_AGENT_WITHHELD } from "../../src/agent-surface";
import { QueryError, RefusedBeforeSendError, S3Failure } from "../../src/kinds";
import { s3ProviderImpl } from "../../src/provider";
import { TIME_BUDGET_PREFIX, type S3AgentBudget } from "../../src/read-only-budget";
import {
  bucketsXml,
  errorXml,
  type FakeS3Handler,
  fakeS3Transport,
  objectsXml,
  xmlAnswer,
} from "../helpers/fake-transport";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  fakeTransportSeam,
  openContext,
  refusalOf,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";

const MARKER = "tenant-marker";
const BUDGET: S3AgentBudget = { maxResultRows: 200, maxResultBytes: 1_000_000, statementTimeoutMs: 5_000 };

/** A server whose every answer that could carry a value carries the marker. */
const SERVER: FakeS3Handler = (request) => {
  const { path, query } = request.target;
  if (path === "/") return xmlAnswer(bucketsXml(["archive", "sales"]));
  if (request.method === "HEAD" && path.split("/").length > 2)
    return {
      status: 200,
      headers: [
        ["content-length", "7"],
        ["last-modified", "Fri, 09 Oct 2026 13:13:17 GMT"],
        ["etag", `"${MARKER}-etag"`],
        ["x-amz-version-id", `${MARKER}-version`],
        ["x-amz-meta-owner", `${MARKER}-meta`],
        ["x-amz-tagging-count", "1"],
      ],
    };
  if (request.method === "HEAD") return { status: 200, headers: [["x-amz-bucket-region", "us-east-1"]] };
  if (query.includes("location")) return xmlAnswer("<LocationConstraint>us-east-1</LocationConstraint>");
  if (query.includes("versioning"))
    return xmlAnswer("<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>");
  if (query.includes("list-type=2")) return xmlAnswer(objectsXml({ keys: [{ key: `${MARKER}/a.csv`, size: 3 }] }));
  return xmlAnswer(errorXml("AccessDenied", `no access to ${MARKER}`), 403);
};

/** A connected session of `policy` over a fake server: what it sent after its open. */
async function provider(
  policy: OpenPolicy,
  connection: Readonly<Record<string, unknown>> = {},
  handler: FakeS3Handler = SERVER,
) {
  const fake = fakeS3Transport(handler);
  const s3 = servedProvider({ policy, connection }, served({ openTransport: fakeTransportSeam(fake.createTransport) }));
  await s3.connect();
  const connected = fake.lines().length;
  return { s3, fake, sent: () => fake.lines().slice(connected) };
}

const failureOf = async (work: Promise<unknown>): Promise<Error> => {
  const outcome = await rejection(work);
  if (!(outcome instanceof Error)) throw new Error("expected a failure");
  return outcome;
};

describe("the read-only execute's profile", () => {
  test("an estimate is refused before anything is sent, as not sent", async () => {
    const { s3, sent } = await provider(AGENT_STATEMENTS);
    const raw = await rejection(
      s3.record.console.execute(
        s3.opened().handle,
        {
          statement: "aws s3api list-buckets",
          page: { unlimited: true },
          readOnly: { budget: { maxRows: 10, maxBytes: 1_000 }, mode: "estimate-plan" },
        },
        callContext(),
      ),
    );
    expect(refusalOf(raw)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: "S3 composes no estimating plan for the agent",
    });
    expect(sent()).toEqual([]);
  });

  test("an agent read with less than a second left is refused before anything is sent, naming why", async () => {
    const { s3, sent } = await provider(AGENT_STATEMENTS);
    const failure = await failureOf(s3.queryReadOnly("aws s3api list-buckets", { ...BUDGET, statementTimeoutMs: 999 }));
    expect(failure).toBeInstanceOf(RefusedBeforeSendError);
    expect(failure.message).toBe(
      "The read was not sent: Studio gives an S3 request a deadline in whole seconds, and the call had less than a second left. Allow it more time.",
    );
    expect(sent()).toEqual([]);
  });
});

describe("the agent's reads on the agent read-only profile", () => {
  test("each read sends exactly its pinned requests and answers no key, ETag, version, metadata or endpoint", async () => {
    const { s3, sent } = await provider(AGENT_STATEMENTS);
    const reads: readonly [string, readonly string[]][] = [
      ["aws s3api list-buckets", ["GET /?max-buckets=10000", "HEAD /archive", "HEAD /sales"]],
      ["aws s3api head-bucket --bucket sales", ["HEAD /sales"]],
      ["aws s3api get-bucket-location --bucket sales", ["GET /sales?location="]],
      ["aws s3api get-bucket-versioning --bucket sales", ["GET /sales?versioning="]],
      [
        "aws s3 ls s3://sales --recursive --summarize",
        ["GET /sales?encoding-type=url&list-type=2&max-keys=200&prefix="],
      ],
      [`aws s3api head-object --bucket sales --key ${MARKER}/a.csv`, [`HEAD /sales/${MARKER}/a.csv`]],
    ];
    for (const [statement, requests] of reads) {
      const before = sent().length;
      const result = await s3.queryReadOnly(statement, BUDGET);
      expect(sent().slice(before)).toEqual([...requests]);
      const text = JSON.stringify(result);
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain("localhost");
      expect(text).not.toContain("9000");
    }
    expect(sent().every((line) => line.startsWith("GET ") || line.startsWith("HEAD "))).toBe(true);
  });

  test("the summary and the object head answer their facts", async () => {
    const { s3 } = await provider(AGENT_STATEMENTS);
    expect((await s3.queryReadOnly("aws s3 ls s3://sales/ --recursive --summarize", BUDGET)).rows).toEqual([
      { bucket: "sales", objects: 1, total_size_bytes: 3 },
    ]);
    expect((await s3.queryReadOnly("aws s3api head-object --bucket sales --key k", BUDGET)).rows).toEqual([
      { bucket: "sales", exists: true, size_bytes: 7, last_modified: "2026-10-09T13:13:17.000Z", storage_class: null },
    ]);
  });

  test.each([
    "aws s3api list-objects-v2 --bucket sales",
    "aws s3api list-objects-v2 --bucket sales --prefix a",
    "aws s3api list-object-versions --bucket sales",
    "aws s3api get-object-tagging --bucket sales --key a",
    "preview s3://sales/a.csv",
    "aws s3api get-object --bucket sales --key a out",
    "aws s3 ls s3://sales/a --recursive --summarize",
    "aws s3api head-object --bucket sales --key a --region us-east-1",
    "aws s3api head-bucket --bucket sales --endpoint-url http://evil.example:9000",
    "aws s3api put-object --bucket sales --key a",
  ])("%s is refused before anything is sent", async (statement) => {
    const { s3, sent } = await provider(AGENT_STATEMENTS);
    const failure = await failureOf(s3.queryReadOnly(statement, BUDGET));
    expect(failure).toBeInstanceOf(RefusedBeforeSendError);
    expect(failure.message).toContain(S3_AGENT_SENTENCES.reads);
    expect(sent()).toEqual([]);
  });

  test("a pinned connection refuses another bucket and lists its own with no request", async () => {
    const { s3, sent } = await provider(AGENT_STATEMENTS, { database: "sales" });
    const failure = await failureOf(s3.queryReadOnly("aws s3api head-bucket --bucket archive", BUDGET));
    expect(failure).toBeInstanceOf(RefusedBeforeSendError);
    const listed = await s3.queryReadOnly("aws s3api list-buckets", BUDGET);
    expect(listed.rows).toEqual([{ bucket: "sales", created: null }]);
    expect(sent()).toEqual([]);
  });

  test("a named read the server refuses is answered as a missing one would be, never by the server's body", async () => {
    const { s3 } = await provider(AGENT_STATEMENTS, {}, (request) =>
      request.target.path === "/"
        ? xmlAnswer(bucketsXml(["sales"]))
        : xmlAnswer(errorXml("AccessDenied", `Access Denied for ${MARKER}`), 403),
    );
    const failure = await failureOf(s3.queryReadOnly("aws s3api get-bucket-location --bucket sales", BUDGET));
    expect(failure).toBeInstanceOf(QueryError);
    expect(failure.message).toBe(S3_AGENT_FAILURE_SENTENCES.notFound);
    expect(failure.message).not.toContain(MARKER);
  });

  test("a server that does not answer within the call's time is the time budget's refusal, naming that time", async () => {
    const { s3 } = await provider(AGENT_STATEMENTS, {}, (request) =>
      request.target.path === "/" ? xmlAnswer(bucketsXml(["sales"])) : new Promise(() => undefined),
    );
    const failure = await failureOf(
      s3.queryReadOnly("aws s3api head-bucket --bucket sales", { ...BUDGET, statementTimeoutMs: 1_000 }),
    );
    expect(failure.message).toBe(`${TIME_BUDGET_PREFIX}: no answer within 1000ms`);
    expect((failure as S3Failure).kind).toBe("time-budget-refusal");
  });

  test("nothing of one read reaches the next: each summary starts at the bucket's first page", async () => {
    let page = 0;
    const { s3, sent } = await provider(AGENT_STATEMENTS, {}, (request) => {
      if (request.target.path === "/") return xmlAnswer(bucketsXml(["sales"]));
      page += 1;
      return xmlAnswer(objectsXml(page % 2 === 1 ? { keys: ["a"], truncated: true, token: "t2" } : { keys: ["b"] }));
    });
    await s3.queryReadOnly("aws s3 ls s3://sales --recursive --summarize", BUDGET);
    await s3.queryReadOnly("aws s3 ls s3://sales --recursive --summarize", BUDGET);
    expect(sent().filter((line) => line.includes("continuation-token"))).toHaveLength(2);
    expect(sent().filter((line) => !line.includes("continuation-token"))).toHaveLength(2);
    expect(S3_AGENT_FAILURE_SENTENCES.summaryOverRows(1)).not.toContain(MARKER);
  });

  test("a refusal reaches the host as a plain error of its kind and words alone, naming no statement, which the host attaches", async () => {
    const { s3 } = await provider(AGENT_STATEMENTS);
    const execute = (statement: string, maxRows: number) =>
      rejection(
        s3.record.console.execute(
          s3.opened().handle,
          { statement, page: { unlimited: true }, readOnly: { budget: { maxRows, maxBytes: 1_000_000 } } },
          callContext(),
        ),
      );
    const refusedStatement = `aws s3api list-objects-v2 --bucket ${MARKER}`;
    const refused = (await execute(refusedStatement, 10)) as Error;
    // The SDK's provider error, never the package's class: Studio reads its kind, never its name.
    expect(refused.name).toBe("Error");
    expect(refusalOf(refused)).toMatchObject({ kind: "refused-before-send", outcome: "not-sent" });
    expect(refused.message).not.toContain(MARKER);
    const overRows = (await execute("aws s3api list-buckets", 1)) as Error;
    expect(overRows.name).toBe("Error");
    expect(refusalOf(overRows)).toEqual({
      kind: "row-budget-refusal",
      message: "Read-only execution exceeded the row budget: 2 rows > 1 allowed",
    });
    for (const error of [refused, overRows]) {
      // Studio's own errors carried the statement as `query`; on the package path no error of the record does.
      for (const name of ["query", "statement"]) expect(Object.hasOwn(error, name)).toBe(false);
      // The package's failure it carries holds its kind and name alone: no statement and no query.
      expect(Object.keys((error as { cause?: object }).cause ?? {}).sort()).toEqual(["kind", "name"]);
    }
  });
});

describe("the other surfaces of an agent-mode session", () => {
  test.each([
    ["the read-only profile", AGENT_STATEMENTS],
    ["the operations profile", AGENT_METADATA],
  ] as const)(
    "on %s, buckets are listed by name, and keys, sources, the Keys panel and the overview are withheld",
    async (_name, policy) => {
      const { s3, sent } = await provider(policy);
      expect(await s3.countObjects([])).toEqual({ bucket: { count: 2 } });
      expect((await s3.listObjects([], "bucket")).map((object) => object.name)).toEqual(["archive", "sales"]);
      // Nothing is handed from the count to the listing: each reads the bucket list and checks each bucket itself.
      const listed = ["GET /?max-buckets=10000", "HEAD /archive", "HEAD /sales"];
      expect(sent()).toEqual([...listed, ...listed]);
      const before = sent().length;
      const refusals: [Promise<unknown>, string][] = [
        [s3.listObjects([], "object"), S3_AGENT_WITHHELD.objects],
        [s3.readObjectSource(["sales"], "bucket"), S3_AGENT_WITHHELD.source],
        [s3.readObjectSource([`sales/${MARKER}`], "object"), S3_AGENT_WITHHELD.source],
        [s3.scanKeysPage({ cursor: "0", count: 10, pattern: "sales/" }), S3_AGENT_WITHHELD.keys],
        [s3.getOverview(), S3_AGENT_WITHHELD.overview],
      ];
      for (const [work, sentence] of refusals) {
        const failure = await failureOf(work);
        expect(failure).toBeInstanceOf(QueryError);
        expect(failure.message).toBe(sentence);
      }
      expect(sent().slice(before)).toEqual([]);
      expect(await s3.getHealth()).toEqual({
        databaseSize: S3_AGENT_WITHHELD.databaseSize,
        cacheHitRatio: "N/A",
        slowQueries: [],
        activeSessions: [],
      });
      expect(sent().slice(before)).toEqual(["GET /?max-buckets=10000"]);
    },
  );

  test.each([
    ["the read-only profile", AGENT_STATEMENTS],
    ["the operations profile", AGENT_METADATA],
  ] as const)(
    "on %s, the grounding names only the buckets whose HEAD the key is answered, as the agent's listing does",
    async (_name, policy) => {
      // A bucket the server gave no creation date is listed without one.
      const undated = "<Bucket><Name>undated</Name></Bucket></Buckets>";
      const { s3 } = await provider(policy, {}, (request) => {
        if (request.target.path === "/")
          return xmlAnswer(bucketsXml(["granted", `${MARKER}-a`, `${MARKER}-b`]).replace("</Buckets>", undated));
        if (request.target.path === "/granted" || request.target.path === "/undated") return { status: 200 };
        return xmlAnswer(errorXml("AccessDenied", `no access to ${MARKER}`), 403);
      });
      expect(await s3.countObjects([])).toEqual({ bucket: { count: 2 } });
      const listed = await s3.listObjects([], "bucket");
      expect(listed).toEqual([
        { path: ["granted"], name: "granted", kind: "bucket", status: "created 2026-10-09" },
        { path: ["undated"], name: "undated", kind: "bucket" },
      ]);
      expect(JSON.stringify(listed)).not.toContain(MARKER);
    },
  );

  test("on the operations profile the editor's console is refused before anything is sent, as not sent", async () => {
    const { s3, sent } = await provider(AGENT_METADATA);
    const raw = await rejection(
      s3.record.console.execute(
        s3.opened().handle,
        { statement: "aws s3 ls s3://sales/", page: { unlimited: true } },
        callContext(),
      ),
    );
    expect(refusalOf(raw)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: S3_AGENT_WITHHELD.query,
    });
    expect(sent()).toEqual([]);
  });

  test("a pinned agent handle probes its bucket with a whole-bucket page of one entry and counts it with no request", async () => {
    const { s3, fake } = await provider(AGENT_METADATA, { database: "sales" });
    expect(fake.lines()).toEqual(["GET /sales?encoding-type=url&list-type=2&max-keys=1&prefix="]);
    expect(await s3.countObjects([])).toEqual({ bucket: { count: 1 } });
    expect(await s3.listObjects([], "bucket")).toEqual([{ path: ["sales"], name: "sales", kind: "bucket" }]);
    await s3.getHealth();
    expect(fake.lines()).toEqual([
      "GET /sales?encoding-type=url&list-type=2&max-keys=1&prefix=",
      "GET /sales?encoding-type=url&list-type=2&max-keys=1&prefix=",
    ]);
  });

  test("a surface's server failure is worded by its status, never by the server's words", async () => {
    let calls = 0;
    const { s3 } = await provider(AGENT_METADATA, {}, () => {
      calls += 1;
      return calls === 1
        ? xmlAnswer(bucketsXml(["sales"]))
        : xmlAnswer(errorXml("AccessDenied", `Access Denied for ${MARKER}`), 403);
    });
    const failure = await failureOf(s3.countObjects([]));
    expect(failure.message).toBe(S3_AGENT_FAILURE_SENTENCES.denied);
  });

  test("an editor's session keeps the bucket Source an agent's session withholds", async () => {
    const { s3 } = await provider(EDITOR);
    expect((await s3.readObjectSource(["sales"], "bucket")).parts.map((part) => part.id)).toEqual([
      "bucket",
      "location",
      "versioning",
    ]);
  });

  test("an agent session refuses a container or an undeclared kind itself, before anything is sent, past the host's check", async () => {
    // The record called directly, as no host check runs: its own refusals hold whatever reaches it.
    const fake = fakeS3Transport(SERVER);
    const impl = s3ProviderImpl({ openTransport: fakeTransportSeam(fake.createTransport) });
    const { handle } = await impl.open(openContext({ policy: AGENT_METADATA }));
    const sent = fake.lines().length;
    const tree = impl.objects?.tree;
    if (tree === undefined) throw new Error("the record offers no tree");
    const refusals: [Promise<unknown>, string][] = [
      [tree(handle, { action: "count", container: ["x"] }, callContext()), S3_AGENT_SHAPE.container],
      [tree(handle, { action: "list", container: ["x"], kind: "bucket" }, callContext()), S3_AGENT_SHAPE.container],
      [tree(handle, { action: "list", container: [], kind: "table" }, callContext()), S3_AGENT_SHAPE.kind],
    ];
    for (const [work, sentence] of refusals)
      expect(refusalOf(await rejection(work))).toEqual({ kind: "query", message: sentence });
    expect(fake.lines().length).toBe(sent);
    await impl.close(handle, callContext());
  });
});

describe("the open of an agent-mode session", () => {
  test("a refused probe is worded by its status, never by the server's words or the endpoint", async () => {
    const fake = fakeS3Transport(() => xmlAnswer(errorXml("AccessDenied", `Access Denied for ${MARKER}`), 403));
    const s3 = servedProvider(
      { policy: AGENT_STATEMENTS },
      served({ openTransport: fakeTransportSeam(fake.createTransport) }),
    );
    const failure = await failureOf(s3.connect());
    expect(failure.message).toBe(S3_AGENT_FAILURE_SENTENCES.denied);
    expect(fake.closed.count).toBe(1);
  });

  test("a defect in an agent session's probe is passed on unworded, and the open closes its transport", async () => {
    const fake = fakeS3Transport(() => {
      throw new Error("a defect of ours");
    });
    const s3 = servedProvider(
      { policy: AGENT_METADATA },
      served({ openTransport: fakeTransportSeam(fake.createTransport) }),
    );
    const failure = await failureOf(s3.connect());
    expect(failure.message).toBe("a defect of ours");
    expect(failure).not.toBeInstanceOf(S3Failure);
    expect(fake.closed.count).toBe(1);
  });
});

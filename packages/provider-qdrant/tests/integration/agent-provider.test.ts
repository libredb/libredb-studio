/**
 * The Qdrant record under the agent read-only profile, served as Studio's host reaches it, through the real REST
 * client and a recording transport, so every request line, URL and body is the one Studio would put on the wire,
 * answered from what 1.19.1 answered the same request (the package's tests/fixtures/qdrant/1.19.1/agent-boundary/): a
 * connection with no key refused before any client is built, the read-only proof at the open and again before every
 * request, the metadata-only answer, every route outside the metadata table refused before the network, a server
 * refusal worded without the server's words, the budgets, and the read's time and stop words. The operations profile
 * and an editor session open as before, and Studio's host refuses them a read-only execute.
 *
 * Every context is written on the served helper's test clock, so the time budget a sentence names is the whole seconds
 * set here, and no wait is on a timer of the test's own: a slow answer settles when the request's signal aborts.
 */
import { describe, expect, test } from "bun:test";
import type { TextResponse as NodeResponse } from "@libredb/provider-sdk/net";
import type { QdrantAnswer } from "../../src/client";
import { ExecutionProfileError, QdrantFailure, QueryError, RefusedBeforeSendError } from "../../src/errors";
import { QDRANT_PROOF_SENTENCES } from "../../src/metadata-read";
import { QDRANT_AGENT_SENTENCES } from "../../src/metadata-request";
import type { QdrantAgentBudget } from "../../src/read-only-budget";
import { agentAnswer, agentServer } from "../helpers/agent";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  type Opening,
  openContext,
  refusalOf,
  servedProvider,
} from "../helpers/served";
import { type RecordedAnswer, recordingQdrantTransport } from "../helpers/transport";

/** A key made at run time, with no dot, so no JWT claims are read from it. */
const KEY = crypto.randomUUID();
const AGENT = AGENT_STATEMENTS;
const OPERATIONS = AGENT_METADATA;
const BUDGET: QdrantAgentBudget = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 65_536 };
const STORED = /stored-|written|0\.4/;
const ORIGIN = "http://127.0.0.1:6333";

/** The contract kind a failure carries, as Studio reads it at the record's edge. */
function errorKind(error: unknown): string {
  if (!(error instanceof QdrantFailure)) throw new Error(`expected a failure of the package, got ${String(error)}`);
  return error.kind;
}

/** The read-only key's server: `docs` was never sent an empty delete by the probe, so it answers as `other` did. */
const readOnly = (overrides: Readonly<Record<string, QdrantAnswer | (() => QdrantAnswer)>> = {}) =>
  agentServer("read-only", {
    "POST /collections/docs/points/delete": agentAnswer("proof-delete-other-read-only"),
    ...overrides,
  });

/** The proof's request lines for the read-only key, which lists three collections. */
const PROOF = [
  "POST /collections/aliases",
  "GET /collections",
  "POST /collections/docs/points/delete",
  "POST /collections/other/points/delete",
  "POST /collections/plain/points/delete",
];

function agentProvider(
  answer: RecordedAnswer,
  policy: NonNullable<Opening["policy"]> = AGENT,
  connection: NonNullable<Opening["connection"]> = { password: KEY },
) {
  const wire = recordingQdrantTransport(answer);
  const provider = servedProvider({ connection, policy }, wire.factory);
  return { provider, wire };
}

const lines = (wire: ReturnType<typeof recordingQdrantTransport>) => wire.calls.map((call) => call.method);

async function rejection(promise: Promise<unknown> | undefined): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("resolved");
}

async function connected(answer: RecordedAnswer = readOnly()) {
  const made = agentProvider(answer);
  await made.provider.connect();
  made.wire.calls.length = 0;
  made.wire.requests.length = 0;
  return made;
}

describe("the open, under the agent read-only profile", () => {
  test("a connection with no key is refused before any client is built or anything sent", async () => {
    const { provider, wire } = agentProvider(readOnly(), AGENT, {});
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    expect((error as Error).message).toBe(QDRANT_PROOF_SENTENCES.keyless);
    expect(wire.built).toEqual([]);
    expect(wire.calls).toEqual([]);
    expect(provider.isConnected()).toBe(false);
  });

  test("the read-only key: the two connect reads, then the proof, on one api-key header and no other", async () => {
    const { provider, wire } = agentProvider(readOnly());
    await provider.connect();
    expect(provider.isConnected()).toBe(true);
    expect(wire.requests.map(({ method, url, body }) => ({ method, url, body: body ?? null }))).toEqual([
      { method: "GET", url: `${ORIGIN}/`, body: null },
      { method: "GET", url: `${ORIGIN}/collections`, body: null },
      { method: "POST", url: `${ORIGIN}/collections/aliases`, body: '{"actions":[]}' },
      { method: "GET", url: `${ORIGIN}/collections`, body: null },
      { method: "POST", url: `${ORIGIN}/collections/docs/points/delete`, body: '{"points":[]}' },
      { method: "POST", url: `${ORIGIN}/collections/other/points/delete`, body: '{"points":[]}' },
      { method: "POST", url: `${ORIGIN}/collections/plain/points/delete`, body: '{"points":[]}' },
    ]);
    expect(wire.built).toHaveLength(1);
    expect(wire.built[0].headers).toEqual({ "api-key": KEY });
  });

  test("a JWT whose access is r on one collection proves that collection alone", async () => {
    const { provider, wire } = agentProvider(agentServer("jwt-collection-read"));
    await provider.connect();
    expect(lines(wire).slice(2)).toEqual([
      "POST /collections/aliases",
      "GET /collections",
      "POST /collections/plain/points/delete",
    ]);
  });

  for (const principal of ["full", "jwt-manage", "jwt-no-access", "open-key"]) {
    test(`${principal}: refused at the open by the alias update it was answered, and the client is closed`, async () => {
      const { provider, wire } = agentProvider(
        agentServer(principal, {
          "GET /": agentAnswer("root-read-only"),
          "GET /collections": agentAnswer("collections-read-only"),
        }),
      );
      const error = await rejection(provider.connect());
      expect(error).toBeInstanceOf(ExecutionProfileError);
      expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
      expect((error as Error).message).toBe(QDRANT_PROOF_SENTENCES.writes);
      expect(lines(wire).at(-1)).toBe("POST /collections/aliases");
      expect(provider.isConnected()).toBe(false);
      expect(wire.closed()).toBe(1);
    });
  }

  test("a JWT that writes one collection is refused at that collection's empty delete", async () => {
    const { provider, wire } = agentProvider(
      agentServer("jwt-collection-write", {
        "GET /": agentAnswer("root-read-only"),
        "POST /collections/aliases": agentAnswer("proof-alias-jwt-collection-write"),
      }),
    );
    const error = await rejection(provider.connect());
    expect((error as Error).message).toBe(QDRANT_PROOF_SENTENCES.writesCollection);
    expect(lines(wire).at(-1)).toBe("POST /collections/plain/points/delete");
  });

  test("a JWT that writes through an alias, which the server's two no-op writes pass, is refused on its claims", async () => {
    const claims = Buffer.from(JSON.stringify({ access: [{ collection: "plain_alias", access: "rw" }] })).toString(
      "base64url",
    );
    const { provider, wire } = agentProvider(
      agentServer("jwt-alias-write", { "GET /": agentAnswer("root-read-only") }),
      AGENT,
      { password: `not-a-real-header.${claims}.not-a-real-signature` },
    );
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect((error as Error).message).toBe(QDRANT_PROOF_SENTENCES.claims);
    expect(lines(wire)).toEqual(["GET /", "GET /collections"]);
    expect(provider.isConnected()).toBe(false);
    expect(wire.closed()).toBe(1);
  });

  test("a transport failure of the proof is worded by the provider's table", async () => {
    const { provider } = agentProvider((request, line) => {
      if (line === "POST /collections/aliases") throw new Error("socket closed");
      return readOnly()(request, line);
    });
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe("The request to Qdrant failed in a way Studio does not recognise.");
  });

  test("the operations profile opens with no key and no proof, and answers no agent request", async () => {
    const { provider, wire } = agentProvider(
      agentServer("open-anonymous", { "GET /": agentAnswer("root-read-only") }),
      OPERATIONS,
      {},
    );
    await provider.connect();
    expect(lines(wire)).toEqual(["GET /", "GET /collections"]);
    // Studio's host refuses a read-only execute to a session not opened to be sent statements under a read-only
    // policy before the record is called (the SDK's checkReadOnlyRequest), so nothing more is sent.
    const error = await rejection(provider.queryReadOnly("GET /collections", BUDGET));
    expect((error as Error).message).toContain('"/readOnly"');
    expect(lines(wire)).toEqual(["GET /", "GET /collections"]);
  });

  test("an editor handle answers no agent request either", async () => {
    const { provider, wire } = agentProvider(readOnly(), EDITOR);
    await provider.connect();
    expect(((await rejection(provider.queryReadOnly("GET /collections", BUDGET))) as Error).message).toContain(
      '"/readOnly"',
    );
    expect(lines(wire)).toEqual(["GET /", "GET /collections"]);
  });
});

describe("one agent request", () => {
  test("the collection list: the key proved again, then the request, its answer projected", async () => {
    const { provider, wire } = await connected();
    const result = await provider.queryReadOnly("GET /collections", BUDGET);
    expect(lines(wire)).toEqual([...PROOF, "GET /collections"]);
    expect(result.fields).toEqual(["collection"]);
    expect(result.rows).toEqual([{ collection: "docs" }, { collection: "other" }, { collection: "plain" }]);
    expect(result.rowCount).toBe(3);
  });

  const reads: readonly [string, string, string[]][] = [
    ["GET /", `${ORIGIN}/`, ["version", "commit"]],
    ["GET /collections/plain", `${ORIGIN}/collections/plain`, ["name", "kind", "status"]],
    ["GET /collections/plain/exists", `${ORIGIN}/collections/plain/exists`, ["collection", "exists"]],
    ["GET /aliases", `${ORIGIN}/aliases`, ["alias", "collection"]],
    ["GET /collections/plain/aliases", `${ORIGIN}/collections/plain/aliases`, ["alias", "collection"]],
    ["GET /collections/plain/cluster", `${ORIGIN}/collections/plain/cluster`, ["shard", "location", "state"]],
  ];
  for (const [text, url, leading] of reads) {
    test(`${text}: exactly ${url} after the proof, and no stored value in the answer`, async () => {
      const { provider, wire } = await connected();
      const result = await provider.queryReadOnly(text, BUDGET);
      expect(lines(wire).slice(0, PROOF.length)).toEqual(PROOF);
      expect(wire.requests.slice(PROOF.length).map(({ method, url: sent, body }) => [method, sent, body])).toEqual([
        ["GET", url, undefined],
      ]);
      expect(result.fields.slice(0, leading.length)).toEqual(leading);
      expect(result.rows.length).toBeGreaterThan(0);
      expect(JSON.stringify(result)).not.toMatch(STORED);
    });
  }

  test("a count: the console's own URL with its timeout and the body with exact written in, and a count comes back", async () => {
    const { provider, wire } = await connected();
    const result = await provider.queryReadOnly("POST /collections/plain/points/count", BUDGET);
    const sent = wire.requests.slice(PROOF.length);
    expect(sent.map(({ method, url, body }) => [method, url, body])).toEqual([
      // A second short of the 5 s budget, on a clock that stands still while the request runs.
      ["POST", `${ORIGIN}/collections/plain/points/count?timeout=4`, '{"exact":true}'],
    ]);
    expect(result.rows).toEqual([{ collection: "plain", count: 3 }]);
  });

  test("a count's declared query keys are sent: consistency as written, and a timeout clamped to the deadline", async () => {
    const { provider, wire } = await connected();
    const result = await provider.queryReadOnly(
      "POST /collections/plain/points/count?consistency=all&timeout=3600",
      BUDGET,
    );
    const sent = wire.requests.slice(PROOF.length);
    expect(sent.map(({ method, url, body }) => [method, url, body])).toEqual([
      ["POST", `${ORIGIN}/collections/plain/points/count?consistency=all&timeout=4`, '{"exact":true}'],
    ]);
    expect(result.rows).toEqual([{ collection: "plain", count: 3 }]);
  });

  test("a collection the key can write that appears after the open is refused at the next request, which is not sent", async () => {
    let collections = agentAnswer("collections-read-only");
    const { provider, wire } = await connected(
      readOnly({
        "GET /collections": () => collections,
        "POST /collections/fresh/points/delete": agentAnswer("proof-delete-plain-jwt-collection-write"),
      }),
    );
    await provider.queryReadOnly("GET /", BUDGET);
    collections = {
      ...collections,
      text: JSON.stringify({ result: { collections: [{ name: "plain" }, { name: "fresh" }] } }),
    };
    wire.calls.length = 0;
    const error = await rejection(provider.queryReadOnly("GET /", BUDGET));
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as Error).message).toBe(QDRANT_PROOF_SENTENCES.writesCollection);
    expect(lines(wire)).toEqual([
      "POST /collections/aliases",
      "GET /collections",
      "POST /collections/plain/points/delete",
      "POST /collections/fresh/points/delete",
    ]);
  });

  test("a key the server stops refusing writes from is refused at the next request; no verdict is kept", async () => {
    let alias = agentAnswer("proof-alias-read-only");
    const { provider, wire } = await connected(readOnly({ "POST /collections/aliases": () => alias }));
    await provider.queryReadOnly("GET /", BUDGET);
    await provider.queryReadOnly("GET /", BUDGET);
    expect(lines(wire).filter((line) => line === "POST /collections/aliases")).toHaveLength(2);
    alias = agentAnswer("proof-alias-full");
    wire.calls.length = 0;
    const error = await rejection(provider.queryReadOnly("GET /", BUDGET));
    expect((error as Error).message).toBe(QDRANT_PROOF_SENTENCES.writes);
    expect(lines(wire)).toEqual(["POST /collections/aliases"]);
  });

  const refused: readonly [string, string][] = [
    ['POST /collections/plain/points {"ids": [1], "with_payload": true, "with_vector": true}', "metadata-only"],
    ["GET /collections/plain/points/1", "metadata-only"],
    ['POST /collections/plain/points/scroll {"limit": 3, "with_payload": true}', "metadata-only"],
    ['POST /collections/plain/facet {"key": "city"}', "metadata-only"],
    ['POST /collections/plain/points/query {"query": [0.1, 0.2, 0.3, 0.4], "with_payload": true}', "metadata-only"],
    ['POST /collections/plain/points/query {"query": {"text": "stored text", "model": "m"}}', "inference"],
    [
      'POST /collections/plain/points/query {"query": {"image": "http://example.invalid/x.png", "model": "m"}}',
      "inference",
    ],
    ['POST /collections/plain/points/query {"query": {"object": {"a": 1}, "model": "m"}}', "inference"],
    ['POST /collections/plain/points/query/batch {"searches": [{"query": [0.1, 0.2, 0.3, 0.4]}]}', "metadata-only"],
    [
      'POST /collections/plain/points/query/groups {"query": [0.1, 0.2, 0.3, 0.4], "group_by": "city"}',
      "metadata-only",
    ],
    ["GET /collections/plain/optimizations", "metadata-only"],
    ["GET /collections/plain/snapshots", "metadata-only"],
    ['POST /collections/plain/points/count {"filter": {"must": [{"key": "city", "match": {"value": "x"}}]}}', "count"],
    ["PUT /collections/plain/points", "grammar"],
    ["POST /collections/plain/snapshots", "grammar"],
    ['PATCH /collections/plain {"optimizers_config": {"indexing_threshold": 100}}', "grammar"],
    ["POST /collections/plain/cluster", "grammar"],
    ["POST /collections/aliases", "grammar"],
    ["DELETE /collections/plain", "grammar"],
    ["GET /cluster", "grammar"],
    ["GET /telemetry", "grammar"],
    ["GET /metrics", "grammar"],
  ];
  for (const [text, why] of refused) {
    test(`${text.split(" {")[0]} (${why}) is refused before the proof or anything else is sent`, async () => {
      const { provider, wire } = await connected();
      const error = await rejection(provider.queryReadOnly(text, BUDGET));
      expect(error).toBeInstanceOf(RefusedBeforeSendError);
      expect((error as Error).message).not.toMatch(STORED);
      expect(wire.calls).toEqual([]);
    });
  }

  test("a point read is refused by its route template, in the agent's own sentence", async () => {
    const { provider } = await connected();
    expect(
      ((await rejection(provider.queryReadOnly("GET /collections/plain/points/1", BUDGET))) as Error).message,
    ).toBe(QDRANT_AGENT_SENTENCES.metadataOnly("GET /collections/{collection_name}/points/{id}"));
  });

  test("a collection-scoped JWT reading another collection: the server's refusal, worded without its words", async () => {
    const { provider } = await connected(agentServer("jwt-collection-read"));
    const error = await rejection(provider.queryReadOnly("GET /collections/other", BUDGET));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(
      "Qdrant answered HTTP 403 (forbidden). The server's own words are not passed on to agent mode, whose answers carry metadata only.",
    );
  });

  test("a stored value where a name stands withholds the whole answer", async () => {
    const smuggled: QdrantAnswer = {
      status: 200,
      contentType: "application/json",
      retryAfter: null,
      text: JSON.stringify({
        result: { aliases: [{ alias_name: { value: "stored-secret" }, collection_name: "plain" }] },
      }),
    };
    const { provider } = await connected(readOnly({ "GET /aliases": smuggled }));
    const error = await rejection(provider.queryReadOnly("GET /aliases", BUDGET));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).not.toContain("stored-secret");
  });

  test("a transport failure of the request is worded by the provider's table", async () => {
    const { provider } = await connected((request, line) => {
      if (line === "GET /aliases") throw new Error("socket closed");
      return readOnly()(request, line);
    });
    expect(((await rejection(provider.queryReadOnly("GET /aliases", BUDGET))) as Error).message).toBe(
      "The request to Qdrant failed in a way Studio does not recognise.",
    );
  });

  test("the proof and the request share one deadline: past it, the time budget's refusal", async () => {
    // A deadline of one whole second, the least a read has: the request's own timer of it ends the slow line.
    for (const slow of ["POST /collections/aliases", "GET /aliases"]) {
      let opened = false;
      // oxlint-disable-next-line no-await-in-loop -- each slow line on a provider of its own, one after another.
      const { provider } = await connected((request, line) => {
        if (!opened || line !== slow || request.signal === undefined) return readOnly()(request, line);
        const signal = request.signal;
        return new Promise<NodeResponse>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      });
      opened = true;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const error = await rejection(provider.queryReadOnly("GET /aliases", { ...BUDGET, statementTimeoutMs: 1_000 }));
      expect({ slow, message: (error as Error).message }).toEqual({
        slow,
        message: "Read-only execution exceeded the time budget: no answer within 1000ms",
      });
      expect(errorKind(error)).toBe("time-budget-refusal");
    }
  });

  test("an estimating plan is refused before anything is sent", async () => {
    // A budget that is no budget is refused by Studio's host before the record is called, so it is not asked here.
    const { provider, wire } = await connected();
    const error = await rejection(provider.queryReadOnly("GET /", BUDGET, "estimate-plan"));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect((error as Error).message).toBe("Qdrant composes no estimating plan for the agent");
    expect(wire.calls).toEqual([]);
  });

  test("rows past the row budget are refused, never cut", async () => {
    const { provider } = await connected();
    const refused = await provider
      .queryReadOnly("GET /collections", { ...BUDGET, maxResultRows: 2 })
      .catch((caught: unknown) => caught);
    expect((refused as Error).message).toBe("Read-only execution exceeded the row budget: 3 rows > 2 allowed");
    expect(errorKind(refused)).toBe("row-budget-refusal");
  });
});

describe("the read's time and stop words", () => {
  /** One agent session on the served record, its read-only executes sent with the context a test writes. */
  async function agentSession(answer: RecordedAnswer) {
    const wire = recordingQdrantTransport(answer);
    const { record } = servedProvider({ connection: { password: KEY }, policy: AGENT }, wire.factory);
    const opened = await record.open(openContext({ connection: { password: KEY }, policy: AGENT }));
    wire.calls.length = 0;
    const read = (statement: string, context: ReturnType<typeof callContext>) =>
      record.console.execute(
        opened.handle,
        {
          statement,
          page: { unlimited: true },
          readOnly: { budget: { maxRows: BUDGET.maxResultRows, maxBytes: BUDGET.maxResultBytes } },
        },
        context,
      );
    return { wire, read };
  }

  test("the read's time budget is the call's deadline in whole seconds", async () => {
    const { wire, read } = await agentSession(readOnly());
    // 5.9 s left: the read has 5 s, so the count's server timeout is a second short of it.
    await read("POST /collections/plain/points/count", callContext(5_900));
    expect(lines(wire).at(-1)).toBe("POST /collections/plain/points/count?timeout=4");
    // Under a second left: refused before anything is sent, in its own words, since no request ran out of time.
    wire.calls.length = 0;
    expect(refusalOf(await rejection(read("GET /", callContext(900))))).toEqual({
      kind: "refused-before-send",
      message:
        "The read was not sent: Qdrant takes a request's deadline in whole seconds, and the call had less than a second left. Allow it more time.",
      outcome: "not-sent",
    });
    expect(wire.calls).toEqual([]);
  });

  test("a caller's stop of the agent read is a cancel, not the time budget", async () => {
    let arrive: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const { read } = await agentSession((request, line) => {
      if (line !== "GET /aliases" || request.signal === undefined) return readOnly()(request, line);
      const signal = request.signal;
      arrive();
      return new Promise<NodeResponse>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const caller = new AbortController();
    const running = read("GET /aliases", { ...callContext(), signal: caller.signal });
    await reached;
    caller.abort(new Error("the caller went"));
    const error = await rejection(running);
    expect(refusalOf(error)).toEqual({ kind: "cancelled", message: "The request to Qdrant was cancelled." });
  });
});

describe("grounding and catalog reads on the operations profile", () => {
  test("list, describe and count read collection definitions only, never a point, and carry no stored value", async () => {
    const { provider, wire } = agentProvider(
      readOnly({
        "GET /collections/docs": agentAnswer("collection-docs-read-only"),
        "GET /collections/other": agentAnswer("collection-read-only"),
      }),
      OPERATIONS,
    );
    await provider.connect();
    const outputs = [
      await provider.listObjects([], "collection"),
      await provider.describeObjects([], "collection"),
      await provider.countObjects([]),
    ];
    expect(JSON.stringify(outputs)).not.toMatch(STORED);
    expect(lines(wire).some((line) => /\/points|\/facet/.test(line))).toBe(false);
  });
});

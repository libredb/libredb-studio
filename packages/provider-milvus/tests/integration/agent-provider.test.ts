/**
 * The Milvus record under the agent read-only profile, served as Studio's host reaches it, through the real gRPC
 * adapter over a recorded wire, so every RPC, request and metadata entry is the one Studio would send, answered from
 * what 3.0.2 answered the same call (the package's tests/fixtures/milvus/3.0.2/agent-boundary/): a connection that
 * names no user refused before any client is built, the read-only proof at the open and again before every request,
 * the metadata-only answer, every entity route and every other database refused before the network, a server refusal
 * worded without the server's words, the budgets, and the read's time and stop words. The operations profile and an
 * editor session open as before, and Studio's host refuses them a read-only execute.
 *
 * Every context is written on the served helper's test clock, so the time budget a sentence names is the whole seconds
 * set here; a request that waits settles when its own signal aborts or the test's fixture says it arrived.
 */
import { describe, expect, test } from "bun:test";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  ExecutionProfileError,
  MilvusFailure,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
} from "../../src/errors";
import type { MilvusRpc } from "../../src/grpc-client";
import { MILVUS_METADATA_ONLY } from "../../src/metadata-read";
import { MILVUS_AGENT_SENTENCES } from "../../src/metadata-request";
import type { MilvusAgentBudget } from "../../src/read-only-budget";
import { MILVUS_PROOF_SENTENCES } from "../../src/read-only-proof";
import {
  agentMilvusWire,
  MILVUS_AGENT_USERS,
  MILVUS_SCOPE_PRINCIPALS,
  type MilvusScopePrincipal,
  scopeMilvusWire,
} from "../helpers/agent";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  type Opening,
  openContext,
  refusalOf,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";
import { okStatus, type RecordedMilvusAnswer, type RecordedMilvusWire } from "../helpers/wire";

/** A password made at run time: no value is compared but the one this run sent. */
const PASSWORD = crypto.randomUUID();
const AGENT = AGENT_STATEMENTS;
const OPERATIONS = AGENT_METADATA;
const BUDGET: MilvusAgentBudget = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 65_536 };
const STORED = new RegExp(`stored-|${PASSWORD}`);

const authorization = (user: string) => ({
  authorization: Buffer.from(`${user}:${PASSWORD}`, "utf8").toString("base64"),
});

/** The contract kind a failure carries, as Studio reads it at the record's edge. */
function errorKind(error: unknown): string {
  if (!(error instanceof MilvusFailure)) throw new Error(`expected a failure of the package, got ${String(error)}`);
  return error.kind;
}

function agentProvider(
  principal: string,
  policy: NonNullable<Opening["policy"]> = AGENT,
  options: Parameters<typeof agentMilvusWire>[1] = {},
  connection: NonNullable<Opening["connection"]> = {
    user: MILVUS_AGENT_USERS[principal] as string,
    password: PASSWORD,
  },
) {
  const wire = agentMilvusWire(principal, options);
  const provider = servedProvider({ connection, policy }, served({ transport: wire.transport }));
  return { provider, wire };
}

const rpcs = (wire: RecordedMilvusWire) => wire.calls.map((logged) => logged.method);

async function connected(principal = "reader", options: Parameters<typeof agentMilvusWire>[1] = {}) {
  const made = agentProvider(principal, AGENT, options);
  await made.provider.connect();
  made.wire.calls.length = 0;
  return made;
}

const request = (route: string, body?: unknown) =>
  body === undefined ? `POST /v2/vectordb/${route}` : `POST /v2/vectordb/${route}\n${JSON.stringify(body)}`;

const PROOF: MilvusRpc[] = ["ListCredUsers", "SelectUser", "SelectGrant", "SelectGrant"];

/** An answer that never comes: the call settles only when its signal aborts. `reached` resolves when it arrives. */
function unanswered() {
  let arrive: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const answer: RecordedMilvusAnswer = () => {
    arrive();
    return new Promise<object>(() => {});
  };
  return { reached, answer };
}

describe("the open under the agent read-only profile", () => {
  test("proves the reader after GetVersion, every call carrying its authorization and nothing else", async () => {
    const { provider, wire } = agentProvider("reader");
    await provider.connect();
    const metadata = authorization("agent_reader");
    expect(wire.calls).toEqual([
      { method: "GetVersion", args: [{}, metadata] },
      { method: "ListCredUsers", args: [{}, metadata] },
      { method: "SelectUser", args: [{ user: { name: "agent_reader" }, include_role_info: true }, metadata] },
      { method: "SelectGrant", args: [{ entity: { role: { name: "agent_reader_role" }, db_name: "*" } }, metadata] },
      { method: "SelectGrant", args: [{ entity: { role: { name: "public" }, db_name: "*" } }, metadata] },
    ]);
    expect(provider.isConnected()).toBe(true);
  });

  test("a connection that names no user is refused before any client is built", async () => {
    const { provider, wire } = agentProvider("reader", AGENT, {}, { user: "", password: "" });
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as Error).message).toBe(MILVUS_PROOF_SENTENCES.noUser);
    expect(wire.opened).toEqual([]);
  });

  test.each([
    ["root", MILVUS_PROOF_SENTENCES.root, ["GetVersion"]],
    ["admin", MILVUS_PROOF_SENTENCES.admin, ["GetVersion", "ListCredUsers", "SelectUser"]],
    ["rw", MILVUS_PROOF_SENTENCES.grant("CollectionReadWrite"), ["GetVersion", ...PROOF.slice(0, 3)]],
    ["open-reader", MILVUS_PROOF_SENTENCES.unenforced, ["GetVersion", ...PROOF]],
  ])("%s is refused at the open, and its channel closed", async (principal, sentence, sent) => {
    const { provider, wire } = agentProvider(principal);
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as Error).message).toBe(sentence);
    expect(rpcs(wire)).toEqual(sent);
    expect(wire.closes()).toBe(1);
    expect(provider.isConnected()).toBe(false);
  });

  test.each([
    ["the operations profile", OPERATIONS],
    ["an editor", EDITOR],
  ])("%s opens root with no proof, as before", async (_name, policy) => {
    const { provider, wire } = agentProvider("root", policy);
    await provider.connect();
    expect(rpcs(wire)).toEqual(["GetVersion"]);
  });

  test("the manifest states the metadata-only projections the reads project by", () => {
    const stated = manifest.engines[0]?.safeguards.metadataOnly as ReadonlyArray<{
      readonly operation: string;
      readonly columns: readonly unknown[];
    }>;
    expect(Object.fromEntries(stated.map((entry) => [entry.operation, entry.columns]))).toEqual(
      JSON.parse(JSON.stringify(MILVUS_METADATA_ONLY)),
    );
  });
});

describe("an agent request", () => {
  test("is proved again, then read, and answered as names, counts and flags", async () => {
    const { provider, wire } = await connected();
    const result = await provider.queryReadOnly(request("collections/list"), BUDGET);
    expect(rpcs(wire)).toEqual([...PROOF, "ShowCollections"]);
    expect(wire.calls.at(-1)).toEqual({
      method: "ShowCollections",
      args: [{ db_name: "default" }, authorization("agent_reader")],
    });
    expect(result).toMatchObject({
      fields: ["collection"],
      rows: [{ collection: "agent_docs" }, { collection: "agent_scratch" }],
      rowCount: 2,
    });
  });

  test("collections/describe answers the schema without a default value, a description or a parameter", async () => {
    const { provider } = await connected();
    const result = await provider.queryReadOnly(
      request("collections/describe", { collectionName: "agent_docs" }),
      BUDGET,
    );
    expect(result.rowCount).toBe(8);
    expect(JSON.stringify(result)).not.toMatch(STORED);
  });

  test.each([
    request("entities/query", { collectionName: "agent_docs", filter: "id > 0", outputFields: ["title", "note"] }),
    request("entities/get", { collectionName: "agent_docs", id: 1 }),
    request("entities/search", { collectionName: "agent_docs", annsField: "sparse", data: ["vectors"] }),
  ])("%s is refused before anything is sent: it answers stored values", async (text) => {
    const { provider, wire } = await connected();
    const error = await rejection(provider.queryReadOnly(text, BUDGET));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect((error as Error).message).toContain("is not one of agent mode's reads");
    expect(wire.calls).toEqual([]);
  });

  test.each([
    request("collections/load", { collectionName: "agent_docs" }),
    request("collections/release", { collectionName: "agent_docs" }),
    request("entities/insert", { collectionName: "agent_docs", data: [] }),
    request("collections/create", { collectionName: "x" }),
  ])("%s is no route of the closed table and is refused before anything is sent", async (text) => {
    const { provider, wire } = await connected();
    expect(await rejection(provider.queryReadOnly(text, BUDGET))).toBeInstanceOf(RefusedBeforeSendError);
    expect(wire.calls).toEqual([]);
  });

  test("a request naming another database is refused before anything is sent", async () => {
    const { provider, wire } = await connected();
    const error = await rejection(provider.queryReadOnly(request("collections/list", { dbName: "probe_db" }), BUDGET));
    expect((error as Error).message).toBe(MILVUS_AGENT_SENTENCES.database);
    expect(wire.calls).toEqual([]);
  });

  test("a grant made since the open is caught at the next request, and nothing of it is read", async () => {
    let grants = "select-grant-own-role";
    const { provider, wire } = await connected("midrun", { ownGrants: () => grants });
    await provider.queryReadOnly(request("collections/list"), BUDGET);
    grants = "select-grant-own-role-after-grant";
    wire.calls.length = 0;
    const error = await rejection(provider.queryReadOnly(request("collections/list"), BUDGET));
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as Error).message).toBe(MILVUS_PROOF_SENTENCES.grant("Insert"));
    expect(rpcs(wire)).toEqual(PROOF.slice(0, 3));
  });

  test("a server refusal is worded by its category, never the server's words", async () => {
    const { provider } = await connected("reader", {
      overrides: {
        ShowPartitions: (() =>
          Promise.reject(
            Object.assign(new Error("7 PERMISSION_DENIED: stored-title-value"), {
              code: 7,
              details: "stored-title-value",
              metadata: {},
            }),
          )) satisfies RecordedMilvusAnswer,
      },
    });
    const error = await rejection(
      provider.queryReadOnly(request("partitions/list", { collectionName: "agent_docs" }), BUDGET),
    );
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("permission-denied");
    expect((error as Error).message).not.toMatch(STORED);
  });

  test("an answer past the row budget is refused, never cut", async () => {
    const { provider } = await connected();
    const error = await rejection(provider.queryReadOnly(request("collections/list"), { ...BUDGET, maxResultRows: 1 }));
    expect(error).toBeInstanceOf(QueryError);
    expect(errorKind(error)).toBe("row-budget-refusal");
  });

  test("a request still unanswered at its deadline is the time budget's refusal", async () => {
    const { provider } = await connected("reader", { overrides: { ShowCollections: unanswered().answer } });
    // 1.5 seconds left: the read's time budget is 1 s, after which its own timer ends the call.
    const error = await rejection(
      provider.queryReadOnly(request("collections/list"), { ...BUDGET, statementTimeoutMs: 1_500 }),
    );
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("1000ms");
    expect(errorKind(error)).toBe("time-budget-refusal");
  });

  test("a close while the request waits ends it, worded as a cancel", async () => {
    const waiting = unanswered();
    const { provider } = await connected("reader", { overrides: { ShowCollections: waiting.answer } });
    const pending = rejection(provider.queryReadOnly(request("collections/list"), BUDGET));
    await waiting.reached;
    await provider.disconnect();
    const error = await pending;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect((error as Error).message).toContain("cancelled");
  });

  test("an answer the reads cannot walk is passed on as the defect it is, never worded as the server's", async () => {
    const { provider } = await connected("reader", { overrides: { ListDatabases: () => ({ status: okStatus }) } });
    const error = await rejection(provider.queryReadOnly(request("databases/list"), BUDGET));
    expect(error).toBeInstanceOf(TypeError);
  });

  test("a request still waiting for a permit at its deadline sends nothing and is the time budget's refusal", async () => {
    let arrived = 0;
    let fourth: () => void = () => {};
    const four = new Promise<void>((resolve) => {
      fourth = resolve;
    });
    const { provider, wire } = await connected("reader", {
      overrides: {
        ShowCollections: () => {
          arrived += 1;
          if (arrived === 4) fourth();
          return new Promise<object>(() => {});
        },
      },
    });
    // Four in flight hold every permit of the session, so a fifth waits.
    const holding = Array.from({ length: 4 }, () =>
      rejection(provider.queryReadOnly(request("collections/list"), BUDGET)),
    );
    await four;
    const sent = wire.calls.length;
    const error = await rejection(
      provider.queryReadOnly(request("collections/list"), { ...BUDGET, statementTimeoutMs: 1_500 }),
    );
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("1000ms");
    expect(wire.calls.length).toBe(sent);
    await provider.disconnect();
    // The close ends the four held requests too, each worded as a cancel.
    for (const held of await Promise.all(holding)) expect((held as Error).message).toContain("cancelled");
  });

  test("a failure outside the client's is passed on as it is", async () => {
    const { provider } = await connected("reader", {
      overrides: { ShowCollections: () => ({ status: null, collection_names: [] }) },
    });
    const error = await rejection(provider.queryReadOnly(request("collections/list"), BUDGET));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("malformed");
  });
});

describe("queryReadOnly off the agent profile", () => {
  test.each([
    ["an editor handle", EDITOR],
    ["the operations profile", OPERATIONS],
  ])("on %s is refused before anything is sent", async (_name, policy) => {
    const { provider, wire } = agentProvider("reader", policy);
    await provider.connect();
    wire.calls.length = 0;
    // Studio's host refuses a read-only execute to a session not opened to be sent statements under a read-only policy
    // before the record is called (the SDK's checkReadOnlyRequest).
    const error = await rejection(provider.queryReadOnly(request("collections/list"), BUDGET));
    expect((error as Error).message).toContain('"/readOnly"');
    expect(wire.calls).toEqual([]);
  });

  test("an estimate is refused: Milvus composes no plan for the agent", async () => {
    const { provider, wire } = await connected();
    const error = await rejection(provider.queryReadOnly(request("collections/list"), BUDGET, "estimate-plan"));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(wire.calls).toEqual([]);
  });
});

describe("the read's time and stop words", () => {
  /** One agent session on the served record, its read-only executes sent with the context a test writes. */
  async function agentSession(options: Parameters<typeof agentMilvusWire>[1] = {}) {
    const wire = agentMilvusWire("reader", options);
    const record = served({ transport: wire.transport });
    const connection = { user: MILVUS_AGENT_USERS.reader as string, password: PASSWORD };
    const opened = await record.open(openContext({ connection, policy: AGENT }));
    wire.calls.length = 0;
    wire.deadlines.length = 0;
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
    const { wire, read } = await agentSession();
    // 5.9 s left: every RPC of the read takes at most the 5 s the read holds, never 6.
    await read(request("collections/list"), callContext(5_900));
    for (const left of wire.deadlines) expect(left).toBeLessThanOrEqual(5_000);
    expect(Math.max(...wire.deadlines)).toBeGreaterThan(4_000);
    // Under a second left floors to none: refused before anything is sent, in its own words, since no request ran out
    // of time (a request still unanswered at its deadline keeps the time budget's refusal).
    wire.calls.length = 0;
    expect(refusalOf(await rejection(read(request("collections/list"), callContext(900))))).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message:
        "The read was not sent: Studio gives a Milvus request a deadline in whole seconds, and the call had less than a second left. Allow it more time.",
    });
    expect(wire.calls).toEqual([]);
  });

  test("a caller's stop of the agent read is a cancel, not the time budget", async () => {
    const waiting = unanswered();
    const { read } = await agentSession({ overrides: { ShowCollections: waiting.answer } });
    const caller = new AbortController();
    const running = read(request("collections/list"), { ...callContext(), signal: caller.signal });
    await waiting.reached;
    caller.abort(new Error("the caller went"));
    expect(refusalOf(await rejection(running))).toEqual({
      kind: "cancelled",
      message: "The collections/list request was cancelled.",
    });
  });
});

describe("a narrow read-only user, as 3.0.2 answered it (tests/fixtures/milvus/3.0.2/mcp-scope/)", () => {
  async function scoped(principal: MilvusScopePrincipal) {
    const wire = scopeMilvusWire(principal);
    const { user, database } = MILVUS_SCOPE_PRINCIPALS[principal];
    const provider = servedProvider(
      { connection: { user, password: PASSWORD, database }, policy: AGENT },
      served({ transport: wire.transport }),
    );
    await provider.connect();
    wire.calls.length = 0;
    return { provider, wire };
  }

  test.each(["dbro", "few", "onedb"] as const)("%s passes the read-only proof at the open", async (principal) => {
    const { provider } = await scoped(principal);
    expect(provider.isConnected()).toBe(true);
  });

  test("a user granted two collections reads them, and a third collection, an alias or a missing name is refused alike after the proof", async () => {
    const { provider, wire } = await scoped("few");
    const listed = await provider.queryReadOnly(request("collections/list"), BUDGET);
    expect(listed.rows).toEqual([{ collection: "scope_c1" }, { collection: "scope_c2" }]);
    const sentences: string[] = [];
    for (const name of ["scope_c3", "scope_alias_c3", "scope_missing"]) {
      wire.calls.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- one handle, read one request at a time, so each call list is its own.
      const error = await rejection(
        provider.queryReadOnly(request("collections/describe", { collectionName: name }), BUDGET),
      );
      expect(error).toBeInstanceOf(QueryError);
      expect(rpcs(wire)).toEqual([...PROOF, "ShowCollections"]);
      sentences.push((error as Error).message.replaceAll(name, "<name>"));
    }
    expect(new Set(sentences).size).toBe(1);
    expect(sentences[0]).not.toContain("scope_few");
  });

  test("a user granted one database lists only it, and every call names it", async () => {
    const { provider, wire } = await scoped("onedb");
    const databases = await provider.queryReadOnly(request("databases/list"), BUDGET);
    expect(databases.rows).toEqual([{ database: "scope_db_a" }]);
    await provider.queryReadOnly(request("collections/describe", { collectionName: "scope_a1" }), BUDGET);
    for (const logged of wire.calls.filter((call) => !["ListDatabases", ...PROOF].includes(call.method))) {
      expect((logged.args?.[0] as { db_name?: string } | undefined)?.db_name).toBe("scope_db_a");
    }
  });
});

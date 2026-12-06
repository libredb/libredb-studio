/**
 * The Firestore record's agent paths, over the real transport and the fake seams: the read-only execute only on a
 * session opened to be sent statements under a read-only policy and only with the call's read allowance, the closed
 * table refused before anything is sent, every request charged before it is sent, answers projected to metadata,
 * failures worded by category, and every other surface of an agent-mode session reading metadata only or answering its
 * reason. The editor's sessions keep every surface. Ported from Studio's tests/unit/db/firestore/agent-provider.test.ts
 * over the served record (tests/helpers/served.ts).
 *
 * The allowance is the call's (`ctx.readAllowance`), a stand-in of Studio's ledger (tests/helpers/read-allowance.ts),
 * whose refusal the package passes on as the very object. Studio's host hands it on a read-only execute and on each tree
 * call of an agent run's grounding walk (`TreeTarget.readAllowance` in Studio's src/lib/api/session-target.ts), so the
 * grounding lists the collection ids within the run's allowance; a tree call that carries none, an editor's, answers
 * the reason below and sends nothing.
 *
 * What left with the move: the Operate panels the manifest
 * does not offer (performance, slow queries, sessions, tables, indexes, storage) are answered by the host, so only the
 * overview's and health's reasons are the record's.
 */
// oxlint-disable no-await-in-loop -- each surface runs after the one before, so each request is one surface's.
import { describe, expect, test } from "bun:test";
import { CallRefusalError, type OpenPolicy } from "@libredb/provider-sdk/calls";
import { FIRESTORE_AGENT_FAILURE_SENTENCES as F } from "../../src/agent-metadata-read";
import { FIRESTORE_AGENT_SENTENCES } from "../../src/agent-statement";
import { FIRESTORE_AGENT_WITHHELD as W } from "../../src/agent-surface";
import { QueryError, RefusedBeforeSendError, TimeBudgetRefusal } from "../../src/kinds";
import { FIRESTORE_PROVIDER_SENTENCES as S, firestoreProviderImpl } from "../../src/provider";
import { type FirestoreAgentBudget, TIME_BUDGET_PREFIX } from "../../src/read-only-budget";
import { type FakeFirestoreSeams, fakeSeams, jsonAnswer } from "../helpers/firestore-seams";
import {
  firestoreConnection,
  googleServer,
  HANG,
  isProbe,
  PROVIDER_DOCS,
  requestsOf,
  type WireHandler,
  wire,
} from "../helpers/firestore-provider";
import { AllowanceRefusal, TestReadAllowance } from "../helpers/read-allowance";
import {
  AGENT_OPERATIONS,
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  openContext,
  refusalOf,
  type ServedProvider,
  servedProvider,
} from "../helpers/served";

const READ_ONLY = AGENT_STATEMENTS;
const OPERATIONS = AGENT_OPERATIONS;
const EMULATOR = { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" };
const BASE = "/v1/projects/demo-studio/databases/%28default%29/documents";

const BUDGET: FirestoreAgentBudget = { statementTimeoutMs: 4_000, maxResultRows: 3, maxResultBytes: 10_000 };

const counted = (n: string) => jsonAnswer([{ result: { aggregateFields: { count: { integerValue: n } } } }]);

/** A Google server with users, orders and a document users/alice that holds fields the agent never reads. */
const SERVER: WireHandler = googleServer(undefined, (request) => {
  if (request.path.endsWith(":listCollectionIds"))
    return jsonAnswer({
      collectionIds: request.path === `${BASE}:listCollectionIds` ? ["users", "orders"] : ["orders"],
    });
  if (request.path.endsWith(":runAggregationQuery")) return counted("2");
  if (request.path.endsWith(":batchGet"))
    return jsonAnswer([
      {
        found: {
          name: `${PROVIDER_DOCS}/users/alice`,
          createTime: "2026-10-31T04:59:47.809191Z",
          updateTime: "2026-10-31T05:00:00Z",
          fields: { ssn: { stringValue: "marker-value-ssn" } },
        },
      },
    ]);
  return jsonAnswer({ name: `${PROVIDER_DOCS}/users/alice`, fields: { ssn: { stringValue: "marker-value-ssn" } } });
});

function servedOver(policy: OpenPolicy, seams: FakeFirestoreSeams, emulator: boolean): ServedProvider {
  const connection = emulator ? { database: "demo-studio" } : firestoreConnection();
  return servedProvider({ connection, policy, queryTimeout: 30_000 }, seams);
}

async function open(
  policy: OpenPolicy,
  handler: WireHandler = SERVER,
  env: Record<string, string> = {},
): Promise<{
  provider: ServedProvider;
  seams: FakeFirestoreSeams;
  afterProbe: () => ReturnType<typeof requestsOf>;
}> {
  const seams = fakeSeams({ env, answer: wire(handler) });
  const provider = servedOver(policy, seams, env.FIRESTORE_EMULATOR_HOST !== undefined);
  await provider.connect();
  const probes = requestsOf(seams).length;
  return { provider, seams, afterProbe: () => requestsOf(seams).slice(probes) };
}

async function rejected(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal");
}

describe("the read-only execute's preconditions", () => {
  test.each([
    ["an editor session", EDITOR],
    ["an operations session, which is sent no statement", OPERATIONS],
  ])("refused on %s by the host, and by the record itself, before anything is sent", async (_name, policy) => {
    const { provider, afterProbe } = await open(policy);
    const error = await rejected(provider.queryReadOnly("db.listCollections()", BUDGET, new TestReadAllowance(10)));
    expect(error).toBeInstanceOf(CallRefusalError);
    expect(afterProbe()).toEqual([]);
  });

  test("the record refuses a read-only execute on a session not opened for one, in its own words", async () => {
    const seams = fakeSeams({ answer: wire(SERVER) });
    const impl = firestoreProviderImpl(seams);
    const { handle } = await impl.open(
      openContext({ connection: firestoreConnection(), policy: OPERATIONS }, { env: seams.env }),
    );
    const error = await rejected(
      impl.console.execute(
        handle,
        {
          statement: "db.listCollections()",
          page: { unlimited: true },
          readOnly: { budget: { maxRows: 3, maxBytes: 10_000 } },
        },
        callContext(4_000, { env: seams.env, readAllowance: new TestReadAllowance(10) }),
      ),
    );
    expect(refusalOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent", message: S.profileRequired });
    expect(requestsOf(seams)).toHaveLength(1);
  });

  test("refused without the call's read allowance, since every read is billed", async () => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const error = await rejected(provider.queryReadOnly("db.listCollections()", BUDGET));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe(S.noAllowance);
    expect(afterProbe()).toEqual([]);
  });

  test("refused for an estimating plan, which Firestore never composes for the agent", async () => {
    const { provider } = await open(READ_ONLY);
    const error = await rejected(
      provider.queryReadOnly("db.listCollections()", BUDGET, new TestReadAllowance(10), "estimate-plan"),
    );
    expect(error.message).toBe(S.noEstimate);
  });

  test("a budget that does not read is refused before anything is sent", async () => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const allowance = new TestReadAllowance(10);
    const error = await rejected(
      provider.queryReadOnly("db.listCollections()", { ...BUDGET, maxResultRows: -1 }, allowance),
    );
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(afterProbe()).toEqual([]);
    expect(allowance.spent()).toBe(0);
  });
});

describe("the closed table, refused before anything is sent", () => {
  test.each([
    ['db.collection("users").where("ssn", "==", "x").count()', FIRESTORE_AGENT_SENTENCES.narrowed],
    ['db.collection("users").listDocuments()', FIRESTORE_AGENT_SENTENCES.documentIds],
    ['db.collection("users").get()', FIRESTORE_AGENT_SENTENCES.documents],
    ['db.collection("users").aggregate({ s: AggregateField.sum("age") })', FIRESTORE_AGENT_SENTENCES.valueOracle],
    ['db.collection("users").count().explain()', FIRESTORE_AGENT_SENTENCES.explain],
  ])("%s", async (statement, sentence) => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const allowance = new TestReadAllowance(10);
    const error = await rejected(provider.queryReadOnly(statement, BUDGET, allowance));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe(sentence);
    expect(afterProbe()).toEqual([]);
    expect(allowance.spent()).toBe(0);
  });
});

describe("the four reads", () => {
  test("the root collection ids: one listing, charged, answered by id", async () => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const allowance = new TestReadAllowance(10);
    const result = await provider.queryReadOnly("db.listCollections()", BUDGET, allowance);
    expect(result.fields).toEqual(["collection"]);
    expect(result.rows).toEqual([{ collection: "orders" }, { collection: "users" }]);
    expect(afterProbe().map(({ method, path, body }) => ({ method, path, body }))).toEqual([
      { method: "POST", path: `${BASE}:listCollectionIds`, body: { pageSize: 4 } },
    ]);
    expect(allowance.spent()).toBe(1);
  });

  test("a whole collection's count with upTo one past the budget", async () => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const result = await provider.queryReadOnly('db.collection("users").count()', BUDGET, new TestReadAllowance(10));
    expect(result.rows).toEqual([{ collection: "users", documents: 2 }]);
    expect(afterProbe().map(({ path, body }) => ({ path, body }))).toEqual([
      {
        path: `${BASE}:runAggregationQuery`,
        body: {
          structuredAggregationQuery: {
            structuredQuery: { from: [{ collectionId: "users" }] },
            aggregations: [{ alias: "count", count: { upTo: "4" } }],
          },
        },
      },
    ]);
  });

  test("a named document's existence and times, never its fields or its path", async () => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const result = await provider.queryReadOnly('db.doc("users/alice").get()', BUDGET, new TestReadAllowance(10));
    expect(result.rows).toEqual([
      { collection: "users", exists: true, created: "2026-10-31T04:59:47.809191Z", updated: "2026-10-31T05:00:00Z" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/marker-value-ssn|ssn|alice/);
    expect(afterProbe().map(({ path, body }) => ({ path, body }))).toEqual([
      { path: `${BASE}:batchGet`, body: { documents: [`${PROVIDER_DOCS}/users/alice`], mask: { fieldPaths: [] } } },
    ]);
  });

  test("no state is kept from one call for the next: a page token is never reused", async () => {
    let calls = 0;
    const { provider, afterProbe } = await open(
      READ_ONLY,
      googleServer(undefined, () => {
        calls += 1;
        return jsonAnswer(calls === 1 ? { collectionIds: ["a"], nextPageToken: "T1" } : { collectionIds: ["b"] });
      }),
    );
    await provider.queryReadOnly("db.listCollections()", BUDGET, new TestReadAllowance(10));
    await provider.queryReadOnly("db.listCollections()", BUDGET, new TestReadAllowance(10));
    expect(afterProbe().map(({ body }) => body)).toEqual([
      { pageSize: 4 },
      { pageSize: 4, pageToken: "T1" },
      { pageSize: 4 },
    ]);
  });
});

describe("the allowance", () => {
  test("a read past what is left is refused by the host's allowance, passed on as the very object, before it is sent", async () => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const allowance = new TestReadAllowance(1, { spent: 1 });
    const error = await rejected(provider.queryReadOnly("db.listCollections()", BUDGET, allowance));
    expect(error).toBeInstanceOf(AllowanceRefusal);
    expect(afterProbe()).toEqual([]);
  });

  test("the last unit is spent by the read that takes it, and the next is refused", async () => {
    const { provider, afterProbe } = await open(READ_ONLY);
    const allowance = new TestReadAllowance(1);
    await provider.queryReadOnly("db.listCollections()", BUDGET, allowance);
    expect(allowance.spent()).toBe(allowance.limit);
    await expect(provider.queryReadOnly('db.doc("users/alice").get()', BUDGET, allowance)).rejects.toBeInstanceOf(
      AllowanceRefusal,
    );
    expect(afterProbe()).toHaveLength(1);
  });
});

describe("failures", () => {
  test("Google's refusal is worded by its status, and the document path it quotes never reaches the agent", async () => {
    const { provider } = await open(
      READ_ONLY,
      googleServer(undefined, () =>
        jsonAnswer(
          {
            error: {
              code: 403,
              status: "PERMISSION_DENIED",
              message: `Missing permission on ${PROVIDER_DOCS}/users/bob`,
            },
          },
          403,
        ),
      ),
    );
    const error = await rejected(
      provider.queryReadOnly('db.doc("users/alice").get()', BUDGET, new TestReadAllowance(10)),
    );
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(F.denied);
    expect(error.message).not.toContain("bob");
  });

  test("the read's own deadline is the time budget's refusal", async () => {
    const { provider, seams } = await open(READ_ONLY, googleServer(undefined, HANG));
    const reading = provider.queryReadOnly("db.listCollections()", BUDGET, new TestReadAllowance(10));
    await Promise.resolve();
    const index = seams.deadlines.map((deadline) => deadline.ms).lastIndexOf(4_000);
    expect(index).toBeGreaterThanOrEqual(0);
    seams.fireDeadline(index);
    const error = await rejected(reading);
    expect(error.message).toBe(`${TIME_BUDGET_PREFIX}: no answer within 4000ms`);
    expect(error).toBeInstanceOf(TimeBudgetRefusal);
    expect((error as TimeBudgetRefusal).kind).toBe("time-budget-refusal");
  });

  test("a probe refused by Google on an agent-mode handle is worded by category; Studio's own probe sentences pass", async () => {
    const refusedProbe: WireHandler = (request) =>
      isProbe(request)
        ? jsonAnswer({ error: { code: 403, status: "PERMISSION_DENIED", message: "users/bob is mentioned" } }, 403)
        : jsonAnswer({});
    for (const policy of [READ_ONLY, OPERATIONS]) {
      const seams = fakeSeams({ answer: wire(refusedProbe) });
      const error = await rejected(servedOver(policy, seams, false).connect());
      expect(error.message).toBe(F.denied);
    }
    const datastore: WireHandler = googleServer({ type: "DATASTORE_MODE" });
    const provider = servedOver(READ_ONLY, fakeSeams({ answer: wire(datastore) }), false);
    expect((await rejected(provider.connect())).message).toContain("Datastore mode");
  });
});

describe("every other surface of an agent-mode handle", () => {
  test.each([
    ["the agent read-only profile", READ_ONLY],
    ["the operations profile", OPERATIONS],
  ])(
    "on %s: the grounding reads collection ids within a call's allowance, and nothing without one",
    async (_name, policy) => {
      const { provider, afterProbe } = await open(policy);
      // No allowance: the count is its reason, and nothing is sent.
      expect(await provider.countObjects([])).toEqual({ collection: { unavailable: W.noAllowance } });
      expect((await rejected(provider.listObjects([], "collection"))).message).toBe(W.noAllowance);
      expect((await rejected(provider.describeObjects([], "collection", 10))).message).toBe(W.noAllowance);
      expect(afterProbe()).toEqual([]);

      const allowance = new TestReadAllowance(10);
      expect(await provider.countObjects([], allowance)).toEqual({ collection: { count: 2 } });
      expect(await provider.listObjects([], "collection", allowance)).toEqual([
        { path: ["orders"], name: "orders", kind: "collection" },
        { path: ["users"], name: "users", kind: "collection" },
      ]);
      const described = await provider.describeObjects([], "collection", 10, allowance);
      expect(described.details.map((detail) => detail.columns.map((column) => column.name))).toEqual([
        ["__name__"],
        ["__name__"],
      ]);
      expect(allowance.spent()).toBe(3);
      expect(afterProbe().every((request) => request.path === `${BASE}:listCollectionIds`)).toBe(true);
    },
  );

  test("the grounding lists the collection ids within the run's read allowance, each listing charged before it is sent", async () => {
    // Two pages of collection ids, as the grounding walk's tree calls read them with the run's allowance.
    let pages = 0;
    const paged = googleServer(undefined, (request) => {
      if (!request.path.endsWith(":listCollectionIds")) return jsonAnswer({});
      pages += 1;
      return jsonAnswer(
        pages % 2 === 1 ? { collectionIds: ["users"], nextPageToken: "T1" } : { collectionIds: ["orders"] },
      );
    });
    const { provider, afterProbe } = await open(READ_ONLY, paged);
    const allowance = new TestReadAllowance(10);
    expect(await provider.listObjects([], "collection", allowance)).toEqual([
      { path: ["orders"], name: "orders", kind: "collection" },
      { path: ["users"], name: "users", kind: "collection" },
    ]);
    // One unit charged for each page, each before its request was sent.
    expect(allowance.charges).toEqual([1, 1]);
    expect(afterProbe()).toHaveLength(2);

    // With one unit left, the first page is charged and sent, and the second is refused by the host's allowance as the
    // very object before it is sent.
    const short = await open(READ_ONLY, paged);
    const last = new TestReadAllowance(1);
    expect(await rejected(short.provider.listObjects([], "collection", last))).toBeInstanceOf(AllowanceRefusal);
    expect(last.charges).toEqual([1]);
    expect(short.afterProbe()).toHaveLength(1);
  });

  test("documents, fields, the Keys panel, the Source tab and the console are refused with their reasons", async () => {
    const { provider, afterProbe } = await open(OPERATIONS);
    const allowance = new TestReadAllowance(10);
    expect((await rejected(provider.listObjects([], "document", allowance))).message).toBe(W.documents);
    expect(await provider.describeObjects([], "document", 10, allowance)).toEqual({ details: [] });
    expect((await rejected(provider.describeObject(["users"], "collection"))).message).toBe(W.fields);
    expect((await rejected(provider.readObjectSource(["users/alice"], "document"))).message).toBe(W.source);
    expect((await rejected(provider.scanKeysPage({ cursor: "0", count: 10 }))).message).toBe(W.keys);
    const consoleError = await rejected(provider.query('db.doc("users/alice").get()'));
    expect(consoleError).toBeInstanceOf(RefusedBeforeSendError);
    expect(consoleError.message).toBe(W.query);
    expect(afterProbe()).toEqual([]);
    expect(allowance.spent()).toBe(0);
  });

  test("a container or an unknown kind is refused before anything is sent, by the host and by the record itself", async () => {
    const { provider, afterProbe } = await open(OPERATIONS);
    const allowance = new TestReadAllowance(10);
    // The manifest's object model states no container level and two kinds, so the host refuses either first.
    await expect(provider.countObjects(["x"], allowance)).rejects.toBeInstanceOf(CallRefusalError);
    await expect(provider.listObjects([], "index", allowance)).rejects.toBeInstanceOf(CallRefusalError);
    await expect(provider.describeObjects([], "index", 1, allowance)).rejects.toBeInstanceOf(CallRefusalError);
    expect(afterProbe()).toEqual([]);

    const seams = fakeSeams({ answer: wire(SERVER) });
    const impl = firestoreProviderImpl(seams);
    const { handle } = await impl.open(
      openContext({ connection: firestoreConnection(), policy: OPERATIONS }, { env: seams.env }),
    );
    const ctx = () => callContext(4_000, { env: seams.env, readAllowance: allowance });
    const tree = impl.objects?.tree;
    if (tree === undefined) throw new Error("the record offers objects.tree");
    expect(refusalOf(await rejected(tree(handle, { action: "count", container: ["x"] }, ctx()))).message).toContain(
      "no container level",
    );
    for (const request of [
      { action: "list", container: [], kind: "index" },
      { action: "describeMany", container: [], kind: "index", limit: 1 },
    ] as const) {
      expect(refusalOf(await rejected(tree(handle, request, ctx()))).message).toContain('no object kind "index"');
    }
    expect(requestsOf(seams)).toHaveLength(1);
    expect(allowance.spent()).toBe(0);
  });

  test("the overview and the health size, which Firestore does not report, answer their reason, never an empty reading", async () => {
    const { provider, afterProbe } = await open(OPERATIONS);
    expect((await rejected(provider.getOverview())).message).toBe(W.overview);
    expect((await provider.getHealth()).databaseSize).toBe(W.databaseSize);
    expect(afterProbe()).toEqual([]);
  });

  test("a failure of a grounding listing is worded by category", async () => {
    const { provider } = await open(
      OPERATIONS,
      googleServer(undefined, () =>
        jsonAnswer({ error: { code: 404, status: "NOT_FOUND", message: "users/bob is gone" } }, 404),
      ),
    );
    const error = await rejected(provider.listObjects([], "collection", new TestReadAllowance(5)));
    expect(error.message).toBe(F.notFound);
  });

  test("on the emulator the agent reads go to the emulator lane and are charged the same", async () => {
    const { provider, seams } = await open(
      READ_ONLY,
      (request) =>
        request.path.endsWith(":listCollectionIds") ? jsonAnswer({ collectionIds: ["users"] }) : jsonAnswer({}),
      EMULATOR,
    );
    const allowance = new TestReadAllowance(10);
    await provider.queryReadOnly("db.listCollections()", BUDGET, allowance);
    expect(allowance.spent()).toBe(1);
    expect(requestsOf(seams).every((request) => request.lane === "emulator")).toBe(true);
  });
});

describe("the editor's handles keep every surface", () => {
  test("the tree lists collections with no allowance, the console reads documents, and the overview answers as before", async () => {
    const { provider, afterProbe } = await open(EDITOR);
    expect(await provider.countObjects([])).toEqual({ collection: { count: 2 } });
    expect((await provider.getHealth()).databaseSize).toBe("N/A");
    expect((await provider.getOverview()).tableCount).toBe(0);
    const result = await provider.query('db.doc("users/alice").get()');
    expect(JSON.stringify(result.rows)).toContain("marker-value-ssn");
    expect(afterProbe().length).toBeGreaterThan(1);
  });
});

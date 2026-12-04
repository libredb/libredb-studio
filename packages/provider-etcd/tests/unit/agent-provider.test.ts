/**
 * The record's agent path, served as Studio's host reaches it: the open and the proof under the agent read-only
 * profile, the proof again before every command with no verdict kept and with that command's own signal and deadline,
 * the one fixed request each read sends, its budget worked out from the time the call has left, the kinds and reason
 * codes the host reads at the record's edge, every read of the table answering no key name or value, and the object
 * surface and monitoring reads of a session opened for either agent profile, which name no key, key prefix or key
 * range.
 *
 * Every client answers from what etcd v3.7.2 answered each agent principal (tests/helpers/agent.ts), and every context
 * is written on the served helper's test clock, so the time a sentence names is the whole seconds set here.
 */
import { describe, expect, test } from "bun:test";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import { ETCD_AGENT_FAILURE_SENTENCES } from "../../src/agent-metadata-read";
import { ETCD_PROOF_SENTENCES } from "../../src/agent-read-only-proof";
import { ETCD_AGENT_SENTENCES } from "../../src/agent-statement";
import { type EtcdCallOptions, type EtcdClient, EtcdError, type EtcdPermission } from "../../src/client";
import { ALL_KEYS, fromHexId } from "../../src/keys";
import { ExecutionProfileError, QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { type EtcdAgentBudget, TIME_BUDGET_PREFIX } from "../../src/read-only-budget";
import { CAPTURED_KEYS, capturedClient, type EtcdAgentPrincipal, principalCapture } from "../helpers/agent";
import { createFakeEtcdClient, type FakeEtcdClient } from "../helpers/fake-client";
import { permissionDenied } from "../helpers/key-space";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  CLOCK,
  callContext,
  EDITOR,
  fakeWire,
  refusalOf,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";

/** A password made at run time: no value is compared but the one this run hands the connection. */
const PASSWORD = crypto.randomUUID();
const BUDGET: EtcdAgentBudget = { maxResultRows: 200, maxResultBytes: 64 * 1024, statementTimeoutMs: 10_000 };
const READ_ONLY = AGENT_STATEMENTS;
const OPERATIONS = AGENT_METADATA;
const encode = (text: string) => new TextEncoder().encode(text);

const SURFACE_REFUSED =
  "An etcd handle opened for agent mode answers only the agent's metadata reads, through queryReadOnly, and lists no key, value or key range.";
const KEY_NAMES_WITHHELD =
  "Agent mode on etcd reads metadata only, and key names count as stored values, so no key, key prefix or key range is listed to it.";

/** Password sign-in, which needs TLS; `require` verifies nothing, which no fake minds. */
function connectionOf(user: string | undefined): Readonly<Record<string, string | number | boolean>> {
  return user === undefined ? {} : { user, password: PASSWORD };
}
const TLS = { mode: "require" } as const;

/** A client answering as `principal` did on the captured server, with a sign-in and a close. */
function clientOf(principal: EtcdAgentPrincipal | "auth-off", overrides: Partial<EtcdClient> = {}) {
  return createFakeEtcdClient({
    ...capturedClient(principalCapture(principal)),
    authenticate: async () => {},
    close: async () => {},
    ...overrides,
  });
}

function build(user: string | undefined, client: FakeEtcdClient, policy: OpenPolicy = READ_ONLY) {
  const wire = fakeWire(client);
  const provider = servedProvider(
    { connection: connectionOf(user), ...(user === undefined ? {} : { tls: TLS }), policy, queryTimeout: 5_000 },
    served({ loadWire: wire.loadWire }),
  );
  return { provider, wire };
}

async function opened(client: FakeEtcdClient, policy: OpenPolicy = READ_ONLY, user = "agent_reader_range") {
  const { provider } = build(user, client, policy);
  await provider.connect();
  return provider;
}

/** A reader whose `Status` answers the open, and fails with `error` every time after. */
function statusFailsAfterConnect(error: unknown): FakeEtcdClient {
  const captured = capturedClient(principalCapture("reader-range")).status as EtcdClient["status"];
  let calls = 0;
  return clientOf("reader-range", {
    status: async (options) => {
      calls += 1;
      return calls === 1 ? captured(options) : Promise.reject(error);
    },
  });
}

const methods = (client: FakeEtcdClient, from = 0) => client.calls.slice(from).map((call) => call.method);
const optionsOf = (args: readonly unknown[]) => args.at(-1) as EtcdCallOptions;

describe("the open under the agent read-only profile", () => {
  test("a connection that names no user is refused before any client is built", async () => {
    const { provider, wire } = build(undefined, clientOf("auth-off"));
    const failure = await rejection(provider.connect());
    expect(failure).toEqual(new ExecutionProfileError(ETCD_PROOF_SENTENCES.noUser, "PROFILE_SERVER_UNENFORCED"));
    expect(wire.opened).toEqual([]);
  });

  test("root is refused by name before any client is built", async () => {
    const { provider, wire } = build("root", clientOf("root"));
    expect(((await rejection(provider.connect())) as Error).message).toBe(ETCD_PROOF_SENTENCES.rootUser);
    expect(wire.opened).toEqual([]);
  });

  test("a READ-only user opens after the proof reads authentication, its user and its roles", async () => {
    const client = clientOf("reader-range");
    const provider = await opened(client);
    expect(provider.isConnected()).toBe(true);
    // The connect sequence, then the proof, which reads everything again with no verdict taken from the connect.
    expect(methods(client)).toEqual([
      "authenticate",
      "status",
      "authStatus",
      "userGet",
      "roleGet",
      "authStatus",
      "userGet",
      "roleGet",
    ]);
  });

  test.each([
    ["a user holding the root role", "root-role", ETCD_PROOF_SENTENCES.rootRole],
    ["a user with READWRITE on a range", "readwrite-range", ETCD_PROOF_SENTENCES.writer],
    ["a user with WRITE on a range", "write-range", ETCD_PROOF_SENTENCES.writer],
  ] as const)("%s is refused at open, and the channel is closed", async (_label, principal, sentence) => {
    const client = clientOf(principal);
    const { provider } = build(`agent_${principal}`, client);
    expect(((await rejection(provider.connect())) as Error).message).toBe(sentence);
    expect(provider.isConnected()).toBe(false);
    expect(methods(client).at(-1)).toBe("close");
  });

  test("authentication off is refused at open", async () => {
    // A certificate's user would name a principal with no password; a password on auth off is the next title.
    const client = clientOf("auth-off", { userGet: async () => [] });
    const { provider } = build("agent_reader", client);
    const failure = await rejection(provider.connect());
    expect((failure as Error).message).toBe(ETCD_PROOF_SENTENCES.authOff);
  });

  test("a user and password on a server with authentication off is the profile's refusal, with no etcd words", async () => {
    // etcd v3.7.2 answers Authenticate with auth off this way (tests/fixtures/etcd/etcd/error-authenticate-not-enabled.json).
    const client = clientOf("auth-off", {
      authenticate: async () => {
        throw new EtcdError("failed-precondition", "etcdserver: authentication is not enabled", 9);
      },
    });
    const { provider } = build("agent_reader_range", client);
    const failure = await rejection(provider.connect());
    expect(failure).toEqual(new ExecutionProfileError(ETCD_PROOF_SENTENCES.authOff, "PROFILE_SERVER_UNENFORCED"));
    expect((failure as Error).message).not.toContain("(etcd:");
    expect(methods(client)).toEqual(["authenticate", "close"]);
    expect(provider.isConnected()).toBe(false);
  });

  test("the operations profile keeps the connection's own refusal of a user and password with authentication off", async () => {
    const client = clientOf("auth-off", {
      authenticate: async () => {
        throw new EtcdError("failed-precondition", "etcdserver: authentication is not enabled", 9);
      },
    });
    const { provider } = build("agent_reader_range", client, OPERATIONS);
    const failure = (await rejection(provider.connect())) as Error;
    expect(failure).not.toBeInstanceOf(ExecutionProfileError);
    expect(failure.message).toStartWith("Authentication is not enabled on this etcd");
  });

  test("a proof read that fails for another reason is raised in the provider's words", async () => {
    let reads = 0;
    const client = clientOf("reader-range", {
      userGet: async () => {
        reads += 1;
        if (reads === 1) return ["agent_read_app"];
        throw new EtcdError("unavailable", "etcdserver: request timed out", 14);
      },
    });
    const { provider } = build("agent_reader_range", client);
    const failure = (await rejection(provider.connect())) as Error;
    expect(failure).not.toBeInstanceOf(ExecutionProfileError);
    expect(failure.message).toContain("etcd did not answer the read of etcd user agent_reader_range's grants");
  });

  test("the operations profile opens with any user and no proof, so plan mode grounds on root", async () => {
    const client = clientOf("root");
    const provider = await opened(client, OPERATIONS, "root");
    expect(provider.isConnected()).toBe(true);
    expect(methods(client).filter((method) => method === "authStatus")).toHaveLength(1);
  });
});

describe("queryReadOnly", () => {
  test("an estimating plan is refused before anything is sent", async () => {
    const client = clientOf("reader-range");
    const provider = await opened(client);
    const mark = client.calls.length;
    const failure = await rejection(provider.queryReadOnly("endpoint status", BUDGET, "estimate-plan"));
    expect(failure).toEqual(new RefusedBeforeSendError("etcd composes no estimating plan for the agent"));
    expect(client.calls.length).toBe(mark);
  });

  test.each([
    ["put /app/config x", ETCD_AGENT_SENTENCES.metadataOnly],
    ["get /app/ --prefix", ETCD_AGENT_SENTENCES.metadataOnly],
    ["get /app/ --prefix --keys-only", ETCD_AGENT_SENTENCES.metadataOnly],
    ["watch /app/config", ETCD_AGENT_SENTENCES.metadataOnly],
    ["txn", ETCD_AGENT_SENTENCES.metadataOnly],
    ["lease grant 60", ETCD_AGENT_SENTENCES.metadataOnly],
    ["lease timetolive 694d8147df1dc4c8 --keys", ETCD_AGENT_SENTENCES.metadataOnly],
    ["get /app/config --rev=1", ETCD_AGENT_SENTENCES.flags],
    ["get /app/config --consistency=s", ETCD_AGENT_SENTENCES.flags],
  ])("%s is refused before the network, the proof included", async (text, sentence) => {
    const client = clientOf("reader-range");
    const provider = await opened(client);
    const mark = client.calls.length;
    expect(await rejection(provider.queryReadOnly(text, BUDGET))).toEqual(new RefusedBeforeSendError(sentence));
    expect(client.calls.length).toBe(mark);
  });

  test("every command is preceded by a fresh proof, and sends its one fixed request", async () => {
    const client = clientOf("reader-range");
    const provider = await opened(client);
    const cases: ReadonlyArray<readonly [string, keyof EtcdClient, unknown[]]> = [
      ["endpoint status", "status", []],
      ["member list", "memberList", [{ linearizable: true }]],
      ["alarm list", "alarmList", []],
      ["auth status", "authStatus", []],
      ["lease list", "leaseLeases", []],
      ["lease timetolive 694d8147df1dc4c8", "leaseTimeToLive", [fromHexId("694d8147df1dc4c8"), false]],
      ["get /app/config", "range", [{ key: encode("/app/config"), limit: 1 }]],
      ['get "" --prefix --count-only', "range", [{ ...ALL_KEYS, limit: 1, countOnly: true }]],
    ];
    for (const [text, method, args] of cases) {
      const mark = client.calls.length;
      // oxlint-disable-next-line no-await-in-loop -- the calls of one command are counted from its own mark.
      await provider.queryReadOnly(text, BUDGET).catch(() => undefined);
      const sent = client.calls.slice(mark);
      expect(sent.map((call): string => call.method)).toEqual(["authStatus", "userGet", "roleGet", method]);
      expect(sent[3]?.args.slice(0, -1)).toEqual(args);
      expect(sent[3]?.args.at(-1)).toMatchObject({ signal: expect.any(AbortSignal), deadline: expect.any(Number) });
    }
  });

  test("the proof and the read of each command carry that command's own signal and deadline, never the open's or another command's", async () => {
    const client = clientOf("reader-range");
    const provider = await opened(client);
    const openSignal = optionsOf(client.calls[0]?.args ?? []).signal;
    const commands: EtcdCallOptions[][] = [];
    for (const deadlineMs of [7_000, 9_000]) {
      const mark = client.calls.length;
      const ctx = callContext(deadlineMs);
      // oxlint-disable-next-line no-await-in-loop -- each command's calls are read from its own mark.
      await provider.queryReadOnly("endpoint status", BUDGET, undefined, ctx);
      const sent = client.calls.slice(mark).map((call) => optionsOf(call.args));
      expect(sent).toHaveLength(4);
      // Every call of the command, the proof's three and the read, ends at that command's own deadline.
      expect(sent.map((options) => options.deadline)).toEqual([ctx.deadline, ctx.deadline, ctx.deadline, ctx.deadline]);
      expect(new Set(sent.map((options) => options.signal)).size).toBe(1);
      commands.push(sent);
    }
    const [first, second] = commands as [EtcdCallOptions[], EtcdCallOptions[]];
    expect(first[0]?.signal).not.toBe(second[0]?.signal);
    expect(first[0]?.signal).not.toBe(openSignal);
  });

  test("the time budget is the time the call has left, in whole seconds, and a call with under a second left sends nothing", async () => {
    const provider = await opened(statusFailsAfterConnect(new EtcdError("deadline-exceeded", "Cancelled on client")));
    // A call with 3.5 s left is given 3 s, which the time budget's refusal names.
    const timed = await rejection(provider.queryReadOnly("endpoint status", BUDGET, undefined, callContext(3_500)));
    expect((timed as Error).message).toBe(`${TIME_BUDGET_PREFIX}: no answer within 3000ms`);
    const client = clientOf("reader-range");
    const short = await opened(client);
    const mark = client.calls.length;
    const unsent = await rejection(short.queryReadOnly("endpoint status", BUDGET, undefined, callContext(900)));
    expect(unsent).toEqual(
      new RefusedBeforeSendError(
        "The read was not sent: Studio gives an etcd request a deadline in whole seconds, and the call had less than a second left. Allow it more time.",
      ),
    );
    expect(client.calls.length).toBe(mark);
  });

  test("a caller's stop of a read in flight is a cancel, never the time budget's refusal", async () => {
    let reached: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const captured = capturedClient(principalCapture("reader-range")).status as EtcdClient["status"];
    let statuses = 0;
    const waiting = clientOf("reader-range", {
      // The open's Status answers; the command's waits until its signal aborts, as the client ends a stopped call.
      status: (options) => {
        statuses += 1;
        if (statuses === 1) return captured(options);
        reached();
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(new EtcdError("cancelled", "Cancelled on client", 1)));
        });
      },
    });
    const stopped = await opened(waiting);
    const caller = new AbortController();
    const ctx = { ...callContext(10_000), signal: caller.signal };
    const pending = rejection(stopped.queryReadOnly("endpoint status", BUDGET, undefined, ctx));
    await arrived;
    caller.abort(new DOMException("The caller went", "AbortError"));
    const failure = await pending;
    expect(refusalOf(failure).message).toBe("The read was cancelled before etcd answered.");
    expect((failure as { kind?: unknown }).kind).toBe("cancelled");
  });

  test("a named key answers its metadata and never its name or its value", async () => {
    const provider = await opened(clientOf("reader-range"));
    const answer = await provider.queryReadOnly("get /app/config", BUDGET);
    expect(answer.rows).toEqual([
      { exists: true, create_revision: 2, mod_revision: 2, version: 1, lease_id: null, value_bytes: 20 },
    ]);
    expect(JSON.stringify(answer)).not.toContain("/app/config");
    expect(JSON.stringify(answer)).not.toContain("fixture-config-value");
    expect(answer.rowCount).toBe(1);
    expect(answer.executionTime).toBeGreaterThanOrEqual(0);
  });

  test("each other read answers its projection", async () => {
    const provider = await opened(clientOf("reader-range"));
    expect((await provider.queryReadOnly("endpoint status", BUDGET)).rows[0]).toMatchObject({ version: "3.7.2" });
    expect((await provider.queryReadOnly("member list", BUDGET)).rows[0]).toMatchObject({ name: "pr39-etcd-auth" });
    expect((await provider.queryReadOnly("alarm list", BUDGET)).rows).toEqual([]);
    expect((await provider.queryReadOnly("auth status", BUDGET)).rows[0]).toMatchObject({ enabled: true });
    expect((await provider.queryReadOnly("lease list", BUDGET)).rows).toHaveLength(1);
    expect((await provider.queryReadOnly("lease timetolive 694d8147df1dc4c8", BUDGET)).rows[0]).toMatchObject({
      exists: true,
    });
  });

  test("a key outside the user's READ ranges is etcd's refusal, worded without etcd's words or the key", async () => {
    const provider = await opened(clientOf("reader-range"));
    const failure = (await rejection(provider.queryReadOnly("get /other/credential", BUDGET))) as Error;
    expect(failure).toBeInstanceOf(QueryError);
    expect(failure.message).toBe(ETCD_AGENT_FAILURE_SENTENCES.refused("permission-denied"));
    expect(failure.message).not.toContain("/other/credential");
    const count = (await rejection(provider.queryReadOnly('get "" --prefix --count-only', BUDGET))) as Error;
    expect(count.message).toBe(ETCD_AGENT_FAILURE_SENTENCES.refused("permission-denied"));
  });

  test("a deadline is the time budget's refusal", async () => {
    const provider = await opened(statusFailsAfterConnect(new EtcdError("deadline-exceeded", "Cancelled on client")));
    const refused = await rejection(provider.queryReadOnly("endpoint status", BUDGET));
    expect((refused as Error).message).toContain(`${TIME_BUDGET_PREFIX}: no answer within 10000ms`);
    expect((refused as { kind?: unknown }).kind).toBe("time-budget-refusal");
  });

  test("a defect surfaces as itself", async () => {
    const defect = new TypeError("a defect");
    const provider = await opened(statusFailsAfterConnect(defect));
    expect(await rejection(provider.queryReadOnly("endpoint status", BUDGET))).toBe(defect);
  });

  test("a proof read that reaches its deadline is the time budget's refusal, not the connection's timeout", async () => {
    let failing = false;
    const client = clientOf("reader-range", {
      authStatus: async () => {
        if (failing) throw new EtcdError("deadline-exceeded", "context deadline exceeded");
        return { enabled: true, authRevision: "33" };
      },
    });
    const provider = await opened(client);
    failing = true;
    const failure = (await rejection(provider.queryReadOnly("endpoint status", BUDGET))) as Error;
    expect(failure).toBeInstanceOf(QueryError);
    expect(failure.message).toBe(`${TIME_BUDGET_PREFIX}: no answer within 10000ms`);
    expect((failure as { kind?: unknown }).kind).toBe("time-budget-refusal");
  });

  test("a proof read that fails is worded by its category, without etcd's words", async () => {
    let failing = false;
    const client = clientOf("reader-range", {
      userGet: async () => {
        if (failing) throw new EtcdError("unknown", "etcdserver: something about /secret/key");
        return ["agent_read_app"];
      },
    });
    const provider = await opened(client);
    failing = true;
    const failure = (await rejection(provider.queryReadOnly("endpoint status", BUDGET))) as Error;
    expect(failure).toBeInstanceOf(QueryError);
    expect(failure.message).toBe(ETCD_AGENT_FAILURE_SENTENCES.refused("unknown"));
    expect(failure.message).not.toContain("/secret/key");
    expect(failure.message).not.toContain("etcdserver");
  });

  test("WRITE granted during the run is read by the next command's proof, and the read is never sent", async () => {
    let permissions: EtcdPermission[] = [{ type: "read", key: encode("/app/"), rangeEnd: encode("/app0") }];
    const client = clientOf("reader-range", { roleGet: async () => permissions });
    const provider = await opened(client);
    expect((await provider.queryReadOnly("endpoint status", BUDGET)).rowCount).toBe(1);
    permissions = [...permissions, { type: "write", key: encode("/scratch/"), rangeEnd: encode("/scratch0") }];
    const mark = client.calls.length;
    expect(((await rejection(provider.queryReadOnly("endpoint status", BUDGET))) as Error).message).toBe(
      ETCD_PROOF_SENTENCES.writer,
    );
    expect(methods(client, mark)).toEqual(["authStatus", "userGet", "roleGet"]);
  });

  test("authentication turned off during the run refuses the next command", async () => {
    let enabled = true;
    const client = clientOf("reader-range", { authStatus: async () => ({ enabled, authRevision: "33" }) });
    const provider = await opened(client);
    enabled = false;
    expect(((await rejection(provider.queryReadOnly("endpoint status", BUDGET))) as Error).message).toBe(
      ETCD_PROOF_SENTENCES.authOff,
    );
  });

  test("the root role granted during the run refuses the next command", async () => {
    let roles = ["agent_read_app"];
    const client = clientOf("reader-range", { userGet: async () => roles });
    const provider = await opened(client);
    roles = [...roles, "root"];
    expect(((await rejection(provider.queryReadOnly("endpoint status", BUDGET))) as Error).message).toBe(
      ETCD_PROOF_SENTENCES.rootRole,
    );
  });
});

describe("what the host reads at the record's edge", () => {
  test("a refused proof is the execution-profile kind with its reason code, at the open and before a command", async () => {
    const client = clientOf("write-range");
    const record = served({ loadWire: fakeWire(client).loadWire });
    const { openContext } = await import("../helpers/served");
    const refused = await rejection(
      record.open(openContext({ connection: connectionOf("agent_write_range"), tls: TLS, policy: READ_ONLY })),
    );
    expect(refusalOf(refused)).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD",
      message: ETCD_PROOF_SENTENCES.writer,
    });
    let enabled = true;
    const reader = clientOf("reader-range", { authStatus: async () => ({ enabled, authRevision: "33" }) });
    const readerRecord = served({ loadWire: fakeWire(reader).loadWire });
    const { handle } = await readerRecord.open(
      openContext({ connection: connectionOf("agent_reader_range"), tls: TLS, policy: READ_ONLY }),
    );
    enabled = false;
    const execute = readerRecord.console.execute(
      handle,
      {
        statement: "endpoint status",
        page: { unlimited: true },
        readOnly: { budget: { maxRows: 10, maxBytes: 4096 } },
      },
      callContext(5_000),
    );
    expect(refusalOf(await rejection(execute))).toEqual({
      kind: "execution-profile",
      reasonCode: "PROFILE_SERVER_UNENFORCED",
      message: ETCD_PROOF_SENTENCES.authOff,
    });
  });

  test("an answer past the row, byte or time budget is that budget's own refusal kind, and a refused statement is refused before send", async () => {
    const reader = statusFailsAfterConnect(new EtcdError("deadline-exceeded", "context deadline exceeded"));
    const record = served({ loadWire: fakeWire(reader).loadWire });
    const { openContext } = await import("../helpers/served");
    const { handle } = await record.open(
      openContext({ connection: connectionOf("agent_reader_range"), tls: TLS, policy: READ_ONLY }),
    );
    const read = (statement: string, maxRows: number, maxBytes: number) =>
      rejection(
        record.console.execute(
          handle,
          { statement, page: { unlimited: true }, readOnly: { budget: { maxRows, maxBytes } } },
          callContext(5_000),
        ),
      );
    expect(refusalOf(await read("member list", 1, 1)).kind).toBe("byte-budget-refusal");
    expect(refusalOf(await read("endpoint status", 10, 65_536)).kind).toBe("time-budget-refusal");
    expect(refusalOf(await read("put /app/config x", 10, 65_536))).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: ETCD_AGENT_SENTENCES.metadataOnly,
    });
    // A member list of two rows under a row budget of one is the row budget's refusal.
    const pair = clientOf("reader-range", {
      memberList: async () => {
        const one = await (capturedClient(principalCapture("reader-range")).memberList as EtcdClient["memberList"])(
          { linearizable: true },
          { signal: new AbortController().signal, deadline: CLOCK.now() + 5_000 },
        );
        return { ...one, members: [...one.members, { ...one.members[0], id: "2", name: "second" }] } as Awaited<
          ReturnType<EtcdClient["memberList"]>
        >;
      },
    });
    const pairRecord = served({ loadWire: fakeWire(pair).loadWire });
    const paired = await pairRecord.open(
      openContext({ connection: connectionOf("agent_reader_range"), tls: TLS, policy: READ_ONLY }),
    );
    const rows = await rejection(
      pairRecord.console.execute(
        paired.handle,
        { statement: "member list", page: { unlimited: true }, readOnly: { budget: { maxRows: 1, maxBytes: 65_536 } } },
        callContext(5_000),
      ),
    );
    expect(refusalOf(rows).kind).toBe("row-budget-refusal");
  });
});

describe("every read of the table answers no key name or value", () => {
  /** Every key name and value the captured run seeded; none may reach an agent answer. */
  const SEEDED = [
    CAPTURED_KEYS.rangeKey,
    "/app/feature",
    CAPTURED_KEYS.rangeKeyLeased,
    CAPTURED_KEYS.rangeKeyOutside,
    "fixture-config-value",
    "fixture-feature-flag",
    "fixture-outside-value",
    "fixture-session",
  ];
  const READS = [
    "endpoint status",
    "member list",
    "alarm list",
    "auth status",
    "lease list",
    "lease timetolive 694d8147df1dc4c8",
    'get "" --prefix --count-only',
    "get /app/config",
    "get /app/session",
    "get /app/missing",
    "get /other/credential",
  ];

  test.each(["reader-range", "no-roles"] as const)("as %s, answer or refusal", async (principal) => {
    const capture = principalCapture(principal);
    const provider = await opened(clientOf(principal), READ_ONLY, capture.$captured.principal);
    for (const text of READS) {
      // oxlint-disable-next-line no-await-in-loop -- one command at a time, as the agent sends them.
      const outcome = await provider.queryReadOnly(text, BUDGET).then(
        (result) => JSON.stringify(result),
        (error: unknown) => (error as Error).message,
      );
      // The command's own key appears in the command, never in what comes back.
      for (const seeded of SEEDED) expect({ text, leaked: outcome.includes(seeded) }).toEqual({ text, leaked: false });
      expect(outcome).not.toContain("etcdserver");
    }
  });
});

describe("a handle opened for an agent-mode profile names no key", () => {
  for (const [label, policy] of [
    ["the agent read-only profile", READ_ONLY],
    ["the operations profile", OPERATIONS],
  ] as const) {
    describe(label, () => {
      test("the editor's command path is refused before anything is sent", async () => {
        const client = clientOf("reader-range");
        const provider = await opened(client, policy);
        const mark = client.calls.length;
        const refused = await rejection(provider.query("get /app/ --prefix"));
        if (policy === READ_ONLY) {
          // Studio's host refuses an execute that is not read-only on the statement session before the record.
          expect((refused as Error).message).toContain('no read-only execute at "/readOnly"');
        } else {
          expect(refused).toEqual(new RefusedBeforeSendError(SURFACE_REFUSED));
        }
        expect(client.calls.length).toBe(mark);
      });

      test("the key-prefix folder is withheld with its reason and walked not at all", async () => {
        const header = { clusterId: "1", memberId: "1", revision: "1", raftTerm: "1" };
        const client = clientOf("reader-range", {
          memberList: async () => ({ header, members: [] }),
          leaseLeases: async () => ({ header, ids: [] }),
          userList: async () => Promise.reject(permissionDenied()),
          roleList: async () => Promise.reject(permissionDenied()),
        });
        const provider = await opened(client, policy);
        const mark = client.calls.length;
        const counts = await provider.countObjects([]);
        expect(counts.prefix).toEqual({ unavailable: KEY_NAMES_WITHHELD });
        expect(counts.member).toEqual({ count: 0 });
        expect(methods(client, mark)).not.toContain("range");
        expect(await provider.listObjects([], "prefix")).toEqual([]);
        expect((await provider.describeObjects([], "prefix")).details).toEqual([]);
        expect(methods(client, mark)).not.toContain("range");
      });

      test.each(["key", "role", "lease"])("a %s's source is refused before anything is sent", async (kind) => {
        const client = clientOf("reader-range");
        const provider = await opened(client, policy);
        const mark = client.calls.length;
        expect(await rejection(provider.readObjectSource(["/app/config"], kind))).toEqual(
          new QueryError(SURFACE_REFUSED),
        );
        expect(client.calls.length).toBe(mark);
      });

      test("the value edit's current read is refused before anything is sent, since it answers a key's value", async () => {
        const client = clientOf("reader-range");
        const provider = await opened(client, policy);
        const mark = client.calls.length;
        expect(
          await rejection(provider.readObjectEditCurrent({ path: ["/app/config"], kind: "key", partId: "value" })),
        ).toEqual(new QueryError(SURFACE_REFUSED));
        expect(client.calls.length).toBe(mark);
      });

      test("the Keys panel walk and the table statistics are refused before anything is sent", async () => {
        const client = clientOf("reader-range");
        const provider = await opened(client, policy);
        const mark = client.calls.length;
        expect(await rejection(provider.scanKeysPage({ cursor: "0", count: 10 }))).toEqual(
          new QueryError(SURFACE_REFUSED),
        );
        expect(await rejection(provider.getTableStats())).toEqual(new QueryError(KEY_NAMES_WITHHELD));
        expect(client.calls.length).toBe(mark);
      });

      test("health and storage read the cluster, and a refusal names what the user may read by how many ranges", async () => {
        const provider = await opened(clientOf("reader-range"), policy);
        expect((await provider.getHealth()).databaseSize).toBeDefined();
        expect(await provider.getStorageStats()).toHaveLength(1);
        const refusing = await opened(
          clientOf("reader-range", { alarmList: async () => Promise.reject(permissionDenied()) }),
          policy,
        );
        const failure = (await rejection(refusing.getHealth())) as Error;
        expect(failure.message).toContain("etcd user agent_reader_range may read: 1 range.");
        expect(failure.message).not.toContain("/app/");
      });

      test("health on a lost quorum counts Status.errors and passes none of their text on", async () => {
        const captured = capturedClient(principalCapture("reader-range")).status as EtcdClient["status"];
        let lost = false;
        const provider = await opened(
          clientOf("reader-range", {
            status: async (options) => {
              const answer = await captured(options);
              return lost ? { ...answer, leader: "0", errors: ["etcdserver: no leader"] } : answer;
            },
          }),
          policy,
        );
        lost = true;
        const failure = (await rejection(provider.getHealth())) as Error;
        expect(failure.message).toContain("lost quorum");
        expect(failure.message).toContain("etcd reported 1 error, whose text is not passed on to agent mode");
        expect(failure.message).not.toContain("etcd: no leader");
      });

      test("a member's source is still read", async () => {
        const provider = await opened(clientOf("reader-range"), policy);
        const members = await provider.listObjects([], "member");
        expect(members).toHaveLength(1);
      });
    });
  }

  test("an editor handle keeps the key walk", async () => {
    const client = clientOf("reader-range", {
      range: async () => ({
        header: { clusterId: "1", memberId: "1", revision: "1", raftTerm: "1" },
        kvs: [],
        more: false,
        count: "0",
      }),
    });
    const provider = await opened(client, EDITOR);
    await provider.listObjects([], "prefix");
    expect(methods(client)).toContain("range");
  });
});

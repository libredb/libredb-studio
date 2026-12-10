/**
 * The record's own rules: the catalog it answers from the bundled modules with no traffic, the refusals it makes
 * before anything is sent, and the time it reads from the call. The calls are served as Studio's host serves them,
 * except where a case holds what the record does with a request the host never sends (an unknown kind, a call with no
 * time left), which calls the implementation itself.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MIB_SCALAR_GROUPS, MIB_TABLES } from "../../src/mib-objects";
import { SNMP_KINDS } from "../../src/objects";
import { snmpProviderImpl } from "../../src/provider";
import { type FakeAgent, integer, startFakeAgent, text } from "../helpers/fake-agent";
import { callContext, openContext, refusalOf, rejection, snmpSession } from "../helpers/served";
import { standInService } from "../helpers/egress";

const TREE = new Map([
  ["1.3.6.1.2.1.1.1.0", text("a test agent")],
  ["1.3.6.1.2.1.1.3.0", { tag: 0x43, bytes: Uint8Array.of(9) }],
  ...Array.from({ length: 12 }, (_, i) => [`1.3.6.1.4.1.9.${i + 1}`, integer(i + 1)] as const),
]);

let agent: FakeAgent | undefined;
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  agent?.close();
  agent = undefined;
});

/** A community generated for the run: the fake agent answers any, and none is written in the source. */
const community = () => randomUUID().slice(0, 12);

async function session(options: Parameters<typeof startFakeAgent>[1] = {}) {
  agent = await startFakeAgent(TREE, options);
  const opened = await snmpSession({ port: agent.port, community: community() });
  closers.push(opened.close);
  return opened;
}

/** The callers' limit sentence, Studio's for a bulk column read its caller bounded. */
const callerBound = (limit: number) =>
  `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;

describe("a kind's count is the size of the catalog it lists", () => {
  test("every kind answers the number of objects its listing holds", async () => {
    const p = await session();
    const counts = await p.count();
    expect(Object.keys(counts).sort()).toEqual([...SNMP_KINDS].sort());
    for (const kind of SNMP_KINDS) {
      expect(counts[kind]).toEqual({ count: (await p.list(kind)).length });
    }
    expect(counts.table).toEqual({ count: MIB_TABLES.length });
  });

  test("one agent has no container level above its objects", async () => {
    const p = await session();
    expect(await p.provider.objects?.tree?.(p.handle, { action: "containers" }, callContext())).toEqual({
      containers: [],
    });
  });
});

describe("what is missing refuses", () => {
  test("connecting on an unconfigured record refuses for what the record is missing", async () => {
    agent = await startFakeAgent(TREE);
    const refusal = refusalOf(await rejection(snmpSession({ port: agent.port })));
    expect(refusal.kind).toBe("query");
    expect(refusal.message).toMatch(/community/);
    expect(agent.requests).toHaveLength(0);
  });
});

describe("a statement is judged before the wiring is blamed", () => {
  test("a write command is refused as a write, not as a missing socket", async () => {
    const p = await session();
    const refusal = refusalOf(await rejection(p.query("set sysName.0 x")));
    expect(refusal.kind).toBe("query");
    expect(refusal.message).toMatch(/reads and never writes/);
    // The open's probe, and nothing after it.
    expect(agent?.requests).toHaveLength(1);
  });

  test("a malformed object is refused as malformed", async () => {
    const p = await session();
    expect(refusalOf(await rejection(p.query("get 1.3.4294967296"))).kind).toBe("query");
    expect(agent?.requests).toHaveLength(1);
  });
});

describe("the catalog answers from the bundled modules, with no traffic", () => {
  test("listing tables answers every bundled table, addressed by its descriptor", async () => {
    const p = await session();
    const tables = await p.list("table");
    expect(tables).toHaveLength(MIB_TABLES.length);
    expect(tables[0]).toEqual({ path: ["sysORTable"], name: "sysORTable", kind: "table" });
    expect(tables.find((object) => object.name === "udpTable")?.status).toBe("deprecated");
    expect(agent?.requests).toHaveLength(1);
  });

  test("listing scalar groups answers every bundled group", async () => {
    const p = await session();
    const groups = await p.list("scalars");
    expect(groups).toHaveLength(MIB_SCALAR_GROUPS.length);
    expect(groups[0]).toEqual({ path: ["system"], name: "system", kind: "scalars" });
  });

  test("describing a table answers its columns and its INDEX clause", async () => {
    const p = await session();
    const detail = await p.describe("ifTable", "table");
    expect(detail.columns[0]?.name).toBe("ifIndex");
    expect(detail.indexes).toEqual([{ name: "ifEntry", columns: ["ifIndex"], unique: true }]);
    expect(agent?.requests).toHaveLength(1);
  });

  test("describing a name the modules do not define is refused, not answered empty", async () => {
    const p = await session();
    expect(refusalOf(await rejection(p.describe("noSuchTable", "table"))).kind).toBe("query");
  });

  test("describing an unknown kind names the kinds this provider has", async () => {
    // Studio's host refuses a kind the object model does not state before the record is called; the record still
    // names its own two when asked directly.
    agent = await startFakeAgent(TREE);
    const impl = snmpProviderImpl();
    const { handle } = await impl.open(openContext({ port: agent.port, community: community() }));
    closers.push(() => impl.close(handle, callContext()));
    for (const request of [
      { action: "describe", path: ["ifTable"], kind: "collection" },
      { action: "describeMany", container: [], kind: "collection" },
      { action: "list", container: [], kind: "collection" },
    ] as const) {
      const refusal = refusalOf(await rejection(impl.objects?.tree?.(handle, request, callContext())));
      expect(refusal.kind).toBe("config");
      expect(refusal.message).toMatch(/table and scalars/);
    }
  });

  test("describing a whole kind answers one detail per listed object, path for path", async () => {
    const p = await session();
    const listed = await p.list("scalars");
    const batch = await p.describeMany("scalars");
    expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
    expect(batch).not.toHaveProperty("truncated");
  });

  test("a caller's limit is applied and said, in the shared sentence", async () => {
    const p = await session();
    const batch = await p.describeMany("table", 2);
    expect(batch.details.map((detail) => detail.path)).toEqual([["sysORTable"], ["ifTable"]]);
    expect(batch.truncated).toEqual({ limit: 2, reason: callerBound(2) });
  });

  test("a limit the kind fits inside is not a truncation", async () => {
    const p = await session();
    expect(await p.describeMany("scalars", MIB_SCALAR_GROUPS.length)).not.toHaveProperty("truncated");
  });
});

describe("the call's time", () => {
  test("an execute that starts with no time left answers the timeout before anything is sent", async () => {
    agent = await startFakeAgent(TREE);
    const impl = snmpProviderImpl();
    const { handle } = await impl.open(openContext({ port: agent.port, community: community() }));
    closers.push(() => impl.close(handle, callContext()));
    const spent = { ...callContext(), deadline: Date.now() - 1 };
    const refusal = refusalOf(
      await rejection(impl.console.execute(handle, { statement: "get sysDescr.0", page: { unlimited: true } }, spent)),
    );
    expect(refusal).toEqual({
      kind: "timeout",
      message: "The call reached its deadline, so the SNMP read stopped there and nothing more was sent.",
    });
    expect(agent.requests).toHaveLength(1);
  });

  test("a caller's stop ends a walk between requests and answers cancelled", async () => {
    // Called on the implementation itself: Studio's host stops waiting when the signal aborts and answers for itself,
    // so what the record does with the stop is read here.
    const stop = new AbortController();
    // One object a step, so the walk needs a request per object; the caller goes while the first step is answered.
    agent = await startFakeAgent(TREE, {
      rewrite: (request, varbinds) => {
        if (request === 2) stop.abort();
        return varbinds.slice(0, 1);
      },
    });
    const impl = snmpProviderImpl();
    const { handle } = await impl.open(openContext({ port: agent.port, community: community() }));
    closers.push(() => impl.close(handle, callContext()));
    const ctx = { ...callContext(), signal: stop.signal };
    const refusal = refusalOf(
      await rejection(
        impl.console.execute(handle, { statement: "walk 1.3.6.1.4.1.9", page: { unlimited: true } }, ctx),
      ),
    );
    expect(refusal).toEqual({
      kind: "cancelled",
      message: "The caller stopped the call, so the SNMP read stopped there and nothing more was sent.",
    });
    // The probe and the walk's first step, and nothing after the caller went.
    expect(agent.requests).toHaveLength(2);
  });

  test("an open whose address the egress service has not answered by the call's end is the timeout, and sends nothing", async () => {
    agent = await startFakeAgent(TREE);
    // A service whose lookup never calls back: only the call's own end can settle the open.
    const service = standInService(() => () => undefined);
    const refusal = refusalOf(
      await rejection(
        snmpProviderImpl().open(
          openContext({ port: agent.port, community: community(), socketEgress: service, deadlineMs: 150 }),
        ),
      ),
    );
    expect(refusal.kind).toBe("timeout");
    expect(service.asked).toEqual(["127.0.0.1"]);
    expect(agent.requests).toHaveLength(0);
  });
});

describe("the tunnel", () => {
  test("an open handed a tunnel is refused with the declaration's sentence before any lookup", async () => {
    agent = await startFakeAgent(TREE);
    const service = standInService(() => () => undefined);
    const impl = snmpProviderImpl();
    const refusal = refusalOf(
      await rejection(
        impl.open(
          openContext({
            port: agent.port,
            community: community(),
            socketEgress: service,
            tunnelFarEnd: { host: "10.0.0.5", port: 161 },
          }),
        ),
      ),
    );
    expect(refusal).toEqual({
      kind: "config",
      message:
        "SNMP does not run through an SSH tunnel: the tunnel forwards TCP, and SNMP reads travel as UDP datagrams. Turn the tunnel off.",
    });
    expect(service.asked).toEqual([]);
    expect(agent.requests).toHaveLength(0);
  });
});

describe("sessions", () => {
  test("two sessions hold one socket each and close only their own", async () => {
    agent = await startFakeAgent(TREE);
    const first = await snmpSession({ port: agent.port, community: community() });
    const second = await snmpSession({ port: agent.port, community: community() });
    closers.push(second.close);
    await first.query("get sysDescr.0");
    await second.query("get sysDescr.0");
    const ports = new Set(agent.requests.map((request) => request.fromPort));
    expect(ports.size).toBe(2);
    await first.close();
    expect((await second.query("get sysDescr.0")).rows).toEqual([
      { object: "1.3.6.1.2.1.1.1.0", value: "a test agent", type: "text" },
    ]);
  });
});

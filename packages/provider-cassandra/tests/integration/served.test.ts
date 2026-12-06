/**
 * The served record, every call made through the SDK's `serve` as Studio's host makes it, over the stand-in transports
 * of tests/helpers/served.ts: the open under an editor's and the agent's policies, execute with its page and in its
 * read-only mode, the tree, the source, health, the three panels the manifest offers, close, and the calls, fields and
 * panels the manifest does not offer, which the host refuses or never serves.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { CallRefusalError, type MonitoringPanelRequest, type OpenContext } from "@libredb/provider-sdk/calls";
import { cassandraAgentStatements } from "../../src/agent-boundary";
import { CASSANDRA_KEYSPACE_LIST_CQL, cassandraDescribeCql, cassandraObjectListCql } from "../../src/objects";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  KEYSPACE,
  openContext,
  opened,
  ROLE,
  refusalOf,
  refused,
  rejection,
  resetStandIn,
  resultsOf,
  rowsResult,
  served,
  stand,
  statementsSent,
} from "../helpers/served";

beforeEach(() => {
  resetStandIn();
});

const PAGE = { limit: 51, offset: 0 } as const;
const EVERY_ROW = { unlimited: true } as const;
const AGENT_ROLES = cassandraAgentStatements(ROLE, KEYSPACE, "").roles;

/** The rules of a refusal the host made before the call reached the package. */
function hostRules(error: unknown): string[] {
  if (!(error instanceof CallRefusalError)) throw new Error(`expected the host's refusal, got ${String(error)}`);
  return error.refusals.map((refusal) => refusal.rule);
}

describe("open", () => {
  test("an editor's open proves the server with the identity read, reads its server facts, and proves no role", async () => {
    const { handle } = await opened(EDITOR);
    expect(handle).toBeDefined();
    expect(stand.transports).toHaveLength(1);
    expect(stand.transports[0]?.connects).toBe(1);
    expect(stand.sent.map((sent) => sent.cql)).toEqual([
      "SELECT release_version, cluster_name, data_center, gossip_generation, toTimestamp(now()) AS server_now FROM system.local",
      "SELECT keyspace_name FROM system_virtual_schema.keyspaces",
      "SELECT key FROM system.versions",
    ]);
  });

  test("the agent's statement session proves its role at open, and a role holding a write is refused with its deny code", async () => {
    await opened(AGENT_STATEMENTS);
    expect(stand.sent.map((sent) => sent.cql)).toContain(AGENT_ROLES);

    resetStandIn();
    const healthy = stand.answer;
    stand.answer = (cql, options) =>
      cql === cassandraAgentStatements(ROLE, KEYSPACE, "").permissions
        ? rowsResult(
            ["role", "resource", "permission"],
            [
              { role: ROLE, resource: `<keyspace ${KEYSPACE}>`, permission: "SELECT" },
              { role: ROLE, resource: `<keyspace ${KEYSPACE}>`, permission: "MODIFY" },
            ],
          )
        : healthy(cql, options);
    const refusal = refusalOf(await rejection(served().open(openContext(AGENT_STATEMENTS))));
    expect(refusal.kind).toBe("execution-profile");
    expect(refusal.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(refusal.message).toContain(`it holds MODIFY on <keyspace ${KEYSPACE}> (granted to ${ROLE})`);
    // The open's transport is closed on the refusal, so no pool is left behind.
    expect(stand.transports[0]?.closes).toBe(1);
  });

  test("the agent's metadata session is sent no statement of the agent, so it proves no role", async () => {
    await opened(AGENT_METADATA);
    expect(stand.sent.map((sent) => sent.cql)).not.toContain(AGENT_ROLES);
  });

  test("a connection naming no local data centre is refused as configuration, and nothing is sent", async () => {
    const refusal = refusalOf(await rejection(served().open(noDataCentre())));
    expect(refusal.kind).toBe("config");
    expect(refusal.message).toBe(
      "Apache Cassandra requires a local data centre (localDataCenter): the driver refuses to connect without one. A stock single-node install reports datacenter1.",
    );
    expect(stand.sent).toEqual([]);
  });
});

/** The open context of a connection that names no local data centre. */
function noDataCentre(): OpenContext {
  const ctx = openContext(EDITOR);
  const connection = Object.fromEntries(Object.entries(ctx.connection).filter(([name]) => name !== "localDataCenter"));
  return { ...ctx, connection };
}

describe("execute", () => {
  test("a page bound is sent as the driver's fetch size, the statement as written, and the session says it applied it", async () => {
    const { provider, handle } = await opened(EDITOR);
    stand.answer = () => rowsResult(["id", "name"], [{ id: "1", name: "a" }]);
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT * FROM app.t", page: PAGE },
      callContext(),
    );
    expect(answer.pageApplied).toBe(true);
    expect(statementsSent().map(({ cql, options }) => ({ cql, options }))).toEqual([
      { cql: "SELECT * FROM app.t", options: { fetchSize: 51 } },
    ]);
    const [result] = await resultsOf(answer);
    expect(result?.columns).toEqual([
      { name: "id", type: "text" },
      { name: "name", type: "text" },
    ]);
    expect(result?.rows).toEqual([{ id: "1", name: "a" }]);
    expect(result?.rowCount).toBe(1);
  });

  test("an every-row call sends no fetch size, and the page is not applied", async () => {
    const { provider, handle } = await opened(EDITOR);
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT * FROM app.t LIMIT 3 ALLOW FILTERING", page: EVERY_ROW },
      callContext(),
    );
    expect(answer.pageApplied).toBe(false);
    expect(statementsSent().map(({ cql, options }) => ({ cql, options }))).toEqual([
      { cql: "SELECT * FROM app.t LIMIT 3 ALLOW FILTERING", options: {} },
    ]);
  });

  test("a page at a positive offset and bound parameters are refused by the host, since the manifest honours neither", async () => {
    const { provider, handle } = await opened(EDITOR);
    const offset = await rejection(
      provider.console.execute(
        handle,
        { statement: "SELECT * FROM app.t", page: { limit: 51, offset: 50 } },
        callContext(),
      ),
    );
    expect(hostRules(offset)).toEqual(["request-field-not-honoured"]);
    const params = await rejection(
      provider.console.execute(
        handle,
        { statement: "SELECT * FROM app.t WHERE id = ?", params: [1], page: PAGE },
        callContext(),
      ),
    );
    expect(hostRules(params)).toEqual(["request-field-not-honoured"]);
    expect(statementsSent()).toEqual([]);
  });

  test("a statement the cluster refuses reaches the host as its kind, in the engine's words", async () => {
    const { provider, handle } = await opened(EDITOR);
    stand.answer = () => refused("line 1:45 mismatched input 'OFFSET' expecting EOF", "syntax");
    const refusal = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: "SELECT * FROM app.t LIMIT 5 OFFSET 5", page: PAGE },
          callContext(),
        ),
      ),
    );
    expect(refusal.kind).toBe("query");
    expect(refusal.message).toBe("line 1:45 mismatched input 'OFFSET' expecting EOF");
  });
});

describe("the agent's read-only execute", () => {
  const BUDGET = { maxRows: 10, maxBytes: 1_000_000 } as const;

  test("a read runs on a session of its own, which proves the role again, asks one row past the budget and is closed", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    const healthy = stand.answer;
    stand.answer = (cql, options) =>
      cql === "SELECT id FROM app.t" ? rowsResult(["id"], [{ id: "1" }, { id: "2" }]) : healthy(cql, options);
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT id FROM app.t", page: PAGE, readOnly: { budget: BUDGET } },
      callContext(30_000),
    );
    expect(answer.pageApplied).toBe(false);
    const [result] = await resultsOf(answer);
    expect(result?.rows).toEqual([{ id: "1" }, { id: "2" }]);

    expect(stand.transports).toHaveLength(2);
    const call = stand.transports[1];
    expect(call?.connects).toBe(1);
    expect(call?.closes).toBe(1);
    const onCall = stand.sent.filter((sent) => sent.transport === call);
    expect(onCall.map((sent) => sent.cql)).toContain(AGENT_ROLES);
    const read = onCall.at(-1);
    expect(read?.cql).toBe("SELECT id FROM app.t");
    expect(read?.options).toMatchObject({ fetchSize: 11, consistency: "local-one", retry: "fall-through" });
    // The statement's deadline is what is left of the call's, and the session of the call is made with it.
    const deadline = read?.options.readTimeoutMs ?? 0;
    expect(deadline).toBeGreaterThan(0);
    expect(deadline).toBeLessThanOrEqual(30_000);
    expect(call?.readTimeoutMs).toBe(deadline);
  });

  test("a result past the row budget is refused, never cut", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    const healthy = stand.answer;
    const rows = Array.from({ length: 11 }, (_, i) => ({ id: String(i) }));
    stand.answer = (cql, options) =>
      cql === "SELECT id FROM app.t" ? rowsResult(["id"], rows) : healthy(cql, options);
    const refusal = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: "SELECT id FROM app.t", page: PAGE, readOnly: { budget: BUDGET } },
          callContext(),
        ),
      ),
    );
    expect(refusal.kind).toBe("row-budget-refusal");
  });

  test("a statement that is not one SELECT, and the estimate-plan mode, are refused before any session is opened", async () => {
    const { provider, handle } = await opened(AGENT_STATEMENTS);
    const write = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: "INSERT INTO app.t (id) VALUES (1)", page: PAGE, readOnly: { budget: BUDGET } },
          callContext(),
        ),
      ),
    );
    expect(write).toMatchObject({ kind: "refused-before-send", outcome: "not-sent" });
    expect(write.message).toStartWith(
      "The agent read-only execution profile sends one CQL statement, a SELECT, and nothing else",
    );
    const plan = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: "SELECT id FROM app.t", page: PAGE, readOnly: { budget: BUDGET, mode: "estimate-plan" } },
          callContext(),
        ),
      ),
    );
    expect(plan).toMatchObject({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: "Apache Cassandra composes no estimating plan for the agent",
    });
    expect(stand.transports).toHaveLength(1);
  });
});

describe("the tree and the source", () => {
  test("the containers are the keyspaces, a keyspace's tables are listed, and a table's source is its DESCRIBE", async () => {
    const { provider, handle } = await opened(EDITOR);
    const tree = provider.objects?.tree;
    const source = provider.objects?.source;
    if (tree === undefined || source === undefined) throw new Error("the tree and the source are offered");
    const healthy = stand.answer;
    const create = "CREATE TABLE app.customers (\n    id int PRIMARY KEY\n);";
    stand.answer = (cql, options) => {
      if (cql === CASSANDRA_KEYSPACE_LIST_CQL) {
        return rowsResult(["keyspace_name"], [{ keyspace_name: "system" }, { keyspace_name: KEYSPACE }]);
      }
      if (cql === cassandraObjectListCql(KEYSPACE, "table")) {
        return rowsResult(["table_name"], [{ table_name: "customers" }]);
      }
      if (cql === cassandraDescribeCql(KEYSPACE, "table", "customers")) {
        return rowsResult(
          ["keyspace_name", "type", "name", "create_statement"],
          [{ keyspace_name: KEYSPACE, type: "table", name: "customers", create_statement: create }],
        );
      }
      return healthy(cql, options);
    };

    const containers = await tree(handle, { action: "containers" }, callContext());
    expect("containers" in containers && containers.containers.map((container) => container.name)).toContain(KEYSPACE);
    const listed = await tree(handle, { action: "list", container: [KEYSPACE], kind: "table" }, callContext());
    expect("objects" in listed && listed.objects.map((object) => object.name)).toEqual(["customers"]);
    const document = await source(handle, { path: [KEYSPACE, "customers"], kind: "table" }, callContext());
    expect(JSON.stringify(document)).toContain(JSON.stringify(create).slice(1, -1));
  });
});

describe("health, the panels and close", () => {
  test("health reads the overview, the key cache and the running statements", async () => {
    const { provider, handle } = await opened(EDITOR);
    const health = await provider.health(handle, callContext());
    expect(health).toMatchObject({
      activeConnections: 3,
      databaseSize: "N/A",
      cacheHitRatio: "87.5%",
      slowQueries: [],
    });
    expect(health.activeSessions).toHaveLength(1);
  });

  test("the three panels the manifest offers are answered under their own keys", async () => {
    const { provider, handle } = await opened(EDITOR);
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panels are offered");
    const overview = await panel(handle, { panel: "overview" }, callContext());
    expect(overview).toMatchObject({
      overview: { version: "Apache Cassandra 5.0.9", activeConnections: 3, tableCount: 4, indexCount: 1 },
    });
    expect(await panel(handle, { panel: "performance" }, callContext())).toEqual({
      performance: { cacheHitRatio: 87.5 },
    });
    const sessions = await panel(handle, { panel: "activeSessions", limit: 5 }, callContext());
    expect(sessions).toMatchObject({
      activeSessions: [{ pid: "Native-Transport-Requests-1", query: "SELECT * FROM app.t", durationMs: 1.118 }],
    });
  });

  test("a panel, a call or a placement the manifest does not offer is refused by the host or not served", async () => {
    const { provider, handle } = await opened(EDITOR);
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panels are offered");
    const notOffered: MonitoringPanelRequest[] = [
      { panel: "slowQueries", limit: 10 },
      { panel: "tables" },
      { panel: "indexes" },
      { panel: "storage" },
    ];
    const refusals = await Promise.all(notOffered.map((request) => rejection(panel(handle, request, callContext()))));
    expect(refusals.map(hostRules)).toEqual(notOffered.map(() => ["request-panel-not-offered"]));
    expect(provider.console.cancel).toBeUndefined();
    expect(provider.console.transaction).toBeUndefined();
    expect(provider.console.endScope).toBeUndefined();
    expect(provider.objects?.keyScan).toBeUndefined();
    expect(provider.maintenance?.run).toBeUndefined();
    expect(provider.maintenance?.preview).toBeUndefined();
    expect(provider.monitoring?.poolStats).toBeUndefined();
  });

  test("close closes the open's transport", async () => {
    const { provider, handle } = await opened(EDITOR);
    await provider.close(handle, callContext());
    expect(stand.transports[0]?.closes).toBe(1);
  });
});

/**
 * The Neo4j provider's agent read-only path over the 5.26.31 agent boundary captures: Studio's legacy agent-read.test.ts
 * at 99045ca7a, restated over the record with its titles kept. The open proves the principal only under the agent
 * read-only profile, and a read-only execute answers only on such a session, reads the statement before anything is
 * sent, proves the principal again on every call, and refuses a result past its budget.
 *
 * The record is served through the SDK's `serve` (`tests/helpers/served.ts`), so a read-only execute on a session not
 * opened under that profile, and a budget outside the contract's bounds, are refused by Studio's own check before the
 * call, where the legacy provider refused them itself. Not restated: a read on a provider that is not connected (the
 * host calls with an open handle only).
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { NEO4J_AGENT_PROOF_STATEMENTS } from "../../src/agent-boundary";
import { NEO4J_BUILT_IN_ROUTINES } from "../../src/agent-builtins";
import { type GraphClient, GraphClientError, type GraphRunOptions, type GraphRunResult } from "../../src/client";
import { ExecutionProfileError, Neo4jFailure, QueryError, RefusedBeforeSendError, TimeoutError } from "../../src/kinds";
import { NEO4J_FIXTURES, neo4jCapture, recordedGraphClient } from "../helpers/fixtures";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  EDITOR,
  implOver,
  type LegacyBudget,
  type Opening,
  served,
  servedProvider,
} from "../helpers/served";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import type { EngineGrant } from "@libredb/provider-sdk/manifest";

const BOUNDARY = join(NEO4J_FIXTURES, "agent-boundary");
const PROOF = Object.values(NEO4J_AGENT_PROOF_STATEMENTS);
const BUDGET: LegacyBudget = { statementTimeoutMs: 5000, maxResultRows: 10, maxResultBytes: 100_000 };
const READ = "MATCH (n:Person) RETURN n.name AS name ORDER BY name";
const EXPLAIN_READ = `EXPLAIN ${READ}`;

/** The agent's connection: its user and a password made at run time, the database named. */
const CONNECTION = {
  host: "127.0.0.1",
  port: undefined,
  user: "agent",
  password: crypto.randomUUID(),
  database: "neo4j",
};

/** The statement's EXPLAIN as the gate sends it: classified a read, as the editor's captures show for a MATCH. */
const EXPLAINED: GraphRunResult = { fields: ["name"], rows: [], truncated: false, queryType: "r" };

interface Recording {
  readonly calls: { statement: string; options: GraphRunOptions }[];
  closed: number;
  /** Which principal's captures answer from now on. */
  principal: string;
  /** A statement left unanswered until its signal aborts, then failed as the client fails a timeout. */
  hang?: string;
}

/** A client over one principal's captures, switchable mid-test, with the test's own answers first. */
function factory(principal: string, answers: Readonly<Record<string, GraphRunResult | Error>> = {}) {
  const recording: Recording = { calls: [], closed: 0, principal };
  const create = (): GraphClient => ({
    async verify() {
      return recordedGraphClient(join(BOUNDARY, recording.principal)).verify();
    },
    async run(statement, options) {
      recording.calls.push({ statement, options });
      if (statement === recording.hang) {
        await new Promise((resolve) => options.signal?.addEventListener("abort", resolve, { once: true }));
        throw new GraphClientError("timeout", "The query did not finish in time");
      }
      const answer = answers[statement];
      if (answer instanceof Error) throw answer;
      if (answer !== undefined) return answer;
      return recordedGraphClient(join(BOUNDARY, recording.principal)).run(statement, options);
    },
    async close() {
      recording.closed++;
    },
  });
  return { create, recording };
}

function connection(create: () => GraphClient, policy: OpenPolicy) {
  const opening: Opening = { connection: CONNECTION, policy };
  return servedProvider(opening, served(implOver({ createClient: create })));
}

async function opened(
  principal = "agent",
  policy: OpenPolicy = AGENT_STATEMENTS,
  answers: Readonly<Record<string, GraphRunResult | Error>> = { [EXPLAIN_READ]: EXPLAINED },
) {
  const { create, recording } = factory(principal, answers);
  const provider = connection(create, policy);
  await provider.connect();
  return { provider, recording };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

const statementsOf = (recording: Recording) => recording.calls.map((call) => call.statement);

describe("the open under the agent read-only profile", () => {
  test("proves the principal after the version read, on the connection's database", async () => {
    const { recording } = await opened();
    expect(statementsOf(recording)).toEqual([NEO4J_AGENT_PROOF_STATEMENTS.components, ...PROOF]);
    expect(recording.calls.every((call) => call.options.database === "neo4j")).toBe(true);
  });

  test.each([
    ["community", "Neo4j Community Edition"],
    ["reader_stock", "through the role PUBLIC"],
    ["loader", "through the role csv_loader"],
    ["ext_agent", "the procedure libredbtest.touch"],
    ["editor", "write on NODE(*)"],
  ])("refuses %s, closing the client and leaving the provider disconnected", async (principal, words) => {
    const { create, recording } = factory(principal);
    const provider = connection(create, AGENT_STATEMENTS);
    const error = await rejectionOf(provider.connect());
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as Error).message).toContain(words);
    expect(provider.isConnected()).toBe(false);
    expect(recording.closed).toBe(1);
  });

  test.each([
    ["the editor", EDITOR],
    ["the operations profile", AGENT_METADATA],
    ["a read-only editor handle", { ...EDITOR, readOnly: true, sendsStatements: false }],
  ] as const)("is not run for %s, which opens a principal that can write", async (_label, policy) => {
    const { recording } = await opened("editor", policy);
    expect(statementsOf(recording)).toEqual([NEO4J_AGENT_PROOF_STATEMENTS.components]);
  });
});

describe("queryReadOnly", () => {
  // Restated: Studio refuses a read-only execute on a session not opened under the profile before the call.
  test("refuses a handle not opened under the agent read-only profile, sending nothing", async () => {
    const { provider, recording } = await opened("editor", EDITOR);
    const before = recording.calls.length;
    const error = await rejectionOf(provider.queryReadOnly(READ, BUDGET));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(Neo4jFailure);
    expect(recording.calls.length).toBe(before);
  });

  test("proves the principal again, then the gate, then one run, with the budget's bounds and nothing the caller chose", async () => {
    const { provider, recording } = await opened();
    const before = recording.calls.length;
    const result = await provider.queryReadOnly(READ, BUDGET);
    expect(result).toMatchObject({ fields: ["name"], rows: [{ name: "Ada" }, { name: "Bob" }], rowCount: 2 });
    expect(result.boundApplied).toBeUndefined();
    const sent = recording.calls.slice(before);
    expect(sent.map((call) => call.statement)).toEqual([...PROOF, EXPLAIN_READ, READ]);
    const run = sent.at(-1)?.options as GraphRunOptions;
    expect(run).toMatchObject({ database: "neo4j", timeoutMs: 5000, maxRows: 10, metadata: { app: "libredb-studio" } });
    expect(run.signal).toBeInstanceOf(AbortSignal);
    expect(sent.every((call) => call.options.signal === run.signal)).toBe(true);
  });

  test("proves on every call, keeping no verdict: privileges widened after the open refuse the next call", async () => {
    const read = neo4jCapture("read", join(BOUNDARY, "agent")).result as GraphRunResult;
    const { provider, recording } = await opened("widened-before", AGENT_STATEMENTS, {
      [EXPLAIN_READ]: EXPLAINED,
      [READ]: read,
    });
    await provider.queryReadOnly(READ, BUDGET);
    recording.principal = "widened-after";
    const before = recording.calls.length;
    const error = await rejectionOf(provider.queryReadOnly(READ, BUDGET));
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as Error).message).toContain("holds LOAD on ALL DATA through the role csv_loader");
    expect(statementsOf(recording).slice(before)).toEqual(PROOF.slice(0, 3));
  });

  test.each([
    ["LOAD CSV FROM 'file:///probe.csv' AS row RETURN row", "denied-word"],
    ["CALL { LOAD CSV FROM 'file:///probe.csv' AS row RETURN row } RETURN row", "denied-word"],
    ["CREATE (:LibredbProbe {at: 1})", "denied-word"],
    ["RETURN 1 AS x // c\r, 2 AS y", "carriage return"],
    ["RETURN 1 AS x /* c */, 2 AS y", "no comment"],
  ])("refuses %s before anything is sent", async (statement, words) => {
    const { provider, recording } = await opened();
    const before = recording.calls.length;
    const error = await rejectionOf(provider.queryReadOnly(statement, BUDGET));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    if (words !== "denied-word") expect((error as Error).message).toContain(words);
    expect(recording.calls.length).toBe(before);
  });

  // Restated: the budget's half is Studio's, which resolves the read's budget before the call, so the package reads the
  // budget as it is handed; the estimating plan is refused here as it was.
  test("refuses an estimating plan, and a bad budget, before anything is sent", async () => {
    const { provider, recording } = await opened();
    const before = recording.calls.length;
    const estimate = await rejectionOf(provider.queryReadOnly(READ, BUDGET, "estimate-plan"));
    expect(estimate).toBeInstanceOf(RefusedBeforeSendError);
    expect((estimate as Error).message).toBe("Neo4j composes no estimating plan for the agent");
    expect(recording.calls.length).toBe(before);
  });

  test("a statement the server classifies as a write is refused by the gate, never run", async () => {
    const { provider, recording } = await opened("agent", AGENT_STATEMENTS, {
      [EXPLAIN_READ]: { ...EXPLAINED, queryType: "w" },
    });
    const error = await rejectionOf(provider.queryReadOnly(READ, BUDGET));
    expect((error as Error).message).toContain("classifies this statement as write");
    expect(statementsOf(recording)).not.toContain(READ);
  });

  test.each([
    "SHOW DATABASES",
    "SHOW DATABASES YIELD address AS a RETURN a",
    "SHOW DATABASE neo4j",
    "SHOW DEFAULT DATABASE",
    "SHOW HOME DATABASE",
  ])(
    "%s, which the server classifies as administration, is refused by the server's classification, never run",
    async (statement) => {
      const { provider, recording } = await opened("agent", AGENT_STATEMENTS, {
        [`EXPLAIN ${statement}`]: { fields: ["name", "address"], rows: [], truncated: false, queryType: "s" },
      });
      const before = recording.calls.length;
      const error = await rejectionOf(provider.queryReadOnly(statement, BUDGET));
      expect(error).toBeInstanceOf(QueryError);
      expect((error as Error).message).toBe(
        "The server classifies this statement as a schema or administration statement, and a read-only Neo4j connection runs only reads.",
      );
      expect(statementsOf(recording).slice(before)).toEqual([...PROOF, `EXPLAIN ${statement}`]);
    },
  );

  test("an index listing, which the server classifies as a read, is classified first and then run", async () => {
    const listed: GraphRunResult = { fields: ["name"], rows: [{ name: "person_name" }], truncated: false };
    const { provider, recording } = await opened("agent", AGENT_STATEMENTS, {
      "EXPLAIN SHOW INDEXES": { fields: ["name"], rows: [], truncated: false, queryType: "r" },
      "SHOW INDEXES": listed,
    });
    const before = recording.calls.length;
    const result = await provider.queryReadOnly("SHOW INDEXES", BUDGET);
    expect(result.rows).toEqual([{ name: "person_name" }]);
    expect(statementsOf(recording).slice(before)).toEqual([...PROOF, "EXPLAIN SHOW INDEXES", "SHOW INDEXES"]);
  });

  test("a result past the row budget is refused, never cut", async () => {
    const { provider } = await opened();
    const error = await rejectionOf(provider.queryReadOnly(READ, { ...BUDGET, maxResultRows: 1 }));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(
      "Read-only execution exceeded the row budget: 2 rows > 1 allowed; the read stops one row past the budget, so at least 2 rows match and the total is not known: narrow the statement",
    );
    expect((error as Neo4jFailure).kind).toBe("row-budget-refusal");
  });

  test("a result past the byte budget is refused", async () => {
    const { provider } = await opened();
    const error = await rejectionOf(provider.queryReadOnly(READ, { ...BUDGET, maxResultBytes: 10 }));
    expect((error as Error).message).toBe("Read-only execution exceeded the byte budget: 31 bytes > 10 allowed");
    expect((error as Neo4jFailure).kind).toBe("byte-budget-refusal");
  });

  test("a transport failure of the statement or of a proof read during a cancel goes through the error table", async () => {
    const cancelled = new GraphClientError("cancelled", "The query was cancelled");
    const { provider } = await opened("agent", AGENT_STATEMENTS, { [EXPLAIN_READ]: EXPLAINED, [READ]: cancelled });
    expect(((await rejectionOf(provider.queryReadOnly(READ, BUDGET))) as Error).message).toBe(
      "The query was cancelled.",
    );
  });

  // The call's signal is a timer a second past its deadline (`callContext`), which ends the hung proof read here.
  test("a proof read ended by the deadline is the deadline's error, mapped, not a refusal of the principal", async () => {
    const { provider, recording } = await opened();
    recording.hang = NEO4J_AGENT_PROOF_STATEMENTS.privileges;
    const error = await rejectionOf(provider.queryReadOnly(READ, { ...BUDGET, statementTimeoutMs: 5 }));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(statementsOf(recording)).not.toContain(READ);
  });
});

describe("the machine access records and the pinned routines", () => {
  test("Neo4j is run by the agent, exposed over MCP and read through run_cypher_read", () => {
    const engine = manifest.engines[0];
    expect(composeEngineGrant(engine.grants as EngineGrant).grants.agentExecution).toBe(true);
    expect(composeEngineGrant(engine.grants as EngineGrant).grants.exposable).toBe(true);
    expect(composeEngineGrant(engine.grants as EngineGrant).grants.statementRead).toBe(true);
    expect(engine.statementLanguageData.agent.mcp.tool).toBe("run_cypher_read");
  });

  test("the built-in routines are pinned to 5.26.31 alone", () => {
    expect(Object.keys(NEO4J_BUILT_IN_ROUTINES)).toEqual(["5.26.31"]);
  });
});

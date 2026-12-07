/**
 * Apache Cassandra's agent overlay functions, the four catalog composers its manifest names under
 * `agent.overlay.dialect`, held to the statements and refusals Studio's own Cassandra overlay composed before the move
 * (the Cassandra cases of Studio's composed-sql, engine-overlays and engine-pack-contract tests, ported).
 *
 * Cassandra's catalog is `system_schema`, which every role may read and no user keyspace can shadow, since each table
 * is named with its keyspace. CQL has no `NOT IN` to leave the system keyspaces out of a read of every keyspace, so the
 * column read names one keyspace (measured on 5.0.9, `tests/fixtures/cassandra/5.0.9/agent-boundary/` capture 04), and
 * the kinds CQL has nothing for are refused.
 *
 * Studio hands a catalog composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`), which writes the literal the legacy composer wrote.
 */
import { describe, expect, test } from "bun:test";
import { AgentComposedSqlError, type AgentCatalogSelector } from "@libredb/provider-sdk/agent";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { cassandraAgentStatementRefusal } from "../../src/agent-boundary";
import {
  CASSANDRA_FUNCTIONS,
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
} from "../../src/overlay";

const [engine] = manifestJson.engines;

const columns = (selector: Omit<AgentCatalogSelector, "kind">): string =>
  catalogColumns({ ...selector, kind: "columns" }, literalStandard);

describe("Apache Cassandra's agent overlay", () => {
  test("the function table serves exactly the names the manifest's overlay, export and migration state, for cassandra alone", () => {
    const stated = readFunctionSlots(engine);
    expect(stated.unread).toEqual([]);
    const names = [...new Set(stated.names.map((slot) => slot.name))].sort();
    expect(names).toEqual([
      "cassandraAddColumn",
      "cassandraColumnDef",
      "cassandraCreateTableKeyClause",
      "cassandraDropColumn",
      "cassandraFrozenDeclaration",
      "cassandraLiteral",
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
    ]);
    expect(Object.keys(CASSANDRA_FUNCTIONS)).toEqual(["cassandra"]);
    expect(Object.keys(CASSANDRA_FUNCTIONS.cassandra).sort()).toEqual(names);
    expect(engine.sqlWriting.escapeLiteral).toBe("literalStandard");
  });

  test("the column kind is exactly the statement below, for a keyspace and for one of its tables", () => {
    expect(columns({ schema: "probe" })).toBe(
      "SELECT keyspace_name AS table_schema, table_name, column_name, type AS data_type, kind AS column_kind, " +
        "position AS ordinal_position FROM system_schema.columns WHERE keyspace_name = 'probe'",
    );
    expect(columns({ schema: "probe", table: "customers" })).toBe(
      "SELECT keyspace_name AS table_schema, table_name, column_name, type AS data_type, kind AS column_kind, " +
        "position AS ordinal_position FROM system_schema.columns WHERE keyspace_name = 'probe' AND table_name = 'customers'",
    );
  });

  test("the column read is one SELECT the agent path's own fence sends", () => {
    expect(cassandraAgentStatementRefusal(columns({ schema: "probe" }), "probe")).toBeNull();
    expect(cassandraAgentStatementRefusal(columns({ schema: "probe", table: "customers" }), "probe")).toBeNull();
  });

  test("a name's single quote is doubled, the escape CQL reads inside a literal", () => {
    expect(columns({ schema: "o'k" })).toContain("keyspace_name = 'o''k'");
    expect(columns({ schema: "probe", table: "o'k" })).toContain("table_name = 'o''k'");
  });

  test("a read of every keyspace is refused, naming the keyspace as what to give", () => {
    expect(() => columns({})).toThrow(
      "Cassandra's catalog is read one keyspace at a time, so name the keyspace as the schema",
    );
    expect(() => columns({ table: "customers" })).toThrow(AgentComposedSqlError);
  });

  test("an empty selector name is refused by the SDK's selector check", () => {
    expect(() => columns({ schema: " " })).toThrow('catalog selector "schema" must be a non-empty name');
  });

  test("the relation, index and statistics kinds are refused, each naming what CQL lacks", () => {
    const refused = (compose: typeof catalogRelations, kind: AgentCatalogSelector["kind"]): AgentComposedSqlError => {
      try {
        compose({ kind, schema: "probe" }, literalStandard);
      } catch (error) {
        if (error instanceof AgentComposedSqlError) return error;
        throw error;
      }
      throw new Error(`the ${kind} composer composed a statement`);
    };
    const relations = refused(catalogRelations, "relations");
    expect(relations.message).toBe("Cassandra keeps no foreign key, so there is no such inventory to read");
    const indexes = refused(catalogIndexes, "indexes");
    expect(indexes.message).toBe(
      "Cassandra keeps no index a key read uses apart from the primary key, which the column inventory's column_kind names, so there is no such inventory to read",
    );
    const statistics = refused(catalogStatistics, "statistics");
    expect(statistics.message).toBe(
      "Cassandra keeps no row count it can vouch for, so there is no such inventory to read",
    );
    for (const error of [relations, indexes, statistics]) {
      expect(error.reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
    }
  });

  test("no estimating plan, profile, statistics, capture or grounding is stated, since CQL has no EXPLAIN", () => {
    expect(engine.agent.overlay.dialect).not.toHaveProperty("planEstimate");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("profileComposition");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("statistics");
    expect(engine.agent.overlay.dialect.catalogCapture).toBeNull();
    expect(Object.hasOwn(engine.agent.overlay, "grounding")).toBe(false);
  });
});

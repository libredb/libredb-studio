/**
 * Trino's agent overlay functions, the four catalog composers its manifest names under `agent.overlay.dialect`, held to
 * the answers Studio's own Trino overlay gave before the move (the describe "composeCatalogRead: Trino" of Studio's
 * composed-sql test).
 *
 * Trino reads its catalog with a SELECT on `information_schema.columns` of the connection's pinned catalog, which the
 * server filters to the tables the access control lets the user see, and every statement here is one the agent fence
 * admits. Studio hands each composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalStandard`), which is what the legacy composers wrote through. The table's two plan functions are read by
 * ./plan.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalStandard } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { trinoAgentStatementRefusal } from "../../src/agent-boundary";
import {
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
  TRINO_FUNCTIONS,
} from "../../src/overlay";

const [engine] = manifestJson.engines;

describe("Trino's agent overlay", () => {
  test("the function table serves exactly the names the manifest's overlay, typed literal and plan state, for trino alone", () => {
    expect(engine.sqlWriting.escapeLiteral).toBe("literalStandard");
    const stated = readFunctionSlots(engine);
    expect(stated.unread).toEqual([]);
    const names = [...new Set(stated.names.map((slot) => slot.name))].sort();
    expect(names).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "planStatement",
      "renderPlan",
      "trinoLiteral",
    ]);
    expect(Object.keys(TRINO_FUNCTIONS)).toEqual(["trino"]);
    expect(Object.keys(TRINO_FUNCTIONS.trino).sort()).toEqual(names);
  });

  test("it composes no estimating plan, no profile, no statistics and no capture, since the agent path sends only a SELECT", () => {
    expect(engine.agent.overlay.dialect).not.toHaveProperty("planEstimate");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("profileComposition");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("statistics");
    expect(engine.agent.overlay.dialect.catalogCapture).toBeNull();
  });
});

describe("composeCatalogRead: Trino", () => {
  const COLUMNS =
    "SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position " +
    "FROM information_schema.columns WHERE table_schema <> 'information_schema'";

  test("the column kind is exactly the statement below, narrowed by schema and table", () => {
    expect(catalogColumns({ kind: "columns" }, literalStandard)).toBe(
      `${COLUMNS} ORDER BY table_schema, table_name, ordinal_position`,
    );
    expect(catalogColumns({ kind: "columns", schema: "public", table: "o'brien" }, literalStandard)).toBe(
      `${COLUMNS} AND table_schema = 'public' AND table_name = 'o''brien' ORDER BY table_schema, table_name, ordinal_position`,
    );
    expect(trinoAgentStatementRefusal(catalogColumns({ kind: "columns", table: "a;b" }, literalStandard))).toBeNull();
  });

  test("the relation kind is the projection the other engines answer, with no rows, since Trino declares no key", () => {
    const sql = catalogRelations({ kind: "relations", schema: "public" }, literalStandard);
    expect(sql).toBe(
      "SELECT table_schema, table_name, column_name, " +
        "'' AS referenced_schema, '' AS referenced_table, '' AS referenced_column " +
        "FROM information_schema.columns WHERE 1 = 0 AND table_schema = 'public'",
    );
    expect(trinoAgentStatementRefusal(sql)).toBeNull();
  });

  test("the index and statistics kinds are refused, each naming why", () => {
    const refusal = (compose: () => string) => {
      try {
        compose();
      } catch (error) {
        if (error instanceof AgentComposedSqlError) return { reasonCode: error.reasonCode, message: error.message };
        throw error;
      }
      throw new Error("the composer composed a statement");
    };
    expect(refusal(() => catalogIndexes({ kind: "indexes", schema: "public" }, literalStandard))).toEqual({
      reasonCode: "SELECTOR_UNSUPPORTED_BY_DIALECT",
      message: "Trino keeps no index object on any connector, so there is no such inventory to read",
    });
    expect(refusal(() => catalogStatistics({ kind: "statistics", schema: "public" }, literalStandard))).toEqual({
      reasonCode: "SELECTOR_UNSUPPORTED_BY_DIALECT",
      message:
        "Trino keeps no row count a SELECT can read, only the SHOW STATS answer, which is not read here, so there is no such inventory to read",
    });
  });
});

/**
 * Couchbase's agent overlay functions, the four catalog composers its manifest names under `agent.overlay.dialect`,
 * held to the statements and refusals Studio's own Couchbase overlay composed before the move (the Couchbase cases of
 * Studio's composed-sql and engine-overlays tests, ported).
 *
 * Studio hands a catalog composer the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`,
 * `literalBackslash`), which is what the legacy composer wrote through. The table's two plan functions are read by
 * ./plan.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { AgentComposedSqlError, type AgentCatalogSelector } from "@libredb/provider-sdk/agent";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { literalBackslash } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { couchbaseAgentStatementRefusal } from "../../src/agent-boundary";
import {
  COUCHBASE_FUNCTIONS,
  catalogColumns,
  catalogIndexes,
  catalogRelations,
  catalogStatistics,
} from "../../src/overlay";

const [engine] = manifestJson.engines;

const columns = (selector: Omit<AgentCatalogSelector, "kind">): string =>
  catalogColumns({ ...selector, kind: "columns" }, literalBackslash);

describe("Couchbase's agent overlay", () => {
  test("the function table serves exactly the names the manifest states, the overlay's four, the requests' two and the plan's two, for couchbase alone", () => {
    const stated = readFunctionSlots(engine);
    expect(stated.unread).toEqual([]);
    const names = [...new Set(stated.names.map((slot) => slot.name))].sort();
    expect(names).toEqual([
      "catalogColumns",
      "catalogIndexes",
      "catalogRelations",
      "catalogStatistics",
      "couchbaseSelect",
      "couchbaseTable",
      // The plan's two functions (./plan.test.ts).
      "planStatement",
      "renderPlan",
    ]);
    expect(Object.keys(COUCHBASE_FUNCTIONS)).toEqual(["couchbase"]);
    expect(Object.keys(COUCHBASE_FUNCTIONS.couchbase).sort()).toEqual(names);
    expect(engine.sqlWriting.escapeLiteral).toBe("literalBackslash");
  });

  test("the column kind is exactly the statement below, for one collection of one scope", () => {
    expect(columns({ schema: "_default", table: "_default" })).toBe(
      "SELECT DISTINCT '_default' AS table_schema, '_default' AS table_name, p.name AS column_name, " +
        "TYPE(p.val) AS data_type FROM (SELECT RAW d FROM `_default`.`_default` AS d LIMIT 100) AS doc " +
        "UNNEST OBJECT_PAIRS(doc) AS p ORDER BY column_name, data_type",
    );
  });

  test("the column read is one SELECT the agent path's own fence sends", () => {
    expect(couchbaseAgentStatementRefusal(columns({ schema: "s1", table: "c1" }))).toBeNull();
  });

  test("a name's quote and backtick are escaped as SQL++ reads them", () => {
    const sql = columns({ schema: "o'k", table: "a`b" });
    expect(sql).toContain("'o\\'k' AS table_schema");
    expect(sql).toContain("FROM `o'k`.`a``b` AS d");
  });

  test("a read without a scope and a collection is refused, naming both as what to give", () => {
    const refusal =
      "Couchbase's collections declare no columns, so the fields are read from one collection's documents at a time: name its scope as the schema and the collection as the table";
    for (const selector of [{}, { schema: "_default" }, { table: "_default" }]) {
      expect(() => columns(selector)).toThrow(refusal);
      expect(() => columns(selector)).toThrow(AgentComposedSqlError);
    }
  });

  test("an empty selector name is refused by the SDK's selector check", () => {
    expect(() => columns({ schema: " ", table: "c1" })).toThrow('catalog selector "schema" must be a non-empty name');
  });

  test("the relation, index and statistics kinds are refused, each naming what SQL++ lacks", () => {
    const refused = (compose: typeof catalogRelations, kind: AgentCatalogSelector["kind"]): AgentComposedSqlError => {
      try {
        compose({ kind, schema: "_default" }, literalBackslash);
      } catch (error) {
        if (error instanceof AgentComposedSqlError) return error;
        throw error;
      }
      throw new Error(`the ${kind} composer composed a statement`);
    };
    const relations = refused(catalogRelations, "relations");
    expect(relations.message).toBe("Couchbase keeps no foreign key, so there is no such inventory to read");
    const indexes = refused(catalogIndexes, "indexes");
    expect(indexes.message).toBe(
      "Couchbase keeps no index list a user holding only query_select is shown, so there is no such inventory to read",
    );
    const statistics = refused(catalogStatistics, "statistics");
    expect(statistics.message).toBe(
      "Couchbase keeps no row count it can vouch for, so there is no such inventory to read",
    );
    for (const error of [relations, indexes, statistics]) {
      expect(error.reasonCode).toBe("SELECTOR_UNSUPPORTED_BY_DIALECT");
    }
  });

  test("no estimating plan, profile, statistics, capture or grounding is stated, since the agent path sends only a SELECT", () => {
    expect(engine.agent.overlay.dialect).not.toHaveProperty("planEstimate");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("profileComposition");
    expect(engine.agent.overlay.dialect).not.toHaveProperty("statistics");
    expect(engine.agent.overlay.dialect.catalogCapture).toBeNull();
    expect(Object.hasOwn(engine.agent.overlay, "grounding")).toBe(false);
  });
});

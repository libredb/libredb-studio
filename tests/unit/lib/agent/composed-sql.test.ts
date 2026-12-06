import { describe, expect, test } from "bun:test";
import {
  composeCatalogRead,
  composeEstimatingExplain,
  composeStatisticsAvailabilityProbe,
} from "@/lib/agent/composed-sql";
import { AgentComposedSqlError, MAX_CATALOG_SELECTOR_LENGTH } from "@/lib/agent/composed-sql-primitives";
import { engineServerDialect } from "@/lib/agent/languages/engines/server";
import { agentReadSqlInput, inspectAgentStatement } from "@/lib/db/operations/statement-guard";
import { AGENT_REQUIREMENT_ENGINES } from "@/lib/agent/agent-manifest";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { quoteLiteral } from "@/lib/sql/values";
import type { AgentRunWorkflowType } from "@/lib/agent/types";
import type { DatabaseType } from "@/lib/types";
import { legacyStatementLanguageTable } from "../../../helpers/legacy-register";
import { AGENT_WORKFLOW_VARIANTS, workflowAvailability } from "../../../helpers/bundled-agent-registry";
import { censusOf } from "../../../helpers/engine-census";
import { withCatalog } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";
import { PLANTED_ESTIMATE_PREFIX } from "../../../helpers/planted-sql-agent";
import { legacyEngineIds } from "../../../helpers/shipped-engines";

/**
 * `read` handed a served engine whose dialect Studio composes no catalog read for: a planted SQL package engine, its
 * catalog installed while `read` runs. LibreDB's legacy engine was this subject until its move into its provider
 * package (#3182).
 */
async function withUnservedDialect(read: (engine: DatabaseType) => void): Promise<void> {
  const planted = plantedSqlEngine();
  await withCatalog(planted.server, () => read(planted.record.id as DatabaseType));
}

const statementLanguage = legacyStatementLanguageTable();

/**
 * The SQL the SERVER composes (#329 T6, planning decision P1).
 *
 * The model never supplies a catalog statement or an EXPLAIN prefix: it supplies
 * a structured selector, and this module writes the SQL per dialect. Two families
 * of assertion carry that:
 *
 *  1. every composed statement satisfies the M1 input guard, because a composed
 *     statement the guard refuses is a tool that can never run; and
 *  2. a hostile selector becomes a quoted literal rather than statement text.
 */

const guardAccepts = (sql: string) => inspectAgentStatement(sql) === null;

/**
 * A planted provider package SQL engine stating an agent overlay, the engine of the cases of Studio's selector checks,
 * literal quoting and estimating plan composition. PostgreSQL stood in for them until it moved into its provider
 * package (#3177), where packages/provider-postgres/tests/unit/overlay.test.ts holds its own catalog reads and plan
 * prefix against the legacy golden file; no SQL engine left on the legacy path is free to stand in.
 */
const PLANTED = plantedSqlOverlay();

/** Runs `read` over the planted engine's id with its catalog installed. */
const onPlanted = (read: (id: string) => void) => withCatalog(PLANTED.catalog, () => read(PLANTED.id));

describe("composeCatalogRead — the relation and index inventories (#329 T8)", () => {
  test("every kind on every served dialect is a statement the guard admits", () =>
    // No legacy engine composes since PostgreSQL's and DuckDB's moves into their provider packages (#3177), so the
    // served dialect read here is the planted package engine's (backlog PP398).
    onPlanted((id) => {
      expect(AGENT_REQUIREMENT_ENGINES["sql-composers"]).toEqual([]);
      for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
        const sql = composeCatalogRead(id, { kind });
        expect(agentReadSqlInput.safeParse({ sql }).success, `${id}/${kind}`).toBe(true);
      }
    }));

  test("an unserved dialect is refused for every kind, never composed on a guess", async () => {
    await withUnservedDialect((engine) => {
      for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
        expect(() => composeCatalogRead(engine, { kind }), kind).toThrow(AgentComposedSqlError);
      }
    });
  });

  test("a hostile selector is quoted on the relation and index reads too", () =>
    onPlanted((id) => {
      for (const kind of ["relations", "indexes"] as const) {
        const sql = composeCatalogRead(id, { kind, table: "orders'; DROP TABLE users --" });

        expect(inspectAgentStatement(sql), kind).toBeNull();
        expect(sql, kind).toContain("''");
      }
      expect(() => composeCatalogRead(id, { kind: "indexes", table: "a\\" })).toThrow(AgentComposedSqlError);
    }));
});

/**
 * The statistics inventory (plan-mode SQL generator, work item 1).
 *
 * Every assertion here is about one of two things: that the composition reads the
 * engine's OWN estimates rather than computing anything (a scan is what makes this
 * mode unsafe to point at production), and that a table the engine holds no
 * estimate for stays IN the inventory as a table without statistics — because the
 * consumer must be able to tell "no statistics" from "zero rows", and an omitted
 * table reads as silence.
 */
describe("composeCatalogRead — the statistics inventory", () => {
  test("a hostile selector is quoted here too", () =>
    onPlanted((id) => {
      const sql = composeCatalogRead(id, { kind: "statistics", table: "orders'; DROP TABLE users --" });

      expect(inspectAgentStatement(sql)).toBeNull();
      expect(sql).toContain("''");
    }));

  test("an unserved dialect is refused with UNSUPPORTED_DIALECT rather than composed on a guess", async () => {
    await withUnservedDialect((dialect) => {
      try {
        composeCatalogRead(dialect, { kind: "statistics" });
        throw new Error(`expected a refusal for ${dialect}`);
      } catch (error) {
        expect(error, dialect).toBeInstanceOf(AgentComposedSqlError);
        expect((error as AgentComposedSqlError).reasonCode, dialect).toBe("UNSUPPORTED_DIALECT");
      }
    });
  });
});

// An unserved dialect named by its bundled type had LibreDB's legacy engine as its last subject, refused as one this
// composer serves no probe for; no engine Studio bundles is left since its move into its provider package (#3182), so a
// by-type name is refused as no type id at all, and the by-type composer goes with the legacy machinery (PP398).

describe("composeCatalogRead — a hostile selector becomes a literal, never statement text", () => {
  test("a quote in a selector cannot close the literal", () =>
    onPlanted((id) => {
      const sql = composeCatalogRead(id, { table: "orders'; DROP TABLE users --" });

      expect(inspectAgentStatement(sql)).toBeNull();
      expect(sql).toContain("''");
    }));

  test("the composed statement stays a single bounded read under an injection attempt", () =>
    onPlanted((id) => {
      for (const table of ["a'--", "a''", "a';SELECT 1;--", "a\nb", "a/*b*/c", "a;b"]) {
        const sql = composeCatalogRead(id, { table });
        expect(inspectAgentStatement(sql), `table ${JSON.stringify(table)}`).toBeNull();
      }
    }));

  test("a backslash in a selector is refused rather than quoted", () =>
    onPlanted((id) => {
      // Quoting alone is not enough for this one character: the dialect-less span
      // reader the guard uses treats a backslash as an escape inside a single-quoted
      // literal, so `'a\'` never closes. Verified below, so the refusal is pinned to
      // the reason it exists rather than to a preference.
      expect(inspectAgentStatement(`SELECT 1 FROM t WHERE n = ${quoteLiteral("a\\", undefined)}`)).toBe(
        "UNDETERMINABLE_TEXT",
      );

      for (const table of ["a\\", "a\\'; DROP TABLE users --"]) {
        try {
          composeCatalogRead(id, { table });
          throw new Error(`expected a refusal for ${JSON.stringify(table)}`);
        } catch (error) {
          expect(error).toBeInstanceOf(AgentComposedSqlError);
          expect((error as AgentComposedSqlError).reasonCode).toBe("INVALID_SELECTOR");
        }
      }
    }));

  test("refuses a blank selector rather than composing a tautology", () =>
    onPlanted((id) => {
      expect(() => composeCatalogRead(id, { table: "   " })).toThrow(AgentComposedSqlError);
      expect(() => composeCatalogRead(id, { table: "" })).toThrow(AgentComposedSqlError);
    }));

  test("refuses a selector longer than any engine's identifier limit", () =>
    onPlanted((id) => {
      const tooLong = "t".repeat(MAX_CATALOG_SELECTOR_LENGTH + 1);

      expect(() => composeCatalogRead(id, { table: tooLong })).toThrow(AgentComposedSqlError);
      expect(guardAccepts(composeCatalogRead(id, { table: "t".repeat(MAX_CATALOG_SELECTOR_LENGTH) }))).toBe(true);
    }));

  test("the blank refusal carries the INVALID_SELECTOR code", () =>
    onPlanted((id) => {
      try {
        composeCatalogRead(id, { table: " " });
        throw new Error("expected a refusal");
      } catch (error) {
        expect((error as AgentComposedSqlError).reasonCode).toBe("INVALID_SELECTOR");
      }
    }));
});

describe("composeCatalogRead — dialects this milestone does not serve", () => {
  test("refuses rather than composing SQL it has not verified", async () => {
    await withUnservedDialect((dialect) => {
      expect(() => composeCatalogRead(dialect, {}), dialect).toThrow(AgentComposedSqlError);
    });
  });

  test("the refusal carries the UNSUPPORTED_DIALECT code", async () => {
    await withUnservedDialect((engine) => {
      try {
        composeCatalogRead(engine, {});
        throw new Error("expected a refusal");
      } catch (error) {
        expect((error as AgentComposedSqlError).reasonCode).toBe("UNSUPPORTED_DIALECT");
      }
    });
  });
});

describe("composeEstimatingExplain", () => {
  // The composing engine of the next two cases is the planted package engine's: no legacy engine composes since
  // PostgreSQL's and DuckDB's moves into their provider packages (#3177; backlog PP398).
  test("every composed form is accepted by the plan-inspection input contract", () =>
    onPlanted((id) => {
      const sql = composeEstimatingExplain(id, "SELECT id FROM orders").sql;
      expect(agentReadSqlInput.safeParse({ sql }).success, id).toBe(true);
    }));

  test("a CTE is explainable on every composing engine", () =>
    onPlanted((id) => {
      const sql = composeEstimatingExplain(id, "WITH t AS (SELECT 1 AS n) SELECT n FROM t").sql;
      expect(agentReadSqlInput.safeParse({ sql }).success, id).toBe(true);
    }));

  test("a write the model smuggled in is refused by the guard rather than explained", () =>
    onPlanted((id) => {
      const sql = composeEstimatingExplain(id, "DROP TABLE users").sql;
      const parsed = agentReadSqlInput.safeParse({ sql });

      expect(parsed.success).toBe(false);
      expect(inspectAgentStatement(sql)).toBe("SIDE_EFFECT_KEYWORD");
    }));

  test("an ANALYZE the model wrote itself is still refused for the estimating descriptor", () =>
    onPlanted((id) => {
      const sql = composeEstimatingExplain(id, "SELECT id FROM orders; ANALYZE").sql;

      expect(agentReadSqlInput.safeParse({ sql }).success).toBe(false);
    }));

  test("refuses a blank statement rather than composing a bare EXPLAIN", () => {
    expect(() => composeEstimatingExplain("postgres", "   ")).toThrow(AgentComposedSqlError);
  });

  /*
    Measured on 21 calls across 16 optimization runs, 12 of them refused, and at least three
    runs lost outright to it. `qwen3:8b` does it in 9 of its 15 runs on that surface.

    This composer prepends the prefix itself, so `inspect_plan({sql: "EXPLAIN SELECT …"})`
    sent `EXPLAIN QUERY PLAN EXPLAIN SELECT …` and the model was handed one line of SQLite:

        near "EXPLAIN": syntax error

    That is unactionable when the model did not write the outer EXPLAIN, and the shared
    rules then tell it not to retry the same statement. One run tried
    `EXPLAIN QUERY PLAN SELECT …` — the only repair reachable from that message — and got
    the same error. Three runs abandoned the tool and reported nothing.

    The prefix is STRIPPED rather than refused, because the intent is unambiguous: the model
    asked for the plan of a statement and named the operation twice. This layer already
    trims whitespace without asking.
  */
  test("a statement the model already prefixed with the estimating EXPLAIN is not double-prefixed", () =>
    onPlanted((id) => {
      expect(composeEstimatingExplain(id, "EXPLAIN SELECT id FROM orders").sql).toBe(
        `${PLANTED_ESTIMATE_PREFIX} SELECT id FROM orders`,
      );
      expect(composeEstimatingExplain(id, `${PLANTED_ESTIMATE_PREFIX} SELECT id FROM orders`).sql).toBe(
        `${PLANTED_ESTIMATE_PREFIX} SELECT id FROM orders`,
      );
    }));

  /*
    The prefixes the strip removes are the engines' own declared ones (`planEstimate.prefix`), not a list the composer
    keeps: an engine whose prefix joins declares it in its overlay and every engine strips it.
  */
  test("every declared estimating prefix a model restates is stripped on every engine that composes one", () => {
    const composing = SHIPPED_DATABASE_TYPES.filter((type) => engineServerDialect(type).planEstimate !== "unsupported");
    const stripped = composing.flatMap((type) => {
      const estimate = engineServerDialect(type).planEstimate;
      return estimate !== "unsupported" && estimate.kind === "prefix" ? [estimate.prefix] : [];
    });
    // The prefixes each legacy engine's census module states (tests/helpers/engine-census), so an engine that leaves
    // the legacy registry takes its prefix with it and this case edits nothing.
    const declared = legacyEngineIds().flatMap((id) => {
      const estimate = censusOf(id).agentDialect?.planEstimate;
      return estimate !== undefined && estimate !== "unsupported" && estimate.kind === "prefix"
        ? [estimate.prefix]
        : [];
    });
    // No legacy census states a prefix since PostgreSQL's and DuckDB's moves into their provider packages (#3177), so
    // both sides are empty here; a package engine's declared prefix is stripped on every engine, held by
    // tests/unit/lib/agent/restated-prefix-derivation.test.ts (backlog PP398).
    expect(declared).toEqual([]);
    expect(new Set(stripped)).toEqual(new Set(declared));
    for (const type of composing) {
      for (const prefix of stripped) {
        expect(composeEstimatingExplain(type, `${prefix} SELECT 1`), `${type}: ${prefix}`).toEqual(
          composeEstimatingExplain(type, "SELECT 1"),
        );
      }
    }
  });

  test("EXPLAIN ANALYZE is left alone, because it asks to EXECUTE", () =>
    onPlanted((id) => {
      // A different request, and one this run may not make. Stripping it would quietly turn a
      // refused execution into an accepted estimate — the guard that refuses it must still see
      // it. Composing here is what puts the word in front of the policy layer.
      expect(composeEstimatingExplain(id, "EXPLAIN ANALYZE SELECT id FROM orders").sql).toContain("ANALYZE");
    }));

  /*
    An engine with no `EXPLAIN` keyword and no statement prefix that produces an estimating
    plan states its plan as a SESSION MODE (SQL Server's `SET SHOWPLAN_ALL ON`, which must be
    its own batch and has to be turned off again on the same connection). So its dialect
    composes NO prefix and says so in the mode instead, and the provider answers it. No
    engine Studio bundles states one since SQL Server moved into its provider package, so the
    engine is a planted package engine stating the session mode.
  */
  const sessionModeEstimate = () =>
    plantedSqlOverlay({
      edit: (engine) => {
        const dialect = (engine.agent as { overlay: { dialect: Record<string, unknown> } }).overlay.dialect;
        dialect.planEstimate = { kind: "session-mode", mode: "estimate-plan" };
      },
    });

  test("a session-mode engine composes no prefix and asks for the plan as a session mode", async () => {
    const planted = sessionModeEstimate();
    await withCatalog(planted.catalog, () => {
      const plan = composeEstimatingExplain(planted.id, "SELECT id FROM orders");

      expect(plan).toEqual({ sql: "SELECT id FROM orders", mode: "estimate-plan" });
      expect(agentReadSqlInput.safeParse({ sql: plan.sql }).success).toBe(true);
    });
  });

  test("the prefix engines ask for execution, because their prefix IS the plan request", () =>
    // The planted package engine's prefix: no legacy engine states one since PostgreSQL's and DuckDB's moves (#3177).
    onPlanted((id) => {
      const estimate = engineServerDialect(id).planEstimate;
      expect(estimate !== "unsupported" && estimate.kind === "prefix").toBe(true);
      expect(composeEstimatingExplain(id, "SELECT id FROM orders").mode, id).toBe("execute");
    }));

  test("a prefix the model wrote is still stripped on a session-mode engine, which has no prefix of its own", async () => {
    // The strip is about what the MODEL wrote, not about what this layer adds: a model
    // that prefixed `EXPLAIN` on an engine whose grammar has no such word would otherwise
    // send it to the server as part of the statement.
    // Beside the planted prefix engine, whose declared `EXPLAIN` prefix is what the strip reads: no legacy engine
    // declares one since PostgreSQL's and DuckDB's moves into their provider packages (#3177).
    const planted = sessionModeEstimate();
    const both = { ...planted.catalog, engines: new Map([...planted.catalog.engines, ...PLANTED.catalog.engines]) };
    await withCatalog(both, () => {
      expect(composeEstimatingExplain(planted.id, "EXPLAIN SELECT id FROM orders").sql).toBe("SELECT id FROM orders");
    });
  });

  test("a write the model smuggled in is refused by the guard on a session-mode engine too", async () => {
    const planted = sessionModeEstimate();
    await withCatalog(planted.catalog, () => {
      const plan = composeEstimatingExplain(planted.id, "DROP TABLE users");

      expect(agentReadSqlInput.safeParse({ sql: plan.sql }).success).toBe(false);
      // A DIFFERENT refusal from the prefix engines', and an earlier one: with no prefix in
      // front of it the statement's own operative keyword is `DROP`, so the guard stops at
      // "this is not a read" instead of reaching the side-effect scan the prefixed form
      // leaves it to. The composition is what decides which of the two fires.
      expect(inspectAgentStatement(plan.sql)).toBe("NON_READ_STATEMENT");
    });
  });

  test("a locking table hint is refused, because no engine-side control refuses it", async () => {
    // Measured on SQL Server 2022: `WITH (TABLOCKX, HOLDLOCK)` compiles to ONE root of
    // type SELECT, so the provider's admission admits it, and it then blocks every writer
    // on the table for the life of the agent's transaction. No isolation level refuses it.
    const planted = sessionModeEstimate();
    await withCatalog(planted.catalog, () => {
      const plan = composeEstimatingExplain(planted.id, "SELECT id FROM orders WITH (TABLOCKX, HOLDLOCK)");

      expect(agentReadSqlInput.safeParse({ sql: plan.sql }).success).toBe(false);
      expect(inspectAgentStatement(plan.sql)).toBe("SIDE_EFFECT_KEYWORD");
    });
  });

  test("a statement that merely mentions explain in a value is untouched", () =>
    onPlanted((id) => {
      expect(composeEstimatingExplain(id, "SELECT 'EXPLAIN' AS word FROM orders").sql).toBe(
        `${PLANTED_ESTIMATE_PREFIX} SELECT 'EXPLAIN' AS word FROM orders`,
      );
    }));
});

// DuckDB's arms, which ran each composed statement against a real embedded DuckDB, moved with its overlay into its
// provider package (packages/provider-duckdb/tests/integration/catalog-reads.test.ts), whose overlay test holds the
// composed text to the legacy golden file.

describe("the composers are reachable, which is the defect that put this file here", () => {
  /**
   * The four DuckDB functions existed and were never registered in `CATALOG_COMPOSERS`,
   * so they were dead code that typecheck, lint and the whole test suite all passed
   * over - only the 100% line-coverage gate saw them. This test fails if the
   * registration is removed again, whatever the functions themselves still say.
   *
   * It walks the shipped engines whose statement language is SQL, read from
   * their legacy register rows, rather than a name, because the defect was never about
   * DuckDB: the docblock of `CATALOG_COMPOSERS`, now each engine overlay's `catalogRead`, asserted that
   * every SQL engine agent mode reads statements on has an entry there, and until this loop existed NOTHING enforced
   * it - a hardcoded `"duckdb"` passes for ever while another SQL variant joins with no
   * composer and `inspect_schema`, `profile_table` and `inspect_plan` can only refuse on
   * it. Every SQL variant requires the composers; an engine whose language is not SQL
   * is executed through its own tools and is not walked here.
   */
  test("every SQL execution engine composes every kind rather than refusing UNSUPPORTED_DIALECT", () => {
    const composers = AGENT_REQUIREMENT_ENGINES["sql-composers"];
    for (const dialect of SHIPPED_DATABASE_TYPES.filter((type) => statementLanguage[type] === "sql")) {
      if (!composers.includes(dialect)) {
        // An engine that declares no estimating plan is held out of every workflow that requires the composers, so no
        // run there needs a plan that could only refuse; its declaration is what refuses here.
        expect(() => composeEstimatingExplain(dialect, "SELECT 1"), dialect).toThrow(AgentComposedSqlError);
        for (const [workflow, variant] of Object.entries(AGENT_WORKFLOW_VARIANTS.sql)) {
          if (!variant.requires.includes("sql-composers")) continue;
          expect(
            workflowAvailability("agent", workflow as AgentRunWorkflowType, legacyAgentEngine(dialect)),
          ).toMatchObject({
            open: false,
            cause: "requirement-unmet",
          });
        }
        continue;
      }
      for (const kind of ["columns", "relations", "indexes", "statistics"] as const) {
        expect(() => composeCatalogRead(dialect, { kind }), `${dialect}/${kind}`).not.toThrow(AgentComposedSqlError);
      }
      expect(() => composeEstimatingExplain(dialect, "SELECT 1"), dialect).not.toThrow(AgentComposedSqlError);
    }
  });
});

/**
 * Db2's catalog read runs as the agent user too, whose own schema or a public alias could hold an object named like a
 * catalog view; an unqualified name resolves to that first. So every view is named SYSCAT.<view>, the columns are read
 * from SYSIBM.COLUMNS, which keeps no stored value, the schemas the system owns are left out by SYSCAT.SCHEMATA.OWNERTYPE rather than by their names, and each kind is pinned whole here, a
 * selector's literals included.
 */
// Db2's catalog reads left with its overlay: packages/provider-db2/tests/unit/overlay.test.ts holds each kind's
// statement, and its refused estimating plan, byte for byte against Studio's answers before the move.

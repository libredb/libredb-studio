/**
 * A provider package engine's SQL agent dialect, composed from its record (docs/providers/CONTRACT.md, clauses M-32 and
 * M-67 to M-69): its catalog read, plan estimate, profile and statistics are composed through the functions its
 * manifest names, called by Studio from its own copy of the package's table with the literal writer and identifier
 * writer its declared SQL writing names; a declared catalog capture reads its kinds in order and builds its tables
 * through the package's capture builder; a declared row mapper turns a catalog read's rows into the rows the agent
 * reads through the package's function; the SQL workflows' requirement lists hold it where its dialect supplies what
 * each requires; and a restated estimating prefix it declares is stripped under the catalog that serves it.
 *
 * Every engine is planted (tests/helpers/planted-sql-overlay.ts), its id generated at run time.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { checkProviderModule, type ProviderImpl } from "@libredb/provider-sdk/calls";
import { AGENT_REQUIREMENT_ENGINES, openWorkflows, workflowAvailability } from "@/lib/agent/agent-manifest";
import { composeCatalogRead, composeEstimatingExplain } from "@/lib/agent/composed-sql";
import { engineServerDialect, engineServerOverlay } from "@/lib/agent/languages/engines/server";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { inspectSchemaTool } from "@/lib/agent/tools";
import { composeTableProfile } from "@/lib/agent/table-profile";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { servedEngines } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { identifierBacktickDoubled, literalDoubleAndBackslash } from "@/lib/db/sql-writing/shared";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import type { ColumnSchema } from "@/lib/types";
import { withCatalog } from "../../../helpers/package-catalog";
import { PLANTED_ESTIMATE_PREFIX } from "../../../helpers/planted-sql-agent";
import { plantedOverlayRun, plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";

// The catalog read of a run goes through the host core's calls, so the file installs one for its cases.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The planted overlay's dialect, as its manifest states it, for an edit. */
function dialectOf(engine: Record<string, Record<string, unknown>>): Record<string, unknown> {
  const overlay = engine.agent?.overlay as Record<string, Record<string, unknown>> | undefined;
  if (overlay === undefined) throw new Error("the planted overlay states an agent overlay");
  return overlay.dialect as Record<string, unknown>;
}

/** Every served bundled engine's id whose overlay states a dialect, read at run time. */
function bundledDialectEngines(): readonly string[] {
  return [...servedEngines().values()]
    .filter((engine) => engine.source.package === null && engineServerOverlay(engine.id).dialect !== undefined)
    .map((engine) => engine.id);
}

describe("a package engine's SQL dialect", () => {
  test("a package's declared overlay composes its catalog read through its functions, and a function the manifest names and the package does not export is refused at admission", async () => {
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, () => {
      const writing = planted.record.sqlWriting;
      expect(writing).not.toBeNull();

      expect(composeCatalogRead(planted.id, { kind: "columns", table: "orders" })).toBe(
        "SELECT name, detail FROM acme_columns WHERE kind = 'object' AND name = 'orders'",
      );
      expect(composeCatalogRead(planted.id, { kind: "statistics" })).toBe(
        "SELECT name, detail FROM acme_statistics WHERE kind = 'object'",
      );
      expect(planted.calls.map(({ name }) => name)).toEqual(["catalogColumns", "catalogStatistics"]);
      // Handed a frozen copy of the selector and the record's own literal writer, by reference.
      const [selector, writer] = planted.calls[0]?.args ?? [];
      expect(selector).toEqual({ kind: "columns", table: "orders" });
      expect(Object.isFrozen(selector)).toBe(true);
      expect(writer).toBe(writing?.escapeLiteral);

      // Every other member is the declared data.
      const dialect = engineServerDialect(planted.id);
      expect(dialect.planEstimate).toEqual({ kind: "prefix", prefix: PLANTED_ESTIMATE_PREFIX });
      const statistics = dialect.statistics;
      if (statistics === "unsupported") throw new Error("the planted overlay states statistics");
      expect([statistics.probe, statistics.limitNote]).toEqual([planted.probe, planted.limitNote]);
      const profile = dialect.profileComposition;
      if (profile === "unsupported") throw new Error("the planted overlay states a profile");
      expect([profile.incomparableType.source, profile.incomparableType.flags]).toEqual(["\\bacmeblob\\b", "i"]);
      expect(profile.uncountableType).toBeUndefined();
      expect(dialect.catalogCapture).toBe("unsupported");
      // Composed once per record.
      expect(engineServerDialect(planted.id)).toBe(dialect);

      // A bundled engine's dialect is its overlay's own object.
      for (const id of bundledDialectEngines()) {
        expect(engineServerDialect(id) as unknown).toBe(engineServerOverlay(id).dialect);
      }
    });

    // A writer the declaration names is the one handed: a quote is written as that writer writes it.
    const doubled = plantedSqlOverlay({
      edit: (engine) => {
        engine.sqlWriting = { ...engine.sqlWriting, escapeLiteral: "literalDoubleAndBackslash" };
      },
    });
    await withCatalog(doubled.catalog, () => {
      expect(composeCatalogRead(doubled.id, { kind: "indexes", table: "o'brien" })).toBe(
        `SELECT name, detail FROM acme_indexes WHERE kind = 'object' AND name = ${literalDoubleAndBackslash("o'brien")}`,
      );
      expect(doubled.calls[0]?.args[1]).toBe(literalDoubleAndBackslash);
    });

    // The admission half: a stated name the table does not export is refused, before anything is callable.
    const { record } = planted;
    const served = record.source.package;
    if (served === null) throw new Error("the planted engine is a package's");
    const exported = { ...served.record.functions[planted.id] };
    delete exported.statisticsBuild;
    const impl = {
      open: async () => ({ handle: {} }),
      close: async () => {},
      console: { execute: async () => ({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }) },
    } as unknown as ProviderImpl<unknown>;
    const refusals = checkProviderModule({
      contract: "0.1",
      manifest: served.record.manifest,
      impl,
      functions: { [planted.id]: exported },
    });
    expect(refusals.filter(({ rule }) => rule.startsWith("function"))).toEqual([
      expect.objectContaining({ rule: "function-missing" }),
    ]);
  });

  test("a package's declared capture reads its kinds in order and builds its tables through the package's function, and a builder the manifest names and the package does not export is refused at admission", async () => {
    const built = new Map([["orders", { name: "orders", kind: "table", columns: [], indexes: [], foreignKeys: [] }]]);
    const planted = plantedSqlOverlay({
      capture: {
        kinds: ["indexes", "columns"],
        kindWords: [
          { word: "base", kind: "table" },
          { word: "virtual", kind: "view" },
          { word: "constructor", kind: "table" },
        ],
        build: (_rows, kindOf) => {
          kindOf("base");
          return built as never;
        },
      },
    });
    await withCatalog(planted.catalog, () => {
      const capture = engineServerDialect(planted.id).catalogCapture;
      if (capture === "unsupported") throw new Error("the planted overlay states a capture");
      expect(capture.kinds).toEqual(["indexes", "columns"]);
      expect(Object.isFrozen(capture.kinds)).toBe(true);
      // The words as a record of the declared entries only: no word an object inherits has an entry.
      expect(Object.getPrototypeOf(capture.kindWords)).toBeNull();
      expect({ ...capture.kindWords }).toEqual({ base: "table", virtual: "view", constructor: "table" });
      expect(capture.kindWords.toString).toBeUndefined();
      expect(Object.isFrozen(capture.kindWords)).toBe(true);

      const rows = new Map([["indexes", [{ index_name: "orders_pk" }]]] as const);
      const tables = capture.build(rows, (word) => (word === "base" ? "table" : undefined));
      expect([...tables]).toEqual([...built]);
      expect(tables).not.toBe(built);
      const calls = planted.calls.filter(({ name }) => name === "captureBuild");
      expect(calls).toHaveLength(1);
      const handed = calls[0]?.args[0];
      expect(handed).toBeInstanceOf(Map);
      expect([...(handed as Map<string, unknown>)]).toEqual([...rows]);

      // A capture changes neither requirement list: the engine is held as one with none is.
      const availability = servedAvailabilityTables();
      expect(availability.requirementEngines["sql-catalog"]).toContain(planted.id);
      expect(availability.requirementEngines["sql-composers"]).toContain(planted.id);
    });

    // The admission half: a capture builder the manifest names and the table does not export is refused.
    const served = planted.record.source.package;
    if (served === null) throw new Error("the planted engine is a package's");
    const exported = { ...served.record.functions[planted.id] };
    delete exported.captureBuild;
    const impl = {
      open: async () => ({ handle: {} }),
      close: async () => {},
      console: { execute: async () => ({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false }) },
    } as unknown as ProviderImpl<unknown>;
    const refusals = checkProviderModule({
      contract: "0.1",
      manifest: served.record.manifest,
      impl,
      functions: { [planted.id]: exported },
    });
    expect(refusals.filter(({ rule }) => rule.startsWith("function"))).toEqual([
      expect.objectContaining({ rule: "function-missing", pointer: expect.stringContaining("/catalogCapture/build") }),
    ]);
  });

  test("a package engine's stated row mapper maps its catalog read's rows through the package's function", async () => {
    const marker = `m${crypto.randomUUID().replaceAll("-", "")}`;
    const mapped = plantedSqlOverlay({
      mapRows: (kind, rows) => ({
        fields: ["object_name", "read_as"],
        rows: rows.map((row) => ({ object_name: String(row.table_name), read_as: `${kind}-${marker}` })),
      }),
    });
    await withCatalog(mapped.catalog, async () => {
      const outcome = await inspectSchemaTool(plantedOverlayRun(mapped, { mode: "agent" }).context, {
        table: "orders",
      });
      if (outcome.kind !== "completed") throw new Error(`expected completed, got ${outcome.kind}`);
      // The agent reads the mapper's rows, not the engine's.
      expect(outcome.modelText).toContain(`columns-${marker}`);
      expect(outcome.modelText).toContain("object_name");
      expect(outcome.modelText).not.toContain("estimated_rows");
      const call = mapped.calls.find(({ name }) => name === "mapRows");
      expect(call?.args[0]).toBe("columns");
      expect(Object.isFrozen(call?.args[1])).toBe(true);

      // An answer of another form is Studio's refusal naming the engine's row mapper.
      const read = engineServerDialect(mapped.id).catalogRead;
      if (read === "unsupported") throw new Error("the planted overlay states a catalog read");
      expect(read.mapRows?.("columns", [{ table_name: "orders" }])).toEqual({
        fields: ["object_name", "read_as"],
        rows: [{ object_name: "orders", read_as: `columns-${marker}` }],
      });
    });
    const refusing = plantedSqlOverlay({ mapRows: () => ({ fields: ["a"], rows: [{ a: { nested: true } }] }) });
    await withCatalog(refusing.catalog, () => {
      const read = engineServerDialect(refusing.id).catalogRead;
      if (read === "unsupported") throw new Error("the planted overlay states a catalog read");
      expect(() => read.mapRows?.("columns", [{ table_name: "orders" }])).toThrow(
        /names for its catalog row mapper answered a value of another form/,
      );
    });

    // A catalog read stating no row mapper has none.
    const unmapped = plantedSqlOverlay();
    await withCatalog(unmapped.catalog, () => {
      const read = engineServerDialect(unmapped.id).catalogRead;
      if (read === "unsupported") throw new Error("the planted overlay states a catalog read");
      expect(read.mapRows).toBeUndefined();
    });
  });

  test("a package engine whose row grants no SQL language has no dialect, and none of its functions is called", async () => {
    const ungranted = plantedSqlOverlay({ grantsLanguage: false });
    await withCatalog(ungranted.catalog, () => {
      expect(engineServerDialect(ungranted.id)).toEqual({
        catalogRead: "unsupported",
        planEstimate: "unsupported",
        profileComposition: "unsupported",
        statistics: "unsupported",
        catalogCapture: "unsupported",
      });
      expect(() => composeCatalogRead(ungranted.id, { kind: "columns" })).toThrow(AgentComposedSqlError);
      expect(() => composeEstimatingExplain(ungranted.id, "SELECT 1")).toThrow(AgentComposedSqlError);
      const tables = servedAvailabilityTables();
      expect(tables.requirementEngines["sql-catalog"]).not.toContain(ungranted.id);
      expect(tables.requirementEngines["sql-composers"]).not.toContain(ungranted.id);
    });
    expect(ungranted.calls).toEqual([]);
  });

  test("the SQL workflows open on a package engine exactly where its declared dialect supplies what each requires", async () => {
    const composing = plantedSqlOverlay();
    await withCatalog(composing.catalog, () => {
      const tables = servedAvailabilityTables();
      expect(tables.requirementEngines["sql-catalog"]).toContain(composing.id);
      expect(tables.requirementEngines["sql-composers"]).toContain(composing.id);
      expect(openWorkflows("agent", composing.record, tables)).toEqual(
        expect.arrayContaining(["investigation", "query-optimization", "database-assessment", "data-analysis"]),
      );
      // The constant lists are the ones they were, the package engine appended after them.
      for (const requirement of ["sql-catalog", "sql-composers"] as const) {
        expect(AGENT_REQUIREMENT_ENGINES[requirement]).not.toContain(composing.id);
        expect(tables.requirementEngines[requirement]).toEqual([
          ...AGENT_REQUIREMENT_ENGINES[requirement],
          composing.id,
        ]);
      }
    });

    const catalogOnly = plantedSqlOverlay({
      edit: (engine) => {
        dialectOf(engine).planEstimate = null;
      },
    });
    await withCatalog(catalogOnly.catalog, () => {
      const tables = servedAvailabilityTables();
      expect(tables.requirementEngines["sql-catalog"]).toContain(catalogOnly.id);
      expect(tables.requirementEngines["sql-composers"]).not.toContain(catalogOnly.id);
      expect(workflowAvailability("agent", "query-optimization", catalogOnly.record, tables).open).toBe(false);
      const opened = openWorkflows("agent", catalogOnly.record, tables);
      expect(opened).toEqual(expect.arrayContaining(["investigation", "database-assessment", "data-analysis"]));
      expect(opened).not.toContain("query-optimization");
    });

    const noDialect = plantedSqlOverlay({
      edit: (engine) => {
        Object.assign(dialectOf(engine), { catalogRead: null, statistics: null });
      },
    });
    await withCatalog(noDialect.catalog, () => {
      const tables = servedAvailabilityTables();
      expect(tables.requirementEngines["sql-catalog"]).not.toContain(noDialect.id);
      expect(tables.requirementEngines["sql-composers"]).not.toContain(noDialect.id);
      expect(workflowAvailability("agent", "data-analysis", noDialect.record, tables).open).toBe(false);
    });
  });

  test("a package engine's estimating prefix is stripped where a model restates it, under the catalog that serves the engine", async () => {
    const planted = plantedSqlOverlay();
    const restated = `${PLANTED_ESTIMATE_PREFIX} SELECT 1`;
    const bundledPrefixed = (): { readonly id: string; readonly prefix: string } => {
      for (const id of bundledDialectEngines()) {
        const estimate = engineServerDialect(id).planEstimate;
        if (estimate !== "unsupported" && estimate.kind === "prefix") return { id, prefix: estimate.prefix };
      }
      throw new Error("no bundled engine states an estimating prefix");
    };

    await withCatalog(planted.catalog, () => {
      expect(composeEstimatingExplain(planted.id, restated)).toEqual({ sql: restated, mode: "execute" });
      const bundled = bundledPrefixed();
      expect(composeEstimatingExplain(bundled.id, restated).sql).toBe(`${bundled.prefix} SELECT 1`);
    });

    // Under a catalog that serves no such engine, only the first word is a restated prefix.
    await withCatalog(composeServerCatalog([], [], STUDIO_GRANT_REGISTER), () => {
      const bundled = bundledPrefixed();
      expect(composeEstimatingExplain(bundled.id, restated).sql).toBe(`${bundled.prefix} ACMEPLAN SELECT 1`);
    });
  });

  test("a package engine's profile quotes with its record's identifier writer and writes its shape tests through its functions", async () => {
    const backticked = plantedSqlOverlay({
      edit: (engine) => {
        engine.sqlWriting = { ...engine.sqlWriting, quoteIdentifier: "identifierBacktickDoubled" };
      },
    });
    const columns: ColumnSchema[] = [{ name: "email", type: "text", nullable: true, isPrimary: false }];
    await withCatalog(backticked.catalog, () => {
      const sql = composeTableProfile(backticked.id, { segments: ["shop", "orders"], depth: "pattern" }, columns);
      const quoted = identifierBacktickDoubled("email");
      expect(sql).toContain(`count(${quoted}) AS present_0`);
      expect(sql.endsWith(` FROM ${identifierBacktickDoubled("shop")}.${identifierBacktickDoubled("orders")}`)).toBe(
        true,
      );
      const shapeCalls = backticked.calls.filter(({ name }) => name !== "declaredSchema");
      expect(shapeCalls.map(({ name }) => name)).toEqual(["emailShapeTest", "digitRunShapeTest"]);
      expect(shapeCalls.every(({ args }) => args[0] === quoted)).toBe(true);
    });

    const refusing = plantedSqlOverlay({ functions: { emailShapeTest: () => "" } });
    await withCatalog(refusing.catalog, () => {
      expect(() => composeTableProfile(refusing.id, { segments: ["orders"], depth: "pattern" }, columns)).toThrow(
        PackageFunctionError,
      );
    });
  });
});

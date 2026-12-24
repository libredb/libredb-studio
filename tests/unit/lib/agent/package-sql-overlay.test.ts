/**
 * A provider package engine's SQL agent dialect, composed from its record: its catalog read, plan estimate, profile and
 * statistics are composed through the functions its manifest names, called by Studio from its own copy of the package's
 * table with the literal writer and identifier writer its declared SQL writing names; a declared catalog capture reads
 * its kinds in order and builds its tables through the package's capture builder; a declared row mapper turns a catalog
 * read's rows into the rows the agent reads through the package's function; the SQL workflows' requirement lists hold
 * it where its dialect supplies what each requires; and a restated estimating prefix it declares is stripped under the
 * catalog that serves it.
 *
 * Every engine is planted (tests/helpers/planted-sql-overlay.ts), its id generated at run time.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { checkProviderModule, type ExecuteRequest, type ProviderImpl } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { AGENT_REQUIREMENT_ENGINES, workflowAvailability } from "@/lib/agent/agent-manifest";
import { composeCatalogRead, composeEstimatingExplain } from "@/lib/agent/composed-sql";
import { languageServerPack, runServerPack, servedAvailabilityTables } from "@/lib/agent/languages/server";
import { engineServerDialect } from "@/lib/agent/package-dialect";
import { readCatalogForGrounding } from "@/lib/agent/tools";
import { composeTableProfile } from "@/lib/agent/table-profile";
import { identifierBacktickDoubled, literalDoubleAndBackslash } from "@/lib/db/sql-writing/shared";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import type { ColumnSchema } from "@/lib/types";
import { openWorkflows } from "../../../helpers/bundled-agent-registry";
import { withCatalog, withSqlWritingFacts } from "../../../helpers/package-catalog";
import { PLANTED_ESTIMATE_PREFIX } from "../../../helpers/planted-sql-agent";
import { plantedAnswer, plantedOverlayRun, plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";

// The catalog read of a run goes through the host core's calls, so the file installs one for its cases.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The planted overlay's dialect, as its manifest states it, for an edit. */
function dialectOf(engine: Record<string, Record<string, unknown>>): Record<string, unknown> {
  const overlay = engine.agent?.overlay as Record<string, Record<string, unknown>> | undefined;
  if (overlay === undefined) throw new Error("the planted overlay states an agent overlay");
  return overlay.dialect as Record<string, unknown>;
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
    });

    // A writer the declaration names is the one handed: a quote is written as that writer writes it.
    const doubled = plantedSqlOverlay({
      edit: (engine) => {
        withSqlWritingFacts(engine).escapeLiteral = "literalDoubleAndBackslash";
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
      const outcome = await readCatalogForGrounding(plantedOverlayRun(mapped, { mode: "agent" }).context, {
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

  test("a dialect stating no retry and no uncountable type composes neither", async () => {
    const planted = plantedSqlOverlay({
      edit: (engine) => {
        const dialect = dialectOf(engine);
        delete (dialect.catalogRead as Record<string, unknown>).retry;
        delete (dialect.profileComposition as Record<string, unknown>).uncountableType;
      },
    });
    await withCatalog(planted.catalog, () => {
      const { catalogRead, profileComposition } = engineServerDialect(planted.id);
      if (catalogRead === "unsupported" || profileComposition === "unsupported") {
        throw new Error("the planted overlay states a catalog read and a profile");
      }
      expect(Object.hasOwn(catalogRead, "retry")).toBe(false);
      expect(Object.hasOwn(profileComposition, "uncountableType")).toBe(false);
    });
  });

  test("the reading of column values calls the package's two functions, each handed the most values of a column", async () => {
    const values = new Map([["public.orders", new Map([["status", ["paid", "open"]]])]]);
    const planted = plantedSqlOverlay({
      capture: { kinds: ["columns"], kindWords: [{ word: "base", kind: "table" }], build: () => new Map() },
      columnValues: { compose: (most) => `SELECT listed FROM acme_values WHERE held <= ${most}`, build: () => values },
    });
    await withCatalog(planted.catalog, () => {
      const reading = engineServerDialect(planted.id).columnValues;
      if (reading === "unsupported") throw new Error("the planted overlay states a reading of column values");
      const rows = [{ listed: "paid" }];
      expect(reading.compose(20)).toBe("SELECT listed FROM acme_values WHERE held <= 20");
      expect(reading.build(rows, 20)).toEqual(values);
      expect(planted.calls).toEqual([
        { name: "columnValuesCompose", args: [20] },
        { name: "columnValuesBuild", args: [rows, 20] },
      ]);
    });
  });

  test("a dialect that states only its catalog read composes every other member as unsupported", async () => {
    const planted = plantedSqlOverlay({
      edit: (engine) => {
        const dialect = dialectOf(engine);
        for (const member of ["planEstimate", "profileComposition", "statistics"]) delete dialect[member];
        const catalogRead = dialect.catalogRead as Record<string, unknown>;
        for (const member of ["declaredSchema", "commandShaped", "mapRows"]) delete catalogRead[member];
      },
    });
    await withCatalog(planted.catalog, () => {
      const { catalogRead, ...others } = engineServerDialect(planted.id);
      if (catalogRead === "unsupported") throw new Error("the planted overlay states a catalog read");
      expect(Object.keys(catalogRead)).toEqual(["compose"]);
      expect(others).toEqual({
        planEstimate: "unsupported",
        profileComposition: "unsupported",
        statistics: "unsupported",
        catalogCapture: "unsupported",
        columnValues: "unsupported",
        planReading: "unverified",
      });
    });
  });

  test("an overlay that states a plan reading binds it, costed as stated, and one that states none is unverified", async () => {
    const answer = { access: "index", estimatedRows: 3 } as const;
    const uncosted = plantedSqlOverlay({ planReading: { summarise: () => answer } });
    const rows = [{ step: "SEARCH orders" }];
    await withCatalog(uncosted.catalog, () => {
      const reading = engineServerDialect(uncosted.id).planReading;
      if (reading === "unverified") throw new Error("the planted overlay states a plan reading");
      expect(reading.costed).toBe(false);
      expect(Object.isFrozen(reading)).toBe(true);
      // The package's summary is called through Studio's entry, handed a frozen copy of the rows.
      expect(reading.summarise(rows)).toEqual(answer);
      expect(uncosted.calls.map(({ name }) => name)).toEqual(["planSummarise"]);
      const [handed] = uncosted.calls[0]?.args ?? [];
      expect(handed).toEqual(rows);
      expect(handed).not.toBe(rows);
      expect(Object.isFrozen(handed)).toBe(true);
    });

    const costed = plantedSqlOverlay({ planReading: { summarise: () => answer, costed: true } });
    await withCatalog(costed.catalog, () => {
      const reading = engineServerDialect(costed.id).planReading;
      if (reading === "unverified") throw new Error("the planted overlay states a plan reading");
      expect(reading.costed).toBe(true);
    });

    const unread = plantedSqlOverlay();
    await withCatalog(unread.catalog, () => {
      expect(engineServerDialect(unread.id).planReading).toBe("unverified");
    });
  });

  test("a package's catalog retry sends the rewritten statement once, through the fence", async () => {
    const marker = `m${crypto.randomUUID().replaceAll("-", "")}`;
    // The match reads the refusal's message as the engine's grant lets Studio relay it: its own words, scrubbed.
    const planted = plantedSqlOverlay({
      ownWords: "scrubbed",
      retry: {
        matches: (message) => message.includes(marker),
        rewrite: (sql) => sql.replace("acme_columns", "acme_columns_plain"),
      },
    });
    await withCatalog(planted.catalog, async () => {
      const refusing = (request: ExecuteRequest) => {
        if (request.statement.includes("acme_columns_plain"))
          return Promise.resolve(plantedAnswer(planted, request, 1));
        return Promise.reject(providerError("query", { message: `relation ${marker} does not exist` }));
      };
      const run = plantedOverlayRun(planted, { mode: "agent", answer: refusing });
      const outcome = await readCatalogForGrounding(run.context, { table: "orders" });
      expect(outcome.kind).toBe("completed");
      // The refused read, then the rewrite, once.
      expect(run.requests.map(({ statement }) => statement)).toEqual([
        "SELECT name, detail FROM acme_columns WHERE kind = 'object' AND name = 'orders'",
        "SELECT name, detail FROM acme_columns_plain WHERE kind = 'object' AND name = 'orders'",
      ]);
      const retried = planted.calls.filter(({ name }) => name === "retryMatches" || name === "retryRewrite");
      expect(retried.map(({ name }) => name)).toEqual(["retryMatches", "retryRewrite"]);
      expect(retried[1]?.args).toEqual([run.requests[0]?.statement]);

      // A rewrite the engine refuses again is not retried a second time: the read answers the second refusal.
      const twice = plantedOverlayRun(planted, {
        mode: "agent",
        answer: () => Promise.reject(providerError("query", { message: `relation ${marker} does not exist` })),
      });
      const again = await readCatalogForGrounding(twice.context, { table: "orders" });
      expect(again).toMatchObject({ kind: "refused", refusal: { class: "database-error" } });
      expect(twice.requests).toHaveLength(2);

      // An error the match declines is the read's answer as it is, and nothing more is sent.
      const declined = plantedOverlayRun(planted, {
        mode: "agent",
        answer: () => Promise.reject(providerError("query", { message: "permission denied for acme_columns" })),
      });
      const refused = await readCatalogForGrounding(declined.context, { table: "orders" });
      expect(refused).toMatchObject({ kind: "refused", refusal: { class: "database-error" } });
      expect(declined.requests).toHaveLength(1);
    });

    // A match or a rewrite that throws is the read's failure, raised by name; nothing more is sent.
    for (const retry of [
      {
        matches: () => {
          throw new Error(marker);
        },
        rewrite: (sql: string) => sql,
      },
      {
        matches: () => true,
        rewrite: () => {
          throw new Error(marker);
        },
      },
    ]) {
      const throwing = plantedSqlOverlay({ retry });
      // oxlint-disable-next-line no-await-in-loop -- one catalog at a time.
      await withCatalog(throwing.catalog, async () => {
        const run = plantedOverlayRun(throwing, {
          mode: "agent",
          answer: () => Promise.reject(providerError("query", { message: "relation does not exist" })),
        });
        const failed = await readCatalogForGrounding(run.context, { table: "orders" }).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(failed).toBeInstanceOf(PackageFunctionError);
        expect(String((failed as Error).message)).toMatch(/names for its catalog read retry's (match|rewrite) threw/);
        expect(String((failed as Error).message)).not.toContain(marker);
        expect(run.requests).toHaveLength(1);
      });
    }
  });

  test("a rewrite the fence refuses is refused and nothing more is sent", async () => {
    const marker = `m${crypto.randomUUID().replaceAll("-", "")}`;
    const planted = plantedSqlOverlay({
      retry: { matches: () => true, rewrite: () => `DELETE FROM acme_columns WHERE tag = '${marker}'` },
    });
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted, {
        mode: "agent",
        answer: () => Promise.reject(providerError("query", { message: "relation does not exist" })),
      });
      const outcome = await readCatalogForGrounding(run.context, { table: "orders" });
      expect(outcome.kind).toBe("refused");
      // The composed read was sent; the rewrite met the statement fence as a model's statement does, and was not sent.
      expect(run.requests).toHaveLength(1);
      expect(run.requests.some(({ statement }) => statement.includes(marker))).toBe(false);
      expect(planted.calls.filter(({ name }) => name === "retryRewrite")).toHaveLength(1);
    });
  });

  test("a package's declared planning rules are its run's grounding over the family's, composed once per record, and read only under its language grant", async () => {
    const rules = [`Name each table as space.table ${crypto.randomUUID()}.`, "Read one table per statement."];
    const planning = { relations: false, rules };
    const statePlanning = (engine: Record<string, Record<string, unknown>>) => {
      Object.assign(engine.agent?.overlay as Record<string, unknown>, { planning });
    };
    const base = languageServerPack("sql");
    const planned = plantedSqlOverlay({ edit: statePlanning });
    await withCatalog(planned.catalog, () => {
      const facet = runServerPack("sql", planned.id);
      expect(facet.grounding).toEqual({ ...base.grounding, relations: false, planningRules: rules });
      expect(Object.isFrozen(facet.grounding)).toBe(true);
      // Every other member is the family's, and the facet is one object per record.
      expect(facet.adapter).toBe(base.adapter);
      expect(runServerPack("sql", planned.id)).toBe(facet);
      expect(runServerPack(undefined, planned.id)).toBe(facet);
    });

    // An engine stating no planning reads its family's pack itself.
    const plain = plantedSqlOverlay();
    await withCatalog(plain.catalog, () => {
      expect(runServerPack("sql", plain.id)).toBe(base);
    });

    // Under a row that grants no language, nothing of the overlay is read.
    const ungranted = plantedSqlOverlay({ edit: statePlanning, grantsLanguage: false });
    await withCatalog(ungranted.catalog, () => {
      expect(runServerPack("sql", ungranted.id)).toBe(base);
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
        columnValues: "unsupported",
        planReading: "unverified",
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
        delete dialectOf(engine).planEstimate;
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
        dialectOf(engine).catalogRead = null;
        delete dialectOf(engine).statistics;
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
    // The other engine stating a prefix is a second planted one: no bundled engine states one since PostgreSQL's and
    // DuckDB's moves into their provider packages (#3177).
    const otherPrefix = "EXPLAIN OTHERPLAN";
    const other = plantedSqlOverlay({
      edit: (engine) => {
        const dialect = (engine.agent as { overlay: { dialect: Record<string, unknown> } }).overlay.dialect;
        dialect.planEstimate = { kind: "prefix", prefix: otherPrefix };
      },
    });
    const both = { ...planted.catalog, engines: new Map([...planted.catalog.engines, ...other.catalog.engines]) };

    await withCatalog(both, () => {
      expect(composeEstimatingExplain(planted.id, restated)).toEqual({ sql: restated, mode: "execute" });
      expect(composeEstimatingExplain(other.id, restated).sql).toBe(`${otherPrefix} SELECT 1`);
    });

    // Under a catalog that serves no such engine, only the first word is a restated prefix.
    await withCatalog(other.catalog, () => {
      expect(composeEstimatingExplain(other.id, restated).sql).toBe(`${otherPrefix} ACMEPLAN SELECT 1`);
    });
  });

  test("a package engine's profile quotes with its record's identifier writer and writes its shape tests through its functions", async () => {
    const backticked = plantedSqlOverlay({
      edit: (engine) => {
        withSqlWritingFacts(engine).quoteIdentifier = "identifierBacktickDoubled";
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

/**
 * A provider package engine's composed statements: the statistics availability probe its declaration states and the
 * statistics read its composer writes meet the statement guard as a bundled engine's do, are audited under
 * `db.schema.read`, and are sent exactly as composed, as plain executes, on the console target of its read-only
 * metadata session (`AgentEngineSessions.composedStatements`), in plan mode and in agent mode: no `readOnly` member, no
 * page written into the statement, every row asked for and held to the run's budget after. An engine whose execute
 * serves no editor statement is refused its composed statement by name before anything opens, and the run goes on with
 * its statistics unavailable. An engine whose dialect states a catalog capture is grounded under the read-only profile,
 * so its statistics read goes on its read-only statement session. An engine Studio's review record does not list (its
 * record's `agentExecution` grant) is sent neither statement, on either session, and the run is answered that its
 * statistics are unavailable because the engine is not reviewed.
 *
 * The engine is planted (tests/helpers/planted-sql-overlay.ts); its session is a fake whose execute records each request
 * and answers the planted catalog's rows (`plantedOverlayRun`).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type Column, PAGE_MAX_BYTES, rowsSource } from "@libredb/provider-sdk/calls";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { readSchemaStatistics } from "@/lib/agent/schema-stats";
import { type AgentStatisticsStatement, readStatisticsForGrounding } from "@/lib/agent/tools";
import { getServerAuditBuffer } from "@/lib/audit";
import { StudioProfileRefusal } from "@/lib/db/errors";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { withCatalog, withEngineRecord, withHostPaging } from "../../../helpers/package-catalog";
import { type PlantedSqlOverlay, plantedOverlayRun, plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(() => forgetHostCore());

let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;
beforeEach(() => {
  getServerAuditBuffer().clear();
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => consoleSpy.mockRestore());

const BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

describe("control 3.4: a package engine's composed statements", () => {
  test("a package engine's availability probe and statistics pass the statement guard and are sent as composed on the session the run's profile names", async () => {
    for (const mode of ["planning", "agent"] as const) {
      getServerAuditBuffer().clear();
      const planted = plantedSqlOverlay();
      await withCatalog(planted.catalog, async () => {
        const run = plantedOverlayRun(planted, { mode });

        const statistics = await readSchemaStatistics(run.context);

        expect(statistics.kind).toBe("read");
        if (statistics.kind !== "read") return;
        expect(statistics.byTable.get("orders")).toEqual({ estimatedRows: 42, columns: [] });
        expect(run.requests.map(({ statement }) => statement)).toEqual([
          String(planted.probe),
          "SELECT name, detail FROM acme_statistics WHERE kind = 'object'",
        ]);
        for (const request of run.requests) {
          expect(request).toEqual({ statement: request.statement, page: { unlimited: true } });
        }
        expect(run.opened).toEqual({ metadataTree: 0, monitoring: 0, readOnlyStatements: 0, composedStatements: 2 });
        // The builder was handed the read's rows, each cell in a legacy provider's row form: an int8 as its text.
        const built = planted.calls.find(({ name }) => name === "statisticsBuild");
        expect(built?.args[0]).toEqual([{ table_name: "orders", estimated_rows: "42" }]);
        const audited = getServerAuditBuffer()
          .getAll()
          .filter((event) => event.type === "agent_operation" && event.action === "db.schema.read");
        expect(audited.length).toBeGreaterThan(0);
        expect(JSON.stringify(audited)).not.toContain(planted.marker);
      });
    }
  });

  test("a package engine that states a capture sends its statistics read on its read-only statement session, as its capture's reads are sent", async () => {
    for (const mode of ["planning", "agent"] as const) {
      const planted = plantedSqlOverlay({
        capture: { kinds: ["columns"], kindWords: [], build: () => new Map() },
      });
      await withCatalog(planted.catalog, async () => {
        const run = plantedOverlayRun(planted, { mode });

        const statistics = await readSchemaStatistics(run.context);

        expect(statistics.kind).toBe("read");
        expect(run.requests.map(({ statement }) => statement)).toEqual([
          String(planted.probe),
          "SELECT name, detail FROM acme_statistics WHERE kind = 'object'",
        ]);
        expect(run.opened).toEqual({ metadataTree: 0, monitoring: 0, readOnlyStatements: 2, composedStatements: 0 });
      });
    }
  });

  test("a package engine's composed statement is never written a page and never sent as a read-only execute", async () => {
    // An engine whose record states that Studio writes its pages is sent the statement unwritten, as one that does not.
    const paged = plantedSqlOverlay({ edit: withHostPaging() });
    await withCatalog(paged.catalog, async () => {
      expect(paged.record.paging).not.toBeNull();
      const run = plantedOverlayRun(paged);
      const outcome = await readStatisticsForGrounding(run.context, "estimates");
      expect(outcome.kind).toBe("completed");
      expect(run.requests).toEqual([
        { statement: "SELECT name, detail FROM acme_statistics WHERE kind = 'object'", page: { unlimited: true } },
      ]);
    });

    // An answer past the run's row budget is refused, none of it kept.
    const planted = plantedSqlOverlay();
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted, { estimates: BUDGETS.maxResultRows + 1 });
      const outcome = await readStatisticsForGrounding(run.context, "estimates");
      expect(outcome).toMatchObject({
        kind: "refused",
        refusal: { class: "reading-refused", reasonCode: "READING_OVER_BUDGET" },
      });
      expect(run.requests).toHaveLength(1);
      expect(run.requests[0]?.readOnly).toBeUndefined();
    });
  });

  test("a package engine's composed statement whose page the host cut by bytes is refused, and none of its rows is kept", async () => {
    const planted = plantedSqlOverlay();
    const columns: readonly Column[] = [{ name: "table_name", type: "text" }];
    const wide = "w".repeat(Math.ceil(PAGE_MAX_BYTES / 400));
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted, {
        answer: async () => ({
          results: [
            rowsSource(
              columns,
              Array.from({ length: 1000 }, () => [wide]),
            ),
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
      });

      const outcome = await readStatisticsForGrounding(run.context, "estimates");

      expect(outcome).toMatchObject({ kind: "refused", refusal: { class: "database-error", refusedBy: "studio" } });
      expect(run.requests).toHaveLength(1);
      expect(run.context.artifacts.size).toBe(0);
    });
  });

  test("an engine whose execute serves no editor statement is refused its composed statement by name before anything opens", async () => {
    const planted = plantedSqlOverlay();
    const catalog = withEngineRecord(planted.catalog, planted.id, (record) => ({
      ...record,
      offers: Object.freeze({ ...record.offers, editorStatements: false }),
    }));
    const record = catalog.engines.get(planted.id);
    if (record === undefined) throw new Error("the crafted catalog serves the planted engine");
    await withCatalog(catalog, async () => {
      const run = plantedOverlayRun(planted, { record });

      const outcome = await readStatisticsForGrounding(run.context, "availability");

      expect(outcome).toMatchObject({ kind: "refused", refusal: { class: "reading-refused" } });
      expect(outcome.kind === "refused" && outcome.modelText).toContain(planted.id);
      expect(run.opened.composedStatements).toBe(0);
      expect(run.requests).toEqual([]);
      expect(await readSchemaStatistics(run.context)).toEqual({
        kind: "unavailable",
        reasonCode: "STATISTICS_READ_REFUSED",
      });
      expect(run.opened.composedStatements).toBe(0);
    });
  });
});

/** The planted engine's catalog with its record's `agentExecution` grant set to `agentExecution`, and that record. */
function reviewedAs(planted: PlantedSqlOverlay, agentExecution: boolean) {
  const catalog = withEngineRecord(planted.catalog, planted.id, (record) => ({
    ...record,
    grants: Object.freeze({ ...record.grants, agentExecution }),
  }));
  const record = catalog.engines.get(planted.id);
  if (record === undefined) throw new Error("the crafted catalog serves the planted engine");
  return { catalog, record };
}

/** The `db.schema.read` events the audit buffer holds. */
const schemaReads = () =>
  getServerAuditBuffer()
    .getAll()
    .filter((event) => event.type === "agent_operation" && event.action === "db.schema.read");

/** The two modes a run reads statistics in, and the two statements of the read. */
const MODES: readonly ("planning" | "agent")[] = ["planning", "agent"];
const STATEMENTS: readonly AgentStatisticsStatement[] = ["availability", "estimates"];

const NOTHING_OPENED = { metadataTree: 0, monitoring: 0, readOnlyStatements: 0, composedStatements: 0 };

describe("control 3.42: an engine the review record does not list", () => {
  test("its statistics read sends neither statement, opens nothing and answers that the engine is not reviewed, in plan mode and in agent mode", async () => {
    for (const mode of MODES) {
      getServerAuditBuffer().clear();
      const planted = plantedSqlOverlay();
      const { catalog, record } = reviewedAs(planted, false);
      await withCatalog(catalog, async () => {
        const run = plantedOverlayRun(planted, { record, mode });

        expect(await readSchemaStatistics(run.context)).toEqual({
          kind: "unavailable",
          reasonCode: "ENGINE_NOT_REVIEWED",
        });
        expect(run.requests).toEqual([]);
        expect(run.opened).toEqual(NOTHING_OPENED);
        expect(planted.calls.some(({ name }) => name === "statisticsBuild")).toBe(false);
        expect(schemaReads()).toEqual([]);
      });
    }
  });

  test("an engine that states no availability probe is not sent its estimates either", async () => {
    const planted = plantedSqlOverlay({ probe: null });
    const { catalog, record } = reviewedAs(planted, false);
    await withCatalog(catalog, async () => {
      const run = plantedOverlayRun(planted, { record });

      expect(await readSchemaStatistics(run.context)).toEqual({
        kind: "unavailable",
        reasonCode: "ENGINE_NOT_REVIEWED",
      });
      expect(run.requests).toEqual([]);
      expect(run.opened).toEqual(NOTHING_OPENED);
    });
  });

  test("the statistics read itself refuses the engine by name, whichever statement it is asked for, before anything opens", async () => {
    const planted = plantedSqlOverlay();
    const { catalog, record } = reviewedAs(planted, false);
    await withCatalog(catalog, async () => {
      const run = plantedOverlayRun(planted, { record });

      for (const statement of STATEMENTS) {
        const refused = await readStatisticsForGrounding(run.context, statement).then(
          () => null,
          (error: unknown) => error,
        );
        expect(refused).toBeInstanceOf(StudioProfileRefusal);
        expect(refused instanceof StudioProfileRefusal && refused.reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");
      }
      expect(run.requests).toEqual([]);
      expect(run.opened).toEqual(NOTHING_OPENED);
      expect(schemaReads()).toEqual([]);
    });
  });

  test("an engine that states a capture, grounded under the read-only profile, is answered the same and its read-only statement session is never asked for", async () => {
    const planted = plantedSqlOverlay({
      capture: { kinds: ["columns"], kindWords: [], build: () => new Map() },
    });
    const { catalog, record } = reviewedAs(planted, false);
    await withCatalog(catalog, async () => {
      const run = plantedOverlayRun(planted, { record });

      expect(await readSchemaStatistics(run.context)).toEqual({
        kind: "unavailable",
        reasonCode: "ENGINE_NOT_REVIEWED",
      });
      expect(run.requests).toEqual([]);
      expect(run.opened).toEqual(NOTHING_OPENED);
    });
  });

  test("the control: the same engine with the grant is sent both statements on its read-only metadata session", async () => {
    const planted = plantedSqlOverlay();
    const { catalog, record } = reviewedAs(planted, true);
    await withCatalog(catalog, async () => {
      const run = plantedOverlayRun(planted, { record });

      const statistics = await readSchemaStatistics(run.context);

      expect(statistics.kind).toBe("read");
      expect(run.requests.map(({ statement }) => statement)).toEqual([
        String(planted.probe),
        "SELECT name, detail FROM acme_statistics WHERE kind = 'object'",
      ]);
      expect(run.opened).toEqual({ ...NOTHING_OPENED, composedStatements: 2 });
    });
  });

  test("a failure of a reviewed engine's statistics builder is raised, never answered as an engine that is not reviewed", async () => {
    const defect = new Error("the planted statistics builder failed");
    const planted = plantedSqlOverlay({
      functions: {
        statisticsBuild: () => {
          throw defect;
        },
      },
    });
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted);

      const answered = await readSchemaStatistics(run.context).then(
        (statistics) => statistics,
        (error: unknown) => error,
      );

      expect(answered).toBeInstanceOf(Error);
      expect(answered).not.toBeInstanceOf(StudioProfileRefusal);
      expect(run.requests).toHaveLength(2);
    });
  });
});

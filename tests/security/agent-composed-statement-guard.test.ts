import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getServerAuditBuffer } from "@/lib/audit";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { withCatalog } from "../helpers/package-catalog";
import { type PlantedSqlOverlay, plantedOverlayRun, plantedSqlOverlay } from "../helpers/planted-sql-overlay";

/**
 * Control 3.4 and 3.5: a statement the server composes meets the statement guard on every profile it is sent under.
 *
 * The statistics read is the one statement the agent sends outside the read-only statement path, under the operations
 * profile, where no read-only transaction contains it. So the guard every other agent statement meets is the boundary there
 * too: a composition the guard refuses is never sent, nothing is acquired for it, and the refusal is audited as the
 * pipeline's input denial, with no statement text.
 *
 * The composition is planted, since no shipped engine composes one the guard refuses
 * (`tests/unit/lib/agent/schema-stats.test.ts` holds that): a provider package engine's own composer
 * appends a second statement, or its declared probe holds two (tests/helpers/planted-sql-overlay.ts), each carrying a
 * marker generated at run time. A bundled engine's case, PostgreSQL's under the execution profile, left with
 * PostgreSQL's move into its provider package (#3177).
 */

const { readStatisticsForGrounding } = await import("@/lib/agent/tools");
const { packSchemaStatistics, readSchemaStatistics } = await import("@/lib/agent/schema-stats");

// A provider package engine's statistics read is sent through the host core's console execute.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;
let logSpies: ReturnType<typeof spyOn<Console, "error">>[];

beforeEach(() => {
  getServerAuditBuffer().clear();
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
  logSpies = (["error", "warn", "info", "debug"] as const).map((level) =>
    spyOn(console, level).mockImplementation(() => {}),
  );
});

afterEach(() => {
  consoleSpy.mockRestore();
  for (const spy of logSpies) spy.mockRestore();
});

/** Everything both audit destinations recorded, and every log line, as one string to scan. */
function auditedText(): string {
  const lines = [consoleSpy, ...logSpies]
    .flatMap((spy) => spy.mock.calls.map((call) => call.map((part) => String(part)).join(" ")))
    .join("\n");
  return `${JSON.stringify(getServerAuditBuffer().getAll())}\n${lines}`;
}

/** A planted overlay engine whose declared probe holds a second statement carrying its marker. */
function twoStatementProbe(): PlantedSqlOverlay {
  const marker = `m${crypto.randomUUID().replaceAll("-", "")}`;
  const planted = plantedSqlOverlay({
    probe: `SELECT name FROM acme_statistics_present; DELETE FROM acme_statistics_present WHERE tag = '${marker}'`,
  });
  return { ...planted, marker };
}

describe("control 3.4, 3.5: a composed statistics statement the statement guard refuses", () => {
  test("under the operations profile a statistics availability probe the guard refuses is never sent, and is audited with no statement text", async () => {
    const planted = twoStatementProbe();
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted);

      const outcome = await readStatisticsForGrounding(run.context, "availability");

      expect(outcome).toMatchObject({
        kind: "refused",
        refusal: { class: "policy-denied", reasonCode: "INPUT_VALIDATION_FAILED" },
      });
      expect(run.opened.composedStatements).toBe(0);
      expect(run.requests).toEqual([]);
      expect(getServerAuditBuffer().getAll()).toEqual([
        expect.objectContaining({
          type: "agent_operation",
          action: "db.schema.read",
          target: "agent/operations/decision",
          result: "failure",
          reason: "agent_input_validation_failed",
        }),
      ]);
      expect(auditedText()).not.toContain("DELETE");
      expect(auditedText()).not.toContain(planted.marker);
      const statistics = await readSchemaStatistics(plantedOverlayRun(planted).context);
      expect(statistics).toMatchObject({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
    });
  });

  test("a package's composition the guard refuses is never sent, and is audited with no statement text", async () => {
    const marker = `m${crypto.randomUUID().replaceAll("-", "")}`;
    const appending = plantedSqlOverlay({
      functions: {
        catalogStatistics: () => `SELECT name FROM acme_statistics; DELETE FROM t WHERE tag = '${marker}'`,
      },
    });
    for (const planted of [{ ...appending, marker }, twoStatementProbe()]) {
      getServerAuditBuffer().clear();
      await withCatalog(planted.catalog, async () => {
        const run = plantedOverlayRun(planted);

        const statistics = await readSchemaStatistics(run.context);

        expect(statistics).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
        // Only a statement the guard admitted opened the session and was sent: the appending composer's probe, which is
        // one statement, and nothing of the two-statement probe's.
        expect(run.requests.map(({ statement }) => statement)).toEqual(
          planted.probe === null || planted.probe.includes(planted.marker) ? [] : [planted.probe],
        );
        expect(run.opened).toEqual({
          metadataTree: 0,
          monitoring: 0,
          readOnlyStatements: 0,
          composedStatements: run.requests.length,
        });
        expect(getServerAuditBuffer().getAll()).toContainEqual(
          expect.objectContaining({
            action: "db.schema.read",
            result: "failure",
            reason: "agent_input_validation_failed",
          }),
        );
        // Nowhere a bundled composition's text does not go: no audit event, no log line, no prompt.
        expect(auditedText()).not.toContain(planted.marker);
        expect(packSchemaStatistics({ objects: [] }, statistics)).not.toContain(planted.marker);
      });
    }
  });

  // The case of the same statement refused the same way under the execution profile ran on PostgreSQL's legacy
  // provider, whose composed catalog grounded under that profile; it left with PostgreSQL's move into its provider
  // package (#3177), since no legacy engine left grounds through a composed catalog.
});

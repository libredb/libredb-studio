/**
 * Each agent mode gate the browser reads answers Studio's grant of its claim, never Studio's review record of it
 * (docs/providers/CONTRACT.md, clause M-83): the agent posture reads the granted statement language from the engine's
 * entry in the browser's engine catalog, whose grants the client catalog copies from each legacy record's grants
 * (`legacyEngineGrants`), and workflow availability and the operations requirement read the granted statement language
 * and agent readings from the tests' legacy availability engine (`legacyAgentEngine`), the same grants. The engine pack
 * resolver, the readings `inspect_operations` offers, the run ledger's reading check and the MCP served set and arms
 * read the engine record's grant instead, held by tests/unit/lib/agent/record-grant-readers.test.ts and
 * tests/unit/mcp/record-grant-readers.test.ts.
 *
 * Under tests/isolated because it replaces `@/lib/db/claim-grants` with `mock.module()` before it imports any gate,
 * which holds only while this file is the first in its bun process to evaluate them. The grant module is the real one
 * with shipped engines' legacy grants changed, so every gate below answers differently from its engine's record, and
 * only the grant can be what it read.
 */
import { describe, expect, mock, test } from "bun:test";

const realGrants = { ...(await import("@/lib/db/claim-grants")) };
/**
 * The legacy grants planted over the real ones: LibreDB, the one legacy engine left since PostgreSQL's and DuckDB's moves
 * into their provider packages (#3177), granted no language and no reading.
 */
const PLANTED: Readonly<Record<string, object>> = Object.freeze({
  libredb: Object.freeze({ statementLanguage: null, agentReadings: Object.freeze([]) }),
});
mock.module("@/lib/db/claim-grants", () => ({
  ...realGrants,
  legacyEngineGrants: (id: string) =>
    Object.hasOwn(PLANTED, id)
      ? Object.freeze({ ...realGrants.legacyEngineGrants(id), ...PLANTED[id] })
      : realGrants.legacyEngineGrants(id),
}));

const { legacyRegisterTable } = await import("../helpers/legacy-register");
const { agentPosture } = await import("@/lib/agent/posture");
const { operationsWorkflowOpens } = await import("@/lib/agent/agent-manifest");
const { workflowAvailability } = await import("../helpers/bundled-agent-registry");
const { legacyAgentEngine } = await import("../helpers/legacy-agent-engine");
const { bundledClientCatalog } = await import("../helpers/engine-catalog");

describe("the agent mode gates", () => {
  test("each agent mode gate answers Studio's grant of its claim, not the record", () => {
    // The record holds the row the planted grant differs from.
    expect(legacyRegisterTable("statementLanguage").libredb).toBe("libredbkv");
    // The vacuity control, a second legacy engine whose grant is its record's row and still opens at the gate, left
    // with PostgreSQL's and DuckDB's moves into their provider packages: LibreDB is the one legacy engine left, planted
    // here (backlog PP398).

    // The posture is the unsupported one, availability refuses the language libredb still requests as not reviewed,
    // and plan mode persists no language.
    expect(
      agentPosture({
        catalog: bundledClientCatalog(),
        mode: "agent",
        engine: "libredb",
        engineLabel: "LibreDB",
        handover: false,
      }).title,
    ).toBe("Agent mode has no read-only statement path on LibreDB");
    expect(workflowAvailability("agent", "data-analysis", legacyAgentEngine("libredb"))).toEqual({
      open: false,
      cause: "not-reviewed",
    });
    expect(workflowAvailability("planning", "data-analysis", legacyAgentEngine("libredb"))).toEqual({
      open: true,
      statementLanguage: null,
      variant: null,
    });

    // The records hold the readings the planted grants take away.
    expect(legacyRegisterTable("agentReadings").libredb?.length).toBeGreaterThan(0);
    // The operations workflow does not open on an engine granted no reading, and refuses with the requirement's
    // sentence; one granted its readings still opens.
    expect(operationsWorkflowOpens(legacyAgentEngine("libredb"))).toBe(false);
    // The control of an engine granted its readings left with Databend's move: LibreDB, one of the legacy engines
    // still offering one, is the planted subject here.
    expect(workflowAvailability("agent", "operations", legacyAgentEngine("libredb"))).toEqual({
      open: false,
      cause: "requirement-unmet",
      sentence: expect.stringContaining("Agent mode takes no operational reading on this engine"),
    });
  });
});

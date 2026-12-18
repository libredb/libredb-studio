/**
 * The MCP grants every published engine record holds.
 */
import { describe, test, expect } from "bun:test";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";

/**
 * `mcp.statementRead`, as Studio grants it on every published engine record: whether an MCP client may run a statement
 * on an engine, a second claim beside `mcp.exposable` so that MCP read opens per engine by its own reviewed change, never
 * as a side effect of the engine joining agent mode. It can only narrow what exposure and agent execution allow.
 */
describe("every published record's MCP statement read", () => {
  const records = [...publishedServerCatalog().engines.values()];

  test("is false wherever exposure is false", () => {
    const unexposed = nonEmptySubjects(
      "the published engines exposure does not offer",
      records.filter(({ grants }) => !grants.exposable),
    );
    for (const { id, grants } of unexposed) expect([id, grants.statementRead]).toEqual([id, false]);
  });

  test("is true only for an engine agent mode executes statements on", () => {
    const open = nonEmptySubjects(
      "the published engines granted MCP statement read",
      records.filter(({ grants }) => grants.statementRead),
    );
    expect(open.filter(({ grants }) => !grants.agentExecution).map(({ id }) => id)).toEqual([]);
  });
});

/**
 * `mcp.agentCredentialRequired`, as Studio grants it on every served engine record, a legacy row's or a package's
 * (`grantEngine` in src/lib/db/claim-grants.ts): the engines MCP reads only under a seed's own agent credential, never
 * under the connection's login. It can only narrow what MCP already offers, and only on an engine a seed can give an
 * agent credential to, or the seed could never be read at all. The published catalog is read, so an engine that moves
 * into its package keeps the rule; the non-vacuity check fails the day no served engine is granted the requirement,
 * when the rule would hold of nothing.
 */
describe("every served record's MCP agent credential requirement", () => {
  test("is true only where exposure offers the engine and a seed of it may carry an agent credential", () => {
    const required = [...publishedServerCatalog().engines.values()].filter(
      (engine) => engine.grants.agentCredentialRequired,
    );
    expect(required.length).toBeGreaterThan(0);
    for (const engine of required) {
      expect([engine.id, engine.grants.exposable, engine.grants.agentCredential !== null]).toEqual([
        engine.id,
        true,
        true,
      ]);
    }
  });
});

// The legacy rows' read roots requirement and local-file engines were held to each legacy engine's census and
// connection form; the legacy rows went with the legacy adapter in M18a (#3204).

// The legacy rows' host path fields and their server level without a database were held to what each shipped legacy
// provider built by the provider factory declared; none was left to build, and the factory's build went in M18a (#3204).

// The legacy rows' single-writer file had LibreDB as its last subject: no engine is served by the legacy path since
// its move into its provider package (#3182); a package engine's single-writer grant is its manifest's, and the
// legacy rows go with the legacy machinery (backlog PP398).

// The legacy rows' one-session reasons had LibreDB as their last subject: no engine is served by the legacy path
// since its move into its provider package (#3182), and the legacy rows go with the legacy machinery (backlog PP398).

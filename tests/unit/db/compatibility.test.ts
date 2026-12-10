/**
 * The connectable product count (issue #424, Phase 0) and the MCP grants every published engine record holds. A
 * wire-compatible relative is the one a provider package's manifest declares, with the versions a live probe tested,
 * which the package's own manifest test holds; Studio holds no relative of its own.
 */
import { describe, test, expect } from "bun:test";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { connectableProductCount } from "@/lib/db/compatibility";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";
import { admittedFor, admittedManifest, withDeclaredRelative } from "../../helpers/package-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";

describe("the connectable product count", () => {
  test("connectableProductCount counts the served external engines and each served engine's declared relatives", () => {
    // Not the shipped drivers plus the relatives, which is what this function counted
    // before and what made it disagree with the number README.md publishes: the embedded
    // provider is a driver we ship and not a product anyone connects to, so counting it
    // here overstated the claim by one.
    const none = composeServerCatalog([], [], STUDIO_GRANT_REGISTER).engines;
    expect(connectableProductCount(none)).toBe(0);
    // A package's external engine counts once, and each relative its manifest declares once more.
    const pkg = admittedFor(
      "acme-compat-count",
      admittedManifest("acmecompatcount", undefined, [], (manifest) =>
        withDeclaredRelative(manifest, "acmecompatcount", { product: "Acme Counted Relative", tested: ["1.0"] }),
      ),
    );
    expect(pkg.manifest.engines[0]?.location).toBe("external");
    const composed = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER);
    expect(connectableProductCount(composed.engines)).toBe(2);
  });
});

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

/**
 * Wire-compatibility registry tests (issue #424, Phase 0).
 *
 * The registry publishes a claim - "this engine works through that driver" - so
 * the tests here are mostly about what the registry is FORBIDDEN to contain. The
 * claim discipline in #424 says a name counts only after a live gate-4 probe, and
 * an unprobed entry is indistinguishable from a probed one to a reader. So the
 * "every entry carries a probed version" test below is not a formality: it is the
 * enforcement mechanism for that rule, moved out of a policy sentence and into CI.
 */
import { describe, test, expect } from "bun:test";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { WIRE_COMPATIBLE_ENGINES, compatibleEnginesFor, connectableProductCount } from "@/lib/db/compatibility";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects, publishedEngineIds } from "../../helpers/served-subjects";
import { admittedFor, admittedManifest, withDeclaredRelative } from "../../helpers/package-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";

describe("wire-compatibility registry", () => {
  // PostgreSQL's relatives, among them Percona Distribution for PostgreSQL, ParadeDB and OrioleDB, are its provider
  // package's declared compatibility since its move (#3177), which the package's manifest test holds.

  test("every entry names a driver we actually ship", () => {
    // A bundled engine's driver, or a listed provider package's, which every server channel ships.
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      expect(publishedEngineIds()).toContain(engine.via);
    }
  });

  test("every entry carries the server version a live probe reported", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      expect(engine.probedVersion.trim().length).toBeGreaterThan(0);
    }
  });

  test("no engine name is listed twice", () => {
    const names = WIRE_COMPATIBLE_ENGINES.map((e) => e.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  test("compatibleEnginesFor returns only the engines served by that driver", () => {
    for (const type of publishedEngineIds()) {
      const engines = compatibleEnginesFor(type);
      expect(engines.every((e) => e.via === type)).toBe(true);
      expect(engines.length).toBe(WIRE_COMPATIBLE_ENGINES.filter((e) => e.via === type).length);
    }
  });

  test("compatibleEnginesFor tolerates a type outside the shipped union", () => {
    expect(compatibleEnginesFor("not-a-database")).toEqual([]);
  });

  // Db2 ships from its provider package, whose manifest's compatibility names no relative (packages/provider-db2).
  test("duckdb is a relative of nothing", () => {
    // DuckDB speaks no wire protocol at all - it is an in-process library reading a file - so no engine can be
    // compatible with it by pretending to be it, and an empty relatives list here is a measured fact rather than work
    // not yet done. DuckDB itself is served by its provider package, whose manifest states its own compatibility.
    expect(compatibleEnginesFor("duckdb")).toEqual([]);
    for (const engine of WIRE_COMPATIBLE_ENGINES) expect(engine.via).not.toBe("duckdb");
  });

  test("connectableProductCount counts the served external engines and each served engine's declared relatives", () => {
    // Not the shipped drivers plus the relatives, which is what this function counted
    // before and what made it disagree with the number README.md publishes: the embedded
    // provider is a driver we ship and not a product anyone connects to, so counting it
    // here overstated the claim by one.
    const none = composeServerCatalog([], [], STUDIO_GRANT_REGISTER).engines;
    expect(connectableProductCount(none)).toBe(WIRE_COMPATIBLE_ENGINES.length);
    // A package's external engine counts once, and each relative its manifest declares once more.
    const pkg = admittedFor(
      "acme-compat-count",
      admittedManifest("acmecompatcount", undefined, [], (manifest) =>
        withDeclaredRelative(manifest, "acmecompatcount", { product: "Acme Counted Relative", tested: ["1.0"] }),
      ),
    );
    expect(pkg.manifest.engines[0]?.location).toBe("external");
    const composed = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER);
    expect(connectableProductCount(composed.engines)).toBe(connectableProductCount(none) + 2);
  });

  test("a query-only engine always carries a caveat saying so", () => {
    // The live probes forced this distinction: Databend answers SQL and nothing else
    // through the provider, while Citus matches PostgreSQL surface for surface.
    // Publishing both as "compatible" is exactly the overclaim #424 forbids, so a
    // query-only tier is not allowed to be silent about it.
    for (const engine of WIRE_COMPATIBLE_ENGINES.filter((e) => e.tier === "query-only")) {
      expect(engine.caveats.length).toBeGreaterThan(0);
    }
  });

  test("a partial engine names at least one thing that does not work", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES.filter((e) => e.tier === "partial")) {
      expect(engine.caveats.length).toBeGreaterThan(0);
    }
  });

  test("every entry declares a known tier", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      expect(["full", "partial", "query-only"]).toContain(engine.tier);
    }
  });

  test("caveats are one-line strings, because they render inline in the connection dialog", () => {
    for (const engine of WIRE_COMPATIBLE_ENGINES) {
      for (const caveat of engine.caveats) {
        expect(caveat).not.toContain("\n");
        expect(caveat.trim().length).toBeGreaterThan(0);
      }
    }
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

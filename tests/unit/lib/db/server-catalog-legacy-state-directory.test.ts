/**
 * The set rule over state directories (`catalogConflicts` in src/lib/db/server-catalog-compose.ts) counts a legacy
 * record's declaration among the claimants: a package stating its name, or its variable, is refused as
 * state-directory. The legacy record is planted: this file replaces the legacy records module
 * (src/lib/provider-host/legacy-adapter/records.ts) with one holding a planted record, LibreDB's published record under
 * an id of its own stating a planted state directory, since no shipped engine is served by a legacy record after
 * LibreDB's move, the last legacy engine's (the legacy machinery goes with backlog PP398). The package claimants of the
 * same rule are held in tests/unit/lib/db/server-catalog.test.ts, "the set rules".
 *
 * The replacement names the module's exports explicitly, `LEGACY_OFFERS` and `LEGACY_ENGINES`, so it must follow that
 * module's export list: bun fails this file at load when a module it loads imports a name the list lacks. The real
 * values are read and kept in constants before the module is replaced, so the replacement never reads itself through
 * bun's live-patched module namespace. bun replaces a module for the whole process, and the test runner runs each file
 * in a process of its own (tests/run-tests.ts), so the replacement reaches no other file.
 */
import { describe, expect, mock, test } from "bun:test";

const records = await import("@/lib/provider-host/legacy-adapter/records");
const REAL_OFFERS = records.LEGACY_OFFERS;
const REAL_ENGINES = records.LEGACY_ENGINES;
const { publishedServerCatalog } = await import("../../../helpers/planted-client-catalog");

/** The state directory planted on the legacy record: a name and a variable no shipped engine states. */
const PLANTED = Object.freeze({ name: "acme-legacy-state", environment: "ACME_LEGACY_STATE_ROOT" });
const PLANTED_ID = "acmelegacystate";
const libredb = publishedServerCatalog().engines.get("libredb");
if (libredb === undefined) throw new Error("the published catalog serves no libredb");
const ENGINES = new Map(REAL_ENGINES);
ENGINES.set(PLANTED_ID, Object.freeze({ ...libredb, id: PLANTED_ID, stateDirectory: PLANTED }) as never);
mock.module("@/lib/provider-host/legacy-adapter/records", () => ({
  LEGACY_OFFERS: REAL_OFFERS,
  LEGACY_ENGINES: ENGINES,
}));

const { catalogConflicts } = await import("@/lib/db/server-catalog-compose");
const { STUDIO_GRANT_REGISTER } = await import("@/lib/db/claim-grants");
const { admittedFor, admittedManifest, withStateDirectory } = await import("../../../helpers/package-catalog");
type AdmittedForCatalog = Parameters<typeof catalogConflicts>[0][number];

describe("the set rules", () => {
  const named = (packages: readonly AdmittedForCatalog[]) =>
    catalogConflicts(packages, STUDIO_GRANT_REGISTER).map(({ name, version, rule }) => `${name} ${version} ${rule}`);

  test("a legacy record's state directory is claimed by its name and by its variable, each alone, and a package naming neither is not refused", () => {
    /** Bundled package `name` of engine `id` stating the state directory `directory` under variable `environment`. */
    const stating = (name: string, id: string, directory: string, environment: string) =>
      admittedFor(name, admittedManifest(id, undefined, [], withStateDirectory(directory, environment)), {
        bundled: true,
      });
    const quiet = admittedFor("acme-quiet", admittedManifest("acmequiet"));
    const byName = stating("acme-stated-legacy-name", "acmestatedln", PLANTED.name, "ACME_STATE_ROOT");
    const byVariable = stating("acme-stated-legacy-variable", "acmestatedlv", "acme-state", PLANTED.environment);
    const own = stating("acme-stated-own", "acmestatedown", "acme-own-state", "ACME_OWN_ROOT");

    expect(named([byName, quiet])).toEqual(["acme-stated-legacy-name 1.0.0 state-directory"]);
    expect(named([quiet, byVariable])).toEqual(["acme-stated-legacy-variable 1.0.0 state-directory"]);
    expect(named([own, quiet])).toEqual([]);
  });
});

/**
 * The set a plan proposes (src/lib/provider-install/plan-set.ts): the request body read strictly, then the desired set
 * changed by one install, upgrade, removal or revert, sorted by name and pinned to the newest verified catalog, with a
 * lower version than the desired one only when the admin confirmed the downgrade, which the set then states. Every
 * refusal carries its status and reason code.
 */
import { describe, expect, test } from "bun:test";
import { type Candidate, candidateSet, type PlanRefusal, readPlanRequest } from "@/lib/provider-install/plan-set";
import type { CatalogReport } from "@/lib/provider-install/report";
import {
  type EngineEntry,
  providerSetDigest,
  type ProviderSet,
  type ProviderSetPackage,
  readProviderSet,
  readSetVersion,
  type SetVersionContent,
} from "@/lib/provider-install/set";

const INT = (c: string) => `sha512-${c.repeat(85)}A==`;
const REDIS = "@libredb/provider-redis";
const ACME = "@libredb/provider-acme";
const KAFKA = "@libredb/provider-kafka";

const CATALOG_PIN = { version: "1.3.1", sequence: 15, integrity: INT("C") };

function row(name: string, version: string, integrity: string, reasons: { rule: string; sentence: string }[] = []) {
  return {
    name,
    version,
    row: {
      integrity,
      contract: "0.1",
      engines: [name.slice("@libredb/provider-".length)],
      native: false,
      stateDirectory: false,
      unpackedSize: 1,
      withdrawn: null,
      review: null,
    },
    installable: reasons.length === 0,
    reasons,
  };
}

const CATALOG = {
  schema: "libredb.provider-catalog-report/1",
  outcome: "read",
  catalog: CATALOG_PIN,
  rows: [
    row(REDIS, "0.1.4", INT("R")),
    row(REDIS, "0.1.1", INT("Q")),
    row(ACME, "2.0.0", INT("A")),
    row(KAFKA, "1.0.0", INT("K"), [{ rule: "install-native", sentence: "it carries a native addon" }]),
  ],
  refusals: [],
  timing: { startedAt: "2026-12-15T00:00:00.000Z", durationMs: 1 },
} as unknown as CatalogReport & { readonly catalog: typeof CATALOG_PIN };

/** A desired set holding `packages`, pinned to an older catalog. */
function desired(packages: readonly ProviderSetPackage[]): { version: number; set: SetVersionContent } {
  return { version: 4, set: { catalog: { version: "1.3.0", integrity: INT("O") }, packages, choice: null } };
}

const REDIS_014 = { name: REDIS, version: "0.1.4", integrity: INT("R"), downgrade: false };

function input(request: unknown, current: ReturnType<typeof desired> | null = desired([REDIS_014])) {
  const read = readPlanRequest(request);
  if (read === null) throw new Error("the request is refused");
  return { request: read, desired: current, catalog: CATALOG, bundledNames: new Set(["@libredb/provider-postgres"]) };
}

describe("readPlanRequest", () => {
  test("reads each action's closed form, and confirmDowngrade as false when left out", () => {
    expect(readPlanRequest({ action: "install", name: ACME, version: "2.0.0" })).toEqual({
      action: "install",
      name: ACME,
      version: "2.0.0",
      confirmDowngrade: false,
    });
    expect(readPlanRequest({ action: "remove", name: REDIS })).toEqual({ action: "remove", name: REDIS });
    expect(readPlanRequest({ action: "revert", toVersion: 2, confirmDowngrade: true })).toEqual({
      action: "revert",
      toVersion: 2,
      confirmDowngrade: true,
    });
  });

  test("refuses anything else: another action, a name outside the scope, a range, an extra key, a version that is no positive integer", () => {
    for (const body of [
      null,
      [],
      { action: "upgrade", name: ACME, version: "2.0.0" },
      { action: "install", name: "left-pad", version: "1.0.0" },
      { action: "install", name: ACME, version: "^2.0.0" },
      { action: "install", name: ACME, version: "2.0.0", extra: 1 },
      { action: "install", name: ACME, version: "2.0.0", confirmDowngrade: "yes" },
      { action: "remove", name: REDIS, version: "0.1.4" },
      { action: "revert", toVersion: 0 },
      { action: "revert", toVersion: 1.5 },
    ]) {
      expect(readPlanRequest(body)).toBeNull();
    }
  });
});

describe("candidateSet", () => {
  test("an install adds the catalog row's version and integrity, sorted by name, pinned to the newest catalog", () => {
    const candidate = candidateSet(input({ action: "install", name: ACME, version: "2.0.0" }));
    if ("status" in candidate) throw new Error(candidate.reason);
    const set = readProviderSet(new TextEncoder().encode(candidate.document)) as ProviderSet;
    expect(set.catalog).toEqual({ version: "1.3.1", integrity: INT("C") });
    expect(set.packages.map((pkg) => [pkg.name, pkg.version, pkg.integrity, pkg.downgrade])).toEqual([
      [ACME, "2.0.0", INT("A"), false],
      [REDIS, "0.1.4", INT("R"), false],
    ]);
    expect(candidate).toMatchObject({
      action: "install",
      subject: `${ACME}@2.0.0`,
      packageCount: 2,
      packagesAdded: 1,
      removed: null,
      digest: providerSetDigest(JSON.parse(candidate.document)),
    });
    expect(JSON.parse(candidate.document).packages[0]).not.toHaveProperty("downgrade");
  });

  test("an install over no set starts one", () => {
    const candidate = candidateSet(input({ action: "install", name: ACME, version: "2.0.0" }, null));
    expect(candidate).toMatchObject({ action: "install", packageCount: 1, packagesAdded: 1 });
  });

  test("an install of a name the set holds at another version is an upgrade, which adds no package", () => {
    const current = desired([{ ...REDIS_014, version: "0.1.1", integrity: INT("Q") }]);
    expect(candidateSet(input({ action: "install", name: REDIS, version: "0.1.4" }, current))).toMatchObject({
      action: "upgrade",
      subject: `${REDIS}@0.1.4`,
      packagesAdded: 0,
    });
  });

  test("a lower version needs the admin's confirmation, and the set then states the downgrade", () => {
    expect(candidateSet(input({ action: "install", name: REDIS, version: "0.1.1" }))).toEqual({
      status: 409,
      reason: "downgrade-unconfirmed",
      error: `The plan installs a lower version than the desired set holds of ${REDIS}; confirm the downgrade to plan it.`,
      packages: [REDIS],
    });
    const confirmed = candidateSet(input({ action: "install", name: REDIS, version: "0.1.1", confirmDowngrade: true }));
    if ("status" in confirmed) throw new Error(confirmed.reason);
    expect(JSON.parse(confirmed.document).packages).toEqual([
      { name: REDIS, version: "0.1.1", integrity: INT("Q"), downgrade: true },
    ]);
  });

  test("a version that is no catalog row is 400 and a row with reasons is 409 with the installer's reasons", () => {
    expect(candidateSet(input({ action: "install", name: ACME, version: "9.9.9" }))).toMatchObject({
      status: 400,
      reason: "not-in-catalog",
    });
    expect(candidateSet(input({ action: "install", name: KAFKA, version: "1.0.0" }))).toEqual({
      status: 409,
      reason: "not-installable",
      error: `${KAFKA}@1.0.0 cannot be installed here.`,
      reasons: [{ rule: "install-native", sentence: "it carries a native addon" }],
    });
  });

  test("the packages the set already holds are no change", () => {
    expect(candidateSet(input({ action: "install", name: REDIS, version: "0.1.4" }))).toMatchObject({
      status: 409,
      reason: "no-change",
    });
  });

  test("a removal drops the package and names it; a bundled name is 409 and a name the set does not hold 404", () => {
    const candidate = candidateSet(input({ action: "remove", name: REDIS }));
    if ("status" in candidate) throw new Error(candidate.reason);
    expect(JSON.parse(candidate.document).packages).toEqual([]);
    expect(candidate).toMatchObject({
      action: "remove",
      subject: `${REDIS}@0.1.4`,
      packageCount: 0,
      packagesAdded: 0,
      removed: { name: REDIS, version: "0.1.4" },
    });
    expect(candidateSet(input({ action: "remove", name: "@libredb/provider-postgres" }))).toMatchObject({
      status: 409,
      reason: "bundled",
    });
    expect(candidateSet(input({ action: "remove", name: ACME }))).toMatchObject({ status: 404, reason: "not-in-set" });
    expect(candidateSet(input({ action: "remove", name: ACME }, null))).toMatchObject({
      status: 404,
      reason: "not-in-set",
    });
  });

  const POSTGRES = { name: "@libredb/provider-postgres", version: "0.1.7", integrity: INT("S"), downgrade: false };

  test("a bundled package the set holds can be removed, and one it does not hold stays 409", () => {
    const candidate = candidateSet(input({ action: "remove", name: POSTGRES.name }, desired([POSTGRES, REDIS_014])));
    if ("status" in candidate) throw new Error(candidate.reason);
    expect(JSON.parse(candidate.document).packages.map((pkg: { name: string }) => pkg.name)).toEqual([REDIS]);
    expect(candidate).toMatchObject({
      action: "remove",
      subject: `${POSTGRES.name}@0.1.7`,
      removed: { name: POSTGRES.name, version: "0.1.7" },
    });
    expect(candidateSet(input({ action: "remove", name: POSTGRES.name }))).toMatchObject({
      status: 409,
      reason: "bundled",
    });
  });

  test("an install, a removal and a revert beside a bundled package keep it in the set and never count it", () => {
    const held = desired([POSTGRES, REDIS_014]);
    const names = (candidate: ReturnType<typeof candidateSet>) => {
      if ("status" in candidate) throw new Error(candidate.reason);
      const packages = (JSON.parse(candidate.document) as { packages: { name: string }[] }).packages;
      return [packages.map(({ name }) => name), candidate.packageCount, candidate.packagesAdded];
    };
    expect(names(candidateSet(input({ action: "install", name: ACME, version: "2.0.0" }, held)))).toEqual([
      [ACME, POSTGRES.name, REDIS],
      2,
      1,
    ]);
    expect(names(candidateSet(input({ action: "remove", name: REDIS }, held)))).toEqual([[POSTGRES.name], 0, 0]);
    const reverted = candidateSet({
      ...input({ action: "revert", toVersion: 2 }, desired([REDIS_014])),
      revertTo: held.set,
    });
    expect(names(reverted)).toEqual([[POSTGRES.name, REDIS], 1, 0]);
  });

  test("a revert takes an older version's packages, re-pinned to the newest catalog, its downgrades confirmed", () => {
    const older: SetVersionContent = {
      choice: null,
      catalog: { version: "1.2.0", integrity: INT("P") },
      packages: [{ name: REDIS, version: "0.1.1", integrity: INT("Q"), downgrade: false }],
    };
    const request = { action: "revert", toVersion: 2 };
    expect(candidateSet({ ...input(request), revertTo: older })).toMatchObject({
      status: 409,
      reason: "downgrade-unconfirmed",
    });
    const candidate = candidateSet({ ...input({ ...request, confirmDowngrade: true }), revertTo: older });
    if ("status" in candidate) throw new Error(candidate.reason);
    expect(JSON.parse(candidate.document)).toEqual({
      schema: "libredb.provider-set/1",
      catalog: { version: "1.3.1", integrity: INT("C") },
      packages: [{ name: REDIS, version: "0.1.1", integrity: INT("Q"), downgrade: true }],
    });
    expect(candidate).toMatchObject({ action: "revert", subject: "version 2", packagesAdded: 0 });
  });
});

describe("candidateSet over a version that holds a choice", () => {
  const POSTGRES = "@libredb/provider-postgres";
  const POSTGRES_PIN = { name: POSTGRES, version: "0.1.7", integrity: INT("S"), downgrade: false };
  const ACME_200 = { name: ACME, version: "2.0.0", integrity: INT("A"), downgrade: false };
  const on = (name: string): EngineEntry => ({ package: name, inUse: true });
  const off = (name: string): EngineEntry => ({ package: name, inUse: false });

  /** A version of the second form: the packages it pins and its entries. */
  function chosen(packages: readonly ProviderSetPackage[], ...choice: EngineEntry[]) {
    const catalog = packages.length === 0 ? null : { version: "1.3.0", integrity: INT("O") };
    return { version: 4, set: { catalog, packages, choice } };
  }

  /** What the candidate stores, read as the store's reader reads it, or its refusal. */
  function stored(candidate: Candidate | PlanRefusal): SetVersionContent {
    if ("status" in candidate) throw new Error(candidate.reason);
    const read = readSetVersion(new TextEncoder().encode(candidate.document));
    if (Array.isArray(read)) throw new Error(JSON.stringify(read));
    expect(candidate.digest).toBe(providerSetDigest(JSON.parse(candidate.document)));
    return read;
  }

  /** What the trial runs over, as the installer's own reader, which knows no choice, reads it. */
  function tried(candidate: Candidate | PlanRefusal): ProviderSet {
    if ("status" in candidate) throw new Error(candidate.reason);
    const read = readProviderSet(new TextEncoder().encode(candidate.trial.document));
    if (Array.isArray(read)) throw new Error(JSON.stringify(read));
    expect(candidate.trial.digest).toBe(providerSetDigest(JSON.parse(candidate.trial.document)));
    return read;
  }

  const NEWEST_CATALOG = { version: "1.3.1", integrity: INT("C") };

  test("an install puts its package in use and keeps every other entry, and the trial runs over the packages alone", () => {
    const over = chosen([], off(KAFKA), on(POSTGRES));
    const candidate = candidateSet(input({ action: "install", name: ACME, version: "2.0.0" }, over));
    expect(stored(candidate)).toEqual({
      catalog: NEWEST_CATALOG,
      packages: [ACME_200],
      choice: [on(ACME), off(KAFKA), on(POSTGRES)],
    });
    expect(tried(candidate)).toEqual({ catalog: NEWEST_CATALOG, packages: [ACME_200] });
  });

  test("an install and an upgrade of a package that is not in use put it in use", () => {
    for (const packages of [[], [{ ...REDIS_014, version: "0.1.1", integrity: INT("Q") }]]) {
      const over = chosen(packages, on(POSTGRES), off(REDIS));
      const candidate = candidateSet(input({ action: "install", name: REDIS, version: "0.1.4" }, over));
      expect(stored(candidate).choice).toEqual([on(POSTGRES), on(REDIS)]);
    }
  });

  test("a removal drops the package's entry, and the last pin leaves the version without a catalog and the trial with it", () => {
    const over = chosen([REDIS_014], on(POSTGRES), on(REDIS));
    const candidate = candidateSet(input({ action: "remove", name: REDIS }, over));
    expect(stored(candidate)).toEqual({ catalog: null, packages: [], choice: [on(POSTGRES)] });
    expect(tried(candidate)).toEqual({ catalog: NEWEST_CATALOG, packages: [] });
  });

  test("a removal of a package Studio ships keeps its entry, since its engines stay", () => {
    for (const entry of [on(POSTGRES), off(POSTGRES)]) {
      const over = chosen([POSTGRES_PIN, REDIS_014], entry, on(REDIS));
      const candidate = candidateSet(input({ action: "remove", name: POSTGRES }, over));
      expect(stored(candidate)).toMatchObject({ packages: [REDIS_014], choice: [entry, on(REDIS)] });
    }
  });

  test("a removal that would leave no engine in use is refused before any trial", () => {
    const over = chosen([REDIS_014], off(POSTGRES), on(REDIS));
    expect(candidateSet(input({ action: "remove", name: REDIS }, over))).toEqual({
      status: 409,
      reason: "choice-empty",
      error: "No other engine would be in use. Tick one under Engines and save, then remove this package.",
    });
  });

  test("a revert keeps the newest entries, gives a package that comes back its entry of that version, and drops the entry of one that goes", () => {
    const older = chosen([ACME_200, POSTGRES_PIN], off(ACME), off(KAFKA), on(POSTGRES)).set;
    const over = chosen([REDIS_014], on(KAFKA), off(POSTGRES), on(REDIS));
    const reverted = candidateSet({ ...input({ action: "revert", toVersion: 2 }, over), revertTo: older });
    expect(stored(reverted)).toEqual({
      catalog: NEWEST_CATALOG,
      packages: [ACME_200, POSTGRES_PIN],
      choice: [off(ACME), on(KAFKA), on(POSTGRES)],
    });
  });

  test("a revert to a version without a choice puts what comes back in use, and keeps the entry of what stays and of what Studio ships", () => {
    const older = desired([ACME_200, REDIS_014]).set;
    const over = chosen([POSTGRES_PIN, REDIS_014], off(POSTGRES), off(REDIS), on(KAFKA));
    const reverted = candidateSet({ ...input({ action: "revert", toVersion: 2 }, over), revertTo: older });
    expect(stored(reverted).choice).toEqual([on(ACME), on(KAFKA), off(POSTGRES), off(REDIS)]);
  });

  test("a revert that would leave no engine in use is refused, and names what to do after", () => {
    const over = chosen([REDIS_014], off(POSTGRES), on(REDIS));
    const reverted = candidateSet({
      ...input({ action: "revert", toVersion: 2 }, over),
      revertTo: desired([]).set,
    });
    expect(reverted).toEqual({
      status: 409,
      reason: "choice-empty",
      error: "No other engine would be in use. Tick one under Engines and save, then go back to version 2.",
    });
  });

  test("over a version without a choice the plan has none, whatever the older version holds, and the trial is the plan", () => {
    const older = chosen([ACME_200], on(ACME)).set;
    for (const current of [null, desired([REDIS_014])]) {
      const candidate = candidateSet({ ...input({ action: "revert", toVersion: 2 }, current), revertTo: older });
      if ("status" in candidate) throw new Error(candidate.reason);
      expect(JSON.parse(candidate.document).schema).toBe("libredb.provider-set/1");
      expect(candidate.trial).toEqual({ document: candidate.document, digest: candidate.digest });
    }
  });

  test("the document over no choice is the one written before, byte for byte", () => {
    const candidate = candidateSet(input({ action: "install", name: ACME, version: "2.0.0" }));
    if ("status" in candidate) throw new Error(candidate.reason);
    const packages = [ACME_200, REDIS_014].map(({ name, version, integrity }) => ({ name, version, integrity }));
    const document = { schema: "libredb.provider-set/1", catalog: NEWEST_CATALOG, packages };
    expect(candidate.document).toBe(`${JSON.stringify(document, null, 2)}\n`);
  });
});

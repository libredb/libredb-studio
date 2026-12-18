/**
 * The provider installer's package rules (src/lib/provider-install/package-rules.ts): what a verified tarball's own
 * files may hold, how its version stands against the catalog rows, the bundled packages and the directory it replaces,
 * each refusal named by its rule id, the package version and one sentence.
 *
 * Three published tarballs under tests/fixtures/provider-install are read with the strict tar reader: redis 0.1.4
 * holds nothing a rule refuses, db2 0.1.4 declares a native addon and an optional dependency, and opcua 0.1.4 states a
 * state directory. Every other case changes one file of redis 0.1.4's entries.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { HOST_CONTRACT } from "@/lib/provider-host/admission-record";
import type { CatalogRow, ProviderCatalog } from "@/lib/provider-install/catalog";
import {
  bundledRefusals,
  catalogRefusals,
  compareVersions,
  downgradeRefusal,
  INSTALL_CONTRACT,
  type InstallRefusal,
  type PackageFacts,
  packageFacts,
  rowRefusals,
} from "@/lib/provider-install/package-rules";
import { BUNDLED_NAME_RULE } from "@/lib/provider-install/screen-sentences";
import type { ProviderSetPackage } from "@/lib/provider-install/set";
import { readProviderTarball, type TarEntry } from "@/lib/provider-install/tarball";

const FIXTURES = path.join(import.meta.dir, "../../../fixtures/provider-install");

/** A refusal as one line, `<rule-id>: <name>@<version>: <sentence>`, so an assertion reads every field at once. */
const formatRefusal = (refusal: InstallRefusal): string =>
  `${refusal.rule}: ${refusal.name}@${refusal.version}: ${refusal.reason}`;
const REDIS = { name: "@libredb/provider-redis", version: "0.1.4" };
const REDIS_INTEGRITY =
  "sha512-uAPbAwkaqywIXKRWAt0Sc19uD4XETAhfxUMpvkXb5S20HwW2xguVxXwyp/uFlO68ZxtzA54UFoCe8b7BfSFkpw==";

function entriesOf(file: string): readonly TarEntry[] {
  const read = readProviderTarball(readFileSync(path.join(FIXTURES, file)));
  if (!read.ok) throw new Error(`${file} was refused: ${JSON.stringify(read.refusal)}`);
  return read.entries;
}

/** Redis 0.1.4's entries with the JSON file `file` replaced by `change` applied to it, or by `text` when given. */
function redisWith(file: string, change: (value: Record<string, unknown>) => unknown, text?: string): TarEntry[] {
  return entriesOf("provider-redis-0.1.4.tgz").map((entry) => {
    if (entry.kind !== "file" || entry.path !== file) return entry;
    const body = text ?? JSON.stringify(change(JSON.parse(new TextDecoder().decode(entry.bytes))));
    return { kind: "file", path: file, bytes: new TextEncoder().encode(body) };
  });
}

function factsOf(entries: readonly TarEntry[], id = REDIS) {
  return packageFacts(id, entries);
}

const CLEAN: PackageFacts = { engines: ["redis"], native: false, stateDirectory: false };

describe("a package's own files", () => {
  test("the contract an installed package must state is the host's", () => {
    expect(INSTALL_CONTRACT).toBe(HOST_CONTRACT);
  });

  test("redis 0.1.4 holds nothing a rule refuses: its engines are read from its manifest", () => {
    expect(factsOf(entriesOf("provider-redis-0.1.4.tgz"))).toEqual({ refusals: [], facts: CLEAN });
  });

  test("db2 0.1.4 is refused for its optional dependency and for the native addon its manifest declares", () => {
    const db2 = { name: "@libredb/provider-db2", version: "0.1.4" };
    const { refusals, facts } = factsOf(entriesOf("provider-db2-0.1.4.tgz"), db2);
    expect(refusals.map((refusal) => refusal.rule)).toEqual(["install-dependencies", "install-native"]);
    expect(refusals.map(formatRefusal)).toEqual([
      "install-dependencies: @libredb/provider-db2@0.1.4: its package.json states optionalDependencies, and an installed package may depend on nothing",
      "install-native: @libredb/provider-db2@0.1.4: its manifest declares a native addon (runtime.native), and only a bundled package may carry one",
    ]);
    expect(facts).toEqual({ engines: ["db2"], native: true, stateDirectory: false });
  });

  test("opcua 0.1.4 is refused for its state directory", () => {
    const opcua = { name: "@libredb/provider-opcua", version: "0.1.4" };
    const { refusals } = factsOf(entriesOf("provider-opcua-0.1.4.tgz"), opcua);
    expect(refusals.map(formatRefusal)).toEqual([
      "install-state-directory: @libredb/provider-opcua@0.1.4: its manifest states a state directory (runtime.stateDirectory), which a package served from outside the distribution cannot be given",
    ]);
  });

  test("a package without a manifest is refused under the contract rule, with no facts", () => {
    const entries = entriesOf("provider-redis-0.1.4.tgz").filter((entry) => entry.path !== "libredb-provider.json");
    expect(factsOf(entries)).toEqual({
      refusals: [
        {
          rule: "install-contract",
          ...REDIS,
          reason: "it holds no libredb-provider.json that reads as a JSON object",
        },
      ],
      facts: null,
    });
  });

  test("a package.json that is not a JSON object, and one stating each dependency kind, are refused", () => {
    expect(factsOf(redisWith("package.json", () => [], undefined)).refusals.map(formatRefusal)).toEqual([
      "install-dependencies: @libredb/provider-redis@0.1.4: it holds no package.json that reads as a JSON object",
    ]);
    expect(factsOf(redisWith("package.json", () => null, "{")).refusals.map((refusal) => refusal.rule)).toEqual([
      "install-dependencies",
    ]);
    const all = redisWith("package.json", (value) => ({
      ...value,
      dependencies: {},
      peerDependencies: { a: "1" },
      bundleDependencies: [],
      bundledDependencies: ["b"],
    }));
    expect(factsOf(all).refusals.map((refusal) => refusal.reason)).toEqual([
      "its package.json states dependencies, and an installed package may depend on nothing",
      "its package.json states peerDependencies, and an installed package may depend on nothing",
      "its package.json states bundleDependencies, and an installed package may depend on nothing",
      "its package.json states bundledDependencies, and an installed package may depend on nothing",
    ]);
  });

  test("a lifecycle script is refused by its name, and a script npm never runs by itself is not", () => {
    const scripts = redisWith("package.json", (value) => ({
      ...value,
      scripts: { test: "x", postinstall: "node x", prepare: "x" },
    }));
    expect(factsOf(scripts).refusals.map(formatRefusal)).toEqual([
      "install-scripts: @libredb/provider-redis@0.1.4: its package.json states the lifecycle scripts postinstall, prepare, which npm runs by itself",
    ]);
    expect(factsOf(redisWith("package.json", (value) => ({ ...value, scripts: { test: "x" } }))).refusals).toEqual([]);
    expect(
      factsOf(redisWith("package.json", (value) => ({ ...value, scripts: "postinstall" }))).refusals.map(
        (refusal) => refusal.reason,
      ),
    ).toEqual(["its package.json states scripts that are not an object of names"]);
  });

  test("a contract other than the host's is refused, and engines read from anything but a list of ids are refused with it", () => {
    const contract = redisWith("libredb-provider.json", (value) => ({ ...value, contract: "0.2" }));
    expect(factsOf(contract).refusals.map(formatRefusal)).toEqual([
      'install-contract: @libredb/provider-redis@0.1.4: its manifest states the contract "0.2", and this Studio serves 0.1',
    ]);
    const engines = redisWith("libredb-provider.json", (value) => ({ ...value, engines: [{ id: 3 }] }));
    expect(factsOf(engines)).toEqual({
      refusals: [
        {
          rule: "install-contract",
          ...REDIS,
          reason: "its manifest's engines are not a list of objects each with a string id",
        },
      ],
      facts: null,
    });
    const notList = redisWith("libredb-provider.json", (value) => ({ ...value, engines: "redis" }));
    expect(factsOf(notList).facts).toBeNull();
  });

  test("a .node file is refused whatever the manifest says, in any letter case, and a runtime that is not an object reads as none", () => {
    const entries = [
      ...redisWith("libredb-provider.json", (value) => ({ ...value, runtime: "dist/index.mjs" })),
      { kind: "file", path: "dist/addon.NODE", bytes: new Uint8Array() } as const,
    ];
    expect(factsOf(entries)).toEqual({
      refusals: [
        {
          rule: "install-native",
          ...REDIS,
          reason: "it holds the native addon file dist/addon.NODE, and only a bundled package may carry one",
        },
      ],
      facts: { engines: ["redis"], native: true, stateDirectory: false },
    });
  });
});

/** A catalog of `rows` by name and version, at `sequence`. */
function catalog(sequence: number, rows: Record<string, Record<string, Partial<CatalogRow>>>): ProviderCatalog {
  const packages: Record<string, Record<string, CatalogRow>> = {};
  for (const [name, versions] of Object.entries(rows)) {
    packages[name] = {};
    for (const [version, row] of Object.entries(versions)) {
      packages[name][version] = {
        integrity: REDIS_INTEGRITY,
        contract: "0.1",
        engines: ["redis"],
        native: false,
        stateDirectory: false,
        unpackedSize: 1,
        withdrawn: null,
        review: null,
        ...row,
      };
    }
  }
  return { sequence, packages };
}

const SET_REDIS: ProviderSetPackage = { ...REDIS, integrity: REDIS_INTEGRITY, downgrade: false };
const PINNED = { version: "1.3.0", catalog: catalog(14, { [REDIS.name]: { "0.1.4": {} } }) };

describe("the catalog rows", () => {
  test("a row with the set's integrity, the host contract and no withdrawal in either catalog passes", () => {
    expect(catalogRefusals(SET_REDIS, PINNED, PINNED)).toEqual({
      refusals: [],
      row: PINNED.catalog.packages[REDIS.name]?.["0.1.4"],
    });
  });

  test("a package or a version the pinned catalog lacks, and a row of another integrity, are not in the catalog", () => {
    const empty = { version: "1.3.0", catalog: catalog(14, {}) };
    expect(catalogRefusals(SET_REDIS, empty, empty).refusals.map(formatRefusal)).toEqual([
      "install-not-in-catalog: @libredb/provider-redis@0.1.4: the catalog @libredb/provider-catalog@1.3.0 holds no row for this version",
    ]);
    const other = {
      version: "1.3.0",
      catalog: catalog(14, { [REDIS.name]: { "0.1.4": { integrity: `sha512-${"A".repeat(86)}==` } } }),
    };
    expect(catalogRefusals(SET_REDIS, other, other).refusals.map((refusal) => refusal.reason)).toEqual([
      `the catalog @libredb/provider-catalog@1.3.0 states the integrity sha512-${"A".repeat(86)}==, not the set's ${REDIS_INTEGRITY}`,
    ]);
  });

  test("a row withdrawn in the pinned catalog or in the newest one is refused with its reason and advisory", () => {
    const withdrawn = { reason: "a bad release", advisory: "GHSA-xxxx" };
    const pinned = { version: "1.3.0", catalog: catalog(14, { [REDIS.name]: { "0.1.4": { withdrawn } } }) };
    expect(catalogRefusals(SET_REDIS, pinned, pinned).refusals.map(formatRefusal)).toEqual([
      "install-withdrawn: @libredb/provider-redis@0.1.4: the catalog @libredb/provider-catalog@1.3.0 withdraws this version: a bad release (advisory GHSA-xxxx)",
    ]);
    const newest = { version: "1.3.1", catalog: catalog(15, { [REDIS.name]: { "0.1.4": { withdrawn } } }) };
    expect(catalogRefusals(SET_REDIS, PINNED, newest).refusals.map(formatRefusal)).toEqual([
      "install-withdrawn: @libredb/provider-redis@0.1.4: the catalog @libredb/provider-catalog@1.3.1 withdraws this version: a bad release (advisory GHSA-xxxx)",
    ]);
    // A version the newest catalog holds no row for is judged by the pinned catalog alone.
    const silent = { version: "1.3.1", catalog: catalog(15, {}) };
    expect(catalogRefusals(SET_REDIS, PINNED, silent).refusals).toEqual([]);
  });

  test("a row stating another contract is refused under the contract rule", () => {
    const pinned = { version: "1.3.0", catalog: catalog(14, { [REDIS.name]: { "0.1.4": { contract: "1.0" } } }) };
    expect(catalogRefusals(SET_REDIS, pinned, pinned).refusals.map(formatRefusal)).toEqual([
      "install-contract: @libredb/provider-redis@0.1.4: the catalog @libredb/provider-catalog@1.3.0 states the contract 1.0, and this Studio serves 0.1",
    ]);
  });

  test("the tarball's own facts are cross-checked against the row: engines, native and state directory", () => {
    const row = PINNED.catalog.packages[REDIS.name]?.["0.1.4"] as CatalogRow;
    expect(rowRefusals(REDIS, CLEAN, row, "1.3.0")).toEqual([]);
    const lying = { ...row, engines: ["redis", "valkey"], native: true, stateDirectory: true };
    expect(rowRefusals(REDIS, CLEAN, lying, "1.3.0").map(formatRefusal)).toEqual([
      "install-not-in-catalog: @libredb/provider-redis@0.1.4: the catalog @libredb/provider-catalog@1.3.0 states the engines redis, valkey, and the manifest serves redis",
      "install-native: @libredb/provider-redis@0.1.4: the catalog @libredb/provider-catalog@1.3.0 states a native addon for this version",
      "install-state-directory: @libredb/provider-redis@0.1.4: the catalog @libredb/provider-catalog@1.3.0 states a state directory for this version",
    ]);
  });
});

describe("the bundled packages", () => {
  const bundled = [
    { name: "@libredb/provider-postgres", engines: ["postgres", "cockroach"] },
    { name: "@libredb/provider-redis", engines: ["valkey"] },
  ];

  test("a name the bundled lock holds is refused, and an engine id it serves is refused naming the package", () => {
    expect(bundledRefusals(REDIS, ["redis"], bundled).map(formatRefusal)).toEqual([
      "install-bundled-name: @libredb/provider-redis@0.1.4: the bundled providers directory holds a package of this name",
    ]);
    // The admin screen shows a row refused by this rule as Bundled, by the rule id it reads from the same module.
    expect(bundledRefusals(REDIS, ["redis"], bundled)[0]?.rule).toBe(BUNDLED_NAME_RULE);
    const cockroach = { name: "@libredb/provider-cockroach", version: "0.1.0" };
    expect(bundledRefusals(cockroach, ["cockroach", "other"], bundled).map(formatRefusal)).toEqual([
      "install-bundled-engine: @libredb/provider-cockroach@0.1.0: the bundled package @libredb/provider-postgres serves its engine id cockroach",
    ]);
    expect(bundledRefusals(cockroach, null, bundled)).toEqual([]);
    expect(bundledRefusals({ ...cockroach, name: "@libredb/provider-x" }, ["x"], bundled)).toEqual([]);
  });
});

describe("the version order and the downgrade rule", () => {
  test("versions compare by semantic version precedence", () => {
    const ordered = [
      "0.0.0-stage",
      "0.1.0-alpha",
      "0.1.0-alpha.1",
      "0.1.0-alpha.beta",
      "0.1.0-beta.2",
      "0.1.0-beta.11",
      "0.1.0-rc.1",
      "0.1.0",
      "0.1.1",
      "0.2.0",
      "0.10.0",
      "1.0.0",
    ];
    for (let index = 1; index < ordered.length; index += 1) {
      expect([ordered[index - 1], compareVersions(ordered[index - 1] as string, ordered[index] as string)]).toEqual([
        ordered[index - 1],
        -1,
      ]);
      expect(compareVersions(ordered[index] as string, ordered[index - 1] as string)).toBe(1);
    }
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.0.0-1", "1.0.0-a")).toBe(-1);
    expect(compareVersions("1.0.0-a.1", "1.0.0-a")).toBe(1);
  });

  test("a version below the previous directory's is refused unless the set confirms the downgrade", () => {
    const previous = [{ name: REDIS.name, version: "0.1.4" }];
    const older = { ...SET_REDIS, version: "0.1.1" };
    expect(downgradeRefusal(older, previous)).toEqual({
      rule: "install-downgrade",
      name: REDIS.name,
      version: "0.1.1",
      reason:
        'the directory it replaces holds 0.1.4; set "downgrade": true on this package to install an older version',
    });
    expect(downgradeRefusal({ ...older, downgrade: true }, previous)).toBeNull();
    expect(downgradeRefusal(SET_REDIS, previous)).toBeNull();
    expect(downgradeRefusal({ ...SET_REDIS, version: "0.2.0" }, previous)).toBeNull();
    expect(downgradeRefusal(older, [])).toBeNull();
  });
});

/**
 * The one list of shipped engines (tests/helpers/shipped-engines.ts) and the one total pin.
 *
 * This is the one test file that changes when an engine is added to or removed from the repository; an engine that
 * moves from the legacy layout into its provider package changes no numeral here or anywhere else, since every other
 * census reads its counts, lists and pins from the list.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SHIPPED_DATABASE_TYPES, WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import { bundledProviderPackages } from "../../scripts/bundled-providers";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";
import { legacyRegisterTable } from "../helpers/legacy-register";
import {
  publishedConnectableProductCount,
  publishedPackageEngineDeclarations,
  publishedWireCompatibleNames,
} from "../helpers/published-engines";
import { legacyEngineIds, packageEngineIds, shippedEngineIds, shippedEngines } from "../helpers/shipped-engines";

const ROOT = path.resolve(import.meta.dir, "..", "..");

describe("the shipped engines", () => {
  test("the shipped engines are the legacy declarations and the in-repo provider packages' engines, 43 in all, and no id is in both", () => {
    const engines = shippedEngines();
    expect(engines).toHaveLength(43);
    expect(new Set(shippedEngineIds()).size).toBe(43);
    expect(legacyEngineIds().length + packageEngineIds().length).toBe(43);
    expect(shippedEngineIds()).toEqual([...legacyEngineIds(), ...packageEngineIds()]);
    expect(legacyEngineIds()).toEqual(SHIPPED_DATABASE_TYPES);
    const manifestIds = providerPackageDirectories(ROOT).flatMap((directory: string) => {
      const manifest = JSON.parse(readFileSync(path.join(ROOT, directory, "libredb-provider.json"), "utf8")) as {
        engines: { id: string }[];
      };
      return manifest.engines.map(({ id }) => id);
    });
    expect(packageEngineIds()).toEqual(manifestIds);
    for (const engine of engines) {
      expect(engine.declaration.id).toBe(engine.id);
      expect(engine.packageDirectory === undefined).toBe(engine.layout === "legacy");
    }
    // A legacy engine's grants are its register row's, member for member, as the grant reader reads the row.
    for (const engine of engines.filter(({ layout }) => layout === "legacy")) {
      const members = Object.keys(engine.grants) as (keyof typeof engine.grants)[];
      expect(members.length).toBeGreaterThan(0);
      for (const member of members) {
        expect([engine.id, member, engine.grants[member]]).toEqual([
          engine.id,
          member,
          legacyRegisterTable(member)[engine.id as keyof ReturnType<typeof legacyRegisterTable>],
        ]);
      }
    }
  });

  test("the in-repo provider packages are the packages distribution/bundled-providers.json lists, engine for engine", () => {
    const listed = bundledProviderPackages(ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    expect<readonly string[]>(providerPackageDirectories(ROOT)).toEqual(listed.packages);
    expect(packageEngineIds()).toEqual(publishedPackageEngineDeclarations().map(({ id }) => id));
  });

  test("the fleet counts over the union: shipped, external, wire-compatible relatives and connectable products", () => {
    // The one place these numerals live. An engine added to or removed from the repository moves them here and
    // nowhere else; an engine that moves into its package moves none of them.
    const external = shippedEngines().filter(({ declaration }) => declaration.location === "external");
    expect([shippedEngines().length, external.length, publishedWireCompatibleNames().length]).toEqual([43, 42, 29]);
    expect(publishedConnectableProductCount()).toBe(71);
    // The bundled relatives are Studio's own rows; the rest are the packages' declared relatives.
    expect(publishedWireCompatibleNames().slice(0, WIRE_COMPATIBLE_ENGINES.length)).toEqual(
      WIRE_COMPATIBLE_ENGINES.map(({ name }) => name),
    );
  });
});

describe("the list refuses by name", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A planted root: a copy of the declarations and the register, and one planted provider package. */
  function plantedRoot(engines: unknown): string {
    const root = mkdtempSync(path.join(tmpdir(), "shipped-engines-"));
    roots.push(root);
    const declarations = path.join("src", "lib", "db", "engine-declarations");
    cpSync(path.join(ROOT, declarations), path.join(root, declarations), { recursive: true });
    const register = path.join(root, "packages", "grant-register");
    mkdirSync(path.join(register, "src"), { recursive: true });
    cpSync(path.join(ROOT, "packages", "grant-register", "package.json"), path.join(register, "package.json"));
    cpSync(
      path.join(ROOT, "packages", "grant-register", "src", "register.json"),
      path.join(register, "src", "register.json"),
    );
    const planted = path.join(root, "packages", "provider-planted");
    mkdirSync(planted, { recursive: true });
    writeFileSync(path.join(planted, "package.json"), JSON.stringify({ name: "@acme/provider-planted" }));
    if (engines !== undefined) {
      writeFileSync(
        path.join(planted, "libredb-provider.json"),
        typeof engines === "string" ? engines : JSON.stringify({ engines }),
      );
    }
    return root;
  }

  /** A planted package engine with grants, copied from the first legacy engine's. */
  function plantedEngine(id: string): Record<string, unknown> {
    const [first] = shippedEngines();
    return { ...first!.declaration, id, grants: { grants: first!.grants } };
  }

  test("the list refuses by name an id in both layouts, a stale catalog, a manifest it cannot read and an engine with no id", () => {
    // A planted engine reads as the last package engine.
    expect(packageEngineIds(plantedRoot([plantedEngine("acmeplanted")]))).toEqual(["acmeplanted"]);

    const legacyId = SHIPPED_DATABASE_TYPES[0] as string;
    expect(() => shippedEngines(plantedRoot([plantedEngine(legacyId)]))).toThrow(
      `${legacyId} is shipped twice: an engine lives in exactly one layout`,
    );

    const missing = plantedRoot(undefined);
    expect(() => shippedEngines(missing)).toThrow(
      path.join(missing, "packages", "provider-planted", "libredb-provider.json"),
    );
    const unreadable = plantedRoot("{ not json");
    expect(() => shippedEngines(unreadable)).toThrow(
      `${path.join(unreadable, "packages", "provider-planted", "libredb-provider.json")} is not JSON`,
    );
    const noArray = plantedRoot(JSON.stringify({ engines: "acmeplanted" }));
    expect(() => shippedEngines(noArray)).toThrow(
      `${path.join(noArray, "packages", "provider-planted", "libredb-provider.json")} has no engines array`,
    );
    const noId = plantedRoot([{ ...plantedEngine("acmeplanted"), id: 7 }]);
    expect(() => shippedEngines(noId)).toThrow("states an engine with no string id");
    const noGrants = plantedRoot([{ ...plantedEngine("acmeplanted"), grants: undefined }]);
    expect(() => shippedEngines(noGrants)).toThrow("states no grants for acmeplanted");

    // A declaration file the generated catalog holds no row for, and a catalog row with no file: a stale catalog.
    const extra = plantedRoot([]);
    const declarations = path.join(extra, "src", "lib", "db", "engine-declarations");
    writeFileSync(path.join(declarations, "acmestale.json"), JSON.stringify({ id: "acmestale" }));
    expect(() => shippedEngines(extra)).toThrow("declares acmestale, which the generated engine catalog holds no row");
    const gone = plantedRoot([]);
    rmSync(path.join(gone, "src", "lib", "db", "engine-declarations", `${legacyId}.json`));
    expect(() => shippedEngines(gone)).toThrow(`the generated engine catalog holds a row for ${legacyId}`);

    // A legacy engine with no register row.
    const unregistered = plantedRoot([]);
    const registerFile = path.join(unregistered, "packages", "grant-register", "src", "register.json");
    const rows = JSON.parse(readFileSync(registerFile, "utf8")) as { engine: string }[];
    writeFileSync(registerFile, JSON.stringify(rows.filter(({ engine }) => engine !== legacyId)));
    expect(() => shippedEngines(unregistered)).toThrow(`${legacyId} is a legacy engine with no row in`);

    // A register row with no grants member.
    const grantless = plantedRoot([]);
    const grantlessFile = path.join(grantless, "packages", "grant-register", "src", "register.json");
    const grantlessRows = JSON.parse(readFileSync(grantlessFile, "utf8")) as { engine: string; grants?: unknown }[];
    writeFileSync(
      grantlessFile,
      JSON.stringify(grantlessRows.map((row) => (row.engine === legacyId ? { ...row, grants: undefined } : row))),
    );
    expect(() => shippedEngines(grantless)).toThrow(`${legacyId} has a register row with no grants member in`);
  });
});

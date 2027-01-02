/**
 * The reserved engine ids (`distribution/reserved-engines.json`, written by `scripts/reserved-engines.ts`): the engine
 * ids each LibreDB provider package had in the published provider catalog, by package. This test holds the committed
 * file to the catalog installed from the root package.json, byte for byte, and to the bundled set: a bundled package
 * that is new, or serves a new engine, fails here until the catalog that lists it is pinned.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { CatalogRow, ProviderCatalog } from "@/lib/provider-install/catalog";
import { bundledPackages } from "../../scripts/bundled-set.mjs";
import { installedCatalog, main, RESERVED_ENGINES, reservedEnginesText } from "../../scripts/reserved-engines";
import { RESERVED_PACKAGES } from "../helpers/reserved-packages";

const ROOT = path.resolve(import.meta.dir, "../..");
const USAGE = "Usage: bun run engines:reserved, which runs bun scripts/reserved-engines.ts --write";

const scratch = mkdtempSync(path.join(tmpdir(), "reserved-engines-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A catalog row that serves `engines`. */
function row(engines: readonly string[], withdrawn: CatalogRow["withdrawn"] = null): CatalogRow {
  return {
    integrity: `sha512-${"A".repeat(86)}==`,
    contract: "0.1",
    engines,
    native: false,
    stateDirectory: false,
    unpackedSize: 1,
    withdrawn,
    review: null,
  };
}

/** Runs the command over the repository at `root`, with the lines it printed. */
function run(argv: readonly string[], root: string) {
  const log: string[] = [];
  const error: string[] = [];
  const code = main(argv, root, { log: (line) => log.push(line), error: (line) => error.push(line) });
  return { code, log, error };
}

describe("the committed reserved engine ids", () => {
  test("are what the generator makes of the installed catalog", () => {
    expect(readFileSync(path.join(ROOT, RESERVED_ENGINES), "utf8")).toBe(reservedEnginesText(installedCatalog()));
  });

  test("name the catalog version the root package.json pins exactly", () => {
    const { devDependencies } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const { catalog } = JSON.parse(readFileSync(path.join(ROOT, RESERVED_ENGINES), "utf8"));
    expect(catalog).toBe(devDependencies["@libredb/provider-catalog"]);
  });

  test("hold no package's whole name: the server imports them, and the build output check takes a whole name in the build for a package that passed through it", () => {
    const text = readFileSync(path.join(ROOT, RESERVED_ENGINES), "utf8");
    expect(bundledPackages(ROOT).filter(({ name }) => text.includes(name))).toEqual([]);
  });

  test("list each engine of each bundled package under that package: for a new one, first raise @libredb/provider-catalog in the root package.json to the version that lists it, then run bun install and bun run engines:reserved", () => {
    const listed = new Set(RESERVED_PACKAGES.flatMap(({ name, engines }) => engines.map((id) => `${name} ${id}`)));
    const bundled = bundledPackages(ROOT).flatMap(({ name, manifestFile }) =>
      (JSON.parse(readFileSync(manifestFile, "utf8")) as ProviderManifest).engines.map(({ id }) => `${name} ${id}`),
    );
    expect(bundled.length).toBeGreaterThan(0);
    expect(bundled.filter((pair) => !listed.has(pair))).toEqual([]);
  });
});

describe("the generator", () => {
  test("joins the engines of every version of a package, a withdrawn one's too, sorted by code unit", () => {
    const catalog: ProviderCatalog = {
      sequence: 3,
      packages: {
        "@libredb/provider-acmetwo": { "1.0.0": row(["acmetwo"]) },
        "@libredb/provider-acme": {
          "1.1.0": row(["acmez", "acme"]),
          "1.0.0": row(["acme"]),
          "0.9.0": row(["acmeb"], { reason: "a bad release", advisory: "GHSA-xxxx" }),
        },
      },
    };
    expect(reservedEnginesText({ version: "9.9.9", catalog })).toBe(
      [
        "{",
        '  "catalog": "9.9.9",',
        '  "prefix": "@libredb/provider-",',
        '  "packages": {',
        '    "acme": [',
        '      "acme",',
        '      "acmeb",',
        '      "acmez"',
        "    ],",
        '    "acmetwo": [',
        '      "acmetwo"',
        "    ]",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  test("throws on a catalog the catalog reader refuses, naming the first refusal's pointer and rule", () => {
    const directory = path.join(scratch, "refused");
    mkdirSync(directory);
    writeFileSync(path.join(directory, "package.json"), JSON.stringify({ version: "9.9.9" }));
    writeFileSync(
      path.join(directory, "catalog.json"),
      JSON.stringify({ schema: "libredb.provider-catalog/1", sequence: 0, packages: {} }),
    );
    expect(() => installedCatalog(directory)).toThrow(
      "@libredb/provider-catalog 9.9.9 holds a catalog Studio does not read: catalog-shape at /sequence",
    );
  });
});

describe("the command", () => {
  test.each([[[]], [["--check"]], [["--write", "--write"]]])("prints its usage and answers 2 for %p", (argv) => {
    expect(run(argv, scratch)).toEqual({ code: 2, log: [], error: [USAGE] });
  });

  test("writes the file where its text differs, and says so where it does not", () => {
    const root = path.join(scratch, "root");
    mkdirSync(path.join(root, "distribution"), { recursive: true });
    writeFileSync(path.join(root, RESERVED_ENGINES), "{}\n");
    expect(run(["--write"], root)).toEqual({ code: 0, log: [`wrote ${RESERVED_ENGINES}`], error: [] });
    expect(readFileSync(path.join(root, RESERVED_ENGINES), "utf8")).toBe(reservedEnginesText(installedCatalog()));
    expect(run(["--write"], root)).toEqual({ code: 0, log: [`${RESERVED_ENGINES} is current`], error: [] });
  });
});

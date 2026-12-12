/**
 * Studio's bundled provider set (scripts/bundled-set.mjs): the one source that answers which provider packages Studio
 * bundles, where each one is and which files are its manifest and its entry, and the census helpers that read the
 * bundled packages as Studio data through it.
 *
 * Every root is planted under the system's temporary directory, outside the repository, so an answer that came from
 * the repository's own packages could not match the planted one.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUNDLED_LIST, bundledList, bundledPackage, bundledSet } from "../../scripts/bundled-set.mjs";
import { shippedStatementLanguages } from "../helpers/declared-language-census";
import { publishedExternalEngines } from "../helpers/published-engines";
import { shippedEngineIds } from "../helpers/shipped-engines";

const PREFIX = "bundled-providers";
const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A new root under the system's temporary directory holding `files`; its real path. */
function root(files: Readonly<Record<string, string>>): string {
  const planted = realpathSync.native(mkdtempSync(path.join(tmpdir(), "bundled-set-")));
  roots.push(planted);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(planted, file)), { recursive: true });
    writeFileSync(path.join(planted, file), content);
  }
  return planted;
}

/** The list text naming `packages`, and stating `variants` where it is given. */
function list(packages: readonly unknown[], variants?: unknown): string {
  return `${JSON.stringify(variants === undefined ? { packages } : { packages, variants })}\n`;
}

/** The package.json and manifest of a provider package `packages/<directory>/` declaring `engines`. */
function plantedPackage(
  directory: string,
  packageJson: Record<string, unknown>,
  engines: readonly Record<string, unknown>[] = [],
): Record<string, string> {
  return {
    [`packages/${directory}/package.json`]: `${JSON.stringify(packageJson)}\n`,
    [`packages/${directory}/libredb-provider.json`]: `${JSON.stringify({ engines })}\n`,
  };
}

/** A planted engine `id`, external, with the grants the census helpers require, stating `language` where given. */
function plantedEngine(id: string, language?: string): Record<string, unknown> {
  return {
    id,
    displayName: `Acme ${id}`,
    location: "external",
    grants: { grants: {} },
    ...(language === undefined ? {} : { statementLanguageData: { name: language, agent: null } }),
  };
}

describe("the bundled set", () => {
  test("the set answers each listed package's name, version, key and files, in the list's order", () => {
    const planted = root({
      ...plantedPackage("provider-zeta", { name: "@acme/provider-zeta", version: "2.1.0" }),
      ...plantedPackage("provider-alpha", { name: "@acme/provider-alpha", version: "1.0.0" }),
      ...plantedPackage("provider-unlisted", { name: "@acme/provider-unlisted", version: "1.0.0" }),
      [BUNDLED_LIST]: list(["packages/provider-zeta", "packages/provider-alpha"], {
        slim: { withoutNative: ["packages/provider-alpha"] },
      }),
    });
    const zeta = path.join(planted, "packages", "provider-zeta");
    const alpha = path.join(planted, "packages", "provider-alpha");
    const expectedZeta = {
      name: "@acme/provider-zeta",
      version: "2.1.0",
      key: "provider-zeta",
      directory: zeta,
      manifestFile: path.join(zeta, "libredb-provider.json"),
      entryFile: path.join(zeta, "src", "index.ts"),
    };
    const expectedAlpha = {
      name: "@acme/provider-alpha",
      version: "1.0.0",
      key: "provider-alpha",
      directory: alpha,
      manifestFile: path.join(alpha, "libredb-provider.json"),
      entryFile: path.join(alpha, "src", "index.ts"),
    };
    expect(bundledSet(planted)).toEqual({
      ok: true,
      packages: [expectedZeta, expectedAlpha],
      variants: new Map([["slim", [expectedAlpha]]]),
    });
    expect(bundledPackage(planted, "provider-alpha")).toEqual(expectedAlpha);
    expect(() => bundledPackage(planted, "provider-unlisted")).toThrow(
      `no bundled package of ${planted} has the key "provider-unlisted"`,
    );
    expect(bundledSet(root({ [BUNDLED_LIST]: list([]) }))).toEqual({ ok: true, packages: [], variants: new Map() });
  });

  test("the set refuses by the list reader's own sentence, and a package.json or a key it cannot read by name", () => {
    const planted = {
      ...plantedPackage("provider-planted", { name: "@acme/provider-planted", version: "1.0.0" }),
      "packages/provider-sdk/package.json": `${JSON.stringify({ name: "@acme/provider-sdk", version: "1.0.0" })}\n`,
    };
    const cases: [string | null, string][] = [
      [null, "the list is missing"],
      ["{", "the list is not UTF-8 JSON without a byte order mark"],
      [`\uFEFF${list([])}`, "the list is not UTF-8 JSON without a byte order mark"],
      ['["packages/provider-planted"]\n', "the list is not a JSON object"],
      [
        '{ "packages": [], "engines": [] }\n',
        'the list has the key "engines", and its keys are "packages" and "variants"',
      ],
      ["{}\n", 'the list\'s "packages" is not an array'],
      [list(["packages/provider-planted", 7]), "the entry packages[1] is not a string"],
      [
        list(["packages/provider-sdk"]),
        'the entry "packages/provider-sdk" is not a provider package of the repository',
      ],
      [
        list(["packages/provider-planted", "packages/provider-planted"]),
        'the entry "packages/provider-planted" is listed twice',
      ],
      [list(["packages/provider-planted"], []), 'the list\'s "variants" is not an object'],
      [
        list(["packages/provider-planted"], { Slim: { withoutNative: ["packages/provider-planted"] } }),
        'the variant name "Slim" is not lower-case letters, digits and hyphens, starting with a letter',
      ],
      [
        list(["packages/provider-planted"], { slim: {} }),
        'the variant "slim" is not an object whose one key is "withoutNative"',
      ],
      [
        list(["packages/provider-planted"], { slim: { withoutNative: [] } }),
        'the variant "slim"\'s "withoutNative" is not an array of one entry or more',
      ],
      [
        list(["packages/provider-planted"], { slim: { withoutNative: [7] } }),
        "the entry variants.slim.withoutNative[0] is not a string",
      ],
      [
        list(["packages/provider-planted"], { slim: { withoutNative: ["packages/provider-sdk"] } }),
        'the entry "packages/provider-sdk" of the variant "slim" is not a package the list names',
      ],
      [
        list(["packages/provider-planted"], {
          slim: { withoutNative: ["packages/provider-planted", "packages/provider-planted"] },
        }),
        'the entry "packages/provider-planted" of the variant "slim" is listed twice',
      ],
    ];
    for (const [text, why] of cases) {
      const refused = root(text === null ? planted : { ...planted, [BUNDLED_LIST]: text });
      const refusal = {
        ok: false as const,
        refusal: `${PREFIX}: ${path.join(refused, ...BUNDLED_LIST.split("/"))}: ${why}`,
      };
      expect([text, bundledList(refused), bundledSet(refused)]).toEqual([text, refusal, refusal]);
    }

    const packageJsonCases = [
      "{",
      JSON.stringify(["@acme/provider-broken"]),
      JSON.stringify({ name: "@acme/provider-broken" }),
      JSON.stringify({ name: 7, version: "1.0.0" }),
    ];
    for (const text of packageJsonCases) {
      const refused = root({
        ...planted,
        "packages/provider-broken/package.json": text,
        [BUNDLED_LIST]: list(["packages/provider-planted", "packages/provider-broken"]),
      });
      const packageFile = path.join(refused, "packages", "provider-broken", "package.json");
      expect([text, bundledSet(refused)]).toEqual([
        text,
        {
          ok: false,
          refusal: `${PREFIX}: ${packageFile}: the package.json is not a JSON object stating a string "name" and "version"`,
        },
      ]);
    }

    const twice = root({
      ...planted,
      ...plantedPackage("provider-other", { name: "@other/provider-planted", version: "1.0.0" }),
      [BUNDLED_LIST]: list(["packages/provider-planted", "packages/provider-other"]),
    });
    expect(bundledSet(twice)).toEqual({
      ok: false,
      refusal: `${PREFIX}: ${path.join(twice, "packages", "provider-other", "package.json")}: the key "provider-planted", the last segment of the name, is another listed package's too`,
    });
  });

  test("the census helpers answer a planted set's engines, in the list's order, never an unlisted package's", () => {
    const planted = root({
      ...plantedPackage("provider-zeta", { name: "@acme/provider-zeta", version: "1.0.0" }, [
        plantedEngine("acmezeta", "zetaread"),
      ]),
      ...plantedPackage("provider-alpha", { name: "@acme/provider-alpha", version: "1.0.0" }, [
        plantedEngine("acmealpha", "alpharead"),
      ]),
      // An unlisted package whose manifest no reader of the set may open.
      "packages/provider-unlisted/package.json": `${JSON.stringify({ name: "@acme/provider-unlisted", version: "1.0.0" })}\n`,
      "packages/provider-unlisted/libredb-provider.json": "{ not json",
      [BUNDLED_LIST]: list(["packages/provider-zeta", "packages/provider-alpha"]),
    });
    expect(shippedEngineIds(planted)).toEqual(["acmezeta", "acmealpha"]);
    expect(publishedExternalEngines(planted).map(({ type }) => type)).toEqual(["acmezeta", "acmealpha"]);
    expect(
      shippedStatementLanguages(planted).map(({ engine, directory, data }) => [engine, directory, data.name]),
    ).toEqual([
      ["acmezeta", "packages/provider-zeta", "zetaread"],
      ["acmealpha", "packages/provider-alpha", "alpharead"],
    ]);
  });
});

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
import { BUNDLED_LIST, BUNDLED_VARIANTS, bundledList, bundledPackage, bundledSet } from "../../scripts/bundled-set.mjs";
import { shippedStatementLanguages } from "../helpers/declared-language-census";
import { plantedBundledList } from "../helpers/planted-bundled-list";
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
  test("the set answers each listed package's listed name and version, its key and its workspace files, in the list's order", () => {
    const planted = root({
      ...plantedPackage("provider-zeta", { name: "@libredb/provider-zeta", version: "0.1.0" }),
      ...plantedPackage("provider-alpha", { name: "@libredb/provider-alpha", version: "0.1.0" }),
      ...plantedPackage("provider-unlisted", { name: "@libredb/provider-unlisted", version: "0.1.0" }),
      ...plantedBundledList(
        [
          { name: "@libredb/provider-zeta", version: "2.1.0" },
          { name: "@libredb/provider-alpha", version: "1.0.0-rc.1+build.7" },
        ],
        { slim: ["@libredb/provider-alpha"] },
      ),
    });
    const zeta = path.join(planted, "packages", "provider-zeta");
    const alpha = path.join(planted, "packages", "provider-alpha");
    const expectedZeta = {
      name: "@libredb/provider-zeta",
      version: "2.1.0",
      key: "provider-zeta",
      directory: zeta,
      manifestFile: path.join(zeta, "libredb-provider.json"),
      entryFile: path.join(zeta, "src", "index.ts"),
    };
    const expectedAlpha = {
      name: "@libredb/provider-alpha",
      version: "1.0.0-rc.1+build.7",
      key: "provider-alpha",
      directory: alpha,
      manifestFile: path.join(alpha, "libredb-provider.json"),
      entryFile: path.join(alpha, "src", "index.ts"),
    };
    expect(bundledList(planted)).toEqual({
      ok: true,
      packages: [
        { name: "@libredb/provider-zeta", version: "2.1.0" },
        { name: "@libredb/provider-alpha", version: "1.0.0-rc.1+build.7" },
      ],
      variants: new Map([["slim", ["@libredb/provider-alpha"]]]),
    });
    // The version is the list's, whatever the workspace package's package.json states.
    expect(bundledSet(planted)).toEqual({
      ok: true,
      packages: [expectedZeta, expectedAlpha],
      variants: new Map([["slim", [expectedAlpha]]]),
    });
    expect(bundledPackage(planted, "provider-alpha")).toEqual(expectedAlpha);
    expect(() => bundledPackage(planted, "provider-unlisted")).toThrow(
      `no bundled package of ${planted} has the key "provider-unlisted"`,
    );
    expect(bundledSet(root(plantedBundledList([])))).toEqual({ ok: true, packages: [], variants: new Map() });
  });

  test("the list states provider packages at exact versions and nothing else, and is refused by name otherwise", () => {
    const listed = (dependencies: unknown, extra: Record<string, unknown> = {}): string =>
      `${JSON.stringify({ private: true, dependencies, ...extra })}\n`;
    const cases: [string | null, string][] = [
      [null, "the list is missing"],
      ["{", "the list is not UTF-8 JSON without a byte order mark"],
      [`\uFEFF${listed({})}`, "the list is not UTF-8 JSON without a byte order mark"],
      ['["@libredb/provider-planted"]\n', "the list is not a JSON object"],
      ['{ "dependencies": {} }\n', 'the list\'s "private" is not true'],
      ['{ "private": "true", "dependencies": {} }\n', 'the list\'s "private" is not true'],
      ['{ "private": true }\n', 'the list\'s "dependencies" is not an object'],
      [
        '{ "private": true, "dependencies": ["@libredb/provider-planted"] }\n',
        'the list\'s "dependencies" is not an object',
      ],
    ];
    for (const key of [
      "name",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
      "bundleDependencies",
      "overrides",
      "resolutions",
      "workspaces",
      "trustedDependencies",
    ]) {
      cases.push([
        listed({}, { [key]: {} }),
        `the list has the key "${key}", and its keys are "private" and "dependencies"`,
      ]);
    }
    for (const version of [
      "^1.0.0",
      "~1.0.0",
      ">=1.0.0",
      "1.0.x",
      "1.0",
      "*",
      "",
      "latest",
      "v1.0.0",
      "=1.0.0",
      "1.0.0 || 2.0.0",
      "01.0.0",
      "workspace:*",
      "file:../provider-planted",
      "link:../provider-planted",
      "../provider-planted",
      "https://example.invalid/provider-planted.tgz",
      "github:libredb/provider-planted",
      "npm:@libredb/provider-other@1.0.0",
    ]) {
      cases.push([
        listed({ "@libredb/provider-planted": version }),
        `the entry "@libredb/provider-planted" states the version ${JSON.stringify(version)}, which is not an exact version`,
      ]);
    }
    cases.push([
      listed({ "@libredb/provider-planted": 1 }),
      'the entry "@libredb/provider-planted" states the version 1, which is not an exact version',
    ]);
    for (const name of [
      "@acme/provider-planted",
      "provider-planted",
      "@libredb/studio",
      "@libredb/provider-",
      "@libredb/provider-Planted",
    ]) {
      cases.push([
        listed({ [name]: "1.0.0" }),
        `the entry ${JSON.stringify(name)} is not a provider package's name, "@libredb/provider-" and lower-case letters, digits and hyphens`,
      ]);
    }
    cases.push([
      listed({ "@libredb/provider-sdk": "1.0.0" }),
      'the entry "@libredb/provider-sdk" is the provider SDK, which is no provider package',
    ]);
    const variants = plantedBundledList([])[BUNDLED_VARIANTS] as string;
    for (const [text, why] of cases) {
      const refused = root(
        text === null ? { [BUNDLED_VARIANTS]: variants } : { [BUNDLED_LIST]: text, [BUNDLED_VARIANTS]: variants },
      );
      const refusal = {
        ok: false as const,
        refusal: `${PREFIX}: ${path.join(refused, ...BUNDLED_LIST.split("/"))}: ${why}`,
      };
      expect([text, bundledList(refused), bundledSet(refused)]).toEqual([text, refusal, refusal]);
    }
  });

  test("the variants name listed packages by name, each once, and are refused by name otherwise", () => {
    const list = plantedBundledList(["@libredb/provider-planted", "@libredb/provider-other"])[BUNDLED_LIST] as string;
    const variantsText = (variants: unknown): string => `${JSON.stringify({ variants })}\n`;
    const cases: [string | null, string][] = [
      [null, "the variants file is missing"],
      ["{", "the variants file is not UTF-8 JSON without a byte order mark"],
      ["[]\n", "the variants file is not a JSON object"],
      ["{}\n", 'the variants file is not an object whose one key is "variants"'],
      ['{ "variants": {}, "packages": [] }\n', 'the variants file is not an object whose one key is "variants"'],
      [variantsText([]), 'the variants file\'s "variants" is not an object'],
      [
        variantsText({ Slim: { withoutNative: ["@libredb/provider-planted"] } }),
        'the variant name "Slim" is not lower-case letters, digits and hyphens, starting with a letter',
      ],
      [variantsText({ slim: {} }), 'the variant "slim" is not an object whose one key is "withoutNative"'],
      [
        variantsText({ slim: { withoutNative: ["@libredb/provider-planted"], packages: [] } }),
        'the variant "slim" is not an object whose one key is "withoutNative"',
      ],
      [
        variantsText({ slim: { withoutNative: [] } }),
        'the variant "slim"\'s "withoutNative" is not an array of one entry or more',
      ],
      [variantsText({ slim: { withoutNative: [7] } }), "the entry variants.slim.withoutNative[0] is not a string"],
      [
        variantsText({ slim: { withoutNative: ["packages/provider-planted"] } }),
        'the entry "packages/provider-planted" of the variant "slim" is not a package the list names',
      ],
      [
        variantsText({ slim: { withoutNative: ["@libredb/provider-unlisted"] } }),
        'the entry "@libredb/provider-unlisted" of the variant "slim" is not a package the list names',
      ],
      [
        variantsText({ slim: { withoutNative: ["@libredb/provider-planted", "@libredb/provider-planted"] } }),
        'the entry "@libredb/provider-planted" of the variant "slim" is listed twice',
      ],
    ];
    for (const [text, why] of cases) {
      const refused = root(
        text === null ? { [BUNDLED_LIST]: list } : { [BUNDLED_LIST]: list, [BUNDLED_VARIANTS]: text },
      );
      const refusal = {
        ok: false as const,
        refusal: `${PREFIX}: ${path.join(refused, ...BUNDLED_VARIANTS.split("/"))}: ${why}`,
      };
      expect([text, bundledList(refused), bundledSet(refused)]).toEqual([text, refusal, refusal]);
    }
    expect(bundledList(root({ [BUNDLED_LIST]: list, [BUNDLED_VARIANTS]: variantsText({}) }))).toEqual({
      ok: true,
      packages: [
        { name: "@libredb/provider-planted", version: "1.0.0" },
        { name: "@libredb/provider-other", version: "1.0.0" },
      ],
      variants: new Map(),
    });
  });

  test("the set refuses a listed package no workspace package bears, and a workspace package.json it cannot read, by name", () => {
    const planted = {
      ...plantedPackage("provider-planted", { name: "@libredb/provider-planted", version: "1.0.0" }),
      "packages/provider-sdk/package.json": `${JSON.stringify({ name: "@libredb/provider-sdk", version: "1.0.0" })}\n`,
    };
    const absent = root({
      ...planted,
      ...plantedBundledList(["@libredb/provider-planted", "@libredb/provider-absent"]),
    });
    expect(bundledSet(absent)).toEqual({
      ok: false,
      refusal: `${PREFIX}: ${path.join(absent, ...BUNDLED_LIST.split("/"))}: the entry "@libredb/provider-absent" is no provider package of the repository's workspace`,
    });

    for (const text of [
      "{",
      JSON.stringify(["@libredb/provider-broken"]),
      JSON.stringify({ name: 7, version: "1.0.0" }),
    ]) {
      const refused = root({
        ...planted,
        "packages/provider-broken/package.json": text,
        ...plantedBundledList(["@libredb/provider-planted"]),
      });
      const packageFile = path.join(refused, "packages", "provider-broken", "package.json");
      expect([text, bundledSet(refused)]).toEqual([
        text,
        {
          ok: false,
          refusal: `${PREFIX}: ${packageFile}: the package.json is not a JSON object stating a string "name"`,
        },
      ]);
    }
  });

  test("the census helpers answer a planted set's engines, in the list's order, never an unlisted package's", () => {
    const planted = root({
      ...plantedPackage("provider-zeta", { name: "@libredb/provider-zeta", version: "1.0.0" }, [
        plantedEngine("acmezeta", "zetaread"),
      ]),
      ...plantedPackage("provider-alpha", { name: "@libredb/provider-alpha", version: "1.0.0" }, [
        plantedEngine("acmealpha", "alpharead"),
      ]),
      // An unlisted package whose manifest no reader of the set may open.
      "packages/provider-unlisted/package.json": `${JSON.stringify({ name: "@libredb/provider-unlisted", version: "1.0.0" })}\n`,
      "packages/provider-unlisted/libredb-provider.json": "{ not json",
      ...plantedBundledList(["@libredb/provider-zeta", "@libredb/provider-alpha"]),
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

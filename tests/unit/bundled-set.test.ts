/**
 * Studio's bundled provider set (scripts/bundled-set.mjs): the one source that answers which provider packages Studio
 * bundles, where each one is and which files are its manifest and its entry, and the census helpers that read the
 * bundled packages as Studio data through it.
 *
 * Every root is planted under the system's temporary directory, outside the repository, so an answer that came from
 * the repository's own packages could not match the planted one.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUNDLED_LIST, BUNDLED_VARIANTS, bundledList, bundledPackage, bundledSet } from "../../scripts/bundled-set.mjs";
import { shippedStatementLanguages } from "../helpers/declared-language-census";
import { installedDirectory, plantedBundledList, plantedInstalledPackage } from "../helpers/planted-bundled-list";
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

/** The package.json and manifest of the provider package `name` at `version` in the bundled install, declaring `engines`. */
function plantedPackage(
  name: string,
  version: string,
  engines: readonly Record<string, unknown>[] = [],
): Record<string, string> {
  return plantedInstalledPackage(name, { engines }, version);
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
  test("the set answers each listed package's listed name and version, its key and its installed files, in the list's order", () => {
    const planted = root({
      ...plantedPackage("@libredb/provider-zeta", "2.1.0"),
      ...plantedInstalledPackage(
        "@libredb/provider-alpha",
        { engines: [], runtime: { entry: "lib/main.mjs" } },
        "1.0.0-rc.1+build.7",
      ),
      ...plantedPackage("@libredb/provider-unlisted", "0.1.0"),
      ...plantedBundledList(
        [
          { name: "@libredb/provider-zeta", version: "2.1.0" },
          { name: "@libredb/provider-alpha", version: "1.0.0-rc.1+build.7" },
        ],
        { slim: ["@libredb/provider-alpha"] },
      ),
    });
    const zeta = path.join(planted, ...installedDirectory("@libredb/provider-zeta").split("/"));
    const alpha = path.join(planted, ...installedDirectory("@libredb/provider-alpha").split("/"));
    const expectedZeta = {
      name: "@libredb/provider-zeta",
      version: "2.1.0",
      key: "provider-zeta",
      directory: zeta,
      manifestFile: path.join(zeta, "libredb-provider.json"),
      entryFile: path.join(zeta, "dist", "index.mjs"),
    };
    const expectedAlpha = {
      name: "@libredb/provider-alpha",
      version: "1.0.0-rc.1+build.7",
      key: "provider-alpha",
      directory: alpha,
      manifestFile: path.join(alpha, "libredb-provider.json"),
      entryFile: path.join(alpha, "lib", "main.mjs"),
    };
    expect(bundledList(planted)).toEqual({
      ok: true,
      packages: [
        { name: "@libredb/provider-zeta", version: "2.1.0" },
        { name: "@libredb/provider-alpha", version: "1.0.0-rc.1+build.7" },
      ],
      variants: new Map([["slim", ["@libredb/provider-alpha"]]]),
    });
    // Each entry file is the one its installed manifest's runtime.entry states.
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
        variantsText({ slim: { withoutNative: ["node_modules/@libredb/provider-planted"] } }),
        'the entry "node_modules/@libredb/provider-planted" of the variant "slim" is not a package the list names',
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

  test("the set refuses a listed package the bundled install does not hold, naming the command that installs it", () => {
    const absent = root({
      ...plantedPackage("@libredb/provider-planted", "1.0.0"),
      ...plantedBundledList(["@libredb/provider-planted", "@libredb/provider-absent"]),
    });
    const packageFile = path.join(absent, ...installedDirectory("@libredb/provider-absent").split("/"), "package.json");
    expect(bundledSet(absent)).toEqual({
      ok: false,
      refusal: `${PREFIX}: ${packageFile}: the installed package.json is missing, so the bundled install does not hold the listed package "@libredb/provider-absent"; run bun run bundled:install`,
    });
  });

  test("the set refuses an installed package.json that does not state the listed name and version, by name", () => {
    const name = "@libredb/provider-planted";
    for (const text of [
      JSON.stringify(["@libredb/provider-planted"]),
      JSON.stringify({ name: "@libredb/provider-other", version: "1.0.0" }),
      JSON.stringify({ name, version: "1.0.1" }),
      JSON.stringify({ name }),
    ]) {
      const refused = root({
        ...plantedPackage(name, "1.0.0"),
        [`${installedDirectory(name)}/package.json`]: text,
        ...plantedBundledList([name]),
      });
      const packageFile = path.join(refused, ...installedDirectory(name).split("/"), "package.json");
      expect([text, bundledSet(refused)]).toEqual([
        text,
        {
          ok: false,
          refusal: `${PREFIX}: ${packageFile}: the installed package.json does not state the listed name "${name}" and version "1.0.0"; run bun run bundled:install`,
        },
      ]);
    }
    const unreadable = root({
      ...plantedPackage(name, "1.0.0"),
      [`${installedDirectory(name)}/package.json`]: "{",
      ...plantedBundledList([name]),
    });
    expect(bundledSet(unreadable)).toEqual({
      ok: false,
      refusal: `${PREFIX}: ${path.join(unreadable, ...installedDirectory(name).split("/"), "package.json")}: the installed package.json is not UTF-8 JSON without a byte order mark, so the bundled install does not hold the listed package "${name}"; run bun run bundled:install`,
    });
  });

  test("the set refuses an installed manifest that is missing or states no string runtime.entry, by name", () => {
    const name = "@libredb/provider-planted";
    const manifestFile = (planted: string): string =>
      path.join(planted, ...installedDirectory(name).split("/"), "libredb-provider.json");
    const cases: [string | null, string][] = [
      [null, "the manifest is missing"],
      ["{", "the manifest is not UTF-8 JSON without a byte order mark"],
      ["[]\n", 'the manifest does not state a string "runtime.entry"'],
      ['{ "engines": [] }\n', 'the manifest does not state a string "runtime.entry"'],
      ['{ "runtime": "dist/index.mjs" }\n', 'the manifest does not state a string "runtime.entry"'],
      ['{ "runtime": { "entry": 7 } }\n', 'the manifest does not state a string "runtime.entry"'],
    ];
    for (const [text, why] of cases) {
      const files = { ...plantedPackage(name, "1.0.0"), ...plantedBundledList([name]) };
      if (text === null) delete files[`${installedDirectory(name)}/libredb-provider.json`];
      else files[`${installedDirectory(name)}/libredb-provider.json`] = text;
      const refused = root(files);
      expect([text, bundledSet(refused)]).toEqual([
        text,
        { ok: false, refusal: `${PREFIX}: ${manifestFile(refused)}: ${why}` },
      ]);
    }
  });

  test("the census helpers answer a planted set's engines, in the list's order, never an unlisted package's", () => {
    const planted = root({
      ...plantedPackage("@libredb/provider-zeta", "1.0.0", [plantedEngine("acmezeta", "zetaread")]),
      ...plantedPackage("@libredb/provider-alpha", "1.0.0", [plantedEngine("acmealpha", "alpharead")]),
      // An unlisted package whose manifest no reader of the set may open.
      ...plantedInstalledPackage("@libredb/provider-unlisted", "{ not json"),
      ...plantedBundledList(["@libredb/provider-zeta", "@libredb/provider-alpha"]),
    });
    expect(shippedEngineIds(planted)).toEqual(["acmezeta", "acmealpha"]);
    expect(publishedExternalEngines(planted).map(({ type }) => type)).toEqual(["acmezeta", "acmealpha"]);
    expect(
      shippedStatementLanguages(planted).map(({ engine, directory, data }) => [engine, directory, data.name]),
    ).toEqual([
      ["acmezeta", installedDirectory("@libredb/provider-zeta"), "zetaread"],
      ["acmealpha", installedDirectory("@libredb/provider-alpha"), "alpharead"],
    ]);
  });
});

describe("the root install", () => {
  test("the root lockfile names no bundled install directory and locks no bundled provider package", () => {
    const repositoryRoot = path.resolve(import.meta.dir, "../..");
    // The SDK the root lockfile does lock is the root's own dependency.
    const rootLock = readFileSync(path.join(repositoryRoot, "bun.lock"), "utf8");
    const list = bundledList(repositoryRoot);
    if (!list.ok) throw new Error(list.refusal);
    expect(list.packages.length).toBeGreaterThan(0);
    expect(rootLock.includes('"distribution/bundled"')).toBe(false);
    expect(list.packages.filter(({ name }) => rootLock.includes(`"${name}@`))).toEqual([]);
  });
});

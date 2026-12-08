/**
 * The first-party grant census (docs/providers/CONTRACT.md, clauses M-54, M-84 and M-87): a package of Studio's bundled
 * providers directory states each engine's grant in its own manifest, as the engine's `grants` member, and boot reads
 * it as the engine's register row. This census holds every such grant of the repository to the manifest it sits in,
 * so a change to an engine's grammar or statement language data cannot merge with its grant silently read restrictive:
 * the same change states the new digest in the manifest, the line its reviewer reads.
 *
 * For every provider package of the repository (`providerPackageDirectories` in scripts/workspace-packages.mjs:
 * `packages/provider-*` but the SDK, which holds every package `distribution/bundled-providers.json` lists, since the
 * list refuses any other entry), the census validates the manifest with the SDK's manifest validator, then, for each
 * engine that states `grants`:
 * - reads it as the grant register reads a row (`manifestGrantRows`, src/lib/provider-host/manifest-grants.ts, and
 *   `registerRefusals`), keyed by the package.json name and version and a digest generated at run time, since nothing
 *   is keyed by a package digest any more, each refusal named by its rule and its manifest pointer;
 * - holds the `grammarSha256` of its composed grant (`composeEngineGrant`, which reads a left-out member at its absent
 *   reading) to the digest of the engine's own `sqlText.grammar` (null where it leaves `sqlText` out) and its
 *   `languageSha256` to the digest of its own `statementLanguageData` (null where it leaves that out), each mismatch naming
 *   both values as JSON.
 * Every engine of every listed package states `grants`, so a bundled engine never ships at its restrictive values by
 * omission. It packs nothing and reads no package digest: the pack's reproducibility is held by
 * tests/unit/scripts/providers-pack.test.ts.
 *
 * Each problem names the package and, where it is the engine's, the engine. A planted root proves the census fails and
 * passes: a planted package lives in a planted root under the system's temporary directory, never under the
 * repository's packages/, since the isolation ratchet reads any `packages/provider-<name>/` directory there as an
 * engine package serving the engines its manifest declares, and the census reads only its files, so no planted root
 * needs a build or node_modules. Engine ids are fixture ids of the form `acme<case>`; no file mode or line ending is
 * read, so every platform reaches each step alike.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { registerRefusals } from "@libredb/grant-register";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { engineLanguageSha256, languageDataSha256 } from "@/lib/db/language-digest";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import {
  generatedDigest,
  manifestGrants,
  packageRow,
  rawManifest,
  VALIDATOR,
  withStatementLanguageData,
} from "../../helpers/package-catalog";
import { plantedRoot, removePlantedRoot } from "../../helpers/planted-package";
import { BUNDLED_LIST, bundledProviderPackages } from "../../../scripts/bundled-providers";
import { providerPackageDirectories } from "../../../scripts/workspace-packages.mjs";

const REPOSITORY_ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", "..", ".."));

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) removePlantedRoot(root);
});

/** What the census held and every problem it found. */
interface Census {
  /** `<name> <version> <engine>` of each engine grant it held, in package and manifest order. */
  readonly held: string[];
  readonly problems: string[];
}

/** The manifest pointer of a register refusal's pointer `pointer` into the rows `rowEngines` index. */
function manifestPointer(pointer: string, rowEngines: readonly number[]): string {
  const [, row, ...rest] = pointer.split("/");
  const engine = rowEngines[Number(row)];
  const [member, ...below] = rest;
  const inner = member === undefined ? "" : `/${member}${below.map((part) => `/${part}`).join("")}`;
  return `/engines/${engine}/grants${inner}`;
}

/** The census of the provider packages of the repository at `root`, a real path; see the module's docblock. */
function firstPartyGrantCensus(root: string): Census {
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  const held: string[] = [];
  const problems: string[] = [];
  for (const directory of providerPackageDirectories(root) as string[]) {
    const absolute = path.join(root, ...directory.split("/"));
    const { name, version } = JSON.parse(fs.readFileSync(path.join(absolute, "package.json"), "utf8")) as {
      readonly name: string;
      readonly version: string;
    };
    const verdict = VALIDATOR.validate(JSON.parse(fs.readFileSync(path.join(absolute, MANIFEST_FILE_NAME), "utf8")));
    if (!verdict.admitted) {
      const [first] = verdict.refusals;
      problems.push(`${name}: the SDK's manifest validator refuses its manifest: ${JSON.stringify(first)}`);
      continue;
    }
    const manifest: ProviderManifest = verdict.manifest;
    const rows = manifestGrantRows({ name, version, digest: generatedDigest() }, manifest);
    const rowEngines = manifest.engines.flatMap((engine, index) => (engine.grants === undefined ? [] : [index]));
    for (const refusal of registerRefusals(rows, [])) {
      const engine = manifest.engines[rowEngines[Number(refusal.pointer.split("/")[1])] as number]?.id;
      problems.push(`${name} ${engine}: ${refusal.rule} at ${manifestPointer(refusal.pointer, rowEngines)}`);
    }
    for (const engine of manifest.engines) {
      if (engine.grants === undefined) {
        if (listed.packages.includes(directory))
          problems.push(`${name} ${engine.id}: a bundled engine states no grants`);
        continue;
      }
      held.push(`${name} ${version} ${engine.id}`);
      const compare = (member: string, stated: string | null, own: string | null): void => {
        if (stated !== own) {
          problems.push(
            `${name} ${engine.id}: ${member} is ${JSON.stringify(stated)}, its manifest's own is ${JSON.stringify(own)}`,
          );
        }
      };
      const { grants } = composeEngineGrant(engine.grants);
      compare(
        "grammarSha256",
        grants.grammarSha256,
        engine.sqlText === undefined ? null : grammarSha256(engine.sqlText.grammar),
      );
      compare("languageSha256", grants.languageSha256, engineLanguageSha256(engine));
    }
  }
  return { held, problems };
}

/** A planted root holding `files`, with the repository's workspaces and no node_modules; its real path. */
function root(files: Readonly<Record<string, string>>): string {
  const planted = fs.realpathSync.native(plantedRoot({ copy: [], workspaces: true, files, linkNodeModules: false }));
  roots.push(planted);
  return planted;
}

const PLANTED_NAME = "@libredb/provider-acmecensus";
const PLANTED_DIRECTORY = "packages/provider-acmecensus";
const PLANTED_ENGINE = "acmecensus";

/** A package.json named `name` at 1.0.0. */
function packageJson(name: string): string {
  return `${JSON.stringify({ name, version: "1.0.0", private: true, type: "module" }, null, 2)}\n`;
}

/** The list text naming `packages`. */
function list(packages: readonly string[]): string {
  return `${JSON.stringify({ packages }, null, 2)}\n`;
}

/** The members of an engine a case edits, as a planted manifest holds them. */
interface PlantedEngine {
  id: string;
  sqlText: { grammar: Record<string, unknown> };
  statementLanguageData: { confirmation: Record<string, unknown> } & Record<string, unknown>;
  grants?: { grants: Record<string, unknown> };
}

/**
 * The manifest of the engine `id`: the SDK's minimal manifest with statement language data and, unless `granted` is
 * false, a grant of agent execution stating the digests of its own grammar and language data.
 */
function plantedManifest(id: string, granted = true): ReturnType<typeof rawManifest> {
  const manifest = rawManifest(id);
  const engine = manifest.engines[0] as unknown as PlantedEngine;
  withStatementLanguageData(manifest.engines[0] as Parameters<typeof withStatementLanguageData>[0]);
  if (granted) {
    engine.grants = {
      grants: manifestGrants(
        packageRow({ name: "", version: "", digest: "" }, id, {
          agentExecution: true,
          grammarSha256: grammarSha256(engine.sqlText.grammar),
          languageSha256: languageDataSha256(engine.statementLanguageData as never),
        }).grants,
      ),
    };
  }
  return manifest;
}

/** The files of a provider package `directory` named `name` holding `manifest`, by path relative to the root. */
function packageFiles(directory: string, name: string, manifest: unknown): Record<string, string> {
  return {
    [`${directory}/package.json`]: packageJson(name),
    [`${directory}/${MANIFEST_FILE_NAME}`]: `${JSON.stringify(manifest, null, 2)}\n`,
  };
}

/** The planted package's manifest in `root` with `change` applied to its one engine. */
function editEngine(root: string, change: (engine: PlantedEngine) => void): void {
  const file = path.join(root, ...PLANTED_DIRECTORY.split("/"), MANIFEST_FILE_NAME);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  change(manifest.engines[0]);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

describe("the first-party grant census", () => {
  test("each first-party engine's grant states the digests of its own grammar and language data", () => {
    const answered = firstPartyGrantCensus(REPOSITORY_ROOT);
    expect(answered.problems).toEqual([]);
    // Every engine of every listed package states its grant, and the census held it.
    const listed = bundledProviderPackages(REPOSITORY_ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    const expected = listed.packages.flatMap((directory) => {
      const absolute = path.join(REPOSITORY_ROOT, ...directory.split("/"));
      const { name, version } = JSON.parse(fs.readFileSync(path.join(absolute, "package.json"), "utf8"));
      const manifest = JSON.parse(fs.readFileSync(path.join(absolute, MANIFEST_FILE_NAME), "utf8")) as {
        readonly engines: readonly { readonly id: string }[];
      };
      return manifest.engines.map((engine) => `${name} ${version} ${engine.id}`);
    });
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.filter((label) => !answered.held.includes(label))).toEqual([]);
  });

  test("a first-party grant that differs from its own manifest or breaks the register's rules fails the census by package, engine and member", () => {
    const planted = root({
      ...packageFiles(PLANTED_DIRECTORY, PLANTED_NAME, plantedManifest(PLANTED_ENGINE)),
      ...packageFiles(
        "packages/provider-acmequiet",
        "@libredb/provider-acmequiet",
        plantedManifest("acmequiet", false),
      ),
      [BUNDLED_LIST]: list([PLANTED_DIRECTORY]),
    });
    // A grant stating its own digests passes; a package with no grant that the list does not name passes too.
    expect(firstPartyGrantCensus(planted)).toEqual({ held: [`${PLANTED_NAME} 1.0.0 ${PLANTED_ENGINE}`], problems: [] });

    const stated = (member: "grammarSha256" | "languageSha256") => {
      const file = path.join(planted, ...PLANTED_DIRECTORY.split("/"), MANIFEST_FILE_NAME);
      return JSON.parse(fs.readFileSync(file, "utf8")).engines[0].grants.grants[member] as string;
    };
    const restore = () =>
      editEngine(planted, (engine) => Object.assign(engine, plantedManifest(PLANTED_ENGINE).engines[0]));

    // One byte of the grammar.
    editEngine(planted, (engine) => {
      engine.sqlText.grammar.dollarTags = false;
    });
    const grammar = JSON.parse(
      fs.readFileSync(path.join(planted, ...PLANTED_DIRECTORY.split("/"), MANIFEST_FILE_NAME), "utf8"),
    ).engines[0].sqlText.grammar;
    expect(firstPartyGrantCensus(planted).problems).toEqual([
      `${PLANTED_NAME} ${PLANTED_ENGINE}: grammarSha256 is ${JSON.stringify(stated("grammarSha256"))}, its manifest's own is ${JSON.stringify(grammarSha256(grammar))}`,
    ]);
    restore();

    // One byte of the statement language data.
    editEngine(planted, (engine) => {
      engine.statementLanguageData.confirmation.maxTextBytes = 4097;
    });
    const data = JSON.parse(
      fs.readFileSync(path.join(planted, ...PLANTED_DIRECTORY.split("/"), MANIFEST_FILE_NAME), "utf8"),
    ).engines[0].statementLanguageData;
    expect(firstPartyGrantCensus(planted).problems).toEqual([
      `${PLANTED_NAME} ${PLANTED_ENGINE}: languageSha256 is ${JSON.stringify(stated("languageSha256"))}, its manifest's own is ${JSON.stringify(languageDataSha256(data))}`,
    ]);
    restore();

    // A grant the register's code rules refuse: decides alone with no language digest, left out and so read as null,
    // which the census also holds to the manifest's own digest.
    const ownLanguage = stated("languageSha256");
    editEngine(planted, (engine) => {
      const { grants } = engine.grants as { grants: Record<string, unknown> };
      grants.decidesAlone = true;
      delete grants.languageSha256;
    });
    expect(firstPartyGrantCensus(planted).problems).toEqual([
      `${PLANTED_NAME} ${PLANTED_ENGINE}: package-language-unreviewed at /engines/0/grants/grants/languageSha256`,
      `${PLANTED_NAME} ${PLANTED_ENGINE}: languageSha256 is null, its manifest's own is ${JSON.stringify(ownLanguage)}`,
    ]);
    restore();

    // A listed package's engine that states no grant.
    editEngine(planted, (engine) => {
      delete engine.grants;
    });
    expect(firstPartyGrantCensus(planted).problems).toEqual([
      `${PLANTED_NAME} ${PLANTED_ENGINE}: a bundled engine states no grants`,
    ]);
    restore();
    expect(firstPartyGrantCensus(planted).problems).toEqual([]);

    // A manifest the SDK's validator refuses fails by package.
    const bare = root({
      ...packageFiles("packages/provider-acmebare", "@libredb/provider-acmebare", {
        engines: [{ id: "acmebare" }],
        runtime: { entry: "dist/index.mjs" },
      }),
      [BUNDLED_LIST]: list([]),
    });
    const refused = firstPartyGrantCensus(bare).problems;
    expect(refused).toHaveLength(1);
    expect(refused[0]).toStartWith("@libredb/provider-acmebare: the SDK's manifest validator refuses its manifest: ");
  });
});

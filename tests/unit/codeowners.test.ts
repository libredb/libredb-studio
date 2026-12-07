/**
 * The owner's review of every claim-bearing path (docs/providers/CONTRACT.md, clause M-84): a first-party package
 * states its grants in its own manifest, so `.github/CODEOWNERS` requests the repository owner's review of every
 * provider package's manifest, the grant register's sources, the four modules that read a grant and compute its claim
 * digests (the grant reader, Studio's two digest modules and the SDK's digest module they re-export), the three
 * modules that decide where a grant comes from (the manifest's grant reader, the providers lock's format and boot),
 * the census that holds every bundled package's grants to its own manifest, this test, and the
 * CODEOWNERS file itself, so a change that drops a rule or weakens a check requests the same review. GitHub does not
 * enforce the file locally, and only requests a review while code owner review is not required, so this test holds it.
 *
 * The file is read with GitHub's documented rules for the subset it admits: each line that is not blank and does not
 * start with `#` is a pattern followed by its owners; a pattern starts with `/`, anchored at the repository's root; `*`
 * matches any characters within one path segment; a pattern ending in `/` matches every path below that directory,
 * and one that does not matches that path and every path below it; the last matching line decides a path's owners, and
 * a line with no owner leaves its paths unowned. Any other pattern (`!`, `[`, `]`, `?`, `\`, `**`, or one not starting
 * with `/`) and any owner not written `@<name>` are refused by line, so the matcher cannot be silently wrong.
 *
 * The claim-bearing paths are computed, never listed: the manifest of every provider package of the repository
 * (`providerPackageDirectories` in scripts/workspace-packages.mjs), every file under packages/grant-register/src/,
 * those modules, the census, this test, the file itself, and the manifest path of a provider package that does not exist yet, so the next
 * engine's move needs no CODEOWNERS edit. Paths are repository-relative with `/`, on every platform.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");
const CODEOWNERS_FILE = ".github/CODEOWNERS";

/** The repository's owner, whose review every claim-bearing path requests. */
const OWNER = "@cevheri";

/**
 * The modules that read a grant and compute its claim digests, the table of absent readings, which says what a
 * member a digest-pinned segment leaves out reads as, so it is part of what a reviewed digest means, and the SDK's
 * composer, which writes a manifest's grant before the grant register reads it.
 */
const CLAIM_MODULES = [
  "src/lib/db/claim-grants.ts",
  "src/lib/db/grammar-digest.ts",
  "src/lib/db/language-digest.ts",
  "packages/provider-sdk/src/manifest/digests.ts",
  "packages/provider-sdk/src/manifest/absent-readings.ts",
  "packages/provider-sdk/src/manifest/compose.ts",
];

/**
 * The modules that decide where an admitted package's grant comes from: its manifest or its lock entry, for a package
 * boot admits and for one the published library's build composed.
 */
const GRANT_SOURCE_MODULES = [
  "src/lib/provider-host/manifest-grants.ts",
  "src/lib/provider-host/providers-lock-format.ts",
  "src/lib/provider-host/boot.ts",
  "src/lib/provider-host/composed-admission.ts",
];

/** The tests that hold the claim-bearing rules: the census of every bundled package's grants, and this test. */
const CLAIM_TESTS = ["tests/unit/db/register-package-row-census.test.ts", "tests/unit/codeowners.test.ts"];

/** A provider package's manifest path that no package has yet. */
const FUTURE_MANIFEST = `packages/provider-acmeowners/${MANIFEST_FILE_NAME}`;

/** One rule of the file: its line number, the expression of its pattern and its owners. */
interface Rule {
  readonly line: number;
  readonly matches: RegExp;
  readonly owners: readonly string[];
}

/**
 * The rules of a CODEOWNERS `text`, in the file's order.
 *
 * @throws {Error} Naming the line, for a pattern or an owner outside the subset the module's docblock names.
 */
function rulesOf(text: string): Rule[] {
  const rules: Rule[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const [pattern = "", ...owners] = trimmed.split(/\s+/);
    if (!pattern.startsWith("/") || /[!?[\]\\]/.test(pattern) || pattern.includes("**")) {
      throw new Error(`${CODEOWNERS_FILE} line ${line}: the pattern ${pattern} is outside the subset this test reads`);
    }
    const owner = owners.find((name) => !/^@[A-Za-z0-9-]+(\/[A-Za-z0-9._-]+)?$/.test(name));
    if (owner !== undefined) {
      throw new Error(`${CODEOWNERS_FILE} line ${line}: the owner ${owner} is not written @<name>`);
    }
    const body = pattern
      .slice(1)
      .split("*")
      .map((part) => part.replace(/[.+^${}()|]/g, "\\$&"))
      .join("[^/]*");
    const matches = pattern.endsWith("/") ? new RegExp(`^${body}.+$`) : new RegExp(`^${body}(/.+)?$`);
    rules.push({ line, matches, owners });
  });
  return rules;
}

/** The owners of the repository-relative `file` under `rules`: the last matching rule's, none where none matches. */
function ownersOf(rules: readonly Rule[], file: string): readonly string[] {
  return rules.findLast(({ matches }) => matches.test(file))?.owners ?? [];
}

/** Every repository-relative file under the directory `relative`, with `/` separators. */
function filesUnder(relative: string): string[] {
  return fs
    .readdirSync(path.join(REPOSITORY_ROOT, ...relative.split("/")), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(REPOSITORY_ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

/** The claim-bearing paths of the repository; see the module's docblock. */
function claimBearingPaths(): string[] {
  const manifests = (providerPackageDirectories(REPOSITORY_ROOT) as string[])
    .map((directory) => `${directory}/${MANIFEST_FILE_NAME}`)
    .filter((file) => fs.existsSync(path.join(REPOSITORY_ROOT, ...file.split("/"))));
  return [
    ...manifests,
    ...filesUnder("packages/grant-register/src"),
    ...CLAIM_MODULES,
    ...GRANT_SOURCE_MODULES,
    ...CLAIM_TESTS,
    CODEOWNERS_FILE,
    FUTURE_MANIFEST,
  ];
}

/** The claim-bearing paths no owner of `text` reviews. */
function unowned(text: string): string[] {
  const rules = rulesOf(text);
  return claimBearingPaths().filter((file) => !ownersOf(rules, file).includes(OWNER));
}

const COMMITTED = fs.readFileSync(path.join(REPOSITORY_ROOT, CODEOWNERS_FILE), "utf8");
const MANIFEST_RULE = `/packages/provider-*/${MANIFEST_FILE_NAME} ${OWNER}`;

describe(".github/CODEOWNERS", () => {
  test("every claim-bearing path has an owner under the last matching rule", () => {
    const paths = claimBearingPaths();
    // Kafka's manifest is among them, and every computed path but the future provider's exists.
    expect(paths).toContain(`packages/provider-kafka/${MANIFEST_FILE_NAME}`);
    expect(paths).toContain("packages/grant-register/src/register.json");
    expect(paths.filter((file) => !fs.existsSync(path.join(REPOSITORY_ROOT, ...file.split("/"))))).toEqual([
      FUTURE_MANIFEST,
    ]);
    expect(unowned(COMMITTED)).toEqual([]);
    // A control: a path outside the claim-bearing set has no owner.
    expect(ownersOf(rulesOf(COMMITTED), "src/lib/db/compatibility.ts")).toEqual([]);
  });

  test("a removed, narrowed or shadowed rule leaves a claim-bearing path unowned, and a pattern outside the read subset is refused by its line", () => {
    expect(COMMITTED).toContain(`${MANIFEST_RULE}\n`);
    const kafka = `packages/provider-kafka/${MANIFEST_FILE_NAME}`;
    const owned = (file: string) => file === kafka || file === FUTURE_MANIFEST;

    const removed = COMMITTED.replace(`${MANIFEST_RULE}\n`, "");
    expect(unowned(removed).filter(owned)).toEqual([kafka, FUTURE_MANIFEST]);
    const shadowed = `${COMMITTED}/packages/\n`;
    expect(unowned(shadowed)).toContain(kafka);
    expect(unowned(shadowed)).toContain(FUTURE_MANIFEST);
    // Narrowed to Kafka's manifest alone, the rule leaves every other provider package's manifest unowned.
    const narrowed = COMMITTED.replace(MANIFEST_RULE, `/${kafka} ${OWNER}`);
    const otherManifests = claimBearingPaths().filter(
      (file) => file.startsWith("packages/provider-") && file.endsWith(`/${MANIFEST_FILE_NAME}`) && file !== kafka,
    );
    expect(otherManifests).toContain(FUTURE_MANIFEST);
    expect(unowned(narrowed)).toEqual(otherManifests);

    const lines = COMMITTED.split("\n").length;
    for (const pattern of ["!/x", "/[ab]", "/packages/**/x", "packages/", "/a?b", "/a\\b"]) {
      expect(() => rulesOf(`${COMMITTED}${pattern} ${OWNER}\n`)).toThrow(
        `${CODEOWNERS_FILE} line ${lines}: the pattern ${pattern} is outside the subset this test reads`,
      );
    }
    expect(() => rulesOf(`${COMMITTED}/x owner@example.com\n`)).toThrow(
      `${CODEOWNERS_FILE} line ${lines}: the owner owner@example.com is not written @<name>`,
    );
  });
});

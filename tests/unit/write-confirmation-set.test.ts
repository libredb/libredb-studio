/**
 * The write confirmation set (#3456): the tests that prove Studio still confirms each bundled engine's writes before it
 * runs them, read from the bundled set's own records, so a bump of the SDK or of a bundled provider package cannot
 * change what Studio confirms or grants without a reviewed change in the same pull request.
 *
 * A bundled package states its own grants and confirmation records in its manifest, and the grant census
 * (tests/unit/db/register-package-row-census.test.ts) holds each grant only to the digests of its own manifest, so a
 * self-consistent bump passes it. `distribution/bundled-review.json` is Studio's readable copy of every bundled engine's
 * composed grants and confirmation records (scripts/bundled-review.ts), written by `bun run bundled:review`; this file
 * holds the installed set equal to it, so a bump that drops a confirmation record or widens a grant fails by package,
 * engine and record until the review is rewritten and committed in the same pull request, where its diff is what the
 * reviewer reads. A package's own confirmation function is code no record states, so each engine whose reader is its
 * package's function runs one statement that must ask and one that must not through the installed package's reader.
 *
 * Every file of the set runs in the required "Unit & Integration Tests" job on every pull request: ci.yml's
 * `pull_request` trigger states no path or branch filter, which tests/unit/workflow-triggers.test.ts holds, so no
 * separate job is needed. The cases that change a package plant the change in memory over the installed manifests, so
 * they read what the bundled set installs; the writer's case alone plants a root on disk.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { engineLanguageSha256 } from "@/lib/db/language-digest";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { readingOfRecord, statementAsks } from "@/lib/sql/dangerous-query";
import {
  BUNDLED_REVIEW,
  type BundledReview,
  bundledReview,
  heldReview,
  main,
  readBundledReview,
  REVIEW_COMMAND,
  reviewDifferences,
  reviewText,
} from "../../scripts/bundled-review";
import { bundledPackage, bundledPackages } from "../../scripts/bundled-set.mjs";
import { servingBundledCommittedPackagesWithFunctions } from "../helpers/committed-package-catalog";
import { plantedBundledList } from "../helpers/planted-bundled-list";
import { plantedRoot, removePlantedRoot } from "../helpers/planted-package";
import { nonEmptySubjects } from "../helpers/served-subjects";
import { valueImportClosure } from "../helpers/value-import-closure";
import { discoverTestFiles } from "../runner/discover";

const ROOT = path.resolve(import.meta.dir, "..", "..");

/**
 * The write confirmation set: each file reads a bundled package's own records through the bundled set and asserts the
 * confirmation Studio requires or the grant it gives. The tests that plant a fixture manifest prove the mechanism and
 * are not in it.
 */
const WRITE_CONFIRMATION_SET: readonly string[] = Object.freeze([
  "tests/unit/write-confirmation-set.test.ts",
  "tests/unit/db/register-package-row-census.test.ts",
  "tests/unit/db/claim-grants.test.ts",
  "tests/unit/db/destructive-commands.test.ts",
  "tests/unit/sql/dangerous-query.test.ts",
  "tests/components/QuerySafetyDialog.test.tsx",
  "tests/unit/lib/api/run-confirmation.test.ts",
  "tests/api/db/query.test.ts",
  "tests/api/db/multi-query.test.ts",
  "tests/api/db/transaction.test.ts",
]);

/** The readers of the bundled set's records a file of the set calls, by name. */
const BUNDLED_READERS =
  /\b(?:bundledPackages?|readBundledReview|servingBundledCommittedPackages\w*|servingCommittedPackage\w*|committedPackageEngine|publishedServerCatalog|publishedPackagesAdmitted|publishedLibraryPackageEngines)\(/;

/**
 * One statement that must ask and one that must not, for each engine whose confirmation reader is its package's own
 * function, each read by that reader as the package's own tests read it.
 */
const PACKAGE_FUNCTION_CORPUS: Readonly<Record<string, { readonly asks: string; readonly runs: string }>> = {
  etcd: { asks: "del /a", runs: "get /a" },
  firestore: { asks: "db.collection('users').doc('a').delete()", runs: "db.collection('users').get()" },
  influxdb: { asks: "DROP MEASUREMENT cpu", runs: "SHOW DATABASES" },
  kubernetes: { asks: "delete pod web -n shop", runs: "get pods -n shop" },
  libredb: { asks: "delete users:1", runs: "get users:1" },
  mongodb: {
    asks: '{"collection": "orders", "operation": "deleteMany", "filter": {}}',
    runs: '{"collection": "orders", "operation": "find", "filter": {}}',
  },
  oxia: { asks: "delete /a", runs: "get /admin/policies/public" },
  redis: { asks: "FLUSHALL", runs: "DBSIZE" },
  s3: { asks: "aws s3api delete-bucket --bucket sales", runs: "aws s3api list-buckets" },
};

/** The members of a manifest engine a case edits. */
interface EditedEngine {
  id: string;
  sqlText?: { grammar: { confirmForms?: unknown[] } & Record<string, unknown> };
  statementLanguageData?: { confirmation: { operations: unknown[]; reader: string } & Record<string, unknown> };
  grants?: { grants: Record<string, unknown> };
}

/** One bundled package as the review reads it: its name and its parsed manifest. */
interface InstalledPackage {
  name: string;
  manifest: ProviderManifest;
}

/** Every bundled package's name and manifest, read anew from the installed set, so a case edits its own copy. */
function installedSet(): InstalledPackage[] {
  return bundledPackages(ROOT).map(({ name, manifestFile }) => ({
    name,
    manifest: JSON.parse(fs.readFileSync(manifestFile, "utf8")) as ProviderManifest,
  }));
}

/** The engines of `pkg`'s manifest, for a case to edit. */
function enginesOf(pkg: InstalledPackage): EditedEngine[] {
  return pkg.manifest.engines as unknown as EditedEngine[];
}

/** Engine `id` of package `name` in `set`, for a case to edit. */
function engineOf(set: readonly InstalledPackage[], name: string, id: string): EditedEngine {
  const engine = set.find((pkg) => pkg.name === name)?.manifest.engines.find((declared) => declared.id === id);
  if (engine === undefined) throw new Error(`the installed set holds no ${name} ${id}`);
  return engine as unknown as EditedEngine;
}

/** The committed review, read once. */
const HELD: BundledReview = heldReview(ROOT);

/** `<package> <engine>` of each engine of the committed review whose composed grant member `member` is false. */
function enginesGrantedFalse(member: string): readonly (readonly [string, string])[] {
  return Object.entries(HELD).flatMap(([name, engines]) =>
    Object.entries(engines)
      .filter(([, review]) => (review.grants as unknown as Record<string, unknown>)[member] === false)
      .map(([id]) => [name, id] as const),
  );
}

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) removePlantedRoot(root);
});

describe("the bundled review", () => {
  test("the installed set's grants and confirmation records are the committed review's", () => {
    const differences = reviewDifferences(HELD, readBundledReview(ROOT));
    if (differences.length > 0) {
      throw new Error(
        [
          `The bundled set's grants or confirmation records differ from ${BUNDLED_REVIEW}:`,
          ...differences,
          `Review each change, then run \`${REVIEW_COMMAND}\` and commit ${BUNDLED_REVIEW} in this pull request.`,
        ].join("\n"),
      );
    }
    expect(fs.readFileSync(path.join(ROOT, BUNDLED_REVIEW), "utf8")).toBe(reviewText(readBundledReview(ROOT)));
  });

  test("a bump that drops a confirmation record and restates its digest fails by package, engine and record", () => {
    // A self-consistent bump: the grant states the new grammar's digest, so the grant census passes it.
    const set = installedSet();
    const snowflake = engineOf(set, "@libredb/provider-snowflake", "snowflake");
    const forms = snowflake.sqlText?.grammar.confirmForms ?? [];
    const [dropped] = forms.splice(0, 1);
    const grants = snowflake.grants?.grants ?? {};
    const before = grants.grammarSha256;
    grants.grammarSha256 = grammarSha256(snowflake.sqlText?.grammar as never);
    expect(reviewDifferences(HELD, bundledReview(set))).toEqual([
      `@libredb/provider-snowflake snowflake: grants.grammarSha256 is ${JSON.stringify(grants.grammarSha256)}, the review holds ${JSON.stringify(before)}`,
      `@libredb/provider-snowflake snowflake: grammar.confirmForms drops ${JSON.stringify(dropped)}`,
    ]);

    // The same over a statement language's operation, the language digest restated.
    const relisted = installedSet();
    const redis = engineOf(relisted, "@libredb/provider-redis", "redis");
    const [operation] = redis.statementLanguageData?.confirmation.operations.splice(0, 1) ?? [];
    const redisGrants = redis.grants?.grants ?? {};
    const held = redisGrants.languageSha256;
    redisGrants.languageSha256 = engineLanguageSha256(redis as never);
    expect(reviewDifferences(HELD, bundledReview(relisted))).toEqual([
      `@libredb/provider-redis redis: grants.languageSha256 is ${JSON.stringify(redisGrants.languageSha256)}, the review holds ${JSON.stringify(held)}`,
      `@libredb/provider-redis redis: confirmation.operations drops ${JSON.stringify(operation)}`,
    ]);
  });

  test("a bump that widens a grant fails by package, engine and grant member", () => {
    for (const member of ["exposable", "decidesAlone"]) {
      const [[name, id]] = nonEmptySubjects(`the bundled engines granted no ${member}`, enginesGrantedFalse(member));
      const set = installedSet();
      const engine = engineOf(set, name, id);
      (engine.grants as { grants: Record<string, unknown> }).grants[member] = true;
      expect(reviewDifferences(HELD, bundledReview(set))).toEqual([
        `${name} ${id}: grants.${member} is true, the review holds false`,
      ]);
    }
  });

  test("a package or an engine added or gone, a part gone and a reordered record are each named", () => {
    const set = installedSet();
    const snowflakeAt = set.findIndex(({ name }) => name === "@libredb/provider-snowflake");
    const [snowflake] = set.splice(snowflakeAt, 1);
    set.push({ ...snowflake, name: "@libredb/provider-acmeadded" });
    const influx = set.find(({ name }) => name === "@libredb/provider-influxdb") as InstalledPackage;
    enginesOf(influx).splice(1, 1);
    delete engineOf(set, "@libredb/provider-redis", "redis").statementLanguageData;
    const postgres = engineOf(set, "@libredb/provider-postgres", "postgres");
    const forms = postgres.sqlText?.grammar.confirmForms ?? [];
    const heldForms = [...forms];
    forms.reverse();
    const mysql = set.find(({ name }) => name === "@libredb/provider-mysql") as InstalledPackage;
    enginesOf(mysql).push({ ...(enginesOf(mysql)[0] as EditedEngine), id: "acmeextra" });
    const composed = bundledReview(set);
    const extra = composed["@libredb/provider-mysql"]?.acmeextra;
    expect(reviewDifferences(HELD, composed)).toEqual([
      `@libredb/provider-influxdb influxdb3: the review holds it, the package states it no more`,
      `@libredb/provider-mysql acmeextra: the package states it, the review holds none: ${JSON.stringify(extra)}`,
      `@libredb/provider-postgres postgres: grammar.confirmForms is ${JSON.stringify([...heldForms].reverse())}, the review holds ${JSON.stringify(heldForms)}`,
      `@libredb/provider-redis redis: confirmation is null, the review holds ${JSON.stringify(HELD["@libredb/provider-redis"]?.redis?.confirmation)}`,
      `@libredb/provider-snowflake: the review holds it, the bundled set lists it no more`,
      `@libredb/provider-acmeadded: the bundled set lists it, the review holds none`,
    ]);
  });

  test("an engine that states no grants is refused by name", () => {
    const set = installedSet();
    delete engineOf(set, "@libredb/provider-redis", "redis").grants;
    expect(() => bundledReview(set)).toThrow(
      "@libredb/provider-redis redis states no grants: every bundled engine states its grant",
    );
  });

  test("the writer writes the review of a planted bundled set, then leaves it as written", () => {
    const name = "@libredb/provider-acmereview";
    const manifest = fs.readFileSync(bundledPackage(ROOT, "provider-snowflake").manifestFile, "utf8");
    const planted = fs.realpathSync.native(
      plantedRoot({
        copy: [],
        workspaces: true,
        linkNodeModules: false,
        files: {
          "packages/provider-acmereview/package.json": `${JSON.stringify({ name, version: "1.0.0", private: true })}\n`,
          [`packages/provider-acmereview/${MANIFEST_FILE_NAME}`]: manifest,
          ...plantedBundledList([name]),
        },
      }),
    );
    roots.push(planted);
    const logged: string[] = [];
    const io = { log: (line: string) => logged.push(line), error: (line: string) => logged.push(`error: ${line}`) };
    const file = path.join(planted, BUNDLED_REVIEW);

    expect(main(["--write"], planted, io)).toBe(0);
    const written = fs.readFileSync(file, "utf8");
    expect(written).toBe(reviewText(readBundledReview(planted)));
    expect(Object.keys(JSON.parse(written))).toEqual([name]);
    expect(main(["--write"], planted, io)).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(written);
    expect(logged).toEqual([`wrote ${BUNDLED_REVIEW}`, `${BUNDLED_REVIEW} is current`]);

    for (const argv of [[], ["--check"], ["--write", "--write"]]) expect(main(argv, planted, io)).toBe(2);
    expect(logged.slice(2)).toEqual(
      Array(3).fill(`error: Usage: ${REVIEW_COMMAND}, which runs bun scripts/bundled-review.ts --write`),
    );
  });

  test("a missing review is refused by name, with the command that writes it", () => {
    expect(() => heldReview(path.join(ROOT, "tests"))).toThrow(
      `${BUNDLED_REVIEW} is missing: run \`${REVIEW_COMMAND}\` and commit it`,
    );
  });
});

describe("each engine whose package reads its confirmation", () => {
  test("asks before a write and runs a read, through the installed package's reader", async () => {
    const engines = nonEmptySubjects(
      "the bundled engines whose confirmation reader is their package's function",
      bundledPackages(ROOT).flatMap(({ key, manifestFile }) =>
        (JSON.parse(fs.readFileSync(manifestFile, "utf8")) as { engines: EditedEngine[] }).engines
          .filter((engine) => engine.statementLanguageData?.confirmation.reader === "package-function")
          .map((engine) => ({ key, id: engine.id })),
      ),
    );
    expect(engines.map(({ id }) => id).sort()).toEqual(Object.keys(PACKAGE_FUNCTION_CORPUS).sort());
    const catalog = await servingBundledCommittedPackagesWithFunctions(...new Set(engines.map(({ key }) => key)));
    for (const { id } of engines) {
      const record = catalog.engines.get(id);
      if (record === undefined) throw new Error(`the bundled catalog serves no ${id}`);
      // The row reads through the package's bound reader, on the server, never the browser's row that asks about all.
      expect([id, record.statementLanguageRow?.refusesOnServer]).toEqual([id, true]);
      const { asks, runs } = PACKAGE_FUNCTION_CORPUS[id] as { asks: string; runs: string };
      const reading = readingOfRecord(record);
      expect([id, asks, statementAsks(asks, reading)]).toEqual([id, asks, true]);
      expect([id, runs, statementAsks(runs, reading)]).toEqual([id, runs, false]);
    }
  }, 30_000); // Nine packages' code imported once.
});

describe("the write confirmation set", () => {
  test("each file of the set runs in the suite and reads a bundled package's own records", () => {
    const discovered = discoverTestFiles(ROOT);
    for (const file of WRITE_CONFIRMATION_SET) {
      expect([file, discovered.includes(file)]).toEqual([file, true]);
      expect([file, BUNDLED_READERS.test(fs.readFileSync(path.join(ROOT, file), "utf8"))]).toEqual([file, true]);
      expect([file, valueImportClosure(file).modules.includes("scripts/bundled-set.mjs")]).toEqual([file, true]);
    }
    // Vacuity: a test that plants its manifest from the SDK's fixture calls no reader of the bundled set.
    const planted = "tests/api/db/package-confirmation-routes.test.ts";
    expect(BUNDLED_READERS.test(fs.readFileSync(path.join(ROOT, planted), "utf8"))).toBe(false);
  }, 60_000); // Ten walks of the module graph, each a few hundred modules read and scanned.
});

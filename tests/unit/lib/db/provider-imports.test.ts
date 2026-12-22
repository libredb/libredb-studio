/**
 * The provider directory stays gone, and no core file gains an import into it (provider plugins program, FND-8).
 *
 * The provider directory, `src/lib/db/providers/`, is gone since the legacy providers' deletion in M18a (#3204), and
 * both allowlists are empty, so this guard holds that it stays so: a file of any kind git lists there fails here, and
 * so does an import by core of a file that comes back, or an import between two of its units. It is the one guard of
 * the directory, so no other test names it as a layer of the source. It holds the two directories that left beside it,
 * `src/lib/db/engine-declarations/` and `src/lib/languages/`, gone in the same way: a file of any kind there fails here.
 *
 * Core is every source file git lists under `src/`, `bin/`, `scripts/` and `vscode-extension/src/` outside
 * `src/lib/db/providers/`; the scanner is `./provider-imports/scan.ts`, whose docblock says what it reads and why.
 * The imports core may hold are listed by file in `./provider-imports/inward-allowlist.ts`, none now, and compared by
 * (file, module) pair: a pair the allowlist does not list fails as new, and a listed pair the source no longer holds
 * fails as stale, so the list only shrinks.
 *
 * No provider unit imports another unit's module either, but the pairs `./provider-imports/cross-unit-allowlist.ts`
 * names, compared the same way: a unit is one provider's code, as the scanner's docblock defines it, so one engine's
 * code never reaches into another engine's directory, and each engine can move into its package alone.
 *
 * The core modules bound for the SDK's `/sql` subpath reach no provider module through their value imports. The
 * decision record that held the inward and outward tables was retired with the provider move, so its tables are held
 * to the source no longer, and the modules it sent to SDK /sql are listed here, in `SDK_SQL_READERS`.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CROSS_UNIT_IMPORTS } from "./provider-imports/cross-unit-allowlist";
import { INWARD_IMPORTS } from "./provider-imports/inward-allowlist";
import {
  type AllowlistEntry,
  compareToAllowlist,
  crossUnitImports,
  type InwardImport,
  inwardImports,
  isCandidate,
  isCorePath,
  isSourcePath,
  moduleSpecifiers,
  outwardImports,
  PROVIDER_DIRECTORY,
  providerReach,
  providerUnit,
  resolveSpecifier,
  SCANNED_ROOTS,
  type SourceText,
  valueImportPaths,
  valueSpecifiers,
} from "./provider-imports/scan";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const ALLOWLIST_FILE = "tests/unit/lib/db/provider-imports/inward-allowlist.ts";
const CROSS_UNIT_FILE = "tests/unit/lib/db/provider-imports/cross-unit-allowlist.ts";
const REAL_TREE_TIMEOUT = 30_000;

/** A planted tree: the files with their text, and the set of every listed path the resolver may answer with. */
function plant(files: Readonly<Record<string, string>>): { files: SourceText[]; listed: ReadonlySet<string> } {
  return {
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
    listed: new Set(Object.keys(files)),
  };
}

const POSTGRES = "src/lib/db/providers/sql/postgres.ts";
const POSTGRES_SPECIFIER = "@/lib/db/providers/sql/postgres";

/** Every import form the scanner reads, each naming the postgres provider module once. */
const IMPORT_FORMS: readonly (readonly [string, string])[] = [
  ["a static import", `import { PostgresProvider } from "${POSTGRES_SPECIFIER}";`],
  ["a type-only import", `import type { PostgresProvider } from "${POSTGRES_SPECIFIER}";`],
  ["an inline type import", `import { type PostgresProvider } from "${POSTGRES_SPECIFIER}";`],
  ["a named re-export", `export { PostgresProvider } from "${POSTGRES_SPECIFIER}";`],
  ["a star re-export", `export * from "${POSTGRES_SPECIFIER}";`],
  ["a side-effect import", `import "${POSTGRES_SPECIFIER}";`],
  ["a dynamic import", `export async function load() {\n  return await import("${POSTGRES_SPECIFIER}");\n}`],
  ["a require call", `const loaded = require("${POSTGRES_SPECIFIER}");\nexport default loaded;`],
  ["an import-equals require", `import loaded = require("${POSTGRES_SPECIFIER}");\nexport default loaded;`],
  ["a typeof import type", `export type Loaded = typeof import("${POSTGRES_SPECIFIER}");`],
];

describe("scan", () => {
  test.each(IMPORT_FORMS)(
    "finds a core import into the provider directory in every import form: %s",
    async (_form, text) => {
      const tree = plant({ "src/lib/core.ts": text, [POSTGRES]: "export class PostgresProvider {}" });
      expect(await inwardImports(tree.files, tree.listed)).toEqual([
        { file: "src/lib/core.ts", module: "sql/postgres.ts" },
      ]);
    },
  );

  test("finds nothing in a comment, a string or a template literal", async () => {
    const tree = plant({
      "src/lib/core.ts": [
        `// import "${POSTGRES_SPECIFIER}";`,
        `/* export * from "${POSTGRES_SPECIFIER}"; */`,
        `export const named = "${POSTGRES_SPECIFIER}";`,
        `export const templated = \`${POSTGRES_SPECIFIER}\`;`,
      ].join("\n"),
      [POSTGRES]: "export class PostgresProvider {}",
    });
    expect(await inwardImports(tree.files, tree.listed)).toEqual([]);
  });

  test("a provider file and a test file are not core", async () => {
    const tree = plant({
      "src/lib/db/providers/sql/mysql.ts": `import { PostgresProvider } from "./postgres";`,
      "tests/unit/core.test.ts": `import { PostgresProvider } from "${POSTGRES_SPECIFIER}";`,
      [POSTGRES]: "export class PostgresProvider {}",
    });
    expect(isCorePath("src/lib/db/providers/sql/mysql.ts")).toBe(false);
    expect(isCorePath("tests/unit/core.test.ts")).toBe(false);
    expect(await inwardImports(tree.files, tree.listed)).toEqual([]);
  });

  test("a path that only begins like the provider directory is outside it", async () => {
    const tree = plant({
      "src/lib/core.ts": [
        `import { a } from "@/lib/db/providers-x/y";`,
        `import { b } from "@/lib/db/provider-files";`,
      ].join("\n"),
      "src/lib/db/providers-x/y.ts": "export const a = 1;",
      "src/lib/db/provider-files.ts": "export const b = 1;",
    });
    expect(isCorePath("src/lib/db/providers-x/y.ts")).toBe(true);
    expect(await inwardImports(tree.files, tree.listed)).toEqual([]);
  });

  test("resolves @/ and relative specifiers from src, bin and vscode-extension/src to the module file, index and .js-to-.ts included", async () => {
    const tree = plant({
      "src/lib/db/relative.ts": `import "./providers/sql/postgres";`,
      "src/lib/api/parent.ts": `import "../db/providers/sql/postgres";`,
      "vscode-extension/src/host.ts": `import "${POSTGRES_SPECIFIER}";`,
      "bin/cli.js": `require("../src/lib/db/providers/sql/postgres");`,
      "src/lib/index-import.ts": `import "@/lib/db/providers/vector/acmevec";`,
      "src/lib/js-import.ts": `import "${POSTGRES_SPECIFIER}.js";`,
      [POSTGRES]: "export class PostgresProvider {}",
      "src/lib/db/providers/vector/acmevec/index.ts": "export class AcmevecProvider {}",
    });
    expect(await inwardImports(tree.files, tree.listed)).toEqual([
      { file: "bin/cli.js", module: "sql/postgres.ts" },
      { file: "src/lib/api/parent.ts", module: "sql/postgres.ts" },
      { file: "src/lib/db/relative.ts", module: "sql/postgres.ts" },
      { file: "src/lib/index-import.ts", module: "vector/acmevec/index.ts" },
      { file: "src/lib/js-import.ts", module: "sql/postgres.ts" },
      { file: "vscode-extension/src/host.ts", module: "sql/postgres.ts" },
    ]);
    expect(resolveSpecifier("src/lib/core.ts", "pg", tree.listed)).toEqual({ kind: "package" });
    expect(resolveSpecifier("src/lib/core.ts", "node:fs", tree.listed)).toEqual({ kind: "package" });
    expect(resolveSpecifier("src/lib/core.ts", "@grpc/proto-loader", tree.listed)).toEqual({ kind: "package" });
    expect(resolveSpecifier("src/lib/core.ts", "./gone", tree.listed)).toEqual({
      kind: "unresolved",
      path: "src/lib/gone",
    });
  });

  test("an unresolvable specifier into the provider directory is still a finding, named by its path", async () => {
    const tree = plant({ "src/lib/core.ts": `import "@/lib/db/providers/sql/gone";\nimport "./also-gone";` });
    expect(await inwardImports(tree.files, tree.listed)).toEqual([{ file: "src/lib/core.ts", module: "sql/gone" }]);
  });

  test("parses only core files whose text names providers", async () => {
    expect(isCandidate({ path: "src/lib/core.ts", text: `import "${POSTGRES_SPECIFIER}";` })).toBe(true);
    expect(isCandidate({ path: "src/lib/core.ts", text: `import "@/lib/db/types";` })).toBe(false);
    expect(isCandidate({ path: POSTGRES, text: `import "./providers";` })).toBe(false);
    expect(isCandidate({ path: "tests/unit/core.test.ts", text: `import "${POSTGRES_SPECIFIER}";` })).toBe(false);
    expect(isCandidate({ path: "src/lib/notes.md", text: "providers" })).toBe(false);
    const forms = await moduleSpecifiers(IMPORT_FORMS.map(([, text]) => ({ path: "src/lib/core.ts", text })));
    for (const specifiers of forms) {
      for (const specifier of specifiers) expect(specifier).toContain("providers");
    }
    expect(isSourcePath("src/lib/core.mts")).toBe(true);
    expect(isSourcePath("bin/cli.cjs")).toBe(true);
    expect(isSourcePath("src/lib/notes.md")).toBe(false);
    expect(SCANNED_ROOTS).toEqual(["src", "bin", "scripts", "vscode-extension/src"]);
  });

  test("outward: lists the core modules provider files import, type-only included, and leaves packages and provider modules out", async () => {
    const tree = plant({
      [POSTGRES]: [
        `import type { QueryResult } from "@/lib/db/types";`,
        `import { QueryError } from "../../errors";`,
        `import pg from "pg";`,
        `import { createHash } from "node:crypto";`,
        `import { SqlBase } from "./sql-base";`,
      ].join("\n"),
      "src/lib/db/providers/sql/sql-base.ts": `import { QueryError } from "@/lib/db/errors";`,
      "src/lib/db/core.ts": `import { QueryError } from "@/lib/db/errors";\nimport "@/lib/logger";`,
      "src/lib/db/types.ts": "export type QueryResult = unknown;",
      "src/lib/db/errors.ts": "export class QueryError {}",
      "src/lib/logger.ts": "export const logger = {};",
    });
    expect([...(await outwardImports(tree.files, tree.listed))]).toEqual([
      ["src/lib/db/errors.ts", [POSTGRES, "src/lib/db/providers/sql/sql-base.ts"]],
      ["src/lib/db/types.ts", [POSTGRES]],
    ]);
  });

  test("outward: an unresolved specifier in a provider file throws, naming it", async () => {
    const tree = plant({ [POSTGRES]: `import { gone } from "./gone";` });
    await expect(outwardImports(tree.files, tree.listed)).rejects.toThrow(
      `${POSTGRES}: "./gone" resolves to no listed file`,
    );
  });

  test("a provider file's unit is its directory, or its flat file with the files its name prefixes", async () => {
    const tree = plant({
      "src/lib/db/providers/sql/acme.ts": "",
      "src/lib/db/providers/sql/acme-rows.ts": "",
      "src/lib/db/providers/sql/acme-plus/index.ts": "",
      "src/lib/db/providers/sql/acme-plus/deep/rows.ts": "",
      "src/lib/db/providers/sql/shared-base.ts": "",
      "src/lib/db/providers/stream/beta/index.ts": "",
      "src/lib/db/providers/stream/beta-errors.ts": "",
      "src/lib/db/providers/stream/beta-errors.md": "",
      "src/lib/db/providers/stream/b.md": "",
    });
    const units = Object.fromEntries(
      [...tree.listed].filter(isSourcePath).map((path) => [path, providerUnit(path, tree.listed)]),
    );
    expect(units).toEqual({
      "src/lib/db/providers/sql/acme.ts": "sql/acme",
      "src/lib/db/providers/sql/acme-rows.ts": "sql/acme",
      "src/lib/db/providers/sql/acme-plus/index.ts": "sql/acme-plus",
      "src/lib/db/providers/sql/acme-plus/deep/rows.ts": "sql/acme-plus",
      "src/lib/db/providers/sql/shared-base.ts": "sql/shared-base",
      "src/lib/db/providers/stream/beta/index.ts": "stream/beta",
      "src/lib/db/providers/stream/beta-errors.ts": "stream/beta",
    });
    // The stated limit: a flat file is told from a companion by its name alone.
    expect(providerUnit("src/lib/db/providers/sql/acme-plus.ts", new Set(["src/lib/db/providers/sql/acme.ts"]))).toBe(
      "sql/acme",
    );
    expect(() => providerUnit("src/lib/db/core.ts", tree.listed)).toThrow("is not in src/lib/db/providers");
    expect(() => providerUnit("src/lib/db/providers/index.ts", tree.listed)).toThrow("is not under a family directory");
  });

  test("finds every import between two provider units, in every import form", async () => {
    for (const [form, text] of IMPORT_FORMS) {
      const tree = plant({
        "src/lib/db/providers/sql/acme/index.ts": text,
        [POSTGRES]: "export class PostgresProvider {}",
      });
      // oxlint-disable-next-line no-await-in-loop -- each form's scan starts its own compiler process, one at a time
      expect({ form, found: await crossUnitImports(tree.files, tree.listed) }).toEqual({
        form,
        found: [{ unit: "sql/acme", module: "sql/postgres.ts" }],
      });
    }

    const tree = plant({
      "src/lib/db/providers/sql/acme/index.ts": [
        'import { a } from "../acme-errors";',
        'import { b } from "./b";',
        'import type { Base } from "../shared-base";',
        'import { c } from "@/lib/db/providers/stream/beta/c";',
        'import { d } from "@/lib/db/core";',
        'import pg from "pg";',
      ].join("\n"),
      "src/lib/db/providers/sql/acme/b.ts": "",
      "src/lib/db/providers/sql/acme-errors.ts": 'import { Base } from "./shared-base";',
      "src/lib/db/providers/sql/acme-plus/index.ts": 'import { x } from "../acme";',
      "src/lib/db/providers/sql/acme.ts": "",
      "src/lib/db/providers/sql/shared-base.ts": "",
      "src/lib/db/providers/stream/beta/c.ts": "",
      "src/lib/db/core.ts": 'import { c } from "@/lib/db/providers/stream/beta/c";',
    });
    expect(await crossUnitImports(tree.files, tree.listed)).toEqual([
      { unit: "sql/acme", module: "sql/shared-base.ts" },
      { unit: "sql/acme", module: "stream/beta/c.ts" },
      { unit: "sql/acme-plus", module: "sql/acme.ts" },
    ]);

    const broken = plant({ "src/lib/db/providers/sql/acme/index.ts": 'import { gone } from "../gone";' });
    await expect(crossUnitImports(broken.files, broken.listed)).rejects.toThrow(
      'src/lib/db/providers/sql/acme/index.ts: "../gone" resolves to no listed file',
    );
  });
});

describe("allowlist", () => {
  test("an import the allowlist does not list is new", async () => {
    const found: InwardImport[] = [
      { file: "src/lib/a.ts", module: "sql/mysql.ts" },
      { file: "src/lib/a.ts", module: "sql/postgres.ts" },
    ];
    const allowlist: AllowlistEntry[] = [{ file: "src/lib/a.ts", modules: ["sql/postgres.ts"] }];
    expect(compareToAllowlist(found, allowlist)).toEqual({
      added: [{ file: "src/lib/a.ts", module: "sql/mysql.ts" }],
      stale: [],
    });
  });

  test("an allowlist pair no import matches is stale", async () => {
    const found: InwardImport[] = [{ file: "src/lib/a.ts", module: "sql/postgres.ts" }];
    const allowlist: AllowlistEntry[] = [
      { file: "src/lib/a.ts", modules: ["sql/mysql.ts", "sql/postgres.ts"] },
      { file: "src/lib/b.ts", modules: ["vector/acmevec/index.ts"] },
    ];
    expect(compareToAllowlist(found, allowlist)).toEqual({
      added: [],
      stale: [
        { file: "src/lib/a.ts", module: "sql/mysql.ts" },
        { file: "src/lib/b.ts", module: "vector/acmevec/index.ts" },
      ],
    });
  });

  test("the allowlist names each file once, files and modules sorted and unique, every module a provider file that exists", async () => {
    const files = INWARD_IMPORTS.map((entry) => entry.file);
    expect(files).toEqual([...new Set(files)].sort());
    for (const entry of INWARD_IMPORTS) {
      expect(isCorePath(entry.file)).toBe(true);
      expect(entry.modules.length).toBeGreaterThan(0);
      expect([...entry.modules]).toEqual([...new Set(entry.modules)].sort());
      const missing = entry.modules.filter((module) => !existsSync(join(ROOT, PROVIDER_DIRECTORY, module)));
      expect({ file: entry.file, missing }).toEqual({ file: entry.file, missing: [] });
    }
  });
});

/** Every file git lists in the repository: tracked, or untracked and not ignored, read once per file run. */
let realTree: { files: SourceText[]; listed: ReadonlySet<string> } | undefined;
function readRealTree(): { files: SourceText[]; listed: ReadonlySet<string> } {
  if (realTree) return realTree;
  const output = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const listed = [...new Set(output.split("\0"))].filter((path) => path !== "" && existsSync(join(ROOT, path))).sort();
  const files = listed
    .filter((path) => isSourcePath(path) && SCANNED_ROOTS.some((root) => path.startsWith(`${root}/`)))
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
  realTree = { files, listed: new Set(listed) };
  return realTree;
}

describe("the real tree", () => {
  test("the provider directory holds no file", () => {
    const { listed } = readRealTree();
    expect(listed.has("src/lib/db/factory.ts")).toBe(true);
    expect([...listed].filter((path) => path.startsWith(`${PROVIDER_DIRECTORY}/`))).toEqual([]);
  });

  test.each(["src/lib/db/engine-declarations", "src/lib/languages"])("%s holds no file", (directory) => {
    const { listed } = readRealTree();
    expect([...listed].filter((path) => path.startsWith(`${directory}/`))).toEqual([]);
  });

  test(
    "core imports into provider directories are exactly the allowlisted pairs",
    async () => {
      const tree = readRealTree();
      const { added, stale } = compareToAllowlist(await inwardImports(tree.files, tree.listed), INWARD_IMPORTS);
      expect(
        added.map(
          ({ file, module }) => `new import ${file} -> ${module}: a core file may not import a provider module`,
        ),
      ).toEqual([]);
      expect(
        stale.map(({ file, module }) => `${file} no longer imports ${module}: delete it from ${ALLOWLIST_FILE}`),
      ).toEqual([]);
    },
    REAL_TREE_TIMEOUT,
  );

  test(
    "no legacy provider directory imports another engine's directory, but the pairs a reviewed list names",
    async () => {
      const tree = readRealTree();
      const found = (await crossUnitImports(tree.files, tree.listed)).map(({ unit, module }) => ({
        file: unit,
        module,
      }));
      const allowlist = CROSS_UNIT_IMPORTS.flatMap(({ module, units }) =>
        units.map((unit) => ({ file: unit, modules: [module] })),
      );
      const { added, stale } = compareToAllowlist(found, allowlist);
      expect(
        added.map(
          ({ file, module }) => `new import ${file} -> ${module}: a provider unit may not import another unit's module`,
        ),
      ).toEqual([]);
      expect(
        stale.map(({ file, module }) => `${file} no longer imports ${module}: delete it from ${CROSS_UNIT_FILE}`),
      ).toEqual([]);
    },
    REAL_TREE_TIMEOUT,
  );
});

/**
 * The core modules bound for the SDK's `/sql` subpath, sorted: the rows of the retired decision record's outward table
 * whose destination was SDK /sql, as the record stood when it was retired.
 */
const SDK_SQL_READERS: readonly string[] = [
  "src/lib/db/sql-writing/shared.ts",
  "src/lib/sql/leading-keyword.ts",
  "src/lib/sql/operative-keyword.ts",
  "src/lib/sql/result-order.ts",
  "src/lib/sql/spans.ts",
  "src/lib/sql/statement-end.ts",
  "src/lib/sql/statement-splitter.ts",
  "src/lib/sql/words.ts",
];

/** One sentence per reader that reaches a provider module: how many, and the path to the first. */
async function reachFindings(
  readers: readonly string[],
  tree: { files: SourceText[]; listed: ReadonlySet<string> },
): Promise<string[]> {
  const findings: string[] = [];
  for (const reader of readers) {
    // One reader at a time, so each parses only what the readers before it did not reach.
    // oxlint-disable-next-line no-await-in-loop -- a reader reuses the trees the one before it parsed
    const reach = await providerReach(reader, tree.files, tree.listed);
    if (reach.length === 0) continue;
    findings.push(
      `${reader} reaches ${reach.length} provider modules through its value imports, first ${reach[0].join(" -> ")}`,
    );
  }
  return findings;
}

describe("the SDK /sql readers", () => {
  test("valueSpecifiers reads what loads a module and leaves out what the compiler erases", async () => {
    const text = [
      'import { a } from "./value";',
      'import type { B } from "./type-only";',
      'import { type C, type D } from "./inline-types";',
      'import { type E, f } from "./mixed";',
      'import g, { type H } from "./default";',
      'import * as i from "./namespace";',
      'import "./side-effect";',
      'export type { J } from "./export-type";',
      'export { type K } from "./export-inline-type";',
      'export { l } from "./export-value";',
      'export * from "./export-star";',
      'import m = require("./import-equals");',
      'export type N = typeof import("./typeof-import");',
      'export const o = () => import("./dynamic");',
      'export const p = require("./require");',
      "export const q = (name: string) => import(name);",
    ].join("\n");

    expect(await valueSpecifiers(text)).toEqual([
      "./value",
      "./mixed",
      "./default",
      "./namespace",
      "./side-effect",
      "./export-value",
      "./export-star",
      "./import-equals",
      "./dynamic",
      "./require",
    ]);
  });

  test("a reader that value-imports the grammar module is reported with the path it took", async () => {
    const tree = plant({
      "src/lib/sql/reader.ts":
        'import { resolveSqlGrammar } from "./grammar";\nimport { x } from "@libredb/provider-sdk/sql";',
      "src/lib/sql/grammar.ts": 'import { sqlGrammarFor } from "@/lib/db/sql-grammar";',
      "src/lib/db/sql-grammar/index.ts": `import { POSTGRES_GRAMMAR } from "${POSTGRES_SPECIFIER}";\nimport data from "./data.json";`,
      "src/lib/db/sql-grammar/data.json": "{}",
      [POSTGRES]: "export const POSTGRES_GRAMMAR = {};",
    });

    expect(await reachFindings(["src/lib/sql/reader.ts"], tree)).toEqual([
      `src/lib/sql/reader.ts reaches 1 provider modules through its value imports, first src/lib/sql/reader.ts -> src/lib/sql/grammar.ts -> src/lib/db/sql-grammar/index.ts -> ${POSTGRES}`,
    ]);
  });

  test("a type-only import of the grammar module reaches no provider module", async () => {
    const tree = plant({
      "src/lib/sql/reader.ts": 'import type { G } from "./grammar";\nimport { type H } from "./grammar";',
      "src/lib/sql/grammar.ts": `import { P } from "${POSTGRES_SPECIFIER}";`,
      [POSTGRES]: "export const P = 1;",
    });

    expect(await reachFindings(["src/lib/sql/reader.ts"], tree)).toEqual([]);
  });

  test("an unresolved specifier or an unread source file in the closure throws, naming it", async () => {
    await expect(
      valueImportPaths("src/a.ts", plant({ "src/a.ts": 'import "./missing";' }).files, new Set(["src/a.ts"])),
    ).rejects.toThrow('src/a.ts: "./missing" resolves to no listed file');
    await expect(
      valueImportPaths("src/a.ts", plant({ "src/a.ts": 'import "./b";' }).files, new Set(["src/a.ts", "src/b.ts"])),
    ).rejects.toThrow("src/b.ts is reached but its text was not read");
  });

  test(
    "every core module bound for SDK /sql reaches no provider module",
    async () => {
      const tree = readRealTree();

      expect(SDK_SQL_READERS.filter((reader) => !tree.listed.has(reader))).toEqual([]);
      expect(await reachFindings(SDK_SQL_READERS, tree)).toEqual([]);
    },
    REAL_TREE_TIMEOUT,
  );
});

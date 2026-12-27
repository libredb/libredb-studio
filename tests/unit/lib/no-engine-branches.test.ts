/**
 * Outside the provider layer, no source file branches on a database type id, apart from a closed list (engine
 * contract spec 6.4).
 *
 * It reads every source file under `src/` and `vscode-extension/src/` that git lists (tracked, and untracked but not
 * ignored), outside the provider layer, and finds each branch shape
 * `./no-engine-branches/scan.ts` names: a table keyed by a type id, an array of type ids, a comparison or `case` label
 * with one, and one in default position. Every finding is held, by file and declaration name, to exactly one of three
 * lists, and each entry names how many findings its declaration holds, so a branch added inside a listed declaration
 * fails as one added anywhere else does:
 *
 * The provider layer is the statement-language packs under `src/lib/agent/languages/**`.
 * The rest of `src/lib/db/` is a shared core like any other and is scanned, the engine contract directories with it:
 * their index tables, which collect one row per engine declared beside its provider, are listed as registries, as are
 * the other tables keyed by type id, and `factory.ts` as the composition root.
 *
 * 1. `REGISTRIES`, the mappings of spec 5.6 that stay, because their job is the mapping;
 * 2. `FALSE_POSITIVES`, a word spelled like a type id that names something else, each with what it names;
 * 3. `DEBT`, a branch that moves into an engine contract, each naming the PR that removes it.
 *
 * A listed entry that no longer matches a finding fails too, so each later PR deletes its debt entries, or lowers the
 * count of one it moves in part, and the debt list ends empty.
 *
 * It also carries the two other rules of the guard it replaces (#1822): `src/components/CreateTableModal.tsx` knows
 * no engine, and the removed `supportsCreateTable` flag is named nowhere under `src/`, `tests/` or `docs/`, apart
 * from this file and the history in the backlog.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publishedEngineIds } from "../../helpers/served-subjects";
import { shippedEngines } from "../../helpers/shipped-engines";
import { type BranchFinding, findEngineBranches, findEngineBranchesIn } from "./no-engine-branches/scan";

const ROOT = join(import.meta.dir, "..", "..", "..");
const SOURCE_FILE = /\.(c|m)?(t|j)sx?$/;
/** The engine contract directories, scanned like the rest of the shared db core. */
const CONTRACT_DIRECTORIES = [
  "src/lib/db/connection-string/",
  "src/lib/db/engine-facets/",
  "src/lib/db/execution-ui/",
  "src/lib/db/migration-ddl/",
  "src/lib/db/sql-grammar/",
  "src/lib/db/sql-writing/",
];
const PROVIDER_LAYER = ["src/lib/agent/languages/"];
const THIS_FILE = "tests/unit/lib/no-engine-branches.test.ts";
const CREATE_TABLE_MODAL = "src/components/CreateTableModal.tsx";
/**
 * The engine ids the guard looks for: those the published server catalog's provider packages serve. Every engine is
 * served by a package, so the bundled id list is empty and a guard over it would find nothing; `publishedEngineIds`
 * refuses an empty list.
 */
const TYPE_IDS: ReadonlySet<string> = new Set(publishedEngineIds());

/**
 * A declaration allowed to branch on a type id, by file and declaration name, with how many findings it holds and the
 * reason it may.
 */
export interface Listed {
  readonly path: string;
  readonly declaration: string;
  readonly count: number;
  readonly reason: string;
}

/** A branch that moves into an engine contract, with the PR of the engine contract plan that removes it. */
export interface Debt extends Listed {
  readonly pr: 2 | 3 | 4 | 5 | 6 | 7 | 8;
}

const DISPLAY_ORDER = "display order only";

/** The registries of spec 5.6, which stay. */
export const REGISTRIES: readonly Listed[] = [
  {
    path: "src/components/admin/tabs/OverviewTab.tsx",
    declaration: "DB_TYPES_PREVIEW",
    count: 1,
    reason: DISPLAY_ORDER,
  },
];

/** A spelling of a type id that names something else. */
export const FALSE_POSITIVES: readonly Listed[] = [
  {
    path: "src/lib/storage/factory.ts",
    declaration: "getStorageProvider",
    count: 3,
    reason: "Studio's own storage backends (`STORAGE_PROVIDER`), not a database engine",
  },
  {
    path: "src/lib/storage/provider-type.ts",
    declaration: "SERVER_STORE_PROVIDERS",
    count: 1,
    reason: "Studio's own storage backends (`STORAGE_PROVIDER`) that keep a server store, not database engines",
  },
  {
    path: "src/lib/storage/provider-type.ts",
    declaration: "storageSharedByReplicas",
    count: 1,
    reason: "Studio's own storage backends (`STORAGE_PROVIDER`): which one every replica shares",
  },
  {
    path: "src/lib/storage/store-file.ts",
    declaration: "storeFile",
    count: 2,
    reason: "Studio's own storage backends (`STORAGE_PROVIDER`) that are a file of the server, not database engines",
  },
  {
    path: "src/lib/config/auth-preflight.ts",
    declaration: "verifyStorageDatabaseAtBoot",
    count: 1,
    reason: "Studio's own PostgreSQL storage backend (`STORAGE_PROVIDER=postgres`), not a database engine",
  },
  {
    path: "src/lib/agent/config.ts",
    declaration: "resolveAgentAvailability",
    count: 1,
    reason: "the agent run ledger's backend (`WORKFLOW_POSTGRES_URL`), not a database engine",
  },
  {
    path: "src/lib/governance/config.ts",
    declaration: "governanceSource",
    count: 2,
    reason: "the governance source value `GOVERNANCE_SOURCE=postgres`, not a database engine",
  },
  {
    path: "src/lib/distribution/channels.generated.ts",
    declaration: "LIVE_PLATFORMS",
    count: 1,
    reason: "a distribution platform (`kubernetes`), not a database engine",
  },
  {
    path: "src/lib/distribution/deploy-groups.ts",
    declaration: "DEPLOY_GROUP_ORDER",
    count: 1,
    reason: "a distribution showcase group (`kubernetes`), not a database engine",
  },
  {
    path: "src/lib/distribution/deploy-groups.ts",
    declaration: "DEPLOY_GROUP_LABELS",
    count: 1,
    reason: "a distribution showcase group (`kubernetes`), not a database engine",
  },
  {
    path: "src/lib/editor/monaco-languages.generated.ts",
    declaration: "MONACO_OWN_LANGUAGES",
    count: 1,
    reason: "Monaco's own editor language ids, not database engines",
  },
  {
    path: "src/lib/seed/vault-client.ts",
    declaration: "authPath",
    count: 1,
    reason: "Vault's Kubernetes auth mount path (`DEFAULT_K8S_AUTH_PATH`), not a database engine",
  },
];

/** Every branch of spec 2.6 not yet moved, with the PR that moves it. */
export const DEBT: readonly Debt[] = [
  // Empty: every engine-contract move has landed.
];

/** Every file git lists under `paths`: tracked, or untracked and not ignored. */
function listedFiles(...paths: string[]): string[] {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return [...new Set(listed.split("\0"))].filter((path) => path !== "" && existsSync(join(ROOT, path))).sort();
}

/**
 * Every file git lists under `paths` whose text holds `text`: tracked, or untracked and not ignored, as `listedFiles`
 * lists them. One `git grep` run reads them, rather than one file read per listed file, which outgrew bun's
 * five-second test timeout on the macOS runner. `git grep` exits 1 when nothing matches; any other non-zero status
 * is an error.
 */
function listedFilesNaming(text: string, ...paths: string[]): string[] {
  const result = spawnSync("git", ["grep", "-l", "-z", "--untracked", "--fixed-strings", "-e", text, "--", ...paths], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (result.status === 1) return [];
  if (result.status !== 0) throw new Error(`git grep failed with status ${result.status}: ${result.stderr}`);
  return result.stdout
    .split("\0")
    .filter((path) => path !== "")
    .sort();
}

/** A module a scanned file imports, read so a type alias or constant from it is followed (spec 6.4). */
const readModule = (path: string): string | undefined => {
  try {
    return readFileSync(join(ROOT, path), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR") return undefined;
    throw error;
  }
};

/** The source files the guard reads: those outside the provider layer. */
function scannedFiles(): string[] {
  return listedFiles("src", "vscode-extension/src").filter(
    (path) => SOURCE_FILE.test(path) && !PROVIDER_LAYER.some((layer) => path.startsWith(layer)),
  );
}

/** Every branch on a type id in the source files outside the provider layer. */
function branches(): Promise<BranchFinding[]> {
  return findEngineBranchesIn(
    scannedFiles().map((path) => ({ path, source: readFileSync(join(ROOT, path), "utf8") })),
    TYPE_IDS,
    readModule,
  );
}

const LISTS: Readonly<Record<string, readonly Listed[]>> = { REGISTRIES, FALSE_POSITIVES, DEBT };
const key = ({ path, declaration }: { path: string; declaration: string }): string => `${path} ${declaration}`;

describe("the guard's subject", () => {
  test("reads the published catalog's engine ids", () => {
    const published = publishedEngineIds();
    expect(published.length).toBeGreaterThan(0);
    expect([...TYPE_IDS]).toEqual([...published]);
  });

  test("finds a planted core file that compares each published engine id, and no list holds it", async () => {
    const path = "src/lib/planted-engine-branch.ts";
    const published = publishedEngineIds();
    const source = [
      "export function plantedEngineBranch(type: string): number {",
      ...published.map((id, at) => `  if (type === ${JSON.stringify(id)}) return ${at};`),
      "  return -1;",
      "}",
    ].join("\n");
    const planted = await findEngineBranches(path, source, TYPE_IDS);
    expect(planted.map((finding) => [finding.declaration, finding.shape])).toEqual(
      published.map(() => ["plantedEngineBranch", "comparison"]),
    );
    const held = planted.filter((finding) =>
      Object.values(LISTS).some((list) => list.some((e) => key(e) === key(finding))),
    );
    expect(held).toEqual([]);
  });
});

const found = await branches();

describe("type-id branches outside the provider layer", () => {
  test("scan the VS Code extension's sources as well as src/", () => {
    expect(scannedFiles().filter((path) => path.startsWith("vscode-extension/src/")).length).toBeGreaterThan(0);
  });

  test("scan the shared db core, the MCP server and the components", () => {
    const scanned = scannedFiles();
    for (const shared of [
      "src/lib/db/factory.ts",
      "src/lib/db/destructive-commands.ts",
      "src/lib/db/utils/",
      ...CONTRACT_DIRECTORIES,
    ]) {
      expect(
        scanned.some((path) => path.startsWith(shared)),
        shared,
      ).toBe(true);
    }
    for (const shared of ["src/lib/mcp/", "src/components/"]) {
      expect(scanned.filter((path) => path.startsWith(shared)).length, shared).toBeGreaterThan(0);
    }
  });

  test("are each held by exactly one list", () => {
    const unheld = found
      .filter(
        (finding) => Object.values(LISTS).filter((list) => list.some((e) => key(e) === key(finding))).length !== 1,
      )
      .map((finding) => `${finding.path}:${finding.line} ${finding.declaration} ${finding.shape} ${finding.text}`);
    expect(unheld).toEqual([]);
  });

  test("leave no listed entry without a branch", () => {
    const present = new Set(found.map(key));
    const absent = Object.entries(LISTS).flatMap(([name, list]) =>
      list.filter((entry) => !present.has(key(entry))).map((entry) => `${name}: ${key(entry)} (${entry.reason})`),
    );
    expect(absent).toEqual([]);
  });

  test("hold exactly the number of findings each entry names", () => {
    const held = new Map<string, number>();
    for (const finding of found) held.set(key(finding), (held.get(key(finding)) ?? 0) + 1);
    const miscounted = Object.entries(LISTS).flatMap(([name, list]) =>
      list
        .filter((entry) => (held.get(key(entry)) ?? 0) !== entry.count)
        .map((entry) => `${name}: ${key(entry)} lists ${entry.count}, holds ${held.get(key(entry)) ?? 0}`),
    );
    expect(miscounted).toEqual([]);
  });

  test("list each entry once, and each debt entry names a PR of the plan", () => {
    const keys = Object.values(LISTS).flatMap((list) => list.map(key));
    expect(keys.filter((entry, at) => keys.indexOf(entry) !== at)).toEqual([]);
    expect(DEBT.filter((entry) => !(entry.pr >= 2 && entry.pr <= 8)).map(key)).toEqual([]);
  });
});

/** The statement text of `path`, with its comments blanked so prose about an engine is not read as a branch. */
function codeOf(path: string): string {
  return readFileSync(join(ROOT, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/**
 * Every explain format a shipped engine declares: each manifest engine's `editor.explainFormat` and each of its
 * `editor.explainFormatAlternatives`, read from the provider packages of the repository.
 */
function shippedExplainFormats(): string[] {
  const formats = shippedEngines().flatMap(({ declaration }) => {
    const editor = declaration.editor as
      { explainFormat?: string | null; explainFormatAlternatives?: readonly string[] } | undefined;
    return [editor?.explainFormat ?? [], editor?.explainFormatAlternatives ?? []].flat();
  });
  return [...new Set(formats)].sort();
}

// An engine fact the scan cannot see, because its value is not a type id, held to the module that owns it.
describe("engine facts spelled by a value other than a type id", () => {
  test("core spells no explain format a shipped engine declares, and holds no plan strategy", () => {
    const formats = shippedExplainFormats();
    expect(formats.length).toBeGreaterThan(0);
    // The files whose text names a format at all, found by one `git grep` per format, then read with comments blanked.
    const naming = new Set(formats.flatMap((format) => listedFilesNaming(format, "src")));
    const spelled = [...naming]
      .filter((path) => /\.tsx?$/.test(path))
      .flatMap((path) => {
        const code = codeOf(path);
        return formats
          .filter((format) => ['"', "'", "`"].some((quote) => code.includes(`${quote}${format}${quote}`)))
          .map((format) => `${path}: ${format}`);
      });
    expect(spelled).toEqual([]);
    expect(readFileSync(join(ROOT, "src/lib/db/types.ts"), "utf8")).not.toMatch(/\bExplainFormat\b/);
    expect(existsSync(join(ROOT, "src/lib/explain"))).toBe(false);
  });

  test("the test data generator names no engine's request operation: the sql-writing row writes it", () => {
    expect(codeOf("src/components/TestDataGenerator.tsx")).not.toMatch(/["'`]insertMany["'`]/);
  });
});

describe("the Create Table form knows no engine (#1822)", () => {
  const source = readFileSync(join(ROOT, CREATE_TABLE_MODAL), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

  test("imports no DatabaseType and takes no dbType", () => {
    expect(source.match(/\b(DatabaseType|dbType)\b/g) ?? []).toEqual([]);
  });

  test("spells no type id as a string literal", () => {
    const spelled = [...TYPE_IDS].filter((id) =>
      ['"', "'", "`"].some((quote) => source.includes(`${quote}${id}${quote}`)),
    );
    expect(spelled).toEqual([]);
  });
});

describe("the removed supportsCreateTable flag (#1822)", () => {
  test("is named nowhere under src, tests or docs", () => {
    const exempt = new Set([THIS_FILE]);
    const named = listedFilesNaming("supportsCreateTable", "src", "tests", "docs").filter((path) => !exempt.has(path));
    expect(named, "declare `createTable` in the provider's capabilities").toEqual([]);
  });
});

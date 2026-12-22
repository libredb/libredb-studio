/**
 * The lint gate runs only on the pinned Bun and holds the rules that guard an XSS sink, an un-awaited async assertion, a
 * focused test, a non-null assertion before `??` and the promise rules on the asynchronous paths, it lists each
 * react-hooks suppression, neither bunfig.toml nor a tracked suppressions file, nested configuration or .eslintignore can
 * override its configuration, no ignore file hides a tracked source file from it, and the planted-root helper bounds a
 * tool run.
 *
 * Each lint case plants one violation in a throwaway root that carries the repository's own lint configuration, runs
 * `bun lint` there, and asserts the gate reports it, so a Bun upgrade that stops reporting it fails here by name.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  REPOSITORY_ROOT,
  plantedGitEnvironment,
  plantedRoot,
  removePlantedRoot,
  runBun,
  runTool,
  trackPlantedFiles,
} from "../helpers/planted-package";

const roots: string[] = [];

/** The directories .oxlintrc.type-aware.json scopes its promise rules to. */
const TYPE_AWARE_DIRECTORIES = ["src/app/api", "src/lib/db", "src/lib/storage", "src/lib/grant-register"];

/** The configuration file names Bun 1.5.0's `bun lint` reads in a directory below the root, measured one by one. */
const NESTED_LINT_CONFIGURATIONS = [".oxlintrc.json", ".oxlintrc.jsonc", "oxlint.config.ts", "oxlint.config.mts"];

/** The extensions Bun 1.5.0's `bun lint` reads, measured one by one. */
const LINTED_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro"];

/** The paths `git ls-files` lists with `args` in `cwd`, read NUL-separated so git quotes no path. */
function listedFiles(args: readonly string[], cwd = REPOSITORY_ROOT, env = process.env): string[] {
  return execFileSync("git", ["ls-files", "-z", ...args], { cwd, env, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
}

/** The files git tracks under a repository directory. */
function trackedFiles(directory: string): string[] {
  return listedFiles(["--", directory]);
}

/**
 * The tracked files of the repository at `cwd` that `bun lint` should read and does not: each has a linted extension,
 * the root .oxlintrc.json does not leave it out, and the linter's own listing lacks it. The linter is asked and not
 * git, because the two read some ignore lines differently. The ignorePatterns are written as .gitignore lines, so git
 * answers which files they cover.
 */
function skippedSources(cwd: string, env = process.env): string[] {
  const config = Bun.JSONC.parse(readFileSync(path.join(cwd, ".oxlintrc.json"), "utf8")) as {
    ignorePatterns: string[];
  };
  const leftOut = new Set(
    listedFiles(["-c", "-i", ...config.ignorePatterns.map((pattern) => `--exclude=${pattern}`)], cwd, env),
  );
  // The listing holds absolute paths; both sides are resolved, since a temporary directory can have a second name.
  const listing = runBun(cwd, ["lint", "--no-script", "--list-files"], { timeoutMs: 50_000 }).stdout;
  const linted = new Set(
    listing
      .split(/\r?\n/)
      .filter(Boolean)
      .map((file) => realpathSync.native(file)),
  );
  const top = realpathSync.native(cwd);
  return listedFiles(["-c"], cwd, env).filter(
    (file) =>
      LINTED_EXTENSIONS.includes(path.posix.extname(file)) && !leftOut.has(file) && !linted.has(path.join(top, file)),
  );
}

function root(options: Parameters<typeof plantedRoot>[0]): string {
  const made = plantedRoot(options);
  roots.push(made);
  return made;
}

afterEach(() => {
  for (const made of roots.splice(0)) removePlantedRoot(made);
});

interface LintReport {
  diagnostics: { code: string; severity: string; filename: string; labels: { span: { line: number } }[] }[];
}

/** Runs `bun lint` in the root as the lint script does, and returns its exit code and the findings it reports. */
function lint(made: string, args: readonly string[]): { exitCode: number | null; findings: unknown[][] } {
  const run = runBun(made, ["lint", "--no-script", ...args, "--format", "json"], { timeoutMs: 50_000 });
  const report: LintReport = JSON.parse(run.stdout);
  return {
    exitCode: run.exitCode,
    findings: report.diagnostics.map((diagnostic) => [
      diagnostic.filename,
      diagnostic.code,
      diagnostic.severity,
      diagnostic.labels[0].span.line,
    ]),
  };
}

describe("the lint gate", () => {
  test("bun lint refuses dangerouslySetInnerHTML in application code", () => {
    // react/no-danger sits in a category .oxlintrc.json leaves off, so the file names it; without
    // that line a new use of the attribute, an XSS sink, would pass the gate unreported.
    const made = root({
      copy: [".oxlintrc.json"],
      files: {
        "src/components/Planted.tsx":
          "export function Planted({ html }: { html: string }) {\n  return <div dangerouslySetInnerHTML={{ __html: html }} />;\n}\n",
      },
      linkNodeModules: false,
    });

    expect(lint(made, [])).toEqual({
      exitCode: 1,
      findings: [["src/components/Planted.tsx", "react(no-danger)", "error", 2]],
    });
  }, 60_000);

  test("bun lint refuses an async assertion that is neither awaited nor returned", () => {
    // Since Bun 1.5 `.resolves` and `.rejects` return a promise instead of settling in place, so
    // one that is not awaited runs after the code that follows it; .oxlintrc.json names
    // bun:test/valid-expect so the gate refuses it.
    const made = root({
      copy: [".oxlintrc.json"],
      files: {
        "tests/unit/planted.test.ts":
          'import { expect, test } from "bun:test";\n\ntest("planted", () => {\n  expect(Promise.resolve(1)).resolves.toBe(1);\n});\n',
      },
      linkNodeModules: false,
    });

    expect(lint(made, [])).toEqual({
      exitCode: 1,
      findings: [["tests/unit/planted.test.ts", "bun:test(valid-expect)", "error", 4]],
    });
  }, 60_000);

  test("bun lint refuses a focus written as a bracket lookup, which scripts/only-check.mjs cannot see", () => {
    const made = root({
      copy: [".oxlintrc.json"],
      files: {
        "tests/unit/planted.test.ts":
          'import { expect, test } from "bun:test";\n\ntest["only"]("planted", () => {\n  expect(1).toBe(1);\n});\n',
      },
      linkNodeModules: false,
    });

    expect(lint(made, [])).toEqual({
      exitCode: 1,
      findings: [["tests/unit/planted.test.ts", "bun:test(no-focused-tests)", "error", 3]],
    });
  }, 60_000);

  test("bun lint refuses a non-null assertion on the left of ??", () => {
    // oxlint 1.97 held typescript/no-non-null-asserted-nullish-coalescing at error through the suspicious category;
    // Bun's copy has the rule but leaves it off by default, so .oxlintrc.json names it.
    const made = root({
      copy: [".oxlintrc.json"],
      files: {
        "src/lib/planted.ts":
          'declare const settings: { theme?: string };\nexport const theme = settings.theme! ?? "light";\n',
      },
      linkNodeModules: false,
    });

    expect(lint(made, [])).toEqual({
      exitCode: 1,
      findings: [["src/lib/planted.ts", "typescript(no-non-null-asserted-nullish-coalescing)", "error", 2]],
    });
  }, 60_000);

  test("bunfig.toml holds no lint table, which would override both .oxlintrc files", () => {
    // `bun lint` reads a [lint] table of bunfig.toml over the configuration file it is given, so a [lint.rules] line
    // there would turn a rule off for every run while .oxlintrc.json still names it.
    const bunfig = Bun.TOML.parse(readFileSync(path.join(REPOSITORY_ROOT, "bunfig.toml"), "utf8")) as object;

    expect(Object.keys(bunfig)).not.toContain("lint");
  });

  test("the tree tracks no suppressions file, nested lint configuration or .eslintignore, each of which turns a finding off", () => {
    // `bun lint` drops every finding a root oxlint-suppressions.json lists, lints no file an .eslintignore in any
    // directory names, and for a directory below the root that holds one of NESTED_LINT_CONFIGURATIONS reads that file
    // instead of the root configuration in the run without -c, so any of them would turn a finding off while the
    // .oxlintrc file that names the rule is unchanged.
    const refused = trackedFiles(".").filter(
      (file) =>
        file === "oxlint-suppressions.json" ||
        path.posix.basename(file) === ".eslintignore" ||
        (file.includes("/") && NESTED_LINT_CONFIGURATIONS.includes(path.posix.basename(file))),
    );

    expect(refused).toEqual([]);
  });

  test("bun lint reads every tracked source file ignorePatterns does not leave out", () => {
    expect(skippedSources(REPOSITORY_ROOT)).toEqual([]);
  }, 60_000);

  test.each([
    { ignoreFile: ".gitignore", line: "src/planted.ts", hidden: "src/planted.ts" },
    { ignoreFile: "operator/.gitignore", line: "gen/", hidden: "operator/gen/planted.ts" },
    // `bun lint` expands a brace group, which git reads as written.
    { ignoreFile: ".gitignore", line: "src/{planted,other}/", hidden: "src/planted/a.ts" },
    ...LINTED_EXTENSIONS.map((extension) => ({
      ignoreFile: ".gitignore",
      line: `other/*${extension}`,
      hidden: `other/planted${extension}`,
    })),
  ])(
    "bun lint passes over a tracked $hidden that the line $line of $ignoreFile hides, and the check names it",
    ({ ignoreFile, line, hidden }) => {
      const component = [".vue", ".svelte", ".astro"].includes(path.posix.extname(hidden));
      const made = root({
        copy: [".oxlintrc.json"],
        files: {
          [hidden]: component ? "<script>\ndebugger;\n</script>\n" : "debugger;\n",
          "src/clean.ts": "export const clean = 1;\n",
          // Two tracked files the check leaves out: one ignorePatterns covers, and one bun lint does not read.
          ".claude/workflows/covered.js": "debugger;\n",
          "src/data.json": "{}\n",
          "operator/.gitignore": "",
        },
        linkNodeModules: false,
      });
      appendFileSync(path.join(made, ".gitignore"), ".claude/\n*.json\n");
      trackPlantedFiles(made);
      const env = plantedGitEnvironment(made);

      expect(lint(made, [])).toEqual({
        exitCode: 1,
        findings: [[hidden, "eslint(no-debugger)", "error", component ? 2 : 1]],
      });
      expect(skippedSources(made, env)).toEqual([]);

      appendFileSync(path.join(made, ignoreFile), `${line}\n`);

      expect(lint(made, [])).toEqual({ exitCode: 0, findings: [] });
      expect(skippedSources(made, env)).toEqual([hidden]);
    },
    60_000,
  );

  test("bun lint lists a react-hooks suppression, inside which the React Compiler rules report nothing", () => {
    // The React Compiler rules skip a whole function that holds a react-hooks disable comment, so the render-time ref
    // write below, which react/refs refuses at error anywhere else, passes. .oxlintrc.json holds
    // react/rule-suppression at warning so each such comment is listed; this fails when that line goes, and when a
    // Bun release stops skipping, which is when a removed disable comment may be needed again.
    const made = root({
      copy: [".oxlintrc.json"],
      files: {
        "src/components/Planted.tsx": [
          'import { useEffect, useRef } from "react";',
          "",
          "export function Planted({ value }: { value: number }) {",
          "  const ref = useRef(0);",
          "  ref.current = value;",
          "  useEffect(() => {",
          "    void value;",
          "    // oxlint-disable-next-line react-hooks/exhaustive-deps",
          "  }, []);",
          "  return <div>{ref.current}</div>;",
          "}",
          "",
        ].join("\n"),
      },
      linkNodeModules: false,
    });

    expect(lint(made, [])).toEqual({
      exitCode: 0,
      findings: [["src/components/Planted.tsx", "react(rule-suppression)", "warning", 8]],
    });
  }, 60_000);

  test("the type-aware run holds its three promise rules in each scoped directory and nowhere else", () => {
    // .oxlintrc.type-aware.json scopes no-floating-promises, no-misused-promises and await-thenable to the
    // asynchronous paths. The same file, one violation of each rule and two of no-misused-promises, is planted in each
    // scoped directory and in src/components/, so a scope line or a rule that goes, or a scope that widens, fails
    // here. The tsconfig.json and the linked install give the checker the project's types.
    const seed = [
      "export async function load(): Promise<number> {",
      "  return 1;",
      "}",
      "",
      "declare function each(callback: () => void): void;",
      "",
      "export async function run(): Promise<void> {",
      "  load();",
      "  if (load()) {",
      "    return;",
      "  }",
      "  each(async () => {",
      "    await load();",
      "  });",
      "  await 3;",
      "}",
      "",
    ].join("\n");
    const made = root({
      copy: [".oxlintrc.type-aware.json", "tsconfig.json"],
      files: Object.fromEntries(
        [...TYPE_AWARE_DIRECTORIES, "src/components"].map((directory) => [`${directory}/planted.ts`, seed]),
      ),
      linkNodeModules: true,
    });

    const { exitCode, findings } = lint(made, ["-c", ".oxlintrc.type-aware.json"]);
    expect(exitCode).toBe(1);
    expect(
      findings.toSorted((a, b) => String(a[0]).localeCompare(String(b[0])) || Number(a[3]) - Number(b[3])),
    ).toEqual(
      TYPE_AWARE_DIRECTORIES.toSorted().flatMap((directory) => [
        [`${directory}/planted.ts`, "typescript(no-floating-promises)", "error", 8],
        [`${directory}/planted.ts`, "typescript(no-misused-promises)", "error", 9],
        [`${directory}/planted.ts`, "typescript(no-misused-promises)", "error", 12],
        [`${directory}/planted.ts`, "typescript(await-thenable)", "error", 15],
      ]),
    );
  }, 60_000);

  test("each directory the type-aware scope names holds a tracked file", () => {
    // A scope entry whose directory has left the tree holds nothing and reads as if it did.
    const config = Bun.JSONC.parse(readFileSync(path.join(REPOSITORY_ROOT, ".oxlintrc.type-aware.json"), "utf8")) as {
      overrides: { files: string[] }[];
    };
    const patterns = config.overrides.flatMap((override) => override.files);

    expect(patterns).toEqual(TYPE_AWARE_DIRECTORIES.map((directory) => `${directory}/**/*.ts`));
    for (const directory of TYPE_AWARE_DIRECTORIES) {
      expect({ directory, tracked: trackedFiles(directory).length > 0 }).toEqual({ directory, tracked: true });
    }
  });

  test("package.json lints with Bun's built-in linter and depends on no oxlint package", () => {
    const manifest: { scripts: Record<string, string>; dependencies: object; devDependencies: object } = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"),
    );

    // On a Bun before 1.5 `bun lint --no-script` runs this script again, without end, so the version check comes first
    // and stops the chain with a sentence (tests/unit/scripts/check-bun-version.test.ts).
    expect(manifest.scripts.lint.split(" && ")[0]).toBe("bun scripts/check-bun-version.ts");
    expect(manifest.scripts.lint).toBe(
      "bun scripts/check-bun-version.ts && bun lint --no-script && bun lint --no-script -c .oxlintrc.type-aware.json && node scripts/only-check.mjs",
    );
    const packages = [...Object.keys(manifest.dependencies), ...Object.keys(manifest.devDependencies)];
    expect(packages.filter((name) => name === "oxlint" || name === "oxlint-tsgolint")).toEqual([]);
  });
});

describe("the planted-package helper", () => {
  test("a tool run that outlives its timeout fails naming the tool", () => {
    // The planted tool idles 3 s and then exits 0 on its own, so without a bound the run
    // returns after 3 s instead of hanging, and with one it ends at the limit.
    const made = root({
      copy: [],
      files: { "node_modules/planted-idle.js": "setTimeout(() => process.exit(0), 3000);\n" },
      linkNodeModules: false,
    });

    let thrown: unknown;
    try {
      runTool(made, "planted-idle.js", [], { timeoutMs: 500 });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("planted-idle.js did not finish within 500 ms");
    expect(((thrown as Error).cause as NodeJS.ErrnoException).code).toBe("ETIMEDOUT");
  }, 10_000);
});

/**
 * The scope of `bun run format`: the JavaScript and TypeScript files under the first-party roots, and no other file.
 *
 * bun fmt formats every language it knows and has no per-language switch, so the `[fmt]` section of bunfig.toml
 * holds the scope as an allowlist of ignore lines: ignore everything, then un-ignore one root and one extension per
 * line. These cases hold that list to the table below, so a root or an extension added to one and not the other
 * fails here by name, and they show that a CSS, JSON, Markdown or YAML file never fails the check.
 * They also hold `embeddedLanguageFormatting = "off"`, which keeps a template of an embedded language as written, and
 * the built-in rule that skips a minified JavaScript file, and they show that the scripts' `--no-config` keeps a
 * Prettier configuration in the tree or above it from deciding the verdict, and that no other caller
 * the finder in tests/helpers/bun-fmt-callers.ts reads lacks it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fmtCallersWithoutNoConfig } from "../helpers/bun-fmt-callers";
import {
  plantedGitEnvironment,
  plantedRoot,
  REPOSITORY_ROOT,
  removePlantedRoot,
  trackPlantedFiles,
} from "../helpers/planted-package";

/** The directories whose JavaScript and TypeScript files are formatted, at any depth. */
const ROOTS = ["src", "tests", "e2e", "scripts", "bin", "vscode-extension"];

/** The extensions formatted under ROOTS. */
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** The extensions formatted at the repository root itself: the configuration files written in TypeScript or ESM. */
const ROOT_EXTENSIONS = [".ts", ".mts", ".mjs"];

/** In-scope files the formatter leaves alone: the YAML parser entry, a third-party bundle a generator writes. */
const EXCLUDED = ["src/lib/yaml/yaml-entry.generated.mjs"];

/**
 * The endings bun fmt skips by a built-in rule, whatever ignorePatterns says, so a file with one of them under a root
 * is not listed and is left out of the table's scope too. `.min.ts`, `.min.mts` and `.min.jsx` are still formatted.
 */
const MINIFIED_ENDINGS = [".min.js", ".min.mjs", ".min.cjs"];

/** The languages the formatter must never touch. */
const UNFORMATTED_EXTENSIONS = [".css", ".json", ".md", ".yaml", ".yml"];

const RUN_TIMEOUT_MS = 30_000;

interface FormatRun {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly output: string;
}

/** Runs `bun fmt` with exactly `args` in `cwd`, bounded so a hung run fails instead of hanging. */
function runFmt(cwd: string, args: readonly string[]): FormatRun {
  const result = spawnSync(process.execPath, ["fmt", ...args], {
    cwd,
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { exitCode: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
}

/**
 * Runs `bun fmt --no-script --no-config` with the given flags, as the format scripts do, so a Prettier configuration
 * above a planted root in the system's temporary directory cannot change a case's result.
 */
function bunFmt(cwd: string, args: readonly string[]): FormatRun {
  return runFmt(cwd, ["--no-script", "--no-config", ...args]);
}

/** The non-empty lines of a `bun fmt` or `git` listing, with `/` as the separator on every platform. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.replaceAll("\\", "/"));
}

function inScope(file: string): boolean {
  if (EXCLUDED.includes(file)) return false;
  if (MINIFIED_ENDINGS.some((ending) => file.endsWith(ending))) return false;
  const extension = path.posix.extname(file);
  if (!file.includes("/")) return ROOT_EXTENSIONS.includes(extension);
  return ROOTS.includes(file.split("/")[0]) && EXTENSIONS.includes(extension);
}

describe("the formatter's scope in this repository", () => {
  test("bunfig.toml's [fmt] options are the print width and embedded languages off, beside the ignore lines", () => {
    const { fmt } = Bun.TOML.parse(readFileSync(path.join(REPOSITORY_ROOT, "bunfig.toml"), "utf8")) as {
      fmt: Record<string, unknown>;
    };

    // The contents of a template of an embedded language (CSS, GraphQL, HTML or Markdown) are a runtime value, so bun
    // fmt must not rewrite them as that language.
    expect(fmt).toEqual({ printWidth: 120, embeddedLanguageFormatting: "off", ignorePatterns: expect.any(Array) });
  });

  test("bunfig.toml's ignorePatterns are the lines the table generates, in order", () => {
    const { fmt } = Bun.TOML.parse(readFileSync(path.join(REPOSITORY_ROOT, "bunfig.toml"), "utf8")) as {
      fmt: { ignorePatterns: string[] };
    };

    expect(fmt.ignorePatterns).toEqual([
      "*",
      "!*/",
      ...ROOTS.flatMap((root) => EXTENSIONS.map((extension) => `!/${root}/**/*${extension}`)),
      ...ROOT_EXTENSIONS.map((extension) => `!/*${extension}`),
      ...EXCLUDED.map((file) => `/${file}`),
    ]);
  });

  test("bun fmt lists exactly the JavaScript and TypeScript files under the first-party roots", () => {
    const run = bunFmt(REPOSITORY_ROOT, ["--list-files"]);
    expect(run.exitCode).toBe(0);

    // Tracked files and untracked files no ignore file names: the ones a contributor's next commit can add. The user's
    // global ignore file is left out, since bun fmt does not read it.
    const candidates = lines(
      execFileSync("git", ["-c", "core.excludesFile=", "ls-files", "--cached", "--others", "--exclude-standard"], {
        cwd: REPOSITORY_ROOT,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
    const expected = [...new Set(candidates.filter(inScope))].sort();

    expect(lines(run.stdout).sort()).toEqual(expected);
  }, 60_000);

  test("no listed file is CSS, JSON, Markdown or YAML", () => {
    const run = bunFmt(REPOSITORY_ROOT, ["--list-files"]);
    expect(run.exitCode).toBe(0);

    expect(lines(run.stdout).filter((file) => UNFORMATTED_EXTENSIONS.includes(path.posix.extname(file)))).toEqual([]);
  }, 60_000);
});

describe("the formatter's scope over planted files", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const made of roots.splice(0)) removePlantedRoot(made);
  });

  /** Badly formatted files, one per language; the check names each of them when no scope is configured. */
  const UNFORMATTED = {
    "src/a.ts": "const a = {b:1}\n",
    "src/a.css": "a{color:red}\n",
    "a.json": '{"a":1}\n',
    "README.md": "#  Title\n",
    "a.yaml": "a:   1\n",
    "a.yml": "a:   1\n",
  };

  /**
   * A root holding `files`, with the repository's bunfig.toml when `withScope` and otherwise a bunfig.toml holding only
   * an empty `[fmt]` table, which `--no-config` does not skip: it stops the lookup that would read a `[fmt]` table in a
   * bunfig.toml above the system's temporary directory.
   */
  function planted(files: Readonly<Record<string, string>>, withScope: boolean): string {
    const made = withScope
      ? plantedRoot({ copy: ["bunfig.toml"], files, linkNodeModules: false })
      : plantedRoot({ copy: [], files: { ...files, "bunfig.toml": "[fmt]\n" }, linkNodeModules: false });
    roots.push(made);
    return made;
  }

  test("the planted files all need formatting when no scope is configured", () => {
    const run = bunFmt(planted(UNFORMATTED, false), ["--check"]);

    expect(run.exitCode).toBe(1);
    expect(lines(run.stdout).sort()).toEqual(Object.keys(UNFORMATTED).sort());
  }, 60_000);

  test("a badly formatted TypeScript file fails the check, named", () => {
    const run = bunFmt(planted(UNFORMATTED, true), ["--check"]);

    expect(run.exitCode).toBe(1);
    expect(lines(run.stdout)).toEqual(["src/a.ts"]);
  }, 60_000);

  /**
   * One badly spaced template of each of ten kinds bun fmt formats as an embedded language by default, one file each, whose
   * JavaScript is otherwise formatted, so a file fails the check only if its template's contents would be rewritten.
   */
  const EMBEDDED = {
    "src/gql.ts": "const a = gql`query   {  a  {b}  }`;\n",
    "src/graphql-tag.ts": "const a = graphql`query   {  a  {b}  }`;\n",
    "src/graphql-call.ts": "const a = graphql(`query   {  a  {b}  }`);\n",
    "src/graphql-comment.ts": "const a = /* GraphQL */ `query   {  a  {b}  }`;\n",
    "src/css.ts": "const a = css`a{color:red}`;\n",
    "src/styled.ts": "const a = styled.div`color:red;`;\n",
    "src/html.ts": "const a = html`<div><p>x</p>   </div>`;\n",
    "src/html-comment.ts": "const a = /* HTML */ `<div><p>x</p>   </div>`;\n",
    "src/markdown.ts": "const a = markdown`#   Title`;\n",
    "src/md.ts": "const a = md`#   Title`;\n",
  };

  test("a template literal of an embedded language keeps its contents as written", () => {
    const run = bunFmt(planted(EMBEDDED, true), ["--check"]);

    expect(run.output).toBe(`All ${Object.keys(EMBEDDED).length} files are formatted.\n`);
    expect(run.exitCode).toBe(0);
  }, 60_000);

  test("each of those files fails the check once the embedded-language option is removed", () => {
    const made = planted(EMBEDDED, true);
    const bunfig = path.join(made, "bunfig.toml");
    const written = readFileSync(bunfig, "utf8").split("\n");
    const kept = written.filter((line) => !/^embeddedLanguageFormatting\s*=/.test(line));
    expect(written.length - kept.length).toBe(1);
    writeFileSync(bunfig, kept.join("\n"));

    const run = bunFmt(made, ["--check"]);

    expect(run.exitCode).toBe(1);
    expect(lines(run.stdout).sort()).toEqual(Object.keys(EMBEDDED).sort());
  }, 60_000);

  test("a minified JavaScript file under a root is not listed", () => {
    const files = Object.fromEntries(
      [...MINIFIED_ENDINGS, ".min.ts"].map((ending) => [`src/x${ending}`, "const a = {b:1}\n"]),
    );
    const run = bunFmt(planted(files, true), ["--list-files"]);

    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual(["src/x.min.ts"]);
  }, 60_000);

  test("badly formatted CSS, JSON, Markdown and YAML files leave the check green", () => {
    const others = Object.fromEntries(Object.entries(UNFORMATTED).filter(([file]) => file !== "src/a.ts"));
    expect(Object.keys(others).map((file) => path.posix.extname(file))).toEqual(UNFORMATTED_EXTENSIONS);
    const run = bunFmt(planted(others, true), ["--check"]);

    expect(run.output).toBe("");
    expect(run.exitCode).toBe(0);
  }, 60_000);
});

describe("the format scripts", () => {
  test("format checks and format:fix writes, each after the Bun version check", () => {
    const manifest: { scripts: Record<string, string> } = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"),
    );

    // A Bun before 1.5 has a `bun fmt` of its own, which must not decide the verdict, so the version check comes first
    // (tests/unit/scripts/check-bun-version.test.ts); `--check` keeps the CI step from rewriting the tree.
    // `--no-config` keeps a Prettier configuration in the tree or above it out, so `[fmt]` is the whole configuration.
    expect(manifest.scripts.format).toBe("bun scripts/check-bun-version.ts && bun fmt --no-script --no-config --check");
    expect(manifest.scripts["format:fix"]).toBe("bun scripts/check-bun-version.ts && bun fmt --no-script --no-config");
  });
});

describe("the callers of bun fmt", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const made of roots.splice(0)) removePlantedRoot(made);
  });

  /** `runFmt` above, which runs bun fmt without the flag on purpose to show the difference. */
  const EXCEPT = { file: "tests/unit/format-scope.test.ts", name: "runFmt" };

  /** The callers without the flag in a repository that tracks `files`. */
  function callersIn(files: Readonly<Record<string, string>>): Promise<string[]> {
    const made = plantedRoot({ copy: [], files, linkNodeModules: false });
    roots.push(made);
    trackPlantedFiles(made);
    return fmtCallersWithoutNoConfig(made, { except: EXCEPT, env: plantedGitEnvironment(made) });
  }

  test("every one in this repository passes --no-config", async () => {
    expect(await fmtCallersWithoutNoConfig(REPOSITORY_ROOT, { except: EXCEPT })).toEqual([]);
  }, 60_000);

  /** One caller of each kind and the line it is reported at, each of which passes no flag but --no-script. */
  const CALLERS = [
    {
      file: "vscode-extension/package.json",
      line: 3,
      text: '{\n  "scripts": {\n    "fix": "tsc && bun fmt --no-script"\n  }\n}\n',
    },
    {
      file: ".github/workflows/ci.yml",
      line: 6,
      text: "jobs:\n  lint:\n    steps:\n      - run: |\n          bun install\n          bun fmt --no-script --check\n",
    },
    {
      file: ".github/workflows/one-line.yml",
      line: 4,
      text: "jobs:\n  lint:\n    steps:\n      - run: bun fmt --no-script --check\n",
    },
    { file: ".github/actions/format/action.yml", line: 3, text: "runs:\n  steps:\n    - run: bun fmt --no-script\n" },
    { file: "scripts/format.sh", line: 2, text: "#!/usr/bin/env bash\necho 'step # 1'; bun fmt --no-script\n" },
    { file: "scripts/spawn.mjs", line: 1, text: 'spawnSync("bun", ["fmt", "--no-script"]);\n' },
    {
      file: "tests/unit/planted.test.ts",
      line: 2,
      text: 'const run = () =>\n  spawnSync(process.execPath, ["fmt", "--no-script", "--list-files"]);\n',
    },
    {
      file: "tests/unit/whole.test.ts",
      line: 1,
      text: 'Bun.spawn({ cmd: [process.execPath, "fmt", "--no-script"] });\n',
    },
    { file: "tests/unit/text.test.ts", line: 1, text: 'execSync("bun fmt --no-script");\n' },
    { file: "scripts/flag.sh", line: 1, text: "echo a#b; bun --silent fmt --no-script\n" },
    { file: "scripts/quoted.sh", line: 1, text: 'bash -c "bun fmt --no-script"\n' },
    { file: "scripts/whole.mjs", line: 1, text: 'run(["bun", "fmt", "--no-script"]);\n' },
    { file: "scripts/variable.sh", line: 1, text: "${BUN} fmt --no-script\n" },
    { file: "scripts/format.py", line: 2, text: '"""bun fmt"""\nos.system("bun fmt --no-script")\n' },
    { file: "scripts/list.py", line: 2, text: 'subprocess.run(\n  ["bun", "fmt",\n   "--no-script"])\n' },
    { file: "scripts/joined.cjs", line: 1, text: 'run("sh", ["-c", "cd x && " + ("bun fmt --no-script")]);\n' },
    { file: "scripts/held.js", line: 1, text: 'const command = "bun fmt --no-script";\n' },
    { file: "scripts/returned.mts", line: 1, text: 'const command = () => "bun fmt --no-script";\n' },
    { file: "scripts/path.mjs", line: 1, text: "execSync(`${process.execPath} fmt --no-script`);\n" },
    { file: "scripts/choice.mjs", line: 1, text: 'execSync(fix ? "bun fmt --no-script" : "ls");\n' },
    { file: "scripts/property.mjs", line: 1, text: 'run({ cmd: ["sh", "-c", "bun fmt --no-script"] });\n' },
    { file: "tests/unit/named.test.tsx", line: 1, text: 'Bun.spawnSync([BUN, "fmt", "--no-script"]);\n' },
    { file: "tests/unit/bun-flag.test.ts", line: 1, text: 'run([process.execPath, "--bun", "fmt", "--no-script"]);\n' },
    {
      file: "tests/unit/loop.test.ts",
      line: 1,
      text: 'for (const args of [["fmt", "--no-script"], ["lint"]]) run(args);\n',
    },
    { file: "tests/unit/table.test.ts", line: 1, text: 'test.each([["fmt", "--no-script"], ["lint"]])("%s", run);\n' },
    { file: "tests/unit/texts.test.ts", line: 1, text: 'test.each(["bun fmt --no-script", "ls"])("%s", run);\n' },
    { file: "tests/unit/tag.test.ts", line: 1, text: "await Bun.$`bun fmt ${flags}`;\n" },
    {
      file: "tests/unit/runner.test.ts",
      line: 2,
      text: 'function runFmt() {\n  return spawnSync("bun", ["fmt", "--no-script"]);\n}\n',
    },
  ];

  test("one of each kind without --no-config is reported by file and line", async () => {
    const found = await callersIn(Object.fromEntries(CALLERS.map(({ file, text }) => [file, text])));

    expect(found.toSorted()).toEqual(CALLERS.map(({ file, line }) => `${file}:${line}`).toSorted());
  }, 60_000);

  test("the same callers with --no-config are not reported", async () => {
    const flagged = Object.fromEntries(
      CALLERS.map(({ file, text }) => [
        file,
        text
          .replace('"--no-script"', '"--no-script", "--no-config"')
          .replace(/fmt (--no-script|\$\{flags\})/, "fmt $1 --no-config"),
      ]),
    );

    expect(await callersIn(flagged)).toEqual([]);
  }, 60_000);

  test("a comment, prose, a Map's row, another command and the excepted helper are not callers", async () => {
    const files = {
      ".github/workflows/ci.yml":
        "# bun fmt --check\njobs:\n  lint:\n    steps:\n      - run: |\n          # bun fmt\n          ls\n",
      "scripts/format.sh": "# bun fmt --check\nls # bun fmt\n",
      "scripts/format.mjs": '// spawnSync("bun", ["fmt"]);\n/* bun fmt */\nthrow new Error("bun fmt failed");\n',
      "tests/unit/a.test.ts": 'test("bun fmt lists a file", () => {\n  new Map([["fmt", fmt]]);\n});\n',
      "tests/unit/b.test.ts": 'test.skip("bun fmt lists a file", run);\ndescribe.each(rows)("bun fmt on %s", run);\n',
      "tests/unit/c.test.ts": 'expect(code, "bun fmt failed").toBe(0);\nexpect(text).toContain("bun fmt failed");\n',
      "tests/unit/d.test.ts": 'expect(lines).toEqual(["bun fmt failed"]);\n',
      "scripts/message.mjs": 'console.error(quiet ? "" : ("bun fmt failed"));\nthrow new Error("bun fmt: " + text);\n',
      "scripts/docstring.py": '"""Reads what\nbun fmt lists."""\nls()  # bun fmt\n',
      "scripts/other.sh": "bun fmt-check\n",
      [EXCEPT.file]: 'function runFmt(args) {\n  return spawnSync(process.execPath, ["fmt", ...args]);\n}\n',
    };

    expect(await callersIn(files)).toEqual([]);
  }, 60_000);

  test("a flag in a comment or in the next command does not count", async () => {
    expect(
      await callersIn({
        "scripts/a.sh": "bun fmt --check # --no-config\n",
        "scripts/b.sh": "bun fmt --check && other --no-config\n",
        "scripts/c.sh": "bun fmt --check --no-config-lookup\n",
        "scripts/continued.sh": "bun fmt --check \\\n  --no-config\n",
      }),
    ).toEqual(["scripts/a.sh:1", "scripts/b.sh:1", "scripts/c.sh:1"]);
  }, 60_000);

  test("a listing without the root package.json fails the scan instead of passing it", async () => {
    // Under GIT_LITERAL_PATHSPECS git reads each `:(glob)` pathspec as a file name and lists nothing for it.
    const made = plantedRoot({ copy: [], files: {}, linkNodeModules: false });
    roots.push(made);
    trackPlantedFiles(made);
    const env = { ...plantedGitEnvironment(made), GIT_LITERAL_PATHSPECS: "1" };

    await expect(fmtCallersWithoutNoConfig(made, { except: EXCEPT, env })).rejects.toThrow("git lists no package.json");
  }, 60_000);
});

describe("a Prettier configuration under the format scripts", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const made of roots.splice(0)) removePlantedRoot(made);
  });

  /** A formatted file, which a Prettier configuration asking for no semicolons would rewrite. */
  const FORMATTED = "const a = { b: 1 };\n";

  /** A root holding the repository's bunfig.toml, a formatted file and a `.prettierrc` that turns semicolons off. */
  function plantedWithPrettierConfiguration(): string {
    const made = plantedRoot({
      copy: ["bunfig.toml"],
      files: { "src/a.ts": FORMATTED, ".prettierrc": '{ "semi": false }\n' },
      linkNodeModules: false,
    });
    roots.push(made);
    return made;
  }

  /** The `bun fmt` arguments of a package.json script, which must end in a `bun fmt` command. */
  function scriptFmtArguments(name: "format" | "format:fix"): string[] {
    const manifest: { scripts: Record<string, string> } = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"),
    );
    const command = /(?:^|&& )bun fmt ([^&]*)$/.exec(manifest.scripts[name]);
    if (!command) throw new Error(`the ${name} script does not end in a bun fmt command`);
    return command[1].split(" ");
  }

  /** Runs `bun fmt` with exactly the arguments of a package.json script in `cwd`. */
  function runScriptFmt(cwd: string, name: "format" | "format:fix"): FormatRun {
    return runFmt(cwd, scriptFmtArguments(name));
  }

  test("without --no-config, a root .prettierrc turning semicolons off fails a formatted file", () => {
    const run = runFmt(plantedWithPrettierConfiguration(), ["--no-script", "--check"]);

    expect(run.exitCode).toBe(1);
    expect(run.output).toContain("src/a.ts");
  }, 60_000);

  test("the format script passes the formatted file under that .prettierrc", () => {
    const run = runScriptFmt(plantedWithPrettierConfiguration(), "format");

    expect(run.output).toBe("1 file is formatted.\n");
    expect(run.exitCode).toBe(0);
  }, 60_000);

  test("the format:fix script leaves the formatted file as it is under that .prettierrc", () => {
    const made = plantedWithPrettierConfiguration();
    const run = runScriptFmt(made, "format:fix");

    expect(run.exitCode).toBe(0);
    expect(readFileSync(path.join(made, "src/a.ts"), "utf8")).toBe(FORMATTED);
  }, 60_000);

  test("a .prettierrc in a directory above the root fails the formatted file without --no-config, and the format script passes it", () => {
    const made = plantedRoot({
      copy: [],
      files: {
        ".prettierrc": '{ "semi": false }\n',
        "inner/bunfig.toml": readFileSync(path.join(REPOSITORY_ROOT, "bunfig.toml"), "utf8"),
        "inner/src/a.ts": FORMATTED,
      },
      linkNodeModules: false,
    });
    roots.push(made);
    const inner = path.join(made, "inner");

    const run = runScriptFmt(inner, "format");
    expect(run.output).toBe("1 file is formatted.\n");
    expect(run.exitCode).toBe(0);

    const control = runFmt(
      inner,
      scriptFmtArguments("format").filter((argument) => argument !== "--no-config"),
    );
    expect(control.output).toContain("src/a.ts");
    expect(control.exitCode).toBe(1);
  }, 60_000);
});

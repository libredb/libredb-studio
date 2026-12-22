/**
 * The scope of `bun run format`: the JavaScript and TypeScript files under the first-party roots, and no other file.
 *
 * bun fmt formats every language it knows and has no per-language switch, so the `[fmt]` section of bunfig.toml
 * holds the scope as an allowlist of ignore lines: ignore everything, then un-ignore one root and one extension per
 * line. These cases hold that list to the table below, so a root or an extension added to one and not the other
 * fails here by name, and they show that a CSS, JSON, Markdown or YAML file never fails the check.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { plantedRoot, REPOSITORY_ROOT, removePlantedRoot } from "../helpers/planted-package";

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

/** Runs `bun fmt --no-script` with the given flags in `cwd`, bounded so a hung run fails instead of hanging. */
function bunFmt(cwd: string, args: readonly string[]): FormatRun {
  const result = spawnSync(process.execPath, ["fmt", "--no-script", ...args], {
    cwd,
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { exitCode: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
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
    const { ignorePatterns: _ignorePatterns, ...options } = fmt;

    // A tagged template's contents are a runtime value, so bun fmt must not rewrite them as embedded CSS, GraphQL,
    // HTML or Markdown.
    expect(options).toEqual({ printWidth: 120, embeddedLanguageFormatting: "off" });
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

  /** A root holding `files`, with the repository's bunfig.toml when `withScope`. */
  function planted(files: Readonly<Record<string, string>>, withScope: boolean): string {
    const made = plantedRoot({ copy: withScope ? ["bunfig.toml"] : [], files, linkNodeModules: false });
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

  test("a template literal of an embedded language keeps its contents as written", () => {
    // One badly spaced template of each kind bun fmt formats as an embedded language by default, in a file whose
    // JavaScript is otherwise formatted, so the check fails only if a template's contents would be rewritten.
    const embedded = [
      "const a = gql`query   {  a  {b}  }`;",
      "const b = graphql`query   {  a  {b}  }`;",
      "const c = graphql(`query   {  a  {b}  }`);",
      "const d = /* GraphQL */ `query   {  a  {b}  }`;",
      "const e = css`a{color:red}`;",
      "const f = styled.div`color:red;`;",
      "const g = html`<div><p>x</p>   </div>`;",
      "const h = /* HTML */ `<div><p>x</p>   </div>`;",
      "const i = markdown`#   Title`;",
      "const j = md`#   Title`;",
      "",
    ].join("\n");
    const run = bunFmt(planted({ "src/embedded.ts": embedded }, true), ["--check"]);

    expect(run.output).toBe("1 file is formatted.\n");
    expect(run.exitCode).toBe(0);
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
    const { "src/a.ts": _formattedLanguage, ...others } = UNFORMATTED;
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
    expect(manifest.scripts.format).toBe("bun scripts/check-bun-version.ts && bun fmt --no-script --check");
    expect(manifest.scripts["format:fix"]).toBe("bun scripts/check-bun-version.ts && bun fmt --no-script");
  });
});

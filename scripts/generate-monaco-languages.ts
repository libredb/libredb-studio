#!/usr/bin/env bun
/**
 * Writes src/lib/editor/monaco-languages.generated.ts, `MONACO_OWN_LANGUAGES`: the ids of the Monaco languages the
 * installed monaco-editor registers itself when its main entry loads, read from Monaco's documented
 * `monaco.languages.getLanguages()`.
 *
 * Admission reads the list (`HeldNames.editorOwnLanguages`, src/lib/provider-host/held-names.ts): a package engine's
 * console or tokenizer stated as data may not take one of these ids, since the browser registers a language stated as
 * data only where its id is free, and Monaco's own language would draw the tabs instead, silently. The list is the
 * editor package's vocabulary, not engine data; an id spelled like an engine id names Monaco's own language.
 * tests/unit/editor/monaco-languages.test.ts runs `--check`, and tests/isolated/monaco-language-ids.test.ts holds the
 * list equal to the ids the served `min/vs` bundle registers, so a monaco-editor bump fails both until this runs.
 *
 * Monaco is browser code: it reads `window`, `document` and `customElements` when it loads. The script therefore runs
 * it over a happy-dom `GlobalWindow`, copying each own member of the window that `globalThis` lacks onto `globalThis`,
 * the way happy-dom documents running browser code in a script. Loaded Monaco keeps timers of its own alive, so the
 * process would never end on its own (measured on monaco-editor 0.57.0 with happy-dom 21: a script that returns runs
 * into any timeout, closing the window included); the script ends with an explicit `process.exit` carrying its own
 * exit code.
 *
 * Run: bun scripts/generate-monaco-languages.ts --write | --check [--out <file>]
 * --write writes the module, --check exits 1 when the file differs from what the installed Monaco renders (an absent
 * file included), and --out names another file, resolved against the working directory. Any other command line is
 * refused with the usage line, exit 2.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** The generated module's path in the repository. */
const MONACO_LANGUAGES_FILE = "src/lib/editor/monaco-languages.generated.ts";

const WRITE_COMMAND = "bun run editor:languages";
const USAGE = "Usage: bun scripts/generate-monaco-languages.ts --write | --check [--out <file>]";
const REPO_ROOT = path.resolve(import.meta.dir, "..");

/** The module's text for `ids`, sorted by code unit, read from monaco-editor `version`. */
function renderMonacoLanguages(ids: readonly string[], version: string): string {
  const sorted = [...new Set(ids)].sort();
  return [
    `// GENERATED FILE - do not edit. Run: ${WRITE_COMMAND}`,
    `// Written by scripts/generate-monaco-languages.ts from monaco-editor ${version}.`,
    "",
    "/**",
    " * The ids of the Monaco languages the installed editor registers itself, sorted by code unit: a console or tokenizer",
    " * a package engine states as data may not take one (`HeldNames.editorOwnLanguages`).",
    " */",
    "export const MONACO_OWN_LANGUAGES: readonly string[] = Object.freeze([",
    ...sorted.map((id) => `  ${JSON.stringify(id)},`),
    "]);",
    "",
  ].join("\n");
}

/** The installed monaco-editor's version, from its package.json. */
function installedVersion(): string {
  const manifest = createRequire(import.meta.url).resolve("monaco-editor/package.json");
  const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
  return version;
}

/** The ids `getLanguages()` answers once the installed Monaco's main entry has loaded over a happy-dom window. */
async function installedLanguageIds(): Promise<readonly string[]> {
  const { GlobalWindow } = await import("happy-dom");
  const window = new GlobalWindow({ url: "http://localhost/" });
  const target = globalThis as Record<string, unknown>;
  const source = window as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(window)) {
    if (!(key in globalThis)) target[key] = source[key];
  }
  target.window = window;
  const monaco = await import("monaco-editor");
  return monaco.languages.getLanguages().map((language) => language.id);
}

/** The file contents, or null when there is no file: absent and stale have the same fix. */
function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The command line, exactly `--write` or `--check`, optionally followed by `--out <file>`; null for anything else,
 * which the command refuses with its usage line, so a mistyped flag never rewrites the committed module.
 */
function parseArguments(argv: readonly string[]): { mode: "--write" | "--check"; out: string | undefined } | null {
  const [mode, ...rest] = argv;
  if (mode !== "--write" && mode !== "--check") return null;
  if (rest.length === 0) return { mode, out: undefined };
  const [flag, file] = rest;
  if (rest.length !== 2 || flag !== "--out" || file === undefined || file.startsWith("--")) return null;
  return { mode, out: file };
}

async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseArguments(argv);
  if (parsed === null) {
    console.error(USAGE);
    return 2;
  }
  const target = parsed.out === undefined ? path.join(REPO_ROOT, MONACO_LANGUAGES_FILE) : path.resolve(parsed.out);
  const next = renderMonacoLanguages(await installedLanguageIds(), installedVersion());
  if (parsed.mode === "--check") {
    if (readOrNull(target) !== next) {
      console.error(`${target} is not what the installed monaco-editor registers; run: ${WRITE_COMMAND}`);
      return 1;
    }
    console.log(`${target} is up to date`);
    return 0;
  }
  writeFileSync(target, next);
  console.log(`Wrote ${target}`);
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}

/**
 * The source plane's rule, as a function over a root so tests/unit/source-plane.test.ts can hold the repository to it
 * and prove it on a planted root.
 *
 * Specifiers are read with the same syntax-tree walk as the packed library check
 * (`moduleSpecifiers` in scripts/check-lib-load.mjs), so text inside a string or a template literal is never taken
 * for an import. Paths are compared by `path.relative` segments, never by a string holding a separator.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { moduleSpecifiersIn, packageNameOf } from "../../scripts/check-lib-load.mjs";

/** A file whose module specifiers the parser reads. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
/** `dist` as a word of its own: a path segment named `dist` is bounded by a separator or a quote. */
const BUILT_SEGMENT = /\bdist\b/;

/** Every code file under `directory`, as absolute paths, sorted; an absent directory has none. */
function codeFilesUnder(directory: string): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && CODE_FILE.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

/** Whether a repository-relative path is under the root's `dist/`. */
function isBuiltPath(relative: string): boolean {
  return relative.split(path.sep)[0] === "dist";
}

/**
 * One sentence per literal specifier, in a code file under `tests/`, that resolves into a built artifact: the root's
 * `dist/` or the root package by name.
 */
export async function builtArtifactImports(root: string): Promise<string[]> {
  const rootName = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).name as string;
  // A specifier that resolves into a built artifact has `dist` as a whole path segment or names the root package, so
  // a file whose text holds neither holds none, and only the files that could are parsed.
  const files = codeFilesUnder(path.join(root, "tests"))
    .map((file) => ({ fileName: file, text: readFileSync(file, "utf8") }))
    .filter(({ text }) => BUILT_SEGMENT.test(text) || text.includes(rootName));
  const read = await moduleSpecifiersIn(files);
  const failures: string[] = [];
  for (const [index, { fileName: file }] of files.entries()) {
    const relativeFile = path.relative(root, file).split(path.sep).join("/");
    for (const specifier of read[index].specifiers) {
      const built = specifier.startsWith(".")
        ? isBuiltPath(path.relative(root, path.resolve(path.dirname(file), specifier)))
        : packageNameOf(specifier) === rootName;
      if (!built) continue;
      failures.push(
        `${relativeFile} imports "${specifier}", a built artifact: a test resolves source, and the only checks of a build are bun run lib:load and the SDK's pack test, which builds what it reads.`,
      );
    }
  }
  return failures;
}

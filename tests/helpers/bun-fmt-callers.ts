/**
 * Finds the callers of `bun fmt` that do not pass `--no-config`, for tests/unit/format-scope.test.ts. Without the flag
 * a Prettier or oxfmt configuration in the tree or in a directory above it decides what the run reports.
 *
 * It reads the tracked files that can run a command: the scripts of every package.json, the `run` steps of the
 * workflows and of the composite actions they use, and the shell, Python, JavaScript and TypeScript files under
 * scripts/ and tests/. A comment is not a caller.
 *
 * In shell and Python text a caller is `bun fmt`, with any flags of Bun's own between the two and with a variable in
 * the place of `bun` too. A Python argument list is read as the command line it makes, and a triple-quoted Python
 * string as prose.
 *
 * In a JavaScript or TypeScript file a caller is one of two things. The first is an array literal whose first entry is
 * `"fmt"`, after Bun and its flags if they are there; any entry that is not a string stands for Bun, and only a row of
 * a `new Map([...])` is data. The second is a string that holds such a command line, wherever it stands except in
 * prose: a test's title, an argument of `console` or `expect`, and an argument of a `new`.
 *
 * What it does not read: a string that is the value of a property and not in an array, such as
 * `{ command: "bun fmt" }`, and a command put together from pieces that do not hold Bun and `fmt` side by side.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { isMap, isScalar, LineCounter, parseDocument, visit } from "yaml";
import { withSyntaxParser } from "../../scripts/typescript-syntax.mjs";

/** The tracked paths that can run a command. */
const PATHSPECS = [
  ":(glob)**/package.json",
  ":(glob).github/workflows/*.yml",
  ":(glob).github/actions/**/*.yml",
  "scripts/",
  "tests/",
];

const CODE = /\.[cm]?[jt]sx?$/;

/** Bun or a variable, any flags of its own, `fmt`, and the rest of that command up to a separator. */
const COMMAND = /(?:\bbun|\$\{[^}]*\}|\$\w+)["']?(?:\s+-\S+)*\s+fmt(?![\w-])[^\n;&|)]*/g;

/** The functions a test file calls with a title first. */
const TITLED = ["test", "it", "describe"];

/** The functions that take a message or a text to compare, and no command. */
const PROSE = ["console", "expect"];

export interface FmtCallerScan {
  /** The function that runs `bun fmt` without the flag on purpose, by its file and name. */
  readonly except: { readonly file: string; readonly name: string };
  /** The environment git runs in: the process's own when absent. */
  readonly env?: NodeJS.ProcessEnv;
}

/** Every caller in the repository at `root` that lacks the flag, as `file:line`, sorted by file. */
export async function fmtCallersWithoutNoConfig(root: string, scan: FmtCallerScan): Promise<string[]> {
  const files = execFileSync("git", ["ls-files", "-z", "--", ...PATHSPECS], {
    cwd: root,
    env: scan.env ?? process.env,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  if (!files.includes("package.json")) throw new Error(`git lists no package.json in ${root}`);

  const found: string[] = [];
  const code: { file: string; text: string }[] = [];
  for (const file of files) {
    const text = readFileSync(path.join(root, file), "utf8");
    // Every caller spells the word, so a file without it needs no parse.
    if (!text.includes("fmt")) continue;
    if (path.posix.basename(file) === "package.json" || file.startsWith(".github/")) {
      found.push(...yamlCallers(file, text).map((line) => `${file}:${line}`));
    } else if (file.endsWith(".sh")) {
      found.push(...commandLines(text).map((line) => `${file}:${line}`));
    } else if (file.endsWith(".py")) {
      found.push(...commandLines(text, pythonCommands(text)).map((line) => `${file}:${line}`));
    } else if (CODE.test(file)) {
      code.push({ file, text });
    }
  }
  await withSyntaxParser(async (parser) => {
    const trees = await Promise.all(code.map(({ file, text }) => parser.parse(file, text)));
    trees.forEach((tree, index) => {
      const { file } = code[index];
      const except = file === scan.except.file ? scan.except.name : undefined;
      found.push(...codeCallers(tree, except).map((line) => `${file}:${line}`));
    });
  });
  return found.toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

/** `text` with each `#` comment outside quotes blanked and each continued line joined, every offset unchanged. */
function withoutHashComments(text: string): string {
  return text
    .replace(/("(?:\\.|[^"\\])*"|'[^'\n]*')|(?<![^\s;])#.*/g, (match, quoted) => quoted ?? " ".repeat(match.length))
    .replace(/\\\n/g, "  ");
}

/** Python text with comments and triple-quoted strings blanked and `"a", "b"` read as `"a b"`, every offset unchanged. */
function pythonCommands(text: string): string {
  const blank = (match: string): string => " ".repeat(match.length);
  return text
    .replace(
      /("""|''')[\s\S]*?\1|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|#.*/g,
      (match, _, quoted) => quoted ?? blank(match),
    )
    .replace(/["']\s*,\s*["']/g, blank);
}

/** The one-based line in `text` of each `bun fmt` command that lacks the flag, found in `shell`, its shell reading. */
function commandLines(text: string, shell = withoutHashComments(text)): number[] {
  return [...shell.matchAll(COMMAND)]
    .filter(([command]) => !/\s--no-config(?![\w-])/.test(command))
    .map(({ index }) => text.slice(0, index).split("\n").length);
}

/** The line of each caller in a package.json's scripts or a workflow's `run` steps; JSON is read as the YAML it is. */
function yamlCallers(file: string, text: string): number[] {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter });
  if (document.errors.length > 0) throw new Error(`${file} does not parse: ${document.errors[0].message}`);

  const found: number[] = [];
  const read = (value: unknown): void => {
    if (!isScalar(value) || typeof value.value !== "string" || !value.range) return;
    const first = lineCounter.linePos(value.range[0]).line;
    // A literal block keeps its lines and starts below its `|`; any other scalar is reported by its first line.
    const literal = value.type === "BLOCK_LITERAL";
    found.push(...commandLines(value.value).map((line) => (literal ? first + line : first)));
  };
  if (path.posix.basename(file) === "package.json") {
    const scripts = document.get("scripts");
    if (isMap(scripts)) for (const { value } of scripts.items) read(value);
  } else {
    visit(document, {
      Pair(_key, { key, value }) {
        if (isScalar(key) && key.value === "run") read(value);
      },
    });
  }
  return found;
}

/** The line of each caller in a JavaScript or TypeScript file, leaving out the body of the function named `except`. */
function codeCallers(tree: ts.SourceFile, except: string | undefined): number[] {
  const found: number[] = [];
  const lineOf = (node: ts.Node): number => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  const enter = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && except !== undefined && node.name?.text === except) return;
    if (ts.isArrayLiteralExpression(node) && isFmtArray(node) && !node.elements.some(isNoConfig)) {
      found.push(lineOf(node));
    }
    const text = stringText(node);
    if (text !== undefined && isCommandPlace(node)) {
      found.push(...commandLines(text).map((line) => lineOf(node) + line - 1));
    }
    node.forEachChild(enter);
  };
  enter(tree);
  return found;
}

/** The text of a string or template, each substitution written as `${}`, or undefined for any other node. */
function stringText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => `\${}${span.literal.text}`).join("");
  }
  return undefined;
}

const isNoConfig = (node: ts.Node): boolean => stringText(node) === "--no-config";

/** Whether an array holds the arguments of a `bun fmt` run, with or without Bun itself in front. */
function isFmtArray(node: ts.ArrayLiteralExpression): boolean {
  if (ts.isArrayLiteralExpression(node.parent) && ts.isNewExpression(node.parent.parent)) return false;
  const texts = node.elements.map(stringText);
  const bunFirst = texts.length > 0 && (texts[0] === undefined || texts[0] === "bun");
  return texts.slice(bunFirst ? 1 : 0).find((text) => !text?.startsWith("-")) === "fmt";
}

/** Whether a string can be a command line: anywhere but in the places the header of this file names. */
function isCommandPlace(node: ts.Node): boolean {
  const { parent } = node;
  if (
    ts.isBinaryExpression(parent) ||
    ts.isParenthesizedExpression(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isConditionalExpression(parent)
  ) {
    return isCommandPlace(parent);
  }
  if (ts.isPropertyAssignment(parent)) return ts.isArrayLiteralExpression(node);
  if (ts.isCallExpression(parent)) {
    const name = calledName(parent);
    // The first argument of `test.each(` is its table; the title comes in the call that follows.
    const table = ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === "each";
    return !PROSE.includes(name) && (table || parent.arguments[0] !== node || !TITLED.includes(name));
  }
  return !ts.isNewExpression(parent);
}

/** The leftmost name of what a call calls: `test` for `test(`, `test.skip(` and `test.each(rows)(`. */
function calledName(call: ts.CallExpression): string {
  let callee: ts.Node = call.expression;
  while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) callee = callee.expression;
  return ts.isIdentifier(callee) ? callee.text : "";
}

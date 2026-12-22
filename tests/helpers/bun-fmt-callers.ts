/**
 * Finds the callers of `bun fmt` that do not pass `--no-config`, for tests/unit/format-scope.test.ts. Without the flag
 * a Prettier or oxfmt configuration in the tree or in a directory above it decides what the run reports.
 *
 * It reads the tracked files that can run a command: the scripts of every package.json, the `run` steps of the
 * workflows and of the composite actions they use, and the shell, Python, JavaScript and TypeScript files under
 * scripts/ and tests/. A comment is not a caller.
 *
 * In a JavaScript or TypeScript file a caller is one of two things. The first is an array literal whose first entry is
 * `"fmt"`, or whose first two are Bun and `"fmt"`; an array that is itself an entry of an array, such as a row of a
 * Map, is data. The second is a string that holds `bun fmt` and is the argument of a call, the template of a tag, the
 * initial value of a variable, or an entry of an array in one of those places. The title of a test is prose, and so is
 * the message of a `new Error`.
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
const SHELL_OR_PYTHON = /\.(sh|py)$/;

/** Bun, any flags of its own, `fmt`, and the rest of that command up to a separator. */
const COMMAND = /\bbun(?:\s+-\S+)*\s+fmt(?![\w-])[^\n;&|)]*/g;

/** The functions a test file calls with a title first. */
const TITLED = ["test", "it", "describe"];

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

  const found: string[] = [];
  const code: { file: string; text: string }[] = [];
  for (const file of files) {
    const text = readFileSync(path.join(root, file), "utf8");
    // Every caller spells the word, so a file without it needs no parse.
    if (!text.includes("fmt")) continue;
    if (path.posix.basename(file) === "package.json" || file.startsWith(".github/")) {
      found.push(...yamlCallers(file, text).map((line) => `${file}:${line}`));
    } else if (SHELL_OR_PYTHON.test(file)) {
      found.push(...commandLines(text).map((line) => `${file}:${line}`));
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

/** The one-based line of each `bun fmt` command in shell text that lacks the flag. */
function commandLines(text: string): number[] {
  return [...withoutHashComments(text).matchAll(COMMAND)]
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
  if (ts.isArrayLiteralExpression(node.parent)) return false;
  const [first, second] = node.elements;
  if (first === undefined) return false;
  if (stringText(first) === "fmt") return true;
  const isBun = stringText(first) === "bun" || (ts.isPropertyAccessExpression(first) && first.name.text === "execPath");
  return isBun && second !== undefined && stringText(second) === "fmt";
}

/** Whether a string stands where a command line does, as the header of this file states. */
function isCommandPlace(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent)) {
    return isCommandPlace(parent);
  }
  if (ts.isCallExpression(parent)) {
    return parent.expression !== node && !(parent.arguments[0] === node && TITLED.includes(calledName(parent)));
  }
  return ts.isTaggedTemplateExpression(parent) || ts.isVariableDeclaration(parent);
}

/** The leftmost name of what a call calls: `test` for `test(`, `test.skip(` and `test.each(rows)(`. */
function calledName(call: ts.CallExpression): string {
  let callee: ts.Node = call.expression;
  while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) callee = callee.expression;
  return ts.isIdentifier(callee) ? callee.text : "";
}

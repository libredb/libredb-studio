/**
 * The matchers of `tests/unit/no-fixed-mcp-tool-count.test.ts`: where a fixed count of MCP tools, a literal list of
 * their names, a comma-joined engine list after "Runs on" or a neighbour-order pin may hide, and how each is read.
 *
 * The rule they hold is that the number and the list of MCP tools live in the registry alone, so a tool that starts
 * serving edits its own facet and its own doc section and nothing shared. Every hit is a line a flip would have to
 * edit by hand.
 *
 * Scope is two tiers. Files MCP owns are read on every line, because their count lines often say nothing else about
 * MCP; every other file is read only on a line that also names MCP, a metadata or statement tool, or the tool list.
 * A source file outside the MCP directory is read in its comments only, and MCP's own source in its comments and
 * strings, since a tool description is text an MCP client reads; tests and end-to-end specs are read whole, so a
 * title, an expected value and a pattern all count. Only
 * English count words are read: a translated README that states a count would pass, and no README states one.
 */
import { type CodeText, codeExtension, codeTexts, type TextLine } from "./comment-text";
import { matchesAny, namedLabels } from "./repo-text-scope";

export interface CountFinding {
  readonly path: string;
  /** One-based line of the file. */
  readonly line: number;
  readonly text: string;
}

/** The files read at all. */
export const inCountScope = (() => {
  const included = matchesAny([
    "**/README*.md",
    "docs/**/*.md",
    "plugins/**/*.md",
    "src/**",
    "tests/**",
    "e2e/**",
    ".env.example",
  ]);
  const excluded = matchesAny(["tests/fixtures/**"]);
  return (path: string): boolean => included(path) && !excluded(path);
})();

/** The files read on every line. */
export const isMcpOwned = matchesAny([
  "docs/MCP.md",
  "plugins/**/*.md",
  "src/lib/mcp/**",
  "tests/**/mcp/**",
  "tests/helpers/mcp-*.ts",
  "tests/helpers/run-read-query.ts",
]);

const isTestFile = matchesAny(["tests/**", "e2e/**"]);
const readsMcpStrings = matchesAny(["src/lib/mcp/**"]);

/**
 * A line every other file is read on: it names MCP, one of its tools, or the tool list. "MCP" is read inside a longer
 * name too (`MCP_CLAIM`, `/\bMCP\b/`), since no English word holds those letters.
 */
export const MCP_LINE_MARKER =
  /mcp|list_connections|inspect_schema|metadata tools|\brun_[a-z]+_(?:read|query|command)\b|registerTool|listTools|tools\/list/i;

/** A count of two or more before "tools", or hyphenated before "tool" ("fifteen-tool"), as a word or a numeral. */
export const TOOL_COUNT =
  /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty[a-z-]*|thirty[a-z-]*|\d{1,3})(?:\s+(?:read-only\s+|MCP\s+|metadata\s+|statement\s+|shared\s+)*tools|-tool(?!-))\b/i;

/**
 * A literal length or call count on the tool list or a list of tool names, in test code; zero is "none", which no
 * flip changes, and a single name is one tool, not the list.
 */
const FIXED_LENGTH = [
  /tools\)?\??\.?\)?\s*\.toHaveLength\(\s*[1-9]/,
  /expect\(\s*[\w.]*(?:names|listed|tools)\)\s*\.toHaveLength\(\s*(?:[2-9]|\d{2,})/i,
  /(?:names|listed|tools)\)?\.length\)\s*\.toBe\(\s*(?:[2-9]|\d{2,})/i,
  /registrations\.calls\)\.toBe\(\s*[1-9]/,
  /registrations\.calls\s*\/\s*[1-9]/,
];

/** A test that pins a tool to its neighbour's position. */
const NEIGHBOUR_ORDER = /indexOf\(\s*"run_[a-z_]+"\s*\)\s*\+\s*1/;

/** A comma-joined engine list after the lead an engine sentence starts with. */
const RUNS_ON_LIST = /\b(?:It runs on|Runs on) [^$;.]*, /;

const TOOL_NAME = /^(?:list_connections|inspect_schema|run_[a-z_]+)$/;

/**
 * An array literal holding this many distinct tool names is a hand-written tool list. The case table of a `.each`
 * call is not: each row is a test of the one tool it names, with that tool's own arguments, so a new tool has no row
 * to join.
 */
const TOOL_LIST_SIZE = 3;

/**
 * The fixed counts and literal lists in one file. `labels` are the engine display labels, which tell a "Runs on"
 * engine list from prose that happens to start the same way.
 */
export function countFindings(path: string, source: string, labels: readonly string[]): Promise<CountFinding[]> {
  return countFindingsIn([{ path, text: source }], labels);
}

/** The fixed counts and literal lists in each of `files`, in their order, the code files parsed through one parser. */
export async function countFindingsIn(
  files: readonly { readonly path: string; readonly text: string }[],
  labels: readonly string[],
): Promise<CountFinding[]> {
  const code = files.filter(({ path }) => codeExtension(path) !== null);
  const texts = await codeTexts(code);
  const textOf = new Map(code.map((file, at) => [file, texts[at] as CodeText]));
  return files.flatMap((file) => findingsIn(file.path, file.text, labels, textOf.get(file) ?? null));
}

/** The fixed counts and literal lists in one file, given its comment and string text when it is a code file. */
function findingsIn(path: string, source: string, labels: readonly string[], code: CodeText | null): CountFinding[] {
  const lines = source.split("\n");
  const everyLine = isMcpOwned(path);
  const onMcpLine = (line: number): boolean => everyLine || MCP_LINE_MARKER.test(lines[line]);
  const found: CountFinding[] = [];
  const add = (line: number, text: string): void => {
    found.push({ path, line: line + 1, text: text.trim() });
  };

  const whole = lines.map((text, line) => ({ line, text }));
  let read: readonly TextLine[] = whole;
  if (code !== null) {
    if (!isTestFile(path)) read = readsMcpStrings(path) ? [...code.comments, ...code.strings] : code.comments;
    else {
      for (const array of code.arrays) {
        if (array.caseTable) continue;
        const names = [...new Set(array.strings.filter((text) => TOOL_NAME.test(text)))];
        if (names.length >= TOOL_LIST_SIZE) add(array.line, `array literal of tool names: ${names.join(", ")}`);
      }
      for (const string of code.strings) {
        if (RUNS_ON_LIST.test(string.text) && namedLabels(string.text, labels).length >= 2)
          add(string.line, string.text);
      }
      lines.forEach((text, line) => {
        if (NEIGHBOUR_ORDER.test(text) || (onMcpLine(line) && FIXED_LENGTH.some((rule) => rule.test(text))))
          add(line, text);
      });
    }
  }
  for (const piece of read) {
    if (TOOL_COUNT.test(piece.text) && onMcpLine(piece.line)) add(piece.line, piece.text);
  }
  return found;
}

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  checkDeclarations,
  checkPosture,
  engineOwner,
  findControlTable,
  formatListing,
  isExecuted,
  readDeclarations,
  readEngineLayout,
  runCheck,
  SDK_EVIDENCE,
  STATUSES,
} from "../../scripts/security-check.mjs";
import { parseTables } from "../../scripts/markdown-tables.mjs";
import { plantedBundledList, plantedInstalledPackage } from "../helpers/planted-bundled-list";
import { shippedEngineIds } from "../helpers/shipped-engines";

const SCRIPT = path.resolve(import.meta.dir, "../../scripts/security-check.mjs");
const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");
const POSTURE = "docs/SECURITY_CONTROLS.md";

/**
 * A test that runs the CLI waits for a node process that parses about 1,160 test files. Four copies of the checker at
 * once on one core (`taskset -c 0`), the way a slow CI runner is reproduced, took 9.4 to 10.6 s each, and up to 17.9 s
 * on a loaded machine, past bun's 5 s default that failed both CLI tests on CI, so these tests state their own bound.
 */
const CLI_TIMEOUT = 30_000;

/**
 * The guard's own guard. Phase 2's digest-pinning check was structurally unable to fail; these
 * cases exist so this one is not. Each violation family gets a case that PRODUCES it.
 */

/** A range of control ids of one group, `group.from` to `group.to`. */
function ids(group: number, from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, index) => `${group}.${from + index}`);
}

/** The retired ids of the fixture page, the ones the real page retires. */
const RETIRED = [...ids(3, 9, 16), ...ids(3, 18, 22), "3.25"];

/** The rows of the fixture page: every id of groups 0 to 3 up to the highest, except the retired ones. */
const CONTROL_IDS = [...ids(0, 1, 11), ...ids(1, 1, 16), ...ids(2, 1, 3), ...ids(3, 1, 50)].filter(
  (id) => !RETIRED.includes(id),
);

/**
 * What `bun tests/run-tests.ts --list` would answer, as the gate asks it for real.
 * One entry per layer the rule covers, including `tests/isolated/`, which used to be
 * counted only because a bash runner happened to name the file.
 */
const DISCOVERED_TESTS = new Set([
  ...CONTROL_IDS.map((id) => `tests/security/c-${id}.test.ts`),
  "tests/security/headers.test.ts",
  "tests/unit/a.test.tsx",
  "tests/isolated/factory-singleton.test.ts",
  "tests/evals/agent-loop.test.ts",
  "tests/unit/db/acme/options.test.ts",
]);
const PLAYWRIGHT_CONFIG = `export default defineConfig({ testDir: "./e2e", projects: [] });`;

/**
 * A planted engine layout, the shape `readEngineLayout` reads from the repository: engine ids (one with a hyphen, as an
 * id may have), and a statement language the grant register grants to one engine alone.
 */
const LAYOUT = {
  engineIds: new Set(["acme", "acme-cloud"]),
  singleEngineLanguages: new Set(["acmeql"]),
};

const HEADER = "| ID | Control | Status |";
const DIVIDER = "|---|---|---|";

/** A page holding `rows` under the control table's header, then its `Retired ids:` line, or none when `retired` is null. */
function page(rows: string[], retired: string[] | null = RETIRED): string {
  return [
    "# Security Controls",
    "",
    "## Controls",
    "",
    HEADER,
    DIVIDER,
    ...rows,
    "",
    ...(retired === null ? [] : [`Retired ids: ${retired.join(", ")}.`, ""]),
  ].join("\n");
}

function row(id: string, status: string, control = "Something"): string {
  return `| ${id} | ${control} | ${status} |`;
}

/** A complete, clean page: one Implemented row per fixture control. */
function cleanRows(): string[] {
  return CONTROL_IDS.map((id) => row(id, "Implemented"));
}

const CLEAN_SECURITY_TESTS = CONTROL_IDS.map((id) => `tests/security/c-${id}.test.ts`);

function run(overrides: Record<string, unknown> = {}) {
  return checkPosture({
    posture: page(cleanRows()),
    engineLayout: LAYOUT,
    ...overrides,
  });
}

describe("parseTables and findControlTable", () => {
  test("finds the control table by its header, not by a heading a translator could change", () => {
    const table = findControlTable(parseTables(page(cleanRows())));

    expect(table?.rows).toHaveLength(CONTROL_IDS.length);
  });

  test("ignores a table that is not the control table", () => {
    const other = ["| A | B |", "|---|---|", "| 1 | 2 |", ""].join("\n");

    expect(findControlTable(parseTables(other))).toBeNull();
  });

  test("reads a backslash before a pipe as a pipe in the cell, removing that backslash, as GitHub does", () => {
    // Measured with `gh api markdown` in modes gfm and markdown: `a \\| b` renders `a | b`, one cell.
    const table = ["| A | B |", "|---|---|", "| a \\| b | `c \\| d` |", "| a \\\\| b | e |", "| x | y \\|", ""].join(
      "\n",
    );

    expect(parseTables(table)).toEqual([
      {
        line: 1,
        header: ["A", "B"],
        rows: [
          ["a | b", "`c | d`"],
          ["a \\| b", "e"],
          ["x", "y |"],
        ],
      },
    ]);
  });

  test("a line starting with a pipe that is not a table is not mistaken for one", () => {
    expect(parseTables("| not a table\nnor this\n")).toEqual([]);
  });

  // Every shape below is held to GitHub's rendering with `gh api markdown -f mode=gfm` on 2026-12-22.
  const HEAD = "| A | B |\n| --- | --- |\n| a | b |\n";
  const AFTER = "\n| c | d |";

  test.each([
    ["with no leading pipe", "c | see www.example.com", ["c", "see www.example.com"]],
    ["with no pipe at all", "plain text", ["plain text"]],
    ["that opens with an inline tag", "<b>c</b> | d", ["<b>c</b>", "d"]],
    ["of a mark with no blank after it", "#c | d", ["#c", "d"]],
    ["of a setext underline", "===", ["==="]],
    ["of seven number signs", "####### c", ["####### c"]],
    ["of a fence whose info string holds a backtick", "``` a`b | c", ["``` a`b", "c"]],
    ["of a list mark followed by a no-break space", "-\u00a0c", ["-\u00a0c"]],
    ["of two pipes", "||", [""]],
    ["of a tag whose name only starts like a block-level one", "<optional> | c", ["<optional>", "c"]],
    // GitHub ends the table here and shows the rows below as text, their links and commands live, so they are read.
    ["of a lone pipe", " | ", [""]],
  ])("reads the line after a table's rows as a row, one %s", (_name, line, row) => {
    expect(parseTables(HEAD + line + AFTER)).toEqual([
      { line: 1, header: ["A", "B"], rows: [["a", "b"], row, ["c", "d"]] },
    ]);
  });

  test.each([
    ["a blank line", " \t"],
    ["a block quote", "> c | d"],
    ["a heading", "# c | d"],
    ["a backtick fence", "```sh"],
    ["a tilde fence", "~~~ a`b"],
    ["a bullet item", "- c | d"],
    ["an empty bullet item", "+"],
    ["an ordered item", "12) c | d"],
    ["a thematic break of hyphens", "---"],
    ["a thematic break of spaced underscores", "_ _ _"],
    ["a thematic break of asterisks", "***"],
    ["a comment", "<!-- c | d -->"],
    ["a block-level tag", "</details>"],
    ["an upper-case block-level tag", "<DIV>"],
    ["a <pre> tag", "<pre>"],
    ["an upper-case <PRE> tag", "<PRE>"],
    ["a declaration", "<!DOC c | d>"],
    ["a processing instruction", "<?c | d ?>"],
    ["a CDATA section", "<![CDATA[ c ]]>"],
    ["a footnote definition", "[^c]: d | e"],
  ])("ends a table at %s", (_name, line) => {
    expect(parseTables(HEAD + line + AFTER)).toEqual([{ line: 1, header: ["A", "B"], rows: [["a", "b"]] }]);
  });

  test("reads a header and a delimiter among a table's rows as rows of it, not as another table", () => {
    expect(parseTables(HEAD + HEAD)).toEqual([
      {
        line: 1,
        header: ["A", "B"],
        rows: [
          ["a", "b"],
          ["A", "B"],
          ["---", "---"],
          ["a", "b"],
        ],
      },
    ]);
  });

  test("reads a table with no outer pipes, and one whose header follows other text", () => {
    const table = { header: ["A", "B"], rows: [["a", "b"]] };
    expect(parseTables("A | B\n--- | ---\na | b")).toEqual([{ line: 1, ...table }]);
    expect(parseTables(`text\n| x |\n${HEAD}`)).toEqual([{ line: 3, ...table }]);
  });

  test.each([
    ["a delimiter row of another number of cells", "| A | B | C |\n| --- | --- |\n| a | b | c |"],
    ["an empty delimiter cell", "| A | B |\n| --- | |\n| a | b |"],
    ["a header in a list item", "- A | B\n--- | ---\na | b"],
    ["a delimiter row that is a list item", "A | B\n- | -\na | b"],
  ])("reads no table from %s", (_name, text) => {
    expect(parseTables(text)).toEqual([]);
  });
});

describe("isExecuted", () => {
  const context = { discoveredTests: DISCOVERED_TESTS, playwrightConfig: PLAYWRIGHT_CONFIG };

  test("a tests/security file the runner collects is run", () => {
    expect(isExecuted("tests/security/headers.test.ts", context).executed).toBe(true);
  });

  test("a tests/unit .test.tsx file is run", () => {
    expect(isExecuted("tests/unit/a.test.tsx", context).executed).toBe(true);
  });

  test("a disabled file is NOT run even though it exists", () => {
    expect(isExecuted("tests/security/headers.test.ts.disabled", context).executed).toBe(false);
  });

  test("a tests/isolated file is run because the runner discovers it, and a file that is not there is not", () => {
    expect(isExecuted("tests/isolated/factory-singleton.test.ts", context).executed).toBe(true);
    // The negative is what the rule is for: a declaring test that no longer exists (renamed,
    // deleted, or never created) verifies no control.
    expect(isExecuted("tests/isolated/never-written.test.ts", context).executed).toBe(false);
  });

  test("an eval test counts too, which the old hardcoded directory list missed", () => {
    expect(isExecuted("tests/evals/agent-loop.test.ts", context).executed).toBe(true);
  });

  test("an e2e spec is run when playwright's testDir is the e2e directory", () => {
    expect(isExecuted("e2e/security-headers.spec.ts", context).executed).toBe(true);
  });

  test("an e2e spec is NOT counted when playwright points somewhere else", () => {
    const moved = { ...context, playwrightConfig: 'export default defineConfig({ testDir: "./other" });' };

    expect(isExecuted("e2e/security-headers.spec.ts", moved).executed).toBe(false);
  });

  test("a source file is not a test and is not subject to this check", () => {
    expect(isExecuted("src/proxy.ts", context).executed).toBe(true);
  });

  test("a non-test file is rejected when the caller requires a test", () => {
    expect(isExecuted("SECURITY.md", { ...context, requireTest: true })).toEqual({
      executed: false,
      reason: "not a test",
    });
  });

  test("a real test still passes when the caller requires a test", () => {
    expect(isExecuted("tests/security/headers.test.ts", { ...context, requireTest: true }).executed).toBe(true);
  });
});

describe("checkPosture", () => {
  test("a page in sync produces no violations", () => {
    expect(run()).toEqual([]);
  });

  test("TABLE: a page whose control table cannot be found fails loudly instead of passing vacuously", () => {
    expect(run({ posture: "# Security Controls\n\nno table here\n" })).toEqual([
      `${POSTURE}: no control table found (expected a header of exactly: ID | Control | Status)`,
    ]);
  });

  test("TABLE: a table with the five columns the page once had is not the control table, and fails loudly", () => {
    const posture = [
      "| ID | Control | Status | Enforced in | Verified by |",
      "|---|---|---|---|---|",
      "| 0.1 | Something | Implemented | x | y |",
      "",
      `Retired ids: ${RETIRED.join(", ")}.`,
      "",
    ].join("\n");

    expect(run({ posture })).toEqual([
      `${POSTURE}: no control table found (expected a header of exactly: ID | Control | Status)`,
    ]);
  });

  test("TABLE: a Markdown link in any cell of a row is refused, naming the control and the cell", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", "Bounded, see [the proxy](../src/proxy.ts)");
    rows[1] = row("0.2", "Implemented [x](https://example.com/x)");

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
      `${POSTURE}: control 0.2 has status 'Implemented [x](https://example.com/x)', which is not one of Implemented, Partial, Not implemented`,
      `${POSTURE}: control 0.2 holds a link in its Status cell: the control table links nothing, and a test declares the control it verifies`,
    ]);
  });

  test.each([
    ["a reference-style link", "See [the proxy][proxy]"],
    ["a collapsed reference-style link", "See [proxy][]"],
    ["an autolink", "See <https://example.com/x>"],
    ["a mailto autolink", "See <mailto:security@example.com>"],
    // Only the autolink pattern catches this one: no `http://`, no dotted domain for the bare email pattern, and a
    // colon the email autolink's name does not hold.
    ["a mailto autolink to a host with no dot", "See <mailto:security@localhost>"],
    ["an email autolink", "Mail <security@example.com>"],
    // Only the email autolink pattern catches this one: no dotted domain for the bare email pattern.
    ["an email autolink to a host with no dot", "Mail <security@localhost>"],
    ["an HTML anchor", 'See <a href="../src/proxy.ts">the proxy</a>'],
    ["a bare URL", "See https://example.com/x"],
    ["a bare www. address", "See www.example.com"],
    ["a bare email address", "Mail security@example.com"],
    // GitHub drops the backslash before punctuation and links the address, measured with `gh api markdown -f mode=markdown`.
    ["a bare www. address with a backslash-escaped dot", "See www\\.example.com"],
    ["a bare URL with a backslash-escaped colon", "See https\\://example.com/x"],
    ["a bare email address with a backslash-escaped at sign", "See user\\@example.com"],
    ["a bare email address with a backslash-escaped underscore", "Mail a@b\\_c.com"],
    ["a bare URL with its slashes backslash-escaped", "See https\\:\\/\\/example.com/x"],
    // The backslash before a letter stays, and GitHub links the www. address after it.
    ["a bare www. address after a backslash", "See x\\www.example.com"],
  ])("TABLE: %s in a cell is refused", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
    ]);
  });

  // GitHub decodes each of these and links the address it spells, measured with `gh api markdown -f mode=markdown`.
  test.each([
    ["a decimal character reference", "See &#119;ww.example.com"],
    ["a hexadecimal character reference", "See &#x77;ww.example.com"],
    ["a named character reference", "See http&colon;//example.com/x"],
    ["a hexadecimal character reference with an upper-case digit", "See www&#x2E;example.com"],
    ["a hexadecimal character reference with an upper-case x", "See &#X77;ww.example.com"],
    ["a decimal character reference with seven digits", "See &#0000119;ww.example.com"],
    ["a decimal character reference with eight digits", "See &#00000119;ww.example.com"],
    ["a hexadecimal character reference with eight digits", "See &#x00000077;ww.example.com"],
    ["a named character reference spelling an at sign", "See user&commat;example.com"],
  ])("TABLE: %s in a cell is refused", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 holds a character reference in its Control cell: the control table writes each character as itself`,
    ]);
  });

  // GitHub renders each as prose, measured with `gh api markdown -f mode=markdown`.
  test.each([
    ["an ampersand with no semicolon after it", "read&write access"],
    ["a character reference in a code span", "Escapes `&amp;` in output"],
  ])("TABLE: %s in a cell is not a character reference", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([]);
  });

  test("TABLE: a shortcut reference in a cell is refused through the definition that makes it a link", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", "See [proxy]");
    const posture = [page(rows), "[proxy]: ../src/proxy.ts", ""].join("\n");
    const line = posture.split("\n").indexOf("[proxy]: ../src/proxy.ts") + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${line} defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
    ]);
  });

  test("TABLE: a link reference definition anywhere on the page is refused, with or without a blank after its colon", () => {
    // GitHub reads `[policy]:https://...` as a definition too, measured with `gh api markdown -f mode=gfm`.
    const posture = page(cleanRows()).replace("## Controls\n", "## Controls\n\n[policy]:https://example.com/p\n");
    const line = posture.split("\n").indexOf("[policy]:https://example.com/p") + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${line} defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
    ]);
  });

  // Each of these defines `[proxy]` for the whole page, measured with `gh api markdown -f mode=markdown`: a cell
  // `See [proxy]` renders as a link.
  test.each([
    ["indented by three blanks", ["   [proxy]: https://example.com/p"]],
    ["in a bullet item", ["- [proxy]: https://example.com/p"]],
    ["in a plus bullet item", ["+ [proxy]: https://example.com/p"]],
    ["in an asterisk bullet item", ["* [proxy]: https://example.com/p"]],
    ["in a bullet item with a tab after its marker", ["-\t[proxy]: https://example.com/p"]],
    ["in an ordered item", ["1. [proxy]: https://example.com/p"]],
    ["in an ordered item with a parenthesis", ["1) [proxy]: https://example.com/p"]],
    ["in an ordered item numbered with two digits", ["10. [proxy]: https://example.com/p"]],
    ["in an ordered item numbered with three digits", ["100. [proxy]: https://example.com/p"]],
    ["in a bullet item with two blanks after its marker", ["-  [proxy]: https://example.com/p"]],
    ["in a bullet item in a bullet item in a bullet item", ["- - - [proxy]: https://example.com/p"]],
    ["in a blockquote", ["> [proxy]: https://example.com/p"]],
    ["in a blockquote with no blank after its marker", [">[proxy]: https://example.com/p"]],
    ["in a blockquote with a tab after its marker", [">\t[proxy]: https://example.com/p"]],
    ["in a bullet item in a blockquote", ["> - [proxy]: https://example.com/p"]],
    ["in a blockquote in a bullet item", ["- > [proxy]: https://example.com/p"]],
    ["in a list item's continuation paragraph", ["- item", "", "    [proxy]: https://example.com/p"]],
    ["in a list item's continuation paragraph indented by a tab", ["- item", "", "\t[proxy]: https://example.com/p"]],
    ["with an escaped bracket in its label", ["[pro\\]xy]: https://example.com/p"]],
    ["with a backslash before a line separator in its label", ["[pro\\\u2028xy]: https://example.com/p"]],
  ])("TABLE: a link reference definition %s is refused", (_, definition) => {
    const posture = [page(cleanRows()), ...definition, ""].join("\n");
    const line = posture.split("\n").indexOf(definition[definition.length - 1]) + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${line} defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
    ]);
  });

  test("TABLE: a link reference definition after a carriage return is refused, numbered as GitHub reads the lines", () => {
    // GitHub reads a lone carriage return as a line ending, measured with `gh api markdown -f mode=markdown`.
    const posture = [page(cleanRows()), "text\r\r[proxy]: https://example.com/p", ""].join("\n");

    expect(run({ posture })).toEqual([
      `${POSTURE}: line 78 defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
    ]);
  });

  test("TABLE: a link reference definition on a page of CRLF line endings is refused, numbered as GitHub reads the lines", () => {
    // Measured with `gh api markdown -f mode=markdown` on a page of CRLF line endings.
    const posture = [page(cleanRows()), "[proxy]: https://example.com/p", ""].join("\n").replace(/\n/g, "\r\n");

    expect(run({ posture })).toEqual([
      `${POSTURE}: line 76 defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
    ]);
  });

  test("TABLE: a link reference definition on the first line after a byte order mark is refused", () => {
    // GitHub drops a leading byte order mark and reads the definition, measured with `gh api markdown -f mode=markdown`.
    const posture = `\uFEFF[proxy]: https://example.com/p\n${page(cleanRows())}`;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line 1 defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
    ]);
  });

  test("TABLE: a bracket after emphasis, or after a list marker with no blank, defines no link reference", () => {
    // Measured with `gh api markdown -f mode=markdown`: a cell `See [Deferred]` or `See [Note]` stays prose beside these.
    const posture = [page(cleanRows()), "- **[Deferred]:** this is prose", "", "**[Note]:** text", ""].join("\n");

    expect(run({ posture })).toEqual([]);
  });

  test("TABLE: a task list item, an alert and a bracket before a colon in prose define no link reference", () => {
    // Measured with `gh api markdown -f mode=markdown`: a cell `See [x]`, `See [ ]` or `See [!NOTE]` stays prose
    // beside these lines, and so does `See [a]` beside `see [a]: b`.
    const posture = [
      page(cleanRows()),
      "- [x] done",
      "- [ ] todo",
      "",
      "> [!NOTE]",
      "> A note.",
      "",
      "see [a]: b",
      "",
    ].join("\n");

    expect(run({ posture })).toEqual([]);
  });

  test.each([
    // GitHub links a `www.` address after an underscore, measured with `gh api markdown -f mode=markdown`.
    ["a www. address in underscore emphasis", "See _www.example.com_"],
    // mode=markdown links it; mode=gfm leaves it prose.
    ["an upper-case WWW. address", "See WWW.EXAMPLE.COM"],
  ])("TABLE: %s in a cell is refused", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
    ]);
  });

  test.each([
    ["a letter", "See xwww.example.com"],
    ["a digit", "See 9www.example.com"],
  ])("TABLE: www. after %s is prose, as GitHub renders it", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([]);
  });

  test("TABLE: prose in angle brackets with a blank, and an address with no dot in its domain, are not links", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", "Bound to <host: port>, run as user@host");

    expect(run({ posture: page(rows) })).toEqual([]);
  });

  test("TABLE: a URL inside a code span is text, not a link", () => {
    const rows = cleanRows();
    rows[0] = row(
      "0.1",
      "Implemented",
      "Only `https://example.com/x`, `<https://example.com/y>`, `www.example.com` and `security@example.com` are reached",
    );

    expect(run({ posture: page(rows) })).toEqual([]);
  });

  // GitHub renders each address as a link, measured with `gh api markdown` in modes gfm and markdown: a backtick run
  // closes a code span only on a run of its own length, a backslash before an opening backtick makes it text, and a
  // backslash before a closing backtick does not. An HTML tag, a comment or an autolink that starts before a backtick
  // holds it, so that backtick opens no code span.
  test.each([
    ["between backtick runs of different lengths", "``` www.example.com `` x"],
    ["between backslash-escaped backticks", "\\` https://example.com/x \\`"],
    ["after a code span whose closing backtick follows a backslash", "`a\\` www.example.com `"],
    ["after a code span holding a longer run that a later run matches", "`a``b` www.example.com ``"],
    ["between two tags whose attribute holds a backtick", '<span title="`"> www.example.com <span title="`">'],
    ["in an element whose tag holds a backtick", '<b class="`"> www.example.com </b><b class="`">x</b>'],
    [
      "between two elements whose tag holds a backtick",
      '<kbd title="`">k</kbd> https://example.com/x <kbd title="`">k</kbd>',
    ],
    ["between two comments that hold a backtick", "<!-- ` --> www.example.com <!-- ` -->"],
    ["between two processing instructions that hold a backtick", "<? ` ?> www.example.com <? ` ?>"],
    ["after a code span and between two tags that hold a backtick", '`x` <b class="`"> www.example.com <b class="`">'],
    [
      "between two email autolinks whose local part starts with a digit and holds a backtick",
      "<1`@b.c> www.example.com <1`@b.c>",
    ],
    [
      "between two email autolinks whose local part starts with _ and holds a backtick",
      "<_`@b.c> www.example.com <_`@b.c>",
    ],
    [
      "between two email autolinks whose local part starts with / and holds a backtick",
      "</`@b.c> www.example.com </`@b.c>",
    ],
    ["between two different email autolinks that hold a backtick", "<1`@b.c> x <2`@b.c>"],
  ])("TABLE: an address %s is refused", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
    ]);
  });

  // mode=markdown links each address; mode=gfm leaves it prose.
  test.each([
    ["between an escaped backtick pair", "See \\`www.example.com\\`"],
    ["right after a code span that follows a letter", "a`x`www.example.com"],
  ])("TABLE: an address %s, a link in one of GitHub's modes, is refused", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
    ]);
  });

  // GitHub renders each address in a code span, measured with `gh api markdown` in modes gfm and markdown.
  test.each([
    ["in a code span after an escaped backtick", "\\``www.example.com`"],
    ["in a code span after an escaped backslash", "\\\\`www.example.com`"],
    ["in a code span holding shorter backtick runs", "``x`www.example.com`y``"],
    ["in a code span holding longer backtick runs", "`x``www.example.com``y`"],
    ["in a code span after a backtick run that closes nothing", "`` a ` www.example.com ` b"],
    ["in a code span after a code span that holds a tag", "`<script>` and `www.example.com`"],
    ["in a code span after a less-than sign and a blank", "x < y and `www.example.com`"],
  ])("TABLE: an address %s is text, not a link", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([]);
  });

  // GitHub reads `\|` in a table cell as a pipe that does not split the row, in a code span too, measured with
  // `gh api markdown` in modes gfm and markdown.
  test.each([
    ["in prose", "a \\| b"],
    ["in a code span", "`a \\| b`"],
  ])("TABLE: an escaped pipe %s is a pipe in the cell", (_, control) => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Implemented", control);

    expect(run({ posture: page(rows) })).toEqual([]);
  });

  test("TABLE: a control row with no leading pipe is held to every rule of a row", () => {
    const rows = [...cleanRows(), "0.2 | see www.example.com | Bogus"];

    const violations = run({ posture: page(rows) });
    expect(violations).toContain(
      `${POSTURE}: control 0.2 has status 'Bogus', which is not one of ${[...STATUSES].join(", ")}`,
    );
    expect(violations).toContain(
      `${POSTURE}: control 0.2 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
    );
  });

  test("TABLE: a control row below a lone pipe is held to every rule of a row", () => {
    const violations = run({ posture: page([...cleanRows(), "|", "| 3.51 | see [x](x.md) | Bogus |"]) });

    expect(violations).toContain(
      `${POSTURE}: control 3.51 has status 'Bogus', which is not one of ${[...STATUSES].join(", ")}`,
    );
    expect(violations).toContain(
      `${POSTURE}: control 3.51 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
    );
  });

  test("ENGINE: a link on the line right after the last control row is refused by its line", () => {
    const posture = page([...cleanRows(), "> see [x](../tests/unit/db/acme)"]);
    const line = posture.split("\n").findIndex((text) => text.startsWith("> see ")) + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${line} links tests/unit/db/acme, which is an engine's (a test in an engine's test tree): the page links only Studio's own files and tests`,
    ]);
  });

  test("ENGINE: a link in a row of another table is refused by its line, the row shaped like a control's or not", () => {
    const posture = `${page(cleanRows())}\n| A | B |\n|---|---|\n| 9.9 | [x](../tests/unit/db/acme) |\n`;
    const line = posture.split("\n").findIndex((text) => text.startsWith("| 9.9 ")) + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${line} links tests/unit/db/acme, which is an engine's (a test in an engine's test tree): the page links only Studio's own files and tests`,
    ]);
  });

  test("ENGINE: a link in the last control row is refused as the row's link alone", () => {
    const rows = cleanRows();
    rows[rows.length - 1] = row(CONTROL_IDS[rows.length - 1], "Implemented", "[x](../tests/unit/db/acme)");

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control ${CONTROL_IDS[rows.length - 1]} holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
    ]);
  });

  test("ENGINE: a link in a control row is refused as the row's link alone, with a leading pipe or not", () => {
    for (const lead of ["| ", "", "  | "]) {
      const rows = cleanRows();
      rows[0] = `${lead}0.1 | [x](../tests/unit/db/acme) | Implemented |`;
      expect(run({ posture: page(rows) })).toEqual([
        `${POSTURE}: control 0.1 holds a link in its Control cell: the control table links nothing, and a test declares the control it verifies`,
      ]);
    }
  });

  test("TABLE: a page of lone carriage return line endings is read as GitHub reads it, its lines numbered alike", () => {
    // GitHub renders the table of such a page and ends each line at the carriage return, measured with
    // `gh api markdown` in modes gfm and markdown.
    const lines = [
      ...page(cleanRows()).split("\n"),
      "See [acme's tests](../tests/unit/db/acme).",
      "[proxy]: ../src/proxy.ts",
      "",
    ];
    const posture = lines.join("\r");
    const link = lines.findIndex((l) => l.startsWith("See ")) + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${link + 1} defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
      `${POSTURE}: line ${link} links tests/unit/db/acme, which is an engine's (a test in an engine's test tree): the page links only Studio's own files and tests`,
    ]);
  });

  test("COVER: a 'Retired ids:' line behind a byte order mark is read, as the page's other lines are", () => {
    const posture = `\uFEFFRetired ids: ${RETIRED.join(", ")}.\n\n${page(cleanRows(), null)}`;

    expect(run({ posture })).toEqual([]);
  });

  test("CLAIM: a status outside the closed vocabulary is refused", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Done");

    expect(run({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 has status 'Done', which is not one of Implemented, Partial, Not implemented`,
    ]);
  });

  test("CLAIM: a 'Not implemented' row is a claim the page may make", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Not implemented");

    expect(run({ posture: page(rows) })).toEqual([]);
  });

  test("COVER: a page with no 'Retired ids:' line is refused", () => {
    expect(run({ posture: page(cleanRows(), null) })).toEqual([
      `${POSTURE}: no 'Retired ids:' line: list the ids the page retired, so a row deleted without retiring its id is a gap`,
    ]);
  });

  test("COVER: a control table with no rows is refused", () => {
    expect(run({ posture: page([]) })).toContain(`${POSTURE}: the control table has no rows`);
  });

  test("COVER: a row deleted from the middle of a group without retiring its id is a gap", () => {
    expect(
      run({
        posture: page(cleanRows().filter((line) => !line.startsWith("| 3.30 |"))),
      }),
    ).toEqual([
      `${POSTURE}: control 3.30 is neither a row nor a retired id: retire its id rather than deleting the row`,
    ]);
  });

  test("COVER: an id that is not <group>.<number> is refused", () => {
    expect(run({ posture: page([...cleanRows(), row("3.x", "Implemented")]) })).toEqual([
      `${POSTURE}: control id '3.x' is not <group>.<number>`,
    ]);
  });

  test("COVER: a group whose first id is missing is a gap", () => {
    expect(run({ posture: page([row("1.2", "Implemented"), row("1.3", "Implemented")], []) })).toEqual([
      `${POSTURE}: control 1.1 is neither a row nor a retired id: retire its id rather than deleting the row`,
    ]);
  });

  test("COVER: a retired id above a group's highest row makes the ids below it gaps", () => {
    expect(run({ posture: page([row("1.1", "Implemented"), row("1.2", "Implemented")], ["1.4"]) })).toEqual([
      `${POSTURE}: control 1.3 is neither a row nor a retired id: retire its id rather than deleting the row`,
    ]);
  });

  test("COVER: an id with a leading zero is refused, so 1.01 cannot stand beside 1.1", () => {
    expect(run({ posture: page([...cleanRows(), row("1.01", "Implemented")]) })).toEqual([
      `${POSTURE}: control id '1.01' has a leading zero`,
    ]);
    expect(run({ posture: page([...cleanRows(), row("01.1", "Implemented")]) })).toEqual([
      `${POSTURE}: control id '01.1' has a leading zero`,
    ]);
  });

  test("UNIQUE: a row id twice, an id both a row and retired, and a retired id twice are each refused", () => {
    expect(run({ posture: page([...cleanRows(), row("0.1", "Implemented")]) })).toEqual([
      `${POSTURE}: control id 0.1 appears more than once among the rows and the retired ids`,
    ]);
    expect(run({ posture: page([...cleanRows(), row("3.9", "Implemented")]) })).toEqual([
      `${POSTURE}: control id 3.9 appears more than once among the rows and the retired ids`,
    ]);
    expect(run({ posture: page(cleanRows(), [...RETIRED, "3.9"]) })).toEqual([
      `${POSTURE}: control id 3.9 appears more than once among the rows and the retired ids`,
    ]);
  });
});

/**
 * How long the page side takes on one cell no page would hold, run in a Node.js child with a bounded heap and killed at
 * `CELL_BOUND`, so a reading that is not linear fails within seconds instead of running on in the test process. On the
 * earlier quadratic and cubic readings these cells took tens of seconds; read in linear time they take milliseconds.
 */
const CELL_BOUND = 15_000;

function checkOneCell(cell: string) {
  const source = [
    `import { checkPosture } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};`,
    `import { readFileSync } from "node:fs";`,
    "const engineLayout = { engineIds: new Set(), singleEngineLanguages: new Set() };",
    "process.stdout.write(JSON.stringify(checkPosture({ posture: readFileSync(0, 'utf8'), engineLayout })));",
  ].join("\n");
  const rows = cleanRows();
  rows[0] = row("0.1", "Implemented", cell);
  return spawnSync("node", ["--max-old-space-size=256", "--input-type=module", "-e", source], {
    input: page(rows),
    encoding: "utf8",
    timeout: CELL_BOUND,
  });
}

describe("the time the page side takes on a long cell", () => {
  test.each([
    // The earlier code span strip took 3.2 s on 10 000 backticks then 10 000 letters, growing with the cube.
    ["20 000 backticks then 20 000 letters", "`".repeat(20_000) + "a".repeat(20_000)],
    // The earlier bare email pattern took 11.8 s on 200 000 dots, growing with the square.
    ["a letter then 400 000 dots", `a${".".repeat(400_000)}`],
    // Searching the runs for each closing run took 10 s on 100 000 of these, growing with the square.
    ["200 000 escaped two-backtick runs", "\\``a".repeat(200_000)],
    // Searching the text before each run for a tag again would grow with the square.
    ["200 000 escaped backticks after text", `${"a".repeat(200_000)}${"\\`a".repeat(200_000)}`],
    // Searching every tag start for each code span would grow with the square.
    ["200 000 code spans that each hold a tag", "`<b` ".repeat(200_000)],
  ])(
    "%s are read in linear time",
    (_, cell) => {
      const result = checkOneCell(cell);

      expect({ signal: result.signal, status: result.status, stderr: result.stderr }).toEqual({
        signal: null,
        status: 0,
        stderr: "",
      });
      expect(JSON.parse(result.stdout)).toEqual([]);
    },
    CLI_TIMEOUT,
  );
});

describe("engineOwner", () => {
  test("an agent overlay, file or directory, is an engine's", () => {
    expect(engineOwner("src/lib/agent/languages/sql/engines/acme.ts", LAYOUT)).toBe("an engine's agent overlay");
    expect(engineOwner("src/lib/agent/languages/sql/engines/", LAYOUT)).toBe("an engine's agent overlay");
    expect(engineOwner("src/lib/agent/languages/sql/engines", LAYOUT)).toBe("an engine's agent overlay");
  });

  test("a module of a statement language one engine alone speaks is an engine's, and a shared language's is not", () => {
    const rule = "a module of a statement language one engine alone speaks";
    expect(engineOwner("src/lib/agent/languages/acmeql/tools.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("src/lib/db/operations/acmeql-admission.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("src/lib/agent/languages/sql/composed.ts", LAYOUT)).toBeNull();
    expect(engineOwner("src/lib/db/operations/read-only-statement.ts", LAYOUT)).toBeNull();
  });

  test("a test in an engine's tree is an engine's, by its id", () => {
    expect(engineOwner("tests/unit/db/acme/x.test.ts", LAYOUT)).toBe("a test in an engine's test tree");
    expect(engineOwner("tests/unit/db/acme-cloud/x.test.ts", LAYOUT)).toBe("a test in an engine's test tree");
    expect(engineOwner("tests/unit/db/http/x.test.ts", LAYOUT)).toBeNull();
  });

  test("an integration test is an engine's only when its name starts with an engine id and a hyphen", () => {
    const rule = "a test in an engine's test tree";
    expect(engineOwner("tests/integration/db/acme-provider.test.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("tests/integration/db/acme-trust-material.test.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("tests/integration/db/acme-cloud-provider.test.ts", LAYOUT)).toBe(rule);
    expect(engineOwner("tests/integration/db/acmex-provider.test.ts", LAYOUT)).toBeNull();
    expect(engineOwner("tests/integration/db/reserved-storage-paths.test.ts", LAYOUT)).toBeNull();
  });

  test("an engine's directory linked without a trailing slash is an engine's, under every directory rule", () => {
    const language = "a module of a statement language one engine alone speaks";
    expect(engineOwner("src/lib/agent/languages/acmeql", LAYOUT)).toBe(language);
    expect(engineOwner("tests/unit/db/acme", LAYOUT)).toBe("a test in an engine's test tree");
    expect(engineOwner("src/lib/agent/languages/sql", LAYOUT)).toBeNull();
    expect(engineOwner("tests/unit/db/acme-fully-qualified-host.test.ts", LAYOUT)).toBeNull();
  });

  test("a core path whose name only contains an engine word is not an engine's", () => {
    const namesakes = { ...LAYOUT, engineIds: new Set([...LAYOUT.engineIds, "kubernetes", "sqlite"]) };
    for (const file of [
      "src/lib/kubernetes-access/gate.ts",
      "src/lib/storage/providers/sqlite.ts",
      "tests/integration/storage/sqlite-credential-reseal.test.ts",
      "tests/security/x.test.ts",
      "docker/discover-kubernetes.mjs",
    ]) {
      expect(engineOwner(file, namesakes)).toBeNull();
    }
  });
});

describe("readEngineLayout", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A planted repository root holding the given files, each written with its parent directories. */
  function plant(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), "security-check-layout-"));
    roots.push(root);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    return root;
  }

  const REGISTER = JSON.stringify([
    { engine: "acme", grants: { statementLanguage: "acmeql" } },
    { engine: "beta", grants: { statementLanguage: "sql" } },
    { engine: "gamma", grants: { statementLanguage: "sql" } },
    { engine: "delta", grants: { statementLanguage: null } },
  ]);

  /** An empty bundled list: a root the bundled set reads as bundling no package. */
  const NO_PACKAGES = plantedBundledList([]);

  test("reads engine ids from the manifests of the bundled set", () => {
    const root = plant({
      ...plantedBundledList(["@libredb/provider-acme", "@libredb/provider-beta"]),
      ...plantedInstalledPackage("@libredb/provider-acme", { engines: [{ id: "acme" }, { id: "acme-cloud" }] }),
      ...plantedInstalledPackage("@libredb/provider-beta", { engines: [{ id: "beta" }] }),
    });

    expect([...readEngineLayout(root).engineIds].sort()).toEqual(["acme", "acme-cloud", "beta"]);
  });

  test("the real repository's engine ids are the shipped engines, so a link to a shipped engine's test is refused", () => {
    const layout = readEngineLayout(REPOSITORY_ROOT);
    const ids = shippedEngineIds();
    const posture = [page(cleanRows()), ...ids.map((id) => `See [${id}](../tests/unit/db/${id}/x.test.ts).`), ""].join(
      "\n",
    );

    expect([...layout.engineIds].sort()).toEqual([...ids].sort());
    expect(run({ posture, engineLayout: layout })).toHaveLength(ids.length);
  });

  test("refuses a root whose bundled list the bundled set refuses, with its refusal", () => {
    // The refusal names the list by its absolute path, in the platform's separators.
    expect(() => readEngineLayout(plant({ "README.md": "" }))).toThrow(
      path.join("distribution", "bundled", "package.json"),
    );
  });

  test("refuses a bundled manifest that is not JSON with the bundled set's refusal, naming the file", () => {
    const root = plant({
      ...plantedBundledList(["@libredb/provider-acme"]),
      ...plantedInstalledPackage("@libredb/provider-acme", "{"),
    });

    // The bundled set names the manifest by its absolute path, in the platform's separators.
    expect(() => readEngineLayout(root)).toThrow(
      path.join("distribution", "bundled", "node_modules", "@libredb", "provider-acme", "libredb-provider.json"),
    );
  });

  test("refuses a bundled manifest that has no engines array of string ids, naming the file", () => {
    for (const manifest of [{ engines: {} }, { engines: [{}] }, { engines: [{ id: 3 }] }]) {
      const root = plant({
        ...plantedBundledList(["@libredb/provider-acme"]),
        ...plantedInstalledPackage("@libredb/provider-acme", manifest),
      });

      // The check names the manifest by its repository-relative path, with forward slashes on every platform.
      expect(() => readEngineLayout(root)).toThrow(
        "distribution/bundled/node_modules/@libredb/provider-acme/libredb-provider.json: expected an engines array whose every entry has a string id",
      );
    }
  });

  test("reads the languages the register grants to one engine alone", () => {
    const root = plant({ ...NO_PACKAGES, "src/lib/grant-register/register.json": REGISTER });

    expect([...readEngineLayout(root).singleEngineLanguages]).toEqual(["acmeql"]);
  });

  test("a root that bundles no package and has none of the rest reads empty sets", () => {
    const layout = readEngineLayout(plant(NO_PACKAGES));

    expect([layout.engineIds, layout.singleEngineLanguages].map((s) => s.size)).toEqual([0, 0]);
  });

  test("refuses a register that is not an array of rows with a string engine and a grants object, naming the file", () => {
    for (const register of [
      {},
      [{ grants: {} }],
      [{ engine: "acme" }],
      [{ engine: "acme", grants: null }],
      [{ engine: "acme", grants: { statementLanguage: 3 } }],
    ]) {
      const root = plant({ ...NO_PACKAGES, "src/lib/grant-register/register.json": JSON.stringify(register) });

      expect(() => readEngineLayout(root)).toThrow("src/lib/grant-register/register.json");
    }
    expect(() => readEngineLayout(plant({ ...NO_PACKAGES, "src/lib/grant-register/register.json": "[" }))).toThrow(
      "src/lib/grant-register/register.json",
    );
  });
});

describe("the ENGINE check", () => {
  test("checkPosture refuses a call without an engine layout instead of passing vacuously", () => {
    expect(() =>
      // @ts-expect-error: the call leaves out engineLayout on purpose, as a caller that forgot it would.
      checkPosture({ posture: page(cleanRows()) }),
    ).toThrow("engineLayout");
  });

  test("sabotage: a prose link to an engine's directory with no trailing slash is refused, naming the line", () => {
    const posture = [page(cleanRows()), "See [acme's tests](../tests/unit/db/acme).", ""].join("\n");
    const line = posture.split("\n").findIndex((l) => l.startsWith("See ")) + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${line} links tests/unit/db/acme, which is an engine's (a test in an engine's test tree): the page links only Studio's own files and tests`,
    ]);
  });

  test("sabotage: a link in the page's prose to an engine's file is refused, naming the line", () => {
    const posture = [
      page(cleanRows()),
      "## Known limits",
      "",
      "See [the guide](./GOVERNANCE.md#key-rotation), [the policy](https://example.com/p) and [this](#controls).",
      "And [acme's tests](../tests/unit/db/acme/x.test.ts#bounds) and [the overlay](../src/lib/agent/languages/sql/engines/acme.ts).",
      "",
    ].join("\n");
    const line = posture.split("\n").findIndex((l) => l.startsWith("And ")) + 1;

    expect(run({ posture })).toEqual([
      `${POSTURE}: line ${line} links tests/unit/db/acme/x.test.ts, which is an engine's (a test in an engine's test tree): the page links only Studio's own files and tests`,
      `${POSTURE}: line ${line} links src/lib/agent/languages/sql/engines/acme.ts, which is an engine's (an engine's agent overlay): the page links only Studio's own files and tests`,
    ]);
  });

  test("sabotage: a declaration in an engine's test tree is refused naming the rule, even though the runner runs it", () => {
    const declarations = [
      ...CLEAN_DECLARATIONS,
      {
        file: "tests/unit/db/acme/options.test.ts",
        line: 6,
        ids: ["0.1"],
        title: "control 0.1: x",
      },
    ];

    expect(runDeclarations({ declarations })).toEqual([
      "tests/unit/db/acme/options.test.ts:6: declares control 0.1 in an engine's file (a test in an engine's test tree): a control here is Studio's own, and an engine's own control is stated and tested with its provider",
    ]);
  });
});

describe("readDeclarations", () => {
  /** The declarations and refusals of one source string, read as the file `tests/unit/x.test.ts`. */
  const read = (source: string, file = "tests/unit/x.test.ts") => readDeclarations(file, source);

  /** A test a declaring describe registers, so its callback is not empty. */
  const TEST = 'test("t", () => {})';

  test("a plain describe titled 'control <id>: ...' declares that id, at the line of its call", async () => {
    expect(
      await read(`import { describe, test } from "bun:test";\n\ndescribe("control 1.1: x", () => {\n  ${TEST}\n});\n`),
    ).toEqual({
      declarations: [{ file: "tests/unit/x.test.ts", line: 3, ids: ["1.1"], title: "control 1.1: x" }],
      refusals: [],
    });
  });

  test("a title may declare several ids, comma and space separated", async () => {
    expect((await read(`describe("control 3.32, 3.33: x", () => ${TEST});`)).declarations.map((d) => d.ids)).toEqual([
      ["3.32", "3.33"],
    ]);
  });

  test("a nested describe, test.describe and describe.skipIf and describe.if declare too", async () => {
    const source = [
      'describe("outer", () => {',
      `  describe("control 1.2: nested", () => ${TEST});`,
      "});",
      `test.describe("control 1.3: playwright", () => ${TEST});`,
      `describe.skipIf(process.platform === "win32")("control 3.1: conditional", () => ${TEST});`,
      `describe.if(true)("control 3.2: conditional", () => ${TEST});`,
      `describe(\`control 3.6: a template without substitutions\`, () => ${TEST});`,
      `describe.skipIf(false)("control 3.7: conditional", () => ${TEST});`,
    ].join("\n");

    expect(await read(source)).toEqual({
      declarations: [
        { file: "tests/unit/x.test.ts", line: 2, ids: ["1.2"], title: "control 1.2: nested" },
        { file: "tests/unit/x.test.ts", line: 4, ids: ["1.3"], title: "control 1.3: playwright" },
        { file: "tests/unit/x.test.ts", line: 5, ids: ["3.1"], title: "control 3.1: conditional" },
        { file: "tests/unit/x.test.ts", line: 6, ids: ["3.2"], title: "control 3.2: conditional" },
        {
          file: "tests/unit/x.test.ts",
          line: 7,
          ids: ["3.6"],
          title: "control 3.6: a template without substitutions",
        },
        { file: "tests/unit/x.test.ts", line: 8, ids: ["3.7"], title: "control 3.7: conditional" },
      ],
      refusals: [],
    });
  });

  test("a declaration inside a comment does not count", async () => {
    const source = ['// describe("control 1.1: x", () => {});', '/* describe("control 1.2: y", () => {}); */'].join(
      "\n",
    );

    expect(await read(source)).toEqual({ declarations: [], refusals: [] });
  });

  test("a title that names a control in the middle is prose, not a declaration", async () => {
    expect(await read('describe("the seal of control 3.6: x", () => {});')).toEqual({ declarations: [], refusals: [] });
  });

  for (const [what, call, reason] of [
    [
      "describe.skip",
      'describe.skip("control 1.1: x", () => {});',
      "describe.skip is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    [
      "describe.todo",
      'describe.todo("control 1.1: x");',
      "describe.todo is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    [
      "describe.each",
      'describe.each([1, 2])("control 1.1: x %d", () => {});',
      "describe.each is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    [
      "test.describe.skip",
      'test.describe.skip("control 1.1: x", () => {});',
      "test.describe.skip is not an admitted describe form: a control is declared only on describe, describe.skipIf, describe.if or test.describe",
    ],
    ["test", 'test("control 1.1: x", () => {});', "test declares a control: declare it on a describe"],
    ["it", 'it("control 1.1: x", () => {});', "it declares a control: declare it on a describe"],
    [
      "an upper-case prefix",
      'describe("Control 1.1: x", () => {});',
      "malformed declaration 'Control 1.1: x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "a missing colon",
      'describe("control 1.1 x", () => {});',
      "malformed declaration 'control 1.1 x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "a list without the space",
      'describe("control 1.1,3.2: x", () => {});',
      "malformed declaration 'control 1.1,3.2: x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "ids out of order",
      'describe("control 3.10, 3.9: x", () => {});',
      "malformed declaration 'control 3.10, 3.9: x': expected 'control <id>, <id>: <text>' with ids ascending",
    ],
    [
      "a title with substitutions",
      "describe(`control ${id}: x`, () => {});",
      "a declaration whose title has substitutions cannot be read without running it",
    ],
  ]) {
    test(`refuses ${what} by file and line`, async () => {
      expect(await read(`\n${call}`)).toEqual({
        declarations: [],
        refusals: [{ file: "tests/unit/x.test.ts", line: 2, reason }],
      });
    });
  }

  test("a .tsx file parses as TSX, so JSX text the TS kind reads as a comment does not hide a declaration", async () => {
    // Read as TS, `<code>` is a type assertion and the `/*` in its text opens a comment that runs to the end.
    const source = `const hint = <code>tests/*.test.ts</code>;\n\ndescribe("control 0.1: x", () => {\n  ${TEST};\n});\n`;

    expect((await read(source, "tests/security/x.test.tsx")).declarations.map((d) => d.ids)).toEqual([["0.1"]]);
    expect((await read(source, "tests/security/x.TEST.TSX")).declarations.map((d) => d.ids)).toEqual([["0.1"]]);
  });

  test("a declaration on a nested describe is read when every describe around it is an admitted form", async () => {
    const source = [
      'describe("outer", () => {',
      '  describe.skipIf(process.platform === "win32")("conditional", () => {',
      '    test.describe("playwright", async () => {',
      '      describe.if(true)("gated", function () {',
      `        describe("control 0.2: nested", () => ${TEST});`,
      "      });",
      "    });",
      "  });",
      "});",
      `describe("concise", () => describe("control 0.3: x", () => ${TEST}));`,
    ].join("\n");

    expect(await read(source)).toEqual({
      declarations: [
        { file: "tests/unit/x.test.ts", line: 5, ids: ["0.2"], title: "control 0.2: nested" },
        { file: "tests/unit/x.test.ts", line: 10, ids: ["0.3"], title: "control 0.3: x" },
      ],
      refusals: [],
    });
  });

  const PLACEMENT =
    "a declaration sits only at the file's top level or directly in the callback of a describe, describe.skipIf, describe.if or test.describe that runs, placed the same way";
  const DECLARING = `describe("control 0.2: x", () => {\n    ${TEST};\n  });`;
  for (const [what, source, inside] of [
    ["inside a parked describe.skip", `describe.skip("parked", () => {\n  ${DECLARING}\n});`, "describe.skip"],
    ["inside describe.todo", `describe.todo("parked", () => {\n  ${DECLARING}\n});`, "describe.todo"],
    ["inside describe.each", `describe.each([1])("parked %d", () => {\n  ${DECLARING}\n});`, "describe.each"],
    // The form is substituted, so scripts/only-check.mjs does not read this source text as a focused call.
    ["inside describe.only", `${"describe.only"}("focused", () => {\n  ${DECLARING}\n});`, "describe.only"],
    ["inside a test", `test("outer", () => {\n  ${DECLARING}\n});`, "test"],
    ["inside an if", `if (false) {\n  ${DECLARING}\n}`, "an if statement"],
    ["under an if without a block", `if (false)\n  ${DECLARING}`, "an if statement"],
    ["inside a loop", `for (const x of []) {\n  ${DECLARING}\n}`, "a loop"],
    ["inside a function", `function parked() {\n  ${DECLARING}\n}`, "a function that is not a describe's callback"],
    [
      "inside an arrow no describe calls",
      `const parked = () => {\n  ${DECLARING}\n};`,
      "a function that is not a describe's callback",
    ],
    [
      "under a describe that sits inside describe.skip",
      `describe.skip("parked", () => {\n  describe("inner", () => {\n  ${DECLARING}\n  });\n});`,
      "describe.skip",
    ],
    ["as the value of an expression", `const suite = ${DECLARING}`, "a VariableDeclaration"],
    [
      "inside a function passed as a describe's first argument",
      `describe(() => {\n  ${DECLARING}\n}, () => ${TEST});`,
      "a function that is not a describe's callback",
    ],
    [
      "inside describe.skipIf(true)",
      `describe.skipIf(true)("parked", () => {\n  ${DECLARING}\n});`,
      "describe.skipIf(true)",
    ],
    ["inside describe.if(false)", `describe.if(false)("parked", () => {\n  ${DECLARING}\n});`, "describe.if(false)"],
    ["inside describe.if(0)", `describe.if(0)("parked", () => {\n  ${DECLARING}\n});`, "describe.if(0)"],
    [
      "inside describe.skipIf((true))",
      `describe.skipIf((true))("parked", () => {\n  ${DECLARING}\n});`,
      "describe.skipIf((true))",
    ],
    [
      "under a describe that sits inside describe.if(false)",
      `describe.if(false)("parked", () => {\n  describe("inner", () => {\n  ${DECLARING}\n  });\n});`,
      "describe.if(false)",
    ],
  ]) {
    test(`refuses a declaration ${what}, naming what it sits in`, async () => {
      const line = source.split("\n").findIndex((text) => text.includes("control 0.2")) + 1;

      expect(await read(source)).toEqual({
        declarations: [],
        refusals: [
          { file: "tests/unit/x.test.ts", line, reason: `describe declares a control inside ${inside}: ${PLACEMENT}` },
        ],
      });
    });
  }

  test("refuses a declaring describe whose callback registers no test, beside the describe that holds the tests", async () => {
    const source = `describe("control 0.2: x", () => {});\ndescribe("the real tests", () => ${TEST});\ndescribe("control 0.3: y");`;
    const reason =
      "describe declares a control but registers no test: declare it on the describe whose tests verify the control";

    expect(await read(source)).toEqual({
      declarations: [],
      refusals: [
        { file: "tests/unit/x.test.ts", line: 1, reason },
        { file: "tests/unit/x.test.ts", line: 3, reason },
      ],
    });
  });

  // Each form skips its describe on Bun 1.5.0, measured with a probe file of these forms.
  for (const form of [
    "describe.skipIf(true)",
    "describe.if(false)",
    "describe.skipIf((true))",
    "describe.if((false))",
    "describe.if(0)",
    "describe.if(0.0)",
    "describe.if(0x0)",
    "describe.if(0n)",
    "describe.if(0x0n)",
    "describe.if(0b0n)",
    "describe.if(null)",
    'describe.if("")',
    "describe.if(``)",
    "describe.skipIf(1)",
    "describe.skipIf(2n)",
    "describe.skipIf(0xan)",
    'describe.skipIf("x")',
    "describe.skipIf(((1)))",
    "describe.if()",
    "describe.if(0 as any)",
    "describe.if(0 satisfies number)",
    "describe.if(null!)",
    "describe.if(<any>0)",
    "describe.if((0 as unknown) as boolean)",
    "describe.skipIf(1 as any)",
  ]) {
    test(`refuses a declaration on ${form}, which never runs, naming the form and its literal`, async () => {
      const call = `${form}("control 0.2: x", () => {\n  test("t", () => {});\n});`;
      expect(await read(call)).toEqual({
        declarations: [],
        refusals: [
          {
            file: "tests/unit/x.test.ts",
            line: 1,
            reason: `${form} declares a control but never runs: declare it on a describe that runs`,
          },
        ],
      });
    });
  }

  test("names a condition written over several lines on one line", async () => {
    const call = `describe.if((\n  // parked\n  0\n))("control 0.2: x", () => ${TEST});`;

    expect((await read(call)).refusals.map(({ reason }) => reason)).toEqual([
      expect.stringMatching(/^describe\.if\(\( \/\/ parked 0 \)\) declares a control but never runs: [^\n]+$/),
    ]);
  });

  test("counts a declaration on describe.if or describe.skipIf whose literal condition runs it, as Bun 1.5.0 does", async () => {
    // Each form runs its describe on Bun 1.5.0, measured with a probe file of these forms.
    const forms = [
      "describe.if(1)",
      "describe.skipIf(0)",
      'describe.if("x")',
      'describe.skipIf("")',
      "describe.skipIf(null)",
      "describe.skipIf()",
      "describe.if(1 as any)",
    ];
    const source = forms.map((form, index) => `${form}("control 0.${index + 1}: x", () => ${TEST});`).join("\n");

    expect(await read(source)).toEqual({
      declarations: forms.map((_, index) => ({
        file: "tests/unit/x.test.ts",
        line: index + 1,
        ids: [`0.${index + 1}`],
        title: `control 0.${index + 1}: x`,
      })),
      refusals: [],
    });
  });

  test("refuses a declaring describe whose only test is on a literal condition that skips it", async () => {
    expect(await read(`describe("control 0.2: x", () => {\n  it.if(0)("t", () => {});\n});`)).toEqual({
      declarations: [],
      refusals: [
        {
          file: "tests/unit/x.test.ts",
          line: 1,
          reason:
            "describe declares a control but registers no test: declare it on the describe whose tests verify the control",
        },
      ],
    });
  });

  for (const [what, body] of [
    ["only a hook", "beforeEach(() => {});"],
    ["only test.skip", 'test.skip("t", () => {});'],
    ["only test.todo", 'test.todo("t");'],
    ["only it.skipIf(true)", 'it.skipIf(true)("t", () => {});'],
    ["only test.if(false)", 'test.if(false)("t", () => {});'],
    ["its tests only under a nested describe.skip", 'describe.skip("parked", () => {\n    test("t", () => {});\n  });'],
    [
      "its tests only under a nested describe.skipIf(true)",
      'describe.skipIf(true)("parked", () => {\n    test("t", () => {});\n  });',
    ],
    [
      "its tests only under a nested Playwright test.describe.skip",
      'test.describe.skip("parked", () => {\n    test("t", () => {});\n  });',
    ],
    ["only Playwright's test.beforeEach", "test.beforeEach(async () => {});"],
    ["only Playwright's test.use", 'test.use({ locale: "en" });'],
    ["only Playwright's test.describe.configure", 'test.describe.configure({ mode: "serial" });'],
    ["only an empty nested test.describe", 'test.describe("inner", () => {});'],
  ]) {
    test(`refuses a declaring describe that holds ${what}, since no test of it runs`, async () => {
      expect(await read(`describe("control 0.2: x", () => {\n  ${body}\n});`)).toEqual({
        declarations: [],
        refusals: [
          {
            file: "tests/unit/x.test.ts",
            line: 1,
            reason:
              "describe declares a control but registers no test: declare it on the describe whose tests verify the control",
          },
        ],
      });
    });
  }

  test("counts a test bare or followed by .each(), .skipIf(), .if(), .concurrent or .failing, under every holding describe form", async () => {
    const source = [
      `describe("control 0.1: each", () => {\n  test.each([1])("t %d", () => {});\n});`,
      `describe("control 0.2: skipIf", () => {\n  it.skipIf(process.platform === "win32")("t", () => {});\n});`,
      `describe("control 0.3: if", () => {\n  test.if(true)("t", () => {});\n});`,
      `describe("control 0.4: concurrent", () => {\n  test.concurrent("t", async () => {});\n});`,
      `describe("control 0.5: failing", () => {\n  it.failing("t", () => {});\n});`,
      `describe("control 0.6: nested", () => {\n  describe.skipIf(false)("inner", () => {\n    ${TEST};\n  });\n});`,
      `describe("control 0.7: table", () => {\n  describe.each([1])("row %d", () => {\n    ${TEST};\n  });\n});`,
      `describe("control 0.8: playwright", () => {\n  test.describe("inner", () => {\n    ${TEST};\n  });\n});`,
      `describe("control 0.9: if", () => {\n  describe.if(true)("inner", () => {\n    ${TEST};\n  });\n});`,
    ].join("\n");

    expect(await read(source)).toEqual({
      declarations: ["0.1", "0.2", "0.3", "0.4", "0.5", "0.6", "0.7", "0.8", "0.9"].map((id) => {
        const line = source.split("\n").findIndex((text) => text.includes(`"control ${id}: `));
        return {
          file: "tests/unit/x.test.ts",
          line: line + 1,
          ids: [id],
          title: source.split("\n")[line].split('"')[1],
        };
      }),
      refusals: [],
    });
  });
});

/** The declarations of the clean page: each row's security test declares that row. */
const CLEAN_DECLARATIONS = CONTROL_IDS.map((id) => ({
  file: `tests/security/c-${id}.test.ts`,
  line: 3,
  ids: [id],
  title: `control ${id}: x`,
}));

function runDeclarations(overrides: Record<string, unknown> = {}) {
  return checkDeclarations({
    posture: page(cleanRows()),
    declarations: CLEAN_DECLARATIONS,
    refusals: [],
    discoveredTests: DISCOVERED_TESTS,
    playwrightConfig: PLAYWRIGHT_CONFIG,
    securityTestFiles: CLEAN_SECURITY_TESTS,
    sdkEvidence: {},
    engineLayout: LAYOUT,
    ...overrides,
  });
}

/** The clean declarations with control `id`'s replaced by `replacement`. */
function declarationsWith(id: string, ...replacement: { file: string; line: number; ids: string[]; title: string }[]) {
  return [...CLEAN_DECLARATIONS.filter((d) => d.ids[0] !== id), ...replacement];
}

describe("checkDeclarations", () => {
  test("a page and declarations in sync produce no violations", () => {
    expect(runDeclarations()).toEqual([]);
  });

  test("a declaration in a file the page's rows never named counts, since the page links no test", () => {
    const declarations = [
      ...CLEAN_DECLARATIONS,
      {
        file: "tests/unit/a.test.tsx",
        line: 8,
        ids: ["0.1"],
        title: "control 0.1: x",
      },
    ];

    expect(runDeclarations({ declarations })).toEqual([]);
  });

  test("FORM: a refusal readDeclarations made is reported by file and line", () => {
    expect(
      runDeclarations({ refusals: [{ file: "tests/unit/a.test.tsx", line: 7, reason: "test declares a control" }] }),
    ).toEqual(["tests/unit/a.test.tsx:7: test declares a control"]);
  });

  test("FORM: a declaration in a helper or a disabled file is refused, as no runner executes it", () => {
    const violations = runDeclarations({
      declarations: [
        ...CLEAN_DECLARATIONS,
        { file: "tests/helpers/x.ts", line: 4, ids: ["0.1"], title: "control 0.1: x" },
        { file: "tests/unit/a.test.ts.disabled", line: 5, ids: ["0.2"], title: "control 0.2: x" },
      ],
    });

    expect(violations).toEqual([
      "tests/helpers/x.ts:4: declares control 0.1 in a file no runner executes (not collected by tests/run-tests.ts)",
      "tests/unit/a.test.ts.disabled:5: declares control 0.2 in a file no runner executes (not collected by tests/run-tests.ts)",
    ]);
  });

  test("NAME: a declaration of an id that is no row is refused, and a retired id is refused as retired", () => {
    const violations = runDeclarations({
      declarations: [
        ...CLEAN_DECLARATIONS,
        { file: "tests/unit/a.test.tsx", line: 9, ids: ["9.9"], title: "control 9.9: x" },
        { file: "tests/unit/a.test.tsx", line: 12, ids: ["3.9"], title: "control 3.9: x" },
      ],
    });

    expect(violations).toEqual([
      `tests/unit/a.test.tsx:9: declares control 9.9, which is no row of ${POSTURE}`,
      `tests/unit/a.test.tsx:12: declares control 3.9, a retired id of ${POSTURE}`,
    ]);
  });

  test("NAME: the retired ids are the page's own 'Retired ids:' line", () => {
    const declarations = [
      ...CLEAN_DECLARATIONS,
      {
        file: "tests/unit/a.test.tsx",
        line: 4,
        ids: ["3.51"],
        title: "control 3.51: x",
      },
    ];

    expect(
      runDeclarations({
        posture: page(cleanRows(), [...RETIRED, "3.51"]),
        declarations,
      }),
    ).toEqual([`tests/unit/a.test.tsx:4: declares control 3.51, a retired id of ${POSTURE}`]);
  });

  test("RUN: an Implemented or Partial row no executed test declares is refused", () => {
    const rows = cleanRows();
    rows[1] = row("0.2", "Partial");

    const violations = runDeclarations({
      posture: page(rows),
      declarations: declarationsWith("0.2"),
      securityTestFiles: CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-0.2.test.ts"),
    });

    expect(violations).toEqual([`${POSTURE}: control 0.2 claims 'Partial' but no executed test declares it`]);
  });

  test("RUN: a row whose only declaration is in a file the runner does not collect is refused", () => {
    const discoveredTests = new Set([...DISCOVERED_TESTS].filter((f) => f !== "tests/security/c-0.1.test.ts"));

    expect(runDeclarations({ discoveredTests })).toEqual([
      "tests/security/c-0.1.test.ts:3: declares control 0.1 in a file no runner executes (not collected by tests/run-tests.ts)",
      `${POSTURE}: control 0.1 claims 'Implemented' but no executed test declares it`,
    ]);
  });

  test("RUN: an e2e declaration counts only while playwright's testDir is the e2e directory", () => {
    const declarations = declarationsWith("1.1", {
      file: "e2e/security-headers.spec.ts",
      line: 37,
      ids: ["1.1"],
      title: "control 1.1: x",
    });
    const securityTestFiles = CLEAN_SECURITY_TESTS.filter((f) => f !== "tests/security/c-1.1.test.ts");
    const moved = 'export default defineConfig({ testDir: "./other" });';

    expect(runDeclarations({ declarations, securityTestFiles })).toEqual([]);
    expect(
      runDeclarations({
        declarations,
        securityTestFiles,
        playwrightConfig: moved,
      }),
    ).toContain(`${POSTURE}: control 1.1 claims 'Implemented' but no executed test declares it`);
  });

  test("ACCOUNT: a tests/security file that declares no control is refused", () => {
    expect(
      runDeclarations({
        securityTestFiles: [...CLEAN_SECURITY_TESTS, "tests/security/orphan.test.ts"],
      }),
    ).toEqual([
      `${POSTURE}: tests/security/orphan.test.ts declares no control - declare the row it verifies or delete the test`,
    ]);
  });

  test("CLAIM: a 'Not implemented' row a test declares is refused", () => {
    const rows = cleanRows();
    rows[0] = row("0.1", "Not implemented");

    expect(runDeclarations({ posture: page(rows) })).toEqual([
      `${POSTURE}: control 0.1 is 'Not implemented' but tests/security/c-0.1.test.ts:3 declares it - raise its status or drop the declaration`,
    ]);
  });

  test("a page with no control table leaves the declarations to checkPosture's refusal", () => {
    expect(runDeclarations({ posture: "# Security Controls\n" })).toEqual([]);
  });

  describe("SDK", () => {
    const TAG = "@libredb/provider-sdk@0.2.0";
    const PINNED_TEST = `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/tests/net/tls.test.ts`;

    test("an entry that names a row and pinned SDK tests is clean, and the page links none of them", () => {
      expect(runDeclarations({ sdkEvidence: { "0.1": [PINNED_TEST] } })).toEqual([]);
    });

    for (const [what, url] of [
      ["a branch name", "https://github.com/libredb/libredb-studio-plugins/blob/main/sdk/tests/net/tls.test.ts"],
      ["an SDK source file", `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/src/net/tls.ts`],
      ["a query", `https://github.com/libredb/libredb-studio-plugins/blob/${TAG}/sdk/tests/net/tls.test.ts?plain=1`],
    ]) {
      test(`an entry naming ${what} is refused`, () => {
        expect(runDeclarations({ sdkEvidence: { "0.1": [url] } })).toEqual([
          `scripts/security-check.mjs: SDK_EVIDENCE for control 0.1 names ${url}, which is not a test under sdk/tests/ of the plugins repository at a release tag of the SDK`,
        ]);
      });
    }

    test("an entry naming no row is refused", () => {
      expect(runDeclarations({ sdkEvidence: { "9.9": [PINNED_TEST] } })).toEqual([
        `scripts/security-check.mjs: SDK_EVIDENCE names control 9.9, which is no row of ${POSTURE}`,
      ]);
    });

    test("the provider SDK's tests do not stand in for a declaration: RUN still asks for an executed one", () => {
      expect(
        runDeclarations({
          declarations: declarationsWith("0.1"),
          sdkEvidence: { "0.1": [PINNED_TEST] },
        }),
      ).toContain(`${POSTURE}: control 0.1 claims 'Implemented' but no executed test declares it`);
    });

    test("the shipped SDK_EVIDENCE names only SDK tests at the version package.json pins", () => {
      const urls = Object.values(SDK_EVIDENCE).flat();
      const pin: string = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../../package.json"), "utf8"))
        .dependencies["@libredb/provider-sdk"];

      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url).toContain(`/blob/@libredb/provider-sdk@${pin}/sdk/tests/`);
    });
  });
});

describe("formatListing", () => {
  test("prints the rows in id order, each with its declarations' file:line and title, then its SDK tests", () => {
    const posture = page([
      row("1.10", "Implemented", "x"),
      row("1.2", "Partial", "x"),
      row("0.1", "Not implemented", "-"),
    ]);
    const declarations = [
      { file: "tests/unit/b.test.ts", line: 9, ids: ["1.2", "1.10"], title: "control 1.2, 1.10: both" },
      { file: "tests/unit/a.test.ts", line: 4, ids: ["1.10"], title: "control 1.10: one" },
    ];
    const tag = "@libredb/provider-sdk@0.2.0";
    const sdk = `https://github.com/libredb/libredb-studio-plugins/blob/${tag}/sdk/tests/a.test.ts`;

    expect(formatListing({ posture, declarations, sdkEvidence: { "1.2": [sdk] } })).toEqual(
      [
        "0.1  Not implemented",
        "1.2  Partial",
        "  tests/unit/b.test.ts:9  control 1.2, 1.10: both",
        `  ${sdk}  (the provider SDK's test)`,
        "1.10  Implemented",
        "  tests/unit/a.test.ts:4  control 1.10: one",
        "  tests/unit/b.test.ts:9  control 1.2, 1.10: both",
        "",
      ].join("\n"),
    );
  });
});

describe("runCheck", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** The fixture's one security test, which declares every row in one title. */
  const ALL = "tests/security/all.test.ts";
  /** A test file the fixture's runner runs and that declares nothing unless a case gives it text. */
  const EXTRA = "tests/unit/extra.test.ts";

  /**
   * A repository the checker runs in, `files` added to it, each tracked by git: a page whose every row is Implemented,
   * `ALL` declaring every row, a runner whose `--list` answers `ALL` and `EXTRA`, a playwright config and a bundled
   * list naming no package.
   */
  function fixture(files: Record<string, string> = {}): string {
    const root = mkdtempSync(path.join(tmpdir(), "security-check-cli-"));
    roots.push(root);
    const tree: Record<string, string> = {
      ...plantedBundledList([]),
      [POSTURE]: page(cleanRows()),
      "playwright.config.ts": PLAYWRIGHT_CONFIG,
      "tests/run-tests.ts": `if (process.argv.includes("--list")) console.log(${JSON.stringify(`${ALL}\n${EXTRA}`)});\n`,
      [ALL]: `describe("control ${CONTROL_IDS.join(", ")}: all", () => {\n  test("t", () => {});\n});\n`,
      ...files,
    };
    for (const [file, text] of Object.entries(tree)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    execFileSync("git", ["add", "--all"], { cwd: root });
    return root;
  }

  /** A file that declares control 0.1 on a describe holding a test. */
  const DECLARES = 'describe("control 0.1: x", () => {\n  test("t", () => {});\n});\n';
  /** A file that declares the retired control 3.9 on a describe holding a test. */
  const DECLARES_RETIRED = 'describe("control 3.9: x", () => {\n  test("t", () => {});\n});\n';

  test("a repository in sync passes, read from the files git tracks", async () => {
    expect(await runCheck(fixture(), [])).toEqual({
      status: 0,
      stdout: `OK: ${CONTROL_IDS.length} controls, 1 declarations in 1 test files, 1 security tests accounted for\n`,
      stderr: "",
    });
  });

  test("a declaration of a retired id fails the run", async () => {
    const result = await runCheck(fixture({ [EXTRA]: DECLARES_RETIRED }), []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`ERROR: ${EXTRA}:1: declares control 3.9, a retired id of ${POSTURE}\n`);
  });

  test("a page with no 'Retired ids:' line fails the run", async () => {
    const result = await runCheck(fixture({ [POSTURE]: page(cleanRows(), null) }), []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`ERROR: ${POSTURE}: no 'Retired ids:' line`);
  });

  test("a repository without the page is refused by name", async () => {
    const root = fixture();
    rmSync(path.join(root, POSTURE));

    expect(await runCheck(root, [])).toEqual({
      status: 1,
      stdout: "",
      stderr: `ERROR: ${POSTURE} not found in ${root}\n`,
    });
  });

  test("a refusal of the reader fails the run", async () => {
    const result = await runCheck(fixture({ [EXTRA]: 'test("control 0.1: x", () => {});\n' }), []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`ERROR: ${EXTRA}:1: test declares a control: declare it on a describe\n`);
  });

  test("a declaration with substitutions or spelled with escapes is read and refused, whatever the file's text holds", async () => {
    const result = await runCheck(
      fixture({
        "tests/unit/substituted.test.ts": "describe(`control ${id}: x`, () => {});\n",
        "tests/unit/escaped.test.ts": 'describe("\\u0043ontrol 0.1: x", () => {});\n',
      }),
      [],
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "ERROR: tests/unit/substituted.test.ts:1: a declaration whose title has substitutions cannot be read without running it\n",
    );
    expect(result.stderr).toContain(
      "ERROR: tests/unit/escaped.test.ts:1: malformed declaration 'Control 0.1: x': expected 'control <id>, <id>: <text>' with ids ascending\n",
    );
  });

  test("a declaration that spells Control in upper case with no escape is read and refused", async () => {
    const result = await runCheck(
      fixture({ [EXTRA]: 'describe("Control 0.1: x", () => {\n  test("t", () => {});\n});\n' }),
      [],
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `ERROR: ${EXTRA}:1: malformed declaration 'Control 0.1: x': expected 'control <id>, <id>: <text>' with ids ascending\n`,
    );
  });

  test(
    "the CLI run on --root of a repository out of sync exits 1 and writes the violation to stderr",
    () => {
      const result = Bun.spawnSync(["node", SCRIPT, "--root", fixture({ [EXTRA]: DECLARES_RETIRED })]);

      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toContain(
        `ERROR: ${EXTRA}:1: declares control 3.9, a retired id of ${POSTURE}\n`,
      );
    },
    CLI_TIMEOUT,
  );

  test("a helper, a disabled test and a script of any suffix or case are read, so their declarations are refused", async () => {
    const files = [
      "tests/helpers/suite.ts",
      "tests/unit/a.test.ts.bak2",
      "tests/unit/b.test.ts.DISABLED",
      "tests/unit/C.TEST.TS",
    ];
    const result = await runCheck(fixture(Object.fromEntries(files.map((file) => [file, DECLARES]))), []);

    expect(result.status).toBe(1);
    for (const file of files) {
      expect(result.stderr).toContain(
        `ERROR: ${file}:1: declares control 0.1 in a file no runner executes (not collected by tests/run-tests.ts)\n`,
      );
    }
  });

  test("a tracked file missing from the working tree is named, not thrown", async () => {
    const root = fixture({ [EXTRA]: DECLARES });
    rmSync(path.join(root, EXTRA));

    const result = await runCheck(root, []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `ERROR: ${EXTRA}: tracked by git but missing from the working tree - restore it, or remove it with git rm\n`,
    );
  });

  test("--list prints the listing and still fails the run on a violation", async () => {
    const result = await runCheck(fixture({ [EXTRA]: 'test("control 0.1: x", () => {});\n' }), ["--list"]);

    expect(result.status).toBe(1);
    expect(result.stdout).toStartWith(`0.1  Implemented\n  ${ALL}:1  control 0.1, `);
    expect(result.stderr).toContain(`ERROR: ${EXTRA}:1: test declares a control: declare it on a describe\n`);
  });
});

describe("control 3.3: security-check CLI", () => {
  // This verifies control 3.3 ("This page is checked against the repository on every build"):
  // every other test above proves the RULES are right against synthetic fixtures, but 3.3 is a
  // claim about docs/SECURITY_CONTROLS.md itself, and only running the checker against the actual
  // repository proves that claim.
  test(
    "passes against the real docs/SECURITY_CONTROLS.md and the real repository",
    () => {
      const result = Bun.spawnSync(["node", SCRIPT]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toMatch(
        /^OK: 68 controls, \d+ declarations in \d+ test files, \d+ security tests accounted for$/m,
      );
    },
    CLI_TIMEOUT,
  );

  test(
    "--list prints every row with its declarations, then runs the checks with the same exit status",
    () => {
      const result = Bun.spawnSync(["node", SCRIPT, "--list"]);
      const stdout = result.stdout.toString();

      expect(result.exitCode).toBe(0);
      expect(stdout).toMatch(/^3\.3 {2}Implemented\n {2}tests\/unit\/security-check\.test\.ts:\d+ {2}control 3\.3: /m);
      expect(stdout).toMatch(/^OK: 68 controls, /m);
    },
    CLI_TIMEOUT,
  );
});

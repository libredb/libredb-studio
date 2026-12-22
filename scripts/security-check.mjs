#!/usr/bin/env node
/**
 * Drift guard for docs/SECURITY_CONTROLS.md, the page that states Studio's security controls.
 *
 * The programme design specified "assert that each linked file exists". That is not enough, and
 * Phase 2 is the evidence: its digest-pinning guard - protecting the one scanner allowed to block a
 * merge - inspected a single physical line and stayed green against the exact downgrade it existed
 * to catch. #502 fixed the same shape on the route-guard allowlist. A check that
 * cannot fail is worse than no check, because it is believed.
 *
 * The page states each control as a row, `ID | Control | Status`, and links no evidence: a test declares the controls
 * it verifies in the title of a describe, `describe("control 1.1, 3.2: ...")`, read by `readDeclarations` from the
 * syntax tree and never by running it. `--list` prints each row with the declarations of it. The checks, each of which
 * a deliberate sabotage turns red:
 *
 *   TABLE    the control table is the one whose header is exactly `ID | Control | Status`, no cell of it holds a link of
 *            a form `CELL_LINKS` names, and no line of the page has the shape of a link reference definition
 *            (`LINK_DEFINITION`), at the top level or in a list item or blockquote, which would make a `[text]` in a
 *            cell a link, and a cell holds no character reference (`CHARACTER_REFERENCE`); the forms are the ones
 *            measured on GitHub, not every way to write a link, and they refuse some text GitHub renders as prose,
 *            which is written in a code span instead, or as the character itself for a reference
 *   CLAIM    a status is one of Implemented, Partial and Not implemented, and no test declares a Not implemented row
 *   COVER    the page has a `Retired ids:` line and at least one row, every id is `<group>.<number>` with no leading
 *            zero, and in each group the ids from 1 to the highest are exactly the rows and the retired ids, so a row
 *            deleted from the middle of a group without retiring its id is a gap; deleting a group's highest row leaves
 *            no gap, NAME refuses each declaration of it that is left, and a highest row deleted together with every
 *            declaration of it is not caught
 *   UNIQUE   no id appears twice among the rows and the retired ids together
 *   FORM     a declaration sits on an admitted describe form that runs, in a file a runner executes (`isExecuted`): a
 *            `describe.skipIf` or `describe.if` whose literal condition skips it (`neverRuns`), as the declaring
 *            describe or around it, is refused
 *   NAME     a declaration names a row; a retired id and an unknown one are refused
 *   RUN      every Implemented or Partial row is declared by a test a runner executes
 *   ACCOUNT  every tests/security/*.test.ts(x) file declares a control
 *   ENGINE   no declaration sits in an engine's own test (`engineOwner`), and no link of the page's prose points at an
 *            engine's file: the page states Studio's controls, and an engine's own control is stated and tested with its
 *            provider, so moving an engine's files never edits the page
 *   SDK      every `SDK_EVIDENCE` entry names a row and only tests of the provider SDK at a release tag
 *
 * NOT checked, deliberately and stated on the page itself: whether a declaring test actually
 * exercises the control it declares. No script can decide that honestly. Nor does ENGINE
 * read what a declaring file exercises: it reads where the file lives, so a test at a core path that
 * drives one engine is not refused by it.
 *
 * Pure functions below are unit tested in tests/unit/security-check.test.ts.
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/ast";
import { withSyntaxParser } from "./typescript-syntax.mts";
import { bundledPackages } from "./bundled-set.mjs";

const POSTURE = "docs/SECURITY_CONTROLS.md";
const TEST_RUNNER = "tests/run-tests.ts";
const PLAYWRIGHT_CONFIG = "playwright.config.ts";
const SECURITY_TEST_DIR = "tests/security";
const ENGINE_DECLARATIONS = "src/lib/db/engine-declarations";
const GRANT_REGISTER = "src/lib/grant-register/register.json";

/** The header that identifies the control table, matched structurally rather than by heading text. */
const CONTROL_HEADER = ["ID", "Control", "Status"];

/** The line that lists the ids the page retired, never reused: `Retired ids: 3.9, 3.10.` */
const RETIRED_LINE = /^Retired ids: (.*?)\.?$/;

/** A control id: a group, a dot and a number within the group. */
const CONTROL_ID = /^(\d+)\.(\d+)$/;

/**
 * The forms of link a table cell is refused for, read outside its code spans: an inline link `[text](target)`, a
 * reference-style link `[text][ref]` or `[text][]`, an autolink `<scheme:...>` with no blank in it, an email autolink
 * `<name@host>`, an HTML anchor `<a ...>`, and the addresses GitHub links on its own: a bare `http://` or `https://`
 * URL, a bare `www.` address and a bare email address. A shortcut reference `[text]` is a link only when the page
 * defines it, so `LINK_DEFINITION` refuses the definition instead. `<host: port>` is prose, as GitHub renders it.
 *
 * GitHub drops a backslash before an ASCII punctuation character and decodes a character reference before it looks
 * for an address, so `www\.example.com` and `&#119;ww.example.com` are links. The patterns are read with each such
 * backslash removed, and a character reference (`CHARACTER_REFERENCE`) is refused in a cell on its own: a cell writes
 * the character itself, since a code span would show the reference's source. A pipe is written `\|` in a cell, in a code
 * span too, as GitHub reads it (`cells`).
 *
 * These are the forms measured on GitHub with `gh api markdown -f mode=markdown`, not every way GitHub can be made to
 * link a cell. The patterns are wider than GitHub's rule on purpose, so the check fails closed: they also refuse, for
 * example, a bare address ending in a digit (`provider-sdk@0.7.0`, `admin@10.0.0.5`), `<user@host:22>`,
 * `<user@host_name>`, an autolink of a scheme GitHub does not link (`<host:port>`, `<localhost:8080>`) and an escaped
 * link syntax (`\[text\]\(x\)`). A code span is the way to put such text in a cell.
 */
const CELL_LINKS = [
  /\]\(/,
  /\]\[/,
  /<[a-z][a-z0-9+.-]{1,31}:[^\s<>]*>/i,
  /<[\w.!#$%&'*+/=?^`{|}~-]+@[^\s<>]+>/,
  /<a[\s>]/i,
  /https?:\/\//i,
  /(?<![a-z0-9])www\./i,
  // Starting only where a run of the name's characters starts keeps the pattern linear on a long run of them.
  /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/,
];

/**
 * A link reference definition, `[label]: destination`, with or without a blank after the colon, at any indentation
 * and behind any run of blockquote and list item markers, with an escaped character allowed in its label, a bracket
 * or a line separator included: GitHub links a `[label]` anywhere on the page to it, a cell of the control table
 * included, wherever the definition stands. A task list item `- [x] done` and an alert `> [!NOTE]` have no colon after
 * the bracket and are not refused, nor is a `[text]: ` in the middle of a line.
 *
 * A list marker is one only with a blank or a tab after it, so `- **[Deferred]:** text` and `-[label]: url` are not
 * refused; a blockquote marker needs none.
 *
 * The shapes are the ones measured on GitHub with `gh api markdown -f mode=markdown`, not every way to write a
 * definition: it reads one line at a time, so a label broken across two lines is not read. It is wider than GitHub's
 * rule on purpose: the line shape is refused, for example, inside a fenced code block, an HTML comment or a
 * paragraph's continuation, and with no destination. In prose such text is written in a code span; in a code block
 * the line is reworded.
 */
const LINK_DEFINITION = /^[ \t]*(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*\[(?:\\.|[^\]\\])+\]:/s;

/**
 * A decimal, hexadecimal or named character reference, which GitHub decodes before it looks for a link. A numeric one
 * is read with any number of digits: GitHub decodes up to eight, leading zeros included.
 */
const CHARACTER_REFERENCE = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]{1,31});/i;

/**
 * What starts an HTML tag, a comment, a processing instruction, a declaration or an autolink: a `<` before a letter, `/`,
 * `!` or `?`, or before any other character an email autolink's local part can start with, a digit included.
 */
const HTML_START = /<[a-z0-9.!#$%&'*+/=?^_`{|}~-]/gi;

/**
 * A table cell's text outside its code spans, where a URL or a character reference is text, with one blank where each
 * span stood, so the text on its two sides is not joined. A code span opens on a run of backticks, whose first backtick
 * is text when an odd number of backslashes stands before it, and closes on the next run of exactly the opening's
 * length, a backslash before it or not, and a run that no such run follows is text, as GitHub reads one.
 *
 * GitHub reads an HTML tag, a comment or an autolink, an email autolink included, that starts before a backtick first,
 * so a backtick inside it opens no span. Where one ends is not read here: from the first `<` outside a span that
 * `HTML_START` names, the rest of the cell is text. That is wider than GitHub's rule on purpose, so the check fails closed:
 * an address in a code span after `<b>` or `x <y` is refused.
 *
 * Each run's closing run is looked up by its length, and the next `HTML_START` by its position, never searched for, so
 * a cell is read in linear time.
 */
function outsideCodeSpans(cell) {
  const runs = [...cell.matchAll(/`+/g)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
  /** The indexes of the runs of each length, in order, and how far each list's lookup has advanced. */
  const byLength = new Map();
  runs.forEach(({ start, end }, index) => {
    const list = byLength.get(end - start) ?? [];
    list.push(index);
    byLength.set(end - start, list);
  });
  const advanced = new Map();
  /** The first run of `length` backticks after the run at `index`, or undefined when none follows. */
  const closing = (length, index) => {
    const list = byLength.get(length) ?? [];
    let at = advanced.get(length) ?? 0;
    while (at < list.length && list[at] <= index) at += 1;
    advanced.set(length, at);
    return list[at];
  };
  const htmlStarts = [...cell.matchAll(HTML_START)].map((match) => match.index);
  let nextHtml = 0;
  let prose = "";
  let from = 0;
  for (let index = 0; index < runs.length; index += 1) {
    const { start, end } = runs[index];
    while (nextHtml < htmlStarts.length && htmlStarts[nextHtml] < from) nextHtml += 1;
    if (nextHtml < htmlStarts.length && htmlStarts[nextHtml] < start) break;
    let backslashes = 0;
    while (start - backslashes > from && cell[start - backslashes - 1] === "\\") backslashes += 1;
    const escaped = backslashes % 2;
    const close = end - start > escaped ? closing(end - start - escaped, index) : undefined;
    if (close !== undefined) {
      prose += `${cell.slice(from, start + escaped)} `;
      from = runs[close].end;
      index = close;
    }
  }
  return prose + cell.slice(from);
}

/**
 * Whether a table cell's text outside its code spans (`outsideCodeSpans`) holds a link, read with the backslash before
 * each ASCII punctuation character removed.
 */
function holdsLink(prose) {
  const unescaped = prose.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return CELL_LINKS.some((pattern) => pattern.test(unescaped));
}

export const STATUSES = new Set(["Implemented", "Partial", "Not implemented"]);

/** Reads a JSON file of the layout, refusing by name a file that is not JSON. */
function readLayoutJson(root, file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  } catch (error) {
    throw new Error(`${file}: not readable as JSON (${error.message})`, { cause: error });
  }
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Which paths of this repository are an engine's own, read from the repository's own data at run
 * time, so this script names no engine:
 *
 * - `engineIds`: every `engines[].id` of the manifest of every package the bundled set lists, read through
 *   `bundledPackages` (scripts/bundled-set.mjs), the one reader of the bundled list;
 * - `singleEngineLanguages`: every `grants.statementLanguage` the grant register grants to exactly
 *   one engine.
 *
 * A bundled list the bundled set refuses is thrown with its refusal, and a manifest that is not JSON
 * or has no `engines` array of string ids is refused with an Error naming the file, so the engine ids
 * are never read as empty. The register reads as empty where it does not exist. A register that exists
 * but does not have the shape read here is refused with an Error naming the file, so the check never
 * passes on data it could not read.
 */
export function readEngineLayout(root) {
  const engineIds = new Set();
  const singleEngineLanguages = new Set();

  for (const { manifestFile } of bundledPackages(root)) {
    const file = path.relative(root, manifestFile).split(path.sep).join("/");
    const manifest = readLayoutJson(root, file);
    const engines = isObject(manifest) ? manifest.engines : undefined;
    if (!Array.isArray(engines) || !engines.every((engine) => isObject(engine) && typeof engine.id === "string")) {
      throw new Error(`${file}: expected an engines array whose every entry has a string id`);
    }
    for (const { id } of engines) engineIds.add(id);
  }

  if (fs.existsSync(path.join(root, GRANT_REGISTER))) {
    const register = readLayoutJson(root, GRANT_REGISTER);
    const shaped = (row) =>
      isObject(row) &&
      typeof row.engine === "string" &&
      isObject(row.grants) &&
      (row.grants.statementLanguage === undefined ||
        row.grants.statementLanguage === null ||
        typeof row.grants.statementLanguage === "string");
    if (!Array.isArray(register) || !register.every(shaped)) {
      throw new Error(
        `${GRANT_REGISTER}: expected an array of rows with a string engine and a grants object whose statementLanguage is a string, null or absent`,
      );
    }
    const speakers = new Map();
    for (const { engine, grants } of register) {
      if (typeof grants.statementLanguage !== "string") continue;
      const engines = speakers.get(grants.statementLanguage) ?? new Set();
      engines.add(engine);
      speakers.set(grants.statementLanguage, engines);
    }
    for (const [language, engines] of speakers) if (engines.size === 1) singleEngineLanguages.add(language);
  }

  return { engineIds, singleEngineLanguages };
}

/**
 * Which rule makes a repository-relative path an engine's own, or null when it is Studio's. The rules,
 * over the layout `readEngineLayout` reads:
 *
 * - an engine declaration: `src/lib/db/engine-declarations`;
 * - an engine's agent overlay: `src/lib/agent/languages/<language>/engines`;
 * - a module of a statement language one engine alone speaks: `src/lib/languages/<language>`,
 *   `src/lib/agent/languages/<language>` or the file `src/lib/db/operations/<language>-admission.ts`;
 * - a test in an engine's test tree: `tests/unit/db/<name>`, or the file `tests/integration/db/<name>-<rest>`,
 *   where `<name>` is an engine id.
 *
 * Each directory rule matches the directory itself, with or without a trailing slash, and every path
 * under it, so a link to an engine's directory is refused as a link to one of its files is.
 * Every other path is Studio's, a core file whose name only contains an engine's word included.
 */
export function engineOwner(target, layout) {
  const within = (dir) => target === dir || target.startsWith(`${dir}/`);
  if (within(ENGINE_DECLARATIONS)) return "an engine declaration";
  if (/^src\/lib\/agent\/languages\/[^/]+\/engines(\/|$)/.test(target)) return "an engine's agent overlay";
  const language =
    /^src\/lib\/(?:agent\/)?languages\/([^/]+)(\/|$)/.exec(target)?.[1] ??
    /^src\/lib\/db\/operations\/([^/]+)-admission\.ts$/.exec(target)?.[1];
  if (language !== undefined && layout.singleEngineLanguages.has(language)) {
    return "a module of a statement language one engine alone speaks";
  }
  const names = [...layout.engineIds];
  const unitTree = /^tests\/unit\/db\/([^/]+)(\/|$)/.exec(target)?.[1];
  if (unitTree !== undefined && names.includes(unitTree)) return "a test in an engine's test tree";
  const integration = /^tests\/integration\/db\/([^/]+)$/.exec(target)?.[1];
  if (integration !== undefined && names.some((name) => integration.startsWith(`${name}-`))) {
    return "a test in an engine's test tree";
  }
  return null;
}

/**
 * Every relative link in a piece of the page's text, each target resolved against docs/ to a
 * repository-relative path with its fragment and any trailing slash dropped. An absolute URL and a link
 * to a fragment of the page itself name no file and are skipped.
 */
function pageLinks(text) {
  const targets = [];
  for (const match of text.matchAll(/\]\(([^)\s]+)[^)]*\)/g)) {
    const target = match[1].replace(/#.*$/, "");
    if (target === "" || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    targets.push(path.posix.normalize(path.posix.join(path.posix.dirname(POSTURE), target)).replace(/\/$/, ""));
  }
  return targets;
}

/**
 * Every relative link of the page outside the control table's rows, as { line, target } (`pageLinks`).
 * A link in a row is refused by TABLE, so a row is skipped here and no link is reported twice.
 */
function proseLinks(markdown) {
  const links = [];
  pageLines(markdown).forEach((text, index) => {
    if (/^\|\s*\d+\.\d+\s*\|/.test(text)) return;
    for (const target of pageLinks(text)) links.push({ line: index + 1, target });
  });
  return links;
}

/**
 * Every test file `bun run test` runs, asked of the runner itself.
 *
 * This used to be a hardcoded directory list plus a grep of the component runner
 * script, which drifted twice: the list omitted `tests/evals`, and a file could sit
 * in `tests/isolated/` without being named by any group. The runner's own discovery
 * rule is the repository's definition of "this test runs", so the gate asks it.
 * Returned as `{ files }`, or `{ error }` when the runner could not answer.
 */
function discoveredTestFiles(root) {
  // Windows installs bun either as `bun.exe` (the setup action) or as a `bun.cmd`
  // npm shim. A shell-less spawn resolves the first and not the second: libuv's
  // path search appends only `.com` and `.exe` to an extension-less name, never
  // `.cmd`. That is why CI's windows-latest leg is green without this branch, and
  // why a developer whose bun came from npm sees the gate fail before it runs a
  // single control. The shell is enabled on win32 so PATHEXT resolves either one,
  // and the name stays `bun`. The command and its arguments are fixed string
  // literals, so the shell expands nothing attacker-controlled. A single command
  // string avoids Node's DEP0190 warning, which fires when `shell: true` is
  // combined with an args array.
  const onWindows = process.platform === "win32";
  const listed = onWindows
    ? spawnSync(`bun ${TEST_RUNNER} --list`, { cwd: root, encoding: "utf8", shell: true })
    : spawnSync("bun", [TEST_RUNNER, "--list"], { cwd: root, encoding: "utf8" });
  if (listed.status !== 0) {
    return { error: `could not ask ${TEST_RUNNER} what it runs: ${listed.stderr || listed.error}` };
  }
  return {
    files: new Set(
      listed.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  };
}

/**
 * The page's lines as GitHub reads them: a leading byte order mark dropped, and a line ended by a line feed, a carriage
 * return or the two together, so each reader of the page numbers its lines alike.
 */
function pageLines(markdown) {
  return markdown.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
}

/**
 * Splits a markdown row into trimmed cells, dropping the leading and trailing empties. A pipe with a backslash before it
 * is a pipe in its cell, in a code span too, and that backslash is dropped, as GitHub reads a table.
 */
function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replaceAll("\\|", "|").trim());
}

/**
 * Returns every markdown table as { header, rows }. A table is a run of consecutive pipe lines
 * whose second line is the delimiter row, a header and its delimiter alone being a table with no rows; anything else
 * starting with a pipe is skipped. Same shape as scripts/readme-check.mjs, deliberately - one markdown parser idiom in
 * this repository.
 */
export function parseTables(markdown) {
  const tables = [];
  const lines = pageLines(markdown);
  let block = [];
  const flush = () => {
    if (block.length >= 2 && /^[\s|:-]+$/.test(block[1]) && block[1].includes("-")) {
      tables.push({ header: cells(block[0]), rows: block.slice(2).map(cells) });
    }
    block = [];
  };
  for (const line of lines) {
    if (line.trim().startsWith("|")) block.push(line);
    else flush();
  }
  flush();
  return tables;
}

/** The control table is the one whose header is exactly the three expected columns. */
export function findControlTable(tables) {
  return (
    tables.find(
      (t) => t.header.length === CONTROL_HEADER.length && t.header.every((c, i) => c === CONTROL_HEADER[i]),
    ) ?? null
  );
}

/**
 * A file of the provider SDK in the plugins repository at a release tag of the SDK, `@libredb/provider-sdk@<version>`,
 * since the SDK's source and tests live there and Studio installs the package it publishes. A branch name, a commit,
 * another package's tag, another repository, another host or another top directory of that repository is refused. That
 * the version is the one Studio pins is held for every tracked file by tests/unit/plugins-repository-links.test.ts.
 */
export const PLUGINS_SDK_EVIDENCE =
  /^https:\/\/github\.com\/libredb\/libredb-studio-plugins\/blob\/@libredb\/provider-sdk@[0-9A-Za-z.+-]+\/sdk\/[^\s#?]+$/;

/** An SDK file at a release tag that is one of the SDK's tests, the only kind of file `SDK_EVIDENCE` may name. */
const PLUGINS_SDK_TEST =
  /^https:\/\/github\.com\/libredb\/libredb-studio-plugins\/blob\/@libredb\/provider-sdk@[0-9A-Za-z.+-]+\/sdk\/tests\//;

/**
 * Whether a path is actually executed by one of this repository's three runners.
 *
 * This is the check existence cannot make. A file renamed to *.disabled exists. A test moved from
 * tests/security/ to tests/components/ exists. Neither runs, and a declaration in one is
 * claiming a verification nobody performs.
 *
 * A path that is not a test at all reports executed: true, unless the caller passes `requireTest`, as a declaration's
 * file is held to: a checker script or a policy document is not a test, whatever it holds.
 */
export function isExecuted(target, { discoveredTests, playwrightConfig, requireTest = false }) {
  if (!target.startsWith("tests/") && !target.startsWith("e2e/")) {
    return requireTest ? { executed: false, reason: "not a test" } : { executed: true, reason: "not a test path" };
  }
  if (target.startsWith("e2e/")) {
    const inTestDir = /testDir:\s*["']\.\/e2e["']/.test(playwrightConfig);
    if (inTestDir && target.endsWith(".spec.ts")) return { executed: true, reason: "playwright testDir" };
    return { executed: false, reason: "not collected by playwright.config.ts" };
  }
  if (discoveredTests.has(target)) return { executed: true, reason: TEST_RUNNER };
  return { executed: false, reason: `not collected by ${TEST_RUNNER}` };
}

/**
 * The ids the page retired, read from its `Retired ids:` line, or null when it has none. Ids are comma separated, and
 * the line may end with a full stop.
 */
function readRetiredIds(markdown) {
  const line = pageLines(markdown)
    .map((text) => RETIRED_LINE.exec(text))
    .find((match) => match !== null);
  if (line === undefined) return null;
  return line[1]
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

/**
 * The page side: TABLE, CLAIM's status set, COVER, UNIQUE and ENGINE over the page's prose links. Returns violation
 * messages (empty = in sync). Every input is injected, following checkReadmes in scripts/readme-check.mjs, so the rule
 * set is testable without a filesystem.
 */
export function checkPosture({ posture, engineLayout }) {
  // A forgotten layout would make the ENGINE check pass on every page, so it is a caller's error.
  if (!engineLayout) throw new TypeError("checkPosture needs an engineLayout (readEngineLayout) for the ENGINE check");
  const table = findControlTable(parseTables(posture));
  if (!table) {
    return [`${POSTURE}: no control table found (expected a header of exactly: ${CONTROL_HEADER.join(" | ")})`];
  }

  const violations = [];
  const rowIds = [];

  for (const row of table.rows) {
    const [id, , status] = row;
    rowIds.push(id);

    if (!STATUSES.has(status)) {
      violations.push(
        `${POSTURE}: control ${id} has status '${status}', which is not one of ${[...STATUSES].join(", ")}`,
      );
    }
    row.forEach((cell, index) => {
      const prose = outsideCodeSpans(cell);
      if (holdsLink(prose)) {
        violations.push(
          `${POSTURE}: control ${id} holds a link in its ${table.header[index] ?? `column ${index + 1}`} cell: the control table links nothing, and a test declares the control it verifies`,
        );
      }
      if (CHARACTER_REFERENCE.test(prose)) {
        violations.push(
          `${POSTURE}: control ${id} holds a character reference in its ${table.header[index] ?? `column ${index + 1}`} cell: the control table writes each character as itself`,
        );
      }
    });
  }

  pageLines(posture).forEach((text, index) => {
    if (LINK_DEFINITION.test(text)) {
      violations.push(
        `${POSTURE}: line ${index + 1} defines a link reference: a cell of the control table that names it is a link, so the page defines none`,
      );
    }
  });

  const retired = readRetiredIds(posture);
  if (retired === null) {
    violations.push(
      `${POSTURE}: no 'Retired ids:' line: list the ids the page retired, so a row deleted without retiring its id is a gap`,
    );
  }
  if (rowIds.length === 0) violations.push(`${POSTURE}: the control table has no rows`);

  const allIds = [...rowIds, ...(retired ?? [])];
  const wellFormed = allIds.filter((id) => {
    if (!CONTROL_ID.test(id)) {
      violations.push(`${POSTURE}: control id '${id}' is not <group>.<number>`);
      return false;
    }
    // UNIQUE compares strings and COVER numbers, so "1.01" beside "1.1" would pass both.
    if (/(^|\.)0\d/.test(id)) {
      violations.push(`${POSTURE}: control id '${id}' has a leading zero`);
      return false;
    }
    return true;
  });

  // COVER only when the retired ids were read: without the line every retired id would read as a gap.
  if (retired !== null) {
    const highest = new Map();
    for (const id of wellFormed) {
      const [, group, number] = CONTROL_ID.exec(id);
      highest.set(group, Math.max(highest.get(group) ?? 0, Number(number)));
    }
    const known = new Set(wellFormed);
    for (const [group, top] of highest) {
      for (let number = 1; number <= top; number += 1) {
        if (!known.has(`${group}.${number}`)) {
          violations.push(
            `${POSTURE}: control ${group}.${number} is neither a row nor a retired id: retire its id rather than deleting the row`,
          );
        }
      }
    }
  }

  // Presence alone cannot see this: a page carrying every id plus a second "0.1" leaves no gap.
  const repeated = [...new Set(allIds.filter((id, index) => allIds.indexOf(id) !== index))];
  for (const id of repeated) {
    violations.push(`${POSTURE}: control id ${id} appears more than once among the rows and the retired ids`);
  }

  for (const { line, target } of proseLinks(posture)) {
    const rule = engineOwner(target, engineLayout);
    if (rule) {
      violations.push(
        `${POSTURE}: line ${line} links ${target}, which is an engine's (${rule}): the page links only Studio's own files and tests`,
      );
    }
  }

  return violations;
}

/**
 * The provider SDK's tests that verify a row, by row id: the SDK's tests run in the plugins repository, not by
 * Studio's runners, so no describe of this repository declares them, and they do not satisfy RUN. Each is a test under
 * sdk/tests/ at a release tag of the SDK (`PLUGINS_SDK_TEST`), which the SDK check holds, and `--list` prints them
 * under their row. That the version is the one Studio pins is held by tests/unit/plugins-repository-links.test.ts.
 */
const SDK_RELEASE = "https://github.com/libredb/libredb-studio-plugins/blob/@libredb/provider-sdk@0.7.0/sdk/tests";
export const SDK_EVIDENCE = {
  0.6: [
    `${SDK_RELEASE}/net/request.test.ts`,
    `${SDK_RELEASE}/net/request-runtimes.test.ts`,
    `${SDK_RELEASE}/grpc/channel.test.ts`,
    `${SDK_RELEASE}/grpc/resolver.test.ts`,
    `${SDK_RELEASE}/grpc/lookup-runtimes.test.ts`,
  ],
  "3.50": [`${SDK_RELEASE}/net/tls.test.ts`],
};

/**
 * The admitted describe forms: a declaration's own describe is one of them, and so is every describe around it. Each
 * registers a describe that runs unless its literal condition skips it (`neverRuns`).
 */
const DECLARING_FORMS = new Set(["describe", "describe.skipIf()", "describe.if()", "test.describe"]);

/** The admitted forms as a message names them. */
const ADMITTED = "describe, describe.skipIf, describe.if or test.describe";

/** A title that sets out to declare a control: `control`, in any case, then a digit. */
const DECLARATION_START = /^control\s*\d/i;

/** The declaration grammar: `control <id>(, <id>)*: <text>`. */
const DECLARATION = /^control (\d+\.\d+(?:, \d+\.\d+)*): \S/;

/** Orders two control ids by group, then by number within the group, so 3.9 comes before 3.10. */
function compareIds(a, b) {
  const [ga, na] = a.split(".").map(Number);
  const [gb, nb] = b.split(".").map(Number);
  return ga - gb || na - nb;
}

/**
 * The callee of a call as a dotted name, with `()` after each member that is itself called: `describe`,
 * `test.describe.skip`, `describe.skipIf()` for `describe.skipIf(cond)(...)`. Null for a callee that is not
 * a chain of names and calls.
 */
function calleeName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const object = calleeName(expression.expression);
    return object === null ? null : `${object}.${expression.name.text}`;
  }
  if (ts.isCallExpression(expression)) {
    const callee = calleeName(expression.expression);
    return callee === null ? null : `${callee}()`;
  }
  return null;
}

/** What a node a declaration sits in is, as a refusal names it. */
function enclosing(node) {
  if (ts.isCallExpression(node)) return (calleeName(node.expression) ?? "a call").replace(/\(\)/g, "");
  if (ts.isIfStatement(node)) return "an if statement";
  if (ts.isIterationStatement(node, false)) return "a loop";
  if (ts.isFunctionLike(node)) return "a function that is not a describe's callback";
  return `a ${ts.SyntaxKind[node.kind]}`;
}

/**
 * What a declaring call sits in that keeps it from running where it is written, or null when nothing does: the call
 * is a statement of the file's top level, or a statement (or the whole body) of a function passed after the title to
 * an enclosing call on one of the `DECLARING_FORMS` that runs (`neverRuns`) and is placed the same way, up to the top
 * level. An enclosing call that never runs is named with its literal condition (`neverRunningForm`).
 */
function misplacement(call) {
  let node = call;
  for (;;) {
    let callback;
    if (ts.isArrowFunction(node.parent) && node.parent.body === node) {
      callback = node.parent;
    } else {
      const statement = node.parent;
      if (!ts.isExpressionStatement(statement)) return enclosing(statement);
      if (ts.isSourceFile(statement.parent)) return null;
      if (!ts.isBlock(statement.parent)) return enclosing(statement.parent);
      callback = statement.parent.parent;
    }
    if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return enclosing(callback);
    const outer = callback.parent;
    if (!ts.isCallExpression(outer) || !outer.arguments.slice(1).includes(callback)) return enclosing(callback);
    if (!DECLARING_FORMS.has(calleeName(outer.expression))) return enclosing(outer);
    if (neverRuns(outer)) return neverRunningForm(outer);
    node = outer;
  }
}

/** A test that runs: `test` or `it`, bare or followed by `.each()`, `.skipIf()`, `.if()`, `.concurrent` or `.failing`. */
const RUNNING_TEST = /^(?:test|it)(?:\.each\(\)|\.skipIf\(\)|\.if\(\)|\.concurrent|\.failing)?$/;

/** A describe call by its callee: `describe` and `test.describe`, of any form. */
const DESCRIBE_CALL = /^(?:describe|test\.describe)(?:\.|$)/;

/**
 * The describe forms whose tests run: the `DECLARING_FORMS` and `describe.each()`, which runs its tests once per row
 * but is not admitted as a place to declare.
 */
const HOLDING_FORMS = new Set([...DECLARING_FORMS, "describe.each()"]);

/**
 * Whether a condition is truthy, read through any parentheses, when it is a boolean, `null`, numeric, bigint or string
 * literal, and undefined for any other condition, which is read without running it.
 */
function literalTruth(condition) {
  if (condition === undefined) return undefined;
  if (ts.isParenthesizedExpression(condition)) return literalTruth(condition.expression);
  if (condition.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (condition.kind === ts.SyntaxKind.FalseKeyword || condition.kind === ts.SyntaxKind.NullKeyword) return false;
  // A numeric literal's text is its value written in decimal, `0x0` and `0.0` as `0`.
  if (ts.isNumericLiteral(condition)) return Number(condition.text) !== 0;
  // A bigint literal's text is its value in decimal, or in lower case hexadecimal when written so (`0b0n` is `0n`, `0XAn`
  // is `0xan`), so any digit other than zero makes it non-zero.
  if (ts.isBigIntLiteral(condition)) return /[1-9a-f]/.test(condition.text);
  if (ts.isStringLiteral(condition) || ts.isNoSubstitutionTemplateLiteral(condition)) return condition.text !== "";
  return undefined;
}

/**
 * Whether a `.skipIf(cond)(...)` or `.if(cond)(...)` call never runs, because its condition is a literal
 * (`literalTruth`) that skips it: `.skipIf` skips on a truthy one and `.if` on a falsy one, as Bun does.
 */
function neverRuns(call) {
  const condition = call.expression;
  if (!ts.isCallExpression(condition) || !ts.isPropertyAccessExpression(condition.expression)) return false;
  const truth = literalTruth(condition.arguments[0]);
  if (truth === undefined) return false;
  if (condition.expression.name.text === "skipIf") return truth;
  if (condition.expression.name.text === "if") return !truth;
  return false;
}

/**
 * A call `neverRuns` holds, as a refusal names it with its condition as written, on one line: `describe.skipIf(true)`,
 * `describe.if((0))`.
 */
function neverRunningForm(call) {
  const form = calleeName(call.expression).replace(/\(\)/g, "");
  return `${form}(${call.expression.arguments[0].getText().replace(/\s+/g, " ")})`;
}

/**
 * Whether a describe call's callback registers a test that runs (`RUNNING_TEST`), at any depth, looking into a nested
 * describe only when it is on one of the `HOLDING_FORMS`. A skipping condition that is a literal never runs, so
 * `it.skipIf(true)` and a describe under `describe.skipIf(true)` register nothing; a hook, `test.skip`, `test.todo` and
 * Playwright's `test.use` and `test.describe.configure` register nothing either.
 */
function registersTest(call) {
  const callback = call.arguments.slice(1).find((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
  const holds = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = calleeName(node.expression) ?? "";
      if (RUNNING_TEST.test(callee)) return !neverRuns(node);
      if (DESCRIBE_CALL.test(callee) && (!HOLDING_FORMS.has(callee) || neverRuns(node))) return false;
    }
    return node.forEachChild(holds) ?? false;
  };
  return callback !== undefined && holds(callback.body);
}

/**
 * The controls one source file declares, read from its syntax tree and never by running it, so a comment
 * never counts and no test runs. A declaration is a describe whose title starts `control <id>, <id>: `
 * (`DECLARATION`) on one of the `DECLARING_FORMS` that runs (`neverRuns`), placed where it runs: at the file's top
 * level, or directly in the callback of an enclosing describe on one of the `DECLARING_FORMS` that runs and is itself
 * placed so, at any depth (`misplacement`), and whose callback registers a test that runs (`registersTest`). Returned
 * as `declarations`, each `{ file, line, ids, title }` at the line of its call, and `refusals`, each
 * `{ file, line, reason }`: a title that sets out to declare (`DECLARATION_START`) and sits on a test or on a describe
 * form that is not admitted (`describe.skip`, `describe.todo`, `describe.each`, `describe.only`, `describe.concurrent`,
 * `test.describe.skip` and the like), has substitutions, is malformed, sits on a `describe.skipIf` or `describe.if`
 * whose literal condition skips it (`neverRuns`), sits inside anything else (an if, a loop, a function no admitted
 * describe calls after its title, a test, a describe form that is not admitted or whose literal condition skips it, an
 * expression), or registers no test that runs. Only a literal title on a call whose callee is a chain of names rooted
 * at `describe`, `test` or `it` is read: a title built from a variable or a concatenation, or a call through an alias,
 * is neither counted nor refused, so RUN counts nothing it holds. A `.tsx` or `.jsx` file, in any case and with any
 * suffix after it, is parsed as TSX.
 */
export async function readDeclarations(file, source) {
  const [read] = await readDeclarationsIn([{ file, source }]);
  return read;
}

/** How many files one parse holds at once: a tree is dropped once its declarations are read, which bounds the memory. */
const PARSE_CHUNK = 200;

/**
 * The declarations and refusals of each of `files`, in their order, as `readDeclarations` reads them, through one
 * parser.
 * @param {readonly { file: string, source: string }[]} files
 */
export function readDeclarationsIn(files) {
  return withSyntaxParser(async (parser) => {
    /** @type {ReturnType<typeof declarationsOf>[]} */
    const read = [];
    for (let start = 0; start < files.length; start += PARSE_CHUNK) {
      const chunk = files.slice(start, start + PARSE_CHUNK);
      // oxlint-disable-next-line no-await-in-loop -- the chunks are parsed in turn to bound the memory
      const trees = await Promise.all(
        chunk.map(({ file, source }) =>
          parser.parse(file, source, /\.[jt]sx(?:\.|$)/i.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS),
        ),
      );
      chunk.forEach(({ file }, index) => read.push(declarationsOf(file, trees[index])));
    }
    return read;
  });
}

/** The declarations and refusals of `sourceFile`, the tree of `file`. */
function declarationsOf(file, sourceFile) {
  const declarations = [];
  const refusals = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = calleeName(node.expression);
      const root = callee?.split(".")[0];
      const title = node.arguments[0];
      if ((root === "describe" || root === "test" || root === "it") && title !== undefined) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        const text =
          ts.isStringLiteral(title) || ts.isNoSubstitutionTemplateLiteral(title)
            ? title.text
            : ts.isTemplateExpression(title)
              ? title.head.text
              : "";
        // A template's head stops at its first substitution, so `control ${id}: ...` is read by its word alone.
        if (DECLARATION_START.test(text) || (ts.isTemplateExpression(title) && /^control\b/i.test(text))) {
          const form = callee.replace(/\(\)/g, "");
          const misplaced = misplacement(node);
          const ids = DECLARATION.exec(text)?.[1].split(", ");
          if (!callee.startsWith("describe") && !callee.startsWith("test.describe")) {
            refusals.push({ file, line, reason: `${form} declares a control: declare it on a describe` });
          } else if (!DECLARING_FORMS.has(callee)) {
            refusals.push({
              file,
              line,
              reason: `${form} is not an admitted describe form: a control is declared only on ${ADMITTED}`,
            });
          } else if (ts.isTemplateExpression(title)) {
            refusals.push({
              file,
              line,
              reason: "a declaration whose title has substitutions cannot be read without running it",
            });
          } else if (ids === undefined || ids.some((id, index) => index > 0 && compareIds(ids[index - 1], id) >= 0)) {
            refusals.push({
              file,
              line,
              reason: `malformed declaration '${text}': expected 'control <id>, <id>: <text>' with ids ascending`,
            });
          } else if (neverRuns(node)) {
            refusals.push({
              file,
              line,
              reason: `${neverRunningForm(node)} declares a control but never runs: declare it on a describe that runs`,
            });
          } else if (misplaced !== null) {
            refusals.push({
              file,
              line,
              reason: `${form} declares a control inside ${misplaced}: a declaration sits only at the file's top level or directly in the callback of a ${ADMITTED} that runs, placed the same way`,
            });
          } else if (!registersTest(node)) {
            refusals.push({
              file,
              line,
              reason: `${form} declares a control but registers no test: declare it on the describe whose tests verify the control`,
            });
          } else {
            declarations.push({ file, line, ids, title: text });
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return { declarations, refusals };
}

/**
 * A tracked file under tests/ or e2e/ that may hold a describe: a script of any module kind, in any case, a disabled
 * or backed-up one included (`x.test.ts.disabled`, `x.test.ts.bak2`, `X.TEST.TS`); a declaration file (`.d.ts`) is not.
 */
const DECLARATION_CANDIDATE = /\.[cm]?[jt]sx?(?:\.[^./]+)*$/i;
const TYPE_DECLARATION = /\.d\.[cm]?ts$/i;

/**
 * The prefilter, exactly as wide as what `readDeclarations` acts on: a title it accepts or refuses reads `control`, in
 * any case, once its escapes are read, so its source holds that word or a backslash (`\u0063ontrol` reads `control`).
 */
const MAY_DECLARE = /control|\\/i;

/**
 * Every declaration and refusal of the repository: the tracked files under tests/ and e2e/ (`git ls-files`, for
 * the reason scripts/only-check.mjs gives: CI checks out tracked files only), narrowed to the scripts
 * (`DECLARATION_CANDIDATE`) whose text may declare (`MAY_DECLARE`), then each read by `readDeclarations`. A helper and
 * a disabled test are read too, so a declaration no runner executes is refused rather than missed. A tracked file
 * missing from the working tree is returned in `missing`, so it is named rather than read.
 */
async function declarationsFromRepository(root) {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "tests", "e2e"], { cwd: root, encoding: "utf8" });
  const candidates = [];
  const missing = [];
  for (const file of listed.split("\0")) {
    if (!DECLARATION_CANDIDATE.test(file) || TYPE_DECLARATION.test(file)) continue;
    if (!fs.existsSync(path.join(root, file))) {
      missing.push(file);
      continue;
    }
    const source = fs.readFileSync(path.join(root, file), "utf8");
    if (MAY_DECLARE.test(source)) candidates.push({ file, source });
  }
  const read = await readDeclarationsIn(candidates);
  return {
    declarations: read.flatMap((each) => each.declarations),
    refusals: read.flatMap((each) => each.refusals),
    missing,
  };
}

/**
 * The declaration side, beside `checkPosture`'s page side. Returns violation messages (empty = in sync): FORM, NAME,
 * RUN, ACCOUNT, CLAIM's Not implemented half, ENGINE over the declaring files and SDK. A page with no control table
 * returns none, since `checkPosture` refuses it.
 */
export function checkDeclarations({
  posture,
  declarations,
  refusals,
  discoveredTests,
  playwrightConfig,
  securityTestFiles,
  sdkEvidence,
  engineLayout,
}) {
  if (!engineLayout) {
    throw new TypeError("checkDeclarations needs an engineLayout (readEngineLayout) for the ENGINE check");
  }
  const table = findControlTable(parseTables(posture));
  if (!table) return [];
  const violations = [];
  const status = new Map(table.rows.map(([id, , rowStatus]) => [id, rowStatus]));
  const retired = new Set(readRetiredIds(posture) ?? []);
  const executed = (file) => isExecuted(file, { discoveredTests, playwrightConfig, requireTest: true });

  for (const { file, line, reason } of refusals) violations.push(`${file}:${line}: ${reason}`);

  const executedDeclared = new Set();
  for (const { file, line, ids } of declarations) {
    const run = executed(file);
    if (!run.executed) {
      violations.push(
        `${file}:${line}: declares control ${ids.join(", ")} in a file no runner executes (${run.reason})`,
      );
    }
    const rule = engineOwner(file, engineLayout);
    if (rule) {
      violations.push(
        `${file}:${line}: declares control ${ids.join(", ")} in an engine's file (${rule}): a control here is Studio's own, and an engine's own control is stated and tested with its provider`,
      );
    }
    for (const id of ids) {
      if (run.executed) executedDeclared.add(id);
      if (retired.has(id)) {
        violations.push(`${file}:${line}: declares control ${id}, a retired id of ${POSTURE}`);
      } else if (!status.has(id)) {
        violations.push(`${file}:${line}: declares control ${id}, which is no row of ${POSTURE}`);
      } else if (status.get(id) === "Not implemented") {
        violations.push(
          `${POSTURE}: control ${id} is 'Not implemented' but ${file}:${line} declares it - raise its status or drop the declaration`,
        );
      }
    }
  }

  for (const [id, rowStatus] of status) {
    if ((rowStatus === "Implemented" || rowStatus === "Partial") && !executedDeclared.has(id)) {
      violations.push(`${POSTURE}: control ${id} claims '${rowStatus}' but no executed test declares it`);
    }
  }

  const declaringFiles = new Set(declarations.map(({ file }) => file));
  for (const file of securityTestFiles) {
    if (!declaringFiles.has(file)) {
      violations.push(`${POSTURE}: ${file} declares no control - declare the row it verifies or delete the test`);
    }
  }

  const sdkSelf = "scripts/security-check.mjs";
  for (const [id, urls] of Object.entries(sdkEvidence)) {
    if (!status.has(id)) {
      violations.push(`${sdkSelf}: SDK_EVIDENCE names control ${id}, which is no row of ${POSTURE}`);
      continue;
    }
    for (const url of urls) {
      if (!PLUGINS_SDK_EVIDENCE.test(url) || !PLUGINS_SDK_TEST.test(url)) {
        violations.push(
          `${sdkSelf}: SDK_EVIDENCE for control ${id} names ${url}, which is not a test under sdk/tests/ of the plugins repository at a release tag of the SDK`,
        );
      }
    }
  }

  return violations;
}

/**
 * What `--list` prints: every row of the page in id order with its status, under it one line per declaration of
 * it, `<file>:<line>  <title>`, in file and line order, then the provider SDK's tests `sdkEvidence` names for it.
 */
export function formatListing({ posture, declarations, sdkEvidence }) {
  const table = findControlTable(parseTables(posture));
  const rows = [...(table?.rows ?? [])].sort(([a], [b]) => compareIds(a, b));
  const ordered = [...declarations].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const lines = [];
  for (const [id, , status] of rows) {
    lines.push(`${id}  ${status}`);
    for (const { file, line, ids, title } of ordered) if (ids.includes(id)) lines.push(`  ${file}:${line}  ${title}`);
    for (const url of sdkEvidence[id] ?? []) lines.push(`  ${url}  (the provider SDK's test)`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The whole check over the repository at `root`, as the CLI runs it: `checkPosture` and `checkDeclarations` over what
 * the repository holds, with `--list` in `argv` printing `formatListing` first. Returns `{ status, stdout, stderr }`:
 * status 0 and the OK line when nothing is violated, else status 1 and one ERROR line per violation, `--list` or not.
 */
export async function runCheck(root, argv) {
  const out = [];
  const err = [];
  const posturePath = path.join(root, POSTURE);
  if (!fs.existsSync(posturePath)) {
    return { status: 1, stdout: "", stderr: `ERROR: ${POSTURE} not found in ${root}\n` };
  }
  const securityDir = path.join(root, SECURITY_TEST_DIR);
  const securityTestFiles = fs.existsSync(securityDir)
    ? fs
        .readdirSync(securityDir)
        .filter((name) => name.endsWith(".test.ts") || name.endsWith(".test.tsx"))
        .map((name) => `${SECURITY_TEST_DIR}/${name}`)
        .sort()
    : [];

  const posture = fs.readFileSync(posturePath, "utf8");
  const discovered = discoveredTestFiles(root);
  if (discovered.error) return { status: 1, stdout: "", stderr: `ERROR: ${discovered.error}\n` };
  const discoveredTests = discovered.files;
  const playwrightConfig = fs.readFileSync(path.join(root, PLAYWRIGHT_CONFIG), "utf8");
  const { declarations, refusals, missing } = await declarationsFromRepository(root);
  const engineLayout = readEngineLayout(root);

  if (argv.includes("--list")) out.push(formatListing({ posture, declarations, sdkEvidence: SDK_EVIDENCE }));

  const violations = [
    ...checkPosture({ posture, engineLayout }),
    ...checkDeclarations({
      posture,
      declarations,
      refusals,
      discoveredTests,
      playwrightConfig,
      securityTestFiles,
      sdkEvidence: SDK_EVIDENCE,
      engineLayout,
    }),
    ...missing.map(
      (file) => `${file}: tracked by git but missing from the working tree - restore it, or remove it with git rm`,
    ),
  ];

  if (violations.length > 0) {
    for (const violation of violations) err.push(`ERROR: ${violation}\n`);
    err.push(`\nFix: bring ${POSTURE} back in line with the repository in this PR.\n`);
    return { status: 1, stdout: out.join(""), stderr: err.join("") };
  }
  const files = new Set(declarations.map(({ file }) => file));
  const controls = findControlTable(parseTables(posture)).rows.length;
  out.push(
    `OK: ${controls} controls, ${declarations.length} declarations in ${files.size} test files, ${securityTestFiles.length} security tests accounted for\n`,
  );
  return { status: 0, stdout: out.join(""), stderr: "" };
}

async function main(argv) {
  const rootFlag = argv.indexOf("--root");
  const root = rootFlag === -1 ? path.resolve(import.meta.dirname, "..") : argv[rootFlag + 1];
  const { status, stdout, stderr } = await runCheck(root, argv);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = status;
}

// CLI entry only when executed directly (the unit test imports this module).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}

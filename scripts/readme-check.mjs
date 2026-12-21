#!/usr/bin/env node
/**
 * Localized README drift guard.
 *
 * The localized READMEs (#317) restate the install commands README.md gives,
 * hardcoded in every one of these files, and the repo has no other check that
 * notices when they diverge - `distribution:check` covers channels.yaml,
 * `chart:check` covers the chart, nothing covered this. Review of #317 found a
 * Homebrew row missing its mandatory `brew trust`, a Snap row missing `sudo`,
 * and a Helm row that added a repo without installing anything. The engine
 * list is not restated by hand: it is a generated block, the same in every
 * README but for its relative link to the provider list, which
 * `bun run providers:docs:check` holds (scripts/providers-doc.ts).
 *
 * Three invariants, chosen so that abridgement stays legal and errors do not:
 *
 *   1. Every command in a localized install table appears verbatim in
 *      README.md's. Localized files may list fewer channels - they deliberately
 *      drop Chocolatey and the portable zip - but may not paraphrase a command.
 *   2. Every README carries the plain-HTTP login warning as a blockquote. This
 *      one drifted the other way: all five translations warned that a browser
 *      reaching Studio over plain http on a non-loopback host needs
 *      AUTH_COOKIE_SECURE=false, and README.md carried the variable only as a
 *      row of its environment table, hundreds of lines below the quickstart.
 *      A reader who follows the quickstart hits a silent login loop while the
 *      health check passes - the same failure four deployment channels have
 *      now shipped (#232, Unraid, #307, #901).
 *   3. Every localized README carries a translation-lag banner: a blockquote
 *      above its first heading holding a relative markdown link that reaches
 *      README.md from the translation's own directory (two directories up from
 *      docs/i18n/), read as GitHub resolves a relative link; a root-absolute link
 *      is refused, since not every renderer resolves one. This one is about
 *      what the guard cannot check. Invariants 1 and 2 cover the install
 *      commands and one warning; feature lists, counts, dates and
 *      measured numbers are outside its universe, so a localized file can be
 *      stale in ways nothing here will catch (#1055). The banner tells the
 *      reader that, and names the file that wins when the two disagree.
 *      README.md is exempt: it is the one the banner points at.
 *
 * The install table is located structurally (the table holding `docker run`)
 * rather than by heading text, because the headings are translated.
 *
 * The localized READMEs live in docs/i18n/ under BCP 47 names. A file LOCALIZED
 * lists that does not exist is a violation naming it, not a skip: a move or a
 * deletion that leaves the list behind would otherwise check nothing and pass.
 *
 * Pure functions below are unit tested in tests/unit/readme-check.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CANONICAL = "README.md";
export const LOCALIZED = [
  "docs/i18n/README.zh-CN.md",
  "docs/i18n/README.ja.md",
  "docs/i18n/README.es.md",
  "docs/i18n/README.ur.md",
  "docs/i18n/README.hi.md",
  "docs/i18n/README.pt-BR.md",
  "docs/i18n/README.ru.md",
  "docs/i18n/README.ko.md",
  "docs/i18n/README.id.md",
];

/** The variable the quickstart warning must name. */
const WARNING_VARIABLE = "AUTH_COOKIE_SECURE";

/** Shared wording so the canonical and localized violations read identically. */
const MISSING_WARNING = `no plain-HTTP login warning (expected a blockquote naming ${WARNING_VARIABLE} under the quickstart)`;

/** The target of every markdown link on a line, plain or in angle brackets. */
const LINK_TARGET = /\]\(\s*(?:<([^>]*)>|([^)\s]+))/g;

const MISSING_BANNER = `no translation-lag banner (expected a blockquote above the first heading with a relative link that reaches ${CANONICAL}, ../../${CANONICAL} from docs/i18n/)`;

/** Splits a markdown row into trimmed cells, dropping the leading/trailing empties. */
function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/**
 * Returns every markdown table as { header, rows }. A table is a run of
 * consecutive pipe lines whose second line is the delimiter row; anything else
 * that happens to start with a pipe is skipped.
 */
export function parseTables(markdown) {
  const tables = [];
  const lines = markdown.split("\n");
  let block = [];
  const flush = () => {
    if (block.length >= 3 && /^[\s|:-]+$/.test(block[1]) && block[1].includes("-")) {
      tables.push({ header: cells(block[0]), rows: block.slice(2).map(cells) });
    }
    block = [];
  };
  for (const line of lines) {
    if (line.trim().startsWith("|")) {
      block.push(line);
    } else {
      flush();
    }
  }
  flush();
  return tables;
}

/** The install table is the one carrying the Docker run command. */
export function findInstallTable(tables) {
  return tables.find((t) => t.rows.some((r) => r.some((c) => c.includes("docker run")))) ?? null;
}

/**
 * Every code span in the table's command column, in document order.
 *
 * Restricted to one column deliberately. README.md's install table carries a
 * Notes column whose code spans (`brew update`, `sudo snap logs
 * libredb-studio`, `libredb-studio.exe`) are not install commands; admitting
 * them to the canonical set would let a localized file put a note in its
 * Command cell and still pass. Both table shapes - Channel/Command/Notes in
 * README.md, and the two-column translations - put the command in column 1.
 */
export function commandSpans(table, columnIndex = 1) {
  const spans = [];
  for (const row of table.rows) {
    const cell = row[columnIndex];
    if (cell === undefined) {
      continue;
    }
    for (const match of cell.matchAll(/`([^`]+)`/g)) {
      spans.push(match[1]);
    }
  }
  return spans;
}

/**
 * Whether a README carries the plain-HTTP login warning as a blockquote.
 *
 * Keyed on the blockquote marker plus the variable name, because that pair is the only
 * part of the warning that survives translation: the surrounding prose is in Chinese,
 * Japanese, Spanish, Urdu and Hindi, and the Urdu file wraps its text in a `<span
 * dir="rtl">`, so nothing else is shared. A mention anywhere else in the file - the
 * environment-variable table, a deployment section - does not count: the warning has to be
 * where a reader following the quickstart will actually meet it.
 */
export function hasPlainHttpWarning(text) {
  return text.split("\n").some((line) => line.trimStart().startsWith(">") && line.includes(WARNING_VARIABLE));
}

/**
 * Whether a localized README carries a translation-lag banner.
 *
 * Keyed on the same two things that survive translation as its sibling above: the
 * blockquote marker, and here a markdown link to README.md. The banner text itself is
 * translated, and the Urdu one wraps its text in a `<span dir="rtl">`, so nothing else is
 * shared. The link counts when its target, without an anchor or query, resolves to
 * README.md from the directory of `name`, the translation's repository path.
 */
export function hasTranslationBanner(text, name) {
  const lines = text.split("\n");
  const firstHeading = lines.findIndex((line) => line.startsWith("## "));
  const head = firstHeading === -1 ? lines : lines.slice(0, firstHeading);
  return head.some((line) => line.trimStart().startsWith(">") && linksToCanonical(line, name));
}

/** Whether a markdown link on `line` reaches README.md from the directory of `name`. */
function linksToCanonical(line, name) {
  for (const match of line.matchAll(LINK_TARGET)) {
    const target = (match[1] ?? match[2]).split(/[#?]/, 1)[0];
    if (path.posix.join(path.posix.dirname(name), target) === CANONICAL) return true;
  }
  return false;
}

/**
 * Returns violation messages (empty = in sync). `localized` is a list of
 * { name, text }, `name` being the file's repository path; the CLI reports a
 * listed file that does not exist itself and passes only the files it read.
 */
export function checkReadmes({ canonical, localized }) {
  const violations = [];
  const canonicalInstallTable = findInstallTable(parseTables(canonical));
  if (!canonicalInstallTable) {
    return [`${CANONICAL}: no install table found (expected a table containing 'docker run')`];
  }
  const canonicalCommands = new Set(commandSpans(canonicalInstallTable));
  if (!hasPlainHttpWarning(canonical)) {
    violations.push(`${CANONICAL}: ${MISSING_WARNING}`);
  }

  for (const { name, text } of localized) {
    const installTable = findInstallTable(parseTables(text));
    if (!installTable) {
      violations.push(`${name}: no install table found (expected a table containing 'docker run')`);
      continue;
    }
    if (!hasPlainHttpWarning(text)) {
      violations.push(`${name}: ${MISSING_WARNING}`);
    }
    if (!hasTranslationBanner(text, name)) {
      violations.push(`${name}: ${MISSING_BANNER}`);
    }
    for (const command of commandSpans(installTable)) {
      if (!canonicalCommands.has(command)) {
        violations.push(`${name}: install command \`${command}\` does not appear verbatim in ${CANONICAL}`);
      }
    }
  }
  return violations;
}

function main(argv) {
  const rootFlag = argv.indexOf("--root");
  const root = rootFlag === -1 ? path.resolve(import.meta.dirname, "..") : argv[rootFlag + 1];
  const canonicalPath = path.join(root, CANONICAL);
  if (!fs.existsSync(canonicalPath)) {
    console.error(`ERROR: ${CANONICAL} not found in ${root}`);
    process.exit(1);
  }
  const present = LOCALIZED.filter((name) => fs.existsSync(path.join(root, name)));
  const missing = LOCALIZED.filter((name) => !present.includes(name)).map(
    (name) => `${name}: the file is missing (LOCALIZED in scripts/readme-check.mjs lists it)`,
  );
  const localized = present.map((name) => ({ name, text: fs.readFileSync(path.join(root, name), "utf8") }));
  const violations = [...missing, ...checkReadmes({ canonical: fs.readFileSync(canonicalPath, "utf8"), localized })];
  if (violations.length > 0) {
    for (const violation of violations) console.error(`ERROR: ${violation}`);
    console.error(`\nFix: bring the localized READMEs back in line with ${CANONICAL} in this PR.`);
    process.exit(1);
  }
  const names = localized.map((l) => l.name).join(", ") || "none";
  console.log(
    `OK: the install commands match ${CANONICAL} in ${names}; every README carries the plain-HTTP login warning and every localized one its translation-lag banner`,
  );
}

// CLI entry only when executed directly (the unit test imports this module).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

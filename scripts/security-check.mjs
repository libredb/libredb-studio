#!/usr/bin/env node
/**
 * Posture-page drift guard for docs/SECURITY.md.
 *
 * The programme design specified "assert that each linked file exists". That is not enough, and
 * Phase 2 is the evidence: its digest-pinning guard - protecting the one scanner allowed to block a
 * merge - inspected a single physical line and stayed green against the exact downgrade it existed
 * to catch. #502 fixed the same shape on the route-guard allowlist. A check that
 * cannot fail is worse than no check, because it is believed.
 *
 * Eight checks, each of which a deliberate sabotage turns red:
 *
 *   1. RESOLVE  every markdown link in "Enforced in" and "Verified by" points at a real file, or at a file of the
 *               plugins repository's SDK pinned to a commit (`PLUGINS_SDK_EVIDENCE`); any other absolute URL is refused
 *   2. RUN      every linked path under tests/, packages/<package>/tests/ or e2e/ is actually executed by a runner
 *   3. PROVE    every "Verified by" link is itself a test - a source file or a policy document
 *               does not count, no matter how real it is (0.4 and 0.5 shipped this exact gap); a pinned link to the
 *               plugins repository's SDK counts only under its sdk/tests/
 *   4. ACCOUNT  every tests/security/*.test.ts(x) file is named by at least one row
 *   5. CLAIM    Status is from a closed set, and a claim of Implemented/Partial links a verifier
 *   6. COVER    the row IDs are exactly the programme's controls (a zero-row parse fails here)
 *   7. UNIQUE   no row ID repeats (all-16-plus-a-second-0.1 is neither missing nor extra)
 *   8. ENGINE   no link on the page, in any cell of a row or in its prose, points at an engine's own file,
 *               directory or test (`engineOwner`): the page states Studio's controls, and an engine's own control is stated
 *               and tested with its provider, so moving an engine's files never edits the page
 *
 * NOT checked, deliberately and stated on the page itself: whether a linked test actually
 * exercises the control it is linked from. No script can decide that honestly. Nor does ENGINE
 * read what a linked file exercises: it reads where the file lives, so a test at a core path that
 * drives one engine is not refused by it.
 *
 * Pure functions below are unit tested in tests/unit/security-check.test.ts.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const POSTURE = "docs/SECURITY.md";
const TEST_RUNNER = "tests/run-tests.ts";
const PLAYWRIGHT_CONFIG = "playwright.config.ts";
const SECURITY_TEST_DIR = "tests/security";
const ENGINE_DECLARATIONS = "src/lib/db/engine-declarations";
const LEGACY_PROVIDERS = "src/lib/db/providers";
const PACKAGES = "packages";
const PROVIDER_MANIFEST = "libredb-provider.json";
const GRANT_REGISTER = "packages/grant-register/src/register.json";

/** The header that identifies the control table, matched structurally rather than by heading text. */
const CONTROL_HEADER = ["ID", "Control", "Status", "Enforced in", "Verified by"];

/**
 * The programme's control set, written here as a SECOND witness. The page is one statement of what
 * exists; this list is another, and the check is that they agree. Adding a control means editing
 * both - deliberate friction, which is what an inventory is for. A control that leaves the page,
 * as an engine's own control did when the page became provider-neutral, leaves this list too, and
 * its number is not reused.
 */
export const PROGRAMME_CONTROL_IDS = [
  "0.1",
  "0.2",
  "0.3",
  "0.4",
  "0.5",
  "0.6",
  "0.7",
  "0.8",
  "0.9",
  "0.10",
  "0.11",
  "1.1",
  "1.2",
  "1.3",
  "1.4",
  "1.5",
  "1.6",
  "1.7",
  "1.8",
  "1.9",
  "1.10",
  "1.11",
  "1.12",
  "1.13",
  "2.1",
  "2.2",
  "2.3",
  "3.1",
  "3.2",
  "3.3",
  "3.4",
  "3.5",
  "3.6",
  "3.7",
  "3.8",
  "3.17",
  "3.23",
  "3.24",
  "3.26",
  "3.27",
  "3.28",
  "3.29",
  "3.30",
  "3.31",
  "3.32",
  "3.33",
  "3.34",
  "3.35",
  "3.36",
  "3.37",
  "3.38",
  "3.39",
  "3.40",
  "3.41",
  "3.42",
  "3.43",
  "3.44",
  "3.45",
  "3.46",
  "3.47",
  "3.48",
  "3.49",
  "3.50",
];

export const STATUSES = new Set(["Implemented", "Partial", "Not implemented"]);

/** Reads a JSON file of the layout, refusing by name a file that is not JSON. */
function readLayoutJson(root, file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  } catch (error) {
    throw new Error(`${file}: not readable as JSON (${error.message})`, { cause: error });
  }
}

/** The names of the directories directly under `dir`, or none when `dir` does not exist. */
function directoriesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Which paths of this repository are an engine's own, read from the repository's own data at run
 * time, so this script names no engine:
 *
 * - `engineIds`: the basename of every engine declaration (`src/lib/db/engine-declarations/<id>.json`)
 *   and every `engines[].id` of every provider manifest (`packages/<dir>/libredb-provider.json`);
 * - `providerPackages`: every `packages/<dir>` that holds a provider manifest (the SDK and the grant
 *   register hold none, so they are Studio's);
 * - `legacyDirectories`: every directory `src/lib/db/providers/<family>/<name>/`, whose name is not
 *   always an engine id;
 * - `singleEngineLanguages`: every `grants.statementLanguage` the grant register grants to exactly
 *   one engine.
 *
 * A directory or file that does not exist reads as empty, which is where the provider isolation ends:
 * no declarations, no legacy providers, no register. A manifest or register that exists but does not
 * have the shape read here is refused with an Error naming the file, so the check never passes on
 * data it could not read.
 */
export function readEngineLayout(root) {
  const engineIds = new Set();
  const providerPackages = new Set();
  const legacyDirectories = new Set();
  const singleEngineLanguages = new Set();

  const declarations = path.join(root, ENGINE_DECLARATIONS);
  if (fs.existsSync(declarations)) {
    for (const name of fs.readdirSync(declarations)) {
      if (name.endsWith(".json")) engineIds.add(name.slice(0, -".json".length));
    }
  }

  for (const dir of directoriesIn(path.join(root, PACKAGES)).sort()) {
    const file = `${PACKAGES}/${dir}/${PROVIDER_MANIFEST}`;
    if (!fs.existsSync(path.join(root, file))) continue;
    const manifest = readLayoutJson(root, file);
    const engines = isObject(manifest) ? manifest.engines : undefined;
    if (!Array.isArray(engines) || !engines.every((engine) => isObject(engine) && typeof engine.id === "string")) {
      throw new Error(`${file}: expected an object whose engines is an array of objects with a string id`);
    }
    providerPackages.add(dir);
    for (const engine of engines) engineIds.add(engine.id);
  }

  for (const family of directoriesIn(path.join(root, LEGACY_PROVIDERS))) {
    for (const name of directoriesIn(path.join(root, LEGACY_PROVIDERS, family))) legacyDirectories.add(name);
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

  return { engineIds, providerPackages, legacyDirectories, singleEngineLanguages };
}

/**
 * Which rule makes a repository-relative path an engine's own, or null when it is Studio's. The rules,
 * over the layout `readEngineLayout` reads:
 *
 * - a legacy provider's file: `src/lib/db/providers`;
 * - a provider package's file: `packages/<dir>` where `<dir>` holds a provider manifest;
 * - an engine declaration: `src/lib/db/engine-declarations`;
 * - an engine's agent overlay: `src/lib/agent/languages/<language>/engines`;
 * - a module of a statement language one engine alone speaks: `src/lib/languages/<language>`,
 *   `src/lib/agent/languages/<language>` or the file `src/lib/db/operations/<language>-admission.ts`;
 * - a test in an engine's test tree: `tests/unit/db/<name>`, or the file `tests/integration/db/<name>-<rest>`,
 *   where `<name>` is an engine id or a legacy provider directory name.
 *
 * Each directory rule matches the directory itself, with or without a trailing slash, and every path
 * under it, so a link to an engine's directory is refused as a link to one of its files is.
 * Every other path is Studio's, a core file whose name only contains an engine's word included.
 */
export function engineOwner(target, layout) {
  const within = (dir) => target === dir || target.startsWith(`${dir}/`);
  if (within(LEGACY_PROVIDERS)) return "a legacy provider's file";
  const pkg = /^packages\/([^/]+)(\/|$)/.exec(target);
  if (pkg && layout.providerPackages.has(pkg[1])) return "a provider package's file";
  if (within(ENGINE_DECLARATIONS)) return "an engine declaration";
  if (/^src\/lib\/agent\/languages\/[^/]+\/engines(\/|$)/.test(target)) return "an engine's agent overlay";
  const language =
    /^src\/lib\/(?:agent\/)?languages\/([^/]+)(\/|$)/.exec(target)?.[1] ??
    /^src\/lib\/db\/operations\/([^/]+)-admission\.ts$/.exec(target)?.[1];
  if (language !== undefined && layout.singleEngineLanguages.has(language)) {
    return "a module of a statement language one engine alone speaks";
  }
  const names = [...layout.engineIds, ...layout.legacyDirectories];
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
 * A row's links are read cell by cell where the row is checked, so a row is skipped here and no link
 * is reported twice.
 */
function proseLinks(markdown) {
  const links = [];
  markdown.split("\n").forEach((text, index) => {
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
    console.error(`ERROR: could not ask ${TEST_RUNNER} what it runs: ${listed.stderr || listed.error}`);
    process.exit(1);
  }
  return new Set(
    listed.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

/** Splits a markdown row into trimmed cells, dropping the leading and trailing empties. */
function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/**
 * Returns every markdown table as { header, rows }. A table is a run of consecutive pipe lines
 * whose second line is the delimiter row; anything else starting with a pipe is skipped. Same
 * shape as scripts/readme-check.mjs, deliberately - one markdown parser idiom in this repository.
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
    if (line.trim().startsWith("|")) block.push(line);
    else flush();
  }
  flush();
  return tables;
}

/** The control table is the one whose header is exactly the five expected columns. */
export function findControlTable(tables) {
  return (
    tables.find(
      (t) => t.header.length === CONTROL_HEADER.length && t.header.every((c, i) => c === CONTROL_HEADER[i]),
    ) ?? null
  );
}

/**
 * Repository-relative targets of every markdown link in a cell. Page links are written relative to
 * docs/, so a leading "../" is stripped; an absolute URL names nothing in this repository and is
 * skipped rather than reported as a missing file.
 */
export function linkTargets(cell) {
  const targets = [];
  for (const match of cell.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    targets.push(target.replace(/^\.\.\//, ""));
  }
  return targets;
}

/**
 * A file of the provider SDK in the plugins repository, pinned to a commit: the one absolute URL a control row may link
 * as evidence, since the SDK's source and tests live there and Studio installs the package it publishes. A branch name,
 * another repository, another host or another top directory of that repository is refused.
 */
export const PLUGINS_SDK_EVIDENCE =
  /^https:\/\/github\.com\/libredb\/libredb-studio-plugins\/blob\/[0-9a-f]{40}\/sdk\/[^\s#?]+$/;

/** A pinned SDK file that is one of the SDK's tests, the only pinned link a "Verified by" cell counts as a verifier. */
const PLUGINS_SDK_TEST = /^https:\/\/github\.com\/libredb\/libredb-studio-plugins\/blob\/[0-9a-f]{40}\/sdk\/tests\//;

/** Every absolute URL a markdown link in a cell names, its fragment dropped. */
function linkUrls(cell) {
  const urls = [];
  for (const match of cell.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(match[1])) urls.push(match[1].replace(/#.*$/, ""));
  }
  return urls;
}

/**
 * Whether a linked path is actually executed by one of this repository's three runners.
 *
 * This is the check existence cannot make. A file renamed to *.disabled exists. A test moved from
 * tests/security/ to tests/components/ exists. Neither runs, and a posture page that links one is
 * claiming a verification nobody performs.
 *
 * A path that is not a test at all (a source file in the "Enforced in" column) is not subject to
 * this and reports executed: true - existence is the only claim being made about it. `requireTest`
 * flips that for the "Verified by" column: a control naming the checker script or the policy
 * document itself as its own verifier (0.4, 0.5) is not linking a test, and existence is not the
 * claim a "Verified by" cell makes.
 */
export function isExecuted(target, { discoveredTests, playwrightConfig, requireTest = false }) {
  // A workspace package's tests/ directory is a test path too: the runner runs every packages/*/tests file.
  const testPath = target.startsWith("tests/") || /^packages\/[^/]+\/tests\//.test(target);
  if (!testPath && !target.startsWith("e2e/")) {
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
 * Returns violation messages (empty = in sync).
 *
 * `exists` is injected rather than read here so the whole rule set is testable without a
 * filesystem, following checkReadmes in scripts/readme-check.mjs.
 */
export function checkPosture({ posture, discoveredTests, playwrightConfig, exists, securityTestFiles, engineLayout }) {
  // A forgotten layout would make the ENGINE check pass on every page, so it is a caller's error.
  if (!engineLayout) throw new TypeError("checkPosture needs an engineLayout (readEngineLayout) for the ENGINE check");
  const table = findControlTable(parseTables(posture));
  if (!table) {
    return [`${POSTURE}: no control table found (expected a header of exactly: ${CONTROL_HEADER.join(" | ")})`];
  }

  const violations = [];
  const linkedTests = new Set();
  const seenIds = [];

  for (const row of table.rows) {
    const [id, , status, enforced = "", verified = ""] = row;
    seenIds.push(id);

    if (!STATUSES.has(status)) {
      violations.push(
        `${POSTURE}: control ${id} has status '${status}', which is not one of ${[...STATUSES].join(", ")}`,
      );
    }

    const verifiers = linkTargets(verified);
    let pinnedVerifiers = 0;
    for (const [cell, text] of [
      ["Enforced in", enforced],
      ["Verified by", verified],
    ]) {
      for (const url of linkUrls(text)) {
        if (!PLUGINS_SDK_EVIDENCE.test(url)) {
          violations.push(
            `${POSTURE}: control ${id} links ${url} in its ${cell} cell, an absolute URL that is not a file of the plugins repository's SDK pinned to a commit (https://github.com/libredb/libredb-studio-plugins/blob/<40 hex>/sdk/<path>)`,
          );
        } else if (cell === "Verified by") {
          // PROVE for a pinned link: as a local "Verified by" link must be a test, a pinned one must be the SDK's.
          if (PLUGINS_SDK_TEST.test(url)) pinnedVerifiers += 1;
          else {
            violations.push(
              `${POSTURE}: control ${id} links ${url} in its Verified by cell, which is never executed (not a test of the plugins repository's SDK, under sdk/tests/)`,
            );
          }
        }
      }
    }
    if (verifiers.length + pinnedVerifiers === 0 && (status === "Implemented" || status === "Partial")) {
      violations.push(`${POSTURE}: control ${id} claims '${status}' but links nothing that verifies it`);
    }

    // ENGINE runs first and stops nothing: a moved engine file is reported as an engine's and as missing.
    // It reads every cell, not only the two whose links the checks below resolve and run.
    for (const target of row.flatMap(pageLinks)) {
      const rule = engineOwner(target, engineLayout);
      if (rule) {
        violations.push(
          `${POSTURE}: control ${id} links ${target}, which is an engine's (${rule}): a row links only Studio's own files and tests`,
        );
      }
    }

    for (const target of linkTargets(enforced)) {
      if (!exists(target)) {
        violations.push(`${POSTURE}: control ${id} links ${target}, which does not exist`);
        continue;
      }
      const { executed, reason } = isExecuted(target, { discoveredTests, playwrightConfig });
      if (!executed) {
        violations.push(`${POSTURE}: control ${id} links ${target}, which is never executed (${reason})`);
      }
    }
    for (const target of verifiers) {
      // Recorded regardless of what follows: the reciprocal check below asks "does some row CLAIM
      // to be verified by this file", not "does that claim also check out" - those are separate
      // violations, and folding them together would hide the missing-file or not-a-test violation
      // behind a second, misleading "no control row claims this test" one.
      linkedTests.add(target);
      if (!exists(target)) {
        violations.push(`${POSTURE}: control ${id} links ${target}, which does not exist`);
        continue;
      }
      // requireTest: true - a "Verified by" cell is a claim that a test verifies the control, and
      // isExecuted's normal existence-is-enough-for-a-source-file allowance would otherwise let a
      // checker script or a policy document stand in for a test that does not exist (0.4, 0.5).
      const { executed, reason } = isExecuted(target, { discoveredTests, playwrightConfig, requireTest: true });
      if (!executed) {
        violations.push(`${POSTURE}: control ${id} links ${target}, which is never executed (${reason})`);
      }
    }
  }

  for (const { line, target } of proseLinks(posture)) {
    const rule = engineOwner(target, engineLayout);
    if (rule) {
      violations.push(
        `${POSTURE}: line ${line} links ${target}, which is an engine's (${rule}): the page links only Studio's own files and tests`,
      );
    }
  }

  // The other direction. A control can ship with a test and never reach the page; nothing above
  // would notice, because every row it checked was fine.
  for (const file of securityTestFiles) {
    if (!linkedTests.has(file)) {
      violations.push(`${POSTURE}: ${file} is verified by no control row - add the row or delete the test`);
    }
  }

  const missing = PROGRAMME_CONTROL_IDS.filter((id) => !seenIds.includes(id));
  const extra = seenIds.filter((id) => !PROGRAMME_CONTROL_IDS.includes(id));
  if (missing.length > 0) violations.push(`${POSTURE}: missing ${missing.join(", ")} from the control table`);
  if (extra.length > 0) violations.push(`${POSTURE}: rows ${extra.join(", ")} are not in the programme control set`);

  // Presence alone cannot see this: a page carrying all 16 IDs plus a second "0.1" produces
  // neither a missing nor an extra ID, because both filters only ask "is this ID somewhere in the
  // other list" - never "how many times does it appear here".
  const duplicates = [...new Set(seenIds.filter((id, index) => seenIds.indexOf(id) !== index))];
  if (duplicates.length > 0) {
    violations.push(`${POSTURE}: duplicate control id(s) ${duplicates.join(", ")} in the control table`);
  }

  return violations;
}

function main(argv) {
  const rootFlag = argv.indexOf("--root");
  const root = rootFlag === -1 ? path.resolve(import.meta.dirname, "..") : argv[rootFlag + 1];
  const posturePath = path.join(root, POSTURE);
  if (!fs.existsSync(posturePath)) {
    console.error(`ERROR: ${POSTURE} not found in ${root}`);
    process.exit(1);
  }
  const securityDir = path.join(root, SECURITY_TEST_DIR);
  const securityTestFiles = fs.existsSync(securityDir)
    ? fs
        .readdirSync(securityDir)
        .filter((name) => name.endsWith(".test.ts") || name.endsWith(".test.tsx"))
        .map((name) => `${SECURITY_TEST_DIR}/${name}`)
        .sort()
    : [];

  const violations = checkPosture({
    posture: fs.readFileSync(posturePath, "utf8"),
    discoveredTests: discoveredTestFiles(root),
    playwrightConfig: fs.readFileSync(path.join(root, PLAYWRIGHT_CONFIG), "utf8"),
    exists: (target) => fs.existsSync(path.join(root, target)),
    securityTestFiles,
    engineLayout: readEngineLayout(root),
  });

  if (violations.length > 0) {
    for (const violation of violations) console.error(`ERROR: ${violation}`);
    console.error(`\nFix: bring ${POSTURE} back in line with the repository in this PR.`);
    process.exit(1);
  }
  console.log(
    `OK: ${PROGRAMME_CONTROL_IDS.length} controls documented, ${securityTestFiles.length} security tests accounted for`,
  );
}

// CLI entry only when executed directly (the unit test imports this module).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

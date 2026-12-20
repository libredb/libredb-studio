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
 *               plugins repository's SDK at a release tag of the SDK (`PLUGINS_SDK_EVIDENCE`); any other absolute URL is refused
 *   2. RUN      every linked path under tests/ or e2e/ is actually executed by a runner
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
 * Beside them, `checkDeclarations` reads the other direction: a test declares the controls it verifies in the
 * title of a describe, `describe("control 1.1, 3.2: ...")` (`readDeclarations`, from the syntax tree, never by
 * running it), and FORM, NAME, RUN, ACCOUNT, CLAIM, SDK and EQUIVALENCE hold those declarations to the page.
 * `runCheck` runs both sides over a repository root and returns the exit status and the output, which the CLI prints.
 * EQUIVALENCE holds the (file, row) pairs of the Verified by links equal to the declared ones, which is what lets the
 * links leave the page with no evidence lost. `--list` prints each row with the declarations of it.
 *
 * NOT checked, deliberately and stated on the page itself: whether a linked test actually
 * exercises the control it is linked from. No script can decide that honestly. Nor does ENGINE
 * read what a linked file exercises: it reads where the file lives, so a test at a core path that
 * drives one engine is not refused by it.
 *
 * Pure functions below are unit tested in tests/unit/security-check.test.ts.
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { bundledPackages } from "./bundled-set.mjs";

const POSTURE = "docs/SECURITY.md";
const TEST_RUNNER = "tests/run-tests.ts";
const PLAYWRIGHT_CONFIG = "playwright.config.ts";
const SECURITY_TEST_DIR = "tests/security";
const ENGINE_DECLARATIONS = "src/lib/db/engine-declarations";
const LEGACY_PROVIDERS = "src/lib/db/providers";
const GRANT_REGISTER = "src/lib/grant-register/register.json";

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
  "1.14",
  "1.15",
  "1.16",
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

/**
 * The ids the page once held and retired, never reused. A declaration that names one is refused as retired
 * rather than as unknown, so the message says why the row is gone.
 */
const RETIRED_CONTROL_IDS = [
  "3.9",
  "3.10",
  "3.11",
  "3.12",
  "3.13",
  "3.14",
  "3.15",
  "3.16",
  "3.18",
  "3.19",
  "3.20",
  "3.21",
  "3.22",
  "3.25",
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
 * - `engineIds`: every `engines[].id` of the manifest of every package the bundled set lists, read through
 *   `bundledPackages` (scripts/bundled-set.mjs), the one reader of the bundled list;
 * - `legacyDirectories`: every directory `src/lib/db/providers/<family>/<name>/`, whose name is not
 *   always an engine id;
 * - `singleEngineLanguages`: every `grants.statementLanguage` the grant register grants to exactly
 *   one engine.
 *
 * A bundled list the bundled set refuses is thrown with its refusal, and a manifest that is not JSON
 * or has no `engines` array of string ids is refused with an Error naming the file, so the engine ids
 * are never read as empty. The legacy provider directories and the register read as empty where they
 * do not exist. A register that exists but does not have the shape read here is refused with an Error
 * naming the file, so the check never passes on data it could not read.
 */
export function readEngineLayout(root) {
  const engineIds = new Set();
  const legacyDirectories = new Set();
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

  return { engineIds, legacyDirectories, singleEngineLanguages };
}

/**
 * Which rule makes a repository-relative path an engine's own, or null when it is Studio's. The rules,
 * over the layout `readEngineLayout` reads:
 *
 * - a legacy provider's file: `src/lib/db/providers`;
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
 * A file of the provider SDK in the plugins repository at a release tag of the SDK, `@libredb/provider-sdk@<version>`:
 * the one absolute URL a control row may link as evidence, since the SDK's source and tests live there and Studio
 * installs the package it publishes. A branch name, a commit, another package's tag, another repository, another host
 * or another top directory of that repository is refused. That the version is the one Studio pins is held for every
 * tracked file by tests/unit/plugins-repository-links.test.ts.
 */
export const PLUGINS_SDK_EVIDENCE =
  /^https:\/\/github\.com\/libredb\/libredb-studio-plugins\/blob\/@libredb\/provider-sdk@[0-9A-Za-z.+-]+\/sdk\/[^\s#?]+$/;

/** An SDK file at a release tag that is one of the SDK's tests, the only such link a "Verified by" cell counts as a verifier. */
const PLUGINS_SDK_TEST =
  /^https:\/\/github\.com\/libredb\/libredb-studio-plugins\/blob\/@libredb\/provider-sdk@[0-9A-Za-z.+-]+\/sdk\/tests\//;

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
            `${POSTURE}: control ${id} links ${url} in its ${cell} cell, an absolute URL that is not a file under sdk/ of the plugins repository at a release tag of the SDK (\`@libredb/provider-sdk@<version>\`)`,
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

/**
 * The provider SDK's tests that verify a row, by row id: the SDK's tests run in the plugins repository, not by
 * Studio's runners, so no describe of this repository declares them. Each is a test under sdk/tests/ at a release
 * tag of the SDK (`PLUGINS_SDK_TEST`), and the SDK check holds this map equal to what the page's Verified by cells
 * link. That the version is the one Studio pins is held by tests/unit/plugins-repository-links.test.ts.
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
 * registers a describe that runs.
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
 * is a statement of the file's top level, or a statement (or the whole body) of a function passed to an enclosing
 * call on one of the `DECLARING_FORMS` that is placed the same way, up to the top level.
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
 * Whether a `.skipIf(cond)(...)` or `.if(cond)(...)` call never runs, because its condition is the literal `true` or
 * `false` that skips it.
 */
function neverRuns(call) {
  const condition = call.expression;
  if (!ts.isCallExpression(condition) || !ts.isPropertyAccessExpression(condition.expression)) return false;
  const kind = condition.arguments[0]?.kind;
  if (condition.expression.name.text === "skipIf") return kind === ts.SyntaxKind.TrueKeyword;
  if (condition.expression.name.text === "if") return kind === ts.SyntaxKind.FalseKeyword;
  return false;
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
    return ts.forEachChild(node, holds) ?? false;
  };
  return callback !== undefined && holds(callback.body);
}

/**
 * The controls one source file declares, read from its syntax tree and never by running it, so a comment
 * never counts and no test runs. A declaration is a describe whose title starts `control <id>, <id>: `
 * (`DECLARATION`) on one of the `DECLARING_FORMS`, placed where it runs: at the file's top level, or directly in the
 * callback of an enclosing describe on one of the `DECLARING_FORMS` that is itself placed so, at any depth
 * (`misplacement`), and whose callback registers a test that runs (`registersTest`). Returned as `declarations`, each
 * `{ file, line, ids, title }` at the line of its call, and `refusals`, each `{ file, line, reason }`: a title that
 * sets out to declare (`DECLARATION_START`) and sits on a test or on a describe form that is not admitted
 * (`describe.skip`, `describe.todo`, `describe.each`, `describe.only`, `describe.concurrent`, `test.describe.skip`
 * and the like), has substitutions, is malformed, sits inside anything else (an if, a loop, a function no admitted
 * describe calls, a test, a describe form that is not admitted, an expression), or registers no test that runs. Only
 * a literal title on a call whose callee is a chain of names rooted at `describe`, `test` or `it` is read: a title
 * built from a variable or a concatenation, or a call through an alias, is neither counted nor refused, and
 * `EQUIVALENCE` still names a linked row that no readable title declares. A `.tsx` or `.jsx` file, in any case and
 * with any suffix after it, is parsed as TSX.
 */
export function readDeclarations(file, source) {
  const kind = /\.[jt]sx(?:\.|$)/i.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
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
          } else if (misplaced !== null) {
            refusals.push({
              file,
              line,
              reason: `${form} declares a control inside ${misplaced}: a declaration sits only at the file's top level or directly in the callback of a ${ADMITTED} placed the same way`,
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
    ts.forEachChild(node, visit);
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
function declarationsFromRepository(root) {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "tests", "e2e"], { cwd: root, encoding: "utf8" });
  const declarations = [];
  const refusals = [];
  const missing = [];
  for (const file of listed.split("\0")) {
    if (!DECLARATION_CANDIDATE.test(file) || TYPE_DECLARATION.test(file)) continue;
    if (!fs.existsSync(path.join(root, file))) {
      missing.push(file);
      continue;
    }
    const source = fs.readFileSync(path.join(root, file), "utf8");
    if (!MAY_DECLARE.test(source)) continue;
    const read = readDeclarations(file, source);
    declarations.push(...read.declarations);
    refusals.push(...read.refusals);
  }
  return { declarations, refusals, missing };
}

/**
 * The declaration side, beside `checkPosture`'s link side. Returns violation messages (empty = in sync):
 *
 *   FORM         a refusal `readDeclarations` made (a declaration on a test or a describe form that is not admitted,
 *                with substitutions, malformed, outside the top level and the callbacks of admitted describes, or
 *                registering no test), and a declaration in a file no runner executes (`isExecuted`)
 *   NAME         a declaration names a row of the page; a retired id and an unknown one are refused
 *   RUN          every Implemented or Partial row is declared by a test a runner executes
 *   ACCOUNT      every tests/security/*.test.ts(x) file declares a control
 *   CLAIM        a Not implemented row is declared by no test
 *   SDK          every `sdkEvidence` entry names a row and pinned SDK tests, and equals the SDK tests its row links
 *   EQUIVALENCE  the (file, row) pairs of the page's Verified by links are exactly the declared ones, so the links
 *                can leave the page with no evidence lost
 */
export function checkDeclarations({
  posture,
  declarations,
  refusals,
  discoveredTests,
  playwrightConfig,
  securityTestFiles,
  sdkEvidence,
}) {
  const table = findControlTable(parseTables(posture));
  if (!table) return [];
  const violations = [];
  const status = new Map(table.rows.map(([id, , rowStatus]) => [id, rowStatus]));
  const executed = (file) => isExecuted(file, { discoveredTests, playwrightConfig, requireTest: true });

  for (const { file, line, reason } of refusals) violations.push(`${file}:${line}: ${reason}`);

  const declared = new Set();
  const executedDeclared = new Set();
  for (const { file, line, ids } of declarations) {
    const run = executed(file);
    if (!run.executed) {
      violations.push(
        `${file}:${line}: declares control ${ids.join(", ")} in a file no runner executes (${run.reason})`,
      );
    }
    for (const id of ids) {
      declared.add(`${file}\0${id}`);
      if (run.executed) executedDeclared.add(id);
      if (RETIRED_CONTROL_IDS.includes(id)) {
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

  const linked = new Set();
  for (const [id, , , , verified = ""] of table.rows) {
    const pageUrls = linkUrls(verified);
    const evidence = sdkEvidence[id] ?? [];
    for (const url of evidence) {
      if (!pageUrls.includes(url)) {
        violations.push(
          `${sdkSelf}: SDK_EVIDENCE for control ${id} names ${url}, which its Verified by cell does not link`,
        );
      }
    }
    for (const url of pageUrls) {
      if (!evidence.includes(url)) {
        violations.push(
          `${POSTURE}: control ${id} links ${url} in its Verified by cell, which SDK_EVIDENCE does not name`,
        );
      }
    }
    for (const file of linkTargets(verified)) {
      linked.add(`${file}\0${id}`);
      if (!declared.has(`${file}\0${id}`)) {
        violations.push(
          `${POSTURE}: control ${id} links ${file} in its Verified by cell, but no describe of ${file} declares control ${id}`,
        );
      }
    }
  }
  for (const { file, line, ids } of declarations) {
    for (const id of ids) {
      if (status.has(id) && !linked.has(`${file}\0${id}`)) {
        violations.push(
          `${file}:${line}: declares control ${id}, but control ${id}'s Verified by cell does not link ${file}`,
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
export function runCheck(root, argv) {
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
  const { declarations, refusals, missing } = declarationsFromRepository(root);

  if (argv.includes("--list")) out.push(formatListing({ posture, declarations, sdkEvidence: SDK_EVIDENCE }));

  const violations = [
    ...checkPosture({
      posture,
      discoveredTests,
      playwrightConfig,
      exists: (target) => fs.existsSync(path.join(root, target)),
      securityTestFiles,
      engineLayout: readEngineLayout(root),
    }),
    ...checkDeclarations({
      posture,
      declarations,
      refusals,
      discoveredTests,
      playwrightConfig,
      securityTestFiles,
      sdkEvidence: SDK_EVIDENCE,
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
  out.push(
    `OK: ${PROGRAMME_CONTROL_IDS.length} controls, ${declarations.length} declarations in ${files.size} test files, ${securityTestFiles.length} security tests accounted for\n`,
  );
  return { status: 0, stdout: out.join(""), stderr: "" };
}

function main(argv) {
  const rootFlag = argv.indexOf("--root");
  const root = rootFlag === -1 ? path.resolve(import.meta.dirname, "..") : argv[rootFlag + 1];
  const { status, stdout, stderr } = runCheck(root, argv);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = status;
}

// CLI entry only when executed directly (the unit test imports this module).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

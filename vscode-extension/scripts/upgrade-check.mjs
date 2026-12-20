// The upgrade leg (`npm run test:upgrade`): the published VSIX test/upgrade-from.json names, installed into a scratch
// VS Code profile and seeded through its own Add Connection, then a VSIX packed from this tree installed over it in the
// same profile, and every stored item read back. It downloads the published VSIX from the Marketplace, so it runs in
// vscode-extension-insiders.yml, daily and on dispatch, and never in ci.yml's job.
//
// Every VS Code start carries --user-data-dir, --extensions-dir and --password-store=basic (`profileArgs`): without the
// last, a Linux host with no keyring keeps secrets in memory only and the second start would report every secret lost.
// The run directory is .vscode-test/upgrade/ under the extension's root, emptied first; report/ in it holds each
// phase's record and report.json, which the workflow uploads.
// A phase is one start of the VS Code executable with the profile arguments and the stub extension test/upgrade/stub.ts
// as --extensionDevelopmentPath, and never --extensionTestsPath: VS Code keeps the application, profile and workspace
// storage in memory for a start that carries it (`useInMemoryStorage:!!this.environmentService.extensionTestsLocationURI`
// in its mainImpl.js), secret storage with them, so no phase would see what an earlier one stored. The stub runs
// test/upgrade/driver.ts from a copy in the installed extension's folder and, once the driver has written its record,
// quits VS Code, whose shutdown writes the profile's storage; the leg waits for the exit under PHASE_TIMEOUT_MS
// (`phaseOutcome`). Before the quit the stub reverts and closes every editor, and the profile's settings ask nothing
// before the window closes (`profileSettings`), so no modal holds the quit.
// A start without --extensionTestsPath copies none of the extension host's output to stdout, so each phase leaves three
// things in report/ that say where it stood: report/<phase>.trail.log, one timestamped line per step that the stub and
// the driver append synchronously (test/upgrade/trail.ts), so a stopped VS Code keeps every line written before the
// stop; report/<phase>-logs/, VS Code's own logs at trace level (--logsPath, `phaseArgs`); and, when a phase times out,
// the trail's last line in its failure sentence and report/<phase>-timeout.png, taken with ImageMagick's
// `import -window root` just before the stop, or the reason there is none (`screenshotNote`). The phases:
//   seed               the published version: Add Connection for each walked seed of test/upgrade/seeds.mjs, and the
//                      state directory seed's walk, whose test writes a provider's state directory;
//   control            the published version again: its own connections open with no box and the same headers, else
//                      the profile is at fault and the run stops;
//   candidate          the packed candidate's first activation: the checks of `candidateVerdicts`, and the state
//                      directory seed's walk, after which the identity files that seed's provider generated in the
//                      published version must be unchanged in the data directory under the extension's global storage,
//                      which the published version's backend wrote them to and the candidate's reads
//                      (`globalStorageDataDirectory`, `stateIdentityVerdict`, S1);
//   candidate-again    a second start: the same checks;
//   inherited-variable one more start with LIBREDB_BUNDLED_PROVIDERS_DIR in VS Code's environment (`inheritedVariableVerdicts`).
// The listings of the provider state directories, in the version folders and the global storage, are recorded; the Results
// view's saved state is recorded as not exercised, since no published-version phase opens that view.
// `node scripts/upgrade-check.mjs --published` only compares test/upgrade-from.json with the Marketplace's newest
// release; `--from-vsix <file>` reads the published VSIX from a file instead of the Marketplace, by the same SHA-256.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from "@vscode/test-electron";
import {
  declaredFieldEntries,
  HAND_WRITTEN_ENTRIES,
  KEYBINDINGS,
  ROW_LIMIT,
  SEED_TABLE,
  STATE_DIRECTORY_IDENTITY,
  STATE_DIRECTORY_SEED,
  TABLE_SEED_KEY,
  WALKED_SEEDS,
  writeSeedTable,
} from "../test/upgrade/seeds.mjs";
import { isDirectExecution } from "./direct-execution.mjs";
import { isPreRelease } from "./package.mjs";
import { CliFailure, extensionId, installArgs, listArgs, listedVersion, runCli } from "./vsix-install-check.mjs";

/** A failure of the leg itself, printed as its sentence. */
class UpgradeFailure extends Error {}

/** major.minor.patch as three numbers; throws on any other form. */
function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`The version "${version}" is not major.minor.patch.`);
  return match.slice(1).map(Number);
}

/** Negative, zero or positive as a sorts before, with or after b. */
function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let n = 0; n < 3; n += 1) if (x[n] !== y[n]) return x[n] - y[n];
  return 0;
}

/** The next release after `version`: the next even minor, since an odd minor is a pre-release (`isPreRelease`). */
export function nextReleaseVersion(version) {
  const [major, minor] = parseVersion(version);
  return `${major}.${minor + (minor % 2 === 0 ? 2 : 1)}.0`;
}

/**
 * The version the candidate is packed at: the manifest's own once a version step put it above the published one, else
 * the next release, so the installed folder changes its name as in a real update; an install of the same version is no
 * update.
 */
export function candidateVersion(manifestVersion, publishedVersion) {
  return compareVersions(manifestVersion, publishedVersion) > 0
    ? manifestVersion
    : nextReleaseVersion(publishedVersion);
}

/** vsce's arguments: package at `version` into `out`, leaving package.json and git as they are. */
export function candidatePackArgs(version, out) {
  const args = [
    "package",
    version,
    "--no-update-package-json",
    "--no-git-tag-version",
    "--no-dependencies",
    "--out",
    out,
  ];
  return isPreRelease(version) ? [...args, "--pre-release"] : args;
}

/** The profile arguments of every VS Code start of the leg. */
export function profileArgs(dirs) {
  return [`--user-data-dir=${dirs.userData}`, `--extensions-dir=${dirs.extensions}`, "--password-store=basic"];
}

/**
 * The settings.json the profile starts with: what a person writes by hand (the row limit and `connections`), and two
 * settings that keep a modal from holding the stub's quit. window.confirmBeforeClose "never" asks nothing before the
 * window closes; files.hotExit "off" keeps no backup of an unsaved editor, which the next start would restore. The
 * stub reverts and closes every editor before the quit, so hot exit has nothing to keep; were one left, a restored
 * query editor would activate LibreDB before the next phase's driver wraps its API, and with hot exit off it surfaces
 * as a save prompt in the trail and the screenshot instead.
 */
export function profileSettings(connections) {
  return {
    "libredb.query.rowLimit": ROW_LIMIT,
    "libredb.connections": connections,
    "window.confirmBeforeClose": "never",
    "files.hotExit": "off",
  };
}

/**
 * The arguments of a phase's start: the profile, VS Code's own logs at trace level in `logs` (the main process, the
 * renderer and the extension host each write theirs there, since a start without --extensionTestsPath copies none of
 * them to stdout), the stub as the development extension, and the flags runTests of @vscode/test-electron passes, but
 * no --extensionTestsPath, under which VS Code keeps all storage in memory.
 */
export function phaseArgs(dirs, stub, logs) {
  return [
    ...profileArgs(dirs),
    `--logsPath=${logs}`,
    "--log=trace",
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--disable-updates",
    "--skip-welcome",
    "--skip-release-notes",
    "--no-cached-data",
    "--disable-workspace-trust",
    `--extensionDevelopmentPath=${stub}`,
  ];
}

/**
 * The stub's manifest. It activates on "*", at the extension host's start, rather than on onStartupFinished, which
 * fires only after the workbench has restored its views: a restored LibreDB view would activate LibreDB first.
 * It declares the extension's own `engines.vscode` range: VS Code refuses to load a development extension whose range
 * is `*` ("Version specified in `engines.vscode` (*) is not specific enough"), so that stub never activated.
 */
export function stubManifest(vscodeRange) {
  if (typeof vscodeRange !== "string" || vscodeRange.trim() === "" || vscodeRange.trim() === "*") {
    throw new Error(`the stub needs a specific engines.vscode range, not ${JSON.stringify(vscodeRange)}`);
  }
  return {
    name: "upgrade-driver-stub",
    publisher: "libredb-upgrade",
    version: "0.0.0",
    engines: { vscode: vscodeRange },
    activationEvents: ["*"],
    main: "./extension.js",
  };
}

/** How long one phase may run, from the start of VS Code to its exit, before the leg stops it. */
export const PHASE_TIMEOUT_MS = 300_000;

/** The last line of a trail's text: undefined when there is no trail, empty when it holds no line. */
export function lastTrailLine(text) {
  if (text === undefined) return undefined;
  return text.split("\n").findLast((line) => line.trim() !== "") ?? "";
}

/** What the trail says at a timeout: its last line, or that it is empty or was never written. */
function trailClause({ trailFile, lastLine }) {
  if (lastLine === undefined) return `it wrote no trail at ${trailFile}, so the stub never activated`;
  if (lastLine === "") return `its trail ${trailFile} is empty`;
  return `its trail's last line: "${lastLine}" (${trailFile})`;
}

/**
 * What ImageMagick's `import -window root <png>` did at a timeout, from spawnSync's result: where the screen is, or why
 * there is no screenshot.
 */
export function screenshotNote(result, png) {
  if (result.error?.code === "ENOENT") return "no screenshot: ImageMagick's import is not on PATH";
  if (result.error !== undefined) return `no screenshot: import failed: ${result.error.message}`;
  if (result.status !== 0) {
    return `no screenshot: import exited with ${result.status}: ${String(result.stderr).split("\n")[0]}`;
  }
  return `the screen at the timeout: ${png}`;
}

/**
 * A phase's record, when VS Code quit cleanly and neither the driver nor the stub recorded a failure; otherwise throws a
 * sentence naming the phase. `exit` is the process's `code` and `signal`, `timedOut` when the leg stopped it, and then
 * `atTimeout`, the trail's file and last line and the screenshot's note taken before the stop; `record` is the parsed
 * result file, or undefined when there is none.
 */
export function phaseOutcome(name, file, exit, record) {
  if (exit.timedOut) {
    throw new UpgradeFailure(
      `The ${name} phase did not end within ${PHASE_TIMEOUT_MS} ms, so VS Code was stopped; ${trailClause(exit.atTimeout)}; ${exit.atTimeout.screenshot}; ${record === undefined ? `it wrote no record at ${file}` : `its record: ${file}`}.`,
    );
  }
  if (record === undefined) {
    throw new UpgradeFailure(
      `The ${name} phase ended with ${exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`} and wrote no record at ${file}: the driver did not run.`,
    );
  }
  if (record.error !== undefined) {
    throw new UpgradeFailure(`The ${name} phase's driver failed: ${record.error.split("\n")[0]}; its record: ${file}.`);
  }
  if ((record.beforeQuitFailures ?? []).length > 0) {
    throw new UpgradeFailure(
      `The ${name} phase's stub could not prepare the quit: ${record.beforeQuitFailures.join("; ")}; its record: ${file}.`,
    );
  }
  if (exit.code !== 0) {
    throw new UpgradeFailure(
      `The ${name} phase's VS Code exited with ${exit.signal ? `signal ${exit.signal}` : `code ${exit.code}`} instead of quitting cleanly, so the profile's storage may be unwritten; its record: ${file}.`,
    );
  }
  return record;
}

/** The Marketplace's package URL of a version of the extension `<publisher>.<name>`. */
export function marketplaceVsixUrl(id, version) {
  const [publisher, name] = id.split(".");
  return `https://marketplace.visualstudio.com/_apis/public/gallery/publishers/${publisher}/vsextensions/${name}/${version}/vspackage`;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The bytes, when their SHA-256 is the one upgrade-from.json names; throws otherwise. */
export function refuseUnlessPublished(bytes, upgradeFrom, source) {
  const actual = sha256(bytes);
  if (actual !== upgradeFrom.sha256) {
    throw new UpgradeFailure(
      `The VSIX from ${source} has SHA-256 ${actual}, not ${upgradeFrom.sha256}, which test/upgrade-from.json names for ${upgradeFrom.version}; it is refused.`,
    );
  }
  return bytes;
}

const PRE_RELEASE_PROPERTY = "Microsoft.VisualStudio.Code.PreRelease";

/** The highest version an extensionquery answer lists that is not marked pre-release; throws when it lists none. */
export function newestRelease(answer) {
  const versions = answer?.results?.[0]?.extensions?.[0]?.versions ?? [];
  const releases = versions
    .filter((each) => !(each.properties ?? []).some((p) => p.key === PRE_RELEASE_PROPERTY && p.value === "true"))
    .map((each) => each.version)
    .sort(compareVersions);
  const newest = releases.at(-1);
  if (newest === undefined) {
    throw new UpgradeFailure(
      `The Marketplace lists no release of the extension; its answer was ${JSON.stringify(answer).slice(0, 500)}`,
    );
  }
  return newest;
}

/** The sentence when upgrade-from.json does not name the newest release, else undefined. */
export function upgradeFromRefusal(upgradeFrom, newest) {
  if (upgradeFrom.version === newest) return undefined;
  return `The Marketplace's newest release is ${newest}, and test/upgrade-from.json names ${upgradeFrom.version}: move it to ${newest} and that VSIX's SHA-256.`;
}

const READY = /^The LibreDB backend is ready: .*; enabled providers: (.*)\.$/;
const STARTING = /^Starting the LibreDB backend /;
const IGNORED = /^Ignoring the libredb\.connections entry ([^:]+): (.*)$/;
/** ADMISSION_FAILED_LINE of src/backend/start.ts, which the host logs as a stderr line of the child. */
const ADMISSION_FAILED = "The LibreDB backend could not admit its bundled provider packages:";
/**
 * The sentences of the host's refusal of an entry before it opens (`openRefusal` in src/host/connections/profile.ts):
 * a field the engine stores as a secret written in the setting, and a secretFields path the engine does not store as one.
 */
const OPEN_REFUSALS = ["LibreDB keeps secrets in VS Code's secret storage", "does not store as a secret"];
/** What inheritedBundledDirectoryRefusal in src/host/fork-options.ts says of the variable. */
const INHERITED_REFUSAL = "LIBREDB_BUNDLED_PROVIDERS_DIR is set in VS Code's environment";

/** The providers the last ready line names, or undefined when the log holds none. */
export function readyProviders(lines) {
  const ready = lines.findLast((line) => READY.test(line));
  return ready === undefined ? undefined : READY.exec(ready)[1].split(", ");
}

/** Milliseconds from the first start line to the first ready line after it, or undefined. */
export function startToReadyMs(log) {
  const start = log.findIndex((entry) => STARTING.test(entry.line));
  if (start === -1) return undefined;
  const ready = log.slice(start).find((entry) => READY.test(entry.line));
  return ready === undefined ? undefined : ready.at - log[start].at;
}

/** Each ignored entry's id and the reason the load gave. */
export function ignoredEntries(lines) {
  const ignored = {};
  for (const line of lines) {
    const match = IGNORED.exec(line);
    if (match) ignored[match[1]] = match[2];
  }
  return ignored;
}

/** The lines that say the child could not admit its bundled provider packages. */
export function admissionFailures(lines) {
  return lines.filter((line) => line.startsWith(ADMISSION_FAILED));
}

const verdict = (check, pass, detail) => ({ check, pass, detail });
const linesOf = (record) => record.log.map((entry) => entry.line);
const sorted = (values) => [...values].sort();
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Every open with no box, and every listener's headers those of the expected ones. */
function secretVerdicts(record, headers, names) {
  const asked = record.opens.filter((open) => open.boxes > 0);
  const differing = Object.entries(headers).filter(
    ([name, expected]) => !same(new Set(record.headers[name] ?? []), new Set(expected)),
  );
  return [
    verdict(
      names[0],
      asked.length === 0,
      asked.length === 0
        ? `${record.opens.length} opens, no box`
        : `boxes on ${asked.map((open) => `${open.connectionId} (${open.boxes})`).join(", ")}`,
    ),
    verdict(
      names[1],
      differing.length === 0 && Object.keys(headers).length > 0,
      differing.length === 0
        ? JSON.stringify(record.headers)
        : differing
            .map(
              ([name, expected]) =>
                `${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(record.headers[name])}`,
            )
            .join("; "),
    ),
  ];
}

/** The control phase: the published version reads its own secrets again and sends its own headers again. */
export function controlVerdicts(record, headers) {
  return secretVerdicts(record, headers, ["0.4.1 reads its own secrets again", "0.4.1 sends its own headers again"]);
}

/**
 * The candidate's checks over one phase's record, one per stored item. `expectations`:
 * `entries` every seeded entry's id and name, `invalid` the id and refusal of each entry the load ignores, `rowLimit`,
 * `commands` the published manifest's commands, `headers` each listener's headers in the seed phase, `startBudgetMs`,
 * `pickerEngines`, the engine pick of an earlier start, for a record with no walk of its own, `publishedEngines`, the
 * engine pick the published version's Add Connection offered, and `declaredFieldEntries`, the ids of the entries that
 * fill the fields engines declare for themselves.
 * No check reads the Results view's saved state: neither published-version phase opens that view, so the published
 * version saves no state for the candidate to read.
 */
export function candidateVerdicts(record, expectations) {
  const lines = linesOf(record);
  const verdicts = [];
  // A valid entry's node and an invalid entry's node both carry the entry's id as connectionId.
  const listed = new Map(record.root.map((node) => [node.connectionId, node.label]));
  const missing = expectations.entries.filter((entry) => listed.get(entry.id) !== entry.name);
  verdicts.push(
    verdict(
      "every entry lists",
      missing.length === 0 && listed.size === expectations.entries.length,
      missing.length === 0
        ? `${listed.size} root nodes`
        : `not listed by name: ${missing.map((entry) => `${entry.id} (${entry.name})`).join(", ")}; root: ${JSON.stringify([...listed])}`,
    ),
  );
  const ignored = ignoredEntries(lines);
  verdicts.push(
    verdict(
      "only the hand-written invalid entries are ignored",
      JSON.stringify(Object.entries(ignored).sort()) === JSON.stringify(Object.entries(expectations.invalid).sort()),
      JSON.stringify(ignored),
    ),
  );
  verdicts.push(
    ...secretVerdicts(record, expectations.headers, [
      "every secret is read, not asked",
      "the listeners see the headers 0.4.1 sent",
    ]),
  );
  const page = record.selectRows;
  verdicts.push(
    verdict(
      "the seeded table opens",
      page !== undefined && page.rows === expectations.rowLimit && page.hasMore === true,
      JSON.stringify(page),
    ),
  );
  const notOpened = expectations.declaredFieldEntries.filter((id) => {
    const children = record.opens.find((open) => open.connectionId === id)?.children ?? [];
    const refused = children.some((node) =>
      OPEN_REFUSALS.some((sentence) => `${node.label} ${node.message ?? ""}`.includes(sentence)),
    );
    return children.length === 0 || refused;
  });
  verdicts.push(
    verdict(
      "the entries of declared fields open past the host's checks",
      notOpened.length === 0,
      notOpened.length === 0
        ? `${expectations.declaredFieldEntries.length} entries reached their engine`
        : notOpened
            .map((id) => `${id}: ${JSON.stringify(record.opens.find((open) => open.connectionId === id)?.children)}`)
            .join("; "),
    ),
  );
  const absent = expectations.commands.filter((command) => !(record.commands ?? []).includes(command));
  const bound = record.boundDocuments ?? [];
  verdicts.push(
    verdict(
      "the commands and keys are there",
      absent.length === 0 && bound.length > 0,
      `missing commands: ${JSON.stringify(absent)}; bound documents: ${JSON.stringify(bound)}`,
    ),
  );
  const providers = readyProviders(lines);
  const picker = record.walks[0]?.enginePick ?? expectations.pickerEngines;
  const failures = admissionFailures(lines);
  verdicts.push(
    verdict(
      "the packed VSIX serves its packages",
      providers !== undefined && picker !== undefined && same(providers, picker) && failures.length === 0,
      `ready line: ${JSON.stringify(providers)}; picker: ${JSON.stringify(picker)}; admission failures: ${JSON.stringify(failures)}`,
    ),
  );
  const dropped = expectations.publishedEngines.filter((engine) => !(picker ?? []).includes(engine));
  verdicts.push(
    verdict(
      "every engine 0.4.1 offered is served",
      expectations.publishedEngines.length > 0 && picker !== undefined && dropped.length === 0,
      `0.4.1 offered ${expectations.publishedEngines.length}; not offered now: ${JSON.stringify(dropped)}; picker: ${JSON.stringify(picker)}`,
    ),
  );
  const ms = startToReadyMs(record.log);
  verdicts.push(
    verdict(
      "the backend starts within the budget",
      ms !== undefined && ms < expectations.startBudgetMs,
      `${ms} ms of ${expectations.startBudgetMs}`,
    ),
  );
  return verdicts;
}

/** The start with LIBREDB_BUNDLED_PROVIDERS_DIR in VS Code's environment refuses, says why, and forks no child. */
export function inheritedVariableVerdicts(record) {
  const logged = linesOf(record).filter((line) => line.includes(INHERITED_REFUSAL));
  const nodes = record.opens.flatMap((open) => open.children);
  const named = nodes.filter((node) =>
    `${node.label} ${node.message ?? ""} ${node.tooltip ?? ""}`.includes(INHERITED_REFUSAL),
  );
  return [
    verdict("the log names the variable", logged.length > 0, logged[0] ?? "no such line"),
    verdict("the opened node names the variable", named.length > 0, JSON.stringify(nodes)),
    verdict("no backend child runs", record.backendChildren === 0, `${record.backendChildren} children`),
  ];
}

/** Nothing is rewritten: each file keeps the SHA-256 captured before the update. */
export function unchangedFilesVerdict(before, after) {
  const changed = Object.keys(before).filter((file) => before[file] !== after[file]);
  return verdict(
    "nothing is rewritten",
    changed.length === 0,
    changed.length === 0
      ? Object.keys(before).join(", ")
      : changed.map((file) => `${file} changed: ${before[file]} before the update, ${after[file]} now`).join("; "),
  );
}

/**
 * The backend's data directory of the extension `id` in the profile `dirs`: data under the extension's global storage,
 * which VS Code names by the lower-case id. The host has forked its backend with it since #3439, so 0.6.0, the first
 * published version with that change, and every later one write the state directory seed's identity there, and the
 * extension folder's own data stays empty.
 */
export function globalStorageDataDirectory(dirs, id) {
  return join(dirs.userData, "User", "globalStorage", id.toLowerCase(), "data");
}

/**
 * S1: the candidate's data directory holds each of `files`, the identity files the state directory seed's provider
 * generated in the published version (`STATE_DIRECTORY_IDENTITY` in test/upgrade/seeds.mjs), by SHA-256, so a server
 * that trusted the published version's client certificate still trusts the candidate. `before` and `after` are
 * `listing`s of the data directory before the update and after the candidate's test.
 */
export function stateIdentityVerdict(files, before, after) {
  const check = "the state directory's identity files are kept";
  const missing = files.filter((file) => before[file] === undefined);
  if (missing.length > 0) return verdict(check, false, `the published version wrote no ${missing.join(", ")}`);
  const changed = files.filter((file) => before[file] !== after[file]);
  return verdict(
    check,
    changed.length === 0,
    changed.length === 0
      ? files.map((file) => `${file} ${before[file]}`).join("; ")
      : changed.map((file) => `${file}: ${before[file]} before the update, ${after[file] ?? "absent"} now`).join("; "),
  );
}

// The run itself, from here on: it needs a display, so the unit leg covers the helpers above only.

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RUN_DIR = join(ROOT, ".vscode-test", "upgrade");
/** The driver's bundle, written by `node esbuild.mjs --e2e-tests`, and the name of its copy in an installed folder. */
const DRIVER_BUNDLE = join(ROOT, "out", "test", "upgrade", "driver.js");
const DRIVER_COPY = "libredb-upgrade-driver.js";
/** The stub's bundle, written by the same build. */
const STUB_BUNDLE = join(ROOT, "out", "test", "upgrade", "stub.js");
/** The interval from the start line to the ready line the candidate must keep (plan section 3). */
const START_BUDGET_MS = 5000;
const MARKETPLACE_QUERY = "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

async function fetchOk(url, init, what) {
  const response = await fetch(url, init);
  if (!response.ok) throw new UpgradeFailure(`The Marketplace answered ${response.status} to ${what}.`);
  return response;
}

/** Compares upgrade-from.json with the Marketplace's newest release of the extension. */
async function checkPublished(id, upgradeFrom) {
  const response = await fetchOk(
    MARKETPLACE_QUERY,
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json;api-version=3.0-preview.1" },
      // filterType 7 is the extension's name; flags 17 include its versions and their properties.
      body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: id }] }], flags: 17 }),
    },
    "the version query",
  );
  const newest = newestRelease(await response.json());
  const refusal = upgradeFromRefusal(upgradeFrom, newest);
  if (refusal !== undefined) throw new UpgradeFailure(refusal);
  console.log(`test/upgrade-from.json names ${newest}, the Marketplace's newest release of ${id}.`);
}

/** A loopback port free at the time of asking. */
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * Every entry under dir, relative to it: a regular file with its SHA-256, any other entry, a symbolic link included, as
 * "not a file"; empty when dir does not exist. The entry's type is the one the directory read answered, so no second
 * look at the path can disagree with the file read.
 */
export function listing(dir) {
  if (!existsSync(dir)) return {};
  const files = {};
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[relative(dir, full)] = entry.isFile() ? sha256(readFileSync(full)) : "not a file";
    }
  };
  walk(dir);
  return files;
}

/**
 * Starts the VS Code executable itself, not its CLI script, which returns once the window is up, and answers its exit
 * when it quits, or `timedOut` after it was stopped, with `atTimeout`, what `onTimeout` answered just before the stop.
 * It starts in a process group of its own, so a stop ends VS Code's own children too (the leg's job runs on Linux).
 */
function startVSCode(executable, args, env, onTimeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env: { ...process.env, ...env }, stdio: "inherit", detached: true });
    let timedOut = false;
    let atTimeout;
    const timer = setTimeout(() => {
      timedOut = true;
      atTimeout = onTimeout();
      process.kill(-child.pid, "SIGKILL");
    }, PHASE_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve(timedOut ? { code, signal, timedOut, atTimeout } : { code, signal, timedOut });
    });
  });
}

/** The one installed folder of the extension at `version` in the extensions directory. */
function installedFolder(extensions, id, version) {
  const name = `${id.toLowerCase()}-${version}`;
  const folder = join(extensions, name);
  if (!existsSync(join(folder, "package.json"))) {
    throw new UpgradeFailure(
      `${name} is not installed in ${extensions}; it holds ${JSON.stringify(readdirSync(extensions))}.`,
    );
  }
  return folder;
}

/** A walk of the driver's plan: the seed's fields, each value taken from this run. */
function resolveWalk(seed, run, expect) {
  return {
    type: seed.type,
    name: seed.name,
    fields: seed.fields.map((field) => ({ name: field.name, value: field.value(run) })),
    expect,
  };
}

/** Runs the published-to-candidate upgrade end to end and answers the report. */
async function upgrade(fromVsix) {
  const manifest = readJson(join(ROOT, "package.json"));
  const id = extensionId(manifest);
  const upgradeFrom = readJson(join(ROOT, "test", "upgrade-from.json"));
  const versions = readJson(join(ROOT, "test", "vscode-versions.json"));
  rmSync(RUN_DIR, { recursive: true, force: true });
  const at = (...parts) => join(RUN_DIR, ...parts);
  const dirs = { userData: at("user-data"), extensions: at("extensions") };
  for (const dir of ["downloads", "candidate", "report", "stub", join("user-data", "User"), "extensions"]) {
    mkdirSync(at(dir), { recursive: true });
  }
  const report = { upgradeFrom: upgradeFrom.version, phases: [], verdicts: [], recorded: {} };
  const writeReport = () => writeFileSync(at("report", "report.json"), `${JSON.stringify(report, null, 2)}\n`);

  try {
    // 1. The published VSIX, refused unless its SHA-256 is the one upgrade-from.json names.
    const source = fromVsix ?? marketplaceVsixUrl(id, upgradeFrom.version);
    const bytes =
      fromVsix === undefined
        ? Buffer.from(await (await fetchOk(source, {}, `the download of ${upgradeFrom.version}`)).arrayBuffer())
        : readFileSync(fromVsix);
    const published = at("downloads", `libredb-studio-${upgradeFrom.version}.vsix`);
    writeFileSync(published, refuseUnlessPublished(bytes, upgradeFrom, source));

    // 2. The candidate, packed at a version above the published one with no tracked file changed, and checked.
    const version = candidateVersion(manifest.version, upgradeFrom.version);
    report.candidate = version;
    const candidate = at("candidate", `libredb-studio-${version}.vsix`);
    const vsce = createRequire(import.meta.url).resolve("@vscode/vsce/vsce");
    for (const command of [
      [vsce, ...candidatePackArgs(version, candidate)],
      [join(ROOT, "scripts", "check-vsix.mjs"), candidate],
    ]) {
      const result = spawnSync(process.execPath, command, { cwd: ROOT, stdio: "inherit" });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new UpgradeFailure(`${command.join(" ")} exited with ${result.status}.`);
    }

    // 3. The published version, installed with the CLI into the scratch profile.
    const executable = await downloadAndUnzipVSCode({
      version: versions.stable,
      cachePath: join(ROOT, ".vscode-test"),
    });
    const cliArgs = resolveCliArgsFromVSCodeExecutablePath(executable);
    const install = (vsix, expected) => {
      runCli(installArgs(cliArgs, [vsix], dirs));
      const listed = listedVersion(runCli(listArgs(cliArgs, dirs)), id);
      if (listed !== expected) throw new UpgradeFailure(`${id} is listed at ${listed} after installing ${expected}.`);
    };
    install(published, upgradeFrom.version);
    const publishedFolder = installedFolder(dirs.extensions, id, upgradeFrom.version);

    // 4. What a person writes by hand before the first start, and what the seeds reach.
    const run = { tablePath: at("seed-table.db"), ports: {}, refusedPort: await freePort() };
    const declared = declaredFieldEntries(run);
    const userFile = (name) => join(dirs.userData, "User", name);
    const written = [...HAND_WRITTEN_ENTRIES.map((each) => each.entry), ...declared];
    writeFileSync(userFile("settings.json"), `${JSON.stringify(profileSettings(written), null, 2)}\n`);
    writeFileSync(userFile("keybindings.json"), `${JSON.stringify(KEYBINDINGS, null, 2)}\n`);
    await writeSeedTable(run.tablePath);
    const listeners = [];
    for (const seed of WALKED_SEEDS.filter((each) => each.listener !== undefined)) {
      run.ports[seed.listener] = await freePort();
      listeners.push({ name: seed.listener, port: run.ports[seed.listener] });
    }
    // The development extension that runs the driver and quits VS Code (test/upgrade/stub.ts).
    writeFileSync(
      at("stub", "package.json"),
      `${JSON.stringify(stubManifest(readJson(join(ROOT, "package.json")).engines.vscode), null, 2)}\n`,
    );
    copyFileSync(STUB_BUNDLE, at("stub", "extension.js"));

    const phase = async (name, folder, plan, env = {}) => {
      const resultFile = at("report", `${name}.json`);
      const trailFile = at("report", `${name}.trail.log`);
      const planFile = at(`plan-${name}.json`);
      const driver = join(folder, DRIVER_COPY);
      writeFileSync(
        planFile,
        JSON.stringify({ phase: name, resultFile, extensionId: id, driver, listeners, ...plan }, null, 2),
      );
      copyFileSync(DRIVER_BUNDLE, driver);
      console.log(`The ${name} phase starts VS Code ${versions.stable} with ${relative(dirs.extensions, folder)}.`);
      const started = Date.now();
      // Read just before the stop: the trail as the stub and the driver left it, and the screen, when import is there.
      const onTimeout = () => {
        const png = at("report", `${name}-timeout.png`);
        const shot = spawnSync("import", ["-window", "root", png], { encoding: "utf8", timeout: 30_000 });
        return {
          trailFile,
          lastLine: lastTrailLine(existsSync(trailFile) ? readFileSync(trailFile, "utf8") : undefined),
          screenshot: screenshotNote(shot, png),
        };
      };
      let exit;
      try {
        exit = await startVSCode(
          executable,
          phaseArgs(dirs, at("stub"), at("report", `${name}-logs`)),
          { LIBREDB_UPGRADE_PLAN: planFile, LIBREDB_UPGRADE_TRAIL: trailFile, ...env },
          onTimeout,
        );
      } finally {
        rmSync(driver, { force: true });
      }
      report.phases.push({ phase: name, ...exit, ms: Date.now() - started });
      return phaseOutcome(name, resultFile, exit, existsSync(resultFile) ? readJson(resultFile) : undefined);
    };

    // 5. Phase A: the published version seeds through its own Add Connection.
    const walked = WALKED_SEEDS.map((seed) => resolveWalk(seed, run, "saved"));
    const stateWalk = resolveWalk(STATE_DIRECTORY_SEED, run, "refused");
    const seed = await phase("seed", publishedFolder, { walks: [...walked, stateWalk], opens: [] });
    const savedIds = Object.fromEntries(WALKED_SEEDS.map((each, n) => [each.key, seed.walks[n].savedId]));
    const httpIds = WALKED_SEEDS.filter((each) => each.listener !== undefined).map((each) => savedIds[each.key]);

    // 6. Phase A2, the control: a failure here is the profile's, so the run stops.
    const tableId = savedIds[TABLE_SEED_KEY];
    const control = await phase("control", publishedFolder, { walks: [], opens: [tableId, ...httpIds] });
    const controlVerdictsFound = controlVerdicts(control, seed.headers);
    report.verdicts.push(...controlVerdictsFound.map((each) => ({ phase: "control", ...each })));
    if (controlVerdictsFound.some((each) => !each.pass)) {
      throw new UpgradeFailure(
        "The control phase failed: the profile does not keep what the published version stored.",
      );
    }

    // 7. What the update must keep, captured before it.
    const userFiles = () => ({
      "settings.json": sha256(readFileSync(userFile("settings.json"))),
      "keybindings.json": sha256(readFileSync(userFile("keybindings.json"))),
    });
    const before = userFiles();
    const dataDirectory = globalStorageDataDirectory(dirs, id);
    report.recorded.stateDirectory = {
      beforeUpdate: listing(dataDirectory),
      publishedFolderBeforeUpdate: listing(join(publishedFolder, "data")),
    };

    // 8. The candidate, installed with the CLI into the same profile.
    install(candidate, version);
    const candidateFolder = installedFolder(dirs.extensions, id, version);
    report.recorded.stateDirectory.publishedFolderAfterInstall = existsSync(publishedFolder);

    // 9 to 11. The candidate's starts.
    const valid = HAND_WRITTEN_ENTRIES.filter((each) => each.refusal === undefined).map((each) => each.entry.id);
    const opens = [...Object.values(savedIds), ...valid, ...declared.map((entry) => entry.id)];
    const candidatePlan = {
      opens,
      selectRows: { connectionId: tableId, relation: SEED_TABLE.name },
      bindEditor: { connectionId: tableId },
      refreshThenOpen: tableId,
    };
    const publishedManifest = readJson(join(publishedFolder, "package.json"));
    const expectations = {
      entries: [
        ...WALKED_SEEDS.map((each) => ({ id: savedIds[each.key], name: each.name })),
        ...HAND_WRITTEN_ENTRIES.map((each) => ({ id: each.entry.id, name: each.entry.name })),
        ...declared.map((entry) => ({ id: entry.id, name: entry.name })),
      ],
      invalid: Object.fromEntries(
        HAND_WRITTEN_ENTRIES.filter((each) => each.refusal !== undefined).map((each) => [each.entry.id, each.refusal]),
      ),
      rowLimit: ROW_LIMIT,
      commands: publishedManifest.contributes.commands.map((each) => each.command),
      headers: seed.headers,
      startBudgetMs: START_BUDGET_MS,
      pickerEngines: undefined,
      // The engine pick of the published version's first walk.
      publishedEngines: seed.walks[0].enginePick,
      declaredFieldEntries: declared.map((entry) => entry.id),
    };
    report.recorded.viewState =
      "not exercised: neither published-version phase opens the Results view, so the published version saves no view state for the candidate to read";
    const first = await phase("candidate", candidateFolder, { ...candidatePlan, walks: [stateWalk] });
    report.recorded.stateDirectory.extensionsDirAtActivation = first.extensionsDirAtActivation;
    report.recorded.stateDirectory.afterCandidateTest = {
      published: listing(join(publishedFolder, "data")),
      candidate: listing(join(candidateFolder, "data")),
      candidateGlobalStorage: listing(dataDirectory),
    };
    report.recorded.startToReadyMs = { candidate: startToReadyMs(first.log) };
    report.verdicts.push(
      ...[
        ...candidateVerdicts(first, expectations),
        unchangedFilesVerdict(before, userFiles()),
        stateIdentityVerdict(
          STATE_DIRECTORY_IDENTITY,
          report.recorded.stateDirectory.beforeUpdate,
          listing(dataDirectory),
        ),
      ].map((each) => ({
        phase: "candidate",
        ...each,
      })),
    );
    const again = await phase("candidate-again", candidateFolder, { ...candidatePlan, walks: [] });
    report.recorded.startToReadyMs["candidate-again"] = startToReadyMs(again.log);
    report.verdicts.push(
      ...[
        ...candidateVerdicts(again, { ...expectations, pickerEngines: first.walks[0].enginePick }),
        unchangedFilesVerdict(before, userFiles()),
      ].map((each) => ({ phase: "candidate-again", ...each })),
    );
    const inherited = await phase(
      "inherited-variable",
      candidateFolder,
      { walks: [], opens: [tableId] },
      { LIBREDB_BUNDLED_PROVIDERS_DIR: at("inherited-providers") },
    );
    report.verdicts.push(
      ...inheritedVariableVerdicts(inherited).map((each) => ({ phase: "inherited-variable", ...each })),
    );
  } catch (error) {
    report.failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    writeReport();
  }
  return report;
}

async function main(argv) {
  const manifest = readJson(join(ROOT, "package.json"));
  const upgradeFrom = readJson(join(ROOT, "test", "upgrade-from.json"));
  if (argv[0] === "--published" && argv.length === 1) {
    await checkPublished(extensionId(manifest), upgradeFrom);
    return;
  }
  if (argv.length !== 0 && !(argv[0] === "--from-vsix" && argv.length === 2)) {
    throw new UpgradeFailure("Usage: node scripts/upgrade-check.mjs [--published | --from-vsix <file>]");
  }
  const report = await upgrade(argv[1]);
  for (const each of report.verdicts) {
    console.log(`${each.pass ? "PASS" : "FAIL"} ${each.phase}: ${each.check}: ${each.detail}`);
  }
  console.log(`Recorded, not judged: ${JSON.stringify(report.recorded, null, 2)}`);
  const failed = report.verdicts.filter((each) => !each.pass).length;
  if (failed > 0)
    throw new UpgradeFailure(`${failed} checks failed; the report is ${join(RUN_DIR, "report", "report.json")}.`);
  console.log(`The upgrade from ${report.upgradeFrom} to ${report.candidate} kept every stored item.`);
}

// No top-level await: the unit leg loads this module through tsx's CommonJS transform.
if (isDirectExecution(process.argv[1], import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof UpgradeFailure || error instanceof CliFailure ? error.message : error);
    process.exit(1);
  });
}

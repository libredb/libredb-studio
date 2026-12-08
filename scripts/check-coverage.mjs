#!/usr/bin/env node
// Enforce the line coverage floors on the merged lcov report.
//
// By the owner's decision of 2026-12-08 (#3184) the gate holds two floors over the DA
// records it reads: WHOLE_REPORT_FLOOR_PERCENT of the lines of the whole report, and
// AREA_FLOOR_PERCENT of the lines of each area. An area is `src/` as a whole, or one
// workspace package, the records under `packages/<name>/src/`. Both floors are fixed
// numbers taken from the measured report, not a ratchet. The whole report floor holds
// the total close to where it stands; the area floor keeps a small package from hiding
// its gaps in that total, and moves with a package when it leaves the repository.
// Under either floor this guard fails CI, naming what failed, the whole report or an
// area, and prints that one's uncovered file:line ranges; at or above both it prints
// one line per floor. The gate reads the full merged report: a partial run's merge
// covers too little to pass. Measurement quirks (phantom lines from load-only
// processes, non-executable lines) are already handled upstream by
// scripts/merge-lcov.mjs, so anything this script flags is a genuine uncovered line.
//
// The merge keeps only records under src/ and packages/<name>/src/, so a record under
// neither means the script was given a raw or foreign report: it is refused by name,
// never counted. The VS Code extension runs this script on its own report, whose
// paths are relative to vscode-extension/ and all under src/, so there it is one area
// and the whole report floor is the one that binds.
//
// The project held 100% from 2026-07-14 (#192/#195/#196) and an 80% floor from
// 2026-11-29 (#2721). Once the provider packages have left the repository, Studio's
// source is checked at 100% line coverage (#3313).
//
// With --packages-from=<root>, every workspace package under <root> that has a src/
// directory (scripts/workspace-packages.mjs) must contribute at least one record:
// a package no test loads has no record at all, so it could never show a gap. The
// root's coverage:check passes it; a partial run's merge and the VS Code extension's
// gate do not, since a package they never load rightly contributes nothing there.

import fs from "node:fs";
import path from "node:path";
import { isPackageSourcePath, workspacePackageDirectories } from "./workspace-packages.mjs";

/** The share of the whole report's DA records that must have hits, in whole percent. */
const WHOLE_REPORT_FLOOR_PERCENT = 99;

/** The share of each area's DA records that must have hits, in whole percent. */
const AREA_FLOOR_PERCENT = 90;

/** The area of a record's path: `src/`, `packages/<name>`, or null for a path under neither. */
function areaOf(file) {
  if (file.startsWith("src/")) return "src/";
  if (isPackageSourcePath(file)) return file.split("/").slice(0, 2).join("/");
  return null;
}

function compressRanges(lines) {
  if (lines.length === 0) return "";
  const out = [];
  let start = lines[0];
  let end = lines[0];
  for (const n of lines.slice(1)) {
    if (n === end + 1) {
      end = n;
      continue;
    }
    out.push(start === end ? `${start}` : `${start}-${end}`);
    start = n;
    end = n;
  }
  out.push(start === end ? `${start}` : `${start}-${end}`);
  return out.join(",");
}

/** `{ reportPath, packagesFrom }` from the command line; exits 1 on a --packages-from with no directory. */
function parseArguments(args) {
  const option = args.find((arg) => arg === "--packages-from" || arg.startsWith("--packages-from="));
  const positional = args.filter((arg) => arg !== option);
  const packagesFrom = option === undefined ? null : option.slice("--packages-from=".length);
  if (packagesFrom === "") {
    console.error("check-coverage: --packages-from needs a directory, as in --packages-from=.");
    process.exit(1);
  }
  return { reportPath: positional[0] || "coverage/lcov.info", packagesFrom };
}

/** The workspace packages under `root` that have a src/ directory and no record in `files`. */
function packagesWithoutRecords(root, files) {
  return workspacePackageDirectories(root).filter(
    (directory) =>
      fs.existsSync(path.join(root, directory, "src")) && !files.some((file) => file.startsWith(`${directory}/src/`)),
  );
}

/** `covered/total lines (percent%)`, truncated, never rounded, so a share just under a floor never prints as it. */
function share({ covered, total }) {
  return `${covered}/${total} lines (${(Math.floor((10000 * covered) / total) / 100).toFixed(2)}%)`;
}

/** Whether `count` holds `floorPercent`, compared in integers. */
function holds(count, floorPercent) {
  return count.covered * 100 >= floorPercent * count.total;
}

/** Prints the uncovered ranges of `gaps`, the file with the most uncovered lines first. */
function printGaps(subject, gaps) {
  console.error(`Uncovered lines of ${subject}:`);
  for (const [file, lines] of [...gaps.entries()].sort((a, b) => b[1].length - a[1].length)) {
    lines.sort((a, b) => a - b);
    console.error(`  ${file}: ${lines.length} line(s) [${compressRanges(lines)}]`);
  }
}

function main() {
  const { reportPath, packagesFrom } = parseArguments(process.argv.slice(2));

  let content;
  try {
    content = fs.readFileSync(reportPath, "utf8");
  } catch {
    console.error(`check-coverage: cannot read ${reportPath}: run \`bun run test:coverage\` first`);
    process.exit(1);
  }

  const whole = { covered: 0, total: 0 };
  const areas = new Map();
  const gaps = new Map();
  const files = [];
  const outside = [];
  let currentFile = "";
  let currentArea = null;

  for (const line of content.split("\n")) {
    if (line.startsWith("SF:")) {
      // A path written on Windows (c8 writes SF:src\x.ts there) is read with forward
      // slashes, as scripts/merge-lcov.mjs reads it, so it lands in its area.
      currentFile = line.slice(3).trim().replaceAll("\\", "/");
      currentArea = areaOf(currentFile);
      files.push(currentFile);
      if (currentArea === null) outside.push(currentFile);
    } else if (line.startsWith("DA:")) {
      // Gate contract: fail loudly on malformed input instead of producing
      // confusing output (empty filenames, NaN line numbers). The optional
      // third lcov field (checksum) is tolerated and ignored.
      if (!currentFile) {
        console.error(`check-coverage: malformed lcov: DA record before any SF record: "${line}"`);
        process.exit(1);
      }
      const [lineNoRaw, hitsRaw] = line.slice(3).split(",");
      const lineNo = Number(lineNoRaw);
      const hits = Number(hitsRaw);
      if (!Number.isFinite(lineNo) || !Number.isFinite(hits)) {
        console.error(`check-coverage: malformed lcov: non-numeric DA record: "${line}"`);
        process.exit(1);
      }
      if (currentArea === null) continue;
      const area = areas.get(currentArea) || { covered: 0, total: 0 };
      areas.set(currentArea, area);
      whole.total += 1;
      area.total += 1;
      if (hits > 0) {
        whole.covered += 1;
        area.covered += 1;
      } else {
        const fileGaps = gaps.get(currentFile) || [];
        fileGaps.push(lineNo);
        gaps.set(currentFile, fileGaps);
      }
    }
  }

  if (outside.length > 0) {
    const named = [...new Set(outside)].sort();
    console.error(
      `check-coverage: FAIL, ${named.length} record(s) in ${reportPath} are under neither src/ nor packages/<name>/src/, so no area holds them:`,
    );
    for (const file of named) console.error(`  ${file}`);
    console.error(
      "The gate reads the report scripts/merge-lcov.mjs writes, which keeps only those paths; a raw or foreign report is not one.",
    );
    process.exit(1);
  }

  if (packagesFrom !== null) {
    const missing = packagesWithoutRecords(packagesFrom, files);
    if (missing.length > 0) {
      console.error(
        `check-coverage: FAIL, ${missing.length} workspace package(s) have source and no record in ${reportPath}:`,
      );
      for (const directory of missing) {
        console.error(`  ${directory}: no coverage record under ${directory}/src/, so no test loads its source`);
      }
      process.exit(1);
    }
  }

  if (whole.total === 0) {
    console.error(`check-coverage: ${reportPath} contains no DA records`);
    process.exit(1);
  }

  let failed = false;

  if (holds(whole, WHOLE_REPORT_FLOOR_PERCENT)) {
    console.log(
      `check-coverage: OK, the whole report: ${share(whole)}, at or above the ${WHOLE_REPORT_FLOOR_PERCENT}% floor`,
    );
  } else {
    failed = true;
    console.error(
      `check-coverage: FAIL, the whole report: ${share(whole)}, below the ${WHOLE_REPORT_FLOOR_PERCENT}% floor`,
    );
    printGaps("the whole report", gaps);
  }

  const byName = [...areas.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const under = byName.filter(([, count]) => !holds(count, AREA_FLOOR_PERCENT));
  if (under.length === 0) {
    // The lowest share, compared without division (a/b < c/d is a*d < c*b for positive
    // totals); on a tie the first in name order stays.
    const [lowestName, lowest] = byName.reduce((low, next) =>
      next[1].covered * low[1].total < low[1].covered * next[1].total ? next : low,
    );
    console.log(
      `check-coverage: OK, ${byName.length} area(s), each at or above the ${AREA_FLOOR_PERCENT}% floor; the lowest is ${lowestName}: ${share(lowest)}`,
    );
  } else {
    failed = true;
    for (const [name, count] of under) {
      console.error(`check-coverage: FAIL, ${name}: ${share(count)}, below the ${AREA_FLOOR_PERCENT}% floor`);
      printGaps(name, new Map([...gaps.entries()].filter(([file]) => areaOf(file) === name)));
    }
  }

  if (failed) process.exit(1);
}

main();

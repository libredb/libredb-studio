#!/usr/bin/env node
// Enforce the line coverage floors on the merged lcov report.
//
// By the owner's decision of 2026-12-08 (#3184) the gate holds two floors over the DA
// records it reads: WHOLE_REPORT_FLOOR_PERCENT of the lines of the whole report, and
// SOURCE_FLOOR_PERCENT of the lines of `src/` as a whole. Both floors are fixed
// numbers taken from the measured report, not a ratchet.
// Under either floor this guard fails CI, naming what failed, the whole report or
// src/, and prints that one's uncovered file:line ranges; at or above both it prints
// one line per floor. The gate reads the full merged report: a partial run's merge
// covers too little to pass. Measurement quirks (phantom lines from load-only
// processes, non-executable lines) are already handled upstream by
// scripts/merge-lcov.mjs, so anything this script flags is a genuine uncovered line.
//
// The merge keeps only records under src/, so a record outside it means the script
// was given a raw or foreign report: it is refused by name, never counted. The VS Code
// extension runs this script on its own report, whose paths are relative to
// vscode-extension/ and all under src/, so there the whole report floor is the one
// that binds.
//
// The project held 100% from 2026-07-14 (#192/#195/#196) and an 80% floor from
// 2026-11-29 (#2721). Once the provider packages have left the repository, Studio's
// source is checked at 100% line coverage (#3313).

import fs from "node:fs";

/** The share of the whole report's DA records that must have hits, in whole percent. */
const WHOLE_REPORT_FLOOR_PERCENT = 99;

/** The share of the DA records under src/ that must have hits, in whole percent. */
const SOURCE_FLOOR_PERCENT = 90;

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
  const reportPath = process.argv[2] || "coverage/lcov.info";

  let content;
  try {
    content = fs.readFileSync(reportPath, "utf8");
  } catch {
    console.error(`check-coverage: cannot read ${reportPath}: run \`bun run test:coverage\` first`);
    process.exit(1);
  }

  const whole = { covered: 0, total: 0 };
  const gaps = new Map();
  const outside = [];
  let currentFile = "";
  let currentInSource = false;

  for (const line of content.split("\n")) {
    if (line.startsWith("SF:")) {
      // A path written on Windows (c8 writes SF:src\x.ts there) is read with forward
      // slashes, as scripts/merge-lcov.mjs reads it, so it lands under src/.
      currentFile = line.slice(3).trim().replaceAll("\\", "/");
      currentInSource = currentFile.startsWith("src/");
      if (!currentInSource) outside.push(currentFile);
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
      if (!currentInSource) continue;
      whole.total += 1;
      if (hits > 0) {
        whole.covered += 1;
      } else {
        const fileGaps = gaps.get(currentFile) || [];
        fileGaps.push(lineNo);
        gaps.set(currentFile, fileGaps);
      }
    }
  }

  if (outside.length > 0) {
    const named = [...new Set(outside)].sort();
    console.error(`check-coverage: FAIL, ${named.length} record(s) in ${reportPath} are outside src/:`);
    for (const file of named) console.error(`  ${file}`);
    console.error(
      "The gate reads the report scripts/merge-lcov.mjs writes, which keeps only those paths; a raw or foreign report is not one.",
    );
    process.exit(1);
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

  if (holds(whole, SOURCE_FLOOR_PERCENT)) {
    console.log(`check-coverage: OK, src/: ${share(whole)}, at or above the ${SOURCE_FLOOR_PERCENT}% floor`);
  } else {
    failed = true;
    console.error(`check-coverage: FAIL, src/: ${share(whole)}, below the ${SOURCE_FLOOR_PERCENT}% floor`);
    printGaps("src/", gaps);
  }

  if (failed) process.exit(1);
}

main();

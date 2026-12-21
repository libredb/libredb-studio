#!/usr/bin/env node
// Enforce line coverage on the merged lcov report.
//
// Without --every-line (the owner's decision of 2026-12-08, #3184) it holds two floors over the DA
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
// 2026-11-29 (#2721).
//
// With --every-line=<list>, Studio's own gate since the provider packages left the
// repository (#3313, the owner's decision of 2026-12-13), the floors give way to a
// stricter rule: every DA record under src/ has hits, except the lines the accepted
// list names. The list (scripts/coverage-accepted-lines.json) holds each block of
// source that no test can run, a raise for a state an earlier check already refuses,
// by its file and its lines' trimmed text, with the reason and the issue that removes
// it. It only shrinks: an entry whose block is not in its file, is in it more than
// once, holds a line that runs or that the report does not measure, or names a line
// another entry names fails the gate, so a change that makes a listed line run or
// deletes it removes the entry in the same change. The VS Code extension keeps the
// two floors (it is outside #3313).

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

/** The members an accepted entry states, each required: no other member is read. */
const ENTRY_MEMBERS = ["file", "lines", "reason", "until"];

/** Exits naming `listPath` as a malformed accepted list, for `why`. */
function malformedList(listPath, why) {
  console.error(`check-coverage: malformed accepted list ${listPath}: ${why}`);
  process.exit(1);
}

/**
 * The entries of the accepted list at `listPath`, each checked for its form: a `file` under src/, a non-empty block of
 * `lines`, each its own trimmed text, a `reason` and the issue it waits on (`until`), and no other member.
 */
function readAcceptedList(listPath) {
  let text;
  try {
    text = fs.readFileSync(listPath, "utf8");
  } catch {
    console.error(`check-coverage: cannot read the accepted list ${listPath}`);
    process.exit(1);
  }
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    malformedList(listPath, `not JSON (${error.message})`);
  }
  if (list === null || typeof list !== "object" || !Array.isArray(list.accepted)) {
    malformedList(listPath, "it names no `accepted` array");
  }
  list.accepted.forEach((entry, index) => {
    const at = `entry ${index + 1}`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry))
      malformedList(listPath, `${at} is no object`);
    const unknown = Object.keys(entry).filter((member) => !ENTRY_MEMBERS.includes(member));
    if (unknown.length > 0) malformedList(listPath, `${at} states ${unknown.join(", ")}, which no entry states`);
    const { file, lines, reason, until } = entry;
    if (typeof file !== "string" || !file.startsWith("src/")) malformedList(listPath, `${at} names no file under src/`);
    if (!Array.isArray(lines) || lines.length === 0) malformedList(listPath, `${at} names no lines`);
    for (const line of lines) {
      if (typeof line !== "string" || line === "" || line !== line.trim()) {
        malformedList(listPath, `${at} holds a line that is not its own non-empty trimmed text`);
      }
    }
    if (typeof reason !== "string" || reason === "") malformedList(listPath, `${at} states no reason`);
    if (typeof until !== "string" || until === "") malformedList(listPath, `${at} names no issue it waits on`);
  });
  return list.accepted;
}

/**
 * The every-line rule over `hitsByFile` (file to line to hits): each entry of the accepted list at `listPath` resolves
 * to its block's line numbers, every one of them measured and not run, and every line that does not run is one of
 * them. Exits 1 naming each stale entry and each line no entry names; prints one line when both hold.
 */
function checkEveryLine(listPath, hitsByFile, whole, gaps) {
  const entries = readAcceptedList(listPath);
  const problems = [];
  const accepted = new Map();
  for (const { file, lines } of entries) {
    const subject = `${file} ${JSON.stringify(lines[0])}`;
    let source;
    try {
      source = fs
        .readFileSync(file, "utf8")
        .split("\n")
        .map((line) => line.trim());
    } catch {
      problems.push(`${subject}: the file cannot be read`);
      continue;
    }
    const starts = [];
    for (let index = 0; index + lines.length <= source.length; index += 1) {
      if (lines.every((text, offset) => source[index + offset] === text)) starts.push(index + 1);
    }
    if (starts.length === 0) {
      problems.push(`${subject}: the block is not in the file; remove the entry from ${listPath}`);
      continue;
    }
    if (starts.length > 1) {
      problems.push(`${subject}: the block is in the file ${starts.length} times; name a block found once`);
      continue;
    }
    const hits = hitsByFile.get(file);
    if (hits === undefined) {
      problems.push(`${subject}: the report holds no record of the file`);
      continue;
    }
    const claimed = accepted.get(file) || new Set();
    for (let lineNo = starts[0]; lineNo < starts[0] + lines.length; lineNo += 1) {
      if (!hits.has(lineNo)) problems.push(`${subject}: line ${lineNo} is not measured`);
      else if (hits.get(lineNo) > 0)
        problems.push(`${subject}: line ${lineNo} runs; remove the entry from ${listPath}`);
      if (claimed.has(lineNo)) problems.push(`${file}: line ${lineNo} is named by two entries`);
      claimed.add(lineNo);
    }
    accepted.set(file, claimed);
  }

  const unlisted = new Map();
  let listedCount = 0;
  for (const [file, lineNos] of gaps) {
    const claimed = accepted.get(file) || new Set();
    const open = lineNos.filter((lineNo) => !claimed.has(lineNo));
    listedCount += lineNos.length - open.length;
    if (open.length > 0) unlisted.set(file, open);
  }

  if (problems.length > 0) {
    console.error(`check-coverage: FAIL, ${problems.length} problem(s) with the accepted list ${listPath}:`);
    for (const problem of problems) console.error(`  ${problem}`);
  }
  if (unlisted.size > 0) {
    const count = [...unlisted.values()].reduce((sum, open) => sum + open.length, 0);
    console.error(
      `check-coverage: FAIL, ${count} line(s) of src/ do not run and are not on the accepted list ${listPath}:`,
    );
    printGaps("src/ the list does not name", unlisted);
  }
  if (problems.length > 0 || unlisted.size > 0) process.exit(1);
  console.log(
    `check-coverage: OK, every line of src/ runs but the ${listedCount} the accepted list names: ${whole.covered}/${whole.total} lines`,
  );
}

/** The report path and the accepted list of the every-line mode, or null for the floors, from `args`. */
function readArguments(args) {
  let everyLine = null;
  const positional = [];
  for (const arg of args) {
    if (arg.startsWith("--every-line=")) everyLine = arg.slice("--every-line=".length);
    else if (arg.startsWith("--")) {
      console.error(`check-coverage: unknown option ${arg}`);
      process.exit(1);
    } else positional.push(arg);
  }
  return { reportPath: positional[0] || "coverage/lcov.info", everyLine };
}

function main() {
  const { reportPath, everyLine } = readArguments(process.argv.slice(2));

  let content;
  try {
    content = fs.readFileSync(reportPath, "utf8");
  } catch {
    console.error(`check-coverage: cannot read ${reportPath}: run \`bun run test:coverage\` first`);
    process.exit(1);
  }

  const whole = { covered: 0, total: 0 };
  const gaps = new Map();
  const hitsByFile = new Map();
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
      const fileHits = hitsByFile.get(currentFile) || new Map();
      fileHits.set(lineNo, (fileHits.get(lineNo) || 0) + hits);
      hitsByFile.set(currentFile, fileHits);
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

  if (everyLine !== null) {
    checkEveryLine(everyLine, hitsByFile, whole, gaps);
    return;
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

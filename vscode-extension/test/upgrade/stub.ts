// The upgrade leg's development extension (scripts/upgrade-check.mjs): each phase starts VS Code with this stub as its
// --extensionDevelopmentPath and no --extensionTestsPath, since VS Code keeps all storage in memory for a start that
// carries --extensionTestsPath, and the leg reads back what an earlier start stored. The stub activates at the
// extension host's start ("*"), loads the driver copied into the installed LibreDB folder, so the driver's
// require("vscode") answers that extension's API object, and starts it before returning, so the driver's capture is
// installed before LibreDB activates. When the driver settles it reverts and closes every editor, so no save prompt
// holds the quit, leaves no LibreDB view open, which would activate LibreDB at the next start before the driver could
// wrap its API, and quits VS Code, whose shutdown writes the profile's storage to disk.
// Each of those steps is a line of the phase's trail (test/upgrade/trail.ts), and a step that fails is written to the
// trail and, as beforeQuitFailures, to the record, which fails the phase; the quit is still issued.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as vscode from "vscode";
import { firstLine, TRAIL_VARIABLE, trail } from "./trail";

/** The environment variable that names the phase's plan file, which the driver reads too. */
const PLAN_VARIABLE = "LIBREDB_UPGRADE_PLAN";

const REVERT_AND_CLOSE = "workbench.action.revertAndCloseActiveEditor";

interface StubPlan {
  readonly phase: string;
  readonly resultFile: string;
  /** The driver's copy in the installed extension's folder. */
  readonly driver: string;
}

const step = (line: string): void => trail("stub", line);

/** Runs the driver; a failure before the driver wrote its record is written as the record, so the phase names it. */
export async function drive(plan: StubPlan): Promise<void> {
  try {
    step(`driver loads: ${plan.driver}`);
    // A plain require: the driver is CommonJS at an absolute path known only at run time.
    const driver = createRequire(__filename)(plan.driver) as { run(): Promise<void> };
    step("driver loaded, runs");
    await driver.run();
    step("driver settled: ok");
  } catch (error) {
    step(`driver settled: failed: ${firstLine(error)}`);
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      // "wx" creates the record only where none exists, so a record the driver wrote before it failed is kept.
      writeFileSync(plan.resultFile, `${JSON.stringify({ phase: plan.phase, error: message }, null, 2)}\n`, {
        flag: "wx",
      });
    } catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError;
    }
  }
}

/** The phase's record as the driver wrote it, or one that names only the phase when the driver wrote none. */
function readRecord(plan: StubPlan): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(plan.resultFile, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { phase: plan.phase };
    throw error;
  }
}

/** Runs one command and writes it to the trail; answers its failure as a sentence, or undefined. */
async function command(id: string): Promise<string | undefined> {
  step(`${id}: issued`);
  try {
    await vscode.commands.executeCommand(id);
    step(`${id}: done`);
    return undefined;
  } catch (error) {
    step(`${id}: failed: ${firstLine(error)}`);
    return `${id} failed: ${firstLine(error)}`;
  }
}

const openTabs = (): readonly vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs);

/** Reverts and closes the active editor until none is open; answers why one stayed open, or undefined. */
async function closeEditors(): Promise<string | undefined> {
  let open = openTabs().length;
  step(`open editors: ${open}`);
  while (open > 0) {
    const failure = await command(REVERT_AND_CLOSE);
    if (failure !== undefined) return failure;
    const left = openTabs();
    step(`open editors: ${left.length}`);
    if (left.length >= open) {
      return `${left.length} ${left.length === 1 ? "editor" : "editors"} still open after ${REVERT_AND_CLOSE}: ${JSON.stringify(left.map((tab) => tab.label))}`;
    }
    open = left.length;
  }
  return undefined;
}

/** Adds the failed steps before the quit to the phase's record, so the phase fails by naming them. */
export function recordFailures(plan: StubPlan, failures: readonly string[]): void {
  try {
    const record = readRecord(plan);
    writeFileSync(plan.resultFile, `${JSON.stringify({ ...record, beforeQuitFailures: failures }, null, 2)}\n`);
    step(`record: ${failures.length} failed steps before the quit`);
  } catch (error) {
    step(`record: the failed steps could not be written: ${firstLine(error)}`);
  }
}

/**
 * Reverts and closes every editor, closes the panel and shows the Explorer, so the quit meets no save prompt and the
 * next start restores no LibreDB view, then quits VS Code.
 */
async function quit(plan: StubPlan): Promise<void> {
  const failures: string[] = [];
  for (const failure of [
    await closeEditors(),
    await command("workbench.action.closePanel"),
    await command("workbench.view.explorer"),
  ]) {
    if (failure !== undefined) failures.push(failure);
  }
  if (failures.length > 0) recordFailures(plan, failures);
  await command("workbench.action.quit");
}

export function activate(): void {
  const file = process.env[PLAN_VARIABLE];
  if (file === undefined || process.env[TRAIL_VARIABLE] === undefined) {
    // Started outside the leg, which names both: there is no record or trail to write, so the phase reports no record.
    void vscode.commands.executeCommand("workbench.action.quit");
    return;
  }
  step("activated");
  const plan = JSON.parse(readFileSync(file, "utf8")) as StubPlan;
  step(`plan read: ${file} (phase ${plan.phase})`);
  // Not awaited: drive's first synchronous step installs the driver's capture, and activate returns at once.
  void drive(plan).finally(() => quit(plan));
}

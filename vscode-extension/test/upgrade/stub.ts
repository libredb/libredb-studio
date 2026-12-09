// The upgrade leg's development extension (scripts/upgrade-check.mjs): each phase starts VS Code with this stub as its
// --extensionDevelopmentPath and no --extensionTestsPath, since VS Code keeps all storage in memory for a start that
// carries --extensionTestsPath, and the leg reads back what an earlier start stored. The stub activates at the
// extension host's start ("*"), loads the driver copied into the installed LibreDB folder, so the driver's
// require("vscode") answers that extension's API object, and starts it before returning, so the driver's capture is
// installed before LibreDB activates. When the driver settles it leaves no LibreDB view open, which would activate
// LibreDB at the next start before the driver could wrap its API, and quits VS Code, whose shutdown writes the profile's
// storage to disk.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as vscode from "vscode";

/** The environment variable that names the phase's plan file, which the driver reads too. */
const PLAN_VARIABLE = "LIBREDB_UPGRADE_PLAN";

interface StubPlan {
  readonly phase: string;
  readonly resultFile: string;
  /** The driver's copy in the installed extension's folder. */
  readonly driver: string;
}

/** Runs the driver; a failure before the driver wrote its record is written as the record, so the phase names it. */
async function drive(plan: StubPlan): Promise<void> {
  try {
    // A plain require: the driver is CommonJS at an absolute path known only at run time.
    const driver = createRequire(__filename)(plan.driver) as { run(): Promise<void> };
    await driver.run();
  } catch (error) {
    if (!existsSync(plan.resultFile)) {
      const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
      writeFileSync(plan.resultFile, `${JSON.stringify({ phase: plan.phase, error: message }, null, 2)}\n`);
    }
  }
}

/** Closes the panel and shows the Explorer, so the next start restores no LibreDB view, then quits VS Code. */
async function quit(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closePanel");
  await vscode.commands.executeCommand("workbench.view.explorer");
  await vscode.commands.executeCommand("workbench.action.quit");
}

export function activate(): void {
  const file = process.env[PLAN_VARIABLE];
  if (file === undefined) {
    // No plan names a record to write, so the leg reports the phase as one that wrote none.
    void quit();
    return;
  }
  const plan = JSON.parse(readFileSync(file, "utf8")) as StubPlan;
  // Not awaited: drive's first synchronous step installs the driver's capture, and activate returns at once.
  void drive(plan).finally(() => quit());
}

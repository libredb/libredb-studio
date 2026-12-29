// Runs one installer child in a process of its own, for tests/unit/lib/provider-install/installer-child.test.ts, so a
// defect that throws from the child runner's timer ends this process and never the test runner:
// `bun run-installer-child.ts <installer> <deadline ms> <argument>...`. It prints `RESOLVED <run as JSON>` once the run
// is answered, or `UNCAUGHT <code> <message>` and exits 9 on an error nothing caught.
import { runInstallerChild } from "@/lib/provider-install/installer-child";

process.on("uncaughtException", (error: NodeJS.ErrnoException) => {
  console.log(`UNCAUGHT ${error.code} ${error.message}`);
  process.exit(9);
});
const [installer, deadline, ...args] = process.argv.slice(2);
const started = Date.now();
const run = await runInstallerChild(
  { installer: installer as string, command: "install", args, env: {} },
  { deadlineMs: Number(deadline) },
);
console.log(`RESOLVED ${JSON.stringify({ ...run, elapsedMs: Date.now() - started })}`);
process.exit(0);

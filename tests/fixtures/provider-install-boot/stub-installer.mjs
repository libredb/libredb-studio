// A stand-in for the installer module, run as a program by tests/unit/lib/provider-install/installer-child.test.ts:
// `<runtime> stub-installer.mjs install <mode> <argument>`. It never reads the registry and runs no package.
// - `echo <exit code>`: prints its arguments, its environment and its heap flag as JSON on stdout, a line on stderr,
//   and exits with the code.
// - `flood <bytes>`: writes that many bytes of numbered lines on stdout, then exits 0.
// - `hang <pid file>`: starts a grandchild that sleeps, writes the grandchild's pid into the file, and never ends.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const [command, mode, argument] = process.argv.slice(2);
if (command !== "install") process.exit(64);
if (mode === "echo") {
  process.stdout.write(
    `${JSON.stringify({ argv: process.argv.slice(2), env: process.env, execArgv: process.execArgv })}\n`,
  );
  process.stderr.write("stub: a line on stderr\n");
  process.exit(Number(argument));
} else if (mode === "flood") {
  let written = 0;
  let line = 0;
  const chunks = [];
  while (written < Number(argument)) {
    const text = `line ${line++}\n`;
    chunks.push(text);
    written += text.length;
  }
  process.stdout.write(chunks.join(""), () => process.exit(0));
} else if (mode === "hang") {
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(argument, String(grandchild.pid));
  setInterval(() => {}, 1000);
} else {
  process.exit(65);
}

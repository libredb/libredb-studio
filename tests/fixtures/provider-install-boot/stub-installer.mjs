// A stand-in for the installer module, run as a program by tests/unit/lib/provider-install/installer-child.test.ts:
// `<runtime> stub-installer.mjs install|catalog <mode> <argument>`. It never reads the registry and runs no package.
// - `echo <exit code>`: prints its arguments, its environment and its heap flag as JSON on stdout, a line on stderr,
//   and exits with the code.
// - `flood <bytes>`: writes that many bytes of numbered lines on stdout, then exits 0.
// - `hang <pid file>`: starts a grandchild that sleeps, writes the grandchild's pid into the file and its own into
//   `<pid file>.installer`, and runs on until it is killed, or for a minute, far past every deadline a test sets, so
//   a test that fails before it kills them leaves nothing running for long. Each file appears with its pid in it: a
//   test reads it as soon as it exists, and an empty one would read as pid 0, the test's own process group to a kill.
// - `wait <milliseconds>`: stays that long, then exits 0.
// - `escape <seconds>`: starts a descendant in a process group of its own that holds this process's stdout open for that
//   many seconds and then ends, and exits 0 at once, so the run's streams stay open after the installer itself ended.
import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";

const [command, mode, argument] = process.argv.slice(2);
if (command !== "install" && command !== "catalog") process.exit(64);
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
  const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  const writePid = (file, pid) => {
    writeFileSync(`${file}.part`, String(pid));
    renameSync(`${file}.part`, file);
  };
  writePid(`${argument}.installer`, process.pid);
  writePid(argument, grandchild.pid);
  setTimeout(() => process.exit(0), 60_000);
} else if (mode === "wait") {
  setTimeout(() => process.exit(0), Number(argument));
} else if (mode === "escape") {
  spawn(process.execPath, ["-e", `setTimeout(() => {}, ${Number(argument) * 1000})`], {
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  }).unref();
  process.exit(0);
} else {
  process.exit(65);
}

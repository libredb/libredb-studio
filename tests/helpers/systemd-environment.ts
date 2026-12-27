/**
 * What tells a launcher on Linux who started it. systemd sets `INVOCATION_ID` for the processes of a unit, and all below
 * inherit it: also the terminals of a desktop session that is a unit itself. Such a terminal gives a run a controlling
 * terminal, and its processes are in a scope, the unit of processes that systemd did not start.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingUnixTool } from "./posix-tools";

const INVOCATION_ID = "e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2";

/** The last line of /proc/self/cgroup, which names the unit a process is in, and whether it has a controlling terminal. */
const CALLERS = {
  "a terminal of a desktop session": {
    cgroup: "0::/user.slice/user-1000.slice/user@1000.service/app.slice/ptyxis-spawn-918bb3b8.scope",
    terminal: true,
  },
  "a service": { cgroup: "0::/system.slice/libredb-studio.service", terminal: false },
  // `screen -dmS` or `tmux new-session -d` in a unit.
  "a service with a terminal": { cgroup: "0::/system.slice/libredb-studio.service", terminal: true },
  // `su <user> -c` in a unit, which pam_systemd can move into a session of its own.
  "a service through su": { cgroup: "0::/user.slice/user-990.slice/session-c1.scope", terminal: false },
};

export type Caller = keyof typeof CALLERS;
export const TERMINAL = "a terminal of a desktop session" satisfies Caller;
export const SERVICES = ["a service", "a service with a terminal", "a service through su"] satisfies Caller[];

/** Why this machine cannot give a caller a terminal, or null: the `script` of util-linux does it. */
export const NO_TERMINAL =
  process.platform === "linux" ? missingUnixTool("script") : "a Linux terminal: systemd runs on Linux alone";

/** Runs `command`, one of the launchers, as `caller` would. A stub on PATH answers the launcher's `cat` of its cgroup. */
export function runFrom(caller: Caller, command: string[], env: Record<string, string | undefined>) {
  const { cgroup, terminal } = CALLERS[caller];
  const bin = mkdtempSync(join(tmpdir(), "libredb-caller-"));
  try {
    writeFileSync(join(bin, "cat"), `#!/bin/sh\n[ "$*" = /proc/self/cgroup ] && echo '${cgroup}'\n`);
    chmodSync(join(bin, "cat"), 0o755);
    // The terminal hands the output on as the launcher wrote it, without a carriage return for each line.
    const text = `stty -onlcr; exec ${command.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ")}`;
    return Bun.spawnSync(terminal ? ["script", "-qec", text, "/dev/null"] : command, {
      env: { ...env, INVOCATION_ID, SHELL: "/bin/sh", PATH: `${bin}:${process.env.PATH}` },
      // A session of its own, so that the terminal the tests were started from is not the launcher's.
      detached: true,
      stdout: "pipe",
      stderr: "pipe",
    });
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

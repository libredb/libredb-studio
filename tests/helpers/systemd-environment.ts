/**
 * What systemd sets for the processes of a unit (systemd.exec(5)), as the launcher tests hand it to a script:
 * `INVOCATION_ID`, which every process below the unit inherits, and since version 248 `SYSTEMD_EXEC_PID`, the process
 * the unit started.
 */
const INVOCATION_ID = "e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2";

/** Clears both, so a test answers the same in a terminal that carries them. */
export const NO_SYSTEMD = { INVOCATION_ID: "", SYSTEMD_EXEC_PID: "" };

/**
 * A person's terminal on a desktop that is a unit itself, and that hands the variables on, as Ptyxis does. They name a
 * process of the desktop: here a number above the highest one Linux gives.
 */
export const DESKTOP_TERMINAL = { INVOCATION_ID, SYSTEMD_EXEC_PID: "4194305" };

/** A unit whose own script calls the launcher: it started the caller, which here is the test. */
export const UNIT_THROUGH_A_SCRIPT = { INVOCATION_ID, SYSTEMD_EXEC_PID: String(process.pid) };

/** A unit of a systemd before 248, which names no process. */
export const UNIT_OF_AN_OLDER_SYSTEMD = { INVOCATION_ID, SYSTEMD_EXEC_PID: "" };

/** The arguments that make `shell` run `script` as the very process a unit started; it takes {@link INVOCATION_ID} too. */
export const asTheUnitsProcess = (shell: string, script: string): string[] => [
  shell,
  "-c",
  `INVOCATION_ID=${INVOCATION_ID} SYSTEMD_EXEC_PID=$$ exec "$0" "$1"`,
  shell,
  script,
];

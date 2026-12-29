/**
 * A Studio of a spec's own, for a mode that only the environment of the server decides. It serves the build of the suite
 * (playwright.config.ts) on a free port for as long as the spec needs it, so the suite starts no further server for it.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { expect } from "@playwright/test";

export interface OwnStudio {
  readonly origin: string;
  stop(): Promise<void>;
}

/** Starts Studio with `env`, a port of its own and its data in `directory`, and answers once it serves its sign-in page. */
export async function startOwnStudio(env: Readonly<Record<string, string>>, directory: string): Promise<OwnStudio> {
  // What `bun start` runs, in the checkout as Playwright itself. It hands the signal of `stop` on to the server.
  const launcher = spawn(process.execPath, ["scripts/next-with-seed-assets.mjs", "start"], {
    env: {
      ...process.env,
      ...env,
      // The system picks a free one, and the server prints it.
      PORT: "0",
      STORAGE_SQLITE_PATH: path.join(directory, "libredb-storage.db"),
      WORKFLOW_LOCAL_DATA_DIR: path.join(directory, "agent"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let printed = "";
  for (const stream of [launcher.stdout, launcher.stderr]) {
    stream.setEncoding("utf8").on("data", (text: string) => {
      printed += text;
    });
  }
  const gone = once(launcher, "exit");
  const hasExited = () => launcher.exitCode !== null || launcher.signalCode !== null;
  async function stop(): Promise<void> {
    if (!hasExited()) launcher.kill("SIGTERM");
    await gone;
  }

  const address = () => /- Local:\s+(http:\/\/localhost:\d+)/.exec(printed)?.[1];
  const serves = async () => {
    const origin = address();
    if (origin === undefined) return false;
    return fetch(`${origin}/login`).then(
      ({ ok }) => ok,
      () => false,
    );
  };
  try {
    await expect.poll(async () => hasExited() || (await serves()), { timeout: 60_000 }).toBe(true);
    const origin = address();
    if (hasExited() || origin === undefined) throw new Error("Studio ended while it started.");
    return { origin, stop };
  } catch (error) {
    await stop();
    throw new Error(`Studio did not start. It printed:\n${printed}`, { cause: error });
  }
}

/**
 * A Studio of a spec's own, for a mode that only the environment of the server decides. It serves the build of the suite
 * (playwright.config.ts) on a free port for as long as the spec needs it, so the suite starts no further server for it.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { expect } from "@playwright/test";

export interface OwnStudio {
  readonly origin: string;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

/** Starts Studio with `env`, a port of its own and its data in `directory`, and answers once it serves its sign-in page. */
export async function startOwnStudio(env: Readonly<Record<string, string>>, directory: string): Promise<OwnStudio> {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  // What `bun start` runs, in the checkout as Playwright itself. It hands the signal of `stop` on to the server.
  const launcher = spawn(process.execPath, ["scripts/next-with-seed-assets.mjs", "start"], {
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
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

  const serves = () =>
    fetch(`${origin}/login`).then(
      ({ ok }) => ok,
      () => false,
    );
  try {
    await expect.poll(async () => hasExited() || (await serves()), { timeout: 60_000 }).toBe(true);
    if (hasExited()) throw new Error("Studio ended while it started.");
  } catch (error) {
    await stop();
    throw new Error(`Studio did not start on ${origin}. It printed:\n${printed}`, { cause: error });
  }
  return { origin, stop };
}

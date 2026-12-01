/**
 * Runs tests/helpers/dial-child.ts on the runtimes production runs: a Bun child and one Node child per binary that
 * NODE_TRANSPORT_NODES lists (or the node on PATH), so CI's Node 24 suite and its step on the image's Node both run it.
 * The child is bundled once per test file with Bun.build into a temporary directory the caller removes.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { DialCase, DialOutcome } from "./dial-child";
import { howItFailed } from "./spawn-outcome";

const CHILD = join(import.meta.dir, "dial-child.ts");

/** What one runtime answered: its name and each case's outcome. */
export interface RuntimeRun {
  readonly runtime: string;
  readonly outcomes: Record<string, DialOutcome>;
}

/** The binaries to run: this Bun, then each listed Node. */
export function binaries(): string[] {
  const listed = process.env.NODE_TRANSPORT_NODES;
  const nodes = listed === undefined ? [Bun.which("node")] : listed.split(delimiter).filter((entry) => entry !== "");
  if (nodes.length === 0 || nodes.includes(null)) {
    throw new Error("No Node binary: set NODE_TRANSPORT_NODES or put Node 24 or later on PATH");
  }
  return [process.execPath, ...(nodes as string[])];
}

/** Bundles the child into a fresh temporary directory and answers that directory and the bundle's path. */
export async function bundleChild(): Promise<{ readonly dir: string; readonly entry: string }> {
  const dir = mkdtempSync(join(tmpdir(), "libsql-dial-"));
  const build = await Bun.build({ entrypoints: [CHILD], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
  return { dir, entry: join(dir, "dial-child.js") };
}

/** Runs `cases` in the bundled child on `binary`, with `env` over the runtime's own environment. */
export async function runChild(
  binary: string,
  entry: string,
  cases: readonly DialCase[],
  env: Record<string, string> = {},
): Promise<RuntimeRun> {
  const child = Bun.spawn([binary, entry, JSON.stringify(cases)], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`The child ${binary} ${howItFailed(child)}: ${stderr}`);
  return JSON.parse(stdout.trim().split("\n").at(-1) as string) as RuntimeRun;
}

/**
 * The child admission's module over the whole bundled set: the bundled step (scripts/bundled-providers.ts) stages the
 * committed set into an empty directory, the module scripts/build-admit-module.mjs builds runs under Node.js over it as
 * the bundled directory and an operator directory whose lock holds no entry, and admits every listed package with exit 0
 * and a result naming no refusal.
 *
 * The step installs the committed lockfile, from the package cache `bun run bundled:install` fills or from the
 * registry, so this case needs what that install needs. Both children run under a timeout and, as the bundled install's
 * case does (tests/integration/bundled-install.test.ts), a data size limit of their own (`prlimit --data`), which only
 * Linux has, so the case runs on Linux; the module's child also runs under a bounded V8 heap. Measured on 2026-12-14:
 * the step about 3.4 s, the module 1.3 to 1.7 s at a peak RSS of 216 to 231 MB for 42 packages.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { buildAdmitModule } from "../../scripts/build-admit-module.mjs";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";

const ROOT = fs.realpathSync.native(path.resolve(import.meta.dir, "..", ".."));
/** Each child's data size limit: the step measured 0.9 GB at its peak (2026-12-12), the module 231 MB of RSS. */
const DATA_LIMIT_BYTES = 4 * 1024 ** 3;
/** Each child's time limit. */
const TIMEOUT_MS = 180_000;

const scratch = fs.realpathSync.native(scratchDirectory("libredb-providers-admit-bundled-"));

afterAll(() => {
  removeScratch(scratch);
});

/** Runs `command` under the data size limit and the timeout; answers its exit code, naming a signal as a failure. */
function bounded(command: readonly string[]): number {
  const run = spawnSync("prlimit", [`--data=${DATA_LIMIT_BYTES}`, ...command], {
    cwd: ROOT,
    timeout: TIMEOUT_MS,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error !== undefined) throw run.error;
  if (run.status === null)
    throw new Error(`${command.join(" ")} ended by ${run.signal}:\n${run.stdout}\n${run.stderr}`);
  return run.status;
}

describe.skipIf(process.platform !== "linux")("the child admission over the bundled set", () => {
  test(
    "the module admits every package of the staged bundled set beside an empty operator directory",
    async () => {
      const bundled = path.join(scratch, "bundled");
      const operator = path.join(scratch, "operator");
      fs.mkdirSync(bundled);
      fs.mkdirSync(operator);
      fs.writeFileSync(path.join(operator, LOCK_FILE_NAME), '{"lockVersion":2,"entries":[]}\n');
      expect(bounded([process.execPath, "scripts/bundled-providers.ts", "--out", bundled])).toBe(0);
      // The bundled step's own tests hold that the staged lock names every listed package, so a result naming no
      // refusal admitted each of them.

      const { outfile } = await buildAdmitModule({ root: ROOT, outfile: path.join(scratch, "providers-admit.mjs") });
      const result = path.join(scratch, "result.json");
      const args = ["--bundled", bundled, "--operator", operator, "--result", result];
      expect(bounded(["node", "--max-old-space-size=512", outfile, ...args])).toBe(0);
      expect(JSON.parse(fs.readFileSync(result, "utf8"))).toEqual({
        schema: "libredb.provider-admission/1",
        admitted: true,
        lock: null,
        refusals: [],
      });
    },
    TIMEOUT_MS * 2,
  );
});

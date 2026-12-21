/**
 * tests/setup.ts clears the variables a developer's root `.env` could set to decide a test's
 * outcome (#3671). Bun loads `.env` into the process before the preload runs, so this test sets
 * LLM_PROVIDER, LLM_API_KEY and SEED_CONFIG_PATH in a child's environment, which is where `.env`
 * would put them, and runs a probe under the same preload.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

describe("tests/setup.ts", () => {
  test("clears LLM_PROVIDER, LLM_API_KEY and SEED_CONFIG_PATH before a test file runs", () => {
    const child = Bun.spawnSync([process.execPath, "test", "./tests/fixtures/setup-env/probe.ts"], {
      cwd: ROOT,
      env: {
        ...process.env,
        LLM_PROVIDER: "ollama",
        LLM_API_KEY: "a-developer-key",
        SEED_CONFIG_PATH: "/nonexistent/seed.yaml",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = `${child.stdout.toString()}${child.stderr.toString()}`;
    expect(output).toContain("1 pass");
    expect(child.exitCode).toBe(0);
  });
});

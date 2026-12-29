/**
 * Run by tests/unit/setup-env.test.ts as its own `bun test` child, with LLM_PROVIDER, LLM_API_KEY
 * and SEED_CONFIG_PATH set in that child's environment the way a developer's root `.env` sets them.
 * The file is not named *.test.ts so the runner never discovers it on its own.
 */
import { expect, test } from "bun:test";

test("the preload left none of the variables set", () => {
  expect(process.env.LLM_PROVIDER).toBeUndefined();
  expect(process.env.LLM_API_KEY).toBeUndefined();
  expect(process.env.SEED_CONFIG_PATH).toBeUndefined();
});

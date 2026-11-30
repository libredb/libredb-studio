/**
 * libSQL's agent dialect-bound compositions, held byte for byte to `golden-agent-dialect.json` beside this file.
 *
 * The entries are the ones tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts wrote for libSQL in the shared
 * golden file, written by the same function over libSQL alone; they are the parity fixture libSQL's overlay is held to
 * when it moves into its package. A change that means to move an answer regenerates the file:
 *
 *   bun tests/fixtures/agent/engine-dialect/golden-engine-dialect.ts libsql > tests/unit/db/libsql/golden-agent-dialect.json
 *
 * Nothing here builds a provider or reaches a database.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { goldenEngineEntries } from "../../../fixtures/agent/engine-dialect/golden-engine-dialect";

const GOLDEN = join(import.meta.dir, "golden-agent-dialect.json");

describe("libSQL's agent dialect-bound compositions", () => {
  test("catalog reads, estimating plans, the statistics probe and table profiles are what the committed golden file records", () => {
    expect(goldenEngineEntries(["libsql"])).toBe(readFileSync(GOLDEN, "utf8"));
  });
});

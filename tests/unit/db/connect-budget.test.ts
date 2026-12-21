/**
 * The host's connect budget, how long it waits for an engine's open and for its Test connection when the engine's
 * provider package states no budget of its own: the default and why it has that value, and the sentence an open past
 * its deadline answers.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_CONNECT_BUDGET_MS } from "@libredb/provider-sdk/calls";
import { openDeadlineSentence } from "@/lib/db/connect-budget";
import { DEFAULT_POOL_CONFIG } from "@/lib/db/types";

describe("connect budgets", () => {
  test("the host's default is the pools' 60 s acquire bound plus 10 s", () => {
    expect(DEFAULT_CONNECT_BUDGET_MS).toBe(DEFAULT_POOL_CONFIG.acquireTimeout + 10_000);
  });

  test("openDeadlineSentence names the budget in seconds and that nothing was sent", () => {
    expect(openDeadlineSentence(70_000)).toBe(
      "The connection did not open within 70 seconds, so Studio stopped waiting for it and sent nothing.",
    );
    expect(openDeadlineSentence(140_000)).toBe(
      "The connection did not open within 140 seconds, so Studio stopped waiting for it and sent nothing.",
    );
  });
});

import { describe, expect, test } from "bun:test";
import { summarizeWriteReach } from "@/lib/db/write-reach";

import { CENSUS_CONNECTION } from "@/../tests/helpers/census-connection";
import { createDatabaseProvider } from "@/lib/db/factory";
import { SparkplugProvider } from "@/lib/db/providers/industrial/sparkplug/index";
import type { ReadOnlyStatementBudget } from "@/lib/db/types";

/*
 * THE ONE LINE OF THE REGISTRATION THAT NOTHING WOULD MISS.
 *
 * `createDatabaseProvider` is a `switch` with a `default`, so it is NOT exhaustive: leave the
 * `case` out and the compiler says nothing, `bun run typecheck` stays green, and every gate passes
 * while the engine cannot be built at all. That is the same shape as the connection picker's
 * hand-kept list, before it read the catalog, where any subset compiled (it was the hook's
 * `selectableTypes`, typed as `DatabaseType[]`, when a sibling session shipped an engine that was
 * registered everywhere and could not be selected).
 *
 * The fleet census in `tests/unit/lib/query-generators.test.ts` does build every provider through
 * the factory, so it would catch this too. This test exists anyway, and deliberately: a guarantee
 * this package depends on should be held inside this package, not borrowed from a file that belongs
 * to another concern and could narrow its own scope tomorrow.
 */
describe("the factory can actually build this provider", () => {
  test("a sparkplug connection builds a SparkplugProvider and not the default branch", async () => {
    const provider = await createDatabaseProvider(CENSUS_CONNECTION.sparkplug);
    expect(provider).toBeInstanceOf(SparkplugProvider);
  });

  test("the provider it builds answers as itself, with no connection open", async () => {
    // Everything this provider declares about topics, datatypes and bounds is answered without a
    // broker, so the built instance is useful evidence rather than an empty shell.
    const provider = await createDatabaseProvider(CENSUS_CONNECTION.sparkplug);
    const capabilities = provider.getCapabilities();
    expect(capabilities.queryLanguage).toBe("json");
    expect(summarizeWriteReach(capabilities.writeReach)).toBe("none");
  });

  test("the execution context rides along to sparkplug: queryReadOnly answers only under the agent profile", async () => {
    const budget: ReadOnlyStatementBudget = {
      statementTimeoutMs: 5_000,
      maxResultRows: 100,
      maxResultBytes: 64 * 1024,
    };
    const conn = { ...CENSUS_CONNECTION.sparkplug, host: "127.0.0.1", port: 1883 };
    const profiled = await createDatabaseProvider(conn, {}, { readOnly: true, sendsStatements: true });
    const editor = await createDatabaseProvider(conn);
    if (profiled.queryReadOnly === undefined || editor.queryReadOnly === undefined) throw new Error("no queryReadOnly");
    // Neither is connected, so only the context tells the two apart: the editor's refusal comes before the connection
    // check, and the profiled handle meets the connection check.
    await expect(editor.queryReadOnly('{"read": "window"}', budget)).rejects.toThrow(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    await expect(profiled.queryReadOnly('{"read": "window"}', budget)).rejects.toThrow("Provider is not connected");
  });
});

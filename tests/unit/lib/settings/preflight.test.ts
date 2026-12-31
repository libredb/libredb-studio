import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { verifyStoredSettingsSwitchAtBoot } from "@/lib/settings/preflight";

/**
 * With a LIBREDB_STORED_SETTINGS nobody can read, Studio cannot tell whether the operator wants the stored settings used,
 * so a standalone server refuses to boot on it, naming the variable, the value it got and the values it accepts.
 */
describe("settings/preflight verifyStoredSettingsSwitchAtBoot", () => {
  const original = process.env.LIBREDB_STORED_SETTINGS;

  afterEach(() => {
    if (original === undefined) delete process.env.LIBREDB_STORED_SETTINGS;
    else process.env.LIBREDB_STORED_SETTINGS = original;
  });

  /** Run the check with process.exit and console.error stubbed; returns what it did. */
  function run(value: string | undefined): { result: boolean; exitCalls: Array<number | undefined>; banner: string } {
    if (value === undefined) delete process.env.LIBREDB_STORED_SETTINGS;
    else process.env.LIBREDB_STORED_SETTINGS = value;
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = verifyStoredSettingsSwitchAtBoot();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      return { result, exitCalls, banner: errorSpy.mock.calls.flat().join("\n") };
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }
  }

  test.each([undefined, "", "true", "off", "'False'"])("a valid value boots (%p)", (value) => {
    expect(run(value)).toEqual({ result: true, exitCalls: [], banner: "" });
  });

  test("an invalid value prints the banner and exits 1, quoted so that it cannot write a line of its own", () => {
    const value = 'maybe"\n LibreDB Studio is ready';
    const { result, exitCalls, banner } = run(value);
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LIBREDB_STORED_SETTINGS is invalid");
    expect(banner).toContain(`Got ${JSON.stringify(value)};`);
    expect(banner).toContain("true, the default when unset, or false");
    expect(banner).not.toContain("\n LibreDB Studio is ready");
  });
});

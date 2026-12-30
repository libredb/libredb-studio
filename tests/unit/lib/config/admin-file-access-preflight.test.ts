import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { verifyAdminFileAccessAtBoot } from "@/lib/config/admin-file-access-preflight";

/**
 * A LIBREDB_ADMIN_FILE_ACCESS value Studio cannot read would otherwise surface only at the first database request,
 * as a refusal of every one, so a standalone server refuses to boot on it, naming the variable, the value it got and the values it
 * accepts.
 */
describe("config/admin-file-access-preflight verifyAdminFileAccessAtBoot", () => {
  const original = process.env.LIBREDB_ADMIN_FILE_ACCESS;

  afterEach(() => {
    if (original === undefined) delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
    else process.env.LIBREDB_ADMIN_FILE_ACCESS = original;
  });

  /** Run the check with process.exit and console.error stubbed; returns what it did. */
  function run(value: string | undefined): { result: boolean; exitCalls: Array<number | undefined>; banner: string } {
    if (value === undefined) delete process.env.LIBREDB_ADMIN_FILE_ACCESS;
    else process.env.LIBREDB_ADMIN_FILE_ACCESS = value;
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = verifyAdminFileAccessAtBoot();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      return { result, exitCalls, banner: errorSpy.mock.calls.flat().join("\n") };
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }
  }

  test.each([undefined, "", "database", "full", "'Full'"])("a valid value boots (%p)", (value) => {
    const { result, exitCalls, banner } = run(value);
    expect(result).toBe(true);
    expect(exitCalls).toEqual([]);
    expect(banner).toBe("");
  });

  test("an invalid value prints the banner and exits 1", () => {
    const { result, exitCalls, banner } = run("strict");
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LIBREDB_ADMIN_FILE_ACCESS is invalid");
    expect(banner).toContain('Got "strict"');
    expect(banner).toContain("database");
    expect(banner).toContain("full");
  });

  test("quotes the value through JSON.stringify, so a newline in it cannot write a line of its own", () => {
    const value = 'strict"\n LibreDB Studio is ready';
    const { exitCalls, banner } = run(value);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain(`Got ${JSON.stringify(value)};`);
    expect(banner).not.toContain("\n LibreDB Studio is ready");
  });
});
